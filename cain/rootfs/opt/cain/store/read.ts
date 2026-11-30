// keeper.sh store-price: what one item costs at one store right now, and whether it is in stock, from the
// store's own catalog JSON (Shopify's public products endpoints), with the time it was read. No browser,
// no sign-in, no key. Run as Cain. When the store refuses the read, an indexed lookup goes to the review
// runner (which holds the keys) the way review.sh reaches it: a request file in its inbox, a result in
// its queue.
//
//   store-price <product address> [--variant <id>] [--size <size>] [--product-id <id>] [--no-indexed] [--json]
//   store-price indexed <product address> [--variant <id>] [--size <size>] [--product-id <id>]
//   store-price result <request id> [--json]
//   store-host <host> | store-host retailer <host> | store-host list
import { appendFileSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { lookup } from "node:dns/promises";
import { dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import {
  BACKOFF_FIRST_MS, BACKOFF_MAX_MS, DAILY_READS_PER_STORE, HEADER, MAX_READS_PER_CALL, PRODUCTS_PAGES,
  askedSize, choose, factsFrom, findProduct, isAmazonHost, isPublicAddress, parseAddress, plainHost, readRetailers, row, storesOnly,
  type Endpoint, type Expected, type Facts, type Shown,
} from "./core.ts";
import { indexedRows, parseRequest, promoLines, conflicts, revalidated, MAX_WAITING, REQUEST_NAME, type DirectRead, type PriceRequest, type PriceResult } from "./indexed.ts";

export const VERSION = "0.20.1";
export const PATHS = (env: Record<string, string | undefined> = process.env) => ({
  // The allowed stores live beside Cain's other list, the gate's cited hosts (/data/work/link-hosts.txt).
  list: env.STORE_HOSTS ?? "/data/work/store-hosts.txt",
  state: env.STORE_STATE ?? "/data/work/store-read-state.json",
  inbox: env.PRICE_INBOX ?? "/data/price-inbox",
  queue: env.PRICE_QUEUE ?? "/data/price-queue",
  tz: env.CHECKIN_TZ ?? "America/New_York",
});

export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;
export type HostState = { day: string; reads: number; held_until: string | null; strikes: number; endpoint: Endpoint | null };
// last: the newest direct read of each variant (round 1), so an indexed price far from it is shown as a conflict.
export type State = { format: 1; hosts: Record<string, HostState>; last?: Record<string, DirectRead> };
export const MAX_LAST = 200;
export const directKey = (host: string, handle: string, variant: string | null) => `${host}|${handle}|${variant ?? ""}`;

// What a host resolves to. Every address must be public (core.ts isPublicAddress), checked before each request
// and each redirect hop.
export type Resolver = (host: string) => Promise<string[]>;
export const dnsResolve: Resolver = async (host) => (await lookup(host, { all: true, verbatim: true })).map((a) => a.address);

export function readState(path: string): State {
  try {
    const j = JSON.parse(readFileSync(path, "utf8"));
    if (j?.format === 1 && j.hosts && typeof j.hosts === "object") return j;
  } catch { /* none yet */ }
  return { format: 1, hosts: {} };
}
export function writeState(path: string, s: State): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(s, null, 1), { mode: 0o600 });
  renameSync(tmp, path);
}
const dayOf = (now: Date, tz: string) => now.toLocaleDateString("en-CA", { timeZone: tz });

// One request's outcome.
type Got =
  | { kind: "ok"; body: unknown; host: string }
  | { kind: "missing" }
  | { kind: "refused"; status: number; retryAfterS: number | null }
  | { kind: "challenge" }
  | { kind: "malformed" }
  | { kind: "redirect"; why: string }
  | { kind: "network"; why: string }
  | { kind: "address"; why: string }
  | { kind: "cap"; why: string };

export type ReadOutcome =
  | { kind: "read"; expected: Expected; facts: Facts[]; endpoint: Endpoint; requests: number }
  | { kind: "refused"; expected?: Expected; why: string; fallback: boolean; requests: number };

export type ReadDeps = { fetch?: Fetcher; now?: () => Date; paths?: ReturnType<typeof PATHS>; timeoutMs?: number; resolve?: Resolver };

