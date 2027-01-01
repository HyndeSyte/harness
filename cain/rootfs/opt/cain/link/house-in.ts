// The house, one way in: Home Assistant posts its readings here and this only listens (surface/shared/house.ts has the kinds).
//
// What always holds:
// - The App has no address, token or permission for Home Assistant, so nothing here can reach it or change the house.
// - Home Assistant logs a refused post whole, so each POST to this path from its address gets 204, taken or not, whatever
//   its secret. All else gets 404.
// - A post counts only from the internal gateway, where Home Assistant's own calls come from, with the secret, both looked
//   at before the body. Other Apps on the host's network share that address, so the secret is what proves it.
// - It is plain HTTP inside the machine: a program that took this App's name there could read a post and the secret, and
//   with that send made-up readings of the five kinds, nothing else.
// - A body is bounded in size and time. At most one a minute is taken, each newer than the last. What it knows of the last
//   is in memory alone: after a restart, one played again is under POST_SKEW_MS old.
// - A kind that isn't one of the five (a door, a lock, motion, a camera) refuses the whole post. A reading whose device isn't
//   its kind's sort (SOURCE) is silent: its value and its past go no further. What came before never says a thing is so now.
// - Nothing sent is ever logged: refusals are counted by reason, and said once an hour. When all that comes is refused for
//   REFUSED_MS he is told (house.ts); when nothing comes, the page says so. Only a post to this address and path counts.
import { randomBytes } from "node:crypto";
import { lstatSync } from "node:fs";
import { fitsKind, type HouseKind, isHouseKey, isHouseKind, isUnitState, READS_MAX, tenth, type HouseRead } from "../surface/shared/house";
import { isMoment } from "../surface/shared/sealed";
import { boundedText, sameKey } from "./auth";
import { writeSecret } from "./site";

export const HOUSE_PORT = 8101;                    // on the internal network only: config.yaml publishes no port
export const HOUSE_PATH = "/house";
export const HOUSE_HEADER = "x-house-key";         // a header, since Home Assistant logs a failed call's address and body
export const CORE = "172.30.32.1";
// Worked out for 50 readings with two whole days of five minutes: 239 KB with a mix of kinds and numbers like 1234.5, 376 KB
// if each were power and as wide as can be. Home Assistant sends no text over 256 K characters, so 34 readings always fit; a ° takes two bytes.
export const POST_MAX = 257 * 1024;
export const BODY_MAX = 320 * 1024;                // Bun's own, which answers 413: over all Home Assistant can send
export const READ_MS = 5_000;
export const POST_EVERY_MS = 50_000;               // a minute, less what a busy machine can shift one by
export const KEY_AGAIN_MS = 5 * 60_000;
export const POST_SKEW_MS = 5 * 60_000;       
export const COUNTS_MS = 3600_000;
export const REFUSED_MS = 20 * 60_000;
export const REFUSED_MIN = 5;                      // Home Assistant posts every five minutes, so 20 of them hold no more
export const REFUSED_GAP_MS = 11 * 60_000;         // one post may be lost between two
export const FIVE_MS = 5 * 60_000;
export const FIVES_MAX = 600;                      // two days are 576
export const PAST_DAYS_MAX = 40;                   // 35 are shown, and a meter needs the one before
const SENT_MAX = 2 * READS_MAX;                    // more than the list holds, so a post with some off the list isn't lost
const CLOCK_SET = Date.parse("2026-12-01T00:00:00Z");   // before this the machine's clock isn't set yet

