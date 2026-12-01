// keeper.sh store-price: what one item costs at one store right now, and whether the store's site takes an
// order for it, from the store's own catalog JSON (Shopify's public products endpoints), with the time it
// was read. No browser, no sign-in, no key. Run as Cain, never as root. A store that refuses or fails is
// reported as "not read: <fixed reason>", never filled in from anywhere else.
//
// The allowed-hosts list and the daily read caps bound where this reader goes and keep it polite to stores.
// They are not a limit against Cain, who can already make https requests as his own user.
//
//   store-price <product address> [--variant <id>] [--size <size>] [--product-id <id>] [--json]
//   store-host <host> | store-host list
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { lookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { dirname } from "node:path";
import {
  BACKOFF_FIRST_MS, BACKOFF_MAX_MS, DAILY_READS_PER_STORE, HEADER, MAX_READS_PER_CALL, PRODUCTS_PAGES,
  NOT_CONFIRMED_WHY, NO_ROBOTS, askedSize, choose, factsFrom, findProduct, isAmazonHost, isPublicAddress, optionNames, pageOffers, parseAddress,
  parseRobots, plainHost, readStoreList, robotsDisallows, row, waistInseamNamed,
  type Endpoint, type Expected, type Facts, type PageOffers, type Robots, type Shown,
} from "./core.ts";

export const VERSION = "0.20.3";

// What every request sends (Cain 0.20.3). The first version's "accept: application/json" with a user agent of its
// own invented form was turned away (HTTP 429) by Shopify's edge at the first request. This is still honest:
// the user agent names the reader in the "compatible" form well-behaved crawlers use, with where it comes from,
// and never claims to be a browser. The accept header is the one Shopify's own storefront scripts send for its
// .js endpoints, which suits the .json ones too.
export const REQUEST_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  accept: "application/json, text/javascript, */*; q=0.01",
  "accept-language": "en-US,en;q=0.8",
  "user-agent": `Mozilla/5.0 (compatible; CainStoreReader/${VERSION}; +https://github.com/HyndeSyte/harness)`,
});
export const MAX_BODY = 8 * 1024 * 1024;
// RFC 9309: a robots.txt over 500 KB isn't parsed (round 2 of 0.20.3's review: it leaves the store unread this call).
export const ROBOTS_MAX_BODY = 500 * 1024;
export const PATHS = (env: Record<string, string | undefined> = process.env) => ({
  // The allowed stores live beside Cain's other list, the gate's cited hosts (/data/work/link-hosts.txt).
  list: env.STORE_HOSTS ?? "/data/work/store-hosts.txt",
  state: env.STORE_STATE ?? "/data/work/store-read-state.json",
  tz: env.CHECKIN_TZ ?? "America/New_York",
});

// robots is for the day only (round 1 of 0.20.3's review): a new day starts without it, and only a robots.txt that
// was read (or a 4xx, which allows everything) is kept. The page's currency is never kept past one call (round 2):
// an earlier page can't label a later price.
export type HostState = {
  day: string; reads: number; held_until: string | null; strikes: number; endpoint: Endpoint | null;
  robots?: Robots | null;
};
export type State = { format: 1; hosts: Record<string, HostState> };

// What a host resolves to. It is asked once per request and per redirect hop; every answer must be public
// (core.ts isPublicAddress), and the connection then goes only to one of those addresses.
export type Resolver = (host: string) => Promise<string[]>;
export const dnsResolve: Resolver = async (host) => (await lookup(host, { all: true, verbatim: true })).map((a) => a.address);

// ---- the pinned connection (round 2) ----------------------------------------------------------------

// One GET to one checked address. The transport never resolves the name itself: its lookup hands back only
// the addresses given, which the caller already checked are public. TLS is to the original host name (SNI
// and the certificate check) and the Host header is that name. No agent is shared and no proxy variable is
// read: node:https doesn't honor HTTPS_PROXY and the like, and nothing here passes one in. Once the socket is
// connected, and before a byte of the request is sent, its remote address must be one of the given addresses
// and public; otherwise the request is destroyed unsent.
export type Answer = { status: number; headers: Record<string, string | undefined>; text: string; tooBig?: boolean };
export type TransportRequest = { host: string; path: string; addrs: string[]; timeoutMs: number; headers: Record<string, string>; maxBytes?: number };
export type Transport = (o: TransportRequest) => Promise<Answer>;
export class TransportError extends Error { constructor(readonly kind: "timeout" | "network" | "address", m: string) { super(m); } }

