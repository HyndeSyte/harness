// The indexed price lookup (Cain 0.20.1): the store reader's fallback when a store refuses the direct
// read. Cain (his own user) leaves a request in /data/price-inbox with keeper.sh store-price; the review
// runner, which holds the Gemini and Perplexity keys and the OpenAI (Codex, ChatGPT plan) seat as root,
// takes it at its next tick, as it takes review briefs. It asks Gemini with Google Search grounding and
// OpenAI with web search on, in parallel, then Perplexity (sonar), for the same fields of exactly that
// product and variant, keeps only the structured fields that pass ../store/indexed.ts, and writes the
// result to /data/price-queue (root:cain, his to read).
//
// Caps in code, per call, per day and per month, in the runner's spend ledger (review-spend.json, the
// "price-core" entry beside the months, label core); each seat's spend also counts in its own monthly row,
// so the review caps and the security watch see it. A refusal by the usage guard, Dane's Stop, the cap's
// self-check, or a cap reached ends as "not read: research held".
import { readdirSync, unlinkSync, writeFileSync, renameSync, mkdirSync, existsSync, readFileSync, chmodSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { CAIN_UID, readOwned } from "../owned.ts";
import { pathOf } from "../capfiles.ts";
import { guard } from "../guard.ts";
import { SeatError, estimate, loadTerms, outbound, tokenCost, PERPLEXITY_SEARCH_USD, type Brief, type SeatName } from "./core.ts";
import { postJson, modelLabel, type Fetch } from "./seats/common.ts";
import { bunExec, codexSignedIn, classifyCodex, type Exec } from "./seats/openai.ts";
import { readRetailers, storesOnly } from "../store/core.ts";
import { PRICE_SCHEMA, jsonFromText, parseRequest, pricePrompt, validateAnswer, conflicts,
  type ModelAnswer, type ModelName, type PriceRequest, type PriceResult } from "../store/indexed.ts";

export const PRICE_CAPS = { callUsd: 0.25, dayUsd: 1.5, monthUsd: 8, dayCalls: 15, monthCalls: 150 } as const;
export const PRICE_LEDGER_KEY = "price-core";
const MAX_OUT = 8_192;
const TIMEOUT_MS: Record<ModelName, number> = { Gemini: 120_000, OpenAI: 300_000, Perplexity: 120_000 };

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
      tools: [{ googleSearch: {} }], generationConfig: { maxOutputTokens: MAX_OUT } };
    const j = await postJson(o.fetch ?? fetch, `${base}/v1beta/models/${encodeURIComponent(o.model)}:generateContent`, { "x-goog-api-key": o.key }, body, signal, [o.key]);
    const cand = j?.candidates?.[0];
    const text = (cand?.content?.parts ?? []).filter((x: any) => typeof x?.text === "string" && !x.thought).map((x: any) => x.text).join("");
    const u = j?.usageMetadata ?? {};
    const cost = tokenCost(o.model, day, Number(u.promptTokenCount ?? 0) + Number(u.toolUsePromptTokenCount ?? 0), Number(u.candidatesTokenCount ?? 0) + Number(u.thoughtsTokenCount ?? 0));
    const searches = (cand?.groundingMetadata?.webSearchQueries ?? []).length;
    return { model_id: modelLabel(o.model, j?.modelVersion), raw: jsonFromText(text), cost_usd: cost, searches, searched: searches > 0 };
  };
}