// Whether nothing is there. Any other fault is of the moment, and what is there may be whole.
export const isGone = (path: string): boolean => { try { lstatSync(path); return false; } catch (e) { return e instanceof Error && "code" in e && e.code === "ENOENT"; } };
// The App's own secret for the house: made once, readable by root alone. One that isn't whole is replaced; one that couldn't
// be read never is. Null then: nothing is taken, and it is asked for again.
export function houseKey(path: string, read: (path: string) => Buffer | string, log: (line: string) => void, tell?: (line: string) => void): string | null {
  try {
    let was = false;
    if (!isGone(path)) {
      const b = read(path);
      if (typeof b === "string") throw new Error("unread");
      const key = b.toString("utf8").trim();
      if (/^[A-Za-z0-9_-]{43}$/.test(key)) return key;
      was = true;
    }
    const key = randomBytes(32).toString("base64url");
    writeSecret(path, `${key}\n`);
    if (was) {
      const what = "wasn't whole, so a new one was made. Home Assistant needs it again (the App's documentation, Your home's readings)";
      log(`the secret for his home's readings ${what}`);
      tell?.(`The secret Home Assistant sends the readings of his home with ${what}. Until then none are taken.`);
    }
    return key;
  } catch { log("the secret for his home's readings can't be read or kept, so none are taken. It is tried again"); return null; }
}

// said: it says something; at: when its device last did.
export interface Heard { kind: HouseKind; val: number | null; state?: HouseRead["state"]; said: boolean; at: number; deg?: "F" | "C" }
// A value for each five minutes from `from` on, and [start, low, high, mean] for each day (a meter's: [start, total]).
export interface Before { kind: HouseKind; from: number; m5: (number | null)[]; day: number[][]; deg?: "F" | "C" }
// past: null when the post brought none. wild: values now that their kind can't have, or of a time still to come; wildPast: those of
// before, by themselves since most posts bring none. odd: readings from another sort of device than their kind's.
export interface Post { at: number; read: Map<string, Heard>; past: Map<string, Before> | null; wild: number; wildPast: number; odd: number }
export type Refusal = "address" | "path" | "secret" | "often" | "size" | "slow" | "shape" | "kind" | "time" | "again" | "error";
const WORDS: Record<Refusal, string> = {
  address: "from another address", path: "not a post to its path", secret: "without the right secret", often: "under a minute after the last", size: "too long", slow: "too slow",
  shape: "not in its shape", kind: "with a kind it never takes", time: "from another time", again: "no newer than the last", error: "stopped by an error",
};

