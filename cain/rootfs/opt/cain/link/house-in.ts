// The house, one way in: Home Assistant posts its readings here and this only listens (surface/shared/house.ts has the
// kinds, link/house.ts what becomes of them).
//
// What always holds:
// - Nothing here can reach Home Assistant or change anything in the house. The App has no address, token or permission for
//   it, and the answer is a number with no words: 204 for a post taken, 404 for everything else.
// - A post counts only from the internal gateway, which is where Home Assistant's own calls come from, with the secret.
//   Both are looked at before a byte of the body. Other Apps on the host's network share that address, so the secret is
//   what proves it; the address keeps out every other container and this App's own programs.
// - At most one a minute, 16 KB, in the one shape. Only a caller with the secret uses the minute up.
// - A kind that isn't one of the five (a door, a lock, motion, who is home, a camera, a light) refuses the whole post.
// - Nothing sent is ever logged: refusals are counted by their reason, and the counts said once an hour.
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { fitsKind, type HouseKind, isHouseKey, isHouseKind, isUnitState, READS_MAX, tenth, type HouseRead } from "../surface/shared/house";
import { isMoment } from "../surface/shared/sealed";
import { boundedText, sameKey } from "./auth";
import { writeSecret } from "./site";

export const HOUSE_PORT = 8101;                    // on the internal network only: config.yaml publishes no port
export const HOUSE_PATH = "/house";
export const HOUSE_HEADER = "x-house-key";         // a header, since Home Assistant logs a failed call's address and body
export const CORE = "172.30.32.1";
export const POST_MAX = 16 * 1024;
export const POST_EVERY_MS = 60_000;
export const POST_SKEW_MS = 5 * 60_000;            // both clocks are one machine's; past this a post is an old one played again
export const COUNTS_MS = 3600_000;
const SENT_MAX = 2 * READS_MAX;                    // more than the list holds, so a post with some off the list isn't lost
const CLOCK_SET = Date.parse("2026-12-01T00:00:00Z");   // before this the machine's clock isn't set yet

// The App's own secret for the house: made once, readable by root alone, in no option and in no log. Null when it can be
// neither read nor made: then nothing is taken.
export function houseKey(path: string, read: (path: string) => Buffer | string, log: (line: string) => void): string | null {
  try {
    if (existsSync(path)) {
      const b = read(path), key = typeof b === "string" ? "" : b.toString("utf8").trim();
      if (/^[A-Za-z0-9_-]{43}$/.test(key)) return key;
      log("the secret for his home's readings couldn't be read, so a new one was made. Home Assistant needs it again (the App's documentation, Your home's readings)");
    }
    const key = randomBytes(32).toString("base64url");
    writeSecret(path, `${key}\n`);
    return key;
  } catch { log("the secret for his home's readings can't be kept, so none are taken"); return null; }
}

export interface Heard { kind: HouseKind; val: number | null; state?: HouseRead["state"]; said: boolean }   // said: it is there and says something
export interface Post { read: Map<string, Heard>; wild: number }   // wild: numbers its kind can't have, taken as silent
export type Refusal = "address" | "path" | "secret" | "often" | "size" | "shape" | "kind" | "time" | "error";
const WORDS: Record<Refusal, string> = {
  address: "from another address", path: "not a post to its path", secret: "without the right secret", often: "under a minute after the last", size: "too long",
  shape: "not in its shape", kind: "with a kind it never takes", time: "from another time", error: "stopped by an error",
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
  if (now < CLOCK_SET || Math.abs(now - Date.parse(p.at)) > POST_SKEW_MS) return "time";
  const read = new Map<string, Heard>();
  let wild = 0;
  for (const r of p.read) {
    if (!isObject(r) || !only(r, ["k", "kind", "val", "state"]) || !isHouseKey(r.k) || !isHouseKind(r.kind) || read.has(r.k)) return "shape";
    const { kind, val, state } = r;
    if (val !== null && typeof val !== "number") return "shape";
    if (state !== undefined && state !== null && (kind !== "unit" || typeof state !== "string" || !/^[a-z_]{1,24}$/.test(state))) return "shape";
    const fits = fitsKind(kind, val), word = typeof state === "string" && state !== "unknown" && state !== "unavailable";
    if (val !== null && !fits) wild++;
    // A unit that says a word this doesn't know is heard, and shows no word.
    read.set(r.k, { kind, val: fits ? tenth(val) : null, ...(word && isUnitState(state) ? { state } : {}), said: fits || word });
  }
  return { read, wild };
}

export interface HouseInDeps {
  key: string | null;
  now: () => number;
  steady: () => number;                            // a clock nobody can set, for the minute
  log: (line: string) => void;
  take: (post: Post) => void;                      // what the house says (link/house.ts)
}
export class HouseIn {
  private last = -Infinity;
  private counts = new Map<Refusal, number>();
  private said = -Infinity;
  constructor(private d: HouseInDeps) {}

  // One request. Never throws, and every refusal looks the same from outside.
  async handle(req: Request, ip: string | undefined): Promise<Response> {
    let no: Refusal | null;
    try { no = await this.judge(req, ip); } catch { no = "error"; }
    if (no) this.counts.set(no, (this.counts.get(no) ?? 0) + 1);
    return new Response(null, { status: no ? 404 : 204 });
  }
  private async judge(req: Request, ip: string | undefined): Promise<Refusal | null> {
    if (ip !== CORE) return "address";
    const url = new URL(req.url);
    if (req.method !== "POST" || url.pathname !== HOUSE_PATH || url.search) return "path";
    if (!this.d.key || !sameKey(req.headers.get(HOUSE_HEADER) ?? "", this.d.key)) return "secret";
    const t = this.d.steady();
    if (t - this.last < POST_EVERY_MS) return "often";
    this.last = t;
    const text = await boundedText(req, POST_MAX);
    if (text === null) return "size";
    const post = postOf(text, this.d.now());
    if (typeof post === "string") return post;
    this.d.take(post);
    return null;
  }
  // What was refused since the last line, by reason and number alone; at most one line an hour.
  report(): void {
    const t = this.d.steady();
    if (!this.counts.size || t - this.said < COUNTS_MS) return;
    this.said = t;
    this.d.log(`readings from his home not taken: ${[...this.counts].map(([why, n]) => `${n} ${WORDS[why]}`).join(", ")}`);
    this.counts.clear();
  }
}
// The port, with nothing else behind it. Bun's own answer to a long body (413) would tell a stranger there is something
// here, so it is left to handle(), which reads no body of a stranger's and 16 KB at most of Home Assistant's.
export const openHouse = (house: HouseIn, port = HOUSE_PORT) => Bun.serve({
  port, hostname: "0.0.0.0", idleTimeout: 10, maxRequestBodySize: Number.MAX_SAFE_INTEGER, development: false,
  fetch: (req, server) => house.handle(req, server.requestIP(req)?.address), error: () => new Response(null, { status: 404 }),
});