export function perplexityPrice(o: { key: string; model: string; base?: string; fetch?: Fetch }): PriceSeat {
  const base = o.base ?? "https://api.perplexity.ai";
  return async ({ req, signal, day }) => {
    const p = pricePrompt(req);
    const body = { model: o.model, input: p.user, instructions: p.system, tools: [{ type: "web_search" }], max_output_tokens: 4_000,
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

// OpenAI through the runner's Codex seat (Codex CLI signed in with the owner's ChatGPT plan), with its live
// web search turned on. An answer counts only when Codex's own event stream shows a web search: one
// without is from memory and isn't kept.
export function codexPrice(o: { home: string; bin?: string; model?: string; exec?: Exec; scratch?: string }): PriceSeat {
  const exec = o.exec ?? bunExec;
  return async ({ req, signal }) => {
    if (!codexSignedIn(o.home)) throw new SeatError("unconfigured", "Codex isn't signed in to ChatGPT yet");
    const tmp = mkdtempSync(join(o.scratch ?? tmpdir(), "codex-price-"));
    try {
      const work = join(tmp, "work"); mkdirSync(work);
      const home = join(tmp, "home"); mkdirSync(home);
      const schema = join(tmp, "schema.json"), out = join(tmp, "answer.json");
      writeFileSync(schema, JSON.stringify(PRICE_SCHEMA));
      const p = pricePrompt(req);
      const cmd = [o.bin ?? "codex", "exec", "--ephemeral", "--skip-git-repo-check", "--sandbox", "read-only", "-C", work,
        "--output-schema", schema, "-o", out, "--json", "-c", 'web_search="live"'];
      if (o.model) cmd.push("-m", o.model);
      cmd.push(`${p.system}\n\n${p.user}`);
      const env = { PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin", CODEX_HOME: o.home, HOME: home, LANG: "C.UTF-8" };
      let r;
      try { r = await exec(cmd, { env, signal }); }
      catch (e) { throw new SeatError(signal.aborted ? "timeout" : "transient", `Codex didn't run: ${(e as Error).message.slice(0, 120)}`); }
      if (signal.aborted) throw new SeatError("timeout", "no answer before the seat's deadline");
      let model = "", searches = 0, problem = "";
      for (const line of r.stdout.split("\n")) {
        if (!line.trim().startsWith("{")) continue;
        let ev: any; try { ev = JSON.parse(line); } catch { continue; }
        if (typeof ev.model === "string") model = ev.model;
        if (ev.type === "item.completed" && ev.item?.type === "web_search") searches++;
        if (ev.type === "turn.failed" || ev.type === "error") problem += ` ${ev.error?.message ?? ev.message ?? ""}`;
      }
      if (r.code !== 0 || problem.trim()) {
        const words = `${problem} ${r.stderr}`.trim();
        throw new SeatError(classifyCodex(words), `Codex: ${words.replace(/\s+/g, " ").slice(0, 160) || `exit ${r.code}`}`);
      }
      if (!existsSync(out)) throw new SeatError("bad_output", "Codex finished without a final answer");
      return { model_id: model || o.model || "Codex default model (ChatGPT plan)", raw: jsonFromText(readFileSync(out, "utf8")), cost_usd: 0, searches, searched: searches > 0 };
    } finally { rmSync(tmp, { recursive: true, force: true }); }
  };
}

// ---- the ledger ----------------------------------------------------------------------------------------

export type PriceLedger = { months: Record<string, { usd: number; calls: number }>; days: Record<string, { usd: number; calls: number }> };
export function readPriceLedger(spendFile: string): PriceLedger {
  try { const j = JSON.parse(readFileSync(spendFile, "utf8"))?.[PRICE_LEDGER_KEY]; if (j?.months && j?.days) return j; } catch { /* none yet */ }
  return { months: {}, days: {} };
}
// Whether another call fits the caps, or why not.
export function priceCapsLeft(l: PriceLedger, month: string, day: string): string | null {
  const m = l.months[month] ?? { usd: 0, calls: 0 }, d = l.days[day] ?? { usd: 0, calls: 0 };
  if (d.calls >= PRICE_CAPS.dayCalls) return `the daily cap of ${PRICE_CAPS.dayCalls} indexed lookups is reached`;
  if (m.calls >= PRICE_CAPS.monthCalls) return `the monthly cap of ${PRICE_CAPS.monthCalls} indexed lookups is reached`;
  if (d.usd + PRICE_CAPS.callUsd > PRICE_CAPS.dayUsd) return `the daily cap of $${PRICE_CAPS.dayUsd.toFixed(2)} for indexed lookups is reached`;
  if (m.usd + PRICE_CAPS.callUsd > PRICE_CAPS.monthUsd) return `the monthly cap of $${PRICE_CAPS.monthUsd.toFixed(2)} for indexed lookups is reached`;
  return null;
}

// What the desk needs from the runner (runner.ts implements it).
export type PriceHost = {
  now(): Date; day(): string; month(): string; tz: string;
  spendFile: string; settingsFile?: string; guardLog?: string;
  isStopped(): boolean; capOff(): string | null; terms(): string | null;
  unavailable(seat: SeatName): { kind: string; detail: string } | null;   // e.g. Codex signed out
  capCheck(seat: SeatName, b: ReturnType<typeof outbound>, spent: number): { kind: string; detail: string } | null;
  addSpend(seat: SeatName, usd: number, findings: number, searches?: number): number;
  writeLedgerEntry(key: string, value: unknown): void;
  log(m: string): void;
  models: { gemini: string; perplexity: string };
};

function writeResult(dir: string, r: PriceResult): void {
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.${r.id}.${process.pid}.tmp`);
  writeFileSync(tmp, JSON.stringify(r, null, 1), { mode: 0o640 });
  try { chmodSync(tmp, 0o640); } catch { /* as made */ }
  renameSync(tmp, join(dir, `${r.id}.json`));
}

export class PriceDesk {
  constructor(public host: PriceHost, public seats: PriceSeats, public paths = pricePaths(), public inboxUid = CAIN_UID) {}

  lists() {
    const got = readOwned(this.paths.list, this.inboxUid, 256 * 1024);
    const t = got.ok ? got.text : null;
    return { stores: storesOnly(t), retailers: readRetailers(t) };
  }

  // Every request waiting: taken once and removed, whatever it held.
  async tick(): Promise<void> {
    let names: string[];
    try { names = readdirSync(this.paths.inbox).filter((n) => n.endsWith(".json") && !n.startsWith(".")).sort(); } catch { return; }
    for (const name of names) {
      const path = join(this.paths.inbox, name);
      const got = readOwned(path, this.inboxUid, 16 * 1024);
      try { unlinkSync(path); } catch { /* gone */ }
      if (!got.ok) { this.host.log(`a price request (${name.slice(0, 60)}) wasn't taken: ${got.why}`); continue; }
      let raw: unknown; try { raw = JSON.parse(got.text); } catch { raw = null; }
      const p = parseRequest(raw);
      if (!p.ok || `${p.req.id}.json` !== name) { this.host.log(`a price request (${name.slice(0, 60)}) wasn't taken: ${p.ok ? "its name isn't its id" : p.why}`); continue; }
      if (existsSync(join(this.paths.queue, name))) continue;
      try { writeResult(this.paths.queue, await this.run(p.req)); }
      catch (e) { this.host.log(`price request ${p.req.id}: ${(e as Error).message.slice(0, 120)}`); }
    }
  }

  async run(req: PriceRequest): Promise<PriceResult> {
    const h = this.host;
    const base = { format: 1 as const, id: req.id, request: req, answers: [] as ModelAnswer[], notes: [] as string[] };
    const done = (status: PriceResult["status"], why?: string, answers: ModelAnswer[] = [], notes: string[] = []): PriceResult =>
      ({ ...base, status, ...(why ? { why } : {}), answers, notes, finished_at: h.now().toISOString() });
    const lists = this.lists();
    if (!lists.stores.has(req.host)) return done("refused", `${req.host} isn't on the allowed stores`);
    if (h.isStopped()) return done("held", "everything is stopped");
    const off = h.capOff();
    if (off) return done("held", `the cap's files aren't right (${off})`);
    const what = `indexed price lookup ${req.id}`;
    if (h.settingsFile && h.guardLog) {
      const g = guard("core", what, { settingsFile: h.settingsFile, spendFile: h.spendFile, logFile: h.guardLog, tz: h.tz, now: h.now() });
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
    const ledger = readPriceLedger(h.spendFile);
    const capped = priceCapsLeft(ledger, h.month(), h.day());
    if (capped) return done("held", capped);
    const out = outbound(brief);
    // Count the call before any model is asked: a stop between the two counts a call that never ran.
    this.book(0, true);
    let spent = 0;
    const ask = async (m: ModelName): Promise<ModelAnswer> => {
      const fn = this.seats[m];
      if (!fn) return { model: m, ok: false, why: `not read: ${m} isn't set up on the runner` };
      const seat = SEAT_OF[m];
      const down = h.unavailable(seat);
      if (down) return { model: m, ok: false, why: `not read: ${m} is down (${down.detail.slice(0, 100)})` };
      const cap = h.capCheck(seat, out, 0);
      if (cap) return { model: m, ok: false, why: `not read: research held (${cap.detail})` };
      const est = seat === "openai" ? 0 : estimate(seat, seat === "gemini" ? h.models.gemini : h.models.perplexity, out, MAX_OUT, h.day());
      if (spent + est > PRICE_CAPS.callUsd) return { model: m, ok: false, why: `not read: research held (the per-call cap of $${PRICE_CAPS.callUsd.toFixed(2)})` };
      const ctl = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const got = await Promise.race([fn({ req, signal: ctl.signal, day: h.day() }),
          new Promise<never>((_, rej) => { timer = setTimeout(() => { ctl.abort(); rej(new SeatError("timeout", "no answer in time")); }, TIMEOUT_MS[m]); })]);
        const usd = h.addSpend(seat, got.cost_usd, 0, got.searches);
        spent += usd; this.book(usd, false);
        if (!got.searched) return { model: m, model_id: got.model_id, ok: false, why: `not read: ${m} didn't search the web, so its answer would be from memory` };
        return validateAnswer(m, got.model_id, got.raw, req, lists, h.day());
      } catch (e) {
        const err = e instanceof SeatError ? e : new SeatError("transient", String((e as Error)?.message ?? e).slice(0, 120));
        if (err.cost_usd) { const usd = h.addSpend(seat, err.cost_usd, 0); spent += usd; this.book(usd, false); }
        return { model: m, ok: false, why: `not read: ${m} is down (${err.kind}: ${err.message.slice(0, 100)})` };
      } finally { clearTimeout(timer); }
    };
    // Gemini first, OpenAI beside it; then Perplexity.
    const [gem, oai] = await Promise.all([ask("Gemini"), ask("OpenAI")]);
    const ppx = await ask("Perplexity");
    const answers = [gem, oai, ppx];
    return done("done", undefined, answers, conflicts(answers));
  }

  // The "price-core" entry of the spend ledger: this month's and today's dollars and calls.
  private book(usd: number, call: boolean): void {
    const h = this.host;
    const l = readPriceLedger(h.spendFile);
    const m = (l.months[h.month()] ??= { usd: 0, calls: 0 }), d = (l.days[h.day()] ??= { usd: 0, calls: 0 });
    for (const r of [m, d]) { r.usd = Number((r.usd + usd).toFixed(6)); if (call) r.calls++; }
    const oldest = new Date(Date.parse(`${h.day()}T12:00:00Z`) - 62 * 86_400_000).toISOString().slice(0, 10);
    for (const k of Object.keys(l.days)) if (k < oldest) delete l.days[k];
    h.writeLedgerEntry(PRICE_LEDGER_KEY, l);
  }
}