const bare = (a: string) => a.replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, "").toLowerCase();
// Tests only hand in a port, a CA and the public check, to reach a local server; the reader uses the defaults.
export function pinnedHttps(t: { port?: number; ca?: string | Buffer; isPublic?: (ip: string) => boolean } = {}): Transport {
  const isPublic = t.isPublic ?? isPublicAddress;
  return (o) => new Promise<Answer>((resolve, reject) => {
    const addrs = o.addrs.filter((a) => isIP(a) && isPublic(a));
    if (!addrs.length || addrs.length !== o.addrs.length) return reject(new TransportError("address", "an address handed in isn't public"));
    const pinned = (_h: string, opts: any, cb: any) => {
      const fam = (a: string) => (isIP(a) === 6 ? 6 : 4);
      if (typeof opts === "function") { cb = opts; opts = {}; }
      if (opts?.all) cb(null, addrs.map((a) => ({ address: a, family: fam(a) })));
      else cb(null, addrs[0], fam(addrs[0]));
    };
    let settled = false;
    const fail = (e: TransportError) => { if (!settled) { settled = true; clearTimeout(timer); req.destroy(); reject(e); } };
    const req = httpsRequest({
      host: o.host, port: t.port ?? 443, path: o.path, method: "GET", servername: o.host, lookup: pinned as any, agent: false,
      headers: { ...o.headers, host: o.host }, ...(t.ca ? { ca: t.ca } : {}),
    });
    const timer = setTimeout(() => fail(new TransportError("timeout", "timed out")), o.timeoutMs);
    req.on("socket", (s: any) => {
      const check = () => {
        const remote = bare(String(s.remoteAddress ?? ""));
        if (!addrs.map(bare).includes(remote) || !isPublic(remote)) return fail(new TransportError("address", "connected to an address that wasn't checked"));
        req.end();
      };
      if (s.connecting === false && s.remoteAddress) check(); else s.once(s.encrypted ? "secureConnect" : "connect", check);
    });
    req.on("error", () => fail(new TransportError("network", "network error")));
    req.on("response", (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (d: Buffer) => {
        size += d.length;
        if (size > (o.maxBytes ?? MAX_BODY)) { if (!settled) { settled = true; clearTimeout(timer); req.destroy(); resolve({ status: res.statusCode ?? 0, headers: {}, text: "", tooBig: true }); } return; }
        chunks.push(d);
      });
      res.on("end", () => {
        if (settled) return;
        settled = true; clearTimeout(timer);
        const h: Record<string, string | undefined> = {};
        // No cookie jar: a Set-Cookie is dropped here, and no request ever sends a cookie.
        for (const [k, v] of Object.entries(res.headers)) if (k.toLowerCase() !== "set-cookie") h[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : v;
        resolve({ status: res.statusCode ?? 0, headers: h, text: Buffer.concat(chunks).toString("utf8") });
      });
      res.on("error", () => fail(new TransportError("network", "the answer was cut off")));
    });
  });
}