// What a kind comes from, in Home Assistant's own words: the domain, the device class and the units.
const SOURCE: Record<HouseKind, { dom: string; cls?: string; units?: string[] }> = {
  temp: { dom: "sensor", cls: "temperature", units: ["\u00b0F", "\u00b0C"] }, humid: { dom: "sensor", cls: "humidity", units: ["%"] },
  power: { dom: "sensor", cls: "power", units: ["W"] }, energy: { dom: "sensor", cls: "energy", units: ["kWh"] }, unit: { dom: "climate" },
};
const fitsSource = (kind: HouseKind, dom: unknown, cls: unknown, unit: unknown): boolean => {
  const s = SOURCE[kind];
  return dom === s.dom && (!s.cls || cls === s.cls) && (!s.units || s.units.some((u) => u === unit));
};

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const only = (o: Record<string, unknown>, fields: readonly string[]) => Object.keys(o).every((f) => fields.includes(f));
// One reading's past, null when it isn't in the shape.
function beforeOf(b: unknown, { kind, deg }: Heard, from: number, sent: number): { past: Before; wild: number } | null {
  if (!isObject(b) || !only(b, ["m5", "day"]) || !Array.isArray(b.m5) || !Array.isArray(b.day) || b.m5.length > FIVES_MAX || b.day.length > PAST_DAYS_MAX) return null;
  if (from + (b.m5.length - 1) * FIVE_MS > sent || b.m5.some((v) => v !== null && typeof v !== "number")) return null;
  const m5 = b.m5.map((v: unknown) => (fitsKind(kind, v) ? v : null)), day: number[][] = [];
  let wild = b.m5.filter((v, i) => v !== m5[i]).length;
  for (const d of b.day) {
    if (!Array.isArray(d) || d.length !== (kind === "energy" ? 2 : 4)) return null;
    const [start, ...vs]: unknown[] = d;
    if (typeof start !== "number" || !Number.isInteger(start) || start <= 0 || start * 1000 > sent || vs.some((v) => v !== null && typeof v !== "number")) return null;
    const ns = vs.filter((v): v is number => fitsKind(kind, v)).map(tenth), [low, high, mean] = ns;
    if (ns.length === vs.length && (ns.length === 1 || (low <= mean && mean <= high))) day.push([start * 1000, ...ns]); else wild++;
  }
  return { past: { kind, from, m5, day, deg }, wild };
}
// A post, or why it isn't one. The shape is exact: a field it doesn't know refuses it, so nothing extra comes in unnoticed.
export function postOf(text: string, now: number): Post | Refusal {
  let p: unknown;
  try { p = JSON.parse(text); } catch { return "shape"; }
  if (!isObject(p) || !only(p, ["v", "at", "read", "past"]) || p.v !== 2 || !isMoment(p.at) || !Array.isArray(p.read) || p.read.length > SENT_MAX) return "shape";
  // The kinds first: one it never takes refuses the post, whatever else is wrong with it.
  if (p.read.some((r) => isObject(r) && !isHouseKind(r.kind))) return "kind";
  const sent = Date.parse(p.at);
  if (now < CLOCK_SET || Math.abs(now - sent) > POST_SKEW_MS) return "time";
  const read = new Map<string, Heard>(), right = new Set<string>();   // right: from their kind's sort of device
  let wild = 0, wildPast = 0, odd = 0;
  for (const r of p.read) {
    if (!isObject(r) || !only(r, ["k", "kind", "val", "state", "at", "dom", "cls", "unit"]) || !isHouseKey(r.k) || !isHouseKind(r.kind) || read.has(r.k)) return "shape";
    const { kind, val, state } = r;
    if (val !== null && typeof val !== "number") return "shape";
    if (state !== undefined && state !== null && (kind !== "unit" || typeof state !== "string" || !/^[a-z_]{1,24}$/.test(state))) return "shape";
    const fits = fitsKind(kind, val), word = typeof state === "string" && isUnitState(state), sort = fitsSource(kind, r.dom, r.cls, r.unit);
    if (val !== null && !fits) wild++;
    if (r.at !== null && !isMoment(r.at) || r.at === null && (fits || word)) return "shape";
    const at = r.at === null ? 0 : Date.parse(r.at), early = at > sent + POST_SKEW_MS;
    if (sort && early && (fits || word)) wild++;
    if (sort) right.add(r.k); else if (fits || word) odd++;
    read.set(r.k, !sort || early ? { kind, val: null, said: false, at: 0 } : { kind, val: fits ? tenth(val) : null, ...(word ? { state } : {}), said: fits || word,
      at: Math.min(at, sent), ...(kind === "temp" ? { deg: r.unit === "\u00b0C" ? "C" as const : "F" as const } : {}) });
  }
  if (p.past === undefined) return { at: sent, read, past: null, wild, wildPast, odd };
  if (!isObject(p.past) || !only(p.past, ["from", "of"]) || !isMoment(p.past.from) || Date.parse(p.past.from) % FIVE_MS || !isObject(p.past.of)) return "shape";
  const past = new Map<string, Before>();
  for (const [k, b] of Object.entries(p.past.of)) {
    const h = read.get(k);
    if (!h || !right.has(k) || h.kind === "unit") continue;   // none for a unit, or without its reading
    const got = beforeOf(b, h, Date.parse(p.past.from), sent);
    if (!got) return "shape";
    past.set(k, got.past); wildPast += got.wild;
  }
  return { at: sent, read, past, wild, wildPast, odd };
}

// Posts refused, to another path, or from another address, since the last one taken. steady: when the latest came, once they came as
// refused ones must to count (REFUSED_MS).
export interface Stray { what: "refused" | "path" | "address"; steady: number | null }
interface Run { from: number; to: number; n: number; held: number | null }   // those with no long gap between them; held: the latest of those that were enough
const onward = (was: Run | undefined, t: number): Run => {
  const on = was && t - was.to <= REFUSED_GAP_MS ? was : { from: t, n: 0 }, n = on.n + 1;
  return { from: on.from, to: t, n, held: n >= REFUSED_MIN && t - on.from >= REFUSED_MS ? t : was?.held ?? null };
};