// The whole direct read for one product at one store.
export async function readStore(address: string, o: { variant?: string | null; productId?: string | null; size?: string | null }, deps: ReadDeps = {}): Promise<ReadOutcome> {
  const paths = deps.paths ?? PATHS();
  const now = deps.now ?? (() => new Date());
  const fetcher = deps.fetch ?? fetch;
  const resolve = deps.resolve ?? dnsResolve;
  const p = parseAddress(address, { variant: o.variant ?? null, productId: o.productId ?? null });
  if (!p.ok) return { kind: "refused", why: p.why, fallback: false, requests: 0 };
  const e = p.expected;
  let listText: string | null = null;
  try { listText = readFileSync(paths.list, "utf8"); } catch { /* no list: nothing is allowed */ }
  if (!storesOnly(listText).has(e.host)) return { kind: "refused", expected: e, why: `not read: ${e.host} isn't on the allowed stores (keeper.sh store-host ${e.host} adds it)`, fallback: false, requests: 0 };

  const state = readState(paths.state);
  const today = dayOf(now(), paths.tz);
  const hs: HostState = state.hosts[e.host] && state.hosts[e.host].day === today ? state.hosts[e.host]
    : { day: today, reads: 0, held_until: state.hosts[e.host]?.held_until ?? null, strikes: state.hosts[e.host]?.strikes ?? 0, endpoint: state.hosts[e.host]?.endpoint ?? null };
  state.hosts[e.host] = hs;
  const save = () => { try { writeState(paths.state, state); } catch { /* the read still answers */ } };
  if (hs.held_until && Date.parse(hs.held_until) > now().getTime()) {
    return { kind: "refused", expected: e, why: `not read: the store refused the read earlier, so it's left alone until ${new Date(hs.held_until).toLocaleTimeString("en-US", { timeZone: paths.tz, hour: "numeric", minute: "2-digit" })}`, fallback: true, requests: 0 };
  }

  let requests = 0;
  // One request, made once and never retried; a redirect is followed only on the same host, over https on
  // port 443. Before every request, each hop included, the host must resolve only to public addresses.
  const get = async (path: string): Promise<Got> => {
    let url = `https://${e.host}${path}`;
    for (let hop = 0; hop < 3; hop++) {
      const u = new URL(url);
      if (u.protocol !== "https:" || (u.port !== "" && u.port !== "443")) return { kind: "redirect", why: "not read: only https on port 443 is read" };
      let addrs: string[] = [];
      try { addrs = await resolve(e.host); } catch { return { kind: "network", why: "not read: the store's host doesn't resolve" }; }
      if (!addrs.length) return { kind: "network", why: "not read: the store's host doesn't resolve" };
      if (addrs.some((a) => !isPublicAddress(a))) return { kind: "address", why: "not read: the store's host resolves to an address that isn't public" };
      if (requests >= MAX_READS_PER_CALL) return { kind: "cap", why: `not read: a call makes at most ${MAX_READS_PER_CALL} requests` };
      if (hs.reads >= DAILY_READS_PER_STORE) return { kind: "cap", why: `not read: the daily cap of ${DAILY_READS_PER_STORE} reads for ${e.host} is reached` };
      requests++; hs.reads++; save();
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), deps.timeoutMs ?? 15_000);
      let r: Response;
      try {
        r = await fetcher(url, { method: "GET", redirect: "manual", signal: ctl.signal,
          headers: { accept: "application/json", "user-agent": `cain-store-reader/${VERSION} (one product, one read)` } });
      } catch (err) { clearTimeout(t); return { kind: "network", why: `not read: the store didn't answer (${ctl.signal.aborted ? "timed out" : "network error"})` }; }
      clearTimeout(t);
      if (r.status >= 300 && r.status < 400) {
        const loc = r.headers.get("location");
        let to: URL;
        try { to = new URL(loc ?? "", url); } catch { return { kind: "redirect", why: "not read: the store redirected to an address that can't be read" }; }
        if (isAmazonHost(to.hostname)) return { kind: "redirect", why: "not read: the store redirected to Amazon, which is refused in code" };
        if (to.protocol !== "https:") return { kind: "redirect", why: "not read: the store redirected to an address that isn't https" };
        if (plainHost(to.hostname) !== e.host) return { kind: "redirect", why: `not read: the store redirected to another host (${plainHost(to.hostname) ?? "not a plain name"})` };
        if (to.port !== "" && to.port !== "443") return { kind: "redirect", why: "not read: the store redirected to a port other than 443" };
        if (to.username || to.password) return { kind: "redirect", why: "not read: the store redirected to an address with a user name" };
        url = to.toString();
        continue;
      }
      const ra = Number(r.headers.get("retry-after"));
      if (r.status === 403 || r.status === 429) return { kind: "refused", status: r.status, retryAfterS: Number.isFinite(ra) && ra > 0 ? ra : null };
      if (r.headers.get("cf-mitigated") === "challenge" || r.status === 503) return { kind: "challenge" };
      if (r.status === 404) return { kind: "missing" };
      if (r.status !== 200) return { kind: "network", why: `not read: the store answered ${r.status}` };
      let text = "";
      try { text = await r.text(); } catch { return { kind: "network", why: "not read: the store's answer was cut off" }; }
      if (text.length > 8 * 1024 * 1024) return { kind: "malformed" };
      const ct = (r.headers.get("content-type") ?? "").toLowerCase();
      if (/^\s*</.test(text) || ct.includes("text/html")) return { kind: "challenge" };
      try { return { kind: "ok", body: JSON.parse(text), host: e.host }; } catch { return { kind: "malformed" }; }
    }
    return { kind: "redirect", why: "not read: the store redirected too many times" };
  };
  const hold = (retryAfterS: number | null) => {
    hs.strikes = Math.min(hs.strikes + 1, 10);
    const back = Math.min(BACKOFF_MAX_MS, Math.max((retryAfterS ?? 0) * 1000, BACKOFF_FIRST_MS * 2 ** (hs.strikes - 1)));
    hs.held_until = new Date(now().getTime() + back).toISOString();
    save();
  };

  // Which endpoints answer isn't assumed: the product's own JSON (.js, then .json), the collection's
  // products.json when the address names one, then the store's products.json, page by page. The one that
  // answered last time at this store goes first.
  const order: { ep: Endpoint; path: (page: number) => string; pages: number }[] = [
    { ep: "product.js", path: () => `/products/${e.handle}.js`, pages: 1 },
    { ep: "product.json", path: () => `/products/${e.handle}.json`, pages: 1 },
    ...(e.collection ? [{ ep: "collection products.json" as Endpoint, path: (n: number) => `/collections/${e.collection}/products.json?limit=250&page=${n}`, pages: PRODUCTS_PAGES }] : []),
    { ep: "products.json", path: (n: number) => `/products.json?limit=250&page=${n}`, pages: PRODUCTS_PAGES },
  ];
  if (hs.endpoint) order.sort((a, b) => (a.ep === hs.endpoint ? -1 : b.ep === hs.endpoint ? 1 : 0));
  let missing = 0;
  for (const step of order) {
    for (let page = 1; page <= step.pages; page++) {
      const g = await get(step.path(page));
      if (g.kind === "refused") {
        if (g.status === 429) hold(g.retryAfterS);
        return { kind: "refused", expected: e, why: `not read: the store refused the read (${g.status})`, fallback: true, requests };
      }
      if (g.kind === "challenge") { hold(null); return { kind: "refused", expected: e, why: "not read: the store answered with a challenge page", fallback: true, requests }; }
      if (g.kind === "malformed") return { kind: "refused", expected: e, why: "not read: the store's answer was malformed JSON", fallback: false, requests };
      if (g.kind === "redirect") return { kind: "refused", expected: e, why: g.why, fallback: false, requests };
      if (g.kind === "network" || g.kind === "address") return { kind: "refused", expected: e, why: g.why, fallback: false, requests };
      if (g.kind === "cap") return { kind: "refused", expected: e, why: g.why, fallback: true, requests };
      if (g.kind === "missing") { missing++; break; }
      const f = findProduct(g.body, step.ep, e.handle);
      if (!f.shape) return { kind: "refused", expected: e, why: "not read: the store's answer wasn't catalog JSON", fallback: false, requests };
      if (!f.found) {
        const list = (g.body as any)?.products;
        if (Array.isArray(list) && list.length >= 250) continue;   // the next page
        missing++; break;
      }
      const facts = factsFrom(f.found, step.ep, g.host, now());
      if (!facts.ok) return { kind: "refused", expected: e, why: facts.why, fallback: false, requests };
      hs.strikes = 0; hs.held_until = null; hs.endpoint = step.ep;
      const last = (state.last ??= {});
      const keep = (k: string, f: Facts) => { delete last[k]; last[k] = { price: f.price, currency: f.currency, read_at: f.read_at }; };
      for (const f of facts.facts) keep(directKey(e.host, e.handle, f.observed_variant_id), f);
      if (facts.facts.length === 1) keep(directKey(e.host, e.handle, null), facts.facts[0]);
      for (const k of Object.keys(last).slice(0, Math.max(0, Object.keys(last).length - MAX_LAST))) delete last[k];
      save();
      return { kind: "read", expected: e, facts: facts.facts, endpoint: step.ep, requests };
    }
  }
  return { kind: "refused", expected: e, why: missing ? "not read: the product is missing from the store's catalog" : "not read: no catalog endpoint answered", fallback: false, requests };
}

