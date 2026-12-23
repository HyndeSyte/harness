// What Keeper holds against an install with no tap (Keeper 0.4.0 hold.ts), from the link's side. Nothing here turns such
// installs on.
//   Only the owner's signed word loosens it. It is signed here with the Ship key, only while core.ts handles his own Discord
//   tap: no route, file or line of Cain's reaches this. Stricter needs no signature, so a Stop is told even unsigned.
//   Never signed unless Cain runs as his own user: else his session could read the key.
import { b64url } from "../ship-token";

export const HOLD_APPS: Record<string, string> = { "0fcc2575_harness": "Harness" };   // Keeper's REPORT_APPS
export const HOLD_PREFIX = "k:hold:", CHANGED = "This changed since the card went up, so nothing was done.";
export const holdLabel = (slot: string) => slot === "running" ? "Tell Keeper to go on" : "End the pause";
export const NOT_OWN = "Cain isn't running in his locked-down way, so the key that signs your tap could be read, and the tap isn't signed";
const NO_ANSWER = "Keeper didn't answer", STOPPED = "your Stop";
export const CALL_MS = 6_000;   // a tap makes four calls at most, so two taps in line are both answered within a minute

type Reply = { status: number; body: any } | null;
export interface KeeperTalk {
  call: (path: string, body: unknown, ms: number) => Promise<Reply>;   // body undefined: a GET
  sign?: (data: Buffer) => Buffer;
  own: () => boolean;   // Cain runs as his own user, read anew each time
}
// paused, by App: why ("" when Keeper only has no tap on record, which is no news to him), or null.
export interface Holds { stopped: boolean; paused: Record<string, string | null> }
export type Loosened = { ok: boolean; why: string; changed?: boolean };
const no = (why: string, changed = false): Loosened => ({ ok: false, why, changed });
export const failed = (e: unknown) => no(`the link hit an error (${String(e).slice(0, 80)})`);
export const cannot = (d: KeeperTalk): string => !d.sign ? "the link has no Ship key to sign your tap with" : d.own() ? "" : NOT_OWN;
const plain = (v: unknown) => String(v ?? "").replace(/[^\x20-\x7e]|[*_`~<>@\[\]\\|]/g, " ").replace(/\s+/g, " ").trim().slice(0, 200).replace(/\.$/, "");
const said = (r: Reply) => !r ? NO_ANSWER : plain(r.body?.why) || `Keeper answered ${r.status}`;

// null: no answer that can be used. "none": a Keeper before 0.4.0.
export async function readHolds(d: KeeperTalk): Promise<Holds | "none" | null> {
  const out: Holds = { stopped: false, paused: {} };
  for (const app of Object.keys(HOLD_APPS)) {
    const r = await d.call(`/installs?app=${app}`, undefined, CALL_MS), b = r?.body;
    if (r?.status === 404) return "none";
    if (r?.status !== 200 || typeof b?.paused !== "boolean" || typeof b.stop !== "string") return null;
    out.stopped ||= b.stop === "stopped";
    out.paused[app] = !b.paused ? null : b.paused_why === "no tap on record" ? "" : plain(b.paused_why);
  }
  return out;
}
export const shows = (h: Holds, slot: string): string => (slot === "running" ? h.stopped && STOPPED : h.paused[slot]) || "";

function word(d: KeeperTalk, claim: Record<string, unknown>): { do: string; word: string } {
  if (cannot(d)) throw new Error(cannot(d));
  const body = `own1.${b64url(Buffer.from(JSON.stringify({ v: 1, kind: "installs", ...claim })))}`;
  return { do: "word", word: `${body}.${b64url(d.sign!(Buffer.from(body)))}` };
}
async function challenge(d: KeeperTalk, slot: string): Promise<{ enroll: string; challenge: string } | string> {
  const r = await d.call("/installs", { do: "challenge", say: slot }, CALL_MS), { enroll, challenge } = r?.body ?? {};
  if (r?.status !== 200) return said(r);
  return /^[0-9a-f]{16}$/.test(enroll) && /^[0-9a-f]{24}$/.test(challenge) ? { enroll, challenge } : "Keeper's answer couldn't be read";
}

// shown: what his card says (null: Turn back on). may: why not, asked right before the signing. The challenge comes before the
// state: a bad install after it voids it at Keeper, one before it is seen here, so his word never counts for another state.
export async function loosen(d: KeeperTalk, slot: string, shown: string | null, may: () => string): Promise<Loosened> {
  const why = may() || cannot(d);
  if (why) return no(why);
  const c = await challenge(d, slot);
  if (typeof c === "string") return no(c);
  if (shown !== null) {
    const h = await readHolds(d);
    if (!h || h === "none") return no(NO_ANSWER);
    if (shows(h, slot) !== shown) return no("it changed", true);
  }
  if (may()) return no(may());
  const r = await d.call("/installs", word(d, { say: slot, ...c }), CALL_MS);
  if (r) return r.status === 200 && r.body?.status === "taken" ? { ok: true, why: "" } : no(said(r));
  const h = await readHolds(d);   // Keeper may have taken it
  return h && h !== "none" && (slot === "running" ? !h.stopped : h.paused[slot] === null) ? { ok: true, why: "" } : no(NO_ANSWER);
}
// Signed (his tap), a Stop also spends a word of his still on its way; else, or not taken, it is told plainly.
export async function tellStop(d: KeeperTalk, tap: boolean): Promise<boolean> {
  const c = tap && !cannot(d) ? await challenge(d, "running") : "";
  if (typeof c !== "string" && (await d.call("/installs", word(d, { say: "stop", ...c }), CALL_MS))?.status === 200) return true;
  return (await d.call("/installs", { do: "stop" }, CALL_MS))?.status === 200;
}
// The head his Ship card was for, for each watched App its question (its first line, the link's own) names. "": told.
export async function nameHead(d: KeeperTalk, card: string, head: string): Promise<string> {
  const asks = /^Ship .*\?/.exec(card)?.[0] ?? "";
  for (const [app, name] of Object.entries(HOLD_APPS)) {
    const version = new RegExp(`\\b${name} (\\d+\\.\\d+\\.\\d+)\\b`).exec(asks)?.[1];
    if (!version) continue;
    const c = cannot(d) || await challenge(d, "running");   // for its enrollment
    if (typeof c === "string") return c;
    const w = word(d, { say: "head", enroll: c.enroll, app, version, head });
    const r = await d.call("/installs", w, CALL_MS) ?? await d.call("/installs", w, CALL_MS);
    if (r?.status !== 200) return said(r);
  }
  return "";
}

export function holdLine(slot: string, x: { shown: string; at: number }, tz = "America/New_York"): string {
  const seen = `first seen ${new Intl.DateTimeFormat("en-US", { timeZone: tz, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(x.at)}`;
  return slot === "running" ? `Keeper still has your Stop for installs without your tap (${seen}), though things are back on here.`
    : `Installs of ${HOLD_APPS[slot]} without your tap are paused (${seen}): ${x.shown}.`;
}
export const HOLD_ASK = " Your tap below ends that. It installs nothing and turns nothing else on. Your Ship taps work either way, so this can wait.";
export const holdOnShip = (why: string) => why ? ` Your Ship tap installs as always. Your tap can't end this now: ${why}.`
  : " Your Ship tap installs as always and doesn't end this; the button on its own card does.";
