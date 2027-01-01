// The model picker: which model and effort answers each seat of one review round. Pure: the same list, vendor answers,
// limits and round give the same picks. The list is state/models.json in the record, so anyone who can write the record
// can write it: it is read as data, strictly, and only says, per review job, which approved models of a seat's own vendor
// answer and in what order. What text a route may take, limits, routes, who must answer and the lowest price counted
// (models.ts) stay in code. models.ts's table answers when the list can't, and passes the same check.
import { FAMILY, JUDGES, searchCost, type SeatName } from "./core.ts";
import { MODELS, price as tablePrice, type Effort, type Price, type ReviewRound } from "./models.ts";

// ---- The list ----

export type Score = { score: number; board: string; date: string; effort?: string; job?: string; usd_task?: number };
export type PriceRow = Price & { up_to_input?: number };   // up_to_input: the longest text, in tokens, it holds for
export type Entry = {
  name: string; vendor: string; family: string; route: string; id?: string; status: "use" | "trial" | "not connected" | "off"; why?: string; read_on: string;
  efforts: string[]; prices: PriceRow[]; scores: Score[]; max_input?: number; search?: boolean;
};
// Per job, the approved models in order, the leader first. Each seat takes its own vendor's, in that order.
export type Place = { entry: Entry; effort?: Effort };
export type List = { read_on: string; entries: Entry[]; sets: Record<string, Place[]>; problems: string[] };

// Each seat's one route, and what its vendor's model names look like. paid: billed per token, so it needs a price.
export const ROUTES: Record<SeatName, { route: string; id: RegExp; paid: boolean }> = {
  openai: { route: "codex-plan", id: /^gpt-[a-z0-9]+([.-][a-z0-9]+)*$/, paid: false },
  gemini: { route: "gemini-api", id: /^gemini-[a-z0-9]+([.-][a-z0-9]+)*$/, paid: true },
  perplexity: { route: "perplexity-api", id: /^perplexity\/[a-z0-9]+([.-][a-z0-9]+)*$/, paid: true },
  claude: { route: "claude-api", id: /^claude-[a-z0-9]+(-[a-z0-9]+)*$/, paid: true },
};
// What text each route may take. Set here and never by the list; a router is for public text only, and has no seat yet.
export type Label = "private" | "public";
export const TAKES: Record<string, readonly Label[]> = {
  "codex-plan": ["private", "public"], "gemini-api": ["private", "public"], "perplexity-api": ["private", "public"],
  "claude-api": ["private", "public"], router: ["public"],
};
export const labelOf = (v: unknown): Label => (v === "public" ? "public" : "private");   // unknown is private
export const JOB: Record<ReviewRound, string> = { first: "first review", later: "fix check", cut: "cut check", consequential: "costly-to-undo decision", selftest: "self-test" };
const jobOf = (seat: SeatName, job: ReviewRound) => (seat === "perplexity" ? "current facts" : JOB[job]);
const JOBS = [JOB.first, JOB.later, JOB.cut, JOB.consequential, "current facts"];
const ROUND = Object.fromEntries((Object.keys(JOB) as ReviewRound[]).map((r) => [JOB[r], r]));

export const idOk = (seat: SeatName, id: unknown): id is string => typeof id === "string" && id.length <= 64 && ROUTES[seat].id.test(id);

