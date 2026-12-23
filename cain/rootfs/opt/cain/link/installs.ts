// Cain's side of what Keeper holds against an install with no tap (Cain 0.35.7, Keeper 0.4.0 hold.ts). Nothing here turns
// such installs on.
//   Keeper lets only the owner's signed word loosen it. That word is signed here with the link's Ship key, only while one of
//   his own Discord taps is being handled (core.ts holdTap, keeperOn, keeperStop, nameHeads): no route, file or line of
//   Cain's reaches this. What makes Keeper stricter needs no signature, so a Stop is told even when it can't be signed.
//   Never signed unless Cain runs as his own user: the old way his session is root and could read the key.
import { b64url } from "../ship-token";

export const HOLD_APPS: Record<string, string> = { "0fcc2575_harness": "Harness" };   // Keeper's report.ts REPORT_APPS
export const HOLD_PREFIX = "k:hold:";
export const HOLD_LABEL: Record<string, string> = { running: "Tell Keeper to go on" };
export const holdLabel = (slot: string) => HOLD_LABEL[slot] ?? "End the pause";
export const OLD_WAY = "Cain isn't running in his locked-down way, so the key that signs your tap could be read, and the tap isn't signed";
export const NO_ANSWER = "Keeper didn't answer";
// Each call's limit: a tap's four calls together stay under half a minute, so two taps in line are both answered in one.
export const CALL_MS = 6_000;
const ENROLL = /^[0-9a-f]{16}$/, CHALLENGE = /^[0-9a-f]{24}$/, NO_TAP = "no tap on record", STOPPED = "your Stop";