export function readState(path: string): State {
  try {
    const j = JSON.parse(readFileSync(path, "utf8"));
    if (j?.format === 1 && j.hosts && typeof j.hosts === "object") return { format: 1, hosts: j.hosts };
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

// A Retry-After header, in seconds from now: delta seconds or an HTTP date. Anything else, or a time already
// past, is none.
export function retryAfterSeconds(v: string | undefined, now: Date): number | null {
  const t = (v ?? "").trim();
  if (!t) return null;
  if (/^\d{1,9}$/.test(t)) return Number(t) > 0 ? Number(t) : null;
  const d = Date.parse(t);
  if (!Number.isFinite(d)) return null;
  const s = Math.ceil((d - now.getTime()) / 1000);
  return s > 0 ? s : null;
}

// One request's outcome. path is the final path (and query) the answer came from, after any redirect.
type Got =
  | { kind: "ok"; body: unknown; text: string; host: string; path: string; allowAll?: true }
  | { kind: "refused"; why: string; hold: boolean; retryAfterS: number | null }
  | { kind: "stop"; why: string };
// What a request expects back: catalog JSON, robots.txt (RFC 9309's status rules), or the product page's HTML.
type Want = "json" | "robots" | "html";

export type ReadOutcome =
  | { kind: "read"; expected: Expected; facts: Facts[]; endpoint: Endpoint; requests: number; currencyFrom: "product page" | null; currencyWhy: string | null; wlNamed: boolean }
  | { kind: "refused"; expected?: Expected; why: string; requests: number };

// The fixed reasons a store's refusal or failure is reported with (round 2): never a guess, never filled in.
export const NOT_READ = {
  refused: "not read: refused",
  // The store turned the read away (Cain 0.20.3): said as the store's refusal, not as a limit of the reader's.
  rateLimited: "not read: the store refused the read (rate limited)",
  challenge: "not read: challenge",
  notFound: "not read: not found",
  badAnswer: "not read: bad answer",
  noAnswer: "not read: no answer",
  robots: "not read: the store's robots.txt disallows it",
  robotsUnread: "not read: the store's robots.txt couldn't be read",
} as const;
// What one read costs at most before any fallback (round 2): robots.txt when it isn't known today, product.js, and
// the product page for the currency. The whole of it must fit both caps before the first request, or nothing is read.
export function budgetRefusal(host: string, reads: number, robotsKnown: boolean): string | null {
  const steps = [...(robotsKnown ? [] : ["robots.txt"]), "product.js", "the product page"];
  if (steps.length > MAX_READS_PER_CALL) return `not read: a call makes at most ${MAX_READS_PER_CALL} requests, and a read needs ${steps.length}`;
  if (reads >= DAILY_READS_PER_STORE) return `not read: the daily cap of ${DAILY_READS_PER_STORE} reads for ${host} is reached`;
  const left = DAILY_READS_PER_STORE - reads;
  if (steps.length > left) return `not read: the daily cap of ${DAILY_READS_PER_STORE} reads for ${host} leaves ${left}, and a read needs ${steps.length} (${steps.join(", ")})`;
  return null;
}

export type ReadDeps = { transport?: Transport; now?: () => Date; paths?: ReturnType<typeof PATHS>; timeoutMs?: number; resolve?: Resolver };

// The checks every address gets before its host is resolved: the first request's and each redirect target's.
function addressRefusal(u: URL, host: string, list: Set<string>): string | null {
  if (isAmazonHost(u.hostname)) return "not read: the store redirected to Amazon, which is refused in code";
  if (u.protocol !== "https:") return "not read: the store redirected to an address that isn't https";
  const h = plainHost(u.hostname);
  if (h !== host) return `not read: the store redirected to another host (${h ?? "not a plain name"})`;
  if (!list.has(h)) return `not read: ${h} isn't on the allowed stores`;
  if (u.port !== "" && u.port !== "443") return "not read: the store redirected to a port other than 443";
  if (u.username || u.password) return "not read: the store redirected to an address with a user name";
  return null;
}

// The whole direct read for one product at one store.
export async function readStore(address: string, o: { variant?: string | null; productId?: string | null; size?: string | null }, deps: ReadDeps = {}): Promise<ReadOutcome> {
  const paths = deps.paths ?? PATHS();
  const now = deps.now ?? (() => new Date());
  const transport = deps.transport ?? pinnedHttps();
  const resolve = deps.resolve ?? dnsResolve;
  const p = parseAddress(address, { variant: o.variant ?? null, productId: o.productId ?? null });
  if (!p.ok) return { kind: "refused", why: p.why, requests: 0 };
  const e = p.expected;
  let listText: string | null = null;
  try { listText = readFileSync(paths.list, "utf8"); } catch { /* no list: nothing is allowed */ }
  const list = readStoreList(listText);
  if (!list.has(e.host)) return { kind: "refused", expected: e, why: `not read: ${e.host} isn't on the allowed stores (keeper.sh store-host ${e.host} adds it)`, requests: 0 };

  const state = readState(paths.state);
  const today = dayOf(now(), paths.tz);
  const hs: HostState = state.hosts[e.host] && state.hosts[e.host].day === today ? state.hosts[e.host]
    : { day: today, reads: 0, held_until: state.hosts[e.host]?.held_until ?? null, strikes: state.hosts[e.host]?.strikes ?? 0, endpoint: state.hosts[e.host]?.endpoint ?? null };
  state.hosts[e.host] = hs;
  delete (hs as any).currency;       // a day cache of the page's currency from before round 2 is never used
  const save = () => { try { writeState(paths.state, state); } catch { /* the read still answers */ } };
  if (hs.held_until && Date.parse(hs.held_until) > now().getTime()) {
    return { kind: "refused", expected: e, why: `not read: the store refused an earlier read, so the reader leaves it alone until ${new Date(hs.held_until).toLocaleTimeString("en-US", { timeZone: paths.tz, hour: "numeric", minute: "2-digit" })}`, requests: 0 };
  }
  const over = budgetRefusal(e.host, hs.reads, !!hs.robots);
  if (over) return { kind: "refused", expected: e, why: over, requests: 0 };

  let requests = 0;
  // One request, made once and never retried. For it and every redirect hop: the address checks first (https,
  // the same host, on the list, port 443, no user name), then robots.txt (once it's read: every path but its
  // own), then the host is resolved once, every answer must be public, and the connection goes only to those
  // addresses (pinnedHttps). No cookie is sent and none is kept.
  const get = async (path: string, want: Want): Promise<Got> => {
    let u = new URL(`https://${e.host}${path}`);
    for (let hop = 0; hop < (want === "robots" ? 6 : 3); hop++) {
      const bad = addressRefusal(u, e.host, list);
      if (bad) return { kind: "stop", why: bad };
      if (hs.robots && robotsDisallows(hs.robots, `${u.pathname}${u.search}`)) return { kind: "stop", why: NOT_READ.robots };
      const host = plainHost(u.hostname)!;
      let addrs: string[] = [];
      try { addrs = await resolve(host); } catch { return { kind: "stop", why: "not read: the store's host doesn't resolve" }; }
      if (!addrs.length) return { kind: "stop", why: "not read: the store's host doesn't resolve" };
      if (addrs.some((a) => !isPublicAddress(a))) return { kind: "stop", why: "not read: the store's host resolves to an address that isn't public" };
      if (requests >= MAX_READS_PER_CALL) return { kind: "stop", why: `not read: a call makes at most ${MAX_READS_PER_CALL} requests` };
      if (hs.reads >= DAILY_READS_PER_STORE) return { kind: "stop", why: `not read: the daily cap of ${DAILY_READS_PER_STORE} reads for ${e.host} is reached` };
      requests++; hs.reads++; save();
      let r: Answer;
      try {
        r = await transport({ host, path: `${u.pathname}${u.search}`, addrs, timeoutMs: deps.timeoutMs ?? 15_000,
          headers: { ...REQUEST_HEADERS }, ...(want === "robots" ? { maxBytes: ROBOTS_MAX_BODY } : {}) });
      } catch (err) {
        if (err instanceof TransportError && err.kind === "address") return { kind: "stop", why: "not read: the connection went to an address that wasn't checked" };
        return { kind: "stop", why: NOT_READ.noAnswer };
      }
      if (r.status >= 300 && r.status < 400) {
        try { u = new URL(r.headers["location"] ?? "", u); } catch { return { kind: "stop", why: "not read: the store redirected to an address that can't be read" }; }
        continue;
      }
      // A Retry-After counts on every refusal, whatever was asked for: the hold is the longer of it and the
      // reader's own backoff. A 403 holds only when the store gave one.
      const retryAfterS = retryAfterSeconds(r.headers["retry-after"], now());
      const at = `${u.pathname}${u.search}`;
      // robots.txt by RFC 9309: a 2xx is parsed; a 4xx other than 429 means no rules (everything allowed); a 429, a
      // challenge, a 5xx or a body over 500 KB leaves it unread (the caller then reads nothing more this call).
      if (want === "robots") {
        if (r.status === 429) return { kind: "refused", why: NOT_READ.rateLimited, hold: true, retryAfterS };
        if (r.headers["cf-mitigated"] === "challenge" || r.status === 503) return { kind: "refused", why: NOT_READ.challenge, hold: true, retryAfterS };
        if (r.status >= 500) return { kind: "stop", why: "not read: the store's server failed" };
        if (r.status >= 400) return { kind: "ok", body: null, text: "", host, path: at, allowAll: true };
        if (r.status < 200 || r.status > 299) return { kind: "stop", why: NOT_READ.badAnswer };
        if (r.tooBig || Buffer.byteLength(r.text, "utf8") > ROBOTS_MAX_BODY) return { kind: "stop", why: "not read: it is over 500 KB" };
        return { kind: "ok", body: null, text: r.text, host, path: at };
      }
      if (r.status === 403) return { kind: "refused", why: NOT_READ.refused, hold: retryAfterS !== null, retryAfterS };
      if (r.status === 429) return { kind: "refused", why: NOT_READ.rateLimited, hold: true, retryAfterS };
      if (r.headers["cf-mitigated"] === "challenge" || r.status === 503) return { kind: "refused", why: NOT_READ.challenge, hold: true, retryAfterS };
      if (r.status === 404 || r.status === 410) return { kind: "stop", why: NOT_READ.notFound };
      if (r.status !== 200 || r.tooBig) return { kind: "stop", why: NOT_READ.badAnswer };
      if (want === "html") return { kind: "ok", body: null, text: r.text, host, path: at };
      const ct = (r.headers["content-type"] ?? "").toLowerCase();
      const looksHtml = /^\s*</.test(r.text) || ct.includes("text/html");
      if (looksHtml) return { kind: "refused", why: NOT_READ.challenge, hold: true, retryAfterS };
      try { return { kind: "ok", body: JSON.parse(r.text), text: "", host, path: at }; } catch { return { kind: "stop", why: NOT_READ.badAnswer }; }
    }
    return { kind: "stop", why: "not read: the store redirected too many times" };
  };
  const hold = (retryAfterS: number | null) => {
    hs.strikes = Math.min(hs.strikes + 1, 10);
    const back = Math.min(BACKOFF_MAX_MS, Math.max((retryAfterS ?? 0) * 1000, BACKOFF_FIRST_MS * 2 ** (hs.strikes - 1)));
    hs.held_until = new Date(now().getTime() + back).toISOString();
    save();
  };

  // robots.txt first, once a store a day (round 1 of 0.20.3's review), counted like any read, by RFC 9309 (round 2):
  // a 2xx is parsed and kept for the day; a 4xx other than 429 means no rules, kept for the day too. A 429, a 5xx, a
  // timeout, a redirect to another host or a body over 500 KB disallows everything for this call, and nothing is
  // kept, so the next call tries again. A refusal (429, a challenge) also holds the store as any read does.
  if (!hs.robots) {
    const r = await get("/robots.txt", "robots");
    if (r.kind === "refused") { if (r.hold) hold(r.retryAfterS); return { kind: "refused", expected: e, why: r.why, requests }; }
    if (r.kind === "stop") return { kind: "refused", expected: e, why: `${NOT_READ.robotsUnread} (${r.why.replace(/^not read: /, "")})`, requests };
    hs.robots = r.allowAll ? NO_ROBOTS : parseRobots(r.text);
    save();
  }

  // The product page, for the currency of product.js prices (rounds 1 and 2): at the same scheme, host and locale
  // path the product read ended at, read at most once in a call and never kept past it. A refusal holds the store
  // as any read does; nothing is ever guessed.
  const pages = new Map<string, { page: PageOffers } | { why: string }>();
  const pageFor = async (finalPath: string): Promise<{ page: PageOffers } | { why: string }> => {
    const m = finalPath.match(new RegExp(`^((?:/[a-z]{2}(?:-[a-z0-9]{2,4})?)?)/products/${e.handle}\\.js$`));
    if (!m) return { why: "the product read was redirected to an address whose locale can't be matched" };
    const loc = m[1];
    const known = pages.get(loc);
    if (known) return known;
    const page = `${loc}/products/${e.handle}`;
    const c = await get(page, "html");
    let out: { page: PageOffers } | { why: string };
    if (c.kind === "refused") { if (c.hold) hold(c.retryAfterS); out = { why: `the store's product page wasn't read (${c.why.replace(/^not read: /, "")})` }; }
    else if (c.kind === "stop") out = { why: c.why === NOT_READ.robots ? "the store's robots.txt disallows its product page" : `the store's product page wasn't read (${c.why.replace(/^not read: /, "")})` };
    else if (c.path !== page) out = { why: "the store's product page answered at another address" };
    else {
      const p = pageOffers(c.text);
      out = p.currency ? { page: p } : { why: p.why ?? "the store's product page didn't state its currency" };
    }
    pages.set(loc, out);
    return out;
  };

  // Which endpoints answer isn't assumed: the product's own JSON (.js, then .json), the collection's
  // products.json when the address names one, then the store's products.json, page by page. The one that
  // answered last time at this store goes first. A 404 moves on to the next endpoint.
  const order: { ep: Endpoint; path: (page: number) => string; pages: number }[] = [
    { ep: "product.js", path: () => `/products/${e.handle}.js`, pages: 1 },
    { ep: "product.json", path: () => `/products/${e.handle}.json`, pages: 1 },
    ...(e.collection ? [{ ep: "collection products.json" as Endpoint, path: (n: number) => `/collections/${e.collection}/products.json?limit=250&page=${n}`, pages: PRODUCTS_PAGES }] : []),
    { ep: "products.json", path: (n: number) => `/products.json?limit=250&page=${n}`, pages: PRODUCTS_PAGES },
  ];
  if (hs.endpoint) order.sort((a, b) => (a.ep === hs.endpoint ? -1 : b.ep === hs.endpoint ? 1 : 0));
  let robotsSkipped = false;
  for (const step of order) {
    for (let page = 1; page <= step.pages; page++) {
      const g = await get(step.path(page), "json");
      if (g.kind === "refused") {
        if (g.hold) hold(g.retryAfterS);
        return { kind: "refused", expected: e, why: g.why, requests };
      }
      if (g.kind === "stop") {
        if (g.why === NOT_READ.notFound) break;      // the next endpoint
        if (g.why === NOT_READ.robots) { robotsSkipped = true; break; }   // robots.txt disallows it: the next endpoint
        return { kind: "refused", expected: e, why: g.why, requests };
      }
      const f = findProduct(g.body, step.ep, e.handle);
      if (!f.shape) return { kind: "refused", expected: e, why: NOT_READ.badAnswer, requests };
      if (!f.found) {
        const list = (g.body as any)?.products;
        if (Array.isArray(list) && list.length >= 250) continue;   // the next page
        break;
      }
      let facts = factsFrom(f.found, step.ep, g.host, now());
      if (!facts.ok) return { kind: "refused", expected: e, why: facts.why, requests };
      hs.strikes = 0; hs.held_until = null; hs.endpoint = step.ep;
      save();
      // product.js states no currency. The same store's product page states it (round 1 of 0.20.3's review), taken
      // only for a variant whose page amount agrees with product.js's (round 2), inside the same caps and checks.
      let currencyFrom: "product page" | null = null, currencyWhy: string | null = null;
      if (step.ep === "product.js" && facts.facts.some((x) => x.currency === null)) {
        const c = await pageFor(g.path);
        if ("page" in c) {
          const again = factsFrom(f.found, step.ep, g.host, now(), c.page);
          if (again.ok) {
            const before = facts.facts;
            facts = again;
            if (again.facts.some((x, i) => x.currency !== null && before[i].currency === null)) currencyFrom = "product page";
            if (again.facts.some((x) => x.currency_unconfirmed)) {
              currencyWhy = `${NOT_CONFIRMED_WHY} (${c.page.offers.some((o) => o.amount !== null) ? "the product page's price didn't match product.js" : "the product page gave no price"})`;
            }
          } else currencyWhy = again.why.replace(/^not read: /, "");
        } else currencyWhy = c.why;
      }
      return { kind: "read", expected: e, facts: facts.facts, endpoint: step.ep, requests, currencyFrom, currencyWhy, wlNamed: waistInseamNamed(optionNames(f.found.options)) };
    }
  }
  return { kind: "refused", expected: e, why: robotsSkipped ? NOT_READ.robots : NOT_READ.notFound, requests };
}

// ---- the command --------------------------------------------------------------------------------------

function flags(argv: string[]): { pos: string[]; f: Record<string, string | true> } {
  const pos: string[] = [], f: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") f.json = true;
    else if (["--variant", "--size", "--product-id"].includes(a)) { f[a.slice(2)] = argv[++i] ?? ""; }
    else if (a.startsWith("--")) throw new Error(`unknown flag ${a}`);
    else pos.push(a);
  }
  return { pos, f };
}

export async function main(argv: string[], deps: ReadDeps = {}): Promise<{ code: number; out: string }> {
  const paths = deps.paths ?? PATHS();
  const now = deps.now ?? (() => new Date());
  let a: ReturnType<typeof flags>;
  try { a = flags(argv); } catch (err) { return { code: 2, out: (err as Error).message } }
  const [address, extra] = a.pos;
  if (!address || extra !== undefined) return { code: 2, out: "usage: keeper.sh store-price <product address> [--variant <id>] [--size <size>] [--product-id <id>] [--json]" };
  const size = askedSize(typeof a.f.size === "string" ? a.f.size : null);
  if (size === undefined) return { code: 2, out: "not read: the size asked isn't one of the size words (XS, S, M, L, XL, XXL, a number, or waist x inseam such as 32x32)" };
  const opt = { variant: typeof a.f.variant === "string" ? a.f.variant : null, productId: typeof a.f["product-id"] === "string" ? a.f["product-id"] as string : null, size };
  const r = await readStore(address, opt, deps);
  const lines: string[] = [];
  let json: any;
  if (r.kind === "read") {
    const c = choose(r.expected, r.facts, size, { wlNamed: r.wlNamed });
    // Several variants in the size asked: each row names its other option values instead of one being picked.
    const withOthers = size !== null && c.rows.length > 1;
    lines.push(HEADER, ...c.rows.map((s: Shown) => row(r.expected, s, now(), paths.tz, withOthers)));
    // The footer speaks of the rows shown: the page's currency only when a row shown carries one from it, and "could
    // not be confirmed" only when a row shown is unconfirmed.
    const shown = c.rows.map((x: Shown) => x.facts).filter((f): f is Facts => !!f);
    const from = r.currencyFrom !== null && shown.some((f) => f.currency !== null);
    const why = r.currencyWhy !== null && (!r.currencyWhy.startsWith(NOT_CONFIRMED_WHY) || shown.some((f) => f.currency_unconfirmed)) ? r.currencyWhy : null;
    const cur = `${from ? ` Currency as the store's ${r.currencyFrom} states it.` : ""}${why ? ` No currency${from ? " for some variants" : ""}: ${why}.` : ""}`;
    lines.push("", `Chose ${c.chose}. Read from the store's ${r.endpoint} in ${r.requests} request${r.requests === 1 ? "" : "s"}.${cur} Stock is what the store's website says it can ship; pickup and in-store stock aren't in the catalog.`);
    json = { status: "read", chose: c.chose, endpoint: r.endpoint, currency_from: from ? r.currencyFrom : null, currency_why: why, rows: c.rows };
  } else {
    lines.push(HEADER, `${r.expected ? `${r.expected.handle}${r.expected.variant_id ? ` variant ${r.expected.variant_id}` : ""}` : "(address)"} | ${r.expected?.host ?? ""} | ${r.why} | | | `);
    json = { status: "not read", why: r.why };
  }
  return { code: r.kind === "read" ? 0 : 1, out: a.f.json ? JSON.stringify(json, null, 1) : lines.join("\n") };
}

// keeper.sh store-host: the allowed stores list, Cain's own file.
export function hostCmd(argv: string[], paths = PATHS()): { code: number; out: string } {
  const [a] = argv;
  if (a === "list") {
    let t: string | null = null; try { t = readFileSync(paths.list, "utf8"); } catch { /* none */ }
    return { code: 0, out: [...readStoreList(t)].sort().join("\n") };
  }
  const h = plainHost(a ?? "");
  if (!h || argv.length !== 1) return { code: 2, out: "A host is a plain name like shop.example.com: no scheme, path, port or punycode." };
  if (isAmazonHost(h)) return { code: 2, out: "Amazon is refused in code; it can't be added." };
  mkdirSync(dirname(paths.list), { recursive: true });
  appendFileSync(paths.list, `${h}\n`);
  return { code: 0, out: `Added ${h}: its catalog may be read (https only, this exact host).` };
}

if (import.meta.main) {
  const [cmd, ...rest] = process.argv.slice(2);
  const r = cmd === "host" ? hostCmd(rest) : cmd === "read" ? await main(rest) : { code: 2, out: "usage: read.ts read|host ..." };
  console.log(r.out);
  process.exit(r.code);
}