// ---- the indexed fallback's request and result ------------------------------------------------------

export function newRequestId(now: Date): string {
  return `price-${now.toISOString().slice(0, 10).replace(/-/g, "")}-${randomBytes(4).toString("hex")}`;
}
// The requests waiting in the inbox now (the runner refuses past MAX_WAITING too).
export function waiting(paths = PATHS()): number {
  try { return readdirSync(paths.inbox).filter((n) => REQUEST_NAME.test(n)).length; } catch { return 0; }
}
export function submitIndexed(e: Expected, size: string | null, deps: { now?: () => Date; paths?: ReturnType<typeof PATHS> } = {}): { ok: true; id: string } | { ok: false; why: string } {
  const paths = deps.paths ?? PATHS();
  const now = (deps.now ?? (() => new Date()))();
  if (waiting(paths) >= MAX_WAITING) return { ok: false, why: `${MAX_WAITING} indexed lookups are already waiting` };
  const req: PriceRequest = { id: newRequestId(now), host: e.host, handle: e.handle, variant_id: e.variant_id, product_id: e.product_id, size, asked_at: now.toISOString() };
  // The runner takes only its closed schema: a request it would refuse isn't left for it.
  const p = parseRequest(req);
  if (!p.ok) return { ok: false, why: `the indexed lookup takes no request like this one (${p.why})` };
  try {
    mkdirSync(paths.inbox, { recursive: true });
    const tmp = join(paths.inbox, `.${req.id}.${process.pid}.tmp`);
    writeFileSync(tmp, JSON.stringify(req), { mode: 0o640 });
    renameSync(tmp, join(paths.inbox, `${req.id}.json`));
    return { ok: true, id: req.id };
  } catch (err) { return { ok: false, why: `the indexed lookup couldn't be queued (${(err as Error).message.slice(0, 80)})` }; }
}
// The runner writes each result under an id of its own (round 1), never a name from the request file: the
// result names the request it answers inside, so the one for a request id is found by reading the queue.
export function readResult(id: string, paths = PATHS()): PriceResult | null {
  if (!/^price-\d{8}-[0-9a-f]{8}$/.test(id)) return null;
  let names: string[] = [];
  try { names = readdirSync(paths.queue).filter((n) => /^r-[0-9a-f]{16}\.json$/.test(n)); } catch { return null; }
  for (const n of names) {
    try {
      const j = JSON.parse(readFileSync(join(paths.queue, n), "utf8"));
      if (j?.format === 2 && j.request?.id === id) return j;
    } catch { /* not this one */ }
  }
  return null;
}
export function directFor(req: PriceRequest, paths = PATHS()): DirectRead | null {
  const st = readState(paths.state);
  return st.last?.[directKey(req.host, req.handle, req.variant_id)] ?? null;
}

