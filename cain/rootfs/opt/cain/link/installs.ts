// What Keeper holds against an install with no tap (Keeper 0.4.0 hold.ts). Nothing here turns such installs on.
// The owner's signed word loosens it: signed only while core.ts handles his own Discord tap, and only while Cain runs as his
// own user. Stricter needs no signature.
import { b64url } from "../ship-token";

export const HOLD_APPS: Record<string, string> = { "0fcc2575_harness": "Harness" };   // Keeper's REPORT_APPS
export const HOLD_PREFIX = "k:hold:", CHANGED = "This changed since the card went up, so nothing was done.";
export const holdLabel = (slot: string) => slot === "running" ? "Tell Keeper to go on" : "End the pause";
export const NOT_OWN = "Cain isn't running in his locked-down way, so the key that signs your tap could be read, and the tap isn't signed";
const NO_ANSWER = "Keeper didn't answer", STOPPED = "your Stop";
export const CALL_MS = 6_000;   // a tap makes four calls at most: two in line fit in a minute

type Reply = { status: number; body: any } | null;
export interface KeeperTalk {
  call: (path: string, body: unknown, ms: number) => Promise<Reply>;   // body undefined: a GET
  sign?: (data: Buffer) => Buffer;
  own: () => boolean;   // Cain runs as his own user
}
// alone: no-tap installs are on. paused, by App: why ("" when Keeper only has no tap on record, which is no news to him), or null.
export interface Held { enroll: string; alone: boolean; stopped: boolean; paused: Record<string, string | null> }
export type Loosened = { ok: boolean; why: string; changed?: boolean };
const no = (why: string, changed = false): Loosened => ({ ok: false, why, changed });
export const failed = (e: unknown) => no(`the link hit an error (${String(e).slice(0, 80)})`);
export const cannot = (d: KeeperTalk): string => !d.sign ? "the link has no Ship key to sign your tap with" : d.own() ? "" : NOT_OWN;
const plain = (v: unknown) => String(v ?? "").replace(/[^\x20-\x7e]|[*_`~<>@\[\]\\|]/g, " ").replace(/\s+/g, " ").trim().slice(0, 200).replace(/\.$/, "");
export const noAnswer = (r: Reply) => !r || r.status >= 500;
const said = (r: Reply) => !r ? NO_ANSWER : plain(r.body?.why) || `Keeper answered ${r.status}`;

// "none": a Keeper before 0.4.0.
export async function readHolds(d: KeeperTalk): Promise<Held | "none" | null> {
  const out: Held = { enroll: "", alone: false, stopped: false, paused: {} };
  for (const app of Object.keys(HOLD_APPS)) {
    const r = await d.call(`/installs?app=${app}`, undefined, CALL_MS), b = r?.body;
    if (r?.status === 404) return "none";
    if (r?.status !== 200 || typeof b?.paused !== "boolean" || typeof b.stop !== "string") return null;
    out.stopped ||= b.stop === "stopped"; out.alone ||= b.alone === true; out.enroll = String(b.enroll_id ?? "");
    out.paused[app] = !b.paused ? null : b.paused_why === "no tap on record" ? "" : plain(b.paused_why);
  }
  return out;
}
export const shows = (h: Held, slot: string): string => (slot === "running" ? h.stopped && STOPPED : h.paused[slot]) || "";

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

// shown: what his card says (null: Turn back on). may: why not, asked again right before the signing. The challenge comes before
// the state: a bad install after it voids it at Keeper, one before it is seen here.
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
// Signed (his tap), a Stop also spends a word of his still on its way; else, or not taken, it is told plainly. Not once he has turned things back on.
export async function tellStop(d: KeeperTalk, tap: boolean, still: () => boolean): Promise<boolean> {
  const c = tap && !cannot(d) ? await challenge(d, "running") : "";
  if (typeof c !== "string" && still() && (await d.call("/installs", word(d, { say: "stop", ...c }), CALL_MS))?.status === 200) return true;
  return !still() || (await d.call("/installs", { do: "stop" }, CALL_MS))?.status === 200;
}
// The head of his Ship card, for each watched App its question (its first line, the link's own) names. why "": told; lost: Keeper refused it.
// enroll: as last read, to sign at the tap with Keeper down. keep: the one word sent again for that version, or none.
export async function nameHead(d: KeeperTalk, card: string, head: string, enroll: string, keep: (key: string, word?: string) => void): Promise<{ why: string; lost?: boolean }> {
  const asks = /^Ship .*\?/.exec(card)?.[0] ?? "";
  for (const [app, name] of Object.entries(HOLD_APPS)) {
    const version = new RegExp(`\\b${name} (\\d+\\.\\d+\\.\\d+)\\b`).exec(asks)?.[1];
    if (!version) continue;
    keep(`${app} ${version}`);   // an older tap's head never goes after this one's
    const c = cannot(d) || (enroll ? { enroll } : await challenge(d, "running"));
    if (typeof c === "string") return { why: c };
    const w = word(d, { say: "head", enroll: c.enroll, app, version, head }), r = await d.call("/installs", w, CALL_MS);
    if (noAnswer(r)) keep(`${app} ${version}`, w.word);
    if (r?.status !== 200) return { why: said(r), lost: !noAnswer(r) };
  }
  return { why: "" };
}

export function pauseLine(slot: string, x: { shown: string; at: number }, tz = "America/New_York"): string {
  const seen = `first seen ${new Intl.DateTimeFormat("en-US", { timeZone: tz, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(x.at)}`;
  return slot === "running" ? `Keeper still has your Stop for installs without your tap (${seen}), though things are back on here.`
    : `Installs of ${HOLD_APPS[slot]} without your tap are paused (${seen}): ${x.shown}.`;
}
export const HEAD_LOST = "Keeper didn't get which change your Ship tap was for. If that version fails, it may remember only its number.";
export const HOLD_ASK = " Your tap below ends that. It installs nothing and turns nothing on.";
export const holdOnShip = (why: string, alone: boolean) => " Your Ship tap installs as always"
  + (why ? `. Your tap can't end this now: ${why}.` : alone ? " and doesn't end this; the button on its own card does." : ". Such installs are off anyway, so there is nothing to do.");
