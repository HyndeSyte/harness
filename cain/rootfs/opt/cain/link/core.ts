// Cain's link to Dane on Discord, for everything his plugin can't do: taps,
// reactions, and cards. Plain code, no model.
//
// - Specialists (the Harness add-on, for calendars) hand cards here. A card waits
//   until Cain shows it, unchanged; Cain is told it's waiting. A card with buttons goes
//   out within about 2 minutes even if Cain is busy: if he hasn't shown it by then, the
//   sweep posts it by itself, under no item, and tells him; his later show only files
//   it under his item and question. If it can't go out, or its own expiry passes first
//   (then it never goes out), Cain is told once, with what it was. Only Stop notices
//   and "Cain can't reach you" alerts go straight out ("direct"). A specialist's card is
//   the specialist talking to the owner: the item Cain files it under is only a label,
//   so it goes out whoever holds that item, and whether or not the item is closed.
// - Every tap is checked here, within Discord's 3 seconds: Dane (the bot's owner,
//   who must also be the one Cain is paired with), in his DM, on a message this
//   link posted, still showing exactly what it posted (Cain can edit the bot's
//   messages, so a rewritten card is refused). A tap on a specialist's card goes
//   back to that specialist, which applies its own checks. A tap on Cain's own
//   question, and any reaction of Dane's to the bot's messages, go to Cain.
// - Every card knows its item (a PENDING id, or "none"), its question and when it
//   stops mattering. A sweep every minute takes the buttons off cards that were
//   answered, expired, or replaced by a newer card for the same item and question,
//   and off Cain's own asks and Ship cards whose item closed or is held by someone
//   other than Cain, and says so on the card. A specialist's card never loses its
//   buttons to a hold or a closed item. A tap on a card that stopped mattering is
//   answered in place: "This card expired; nothing was done."
// - Cain asks one question at a time: a new ask waits while another is open, and goes
//   out by itself when that one closes. Ship cards and specialists' cards don't wait.
// - Stop (wave 1, piece E): Dane's Stop tap, from any card of ours, stops everything:
//   the calendar specialist (the tap goes on to it, as before), Cain's Build and Ship
//   runs, his Ship cards and outside-review sends (../stop.ts). Only Dane's Turn back
//   on tap undoes it, from a card the link posted and still knows as live; Cain has no
//   command for it. Its notice says what stopped.
// - Ship (wave 1, piece B): main is locked so only the link's deploy key can update it
//   (deploykey.ts, RELEASING.md). His Ship tap lands that pull request's head in main,
//   here, after the checks in merge.ts, one at a time, and never while stopped; his card
//   then says how it went. A Ship card carries a line of the link's own, from GitHub:
//   how much the pull request changes and the parts that matter most. Once it's in
//   main, the tap is signed (../ship-token.ts) with a key only the link is meant to read
//   (shipkey.ts), for that pull request and head, good for 2 hours: Cain's Ship run,
//   which installs it, needs that token.
// - Cards as data (piece D): every message the link posts records the labels of its
//   buttons, kept after they come off, and Cain's lines and answers name them. The link
//   publishes the cards (no text) for the reply hook, with the ids of Cain's own replies
//   (the only messages he may edit), and reads any message back from Discord for
//   keeper.sh card.
// - The gate (piece D, ../gate/rules.ts), enforcing since 0.10.0. Cain's words through the
//   link (asks and their options, Ship cards, the morning message, the connector notice):
//   "add-on" fixed before anything is posted, and the answer says so; any em dash (only he
//   knows whether he meant a range or a break), a hidden count, machine text, or a button
//   the card lacks refused. The specialist's cards: fixed and posted, never refused (a
//   refused card would be lost to him), an em dash made ", " only between plain words and
//   any other kept as it is; Cain hears once what the gate flagged.
//   Its notes after a tap, and the link's own words: fixed only. Every hit is logged, its
//   excerpt with links cut to their host. The replay runs the same rules over his DM,
//   reading only. Cain's edit allowlist holds his replies alone: never a message the link
//   knows as its own, whatever a note or a transcript says. Since 0.11.0 (../gate/cain.ts),
//   a Reviewed line in his asks, their options, the morning message and the connector
//   notice must be one the review service gave, word for word, and his line on a Ship card
//   may claim no checks or review: the link adds those itself.
// - Ship cards built from GitHub and the review service (0.11.0): the question names each
//   App and version the tap installs, a line from GitHub has the pull request's title, how
//   much it changes, the parts that matter most and its checks (read as the landing reads
//   them: a failed check, or one not run yet, refuses the card, and pcjobs-windows, whenever
//   the head's tests.yml names it or it ran there, refuses it unless every run of it GitHub
//   lists for that very head passed (merge.ts judgeChecks); merged at that head, it's in
//   main already), and the last line is the review service's own for the review Cain names,
//   which must be a review of that very head. Cain's words say only what Dane will notice, on
//   one line. Anything going wrong while the new lines are built gives the card as it was
//   (never no card).
// - Stop within reach (0.10.0): one red Stop on its own row sits on the newest plain bot
//   message (Cain's reply, or a notice of the link's, that asks nothing), never on an ask,
//   a Ship card, a specialist's card, the connector notice, a permission prompt or the
//   morning message. Notices carry it when posted; Cain's replies get it when the
//   PostToolUse hook (../hooks/discord-sent.ts) says what went out. It moves only when
//   none of the newest 5 bot messages carries a Stop, Stop first on the new message and
//   then off the old; moves wait for a quiet channel, in the same queue as his Stop taps
//   and the notices that may carry it, so none lands with Stop once he has stopped. Only
//   Discord refusing a message (a 4xx) three times retires it as a holder; when Discord
//   doesn't answer, moves back off and try again. While stopped it comes off, and Turn
//   back on is kept within reach instead, even when the Stop state can't be read. After
//   Turn back on, the notice's own Stop is the one until it's out of reach; when the moving
//   Stop then goes onto a newer message, the notice's comes off.
import { createHash } from "node:crypto";
import { cainReasons, type CainHit, claimsReview, codesHits, mayHaveCode, recordItems, reviewedHits, shipWordsHits } from "../gate/cain";
import { asksSomething, snowflakeTime } from "../gate/plugin";
import { decideSend, type CardsView, type CardView, type Decision, type Writer } from "../gate/send";
import { AT, check as gateCheck, type Context, fixedWhat, type Hit, hostsOnly, imperative, reasonParts, RULES, RULES_VERSION, whyOf } from "../gate/rules";
import { keyOfRef, safeId } from "../review/core";
import { effectiveCap, GRANT_MAX, grantedRounds, grantsFor, GrantUnsaved, lastRound, type GrantRec, type Grants } from "../review/grants";
import { freshReviewed, type Reviewed } from "../reviewed";
import { DECISION_OPTIONS, RISK, armedFor, decisionSummary, decisionText, DecisionsUnsaved, fallbackText, namesRoundPastCap, type CapState, type Decided } from "./cap";
import { answeredSince } from "../review/cut";
import { holdLine, labelOf, logLine, type Label, type Verdict } from "../guard";
import { countedRounds, decisionOf, type DecisionRec, type Rounds } from "../review/rounds";
import { claimFor, type Claim, SHIP_REPOS } from "../ship-token";
import { ROTATION_ID } from "./rotation";
import { type DrillMode, type DrillPage, isDrillMode, VERSION as DRILL_VERSION } from "./drill";
import type { StopState } from "../stop";
import { judgeChecks, WINDOWS_CHECK, type AddedStep, type Facts, type HeadChecks, type Landed, type Limited, type OnlyMain, type Unclean } from "./merge";
import { asksChoice, listedInNeedsYou } from "../feed/core";
import { isLine } from "../surface/shared/canonical";
import { type Offer, offerOf } from "../surface/shared/talk";
import { answerable, greyedComponents, greyedState, greyIds, PAUSE_BOUND_MS, PAUSE_PENDING_GRACE_MS, PAUSE_STUCK_MS, pauseDue, type Paused, type PausedCard,
  type PauseStore, type PauseWhy, shapeOf, stillGreyed, ungreyed } from "./pause";
const REPLY = 4;                                       // an interaction's answer as a message of its own (ephemeral here)
const RESTART_TAP_LINE = "Cain is restarting, so that tap wasn't taken. Tap again in a few minutes.";
const SITE_RESTART_WHY = "Cain is restarting, so nothing was done: answer again in a few minutes";

export const STOP = "k:stop";
export const RESUME = "k:resume";
export const EXPIRED_TAP = "This card expired; nothing was done.";
export const ANSWERED_TAP = "You already answered this card.";
// His tap on the review cap's decision card that couldn't be kept (0.16.0, round 2): to him alone, the card stays up.
export const DECISION_UNSAVED = "Your answer couldn't be saved, so nothing was decided yet. The card is still up: tap your answer again.";
// His grant tap that couldn't be kept (0.18.0): to him alone, the card stays up.
export const GRANT_UNSAVED = "Your grant couldn't be saved, so no rounds were added yet. The card is still up: tap it again.";
export const GRANT_NO = "No";
// Keeper 0.1.9: the rotation card's one button (rotation.ts).
export const ROTATION_LABEL = "Old key replaced";
export const ROTATION_PREFIX = "k:rot:";
// Keeper 0.1.13: the drill card's one button (drill.ts). Only his tap on it sets the drill flag.
export const DRILL_LABEL = "Arm the drill";
export const DRILL_PREFIX = "k:drill:";
// Keeper 0.1.15 item 8: the refused-drill page's one button: his tap clears the refused intent, so installs go as usual again.
export const DRILL_CLEAR_LABEL = "Clear the drill";
export const DRILL_CLEAR = "k:drill-clear";
// Cain 0.35.7: the site feed's dry run card (feed/main.ts askCard). Only his tap on it turns that dry run on.
export const FEED_LABEL = "Turn it on";
export const FEED_PREFIX = "k:feed-on:";
export const FEED_STALE = "that filter run is no longer the one waiting";
// Review round 1, point 4: what a retired card says, and what a tap on one is told.
export const FEED_REPLACED = "Replaced by a newer filter run. Nothing was turned on.";
export const FEED_BACK = "Your site is updating again. Nothing to tap.";
export const FEED_STALE_TAP = "That filter run is no longer the newest one, so nothing was turned on.";
const FEED_BACK_WHY = "the site is updating again";
const FEED_ID = /^[0-9a-f]{16}$/;
// Keeper 0.1.15 item 21: quiet hours for the owner's keeper cards (the drill, rotation, retry and free-space cards): none goes out
// from 22:00 to 07:00 local; they wait and go at 07:00. Pages (the drill pages: a drill that installed nothing) and rollbacks
// (Keeper's own alerts, which never pass through the link) are never held.
export const QUIET_FROM = 22, QUIET_TO = 7;
export function quietHours(ms: number, tz = "America/New_York"): boolean {
  let h: number;
  try { h = zoned(ms, tz).hour; } catch { h = zoned(ms, "America/New_York").hour; }
  return h >= QUIET_FROM || h < QUIET_TO;
}
// Keeper 0.1.11: the card for a keeper claim or cancel that wasn't a plain success: its one button asks Cain for the Ship card again.
// (The free-space card of Keeper 0.1.10 has no button any more: nothing installs without Keeper's rollback.)
export const RETRY_LABEL = "Try again";
export const RETRY_PREFIX = "k:retry:";
const RETRY_ATTEMPT = /^(?:ship|drill)-(\d{1,9})-([a-z0-9_]{1,64})-[0-9a-f]{8}$/;
export const grantLabel = (n: number) => `Grant ${n} more round${n === 1 ? "" : "s"}`;
// First review of 0.18.0: an open grant card loses its buttons when another card's grant for the same
// change is written, and a grant tap whose checks no longer hold writes nothing; its card says why.
export const GRANT_REPLACED = "Replaced by a newer grant";
const GRANT_REFUSED = "Nothing was granted: ";
// Cain 0.19.1: grant cards and the review cap's ship-or-hold card are retired by the owner's review rule
// (R-013, Nov 26, 2026). A tap on one still up writes nothing; the card loses its buttons and says this.
// Cain 0.30.3: the rule's own exception ("If Dane himself asks for more rounds, that is his call") brings the
// grant card back, only after he asked and quoting his words (reviewGrant). A grant card from before 0.19.1
// carries no words of his, and stays retired.
export const RETIRED_GRANT = "This old grant card is retired, so nothing was granted.";
export const RETIRED_DECISION = "This choice is retired: a change with something serious left after its last review is held, and nothing was recorded.";
const ASKED_MAX = 200;              // 0.30.3: a laptop session's quote of his words, at most this long
const QUOTE_MAX = 300;              // 0.30.3: his Discord message as the card shows it; longer is cut, and the card says so
const ASK_FRESH_MS = 24 * 3_600_000;   // 0.30.3: his Discord message asking, at most this old (its Discord time, the link's clock)
// Cain 0.30.3: where his ask comes from. "discord": his own message in the DM, read by the link and shown whole
// (--reply-to). "laptop": a laptop session's note on the item, which the link can't check, so the card names it as
// Cain's quote. Only the literal string "laptop" names the laptop (a Map, so inherited names and arrays never match).
export type AskSource = "discord" | "laptop";
const ASK_FROM: ReadonlyMap<string, AskSource> = new Map([["laptop", "laptop"]]);
// A grant card is live only with his words asking: a missing or empty one is a card from before 0.19.1, retired.
const hasAsk = (g: { asked?: unknown } | undefined): boolean => !!g && typeof g.asked === "string" && g.asked.trim() !== "";
// His words as the card quotes them, and exactly what was changed for that, so the card can say it. The message gate
// refuses em dashes in a card, so each run of them (with the spaces around it) becomes a comma, and a run at the very
// start or end is left out; runs of spaces and line breaks become one space; past max it is cut with an ellipsis.
const DASH_RUN = /\s*\u2014+(?:\s*\u2014+)*\s*/g;
export function askWords(raw: string, max = Infinity): { text: string; note: string } {
  const trimmed = raw.trim();
  const spaced = trimmed.replace(/\s+/g, " ");
  let dashes = false, edge = false;
  let text = spaced.replace(DASH_RUN, (m: string, at: number, all: string) => {
    if (at === 0 || at + m.length === all.length) { edge = true; return ""; }
    dashes = true; return ", ";
  }).trim();
  let cut = false;
  const chars = [...text];
  if (chars.length > max) { text = chars.slice(0, max - 1).join("").trimEnd() + "\u2026"; cut = true; }
  const parts = [dashes && "dashes shown as commas", edge && "a dash at the start or end left out", spaced !== trimmed && "spacing tidied",
    cut && "cut short"].filter(Boolean) as string[];
  const note = parts.length ? `(${parts.join(", ").replace(/^./, (c) => c.toUpperCase())}.)` : "";
  return { text, note };
}
// 0.30.3: the message gate would change his quoted words in a way the card's note doesn't say.
export const QUOTE_CHANGED = "the message gate would change his words in a way the card can't say (it may only turn dashes into commas and tidy spacing), so the card can't show them as he wrote them";
const RETIRED_CAP = "the owner's review rule at the cap: a change whose last round left something serious is held, with one line to him, and he is never asked about rounds or risk";
// Second review of 0.18.0: a passing failure at his Grant tap (the holds file, the runner's records or the pull
// request's head can't be read just then) keeps the card's buttons, and he's told to try again in a minute.
export const grantRetry = (what: string) => `${what} can't be read right now, so nothing was granted yet. The card is still up: try again in a minute.`;
// How long his tap waits for GitHub's answer on the pull request's head, so it's answered within Discord's 3 seconds.
const GRANT_HEAD_MS = 2000;
export const EXPIRED = "Expired";
// The one card gate (round 3): asks, Ship cards, the review cap's decision card and a usage-guard hold's
// description all go through cainWords with this rule set, the same object, never a copied list.
export const CARD_RULES = AT.cain;
// The guard-hold route's bounds (round 3): calls a minute per caller, and how long an identical refusal
// (label and description) is logged once.
export const HOLDS_PER_MINUTE = 6;
export const HOLD_DEDUPE_MS = 10 * 60_000;
export const HOLD_ALARM_QUIET_MS = 3_600_000;
export const REPLACED = "Replaced by a newer card";
const COMPONENT = 3;
const ACK = 6;
const UPDATE = 7;
const EPHEMERAL = 64;
const REMEMBER_MS = 35 * 86400_000;
const DAY = 86400_000;
// -- answering from his site (0.28.0, org/projects/surface/answer-on-site-spec.md) ----------------------------
// Which choices a card offers his site, or null when it offers none. Only Cain's plain asks, Ship cards and a
// specialist's cards that ask him to choose; never a toggle, morning, rotation, drill, retry, grant or decision card,
// an enrollment card, nor Stop or Turn back on as a choice. A card offers nothing once it is answered, expired, gone,
// or while an answer from the site waits on the specialist. Ship's choices are always strong (his
// passkey); an ask's are ordinary; a specialist's are strong unless it marked that button ordinary (Card.ordinary).
// For an ask or Ship card the choice is the option's place (its button q:<..>:<i>); for a specialist's card `id` is
// the button's custom id. Its labels are the ones he sees on Discord, in order.
export const SITE_CHOICES_MAX = 5;
export const SITE_PENDING_MS = 2 * 60_000;        // an answer waiting on the specialist longer than this was cut off (a restart)
export interface SiteChoice { label: string; strong: boolean; id: string | null }
export type SiteOffer = { kind: "ask" | "ship" | "card"; choices: SiteChoice[] };
const TOGGLE_IDS = (id: unknown) => id === STOP || id === RESUME;
export function siteChoices(s: State, msgId: string, now: number): SiteOffer | null {
  const m = s.messages[msgId];
  if (!m || m.buttons !== true || m.outcome || m.gone || (m.expires != null && m.expires <= now) || m.until - DAY <= now) return null;
  if (m.sitePending && Math.abs(now - m.sitePending.at) < SITE_PENDING_MS) return null;
    // Up to five, each one line of at most 80 characters, no label twice (the snapshot's own rule for an offer).
  const ok = (labels: string[]) => labels.length > 0 && labels.length <= SITE_CHOICES_MAX && new Set(labels).size === labels.length
    && labels.every((l) => isLine(l, 80));
  if (m.kind === "ask" || m.kind === "ship") {
    const q = m.q;
    if (!q || q.used || m.grant || m.decision || (m.kind === "ship" && !m.ship) || !ok(q.options)) return null;
    return { kind: m.kind, choices: q.options.map((label) => ({ label, strong: m.kind === "ship", id: null })) };
  }
  if (m.kind !== "card" || typeof m.card !== "number" || m.question === "stop") return null;
  const c = s.cards[String(m.card)];
  if (!c || c.shown !== msgId || !asksChoice(m.labels, m.role, m.roled)) return null;
  if (c.site) return null;   // answered there only by his signed tap
  // Review round 3: only a card from a specialist that takes presses from his site (it sent its ordinary list).
  if (!Array.isArray(c.ordinary)) return null;
  const own = (c.rows ?? []).flatMap((r: any) => r?.components ?? []).filter((b: any) => !TOGGLE_IDS(b?.custom_id));
  // The buttons kept for the card must be the ones the message shows (its labels, the toggle row aside).
  const shown = (m.labels ?? []).filter((l) => l !== "Stop" && l !== "Turn back on");
  if (JSON.stringify(own.map((b: any) => String(b?.label ?? "").trim()).filter(Boolean)) !== JSON.stringify(shown)) return null;
  const choices = own.filter((b: any) => typeof b?.custom_id === "string" && b.custom_id.startsWith("k:"))
    .map((b: any) => ({ label: String(b.label ?? "").trim(), strong: !(c.ordinary ?? []).includes(b.custom_id), id: String(b.custom_id) }));
  return ok(choices.map((x) => x.label)) ? { kind: "card", choices } : null;
}
// What an answer from the site gets back from the link: applied, refused or expired, with a plain why (null when
// applied); retry: Discord couldn't be read, so nothing was done and it is tried again later; open: the card is still up.
// pending (review round 2): pressed on a specialist's card, and its outcome isn't known yet (the specialist answered 202
// or not at all): it may still apply, so nothing is recorded or said now; the specialist's note settles it later.
export interface SiteVerdict { state: "applied" | "refused" | "expired"; why: string | null; retry?: boolean; open?: boolean; pending?: boolean }
export const SITE_HOLD_MS = 30_000;
export const SITE_SHIP_LINE = "You tapped Ship on your site: it lands in 30 seconds unless you tap Stop.";
const SITE_SHOW_TRIES = 3;                // a site Ship's card edit and its line to him, each tried this often before it is refused
// The answers from his site that the record has as pressed. `said` is how one went: saved by whatever decided it, in that same
// save, and never worked out from anything else here. Without it, it isn't known yet: a Ship of his still being shown, which
// siteShipShown, a Stop or the sweep (retryLandings) ends, or a specialist's card, which its word ends or SITE_PENDING_MS.
export type Pressed = { nonce: string; at: number; said?: Pick<SiteVerdict, "state" | "why"> };
export const sitePressed = (s: State): Pressed[] => [...Object.values(s.sitePresses ?? {}),
  ...Object.values(s.messages).flatMap((m) => m.sitePress ?? [])];
export const siteLine = (label: string) => `Answered on your site: ${label}`;
export const ENROLL_PREFIX = "k:site:";
export const ENROLL_LIFE_MS = 30 * 60_000;
// Review round 4: "forget my iPad" from Cain only asks. The card names the device, and only his Remove it tap, on that
// card, for that device id, once, takes it off (site.ts forgetAnswer). Fix-only round 3: these two never start with
// ENROLL_PREFIX (or it with them), so a removal or keep tap can never be read as an enrollment one.
export const FORGET_PREFIX = "k:sitedel:";
export const KEEP_PREFIX = "k:sitekeep:";
export const FORGET_LIFE_MS = 24 * 3_600_000;
// Fix-only round 3: the short identifier a device is shown with, on the card asking to remove it and wherever the
// added devices are listed, so two with the same label can be told apart: the first 8 hex digits of its id, or the
// whole id when another device's id starts with the same 8.
export const DEVICE_TAG_LEN = 8;
export function deviceTag(id: string, ids: readonly string[]): string {
  const short = id.slice(0, DEVICE_TAG_LEN);
  return ids.some((x) => x !== id && x.slice(0, DEVICE_TAG_LEN) === short) ? id : short;
}
// A tap on a message of ours the link doesn't know, this soon after it went up: its post may not have been answered yet.
export const NOT_YET_TAP = "Home is still saving this card, so nothing was done yet. Tap it again in a moment.";
const NOT_YET_MS = 5 * 60_000;
// A set-up card's buttons carry its nonce: a tap proves which set-up it answers before the card's record is there.
const ENROLL_CID = /^k:site:(add|no):([^:]+)(?::([^:]+))?$/;
const siteButton = (cid: string) => cid.startsWith(ENROLL_PREFIX) || cid.startsWith(FORGET_PREFIX) || cid.startsWith(KEEP_PREFIX);
const HOUR = 3_600_000;
const FACTS_MS = 6_000;                  // how long a Ship card waits for GitHub (its facts and checks, asked at once) before it says it couldn't read them
// 0.12.2: the card's wait for the gate's head read ran out (an abort at its time limit), named as the gate's state unknown.
export const GATE_HEAD_TIMED_OUT = "the read of the pull request's head from GitHub was stopped at its time limit (a timeout)";
const SETTLE_MS = 10 * 60_000;           // a message younger than this may still be on its way into the state
const HEAD_EVERY_MS = 5 * 60_000;        // how often a Ship card's pull request is looked at
const LANDING_STALE_MS = 5 * 60_000;     // a landing still unsettled this long after his tap was cut off (a restart)
const LANDING_TRY_MS = 2 * 3_600_000;    // while GitHub doesn't answer, a landing is tried again this long after his tap
const KEY_CHECK_MS = DAY;                // how often the link asks GitHub whether it still knows the deploy key
const LANDING_LINE = "You tapped Ship: landing it in main now.";
const STOPPED_FIRST: Landed = { ok: false, why: "his Stop came first", again: false, stopped: true };
const HISTORY_PAGES = 5;                 // the one-time look over his DM: up to 500 messages back
const DISCORD_EPOCH = 1420070400000;     // what the time in a Discord id counts from
const ASK_GRACE_MS = 2 * 3_600_000;      // an ask lives until the first morning check-in at least this far off
const SHOW_WAIT_MS = 2 * 60_000;         // a card with buttons Cain hasn't shown by then goes out by itself
// The PC job keeper's lines to him (pcjobs/main.ts tell): each names what happened and the fix,
// with its Troubleshooting row in cain/docs/pc-jobs.md.
export const PC_NOTICES: Record<string, string> = {
  reuse_migrated: "Your PC job keeper counted a tap of yours approving a reused value as used: an older version wrote it down without the record that could show whether its job reached your PC. If you still want that check, Cain asks you again.",
  reuse_shallow: "Your PC job keeper can't settle a tap of yours approving a reused value, because its copy of the PC job queue is shallow. Fix: delete the pc-jobs folder in the Cain App's data and restart the App (pc-jobs.md, Troubleshooting). Other PC jobs go on, and the tap stays used meanwhile.",
  queue_branch_missing: "Your PC job keeper stopped: the PC job queue's main branch is missing on GitHub while a tap of yours approving a reused value waits to be settled. Fix: restore the main branch in the pc-jobs repository (pc-jobs.md, Troubleshooting). The keeper goes on by itself once it is back.",
  queue_empty_pending: "Your PC job keeper stopped: the PC job queue on GitHub is empty while a tap of yours approving a reused value waits to be settled. Fix: give the queue its first commit again, as in setup step 2 (pc-jobs.md, Troubleshooting); the tap then counts as used.",
  reuse_store_unreadable: "Your PC job keeper can't read its record of the taps you spent on reused values, so it takes no job that reuses a value until it can. Other PC jobs go on. Fix: see the store row in pc-jobs.md, Troubleshooting.",
  reuse_unsettled: "Your PC job keeper can't tell whether a job made from a tap of yours approving a reused value reached your PC: git gave no clear answer. The tap stays used, other PC jobs go on, and it tries again each round. If it lasts, see pc-jobs.md, Troubleshooting.",
  reuse_push_refused: "A PC job made from a tap of yours approving a reused value didn't reach your PC's queue: GitHub refused it three times. The tap stays used for now and is settled at the keeper's next round with a successful fetch from GitHub (within a minute while GitHub answers), once that fetch shows none of it arrived; then the job is queued again by itself. If it keeps being refused, check the pc_jobs_token option (pc-jobs.md, Troubleshooting).",
  reuse_record_unreadable: "Your PC job keeper has tried for three rounds to settle a tap of yours approving a reused value, written by an older version, but a file in its copy of the PC job queue can't be read. The tap stays used and other PC jobs go on. Fix: see the reuse_record_unreadable row in pc-jobs.md, Troubleshooting.",
  reuse_fetch_failed: "Your PC job keeper has tried for three rounds to settle a tap of yours whose job GitHub refused three times, but it couldn't fetch the PC job queue from GitHub. The tap stays used until a round's fetch succeeds. Fix: see the reuse_fetch_failed row in pc-jobs.md, Troubleshooting (usually the network or the pc_jobs_token option).",
  hold_clear_unrecorded: "Your PC isn't taking jobs: its worker couldn't write its record of clearing a version hold (version-hold-cleared.json in the worker folder), so the hold stays. At the PC: free disk space or fix the worker folder's permissions so that file can be written, then start a run (pc-jobs.md, Troubleshooting).",
  worker_start_refused: "Your PC isn't taking jobs: its worker refused to start because a setting meant only for its tests is set where it runs (the PC_WORKER_TEST_BUILD variable, or a preload, require, import or loader flag in NODE_OPTIONS or BUN_OPTIONS, or a bunfig.toml preload). At the PC: remove it as the worker's own refusal says, open a new terminal, then start a run (pc-jobs.md, Troubleshooting).",
  worker_not_starting: "Jobs are waiting for your PC, or one ran out of time waiting, and its worker hasn't been heard from while they waited. If it was started and nothing happened, a setting on the PC may be stopping it before it can start or say why, such as a preload in BUN_OPTIONS or NODE_OPTIONS set in Windows' environment settings. At the PC: follow the worker-not-starting row in pc-jobs.md, Troubleshooting.",
  // 0.12.2, third pass: the same condition, seen in the keeper's copy while the queue couldn't be reached for hours.
  worker_not_starting_unconfirmed: "Jobs have been waiting for your PC and its worker hasn't been heard from, but this isn't confirmed: your PC job keeper hasn't been able to read the PC job queue reliably for hours, so its copy of the PC's last check-in may just be old. If the worker was started and nothing happened, follow the worker-not-starting row in pc-jobs.md, Troubleshooting.",
  queue_unreachable: "Your PC job keeper hasn't been able to reach the PC job queue on GitHub for about half an hour, so new PC jobs wait and results don't come back. It keeps trying by itself. If it lasts, the usual causes are the Pi's network or the pc_jobs_token option (pc-jobs.md, Troubleshooting).",
  // 0.12.2: the same, raised again within a day of it clearing.
  queue_unreachable_again: "Your PC job keeper can't reach the PC job queue on GitHub again, within a day of it coming back, so new PC jobs wait and results don't come back. It keeps trying by itself. If it keeps happening, the usual causes are the Pi's network or the pc_jobs_token option (pc-jobs.md, Troubleshooting).",
  notice_undelivered: "Your PC job keeper had an earlier notice for you that could not be delivered, and after its update it can no longer say which one. If something about PC jobs seems stuck, see pc-jobs.md, Troubleshooting; Cain can read the keeper's log.",
};
export const PC_NOTICE_REPEAT = "Said again, in case it didn't reach you before:";
// A code the keeper sends that this link has no words for (a keeper ahead of the link).
export const PC_NOTICE_CODE = /^[a-z][a-z0-9_]{0,39}$/;
export const PC_NOTICE_ID = /^[0-9a-f]{16,64}$/;
export const PC_JOB_ID = /^j-\d{8}-[a-z0-9]{6}$/;
// A PC job as the owner's line names it (0.12.0, twenty-second round): by what it does, its site and action
// (the queue's own shapes), never by its queue id.
const PC_SITE = /^(?=.{3,100}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/;
const PC_ACTION = /^[a-z][a-z0-9_]{2,39}$/;
export const pcJobWords = (j: { site: string; action: string }) => `the job to ${j.action.replace(/_/g, " ")} on ${j.site}`;
// A job the keeper can't name by its site and action (twenty-third round): by a time, in words, never an id.
// Twenty-fifth round: the time is when the keeper saw the job (its record of it, or the moment it was handed the
// job in a shape it couldn't read), not when the owner's request was queued, so it is worded "a PC browser job
// seen by the keeper at Nov 15, 2:05 PM" ("seen by the keeper on Nov 15" when only the day is known). The
// structured field keeps its name (queued).
export const PC_QUEUED = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?Z)?$/;
export function pcQueuedWords(queued: string, tz = "America/New_York"): string | null {
  if (!PC_QUEUED.test(queued)) return null;
  const day = queued.length === 10;
  const t = Date.parse(day ? `${queued}T12:00:00Z` : queued);
  if (!Number.isFinite(t)) return null;
  const f = (o: Intl.DateTimeFormatOptions) => { try { return new Intl.DateTimeFormat("en-US", { ...o, timeZone: day ? "UTC" : tz }).format(t); } catch { return new Intl.DateTimeFormat("en-US", { ...o, timeZone: "UTC" }).format(t); } };
  return day ? `a PC browser job seen by the keeper on ${f({ month: "short", day: "numeric" })}` : `a PC browser job seen by the keeper at ${f({ month: "short", day: "numeric" })}, ${f({ hour: "numeric", minute: "2-digit" })}`;
}
// The notice ids the link remembers having posted (twenty-eighth round: by age, PC_NOTICE_RETAIN_MS, the keeper's
// NOTICE_DEDUP_MS; PC_NOTICE_KEEP only bounds the store's size, far above what the keeper sends in that time).
export const PC_NOTICE_RETAIN_MS = 30 * DAY;
const PC_NOTICE_KEEP = 5_000;
export const pcNoticeUnknown = (code: string) => `Your PC job keeper reported a stop condition the App does not know, code ${code}, see troubleshooting in pc-jobs.md.`;
export const CONNECTOR_URL = "https://claude.ai/customize/connectors";   // Claude's Connectors page, where one is signed in again
export const CONNECTOR_LABEL = "Open connector settings";
const CONNECTOR_ONCE_MS = 12 * 3_600_000;  // one notice about the connector per item in this long
const REPLAY_PAGES = 60;                 // the replay reads at most this many pages of 100 messages
const REPLAY_TRIES = 5;                  // a page Discord rate-limits is asked again this often
const STOP_REACH = 5;                    // the moving Stop moves only when none of this many newest bot messages carries one
const RESUME_REACH = 2;                  // while stopped, Turn back on is re-posted when it isn't on one of this many
const QUIET_MS = 60_000;                 // moves wait this long after Discord rate-limited the link
const HOLD_TRIES = 3;                    // a message Discord refuses Stop on this often (a 4xx) is skipped
const MOVE_WAITS_MS = [1, 2, 5, 10].map((m) => m * 60_000);   // after Discord didn't answer a move: the waits, the last one repeating
const REPOST_GAP_MS = 10 * 60_000;       // while stopped, his writing brings Turn back on down at most this often
const RESUME_GRACE_MS = 60_000;          // his Stop's own notice gets this long before the link posts one itself
const NAME_WAIT_MS = 800;                // the reply hook's read of the cards waits this long for Discord to name his DM
const MOVED = "stop moved";              // a message's Stop moved on: its buttons come off, with no line
const REPOSTED = "moved down";           // an older Stopped notice, once a newer one carries Turn back on
export const STILL_STOPPED = "**Still stopped.** Cain's Build and Ship jobs, Ship cards and outside reviews stay stopped, and nothing lands in main, until you tap Turn back on.";
// Machine text he never sees on a card: a full sha, a job's session id, an ISO time.
const MACHINE: [RegExp, string][] = [[/\b[0-9a-f]{40}\b/i, "a commit sha"], [/\bcse_[A-Za-z0-9]/, "a job id"], [/\bj-\d{8}-[a-z0-9]{6}\b/, "a PC job id"],
  [/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/, "an ISO time"]];
const LIMIT = 2000;
const SUPPRESS_EMBEDS = 1 << 2;
const DIRECT_KINDS = new Set(["stopped", "resumed", "alert"]);
const ITEM = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;
const QUESTION = /^[A-Za-z0-9][A-Za-z0-9._:#-]{0,39}$/;
const SNOWFLAKE = /^\d{15,22}$/;
// The one answer of an owner-reuse ask that approves it (reuseProof): its first option.
export const REUSE_YES = "Use it";
const SHA = /^[0-9a-f]{40}$/;
export const PULL = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/pull\/(\d+)$/;

export type Rest = (method: string, path: string, body?: unknown, auth?: boolean, timeoutMs?: number) => Promise<any>;
// Link previews off on everything the link puts in his DM (security watch, Cain 0.13.0): a
// post, an ephemeral answer and a tap's new message carry Discord's SUPPRESS_EMBEDS flag from
// the start, so a link in a message never unfurls into a preview fetched from its site.
// Second round: the flag only ever goes onto bits already there, never clearing one.
//   - a first post (a message, a webhook's, a tap's new message): ORed onto its own flags;
//   - an edit that carries flags: ORed onto them and onto the message's flags as last seen;
//   - an edit that sets words and carries none: only when the message's flags are known (the
//     link reads them first when it doesn't know them) and lack the bit, as those flags ORed
//     with it; one that has the bit already is sent as it was (Discord keeps a message's flags);
//   - a tap's update of its message (type 7): ORed onto flags it carries, never added alone
//     (answer() puts the tapped message's own flags in first when it sets words);
//   - anything else as it was.
// added: whether a flags value went that the caller didn't write, so a refusal of it (a 400 whose
// body names flags) is tried once more without the added bit, with a "preview flag refused" line in
// the gate report: a flag problem shows a preview, never a dead card.
// Third round: every flags value that goes out is masked to the bits Discord takes on a post, an
// edit or a tap's answer (EDITABLE_FLAGS; EPHEMERAL too on an interaction's own answer or webhook).
// Bits Discord sets itself and only reports (HAS_THREAD, CROSSPOSTED, LOADING, HAS_SNAPSHOT and the
// rest) never go back. known: the message's flags as last read; null: the read before an edit
// failed or timed out, so the edit goes as the caller wrote it (masked), without the added bit.
export const SUPPRESS_NOTIFICATIONS = 1 << 12;
export const IS_COMPONENTS_V2 = 1 << 15;
export const EDITABLE_FLAGS = SUPPRESS_EMBEDS | SUPPRESS_NOTIFICATIONS | IS_COMPONENTS_V2;
export function maskFlags(flags: unknown, interaction = false): number {
  return (Number(flags) || 0) & (EDITABLE_FLAGS | (interaction ? EPHEMERAL : 0));
}
export interface Quieted { body: unknown; added: boolean }
export const MESSAGE_PATH = /^\/channels\/\d+\/messages\/(\d+)$/;
const isInteraction = (path: string) => /^\/interactions\//.test(path) || /^\/webhooks\//.test(path);
// The caller's own body with its flags masked and nothing added: what a retry sends after a refusal
// that names flags, and what an edit sends when the message's flags couldn't be read.
export function masked(path: string, body: unknown): unknown {
  if (!body || typeof body !== "object" || Array.isArray(body)) return body;
  const b = body as Record<string, any>, i = isInteraction(path);
  const m = (o: Record<string, any>) => ("flags" in o ? { ...o, flags: maskFlags(o.flags, i) } : o);
  return /^\/interactions\//.test(path) && b.data && typeof b.data === "object" ? { ...b, data: m(b.data) } : m(b);
}
export function quiet(method: string, path: string, body: unknown, known?: number | null): Quieted {
  const same = { body, added: false };
  if (!body || typeof body !== "object" || Array.isArray(body)) return same;
  const b = body as Record<string, any>;
  const interaction = isInteraction(path);
  const or = (o: Record<string, any>, more = 0) => {
    const base = maskFlags(o.flags, interaction);
    const flags = maskFlags(base | more | SUPPRESS_EMBEDS, interaction);
    return { body: { ...o, flags }, added: !("flags" in o) || flags !== base };
  };
  if (method === "POST" && (/^\/channels\/\d+\/messages$/.test(path) || /^\/webhooks\/[^/]+\/[^/]+$/.test(path))) return or(b);
  if (method === "PATCH" && MESSAGE_PATH.test(path)) {
    if (known === null) return { body: masked(path, b), added: false };
    if ("flags" in b) return or(b, known ?? 0);
    if (!("content" in b) || known === undefined || (known & SUPPRESS_EMBEDS)) return same;
    return or(b, known);
  }
  if (method === "POST" && /^\/interactions\//.test(path) && b.data && typeof b.data === "object") {
    if (b.type === 4 || "flags" in b.data) { const q = or(b.data); return { body: { ...b, data: q.body }, added: q.added }; }
  }
  return { body: masked(path, b), added: false };
}
// A refusal that names the flags field (Discord's 400 lists the fields it refused; the link's rest
// puts their names after the message): only that is tried again without the added bit.
export const namesFlags = (e: unknown) => /discord 400\b/.test(String(e)) && /\bflags\b/i.test(String(e));
// Discord's error as the link throws it: the status, its message, and the names of the fields it
// refused (errors: {flags: {_errors: [...]}, data: {flags: ...}}), never values.
export function discordError(status: number, data: any): string {
  const names: string[] = [];
  const walk = (o: any, at: string, depth: number) => {
    if (!o || typeof o !== "object" || depth > 4 || names.length >= 6) return;
    for (const k of Object.keys(o)) {
      if (k === "_errors") continue;
      const here = at ? `${at}.${k}` : k;
      if (/^[A-Za-z0-9_]{1,40}$/.test(k)) { if (o[k] && typeof o[k] === "object" && "_errors" in o[k]) names.push(here); walk(o[k], here, depth + 1); }
    }
  };
  walk(data?.errors, "", 0);
  return `discord ${status}: ${String(data?.message ?? "").slice(0, 100)}${names.length ? ` (fields: ${names.join(", ")})` : ""}`;
}
export const PRE_EDIT_READ_MS = 1_500;   // the read of a message's flags before an edit, at most
// A path for a log line: an interaction's or webhook's token cut short.
const shortPath = (path: string) => path.replace(/\/[^/]{40,}/g, "/…");

export interface Card {
  site?: Offer;
  text: string; rows: any[]; kind: string; created: number; shown: string | null; expires?: number | null;
  due?: number | null;               // when it goes out by itself if Cain hasn't shown it (cards with buttons, from 0.7.2)
  outcome?: "expired";               // its own expiry passed before it went out: it never goes out
  posting?: Posting;                 // a post whose answer never came: it may be on Discord already
  told?: boolean;                    // Cain was told it couldn't go out by itself
  lapseTold?: boolean;               // Cain was told it expired before it reached him
  req?: string;                      // the specialist's signed request that made it (C1): one request, one card
  announce?: string;                 // Cain's line about it, kept until it went (C1 re-check F1)
  after?: number;                    // 0.20.3: the specialist's card it goes under (his words): posted as a reply to it
  role?: CardRole;                   // 0.27.5: what the specialist says the card is, for its rows as they are now (cardRole)
  // 0.28.0 (answering from his site): the custom ids of its buttons the specialist marked ordinary, for its rows as they
  // are now. Any other button of a specialist's card needs his passkey from the site (strong by default).
  ordinary?: string[];
}
// 0.27.5: what a specialist's card is, as the specialist reads it from what its buttons do (harness choices.card_role):
// an approval, a question, a receipt (only Undo), answered (only the used-up button showing his stored choice) or a
// notice (no buttons of its own). Kept per message beside its labels; Needs you on his site reads it (feed/core.ts).
export const CARD_ROLES = ["approval", "question", "receipt", "answered", "notice"] as const;
export type CardRole = typeof CARD_ROLES[number];
export function cardRole(v: unknown): CardRole | undefined {
  return typeof v === "string" && (CARD_ROLES as readonly string[]).includes(v) ? v as CardRole : undefined;
}
// The role a message keeps: the card's, only while the buttons posted are exactly the ones the specialist named it
// for, each label with its custom id in order (round 2 of review), the toggle row (Stop, Turn back on) aside, since
// it follows where things stand. Otherwise none, and Needs you counts the card.
const ownButtons = (components: any[] | undefined) => JSON.stringify((components ?? []).flatMap((r: any) =>
  (r?.components ?? []).map((c: any) => [String(c?.label ?? "").trim(), String(c?.custom_id ?? c?.url ?? "")]))
  .filter(([, id]: string[]) => id !== STOP && id !== RESUME));
export function roleOf(card: Card | undefined, components: any[] | undefined): CardRole | undefined {
  if (!card?.role) return undefined;
  return ownButtons(card.rows) === ownButtons(components) ? card.role : undefined;
}
// A card's post that began and never heard back: when (at), its buttons then (rows, as a
// digest), who made it (the link by itself, or Cain's show) and the item it went under.
export interface Posting { at: number; rows: string; byItself: boolean; item: string; question: string }
// plain (0.10.0): one of Cain's replies that holds, or held, the moving Stop.
export type Kind = "ask" | "ship" | "card" | "morning" | "legacy" | "notice" | "plain";
export interface Shown {
  digest: string; until: number; card?: number;
  labels?: string[];                 // its buttons' labels as last posted or edited, kept once they come off (0.9.0)
  role?: CardRole;                   // 0.27.5: a specialist's card: what it is, for those labels (rewritten or cleared with them)
  roled?: boolean;                   // 0.27.5, round 2: posted or edited by a link that keeps roles; none kept then counts
  off?: number;                      // when its buttons came off (0.9.0)
  asks?: boolean;                    // a notice whose last line asks something: never holds the moving Stop (0.10.0)
  gone?: boolean;                    // Discord no longer has it (a 404 putting Stop on it): never holds it again
  q?: { q: string; options: string[]; used: boolean };
  kind?: Kind;                       // absent on records from before 0.7.0 until the first sweep
  item?: string; question?: string;  // what the card is about: a PENDING id (or "none") and a question id
  posted?: number;
  expires?: number | null;           // when its buttons stop mattering; null: no time of its own
  ship?: { pr: string; head: string; reviewed?: string };   // reviewed (0.19.6): the earlier head its review was of, when this one only adds main
  own?: string;                      // a Ship card the link built: Cain's own line on it, the rest being the link's (0.11.0)
  buttons?: boolean;                 // it has buttons on Discord, as far as the link knows
  outcome?: "answered" | "expired" | "replaced";
  why?: string;                      // for the log: what made it expire
  label?: string;                    // answered: the label he tapped
  words?: boolean;                   // answered in a message, not a tap
  byItself?: boolean;                // a specialist's card that went out by itself; Cain's show then files it
  // His Ship tap, landing in main (0.8.1): when it began, how it ended, and the card's
  // words before it, for the line that says how it went.
  shipping?: { state: "landing" | "landed" | "not landed"; at: number; text: string; why?: string;
    tries?: number; next?: number;    // it can't land yet: how often it was tried, and when it's tried next
    line?: string; edited?: boolean;  // the line his card shows now, and whether Discord took that edit
    site?: boolean; hold?: number;    // 0.28.0: tapped on his site, and it doesn't land before `hold` (a Stop meanwhile voids it)
    told?: boolean };                 // review round 2: a site Ship's own line to him went out (a new DM line, so it notifies);
                                      // a site Ship lands only once its card's edit (edited) and that line both went
  sitePress?: Pressed;               // the answer from his site it took last, in one save with that it is answered (sitePressed)
  toggle?: string;                   // the link's own Stop notice: the button it carries (STOP or RESUME)
  values?: string[];                 // an ask: the values it quoted ("..."), as the link posted it, for owner reuse (0.12.0, askValues)
  rotation?: { id: string };        // the link's card for the keeper's old Healthchecks key (Keeper 0.1.9, rotation.ts)
  drill?: { mode: DrillMode; version?: string };   // the link's drill card (Keeper 0.1.13, drill.ts): his tap sets the one-shot drill flag (0.1.14: for that version)
  feedDry?: { id: string };                        // (Cain 0.35.7) the site feed's dry run card: his tap turns that dry run on (feedTap)
  drillPage?: { key: string; clear?: boolean };   // (Keeper 0.1.14) a drill that installed nothing, told to him once per key (drill.ts); 0.1.15: clear, its Clear button
  space?: { pr: number; head: string; app: string; version: string };   // the free-space card (Keeper 0.1.10, ship-pass.ts; 0.1.11: no button)
  retry?: { attempt: string; what: "claim" | "cancel" };   // the card offering a retry after a keeper answer that wasn't a plain success (Keeper 0.1.11)
  decision?: { id: string; key: string; pr: string | null; unarmed?: boolean };   // the review runner's decision card at the round cap (0.16.0, cap.ts); unarmed: posted while the rollback wasn't armed (round 2)
  grant?: { key: string; rounds: number; pr: string | null; reason: string;       // Cain's grant card for extra review rounds (0.18.0, ../review/grants.ts)
    used?: number; cap?: number;     // the runner's round count and the change's cap when it was posted: checked again at the tap
    // Second review: the state it was posted on, checked again at the tap: the pull request's head commit (null for a
    // change that isn't a pull request) and the id of the change's newest decision then (null: none). Missing: unbound.
    head?: string | null; decision?: string | null;
    asked?: string;                  // 0.30.3: his own words asking for more rounds; a grant card without them is a retired one
    source?: AskSource; askedIn?: string };  // 0.30.3: where they come from, and his Discord message when that's where
  // 0.28.0: an answer from his site on a specialist's card, sent to the specialist and not settled yet (its nonce, and
  // when): the card offers nothing to the site meanwhile (SITE_PENDING_MS at most), and it reopens once the specialist
  // refuses it. Review round 2: one whose press may still apply (202, or no reply) keeps it until the specialist's
  // note settles it, or SITE_PENDING_MS passes (then nothing is recorded: it can't be told whether it applied).
  sitePending?: { nonce: string; at: number };
  enroll?: { id: string; nonce?: string };   // 0.28.0: the link's card asking whether a new device may answer from his site
  owed?: string;                         // what Cain is to hear of his tap on it, saved with the tap until it is queued (payCain)
  forget?: { id: string; tag?: string }; // review round 4: the link's card asking whether to remove a device (forgetCard)
}
// The values an ask quotes, in straight double quotes, as the link posts it: what a "Use it"
// tap on it can approve for reuse in a PC job (reuseProof). Each one line of 4 to 300
// characters; at most 3 (more, and none count).
export function askValues(text: string): string[] {
  const out = [...String(text ?? "").matchAll(/"([^"\r\n]{4,300})"/g)].map((m) => m[1]);
  return out.length <= 3 ? out : [];
}
export interface Ask {               // Cain's question waiting behind the open one
  text: string; options: string[]; item: string; question: string; replyTo?: string; at: number; expires: number;
  nonce?: string;                    // the same on every try, so Discord never posts it twice
}
export interface State {
  owner?: string; dm?: string; bot?: string; next: number;
  saveGen?: number;                  // which save this is (publish.ts stateFile: the newer copy wins)
  cards: Record<string, Card>; messages: Record<string, Shown>;
  held?: Ask[];
  migrated?: boolean;                // the one-time look over cards posted before 0.7.0 is done
  toggle?: string;                   // a Stop or Turn back on the calendar specialist didn't take yet (0.8.0)
  // The daily check that GitHub still knows the deploy key (0.8.1): when, whether it was
  // refused, and since when GitHub hasn't answered at all.
  key?: { checked: number; refused?: boolean; unanswered?: number; toldUnanswered?: boolean };
  replayed?: number;                 // when the gate's replay last finished: his whole range, or its page cap (0.9.0)
  replayedRules?: number;            // the rules version that replay ran with (0.10.0; absent: 1, if it ran)
  labelled?: boolean;                // the labels of cards from before 0.9.0 were filled in, once
  // Cain's own replies (0.10.0), 35 days: the only messages he may edit, and where the
  // moving Stop can sit. From the PostToolUse hook, and seeded from his transcripts.
  sent?: Record<string, SentRec>;
  seeded?: number;                   // when his transcripts were last read for them
  stopAt?: string;                   // the message holding the moving Stop
  repostedAt?: number;               // while stopped: when Turn back on was last re-posted
  hisAt?: number;                    // the newest message of his the link heard of (a reply of Cain's answered it)
  pcNotices?: Record<string, { msg: string; at: number }>;   // the PC job keeper's notice ids already posted (0.12.0, twenty-first round)
  // (Keeper 0.1.15) item 21: keeper cards held by the quiet hours, sent at 07:00 (quietFlush), each once by its key
  quietHeld?: { key: string; kind: "retry" | "space"; args: unknown[]; at: number }[];
  // The review runner's decision cards waiting while their item is held by another holder (0.16.0,
  // round 2), by decision id: one each, tried again at each sweep until the hold clears.
  decisions?: Record<string, Partial<DecisionRec> & { since: number }>;
  // 0.28.0 review round 2: answers from his site pressed on a specialist's card whose outcome the press's reply didn't
  // carry (the specialist busy past its wait, or no reply), by the press's site id: settled by the specialist's own
  // site:<id> note (followup). Kept a day.
  // `said`: the specialist's word on it, kept with it so that no stop between here and his site can lose it (site.ts leftovers).
  sitePresses?: Record<string, { nonce: string; card: string; label: string; at: number; said?: Pick<SiteVerdict, "state" | "why"> }>;
}
// last: the newest part of what he sent; asks: its last line asks something. Seeded ids
// have neither, so they never hold the moving Stop.
export interface SentRec { at: number; last?: boolean; asks?: boolean }

export function emptyState(): State {
  // Card ids start from the clock, so a fresh state never reuses an id the
  // specialist already has on record.
  return { next: Date.now(), cards: {}, messages: {}, held: [], migrated: false };
}

export function digest(content: string, components: any[] | undefined): string {
  const b = (components ?? []).map((r: any) => (r.components ?? []).map((c: any) => [c.label ?? null, c.custom_id ?? null]));
  return createHash("sha256").update(JSON.stringify({ t: content ?? "", b })).digest("hex");
}

// Discord may keep other line breaks and spaces than were sent: words are the same when only those differ.
const flat = (s: string): string => s.replace(/\s+/g, " ").trim();
export function fit(text: string): string {
  return text.length <= LIMIT ? text : text.slice(0, LIMIT - 2).trimEnd() + " …";
}

// The card's text with what happened to it on a line of its own at the end, once.
export function withLine(content: string, line: string): string {
  const c = content ?? "";
  if (!line || c === line || c.endsWith(`\n\n${line}`)) return c;
  const room = LIMIT - line.length - 2;
  const head = c.length <= room ? c : c.slice(0, room - 2).trimEnd() + " …";
  return `${head}\n\n${line}`;
}

// Buttons as Discord takes them. Stop is red (danger), one look for it everywhere.
export function rows(buttons: [string, string][][], primaryPrefix = "k:a:"): any[] {
  return buttons.slice(0, 5).map((row) => ({
    type: 1,
    components: row.slice(0, 5).map(([label, id]) => ({
      type: 2, style: id === STOP ? 4 : id.startsWith(primaryPrefix) ? 1 : 2, label: label.slice(0, 80), custom_id: id.slice(0, 100),
    })),
  })).filter((r) => r.components.length);
}

export function excerpt(text: string, n = 150): string {
  const t = (text ?? "").replace(/\s+/g, " ").trim();
  return t.length <= n ? t : t.slice(0, n - 3) + "...";
}

// 0.28.0: the custom ids a specialist marked ordinary (no passkey needed from his site), kept only for buttons its rows
// carry, never the toggle row. Anything else, or nothing, leaves every button strong. Review round 3: a list, even
// empty, is kept as it is: a specialist that takes presses from his site always sends one (Harness 0.27.2), and only a
// card that has it is offered there (siteChoices), so an older specialist's card never takes an answer it can't report.
// The calendar App's offer with a card (site_change.py), each answer labelled by the card's own button. Kept only if offerOf passes.
const SITE_BUTTON: Record<string, Record<string, string>> = { change: { do: "a", not: "d" } };
function siteOf(v: any, comps: any[]): Offer | undefined {
  if (!v || typeof v !== "object" || !Array.isArray(v.answers)) return undefined;
  const buttons = comps.flatMap((r: any) => r?.components ?? []);
  const label = (w: string) => String(buttons.find((b: any) => b?.custom_id === `k:${SITE_BUTTON[v.kind]?.[w]}:${v.id}`)?.label ?? "").trim();
  return offerOf({ kind: v.kind, id: v.id, strings: v.strings, answers: Object.fromEntries(v.answers.map((w: unknown) => [String(w), label(String(w))])) }) ?? undefined;
}

function ordinaryOf(v: unknown, comps: any[]): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const ids = new Set(buttonIds(comps));
  return [...new Set(v.filter((x): x is string => typeof x === "string" && ids.has(x) && x !== STOP && x !== RESUME))];
}

function buttonIds(components: any[] | undefined): string[] {
  return (components ?? []).flatMap((r: any) => (r.components ?? []).map((c: any) => String(c.custom_id ?? "")));
}

// The labels on a message's buttons, in order, link buttons included.
export function labelsOf(components: any[] | undefined): string[] {
  return (components ?? []).flatMap((r: any) => (r.components ?? []).map((c: any) => String(c.label ?? "").trim())).filter(Boolean);
}

// How a line names a card's buttons for Cain.
export function buttonsLine(labels: string[] | undefined): string {
  return labels?.length ? `Its buttons: ${labels.join(", ")}.` : "It has no buttons.";
}

// Whose words a message the link posted carries: Cain's asks, Ship cards and morning
// message are his words through the link, and a reply of his that holds the moving Stop is
// his; a specialist's card is the specialist's; the link's own Stop notices and notices
// are the link's.
export function writerOf(m: Shown): Writer {
  if (m.kind === "ask" || m.kind === "ship" || m.kind === "morning" || m.kind === "plain") return "cain";
  if (m.kind === "card" && m.card !== undefined) return "specialist";
  return "link";
}

const CARDS_KEEP_MS = 2 * 86400_000;         // finished cards stay in the published view this long

// The cards as the reply hook reads them (/cards, and /data/trust/cards.json when the
// link doesn't answer): every message with buttons up, and every one the link posted in
// the last 2 days or whose buttons came off since. No text. With them, the ids of Cain's
// own replies from the last 35 days, the only messages he may edit.
export function cardsView(s: State, now: number): CardsView {
  const cards: CardView[] = [];
  for (const [id, m] of Object.entries(s.messages)) {
    if (!m.buttons && (m.off ?? m.posted ?? 0) < now - CARDS_KEEP_MS) continue;
    const linkButton = m.kind === "notice" && m.question === "connector";   // a link button is always up
    cards.push({ message: id, kind: m.kind ?? "legacy", writer: writerOf(m), labels: [...(m.labels ?? [])],
      live: linkButton || live(m, now), item: m.item ?? null, question: m.question || null, posted: m.posted ?? null });
  }
  cards.sort((a, b) => (a.posted ?? 0) - (b.posted ?? 0));
  const sent = Object.entries(s.sent ?? {}).filter(([, r]) => r.at > now - REMEMBER_MS).map(([id]) => id);
  return { written_at: now, owner: s.owner ?? null, dm: s.dm ?? null, cards, sent };
}

// The link's outcome and landing lines, taken off the end of a card's words.
const OUTCOME = /\n\n(?:You answered(?::| in a message)[^\n]*|Answered|Expired|Replaced by a newer card|Turned back on since\.|Stopped again since\.|You tapped Ship[^\n]*|Shipped: [^\n]*|Not shipped: [^\n]*|Answered on your site: [^\n]*)$/;
export function withoutOutcome(content: string): string {
  return String(content ?? "").replace(OUTCOME, "");
}

// Discord ids carry their own creation time (gate/plugin.ts).
export { snowflakeTime };

// -- the check-in clock: Cain's asks last until the next morning check-in ---------------
function zoned(ms: number, tz: string) {
  const f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit",
    day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const p: Record<string, number> = {};
  for (const x of f.formatToParts(new Date(ms))) if (x.type !== "literal") p[x.type] = Number(x.value);
  return p;
}
function offset(ms: number, tz: string): number {
  const p = zoned(ms, tz);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}
function localTime(y: number, mo: number, d: number, h: number, mi: number, tz: string): number {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const t = guess - offset(guess, tz);
  return guess - offset(t, tz);
}
export function nextCheckin(ms: number, tz = "America/New_York", at = "0710"): number {
  const h = Number(at.slice(0, 2)), mi = Number(at.slice(2));
  const p = zoned(ms, tz);
  let t = localTime(p.year, p.month, p.day, h, mi, tz);
  for (let i = 1; t <= ms && i < 3; i++) {
    const n = new Date(Date.UTC(p.year, p.month - 1, p.day + i));
    t = localTime(n.getUTCFullYear(), n.getUTCMonth() + 1, n.getUTCDate(), h, mi, tz);
  }
  return t;
}

// -- what Cain's record says: PENDING.md from the keeper's copy, and the holds ----------
export interface RecordFiles { pending: string | null; holds: string | null }   // null: no such file
export type Holds = Record<string, { holder?: string; branches?: string[] }>;

// The holds, from the record keeper's own file (/data/record-holds.json): written
// whole, only once its push is on GitHub, with the holds under "holds". A missing
// file is no holds; one that can't be read is null, and nothing is decided from it.
export function parseHolds(text: string | null): Holds | null {
  if (text === null) return {};
  try {
    const h = JSON.parse(text)?.holds;
    return h && typeof h === "object" && !Array.isArray(h) ? h : null;
  } catch { return null; }
}

// Held by someone other than Cain (an entry with no holder counts as someone else).
export function heldElsewhere(holds: Holds, item: string): boolean {
  const k = Object.keys(holds).find((x) => x.toUpperCase() === item.toUpperCase());
  return k !== undefined && String(holds[k]?.holder ?? "") !== "cain";
}

// Items closed in state/PENDING.md: in the Done table and not (again) in the Open one.
// An item that's in neither isn't closed: Cain may be asking before its row lands.
export function closedItems(pending: string | null): Set<string> {
  const open = new Set<string>(), done = new Set<string>();
  let section = "";
  for (const line of (pending ?? "").split(/\r?\n/)) {
    const h = /^##\s+(.+)$/.exec(line);
    if (h) { section = h[1].trim().toLowerCase(); continue; }
    if (!line.startsWith("|")) continue;
    const id = /^\s*([A-Za-z]{1,4}\d{1,4}[A-Za-z]?)\b/.exec(line.split("|")[1] ?? "")?.[1]?.toUpperCase();
    if (!id) continue;
    if (section.startsWith("open")) open.add(id);
    else if (section.startsWith("done")) done.add(id);
  }
  for (const id of open) done.delete(id);
  return done;
}

export class Refusal extends Error {}
// Cain 0.30.0: what the link says when a message from his site is offered where his go is needed.
export const SITE_NOT_GO = "that is a message from his site: his words, never his go. It can lead to a card, never answer one: leave the card for his tap in Discord";

export interface Meta { item: string; question: string; replyTo?: string }

// Whether a message's reactions, as Discord gives them now, hold a yes of his: a thumbs up or a check that isn't only the
// bot's own. His DM has only the two of them in it.
const YES = new Set(["\u{1F44D}", "\u2705", "\u2714", "\u2611"]);
export function saysYes(reactions: unknown): boolean {
  return Array.isArray(reactions) && reactions.some((r: any) => YES.has(String(r?.emoji?.name ?? "").replace(/[\u{1F3FB}-\u{1F3FF}\uFE0F]/gu, ""))
    && Number(r?.count) - (r?.me === true ? 1 : 0) > 0);
}

function checkMeta(m: { item?: unknown; question?: unknown; replyTo?: unknown }): Meta {
  const item = String(m.item ?? "").trim();
  if (!item) throw new Refusal("needs an item: its PENDING id (like P08), or none");
  if (item.toLowerCase() !== "none" && !ITEM.test(item)) throw new Refusal("item must be a PENDING id like P08, or none");
  const question = m.question === undefined || m.question === null ? "" : String(m.question).trim();
  if (question && !QUESTION.test(question)) throw new Refusal("question must be a short id like Q2");
  const replyTo = m.replyTo === undefined || m.replyTo === null || m.replyTo === "" ? undefined : String(m.replyTo).trim();
  if (replyTo !== undefined && !SNOWFLAKE.test(replyTo)) throw new Refusal("reply_to must be a Discord message id");
  // Ids are upper-cased everywhere, as the record keeper keeps them: "p08 q2" is P08 Q2.
  return { item: item.toLowerCase() === "none" ? "none" : item.toUpperCase(), question: question.toUpperCase(), replyTo };
}

// Cards for the same item and question replace each other; so do Ship cards for the
// same pull request, and morning messages. A card with no question id, or about no
// item, never replaces anything.
const keyOf = (item?: string, question?: string): string | null =>
  !item || item === "none" || !question ? null : `${item.toUpperCase()}\n${question.toUpperCase()}`;
const sameAsk = (a: { item?: string; question?: string }, b: { item?: string; question?: string }) =>
  (a.item ?? "none").toUpperCase() === (b.item ?? "none").toUpperCase()
  && (a.question ?? "").toUpperCase() === (b.question ?? "").toUpperCase();

// A card used to start with words naming what it's about ("P08 Q2: "). He can't tell what
// those are (0.11.0), so no card shows one: the item and question stay as data (binding,
// replacing, holds, expiry, replied), and one Cain wrote at the start of his words is taken off.
// Only the card's own label is taken off ("P08 Q2: " on P08's second question), so words
// that merely start like one ("P100: filter swap" on another item) stay as they are.
const LEADING_LABEL = /^\s*P0*(\d{1,4})(?:[ \t]+Q0*(\d{1,2}))?[ \t]*:[ \t]*/i;
const numberOf = (id: string | undefined, letter: "P" | "Q"): number | null =>
  id && new RegExp(`^${letter}\\d{1,4}$`, "i").test(id) ? Number(id.slice(1)) : null;
export function unlabeled(text: string, item?: string, question?: string): string {
  const t = String(text ?? "");
  const m = LEADING_LABEL.exec(t);
  if (!m || numberOf(item, "P") !== Number(m[1])) return t;
  // A label with a question id is the card's own only when the card has that very question.
  if (m[2] !== undefined && numberOf(question, "Q") !== Number(m[2])) return t;
  return t.slice(m[0].length);
}

// What he sees has no machine text in it (Timing and truth, in CLAUDE.md).
function noMachineText(...texts: string[]): void {
  for (const t of texts) for (const [re, what] of MACHINE)
    if (re.test(t)) throw new Refusal(`his card can't show ${what}: write it as people say it, or leave it out`);
}

// The same words always carry the same nonce, so a post retried after a lost answer
// comes back as the message already made, never a second one (Discord enforce_nonce).
// His message from his site may need more than one nonce: Discord gives one it knows its first copy, which may be taken.
export const SITE_COPIES = 10;
export const copyNonce = (nonce: string, n: number): string => n ? `${nonce}:${n}` : nonce;
export const stableNonce = (...parts: string[]) =>
  createHash("sha256").update(parts.join("\u0000")).digest("hex").slice(0, 25);
function keyFor(m: Shown): string | null {
  if (m.kind === "ship" && m.ship) return `ship\n${m.ship.pr}`;
  if (m.kind === "morning") return "morning";
  return keyOf(m.item, m.question);
}
// The sweep keeps the newest card per key on each side: the specialist's cards among
// themselves, Cain's among his own. Posting one replaces older ones of either side at
// once (markReplaced); only a card filed after it went out by itself can share a key
// with one of Cain's asks, and then both stand.
const rivalKey = (m: Shown): string | null => {
  const k = keyFor(m);
  return k && m.kind === "card" ? `card\n${k}` : k;
};
const live = (m: Shown, now: number) => !!m.buttons && !m.outcome && !(m.expires != null && m.expires <= now);
// Cain 0.27.6: a drill or retry notice never closes for its age, and never because some Ship card exists. The sweep
// closes one only when a newer live notice of the same kind for the same install supersedes it: for a retry card,
// the same keeper attempt (its full attempt id, which names the pull request, the App and that attempt); for a drill
// card, the same Cain version it arms. His tap, a Stop, its own expiry and the sweep's usual rules close them as
// before; a drill page, a key rotation and his Stop card are never closed by this rule. Cain 0.28.3: a retry card also
// closes once his Ship tap on a newer Ship card for its pull request has landed (retryLanded): not because a Ship card
// exists, but because the one thing its tap was for has happened.
const NOTICE_SWEEP = /^(drill|retry):/;
// What a notice is about, for the sweep: null for every record this rule never touches ("drill-page:" is not
// "drill:"), and for one whose install can't be told from its own record, which then never closes by this rule.
export function noticeThing(m: Shown): string | null {
  if (m.kind !== "notice" || typeof m.question !== "string") return null;
  const kind = NOTICE_SWEEP.exec(m.question)?.[1];
  if (kind === "drill") return m.drill && typeof m.drill.version === "string" && DRILL_VERSION.test(m.drill.version) ? `drill\n${m.drill.version}` : null;
  if (kind !== "retry") return null;
  const attempt = m.retry?.attempt;
  return typeof attempt === "string" && RETRY_ATTEMPT.test(attempt) && m.question === `retry:${attempt}` ? `retry\n${attempt}` : null;
}
// Review of 0.27.6: judged after every other close reason, against the survivors only. A replacer is listed in Needs you
// (feed/core.ts listedInNeedsYou, the one test the site uses) and not closing in this sweep. Fix round: and it never
// leaves him with less: it stays listed at least as long as the older notice would. Rebuild (P280): "as long" is the
// effective deadline, the earlier of its own expiry and the day before its until (when the link forgets it), each
// missing one unbounded; a replacer forgotten sooner than the older notice keeps the older one open.
export function listedUntil(x: Shown): number {
  const expires = typeof x.expires === "number" ? x.expires : Infinity;
  const forgets = typeof x.until === "number" ? x.until - DAY : Infinity;
  return Math.min(expires, forgets);
}
export function noticeOver(id: string, m: Shown, all: Record<string, Shown>, now: number, closing: ReadonlySet<string> = new Set()): { outcome: "replaced"; why: string } | null {
  const thing = noticeThing(m);
  if (!thing) return null;
  const lasts = (x: Shown) => listedUntil(x) >= listedUntil(m);
  for (const [other, x] of Object.entries(all))
    if (other !== id && !closing.has(other) && listedInNeedsYou(x, now) && lasts(x) && noticeThing(x) === thing && isNewer(x, other, m, id))
      return { outcome: "replaced", why: `replaced by a newer ${thing.startsWith("drill") ? "drill" : "retry"} card` };
  return null;
}
// Cain 0.28.3: a retry card's one use is his tap, which asks Cain for a new Ship card for the same pull request, and his
// Ship tap on it. Once a Ship tap on a Ship card for that pull request (in a repository Ship cards are for) has landed
// after the retry card went up, that use is done, so the sweep closes it. Nothing is told to anyone: Cain's install of
// that landing goes on as any other, and a claim that fails again posts its own retry card (a new attempt). Read from the
// link's own records only. Not a Ship card merely posted, not one still landing or that didn't land, not a landing from
// before the retry card, never a drill notice, and never a retry card without its own posted time.
export const RETRY_LANDED = "his Ship tap on a newer card for that pull request landed it";
export function retryLanded(m: Shown, all: Record<string, Shown>): boolean {
  const thing = noticeThing(m);
  if (!thing?.startsWith("retry\n") || typeof m.posted !== "number" || !Number.isFinite(m.posted)) return false;
  const pr = RETRY_ATTEMPT.exec(m.retry!.attempt)?.[1];
  if (!pr) return false;
  for (const x of Object.values(all)) {
    if (x.kind !== "ship" || typeof x.ship?.pr !== "string" || x.shipping?.state !== "landed") continue;
    const p = PULL.exec(x.ship.pr);
    if (!p || !SHIP_REPOS.has(`${p[1]}/${p[2]}`.toLowerCase()) || Number(p[3]) !== Number(pr)) continue;
    if (typeof x.shipping.at === "number" && x.shipping.at > m.posted) return true;
  }
  return false;
}
// The item whose closing, or move to another holder, ends this card: only Cain's own
// asks and Ship cards have one. A specialist's card is the specialist talking to the
// owner; the item Cain files it under is a label, for replacing and for the record, so "".
const boundItem = (m: Shown): string => (m.kind !== "card" && m.item && m.item !== "none" ? m.item : "");
const about = (item?: string, question?: string) =>
  item && item !== "none" ? `${item}${question ? ` ${question}` : ""}` : "";

// What the card says once its buttons are off. A morning message, a notice and a plain
// message asked nothing: their Stop just goes, and so does an older Stopped notice's
// Turn back on once a newer notice carries it.
// Cain 0.28.2, fix round 1: a retired card, by the exact shape its retired poster wrote (0.19.1 stopped both): the review
// cap's ship-or-hold card (an ask with no question id, its decision bound by id and key) and the grant card (an ask filed
// under "grant:<its key>"). Nothing else the link posts is either: a Ship card is kind "ship", a specialist's card "card".
export function retiredCard(m: Shown): "decision" | "grant" | null {
  if (m.kind !== "ask" || m.ship || m.card !== undefined) return null;
  const d = m.decision as unknown as Record<string, unknown> | undefined, g = m.grant as unknown as Record<string, unknown> | undefined;
  if (d && typeof d === "object" && !g && typeof d.id === "string" && typeof d.key === "string" && d.id.startsWith(`${d.key}#`)
      && m.question === "" && !!m.q) return "decision";
  if (g && typeof g === "object" && !d && typeof g.key === "string" && g.key !== "" && m.question === `grant:${g.key}`
      && typeof g.rounds === "number" && !hasAsk(g) && !!m.q) return "grant";
  return null;
}
function outcomeLine(m: Shown | undefined): string {
  if (!m) return EXPIRED;
  // Review round 1, point 4: a retired site dry run card says why, though it is a notice.
  if (m.feedDry && m.outcome === "replaced") return m.why === FEED_BACK_WHY ? FEED_BACK : FEED_REPLACED;
  if (m.kind === "morning" || m.kind === "notice" || m.kind === "plain" || m.why === MOVED || m.why === REPOSTED) return "";
  if (m.outcome === "answered") return m.label ? `You answered: ${m.label}` : m.words ? "You answered in a message" : "Answered";
  // An older Stop notice, once a newer one carries the button that counts.
  if (m.outcome === "replaced" && m.why === TURNED_ON) return "Turned back on since.";
  if (m.outcome === "replaced" && m.why === STOPPED_AGAIN) return "Stopped again since.";
  if (m.grant && m.outcome === "replaced" && m.why === GRANT_REPLACED) return GRANT_REPLACED;
  if (m.grant && m.why?.startsWith(GRANT_REFUSED)) return m.why;
  // Cain 0.28.2: a retired card the sweep closed says why, as his tap on it would.
  if ((m.decision && m.why === RETIRED_DECISION) || (m.grant && m.why === RETIRED_GRANT)) return m.why;
  if (m.outcome === "replaced") return REPLACED;
  return EXPIRED;
}
const TURNED_ON = "turned back on since";
const STOPPED_AGAIN = "stopped again since";

// Newer Discord ids are bigger numbers.
function newerId(a: string, b: string): boolean {
  try { return BigInt(a) > BigInt(b); } catch { return a > b; }
}

// A time in ms, or null. A number below 1e11 is taken as seconds: 1e11 ms is 1973, while
// 1e11 seconds is thousands of years off.
function toMs(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v) && v > 0) return v < 1e11 ? v * 1000 : v;
  if (typeof v === "string" && v.trim()) { const t = Date.parse(v); return Number.isFinite(t) ? t : null; }
  return null;
}
// Card a went up after card b (their Discord ids break a tie).
const isNewer = (a: Shown, aId: string, b: Shown, bId: string) =>
  (a.posted ?? 0) > (b.posted ?? 0) || ((a.posted ?? 0) === (b.posted ?? 0) && newerId(aId, bId));
// Why a post failed, short, for the log.
const reason = (e: unknown) => String(e instanceof Error ? e.message : e).replace(/\s+/g, " ").slice(0, 80);
// The same, in plain words for Cain: Discord answered no, or didn't answer.
const refused = (e: unknown) => /\bdiscord \d{3}\b/.test(String(e));
const plainly = (e: unknown) => (refused(e) ? "Discord refused it" : "Discord didn't answer");

// What Cain hears about a card the link handles by itself. Each line says what it was.
const what = (c: Card | undefined) => `("${excerpt(c?.text ?? "", 60)}")`;
const FRESH = "get a fresh card through /opt/cain/keeper.sh handover (see Calendars)";
const wentOutLine = (id: number, c: Card | undefined, msg: string, labels?: string[]) =>
  `Card ${id} ${what(c)} went out to him by itself (Discord message ${msg}): you hadn't shown it within 2 minutes. ${buttonsLine(labels ?? labelsOf(c?.rows))} No need to show it unless it belongs under an item.`;
const foundLine = (id: number, c: Card | undefined, msg: string, labels?: string[]) =>
  `Card ${id} ${what(c)} reached him after all (Discord message ${msg}): the answer to your show of it was lost. ${buttonsLine(labels ?? labelsOf(c?.rows))} Nothing more was posted.`;
const lapsedLine = (id: number, c: Card | undefined) =>
  `Card ${id} ${what(c)} expired before it reached him. Tell him in your own words, or ${FRESH}.`;
function failedLine(id: number, c: Card, e: unknown, unsure: boolean, now: number): string {
  if (unsure && c.expires != null && c.expires <= now)
    return `Card ${id} ${what(c)} expired, and I can't tell yet whether it reached him (${plainly(e)}). I'll check again.`;
  return `Card ${id} ${what(c)} ${unsure || !refused(e) ? "may not have gone out" : "didn't go out"}: ${plainly(e)}. Tell him in your own words if it matters; I'll keep trying${c.expires != null ? " until it expires" : ""}.`;
}

// His DM couldn't be read to see whether a card's unanswered post is there: nothing is
// posted until it can be, so it never goes out twice.
class Unsure extends Error {}

export interface Deps {
  rest: Rest;
  load: () => State;
  save: (s: State) => void;
  now: () => number;
  relay: (text: string) => void;                                   // a line typed in to Cain
  toHarness: (path: string, body: unknown) => Promise<boolean>;     // a tap on its card
  // 0.28.0: an answer from his site on a specialist's card, pressed with the specialist's reply read (its /press answer:
  // the HTTP status and body; null when it didn't answer). Absent: such an answer is refused, never pressed blind.
  press?: (body: unknown) => Promise<{ status: number; body: any } | null>;
  // 0.28.0: his Add it or No on the card asking whether a device may answer from his site (site.ts enrollAnswer).
  siteEnroll?: (id: string, yes: boolean, nonce: string | undefined, msg: string) => { ok: boolean; label?: string; why?: string; say?: string };
  // Review round 4: his Remove it on the card asking whether to remove a device (site.ts forgetAnswer).
  siteForget?: (id: string) => { ok: boolean; label?: string; why?: string };
  siteHoldMs?: number;                                             // a Ship from his site waits this long before it lands (tests)
  // 0.28.0 review round 2: a site answer pressed earlier whose outcome the specialist's note gives now (site.ts settled).
  siteSettled?: (x: { nonce: string; card: string; label: string; state: SiteVerdict["state"]; why: string | null; open?: boolean }) => Promise<void> | void;
  siteRetryMs?: number;                                            // between tries of a site Ship's card edit and line (tests)
  // Cain 0.29.0 (talking to Cain on the site, site.ts): each reply of Cain's that went out, by its ids, so one that
  // answers a message from his site joins the thread his site shows; and whether a Discord id is the copy of a message
  // from his site the link posted in his DM (his words: the audit, replied and hisAt take it as his).
  talkSent?: (n: { tool: "reply" | "edit"; ids: string[]; reply_to?: string }) => Promise<unknown> | unknown;
  siteSaid?: (id: string) => boolean;
  paired: () => string;                                            // who Cain is paired with
  log?: (line: string) => void;
  record?: () => RecordFiles;                                      // PENDING.md and the keeper's holds
  pull?: (pr: string) => Promise<Pull | null>;                     // a pull request now; null: can't tell
  tz?: string;                                                     // the check-ins' zone
  stop?: { read: () => StopState; write: (stopped: boolean, at: number) => void };   // Stop everything
  signShip?: (claim: Claim) => string | null;                      // his Ship tap as a token; null: no key
  // Keeper 0.1.9: his tap on the rotation card, signed by the link's Ship key and sent to the keeper (rotation.ts)
  attestRotation?: (id: string) => Promise<{ ok: boolean; why: string }>;
  // Keeper 0.1.13: his tap on the drill card, signed by the link's Ship key and kept by root as the drill flag (drill.ts armFlag)
  armDrill?: (mode: DrillMode, version: string) => { ok: boolean; why: string };   // (Keeper 0.1.14) bound to the version the card names
  // Cain 0.35.7: his Turn it on tap, kept by root as the feed's enabled file, only for the id the feed is waiting on (feedtap.ts)
  enableFeed?: (id: string) => { ok: boolean; why: string };
  clearDrill?: () => boolean;                                      // (Keeper 0.1.15) his Clear tap: the refused drill intent removed
  // His Ship tap, landed in main with the deploy key (merge.ts); absent: no key, nothing lands.
  // clean: asked by the landing only for a version step added after the review: the refusal while every review of the reviewed head isn't
  // clean, again when only the reviews can't be read right now (merge.ts Unclean).
  land?: (l: { pr: string; head: string; reviewed?: string; stopped: () => boolean; clean?: () => Unclean | null }) => Promise<Landed>;
  // 0.19.6: whether head only adds main to the earlier head its review was of (merge.ts onlyMain); null: can't be read.
  onlyMain?: (pr: string, reviewed: string, head: string) => Promise<OnlyMain | null>;
  landed?: (ship: { pr: string; head: string }) => Promise<boolean | null>;   // that head in main now; null: can't tell
  facts?: (pr: string, head?: string) => Promise<Facts | null>;    // what GitHub says the pull request changes (its Apps' versions read at head)
  checkRuns?: (pr: string, head: string) => Promise<HeadChecks | Limited | "missing" | null>;
  gateWatch?: (pr: string) => string[] | { unknown: string } | { owed: string };     // every unsuperseded head a ship_gate watch of this pull request accepted, the gate state unknown, or (twenty-eighth round) an acceptance with a supersede owed (shipgate.ts gateState)
  // 0.12.2: the pull request's head as the gate reads it (shipgate.ts gateHeadRead, through its curl wrapper), within ms:
  // the head, or the gate's state unknown, named. Absent (the tests' rig): the facts' head is used, as before.
  gateHead?: (pr: string, ms: number) => Promise<string | { unknown: string }>;
  factsMs?: number;                                                // how long a Ship card waits for them (tests)
  onlyMainMs?: number;                                             // how long it waits for onlyMain (tests)
  reviewed?: () => Reviewed[] | null;                              // the review service's lines (../reviewed.ts); null: can't be read
  gate?: typeof gateCheck;                                         // the gate's rules (../gate/rules.ts); a test's stand-in only
  // The review-round cap (0.16.0, cap.ts): where a pull request stands at it, the probe's record of the
  // rollback (its text; null: none), his tap on a decision card kept, the cap and the rounds now.
  capState?: (pr: string) => CapState;
  armed?: () => string | null;
  // Throws when his tap couldn't be kept (round 2: the card stays tappable). Round 3: returns the record
  // as kept (cap.ts recordDecision), whose choice drives the card, the relay and the hold line.
  decided?: (id: string, choice: string, at: number) => { choice: string; at: number; existed: boolean } | void;
  roundCap?: () => number;
  rounds?: () => Rounds | null;
  // 0.26.0 review round 2: his taps at the review cap as kept (cap.ts readDecided; null: can't be read), read before a
  // passed cut check's Ship card.
  answers?: () => Decided | null;
  // 0.18.0: the owner's grants of extra rounds (null: can't be read), and his grant tap kept durably
  // (../review/grants.ts recordGrant; throws when it couldn't be kept: the card stays up).
  grants?: () => Grants | null;
  grant?: (rec: GrantRec) => { rec: GrantRec; existed: boolean };
  // Round 2: the install-time self-check's finding (null: every file right; else the cap and guard are
  // off), the usage guard as the link runs it for a part of Cain's that was refused (it decides again
  // from its own readings and logs a refusal), and one line onto the guard's log (the open list's holds).
  capOff?: () => string | null;
  guardHold?: (label: Label, what: string, seats?: string[]) => Verdict;
  // 0.20.0: each Build start the link lets through, recorded in root's start counts (../other-cap.ts
  // recordStart; 0.20.3: a count, never a refusal), and both counts for review.sh guard (countStarts).
  recordStart?: (label: Label, what: string) => { ok: boolean; why?: string };
  startCounts?: () => { other: number; urgent: number; urgentFull: boolean } | string;
  holdLog?: (line: string) => boolean | void;                       // true: the log was rotated at its size cap (round 3)
  // Round 3: whether the guard's log already has a hold line (tag, what); the App's alarms (kind and
  // cause; a group cleared); and the cap's own work at each sweep (the self-check again, the decisions
  // file's moved-aside copy).
  hasHold?: (tag: string, what: string) => boolean;
  alarm?: (kind: string, cause: string) => void;
  clearAlarm?: (group: string) => void;
  capSweep?: () => void;
  keyKnown?: () => Promise<"known" | "refused" | "host key" | null>;   // does GitHub still know the deploy key; null: no answer
  // The gate (piece D): what the rules found at a send point, and what was done.
  report?: (r: GateReport) => void;
  linkHosts?: () => ReadonlySet<string>;
  keeperSent?: (at: number) => void;                               // a keeper.sh reply went out (gate/held.ts: the check-in's waiting line)                           // the hosts Cain normally cites (gate/hosts.ts); absent: no notices
  // The replay: Cain's own replies and edits as his transcripts have them (since a time),
  // where its report goes, and the pause between pages of his DM (tests: 0).
  transcripts?: (since: number) => Sent | Promise<Sent>;
  writeReplay?: (r: ReplayReport) => string | void;             // where it was written
  replayPauseMs?: number;
  // 0.34.1: what each card greyed for a planned restart was (pause.ts, /data/link/paused.json), and this run of the link
  // (tests name it; a new one each start otherwise). Absent: no card is ever greyed.
  paused?: PauseStore;
  boot?: string;
  after?: (ms: number, f: () => void) => void;   // a timer (tests'); setTimeout otherwise
}

// One send point's hits, for the gate's log, and what was done: "fixed" (and posted),
// "refused" (nothing posted), "posted as it is" (a specialist's card, never refused).
export interface GateReport { point: string; writer: Writer | "unknown"; message?: string; hits: (Hit | CainHit)[]; did?: string }
// What Cain's transcripts say he sent with his plugin: message ids (replies and edits), the
// exact texts, and the ids of his replies alone (his edit allowlist is seeded from those).
export interface Sent { ids: Set<string>; texts: Set<string>; replies?: Set<string> }
// rule -> what happened -> count: fixed, refused, can't tell, or kept as it is and flagged
// (in words that are never refused: those are never counted as refused).
type Tally = Record<string, Record<string, number>>;
export interface ReplayReport {
  written_at: number;
  rules_version: number;
  // capped: it read its most pages before the start of the range, so the oldest part wasn't read.
  range: { from: number; to: number; days: number; pages: number; page_cap: number; reached_cutoff: boolean; capped: boolean; stopped: string | null };
  messages: { read: number; by_writer: Record<string, number>; skipped: Record<string, number>; cards_never_posted: number };
  hits: { by_rule: Tally; by_writer: Record<string, Tally>; total: number };
  list: { at: number; message: string; writer: string; rule: string; result: string; around: string; label?: string; kept?: string }[];
  edited: { morning_messages: number; buttons_changed: number; marked_edited: number; buttons_only_edits_marked: boolean | null; said: string };
}

// What stopped, as his Stop notice says it.
export const STOPPED_TOO = "Cain's Build and Ship jobs, Ship cards and outside reviews are stopped too, and nothing lands in main, until you tap Turn back on. A job already running finishes.";
export const RESUMED_TOO = "Cain's Build and Ship jobs and outside reviews can run again, and Ship cards can go out.";
// The link's own notice, when the calendar specialist didn't take his tap.
export const STOPPED_ALONE = "Cain's Build and Ship jobs, Ship cards and outside reviews are stopped, and nothing lands in main, until you tap Turn back on; a job already running finishes. The calendar specialist didn't answer, so it gets the Stop as soon as it does.";
export const RESUMED_ALONE = "Cain's Build and Ship jobs and outside reviews can run again, and Ship cards can go out. The calendar specialist didn't answer, so it gets the Turn back on as soon as it does.";
export const STOP_UNSAVED = "Cain's Ship cards are stopped, but his Build and Ship jobs and outside reviews may not be: the Stop couldn't be saved on his App. It's logged to be fixed.";
export const RESUME_UNSAVED = "Cain's side couldn't save that, so his Build and Ship jobs and outside reviews may still be stopped. It's logged to be fixed.";

// A pull request as GitHub has it now: its head, and whether it's still open (null
// when that couldn't be told), and whether it was merged.
export interface Pull { head: string | null; open: boolean | null; merged?: boolean }

// The link's own line on a Ship card, from GitHub, as it was before 0.11.0: what a card
// shows when the new lines can't be built.
export function factsLine(f: Facts | null): string {
  if (!f) return "From GitHub: the pull request couldn't be read just now.";
  return `From GitHub: ${changes(f)}.`;
}
const changes = (f: Facts) => {
  const n = (k: number, one: string) => `${k} ${one}${k === 1 ? "" : "s"}`;
  const list = (xs: string[]) => xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`;
  return `${n(f.commits, "commit")} and ${n(f.files, "file")}${f.areas.length ? `, including ${list(f.areas)}` : ""}`;
};

// A Ship card's question (0.11.0): what the tap installs, from each App's config.yaml read at
// the very head the card names and at its pull request's base (merge.ts bumpsAt).
export function shipQuestion(f: Facts | null): string {
  const bumps = f?.bumps ?? null;
  if (!bumps) return "Ship it?";
  if (!bumps.length) return "Ship it? No App version changes, so nothing installs.";
  return `Ship ${bumps.map((b) => `${b.app} ${b.version}`).join(" and ")}?`;
}

// What a Ship card says about the checks, from the head's runs (null: they couldn't be read),
// or that the pull request is in main already (the landing then asks nothing of its checks).
export const CHECKS_PASSED = "Checks passed.";
export const CHECKS_RUNNING = "Checks are still running; Ship lands it if they pass within 2 hours of the tap.";
export const CHECKS_UNREAD = "Checks couldn't be read just now; Ship checks them before it lands.";
export const IN_MAIN = "Already in main, so Ship only installs it.";
// Merged on GitHub, but whether main has this very head couldn't be read: the landing checks.
export const MERGED_UNREAD = "Merged on GitHub; Ship checks main has it before anything installs.";
// The last line when Cain names no review: none is attached, which isn't to say none happened.
export const NO_REVIEW = "No outside review attached.";

// The link's line from GitHub (0.11.0): how much it changes and the parts that matter most,
// then the checks. The pull request's title isn't shown: it's free text from whoever opened
// it, and every line here but Cain's is the link's own, so nothing quoted can pose as one.
export function githubLine(f: Facts, checks: string): string {
  return `From GitHub: ${changes(f)}. ${checks}`;
}
// Under the review service's line on a Ship card: what the reviewers read. The service sends
// them Cain's written summary of the change, never the code, so the card says so.
export const REVIEW_READ = "The reviewers read Cain's summary of the change, not the code.";
// Under it, when the review was of an earlier head and this one only adds main to it (0.19.6, merge.ts onlyMain).
export const REVIEW_EARLIER = "The review was of an earlier head of this change, and this head only adds main to it.";
// Instead of it, when this head also carries the one version step a clean review may be followed by (merge.ts, a step
// added after the review): no review saw it, so its release notes follow, whole and word for word, as a quotation: every
// line of them has the quote mark, so none can stand among the card's own.
export const addedLines = (a: AddedStep): string[] => ["The review was of an earlier head of this change, and this head only adds main and a version step to it.",
  `${a.app} ${a.version}'s own words about itself, added after the review. No reviewer checked them:`,
  ...a.notes.split("\n").map((l) => `> ${l}`), ADDED_END];
export const ADDED_END = "That's the end of the update's own words.";
// Whether a Reviewed line (review/core.ts reviewedLine) is clean enough for a step to follow: every reviewer approved,
// with changes or without (whether what they asked for is serious stays Cain's to sort, as for every card), and OpenAI
// and Gemini, each answering as itself, are both among them. "Claude standing in for OpenAI" says OpenAI didn't answer,
// so that isn't clean. The line leaves out a reviewer that failed with no stand-in: asking for both by name refuses that too.
const SAID = /^(OpenAI|Gemini|Perplexity|Claude), approve(?: with changes)?( \(not independent\))?$/;
export function cleanFor(line: string): boolean {
  const seats = /^Reviewed: (.+)\.$/.exec(line)?.[1].split("; ").map((s) => SAID.exec(s)) ?? [];
  return seats.every(Boolean) && ["OpenAI", "Gemini"].every((n) => seats.some((m) => m![1] === n && !m![2]));
}
// Every review on record of the reviewed head must be clean for a step to follow, not the named one alone (an older clean one
// can't stand for a newer reject), none may be a cut check: a step after review never follows one, and at least one must be
// on record (round 3): a list with none of that head stands for nothing. The refusal, or null.
export function uncleanOf(list: Reviewed[], head: string): string | null {
  const mine = list.filter((x) => x.head === head), x = mine.find((x) => x.cut || !cleanFor(x.line));
  if (!mine.length) return "no review of the reviewed head is on record any more, and this head adds a version step no review saw: get a review of this head as it is now";
  return !x ? null : x.cut ? `review ${x.id} is a cut check of the reviewed head, and a version step added after the review never follows a cut check: get a review of this head as it is now`
    : `review ${x.id} wasn't clean (every reviewer must approve, OpenAI and Gemini both among them, neither stood in for), and this head adds a version step no review saw: get a review of this head as it is now`;
}
// Cain 0.26.0: on the Ship card of a held change's cut head whose one cut check passed (review/cut.ts), above the last
// round's Reviewed line and the cut check's own line: the cut named in one line.
export const CUT_NAMED = "After the last review round, the parts its serious finding was about were cut from this change, and one outside check of the cut passed.";
// Cain 0.28.9: under a cut card's lines, when the card's head isn't the cut head but only adds main to it (merge.ts onlyMain),
// REVIEW_EARLIER's meaning for the cut.
export const CUT_EARLIER = "The cut check was of the cut head, and this head only adds main to it.";
// Cain 0.26.0, review round 2: whether a cut head's checks let its cut card go (null), or why not. Every required check
// for main (merge.ts CHECKS, the plain card's own set, and pcjobs-windows when the head has it) must be present on
// exactly the cut head and passed. 0.28.9: head is always the card's own head (the cut head, or a head that only adds
// main to it), never borrowed from the cut head. An empty list, one missing a required check, or one that can't be read refuses it;
// a failed check is named as failed, never as still running.
export function cutChecksRefusal(review: string, head: string, runs: HeadChecks | Limited | "missing" | null, merged: boolean): string | null {
  if (merged) return `cut check ${review} stands only for an unmerged cut head whose checks passed: this head is merged already`;
  if (runs && runs !== "missing" && "limit" in runs) return `${runs.limit}, and a cut check counts only once every required check on it has passed: show the card again once the limit is back`;
  if (!runs || runs === "missing" || !("runs" in runs) || !Array.isArray(runs.runs))
    return "the checks on the cut head can't be read from GitHub just now, and a cut check counts only once every required check on it has passed: show the card again in a minute";
  // A run that names another commit isn't the cut head's.
  const own = runs.runs.filter((r) => r && (r.head_sha === undefined || String(r.head_sha).toLowerCase() === head.toLowerCase()));
  const states = judgeChecks(own, runs.windows === true);
  const failed = states.filter((c) => c.state === "failed");
  if (failed.length)
    return `the checks on the cut head failed (${failed.map((c) => `${c.name}: ${c.conclusion}`).join(", ")}), so the cut check can't count and the change stays held by his review rule: no Ship card for this head. Tell him in one line that it's held and why`;
  const missing = states.filter((c) => c.state === "missing");
  if (!states.length || missing.length)
    return `the cut head doesn't have every required check (${missing.map((c) => c.name).join(", ") || "none listed"} not run on it), and a cut check counts only once every required check on exactly the cut head has passed: show the card once they have`;
  if (states.some((c) => c.state !== "passed"))
    return "CI is still running on the cut head, and a cut check counts only once every required check on it has passed: show the card once they have";
  return null;
}
const ONLY_MAIN_MS = 60_000;              // how long a Ship card waits for git's reading of a head that only adds main
// The head of a pull request's newest review (by finished_at) that names it and a head; null when
// there is none, or two finished at that same time name different heads. A cut check (0.26.0, passed or failed) is
// never a review here: it stands only for its own cut head (review round 1).
export function newestReviewedHead(list: Reviewed[], pr: string): string | null {
  const mine = list.filter((x) => !x.cut && x.line && x.head && x.pr !== null && x.pr.toLowerCase() === pr.toLowerCase());
  const at = Math.max(...mine.map((x) => Date.parse(x.finished_at)).filter(Number.isFinite));
  const heads = new Set(mine.filter((x) => Date.parse(x.finished_at) === at).map((x) => x.head));
  return heads.size === 1 ? [...heads][0] : null;
}

// A Ship card's words: the question, Cain's line, then the link's lines. His line gives way,
// so the link's are never cut off.
function shipCard(top: string, own: string, rest: string[]): string {
  const room = LIMIT - [top, ...rest].join("\n").length - 1;
  const mine = own.trimEnd();
  const cut = mine.length <= room ? mine : `${mine.slice(0, Math.max(0, room - 2)).trimEnd()} …`;
  return [top, cut, ...rest].join("\n");
}

// A promise's answer, or null once ms have passed.
async function within<T>(p: Promise<T | null>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((ok) => { timer = setTimeout(() => ok(null), ms); });
  try { return await Promise.race([p, late]); } finally { clearTimeout(timer); }
}

// A time as people say it, in the check-ins' zone: "4:12 AM".
export function clockTime(ms: number, tz = "America/New_York"): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(new Date(ms));
}

export type AskResult = { status: "posted"; message: string; said?: string } | { status: "held"; said: string };

// The most a refusal says over the link's HTTP answer (main.ts cuts its words there).
export const SAID_MAX = 1000;
// Why the gate held words back, for Cain: what to change, and the buttons this has. Each
// reason is said once, after the excerpts it covers (an em dash's for all of them); when the
// line would run past SAID_MAX, fewer excerpts, then none, so every reason fits whole.
// cain: what his own rules found (../gate/cain.ts), with the review service's lines to offer.
function heldLine(what: string, hits: Hit[], buttons?: readonly string[], cain: CainHit[] = [], published?: readonly Reviewed[] | null): string {
  const labels = [...new Set(hits.filter((h) => h.rule === "button" && h.label).map((h) => h.label!))];
  const named = labels.length ? [`${labels.map((l) => `"${l}"`).join(", ")} ${labels.length > 1 ? "aren't among" : "isn't one of"} its buttons`
    + ` (${buttons?.length ? buttons.join(", ") : "it has none"})`] : [];
  const worded = hits.filter((h) => !(h.rule === "button" && h.label));
  let line = "";
  for (const each of [3, 1, 0]) {
    line = `The message gate held this ${what}: ${[...reasonParts(worded, each), ...cainReasons(cain, published, each), ...named].join("; ")}. Rewrite it and send it again.`;
    if (line.length <= SAID_MAX) break;
  }
  return line;
}
// What the gate flagged in a specialist's words, for Cain (its card goes out all the same).
function flaggedLine(hits: Hit[]): string {
  return [...new Set(hits.map((h) => h.rule === "button" && h.label ? `"${h.label}" isn't one of its buttons` : `"${h.around}" (${whyOf(h)})`))].join("; ");
}
const fixedSaid = (hits: Hit[]) => (hits.length ? `The message gate fixed its wording first: ${fixedWhat(hits)}.` : "");

// What the safety net found, as the PostToolUse hook says it, taken no further than this:
// at most 4 hits, each a rule the gate has and up to 60 characters of excerpt on one line,
// with links cut to their host. The hook's /sent is local and keyed, but its words reach
// Cain's relay, so nothing else of it is passed on (no corrected text).
export interface NetSeen { hits: { rule: string; result: string; around: string }[]; released: boolean }
export function netOf(v: unknown): NetSeen | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const hits = (Array.isArray(o.hits) ? o.hits : []).slice(0, 4).map((h: any) => ({
    rule: (RULES as readonly string[]).includes(String(h?.rule)) ? String(h.rule) : "other",
    result: ["fix", "refuse", "unsure"].includes(String(h?.result)) ? String(h.result) : "refuse",
    around: hostsOnly(String(h?.around ?? "")).replace(/\s+/g, " ").trim().slice(0, 60),
  }));
  const released = o.released === true;
  return hits.length || released ? { hits, released } : null;
}

// What the safety net (../hooks/discord-sent.ts) found in something of Cain's that went out:
// each rule and its short excerpt, and what to do.
const OR_NEW = "or, if the edit is held, send a one-line correction as a new reply instead";
function netLine(tool: string, id: string, net: NetSeen): string {
  const what = [...new Set(net.hits.map((h) => `"${h.around}" (${whyOf(h)})`))].join("; ");
  const kind = tool === "edit" ? "edit" : "reply";
  if (net.released)
    return `Your ${kind} (Discord message ${id}) went out as it was after the message gate held it twice${what ? `: ${what}` : ""}. If what it held still matters, fix it with an edit (edit_message), ${OR_NEW}; don't mention the gate to him.`;
  return `The message gate should have held your ${kind} (Discord message ${id}), but it went out: ${what}. Fix it now with an edit (edit_message), ${OR_NEW}; don't mention it to him. It's logged for a fix.`;
}

// What the link appended to a specialist's Stop or Turn back on notice: its own words.
const LINK_LINES = () => [STOPPED_TOO, RESUMED_TOO, STOP_UNSAVED, RESUME_UNSAVED];
export function splitLinkLine(text: string): [string, string] {
  const t = String(text ?? "");
  for (const line of LINK_LINES()) if (t.endsWith(`\n\n${line}`)) return [t.slice(0, -(line.length + 2)), line];
  return [t, ""];
}
// A specialist's card put up: its message, whether this call recorded it, and whether the
// link made it by itself (not Cain's show).
type Put = { message: string; first: boolean; fromLink?: boolean };

interface Batch { keep: (id: string, e: PausedCard) => Promise<boolean>; settle: (id: string, token: string, greyed: boolean) => void }
// Told once when Cain's words keep failing the gate's rules (cainWords): fixed words, the link's own.
export const GATE_BROKEN = "Some of Cain's messages are being refused because the message check is failing. The App needs a fix.";

export class Link {
  private chain: Promise<unknown> = Promise.resolve();
  private keyLocks = new Map<string, Promise<void>>();   // one operation at a time for each grant change key (underKey)
  private sweeping = false;
  private headChecked = new Map<string, number>();
  private going = new Map<number, Promise<Put>>();   // cards being put up now (putUp)
  private cainWaits = new Set<number>();             // cards Cain's show waits on now: a lapse found meanwhile is his to hear
  private limitedAt = -Infinity;                     // when Discord last rate-limited the link
  private rest: Rest;
  private readonly boot: string;                     // this run of the link (0.34.1: whose early grey waits out its bound)
  // 0.34.1 review rounds: every edit of a message of the link's goes through one queue per message, one after another
  // in the order asked, so two edits never race at Discord, and the grey and the restore each run whole (read, check,
  // edit) inside it. Each message's edits are counted (editsOf), a tap's answer that changes it included, so the grey
  // or the restore can tell a tap's answer (which doesn't wait in the queue: Discord's 3 seconds) came between its read
  // and its edit.
  private editQueue = new Map<string, Promise<unknown>>();
  private editCount = new Map<string, number>();
  constructor(private d: Deps) {
    this.boot = d.boot ?? crypto.randomUUID();
    this.startedAt = d.now();
    // Every call to Discord, noting a rate limit: the moving Stop waits a minute after one.
    const send: Rest = async (...a) => {
      const [method, path, body, ...more] = a;
      try {
        const known = await this.flagsFor(method, path, body);
        const q = quiet(method, path, body, known);
        if (known === null) {
          // The read failed: the edit goes as the caller wrote it, and the report notes it.
          this.reportFlag("flags unread", path, "the message's flags couldn't be read before the edit: sent without the preview flag");
        }
        try { return this.sawFlags(path, await d.rest(method, path, q.body, ...more)); }
        catch (e) {
          if (!q.added || !/discord 400/.test(String(e))) throw e;
          // Only a 400 that names flags is the flag's: anything else is logged, and nothing is sent twice.
          if (!namesFlags(e)) { this.log(`Discord refused ${method} ${shortPath(path)}: ${String(e).slice(0, 160)}`); throw e; }
          this.log(`Discord refused the preview flag on ${method} ${shortPath(path)}: sent again without it`);
          this.reportFlag("preview flag refused", path);
          return this.sawFlags(path, await d.rest(method, path, masked(path, body), ...more));
        }
      } catch (e) { if (/discord 429/.test(String(e))) this.limitedAt = d.now(); throw e; }
    };
    this.send = send;
    this.rest = (...a) => {
      const m = a[0] === "PATCH" ? MESSAGE_PATH.exec(a[1]) : null;
      if (!m) return send(...a);
      this.edited(m[1]);
      return this.queueEdit(m[1], () => send(...a));
    };
  }
  private send: Rest;
  private edited(id: string) { if (id) this.editCount.set(id, (this.editCount.get(id) ?? 0) + 1); }
  private editsOf(id: string): number { return this.editCount.get(id) ?? 0; }
  private queueEdit<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.editQueue.get(id) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.then(() => {}, () => {});
    this.editQueue.set(id, tail);
    void tail.then(() => { if (this.editQueue.get(id) === tail) this.editQueue.delete(id); });
    return run;
  }

  // Each message's flags as Discord last answered them (0.13.0, second round), so an edit never
  // sends a flags value that drops a bit the message has. Kept for the newest 500 messages.
  private flags = new Map<string, number>();
  private sawFlags(path: string, msg: any): any {
    const id = msg && typeof msg === "object" && /^\/channels\/\d+\/messages/.test(path) ? String(msg.id ?? "") : "";
    if (id && typeof msg.flags === "number") {
      this.flags.delete(id);
      this.flags.set(id, msg.flags);
      if (this.flags.size > 500) this.flags.delete(this.flags.keys().next().value!);
    }
    return msg;
  }
  private reportFlag(did: string, path: string, note?: string) {
    try { this.d.report?.({ point: "preview flag", writer: "link", hits: [], did, ...(note ? { note } : {}), ...(MESSAGE_PATH.exec(path) ? { message: MESSAGE_PATH.exec(path)![1] } : {}) }); }
    catch (r) { this.log(`couldn't log the gate's report: ${String(r).slice(0, 80)}`); }
  }
  // The flags an edit has to keep: as last seen, or read from Discord now for an edit that sets words
  // or flags of a message the link hasn't seen. undefined: nothing to keep; null: the read failed or ran
  // past PRE_EDIT_READ_MS (third round), so the edit goes as the caller wrote it, without the added bit.
  private async flagsFor(method: string, path: string, body: unknown): Promise<number | null | undefined> {
    const m = method === "PATCH" ? MESSAGE_PATH.exec(path) : null;
    if (!m || !body || typeof body !== "object" || !("content" in body || "flags" in body)) return undefined;
    if (this.flags.has(m[1])) return this.flags.get(m[1]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const cur = this.sawFlags(path, await Promise.race([
        this.d.rest("GET", path, undefined, true, PRE_EDIT_READ_MS),
        new Promise((_, no) => { timer = setTimeout(() => no(new Error("TimeoutError: the read of its flags ran out of time")), PRE_EDIT_READ_MS + 100); }),
      ]));
      return typeof cur?.flags === "number" ? cur.flags : undefined;
    } catch (e) {
      this.log(`couldn't read a message's flags before an edit: ${String(e).slice(0, 80)}`);
      return null;
    } finally { if (timer) clearTimeout(timer); }
  }
  relayLine(text: string): void { this.d.relay(text); }
  private log(line: string) { (this.d.log ?? console.log)(`[cain] link: ${line}`); }

  // -- the gate (../gate/rules.ts) -----------------------------------------------------
  // The rules for a send point, on words about to go out: every hit is logged, dash and
  // app hits come back fixed, and the refusals come back for the caller to act on. A rule
  // that fails lets the link's own words and a specialist's go as they are (failed: true);
  // Cain's are refused then (cainWords): his key's sends are gated fail-closed.
  private words(point: string, writer: Writer, text: string, ctx: Context, message?: string):
      { text: string; refused: Hit[]; fixed: Hit[]; hits: Hit[]; failed?: boolean } {
    const t = String(text ?? "");
    try {
      const r = (this.d.gate ?? gateCheck)(t, ctx);
      return { text: r.fixed, hits: r.hits, fixed: r.hits.filter((h) => h.result === "fix"),
        refused: r.hits.filter((h) => h.result === "refuse" || h.result === "unsure") };
    } catch (e) {
      this.log(`the gate failed on a ${point}: ${String(e).slice(0, 80)}`);
      return { text: t, hits: [], fixed: [], refused: [], failed: true };
    }
  }
  private report(point: string, writer: Writer, hits: Hit[], did: string, message?: string): void {
    if (!hits.length || !this.d.report) return;
    try { this.d.report({ point, writer, ...(message ? { message } : {}), hits, did }); }
    catch (e) { this.log(`couldn't log the gate's report: ${String(e).slice(0, 80)}`); }
  }
  // Cain's words through the link: fixed, or refused with what to change. He's a writer the
  // gate refuses, so every em dash of his is refused, none fixed. His own rules too
  // (../gate/cain.ts): a Reviewed line only as the review service gave it (reviewed), on a
  // Ship card no checks or review claimed (shipWords), and never a record code (always).
  // Fail-closed (own-user review, point 2): a rule that throws refuses his words, nothing goes out.
  private gateFails = 0;          // the gate's rules failing on Cain's words, in a row
  private gateTold = false;       // the notice reached him, and none of Cain's has passed since
  private gateSending = false;    // the notice is on its way: one at a time
  private gateWait = 0;           // after a failed send, the timer's next try waits this long (doubling, to 30 minutes)
  private gateNext = 0;           // and not before this time
  // The notice that the gate is broken: marked told only once delivered; a failed send leaves it for the next try.
  private tellGate(): void {
    if (this.gateTold || this.gateSending || this.gateFails < 3) return;
    this.gateSending = true;
    this.notice(GATE_BROKEN).then(() => {
      this.gateSending = false; this.gateWait = 0;
      this.gateTold = this.gateFails >= 3;
    }, (e) => {
      this.gateSending = false;
      this.gateWait = Math.min(Math.max(this.gateWait * 2, 60_000), 30 * 60_000);
      this.gateNext = this.d.now() + this.gateWait;
      this.log(`couldn't tell him the gate is broken: ${String(e).slice(0, 80)}`);
    });
  }
  // The link's minute timer (main.ts): while the gate stays broken and the notice hasn't reached him, try again.
  gateRetry(): void { if (this.d.now() >= this.gateNext) this.tellGate(); }
  private cainWords(point: string, what: string, text: string, ctx: Context,
                    also: { reviewed?: boolean; shipWords?: boolean; published?: Reviewed[] | null } = {}): { text: string; fixed: Hit[] } {
    const w = this.words(point, "cain", text, { ...ctx, refusable: true });
    const cain: CainHit[] = [];
    let published: Reviewed[] | null = null;
    try {
      if (also.shipWords) cain.push(...shipWordsHits(text));
      // published: the review service's lines as the caller already read them, so a check and
      // what its result means rest on the same read (a held ask, below); else read now.
      if (also.reviewed && claimsReview(text)) {
        published = also.published !== undefined ? also.published : this.published();
        cain.push(...reviewedHits(text, published));
      }
      if (mayHaveCode(text)) cain.push(...codesHits(text, this.itemIds()));
    } catch (e) {
      this.log(`the gate's own rules for Cain failed on a ${point}: ${String(e).slice(0, 80)}`);
      w.failed = true;
    }
    if (w.failed) {
      // The third failure in a row tells him once, in the link's own words, until one of Cain's passes again.
      ++this.gateFails;
      this.tellGate();
      throw new Refusal(`the message gate couldn't check ${what}, so nothing was sent: send it again in a minute`);
    }
    this.gateFails = 0;
    if (w.refused.length || cain.length) {
      this.report(point, "cain", [...w.hits, ...cain], "refused");
      throw new Refusal(heldLine(what, w.refused, ctx.buttons ?? undefined, cain, published));
    }
    this.report(point, "cain", w.hits, "fixed");
    this.gateTold = false; this.gateWait = 0; this.gateNext = 0;
    return w;
  }
  // The item ids his record has (open or done), for the codes rule; null when it can't be read.
  private itemIds(): Set<string> | null {
    try { return recordItems(this.files().pending); } catch { return null; }
  }
  // The review service's lines now, from the last 30 days; null when they can't be read.
  private published(): Reviewed[] | null {
    let list: Reviewed[] | null;
    try { list = this.d.reviewed?.() ?? null; } catch { list = null; }
    return list && freshReviewed(list, this.d.now());
  }
  // The link's own words, and the specialist's notes after a tap: fixed only.
  private ownWords(point: string, writer: Writer, text: string, message?: string): string {
    const w = this.words(point, writer, text, { rules: writer === "specialist" ? AT.answer : AT.link });
    this.report(point, writer, w.hits, "fixed", message);
    return w.text;
  }

  // Labels on the cards whose buttons are up and count now.
  private liveLabels(s = this.d.load(), now = this.d.now()): string[] {
    return Object.values(s.messages).filter((m) => live(m, now)).flatMap((m) => m.labels ?? []);
  }

  // The cards now, as the reply hook reads them (GET /cards).
  cardsNow(): CardsView { return cardsView(this.d.load(), this.d.now()); }
  // The same for the route, which also learns his DM's id when it has none yet (a first
  // start, or a new bot token after forget()): it asks Discord, waiting at most waitMs so the
  // hook keeps to its 1.5 s. A slower answer is kept for the next send. One ask at a time.
  private naming: Promise<void> | null = null;
  async cardsFor(waitMs = NAME_WAIT_MS): Promise<CardsView> {
    if (!this.d.load().dm) {
      this.naming ??= this.identity().then(() => {}, (e) => this.log(`couldn't ask Discord whose bot this is: ${reason(e)}`))
        .finally(() => { this.naming = null; });
      await within(this.naming.then(() => null), waitMs);
    }
    return this.cardsNow();
  }

  // keeper.sh check: what the gate does with a reply or an edit of Cain's, against the cards
  // up now (the reply hook's decision, less its third try and the proof from his session's
  // transcript that a fresh message is his reply). Sends nothing, logs nothing.
  checkSend(a: { text?: unknown; replyTo?: unknown; edit?: unknown }): Decision & { status: "ok" } {
    const text = String(a.text ?? "");
    if (!text.trim()) throw new Refusal("needs the text to check");
    const id = (v: unknown) => (v === undefined || v === null || v === "" ? undefined : String(v).trim());
    const replyTo = id(a.replyTo), target = id(a.edit);
    for (const v of [replyTo, target]) if (v !== undefined && !SNOWFLAKE.test(v)) throw new Refusal("a message id is a Discord id");
    const d = decideSend(target ? { tool: "edit", text, target } : { tool: "reply", text, replyTo }, this.cardsNow(),
      { tz: this.d.tz, now: this.d.now(), ...(claimsReview(text) ? { reviewed: this.published() } : {}),
        ...(mayHaveCode(text) ? { items: this.itemIds() } : {}), plugin: true, hosts: this.d.linkHosts?.() ?? null });
    return { status: "ok", ...d };
  }

  // keeper.sh reply (Cain 0.13.0, second round): a reply of Cain's with a link in it, posted by the link
  // with the preview off from the first moment (SUPPRESS_EMBEDS on the post itself), since the plugin's
  // own reply sets no flags. The same gate as his plugin replies (decideSend, less the rule that sends
  // links here, and with no third try): "add-on" fixed as it goes, anything else refused with what to
  // change. The message is recorded as his own reply, not the link's, so he can still edit it, and it
  // counts for the moving Stop like any reply of his.
  async reply(a: { text?: unknown; replyTo?: unknown }): Promise<{ status: "posted"; message: string; said: string }> {
    const text = String(a.text ?? "");
    if (!text.trim()) throw new Refusal("needs the text to send");
    const replyTo = a.replyTo === undefined || a.replyTo === null || a.replyTo === "" ? undefined : String(a.replyTo).trim();
    if (replyTo !== undefined && !SNOWFLAKE.test(replyTo)) throw new Refusal("a message id is a Discord id");
    const { dm } = await this.identity();
    const d = decideSend({ tool: "reply", text, replyTo, chat: dm }, this.cardsNow(),
      { tz: this.d.tz, now: this.d.now(), ...(claimsReview(text) ? { reviewed: this.published() } : {}),
        ...(mayHaveCode(text) ? { items: this.itemIds() } : {}), hosts: this.d.linkHosts?.() ?? null });
    const did = d.would === "refuse" ? "refused" : d.would === "fix" ? "fixed" : "posted";
    if (d.hits.length && this.d.report) {
      try { this.d.report({ point: "keeper reply", writer: "cain", hits: d.hits as Hit[], did }); }
      catch (e) { this.log(`couldn't log the gate's report: ${String(e).slice(0, 80)}`); }
    }
    if (d.would === "refuse") throw new Refusal(d.said);
    const words = d.would === "fix" ? d.fixed : text;
    const msg = await this.post(words, [], replyTo ? { replyTo } : {});
    try { this.d.keeperSent?.(this.d.now()); } catch (e) { this.log(`couldn't note a keeper reply: ${String(e).slice(0, 80)}`); }
    await this.sent({ tool: "reply", ids: [String(msg.id)], question: asksSomething(words), call: `keeper-${String(msg.id)}`,
      ...(replyTo ? { reply_to: replyTo } : {}) }, { background: true });
    return { status: "posted", message: String(msg.id), said: d.would === "fix" ? `Posted, with its wording fixed: ${fixedWhat(d.hits as Hit[])}.` : "Posted." };
  }

  // -- talking to Cain on the site (0.29.0, site.ts) -----------------------------
  // A message he sent from his site, posted in his DM as he typed it (never through words(), so nothing of the gate
  // changes it), silent (his own words: no buzz), with Discord's enforce_nonce on a nonce taken from his message's own
  // scoped by its device (site.ts passes talk.ts talkKey: review round 1), so a retry after a crash comes back as the message already made. Not remembered among the link's messages: it is
  // his writing (siteSaid), never a card or notice. Its id is the message's id from here on.
  async siteTalk(text: string, nonce: string): Promise<{ id: string; chat_id: string; user: string; user_id: string }> {
    const { owner, dm } = await this.identity();
    const msg = await this.post(text, [], { nonce: stableNonce("site-talk", nonce), quiet: true });
    return { id: String(msg.id), chat_id: dm, user: await this.ownerName(owner), user_id: owner };
  }
  // The copy of that message in his DM, from a post begun at `since` whose end isn't known, or null when it surely isn't
  // there; throws when that can't be told. `taken`: the copies already known for another message's.
  async siteSent(text: string, nonce: string, since: number, taken: (id: string) => boolean): Promise<{ id: string; chat_id: string; user: string; user_id: string } | null> {
    const { owner, dm } = await this.identity(), words = flat(fit(text)), known = this.d.load().messages;
    const own = Array.from({ length: SITE_COPIES }, (_, n) => stableNonce("site-talk", copyNonce(nonce, n)));
    const msg = await this.findPost(since, own, (m) => taken(String(m.id)) || !!known[String(m.id)], (_, t) => flat(t) === words);
    return msg ? { id: String(msg.id), chat_id: dm, user: await this.ownerName(owner), user_id: owner } : null;
  }
  // The calendar App's words on a tap of his it didn't take (site.ts handTap), as a reply to that tap's copy, so they join
  // his talk like any answer. It is looked for first, for a try before may have got there: once is enough.
  async siteReply(text: string, replyTo: string, nonce: string): Promise<void> {
    const words = flat(fit(text)), own = stableNonce("site-tap", nonce);
    const msg = (await this.findPost(snowflakeTime(replyTo), [own], (m) => m.message_reference?.message_id !== replyTo, (_, t) => flat(t) === words))
      ?? await this.post(text, [], { replyTo, nonce: own });
    const id = String(msg.id);
    await this.sent({ tool: "reply", ids: [id], question: false, call: `site-tap-${id}`, reply_to: replyTo }, { background: true });
  }
  // A message of Cain's as Discord holds it, for the thread his site shows (site.ts bringOwed): null once it is deleted
  // there; only the bot's own. Files stay in Discord, and the entry says so.
  async siteWords(id: string): Promise<string | null> {
    const { dm, bot } = await this.identity();
    let msg: any;
    try { msg = await this.rest("GET", `/channels/${dm}/messages/${id}`); }
    catch (e) { if (/discord 404/.test(String(e))) return null; throw e; }
    if (String(msg?.author?.id ?? "") !== bot) return null;
    const files = Array.isArray(msg.attachments) ? msg.attachments.length : 0;
    const words = [String(msg.content ?? "").trim(), files ? `(${files === 1 ? "A file is" : `${files} files are`} with this in Discord.)` : ""];
    return words.filter(Boolean).join("\n") || null;
  }
  private nameOf: string | null = null;
  // His Discord user name, as his plugin's messages carry it (meta.user); his id when Discord doesn't say.
  private async ownerName(owner: string): Promise<string> {
    if (this.nameOf) return this.nameOf;
    try {
      const u = await this.rest("GET", `/users/${owner}`);
      if (typeof u?.username === "string" && u.username) return (this.nameOf = u.username);
    } catch (e) { this.log(`couldn't read his user name: ${String(e).slice(0, 80)}`); }
    return owner;
  }
  private siteSaid(id: string): boolean {
    try { return !!id && !!this.d.siteSaid?.(id); } catch { return false; }
  }

  // -- Stop everything ----------------------------------------------------------
  // A state that can't be read counts as stopped: when in doubt, nothing ships. A Stop
  // he tapped that couldn't be saved still holds here, in the link, until he undoes it.
  private stopHeld = false;              // his Stop, held in memory because saving it failed
  private stopUnsaved = false;           // the last Stop or Turn back on couldn't be saved
  private changed: { kind: "stopped" | "resumed"; at: number } | null = null;   // his last tap that changed it
  stopped(): StopState {
    let s: StopState;
    try { s = this.d.stop ? this.d.stop.read() : { stopped: true, at: null }; } catch { s = { stopped: true, at: null }; }
    return this.stopHeld && !s.stopped ? { stopped: true, at: null } : s;
  }

  // Only from his tap (onInteraction checks it's him first). A second Stop changes nothing.
  // Only a change is written, so a second tap leaves its time (and the Ship taps signed
  // since) as they were.
  private setStop(stopped: boolean): void {
    const was = this.stopped();
    if (was.stopped === stopped && !this.stopUnsaved) return;
    let saved = true;
    try {
      if (!this.d.stop) throw new Error("no Stop state");
      this.d.stop.write(stopped, this.d.now());
    } catch (e) { saved = false; this.log(`couldn't save the Stop state: ${String(e).slice(0, 80)}`); }
    this.stopHeld = stopped && !saved;
    this.stopUnsaved = !saved;
    this.changed = { kind: stopped ? "stopped" : "resumed", at: this.d.now() };
    this.log(stopped ? "Dane tapped Stop: everything is stopped" : "Dane turned everything back on");
    // In the moving Stop's queue: a move under way finishes first, then this one reads the
    // new state (stopped: the moving Stop comes off; back on: it returns).
    void this.inStopQueue(() => this.placeStop());
    if (!saved) {
      this.d.relay(stopped
        ? "Dane tapped Stop, but it couldn't be saved, so your Build and Ship runs and review sends may not be held. The link still refuses Ship cards and won't sign a Ship tap. Run nothing until it's saved; his notice says so. Log it as a Build item."
        : "Dane tapped Turn back on, but it couldn't be saved, so your runs and review sends may still be stopped. His notice says so. Log it as a Build item.");
      return;
    }
    this.d.relay(stopped
      ? "Dane tapped Stop. Everything of yours is stopped: no Build or Ship runs, no Ship cards and no review sends, until he taps Turn back on; a job already running finishes. The calendar specialist gets the Stop too. Only he can turn it back on, and his notice already says so: never ask him to. Don't offer Start or Ship meanwhile (see Stop in your CLAUDE.md)."
      : "Dane tapped Turn back on: Build and Ship runs, Ship cards and review sends work again. A Ship tap from before his Stop no longer counts. Ask again about anything that waited.");
  }

  // What his Stop or Turn back on notice adds about Cain's side, from what's true now.
  // Only for the notice that follows his tap that changed it (within 10 minutes): a
  // specialist's "Not stopped" after a tap that changed nothing gets no line.
  private stopLine(kind: "stopped" | "resumed"): string {
    const now = this.stopped().stopped;
    const fresh = this.changed?.kind === kind && this.d.now() - this.changed.at < 10 * 60_000;
    if (!fresh) return "";
    if (this.stopUnsaved)
      return kind === "stopped" && now ? STOP_UNSAVED : kind === "resumed" ? RESUME_UNSAVED : "";
    if (kind === "stopped" && now) return STOPPED_TOO;
    if (kind === "resumed" && !now) return RESUMED_TOO;
    return "";
  }

  // Asks go out one at a time, so two can never both be "the open one".
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => {});
    return run;
  }

  private files(): RecordFiles {
    try { return this.d.record?.() ?? { pending: null, holds: null }; } catch { return { pending: null, holds: "" }; }
  }

  private nextMorning(ms: number): number { return nextCheckin(ms, this.d.tz ?? "America/New_York"); }
  // An ask (and a Ship card) lasts until the first morning check-in at least two hours
  // off: one posted at 7:05 AM lasts until tomorrow's, not five minutes.
  private askExpiry(now: number): number { return this.nextMorning(now + ASK_GRACE_MS); }

  // -- identity -------------------------------------------------------------
  async identity(): Promise<{ owner: string; dm: string; bot: string }> {
    const s = this.d.load();
    if (s.owner && s.dm && s.bot) return { owner: s.owner, dm: s.dm, bot: s.bot };
    const app = await this.rest("GET", "/oauth2/applications/@me");
    const owner = String(app?.team?.owner_user_id ?? app?.owner?.id ?? "");
    const me = await this.rest("GET", "/users/@me");
    const bot = String(me?.id ?? "");
    if (!owner || !bot) throw new Error("Discord didn't say whose bot this is");
    const ch = await this.rest("POST", "/users/@me/channels", { recipient_id: owner });
    const dm = String(ch?.id ?? "");
    if (!dm) throw new Error("no DM channel");
    const s2 = this.d.load();
    Object.assign(s2, { owner, dm, bot });
    this.d.save(s2);
    return { owner, dm, bot };
  }

  forget(): void {
    const s = this.d.load();
    delete s.owner; delete s.dm; delete s.bot;
    this.d.save(s);
  }

  // A card with buttons still on is never forgotten: the sweep takes them off first.
  private prune(s: State, now: number): void {
    for (const [k, v] of Object.entries(s.messages)) if (v.until <= now && !v.buttons) delete s.messages[k];
  }

  private remember(s: State, msg: any, extra: Partial<Shown> = {}): void {
    const now = this.d.now();
    this.prune(s, now);
    const id = String(msg.id);
    s.messages[id] = { ...(s.messages[id] ?? {}), ...extra,
      digest: digest(msg.content ?? "", msg.components), until: now + REMEMBER_MS };
  }

  private async post(text: string, comps: any[], opts: { timeoutMs?: number; replyTo?: string; nonce?: string; quiet?: boolean } = {}): Promise<any> {
    const { dm } = await this.identity();
    const body: any = { content: fit(text), allowed_mentions: { parse: [] }, flags: SUPPRESS_EMBEDS | (opts.quiet ? SUPPRESS_NOTIFICATIONS : 0) };
    if (comps.length) body.components = comps;
    // An answer to a tap or a message is a Discord reply to it.
    if (opts.replyTo) body.message_reference = { message_id: opts.replyTo, channel_id: dm, fail_if_not_exists: false };
    if (opts.nonce) Object.assign(body, { nonce: opts.nonce, enforce_nonce: true });
    const msg = opts.timeoutMs === undefined ? await this.rest("POST", `/channels/${dm}/messages`, body)
      : await this.rest("POST", `/channels/${dm}/messages`, body, true, opts.timeoutMs);
    if (!msg?.id) throw new Error("no message returned");
    return msg;
  }

  // A card that must be new. Discord hands back the message already made for the same
  // nonce (a retry after a lost answer); if that one is a card already done with (the
  // same words asked again), this posts a fresh one.
  private async postCard(text: string, comps: any[], opts: { replyTo?: string; nonce: string }): Promise<any> {
    const msg = await this.post(text, comps, opts);
    if (!this.d.load().messages[String(msg.id)]?.outcome) return msg;
    return this.post(text, comps, { ...opts, nonce: stableNonce(opts.nonce, String(this.d.now())) });
  }

  // Cain may ask about an item only while no one else holds it, and not once it's closed.
  private mayAsk(item: string): void {
    if (item === "none") return;
    const f = this.files();
    const holds = parseHolds(f.holds);
    if (holds === null) throw new Refusal("holds.json can't be read right now, so the link can't tell whether that item is yours; try again in a minute");
    if (heldElsewhere(holds, item))
      throw new Refusal(`${item} is held by another session. Don't ask him about it or say who has it. If he asked you to work on it, take it first through the record keeper, citing his message.`);
    if (closedItems(f.pending).has(item.toUpperCase())) throw new Refusal(`${item} is closed in PENDING.md`);
  }

  // Live cards with the same key as this one: the newest keeps its buttons and the others
  // are replaced, so a card filed under its key after it went up (one that went out by
  // itself) never outlives a newer one. With `only`, just cards of that kind take part
  // and held asks are left alone. Returns the ids replaced. A card with no buttons
  // replaces nothing: it asks nothing.
  private markReplaced(s: State, newId: string, only?: Kind): string[] {
    const fresh = s.messages[newId];
    const key = fresh?.buttons && !fresh.outcome ? keyFor(fresh) : null;
    if (!key) return [];
    const same = Object.entries(s.messages).filter(([id, m]) => id === newId
      || (m.buttons && !m.outcome && keyFor(m) === key && (!only || m.kind === only)));
    let keep = newId;
    for (const [id, m] of same) if (isNewer(m, id, s.messages[keep], keep)) keep = id;
    const out: string[] = [];
    for (const [id, m] of same) {
      if (id === keep) continue;
      m.outcome = "replaced"; m.why = "replaced";
      out.push(id);
    }
    if (!only && (fresh.kind === "ask" || fresh.kind === "card")) s.held = (s.held ?? []).filter((h) => keyOf(h.item, h.question) !== key);
    return out;
  }

  // -- cards from specialists -------------------------------------------------
  async addCard(c: { text: string; rows?: any[]; kind?: string; expires?: unknown; after?: unknown; req?: string; role?: unknown; ordinary?: unknown; site?: unknown }): Promise<number> {
    // A request already made a card (the link stopped before it could answer, or failed): that
    // card, never a second one. A notice that goes out at once and isn't out yet goes now: its
    // post is once only, by its posting mark and a look in his DM first (C1 re-check R2, R3).
    if (c.req) {
      const had = Object.entries(this.d.load().cards).find(([, v]) => v.req === c.req);
      if (had) {
        const [hid, card] = had;
        if (DIRECT_KINDS.has(card.kind) && !card.shown && !card.outcome) await this.deliverDirect(Number(hid), card.kind);
        this.announce(Number(hid));
        return Number(hid);
      }
    }
    const kind = String(c.kind ?? "reply");
    // 0.20.3: a card that goes under another of the specialist's cards (his whole message, posted just above it)
    // names that card; it is posted as a reply to it, and never before it is out (postSpecialist).
    const after = c.after === undefined || c.after === null || c.after === "" ? undefined : Number(c.after);
    if (after !== undefined && (!Number.isInteger(after) || !this.d.load().cards[String(after)]))
      throw new Refusal("after must be a card of the specialist's the link holds");
    const comps = (c.rows ?? []).filter((r: any) => (r.components ?? []).every((b: any) =>
      String(b.custom_id ?? "").startsWith("k:")));                  // a specialist can't make Cain's buttons
    // The specialist's words: em dashes and "add-on" fixed, and stored that way, so the card
    // posted is exactly the card kept. Refused only for a button it tells him to use and doesn't carry
    // (below); anything else the gate flags goes out, and Cain hears.
    const w = this.words("card", "specialist", String(c.text ?? ""), { rules: AT.card, buttons: labelsOf(comps), known: this.liveLabels() });
    // 0.12.0: a card that tells him to use a button it doesn't carry ("Tap Go ahead", "the Undo button")
    // points him at something that isn't there, so it's refused, not flagged: the specialist hears why
    // (each label in straight double quotes, which it parses), Cain once, and the gate's report logs it.
    // A label only mentioned ("there's no Go ahead", "with Undo") is flagged and goes out as it is.
    const text0 = String(c.text ?? "");
    const missing = w.hits.filter((h) => h.rule === "button" && h.result === "refuse" && h.label && imperative(text0, h.at, h.end));
    if (missing.length) {
      this.report("card", "specialist", w.hits, "refused");
      const said = [...new Set(missing.map((h) => `"${h.label}"`))].join(", ");
      this.d.relay(`The calendar specialist sent a card naming ${said}, which isn't on it, so the link refused it and nothing went to him. Nothing to tell him; it's logged for a fix.`);
      throw new Refusal(`the card names ${said}, which it doesn't carry`);
    }
    this.report("card", "specialist", w.hits, w.refused.length ? "posted as it is" : "fixed");
    // The specialist's Stop and Turn back on notices also say what that did on Cain's
    // side, from what's true now: the link's own words.
    const line = kind === "stopped" || kind === "resumed" ? this.ownWords("card", "link", this.stopLine(kind)) : "";
    const text = line ? `${w.text.trimEnd()}\n\n${line}` : w.text;
    const s = this.d.load();
    const id = s.next++;
    const now = this.d.now();
    // A card with buttons goes out by itself if Cain hasn't shown it in time (showDue).
    const due = comps.length && !DIRECT_KINDS.has(kind) ? now + SHOW_WAIT_MS : null;
    const expires = toMs(c.expires);
    if (expires === null && c.expires != null && c.expires !== "")
      this.log(`card ${id}: its expiry isn't a time (${String(c.expires).slice(0, 40)}), so it has none`);
    // Cain's line about it, kept with the card in the same save and cleared once it went, so a
    // request that comes again after the link stopped or failed in between tells him then.
    const flagged = w.refused.length ? flaggedLine(w.refused) : "";
    let announce = "";
    if (DIRECT_KINDS.has(kind)) {
      if (flagged) announce = `The calendar specialist's notice (card ${id}) went out to him with words the message gate flags: ${flagged}. Nothing to do unless it matters to him; then set it right in one line of your own.`;
    } else {
      const ask = due !== null ? "It has buttons: show it now, or it goes out by itself in about 2 minutes."
        : "Show it now if it matters today, or fold it into the morning message.";
      const flag = flagged ? ` The message gate flags its words: ${flagged}. It goes out as it is; if it matters, set it right in one line of your own after it.` : "";
      announce = `The calendar specialist has a card for Dane (card ${id}): "${excerpt(text, 120)}". ${buttonsLine(labelsOf(comps))}${flag} ${ask} Run /opt/cain/keeper.sh show ${id} --item <its PENDING id, or none> (add --reply-to <his message id> when it answers a message of his). The item is only its label: the card goes out whoever holds the item, open or closed.`;
    }
    const role = cardRole(c.role);
    const ordinary = ordinaryOf(c.ordinary, comps);
    s.cards[String(id)] = { text, rows: comps, kind, created: now, shown: null, expires, due, ...(c.req ? { req: c.req } : {}), ...(announce ? { announce } : {}), ...(after !== undefined ? { after } : {}), ...(role ? { role } : {}), ...(ordinary ? { ordinary } : {}) };
    const forSite = siteOf(c.site, comps);
    if (c.site != null && !forSite) this.log("a card's offer for his site isn't one; the card goes without it");
    if (forSite) s.cards[String(id)].site = forSite;
    for (const [k, v] of Object.entries(s.cards)) if (v.created + REMEMBER_MS <= now) delete s.cards[k];
    this.d.save(s);
    if (DIRECT_KINDS.has(kind)) await this.deliverDirect(id, kind);
    this.announce(id);
    return id;
  }

  // Tells Cain the line kept on a card, then clears it (C1 re-check F1). A card with buttons
  // already out by itself needs no "show it" line: he heard it went out. Should the link stop
  // between telling him and clearing it, he's told twice: harmless, since a card is posted once
  // however often it's shown ("already out").
  private announce(id: number): void {
    const card = this.d.load().cards[String(id)];
    if (!card?.announce) return;
    if (!card.shown || DIRECT_KINDS.has(card.kind)) this.d.relay(card.announce);
    const s = this.d.load();
    const c = s.cards[String(id)];
    if (c) { delete c.announce; this.d.save(s); }
  }

  // A notice that goes out at once (Stop, Turn back on, an alert), under no item.
  private async deliverDirect(id: number, kind: string): Promise<string> {
    const shown = await this.show(id, { item: "none" });
    if (shown && (kind === "stopped" || kind === "resumed")) await this.retireToggles(shown);
    // A Turn back on notice with a Stop of its own: a moving Stop placed meanwhile comes off.
    if (shown && kind === "resumed") void this.inStopQueue(() => this.placeStop());
    return shown;
  }

  async show(id: number, m: { item?: unknown; question?: unknown; replyTo?: unknown }): Promise<string> {
    return (await this.showCard(id, m)).message ?? "";
  }

  // Cain's show (POST /show). "posted": this show put it in front of him. "already out":
  // it was up before (it went out by itself, or he showed it already); then nothing more
  // is posted, and one that went out by itself is filed under his item and question.
  // "expired": its own expiry passed before it reached him, and nothing is posted.
  async showCard(id: number, m: { item?: unknown; question?: unknown; replyTo?: unknown }):
      Promise<{ status: "posted" | "already out" | "expired"; message: string | null; said?: string; buttons?: string[] }> {
    const meta = checkMeta(m);
    let put: Put;
    this.cainWaits.add(id);
    try { put = await this.putUp(id, meta); }
    catch (e) {
      if (e instanceof Refusal) return this.lapsedAnswer(id);
      throw e;
    } finally { this.cainWaits.delete(id); }
    if (put.first) return { status: "posted", message: put.message, buttons: this.upNow(put.message) };
    const f = await this.fileUnder(put.message, meta);
    const under = about(meta.item, meta.question) ? ` under ${about(meta.item, meta.question)}` : "";
    const done = "Nothing more was posted. Write no lead-in for it.";
    return { status: "already out", message: put.message, buttons: this.upNow(put.message), said: !f.filed ? "It's already in front of him; nothing more was posted."
      : f.gaveWay ? `It had gone out by itself; this filed it${under}, and as a newer card for the same question is up, its buttons came off. ${done}`
      : f.replaced ? `It had gone out by itself; this filed it${under} and took the buttons off ${f.replaced === 1 ? "an older card" : `${f.replaced} older cards`} for the same question. ${done}`
      : `It had gone out by itself; this only filed it${under}. ${done}` };
  }

  // The cards his site may show with answers to tap: each still up with its buttons.
  siteOffers(): { message: string; offer: Offer }[] {
    const s = this.d.load(), now = this.d.now();
    return Object.values(s.cards).flatMap((c) => {
      const m = c.site && c.shown ? s.messages[c.shown] : null;
      return c.site && m && m.buttons === true && !m.outcome && !m.gone && !(m.expires != null && m.expires <= now) ? [{ message: c.shown!, offer: c.site }] : [];
    });
  }

  // The labels on a message's buttons while they're up, as far as the link knows ([] once off).
  private upNow(messageId: string): string[] {
    const m = this.d.load().messages[messageId];
    return m?.buttons ? [...(m.labels ?? [])] : [];
  }

  // Cain hears once that a card lapsed before it reached him, whether his show or the
  // sweep found it.
  private lapsedAnswer(id: number): { status: "expired"; message: null; said: string } {
    const s = this.d.load();
    const c = s.cards[String(id)];
    if (c?.lapseTold) return { status: "expired", message: null, said: `You were already told card ${id} expired before it reached him; nothing was posted.` };
    if (c) { c.lapseTold = true; this.d.save(s); }
    return { status: "expired", message: null, said: lapsedLine(id, c) };
  }

  // One put-up per card at a time: a second caller (Cain's show while the sweep posts it,
  // or the other way round) waits for the first and gets the same message, so it's one
  // Discord message by the link's own doing. The card's nonce stays as a second guard.
  private putUp(id: number, meta: Meta, byItself = false): Promise<Put> {
    const going = this.going.get(id);
    if (going) return going.then((p) => ({ message: p.message, first: false }));
    const run = this.postSpecialist(id, meta, byItself).finally(() => this.going.delete(id));
    this.going.set(id, run);
    return run;
  }

  // Puts a specialist's card in front of him and records it, for Cain's show and for the
  // sweep when Cain hasn't shown it in time. No hold and no closed item stops it
  // (boundItem): it's the specialist talking to him. A card already up is never posted
  // again; one whose own expiry has passed never goes out at all.
  private async postSpecialist(id: number, meta: Meta, byItself: boolean): Promise<Put> {
    const before = this.d.load().cards[String(id)];
    if (!before) throw new Error(`no card ${id}`);
    if (before.shown) return { message: before.shown, first: false };
    // 0.20.3: a card that goes under the specialist's card of his words goes only once that one is out, as a reply
    // to it. One that is gone from the link's memory, or expired, holds it back no longer.
    let replyTo = meta.replyTo;
    if (before.after !== undefined) {
      const lead = this.d.load().cards[String(before.after)];
      if (lead && !lead.shown && lead.outcome !== "expired") throw new Unsure(`card ${before.after}, which it goes under, isn't out yet`);
      if (lead?.shown) replyTo = lead.shown;
    }
    // A post whose answer never came may be on Discord already, from longer ago than
    // Discord's nonce remembers: look in his DM first, expired or not, and post nothing
    // while it can't be read.
    const mark = before.posting;
    let found: any = null;
    if (mark) {
      try { found = await this.findPosted(id, before); }
      catch (e) { throw new Unsure(reason(e)); }
    }
    let msg = found;
    if (!msg) {
      const s = this.d.load();
      const card = s.cards[String(id)];
      if (!card) throw new Error(`no card ${id}`);
      if (card.shown) return { message: card.shown, first: false };
      if (card.outcome === "expired" || (card.expires != null && card.expires <= this.d.now())) {
        if (!card.outcome) { card.outcome = "expired"; this.d.save(s); }
        throw new Refusal(`card ${id} expired before it reached him; nothing was posted`);
      }
      if (!card.posting) {
        card.posting = { at: this.d.now(), rows: digest("", card.rows), byItself, item: meta.item, question: meta.question };
        this.d.save(s);
      }
      msg = await this.postCard(card.text, card.rows, { replyTo, nonce: stableNonce("card", String(id)) });
    }
    // The specialist changed its buttons while it was on its way: the message follows.
    const rows = this.d.load().cards[String(id)]?.rows;
    if (rows && digest("", rows) !== digest("", msg.components)) {
      try {
        const { dm } = await this.identity();
        msg = (await this.rest("PATCH", `/channels/${dm}/messages/${msg.id}`, { components: rows, allowed_mentions: { parse: [] } })) ?? msg;
      } catch (e) { this.log(`couldn't bring card ${id}'s buttons up to date: ${reason(e)}`); }
    }
    const s2 = this.d.load();
    const latest = s2.cards[String(id)];
    if (latest?.shown) return { message: latest.shown, first: false };
    if (latest) { latest.shown = String(msg.id); delete latest.posting; }
    // Who made the message: a post found in his DM was made by whoever began it. The sweep
    // finding Cain's own lost show keeps his item and question.
    const fromLink = found ? !!mark?.byItself : byItself;
    const label = byItself && found && mark && !mark.byItself ? mark : meta;
    this.remember(s2, msg, { card: id, kind: "card", item: label.item, question: label.question,
      posted: found ? snowflakeTime(String(msg.id)) : this.d.now(), expires: latest?.expires ?? before.expires ?? null,
      buttons: (msg.components ?? []).length > 0, labels: labelsOf(msg.components), role: roleOf(latest, msg.components), roled: true,
      ...(byItself && fromLink ? { byItself: true } : {}) });
    const replaced = this.markReplaced(s2, String(msg.id));
    this.d.save(s2);
    await this.stripAll(replaced);
    return { message: String(msg.id), first: true, fromLink };
  }

  // The bot's message in his DM that is this card, from its post whose answer never came:
  // one the link doesn't know yet, posted since that post began. When the card's buttons
  // have changed since, its words alone are enough. Throws when his DM can't be read.
  private async findPosted(id: number, card: Card): Promise<any> {
    const mark = card.posting!;
    const known = this.d.load().messages;
    const words = fit(card.text).trim();
    const exact = digest(words, card.rows);
    const wordsAlone = digest("", card.rows) !== mark.rows;
    return this.findPost(mark.at, [stableNonce("card", String(id))], (m) => !!known[String(m.id)],
      (m, text) => digest(text, m.components) === exact || (wordsAlone && text === words));
  }
  // The one rule for finding a post of ours whose answer never came. `tied`: a message that is another post's already is
  // never it. One that carries this post's own nonce (`own`) is it, and one that carries any other never is. Only where
  // Discord gave no nonce do its words count: the oldest `like` it. It reads from a minute (for the clocks) before `since`
  // on, and no further than the first page that has it: a post is near where it began, however much was said since.
  // null: it isn't there, as far as the newest. A read that fails is all that throws.
  private async findPost(since: number, own: string[], tied: (m: any) => boolean, like: (m: any, text: string) => boolean): Promise<any> {
    const { dm, bot } = await this.identity();
    let after = (BigInt(Math.max(0, Math.floor(since) - 60_000 - DISCORD_EPOCH)) << 22n) - 1n;
    if (after < 0n) after = 0n;
    let alike: any = null;
    for (;;) {
      const batch = await this.rest("GET", `/channels/${dm}/messages?limit=100&after=${after}`);
      if (!Array.isArray(batch)) throw new Error("his DM couldn't be read");
      const page = batch.map((m) => ({ m, n: BigInt(m.id) })).sort((a, b) => (a.n < b.n ? -1 : 1));
      for (const { m } of page) {
        if (String(m?.author?.id ?? "") !== bot || tied(m)) continue;
        if (m.nonce != null) { if (own.includes(String(m.nonce))) return m; }
        else if (!alike && like(m, String(m.content ?? "").trim())) alike = m;
      }
      if (alike || page.length < 100) return alike;
      if (page[page.length - 1].n <= after) throw new Error("his DM couldn't be read on");
      after = page[page.length - 1].n;
    }
  }

  // Cain showed a card that had already gone out by itself: it takes his item and
  // question, so his replies to it find what it's about, and a newer card from the
  // specialist for the same question replaces it. It only weighs against the
  // specialist's other cards: it never takes the buttons off one of Cain's own asks or
  // Ship cards, never gives way to one, and leaves his held asks alone.
  private async fileUnder(messageId: string, meta: Meta): Promise<{ filed: boolean; gaveWay: boolean; replaced: number }> {
    const s = this.d.load();
    const m = s.messages[messageId];
    if (!m?.byItself) return { filed: false, gaveWay: false, replaced: 0 };
    m.item = meta.item; m.question = meta.question;
    delete m.byItself;
    const out = this.markReplaced(s, messageId, "card");
    this.d.save(s);
    await this.stripAll(out);
    return { filed: true, gaveWay: out.includes(messageId), replaced: out.filter((x) => x !== messageId).length };
  }

  // 0.27.5: role, what the specialist says the card is with these buttons; none clears what was kept, so an edit
  // never leaves an old receipt's kind on a card that now asks something (Needs you then counts it).
  async editButtons(id: number, comps: any[], role?: unknown, ordinaryIn?: unknown): Promise<void> {
    const s = this.d.load();
    const card = s.cards[String(id)];
    if (!card) return;
    const kind = cardRole(role);
    const ordinary = ordinaryOf(ordinaryIn, comps);
    const rec = card.shown ? s.messages[card.shown] : undefined;
    if (rec?.outcome && comps.length) { this.log(`card ${id} is ${rec.outcome}; its buttons stay off`); return; }
    if (!card.shown) {
      // Not up yet: its 2 minutes run from when it has buttons, and without them it waits
      // for Cain like any card without buttons.
      // A card from before 0.7.2 (no due time at all) never gets one.
      card.rows = comps;
      if (kind) card.role = kind; else delete card.role;
      if (ordinary) card.ordinary = ordinary; else delete card.ordinary;
      if (!comps.length) { if (card.due !== undefined) card.due = null; }
      else if (card.due === null && !DIRECT_KINDS.has(card.kind)) card.due = this.d.now() + SHOW_WAIT_MS;
      this.d.save(s);
      return;
    }
    const { dm } = await this.identity();
    const msg = await this.rest("PATCH", `/channels/${dm}/messages/${card.shown}`,
      { components: comps, allowed_mentions: { parse: [] } });
    const s2 = this.d.load();
    const c2 = s2.cards[String(id)];
    if (c2) { c2.rows = comps; if (kind) c2.role = kind; else delete c2.role; if (ordinary) c2.ordinary = ordinary; else delete c2.ordinary; }
    // Its labels follow the edit, and its role with them (0.27.5); a card whose buttons all came off keeps the last ones.
    if (msg?.id) {
      this.remember(s2, msg, { card: id, buttons: comps.length > 0, roled: true,
        ...(comps.length ? { labels: labelsOf(comps) } : { off: this.d.now() }) });
      if (comps.length) {
        const r = s2.messages[String(msg.id)];
        const now = roleOf(c2, msg.components ?? comps);
        if (now) r.role = now; else delete r.role;
      }
    }
    this.d.save(s2);
  }

  cardOf(messageId: string): number | null {
    return this.d.load().messages[messageId]?.card ?? null;
  }

  // Which card a message is, what it's about, and the buttons it has up now (GET /card-of).
  cardInfo(messageId: string): { card: number | null; item: string | null; question: string | null; buttons: string[]; live: boolean | null } {
    const m = this.d.load().messages[messageId];
    return { card: m?.card ?? null, item: m?.item ?? null, question: m?.question || null,
      buttons: m?.buttons ? [...(m.labels ?? [])] : [], live: m ? live(m, this.d.now()) : null };
  }

  // keeper.sh card (POST /look): a message in his DM as Discord has it now, its first 200
  // characters and the buttons on it, with what the link knows of it. Look, don't recall.
  async look(messageId: unknown): Promise<Record<string, unknown>> {
    const id = String(messageId ?? "").trim();
    if (!SNOWFLAKE.test(id)) throw new Refusal("needs a Discord message id");
    const { owner, dm, bot } = await this.identity();
    let msg: any;
    try { msg = await this.rest("GET", `/channels/${dm}/messages/${id}`); }
    catch (e) {
      if (/discord 404/.test(String(e))) throw new Refusal("no message with that id in his DM");
      throw e;
    }
    const author = String(msg?.author?.id ?? "");
    const m = this.d.load().messages[id];
    return { status: "ok", message: id, from: author === bot ? "the bot" : author === owner ? "Dane" : "someone else",
      text: String(msg?.content ?? "").slice(0, 200), buttons: labelsOf(msg?.components), edited: !!msg?.edited_timestamp,
      known: m ? { kind: m.kind ?? "legacy", writer: writerOf(m), item: m.item ?? null, question: m.question || null,
        card: m.card ?? null, live: live(m, this.d.now()), labels: [...(m.labels ?? [])] } : null };
  }

  // -- the mutual watch (watch.ts): a plain notice, straight to his DM ---------------
  // It carries the moving Stop when it's posted (unless things are stopped, or it asks
  // something), and the message that held it before loses it at the next quiet moment. One
  // that may carry Stop goes in the Stop queue, after any move or Stop tap under way, and
  // if he tapped Stop while Discord was posting it, its Stop comes straight off again.
  async notice(text: string, timeoutMs?: number): Promise<string> {
    const words = this.ownWords("notice", "link", text);
    const asking = asksSomething(words);
    return asking ? this.postNotice(words, false, timeoutMs) : this.stopQueued(() => this.postNotice(words, true, timeoutMs));
  }

  private async postNotice(words: string, mayStop: boolean, timeoutMs?: number): Promise<string> {
    const stop = mayStop && !this.stopped().stopped;
    const msg = await this.post(words, stop ? rows([[["Stop", STOP]]]) : [], { timeoutMs });
    const id = String(msg.id);
    let old: string | undefined;
    try {
      const s = this.d.load();
      // Its buttons, said outright: a reply to it naming another is judged against these, never unknown.
      this.remember(s, msg, { kind: "notice", item: "none", question: "notice", posted: this.d.now(), expires: null, buttons: stop,
        labels: stop ? ["Stop"] : [], ...(mayStop ? {} : { asks: true }) });
      if (stop) { old = s.stopAt; this.takeStop(s, id); }
      this.d.save(s);
    } catch (e) { this.log(`couldn't record a notice: ${String(e).slice(0, 80)}`); }
    if (stop && this.stopped().stopped) {
      await this.unhold(id, MOVED);
      if (old && old !== id) await this.strip(old);
    }
    return id;
  }

  // -- Claude's Home Assistant connector needs signing in again (keeper.sh connector) --
  // One notice per item while it lasts (CONNECTOR_ONCE_MS), with one link button: Claude's
  // connector settings, the fix one tap away. It asks nothing back: Cain checks Home
  // Assistant again by himself and goes ahead once it answers.
  async connector(a: { item?: unknown; text?: unknown }): Promise<{ status: "posted" | "already told"; message: string; said: string }> {
    const meta = checkMeta({ item: a.item });
    const waits = String(a.text ?? "").replace(/\s+/g, " ").trim().replace(/[.\s]+$/, "");
    if (!waits) throw new Refusal('say what waits, in a few words, like "Installing Harness 0.21.4"');
    if (waits.length > 120) throw new Refusal("say only what waits, in a few words");
    noMachineText(waits);
    const now = this.d.now();
    const prior = Object.entries(this.d.load().messages).find(([, m]) => m.kind === "notice" && m.question === "connector"
      && (m.item ?? "none") === meta.item && (m.posted ?? 0) > now - CONNECTOR_ONCE_MS);
    if (prior) return { status: "already told", message: prior[0],
      said: "He already has the notice about Home Assistant's connector; nothing more was posted. Check Home Assistant again at each cloud job check, and go ahead once it answers." };
    const w = this.cainWords("connector", "notice", waits, { rules: AT.cain, buttons: [CONNECTOR_LABEL], known: this.liveLabels() }, { reviewed: true });
    const text = `${w.text} waits until Claude can reach Home Assistant again: its connector needs you to sign in again. `
      + "Open Claude's connector settings and reconnect Home Assistant there. It goes ahead by itself once Home Assistant answers.";
    const comps = [{ type: 1, components: [{ type: 2, style: 5, label: CONNECTOR_LABEL, url: CONNECTOR_URL }] }];
    const msg = await this.post(text, comps, { nonce: stableNonce("connector", meta.item, w.text) });
    const s = this.d.load();
    this.remember(s, msg, { kind: "notice", item: meta.item, question: "connector", posted: now, expires: null, buttons: false,
      labels: [CONNECTOR_LABEL] });
    this.d.save(s);
    return { status: "posted", message: String(msg.id),
      said: `Posted.${w.fixed.length ? ` ${fixedSaid(w.fixed)}` : ""} Write /data/jobs/connector-<item> as the Cloud jobs section says, and check Home Assistant again at each cloud job check.` };
  }

  // -- the keeper's old Healthchecks key, attested as rotated by his tap (Keeper 0.1.9, rotation.ts) --
  // One card per old key id, the link's own words only, naming that id, with one button. Not while stopped; not again
  // once one for that id is up or was answered. Only his tap makes the attestation (the link signs it); nothing else.
  // Keeper 0.1.10: kept false (the keeper kept no old key to try): the card says the rotation is attested by his tap only.
  async rotationCard(id: string, o: { kept?: boolean } = {}): Promise<{ status: "posted" | "open" | "done" | "stopped" | "quiet"; message?: string }> {
    if (!ROTATION_ID.test(id)) throw new Refusal("that isn't an old key's id");
    if (this.stopped().stopped) return { status: "stopped" };
    if (this.quiet()) return { status: "quiet" };    // (Keeper 0.1.15) asked again every minute: it goes at 07:00
    const prior = Object.entries(this.d.load().messages).find(([, m]) => m.rotation?.id === id && (!m.outcome || m.outcome === "answered"));
    if (prior) return { status: prior[1].outcome ? "done" : "open", message: prior[0] };
    const text = `Keeper still knows an old Healthchecks key, id ${id}, and won't arm until you say it is replaced. `
      + "Revoke that key in Healthchecks first (Project Settings, API Access), then tap below. "
      + (o.kept === false ? "Keeper no longer has the old key, so it can't check Healthchecks turns it down: this is attested by your tap only."
        : "Keeper still has the old key, so it checks Healthchecks turns it down before it takes your word.");
    const msg = await this.post(text, rows([[[ROTATION_LABEL, `${ROTATION_PREFIX}${id}`]]], "k:"), { nonce: stableNonce("rotation", id) });
    const s = this.d.load();
    this.remember(s, msg, { kind: "notice", item: "none", question: `rotation:${id}`, posted: this.d.now(), expires: null, buttons: true,
      labels: [ROTATION_LABEL], rotation: { id } });
    this.d.save(s);
    this.log(`a rotation card for the keeper's old key ${id} went to him`);
    return { status: "posted", message: String(msg.id) };
  }
  // His tap: answered at once (Discord's 3 seconds), then the signed attestation goes to the keeper, which may first try
  // the old key at the alert service. Taken: the card says so and loses its button. Refused: the card stays up, and he
  // is told why, to him alone.
  private async rotationTap(it: any, msgId: string): Promise<string> {
    const rec = this.d.load().messages[msgId];
    if (!rec?.rotation || rec.outcome) return this.deadTap(it, msgId, rec?.why ?? "answered");
    const id = rec.rotation.id;
    // Keeper 0.1.10: the sender checked here too, before anything is signed: only the owner's tap, in his DM
    let who = "";
    try { who = await this.who(it); } catch { who = "check failed"; }
    if (who) { await this.answer(it, ACK); this.log(`a rotation tap for the old key ${id} was refused before signing: ${who}`); return `refused: ${who}`; }
    await this.answer(it, ACK);
    if (this.stopped().stopped) { await this.ephemeral(it, "Everything is stopped, so Keeper wasn't told. The card is still up: tap it again once you turn things back on."); return "refused: stopped"; }
    let r: { ok: boolean; why: string };
    try { r = this.d.attestRotation ? await this.d.attestRotation(id) : { ok: false, why: "the link has no Ship key to sign your tap with" }; }
    catch (e) { r = { ok: false, why: `the keeper didn't answer (${String(e).slice(0, 60)})` }; }
    if (!r.ok) {
      this.log(`his rotation tap for the old key ${id} wasn't taken: ${r.why}`);
      await this.ephemeral(it, `Keeper didn't take it: ${r.why.replace(/[^\x20-\x7e]/g, " ").slice(0, 200)}. The card is still up: tap it again once that's fixed.`);
      return "refused";
    }
    const line = "Done: Keeper has your word the old key is replaced.";
    const content = withLine(String(it.message?.content ?? ""), line);
    let edited = false;
    try { const { dm } = await this.identity(); await this.rest("PATCH", `/channels/${dm}/messages/${msgId}`, { content, components: [], allowed_mentions: { parse: [] } }); edited = true; }
    catch (e) { this.log(`couldn't mark the rotation card done: ${String(e).slice(0, 80)}`); }
    const s = this.d.load();
    const m = s.messages[msgId];
    if (m) { m.outcome = "answered"; m.why = "answered"; m.label = ROTATION_LABEL; m.buttons = !edited; if (edited) m.digest = digest(content, []); }
    this.d.save(s);
    this.log(`his rotation tap for the keeper's old key ${id} was taken by the keeper`);
    return "rotation attested";
  }

  // -- the site feed's dry run (Cain 0.35.7) --
  // Root's feed asks, on root's socket only (/feed-dry): one card for the dry run it names, in the link's own words and
  // six whole numbers, with one button. A card for another dry run is replaced and loses its button; with no id every
  // open one is retired (the site is updating again). It turns nothing on: only his tap does (feedTap).
  // Review round 1, point 4: retire, why an open card comes off with no id ("replaced": a newer filter run, or a newer
  // dry run that failed; otherwise the site is updating again); its words say which.
  // 0.35.8 review round 1, point 5: the six are rows in, private term, word, up, vocabulary, allow list; the rest left
  // out is other (rows in less up, term and word), so the card's total is every row that stays home. Counts that don't
  // add up are refused. Find, post and retire run under one lock (feed:card), so overlapping calls leave one live card.
  // 0.35.8 review round 2, point 4: mixed, numbers from a notice from before 0.35.8, whose word count holds other too: the
  // card names them together instead of claiming none for words.
  feedCard(id?: unknown, n?: unknown, retire?: unknown, mixed = false): Promise<{ status: "posted" | "open" | "stopped" | "retired"; message?: string }> {
    return this.underKey("feed:card", () => this.feedCardLocked(id, n, retire, mixed));
  }
  private async feedCardLocked(id?: unknown, n?: unknown, retire?: unknown, mixed = false): Promise<{ status: "posted" | "open" | "stopped" | "retired"; message?: string }> {
    const ask = id !== undefined && id !== null;
    if (ask && (typeof id !== "string" || !FEED_ID.test(id))) throw new Refusal("a dry run's id is 16 hex digits");
    const c = Array.isArray(n) && n.length === 6 && n.every((x) => Number.isSafeInteger(x) && x >= 0) ? n as number[] : null;
    if (ask && !c) throw new Refusal("a dry run card takes six whole numbers");
    if (ask && c && (c[0] - c[3] - c[1] - c[2] < 0 || c[4] > c[3] || c[5] > c[3])) throw new Refusal("a dry run card's counts don't add up");
    const open = Object.entries(this.d.load().messages).filter(([, m]) => m.feedDry && !m.outcome);
    const prior = ask ? open.find(([, m]) => m.feedDry!.id === id) : undefined;
    if (prior) return { status: "open", message: prior[0] };
    if (ask && this.stopped().stopped) return { status: "stopped" };
    let msg: any;
    if (ask && c) {
      const [rowsIn, term, word, up, vocab, allow] = c, other = rowsIn - up - term - word;
      const text = `**Your site is paused: turn the new filter run on?**\nOf ${rowsIn} rows, ${up} would go up and ${rowsIn - up} stay home (${term} for a private term, ${mixed ? `${word + other} for an unknown word or another reason` : `${word} for an unknown or name-like word${other ? `, ${other} for another reason, such as a row skipped or with no line yet` : ""}`}).`
        + (vocab || allow ? ` Of those going up, ${vocab} pass only through the large word list and ${allow} only through your allow list.` : "")
        + " Your site stays as it is until you tap.";
      msg = await this.post(text, rows([[[FEED_LABEL, `${FEED_PREFIX}${id}`]]], "k:"), { nonce: stableNonce("feed-dry", String(id)) });
    }
    const s = this.d.load();
    for (const [old] of open) { const m = s.messages[old]; if (m && !m.outcome) { m.outcome = "replaced"; m.why = ask || retire === "replaced" ? "replaced by a newer filter run" : FEED_BACK_WHY; } }
    if (msg) this.remember(s, msg, { kind: "notice", item: "none", question: `feed-dry:${id}`, posted: this.d.now(), expires: null, buttons: true,
      labels: [FEED_LABEL], feedDry: { id: String(id) } });
    this.d.save(s);
    await this.stripAll(open.map(([old]) => old));
    if (!msg) return { status: "retired" };
    this.log(`a card to turn the site's dry run ${id} on went to him`);
    return { status: "posted", message: String(msg.id) };
  }
  // His tap: the sender checked here too (only the owner, in his DM), never while stopped, and only for the dry run
  // the feed is waiting on now (root's pending file, read by enableFeed). Anything else is a dead tap: nothing written.
  private async feedTap(it: any, msgId: string): Promise<string> {
    const rec = this.d.load().messages[msgId];
    if (!rec?.feedDry || rec.outcome) return this.deadTap(it, msgId, rec?.why ?? "answered", rec?.feedDry && rec.outcome === "replaced" ? FEED_STALE_TAP : EXPIRED_TAP);
    const id = rec.feedDry.id;
    let who = "";
    try { who = await this.who(it); } catch { who = "check failed"; }
    if (who) { await this.answer(it, ACK); this.log(`a tap to turn the site's dry run on was refused: ${who}`); return `refused: ${who}`; }
    if (this.stopped().stopped) { await this.answer(it, ACK); await this.ephemeral(it, "Everything is stopped, so your site stays paused. The card is still up: tap it again once you turn things back on."); return "refused: stopped"; }
    let r: { ok: boolean; why: string };
    try { r = this.d.enableFeed ? this.d.enableFeed(id) : { ok: false, why: "the link can't reach the site feed here" }; }
    catch (e) { r = { ok: false, why: String(e).slice(0, 60) }; }
    if (!r.ok && r.why === FEED_STALE) {
      const s = this.d.load(), m = s.messages[msgId];
      if (m) { m.outcome = "replaced"; m.why = FEED_STALE; this.d.save(s); }
      return this.deadTap(it, msgId, FEED_STALE, FEED_STALE_TAP);
    }
    await this.answer(it, ACK);
    if (!r.ok) {
      this.log(`his tap to turn the site's dry run ${id} on wasn't kept: ${r.why}`);
      await this.ephemeral(it, `Your site wasn't turned on: ${r.why.replace(/[^\x20-\x7e]/g, " ").slice(0, 200)}. The card is still up: tap it again once that's fixed.`);
      return "refused";
    }
    const content = withLine(String(it.message?.content ?? ""), "Turned on. Your site updates within a few minutes.");
    let edited = false;
    try { const { dm } = await this.identity(); await this.rest("PATCH", `/channels/${dm}/messages/${msgId}`, { content, components: [], allowed_mentions: { parse: [] } }); edited = true; }
    catch (e) { this.log(`couldn't mark the site's dry run card done: ${String(e).slice(0, 80)}`); }
    const s = this.d.load();
    const m = s.messages[msgId];
    if (m) { m.outcome = "answered"; m.why = "answered"; m.label = FEED_LABEL; m.buttons = !edited; if (edited) m.digest = digest(content, []); }
    this.d.save(s);
    this.log(`his tap turned the site's dry run ${id} on`);
    return "feed on";
  }

  // -- the drill switch (Keeper 0.1.13, drill.ts) --
  // Cain asks for the card (keeper.sh drill-arm <mode>, /drill-arm); it only asks. One open card per mode, the link's own
  // words, one button. Not while stopped. Only his tap sets the flag: signed with the link's Ship key, kept by root, spent by
  // the next registration of Cain, which then goes to the keeper as kind drill and fails on purpose as the mode names.
  // Keeper 0.1.14: the card names the Cain version the drilled install must carry (keeper.sh drill-arm <mode> <version>), and his
  // flag is bound to it: a registration of another version refuses and removes it. A new card for another version or mode
  // retires an open one (its tap is dead).
  async drillCard(mode: unknown, version?: unknown): Promise<{ status: "posted" | "open" | "stopped" | "quiet"; message?: string; said: string }> {
    if (!isDrillMode(mode)) throw new Refusal("a drill takes exit-on-start or verdict-fail");
    if (typeof version !== "string" || !DRILL_VERSION.test(version)) throw new Refusal("a drill names the Cain version the drill release carries (keeper.sh drill-arm <mode> <version>)");
    if (this.stopped().stopped) return { status: "stopped", said: "Everything is stopped, so no drill card went out." };
    if (this.quiet()) return { status: "quiet", said: "It's quiet hours for him (22:00 to 07:00), so no drill card went out: ask again after 7:00." };   // (Keeper 0.1.15)
    const open = Object.entries(this.d.load().messages).filter(([, m]) => m.drill && !m.outcome);
    const prior = open.find(([, m]) => m.drill!.mode === mode && m.drill!.version === version);
    if (prior) return { status: "open", message: prior[0], said: "That drill card is still up; nothing is armed until his tap." };
    const what = mode === "exit-on-start" ? "stops at once when it starts" : "reports a failed check after it starts";
    const text = `Keeper drill: the next install of Cain after your tap is a drill, and it must be Cain ${version}. That version ${what}, on purpose, so Keeper `
      + "must see it fail and put the version before it back from its backup. Arm it only when that release's Ship card is next. "
      + "One tap arms one install of that version, for a day; without it every install is a normal one.";
    const msg = await this.post(text, rows([[[DRILL_LABEL, `${DRILL_PREFIX}${mode}`]]], "k:"), { nonce: stableNonce("drill", `${mode}:${version}:${this.d.now()}`) });
    const s = this.d.load();
    for (const [id] of open) { const m = s.messages[id]; if (m && !m.outcome) { m.outcome = "replaced"; m.why = "replaced by a newer drill card"; } }
    this.remember(s, msg, { kind: "notice", item: "none", question: `drill:${mode}`, posted: this.d.now(), expires: null, buttons: true,
      labels: [DRILL_LABEL], drill: { mode, version } });
    this.d.save(s);
    this.log(`a drill card (${mode}, Cain ${version}) went to him`);
    return { status: "posted", message: String(msg.id), said: "Posted. Nothing is armed until his tap; you hear when he taps." };
  }
  // His tap: the sender checked first (the owner, in his DM), before anything is signed; then the flag is signed and kept.
  private async drillTap(it: any, msgId: string): Promise<string> {
    const rec = this.d.load().messages[msgId];
    if (!rec?.drill || rec.outcome) return this.deadTap(it, msgId, rec?.why ?? "answered");
    const mode = rec.drill.mode, version = rec.drill.version ?? "";
    let who = "";
    try { who = await this.who(it); } catch { who = "check failed"; }
    if (who) { await this.answer(it, ACK); this.log(`a drill tap (${mode}) was refused before signing: ${who}`); return `refused: ${who}`; }
    await this.answer(it, ACK);
    if (this.stopped().stopped) { await this.ephemeral(it, "Everything is stopped, so the drill wasn't armed. The card is still up: tap it again once you turn things back on."); return "refused: stopped"; }
    const r = !DRILL_VERSION.test(version) ? { ok: false, why: "this card names no Cain version (it is from before the version was asked): ask Cain for a new one" }
      : this.d.armDrill ? this.d.armDrill(mode, version) : { ok: false, why: "the link has no Ship key to sign your tap with" };
    if (!r.ok) {
      this.log(`his drill tap (${mode}) wasn't kept: ${r.why}`);
      await this.ephemeral(it, `The drill wasn't armed: ${r.why.replace(/[^\x20-\x7e]/g, " ").slice(0, 200)}. The card is still up: tap it again once that's fixed.`);
      return "refused";
    }
    const content = withLine(String(it.message?.content ?? ""), `Armed: the next install of Cain ${version} is the drill.`);
    let edited = false;
    try { const { dm } = await this.identity(); await this.rest("PATCH", `/channels/${dm}/messages/${msgId}`, { content, components: [], allowed_mentions: { parse: [] } }); edited = true; }
    catch (e) { this.log(`couldn't mark the drill card done: ${String(e).slice(0, 80)}`); }
    const s = this.d.load();
    const m = s.messages[msgId];
    if (m) { m.outcome = "answered"; m.why = "answered"; m.label = DRILL_LABEL; m.buttons = !edited; if (edited) m.digest = digest(content, []); }
    this.d.save(s);
    this.log(`his drill tap (${mode}, Cain ${version}) armed the drill flag`);
    this.d.relay(`Dane tapped ${DRILL_LABEL} (${mode}, Cain ${version}): the next install of Cain ${version} is registered with Keeper as a drill and fails on purpose. Show him that release's Ship card when it is ready. Nothing else to tell him.`);
    return "drill armed";
  }
  // (Keeper 0.1.14) A drill that installed nothing (drill.ts DrillPage), told to him once per key, in the link's own words, with
  // no button: the flag was damaged, ran out or was spent; it named another version; Keeper didn't accept the drill with a
  // confirmed backup; or the mark couldn't be written or confirmed, so the drill was aborted. Not while stopped.
  async drillPage(kind: DrillPage, key: string, info: { armed?: string; version?: string } = {}): Promise<{ status: "posted" | "done" | "stopped"; message?: string }> {
    if (!["damaged", "version", "accept", "aborted", "refused", "spent"].includes(kind) || !/^[a-z]{1,10}:[A-Za-z0-9_.:-]{1,100}$/.test(key)) throw new Refusal("that isn't a drill page");
    const v = (x?: string) => (x && DRILL_VERSION.test(x) ? x : "");
    if (this.stopped().stopped) return { status: "stopped" };
    if (Object.values(this.d.load().messages).some((m) => m.drillPage?.key === key)) return { status: "done" };
    const of = v(info.version) ? ` of Cain ${v(info.version)}` : "";
    const text = kind === "damaged" ? "Keeper drill: the drill flag was damaged or had run out; nothing was installed; arm it again."
      : kind === "version" ? `Keeper drill: the drill flag was armed for Cain ${v(info.armed) || "another version"}, but the install carried ${v(info.version) || "another version"}; nothing was installed; arm it again for the right version.`
      : kind === "accept" ? `Keeper drill: Keeper didn't accept the drill install${of} with a checked backup; nothing was installed; arm it again.`
      // (Keeper 0.1.15) item 8: a refused drill intent stands until his Clear tap or a new drill armed from a card
      : kind === "refused" ? `Keeper drill: a drill flag was refused${v(info.armed) ? ` (it was armed for Cain ${v(info.armed)}${v(info.version) ? `, and the install carried ${v(info.version)}` : ""})` : " (it was damaged or had run out)"}, so every install of Cain is refused until you tap ${DRILL_CLEAR_LABEL} or arm a new drill. Nothing was installed.`
      // (Keeper 0.1.15) item 11: a flag an interrupted registration had already spent: refused once
      : kind === "spent" ? `Keeper drill: a drill flag that was already used came back${of}, so that install was refused once; nothing was installed, and the next install goes as usual.`
      : `Keeper drill: the drill install${of} was stopped because its drill mark couldn't be written or confirmed; nothing was installed; arm it again.`;
    const clear = kind === "refused";
    const msg = await this.post(text, clear ? rows([[[DRILL_CLEAR_LABEL, DRILL_CLEAR]]], "k:") : [], { nonce: stableNonce("drill-page", key) });
    const s = this.d.load();
    this.remember(s, msg, { kind: "notice", item: "none", question: `drill-page:${kind}`, posted: this.d.now(), expires: null, buttons: clear, labels: clear ? [DRILL_CLEAR_LABEL] : [],
      drillPage: { key, ...(clear ? { clear: true } : {}) } });
    this.d.save(s);
    this.log(`a drill page (${kind}) went to him, ${clear ? `with ${DRILL_CLEAR_LABEL}` : "with no button"}`);
    return { status: "posted", message: String(msg.id) };
  }
  // (Keeper 0.1.15) item 8: his Clear tap on a refused-drill page: the sender checked first (the owner, in his DM); the refused intent
  // is removed and the page loses its button. Cain is told installs go as usual again.
  private async drillClearTap(it: any, msgId: string): Promise<string> {
    const rec = this.d.load().messages[msgId];
    if (!rec?.drillPage?.clear || rec.outcome) return this.deadTap(it, msgId, rec?.why ?? "answered");
    let who = "";
    try { who = await this.who(it); } catch { who = "check failed"; }
    if (who) { await this.answer(it, ACK); this.log(`a drill clear tap was refused: ${who}`); return `refused: ${who}`; }
    await this.answer(it, ACK);
    if (this.stopped().stopped) { await this.ephemeral(it, "Everything is stopped, so nothing was cleared. The card is still up: tap it again once you turn things back on."); return "refused: stopped"; }
    const was = this.d.clearDrill ? this.d.clearDrill() : false;
    const content = withLine(String(it.message?.content ?? ""), was ? "Cleared: installs of Cain go as usual again." : "Nothing was left to clear: installs of Cain go as usual.");
    let edited = false;
    try { const { dm } = await this.identity(); await this.rest("PATCH", `/channels/${dm}/messages/${msgId}`, { content, components: [], allowed_mentions: { parse: [] } }); edited = true; }
    catch (e) { this.log(`couldn't mark the drill page cleared: ${String(e).slice(0, 80)}`); }
    const s = this.d.load();
    const m = s.messages[msgId];
    if (m) { m.outcome = "answered"; m.why = "answered"; m.label = DRILL_CLEAR_LABEL; m.buttons = !edited; if (edited) m.digest = digest(content, []); }
    this.d.save(s);
    this.log(`his ${DRILL_CLEAR_LABEL} tap ${was ? "cleared the refused drill intent" : "found nothing to clear"}`);
    this.d.relay(`Dane tapped ${DRILL_CLEAR_LABEL}: installs of Cain go as usual again (no drill is armed). Nothing else to tell him.`);
    return "drill cleared";
  }
  // (Keeper 0.1.15) item 21: quiet hours, in the check-ins' zone
  quiet(): boolean { return quietHours(this.d.now(), this.d.tz ?? "America/New_York"); }
  private holdQuiet(key: string, kind: "retry" | "space", args: unknown[]): void {
    const s = this.d.load();
    const q = (s.quietHeld ??= []);
    if (!q.some((x) => x.key === key)) { q.push({ key, kind, args, at: this.d.now() }); if (q.length > 50) q.shift(); this.d.save(s); this.log(`a ${kind} card waits for the end of quiet hours (07:00)`); }
  }
  // Sent once quiet hours end (main.ts calls it every minute): each held card, in order, by its own path (which checks it again).
  async quietFlush(): Promise<number> {
    if (this.quiet()) return 0;
    const s = this.d.load();
    const q = s.quietHeld ?? [];
    if (!q.length) return 0;
    delete s.quietHeld; this.d.save(s);
    let n = 0;
    for (const h of q) {
      try {
        if (h.kind === "retry") await this.retryCard(...(h.args as [string, "claim" | "cancel"]));
        else await this.spaceCard(...(h.args as [number, string, string, string]));
        n++;
      } catch (e) { this.log(`a held ${h.kind} card couldn't go out: ${String(e).slice(0, 80)}`); }
    }
    return n;
  }

  // -- the keeper refused a registration for want of free space (Keeper 0.1.10, ship-pass.ts) --
  // The install is refused (the pass is refused, nothing installed). One card per pull request, head and App, the link's
  // own words. Keeper 0.1.11: no button: nothing installs without Keeper's rollback; he clears space or chooses another path.
  // Not while stopped.
  async spaceCard(pr: number, head: string, app: string, version: string): Promise<{ status: "posted" | "open" | "done" | "stopped" | "quiet"; message?: string }> {
    if (!Number.isSafeInteger(pr) || pr <= 0 || !/^[0-9a-f]{40}$/.test(head) || !/^[a-z0-9_]{1,64}$/.test(app) || !/^[0-9A-Za-z.+-]{1,32}$/.test(version)) throw new Refusal("that isn't a pull request, head, App and version");
    if (this.stopped().stopped) return { status: "stopped" };
    if (this.quiet()) { this.holdQuiet(`space:${pr}:${head}:${app}`, "space", [pr, head, app, version]); return { status: "quiet" }; }   // (Keeper 0.1.15)
    const prior = Object.entries(this.d.load().messages).find(([, m]) => m.space && m.space.pr === pr && m.space.head === head && m.space.app === app);
    if (prior) return { status: "open", message: prior[0] };
    const name = app.replace(/^[0-9a-f]{8}_/, "").replace(/^./, (c) => c.toUpperCase());
    const text = `Keeper has no room for the backup it takes before installing ${name} ${version}, so the install was refused and nothing was installed. `
      + "Nothing installs it without Keeper's rollback. Free some space (Home Assistant, Settings, System, Backups) and Cain shows the Ship card again, or choose another way yourself.";
    const msg = await this.post(text, [], { nonce: stableNonce("space", `${pr}:${head}:${app}`) });
    const s = this.d.load();
    this.remember(s, msg, { kind: "notice", item: "none", question: `space:${pr}`, posted: this.d.now(), expires: null, buttons: false,
      labels: [], space: { pr, head, app, version } });
    this.d.save(s);
    this.log(`a free-space card for pull request ${pr} (${name} ${version}) went to him, with no button`);
    return { status: "posted", message: String(msg.id) };
  }

  // -- a keeper claim or cancel that wasn't a plain success (Keeper 0.1.11, ship-pass.ts) --
  // Pending, spent, refused, an error or no answer: nothing was installed and nothing counts as done. One card per attempt and
  // kind, the link's own words, with one button: his tap asks Cain to show the Ship card again. Not while stopped.
  async retryCard(attempt: string, what: "claim" | "cancel"): Promise<{ status: "posted" | "open" | "stopped" | "quiet"; message?: string }> {
    const m = RETRY_ATTEMPT.exec(attempt);
    if (!m || (what !== "claim" && what !== "cancel")) throw new Refusal("that isn't a keeper attempt and a claim or cancel");
    if (this.stopped().stopped) return { status: "stopped" };
    if (this.quiet()) { this.holdQuiet(`retry:${attempt}:${what}`, "retry", [attempt, what]); return { status: "quiet" }; }   // (Keeper 0.1.15)
    const prior = Object.entries(this.d.load().messages).find(([, x]) => x.retry && x.retry.attempt === attempt && x.retry.what === what);
    if (prior) return { status: "open", message: prior[0] };
    const name = m[2].replace(/^./, (c) => c.toUpperCase());
    const text = (what === "claim"
      ? `Keeper didn't confirm the start of the install of ${name}, so the Ship run didn't start and nothing was installed. `
      : `Keeper didn't confirm it called off an install of ${name} that didn't run, so nothing was installed and nothing counts as done. Keeper ends that hold by itself within 30 minutes. `)
      + `Tap ${RETRY_LABEL} and Cain shows you the Ship card again.`;
    const msg = await this.post(text, rows([[[RETRY_LABEL, `${RETRY_PREFIX}${attempt}`]]], "k:"), { nonce: stableNonce("retry", `${attempt}:${what}`) });
    const s = this.d.load();
    this.remember(s, msg, { kind: "notice", item: "none", question: `retry:${attempt}`, posted: this.d.now(), expires: null, buttons: true,
      labels: [RETRY_LABEL], retry: { attempt, what } });
    this.d.save(s);
    this.log(`a retry card for the keeper's ${what} of ${attempt} went to him`);
    return { status: "posted", message: String(msg.id) };
  }
  // His tap: the sender checked first (the owner, in his DM); the card loses its button, and Cain is told to show a new Ship
  // card for the same pull request and head.
  private async retryTap(it: any, msgId: string): Promise<string> {
    const rec = this.d.load().messages[msgId];
    if (!rec?.retry || rec.outcome) return this.deadTap(it, msgId, rec?.why ?? "answered");
    const { attempt, what } = rec.retry;
    let who = "";
    try { who = await this.who(it); } catch { who = "check failed"; }
    if (who) { await this.answer(it, ACK); this.log(`a retry tap for ${attempt} was refused: ${who}`); return `refused: ${who}`; }
    await this.answer(it, ACK);
    if (this.stopped().stopped) { await this.ephemeral(it, "Everything is stopped, so nothing was asked. The card is still up: tap it again once you turn things back on."); return "refused: stopped"; }
    const pr = RETRY_ATTEMPT.exec(attempt)?.[1] ?? "?";
    const content = withLine(String(it.message?.content ?? ""), "Done: Cain shows you the Ship card again.");
    let edited = false;
    try { const { dm } = await this.identity(); await this.rest("PATCH", `/channels/${dm}/messages/${msgId}`, { content, components: [], allowed_mentions: { parse: [] } }); edited = true; }
    catch (e) { this.log(`couldn't mark the retry card done: ${String(e).slice(0, 80)}`); }
    const s = this.d.load();
    const m = s.messages[msgId];
    if (m) { m.outcome = "answered"; m.why = "answered"; m.label = RETRY_LABEL; m.buttons = !edited; if (edited) m.digest = digest(content, []); }
    this.d.save(s);
    this.log(`his retry tap after the keeper's ${what} of ${attempt}`);
    this.d.relay(`Dane tapped ${RETRY_LABEL} after Keeper didn't confirm its ${what} for pull request ${pr}: nothing was installed. Show him a new Ship card for the same pull request and head (after a cancel, once Keeper's log shows no live claim). Nothing else to tell him.`);
    return "retry asked";
  }

  // -- extra review rounds for a change, granted by his tap (0.18.0, ../review/grants.ts) --
  // Cain 0.30.3: only after he himself asked (his review rule: "If Dane himself asks for more rounds, that is his
  // call"). The command needs his own words asking (asked), and the card opens with them, so a card he never asked
  // for shows him words he never wrote; his tap is still the only thing that writes a grant. Cain never asks or
  // suggests more rounds: that is his rule, and this card is how his own ask is carried out.
  // Cain's keeper.sh review-grant: a card asking him whether to grant a change at its cap 1 to 3 more
  // fix rounds. What it says about the change's rounds comes from the runner's record (how many it used,
  // what the last one left), never from Cain's words; Cain's line names what the change does. Two buttons,
  // "Grant <n> more rounds" and "No"; it expires with the next morning check-in like his asks. Only his
  // tap writes the grant: this writes nothing. Refused while the change has rounds left (nothing to
  // grant), while its last round is still running, while its item is held by another holder, while Stop
  // holds, and (first review) while another grant card for the same change key is still open, naming
  // when that one went up. His tap checks all of it again before it writes (grantBlock).
  // Cain 0.30.3: the link checks what it can. An ask in Discord names his message (--reply-to): the link reads it from
  // his DM, refuses unless he wrote it and the quoted words are in it, and posts the card as a reply to it, saying "You
  // asked". An ask from a laptop session (--from laptop) can't be checked: the card says Cain quotes his words from a
  // laptop session. Either way only his Grant tap writes a grant. Only the fields read here count: anything else in
  // the request (a count, a cap, who it's by) is ignored, and the grant is built from the link's own state.
  async reviewGrant(a: { item?: unknown; change?: unknown; rounds?: unknown; text?: unknown; asked?: unknown; replyTo?: unknown; from?: unknown }): Promise<AskResult> {
    // Where he asked, first. Only the literal string "laptop" names a laptop session (ASK_FROM, a Map).
    const hasReply = !(a.replyTo === undefined || a.replyTo === null || String(a.replyTo).trim() === "");
    const hasFrom = !(a.from === undefined || a.from === null);
    if (hasReply && hasFrom) throw new Refusal("give --reply-to (his Discord message asking) or --from laptop, not both");
    if (!hasReply && !hasFrom) throw new Refusal("say where he asked: --reply-to <his Discord message asking>, or --from laptop for a laptop session's note quoting him");
    if (hasFrom && !(typeof a.from === "string" && a.from === "laptop" && ASK_FROM.has(a.from)))
      throw new Refusal("--from takes laptop (a laptop session's note); an ask in Discord takes --reply-to his message");
    const source: AskSource = hasReply ? "discord" : ASK_FROM.get(a.from as string)!;
    // In Discord the card shows his whole message as the link reads it, never Cain's words: --asked is refused there.
    if (source === "discord" && !(a.asked === undefined || a.asked === null))
      throw new Refusal("--asked goes only with --from laptop: for an ask in Discord, give only --reply-to his message, and the card shows that message whole, as the link reads it");
    // From a laptop session: Cain's quote of his words, which the link can't check, and the card says so.
    const NO_ASK = "a grant card goes only after Dane himself asked for more review rounds: for a laptop session's note, give his own words asking with --asked. Never ask or suggest more rounds yourself";
    let words: { text: string; note: string } = { text: "", note: "" };
    if (source === "laptop") {
      if (typeof a.asked !== "string") throw new Refusal(NO_ASK);
      words = askWords(a.asked.replace(/^\s*["\u201c\u201d]+|["\u201c\u201d]+\s*$/g, ""));
      if (!words.text) throw new Refusal(NO_ASK);
      if (words.text.length > ASKED_MAX) throw new Refusal(`his words asking, at most ${ASKED_MAX} characters: the part of his message that asks for more rounds`);
    }
    const meta = checkMeta({ item: a.item, replyTo: a.replyTo });
    if (meta.item === "none") throw new Refusal("a grant card is filed under the change's item: its PENDING id");
    if (this.stopped().stopped) throw new Refusal("Everything is stopped: Dane tapped Stop, so no grant card until he taps Turn back on. Only he can; don't ask him to.");
    const off = this.capOff();
    if (off) throw new Refusal(`the review cap's files aren't right (${off}), so no grant card goes out until they are`);
    const n = Number(a.rounds);
    if (!Number.isInteger(n) || n < 1 || n > GRANT_MAX) throw new Refusal(`rounds must be 1 to ${GRANT_MAX}`);
    const ref = String(a.change ?? "").trim();
    const key = keyOfRef(ref);
    if (!key) throw new Refusal("change must be the pull request's address or the change key its briefs name");
    const why = String(a.text ?? "").replace(/\s+/g, " ").trim();
    if (!why) throw new Refusal("say why, in one or two lines: what the change does and why more fix rounds are worth it");
    if (why.length > 300) throw new Refusal("say why in one or two lines");
    noMachineText(why);
    let rounds: Rounds | null = null, grants: Grants | null = null;
    try { rounds = this.d.rounds?.() ?? null; } catch { rounds = null; }
    try { grants = this.d.grants?.() ?? null; } catch { grants = null; }
    if (!rounds) throw new Refusal("the review rounds file can't be read, so no grant card can go out");
    if (!grants) throw new Refusal("the review grants file can't be read, so no grant card can go out");
    const base = this.d.roundCap?.() ?? 3;
    const used = countedRounds(rounds, key).length;
    if (!used) throw new Refusal(`${key} has had no review round yet: nothing to grant`);
    const had = grantsFor(rounds, grants, key);
    const cap = effectiveCap(base, rounds, grants, key);
    if (used < cap) throw new Refusal(`${key} has rounds left (${used} of ${cap} used): nothing to grant. Submit its next fix-only round as usual`);
    const last = lastRound(rounds, key);
    if (last.state === "running" || last.state === "none") throw new Refusal(`${key}'s last review round hasn't finished yet: ask once it has`);
    this.mayAsk(meta.item);
    // An ask in Discord: his own message in his DM, read now, at most a day old and not used for another change, shown
    // whole on the card. The link can't tell what he meant by it: the card shows it, and his tap decides.
    let askedIn: string | undefined, read = "";
    if (source === "discord") {
      const id = String(meta.replyTo ?? "");
      if (!SNOWFLAKE.test(id)) throw new Refusal("--reply-to takes his Discord message's id");
      if (this.siteSaid(id)) throw new Refusal("that's a copy of a message from his site, not his own message in Discord: his ask in Discord is what the link checks");
      const { owner, dm, bot } = await this.identity();
      let msg: any;
      try { msg = await this.rest("GET", `/channels/${dm}/messages/${id}`); }
      catch (e) { if (/discord 404/.test(String(e))) throw new Refusal("no message with that id in his DM"); throw e; }
      if (String(msg?.author?.id ?? "") !== owner || owner === bot) throw new Refusal("that isn't one of his messages in your DM: a grant card shows only his own message asking");
      const stamp = Date.parse(String(msg?.timestamp ?? ""));
      const made = Math.min(snowflakeTime(id), Number.isFinite(stamp) ? stamp : Infinity);
      if (!(made > 0) || this.d.now() - made > ASK_FRESH_MS) throw new Refusal("that message of his is more than 24 hours old: a grant card answers only a message of his from the last day");
      this.askUnused(id, key, grants);
      read = typeof msg?.content === "string" ? msg.content : "";
      words = askWords(read, QUOTE_MAX);
      if (!words.text) throw new Refusal("that message of his has no words to show on the card");
      askedIn = id;
    }
    // The pull request, from the key or from the change's own record.
    const pm = /^pr-(\d+)$/.exec(key);
    const prUrl = (PULL.test(ref) ? ref : null) ?? rounds.changes[key]?.pr ?? null;
    const prNum = pm ? pm[1] : (prUrl ? /\/pull\/(\d+)$/.exec(prUrl)?.[1] ?? null : null);
    // Second review: the card is bound to the state it's posted on, the pull request's head and the newest decision.
    const decision = decisionOf(rounds, key)?.id ?? null;
    let head: string | null = null;
    if (prUrl) {
      const h = await this.headNow(prUrl);
      if (typeof h !== "string") throw new Refusal(`the pull request's head can't be read from GitHub right now (${h.unknown}), so no grant card can go out: ask again in a minute`);
      head = h;
    }
    const w = this.cainWords("grant", "grant card", why.replace(/[.\s]+$/, ""), { rules: CARD_RULES, buttons: [grantLabel(n), GRANT_NO], known: this.liveLabels() }, { reviewed: true });
    const left = last.state === "lost" ? "its last round did not complete, so what it would have found isn't known"
      : last.serious ? `its last round still left ${last.serious === 1 ? "one serious finding" : `${last.serious} serious findings`}`
      : "its last round left nothing serious";
    const prior = had.length ? `, ${grantedRounds(had)} of them granted by you before` : "";
    const asked = words.text;
    const said = words.note ? ` ${words.note}` : "";
    const opening = source === "discord" ? `Your message in Discord: "${asked}".${said}`
      : `Cain quotes your words from a laptop session, which the link can't check: "${asked}".${said}`;
    const text = `${opening} ${w.text}${prNum ? ` (pull request ${prNum})` : ""}. It has used all ${used} of its outside review rounds${prior}, and ${left}. `
      + `Grant it ${n} more fix round${n === 1 ? "" : "s"}, for ${cap + n} in all? If the last one still leaves something serious, it stays held.`;
    const shown = this.cardGate("grant", "grant card", text, [grantLabel(n), GRANT_NO]);
    if (!shown) throw new Refusal("the grant card's words didn't pass the card gate: say what the change does in plain words; his words asking can't hold record codes, ids, counts or machine text");
    // His words go out as he wrote them: a gate that would change them beyond what the card's note says refuses the card.
    if (!shown.includes(`"${asked}"`)) throw new Refusal(QUOTE_CHANGED);
    const options = [grantLabel(n), GRANT_NO];
    const question = `grant:${key}`;
    const now = this.d.now();
    const nonce = stableNonce("grant", meta.item, key, String(n), shown, String(cap), asked, source, askedIn ?? "");
    // Under the change key's lock (the one his taps take), then one post at a time: an open card for the key is
    // retired when what it was posted on is stale, and otherwise refuses this one.
    return this.underKey(`grant:${key}`, () => this.serial(async () => {
      if (askedIn) this.askUnused(askedIn, key, this.d.grants?.() ?? null);    // again, under the lock: one message, one change
      await this.openGrantCard(key, { used, cap, decision, head, pr: prUrl });
      const msg = await this.postCard(shown, rows([options.map((o, i) => [o, `q:${nonce.slice(0, 10)}:${i}`] as [string, string])], "q:"),
        { replyTo: meta.replyTo, nonce });
      const s = this.d.load();
      this.remember(s, msg, { kind: "ask", item: meta.item, question, posted: now, expires: this.askExpiry(now), buttons: true, labels: [...options],
        q: { q: `Grant ${key} ${n} more review round${n === 1 ? "" : "s"}?`, options, used: false },
        grant: { key, rounds: n, pr: prUrl, reason: w.text, used, cap, head, decision, asked: source === "discord" ? read : asked, source,
          ...(askedIn ? { askedIn } : {}) } });
      const replaced = this.markReplaced(s, String(msg.id));
      this.d.save(s);
      await this.stripAll(replaced);
      this.log(`a grant card for ${key} (${n} more round${n === 1 ? "" : "s"}) went to him`);
      return { status: "posted" as const, message: String(msg.id),
        said: `Posted. Only his tap grants the rounds; you'll hear it like any tap. Until then ${key} stays at its cap of ${cap}.` };
    }));
  }

  // Cain 0.30.3: his Discord message asking counts for one change, once. Refused when a grant already names it, or
  // when any grant card the link remembers names it, unless that card is the open one for this same change, which
  // this card replaces (openGrantCard then retires it, or refuses this one while it stands).
  private askUnused(id: string, key: string, grants: Grants | null): void {
    if (!grants) throw new Refusal("the review grants file can't be read, so no grant card can go out");
    if (grants.grants.some((g) => g.asked_in === id)) throw new Refusal("that message of his was already used for a grant: a new ask needs a new message of his");
    const at = this.d.now();
    for (const m of Object.values(this.d.load().messages)) {
      if (m.grant?.askedIn !== id) continue;
      if (m.grant.key === key && live(m, at) && !m.q?.used) continue;
      throw new Refusal("that message of his was already used for another grant card: one message of his asks for one change, once");
    }
  }

  // One operation at a time for each key (second review of 0.18.0): his grant taps and a new grant card for the
  // same change key run one after another, in this process, so two can't both pass the checks before either writes.
  private underKey<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.keyLocks.get(key) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.then(() => {}, () => {});
    this.keyLocks.set(key, tail);
    void tail.then(() => { if (this.keyLocks.get(key) === tail) this.keyLocks.delete(key); });
    return run;
  }

  // A pull request's head now, as GitHub has it, within GRANT_HEAD_MS (his tap is answered within Discord's 3
  // seconds), or why it can't be told.
  private async headNow(pr: string): Promise<string | { unknown: string }> {
    if (!this.d.pull) return { unknown: "the link can't read pull requests" };
    const p = await within(Promise.resolve().then(() => this.d.pull!(pr)).catch(() => null), GRANT_HEAD_MS);
    return p?.head ? p.head : { unknown: p ? "GitHub gave no head" : "GitHub didn't answer" };
  }

  // Whether a card's message is gone from his DM: only Discord's own 404 says so (anything else can't tell).
  private async messageGone(id: string): Promise<boolean> {
    try { const { dm } = await this.identity(); await this.rest("GET", `/channels/${dm}/messages/${id}`); return false; }
    catch (e) { return /discord 404/.test(String(e)); }
  }

  // One open grant card a change key (first review of 0.18.0): a second is refused, naming when the open
  // one went up. Second review: it never deadlocks. An open card whose bound state is stale (the head moved, a
  // newer decision, the round count or cap changed, a card bound to nothing, or its message gone from the chat) is
  // retired first: its open state cleared on disk, its buttons taken off with "Replaced by a newer card".
  private async openGrantCard(key: string, now: { used: number; cap: number; decision: string | null; head: string | null; pr: string | null }): Promise<void> {
    const at = this.d.now();
    const open = Object.entries(this.d.load().messages).filter(([, m]) => m.grant?.key === key && live(m, at) && !m.q?.used);
    const standing: [string, Shown][] = [];
    for (const [id, m] of open) {
      const g = m.grant!;
      let why = g.used !== now.used || g.cap !== now.cap ? "its round count or cap changed"
        : g.decision === undefined || g.head === undefined ? "it was bound to nothing"
        : g.decision !== now.decision ? "a newer decision came"
        : (g.pr ?? now.pr) && g.head !== now.head ? "the pull request's head moved"
        : "";
      if (!why && (await this.messageGone(id))) why = "its message is gone from the chat";
      if (!why) { standing.push([id, m]); continue; }
      const s = this.d.load();
      const r = s.messages[id];
      if (!r || r.outcome || !r.buttons) continue;
      r.outcome = "replaced"; r.why = "replaced";
      if (r.q) r.q.used = true;
      this.d.save(s);
      this.log(`an open grant card for ${key} was stale (${why}): retired for the new one`);
      await this.strip(id);
    }
    if (!standing.length) return;
    const [id, m] = standing[0];
    const posted = m.posted ?? snowflakeTime(id);
    throw new Refusal(`a grant card for ${key} is already open (posted at ${posted ? clockTime(posted, this.d.tz) : "an unknown time"}, Discord message ${id}): `
      + "no second one while it stands. He answers that one, or it expires at the next morning check-in");
  }

  // Everything the card was posted on, checked again at his Grant tap before anything is written (first
  // review of 0.18.0): Stop clear, the cap's files right, the change still at its cap with no round
  // running, its item held by no one else and not closed, and the runner's round count and the change's
  // cap still what the card was posted on. Second review: run under the change key's lock, and also the
  // newest decision and the pull request's head still the ones the card was bound to. The plain line for him
  // when one fails (retry: a passing failure to read, which keeps the card up), or null.
  private async grantBlock(g: NonNullable<Shown["grant"]>, item: string): Promise<{ line: string; retry?: boolean } | null> {
    if (this.stopped().stopped) return { line: "Everything is stopped, so this grant can't be written until you tap Turn back on" };
    if (this.capOff()) return { line: "The review records aren't set up right just now, so this grant can't be written" };
    let rounds: Rounds | null = null, grants: Grants | null = null;
    try { rounds = this.d.rounds?.() ?? null; } catch { rounds = null; }
    try { grants = this.d.grants?.() ?? null; } catch { grants = null; }
    if (!rounds || !grants) return { line: grantRetry("The review records"), retry: true };
    const used = countedRounds(rounds, g.key).length;
    const cap = effectiveCap(this.d.roundCap?.() ?? 3, rounds, grants, g.key);
    if (used < cap) return { line: "That change has rounds left now, so this grant isn't needed" };
    const last = lastRound(rounds, g.key);
    if (last.state === "running" || last.state === "none") return { line: "That change has a review round running now, so this grant can't be written" };
    if (item && item !== "none") {
      const f = this.files();
      const holds = parseHolds(f.holds);
      if (holds === null) return { line: grantRetry("Who is working on that change"), retry: true };
      if (heldElsewhere(holds, item)) return { line: "That change is being worked on by another session now, so this grant can't be written" };
      if (closedItems(f.pending).has(item.toUpperCase())) return { line: "That change's item is closed now, so this grant isn't needed" };
    }
    if (g.used !== used || g.cap !== cap) return { line: "That change's review rounds have moved on since this card went up, so this grant can't be written" };
    if (g.decision === undefined || g.head === undefined) return { line: "This card was posted before grants were bound to the change as it stood, so this grant can't be written" };
    if ((decisionOf(rounds, g.key)?.id ?? null) !== g.decision) return { line: "A newer decision on that change has come since this card went up, so this grant can't be written" };
    if (g.pr) {
      const h = await this.headNow(g.pr);
      if (typeof h !== "string") return { line: grantRetry("The pull request's newest commit"), retry: true };
      if (h !== g.head) return { line: "That pull request has new commits since this card went up, so this grant can't be written" };
    }
    return null;
  }

  // A passing failure at his Grant tap: nothing written, the card keeps its buttons and stays open, and he's told
  // in one line, to him alone, to try again in a minute. Cain isn't told: nothing happened yet.
  private async grantRetryTap(it: any, g: NonNullable<Shown["grant"]>, line: string): Promise<string> {
    this.log(`his tap on the grant card for ${g.key} wrote nothing for now, the card stays up: ${line}`);
    await this.answer(it, ACK);
    await this.ephemeral(it, line);
    return "retry";
  }

  // Cain 0.19.1: his tap on a retired grant or cap decision card. Nothing is written (no grant, no decision
  // kept), the card loses its buttons and says so, and Cain hears it with nothing to tell him.
  private async retiredTap(it: any, s: State, msgId: string, kind: "grant" | "decision", label: string): Promise<string> {
    const m = s.messages[msgId];
    const key = (kind === "grant" ? m.grant?.key : m.decision?.key) ?? "a change";
    const line = kind === "grant" ? RETIRED_GRANT : RETIRED_DECISION;
    m.outcome = "expired"; m.why = line;
    if (m.q) m.q.used = true;
    const content = withLine(String(it.message?.content ?? ""), line);
    m.digest = digest(content, []);
    this.d.save(s);
    this.log(`his tap on a retired ${kind} card for ${key} wrote nothing`);
    this.d.relay(`Dane tapped "${label}" on an old ${kind === "grant" ? "grant" : "ship-or-hold"} card for ${key}. Those cards are retired, so nothing was written and its buttons came off (Discord message ${msgId}). Nothing to tell him.`);
    const ok = await this.answer(it, UPDATE, { content, components: [], allowed_mentions: { parse: [] } });
    const s2 = this.d.load();
    if (s2.messages[msgId]) { s2.messages[msgId].buttons = !ok; if (ok) s2.messages[msgId].off = this.d.now(); this.d.save(s2); }
    if (m.kind === "ask") await this.releaseHeld();
    return `refused: ${line}`;
  }

  // A grant tap that failed its checks: nothing written, the card loses its buttons and says why, and he
  // gets the same line to him alone. Cain hears it like any tap.
  private async grantRefused(it: any, s: State, msgId: string, line: string, label?: string): Promise<string> {
    const m = s.messages[msgId];
    const g = m.grant!;
    m.outcome = "expired"; m.why = `${GRANT_REFUSED}${line.charAt(0).toLowerCase()}${line.slice(1)}.`;
    if (m.q) m.q.used = true;
    const content = withLine(String(it.message?.content ?? ""), m.why);
    m.digest = digest(content, []);
    this.d.save(s);
    this.log(`his tap on the grant card for ${g.key} wrote nothing: ${line}`);
    this.d.relay(`Dane tapped ${label ? `"${label}" ` : ""}on your grant card for ${g.key}, but nothing was granted: ${line}. `
      + `(Discord message ${msgId}; the card shows it.) Don't ask again unless the change is at its cap with its last round done.`);
    const ok = await this.answer(it, UPDATE, { content, components: [], allowed_mentions: { parse: [] } });
    const s2 = this.d.load();
    if (s2.messages[msgId]) { s2.messages[msgId].buttons = !ok; if (ok) s2.messages[msgId].off = this.d.now(); this.d.save(s2); }
    await this.ephemeral(it, `${line}.`);
    if (m.kind === "ask") await this.releaseHeld();
    return `refused: ${line}`;
  }

  // His tap on a grant card: "Grant" checks everything again (grantBlock), then writes the grant durably
  // (the card stays up if it can't be kept), and takes the buttons off every other open grant card for
  // the same change key; "No" writes nothing. Either way it's logged, and kept beside his other taps
  // (decided). The line for Cain and the cards replaced, "unsaved" when the grant couldn't be kept (he was
  // told; the card stays tappable), or { out } when its checks failed (answered already).
  // His checks (grantBlock) ran just before, under the same lock, and s is read after them.
  private async grantTap(it: any, s: State, m: Shown, msgId: string, label: string): Promise<{ note: string; replaced: string[] } | "unsaved"> {
    const g = m.grant!;
    const at = this.d.now();
    if (label === GRANT_NO) {
      this.log(`Dane turned down a grant of ${g.rounds} more review round${g.rounds === 1 ? "" : "s"} for ${g.key}`);
      try { this.d.decided?.(`grant:${g.key}:${msgId}`, label, at); } catch (e) { this.log(`couldn't keep his No on the grant card beside his taps: ${String(e).slice(0, 80)}`); }
      return { note: ` No rounds were granted: ${g.key} stays at its cap.`, replaced: [] };
    }
    const rec: GrantRec = { id: `${g.key}+${msgId}`, key: g.key, rounds: g.rounds, by: "owner", at: new Date(at).toISOString(),
      message: msgId, reason: g.reason, item: m.item && m.item !== "none" ? m.item : null, pr: g.pr,
      ...(g.asked ? { asked: g.asked } : {}), ...(g.source ? { source: g.source } : {}), ...(g.askedIn ? { asked_in: g.askedIn } : {}) };
    let kept: { rec: GrantRec; existed: boolean };
    try {
      if (!this.d.grant) throw new GrantUnsaved("the link has nowhere to keep it");
      kept = this.d.grant(rec);
    } catch (e) {
      this.log(`couldn't keep his grant for ${g.key}; the card stays up: ${String(e).slice(0, 120)}`);
      await this.answer(it, ACK);
      await this.ephemeral(it, GRANT_UNSAVED);
      return "unsaved";
    }
    this.log(`Dane granted ${g.rounds} more review round${g.rounds === 1 ? "" : "s"} for ${g.key}${kept.existed ? " (kept already)" : ""}`);
    try { this.d.decided?.(`grant:${g.key}:${msgId}`, label, at); } catch (e) { this.log(`couldn't keep his grant tap beside his taps: ${String(e).slice(0, 80)}`); }
    // Every other open grant card for this change key: replaced by this grant.
    const replaced: string[] = [];
    for (const [id, o] of Object.entries(s.messages)) {
      if (id === msgId || o.grant?.key !== g.key || !o.buttons || o.outcome) continue;
      o.outcome = "replaced"; o.why = GRANT_REPLACED;
      if (o.q) o.q.used = true;
      replaced.push(id);
    }
    if (replaced.length) this.log(`his grant for ${g.key} replaced ${replaced.length} other open grant card${replaced.length === 1 ? "" : "s"}`);
    let cap = "";
    try {
      const rounds = this.d.rounds?.() ?? null, grants = this.d.grants?.() ?? null;
      if (rounds && grants) cap = ` Its cap is now ${effectiveCap(this.d.roundCap?.() ?? 3, rounds, grants, g.key)}.`;
    } catch { /* said without it */ }
    return { replaced, note: ` He granted ${g.key} ${g.rounds} more fix round${g.rounds === 1 ? "" : "s"}.${cap} Submit the next fix-only round with review.sh as usual. After the last granted round, sort it by his review rule as after any last round: nothing serious this change causes, the Ship card; otherwise it's held, with one line to him.` };
  }

  // -- Cain's own words with buttons ----------------------------------------------
  private openAsk(s: State, now: number): [string, Shown] | null {
    // The runner's decision card neither waits behind Cain's asks nor holds them back (0.16.0).
    for (const [id, m] of Object.entries(s.messages)) if (m.kind === "ask" && !m.decision && !m.grant && live(m, now)) return [id, m];
    return null;
  }

  // The owner's one decision at the review-round cap (0.16.0, cap.ts): only the review runner asks for
  // it, on root's socket. The link writes its words and its fixed options, files it under the brief's
  // item (or none), and it stays up until he taps it. The same decision posted twice is one card.
  // Round 2: its words go through the same card gate as every other card to him (counts, machine text,
  // record codes), with a fixed fallback and the topic when they fail; the item's hold is checked as for
  // any ask, and a decision for an item held by another holder waits (one per decision, tried again at
  // each sweep) and answers "held"; a lost final round says so; and while the rollback isn't armed the
  // card says up front that a Ship would be refused.
  async decision(d: Partial<DecisionRec>): Promise<{ status: "posted"; message: string } | { status: "held"; said: string }> {
    // Cain 0.19.1: retired. No decision card goes out, and one still waiting on an item's hold is dropped at
    // the next sweep (retryDecisions drops a decision on any refusal but the files check's).
    throw new Refusal(`the review cap's decision card is retired by ${RETIRED_CAP}`);
    const off = this.capOff();
    if (off) throw new Refusal(`the review cap's files aren't right (${off}), so no decision card goes out until they are`);
    const id = String(d.id ?? ""), key = String(d.key ?? "");
    if (!/^[a-z0-9][a-z0-9-]{2,63}#\d{1,3}$/.test(id) || !id.startsWith(`${key}#`)) throw new Refusal("a decision needs its id and change key");
    const lost = d.lost === true;
    const round = Number(d.round), serious = Number(d.serious);
    if (!Number.isInteger(round) || round < 1 || !Number.isInteger(serious) || serious < (lost ? 0 : 1)) throw new Refusal("a decision needs its round and its serious findings");
    if (!String(d.topic ?? "").trim() || (!lost && !String(d.finding ?? "").trim())) throw new Refusal("a decision needs its topic and its finding");
    const item = d.item && ITEM.test(String(d.item)) ? String(d.item).toUpperCase() : "none";
    const pr = d.pr && PULL.test(String(d.pr)) ? String(d.pr) : null;
    const prior = Object.entries(this.d.load().messages).find(([, m]) => m.decision?.id === id);
    if (prior) return { status: "posted", message: prior[0] };
    // The item's hold, as for any ask: held by another holder (or the holds can't be read) waits.
    const wait = this.decisionWaits(item);
    if (wait) {
      const s = this.d.load();
      const had = s.decisions?.[id];
      (s.decisions ??= {})[id] = { ...d, id, key, item, pr, since: had?.since ?? this.d.now() };
      this.d.save(s);
      if (!had) this.log(`the decision card for ${key} waits: ${wait}`);
      return { status: "held", said: `the decision card waits: ${wait}; the link tries again at each sweep` };
    }
    let unarmed = false;
    try { unarmed = !armedFor(null, this.d.armed?.() ?? null).armed; } catch { unarmed = true; }
    const text = this.decisionWords({ topic: String(d.topic), finding: String(d.finding ?? ""), round, serious, lost, unarmed });
    const options = [...DECISION_OPTIONS];
    const nonce = stableNonce("decision", id);
    return this.serial(async () => {
      const again = Object.entries(this.d.load().messages).find(([, m]) => m.decision?.id === id);
      if (again) return { status: "posted" as const, message: again[0] };
      const msg = await this.postCard(text, rows([options.map((o, i) => [o, `q:${nonce.slice(0, 10)}:${i}`] as [string, string])], "q:"), { nonce });
      const s = this.d.load();
      this.remember(s, msg, { kind: "ask", item, question: "", posted: this.d.now(), expires: null, buttons: true, labels: [...options],
        q: { q: decisionSummary({ topic: String(d.topic) }), options, used: false }, decision: { id, key, pr, ...(unarmed ? { unarmed: true } : {}) } });
      if (s.decisions?.[id]) delete s.decisions[id];
      this.d.save(s);
      return { status: "posted" as const, message: String(msg.id) };
    });
  }
  // Why a decision card for this item can't go up now ("" when it can): another holder has the item, or
  // the holds can't be read.
  private decisionWaits(item: string): string {
    if (item === "none") return "";
    const holds = parseHolds(this.files().holds);
    if (holds === null) return "the holds can't be read";
    if (heldElsewhere(holds, item)) return `${item} is held by another holder`;
    return "";
  }
  // The card's words through the card gate: round 3, the identical gate asks and Ship cards use
  // (cainWords with CARD_RULES, record codes included), and the fallback with the topic when its full
  // text fails (the topic left off too when it fails alone).
  private decisionWords(d: { topic: string; finding: string; round: number; serious: number; lost: boolean; unarmed: boolean }): string {
    const passes = (t: string): string | null => this.cardGate("decision", "decision card", t, [...DECISION_OPTIONS]);
    return passes(decisionText(d)) ?? passes(fallbackText(d.topic, d.unarmed)) ?? this.ownWords("decision", "link", fallbackText(null, d.unarmed));
  }
  // The card gate as a check: the words fixed, or null when it refuses them (logged either way).
  private cardGate(point: string, what: string, text: string, buttons: string[] = []): string | null {
    try { return this.cainWords(point, what, text, { rules: CARD_RULES, buttons, known: this.liveLabels() }).text; }
    catch (e) { if (e instanceof Refusal) return null; throw e; }
  }
  private capOff(): string | null {
    try { return this.d.capOff?.() ?? null; } catch (e) { return `the check failed: ${String(e).slice(0, 60)}`; }
  }
  // Decisions waiting on an item's hold, tried again at each sweep.
  private async retryDecisions(): Promise<void> {
    const waiting = Object.values(this.d.load().decisions ?? {});
    for (const d of waiting) {
      try { await this.decision(d); }
      catch (e) {
        this.log(`a waiting decision card didn't go: ${String(e).slice(0, 80)}`);
        if (e instanceof Refusal && !/files aren't right/.test(e.message)) {           // it can never go: dropped, the runner asks again
          const s = this.d.load(); if (s.decisions?.[String(d.id)]) { delete s.decisions[String(d.id)]; this.d.save(s); }
          // Cain 0.19.1: one waiting from before the card was retired is held by his rule; Cain says so once.
          if (/is retired/.test(e.message)) this.d.relay(`The review cap was reached for ${String(d.key ?? "a change")} before this release, and its decision card never went out: by his review rule it's held, with no Ship card. Tell him in one line that it's held and why, and ask him nothing about rounds, risk or cuts.`);
        }
      }
    }
  }

  // The usage guard for a part of Cain's that it refused (the Build hook, review.sh; Cain's key): the
  // link decides again from its own readings, and only a refusal is appended to the guard's log, which
  // is root's (round 2). "held" once it's logged; "passes" when the link's reading lets it run.
  // Round 3, bounded: at most HOLDS_PER_MINUTE calls a minute per caller (one alarm when that's hit), an
  // identical refusal (label and description) logged once in HOLD_DEDUPE_MS, the log capped in size and
  // rotated root-side (main.ts, cap.ts appendCapped), and the description put through the card gate
  // before it's logged: one that fails becomes "a build labelled <label>".
  private holdCalls = new Map<string, number[]>();
  private holdSeen = new Map<string, number>();
  private holdAlarmAt: number | null = null;
  // 0.20.0: a Build hold (kind "build") that the guard passes is a start, recorded in root's start counts.
  // Cain 0.20.3: the count never holds it; only the guard's floor does.
  guardHoldFor(b: { label?: unknown; what?: unknown; kind?: unknown; seats?: unknown }, caller = "cain"): { status: "held"; why: string; repeat?: true } | { status: "passes" } {
    const off = this.capOff();
    if (off) throw new Refusal(`the usage guard's files aren't right (${off}), so the hold can't be logged`);
    const now = this.d.now();
    // Round 2: an urgent Build's record has its own budget, so recording urgent starts never uses up the
    // holds an ordinary run needs (and the other way round).
    const bucket = b.kind === "build" && b.label !== undefined && String(b.label) !== "other" ? `${caller}:urgent` : caller;
    const calls = (this.holdCalls.get(bucket) ?? []).filter((t) => now - t < 60_000);
    if (calls.length >= HOLDS_PER_MINUTE) {
      this.holdsCapHit(`more than ${HOLDS_PER_MINUTE} holds in a minute from ${caller}`);
      throw new Refusal(`more than ${HOLDS_PER_MINUTE} holds in a minute: this one isn't logged. Try again in a minute`);
    }
    calls.push(now);
    this.holdCalls.set(bucket, calls);
    const label = labelOf(b.label === undefined ? undefined : String(b.label));
    if (!label) throw new Refusal("a hold names its label: core, commitment, necessary-fix or other");
    const raw = String(b.what ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 160);
    if (!raw) throw new Refusal("a hold says what was refused");
    if (!this.d.guardHold) throw new Refusal("the link has no usage guard to log with");
    const what = this.cardGate("hold", "hold's description", raw) ?? `a build labelled ${label}`;
    const first = this.d.guardHold(label, what);
    // A Build the guard let through is recorded, so the counts show it (and relabelling); never held for it.
    if (first.ok && b.kind === "build") {
      let u: { ok: boolean; why?: string } = { ok: false, why: "the link has nowhere to record it" };
      try { if (this.d.recordStart) u = this.d.recordStart(label, what); } catch (e) { u = { ok: false, why: String(e).slice(0, 80) }; }
      if (!u.ok) this.log(`couldn't record a ${label} Build start: ${String(u.why ?? "").slice(0, 80)}`);
    }
    if (first.ok) return { status: "passes" };
    // A review names the seats it needs, and the link can't check that against its brief. So a pass comes only from the
    // look at every seat, above; the names only word the refusal, when those seats refuse too.
    const seats = b.kind !== "build" && Array.isArray(b.seats) ? b.seats.map(String) : null;
    const its = seats && this.d.guardHold(label, what, seats);
    const v = its && !its.ok ? its : first;
    for (const [k, t] of this.holdSeen) if (now - t >= HOLD_DEDUPE_MS) this.holdSeen.delete(k);
    const key = `${label}\t${what}`;
    if (this.holdSeen.has(key)) return { status: "held", why: v.why, repeat: true };
    if (!this.d.holdLog) throw new Refusal("the hold couldn't be written to the guard's log");
    let rotated: boolean | void;
    try { rotated = this.d.holdLog(logLine(new Date(now), label, what, v)); }
    catch (e) { this.log(`couldn't log a hold: ${String(e).slice(0, 80)}`); throw new Refusal("the hold couldn't be written to the guard's log"); }
    this.holdSeen.set(key, now);
    if (rotated === true) this.holdsCapHit("the guard's log reached its size cap, so the App rotated it, keeping one previous file");
    return { status: "held", why: v.why };
  }
  // Round 2: the starts in the last 24 hours, for review.sh guard (run as Cain, who can't read root's file).
  guardCounts(): { status: "ok"; other: number; urgent: number; urgent_full: boolean } | { status: "unknown"; why: string } {
    let c: ReturnType<NonNullable<Deps["startCounts"]>> = "the link has no start counts to read";
    try { if (this.d.startCounts) c = this.d.startCounts(); } catch (e) { c = `the start counts' file couldn't be read (${String(e).slice(0, 60)})`; }
    return typeof c === "string" ? { status: "unknown", why: c.slice(0, 200) } : { status: "ok", other: c.other, urgent: c.urgent, urgent_full: c.urgentFull };
  }
  // One alarm when a cap of the hold route is hit; cleared at a sweep once an hour passed without one.
  private holdsCapHit(cause: string): void {
    const first = this.holdAlarmAt === null;
    this.holdAlarmAt = this.d.now();
    this.log(`the guard-hold route hit its cap: ${cause}`);
    if (first) { try { this.d.alarm?.("review-holds", cause); } catch (e) { this.log(`couldn't raise the hold route's alarm: ${String(e).slice(0, 80)}`); } }
  }
  private capSweep(): void {
    try { this.d.capSweep?.(); } catch (e) { this.log(`the review cap's sweep failed: ${String(e).slice(0, 80)}`); }
    if (this.holdAlarmAt !== null && this.d.now() - this.holdAlarmAt >= HOLD_ALARM_QUIET_MS) {
      this.holdAlarmAt = null;
      try { this.d.clearAlarm?.("holds"); } catch (e) { this.log(`couldn't clear the hold route's alarm: ${String(e).slice(0, 80)}`); }
    }
  }

  async ask(a: { text: string; options: string[]; item?: unknown; question?: unknown; replyTo?: unknown }): Promise<AskResult> {
    const meta = checkMeta(a);
    const raw = (a.options ?? []).map((o) => String(o).trim()).filter(Boolean).slice(0, 5);
    const asked = unlabeled(String(a.text ?? ""), meta.item, meta.question).trim();
    if (!asked) throw new Refusal("an ask needs its question");
    if (!raw.length) throw new Refusal("an ask needs at least one option; open questions go through the reply tool");
    noMachineText(asked, ...raw);
    // The review-round cap (0.16.0): the decision at the cap is the review service's card alone, and no
    // ask may offer a round past it.
    if (raw.some((o) => o.toLowerCase() === RISK.toLowerCase()))
      throw new Refusal("shipping with a risk named is retired: by the owner's review rule a change whose last round left something serious is held, with one line to him. Ask him nothing about rounds, risk or cuts, and offer no review round past the cap");
    let rounds: Rounds | null = null, grants: Grants | null = null;
    try { rounds = this.d.rounds?.() ?? null; } catch { rounds = null; }
    try { grants = this.d.grants?.() ?? null; } catch { grants = null; }
    const past = namesRoundPastCap([asked, ...raw].join("\n"), this.d.roundCap?.() ?? 3, rounds, grants);
    if (past) throw new Refusal(`this names ${past}, past the review-round cap of ${this.d.roundCap?.() ?? 3}: the owner's rule allows no more rounds for a change, and a change past its last round is held by his review rule. Ask him nothing about rounds, risk or cuts. Take it out`);
    // The gate, before the nonce is made: the same words always make the same card.
    const opts = raw.map((o) => this.cainWords("ask option", "ask's option", o, { rules: ["dash", "app", "count", "machine"] }, { reviewed: true }));
    const w = this.cainWords("ask", "ask", asked, { rules: CARD_RULES, buttons: opts.map((o) => o.text), known: this.liveLabels() }, { reviewed: true });
    const options = opts.map((o) => o.text);
    const fixed = fixedSaid([...w.fixed, ...opts.flatMap((o) => o.fixed)]);
    const text = w.text;                 // no "P08 Q2: ": the item and question are data
    this.mayAsk(meta.item);
    return this.serial(async () => {
      const now = this.d.now();
      const s = this.d.load();
      const key = keyOf(meta.item, meta.question);
      const entry: Ask = { text, options, item: meta.item, question: meta.question, replyTo: meta.replyTo,
        at: now, expires: this.askExpiry(now),
        nonce: stableNonce("ask", meta.item, meta.question, text, options.join("\u0001"), meta.replyTo ?? "") };
      const open = this.openAsk(s, now);
      if (open && !(key && keyFor(open[1]) === key)) {
        const held = s.held ?? (s.held = []);
        const same = key ? held.findIndex((h) => keyOf(h.item, h.question) === key) : -1;
        if (same >= 0) held[same] = entry; else held.push(entry);
        this.d.save(s);
        const which = about(open[1].item, open[1].question) || `"${excerpt(open[1].q?.q ?? "", 60)}"`;
        return { status: "held", said: `Not asked yet: your question ${which} is still open. This one goes out by itself when that one is answered or expires, and you'll be told when it does.${fixed ? ` ${fixed}` : ""}` };
      }
      return { status: "posted", message: await this.postAsk(entry), ...(fixed ? { said: `Posted. ${fixed}` } : {}) };
    });
  }

  // A held ask under today's rules: refused (a Refusal) when its question or an option fails.
  // published: the review service's lines, read once by the caller for the whole check.
  private recheckHeld(e: Ask, published: Reviewed[] | null): void {
    const options = e.options.map((o) => this.cainWords("ask option", "ask's option", o, { rules: ["dash", "app", "count", "machine"] }, { reviewed: true, published }).text);
    this.cainWords("ask", "ask", unlabeled(e.text, e.item, e.question), { rules: AT.cain, buttons: options, known: this.liveLabels() }, { reviewed: true, published });
  }

  private async postAsk(e: Ask): Promise<string> {
    const nonce = e.nonce ?? stableNonce("ask", e.item, e.question, e.text, e.options.join("\u0001"), e.replyTo ?? "");
    // Checked when it was asked; one held since before 0.10.0 gets the fixes now, and one held
    // since before 0.11.0 loses the label it was stored with ("P08 Q2: ").
    const text = this.words("ask", "cain", unlabeled(e.text, e.item, e.question), { rules: ["dash", "app"] }).text;
    const options = e.options.map((o) => this.words("ask option", "cain", o, { rules: ["dash", "app"] }).text);
    const msg = await this.postCard(text, rows([options.map((o, i) => [o, `q:${nonce.slice(0, 10)}:${i}`] as [string, string])], "q:"),
      { replyTo: e.replyTo, nonce });
    const s = this.d.load();
    this.remember(s, msg, { kind: "ask", item: e.item, question: e.question, posted: this.d.now(), expires: e.expires,
      buttons: true, labels: [...options], q: { q: excerpt(text), options, used: false }, values: askValues(text) });
    const replaced = this.markReplaced(s, String(msg.id));
    this.d.save(s);
    await this.stripAll(replaced);
    return String(msg.id);
  }

  // A Ship card: Ship / Not now, for one pull request at one head. Doesn't wait its
  // turn; lasts as long as an ask, and goes when the head moves or the pull request
  // is merged or closed. Cain's words say what Dane will notice; the link builds the rest
  // (shipText), from GitHub and from the review he names (review: its id, or none).
  async ship(a: { text: string; item?: unknown; pr?: unknown; head?: unknown; review?: unknown; replyTo?: unknown }): Promise<AskResult> {
    const meta = checkMeta({ item: a.item, replyTo: a.replyTo });
    const pr = String(a.pr ?? "").trim();
    const head = String(a.head ?? "").trim().toLowerCase();
    const m = PULL.exec(pr);
    if (!m) throw new Refusal("pr must be the pull request's address: https://github.com/<owner>/<repo>/pull/<number>");
    if (!SHIP_REPOS.has(`${m[1]}/${m[2]}`.toLowerCase())) throw new Refusal("Ship cards are only for pull requests in HyndeSyte/harness");
    if (!SHA.test(head)) throw new Refusal("head must be the pull request's full 40-character head sha");
    const review = a.review === undefined || a.review === null || String(a.review).trim() === "" ? null : String(a.review).trim();
    if (review !== null && !safeId(review)) throw new Refusal("review must be a review's id, as review.sh submit printed it");
    // His words as one line, without a "P64: " in front: a second line of his can't pose as
    // one of the link's, and he can't tell what a record code is.
    const said = unlabeled(String(a.text ?? ""), meta.item).replace(/\s*[\r\n]+\s*/g, " ").trim();
    if (!said) throw new Refusal("a Ship card needs its words");
    const stop = this.stopped();
    if (stop.stopped)
      throw new Refusal("Everything is stopped: Dane tapped Stop, so no Ship cards until he taps Turn back on. Only he can; don't ask him to.");
    noMachineText(said);
    this.mayAsk(meta.item);
    // Cain 0.19.5: the Ship card no longer reads the review-round cap. Since the owner changed his review
    // rule (rules/R-013, Nov 28), a serious finding holds a change only when the change itself causes it,
    // and that sort is Cain's judgment, not something code can count from the seats' verdicts. So Cain
    // applies R-013, the card carries the review's Reviewed line as the service gave it, and the owner's
    // Ship tap is the go. The rounds cap itself (at most three, in the review runner) is unchanged.
    const w = this.cainWords("ship", "Ship card", said, { rules: CARD_RULES, buttons: ["Ship", "Not now"], known: this.liveLabels() },
      { shipWords: true });
    // Without GitHub to read (only the tests' rig has none), the card is his words alone.
    const built: { text: string; own?: string; reviewed?: string } = this.d.facts ? await this.shipText(pr, head, review, w.text) : { text: w.text, own: undefined };
    const text = built.text;
    const nonce = stableNonce("ship", pr, head, text, meta.replyTo ?? "");
    const options = ["Ship", "Not now"];
    const msg = await this.postCard(text, rows([options.map((o, i) => [o, `q:${nonce.slice(0, 10)}:${i}`] as [string, string])], "q:"),
      { replyTo: meta.replyTo, nonce });
    const now = this.d.now();
    const s = this.d.load();
    this.remember(s, msg, { kind: "ship", item: meta.item, question: `ship:${m[3]}`, posted: now, expires: this.askExpiry(now),
      ship: { pr, head, ...(built.reviewed ? { reviewed: built.reviewed } : {}) }, ...(built.own !== undefined ? { own: built.own } : {}), buttons: true, labels: [...options],
      q: { q: excerpt(text), options, used: false } });
    const replaced = this.markReplaced(s, String(msg.id));
    this.d.save(s);
    await this.stripAll(replaced);
    return { status: "posted", message: String(msg.id), ...(w.fixed.length ? { said: `Posted. ${fixedSaid(w.fixed)}` } : {}) };
  }

  // The Ship card's words, built by the link (0.11.0):
  //   Ship Cain 0.11.0?
  //   <Cain's line: what Dane will notice>
  //   From GitHub: "<title>", 4 commits and 12 files, including Cain's link. Checks passed.
  //   Reviewed: OpenAI, approve with changes; Gemini, approve.
  // The review service's lines are read first (they're on the Pi): the review he names must be
  // done, and of this very head (and pull request, when it says one), never just finished at
  // some time. Then GitHub is asked for the pull request and the head's check runs at once,
  // within FACTS_MS, and a part that doesn't come says so. Refused: no line for that review, a
  // review of another head or none named in it, its lines unreadable, a newer head on GitHub, a
  // commit GitHub doesn't have, a check that failed or hasn't run, pcjobs-windows (when the
  // head's tests.yml names it or it ran there) not passed yet. A pull request merged at
  // this head is in main already: the landing asks nothing of its checks, so neither does the
  // card. Anything else going wrong while the new lines are built gives the card as it was
  // before: "Ship it?", his line and the line from GitHub as it was. Never no card.
  // 0.26.0 review round 2: why a passed cut check can't yield a Ship card because he answered its decision at the review
  // cap (a tap on its card, or a grant or a tap on a grant card for the group dated at or after the cut's reservation),
  // or null. The rounds, his grants and his answers are read now; any that can't be read refuses the card.
  private cutAnswered(review: string): string | null {
    let rounds: Rounds | null = null, grants: Grants | null = null, answers: Decided | null = null;
    try { rounds = this.d.rounds?.() ?? null; } catch { rounds = null; }
    try { grants = this.d.grants?.() ?? null; } catch { grants = null; }
    try { answers = this.d.answers?.() ?? null; } catch { answers = null; }
    if (!rounds || !grants || !answers)
      return `the review records or his answers at the review cap can't be read, so whether he answered the held change's decision since cut check ${review} can't be told: show the card again once they can`;
    const key = Object.keys(rounds.changes).find((k) => rounds!.changes[k]?.cut?.id === review);
    const cut = key ? rounds.changes[key].cut! : null;
    const d = key ? decisionOf(rounds, key) : null;
    const since = cut ? Date.parse(cut.at) : NaN;
    if (!key || !d || !Number.isFinite(since))
      return `cut check ${review} isn't on the review record as a held change's one cut check, so it can't stand for a Ship card`;
    if (answeredSince(rounds, key, d, grants, answers, since))
      return `he answered the held change's decision at the review cap after cut check ${review} was reserved, so it is his, not the cut check's: no Ship card on it. Nothing to ask him`;
    return null;
  }

  private async shipText(pr: string, head: string, review: string | null, words: string, risk = false): Promise<{ text: string; own: string; reviewed?: string }> {
    const own = words.trim();
    if (!own) throw new Refusal("a Ship card needs a line saying what he'll notice");
    let rev: Reviewed | null = null;
    let earlier: string | undefined;
    let added: AddedStep | undefined;
    let cutLines: string[] | null = null;
    if (review !== null) {
      const list = this.published();
      if (!list) throw new Refusal("reviews can't be read right now: try again in a minute, or leave --review out");
      rev = list.find((x) => x.id === review && x.line) ?? null;
      if (!rev) throw new Refusal(`review ${review} isn't finished, or has no answers: show the card once it's done, or leave --review out`);
      if (!rev.head) throw new Refusal(`review ${review} wasn't submitted for this pull request's head: submit it with pr and head`);
      if (rev.pr !== null && rev.pr.toLowerCase() !== pr.toLowerCase())
        throw new Refusal(`review ${review} was of another head or pull request: get a review of this head as it is now`);
      // 0.26.0: a cut check (review/cut.ts) stands only for the cut head it checked, of that very pull request, and only
      // when it passed. A failed one leaves the change held: no second cut and no second check. 0.28.9: or for a head that
      // only adds main to the cut head (merge.ts onlyMain, as for an ordinary earlier-head review), so a cut can catch up
      // with main and land; its checks are judged on the card's head itself, and the landing reads onlyMain again.
      if (rev.cut) {
        if (rev.pr === null || rev.pr.toLowerCase() !== pr.toLowerCase())
          throw new Refusal(`cut check ${review} was of another pull request: a cut check stands only for its own cut head, or a head that only adds main to it`);
        if (!rev.cut.pass)
          throw new Refusal(`cut check ${review} didn't pass, so the change stays held by his review rule: no Ship card, no second cut and no second check. Tell him in one line that it's held and why`);
        const answered = this.cutAnswered(review);
        if (answered) throw new Refusal(answered);
        if (rev.head !== head) {
          if (!this.d.onlyMain)
            throw new Refusal(`cut check ${review} was of another head: a cut check stands only for its own cut head, or a head that only adds main to it`);
          const only = await within(this.d.onlyMain(pr, rev.head, head).catch(() => null), this.d.onlyMainMs ?? ONLY_MAIN_MS);
          if (only?.result === "no")
            throw new Refusal(`cut check ${review} was of the cut head, and this head doesn't only add main to it (${only.why}): a cut check stands only for its own cut head, or a head that only adds main to it`);
          if (only?.result !== "yes")
            throw new Refusal(`cut check ${review} was of the cut head, and whether this head only adds main to it can't be read right now: try again in a minute`);
          if (only.added)
            throw new Refusal(`cut check ${review} was of the cut head, and this head adds a version step no review saw: only a clean review may be followed by one`);
          earlier = rev.head;
        }
        cutLines = [CUT_NAMED, `${rev.cut.last} ${REVIEW_READ}`, rev.line, ...(earlier ? [CUT_EARLIER] : [])];
      }
      // 0.19.6: a review of an earlier head of this same pull request stands for this head only when this head adds
      // nothing but merges of main to it (merge.ts onlyMain): read with git, the landing reads it again.
      if (!rev.cut && rev.head !== head) {
        if (rev.pr === null || !this.d.onlyMain)
          throw new Refusal(`review ${review} was of another head or pull request: get a review of this head as it is now`);
        // Round 1: only the pull request's newest reviewed head, as the review service recorded it against
        // that sha, may stand for a later one (never a head that was itself let through this way).
        if (newestReviewedHead(list, pr) !== rev.head)
          throw new Refusal(`review ${review} isn't of this pull request's newest reviewed head: show the card on its newest review, or get a review of this head`);
        const only = await within(this.d.onlyMain(pr, rev.head, head).catch(() => null), this.d.onlyMainMs ?? ONLY_MAIN_MS);
        if (only?.result === "no")
          throw new Refusal(`review ${review} was of an earlier head, and this head doesn't only add main to it (${only.why}): get a review of this head as it is now`);
        if (only?.result !== "yes")
          throw new Refusal(`review ${review} was of an earlier head, and whether this head only adds main to it can't be read right now: try again in a minute`);
        const unclean = only.added ? uncleanOf(list, rev.head) : null;
        if (unclean) throw new Refusal(unclean);
        earlier = rev.head;
        added = only.added;
      }
    }
    // A ship_gate watch of this pull request accepted another head (twentieth round: a watch binds to
    // the exact sha its pusher named, and its acceptance is kept by sha): a card for any other head is
    // refused while that acceptance stands, naming it and the command that records it replaced.
    // One live acceptance per pull request (twenty-first round): the card reads that single one; more than
    // one live (left from before the rule) is refused, naming each, until all but one are superseded.
    // Twenty-sixth round: a gate state that can't be read (its generation file or a kept record) refuses the card by
    // name, never reads as no acceptance.
    const gate = this.d.gateWatch?.(pr) ?? [];
    // Twenty-eighth round: an acceptance whose supersede is owed (GitHub's rate limit stopped it) is not current: the
    // card is refused by name, with the wait GitHub asked for, never left to the head read alone.
    if (!Array.isArray(gate) && "owed" in gate)
      throw new Refusal(`the Ship gate's watch of this pull request is waiting on a supersede: ${gate.owed}. No card goes until it is done`);
    if (!Array.isArray(gate))
      throw new Refusal(`the Ship gate's state is unknown for this pull request: ${gate.unknown}. No card goes until it can be read`);
    const watched = gate;
    if (watched.length > 1)
      throw new Refusal(`the Ship gate's watch of this pull request has more than one live acceptance (${watched.join(", ")}): supersede all but the one for this head (keeper.sh ship-gate --supersede <sha>) before showing its card`);
    if (watched.length && watched[0] !== head)
      throw new Refusal(`the Ship gate's watch of this pull request accepted ${watched.join(" and ")}, not this head: if this head replaces it (a rebase), run keeper.sh ship-gate --supersede ${watched[0]}, then watch this head with keeper.sh ship-gate --pr <number> --head ${head} --watch before showing its card`);
    const wait = this.d.factsMs ?? FACTS_MS;
    const ask = <T>(go?: () => Promise<T | null>): Promise<T | null> =>
      (go ? within(Promise.resolve().then(go).catch(() => null), wait) : Promise.resolve(null));
    const { facts, checkRuns, gateHead } = this.d;
    // 0.12.2: while an acceptance stands, the gate's head is read through the gate's own curl wrapper (gateHead), beside
    // the facts; its wait running out is named as a timeout, and any read that doesn't give the head is the gate's state
    // unknown, by name.
    const gateRead = watched.length && gateHead
      ? within(Promise.resolve().then(() => gateHead(pr, wait)).catch((): { unknown: string } => ({ unknown: "the read of the pull request's head failed" })), wait)
      : Promise.resolve(null);
    const [f, runs, gh] = await Promise.all([ask(() => facts!(pr, head)), ask(checkRuns && (() => checkRuns(pr, head))), gateRead]);
    if (f?.head && f.head !== head)
      throw new Refusal("GitHub has a newer head for that pull request than the one this card names: show the card for its head as it is now");
    // Shipped with the risk named (0.16.0): only while the rollback is armed for every App it installs.
    if (risk) {
      const apps = f?.bumps ? f.bumps.map((b) => b.app.toLowerCase()) : null;
      const a = armedFor(apps, this.d.armed?.() ?? null);
      if (!a.armed) throw new Refusal(`he chose to ship it with the risk named, which needs the App's rollback armed, and ${a.why}: no Ship card until it is`);
    }
    if (watched.length && gateHead) {
      if (gh === null) throw new Refusal(`the Ship gate's state is unknown for this pull request: ${GATE_HEAD_TIMED_OUT}, so its watch acceptance can't be checked against it. Show the card again in a minute`);
      if (typeof gh !== "string") throw new Refusal(`the Ship gate's state is unknown for this pull request: ${gh.unknown}, so its watch acceptance can't be checked against it. Show the card again in a minute`);
      if (gh !== head) throw new Refusal("GitHub has a newer head for that pull request than the one this card names: show the card for its head as it is now");
    }
    // Twenty-fifth round: a watch's acceptance is consumed only against the pull request's head as GitHub has it now.
    // When one stands, a head that can't be read refuses the card (the acceptance can't be checked), never passes it.
    if (watched.length && !gateHead && f?.head !== head)
      throw new Refusal("the pull request's head couldn't be read from GitHub, so the Ship gate's watch acceptance can't be checked against it: show the card again in a minute");
    // Merged on GitHub at this head: the landing asks nothing of its checks, only that main has
    // the head (a squash or a rebase would leave it out). So the card asks main too, the way the
    // landing does, and says "Already in main" only when main has it.
    const merged = f?.merged === true && f.head === head;
    const inMain = merged && this.d.landed ? await within(this.d.landed({ pr, head }).catch(() => null), wait) : null;
    if (merged && inMain === false)
      throw new Refusal("GitHub says it's merged, but main doesn't have that head (a squash or a rebase?), so a Ship tap can't install it");
    try {
      if (!merged && runs === "missing") throw new Refusal("GitHub doesn't have that commit: show the card for its head as it is now");
      const checks = !merged && runs && runs !== "missing" && "runs" in runs && Array.isArray(runs.runs) ? judgeChecks(runs.runs, runs.windows === true) : null;
      // 0.26.0, review round 2: a cut check's pass counts only once every required check is on exactly the cut head and
      // passed, read here from GitHub (never from the brief or the seat), before anything else is judged.
      if (cutLines) { const why = cutChecksRefusal(review!, head, runs, merged); if (why) throw new Refusal(why); }
      const failed = checks?.find((c) => c.state === "failed");
      if (failed) throw new Refusal(`its ${failed.name} check didn't pass (${failed.conclusion}): fix it through Build first, then show a new Ship card`);
      const notRun = checks?.find((c) => c.state === "missing");
      if (notRun) throw new Refusal(`CI hasn't run ${notRun.name} on it yet: show the card once its checks have run`);
      // Unlike a required check, a Windows run still going refuses the card: no ruleset holds
      // main to it, so the card waits for it to pass (the landing checks it again).
      if (checks?.some((c) => c.name === WINDOWS_CHECK && c.state === "running"))
        throw new Refusal(`CI is still running ${WINDOWS_CHECK} on it: show the card once it has passed`);
      const said = merged ? (inMain ? IN_MAIN : MERGED_UNREAD)
        : !checks ? CHECKS_UNREAD : checks.some((c) => c.state === "running") ? CHECKS_RUNNING : CHECKS_PASSED;
      const github = this.ownWords("ship facts", "link", f ? githubLine(f, said) : factsLine(null));
      const text = shipCard(shipQuestion(f), own, [github, ...(cutLines ?? [rev ? `${rev.line} ${REVIEW_READ}` : NO_REVIEW, ...(added ? addedLines(added) : earlier ? [REVIEW_EARLIER] : [])])]);
      // Discord's limit would cut the end off, and with it words no review saw.
      if (added && text.length > LIMIT) throw new Refusal("the release notes added after its review don't fit on the Ship card whole: shorten them, or get a review of this head");
      return { text, own, ...(earlier ? { reviewed: earlier } : {}) };
    } catch (e) {
      if (e instanceof Refusal) throw e;
      // A held change's cut head never goes out on the plain card: without its lines and its checks it would be held.
      if (cutLines) throw new Refusal(`the cut head's Ship card couldn't be built (${reason(e)}): show it again in a minute`);
      if (added) throw new Refusal(`the Ship card couldn't be built with the release notes added after its review (${reason(e)}): show it again in a minute`);
      this.log(`couldn't build a Ship card's new lines, so it goes as it was: ${reason(e)}`);
      let line: string;
      try { line = factsLine(f); } catch { line = factsLine(null); }
      return { text: shipCard("Ship it?", own, [this.ownWords("ship facts", "link", line)]), own, ...(earlier ? { reviewed: earlier } : {}) };
    }
  }

  // The one morning message, with Stop. Its Stop moves to the newest morning message.
  async morning(text: string): Promise<string> { return (await this.morningPost(text)).message; }

  // The same, with what the gate fixed (POST /morning).
  async morningPost(text: string): Promise<{ message: string; said?: string }> {
    if (!String(text ?? "").trim()) throw new Refusal("the morning message needs its text");
    noMachineText(String(text));
    // While stopped, its button is the one that undoes it.
    const toggle: [string, string] = this.stopped().stopped ? ["Turn back on", RESUME] : ["Stop", STOP];
    const w = this.cainWords("morning", "morning message", String(text), { rules: AT.cain, buttons: [toggle[0]], known: this.liveLabels() }, { reviewed: true });
    const msg = await this.postCard(w.text, rows([[toggle]], "q:"), { nonce: stableNonce("morning", w.text, toggle[1]) });
    const s = this.d.load();
    this.remember(s, msg, { kind: "morning", item: "none", question: "morning", posted: this.d.now(), expires: null, buttons: true,
      labels: [toggle[0]] });
    const replaced = this.markReplaced(s, String(msg.id));
    this.d.save(s);
    await this.stripAll(replaced);
    return { message: String(msg.id), ...(w.fixed.length ? { said: `Posted. ${fixedSaid(w.fixed)}` } : {}) };
  }

  // He answered an open ask in words: its buttons come off, and the next one goes out.
  // With --item none, it's the open ask about no item (only one ask is ever open).
  // Cain 0.30.0: always on his own answer in Discord, read there now, never on a message from his site (his words, never
  // his go: it may lead to a card, never satisfy one), whatever its age. `message` is required. It names his own message in
  // his DM, newer than the ask it closes and not a Discord reply to a question about something else; or that ask's own
  // card, while his thumbs up or check is on it (saysYes). One he took back, or any other reaction, closes nothing.
  async answered(a: { item?: unknown; question?: unknown; message?: unknown }): Promise<{ status: string; said: string }> {
    const meta = checkMeta({ item: a.item, question: a.question });
    const msgId = a.message === undefined || a.message === null ? "" : String(a.message).trim();
    if (!msgId) throw new Refusal("--message is needed: name his Discord message that answered it, or the card itself when he put a thumbs up or check on it. A message from his site never answers an ask: leave the card for his tap");
    if (!SNOWFLAKE.test(msgId)) throw new Refusal("--message takes a Discord message id");
    if (this.siteSaid(msgId)) throw new Refusal(SITE_NOT_GO);
    const { owner, dm, bot } = await this.identity();
    let msg: any;
    try { msg = await this.rest("GET", `/channels/${dm}/messages/${msgId}`); }
    catch (e) { if (/discord 404/.test(String(e))) throw new Refusal("no message with that id in his DM"); throw e; }
    const author = String(msg?.author?.id ?? ""), card = this.d.load().messages[msgId];
    if (author === bot && card?.kind === "ask" && sameAsk(card, meta)) {
      if (!saysYes(msg?.reactions)) throw new Refusal("his thumbs up or check isn't on that question's card now, so it doesn't answer it: leave the card for his tap");
    } else if (author !== owner || owner === bot) throw new Refusal("that isn't one of his messages in your DM, nor that question's own card: only his own answer in Discord closes an ask");
    // A Discord reply of his answers what it replied to: a card or question of yours about anything else isn't this one.
    const ref = String(msg?.message_reference?.message_id ?? "");
    const to = ref ? this.d.load().messages[ref] : undefined;
    if (to && ["ask", "ship", "card"].includes(String(to.kind)) && !(to.kind === "ask" && sameAsk(to, meta)))
      throw new Refusal("his message replies to another card or question of yours: it doesn't answer this one");
    const ids = await this.serial(async () => {
      const now = this.d.now();
      const s = this.d.load();
      const out: string[] = [];
      const open = Object.entries(s.messages).filter(([, m]) => m.kind === "ask" && live(m, now) && sameAsk(m, meta));
      // His message must come after the ask it closes (an earlier one can't answer it).
      if (open.some(([id]) => BigInt(msgId) < BigInt(id)))
        throw new Refusal("his message came before that question went out, so it can't answer it: name the message of his that did");
      for (const [id, m] of open) {
        m.outcome = "answered"; m.words = true; m.why = "answered in a message";
        if (m.q) m.q.used = true;
        out.push(id);
      }
      const before = (s.held ?? []).length;
      if (meta.item !== "none") s.held = (s.held ?? []).filter((h) => !sameAsk(h, meta));
      this.d.save(s);
      return { out, dropped: before - (s.held ?? []).length };
    });
    await this.stripAll(ids.out);
    await this.releaseHeld();
    const what = about(meta.item, meta.question) || "about no item";
    if (ids.out.length) return { status: "closed", said: `Your question ${what} is marked answered in a message.` };
    if (ids.dropped) return { status: "closed", said: `Your held question ${what} won't go out: he already answered it.` };
    return { status: "none open", said: `No open question ${what}.` };
  }

  // What a message of his replied to (his plugin doesn't say): the card or message,
  // and its item and question.
  async replied(messageId: unknown): Promise<Record<string, unknown>> {
    const id = String(messageId ?? "").trim();
    if (!SNOWFLAKE.test(id)) throw new Refusal("needs his message's id (message_id in its tag)");
    // Cain 0.29.0: a message he sent from his site (the link posted its copy in his DM) replies to nothing.
    if (this.siteSaid(id)) return { status: "ok", reply_to: null, site: true, said: "A message from his site, not a reply to anything: read it on its own." };
    const { owner, dm } = await this.identity();
    const msg = await this.rest("GET", `/channels/${dm}/messages/${id}`);
    if (String(msg?.author?.id ?? "") !== owner) throw new Refusal("that isn't one of his messages in your DM");
    const ref = msg?.message_reference;
    if (!ref?.message_id || Number(ref.type ?? 0) !== 0) return { status: "ok", reply_to: null, said: "Not a reply to anything: read it on its own." };
    const rid = String(ref.message_id);
    const m = this.d.load().messages[rid];
    const now = this.d.now();
    return { status: "ok", reply_to: rid, card: m?.card ?? null, item: m?.item ?? null, question: m?.question || null,
      asked: m?.q?.q ?? null, open: m ? live(m, now) : null,
      buttons: m?.buttons ? [...(m.labels ?? [])] : [], live: m ? live(m, now) : null };
  }

  // -- one line from the PC job keeper (POST /pc-notice, 0.12.0 nineteenth round) -------
  // The keeper sends only a code; the words are the link's own (PC_NOTICES), so nothing from the
  // queue or a page reaches Discord. The keeper sends each condition once while it lasts, and marks
  // it sent only on this answer ("posted"). A keeper newer than this link may send a code the link
  // has no words for (0.12.0, twentieth round): a plain code (lower-case letters, digits and "_",
  // at most 40) gets the generic line, naming the code; anything else is refused.
  //
  // Twenty-first round: a notice may carry its id (the keeper's, kept before it posts) and the job it
  // is about. The link deduplicates on the id: one it has already posted is answered "posted" with that
  // message, and nothing is posted again, so a post whose acknowledgement was lost isn't repeated.
  // Twenty-second round: the job is named by what it does, {site, action} in the queue's own shapes, never
  // by its queue id (Cain's rules and the gate keep those ids away from him); the notice id stays in the
  // payload, never in the words.
  // Twenty-eighth round: repeat, a notice the keeper re-minted under a new id because its first id may have outlived the
  // link's record of posted ids (PC_NOTICE_RETAIN_MS): worded as a repeat, so a second showing never reads as new.
  async pcNotice(code: unknown, job?: unknown, id?: unknown, repeat?: unknown): Promise<{ status: "posted"; message: string; duplicate?: true }> {
    const c = String(code ?? "");
    const base = Object.hasOwn(PC_NOTICES, c) ? PC_NOTICES[c] : PC_NOTICE_CODE.test(c) ? pcNoticeUnknown(c) : "";
    if (!base) throw new Refusal("not a PC job keeper notice");
    const nid = id === undefined || id === null ? null : String(id);
    if (nid !== null && !PC_NOTICE_ID.test(nid)) throw new Refusal("not a PC job keeper notice id");
    let named: string | null = null;
    if (job !== undefined && job !== null) {
      const j = job as any;
      // Twenty-third round: or, when the keeper can't say its site and action, by when it was queued ({queued}).
      const queued = j && typeof j === "object" && !Array.isArray(j) && Object.keys(j).length === 1 && typeof j.queued === "string" ? pcQueuedWords(j.queued, this.d.tz) : null;
      if (queued) named = queued;
      else {
        if (typeof j !== "object" || Array.isArray(j) || typeof j.site !== "string" || typeof j.action !== "string" || !PC_SITE.test(j.site) || !PC_ACTION.test(j.action)
          || Object.keys(j).some((k) => k !== "site" && k !== "action"))
          throw new Refusal("not a PC job: a job is named by its site and action, never by its queue id");
        named = pcJobWords({ site: j.site, action: j.action });
      }
    }
    if (nid !== null) {
      const had = this.d.load().pcNotices?.[nid];
      if (had) return { status: "posted", message: had.msg, duplicate: true };
    }
    const said = named ? `${base} (It is ${named}, code ${c}.)` : base;
    const text = repeat === true ? `${PC_NOTICE_REPEAT} ${said}` : said;
    noMachineText(text);
    const message = await this.notice(text);
    if (nid !== null) {
      const s = this.d.load();
      const kept = Object.entries({ ...(s.pcNotices ?? {}), [nid]: { msg: message, at: this.d.now() } }).filter(([, v]) => this.d.now() - v.at <= PC_NOTICE_RETAIN_MS)
        .sort((a, b) => b[1].at - a[1].at).slice(0, PC_NOTICE_KEEP);
      s.pcNotices = Object.fromEntries(kept);
      this.d.save(s);
    }
    return { status: "posted", message };
  }

  // -- his yes to reusing a PC result's values (POST /reuse, the PC job keeper's ask) ----
  // A follow-up PC job may carry a value an earlier result reported only on his yes
  // (pcjobs/core.ts, owner_reuse). Cain writes the job, so his say-so proves nothing: the
  // keeper sends the Discord message id the job names, and the link answers from what it
  // recorded and what Discord has, never from Cain's words. Only one thing is a yes (0.12.0):
  // his tap on the "Use it" button, the first option, of one of Cain's asks (a tap is
  // recorded only from him, in his DM, with Cain paired to him: who(), below), where the
  // values the job names are exactly the values that ask quoted when the link posted it
  // (askValues, recorded with the ask as values) and Discord still shows each of them on it.
  // The id is the ask's own message id. A message he typed never authorises, even one that
  // replies to the ask or quotes the value: free text can be misread, and the keeper refuses
  // a reuse that names a plain message. One tap answers for one job: the keeper records each
  // id it accepted in an append-only file that survives restarts (pcjobs/main.ts usedReuse).
  // Anything else is a Refusal: an id that isn't a Discord id, a message that isn't one of
  // Cain's asks, an ask not answered by his "Use it" tap, other values than it quoted.
  // Discord down is an error. The keeper refuses the job on either (fail closed).
  async reuseProof(messageId: unknown, values: unknown): Promise<{ status: "ok"; message: string; via: "tap"; ask: string; values: string[] }> {
    const id = String(messageId ?? "").trim();
    if (!SNOWFLAKE.test(id)) throw new Refusal("needs a Discord message id: the ask he tapped \"Use it\" on");
    const vals = Array.isArray(values) ? values : [];
    if (!vals.length || vals.length > 3 || !vals.every((v) => typeof v === "string" && v.length >= 4 && v.length <= 300 && !/[\u0000-\u001f\u007f]/.test(v)))
      throw new Refusal("needs 1 to 3 values, each one line of 4 to 300 characters");
    const want = vals as string[];
    const { owner, dm, bot } = await this.identity();
    if (this.d.paired() && this.d.paired() !== owner) throw new Refusal("Cain is paired with someone other than the bot's owner");
    const s = this.d.load();
    const rec = s.messages[id];
    if (!rec) throw new Refusal("that isn't one of your asks: only his \"Use it\" tap on your ask approves a reuse, never a message he typed");
    if (rec.kind !== "ask") throw new Refusal("that message is a card of the link's, not one of Cain's asks");
    if (!(rec.outcome === "answered" && !rec.words && rec.q && rec.label !== undefined))
      throw new Refusal("no tap of his is recorded on that ask: it was answered in words, expired, replaced or is still open");
    if (rec.label !== rec.q.options[0] || rec.label !== REUSE_YES)
      throw new Refusal(`he answered that ask by tapping "${rec.label}", not its first option "${REUSE_YES}"`);
    const asked = rec.values ?? [];
    if (!asked.length) throw new Refusal("that ask quoted no value when it was posted, so his tap approved none");
    if (asked.length !== want.length || want.some((v) => !asked.includes(v)) || new Set(want).size !== want.length)
      throw new Refusal("the values aren't exactly the ones that ask quoted when it was posted");
    let msg: any;
    try { msg = await this.rest("GET", `/channels/${dm}/messages/${id}`); }
    catch (e) { if (/discord 404/.test(String(e))) throw new Refusal("no message with that id in his DM"); throw e; }
    if (String(msg?.author?.id ?? "") !== bot) throw new Refusal("that ask isn't the bot's message");
    const text = withoutOutcome(String(msg?.content ?? ""));
    if (want.some((v) => !text.includes(v))) throw new Refusal("that ask doesn't show every value exactly as written");
    return { status: "ok", message: id, via: "tap", ask: id, values: [...want] };
  }

  // -- taps -------------------------------------------------------------------
  // Who and where: Dane, in his DM, with Cain paired to him.
  private async who(it: any): Promise<string> {
    if (it.guild_id || it.member) return "not in the DM";
    const { owner, dm } = await this.identity();
    if (this.d.paired() && this.d.paired() !== owner) return "Cain is paired with someone other than the bot's owner";
    const user = String(it.user?.id ?? "");
    if (!user || user !== owner) return "not the owner";
    if (String(it.channel_id ?? "") !== dm) return "not the DM";
    return "";
  }

  private async answer(it: any, kind: number, data?: unknown): Promise<boolean> {
    if (kind === UPDATE) this.edited(String(it?.message?.id ?? ""));   // 0.34.1: a tap's answer that changes its card counts as an edit
    // 0.28.0: an answer from his site has no interaction to answer. Its ACK is nothing; its update is an edit of the
    // message with the bot's own key.
    if (it?.site) {
      if (kind !== UPDATE) return true;
      try {
        const { dm } = await this.identity();
        await this.rest("PATCH", `/channels/${dm}/messages/${String(it.message?.id ?? "")}`, data);
        return true;
      } catch (e) {
        this.log(`couldn't show an answer from his site on its card: ${String(e).slice(0, 80)}`);
        return false;
      }
    }
    // 0.28.0 review round 2: a tap already deferred (it waited behind another answer on its card, onInteraction) has
    // had its one interaction callback: a second ACK is nothing, and its update edits the tapped message through the
    // interaction's own webhook (its original response is that message).
    if (it?.deferred) {
      if (kind !== UPDATE) return true;
      try {
        await this.rest("PATCH", `/webhooks/${String(it.application_id ?? "")}/${it.token}/messages/@original`, data, false);
        return true;
      } catch (e) {
        this.log(`couldn't answer a tap in time: ${String(e).slice(0, 80)}`);
        return false;
      }
    }
    try {
      // A tap's update that sets words keeps the tapped message's own flags (only the ones an answer may
      // carry: masked, third round); the rest wrapper adds the preview flag, so a refusal of it that
      // names flags is tried once more without it.
      const keep = kind === 7 && data && typeof data === "object" && "content" in (data as object) && !("flags" in (data as object))
        && typeof it?.message?.flags === "number" ? { ...(data as object), flags: maskFlags(it.message.flags) } : data;
      await this.rest("POST", `/interactions/${it.id}/${it.token}/callback`, keep ? { type: kind, data: keep } : { type: kind }, false);
      return true;
    } catch (e) {
      this.log(`couldn't answer a tap in time: ${String(e).slice(0, 80)}`);
      return false;
    }
  }

  private async ephemeral(it: any, text: string): Promise<void> {
    if (it?.site) { it.site.said.push(text); return; }   // 0.28.0: the reason goes to the site's answers list
    try {
      await this.rest("POST", `/webhooks/${String(it.application_id ?? "")}/${it.token}`,
        { content: text, flags: EPHEMERAL, allowed_mentions: { parse: [] } }, false);
    } catch (e) { this.log(`couldn't tell him a card was dead: ${String(e).slice(0, 80)}`); }
  }

  // A tap on a message the link doesn't know, while a card's post never heard back: if
  // the tapped message is that card (its words and buttons, or its words alone when its
  // buttons changed since, posted since that post began), it's up after all. It's
  // recorded as that card, and the tap is handled as that card's. No network: a tap is
  // answered within Discord's 3 seconds.
  private adoptTapped(it: any, msgId: string): boolean {
    const s = this.d.load();
    const m = it?.message ?? {};
    if (!SNOWFLAKE.test(msgId) || s.messages[msgId] || (m.author?.id !== undefined && String(m.author.id) !== s.bot)) return false;
    const text = String(m.content ?? "").trim();
    // The link's own two cards about his devices, by what their buttons carry.
    const cid = String(it?.data?.custom_id ?? ""), posted = snowflakeTime(msgId), [, , id, nonce] = ENROLL_CID.exec(cid) ?? [];
    const gone = [FORGET_PREFIX, KEEP_PREFIX].find((p) => cid.startsWith(p)), tag = /\(device ([0-9a-f]+)\)/.exec(text)?.[1];
    const own = nonce ? { question: `enroll:${id}`, expires: posted + ENROLL_LIFE_MS, enroll: { id, nonce } }
      : gone && this.d.now() - posted < FORGET_LIFE_MS ? { question: `forget:${cid.slice(gone.length)}`, expires: posted + FORGET_LIFE_MS, forget: { id: cid.slice(gone.length), tag } } : null;
    if (own) {
      this.remember(s, { id: msgId, content: m.content, components: m.components }, { kind: "notice", item: "none", posted, buttons: true, labels: labelsOf(m.components), ...own });
      this.d.save(s);
      this.log("a tap came before its card's post was answered; recorded by what its buttons carry");
      return true;
    }
    for (const [k, c] of Object.entries(s.cards)) {
      const mark = c.posting;
      if (c.shown || !mark || snowflakeTime(msgId) < mark.at - 60_000) continue;
      const words = fit(c.text).trim();
      if (digest(text, m.components) !== digest(words, c.rows) && !(digest("", c.rows) !== mark.rows && text === words)) continue;
      c.shown = msgId;
      delete c.posting;
      this.remember(s, { id: msgId, content: m.content, components: m.components }, { card: Number(k), kind: "card",
        item: mark.item, question: mark.question, posted: snowflakeTime(msgId), expires: c.expires ?? null,
        buttons: (m.components ?? []).length > 0, labels: labelsOf(m.components), role: roleOf(c, m.components), roled: true, ...(mark.byItself ? { byItself: true } : {}) });
      this.markReplaced(s, msgId);                     // the sweep takes off what it replaced
      this.d.save(s);
      this.log(`a tap showed card ${k} is up after all; recorded`);
      const shown = labelsOf(m.components);
      this.d.relay(mark.byItself ? wentOutLine(Number(k), c, msgId, shown) : foundLine(Number(k), c, msgId, shown));
      return true;
    }
    return false;
  }

  // Why a card that looks live has stopped mattering, or "".
  private deadReason(m: Shown, now: number): string {
    if (m.q?.used) return "answered";
    if (m.expires != null && m.expires <= now) return "expired";
    if (m.until - DAY <= now) return "forgetting";
    const item = boundItem(m);
    if (item) {
      const f = this.files();
      if (closedItems(f.pending).has(item.toUpperCase())) return "item closed";
      const holds = parseHolds(f.holds);
      if (holds && heldElsewhere(holds, item)) return "held elsewhere";
    }
    return "";
  }

  // 0.34.1 review round 1: from a planned stop on, a tap is turned away at once with a line to tap again in a few
  // minutes (nothing of it is done), and one already taken is counted until it is answered (drain).
  async onInteraction(it: any): Promise<string> {
    if (it?.type !== COMPONENT) return "ignored";
    const cid = String(it.data?.custom_id ?? "");
    if (!cid.startsWith("k:") && !cid.startsWith("q:")) return "ignored";   // Cain's plugin answers "perm:"
    const what = `card ${String(it?.message?.id ?? "?")} button ${cid}`;
    // PR 284 review round 1: Stop and Resume are never turned away.
    if (this.stopping && cid !== STOP && cid !== RESUME) {
      return this.tracked((async () => {
        await this.answer(it, REPLY, { content: RESTART_TAP_LINE, flags: EPHEMERAL, allowed_mentions: { parse: [] } });
        this.log("a tap came during the stop: turned away, to tap again once back");
        return "refused: restarting";
      })(), what);
    }
    return this.tracked(this.interact(it, cid), what);
  }
  private async interact(it: any, cid: string): Promise<string> {
    let refusal = "";
    try { refusal = await this.who(it); } catch (e) { refusal = "check failed"; }
    if (refusal) {
      await this.answer(it, ACK);
      this.log(`tap refused: ${refusal}`);
      return `refused: ${refusal}`;
    }
    const msgId = String(it.message?.id ?? "");
    // A card whose post never heard back may be the one he tapped: then it's up after all.
    try { if (!this.d.load().messages[msgId]) this.adoptTapped(it, msgId); }
    catch (e) {
      this.log(`couldn't record a tapped card: ${reason(e)}`);
      await this.answer(it, ACK);
      await this.ephemeral(it, DECISION_UNSAVED);
      return "unsaved";
    }
    // Stop only ever makes things safer, so it's his from any card of ours, as it shows
    // now, and it stops whatever else the card says. It never waits on a card's key.
    if (cid === STOP) {
      this.setStop(true);
      const out = await this.stopTap(it, cid, msgId);
      await this.cancelLandings();                   // after his tap is answered, within Discord's 3 seconds
      return out;
    }
    // 0.28.0: every other tap runs under its card's own key, and so does an answer from his site (siteTap): the first
    // one wins, and the one after finds the card answered. Review round 2: a tap that would wait behind another on the
    // key (an answer from his site waiting on the specialist) is deferred first, so Discord's 3 seconds never pass.
    if (this.keyLocks.has(`tap:${msgId}`) && await this.answer(it, ACK)) it.deferred = true;
    const out = await this.underKey(`tap:${msgId}`, () => this.tapLocked(it, cid, msgId));
    await this.afterTap(it);
    return out;
  }

  // What waits until a tap's key is let go: a Ship tap's landing (onQuestion).
  private landAfter = new WeakMap<object, string>();
  private async afterTap(it: any): Promise<void> {
    const land = it && typeof it === "object" ? this.landAfter.get(it) : undefined;
    if (!land) return;
    this.landAfter.delete(it);
    // A Ship from his site waits out its hold in the background, so the answers behind it aren't held up meanwhile.
    if (it.site) { void this.landShip(land).catch((e) => this.log(`a Ship from his site hit an error: ${reason(e)}`)); return; }
    await this.landShip(land);
  }

  private async tapLocked(it: any, cid: string, msgId: string): Promise<string> {
    const now = this.d.now();
    const s = this.d.load();
    const rec = s.messages[msgId];
    // Turn back on undoes his Stop, so it counts only from a card this link posted and
    // still knows as live, showing exactly what was posted. From anything else it does
    // nothing (not even on the calendar specialist's side), and while things are
    // stopped he gets a fresh notice whose button works.
    if (cid === RESUME) {
      const changed = !!rec && !rec.outcome && digest(it.message.content ?? "", it.message.components) !== rec.digest;
      // And only from a message whose labels include it: never one holding the moving Stop.
      const carries = !!rec && !!rec.buttons && (rec.labels ?? []).includes("Turn back on");
      if (!rec || rec.outcome || changed || !carries) {
        let out: string;
        if (changed) { await this.answer(it, ACK); out = "refused: card was changed after it was posted"; }
        else if (rec && !rec.outcome) { await this.answer(it, ACK); out = "refused: that message doesn't carry Turn back on"; }
        else out = await this.deadTap(it, msgId, rec ? (rec.why ?? rec.outcome ?? "done") : "not a card the link knows");
        this.log(`Turn back on refused (${out}); nothing changed`);
        if (this.stopped().stopped) await this.postToggle(`**Still stopped.** That button was on an old or changed card, so nothing changed. ${this.stopLine("stopped")}`.trim(), true);
        return out;
      }
    }
    // Component taps only ever come for the app's own messages, so one the link doesn't
    // know is an old card of ours: take its buttons off. A new one stays up: its record may be a moment away.
    if (!rec && Math.abs(now - snowflakeTime(msgId)) < NOT_YET_MS) {
      await this.answer(it, ACK);
      await this.ephemeral(it, NOT_YET_TAP);
      return "not recorded yet";
    }
    if (!rec) return this.deadTap(it, msgId, "not a card the link knows");
    // A set-up's card that is over goes to its own handler: the list of his devices says how it went.
    if (rec.outcome && !rec.enroll) return this.deadTap(it, msgId, rec.why ?? rec.outcome, rec.feedDry && rec.outcome === "replaced" ? FEED_STALE_TAP : EXPIRED_TAP);
    if (!rec.outcome && digest(it.message.content ?? "", it.message.components) !== rec.digest) {
      await this.answer(it, ACK);
      this.log("tap refused: card was changed after it was posted");
      return "refused: card was changed after it was posted";
    }
    // A tap on a grant card (second review of 0.18.0): the re-check, the grant's write and the card's consumption
    // run under one lock for its change key, so a second delivery of the tap, or a second tap, waits and then
    // finds the card used: a dead tap, nothing written.
    if (rec.grant && cid.startsWith("q:")) return this.underKey(`grant:${rec.grant.key}`, () => this.grantTapLocked(it, cid, msgId));
    // Keeper 0.1.9: his tap on the rotation card, under that card's own lock
    if (rec.rotation && cid === `${ROTATION_PREFIX}${rec.rotation.id}`) return this.underKey(`rotation:${rec.rotation.id}`, () => this.rotationTap(it, msgId));
    // Keeper 0.1.13: his tap on a drill card, under that card's own lock
    if (rec.drill && cid === `${DRILL_PREFIX}${rec.drill.mode}`) return this.underKey(`drill:${rec.drill.mode}`, () => this.drillTap(it, msgId));
    // Cain 0.35.7: his tap on the site feed's dry run card, under that card's own lock
    if (rec.feedDry && cid === `${FEED_PREFIX}${rec.feedDry.id}`) return this.underKey(`feed:${rec.feedDry.id}`, () => this.feedTap(it, msgId));
    // Keeper 0.1.15: his Clear tap on a refused-drill page, under the drill's own lock
    if (rec.drillPage?.clear && cid === DRILL_CLEAR) return this.underKey("drill:clear", () => this.drillClearTap(it, msgId));
    // Keeper 0.1.11: his tap on a retry card, under that card's own lock
    if (rec.retry && cid === `${RETRY_PREFIX}${rec.retry.attempt}`) return this.underKey(`retry:${rec.retry.attempt}`, () => this.retryTap(it, msgId));
    if (cid !== RESUME) {
      const why = this.deadReason(rec, now);
      if (why && !rec.enroll) {
        rec.outcome = why === "answered" ? "answered" : "expired"; rec.why = why;
        this.d.save(s);
        return this.deadTap(it, msgId, why);
      }
    }
    // 0.28.0: his Add it or No on the card asking whether a device may answer from his site; never the specialist's.
    // Fix-only round 3: each goes only to its own kind of card's handler, by its own prefix; a site device button on
    // any other card, or another card's button on these, is refused before any handler sees it.
    if (rec.enroll) {
      if (!cid.startsWith(ENROLL_PREFIX)) { await this.answer(it, ACK); return "refused: not this card's button"; }
      return this.enrollTap(it, cid, msgId);
    }
    if (rec.forget) {
      if (!cid.startsWith(FORGET_PREFIX) && !cid.startsWith(KEEP_PREFIX)) { await this.answer(it, ACK); return "refused: not this card's button"; }
      return this.forgetTap(it, cid, msgId);
    }
    if (siteButton(cid)) { await this.answer(it, ACK); return "refused: not this card's button"; }
    if (cid.startsWith("q:")) return this.onQuestion(it, cid, msgId);
    if (cid === RESUME) { this.setStop(false); return this.stopTap(it, cid, msgId); }
    return this.toSpecialist(it, cid, msgId);
  }

  // His tap on a grant card, under its change key's lock: the card read again from disk, as the tap before it
  // left it, then the same checks as any tap's, then his answer.
  private async grantTapLocked(it: any, cid: string, msgId: string): Promise<string> {
    const s = this.d.load();
    const rec = s.messages[msgId];
    if (!rec) return this.deadTap(it, msgId, "not a card the link knows");
    if (rec.outcome || rec.q?.used) return this.deadTap(it, msgId, rec.why ?? rec.outcome ?? "answered");
    if (digest(it.message.content ?? "", it.message.components) !== rec.digest) {
      await this.answer(it, ACK);
      this.log("tap refused: card was changed after it was posted");
      return "refused: card was changed after it was posted";
    }
    const why = this.deadReason(rec, this.d.now());
    // Its item moved to another holder or closed: his tap is told why in plain words.
    if (why === "held elsewhere" || why === "item closed")
      return this.grantRefused(it, s, msgId, why === "item closed" ? "That change's item is closed now, so this grant isn't needed"
        : "That change is being worked on by another session now, so this grant can't be written");
    if (why) {
      rec.outcome = why === "answered" ? "answered" : "expired"; rec.why = why;
      this.d.save(s);
      return this.deadTap(it, msgId, why);
    }
    return this.onQuestion(it, cid, msgId);
  }

  // Stop and Turn back on go on to the calendar specialist, whose notice says what
  // happened. If it doesn't take the tap, the notice comes from here, so the tap is
  // never silent, with the button that undoes it.
  private async stopTap(it: any, cid: string, msgId: string): Promise<string> {
    const out = await this.toSpecialist(it, cid, msgId);
    await this.retoggleMorning();
    const s = this.d.load();
    if (out !== "specialist unreachable") {
      if (s.toggle) { delete s.toggle; this.d.save(s); }
      return out;
    }
    // Owed to the specialist: the sweep sends it the moment it answers again.
    s.toggle = cid;
    this.d.save(s);
    const stopped = this.stopped().stopped;
    const line = this.stopUnsaved ? this.stopLine(stopped ? "stopped" : "resumed") : stopped ? STOPPED_ALONE : RESUMED_ALONE;
    await this.postToggle(`**${stopped ? "Stopped" : "Turned back on"}.** ${line}`, stopped);
    return out;
  }

  // His morning message's button follows where things stand: Turn back on while stopped,
  // Stop otherwise. Its record follows the edit, so his tap on it still counts.
  private async retoggleMorning(): Promise<void> {
    const want: [string, string] = this.stopped().stopped ? ["Turn back on", RESUME] : ["Stop", STOP];
    const comps = rows([[want]], "q:");
    const ids = Object.entries(this.d.load().messages)
      .filter(([, m]) => m.kind === "morning" && !m.outcome && m.buttons).map(([id]) => id);
    for (const id of ids) {
      try {
        const { dm } = await this.identity();
        const msg = await this.rest("PATCH", `/channels/${dm}/messages/${id}`, { components: comps });
        const s = this.d.load();
        if (s.messages[id]) {
          s.messages[id].digest = digest(String(msg?.content ?? ""), msg?.components ?? comps);
          s.messages[id].labels = [want[0]];
          this.d.save(s);
        }
      } catch (e) { this.log(`couldn't change the morning message's button: ${String(e).slice(0, 80)}`); }
    }
  }

  // A Stop or Turn back on the specialist didn't take: sent again until it does, as long
  // as it still matches where things stand.
  private async sendOwedToggle(): Promise<void> {
    const s = this.d.load();
    if (!s.toggle) return;
    if ((s.toggle === STOP) !== this.stopped().stopped) { delete s.toggle; this.d.save(s); return; }
    if (!(await this.d.toHarness("/press", { custom_id: s.toggle, message_id: 0 }))) return;
    const s2 = this.d.load();
    delete s2.toggle;
    this.d.save(s2);
    this.log(`the calendar specialist took the ${s.toggle === STOP ? "Stop" : "Turn back on"} it missed`);
  }

  // A notice from the link with the one button that undoes where things stand,
  // recorded so his tap on it counts.
  // repost: the same notice brought down to keep Turn back on within reach while stopped;
  // the link's older ones lose theirs, with no line (nothing happened to them).
  private async postToggle(text: string, stopped: boolean, repost = false, nonce?: string): Promise<void> {
    try {
      const button: [string, string] = stopped ? ["Turn back on", RESUME] : ["Stop", STOP];
      const words = this.ownWords("stop notice", "link", text.replace(/\s{2,}/g, " "));
      const msg = await this.post(words, rows([[button]], "q:"), nonce ? { nonce } : {});
      const s = this.d.load();
      this.remember(s, msg, { kind: "card", item: "none", question: "stop", posted: this.d.now(), expires: null, buttons: true,
        toggle: button[1], labels: [button[0]] });
      if (stopped) s.repostedAt = this.d.now();
      const older: string[] = [];
      if (repost) for (const [id, m] of Object.entries(s.messages))
        if (id !== String(msg.id) && m.toggle === RESUME && m.buttons && !m.outcome) { m.outcome = "replaced"; m.why = REPOSTED; older.push(id); }
      this.d.save(s);
      await this.retireToggles(String(msg.id));
      await this.stripAll(older);
      // Its own Stop is the one within reach now: a moving Stop placed meanwhile comes off.
      if (!stopped) void this.inStopQueue(() => this.placeStop());
    } catch (e) { this.log(`couldn't post the Stop notice: ${String(e).slice(0, 80)}`); }
  }

  // A Stop notice whose button no longer does what it says (Turn back on, once things
  // are back on) loses it, and says what changed since ("Turned back on since."). The
  // morning message keeps its own, which follows where things stand.
  private async retireToggles(keep: string): Promise<void> {
    const s = this.d.load();
    const stale = this.stopped().stopped ? STOP : RESUME;
    const old: string[] = [];
    for (const [id, m] of Object.entries(s.messages)) {
      if (id === keep || !m.buttons || m.outcome || m.kind !== "card") continue;
      const c = m.card !== undefined ? s.cards[String(m.card)] : undefined;
      const ids = m.toggle ? [m.toggle] : c && (c.kind === "stopped" || c.kind === "resumed") ? buttonIds(c.rows) : [];
      if (!ids.includes(stale)) continue;
      m.outcome = "replaced"; m.why = stale === STOP ? STOPPED_AGAIN : TURNED_ON;
      old.push(id);
    }
    if (!old.length) return;
    this.d.save(s);
    await this.stripAll(old);
  }

  // -- Stop within reach (0.10.0) -----------------------------------------------------
  // One moving Stop on the newest plain message: Cain's reply, or a notice of the link's,
  // whose last paragraph asks nothing. Never an ask, a Ship card, a specialist's card, the
  // connector notice, a Stop notice, a permission prompt or the morning message. It moves
  // only when none of the newest 5 bot messages carries a Stop (the specialist's Stop rows
  // and the morning message count), Stop first on the new message and then off the old, in
  // one queue with his Stop taps, and only when Discord is quiet: no card's outcome edit
  // waiting, no rate limit in the last minute, no unanswered move still backing off. A
  // message Discord refuses it on three times is skipped for the newest plain one within
  // reach. A strip that fails is tried again by the sweep, and an old Stop keeps working
  // meanwhile. Each move edits buttons alone, which Discord marks "(edited)". The plugin's
  // text edits leave a message's buttons alone (discord.js edit(text) sends only the
  // content), so Cain editing the message that holds it changes nothing here, unless the
  // edit makes it ask something.
  private stopChain: Promise<void> = Promise.resolve();
  private inStopQueue(job: () => Promise<void>): Promise<void> {
    const run = this.stopChain.then(job).catch((e) => this.log(`couldn't keep Stop within reach: ${reason(e)}`));
    this.stopChain = run;
    return run;
  }
  // The same, for a job whose answer (or failure) is its caller's: a notice that may carry Stop.
  private stopQueued<T>(job: () => Promise<T>): Promise<T> {
    const run = this.stopChain.then(job);
    this.stopChain = run.then(() => {}, () => {});
    return run;
  }
  whenStopPlaced(): Promise<void> { return this.stopChain; }   // for the tests

  // A message the link knows as its own (an ask, a card, a notice, the morning message):
  // never one of Cain's replies, whatever a note says. "plain" is his reply holding Stop.
  private linkPosted(s: State, id: string): boolean {
    return !!s.messages[id] && s.messages[id].kind !== "plain";
  }

  // What Cain just sent with his plugin (POST /sent, from the PostToolUse hook): his replies
  // go on his edit allowlist, the moving Stop follows, and what the safety net found reaches
  // him. An edit only says whether his reply asks something now: it never adds a message to
  // the list. background: the Stop's move isn't waited for (the route answers at once, so
  // the hook's retry never repeats a note the link already took).
  private netSeen = new Map<string, number>();       // lines /sent relayed, by digest: when (this run)
  // True the first time within a minute: the hook sends a note again when its answer is lost,
  // and each line a note brings reaches Cain once.
  private firstTime(...parts: unknown[]): boolean {
    const now = this.d.now();
    for (const [k, at] of this.netSeen) if (at < now - 60_000) this.netSeen.delete(k);
    const key = createHash("sha256").update(JSON.stringify(parts)).digest("hex");
    if (this.netSeen.has(key)) return false;
    this.netSeen.set(key, now);
    return true;
  }
  // When Cain last heard that the broker's record of what went out failed (discord/spool.ts).
  private spoolToldAt = 0;

  async sent(n: any, o: { background?: boolean } = {}): Promise<{ status: "ok"; said: string }> {
    const ids: string[] = (Array.isArray(n?.ids) ? n.ids : []).map(String).filter((x: string) => SNOWFLAKE.test(x)).slice(0, 20);
    if (!ids.length) throw new Refusal("needs the ids of what went out");
    const tool = n?.tool === "edit" ? "edit" : "reply";
    const asking = n?.question === true;
    const now = this.d.now();
    const s = this.d.load();
    const sent = s.sent ?? (s.sent = {});
    const last = ids[ids.length - 1];
    let theirs = "";                                  // an edit of a message the link posted: the reply hook was bypassed
    if (tool === "reply") {
      const mine = ids.filter((id) => !this.linkPosted(s, id));
      mine.forEach((id, i) => { sent[id] = { at: snowflakeTime(id) || now, last: i === mine.length - 1, asks: asking }; });
    } else if (this.linkPosted(s, last)) theirs = last;
    else if (sent[last]) sent[last].asks = asking;
    for (const [id, r] of Object.entries(sent)) if (r.at <= now - REMEMBER_MS) delete sent[id];
    // A reply to a message that is neither the link's nor Cain's: one of his, so he wrote then.
    const replyTo = typeof n?.reply_to === "string" && SNOWFLAKE.test(n.reply_to) ? n.reply_to : "";
    // Cain 0.29.0: the copy of a message from his site is his writing too, though the link posted it.
    const his = !!replyTo && (this.siteSaid(replyTo) || (!s.messages[replyTo] && !sent[replyTo]));
    if (his) s.hisAt = Math.max(s.hisAt ?? 0, Math.min(now, snowflakeTime(replyTo)));
    this.d.save(s);
    // Cain 0.29.0: a reply answering a message from his site joins the thread his site shows (site.ts captured).
    if (this.d.talkSent) {
      try { await this.d.talkSent({ tool, ids, ...(replyTo ? { reply_to: replyTo } : {}) }); }
      catch (e) { this.log(`couldn't add a reply to the thread on his site: ${String(e).slice(0, 80)}`); }
    }
    // A note sent again (its answer lost) is told once: the bypassed edit, and what the net found.
    // Which send it is comes from its tool call's own id (or a hash of its text): a second edit
    // of the same card is a send of its own, and is told too.
    const call = typeof n?.call === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(n.call) ? n.call : "";
    if (theirs && this.firstTime("bypassed", call, tool, ids)) {
      const m = s.messages[theirs];
      this.log(`Cain's edit changed a message the link posted (${m.kind ?? "legacy"}): the reply hook was bypassed`);
      try { this.d.report?.({ point: "sent", writer: "cain", message: theirs, hits: [], did: "bypassed: an edit of a message the link posted" }); }
      catch (e) { this.log(`couldn't log the gate's report: ${String(e).slice(0, 80)}`); }
      this.d.relay(`Your edit changed Discord message ${theirs}, ${m.kind === "notice" || m.kind === "morning" ? "a message" : "a card"} your App posted, not one of your replies: the message gate should have held it, and it's logged for a fix. Don't edit it again; if it needs setting right, say so in a new reply.`);
    }
    // His replies go out through the Discord plugin, which sets no flags. One with a link is held by
    // the reply hook (keeper.sh reply posts it with the preview off from the start); one that slipped
    // through (the hook down, say) gets the preview turned off here, right after, best effort:
    // a race with Discord's own fetch, so only a fallback.
    if (tool === "reply" && n?.links === true) void this.quietReplies(ids.filter((id) => !this.linkPosted(s, id)));
    const net = netOf(n?.net);
    if (net && this.firstTime(call, tool, ids, net)) this.d.relay(netLine(tool, last, net));
    // The broker's record of what went out failed (C1 re-check R5): Cain hears, at most every 6
    // hours, so a disk that refuses writes doesn't go unnoticed.
    const spoolProblem = typeof n?.spool_problem === "string" ? n.spool_problem.replace(/\s+/g, " ").trim().slice(0, 300) : "";
    if (spoolProblem && now - this.spoolToldAt > 6 * 3_600_000) {
      this.spoolToldAt = now;
      this.d.relay(`The Discord broker says ${spoolProblem}. Nothing to tell him the first time. If it happens again, the Pi's storage needs a look: tell Dane in one line, and keep it in PENDING until it's fixed.`);
    }
    const placing = this.inStopQueue(() => this.placeStop());
    if (!o.background) await placing;
    return { status: "ok", said: "Noted." };
  }

  async quietReplies(ids: string[]): Promise<number> {
    let done = 0;
    for (const id of ids) {
      try {
        const { dm } = await this.identity();
        // Its flags first: the flag goes onto them, never in place of them.
        const cur = await this.rest("GET", `/channels/${dm}/messages/${id}`);
        const had = Number(cur?.flags) || 0;
        if (had & SUPPRESS_EMBEDS) { done++; continue; }
        await this.rest("PATCH", `/channels/${dm}/messages/${id}`, { flags: maskFlags(had | SUPPRESS_EMBEDS) });
        done++;
      } catch (e) {
        if (/discord 429/.test(String(e))) break;
        this.log(`couldn't turn a reply's link preview off: ${String(e).slice(0, 80)}`);
      }
    }
    return done;
  }

  // Cain's replies from his transcripts (at start, and every few hours): his edit allowlist.
  // Only replies: never a message he edited, nor one the link knows as its own. Whether each
  // one asks something isn't known, so none of them holds the moving Stop.
  seedSent(ids: Iterable<string>): number {
    const now = this.d.now();
    const s = this.d.load();
    const sent = s.sent ?? (s.sent = {});
    let added = 0;
    for (const id of ids) {
      const at = SNOWFLAKE.test(id) && !sent[id] && !this.linkPosted(s, id) ? snowflakeTime(id) : 0;
      if (!at || at <= now - REMEMBER_MS) continue;
      sent[id] = { at };
      added++;
    }
    s.seeded = now;
    this.d.save(s);
    return added;
  }

  // A message the link just posted carrying Stop: it holds it now, and the one before loses
  // it at the next quiet moment (its strip is due).
  private takeStop(s: State, id: string): void {
    const old = s.stopAt;
    s.stopAt = id;
    const m = old && old !== id ? s.messages[old] : undefined;
    if (m?.buttons && !m.outcome) { m.outcome = "replaced"; m.why = MOVED; }
  }

  // The bot's messages the link knows of, newest first: its own posts and Cain's replies.
  private newestBot(s: State, n: number): string[] {
    const ids = new Set<string>(Object.keys(s.sent ?? {}));
    for (const [id, m] of Object.entries(s.messages)) if (m.kind && m.kind !== "legacy") ids.add(id);
    return [...ids].filter((id) => SNOWFLAKE.test(id)).sort((a, b) => (newerId(a, b) ? -1 : 1)).slice(0, n);
  }

  // A message known gone from his DM carries nothing.
  private carries(s: State, id: string, label: string): boolean {
    const m = s.messages[id];
    return !!m?.buttons && !m.outcome && !m.gone && (m.labels ?? []).includes(label);
  }

  // Where the moving Stop may sit (above): Cain's reply whose newest part asks nothing, or a
  // notice of the link's own that asks nothing.
  private plainOk(s: State, id: string): boolean {
    const m = s.messages[id];
    if (m?.gone) return false;
    if (m && m.kind === "notice") return m.question === "notice" && !m.asks;
    if (m && m.kind !== "plain") return false;
    const r = s.sent?.[id];
    return !!r && r.last === true && r.asks === false;
  }

  private newestPlain(s: State): string | null {
    for (const id of this.newestBot(s, Infinity)) if (this.plainOk(s, id)) return id;
    return null;
  }

  // Stop onto a message, before the one that held it loses it. False when Discord didn't take
  // it. Only Discord's own refusal of that message counts against it: a 4xx other than 404
  // (gone: never a holder again) and 429 (moves wait a minute, placeStop). After three it's
  // skipped. No answer, a timeout, a 5xx or a 401 (the bot's token, while it's being
  // changed) is Discord's trouble, never the message's: moves back off instead, 1, 2, 5,
  // then every 10 minutes, until one lands. If he tapped Stop while Discord was answering,
  // it comes straight off again (true: the move goes on, and the old holder loses its Stop
  // too).
  private holdFails = new Map<string, number>();     // Discord's refusals of Stop, by message (this run)
  private moveWait = { fails: 0, next: 0 };          // Discord didn't answer a move: how often, and when moves go on (this run)
  private skipped(id: string): boolean { return (this.holdFails.get(id) ?? 0) >= HOLD_TRIES; }
  private async hold(id: string): Promise<boolean> {
    let msg: any;
    try {
      const { dm } = await this.identity();
      msg = await this.rest("PATCH", `/channels/${dm}/messages/${id}`, { components: rows([[["Stop", STOP]]]), allowed_mentions: { parse: [] } });
    } catch (e) {
      const why = String(e);
      if (/discord 404/.test(why)) {                             // gone from his DM: never a holder again
        const s = this.d.load();
        if (s.messages[id]) s.messages[id].gone = true;
        if (s.sent?.[id]) s.sent[id].last = false;
        this.d.save(s);
      } else if (/discord 429/.test(why)) this.log(`couldn't put Stop on a message: ${reason(e)}`);
      else if (/discord 4\d\d/.test(why) && !/discord 401/.test(why)) {
        const n = (this.holdFails.get(id) ?? 0) + 1;
        this.holdFails.set(id, n);
        this.log(`Discord refused Stop on a message${n >= HOLD_TRIES ? ` (${n} times: it's skipped)` : ""}: ${reason(e)}`);
      } else {
        const n = ++this.moveWait.fails;
        const wait = MOVE_WAITS_MS[Math.min(n, MOVE_WAITS_MS.length) - 1];
        this.moveWait.next = this.d.now() + wait;
        this.log(`couldn't put Stop on a message, tried again in ${wait / 60_000} min: ${reason(e)}`);
      }
      return false;
    }
    this.holdFails.delete(id);
    this.moveWait = { fails: 0, next: 0 };
    const s = this.d.load();
    const was = s.messages[id];
    if (was) {
      Object.assign(was, { buttons: true, labels: ["Stop"], digest: digest(String(msg?.content ?? ""), msg?.components ?? []) });
      delete was.outcome; delete was.why; delete was.off;
    } else this.remember(s, msg?.id ? msg : { id }, { kind: "plain", item: "none", question: "plain", posted: snowflakeTime(id),
      expires: null, buttons: true, labels: ["Stop"] });
    s.stopAt = id;
    this.d.save(s);
    if (this.stopped().stopped) { await this.unhold(id, MOVED); return true; }
    this.log("Stop moved to the newest plain message");
    return true;
  }

  // Stop off a message: buttons only, no line.
  private async unhold(id: string, why: string): Promise<void> {
    const s = this.d.load();
    const m = s.messages[id];
    if (s.stopAt === id) delete s.stopAt;
    if (m?.buttons && !m.outcome) { m.outcome = "replaced"; m.why = why; }
    this.d.save(s);
    await this.strip(id);
  }

  private pendingSince = new Map<string, number>();   // outcome edits waiting, by message: since when (this run)
  private async placeStop(): Promise<void> {
    if (!this.d.stop) return;                                  // no Stop state to follow
    const now = this.d.now();
    if (now - this.limitedAt < QUIET_MS) return;               // Discord rate-limited the link just now
    const s = this.d.load();
    // A card's outcome edit goes first; the moving Stop's own strips are part of a move. One
    // that has failed for 10 minutes stops holding moves up (the sweep keeps trying it).
    const pending = Object.entries(s.messages).filter(([, m]) => m.buttons && m.outcome && m.why !== MOVED && m.why !== REPOSTED).map(([id]) => id);
    for (const id of [...this.pendingSince.keys()]) if (!pending.includes(id)) this.pendingSince.delete(id);
    for (const id of pending) if (!this.pendingSince.has(id)) this.pendingSince.set(id, now);
    if (pending.some((id) => now - this.pendingSince.get(id)! < 10 * 60_000)) return;
    const holder = s.stopAt && this.carries(s, s.stopAt, "Stop") ? s.stopAt : null;
    const st = this.stopped();
    if (st.stopped) {
      // Turn back on stays within reach however it's stopped: his tap, a Stop that couldn't
      // be saved, or a Stop state that can't be read (no time: it's posted at once).
      this.moveWait = { fails: 0, next: 0 };                   // no move is pending while stopped
      if (holder) await this.unhold(holder, MOVED);
      await this.keepResumeInReach(st.at ?? this.changed?.at ?? 0);
      return;
    }
    const reach = this.newestBot(s, STOP_REACH), newest = this.newestPlain(s);
    // Refusals are kept only for what Stop could still go to: the messages within reach, and
    // the newest plain one.
    for (const id of [...this.holdFails.keys()]) if (id !== newest && !reach.includes(id)) this.holdFails.delete(id);
    // His Stop or Turn back on notice carries a Stop of its own: newer than the moving one and
    // within reach, it's the one, and the moving Stop comes off (one Stop after Turn back on).
    if (holder && reach.some((id) => id !== holder && newerId(id, holder) && this.stopNotice(s, id) && this.carries(s, id, "Stop"))) {
      this.moveWait = { fails: 0, next: 0 };
      await this.unhold(holder, MOVED);
      return;
    }
    const holderOk = !!holder && this.plainOk(s, holder);
    const within = reach.some((id) => this.carries(s, id, "Stop") && (id !== holder || holderOk));
    let target = within ? null : newest;
    // Discord refused the newest plain message three times: the newest plain one within reach
    // that it hasn't refused instead. None, and Stop stays where it is: nothing is posted for it.
    if (target && this.skipped(target)) target = reach.find((id) => this.plainOk(s, id) && !this.skipped(id)) ?? null;
    // No move pending: the waits after an unanswered move start over at the next one.
    if (!target || target === holder) this.moveWait = { fails: 0, next: 0 };
    if (target && target !== holder) {
      if (now < this.moveWait.next) return;                    // Discord didn't answer the last move: waiting
      if (!(await this.hold(target))) return;
      if (holder) await this.unhold(holder, MOVED);
      if (!this.stopped().stopped) await this.retireNoticeStops(target);
    } else if (holder && !holderOk) await this.unhold(holder, MOVED);   // it asks something now
  }

  // A Stop or Turn back on notice's own Stop (after Turn back on), out of reach now that the
  // moving Stop is on a newer message: it comes off too, buttons only, with no line, so one
  // Stop shows. The morning message and the specialist's other cards keep theirs.
  private async retireNoticeStops(keep: string): Promise<void> {
    const s = this.d.load();
    const old: string[] = [];
    for (const [id, m] of Object.entries(s.messages)) {
      if (id === keep || !newerId(keep, id) || !this.stopNotice(s, id) || !this.carries(s, id, "Stop")) continue;
      if ((m.labels ?? []).some((l) => l !== "Stop")) continue;   // a button of another kind stays, and so does its row
      m.outcome = "replaced"; m.why = MOVED;
      old.push(id);
    }
    if (!old.length) return;
    this.d.save(s);
    await this.stripAll(old);
  }

  // His Stop or Turn back on notice: the link's own, or the calendar specialist's.
  private stopNotice(s: State, id: string): boolean {
    const m = s.messages[id];
    if (!m) return false;
    if (m.toggle) return true;
    const c = m.card !== undefined ? s.cards[String(m.card)] : undefined;
    return !!c && (c.kind === "stopped" || c.kind === "resumed");
  }

  // While stopped, Turn back on stays within reach: when neither the morning message nor a
  // Stopped notice carrying it is one of the newest 2 bot messages, the link's Stopped
  // notice is posted again. While one is up somewhere, at most hourly (from his Stop, or the
  // last one), or once he has written since, 10 minutes at least after the last re-post:
  // never every few messages. While none is up anywhere (its notice failed to post, or the
  // message is known gone), on each pass until one is, once his Stop's own notice has had a
  // minute to land.
  private async keepResumeInReach(since: number): Promise<void> {
    const s = this.d.load(), now = this.d.now();
    if (this.newestBot(s, RESUME_REACH).some((id) => this.carries(s, id, "Turn back on"))) return;
    const shown = Object.values(s.messages).filter((m) => m.buttons && !m.outcome && !m.gone && (m.labels ?? []).includes("Turn back on"));
    if (shown.length) {
      const last = Math.max(since, s.repostedAt ?? 0, ...shown.map((m) => m.posted ?? 0));
      const wrote = (s.hisAt ?? 0) > last && now - (s.repostedAt ?? 0) >= REPOST_GAP_MS;
      if (now - last < HOUR && !wrote) return;
    } else if (now - since < RESUME_GRACE_MS) return;
    // The same words and nonce until one is recorded: a post whose answer was lost isn't made twice.
    await this.postToggle(STILL_STOPPED, true, true, stableNonce("still stopped", String(since), String(s.repostedAt ?? 0)));
  }

  private async toSpecialist(it: any, cid: string, msgId: string): Promise<string> {
    if (it?.site) return this.siteToSpecialist(it, cid, msgId);
    await this.answer(it, ACK);
    const card = this.cardOf(msgId);
    const ok = await this.d.toHarness("/press", {
      id: String(it.id), token: String(it.token), app: String(it.application_id ?? ""),
      custom_id: cid, message_id: card ?? 0,
    });
    if (!ok) this.log("the calendar specialist didn't take a tap");
    return ok ? "to specialist" : "specialist unreachable";
  }

  // A tap on a card that stopped mattering: the card shows what happened, loses its
  // buttons in place, and he's told, to him alone, that nothing was done.
  private async deadTap(it: any, msgId: string, why: string, say: string = EXPIRED_TAP): Promise<string> {
    const rec = this.d.load().messages[msgId];
    const line = outcomeLine(rec);
    const content = String(it.message?.content ?? "");
    const shown = line ? withLine(content, line) : content;
    const ok = await this.answer(it, UPDATE, { content: shown, components: [], allowed_mentions: { parse: [] } });
    const s = this.d.load();
    const r = s.messages[msgId] ?? (s.messages[msgId] = { digest: "", until: this.d.now() + REMEMBER_MS,
      kind: "legacy", item: "none", posted: snowflakeTime(msgId) || undefined });
    r.outcome ??= "expired"; r.why ??= why;
    if (r.q) r.q.used = true;
    r.buttons = !ok;                                     // the sweep tries again if Discord didn't take it
    if (ok) { r.digest = digest(shown, []); r.off = this.d.now(); }
    if (!r.labels) r.labels = labelsOf(it.message?.components);
    this.d.save(s);
    await this.ephemeral(it, say === EXPIRED_TAP && r.outcome === "answered" ? ANSWERED_TAP : say);
    this.log(`tap on a card that stopped mattering (${why}): answered in place`);
    return `dead: ${why}`;
  }

  // A token for his Ship tap on this pull request and head, or null (no key, or it failed).
  private signFor(ship: { pr: string; head: string }): string | null {
    const claim = claimFor(ship.pr, ship.head, this.d.now());
    if (!claim || !this.d.signShip) return null;
    try { return this.d.signShip(claim); }
    catch (e) { this.log(`couldn't sign a Ship tap: ${String(e).slice(0, 80)}`); return null; }
  }

  // His "Ship it with that risk" while the rollback isn't armed (round 2): the change is recorded as
  // held, with that reason, on the guard's log (the holds Cain lists on the open list), and Cain's line
  // says so. Read again at the tap, so a rollback armed since the card went up holds nothing.
  // Round 3: written once. When his answer was already kept (a tap retried after a crash), no second
  // line: one is written only when the log doesn't have it yet (hasHold), and none when that can't be told.
  private heldForRollback(m: Shown, existed = false): string {
    const dec = m.decision!;
    let a: { armed: boolean; why: string };
    try { a = armedFor(null, this.d.armed?.() ?? null); } catch (e) { a = { armed: false, why: `the keeper's rollback record can't be read` }; }
    if (a.armed) return "";
    const what = `${dec.key}${dec.pr ? ` (${dec.pr})` : ""}`;
    const why = `held: he chose to ship it with the risk named, but ${a.why}, so a Ship card is refused until a release arms it`;
    let logged = true;
    let write = true;
    if (existed) { try { write = this.d.hasHold ? !this.d.hasHold("review-cap", what) : false; } catch { write = false; } }
    if (write) {
      try { this.d.holdLog?.(holdLine(new Date(this.d.now()), "review-cap", what, why)); if (!this.d.holdLog) logged = false; }
      catch (e) { logged = false; this.log(`couldn't record the hold for ${dec.key}: ${String(e).slice(0, 80)}`); }
    }
    return ` It's recorded as held, not shippable yet: ${a.why}, so a Ship card for it is refused until a release arms the rollback.${logged
      ? " It's on the guard's log: list it on the open list as held." : " The hold couldn't be written to the guard's log: list it as held yourself, and log a Build item."}`;
  }

  // site (0.28.0): he answered from his site, signed by one of his own devices, not by a tap in Discord.
  private tapLine(m: Shown, label: string, msgId: string, site = false): string {
    const where = `(Discord message ${msgId}; its card shows his answer. If it needs words from you, reply with reply_to ${msgId})`;
    const tapped = site ? `Dane answered "${label}" from his site` : `Dane tapped "${label}"`;
    if (m.kind === "ship" && m.ship)
      return `${tapped} on your Ship card${m.item && m.item !== "none" ? ` for ${m.item}` : ""}: ${m.ship.pr} at head ${m.ship.head} ${where}`;
    const what = about(m.item, m.question);
    return `${tapped} on your question${what ? ` ${what}` : ""}: "${m.q?.q ?? ""}" ${where}`;
  }

  private async onQuestion(it: any, cid: string, msgId: string): Promise<string> {
    let s = this.d.load();
    let m = s.messages[msgId];
    let q = m?.q;
    const i = Number(cid.split(":")[2]);
    if (!m || !q || q.used || !(i >= 0 && i < q.options.length)) return this.deadTap(it, msgId, "answered");
    const tapped = q.options[i];
    // Cain 0.19.1: a cap decision card, or a grant card from before 0.19.1 (no words of his), still up is retired: his
    // tap writes nothing. Cain 0.30.3: a grant card carrying his words asking is live, and goes on below.
    if (m.decision || (m.grant && !hasAsk(m.grant))) return this.retiredTap(it, s, msgId, m.grant ? "grant" : "decision", tapped);
    // His Grant tap (second review of 0.18.0): under the change key's lock (onInteraction), everything is checked
    // again first, the head read from GitHub included; then the state is read afresh for the write and the card.
    if (m.grant && tapped !== GRANT_NO) {
      const block = await this.grantBlock(m.grant, m.item);
      if (block?.retry) return this.grantRetryTap(it, m.grant, block.line);
      s = this.d.load(); m = s.messages[msgId]; q = m?.q;
      if (!m || !q || q.used || m.outcome) return this.deadTap(it, msgId, "answered");
      if (block) return this.grantRefused(it, s, msgId, block.line, tapped);
    }
    let label = tapped;
    // His decision at the review-round cap (0.16.0) is kept before anything else, for the Ship card.
    // Round 2: kept durably first, and only then is the card marked used. If it can't be kept, the card
    // stays tappable and he's told, in one plain line to him alone, that his answer wasn't saved.
    // Round 3: the stored record drives everything. After a crash between the write and the card's mark,
    // a tap of the other choice finds his first answer kept: the card says "Already answered: <it>", the
    // relay carries it, and no second hold line is written.
    let heldNote = "", already = false;
    if (m.decision) {
      let kept: { choice: string; at: number; existed: boolean } | void;
      try {
        if (!this.d.decided) throw new DecisionsUnsaved("the link has nowhere to keep it");
        kept = this.d.decided(m.decision.id, tapped, this.d.now());
      } catch (e) {
        this.log(`couldn't keep his decision at the review cap; the card stays up: ${String(e).slice(0, 120)}`);
        await this.answer(it, ACK);
        await this.ephemeral(it, DECISION_UNSAVED);
        return "unsaved";
      }
      const existed = !!kept && kept.existed;
      if (kept && q.options.includes(kept.choice)) label = kept.choice;
      already = label !== tapped;
      if (already) this.log(`his decision for ${m.decision.key} was already kept as "${label}"; a later tap of "${tapped}" changes nothing`);
      if (label === RISK) heldNote = this.heldForRollback(m, existed);
    }
    let replaced: string[] = [];
    if (m.grant) {
      const done = await this.grantTap(it, s, m, msgId, tapped);
      if (done === "unsaved") return "unsaved";
      heldNote = done.note; replaced = done.replaced;
    }
    const before = JSON.parse(JSON.stringify(m)) as Shown;   // review round 2: a site Ship that can't be shown is put back
    q.used = true; m.outcome = "answered"; m.label = label; m.why = "answered";
    // His Ship tap lands it in main, unless everything is stopped. Cain hears how it
    // went once it's settled, with the Ship token when it's in main.
    const site = !!it.site;
    let shown = already ? `Already answered: ${label}` : site ? siteLine(label) : `You answered: ${label}`, extra = "", landing = false;
    if (already) extra = " His first answer stands: it was kept before the link restarted, and a later tap of the other choice changed nothing.";
    const words = String(it.message.content ?? "");
    let said: Pressed["said"] = { state: "applied", why: null };
    if (m.kind === "ship" && m.ship && label === "Ship") {
      if (this.stopped().stopped) {
        said = { state: "refused", why: "everything is stopped" };
        shown = "You tapped Ship, but everything is stopped, so nothing shipped.";
        extra = " Everything is stopped, so nothing lands in main and there's no Ship token: after he taps Turn back on, ask again with a new Ship card.";
      } else if (!this.d.land) {
        said = { state: "refused", why: "shipping is down" };
        shown = "You tapped Ship, but shipping is down right now, so nothing shipped.";
        extra = " The link has no deploy key, so nothing can land in main: tell him in one line that shipping is down, and log it as a Build item.";
      } else if (site) {
        // 0.28.0: Ship from his site. Its line goes on the card first; it lands only after a 30-second hold that a Stop
        // voids, and its time is the answer's own (signed on his device, never later than it reached the Pi), so a
        // Stop since then voids it too. Review round 2: the hold starts only once the card's edit and his own line
        // went (siteShipShown); until then it can't land (landShip), and how his answer went isn't known.
        said = undefined;
        shown = SITE_SHIP_LINE;
        m.shipping = { state: "landing", at: it.site.at, text: words, line: SITE_SHIP_LINE, edited: false, site: true, told: false };
        landing = true;
      } else {
        shown = LANDING_LINE;
        m.shipping = { state: "landing", at: this.d.now(), text: words, line: LANDING_LINE, edited: false };
        landing = true;
      }
    }
    const content = withLine(words, shown);
    m.digest = digest(content, []);
    if (site) m.sitePress = { nonce: it.site.nonce, at: this.d.now(), ...(said ? { said } : {}) };
    if (!landing) m.owed = this.tapLine(m, label, msgId, site) + extra + heldNote;
    this.d.save(s);
    // Cain hears it the moment it's saved as answered: if the link stopped now, a tap
    // can't be marked answered and never reach him. A landing tells him when it settles
    // (the sweep settles one the link was cut off from).
    this.payCain(msgId);
    if (landing && site) return this.siteShipShown(it, msgId, before, content);
    const ok = await this.answer(it, UPDATE, { content, components: [], allowed_mentions: { parse: [] } });
    if (ok) {
      const s2 = this.d.load();
      const m2 = s2.messages[msgId];
      if (m2) { m2.buttons = false; m2.off = this.d.now(); if (m2.shipping?.line === LANDING_LINE || m2.shipping?.line === SITE_SHIP_LINE) m2.shipping.edited = true; this.d.save(s2); }
    }
    if (replaced.length) await this.stripAll(replaced);
    if (m.kind === "ask") await this.releaseHeld();
    // 0.28.0: the landing runs once the tap's key is let go (onInteraction, siteTap), so a second tap on the card is
    // answered at once, as before.
    if (landing) this.landAfter.set(it, msgId);
    return "to Cain";
  }

  // Review round 2: a Ship from his site, shown before anything can land. The card's edit carrying SITE_SHIP_LINE is
  // tried up to SITE_SHOW_TRIES times; then his own line, a new DM message that notifies him (with Stop on it while
  // nothing is stopped), the backstop against a tap swapped on its way. Only with both done does the 30-second hold
  // start. If the edit can't be made, nothing lands: the card's record is put back as it was (Discord never took the
  // edit) and the answer is refused. If his line can't go, the card is put back on Discord too; one that can't be
  // put back is settled as not landed, saying why, so a card never shows a landing that isn't coming.
  private siteShowing = new Set<string>();   // site Ships being shown now: the sweep leaves them be (retryLandings)
  private async siteShipShown(it: any, msgId: string, before: Shown, content: string): Promise<string> {
    this.siteShowing.add(msgId);
    try { return await this.siteShipShowing(it, msgId, before, content); }
    finally { this.siteShowing.delete(msgId); }
  }
  private async siteShipShowing(it: any, msgId: string, before: Shown, content: string): Promise<string> {
    const pause = () => new Promise((ok) => setTimeout(ok, this.d.siteRetryMs ?? 1_000));
    const tries = async (fn: () => Promise<boolean>): Promise<boolean> => {
      for (let i = 0; i < SITE_SHOW_TRIES; i++) { if (i) await pause(); if (await fn()) return true; }
      return false;
    };
    // The card as it was, with that this answer was refused and why, in one save. One a Stop ended meanwhile stays ended.
    const putBack = (why: string): boolean => {
      const s = this.d.load(), m = s.messages[msgId], open = m?.shipping?.state === "landing";
      if (open) s.messages[msgId] = { ...before, sitePress: { ...m.sitePress!, said: { state: "refused", why } } };
      else if (m?.shipping) m.shipping.edited = false;   // its line goes on the card again
      this.d.save(s);
      return open;
    };
    const edited = await tries(() => this.answer(it, UPDATE, { content, components: [], allowed_mentions: { parse: [] } }));
    if (!edited) {
      const why = "home couldn't show your Ship tap on the card in Discord, so it didn't land";
      if (!putBack(why)) return "to Cain";
      this.log("a Ship from his site couldn't be shown on its card, so it won't land; the card is as it was");
      await this.ephemeral(it, why);
      return "refused: the Ship card couldn't be edited";
    }
    let s = this.d.load();
    let m = s.messages[msgId];
    if (m?.shipping?.state === "landing") { m.buttons = false; m.off = this.d.now(); m.shipping.edited = true; this.d.save(s); }
    const told = await tries(async () => {
      try { await this.notice(SITE_SHIP_LINE); return true; }
      catch (e) { this.log(`couldn't post the line about a Ship from his site: ${reason(e)}`); return false; }
    });
    if (!told) {
      if (this.d.load().messages[msgId]?.shipping?.state !== "landing") return "to Cain";
      const why = "home couldn't tell you in Discord about your Ship tap, so it didn't land";
      const { dm } = await this.identity();
      let back = false;
      try {
        await this.rest("PATCH", `/channels/${dm}/messages/${msgId}`, { content: String(it.message?.content ?? ""),
          components: it.message?.components ?? [], allowed_mentions: { parse: [] } });
        back = true;
      } catch (e) { this.log(`couldn't put a Ship card back after its line didn't go: ${reason(e)}`); }
      if (back) {
        if (!putBack(why)) return "to Cain";
        this.log("a Ship from his site couldn't be told to him in Discord, so it won't land; the card is back as it was");
      } else {
        await this.settleLanding(msgId, { ok: false, why: "home couldn't tell you in Discord first", again: false });
      }
      await this.ephemeral(it, why);
      return "refused: the line about the Ship tap couldn't go";
    }
    s = this.d.load();
    m = s.messages[msgId];
    if (m?.shipping?.state !== "landing") return "to Cain";   // a Stop came meanwhile and settled it
    const hold = this.d.now() + (this.d.siteHoldMs ?? SITE_HOLD_MS);
    m.shipping = { ...m.shipping, told: true, hold, next: hold };
    if (m.sitePress) m.sitePress.said = { state: "applied", why: null };
    this.d.save(s);
    this.landAfter.set(it, msgId);
    return "to Cain";
  }

  // -- landing his Ship tap in main (merge.ts) ------------------------------------
  // One at a time: a second tap waits for the first to settle.
  private landingNow = new Set<string>();
  private landChain: Promise<unknown> = Promise.resolve();

  // His tap stops counting once he taps Stop, and stays void after he turns things back
  // on: the Stop state's time is when it last changed. Only a later tap counts again.
  private voided(tapped: number): boolean {
    const st = this.stopped();
    return st.stopped || (st.at !== null && st.at > tapped);
  }

  // Work on a landing goes in line behind the one before it, and the card is marked as
  // under way meanwhile, so nothing else starts on it.
  private queue(msgId: string, job: () => Promise<void>): Promise<void> {
    this.landingNow.add(msgId);
    const run = this.landChain.then(job).finally(() => this.landingNow.delete(msgId));
    this.landChain = run.catch(() => {});
    return run;
  }

  // Settles once every landing in line now has (for the tests; the sweep never waits).
  whenLanded(): Promise<void> { return this.landChain.then(() => {}); }

  private landShip(msgId: string): Promise<void> {
    return this.queue(msgId, async () => {
      let m = this.d.load().messages[msgId];
      if (!m?.ship || m.shipping?.state !== "landing") return;
      // Review round 2: a Ship from his site lands only once its card showed it and his own line went (siteShipShown);
      // one cut off before both (a restart) is not landed, said on the card.
      if (m.shipping.site && !m.shipping.told) {
        await this.settleLanding(msgId, { ok: false, why: "home couldn't show your Ship tap in Discord first", again: false });
        return;
      }
      // 0.28.0: a Ship from his site waits out its hold first; a Stop meanwhile voids it (checked right after).
      const hold = m.shipping.hold;
      if (hold && hold > this.d.now()) {
        await new Promise((ok) => setTimeout(ok, Math.min(hold - this.d.now(), SITE_HOLD_MS)));
        m = this.d.load().messages[msgId];
        if (!m?.ship || m.shipping?.state !== "landing") return;
      }
      const tapped = m.shipping.at;
      let r: Landed;
      if (this.voided(tapped)) r = STOPPED_FIRST;
      else {
        const reviewed = m.ship.reviewed;
        // A step added after the review: the reviews are read again at the tap, so a reject recorded since the card stops it.
        // Reviews that can't be read right now are tried again; an unclean one, or a cut check, is final.
        const clean = (): Unclean | null => {
          const list = this.published(), why = list && uncleanOf(list, reviewed!);
          return !list ? { why: "its reviews can't be read right now, and it adds a version step no review saw", again: true } : why ? { why, again: false } : null;
        };
        try { r = await this.d.land!({ pr: m.ship.pr, head: m.ship.head, ...(reviewed ? { reviewed, clean } : {}), stopped: () => this.voided(tapped) }); }
        catch (e) { r = { ok: false, why: `the link hit an error (${String(e).slice(0, 80)})`, again: true }; }
      }
      await this.settleLanding(msgId, r);
    });
  }

  // How his Ship tap went: on its card, and to Cain once. In main, it's signed for the
  // install, unless a Stop came since his tap (then a new tap installs it). While GitHub
  // doesn't answer, or its checks are still running, it's tried again (the sweep), for
  // up to 2 hours after his tap, and his card says what it waits on.
  private async settleLanding(msgId: string, r: Landed): Promise<void> {
    const s = this.d.load();
    const m = s.messages[msgId];
    if (!m?.ship || m.shipping?.state !== "landing") return;
    const now = this.d.now();
    const tapped = m.shipping.at;
    const words = m.shipping.text;
    const tap = this.tapLine(m, "Ship", msgId, !!m.shipping.site);
    if (!r.ok && (r.stopped || this.voided(tapped))) r = STOPPED_FIRST;   // a Stop since his tap ends it, even one undone since
    // Its lines on his card are the link's own words, fixed (a reason can come from GitHub).
    const own = (t: string) => this.words("ship line", "link", t, { rules: AT.link }).text;
    if (!r.ok && r.again && now - tapped < LANDING_TRY_MS) {
      const tries = (m.shipping.tries ?? 0) + 1;
      const waiting = own(`You tapped Ship. Waiting: ${r.why}. It lands by itself as soon as it can.`);
      const changed = m.shipping.line !== waiting;
      m.shipping = { ...m.shipping, tries, next: now + Math.min(15, 2 ** tries) * 60_000, why: r.why,
        ...(changed ? { line: waiting, edited: false } : {}) };
      m.digest = digest(withLine(words, waiting), []);
      this.d.save(s);
      this.log(`his Ship tap is waiting (${r.why}); trying again`);
      if (tries === 1)
        this.d.relay(`${tap} It can't land yet (${r.why}), so the link keeps trying for up to 2 hours and lands it by itself; you'll hear when it settles. Nothing to tell him: his card says so.`);
      if (changed) await this.showLanding(msgId);
      return;
    }
    let shown: string, line: string;
    if (r.ok) {
      const stopped = this.stopped().stopped, voided = this.voided(tapped), late = now - tapped >= LANDING_TRY_MS;
      const token = voided || late ? null : this.signFor(m.ship);
      shown = `Shipped: it's in main as of ${clockTime(now, this.d.tz)}. ${stopped ? "Installing it waits until you turn things back on."
        : voided ? "Installing it needs your tap again, since you tapped Stop meanwhile."
        : late ? "Installing it needs your tap again, since your tap is over 2 hours old."
        : token ? "Installing it is next." : "Installing it is down right now, so it isn't installed yet."}`;
      line = `${tap} The link landed it: main has that commit now${r.already ? " (it was there already)" : ""}.` + (voided || late
        ? ` There's no Ship token, ${voided ? "since he tapped Stop after his Ship tap" : "since his tap is over 2 hours old"}, so it isn't installed: ${stopped ? "once he taps Turn back on, " : ""}show a new Ship card for the same pull request and head, and his tap on it gives the token to install it.`
        : token
          ? ` Ship token: ${token} (good for 2 hours): start the Ship job now to install it, with that token in its text as it is.`
          : " The link has no Ship key, so there's no Ship token and the install run will be refused: tell him in one line that it's in main but installing is down, and log a Build item.");
      m.shipping = { state: "landed", at: now, text: words, line: shown, edited: false };
    } else if (r.stopped) {
      shown = "You tapped Ship, but Stop came before it landed, so nothing shipped.";
      line = `${tap} The link didn't land it: his Stop came first. Nothing changed in main, and there's no Ship token. Once nothing is stopped, ask again with a new Ship card.`;
      m.shipping = { state: "not landed", at: now, text: words, why: r.why, line: shown, edited: false };
    } else {
      const waited = r.again ? ", for 2 hours" : "";
      shown = own(`Not shipped: ${r.why}${waited}. Nothing changed in main.`);
      line = `${tap} The link didn't land it: ${r.why}${waited}. Nothing changed in main, and there's no Ship token. Tell him in one line, as a reply to the card, what happens next.`;
      m.shipping = { state: "not landed", at: now, text: words, why: r.why, line: shown, edited: false };
    }
    // Ended before his answer had a word: this is its word. One he was told of went in, whatever came of it after.
    if (m.sitePress && !m.sitePress.said) m.sitePress.said = r.ok ? { state: "applied", why: null } : { state: "refused", why: r.why };
    m.digest = digest(withLine(words, shown), []);
    m.owed = line;
    this.d.save(s);
    this.payCain(msgId);
    this.log(r.ok ? `his Ship tap landed ${m.ship.pr} in main` : `his Ship tap didn't land ${m.ship.pr}: ${r.why}`);
    await this.showLanding(msgId);
  }

  // His card as the landing last left it, with no buttons. Edited with the bot's own key,
  // so it works long after his tap; one that didn't take is edited again by the sweep.
  private async showLanding(msgId: string): Promise<void> {
    const sh = this.d.load().messages[msgId]?.shipping;
    if (!sh?.line) return;
    let done = false;
    try {
      const { dm } = await this.identity();
      await this.rest("PATCH", `/channels/${dm}/messages/${msgId}`,
        { content: withLine(sh.text, sh.line), components: [], allowed_mentions: { parse: [] } });
      done = true;
    } catch (e) {
      if (/discord 404/.test(String(e))) done = true;   // the message is gone: nothing left to edit
      else this.log(`couldn't show on his Ship card how it's going: ${String(e).slice(0, 80)}`);
    }
    if (!done) return;
    const s = this.d.load();
    const m = s.messages[msgId];
    if (m?.shipping?.line === sh.line) { m.shipping.edited = true; if (m.buttons) m.off = this.d.now(); m.buttons = false; this.d.save(s); }
  }

  // Landings due another try: one that can't land yet, and one the link was cut off from
  // (a restart). Each try starts by reading main, so one that landed is settled as landed.
  // A Stop since his tap ends it. Over 2 hours after his tap nothing is pushed any more:
  // main alone says whether it landed. The tries go in line and the sweep doesn't wait
  // for them, so other cards keep moving while GitHub is slow.
  private async retryLandings(): Promise<void> {
    const now = this.d.now();
    for (const [id, m] of Object.entries(this.d.load().messages)) {
      const sh = m.shipping;
      if (!sh || !m.ship || this.landingNow.has(id) || this.siteShowing.has(id)) continue;
      // Review round 2: a Ship from his site that was never both shown on its card and told to him (cut off by a
      // restart) never lands, and its card says so; one being shown now (siteShipShown) is skipped above.
      if (sh.site && sh.state === "landing" && !sh.told) {
        await this.settleLanding(id, { ok: false, why: "home couldn't show your Ship tap in Discord first", again: false });
        continue;
      }
      if (sh.edited === false && now - sh.at < DAY) await this.showLanding(id);
      if (sh.state !== "landing") continue;
      if (this.voided(sh.at)) { await this.settleLanding(id, STOPPED_FIRST); continue; }
      if ((sh.next ?? sh.at + LANDING_STALE_MS) > now) continue;
      if (now - sh.at >= LANDING_TRY_MS) {
        const ship = m.ship, why = sh.why;
        void this.queue(id, async () => {
          const inMain = this.d.landed ? await this.d.landed(ship).catch(() => null) : null;
          if (inMain === true) await this.settleLanding(id, { ok: true, already: true });
          else if (inMain === false) await this.settleLanding(id, { ok: false, why: `it couldn't land within 2 hours of the tap${why ? `: ${why}` : ""}`, again: false });
        });                                          // can't tell: the next sweep looks again
        continue;
      }
      if (!this.d.land) { await this.settleLanding(id, { ok: false, why: "the link has no deploy key now", again: false }); continue; }
      void this.landShip(id);
    }
  }

  // His Stop ends every landing still waiting; one under way checks again right before
  // its push, and says whether it landed first.
  private async cancelLandings(): Promise<void> {
    for (const [id, m] of Object.entries(this.d.load().messages))
      if (m.shipping?.state === "landing" && !this.landingNow.has(id)) await this.settleLanding(id, STOPPED_FIRST);
  }

  // Once a day: does GitHub still know the link's deploy key? A key added with an OAuth
  // app's token goes when that token is revoked, and then no Ship tap can land. Cain
  // hears it once, with what fixes it, and again once it's back. No answer is asked
  // again in an hour; two days of none, and Cain hears that too.
  private async checkKey(): Promise<void> {
    if (!this.d.keyKnown) return;
    const now = this.d.now();
    const s = this.d.load();
    if (!s.key) { s.key = { checked: now }; this.d.save(s); return; }   // the first look is a day after the key is in use
    if (s.key.checked + KEY_CHECK_MS > now) return;
    const said = await this.d.keyKnown().catch(() => null);
    const s2 = this.d.load();
    const k = s2.key ?? { checked: now };
    if (said === null) {
      const since = k.unanswered ?? now;
      const tell = now - since >= 2 * DAY && !k.toldUnanswered;
      s2.key = { ...k, checked: now - KEY_CHECK_MS + HOUR, unanswered: since, ...(tell ? { toldUnanswered: true } : {}) };
      this.d.save(s2);
      if (tell) this.d.relay("The link hasn't reached GitHub over SSH for 2 days (port 22 blocked, or GitHub down), so his Ship taps may not land. Nothing for him to do yet; if it's still so tomorrow, tell him in one line and keep it in PENDING.");
      return;
    }
    const bad = said !== "known", was = k.refused === true;
    s2.key = { checked: now, refused: bad };
    this.d.save(s2);
    if (bad && !was) {
      this.log(said === "host key" ? "GitHub's SSH host key isn't one the link knows" : "GitHub doesn't know the deploy key any more");
      this.d.relay(said === "host key"
        ? "GitHub's SSH host key isn't one the link knows (a change on GitHub's side, or something in between), so the link won't land anything there. A laptop session checks GitHub's published keys and updates the pinned ones in a new release. Tell him in one line that shipping is down until then."
        : "GitHub no longer knows the link's deploy key, so his Ship taps can't land anything in main. A laptop session at his PC adds it again (its public half is in the add-on's log; RELEASING.md, If the deploy key is remade). Tell him in one line that shipping is down until then, and keep it in PENDING marked \"At his PC\".");
    } else if (!bad && was) {
      this.d.relay("GitHub knows the link's deploy key again: his Ship taps land again. Nothing to tell him unless he's waiting on it.");
    }
  }

  // -- answers from his site (0.28.0, site.ts) -------------------------------------------------------------------
  // site.ts has already checked the answer's envelope, its device, its signature or passkey, its time and its nonce.
  // Here, under the card's tap key (the same one his Discord tap takes, so the first wins): the card exists and is
  // open, rev is the keyed tag of its digest now, the choice is on it with that label, a strong choice came with his
  // passkey, and no Stop or Turn back on came after the answer was made. Then the card is read fresh from Discord and
  // the answer goes through the same path as his tap there (tapLocked), as a synthetic interaction marked `site`.
  async siteTap(a: { card: string; rev: string; revOf: (digest: string) => string; choice: number; label: string;
      strong: boolean; nonce: string; id: number; at: number }): Promise<SiteVerdict> {
    // 0.34.1: during a planned stop nothing from his site is taken either; the card stays open for after. Review round 2
    // of PR 284: but Stop and Turn back on are, as on Discord, so the chosen id is looked at first.
    if (this.stopping) {
      const chosen = siteChoices(this.d.load(), a.card, this.d.now())?.choices[a.choice]?.id;
      if (chosen !== STOP && chosen !== RESUME) return { state: "refused", why: SITE_RESTART_WHY, open: true };
    }
    return this.tracked(this.siteTapNow(a), `an answer from his site on card ${a.card}`);
  }
  private async siteTapNow(a: { card: string; rev: string; revOf: (digest: string) => string; choice: number; label: string;
      strong: boolean; nonce: string; id: number; at: number }): Promise<SiteVerdict> {
    // Review round 2: the answer's time, for the Stop comparison here, voided() and a Ship's shipping.at, is never later
    // than when it reached the Pi: a device clock running ahead can't outlast a Stop tapped after it arrived.
    const at = Math.min(a.at, this.d.now());
    let ident: { owner: string; dm: string };
    try { ident = await this.identity(); } catch { return { state: "refused", why: null, retry: true }; }
    const it: any = { type: COMPONENT, id: String(a.id), token: "", application_id: "site", channel_id: ident.dm,
      user: { id: ident.owner }, data: { custom_id: "" }, message: { id: a.card },
      site: { nonce: a.nonce, id: a.id, at, label: a.label, said: [] as string[] } };
    let who = "";
    try { who = await this.who(it); } catch { who = "check failed"; }
    if (who) { this.log(`an answer from his site was refused: ${who}`); return { state: "refused", why: "home couldn't check it was you" }; }
    const go = () => this.underKey(`tap:${a.card}`, async (): Promise<SiteVerdict> => {
      const s = this.d.load();
      const now = this.d.now();
      const rec = s.messages[a.card];
      const offer = siteChoices(s, a.card, now);
      if (!rec) return { state: "expired", why: "home doesn't know that card" };
      if (!offer) {
        const open = !!rec.buttons && !rec.outcome && !rec.gone;
        if (rec.outcome === "answered" || rec.q?.used) return { state: "expired", why: "it was already answered" };
        if (rec.sitePending) return { state: "refused", why: "another answer from your site is on its way for that card", open };
        return { state: "expired", why: open ? "that card can't be answered from your site" : "that card is closed" };
      }
      if (a.revOf(rec.digest) !== a.rev) return { state: "refused", why: "the card changed after your site showed it", open: true };
      const c = offer.choices[a.choice];
      if (!c || c.label !== a.label) return { state: "refused", why: "that button isn't on the card", open: true };
      if (c.id !== STOP && c.id !== RESUME && this.greyedNow(a.card)) return { state: "refused", why: SITE_RESTART_WHY, open: true };
      if (c.strong && !a.strong) return { state: "refused", why: "that answer needs Face ID or Windows Hello", open: true };
      // The card as Discord has it now: its words, buttons and custom ids.
      let msg: any;
      try { msg = await this.rest("GET", `/channels/${ident.dm}/messages/${a.card}`); }
      catch (e) {
        if (!/discord 404/.test(String(e))) { this.log(`couldn't read a card for an answer from his site: ${reason(e)}`); return { state: "refused", why: null, retry: true }; }
        const s2 = this.d.load();
        if (s2.messages[a.card]) { s2.messages[a.card].gone = true; this.d.save(s2); }
        return { state: "expired", why: "that card is gone from Discord" };
      }
      const buttons = (msg?.components ?? []).flatMap((r: any) => r?.components ?? []);
      const b = offer.kind === "card"
        ? buttons.find((x: any) => x?.custom_id === c.id && String(x?.label ?? "").trim() === c.label)
        : buttons.find((x: any) => typeof x?.custom_id === "string" && new RegExp(`^q:[^:]*:${a.choice}$`).test(x.custom_id) && String(x?.label ?? "").trim() === c.label);
      const cid = String(b?.custom_id ?? "");
      if (!cid || cid === STOP || cid === RESUME) return { state: "refused", why: "that button isn't on the card", open: true };
      it.data.custom_id = cid;
      it.message = { ...msg, id: a.card };
      const st = this.stopped();                   // last: a Stop can come while the card is read
      if (st.at !== null && st.at > at) return { state: "refused", why: "you tapped Stop or Turn back on after you sent it", open: true };
      if (offer.kind === "ship" && c.label === "Ship" && (st.stopped || !this.d.land)) return { state: "refused", why: "nothing can ship right now", open: true };
      const r = await this.tapLocked(it, cid, a.card);
      return this.siteVerdict(r, it.site.said, a.card);
    });
    // After a throw the record alone says: no press in it, it wasn't pressed. Without a word, or not to be read: pending.
    let out: SiteVerdict;
    try { out = await go(); }
    catch (e) {
      let p: Pressed | null | undefined;
      try { p = sitePressed(this.d.load()).find((x) => x.nonce === a.nonce) ?? null; } catch { /* it can't be read */ }
      if (p === null) throw e;
      this.log(`an answer from his site hit an error after it was pressed: ${reason(e)}`);
      out = p?.said ?? { state: "refused", why: null, pending: true };
    }
    try {
      await this.afterTap(it);
      if (out.state === "applied" && it.site.card) await this.siteNote(a.card, siteLine(a.label));
    } catch (e) { this.log(`an answer from his site hit an error after it was pressed: ${reason(e)}`); }
    return out;
  }

  // How a tap's path ended, as the site's answers list says it.
  private siteVerdict(r: string, said: string[], msgId: string): SiteVerdict {
    const rec = this.d.load().messages[msgId];
    const open = !!rec && !!rec.buttons && !rec.outcome && !rec.gone;
    if (r === "to Cain") return rec?.sitePress?.said ?? { state: "refused", why: null, pending: true };
    if (r === "to specialist") return { state: "applied", why: null };
    if (r === "site pending") return { state: "refused", why: null, pending: true, open };
    const plain: Record<string, string> = { answered: "it was already answered", expired: "that card expired", forgetting: "that card is too old",
      "item closed": "what it asked about is closed", "held elsewhere": "someone else is working on what it asked about", "not a card the link knows": "home doesn't know that card" };
    if (r.startsWith("dead: ")) { const w = r.slice(6); return { state: "expired", why: plain[w] ?? "that card is closed" }; }
    if (r === "refused: card was changed after it was posted") return { state: "refused", why: "the card changed after your site showed it", open };
    if (r.startsWith("refused: ")) return { state: "refused", why: said[0] ?? r.slice(9), open };
    return { state: "refused", why: said[0] ?? "home couldn't apply it", open };
  }

  // 0.28.0: an answer from his site on a specialist's card, under the card's tap key: the card is marked pending (it
  // offers nothing meanwhile), pressed with app "site" and an id from the answer's nonce, and counts as applied only on
  // the specialist's yes. Its "Answered on your site" line goes as a quiet reply.
  // Review round 2: only a definite refusal by the specialist (its reply says so, or it turned the press away unread)
  // reopens the card, refused. A 202 (busy past its wait: the press is in its tap journal and may still apply), no
  // reply, or any other answer leaves it pending: nothing recorded, nothing said, the card offering nothing until the
  // specialist's own site:<id> note settles it (followup), or SITE_PENDING_MS passes.
  private async siteToSpecialist(it: any, cid: string, msgId: string): Promise<string> {
    const card = this.cardOf(msgId);
    if (!this.d.press || card === null) return "refused: the calendar specialist can't take answers from your site yet";
    const id = String(it.site.id);
    const mark = (said?: Pick<SiteVerdict, "state" | "why">) => {
      const s = this.d.load();
      const m = s.messages[msgId];
      if (!said) {
        if (m) m.sitePending = { nonce: String(it.site.nonce), at: this.d.now() };
        const now = this.d.now();
        const presses = Object.fromEntries(Object.entries(s.sitePresses ?? {}).filter(([, p]) => now - p.at < DAY));
        presses[id] = { nonce: String(it.site.nonce), card: msgId, label: String(it.site.label ?? ""), at: now };
        s.sitePresses = presses;
      } else {
        if (m?.sitePending?.nonce === String(it.site.nonce)) delete m.sitePending;
        if (s.sitePresses?.[id]) s.sitePresses[id].said = said;
      }
      this.d.save(s);
    };
    mark();
    const settle = (said: Pick<SiteVerdict, "state" | "why">) => { try { mark(said); } catch (e) { this.log(`couldn't note that an answer from his site is settled: ${reason(e)}`); } };
    let r: { status: number; body: any } | null = null;
    try { r = await this.d.press({ id, token: "", app: "site", custom_id: cid, message_id: card }); }
    catch { r = null; }
    if (r && r.status === 200 && r.body?.status === "ok" && r.body?.press === "ok") { it.site.card = true; settle({ state: "applied", why: null }); return "to specialist"; }
    // Definite: its reply carries the press's own result (refused, with what the card would have said), or a refusal
    // it made before taking the press at all (400: not a site press; 403: not signed by the link).
    // A tap whose outcome the specialist itself can't tell (outcome "unknown": cut off after it began) is not one.
    const b = r?.body ?? {};
    const definite = !!r && ((r.status === 200 && b.outcome !== "unknown" && (typeof b.press === "string" || b.status === "refused" || b.status === "error"))
      || r.status === 400 || r.status === 403);
    if (!definite) {
      this.log(`an answer from his site on card ${card} waits on the specialist's word (${r ? r.status : "no answer"}); it may still apply`);
      return "site pending";
    }
    const said = typeof r?.body?.said === "string" ? r.body.said.replace(/\s+/g, " ").trim().replace(/[.]+$/, "") : "";
    const why = said ? `the calendar specialist said: ${said.slice(0, 120)}` : "the calendar specialist didn't take it";
    this.log(`an answer from his site on card ${card} wasn't taken by the specialist (${r!.status})`);
    settle({ state: "refused", why });
    return `refused: ${why}`;
  }

  // Review round 2: the specialist's word on a site press whose reply didn't carry it (its site:<id> note, with the
  // press's result). "ok" is applied; anything else is its refusal. The card offers again either way.
  private async siteSettle(id: string, press: string): Promise<void> {
    const s = this.d.load();
    const p = s.sitePresses?.[id];
    if (!p || p.said) { this.log("the specialist's word came on a site answer the link no longer waits on; nothing recorded"); return; }
    const applied = press === "ok", why = applied ? null : `the calendar specialist said: ${press.replace(/\s+/g, " ").slice(0, 120)}`;
    p.said = { state: applied ? "applied" : "refused", why };
    const m = s.messages[p.card];
    if (m?.sitePending?.nonce === p.nonce) delete m.sitePending;
    this.d.save(s);
    const open = !!m && !!m.buttons && !m.outcome && !m.gone;
    this.log(`the specialist's word on an answer from his site came after its press: ${applied ? "applied" : "refused"}`);
    if (applied) await this.siteNote(p.card, siteLine(p.label));
    try {
      await this.d.siteSettled?.({ nonce: p.nonce, card: p.card, label: p.label, ...p.said, open });
    } catch (e) { this.log(`couldn't record a site answer's outcome: ${reason(e)}`); }
  }

  // 0.28.0: a plain line in his DM from the link's site branch, quietly (no ping), as a reply to a card when one is
  // named. Never throws: one that couldn't go is logged.
  private async sitePost(text: string, replyTo?: string): Promise<boolean> {
    try { await this.post(text, [], { quiet: true, ...(replyTo ? { replyTo } : {}) }); return true; }
    catch (e) { this.log(`couldn't post a line about an answer from his site: ${reason(e)}`); return false; }
  }
  // One line under a card about an answer from his site: on a specialist's card it took, or one refused on a card
  // that is still up (an ask's and a Ship card's own outcome line says it instead).
  async siteNote(card: string, text: string): Promise<boolean> {
    return this.sitePost(this.words("site line", "link", text, { rules: AT.link }).text, card);
  }

  // 0.28.0: the card asking whether a new device may answer from his site. The label is built from fixed words and the
  // code is the one his site's set-up screen shows, so he can see they match. Only his Add it tap pins the device.
  // Review round 2: it says in plain words to tap Add it only if his site shows this same code (his site reads the
  // waiting device's id and code from the signed snapshot, site.json pending). `since`: a try begun then may have put it up,
  // so his DM is looked in first (findPost), and it is posted only where it surely isn't there: one set-up, one card.
  async enrollCard(e: { id: string; label: string; code: string; nonce?: string; expires: number; since?: number }): Promise<string> {
    const text = `Add ${e.label} so you can answer from your site? Tap Add it only if your site shows code ${e.code}.`, btn = e.nonce ? `${e.id}:${e.nonce}` : e.id;
    const own = stableNonce("enroll", e.id, e.code, e.nonce ?? ""), known = this.d.load().messages;
    const other = (m: any) => !!known[String(m.id)] && known[String(m.id)].enroll?.nonce !== e.nonce;
    const msg = (e.since === undefined ? null : await this.findPost(e.since, [own], other, (_, t) => t === text))
      ?? await this.post(text, rows([[["Add it", `${ENROLL_PREFIX}add:${btn}`], ["No", `${ENROLL_PREFIX}no:${btn}`]]], `${ENROLL_PREFIX}add:`),
        { nonce: own });
    const s = this.d.load();
    if (s.messages[String(msg.id)]) return String(msg.id);   // he tapped it before this answer came: that is its record
    this.remember(s, msg, { kind: "notice", item: "none", question: `enroll:${e.id}`, posted: this.d.now(),
      expires: e.expires, buttons: true, labels: ["Add it", "No"], enroll: { id: e.id, nonce: e.nonce } });
    this.d.save(s);
    this.log("a card asking to add a device for his site went to him");
    return String(msg.id);
  }

  // What a tap owes Cain: saved with the tap, queued here, then off its record. What is left of it after a failed write or a
  // stop is sent by the sweep, which can't tell whether it went (`again`).
  private payCain(msgId: string, again = false): void {
    try {
      const s = this.d.load(), m = s.messages[msgId];
      if (!m?.owed) return;
      this.d.relay((again ? "(This may be a repeat.) " : "") + m.owed);
      delete m.owed;
      this.d.save(s);
    } catch (e) { this.log(`what his tap owes Cain isn't queued, or not noted so; the sweep tries again: ${reason(e)}`); }
  }

  private async enrollTap(it: any, cid: string, msgId: string): Promise<string> {
    const s = this.d.load();
    const rec = s.messages[msgId];
    const id = rec?.enroll?.id ?? "";
    const [, which, whose, nonce] = ENROLL_CID.exec(cid) ?? [], yes = which === "add";
    if (it?.site || !rec || whose !== id || (nonce && rec.enroll?.nonce && nonce !== rec.enroll.nonce)) { await this.answer(it, ACK); return "refused: not this card's button"; }
    let r: ReturnType<NonNullable<Deps["siteEnroll"]>>;
    try { r = this.d.siteEnroll ? this.d.siteEnroll(id, yes, rec.enroll?.nonce, msgId) : { ok: false, why: "home can't keep devices right now" }; }
    catch (e) {                                      // nothing was decided, so the card stays up while the set-up waits
      this.log(`couldn't keep his answer on a device for his site: ${reason(e)}`);
      await this.answer(it, ACK);
      await this.ephemeral(it, DECISION_UNSAVED);
      return "unsaved";
    }
    const line = r.say ?? (!r.ok ? `Not added: ${r.why ?? "it is no longer waiting"}.` : r.label ? `Added: ${r.label} can answer from your site.` : "Not added.");
    const content = withLine(String(it.message?.content ?? ""), line);
    const s2 = this.d.load();
    const m = s2.messages[msgId];
    if (m) { m.outcome = "answered"; m.why = "answered"; m.label = r.label ? "Add it" : r.ok ? "No" : m.label; m.digest = digest(content, []); }
    if (m && r.label && rec.outcome !== "answered") m.owed = `Dane added ${r.label} as one that can answer his cards from his site. Nothing to tell him.`;
    this.d.save(s2);
    this.payCain(msgId);
    const ok = await this.answer(it, UPDATE, { content, components: [], allowed_mentions: { parse: [] } });
    const s3 = this.d.load();
    if (s3.messages[msgId]) { s3.messages[msgId].buttons = !ok; if (ok) s3.messages[msgId].off = this.d.now(); this.d.save(s3); }
    return r.label ? "device added" : "device not added";
  }

  // Review round 4: the card asking whether to remove a device from his site, posted when Cain asks (the link's
  // /site-forget). It names the device by its label and its short identifier (fix-only round 3: the same one the list
  // of added devices shows, so two with one label never look alike); nothing is removed until his Remove it tap on it.
  async forgetCard(e: { id: string; label: string; tag?: string }): Promise<string> {
    const tag = e.tag || e.id.slice(0, DEVICE_TAG_LEN);
    const text = `Remove ${e.label} (device ${tag}) so it can't answer your cards from your site any more?`;
    const msg = await this.post(text, rows([[["Remove it", `${FORGET_PREFIX}${e.id}`], ["Keep it", `${KEEP_PREFIX}${e.id}`]]], FORGET_PREFIX),
      { nonce: stableNonce("forget", e.id, String(this.d.now())) });
    const s = this.d.load();
    if (s.messages[String(msg.id)]) return String(msg.id);   // tapped already, as enrollCard's
    this.remember(s, msg, { kind: "notice", item: "none", question: `forget:${e.id}`, posted: this.d.now(),
      expires: this.d.now() + FORGET_LIFE_MS, buttons: true, labels: ["Remove it", "Keep it"], forget: { id: e.id, tag } });
    this.d.save(s);
    this.log("a card asking to remove a device from his site went to him");
    return String(msg.id);
  }

  // His Remove it or Keep it, under the card's own key (tapLocked: once, then the card is answered). Only the button
  // for the id this card was posted for counts; a tap from his site never does. Fix-only round 3: it refuses on its
  // own a card already answered or past its 24 hours, whatever the dispatch before it did.
  private async forgetTap(it: any, cid: string, msgId: string): Promise<string> {
    const s = this.d.load();
    const rec = s.messages[msgId];
    const id = rec?.forget?.id ?? "";
    const yes = !!id && cid === `${FORGET_PREFIX}${id}`;
    if (it?.site || !rec || !id || (!yes && cid !== `${KEEP_PREFIX}${id}`)) { await this.answer(it, ACK); return "refused: not this card's button"; }
    if (rec.outcome) return this.deadTap(it, msgId, rec.why ?? rec.outcome);
    if (!(typeof rec.expires === "number" && this.d.now() < rec.expires && this.d.now() - rec.posted < FORGET_LIFE_MS)) {
      rec.outcome = "expired"; rec.why = "expired";
      this.d.save(s);
      return this.deadTap(it, msgId, "expired");
    }
    const named = (label?: string) => `${label ?? "that device"}${rec.forget?.tag ? ` (device ${rec.forget.tag})` : ""}`;
    let r: { ok: boolean; label?: string; why?: string } = { ok: true };
    if (yes) {
      try { r = this.d.siteForget ? this.d.siteForget(id) : { ok: false, why: "home can't change its devices right now" }; }
      catch (e) { r = { ok: false, why: "home couldn't save it" }; this.log(`couldn't remove a device on his tap: ${reason(e)}`); }
    }
    const line = !yes ? "Kept." : r.ok ? `Removed: ${named(r.label)} can't answer from your site any more.` : `Not removed: ${r.why ?? "it isn't added"}.`;
    const content = withLine(String(it.message?.content ?? ""), line);
    const s2 = this.d.load();
    const m = s2.messages[msgId];
    if (m) { m.outcome = "answered"; m.why = "answered"; m.label = yes ? "Remove it" : "Keep it"; m.digest = digest(content, []); }
    if (m && yes && r.ok) m.owed = `Dane removed ${r.label ? named(r.label) : "a device"}: it can no longer answer his cards from his site. Nothing to tell him.`;
    this.d.save(s2);
    this.payCain(msgId);
    const ok = await this.answer(it, UPDATE, { content, components: [], allowed_mentions: { parse: [] } });
    const s3 = this.d.load();
    if (s3.messages[msgId]) { s3.messages[msgId].buttons = !ok; if (ok) s3.messages[msgId].off = this.d.now(); this.d.save(s3); }
    return yes && r.ok ? "device removed" : yes ? "device not removed" : "device kept";
  }

  // press (review round 2): on a site press's note, the press's own result, sent when its reply came before the outcome
  // (busy past its wait): "ok", or the refusal's reason. It settles that answer; the note's text, if any, goes as before.
  async followup(callback: string, text: string, press?: string): Promise<void> {
    const [app, token] = [callback.split(":")[0], callback.split(":").slice(1).join(":")];
    // 0.28.0: a press from his site has no interaction token: the specialist's note goes out as a plain DM line, quietly.
    if (app === "site") {
      if (text) await this.sitePost(this.ownWords("answer", "specialist", text));
      if (typeof press === "string" && press && token) await this.siteSettle(token, press);
      return;
    }
    if (!app || !token || !text) return;
    const words = this.ownWords("answer", "specialist", text);
    await this.rest("POST", `/webhooks/${app}/${token}`,
      { content: fit(words), flags: EPHEMERAL, allowed_mentions: { parse: [] } }, false);
  }

  // -- the replay (keeper.sh replay): the gate's rules over his DM, reading only ---------
  // Pages back through his DM to the start of the range (at most REPLAY_PAGES pages: past
  // that the oldest part isn't read, and it says so), reads every bot message, says
  // whose words it carries from the link's own records and Cain's transcripts (one bot
  // token posts them all, so Discord can't tell), and runs the rules in report mode.
  // Nothing is posted, edited or logged as a send. Cain hears one line when it's done.
  private replaying: Promise<void> | null = null;

  // why "rules": the link's own run after the rules changed (RULES_VERSION): its done line
  // also has Cain check the gate end to end.
  replay(daysIn?: unknown, why?: "rules"): { status: "started" | "running"; said: string } {
    if (this.replaying) return { status: "running", said: "A replay is already running; you'll hear one line when it's done." };
    const n = Number(daysIn ?? 14);
    const days = Number.isFinite(n) && n >= 1 ? Math.min(Math.floor(n), 60) : 14;
    this.replaying = this.runReplay(days, why)
      .catch((e) => {
        this.log(`the gate's replay failed: ${reason(e)}`);
        this.d.relay(`The gate's replay over his DM failed (${reason(e)}). Nothing was posted or changed; run /opt/cain/keeper.sh replay again later. Nothing to tell him.`);
      })
      .finally(() => { this.replaying = null; });
    return { status: "started", said: `Reading the last ${days} days of his DM against the gate's rules. Nothing is posted or changed. You'll hear one line when it's done.` };
  }

  whenReplayed(): Promise<void> { return this.replaying ?? Promise.resolve(); }

  // Whether the gate's rules changed since the last replay that finished (the link's start
  // runs one by itself then). A replay from before 0.10.0 ran with version 1.
  replayDue(): boolean {
    const s = this.d.load();
    return (s.replayedRules ?? (s.replayed ? 1 : 0)) < RULES_VERSION;
  }

  private async runReplay(days: number, why?: "rules"): Promise<void> {
    // The first replay to finish after the rules changed asks for the end-to-end checks,
    // whoever started it (the link's own run may have been cut short).
    const rulesRun = why === "rules" || this.replayDue();
    const { owner, dm, bot } = await this.identity();
    const now = this.d.now();
    const from = now - days * DAY;
    const pause = this.d.replayPauseMs ?? 1000;
    const sleep = (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms));
    const seen: any[] = [];
    let before = "", pages = 0, reached = false, capped = false, stopped: string | null = null;
    while (!reached) {
      // Its most pages, the start of the range still further back: a rerun would stop at the
      // same place, so this is how far it reads, not a stop.
      if (pages >= REPLAY_PAGES) { capped = true; break; }
      let batch: any = null;
      for (let tries = 1; ; tries++) {
        try { batch = await this.rest("GET", `/channels/${dm}/messages?limit=100${before ? `&before=${before}` : ""}`); break; }
        catch (e) {
          if (!/discord 429/.test(String(e)) || tries >= REPLAY_TRIES) { stopped = `${plainly(e)} (${reason(e)})`; break; }
          await sleep(Math.max(pause, 1) * 5);                 // rate limited: wait it out, then the same page again
        }
      }
      if (stopped) break;
      pages++;
      if (!Array.isArray(batch) || !batch.length) { reached = true; break; }
      for (const m of batch) {
        if (snowflakeTime(String(m?.id ?? "")) < from) { reached = true; continue; }
        seen.push(m);
      }
      before = String(batch[batch.length - 1].id);
      if (batch.length < 100) reached = true;
      if (!reached) await sleep(pause);
    }

    const s = this.d.load();
    let sent: Sent = { ids: new Set<string>(), texts: new Set<string>() };
    try { if (this.d.transcripts) sent = await this.d.transcripts(from); }
    catch (e) { this.log(`the replay couldn't read Cain's transcripts: ${reason(e)}`); }
    const byId = new Map(seen.map((m) => [String(m.id), m]));
    const allLabels = [...new Set(Object.values(s.messages).flatMap((m) => m.labels ?? []))];
    const byWriter: Record<string, number> = { cain: 0, specialist: 0, link: 0, unknown: 0 };
    const skipped: Record<string, number> = { his: 0, permission_prompts: 0, others: 0 };
    const empty = (): Record<string, number> => ({ fix: 0, refuse: 0, unsure: 0, kept: 0 });
    // The shared rules, and (0.11.0) the reviewed rule on Cain's own words (../gate/cain.ts).
    const rules = [...RULES, "reviewed"];
    const byRule: Tally = Object.fromEntries(rules.map((r) => [r, empty()]));
    const perWriter: Record<string, Tally> = {};
    const list: ReplayReport["list"] = [];
    let published: Reviewed[] | null | undefined;              // read once, when a Reviewed line first needs it
    const judge = (message: string, at: number, writer: string, text: string, ctx: Context) => {
      const hits: { rule: string; result: string; around: string; label?: string; kept?: string }[] = [...gateCheck(text, ctx).hits];
      if (ctx.refusable && claimsReview(text)) hits.push(...reviewedHits(text, published === undefined ? (published = this.published()) : published));
      for (const h of hits) {
        list.push({ at, message, writer, rule: h.rule, result: h.result, around: h.around, ...(h.label ? { label: h.label } : {}), ...(h.kept ? { kept: h.kept } : {}) });
        const did = h.kept ? "kept" : h.result;     // a dash kept as it is, flagged, is never refused
        byRule[h.rule][did]++;
        const w = perWriter[writer] ??= Object.fromEntries(rules.map((r) => [r, empty()]));
        w[h.rule][did]++;
      }
    };
    for (const m of seen) {
      const id = String(m.id), at = snowflakeTime(id), author = String(m?.author?.id ?? "");
      if (author === owner || this.siteSaid(id)) { skipped.his++; continue; }   // 0.29.0: his site's messages are his writing
      if (author !== bot) { skipped.others++; continue; }
      if (buttonIds(m.components).some((x) => x.startsWith("perm:"))) { skipped.permission_prompts++; continue; }
      const content = withoutOutcome(String(m.content ?? ""));
      const rec = s.messages[id];
      if (rec && rec.kind !== "plain") {                   // the link posted it: its own record says whose words
        // Its buttons as posted; unknown labels (a card from before 0.9.0 whose rows are
        // gone) with none on Discord now can't be told, never "no buttons".
        const now_ = labelsOf(m.components);
        const own = rec.labels ?? (now_.length ? now_ : null);
        if (!rec.kind || rec.kind === "legacy") {          // from before 0.7.0: whose words isn't known
          byWriter.unknown++;
          judge(id, at, "unknown", content, { rules: AT.cain, buttons: own, known: allLabels, refusable: true });
          continue;
        }
        const writer = writerOf(rec);
        byWriter[writer]++;
        const card = rec.card !== undefined ? s.cards[String(rec.card)] : undefined;
        if (writer === "specialist") {
          // A Stop notice's last line is the link's own, saying what stopped on Cain's side.
          const [words, linkLine] = splitLinkLine(card?.text ?? content);
          judge(id, at, writer, words, { rules: AT.card, buttons: own, known: allLabels });
          if (linkLine) judge(id, at, "link", linkLine, { rules: AT.link });
        } else if (writer === "cain") {
          // On a Ship card the link built (0.11.0), only his line is his words: the rest is the link's.
          const words = rec.kind === "ship" && rec.own !== undefined ? rec.own : rec.shipping?.text ?? content;
          judge(id, at, writer, words, { rules: AT.cain, buttons: own, known: allLabels, refusable: true });
        } else judge(id, at, writer, content, { rules: AT.link });
        continue;
      }
      const raw = String(m.content ?? "");
      // Cain's reply: by the link's own list of them (one that held the moving Stop among
      // them), or by his transcripts.
      if (rec?.kind === "plain" || s.sent?.[id] || sent.ids.has(id) || sent.texts.has(raw.trim())) {
        byWriter.cain++;
        const ref = m.message_reference?.message_id ? String(m.message_reference.message_id) : "";
        let buttons: string[] | null = [], answersHim = false;
        if (ref) {
          const target = s.messages[ref], there = byId.get(ref);
          // Unknown labels stay unknown; known ones count only while they were up.
          if (target) buttons = target.labels === undefined ? null : target.off != null && target.off <= at ? [] : target.labels;
          else if (this.siteSaid(ref) || (there && String(there.author?.id ?? "") === owner)) answersHim = true;
          else if (there) buttons = labelsOf(there.components);
          else buttons = null;                             // can't tell what it answered
        }
        judge(id, at, "cain", raw, { rules: AT.cain, buttons, known: allLabels, answersHim, refusable: true });
        continue;
      }
      byWriter.unknown++;
      judge(id, at, "unknown", content, { rules: AT.cain, buttons: labelsOf(m.components), known: allLabels, refusable: true });
    }
    // The specialist's cards from the same days that never went out, as the link received them.
    let unposted = 0;
    for (const [k, c] of Object.entries(s.cards)) {
      if (c.shown || c.created < from) continue;
      unposted++;
      const [words, linkLine] = splitLinkLine(c.text);
      judge(`card ${k}`, c.created, "specialist", words, { rules: AT.card, buttons: labelsOf(c.rows), known: allLabels });
      if (linkLine) judge(`card ${k}`, c.created, "link", linkLine, { rules: AT.link });
    }
    // Whether Discord marks a message "(edited)" when only its buttons change: every edit
    // the link makes to a morning message is to its buttons alone (its Stop moves or comes off).
    let mornings = 0, changed = 0, marked = 0;
    for (const m of seen) {
      if (s.messages[String(m.id)]?.kind !== "morning") continue;
      mornings++;
      const edited = !!m.edited_timestamp;
      if (edited || !labelsOf(m.components).length) changed++;   // its Stop came off (or moved): an edit of buttons alone
      if (edited) marked++;
    }
    const marks = changed ? marked > 0 : null;
    const total = list.length;
    const n = (r: "fix" | "refuse" | "unsure" | "kept") => list.filter((h) => (h.kept ? "kept" : h.result) === r).length;
    const report: ReplayReport = {
      written_at: now,
      rules_version: RULES_VERSION,
      range: { from, to: now, days, pages, page_cap: REPLAY_PAGES, reached_cutoff: reached, capped, stopped },
      messages: { read: seen.length, by_writer: byWriter, skipped, cards_never_posted: unposted },
      hits: { by_rule: byRule, by_writer: perWriter, total },
      list,
      edited: { morning_messages: mornings, buttons_changed: changed, marked_edited: marked, buttons_only_edits_marked: marks,
        said: marks === null ? "No morning message in range has had its buttons changed, so this can't tell yet."
          : marks ? `Yes: ${marked} of ${changed} morning messages whose buttons alone changed show "(edited)".`
          : `No: none of ${changed} morning messages whose buttons alone changed shows "(edited)".` },
    };
    let where = "";
    try { where = this.d.writeReplay ? String(this.d.writeReplay(report) ?? "") : ""; }
    catch (e) { throw new Error(`its report couldn't be written: ${reason(e)}`); }
    // Done once it read back to the start of the range, or read its most pages (a rerun would
    // stop at the same place, so it says the oldest part wasn't read instead). One an error or
    // rate limits stopped is run again (the link's own run retries at its next start).
    const whole = (reached || capped) && !stopped;
    let holder = "";
    if (whole) {
      const s2 = this.d.load();
      s2.replayed = this.d.now();
      s2.replayedRules = RULES_VERSION;
      holder = s2.stopAt && this.carries(s2, s2.stopAt, "Stop") ? s2.stopAt : "";
      this.d.save(s2);
    }
    // After the rules changed, Cain checks the gate end to end once, by himself.
    const after = rulesRun && whole
      ? ` The message gate's rules changed (version ${RULES_VERSION}) and it holds things back now, so once it's filed, check it end to end, telling him nothing: `
        + "run /opt/cain/keeper.sh selftest (it should say ok); run /opt/cain/keeper.sh check --reply-to <a live card's message id> with a made-up text "
        + "that taps a button that card doesn't have (it should say refuse); and run /opt/cain/keeper.sh card on "
        + `${holder ? `Discord message ${holder}, which carries Stop now` : "the newest message carrying Stop"} (it should list Stop). File what each said with the replay.`
      : "";
    this.log(`the gate's replay read ${seen.length} messages over ${pages} pages: ${total} hits`
      + `${!whole ? " (cut short)" : capped ? " (its most pages: the oldest part of the range wasn't read)" : ""}`);
    const counts = `${seen.length} messages read (Cain ${byWriter.cain}, the specialist ${byWriter.specialist}, the link ${byWriter.link}, `
      + `unknown ${byWriter.unknown}). ${total} hits: ${n("refuse")} would be refused, ${n("fix")} fixed, ${n("kept")} kept as they are and flagged `
      + `(em dashes in words that are never refused), ${n("unsure")} can't tell.`;
    const cap = capped ? `It read its most, ${REPLAY_PAGES} pages of 100 messages, so the oldest part of the range wasn't read; a rerun would stop at the same place. ` : "";
    this.d.relay(whole
      ? `The gate's replay over the last ${days} days of his DM is done: ${counts} ${cap}Buttons-only edits and "(edited)": ${report.edited.said} `
        + `Nothing was posted or changed. Read ${where || "the replay's report"} and file it in the record as your CLAUDE.md says (Gate replay)`
        + `${capped ? ", saying the oldest part of the range wasn't read" : ""}.${after} Nothing to tell him.`
      : `The gate's replay over the last ${days} days of his DM stopped before it was done: ${stopped ?? "it didn't reach the start of the range"}. `
        + `So far ${counts} Nothing was posted or changed, and it isn't done: run /opt/cain/keeper.sh replay ${days} again in an hour, and file `
        + `the report once a replay finishes. Nothing to tell him.`);
  }

  // -- reactions ----------------------------------------------------------------
  async onReaction(r: any): Promise<string> {
    if (r?.guild_id) return "ignored";
    const { owner, dm, bot } = await this.identity();
    if (String(r.user_id) !== owner || String(r.channel_id) !== dm) return "ignored";
    const msg = await this.rest("GET", `/channels/${dm}/messages/${r.message_id}`);
    if (String(msg?.author?.id ?? "") !== bot) return "ignored";   // his own message
    const emoji = String(r.emoji?.name ?? "?").slice(0, 32);
    const m = this.d.load().messages[String(r.message_id)];
    const what = about(m?.item, m?.question);
    this.d.relay(`Dane reacted ${emoji} to your message${what ? ` (${what})` : ""}: "${excerpt(msg.content ?? "")}" (Discord message ${r.message_id})`);
    return "to Cain";
  }

  // -- cards that wait out a planned restart (0.34.1, pause.ts) -------------------------------------
  // Before a planned stop, every open card's answer buttons are greyed (disabled), so a tap isn't lost to the minutes
  // the link is gone; the next start puts them back. Only the buttons: a card's words are never touched. Each grey and
  // each restore is one operation inside the message's edit queue (queueEdit): no other edit of the link's runs between
  // its read and its edit, and it checks right before the edit that the card is still open, still shows what it
  // expects, no tap's answer changed it meanwhile (editsOf), and (the restore) no stop has begun or (the grey) its
  // deadline hasn't passed. The grey also runs under the card's tap key, so a tap already being answered finishes first.
  // Review round 1: from the stop on, a new tap is turned away at once with a line to tap again in a few minutes, and
  // the taps already taken (and those turn-away lines) get the same bound as the grey to finish (drain).
  private stopping = false;                          // a stop began: nothing is put back, no new tap is taken
  private unpausing: Promise<number> | null = null;
  private inflight = new Map<Promise<unknown>, string>();   // taps (and answers from his site) being answered now
  private readonly startedAt: number;
  private earlyEnded = -Infinity;                    // the early grey's Ship run ended without a restart (endEarly)
  private journalBad: number | null = null;          // since when the record can't be read
  private told = new Set<string>();                  // stuck greys (tokens) he was told of
  // The record of greyed cards; throws when it can't be read (then nothing is greyed or put back: never written over).
  private pausedNow(): Paused { return this.d.paused?.load() ?? {}; }
  private keepPaused(change: (p: Paused) => void): void {
    const p = this.pausedNow();
    change(p);
    this.d.paused!.save(p);
  }
  get restarting(): boolean { return this.stopping; }
  // The taps being answered when the stop came, and any tap-again reply that starts while they finish, for at most ms
  // in all: each pass waits for what is in flight then, and the next takes up what arrived meanwhile.
  async drain(ms: number): Promise<number> {
    const end = Date.now() + ms, all = new Set<Promise<unknown>>();
    while (this.inflight.size && Date.now() < end) {
      const now = [...this.inflight.keys()];
      for (const p of now) all.add(p);
      await within(Promise.allSettled(now).then(() => true), Math.max(0, end - Date.now()));
    }
    for (const p of this.inflight.keys()) all.add(p);
    const left = [...all].filter((p) => this.inflight.has(p)).length;
    if (all.size) this.log(`at the stop, ${all.size - left} of ${all.size} tap${all.size === 1 ? "" : "s"} being answered finished${left ? `; ${left} didn't within ${ms} ms` : ""}`);
    return left;
  }
  unfinished(): string[] { return [...this.inflight.values()]; }
  private tracked<T>(p: Promise<T>, what: string): Promise<T> {
    this.inflight.set(p, what);
    void p.then(() => this.inflight.delete(p), () => this.inflight.delete(p));
    return p;
  }

  // why: "stop" for the Supervisor's stop itself (SIGTERM; nothing is put back after it), "update" when a Ship run that
  // installs Cain was let through (the stop about a minute behind). Bounded: at most boundMs in all, every card side by
  // side, and each card's grey checks the deadline when its turn in the queue comes and again right before its edit,
  // so nothing is greyed after it. Review round 1 of PR 284: once every card is read (or half the bound passed), one save
  // keeps all entries as pending, then the edits go, then one save confirms them. Answers how many cards are greyed now.
  async pauseCards(why: PauseWhy, boundMs: number): Promise<number> {
    if (why === "stop") this.stopping = true;
    if (!this.d.paused) return 0;
    // CI found a read answered at the bound's very millisecond still greying: once pauseCards gives up waiting, the bound
    // is over for every card's work too (over), whatever the clock says, so nothing is greyed after it returns.
    const t0 = Date.now(), deadline = { at: t0 + boundMs, over: false };
    const s = this.d.load(), now = this.d.now();
    const dm = s.dm;
    if (!dm) return 0;                               // no DM known yet: nothing of the link's is up
    const ids = Object.entries(s.messages).filter(([, m]) => live(m, now) && !m.gone).map(([id]) => id);
    if (!ids.length) return 0;
    const late = () => deadline.over || Date.now() >= deadline.at;
    const decided = new Set<string>(), plans: Paused = {}, outcome = new Map<string, [string, boolean]>();
    let saved: boolean | undefined, release!: () => void;
    const savedP = new Promise<void>((ok) => { release = ok; });
    const save = () => {
      if (saved !== undefined) return;
      clearTimeout(timer);
      saved = false;
      try { if (Object.keys(plans).length && !late()) { this.keepPaused((p) => Object.assign(p, plans)); saved = true; } } catch (e) { this.log(`couldn't save greyed cards: ${e}`); }
      release();
    };
    const timer = setTimeout(save, boundMs / 2);
    const decide = (id: string) => { decided.add(id); if (decided.size >= ids.length) save(); };
    const batch: Batch = {
      keep: async (id, e) => { if (saved !== undefined) return false; plans[id] = e; decide(id); await savedP; return saved === true; },
      settle: (id, token, greyed) => { outcome.set(id, [token, greyed]); },
    };
    const confirm = () => {
      if (!outcome.size) return;
      const out = [...outcome];
      outcome.clear();
      try { this.keepPaused((p) => { for (const [id, [t, g]] of out) if (p[id]?.token === t) { if (g) p[id].state = "greyed"; else delete p[id]; } }); } catch (e) { this.log(`couldn't save greyed cards: ${e}`); }
    };
    let greyed = 0, failed = 0;
    const all = Promise.all(ids.map((id) => this.underKey(`tap:${id}`, () => this.pauseOne(id, why, dm, deadline, batch)).finally(() => decide(id))
      .then((r) => { if (r) greyed++; }, (e) => { failed++; this.log(`couldn't grey a card's buttons for the restart: ${String(e).slice(0, 80)}`); })));
    const done = await within(all.then(() => (confirm(), true)), boundMs);
    deadline.over = true;
    save();
    confirm();
    const left = done ? 0 : ids.length - greyed - failed;
    this.log(`greyed the buttons on ${greyed} of ${ids.length} open card${ids.length === 1 ? "" : "s"} for ${why === "update" ? "the update" : "the stop"}`
      + ` in ${Date.now() - t0} ms${left ? `; ${left} not done within ${boundMs} ms, left as they are` : ""}`);
    // Review round 1 of PR 284: an early grey is put back at its own deadline too, not only on the minute's tick.
    if (why === "update" && greyed) (this.d.after ?? ((ms, f) => (setTimeout(f, ms) as any).unref?.()))(PAUSE_BOUND_MS + 1_000, () => void this.unpauseCards().catch(() => 0));
    return greyed;
  }
  private openCard(id: string): boolean { const r = this.d.load().messages[id]; return !!r && live(r, this.d.now()) && !r.gone; }
  private pauseOne(id: string, why: PauseWhy, dm: string, deadline: { at: number; over: boolean }, batch: Batch): Promise<boolean> {
    const late = () => deadline.over || Date.now() >= deadline.at;
    if (!this.openCard(id) || late()) return Promise.resolve(false);
    const path = `/channels/${dm}/messages/${id}`;
    return this.queueEdit(id, async () => {
      if (!this.openCard(id) || late()) return false;   // its turn came too late, or the card closed
      const seen = this.editsOf(id);
      const msg = await this.send("GET", path);
      const s = this.d.load();
      if (s.bot && String(msg?.author?.id ?? "") !== s.bot) return false;
      const comps: any[] = Array.isArray(msg?.components) ? msg.components : [];
      const had = this.pausedNow()[id];
      if (had && stillGreyed(comps, had)) {                         // still greyed from before: its first buttons stand
        if (had.state !== "greyed") batch.settle(id, had.token, true);
        return true;
      }
      if (!answerable(comps)) return false;                         // nothing on it to tap
      if (!this.openCard(id) || late() || this.editsOf(id) !== seen) return false;
      // Kept before the edit goes, as pending: a stop between the two leaves an entry the restore only drops, and a
      // pending entry never turns his site's answers away. Confirmed once Discord answers the edit.
      const token = crypto.randomUUID();
      const e: PausedCard = { ids: greyIds(comps), shape: shapeOf(greyedComponents(comps)), at: this.d.now(), boot: this.boot, why, token, state: "pending" };
      if (!(await batch.keep(id, e))) return false;
      if (!this.openCard(id) || late() || this.editsOf(id) !== seen) { batch.settle(id, token, false); return false; }
      try {
        this.edited(id);
        await this.send("PATCH", path, { components: greyedComponents(comps) });
      } catch (e) {
        // Discord's definite no (a 4xx but a rate limit): nothing changed, so nothing is kept. Anything else may have
        // landed: the entry stays pending, for the restore to settle against what Discord shows.
        if (/discord 4(?!29)\d\d/.test(String(e))) batch.settle(id, token, false);
        throw e;
      }
      batch.settle(id, token, true);
      return true;
    });
  }

  // The early grey's Ship run never started (the hook cancelled its pass): no restart comes, so put back now.
  endEarly(): Promise<number> {
    this.earlyEnded = this.d.now();
    return this.unpauseCards();
  }

  // The restore: at start once the gateway is ready, and every minute after (main.ts). Each greyed card due (an earlier
  // run's, or this run's own once its bound passed) gets its buttons back while Discord still shows exactly the
  // greyed buttons and the card is still open; any other is left as it is and its entry goes. One run at a time; an
  // entry whose read or edit failed, or whose card a tap's answer changed after the read, stays for the next. Answers
  // how many cards got their buttons back.
  unpauseCards(): Promise<number> {
    if (!this.d.paused || this.stopping) return Promise.resolve(0);
    this.unpausing ??= this.unpauseDue().finally(() => { this.unpausing = null; });
    return this.unpausing;
  }
  private async unpauseDue(): Promise<number> {
    let due: string[];
    try { due = Object.entries(this.pausedNow()).filter(([, e]) => pauseDue(e, this.boot, this.d.now(), this.earlyEnded)).map(([id]) => id); }
    catch (e) { this.log(`can't read its record of greyed cards, so none is put back now: ${String(e).slice(0, 80)}`); return this.journalStuck(); }
    this.journalBad = null;
    if (!due.length) return 0;
    let dm: string;
    try { dm = (await this.identity()).dm; } catch (e) { this.log(`can't reach Discord to put greyed buttons back: ${String(e).slice(0, 80)}`); return this.stuck(due); }
    const out = await Promise.allSettled(due.map((id) => this.unpauseOne(id, dm)));
    const n = (what: string) => out.filter((r) => r.status === "fulfilled" && r.value === what).length;
    const failed = out.filter((r) => r.status === "rejected") as PromiseRejectedResult[];
    if (n("back") || n("left") || failed.length)
      this.log(`put the buttons back on ${n("back")} card${n("back") === 1 ? "" : "s"} greyed for a restart; ${n("left")} answered, closed or gone meanwhile, left as they are`
        + (failed.length ? `; ${failed.length} tried again in a minute (${String(failed[0].reason).slice(0, 80)})` : ""));
    await this.stuck(due.filter((_, i) => out[i].status === "rejected"));
    return n("back");
  }
  private unpauseOne(id: string, dm: string): Promise<"back" | "left" | "skip"> {
    const path = `/channels/${dm}/messages/${id}`;
    // Review round 1 of PR 284: under the card's tap lock (as the grey), so a tap or a site answer never interleaves.
    return this.underKey(`tap:${id}`, () => this.queueEdit(id, async () => {
      if (this.stopping) return "skip";
      const e = this.pausedNow()[id];
      if (!e || !pauseDue(e, this.boot, this.d.now(), this.earlyEnded)) return "skip";   // settled already, or greyed again since by this run
      // Review round 2 of PR 284: the edit counter is kept while the card is open (the sweep prunes it once closed).
      const drop = () => { this.keepPaused((p) => { if (p[id]?.token === e.token) delete p[id]; }); };
      const seen = this.editsOf(id);
      let msg: any;
      try { msg = await this.send("GET", path); }
      catch (err) { if (/discord 404/.test(String(err))) { drop(); return "left"; } throw err; }
      const comps: any[] = Array.isArray(msg?.components) ? msg.components : [];
      // Answered or closed meanwhile: left as it is.
      if (!this.openCard(id)) { drop(); return "left"; }
      // Review round 2 of PR 284: judged by the recorded ids on the card as Discord shows it now, not the whole tree.
      const now = greyedState(comps, e.ids);
      if (now === "none") { drop(); return "left"; }                 // its answer buttons were replaced or taken off
      // A pending grey (sent just before an old process died) can land late: looked at again for a few minutes.
      if (now !== "greyed" && e.state === "pending" && this.d.now() - Math.max(e.at, this.startedAt) < PAUSE_PENDING_GRACE_MS) return "skip";
      if (now === "clear") { drop(); return "left"; }                // never greyed (its edit didn't land), or back already
      // Only some of them still there, or some on again: not put back safely. Kept, so the stuck-card notice reaches him.
      if (now === "mixed") throw new Error("its greyed buttons changed meanwhile, so they can't be put back safely");
      // Put back only on exactly the tree the grey left; any other change keeps it greyed, and the notice reaches him.
      if (!stillGreyed(comps, e)) throw new Error("its greyed buttons changed meanwhile, so they can't be put back safely");
      // Right before the edit: no stop begun, and no tap's answer changed the card since the read.
      if (this.stopping || this.editsOf(id) !== seen) return "skip";
      this.edited(id);
      await this.send("PATCH", path, { components: ungreyed(comps, e.ids) });
      drop();
      return "back";
    }));
  }
  // Cards never stay greyed silently: one stuck PAUSE_STUCK_MS is told to him once, by what it asked, then dropped.
  private async stuck(ids: string[]): Promise<number> {
    const now = this.d.now(), over: [string, PausedCard][] = [];
    try { this.keepPaused((p) => { for (const id of ids) if (p[id] && now - (p[id].failing ??= now) >= PAUSE_STUCK_MS) over.push([id, p[id]]); }); }
    catch { return 0; }
    const fresh = over.filter(([, e]) => !this.told.has(e.token)), s = this.d.load();
    const name = (id: string) => { const m = s.messages[id], t = m?.q?.q ?? (m?.card != null ? s.cards[String(m.card)]?.text : "");
      return t ? `"${excerpt(String(t).split("\n")[0], 80).replace(/"/g, "'")}"` : "a card"; };
    if (fresh.length && !await this.tell(`${fresh.length === 1 ? "A card" : `${fresh.length} cards`} greyed for Cain's restart couldn't get its buttons back: ${fresh.map(([id]) => name(id)).join("; ")}. Answer in words, or ask Cain for a fresh card.`)) return 0;
    // Review round 2 of PR 284: only the line; a card is never edited from an old copy of its buttons.
    for (const [, e] of over) this.told.add(e.token);
    try { this.keepPaused((p) => { for (const [id, e] of over) if (p[id]?.token === e.token) delete p[id]; }); } catch { }
    return 0;
  }
  private async journalStuck(): Promise<number> {
    this.journalBad ??= this.d.now();
    if (this.journalBad !== -Infinity && this.d.now() - this.journalBad >= PAUSE_STUCK_MS
      && await this.tell("Cain can't read his note of the cards he greyed for a restart, so some may stay greyed. Answer in words, or ask Cain for a fresh card.")) this.journalBad = -Infinity;
    return 0;
  }
  private async tell(text: string): Promise<boolean> {
    try { await this.notice(text); return true; } catch (e) { this.log(`couldn't tell him of greyed cards: ${String(e).slice(0, 80)}`); return false; }
  }
  // 0.34.1: an answer from his site on a card greyed for a restart waits for its buttons, like a tap. Only a grey
  // Discord confirmed counts; a record that can't be read turns nothing away (the card's own check still holds).
  private greyedNow(id: string): boolean {
    if (!this.d.paused) return false;
    try { return this.pausedNow()[id]?.state === "greyed"; } catch { return false; }
  }

  // -- the sweep: every minute, and at start ---------------------------------------
  async sweep(): Promise<void> {
    if (this.sweeping) return;
    this.sweeping = true;
    try {
      for (const id of [...this.editCount.keys()]) if (!this.openCard(id) && !this.editQueue.has(id)) this.editCount.delete(id);   // PR 284 round 1
      if (!this.d.load().migrated) {
        try { await this.migrate(); } catch (e) { this.log(`couldn't look over the cards already posted yet: ${String(e).slice(0, 80)}`); }
      }
      this.backfillLabels();
      for (const [id, m] of Object.entries(this.d.load().messages)) if (m.owed) this.payCain(id, true);
      await this.sendOwedToggle();
      await this.retryLandings();
      await this.retryDecisions();
      this.capSweep();
      await this.checkKey();
      await this.showDue();
      await this.decide();
      await this.stripDue();
      await this.releaseHeld();
      await this.inStopQueue(() => this.placeStop());   // last: moves are the lowest priority
    } finally { this.sweeping = false; }
  }

  // Cards from before 0.9.0 recorded no labels: they're filled in once, from what the link
  // still knows for sure (an ask's options, a specialist card's rows while it has them, a
  // Stop notice's toggle, a live morning message's toggle). What it can't know stays
  // unknown: a specialist card whose rows a strip already emptied, a morning message whose
  // button came off. Unknown is never "no buttons": the replay reads it as can't tell.
  private backfillLabels(): void {
    const s = this.d.load();
    if (s.labelled) return;
    for (const m of Object.values(s.messages)) {
      if (m.labels) continue;
      const c = m.card !== undefined ? s.cards[String(m.card)] : undefined;
      const known = m.q ? [...m.q.options] : c?.rows.length ? labelsOf(c.rows)
        : m.toggle ? [m.toggle === RESUME ? "Turn back on" : "Stop"]
        : m.kind === "morning" && m.buttons ? [this.stopped().stopped ? "Turn back on" : "Stop"] : undefined;
      if (known) m.labels = known;
    }
    s.labelled = true;
    this.d.save(s);
  }

  // A card with buttons that Cain hasn't shown in time goes out by itself, under no item,
  // and he's told: the owner's card reaches him within its life, whatever Cain is doing.
  // If it can't go out, Cain hears so once, and the link keeps trying. One whose own
  // expiry passes first is marked expired, never goes out, and Cain hears what it was.
  // Cards without buttons, Stop notices and cards from before 0.7.2 (no due time) are
  // left as they are.
  private async showDue(): Promise<void> {
    const now = this.d.now();
    const s = this.d.load();
    const due: number[] = [];
    const lapsed: string[] = [];
    let marked = false;
    for (const [k, c] of Object.entries(s.cards)) {
      if (c.shown || c.outcome || c.due == null || !c.rows.length) continue;
      const gone = c.expires != null && c.expires <= now;
      if (gone && !c.posting) {
        c.outcome = "expired"; marked = true;
        if (!c.lapseTold) { c.lapseTold = true; lapsed.push(lapsedLine(Number(k), c)); }
        this.log(`card ${k} expired before it went out; it won't be posted`);
      } else if (gone || c.due <= now) due.push(Number(k));      // a post whose answer was lost is looked for first
    }
    if (marked) this.d.save(s);
    for (const l of lapsed) this.d.relay(l);
    for (const id of due) {
      let out: Put;
      try { out = await this.putUp(id, { item: "none", question: "" }, true); }
      catch (e) {
        if (e instanceof Refusal) {                        // it lapsed just now: the post marked it expired
          const s2 = this.d.load();
          const c = s2.cards[String(id)];
          // Told once: not again if he knows, nor while his own show of it is about to tell him.
          if (c && !c.lapseTold && !this.cainWaits.has(id)) { c.lapseTold = true; this.d.save(s2); this.d.relay(lapsedLine(id, c)); }
          continue;
        }
        this.log(`couldn't post card ${id} by itself; the next sweep tries again: ${reason(e)}`);
        if (/discord 429/.test(String(e))) break;          // rate limited: the rest at the next sweep
        const s2 = this.d.load();
        const c = s2.cards[String(id)];
        if (c && !c.told && !c.shown && !c.outcome) {
          c.told = true;
          this.d.save(s2);
          this.d.relay(failedLine(id, c, e, e instanceof Unsure, this.d.now()));
        }
        continue;
      }
      if (!out.first) continue;                        // Cain's own show got there first
      const c = this.d.load().cards[String(id)];
      this.log(`card ${id} went out by itself: Cain hadn't shown it in time`);
      this.d.relay(out.fromLink === false ? foundLine(id, c, out.message) : wentOutLine(id, c, out.message));
    }
  }

  // Once: cards posted before 0.7.0. His DM is the truth about which still have buttons.
  private async migrate(): Promise<void> {
    const { dm, bot } = await this.identity();
    const found: any[] = [];
    let before = "";
    for (let page = 0; page < HISTORY_PAGES; page++) {
      const batch = await this.rest("GET", `/channels/${dm}/messages?limit=100${before ? `&before=${before}` : ""}`);
      if (!Array.isArray(batch) || batch.length === 0) break;
      for (const m of batch) {
        const ids = buttonIds(m?.components);
        if (String(m?.author?.id ?? "") === bot && ids.length && ids.every((x) => x.startsWith("k:") || x.startsWith("q:"))) found.push(m);
      }
      before = String(batch[batch.length - 1].id);
      if (batch.length < 100) break;
    }
    const now = this.d.now();
    const s = this.d.load();
    const seen = new Set<string>();
    for (const m of found) {
      const id = String(m.id);
      seen.add(id);
      const rec = s.messages[id];
      if (rec?.kind) continue;                                   // a 0.7.0 card: the usual rules
      if (!rec) {
        if (snowflakeTime(id) > now - SETTLE_MS) continue;       // may be on its way into the state
        s.messages[id] = { digest: digest(m.content ?? "", m.components), until: now + REMEMBER_MS, kind: "legacy",
          item: "none", posted: snowflakeTime(id), buttons: true, outcome: "expired", why: "posted before 0.7.0",
          labels: labelsOf(m.components) };
        continue;
      }
      const posted = rec.until - REMEMBER_MS;
      Object.assign(rec, { item: "none", question: "", posted, buttons: true, labels: rec.labels ?? labelsOf(m.components) });
      // Every ask from before 0.7.0 expires now, answered or not, even one from this
      // morning: it was asked the old way, and the morning check-in asks again exactly.
      if (rec.card !== undefined) Object.assign(rec, { kind: "card", expires: s.cards[String(rec.card)]?.expires ?? null });
      else if (rec.q) Object.assign(rec, { kind: "ask", outcome: "expired", why: "posted before 0.7.0" });
      else Object.assign(rec, { kind: "morning", question: "morning", expires: null });
    }
    // Older than the look went back (or no buttons left): an unanswered ask may still
    // have its buttons, so it's taken off too; either way a tap on it does nothing.
    for (const [id, rec] of Object.entries(s.messages)) {
      if (rec.kind || seen.has(id)) continue;
      const ask = !!rec.q;
      Object.assign(rec, { kind: rec.card !== undefined ? "card" : ask ? "ask" : "morning", item: "none",
        posted: rec.until - REMEMBER_MS, buttons: ask && !rec.q!.used },
        ask ? { outcome: "expired", why: "posted before 0.7.0" } : {});
    }
    s.migrated = true;
    this.d.save(s);
    this.log(`looked over the cards already posted: ${found.length} with buttons`);
  }

  // Which live cards stopped mattering, and why.
  private async decide(): Promise<void> {
    const now = this.d.now();
    const pulls = new Map<string, string>();       // Ship card -> "head moved" or "merged or closed"
    if (this.d.pull) {
      for (const [id, m] of Object.entries(this.d.load().messages)) {
        if (m.kind !== "ship" || !m.ship || !live(m, now)) continue;
        if ((this.headChecked.get(id) ?? -Infinity) + HEAD_EVERY_MS > now) continue;
        this.headChecked.set(id, now);
        const p = await this.d.pull(m.ship.pr).catch(() => null);
        // A card for a head already in main stays: his tap on it gives the token to
        // install it (after a Stop came between landing and installing).
        const landedHere = p?.merged === true && p.head?.toLowerCase() === m.ship.head;
        if (p?.open === false && !landedHere) pulls.set(id, "merged or closed");
        else if (p?.head && p.head.toLowerCase() !== m.ship.head) pulls.set(id, "head moved");
      }
    }
    const f = this.files();
    const holds = parseHolds(f.holds);              // null: can't be read, so no hold decides anything
    const closed = closedItems(f.pending);
    const s = this.d.load();
    const newest = new Map<string, string>();
    for (const [id, m] of Object.entries(s.messages)) {
      const k = rivalKey(m);
      if (!k || !live(m, now)) continue;
      const cur = newest.get(k);
      if (!cur || (m.posted ?? 0) > (s.messages[cur].posted ?? 0)
          || ((m.posted ?? 0) === (s.messages[cur].posted ?? 0) && newerId(id, cur))) newest.set(k, id);
    }
    // Two passes (review of 0.27.6): every other close reason first, then a notice superseded by a survivor.
    const closing = new Map<string, string>();
    for (const [id, m] of Object.entries(s.messages)) {
      // Fix round 3 of 0.27.6: any record with buttons still closes here (expiry, forgetting); only the noticeOver pass
      // below wants buttons literally true.
      if (!m.buttons || m.outcome || !m.kind) continue;
      const item = boundItem(m);
      let why = "";
      if (m.expires != null && m.expires <= now) why = "expired";
      else if (m.until - DAY <= now) why = "forgetting";
      else if (pulls.has(id)) why = pulls.get(id)!;
      else if (item && closed.has(item.toUpperCase())) why = "item closed";
      // Cain 0.28.2: a retired grant or ship-or-hold card still up (0.19.1: a tap on one writes nothing) had no end of
      // its own, so it stayed in Needs you for weeks. It closes here.
      // Fix round 1: only those two cards, by the exact shape their retired posters wrote (retiredCard).
      else if (retiredCard(m)) why = retiredCard(m) === "decision" ? RETIRED_DECISION : RETIRED_GRANT;
      else if (retryLanded(m, s.messages)) why = RETRY_LANDED;    // Cain 0.28.3
      else if (item && holds && heldElsewhere(holds, item)) why = "held elsewhere";
      else { const k = rivalKey(m); if (k && newest.get(k) !== id) why = "replaced"; }
      if (why) closing.set(id, why);
    }
    const over = new Set<string>();
    for (const [id, m] of Object.entries(s.messages)) {
      if (m.buttons !== true || m.outcome || !m.kind || closing.has(id)) continue;
      const o = noticeOver(id, m, s.messages, now, new Set(closing.keys()));
      if (o) { closing.set(id, o.why); over.add(id); }
    }
    const told: [string, Shown, string][] = [];
    for (const [id, why] of closing) {
      const m = s.messages[id];
      m.outcome = over.has(id) || why === "replaced" ? "replaced" : "expired"; m.why = why;
      told.push([id, m, why]);
    }
    if (!told.length) return;
    this.d.save(s);
    for (const [id, m, why] of told) {
      const because: Record<string, string> = {
        "head moved": "the pull request's head moved, so that go would ship something else. Show a new Ship card for the new head once it's ready.",
        "merged or closed": "the pull request was merged or closed.",
        "item closed": `${m.item} is closed in PENDING.md.`,
        "held elsewhere": `${m.item} is now held by another session. Don't ask him about it or say who has it.`,
      };
      if ((m.kind !== "ask" && m.kind !== "ship") || !because[why]) continue;
      const what = m.kind === "ship" ? `Ship card for ${m.ship?.pr}` : `question ${about(m.item, m.question) || `"${excerpt(m.q?.q ?? "", 60)}"`}`;
      this.d.relay(`Your ${what} (Discord message ${id}) was taken off: ${because[why]} Nothing to tell him.`);
    }
  }

  private async stripDue(): Promise<void> {
    const due = Object.entries(this.d.load().messages).filter(([, m]) => m.buttons && m.outcome).map(([id]) => id);
    for (const id of due) if ((await this.strip(id)) === "limited") break;   // the rest at the next sweep
  }

  private async stripAll(ids: string[]): Promise<void> {
    for (const id of ids) if ((await this.strip(id)) === "limited") break;
  }

  // Buttons off, and the card says what happened. Best effort: what fails is tried
  // again at the next sweep.
  private async strip(id: string): Promise<"done" | "failed" | "limited"> {
    const m = this.d.load().messages[id];
    if (!m || !m.buttons) return "done";
    const line = outcomeLine(m);
    const gone = () => {
      const s = this.d.load();
      const r = s.messages[id];
      if (r) { r.buttons = false; r.off = this.d.now(); if (r.q) r.q.used = true; this.d.save(s); }
      return "done" as const;
    };
    const failed = (e: unknown) => {
      if (/discord 404/.test(String(e))) return gone();
      this.log(`couldn't take a card's buttons off: ${String(e).slice(0, 80)}`);
      return /discord 429/.test(String(e)) ? "limited" as const : "failed" as const;
    };
    let dm: string;
    try { dm = (await this.identity()).dm; } catch (e) { this.log(`can't reach Discord to take buttons off: ${String(e).slice(0, 80)}`); return "limited"; }
    const body: any = { components: [], allowed_mentions: { parse: [] } };
    if (line) {
      try {
        const cur = await this.rest("GET", `/channels/${dm}/messages/${id}`);
        body.content = withLine(String(cur?.content ?? ""), this.ownWords("outcome line", "link", line, id));
      } catch (e) { return failed(e); }
    }
    let msg: any;
    try { msg = await this.rest("PATCH", `/channels/${dm}/messages/${id}`, body); } catch (e) { return failed(e); }
    const s = this.d.load();
    const r = s.messages[id];
    if (r) {
      r.buttons = false;
      r.off = this.d.now();
      r.digest = digest(String(msg?.content ?? body.content ?? ""), []);
      if (r.q) r.q.used = true;
      if (r.card !== undefined && s.cards[String(r.card)]) s.cards[String(r.card)].rows = [];
      this.d.save(s);
    }
    this.log(`took the buttons off a card (${r?.why ?? r?.outcome ?? "done"})`);
    return "done";
  }

  // Held asks that can no longer go out: expired before their turn (at the morning
  // check-in), or their item closed or moved to someone else meanwhile.
  private dropStaleHeld(): string[] {
    const s = this.d.load();
    const now = this.d.now();
    const f = this.files();
    const holds = parseHolds(f.holds);
    const closed = closedItems(f.pending);
    const keep: Ask[] = [], lines: string[] = [];
    for (const h of s.held ?? []) {
      const what = about(h.item, h.question) || `"${excerpt(h.text, 60)}"`;
      const item = h.item !== "none" ? h.item : "";
      if (h.expires <= now) lines.push(`Your held question ${what} was never shown: it expired at the morning check-in. Ask again if it still matters.`);
      else if (item && closed.has(item.toUpperCase())) lines.push(`Your held question ${what} was dropped unasked: ${item} is closed in PENDING.md.`);
      else if (item && holds && heldElsewhere(holds, item)) lines.push(`Your held question ${what} was dropped unasked: ${item} is now held by another session. Don't ask him about it or say who has it.`);
      else keep.push(h);
    }
    if (lines.length) { s.held = keep; this.d.save(s); for (const l of lines) this.d.relay(`${l} Nothing to tell him.`); }
    return lines;
  }

  // When no ask is open, the next held one goes out, and Cain is told it has.
  async releaseHeld(): Promise<void> {
    this.dropStaleHeld();
    await this.serial(async () => {
      const s = this.d.load();
      if (this.openAsk(s, this.d.now()) || !(s.held ?? []).length) return;
      const next = s.held!.shift()!;
      this.d.save(s);
      // A held ask, one from an older version too, is checked again under today's rules before
      // it goes out (its question and every option): one that fails them is dropped, never
      // retried as it is, and Cain asks again in words that pass. One held only because the
      // review service's lines can't be read just now waits in line for the next sweep (until
      // its own expiry), since its words may be fine. The lines are read once, so the check and
      // what its result means can't disagree when they come back in between.
      const published = this.published();
      try { this.recheckHeld(next, published); }
      catch (e) {
        if (!(e instanceof Refusal)) throw e;
        const waiting = published === null && [next.text, ...next.options].some((t) => claimsReview(t));
        if (waiting) {
          const s2 = this.d.load();
          s2.held = [next, ...(s2.held ?? [])];
          this.d.save(s2);
          this.log("a held question waits: the review service's lines can't be read just now");
          return;
        }
        const what = about(next.item, next.question);
        this.d.relay(`Your held question${what ? ` ${what}` : ""} wasn't posted: ${e.message} Ask it again in words that pass, if it still matters. Nothing to tell him.`);
        return;
      }
      let id: string;
      try { id = await this.postAsk(next); }
      catch (e) {
        const s2 = this.d.load();
        s2.held = [next, ...(s2.held ?? [])];
        this.d.save(s2);
        this.log(`couldn't post a held question; it goes out at the next sweep: ${String(e).slice(0, 80)}`);
        return;
      }
      const what = about(next.item, next.question);
      this.d.relay(`Your held question${what ? ` ${what}` : ""} is now in front of Dane (Discord message ${id}): "${excerpt(next.text, 120)}" Nothing to tell him.`);
    });
  }
}

// -- the gateway protocol, without the socket (main.ts owns the socket) ----------------
export const INTENTS = 1 << 13;          // DIRECT_MESSAGE_REACTIONS: reactions, never messages
export const FATAL: Record<number, string> = { 4004: "token refused", 4010: "invalid shard",
  4011: "sharding required", 4012: "invalid version", 4013: "invalid intents", 4014: "intents not allowed" };

export class Protocol {
  seq: number | null = null;
  session: string | null = null;
  resumeUrl: string | null = null;
  interval = 0;
  lastAck = 0;
  constructor(private send: (o: unknown) => void, private token: () => string,
              private on: { ready?: () => void; interaction?: (d: any) => void; reaction?: (d: any) => void },
              private now: () => number = Date.now) {}

  identifyOrResume(): void {
    if (this.session) this.send({ op: 6, d: { token: this.token(), session_id: this.session, seq: this.seq } });
    else this.send({ op: 2, d: { token: this.token(), intents: INTENTS,
      properties: { os: "linux", browser: "cain-link", device: "cain-link" } } });
  }

  beat(): void { this.send({ op: 1, d: this.seq }); }
  dead(): boolean { return this.interval > 0 && this.now() - this.lastAck > this.interval * 2 + 5000; }

  // Returns "reconnect" when the socket should be dropped and opened again.
  handle(m: any): "ok" | "reconnect" {
    if (m.s != null) this.seq = m.s;
    switch (m.op) {
      case 10: this.interval = m.d.heartbeat_interval; this.lastAck = this.now(); this.identifyOrResume(); return "ok";
      case 11: this.lastAck = this.now(); return "ok";
      case 1: this.beat(); return "ok";
      case 7: return "reconnect";
      case 9: if (!m.d) { this.session = null; this.seq = null; } return "reconnect";
      case 0:
        if (m.t === "READY") { this.session = m.d.session_id; this.resumeUrl = m.d.resume_gateway_url; this.on.ready?.(); }
        else if (m.t === "RESUMED") this.on.ready?.();
        else if (m.t === "INTERACTION_CREATE") this.on.interaction?.(m.d);
        else if (m.t === "MESSAGE_REACTION_ADD") this.on.reaction?.(m.d);
        return "ok";
    }
    return "ok";
  }

  closed(code: number): "fatal" | "fresh" | "resume" {
    if (FATAL[code]) return "fatal";
    if (code === 4007 || code === 4009) { this.session = null; this.seq = null; return "fresh"; }
    return "resume";
  }
}