// ---- the command --------------------------------------------------------------------------------------

function flags(argv: string[]): { pos: string[]; f: Record<string, string | true> } {
  const pos: string[] = [], f: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json" || a === "--no-indexed") f[a.slice(2)] = true;
    else if (["--variant", "--size", "--product-id"].includes(a)) { f[a.slice(2)] = argv[++i] ?? ""; }
    else if (a.startsWith("--")) throw new Error(`unknown flag ${a}`);
    else pos.push(a);
  }
  return { pos, f };
}
const lists = (paths: ReturnType<typeof PATHS>) => {
  let t: string | null = null;
  try { t = readFileSync(paths.list, "utf8"); } catch { /* none */ }
  return { stores: storesOnly(t), retailers: readRetailers(t) };
};

export async function main(argv: string[], deps: ReadDeps = {}): Promise<{ code: number; out: string }> {
  const paths = deps.paths ?? PATHS();
  const now = deps.now ?? (() => new Date());
  let a: ReturnType<typeof flags>;
  try { a = flags(argv); } catch (err) { return { code: 2, out: (err as Error).message } }
  const [first, ...rest] = a.pos;
  if (first === "result") {
    const res = rest[0] ? readResult(rest[0], paths) : null;
    if (!res) return { code: 1, out: `not ready: no result for ${rest[0] ?? "(no id)"} yet; the runner takes a request within a minute and the models take a few more` };
    const direct = directFor(res.request, paths);
    const ls = lists(paths);
    const checked = { ...res, answers: revalidated(res, ls) };
    if (a.f.json) return { code: 0, out: JSON.stringify(checked, null, 1) };
    const lines = [HEADER, ...indexedRows(res, ls, now(), paths.tz, direct)];
    const clash = conflicts(checked.answers, direct, paths.tz);
    if (clash.length) lines.push("", ...clash);
    const promos = promoLines(checked, ls);
    if (promos.length) lines.push("", ...promos);
    lines.push("", "Indexed, not a live read: each row is a model's report of a web search, not read by Cain; the checkout governs.");
    return { code: 0, out: lines.join("\n") };
  }
  const indexedOnly = first === "indexed";
  const address = indexedOnly ? rest[0] : first;
  if (!address) return { code: 2, out: "usage: keeper.sh store-price <product address> [--variant <id>] [--size <size>] [--product-id <id>] [--no-indexed] [--json]" };
  const size = askedSize(typeof a.f.size === "string" ? a.f.size : null);
  if (size === undefined) return { code: 2, out: "not read: the size asked isn't one of the size words (XS, S, M, L, XL, XXL, a number)" };
  const opt = { variant: typeof a.f.variant === "string" ? a.f.variant : null, productId: typeof a.f["product-id"] === "string" ? a.f["product-id"] as string : null, size };
  if (indexedOnly) {
    const p = parseAddress(address, { variant: opt.variant, productId: opt.productId });
    if (!p.ok) return { code: 1, out: p.why };
    if (!lists(paths).stores.has(p.expected.host)) return { code: 1, out: `not read: ${p.expected.host} isn't on the allowed stores` };
    const q = submitIndexed(p.expected, size, { now, paths });
    return q.ok ? { code: 0, out: `indexed lookup queued: keeper.sh store-price result ${q.id}` } : { code: 1, out: `not read: ${q.why}` };
  }
  const r = await readStore(address, opt, deps);
  const lines: string[] = [];
  let json: any;
  if (r.kind === "read") {
    const c = choose(r.expected, r.facts, size);
    lines.push(HEADER, ...c.rows.map((s: Shown) => row(r.expected, s, now(), paths.tz)));
    lines.push("", `Chose ${c.chose}. Read from the store's ${r.endpoint} in ${r.requests} request${r.requests === 1 ? "" : "s"}. Stock is what the store's website says it can ship; pickup and in-store stock aren't in the catalog.`);
    json = { status: "read", chose: c.chose, endpoint: r.endpoint, rows: c.rows };
  } else {
    lines.push(HEADER, `${r.expected ? `${r.expected.handle}${r.expected.variant_id ? ` variant ${r.expected.variant_id}` : ""}` : "(address)"} | ${r.expected?.host ?? ""} | ${r.why} | | | `);
    json = { status: "not read", why: r.why };
    if (r.fallback && r.expected && !a.f["no-indexed"]) {
      const q = submitIndexed(r.expected, size, { now, paths });
      lines.push("", q.ok ? `Indexed lookup queued through the review runner: keeper.sh store-price result ${q.id} in a few minutes.` : `The indexed lookup wasn't queued: ${q.why}.`);
      json.indexed = q.ok ? q.id : null;
    }
  }
  return { code: r.kind === "read" ? 0 : 1, out: a.f.json ? JSON.stringify(json, null, 1) : lines.join("\n") };
}

