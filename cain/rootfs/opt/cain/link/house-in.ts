// The house, one way in: Home Assistant posts its readings here and this only listens (surface/shared/house.ts has the
// kinds, link/house.ts what becomes of them).
//
// What always holds:
// - Nothing here can reach Home Assistant or change anything in the house. The App has no address, token or permission for
//   it. The answer is a number with no words: 404 to a stranger, and 204 to whoever has the secret, its post taken or not,
//   since Home Assistant logs the whole text of a post that is refused. What was refused shows in this App's own log.
//   While the secret can't be read everyone is a stranger.
// - A post counts only from the internal gateway, which is where Home Assistant's own calls come from, with the secret.
//   Both are looked at before a byte of the body. Other Apps on the host's network share that address, so the secret is
//   what proves it; the address keeps out every other container and this App's own programs.
// - A body is bounded: BODY_MAX for anyone (one said to be longer gets Bun's own 413, before anything here), POST_MAX and
//   READ_MS for who has the secret, and the connection closes with the answer. How slowly the headers come and how many
//   connections are open at once are not bounded here. Only programs on this machine's own network can reach the port.
// - At most about one a minute, in the one shape, each newer than the last taken, from before a restart too. Only a post
//   that is taken uses the minute up.
// - It is plain HTTP inside the machine. A program that took this App's name or address there could read a post, the secret
//   in it too. The most it could then do is send made-up readings of the five kinds: the secret opens nothing else.
//   To replace the secret: delete `house-key` in the App's data, start the App again, and give Home Assistant the new one.
// - A kind that isn't one of the five (a door, a lock, motion, who is home, a camera, a light) refuses the whole post. A
//   reading says too what Home Assistant has its device down as, and one that isn't its kind's sort (SOURCE) is silent: its
//   value goes no further than here.
// - Nothing sent is ever logged: refusals are counted by their reason, and the counts said once an hour.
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
export const POST_MAX = 16 * 1024;
export const BODY_MAX = 64 * 1024;                 // Bun's own limit, for anyone: past it the connection ends
export const READ_MS = 5_000;                      // the whole body, not each part of it
export const POST_EVERY_MS = 50_000;               // a minute, less what a busy machine can shift one by
export const KEY_AGAIN_MS = 5 * 60_000;
export const POST_SKEW_MS = 5 * 60_000;            // both clocks are one machine's; past this a post is an old one played again
export const COUNTS_MS = 3600_000;
const SENT_MAX = 2 * READS_MAX;                    // more than the list holds, so a post with some off the list isn't lost
const CLOCK_SET = Date.parse("2026-12-01T00:00:00Z");   // before this the machine's clock isn't set yet

// Whether nothing is there. Anything else that goes wrong is a fault of the moment, and what is there may be whole.
export const isGone = (path: string): boolean => { try { lstatSync(path); return false; } catch (e) { return e instanceof Error && "code" in e && e.code === "ENOENT"; } };
// The App's own secret for the house: made once, readable by root alone, in no option and in no log. Null when it can't be
// read just now or can't be made: then nothing is taken, and it is asked for again. One that was read and isn't a secret
// is replaced; one that couldn't be read never is.
export function houseKey(path: string, read: (path: string) => Buffer | string, log: (line: string) => void): string | null {
  try {
    if (!isGone(path)) {
      const b = read(path);
      if (typeof b === "string") throw new Error("unread");
      const key = b.toString("utf8").trim();
      if (/^[A-Za-z0-9_-]{43}$/.test(key)) return key;
      log("the secret for his home's readings wasn't whole, so a new one was made. Home Assistant needs it again (the App's documentation, Your home's readings)");
    }
    const key = randomBytes(32).toString("base64url");
    writeSecret(path, `${key}\n`);
    return key;
  } catch { log("the secret for his home's readings can't be read or kept, so none are taken. It is tried again"); return null; }
}