type Reply = { status: number; body: any } | null;
export interface KeeperTalk {
  call: (path: string, body: unknown | undefined, ms: number) => Promise<Reply>;   // body undefined: a GET
  sign?: (data: Buffer) => Buffer;   // the Ship key; absent: there is none
  own: () => boolean;                // whether Cain runs as his own user, read anew each time
}
// Keeper's answer: whether it keeps his Stop, and each App's pause (why it gives; "" when none is recorded).
export interface Holds { stopped: boolean; paused: Record<string, string | null> }
export const cannot = (d: KeeperTalk): string => !d.sign ? "the link has no Ship key to sign your tap with" : d.own() ? "" : OLD_WAY;
// Keeper's words, made plain enough for a card.
export const plain = (v: unknown) => String(v ?? "").replace(/[^\x20-\x7e]|[*_`~<>@\[\]\\|]/g, " ").replace(/\s+/g, " ").trim().slice(0, 200).replace(/\.$/, "");
const said = (r: Reply) => !r ? NO_ANSWER : plain(r.body?.why) || `Keeper answered ${r.status}`;

// null: no answer that can be used. "none": a Keeper from before 0.4.0, which holds nothing.
export async function readHolds(d: KeeperTalk): Promise<Holds | "none" | null> {
  const out: Holds = { stopped: false, paused: {} };
  for (const app of Object.keys(HOLD_APPS)) {
    const r = await d.call(`/installs?app=${app}`, undefined, CALL_MS), b = r?.body;
    if (r?.status === 404) return "none";
    if (r?.status !== 200 || typeof b?.paused !== "boolean" || typeof b.stop !== "string") return null;
    out.stopped ||= b.stop === "stopped";
    out.paused[app] = b.paused ? (b.paused_why === NO_TAP ? "" : plain(b.paused_why)) : null;
  }
  return out;
}
// What a card for that slot shows: "" when there is nothing he could end. No tap on record yet is no news to him.
export const shows = (h: Holds, slot: string): string => slot === "running" ? (h.stopped ? STOPPED : "") : h.paused[slot] ?? "";
const over = (h: Holds, slot: string) => slot === "running" ? !h.stopped : h.paused[slot] === null;

function word(d: KeeperTalk, claim: Record<string, unknown>): string {
  const no = cannot(d);
  if (no) throw new Error(no);
  const body = `own1.${b64url(Buffer.from(JSON.stringify({ v: 1, kind: "installs", ...claim })))}`;
  return `${body}.${b64url(d.sign!(Buffer.from(body)))}`;
}
async function challenge(d: KeeperTalk, slot: string): Promise<{ enroll: string; challenge: string } | string> {
  const r = await d.call("/installs", { do: "challenge", say: slot }, CALL_MS), b = r?.body;
  if (r?.status !== 200) return said(r);
  return ENROLL.test(b?.enroll) && CHALLENGE.test(b?.challenge) ? { enroll: b.enroll, challenge: b.challenge } : "Keeper's answer couldn't be read";
}

// His tap that loosens a slot. shown: what his card says (null: Turn back on, which shows nothing of Keeper's). may: why not,
// asked again right before the signing (a Stop since). The challenge is taken before the state is read: a bad install after
// it voids it at Keeper, and one before it is seen here, so his word never counts for a state his card didn't show.
export type Loosened = { ok: true } | { ok: false; why: string; changed?: boolean };
export async function loosen(d: KeeperTalk, slot: string, shown: string | null, may: () => string): Promise<Loosened> {
  const no = cannot(d);
  if (no) return { ok: false, why: no };
  const c = await challenge(d, slot);
  if (typeof c === "string") return { ok: false, why: c };
  if (shown !== null) {
    const h = await readHolds(d);
    if (!h || h === "none") return { ok: false, why: NO_ANSWER };
    if (shows(h, slot) !== shown) return { ok: false, why: "it changed", changed: true };
  }
  const stop = may();
  if (stop) return { ok: false, why: stop };
  const r = await d.call("/installs", { do: "word", word: word(d, { say: slot, ...c }) }, CALL_MS);
  if (r?.status === 200 && r.body?.status === "taken") return { ok: true };
  if (r) return { ok: false, why: said(r) };
  const h = await readHolds(d);        // no answer to the word itself: Keeper may have taken it
  return h && h !== "none" && over(h, slot) ? { ok: true } : { ok: false, why: NO_ANSWER };
}

// His Stop. Signed (his tap), it also spends a word of his still on its way; else, or if that isn't taken, it is told plainly.
export async function tellStop(d: KeeperTalk, tap: boolean): Promise<boolean> {
  if (tap && !cannot(d)) {
    const c = await challenge(d, "running");
    if (typeof c !== "string" && (await d.call("/installs", { do: "word", word: word(d, { say: "stop", ...c }) }, CALL_MS))?.status === 200) return true;
  }
  return (await d.call("/installs", { do: "stop" }, CALL_MS))?.status === 200;
}

// The head his Ship card named, for each watched App it installs: "" once Keeper has them all, else why not. The same word
// goes once more when Keeper doesn't answer: if it had it, Keeper only lists that head twice among its newest 20.
export async function nameHead(d: KeeperTalk, bumps: { app: string; version: string }[], head: string): Promise<string> {
  const no = cannot(d);
  if (no) return no;
  for (const [app, name] of Object.entries(HOLD_APPS)) for (const b of bumps.filter((x) => x.app === name)) {
    const c = await challenge(d, "running");           // only for the enrollment the word is bound to
    if (typeof c === "string") return c;
    const w = word(d, { say: "head", enroll: c.enroll, app, version: b.version, head });
    let r: Reply = null;
    for (let i = 0; i < 2 && !r; i++) r = await d.call("/installs", { do: "word", word: w }, CALL_MS);
    if (r?.status !== 200) return said(r);
  }
  return "";
}

// The link's words. Never that an install would go in alone: that is off.
const when = (ms: number, tz: string) => new Intl.DateTimeFormat("en-US", { timeZone: tz, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(ms));
export function holdLine(slot: string, shown: string, at: number, tz: string): string {
  return slot === "running" ? `Keeper still has your Stop for installs without your tap (first seen ${when(at, tz)}), though things are back on here.`
    : `Installs of ${HOLD_APPS[slot]} without your tap are paused (first seen ${when(at, tz)}): ${shown}.`;
}
export const holdCardText = (slot: string, shown: string, at: number, tz: string) => `${holdLine(slot, shown, at, tz)} `
  + (slot === "running" ? "Your tap below tells Keeper things are back on." : "Your tap below ends that pause.")
  + " It installs nothing and turns nothing else on. Your Ship taps work either way, so this can wait.";
export const holdShipLine = (slot: string, shown: string, at: number, tz: string, no: string) => `${holdLine(slot, shown, at, tz)} `
  + (no ? `Your Ship tap installs as always. Your tap can't end this now: ${no}.` : "Your Ship tap installs as always and doesn't end this; the button on its own card does.");
export const HOLD_DONE = (slot: string) => slot === "running" ? "Done: Keeper knows things are back on." : "Done: Keeper ended the pause.";
export const HOLD_CHANGED = "This changed since the card went up, so nothing was done.";