// keeper.sh store-host: the allowed stores list (and its retailer lines), Cain's own file.
export function hostCmd(argv: string[], paths = PATHS()): { code: number; out: string } {
  const [a, b] = argv;
  if (a === "list") {
    let t: string | null = null; try { t = readFileSync(paths.list, "utf8"); } catch { /* none */ }
    return { code: 0, out: [...[...storesOnly(t)].sort(), ...[...readRetailers(t)].sort().map((h) => `retailer ${h}`)].join("\n") };
  }
  const retailer = a === "retailer";
  const raw = retailer ? b : a;
  const h = plainHost(raw ?? "");
  if (!h) return { code: 2, out: "A host is a plain name like shop.example.com: no scheme, path, port or punycode." };
  if (isAmazonHost(h)) return { code: 2, out: "Amazon is refused in code; it can't be added." };
  mkdirSync(dirname(paths.list), { recursive: true });
  appendFileSync(paths.list, `${retailer ? "retailer " : ""}${h}\n`);
  return { code: 0, out: `Added ${retailer ? "retailer " : ""}${h}${retailer ? "" : ": its catalog may be read (https only, this exact host)"}.` };
}

if (import.meta.main) {
  const [cmd, ...rest] = process.argv.slice(2);
  const r = cmd === "host" ? hostCmd(rest) : cmd === "read" ? await main(rest) : { code: 2, out: "usage: read.ts read|host ..." };
  console.log(r.out);
  process.exit(r.code);
}