export interface Heard { kind: HouseKind; val: number | null; state?: HouseRead["state"]; said: boolean; at: number; deg?: "F" | "C" }   // said: it is there and says something; at: when its device last did; deg: a temp's unit
export interface Post { at: number; read: Map<string, Heard>; wild: number; odd: number }   // taken as silent: wild, numbers its kind can't have; odd, those from another sort of device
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
// A post, or why it isn't one. The shape is exact: a field it doesn't know refuses it, so nothing extra comes in unnoticed.
export function postOf(text: string, now: number): Post | Refusal {
  let p: unknown;
  try { p = JSON.parse(text); } catch { return "shape"; }
  if (!isObject(p) || !only(p, ["v", "at", "read"]) || p.v !== 1 || !isMoment(p.at) || !Array.isArray(p.read) || p.read.length > SENT_MAX) return "shape";
  // The kinds first, all of them: one it never takes refuses the post, whatever else is wrong with it.
  if (p.read.some((r) => isObject(r) && !isHouseKind(r.kind))) return "kind";
  const sent = Date.parse(p.at);
  if (now < CLOCK_SET || Math.abs(now - sent) > POST_SKEW_MS) return "time";
  const read = new Map<string, Heard>();
  let wild = 0, odd = 0;
  for (const r of p.read) {
    if (!isObject(r) || !only(r, ["k", "kind", "val", "state", "at", "dom", "cls", "unit"]) || !isHouseKey(r.k) || !isHouseKind(r.kind) || read.has(r.k)) return "shape";
    const { kind, val, state } = r;
    if (val !== null && typeof val !== "number") return "shape";
    if (state !== undefined && state !== null && (kind !== "unit" || typeof state !== "string" || !/^[a-z_]{1,24}$/.test(state))) return "shape";
    const fits = fitsKind(kind, val), word = typeof state === "string" && state !== "unknown" && state !== "unavailable";
    if (val !== null && !fits) wild++;
    if (r.at !== null && !isMoment(r.at) || r.at === null && (fits || word)) return "shape";
    if ((fits || word) && !fitsSource(kind, r.dom, r.cls, r.unit)) { odd++; read.set(r.k, { kind, val: null, said: false, at: 0 }); continue; }
    // A unit that says a word this doesn't know is heard, and shows no word.
    read.set(r.k, { kind, val: fits ? tenth(val) : null, ...(word && isUnitState(state) ? { state } : {}), said: fits || word, at: r.at === null ? 0 : Math.min(Date.parse(r.at), sent), ...(kind === "temp" && fits ? { deg: r.unit === "\u00b0C" ? "C" as const : "F" as const } : {}) });
  }
  return { at: sent, read, wild, odd };
}

export interface HouseInDeps {
  key: () => string | null;                        // asked for again while there is none
  now: () => number;
  steady: () => number;                            // a clock nobody can set, for the minute
  log: (line: string) => void;
  take: (post: Post) => void;                      // what the house says (link/house.ts)
  since: number | null;                            // the last post kept before this start (HouseStore.taken): no older one is taken
  readMs?: number;
}
export class HouseIn {
  private last = -Infinity;                        // when one was last taken, by the steady clock
  private at: number;                              // that post's own time
  private key: string | null = null;
  private asked = -Infinity;
  private counts = new Map<Refusal, number>();
  private said = -Infinity;
  constructor(private d: HouseInDeps) { this.at = d.since ?? -Infinity; this.askKey(); }
  private askKey(): void {
    if (this.key || this.d.steady() - this.asked < KEY_AGAIN_MS) return;
    this.asked = this.d.steady();
    this.key = this.d.key();
  }

  // Whether it has a secret to know a post by.
  keyed(): boolean { return this.key !== null; }

  // One request. Never throws. Every stranger gets the same answer, and so does everyone with the secret.
  async handle(req: Request, ip: string | undefined): Promise<Response> {
    let no: Refusal | null, status = 404;
    try {
      no = this.stranger(req, ip);
      if (!no) { status = 204; no = await this.judge(req); }
    } catch { no = "error"; }
    if (no) this.counts.set(no, (this.counts.get(no) ?? 0) + 1);
    return new Response(null, { status, headers: { connection: "close" } });
  }
  private stranger(req: Request, ip: string | undefined): Refusal | null {
    if (ip !== CORE) return "address";
    const url = new URL(req.url);
    if (req.method !== "POST" || url.pathname !== HOUSE_PATH || url.search) return "path";
    return this.key && sameKey(req.headers.get(HOUSE_HEADER) ?? "", this.key) ? null : "secret";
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
    this.last = t; this.at = post.at;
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