export interface HouseInDeps {
  key: () => string | null;                        // asked for again while there is none
  now: () => number;
  steady: () => number;                            // a clock nobody can set, for the minute
  log: (line: string) => void;
  take: (post: Post) => void;                      // what the house says (link/house.ts)
  readMs?: number;
}
export class HouseIn {
  private last = -Infinity;                        // when one was last taken, by the steady clock
  private at = -Infinity;                          // that post's own time
  private runs = new Map<Stray["what"], Run>();   // since the last one taken
  private key: string | null = null;
  private asked = -Infinity;
  private counts = new Map<Refusal, number>();
  private said = -Infinity;
  constructor(private d: HouseInDeps) { this.askKey(); }
  private askKey(): void {
    if (this.key || this.d.steady() - this.asked < KEY_AGAIN_MS) return;
    this.asked = this.d.steady();
    this.key = this.d.key();
  }

  // Whether it has a secret to know a post by.
  keyed(): boolean { return this.key !== null; }

  // When the latest was refused, by the steady clock, once posts came for REFUSED_MS and each was; kept until one is taken.
  // A gap over REFUSED_GAP_MS always starts the count over. How long ago it is tells posts still refused from silence since.
  refusedAt(): number | null { return this.runs.get("refused")?.held ?? null; }
  strays(): Stray[] { return (["refused", "path", "address"] as const).flatMap((what) => { const r = this.runs.get(what); return r ? [{ what, steady: r.held }] : []; }); }

  // One request. Never throws. A body is read only with the right secret.
  async handle(req: Request, ip: string | undefined): Promise<Response> {
    let no: Refusal | null, status = 404;
    try {
      no = this.stranger(req, ip);
      if (!no) { status = 204; no = this.key && sameKey(req.headers.get(HOUSE_HEADER) ?? "", this.key) ? await this.judge(req) : "secret"; }
    } catch { no = "error"; }
    const run = status === 204 ? "refused" : no === "path" || no === "address" ? no : null;
    if (no && run && req.method === "POST") this.runs.set(run, onward(this.runs.get(run), this.d.steady()));
    if (no) this.counts.set(no, (this.counts.get(no) ?? 0) + 1);
    return new Response(null, { status, headers: { connection: "close" } });
  }
  private stranger(req: Request, ip: string | undefined): Refusal | null {
    if (ip !== CORE) return "address";
    const url = new URL(req.url);
    return req.method !== "POST" || url.pathname !== HOUSE_PATH || url.search ? "path" : null;
  }
  private async judge(req: Request): Promise<Refusal | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<false>((done) => { timer = setTimeout(() => done(false), this.d.readMs ?? READ_MS); });
    const text = await Promise.race([boundedText(req, POST_MAX), late]).finally(() => clearTimeout(timer));
    if (text === false) return "slow";
    if (text === null) return "size";
    const t = this.d.steady(), now = this.d.now();
    if (t - this.last < POST_EVERY_MS) return "often";
    const post = postOf(text, now);
    if (typeof post === "string") return post;
    // One sent twice, or late behind a newer one. A last time still to come is from before the clock was set back.
    if (post.at <= this.at && this.at <= now + POST_SKEW_MS) return "again";
    this.d.take(post);
    this.last = t; this.at = post.at; this.runs.clear();
    return null;
  }
  // What was refused since the last line, by reason and number alone; at most one line an hour.
  report(): void {
    this.askKey();
    const t = this.d.steady();
    if (!this.counts.size || t - this.said < COUNTS_MS) return;
    this.said = t;
    this.d.log(`readings from his home not taken: ${[...this.counts].map(([why, n]) => `${n} ${WORDS[why]}`).join(", ")}`);
    this.counts.clear();
  }
}
// The port, with nothing else behind it. A body said to be over BODY_MAX gets Bun's own 413 before handle() sees it.
export const openHouse = (house: HouseIn, port = HOUSE_PORT, from = (ip: string | undefined) => ip) => Bun.serve({
  port, hostname: "0.0.0.0", idleTimeout: 10, maxRequestBodySize: BODY_MAX, development: false,
  fetch: (req, server) => house.handle(req, from(server.requestIP(req)?.address)), error: () => new Response(null, { status: 404 }),
});
