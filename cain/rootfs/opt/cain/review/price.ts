// The indexed price lookup (Cain 0.20.1): the store reader's fallback when a store refuses the direct
// read. Cain (his own user) leaves a request in /data/price-inbox with keeper.sh store-price; the review
// runner, which holds the Gemini and Perplexity keys as root, takes it at its next tick, as it takes review
// briefs. It asks Gemini with Google Search grounding, then Perplexity (sonar), one after the other, for the
// same fields of exactly that product and variant, through their plain HTTP APIs only: no shell, no files,
// no agent. It keeps only the structured fields that pass ../store/indexed.ts, and writes the result to
// /data/price-queue (root:cain, his to read) under an id of its own.
//
// Round 1 of the outside review:
// - OpenAI is out of this path. The Codex seat is an agent that can run commands, and the runner is root:
//   page text read through live web search could steer it to read the runner's keys and sign-ins. OpenAI
//   comes back only through openaiResponsesPrice below, a disabled hook (see its note).
// - Root's intake of the inbox opens each file with O_NOFOLLOW and O_NONBLOCK, checks the opened descriptor
//   (a regular file, one link, Cain's uid, at most 2 KB), reads at most 2 KB and one byte, and takes only a
//   closed schema; at most 20 requests wait. Every refusal is a fixed code, and nothing from the file names
//   what root writes.
// - Caps that hold: under a lock on the spend ledger, each provider's worst-case cost is reserved before the
//   call and settled after it. A ledger that can't be read or locked refuses the lookup. Providers are asked
//   in sequence, and the caps and the owner's Stop are checked again before each.
//
// Caps in code, per lookup, per day and per month, in the runner's spend ledger (review-spend.json, the
// "price-core" entry beside the months, label core); each seat's spend also counts in its own monthly row,
// so the review caps and the security watch see it. A refusal by the usage guard, Dane's Stop, the cap's
// self-check, or a cap reached ends as "not read: research held".
import { closeSync, constants, fstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { CAIN_UID, readOwned } from "../owned.ts";
import { pathOf } from "../capfiles.ts";
import { guard } from "../guard.ts";
import { SeatError, estimate, loadTerms, outbound, tokenCost, PERPLEXITY_SEARCH_USD, type Brief, type SeatName } from "./core.ts";
import { postJson, modelLabel, type Fetch } from "./seats/common.ts";
import { readRetailers, storesOnly } from "../store/core.ts";
import { MAX_REQUEST_BYTES, MAX_WAITING, PRICE_SCHEMA, REQUEST_NAME, jsonFromText, parseRequest, pricePrompt, validateAnswer, conflicts,
  type ModelAnswer, type ModelName, type PriceRequest, type PriceResult } from "../store/indexed.ts";

export const PRICE_CAPS = { callUsd: 0.25, dayUsd: 1.5, monthUsd: 8, dayCalls: 15, monthCalls: 150 } as const;
export const PRICE_LEDGER_KEY = "price-core";
export const GEMINI_GROUNDING_USD = 0.035;    // the most one grounded Gemini request is billed for its search, reserved in full
const GEMINI_MAX_OUT = 8_192;
const PERPLEXITY_MAX_OUT = 4_000;
const TIMEOUT_MS: Record<ModelName, number> = { Gemini: 120_000, OpenAI: 120_000, Perplexity: 120_000 };
export const ORDER: readonly ModelName[] = ["Gemini", "Perplexity", "OpenAI"];   // one after the other, never in parallel
export const MAX_RESULTS = 200;              // results kept in the queue; the oldest go first
export const HELD_STALE_MS = 3_600_000;      // a reservation never settled (the runner stopped) counts at its worst case after this

export const pricePaths = (env: Record<string, string | undefined> = process.env) => ({
  inbox: pathOf("PRICE_INBOX", "/data/price-inbox", env),
  queue: pathOf("PRICE_QUEUE", "/data/price-queue", env),
  list: pathOf("STORE_HOSTS", "/data/work/store-hosts.txt", env),
});

// One model's raw answer: its JSON and what it cost. searched: whether it really searched the web.
export type PriceAsk = { req: PriceRequest; signal: AbortSignal; day: string };
export type PriceRaw = { model_id: string; raw: unknown; cost_usd: number; searches: number; searched: boolean };
export type PriceSeat = (a: PriceAsk) => Promise<PriceRaw>;
export type PriceSeats = Partial<Record<ModelName, PriceSeat>>;
const SEAT_OF: Record<ModelName, SeatName> = { Gemini: "gemini", OpenAI: "openai", Perplexity: "perplexity" };

// ---- the seats -----------------------------------------------------------------------------------------

export function geminiPrice(o: { key: string; model: string; base?: string; fetch?: Fetch }): PriceSeat {
  const base = o.base ?? "https://generativelanguage.googleapis.com";
  return async ({ req, signal, day }) => {
    const p = pricePrompt(req);
    // Grounding on; the JSON shape is asked in words (grounding with a response schema isn't relied on).
    const body = { systemInstruction: { parts: [{ text: p.system }] }, contents: [{ role: "user", parts: [{ text: p.user }] }],
      tools: [{ googleSearch: {} }], generationConfig: { maxOutputTokens: GEMINI_MAX_OUT } };
    const j = await postJson(o.fetch ?? fetch, `${base}/v1beta/models/${encodeURIComponent(o.model)}:generateContent`, { "x-goog-api-key": o.key }, body, signal, [o.key]);
    const cand = j?.candidates?.[0];
    const text = (cand?.content?.parts ?? []).filter((x: any) => typeof x?.text === "string" && !x.thought).map((x: any) => x.text).join("");
    const u = j?.usageMetadata ?? {};
    const searches = (cand?.groundingMetadata?.webSearchQueries ?? []).length;
    const cost = tokenCost(o.model, day, Number(u.promptTokenCount ?? 0) + Number(u.toolUsePromptTokenCount ?? 0), Number(u.candidatesTokenCount ?? 0) + Number(u.thoughtsTokenCount ?? 0))
      + (searches > 0 ? GEMINI_GROUNDING_USD : 0);
    return { model_id: modelLabel(o.model, j?.modelVersion), raw: jsonFromText(text), cost_usd: cost, searches, searched: searches > 0 };
  };
}

export function perplexityPrice(o: { key: string; model: string; base?: string; fetch?: Fetch }): PriceSeat {
  const base = o.base ?? "https://api.perplexity.ai";
  return async ({ req, signal, day }) => {
    const p = pricePrompt(req);
    const body = { model: o.model, input: p.user, instructions: p.system, tools: [{ type: "web_search" }], max_output_tokens: PERPLEXITY_MAX_OUT,
      response_format: { type: "json_schema", json_schema: { name: "price", schema: PRICE_SCHEMA } } };
    const j = await postJson(o.fetch ?? fetch, `${base}/v1/agent`, { authorization: `Bearer ${o.key}` }, body, signal, [o.key]);
    let text = typeof j?.output_text === "string" ? j.output_text : "";
    if (!text) for (const item of j?.output ?? []) if (item?.type === "message") for (const c of item.content ?? []) if (c?.type === "output_text" && typeof c.text === "string") text += c.text;
    const u = j?.usage ?? {};
    const searches = Number(u.tool_calls_details?.search_web ?? u.tool_calls_details?.web_search ?? 0);
    const billed = Number(u.cost?.total_cost);
    const cost = Number.isFinite(billed) && billed >= 0 ? billed : tokenCost(o.model, day, Number(u.input_tokens ?? 0), Number(u.output_tokens ?? 0)) + searches * PERPLEXITY_SEARCH_USD;
    // Sonar searches on every call through its web_search tool; a reported count of 0 still means it didn't.
    const reported = u.tool_calls_details !== undefined;
    return { model_id: modelLabel(o.model, j?.model), raw: jsonFromText(text), cost_usd: cost, searches, searched: reported ? searches > 0 : true };
  };
}

// OpenAI, disabled (round 1). It comes back only through OpenAI's Responses API with its built-in web_search
// tool, a plain HTTP call that can run no shell and read no files, behind an OpenAI API key option the owner
// may add to the App later. Never through the Codex seat: Codex is an agent that can run commands, the runner
// is root, and planted page text read through live web search could make it read the runner's keys and
// sign-ins. Until that option exists this returns null and no OpenAI seat is set up; a seat built here must
// also have its worst-case cost in worstCase below before it is turned on.
export function openaiResponsesPrice(_o: { key?: string | null }): PriceSeat | null {
  return null;
}

// The most one call can cost, reserved before it is made.
export function worstCase(m: ModelName, models: { gemini: string; perplexity: string }, out: ReturnType<typeof outbound>, day: string): number | null {
  if (m === "Gemini") return estimate("gemini", models.gemini, out, GEMINI_MAX_OUT, day) + GEMINI_GROUNDING_USD;
  if (m === "Perplexity") return estimate("perplexity", models.perplexity, out, PERPLEXITY_MAX_OUT, day);
  return null;   // no worst case known: never called
}

// ---- root's intake of the inbox -----------------------------------------------------------------------------

export type IntakeCode = "bad_name" | "flood" | "missing" | "symlink" | "not_regular" | "link_count" | "not_owner" | "too_large" | "unreadable" | "bad_json";
const INTAKE_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

// One request file, read the way root may read a file Cain controls: a final symlink isn't followed, a FIFO
// can't hang the runner, and only the opened descriptor is trusted.
export function readRequestFile(path: string, uid: number): { ok: true; text: string } | { ok: false; code: IntakeCode } {
  let fd: number;
  try { fd = openSync(path, INTAKE_FLAGS); }
  catch (e: any) {
    if (e?.code === "ENOENT") return { ok: false, code: "missing" };
    if (e?.code === "ELOOP" || e?.code === "EMLINK") return { ok: false, code: "symlink" };
    return { ok: false, code: "unreadable" };
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return { ok: false, code: "not_regular" };
    if (st.nlink !== 1) return { ok: false, code: "link_count" };
    if (st.uid !== uid) return { ok: false, code: "not_owner" };
    if (st.size > MAX_REQUEST_BYTES) return { ok: false, code: "too_large" };
    const buf = Buffer.alloc(MAX_REQUEST_BYTES + 1);
    let off = 0;
    while (off < buf.length) { const n = readSync(fd, buf, off, buf.length - off, off); if (n <= 0) break; off += n; }
    if (off > MAX_REQUEST_BYTES) return { ok: false, code: "too_large" };
    return { ok: true, text: buf.subarray(0, off).toString("utf8") };
  } catch { return { ok: false, code: "unreadable" }; }
  finally { try { closeSync(fd); } catch { /* closed */ } }
}

// ---- the ledger, under a lock --------------------------------------------------------------------------------

export type LedgerRow = { usd: number; calls: number };
export type Held = { usd: number; day: string; month: string; at: string };
export type PriceLedger = { months: Record<string, LedgerRow>; days: Record<string, LedgerRow>; held?: Record<string, Held> };
export class LedgerError extends Error {}

// The whole spend file, strictly: missing is empty (a new install), anything else that isn't a JSON object,
// or a price entry that isn't well formed, refuses.
export function readLedgerStrict(spendFile: string): Record<string, any> {
  let text: string;
  try { text = readFileSync(spendFile, "utf8"); }
  catch (e: any) { if (e?.code === "ENOENT") return {}; throw new LedgerError("the spend ledger can't be read"); }
  let j: any;
  try { j = JSON.parse(text); } catch { throw new LedgerError("the spend ledger can't be read"); }
  if (!j || typeof j !== "object" || Array.isArray(j)) throw new LedgerError("the spend ledger can't be read");
  const p = j[PRICE_LEDGER_KEY];
  if (p !== undefined && (!p || typeof p !== "object" || typeof p.months !== "object" || typeof p.days !== "object" || !p.months || !p.days)) throw new LedgerError("the spend ledger can't be read");
  return j;
}
export function priceEntry(all: Record<string, any>): PriceLedger {
  const p = (all[PRICE_LEDGER_KEY] ??= { months: {}, days: {} });
  p.held ??= {};
  return p;
}
// The price entry as review.sh spend shows it (not for decisions: those read it strictly, under the lock).
export function readPriceLedger(spendFile: string): PriceLedger {
  try { const j = JSON.parse(readFileSync(spendFile, "utf8"))?.[PRICE_LEDGER_KEY]; if (j?.months && j?.days) return j; } catch { /* none yet */ }
  return { months: {}, days: {} };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const LOCK_STALE_MS = 60_000;
// The ledger's lock: an exclusive create, held only for a read, a change and a write (never across a call).
// A lock older than a minute is taken over by renaming it aside first, so one contender proceeds.
export async function lockLedger(spendFile: string, tries = 40): Promise<() => void> {
  const lock = `${spendFile}.price-lock`;
  const token = randomBytes(8).toString("hex");
  for (let i = 0; i < tries; i++) {
    try {
      const fd = openSync(lock, "wx", 0o600);
      try { writeFileSync(fd, token); } finally { closeSync(fd); }
      return () => { try { if (readFileSync(lock, "utf8") === token) unlinkSync(lock); } catch { /* gone */ } };
    } catch (e: any) {
      if (e?.code !== "EEXIST") throw new LedgerError("the spend ledger can't be locked");
      try {
        if (Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS) {
          const aside = `${lock}.stale-${token}`;
          renameSync(lock, aside);
          try { unlinkSync(aside); } catch { /* gone */ }
          continue;
        }
      } catch { /* moved by another: try again */ }
      await sleep(50);
    }
  }
  throw new LedgerError("the spend ledger can't be locked");
}

// Whether another lookup fits the call caps, or why not.
export function priceCapsLeft(l: PriceLedger, month: string, day: string): string | null {
  const m = l.months[month] ?? { usd: 0, calls: 0 }, d = l.days[day] ?? { usd: 0, calls: 0 };
  if (d.calls >= PRICE_CAPS.dayCalls) return `the daily cap of ${PRICE_CAPS.dayCalls} indexed lookups is reached`;
  if (m.calls >= PRICE_CAPS.monthCalls) return `the monthly cap of ${PRICE_CAPS.monthCalls} indexed lookups is reached`;
  return null;
}
const heldSum = (l: PriceLedger, f: (h: Held) => boolean) => Object.values(l.held ?? {}).filter(f).reduce((n, h) => n + h.usd, 0);
// Whether a call that may cost up to worst fits the dollar caps, counting every reservation not yet settled.
export function dollarsLeft(l: PriceLedger, month: string, day: string, worst: number, spentThisLookup: number): string | null {
  const m = l.months[month] ?? { usd: 0, calls: 0 }, d = l.days[day] ?? { usd: 0, calls: 0 };
  if (spentThisLookup + worst > PRICE_CAPS.callUsd) return `the per-lookup cap of $${PRICE_CAPS.callUsd.toFixed(2)}`;
  if (d.usd + heldSum(l, (h) => h.day === day) + worst > PRICE_CAPS.dayUsd) return `the daily cap of $${PRICE_CAPS.dayUsd.toFixed(2)} for indexed lookups is reached`;
  if (m.usd + heldSum(l, (h) => h.month === month) + worst > PRICE_CAPS.monthUsd) return `the monthly cap of $${PRICE_CAPS.monthUsd.toFixed(2)} for indexed lookups is reached`;
  return null;
}

// What the desk needs from the runner (runner.ts implements it).
export type PriceHost = {
  now(): Date; day(): string; month(): string; tz: string;
  spendFile: string; settingsFile?: string; guardLog?: string;
  isStopped(): boolean; capOff(): string | null; terms(): string | null;
  unavailable(seat: SeatName): { kind: string; detail: string } | null;
  capCheck(seat: SeatName, b: ReturnType<typeof outbound>, spent: number): { kind: string; detail: string } | null;
  addSpend(seat: SeatName, usd: number, findings: number, searches?: number): number;
  writeLedger(all: Record<string, any>): void;
  log(m: string): void;
  models: { gemini: string; perplexity: string };
};

export class PriceDesk {
  constructor(public host: PriceHost, public seats: PriceSeats, public paths = pricePaths(), public inboxUid = CAIN_UID) {}

  lists() {
    const got = readOwned(this.paths.list, this.inboxUid, 256 * 1024);
    const t = got.ok ? got.text : null;
    return { stores: storesOnly(t), retailers: readRetailers(t) };
  }

  private refuse(code: IntakeCode | string): void { this.host.log(`a price request wasn't taken: ${code}`); }

  // The requests waiting: at most MAX_WAITING taken, in name order, each removed whatever it held. Past that,
  // every other request is refused and removed. Files being written (a leading dot) are left alone.
  async tick(): Promise<void> {
    let names: string[];
    try { names = readdirSync(this.paths.inbox).filter((n) => !n.startsWith(".")).sort(); } catch { return; }
    const good: string[] = [];
    for (const n of names) {
      if (!REQUEST_NAME.test(n)) { this.refuse("bad_name"); try { unlinkSync(join(this.paths.inbox, n)); } catch { /* not removable */ } continue; }
      good.push(n);
    }
    if (good.length > MAX_WAITING) {
      for (const n of good.slice(MAX_WAITING)) { try { unlinkSync(join(this.paths.inbox, n)); } catch { /* gone */ } }
      this.refuse(`flood (${good.length - MAX_WAITING} refused)`);
    }
    const lists = this.lists();
    for (const name of good.slice(0, MAX_WAITING)) {
      const path = join(this.paths.inbox, name);
      const got = readRequestFile(path, this.inboxUid);
      try { unlinkSync(path); } catch { /* gone */ }
      if (!got.ok) { this.refuse(got.code); continue; }
      let raw: unknown; try { raw = JSON.parse(got.text); } catch { this.refuse("bad_json"); continue; }
      const p = parseRequest(raw, lists.stores);
      if (!p.ok) { this.refuse(p.why); continue; }
      if (this.answered(p.req.id)) { this.refuse("already_answered"); continue; }
      try { this.write(await this.run(p.req, lists)); }
      catch (e) { this.refuse(e instanceof LedgerError ? "ledger" : "internal"); }
    }
  }

  // Results in the queue, by the runner's own names.
  private results(): string[] {
    try { return readdirSync(this.paths.queue).filter((n) => /^r-[0-9a-f]{16}\.json$/.test(n)); } catch { return []; }
  }
  private answered(requestId: string): boolean {
    for (const n of this.results()) {
      try { if (JSON.parse(readFileSync(join(this.paths.queue, n), "utf8"))?.request?.id === requestId) return true; } catch { /* not this one */ }
    }
    return false;
  }
  private write(r: PriceResult): void {
    const dir = this.paths.queue;
    mkdirSync(dir, { recursive: true });
    const tmp = join(dir, `.${r.id}.${process.pid}.tmp`);
    writeFileSync(tmp, JSON.stringify(r, null, 1), { mode: 0o640 });
    try { chmodSync(tmp, 0o640); } catch { /* as made */ }
    renameSync(tmp, join(dir, `${r.id}.json`));
    const all = this.results().map((n) => { try { return { n, t: statSync(join(dir, n)).mtimeMs }; } catch { return { n, t: 0 }; } }).sort((a, b) => a.t - b.t);
    for (const x of all.slice(0, Math.max(0, all.length - MAX_RESULTS))) { try { unlinkSync(join(dir, x.n)); } catch { /* gone */ } }
  }

  // Under the ledger's lock: read it strictly, change the price entry, write it, then after() (the seat's own
  // monthly row, which the runner reads and writes itself) still under the lock.
  private async ledger<T>(change: (l: PriceLedger) => T, after?: (t: T) => void): Promise<T> {
    const release = await lockLedger(this.host.spendFile);
    try {
      const all = readLedgerStrict(this.host.spendFile);
      const l = priceEntry(all);
      this.settleStale(l);
      const t = change(l);
      this.host.writeLedger(all);
      after?.(t);
      return t;
    } finally { release(); }
  }
  // A reservation the runner never settled (it stopped mid-call) is booked at its worst case after an hour.
  private settleStale(l: PriceLedger): void {
    const now = this.host.now().getTime();
    for (const [k, h] of Object.entries(l.held ?? {})) {
      if (now - Date.parse(h.at) < HELD_STALE_MS) continue;
      for (const r of [(l.months[h.month] ??= { usd: 0, calls: 0 }), (l.days[h.day] ??= { usd: 0, calls: 0 })]) r.usd = Number((r.usd + h.usd).toFixed(6));
      delete l.held![k];
    }
    const oldest = new Date(Date.parse(`${this.host.day()}T12:00:00Z`) - 62 * 86_400_000).toISOString().slice(0, 10);
    for (const k of Object.keys(l.days)) if (k < oldest) delete l.days[k];
  }

  async run(req: PriceRequest, lists = this.lists()): Promise<PriceResult> {
    const h = this.host;
    const id = `r-${randomBytes(8).toString("hex")}`;
    const done = (status: PriceResult["status"], why?: string, answers: ModelAnswer[] = [], notes: string[] = []): PriceResult =>
      ({ format: 2, id, request: req, status, ...(why ? { why } : {}), answers, notes, finished_at: h.now().toISOString() });
    if (!lists.stores.has(req.host)) return done("refused", `${req.host} isn't on the allowed stores`);
    if (h.isStopped()) return done("held", "everything is stopped");
    const off = h.capOff();
    if (off) return done("held", `the cap's files aren't right (${off})`);
    if (h.settingsFile && h.guardLog) {
      const g = guard("core", "indexed price lookup", { settingsFile: h.settingsFile, spendFile: h.spendFile, logFile: h.guardLog, tz: h.tz, now: h.now() });
      if (!g.ok) return done("held", `the usage guard: ${g.why}`);
    }
    const p = pricePrompt(req);
    const brief: Brief = { id: req.id, topic: "Store price lookup", question: "What does this product cost, and is it in stock?", body: `${p.system}\n${p.user}`, needs_facts: true, consequential: false, label: "core" };
    // The owner's private-terms list, as for every brief (the built-in number patterns aren't applied: a
    // request holds only a host, a handle and catalog ids, which are digits by pattern).
    const terms = loadTerms(h.terms());
    if (!terms.terms) return done("refused", `${terms.error}; nothing was sent`);
    const hit = terms.terms.entries.find((e) => e.re.test(`${req.host} ${req.handle}`));
    if (hit) return done("refused", `the request matched line ${hit.line} of the private-terms list; nothing was sent`);
    // The lookup counts before any model is asked: a stop between the two counts a lookup that never ran.
    let capped: string | null;
    try {
      capped = await this.ledger((l) => {
        const c = priceCapsLeft(l, h.month(), h.day());
        if (!c) for (const r of [(l.months[h.month()] ??= { usd: 0, calls: 0 }), (l.days[h.day()] ??= { usd: 0, calls: 0 })]) r.calls++;
        return c;
      });
    } catch (e) { return done("held", e instanceof LedgerError ? e.message : "the spend ledger can't be read"); }
    if (capped) return done("held", capped);
    const out = outbound(brief);
    let spent = 0;
    const ask = async (m: ModelName): Promise<ModelAnswer | null> => {
      const fn = this.seats[m];
      if (!fn) return m === "OpenAI" ? null : { model: m, ok: false, why: `not read: ${m} isn't set up on the runner` };
      if (h.isStopped()) return { model: m, ok: false, why: "not read: research held (everything is stopped)" };
      const seat = SEAT_OF[m];
      const down = h.unavailable(seat);
      if (down) return { model: m, ok: false, why: `not read: ${m} is down (${down.detail.slice(0, 100)})` };
      const worst = worstCase(m, h.models, out, h.day());
      if (worst === null) return { model: m, ok: false, why: `not read: ${m} has no worst-case cost, so it isn't asked` };
      // Reserve the worst case, under the lock, before the call.
      const token = randomBytes(8).toString("hex");
      let why: string | null;
      try {
        why = await this.ledger((l) => {
          const c = dollarsLeft(l, h.month(), h.day(), worst, spent) ?? h.capCheck(seat, out, 0)?.detail ?? null;
          if (!c) l.held![token] = { usd: worst, day: h.day(), month: h.month(), at: h.now().toISOString() };
          return c;
        });
      } catch (e) { why = e instanceof LedgerError ? e.message : "the spend ledger can't be read"; }
      if (why) return { model: m, ok: false, why: `not read: research held (${why})` };
      const ctl = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      let usd = worst, searches = 0;
      let answer: ModelAnswer;
      try {
        const got = await Promise.race([fn({ req, signal: ctl.signal, day: h.day() }),
          new Promise<never>((_, rej) => { timer = setTimeout(() => { ctl.abort(); rej(new SeatError("timeout", "no answer in time")); }, TIMEOUT_MS[m]); })]);
        usd = Number.isFinite(got.cost_usd) && got.cost_usd >= 0 ? got.cost_usd : worst; searches = got.searches;
        const at = h.now().toISOString();
        answer = !got.searched ? { model: m, model_id: got.model_id, ok: false, why: `not read: ${m} didn't search the web, so its answer would be from memory` }
          : validateAnswer(m, got.model_id, got.raw, req, lists, at);
      } catch (e) {
        const err = e instanceof SeatError ? e : new SeatError("transient", String((e as Error)?.message ?? e).slice(0, 120));
        usd = err.cost_usd ?? 0;
        answer = { model: m, ok: false, why: `not read: ${m} is down (${err.kind}: ${err.message.slice(0, 100)})` };
      } finally { clearTimeout(timer); }
      // Settle: the reservation off, what it really cost on, and the seat's own monthly row.
      try {
        await this.ledger((l) => {
          delete l.held![token];
          for (const r of [(l.months[h.month()] ??= { usd: 0, calls: 0 }), (l.days[h.day()] ??= { usd: 0, calls: 0 })]) r.usd = Number((r.usd + usd).toFixed(6));
        }, () => { h.addSpend(seat, usd, 0, searches); });
        spent += usd;
      } catch { spent += worst; h.log("price desk: a reservation couldn't be settled; it stays counted at its worst case"); }
      return answer;
    };
    const answers: ModelAnswer[] = [];
    for (const m of ORDER) { const a = await ask(m); if (a) answers.push(a); }
    return done("done", undefined, answers, conflicts(answers));
  }
}