const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const USABLE: Effort[] = ["low", "medium", "high"];
const text = (v: unknown, max = 60): v is string => typeof v === "string" && v.length > 0 && v.length <= max && /^[\w .,:;()'%$/+-]+$/.test(v);
const word = (v: unknown): v is string => typeof v === "string" && /^[a-z][a-z -]{0,39}$/.test(v);
const day = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d\d-\d\d$/.test(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().startsWith(v);
const num = (v: unknown, max: number): v is number => typeof v === "number" && v > 0 && v <= max;
const whole = (v: unknown): v is number => num(v, 1e8) && Number.isInteger(v);
const opt = (v: unknown, ok: (v: unknown) => boolean) => v === undefined || ok(v);
const only = (o: any, keys: string, by = " ") => !!o && typeof o === "object" && !Array.isArray(o) && Object.keys(o).every((k) => keys.split(by).includes(k));

function wrong(e: any): string | null {
  if (!only(e, "name vendor family route id status why read_on efforts prices scores max_input search")) return "not an entry, or a field it can't have";
  if (!text(e.name, 40)) return "no usable name";
  if (typeof e.vendor !== "string" || !/^[a-z0-9-]{2,30}$/.test(e.vendor)) return "no usable vendor";
  if (!word(e.family)) return "no usable family";
  if (!["use", "trial", "not connected", "off"].includes(e.status)) return "a status it doesn't know";
  if (!day(e.read_on)) return "no read_on date";
  if (!opt(e.why, (v) => text(v, 300))) return "why isn't plain text";
  if (!Array.isArray(e.efforts ?? []) || !(e.efforts ?? []).every((x: unknown) => EFFORTS.includes(x as string))) return "an effort it doesn't know";
  if (!opt(e.max_input, whole) || !opt(e.search, (v) => typeof v === "boolean")) return "max_input or search is wrong";
  const row = (p: any) => only(p, "in out until up_to_input") && num(p.in, 1_000) && num(p.out, 1_000) && opt(p.until, day) && opt(p.up_to_input, whole);
  if (!Array.isArray(e.prices ?? []) || !(e.prices ?? []).every(row)) return "a price it can't read";
  const score = (s: any) => only(s, "score board date effort job usd_task") && num(s.score, 10_000) && text(s.board) && day(s.date)
    && opt(s.effort, (v) => EFFORTS.includes(v as string)) && opt(s.job, word) && opt(s.usd_task, (v) => num(v, 10_000));
  if (!Array.isArray(e.scores ?? []) || !(e.scores ?? []).every(score)) return "a score it can't read";
  if (e.status === "off" && !e.why) return "off with no reason";
  // No route yet: kept and named, never called.
  if (e.route === "none") return e.status !== "off" && e.status !== "not connected" ? "no route, so it can only be not connected or off"
    : opt(e.id, (v) => typeof v === "string" && /^[a-z0-9][a-z0-9./:-]{1,63}$/.test(v)) ? null : "an id it can't read";
  const seat = Object.hasOwn(ROUTES, e.vendor) ? (e.vendor as SeatName) : null;
  if (!seat || e.route !== ROUTES[seat].route) return "not its vendor's own route";
  if (e.family !== FAMILY[seat]) return "not its vendor's own family";
  if (e.status === "not connected") return "not connected, yet it has a route";
  if (e.id !== undefined && !idOk(seat, e.id)) return "no id that its vendor could have";
  if (e.status !== "off" && ROUTES[seat].paid && !e.prices?.length) return "no price, on a paid route";
  return null;
}

// One place in a job's order, or why it can't have it.
function place(p: any, job: string, entries: Entry[]): Place | string {
  if (!only(p, "model effort")) return "not a place, or a field it can't have";
  const e = entries.find((x) => x.name === p.model);
  if (!e) return "no such model";
  if (e.status !== "use") return "a model that isn't marked use";
  if (!e.id) return "a model with no id yet";
  if ((e.vendor === "perplexity") !== (job === "current facts")) return "a model of a seat that doesn't do this job";
  // The seats' time and output room are set for up to high; the two above it are kept in the list and not used yet.
  // No effort named: the table's for this job, unless the entry says it hasn't got that one.
  const least = MODELS[e.vendor as SeatName][ROUND[job] ?? "first"].effort, effort = p.effort ?? least;
  if (effort !== undefined && !(USABLE.includes(effort) && (e.efforts.includes(effort) || (p.effort === undefined && !e.efforts.length)))) return "an effort it can't use";
  // A costly-to-undo decision never gets less thought than the table gives it. Where the table sends no effort, the
  // vendor's own default is the least, and nothing here says how high that is: none may be named.
  // One exception, made by the runner and never by the list: the one ask right after an answer that was cut off for room,
  // when it goes to the same model (lighter, below), since asked the same way again there would likely be no answer at all. Every other ask keeps this
  // rule, and the result says when the answer came with less thinking.
  if (job === JOB.consequential && effort !== undefined && (!least || !USABLE.includes(least) || USABLE.indexOf(effort) < USABLE.indexOf(least))) return "less effort than this job needs, or one it can't name";
  return { entry: e, effort };
}

// null: no usable list at all. A bad entry or place is dropped alone and named, by its place and never by its own words.
export function readList(raw: string | null | undefined): List | null {
  let j: any;
  try { j = JSON.parse(raw ?? ""); } catch { return null; }
  if (!only(j, "format read_on models sets") || j.format !== 1 || !day(j.read_on) || !Array.isArray(j.models) || !only(j.sets, JOBS.join("|"), "|")) return null;
  const out: List = { read_on: j.read_on, entries: [], sets: {}, problems: [] }, seen = new Set<string>();
  j.models.slice(0, 200).forEach((e: any, i: number) => {
    const why = wrong(e) ?? (seen.has(e.id) || seen.has(e.name) ? "the same model twice" : null);
    if (why) { out.problems.push(`entry ${i + 1}: ${why}`); return; }
    seen.add(e.name); if (e.id) seen.add(e.id);
    out.entries.push({ ...e, efforts: e.efforts ?? [], prices: e.prices ?? [], scores: e.scores ?? [] });
  });
  if (j.models.length > 200) out.problems.push("entries after the 200th");
  for (const job of JOBS) {
    const set = j.sets[job] ?? [];
    if (!Array.isArray(set) || set.length > 30) { out.problems.push(`the set for a ${job}: not a short list`); continue; }
    const got = set.map((p: any) => place(p, job, out.entries));
    got.forEach((p, i) => { if (typeof p === "string") out.problems.push(`place ${i + 1} for a ${job}: ${p}`); });
    out.sets[job] = got.filter((p): p is Place => typeof p !== "string");
  }
  return out;
}

// The price on a day for a text this long, never under the one in code. A model the code has no price for counts as an
// unknown one (models.ts: $10 and $50 per million tokens) until its price is added there. That is a floor, not a ceiling: for
// a model dearer than that, the list's own price has to be right.
export function priceOn(e: Entry, on: string, input: number): Price | null {
  const p = e.prices.find((x) => (!x.until || on <= x.until) && (!x.up_to_input || input <= x.up_to_input));
  if (!p) return null;
  const f = tablePrice(e.id!, on);
  return { in: Math.max(p.in, f.in), out: Math.max(p.out, f.out) };
}

// ---- The pick ----

export type Ask = {
  seat: SeatName; job: ReviewRound; needsFacts: boolean; label?: unknown;   // label: what the text is (labelOf)
  input: number; output: number;    // tokens: the text's, and the most it may write, thinking included
  day: string; usdLeft: number;     // what the limits leave for this call
  live: string[] | null;            // the vendor's own list, last good answer; null: never had one
  skip?: string[];                  // models that refused this review already
  less?: string;                    // the model whose last answer was cut off for room (lighter)
};
export type Use = { model: string; effort?: Effort; price: Price };
export type Stop = "label" | "off" | "refused" | "unread" | "gone" | "facts" | "size" | "cost";
// output: asked with less thinking, and the most it may write then.
// listed: from the list; otherwise the table's row. stop: it may not be sent, and why. next: the one after it, if any may.
export type Choice = { model: string; effort?: Effort; price?: Price; listed: boolean; reason: string; stop?: Stop; output?: number; next?: { model: string; effort?: Effort } };
export type Rated = Pick<Choice, "model" | "price">;
// What a seat is sent, the table's row too. A stopped pick is never sent: it throws, so no seat can read it as "use the table".
export function asUse(c: Choice): Use {
  if (c.stop || !c.price) throw new Error(`not to be called: ${c.model} ${c.stop ? WHY[c.stop] : "has no price"}`);
  return { model: c.model, effort: c.effort, price: c.price };
}

const WHY: Record<Stop, string> = {
  label: "may not take this text", off: "is marked off", refused: "was refused", unread: "waits for its vendor's own list", gone: "isn't on its vendor's own list",
  facts: "can't search", size: "can't take a text this long", cost: "would pass a cost limit",
};
// The vendor's list may name a model with its date behind it.
export const onList = (ids: string[], id: string) => ids.some((x) => x === id || (x.startsWith(`${id}-`) && /^\d{8}$/.test(x.slice(id.length + 1))));

type Cand = { model: string; effort?: Effort; price: Price | null; entry?: Entry; listed: boolean; output?: number };
// The ask after an answer that was cut off for room: the lowest thinking level the model's entry lists and a call
// may use, and a budget that fits what is left. Only for the model that was cut off: another one is asked as always. Thinking counts in that budget, and with less of it less is enough. An entry that lists no level below
// what the model gets anyway is asked as always. Where no level is sent, the vendor's default counts as medium, the lowest
// default Google gives a model used here. Under AGAIN_LEAST an answer hardly fits, so the cost check stops it there.
export const AGAIN_MOST = 16_000, AGAIN_LEAST = 6_000;
function lighter(c: Cand, a: Ask): Cand {
  const low = USABLE.find((e) => c.entry?.efforts.includes(e));
  if (a.less !== c.model || !c.price || !low || EFFORTS.indexOf(low) >= EFFORTS.indexOf(c.effort ?? "medium")) return c;
  const room = Math.floor((a.usdLeft - searchCost(a.seat, a.needsFacts) - a.input * c.price.in / 1e6) / c.price.out * 1e6) - 1;   // 1 less: rounding
  return { ...c, effort: low, output: Math.max(AGAIN_LEAST, Math.min(AGAIN_MOST, room)) };
}
// The one check every model passes before a call: the leader, the next in order and the table's own.
export function stops(c: Cand, a: Ask, route = ROUTES[a.seat].route): Stop | null {
  if (!TAKES[route]?.includes(labelOf(a.label))) return "label";
  if (c.entry?.status === "off") return "off";
  if (a.skip?.includes(c.model)) return "refused";
  if (!a.live) { if (c.listed) return "unread"; }              // nothing says the table's is gone
  else if (idOk(a.seat, c.model) && !onList(a.live, c.model)) return "gone";   // Codex's own default has no id to look for
  if (a.needsFacts && c.entry?.search === false) return "facts";
  if (!c.price || a.input > (c.entry?.max_input ?? Infinity)) return "size";
  if (!ROUTES[a.seat].paid) return null;                       // the plan's own seat costs nothing, whatever is left
  return (a.input * c.price.in + (c.output ?? a.output) * c.price.out) / 1e6 + searchCost(a.seat, a.needsFacts) > a.usdLeft ? "cost" : null;
}

// The table's row with nothing else asked: no list is set up.
export const fromTable = (seat: SeatName, job: ReviewRound, on: string): Choice =>
  ({ model: MODELS[seat][job].model, effort: MODELS[seat][job].effort, price: tablePrice(MODELS[seat][job].model, on), listed: false, reason: "today's table" });
export function choose(list: List | null, a: Ask): Choice {
  const row = MODELS[a.seat][a.job], job = jobOf(a.seat, a.job), free = !ROUTES[a.seat].paid;
  const entry = list?.entries.find((e) => e.id === row.model);
  // The table's own model costs what the list says when that is more.
  const table = lighter({ model: row.model, effort: row.effort, price: (!free && entry && priceOn(entry, a.day, a.input)) || tablePrice(row.model, a.day), listed: false, entry }, a);
  const stop = stops(table, a) ?? undefined;
  const set = (list?.sets[job] ?? []).filter((p) => p.entry.vendor === a.seat).map((p) =>
    lighter({ model: p.entry.id!, effort: p.effort, price: free ? { in: 0, out: 0 } : priceOn(p.entry, a.day, a.input), entry: p.entry, listed: true }, a));
  const why = set.map((c) => stops(c, a)), ok = set.filter((_, i) => !why[i]), top = ok[0];
  const passed = set.slice(0, top ? set.indexOf(top) : undefined).map((c, i) => `${c.entry!.name} ${WHY[why[i]!]}`).join(", ");
  if (top) {
    const next = [...ok, ...(stop ? [] : [table])].find((c) => c.model !== top.model);
    return { model: top.model, effort: top.effort, price: top.price!, listed: true, output: top.output, next: next && { model: next.model, effort: next.effort },
      reason: passed ? `next in order for a ${job}: ${passed}` : `leads for a ${job}` };
  }
  const dear = set[why.indexOf("cost")];
  // Only a cost limit stops the listed one, and the table's can't be used at all: the limit is what he can change.
  if (stop && stop !== "cost" && dear) return { model: dear.model, effort: dear.effort, price: dear.price!, listed: true, output: dear.output, stop: "cost", reason: passed };
  return { model: row.model, effort: table.effort, price: table.price!, listed: false, output: table.output, stop,
    reason: `today's table: ${!list ? "no usable list" : passed || `no approved model for a ${job}`}${stop ? `; and it ${WHY[stop]}` : ""}` };
}

// The whole round in one step. outside: answering as itself, not standing in; only the judges' families (core.ts) count
// toward the two a costly-to-undo decision needs. short: too few of them are left, whatever stands in, so the round can't be done. A cost
// limit isn't counted there: he can raise one while the round waits.
export type Seat = Ask & { outside: boolean; done?: boolean };
export function chooseRound(list: List | null, seats: Seat[], costly: boolean): { picks: Choice[]; short: boolean } {
  const picks = seats.map((s) => choose(list, s));
  const families = new Set(seats.filter((s, i) => s.outside && JUDGES.includes(s.seat) && (s.done || !picks[i].stop || picks[i].stop === "cost")).map((s) => FAMILY[s.seat]));
  return { picks, short: costly && families.size < 2 };
}
