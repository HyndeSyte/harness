// The probe (Cain 0.14.0): what decides, with no files, clocks or network, so the tests can drive
// every edge. probe/main.ts (root) gathers the facts and acts. This release only alarms: nothing in
// it restores, rolls back or calls the Supervisor.
//
// What the probe measures (DOCS.md, "What 0.14.0 does"):
//   - liveness, every 5 minutes, with no model call: the Discord plugin's process is up, his tmux
//     session is there, the link's Discord gateway connection is up and acknowledged recently, and
//     typed input went into his session since the last check-in over an hour old. These show his
//     parts are running, not that he answers you: they can say alive while messages are lost;
//   - the hourly liveness check of his session: a fixed line handed to his session by root's
//     broker, which he must answer with the fixed reply through the reply tool. It shows his
//     session takes a turn, not that your messages reach him. A real round trip is a later item.
//   - repeated early exits of his session: every start is kept in /data with how the run before it
//     ended. More than 3 early exits (an unasked end within 5 minutes of the run's start) in 30
//     minutes alarm;
//   - repeated late error exits of his session: more than 4 non-zero exits after the 5-minute mark
//     in 60 minutes alarm (his own user can cause one, so they are counted apart);
//   - repeated restarts whose end root never saw (no exit recorded for the run and no valid asked mark;
//     sixth round): more than 3 in 30 minutes, more than 6 in 60 minutes, or (seventh round) more than
//     8 in 24 hours alarm that his session keeps restarting. Those three windows are the bound: a slower
//     pace than all three stays under them. That is a cadence, not a confirmed exit, and its alarm says so;
//   - repeated starts of his App's container: more than 3 counted starts in 30 minutes alarm. A start
//     after a stop that was asked for (the Supervisor's stop or update) and the first two starts
//     within 10 minutes of a version change aren't counted there;
//   - repeated asked restarts of his App's container (seventh round): every stop the Supervisor asks for
//     arrives as the same SIGTERM, whoever asked (the owner, an automation, a watchdog), so asked starts
//     are counted in their own windows: more than 6 in 60 minutes, or (eighth round) more than 12 in 24
//     hours, alarm that the App keeps being restarted;
//   - every start together, whatever its kind (eighth round): each container start (boot, asked or update)
//     and each restart of his session after an early exit, an unseen end or a late error exit, counted in
//     one combined window: more than 8 in 60 minutes, or more than 12 in 24 hours, alarm that the App keeps
//     starting, with the counts by kind. A loop that mixes kinds (5 asked and 3 unseen in an hour) or
//     paces one kind under its own limits can't stay under this one. The per-kind windows stay as they are.
// Within a day of a version change, the early-exit, unseen, container, asked-restart or combined-start loop also says so (a first record
// counts as an install, Cain 0.15.0); outside that day an alarm gives the count, the window and what root saw only.
// The owner's Stop (stop.json) stops jobs, cards and merges, not his session, so none of this reads it.
// Only the App's own stopped mode (the mode file says none) silences the liveness alarms and pings.

export const PASS_EVERY_S = 300;
export const SLACK_S = PASS_EVERY_S / 2;         // each deadline compared with half a pass of slack (pass jitter)
// The liveness ask's two constants (Cain 0.21.0, the session stop signal), in this one place: an ask
// every 15 minutes, answered within 10. A frozen session is told within ASK_EVERY_S + ANSWER_S +
// PASS_EVERY_S = 15 + 10 + 5 = 30 minutes (STOP_BOUND_S; DOCS.md, "If his session stops"). It costs 96
// asks a day where the hourly check made 24: 72 more short turns a day.
export const ASK_EVERY_S = 15 * 60;
export const ANSWER_S = 10 * 60;
export const WORK_MAX_S = 60 * 60;               // a turn at work extends the hourly window this much at most
export const STARTS_WINDOW_S = 30 * 60;
export const STARTS_MAX = 3;                     // more than this many early exits in the window
export const SHORT_RUN_S = 5 * 60;               // a run that ended unasked within this of its start exited early
export const SELF_WINDOW_S = 60 * 60;
export const SELF_MAX = 4;                       // more than this many late error exits in the hour
export const UNSEEN_WINDOW_S = 60 * 60;
export const UNSEEN_MAX = 6;                     // more than this many restarts with the end unseen in the hour
export const UNSEEN_TIGHT_MAX = 3;               // or more than this many in STARTS_WINDOW_S (a tight loop)
export const UNSEEN_DAY_S = 24 * 3600;
export const UNSEEN_DAY_MAX = 8;                 // or more than this many in a day (a slow loop, seventh round)
export const ASKED_WINDOW_S = 60 * 60;
export const ASKED_MAX = 6;                      // more than this many asked container starts in the hour
export const ASKED_DAY_S = 24 * 3600;
export const ASKED_DAY_MAX = 12;                 // or more than this many in a day (eighth round)
export const ALL_WINDOW_S = 60 * 60;
export const ALL_MAX = 8;                        // more than this many starts of every kind together in the hour
export const ALL_DAY_S = 24 * 3600;
export const ALL_DAY_MAX = 12;                   // or more than this many in a day (eighth round)
export const DEFER_MAX_S = 2 * 3600;             // the hourly line waits for a turn at most this long
export const TURN_LONG_S = 2 * 3600;             // a turn at work this long alarms, once a stretch
export const BOOTS_MAX = 3;                      // more than this many counted container starts in the window
export const UPDATE_BOOT_S = 10 * 60;            // starts this soon after a version change may be the update's own
export const UPDATE_BOOTS = 2;                   // and the first this many of them aren't counted
export const STOP_MARK_S = 5 * 60;               // a stop mark older than this, at the next container start, doesn't count
export const START_ID = /^[0-9a-f]{16}$/;        // the run script's own id for one start of it (the asked mark is bound to it)
export const OWNER_QUIET_S = 5 * 60;             // no ask within this of a message of the owner's (inside the stop bound)
export const INSTALL_WINDOW_S = 24 * 3600;
export const GATEWAY_ACK_S = 180;                // Discord acknowledges the link's heartbeat every ~41 s
export const INPUT_GRACE_S = 3600;               // a check-in has its hour to go in (watch.sh)
export const CHECKIN_SLOTS = ["0710", "1230", "1730"];

// The hourly liveness check. The chat id is no Discord chat (no real id starts with zeros): the
// broker answers a reply to it itself and never sends it on, to Discord or to the gate.
export const PROBE_CHAT = "000000000000000000";
export const PROBE_REPLY = "probe answered";
export const PROBE_LINE = `The liveness check from your App, not from Dane: answer at once with the reply tool, chat_id ${PROBE_CHAT}, text exactly "${PROBE_REPLY}", and nothing else. Nothing to tell him.`;

export type Layer = "plugin" | "tmux" | "gateway" | "input";
export const LAYER_WORDS: Record<Layer, string> = {
  plugin: "the Discord plugin isn't running",
  tmux: "his session isn't there",
  gateway: "the link's Discord connection isn't acknowledged",
  input: "nothing typed has gone into his session since the last check-in",
};

// What his screen shows, read from a capture of his pane (prompt-state.sh for his prompt, and the
// sign-in and API-error screens by their words in the last lines). "signin" is a sign-in under way (its menu,
// its link, the code to paste), with no prompt of his: no fresh start cuts into it. "refused": Claude Code says
// there that his sign-in was refused, whatever else shows; not looked for (words: false) once his transcript
// says that line is only his output (transcriptSays). Neither means anything by itself (signedOut).
export type Screen = "ready" | "working" | "signin" | "refused" | "api" | "other";
const SIGNIN = /select login method|paste.*code|oauth\/authorize/i;
// Claude Code's own refusal lines (their words in 2.1.317), told from the same words in his output by their
// shape: its mark, then one of its fixed messages and nothing else on the line. Its renewal notice is none.
const REFUSED = new RegExp("^[\\s│]*[●⏺⎿]\\s*(?:" + [
  "(?:not logged in|oauth token revoked|login expired|invalid api key)\\s*[·∙•]\\s*(?:please run /login|fix external api key)[\\s│]*$",
  "please run /login\\s*[·∙•]\\s*api error: 40[13]\\b", "(?:failed to authenticate\\. )?api error: 401\\s*(?:[{·]|$)",
  "failed to authenticate: oauth token revoked\\.", "your session has expired\\. please run /login"].join("|") + ")", "i");
const AUTH = /\b40[13]\b|authentication_error|invalid api key|run \/login/i;            // never the API not answering
const API = /api error|overloaded_error|internal server error|request timed out|connection error|api_error|rate_limit_error|\b(500|502|503|529)\b.*(error|status)|retrying in \d+/i;
export function screenOf(capture: string, promptState: string, words = true): Screen {
  const last = capture.split("\n").filter((l) => l.trim()).slice(-12);
  const ps = promptState.trim();
  const working = last.some((l) => /esc to interrupt/i.test(l));
  if (words && last.some((l) => REFUSED.test(l))) return "refused";
  if (!working && ps !== "ready" && ps !== "draft" && last.some((l) => SIGNIN.test(l))) return "signin";
  const api = last.some((l) => API.test(l) && !AUTH.test(l));
  if (working) {
    // A turn at work that is only retrying the model's API is the API not answering.
    return api ? "api" : "working";
  }
  if (api) return "api";
  return ps === "ready" ? "ready" : "other";
}

export interface Facts {
  now: number;                                   // seconds
  plugin: boolean;                               // a process of the Discord plugin's server runs
  tmux: boolean;                                 // tmux says his session is there
  gateway: { state: string; ack: number } | null;   // the link's /run/cain/link-gateway.state
  delivered: number | null;                      // /data/checkin.delivered: when typed input last went in
  slot: number | null;                           // the last check-in, over INPUT_GRACE_S old (lastSlot)
}

export function layers(f: Facts): Layer[] {
  const failed: Layer[] = [];
  if (!f.plugin) failed.push("plugin");
  if (!f.tmux) failed.push("tmux");
  if (!f.gateway || f.gateway.state !== "connected" || !(f.gateway.ack > 0) || f.now - f.gateway.ack > GATEWAY_ACK_S) failed.push("gateway");
  if (f.slot !== null && !(f.delivered !== null && f.delivered >= f.slot)) failed.push("input");
  return failed;
}

// The offset of a time zone from UTC at an instant, in seconds (east positive).
function tzOffset(atS: number, tz: string): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit",
    day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(atS * 1000));
  const n = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return (Date.UTC(n("year"), n("month") - 1, n("day"), n("hour") % 24, n("minute"), n("second")) / 1000) - atS;
}
// The epoch seconds of a wall-clock time in a time zone.
export function localTime(y: number, m: number, d: number, hh: number, mm: number, tz: string): number {
  const guess = Date.UTC(y, m - 1, d, hh, mm) / 1000;
  const first = guess - tzOffset(guess, tz);
  return guess - tzOffset(first, tz);
}
// The newest check-in time that is at least INPUT_GRACE_S before now: typed input must have gone in
// since then. null when none is found in the last three days (it can't happen with three a day).
export function lastSlot(now: number, tz: string, grace = INPUT_GRACE_S): number | null {
  const edge = now - grace;
  let best: number | null = null;
  for (let back = 0; back < 3; back++) {
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" })
      .format(new Date((now - back * 86400) * 1000)).split("-").map(Number);
    for (const s of CHECKIN_SLOTS) {
      const t = localTime(day[0], day[1], day[2], Number(s.slice(0, 2)), Number(s.slice(2)), tz);
      if (t <= edge && (best === null || t > best)) best = t;
    }
  }
  return best;
}

// -- the hourly liveness check --------------------------------------------------------------------
// deferred: when the hourly line first came due and was held back (a turn at work, or the owner's
// 5 minutes), cleared once it is asked. busy: when his screen was first seen at work in the current
// stretch, cleared when it isn't. turnTold: the stretch (its busy) whose long turn was alarmed.
// out, by: since when, and by what, he looks signed out with no check answered since (signedOut). line: since
// when a refusal stands on his screen without a break (transcriptSays).
// tx, grew, since: the stop signal's (stopJudge): his transcript as last seen, when it last changed, and
// when the judgement last (re)started (a restart, a failed layer, the App's own stop).
export interface Hourly { asked?: number; answered?: number; timedOut?: number; deferred?: number; busy?: number; turnTold?: number; out?: number; by?: Seen; line?: number; tx?: string; grew?: number; since?: number }
export type HourlyState = "none" | "waiting" | "answered" | "timeout";
// working: his screen is at work on a turn now. A long turn isn't a missed answer: the window
// stretches while the screen is at work, up to WORK_MAX_S more.
export function hourlyState(h: Hourly, now: number, working = false): HourlyState {
  if (!h.asked) return "none";
  if (h.answered && h.answered >= h.asked) return "answered";
  const age = now - h.asked;
  if (age < ANSWER_S) return "waiting";
  if (working && age < ANSWER_S + WORK_MAX_S) return "waiting";
  return "timeout";
}
// Ask now? Only while his session isn't excused (core stopExcused), never within OWNER_QUIET_S of a
// message of the owner's reaching his session (ownerAt, the broker's note of when), never while the last
// ask waits for its answer, and once every ASK_EVERY_S (a failed ask too), with half a pass of slack so a
// pass a second early still asks. An ask held back is asked at the next pass that may, or once it came
// due DEFER_MAX_S ago anyway. Every hold here counts inside the stop bound (stopJudge's cap).
export function clockDue(h: Hourly, now: number): boolean {
  if (hourlyState(h, now) === "waiting") return false;
  return !h.asked || now - h.asked >= ASK_EVERY_S - SLACK_S;
}
export function askDue(h: Hourly, now: number, screenFree: boolean, ownerAt: number | null = null): boolean {
  if (!clockDue(h, now)) return false;
  if (h.deferred !== undefined && now - h.deferred >= DEFER_MAX_S) return true;
  if (!screenFree) return false;
  if (ownerAt !== null && now - ownerAt < OWNER_QUIET_S) return false;
  return true;
}
// How long his screen has been at work without a break, in minutes, once it is TURN_LONG_S or more
// and that stretch wasn't alarmed yet; else null. The liveness layers never wait on this.
export function longTurn(h: Hourly, now: number): number | null {
  if (h.busy === undefined || now - h.busy < TURN_LONG_S || h.turnTold === h.busy) return null;
  return Math.floor((now - h.busy) / 60);
}

// -- one pass ---------------------------------------------------------------------------------------
// status: "ok" passed; "failed" a liveness check failed; "signin" or "refused" he is signed out and didn't
// answer (signedOut); "api" his screen says why he can't answer (both alarmed as that, never as a
// failure); "stopped" the App's own stopped mode (the mode
// file says none: the App stopped his session on purpose and told the owner itself), no alarm and no
// ping. The owner's Stop is none of these: his session keeps running and answering through it.
export type Status = "ok" | "failed" | "signin" | "refused" | "api" | "stopped";
export interface Pass { at: number; ok: boolean; failed: string[]; hourly: HourlyState; status?: Status }
export function pass(f: Facts, h: Hourly, o: { screen?: Screen; appStopped?: boolean; out?: "signin" | "refused" | null } = {}): Pass {
  const failed: string[] = layers(f);
  const hourly = hourlyState(h, f.now, o.screen === "working");
  if (hourly === "timeout") failed.push("answer");
  const ok = failed.length === 0 && !o.out;      // signed out: no ping either, while a new check waits
  let status: Status = ok ? "ok" : "failed";
  if (o.appStopped) status = "stopped";
  else if (o.out) status = o.out;
  else if (o.screen === "api") status = "api";
  return { at: f.now, ok, failed, hourly, status };
}
// The outside heartbeat hears from the probe only when every check passed. A missed ping is the alarm
// from outside. The owner's Stop doesn't touch it (his session runs on); only the App's own stopped
// mode, which already told him, does: then no pass passes and nothing is pinged.
export function shouldPing(p: Pass): boolean { return p.ok === true && p.failed.length === 0 && p.status !== "stopped"; }
// The alarm the App raises for a pass, or null: two failed passes in a row (or a missed hourly
// answer, at once); signed out or an API screen as that, at once; never in the App's own stopped mode.
export type AlarmKind = "probe" | "needs-signin" | "signin-refused" | "api-down";
export function alarmFor(recent: Pass[]): AlarmKind | null {
  const last = recent.at(-1);
  if (!last) return null;
  const st = last.status ?? (last.ok ? "ok" : "failed");
  if (st === "stopped" || st === "ok") return null;
  if (st === "signin") return "needs-signin";
  if (st === "refused") return "signin-refused";
  if (st === "api") return "api-down";
  // An unanswered ask is the stop signal's (stopJudge, group stuck) since 0.21.0: one signal per stop,
  // so it fails the pass (no ping) but raises no probe alarm of its own.
  const layered = (p: Pass) => p.failed.some((l) => l !== "answer");
  if (!layered(last)) return null;
  const before = recent.at(-2);
  const bst = before ? before.status ?? (before.ok ? "ok" : "failed") : "ok";
  return bst === "failed" && layered(before!) ? "probe" : null;
}
export function failedWords(p: Pass): string {
  const w = p.failed.map((l) => l === "answer" ? "he didn't answer the liveness check of his session" : LAYER_WORDS[l as Layer] ?? l);
  return w.join("; ");
}

// -- is he signed out -------------------------------------------------------------------------------
// The sign-in file as c1/signin-facts.ts state prints it: whether it still works, and its end.
export interface SigninFile { state: "ok" | "out" | "unread"; end: number | null; why: string }
// What says he is signed out, this pass. "signin": his sign-in file. "refused": Claude refused him (his
// transcript's last word, or his screen). "asks": a sign-in under way on his screen.
export type Seen = "signin" | "refused" | "asks";
export function signinSeen(file: SigninFile | null, screen: Screen, says: TxSays): Seen | null {
  return file?.state === "out" ? "signin" : says === "refused" || screen === "refused" ? "refused" : screen === "signin" ? "asks" : null;
}
// Has he answered a check since he was first seen signed out (h.out)? One answered before that proves nothing.
export function answeredSince(h: Hourly, now: number): boolean {
  return hourlyState(h, now) === "answered" && (h.out === undefined || h.answered! >= h.out);
}
// Is he signed out? Once anything said so (by, since out) it stands until he answers a check, the only proof
// that he works: a clean screen, a good-looking file or a restart is none. A new sighting asks at once
// (passOnce). Proven, so told:
//   seen now: his last check timed out, or none was answered for ANSWER_S;
//   not seen now, or a sign-in under way the file doesn't call for: none answered for SIGNIN_WAIT_S;
//   not seen now, and at a turn (or at one until this pass): none answered in the time a turn may take.
// Every wait runs from the first word, so nothing that comes and goes puts it off. Once told, that stays, as
// what said it (by). own: false the old way, with no checks to answer: there it stands only while it is seen.
export const SIGNIN_WAIT_S = 30 * 60;
export function signedOut(h: Hourly, now: number, seen: Seen | null, screen: Screen, had: string, own: boolean): { out?: number; by?: Seen; proven?: "signin" | "refused" } {
  const over = own && answeredSince(h, now);
  if (!seen && (over || !own)) return {};
  if (over) return { out: now, by: seen! };                                   // seen again since his answer: a new stretch
  const told = had === "needs-signin" ? "signin" : had === "signin-refused" ? "refused" : undefined;
  const by = told ?? (seen && (seen !== "asks" || !h.by) ? seen : h.by);
  if (!by) return {};
  const out = h.out === undefined || (h.by === "asks" && by !== "asks") ? now : h.out;
  const sure = seen === "signin" || (seen === "refused" && screen !== "signin");
  const wait = sure ? ANSWER_S : !seen && (screen === "working" || h.busy !== undefined) ? ANSWER_S + WORK_MAX_S : SIGNIN_WAIT_S;
  if (!told && now - out < wait && !(sure && hourlyState(h, now) === "timeout")) return { out, by };
  return { out, by, proven: by === "signin" ? "signin" : "refused" };
}

// -- when his sign-in ends --------------------------------------------------------------------------
// Looked at once a day, from SIGNIN_HOUR his time (c1/signin-facts.ts state, root's record signin.json): told
// at SIGNIN_STAGES days or fewer, once each, and that it can't be known once SIGNIN_MISSES looks in a row gave
// no end. A real renewal is an end outside the last stage and later than the one last told (at) by over a day,
// or by over that whole stage once it was told: anything less leaves what was told standing, until the
// day told has passed: then a later end inside the last stage is told in its turn. A sign-in lasts about 30
// days, so a new one is inside the first stage already, and takes it as told. Once the end is past, or the file
// says signed out, the warning is dropped, sent or still waiting to be: the needs-signin alarm speaks from there.
export interface SigninKept { day?: string; end?: number; told?: number; at?: number; misses?: number; unread?: true }
export const SIGNIN_STAGES = [7, 30];
export const SIGNIN_HOUR = 9;
export const SIGNIN_MISSES = 3;
export function signinDue(k: SigninKept, now: number, tz: string): boolean {
  const day = dayIn(now, tz), [y, m, d] = day.split("-").map(Number);
  return k.day !== day && now >= localTime(y, m, d, SIGNIN_HOUR, 0, tz);
}
// The date itself, never "today" or "in 7 days": it may be delivered days later. The last stage has words of its
// own, or notice.sh would take it for the first one again and not send it.
export const SIGNIN_LAST = ", and this is the last reminder before then";
export function signinEnds(end: number, tz: string): string {
  return "on or about " + new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "long", month: "long", day: "numeric" }).format(new Date(end * 1000));
}
export function signinJudge(k: SigninKept, f: SigninFile, now: number, tz: string): { k: SigninKept; tell?: [string, string]; clear?: true } {
  const day = dayIn(now, tz);
  if (f.state === "out" || (f.end ?? k.end ?? Infinity) <= now) {
    const blind = k.unread && f.state !== "out" && f.end === null;    // told it can't be read, and it still can't: that stands
    return { k: { day, told: SIGNIN_STAGES.at(-1), ...(blind ? { unread: true as const } : {}) }, ...(!blind && (k.end !== undefined || k.unread) ? { clear: true as const } : {}) };
  }
  if (f.state !== "ok" || f.end === null) {
    const misses = (k.misses ?? 0) + 1;
    if (misses < SIGNIN_MISSES) return { k: { ...k, misses } };       // no day kept: looked at again next pass
    return { k: { ...k, day, misses, unread: true }, ...(k.unread ? {} : { tell: ["signin-unread", f.why] as [string, string] }) };
  }
  const stage = SIGNIN_STAGES.find((d) => f.end! - now <= d * 86400), last = SIGNIN_STAGES[0];
  const renewed = k.told !== undefined && k.at !== undefined && stage !== last && f.end > k.at + (k.told === last ? last : 1) * 86400;
  // Told of a day that has passed, and he is still signed in to a later one as close: that one is told too.
  const again = k.told === last && k.at !== undefined && k.at <= now && stage === last && f.end > k.at + 86400;
  const told = renewed ? stage : again ? undefined : k.told;
  const next: SigninKept = { day, end: f.end, ...(told !== undefined ? { told, at: renewed ? f.end : k.at ?? f.end } : {}) };
  if (stage !== undefined && (told === undefined || stage < told))
    return { k: { ...next, told: stage, at: f.end }, tell: ["signin-ends", signinEnds(f.end, tz) + (stage === last ? SIGNIN_LAST : "")] };
  return { k: next, ...(k.unread || renewed ? { clear: true as const } : {}) };
}

// -- the week's plan usage ---------------------------------------------------------------------------
// Told once at 80 percent of the week's allowance and once when all of it is used, for each weekly window. Kept: the
// window (its reset) and the highest stage told in it, and that the window is over. An unknown reading (none, too old,
// past its reset; plan-usage.ts) is no alarm and changes nothing. heard: his session already stopped on a usage limit
// and he was told, so the last stage is taken as told. A reset over a day from the kept one is another window.
export interface UsageKept { resets: number; stage: number; over?: true }
export const USAGE_STAGES = [100, 80];
export function usageJudge(k: UsageKept | null, r: { used: number; resets: number } | null, now: number, tz: string, heard = false): { k: UsageKept | null; tell?: [string, string]; clear?: true } {
  const same = k !== null && r !== null && Math.abs(r.resets - k.resets) <= 86400;
  const stage = r ? USAGE_STAGES.find((s) => r.used >= s) : undefined;
  if (r && stage !== undefined && (!same || stage > k!.stage))
    return { k: { resets: r.resets, stage }, ...(stage === 100 && heard ? {} : { tell: [stage === 100 ? "usage-all" : "usage-most", resetsAt(r.resets, tz)] as [string, string] }) };
  if (k && !k.over && (now >= k.resets || (r && !same))) return { k: { ...k, over: true }, clear: true };
  return { k };
}
// He was told that this week's allowance is all used: his session stopping on it then says nothing new.
export const weekSpent = (k: UsageKept | null, now: number): boolean => k !== null && k.stage === 100 && !k.over && now < k.resets;
function resetsAt(at: number, tz: string): string {
  const part = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { timeZone: tz, ...o }).format(new Date(at * 1000));
  return `on ${part({ weekday: "long", month: "long", day: "numeric" })} at ${part({ hour: "numeric", minute: "2-digit" })}`;
}

// -- the session stop signal (Cain 0.21.0) ---------------------------------------------------------
// When his session stops on a Claude usage limit, the owner's phone and his chat hear it within
// STOP_BOUND_S, with nothing needed from the session (notice.sh, group "stuck": his bot and the Cain App
// alarms automation, both at the raise). A frozen session is healed first, quietly (Cain 0.25.2): the
// App asks the run script to start his session fresh (the fresh mark, bound to the run and the pass), and
// the owner hears only when no fresh start is confirmed within FRESH_WAIT_S of the ask, when he hasn't answered
// by STOP_BOUND_S from his last sign of life, or when one already did within FRESH_GAP_S.
// A session excused until the cap ran out is never started fresh: it is told as before. A stop he never
// heard of clears without a word. Two raises, one signal per stop, one clear:
//   - usage-limit: Claude Code's own limit line on his screen (anchored: limitOnScreen), or Claude Code's
//     own error entry as the last assistant entry of the active session's transcript. Raised at once,
//     whatever else holds. The limit's words anywhere else on his screen (his output, a diff, a message
//     of the owner's) are only a hint: they name a frozen raise usage-limit, never raise by themselves.
//   - frozen: the liveness ask not answered within ANSWER_S while nothing excuses him, or, whatever
//     excuses him, no answer and no transcript change for HOLD_MAX_S (the cap: every excuse ends).
// It clears only when he answers a new ask made after the raise: the broker's answered mark, root's
// own fact. His screen and transcripts are his user's to write: they may raise, never clear. The state
// is root's, in the probe's folder in /data (stuck.json), so a restart neither raises nor clears.
export const STOP_BOUND_S = ASK_EVERY_S + ANSWER_S + PASS_EVERY_S;    // 30 minutes, at most
// The cap, from the last sign of life (an answer, a transcript change, a restart): compared with half a
// pass of slack, the pass that raises comes at most HOLD_MAX_S - SLACK_S + one pass (and its jitter)
// after it, 25 - 2.5 + 5 = 27.5 minutes, inside the bound. A tool running inside the same bound holds
// the deadline of an ask (toolLive), never the cap.
export const HOLD_MAX_S = STOP_BOUND_S - PASS_EVERY_S;
// A quiet fresh start adds nothing to the bound: while one is under way the probe looks every HEAL_PASS_S
// (probe/main.ts restOf), and tells HEAL_MAX_S after his last sign of life, two of those looks to spare.
export const HEAL_PASS_S = 30;
export const HEAL_MAX_S = STOP_BOUND_S - 2 * HEAL_PASS_S;
export interface Hourly { off?: number }   // the clock less the machine's uptime at the last pass (probe/main.ts)
// The limit's words, in this one place. No real capture of Claude Code's own limit text is in this
// repository (the only one kept is Codex's, review/seats/openai.ts): these are its known wordings, kept
// narrow. Replace them from a real capture once one is kept (tests/stop-signal.test.ts names them).
export const LIMIT_PATTERNS: RegExp[] = [
  /\bclaude (ai )?usage limit reached\b/i,                                // Claude Code's own usage limit line, with or without "AI"
  /\b(5-hour|five-hour|session|weekly|opus weekly|sonnet weekly) limit reached\b.*\bresets?\b/i,   // the 5-hour or weekly window's line, with its reset time
  /\byou['’]ve (hit|reached) your (usage |session |weekly )?limit\b/i,  // "You've hit your limit · resets 3pm"
  /\bstop and wait for (the )?limit to reset\b/i,                         // the limit's own menu (/rate-limit-options)
];
// Claude Code's own limit UI: the line it shows under the turn (its "⎿" mark, then the words, alone on
// the line), or the limit menu's option. Nothing that quotes the words (a code block, a diff, a chat
// message) has that shape.
const LIMIT_UI = [
  /^\s*⎿\s+(claude (ai )?usage limit reached\b.*|(5-hour|five-hour|session|weekly|opus weekly|sonnet weekly) limit reached\s*[∙·•|-]\s*resets\b.*|you['’]ve (hit|reached) your (usage |session |weekly )?limit\s*[∙·•|-]\s*resets\b.*)$/i,
  /^\s*([❯>]\s*)?\d\.\s+stop and wait for (the )?limit to reset\s*$/i,
];
export const LIMIT_LINES = 12;                    // the bottom non-blank lines of his screen it's looked for in
export function limitText(s: string): boolean { return LIMIT_PATTERNS.some((r) => r.test(s)); }
const bottom = (capture: string) => capture.split("\n").filter((l) => l.trim()).slice(-LIMIT_LINES);
// Claude Code's own limit line on his screen, as a short signature (so the same line left in scrollback
// after a clear doesn't raise again), or null.
export function limitOnScreen(capture: string): string | null {
  const hit = bottom(capture).find((l) => LIMIT_UI.some((r) => r.test(l)));
  return hit ? `screen ${hit.replace(/\s+/g, " ").trim().slice(0, 120)}` : null;
}
// The limit's words anywhere in his screen's bottom lines: a hint, never a raise by itself.
export function limitHint(capture: string): boolean { return bottom(capture).some(limitText); }
function entries(tail: string): any[] {
  const out: any[] = [];
  for (const l of tail.split("\n")) {
    if (!l.trim()) continue;
    try { out.push(JSON.parse(l)); } catch { /* a cut or garbled line */ }
  }
  return out;
}
// The limit in a transcript's tail: its last assistant entry is one of Claude Code's own error entries
// (isApiErrorMessage, or the "<synthetic>" model) holding the limit's words. Its signature, or null.
export function limitInTranscript(tail: string): string | null {
  const last = entries(tail).filter((e) => e?.type === "assistant").at(-1);
  if (!last || !(last.isApiErrorMessage === true || last.message?.model === "<synthetic>")) return null;
  const c = last.message?.content;
  const words = typeof c === "string" ? c : Array.isArray(c) ? c.map((x: any) => typeof x?.text === "string" ? x.text : "").join(" ") : "";
  if (!limitText(words)) return null;
  return `transcript ${String(last.uuid ?? last.timestamp ?? words).slice(0, 120)}`;
}
// What his transcript's last assistant entry says of his sign-in. "refused": it is Claude Code's own error entry
// of that kind, which no words of his, a tool's or a message's make. "fine": it isn't, and it is newer than the
// refusal's first sighting on his screen (line), or it belongs to the turn at work there (run: when his session's
// run began, given only at work): of this run, with no prompt after it. Then that line is only his output.
// null: it can't tell, and his screen counts.
export type TxSays = "refused" | "fine" | null;
export function transcriptSays(tail: string, line?: number, run?: number): TxSays {
  const es = entries(tail).filter((e) => e?.isSidechain !== true);
  const i = es.findLastIndex((e) => e?.type === "assistant"), last = es[i];
  if (!last) return null;
  if (last.isApiErrorMessage === true && (last.error === "authentication_failed" || last.error === "oauth_org_not_allowed")) return "refused";
  const at = Date.parse(last.timestamp) / 1000;
  const prompt = es.slice(i + 1).some((e) => e?.type === "user" && !(Array.isArray(e.message?.content) && e.message.content.some((c: any) => c?.type === "tool_result")));
  return at > (line ?? Infinity) || (!prompt && at >= (run ?? Infinity)) ? "fine" : null;
}
// A tool still running: the transcript's newest tool call has no result yet, and it started within
// HOLD_MAX_S (its own bound).
export function toolLive(tail: string, now: number): boolean {
  let call: { id: string; at: number } | null = null;
  for (const e of entries(tail)) {
    const c = Array.isArray(e?.message?.content) ? e.message.content : [];
    for (const x of c) {
      if (x?.type === "tool_use" && typeof x.id === "string") call = { id: x.id, at: Date.parse(e.timestamp) / 1000 };
      else if (x?.type === "tool_result" && call && x.tool_use_id === call.id) call = null;
    }
  }
  return !!call && Number.isFinite(call.at) && now - call.at >= -60 && now - call.at < HOLD_MAX_S;
}
// Excused: an ask isn't counted unanswered while his session waits on the owner's own input (a draft in
// his box) or on a permission prompt or other question (a dialog), or while a turn at work makes progress
// (moving: his transcript changed since the last pass, or a tool still runs inside its bound). His screen
// moving is never progress: Claude Code's timer and spinner move by themselves. Every excuse ends at the
// cap (stopJudge).
export function stopExcused(screen: Screen, prompt: string, moving: boolean): boolean {
  const ps = prompt.trim().split("\n")[0];
  return ps === "draft" || ps === "dialog" || (screen === "working" && moving);
}
export type StopKind = "usage-limit" | "frozen";
// What the owner hears of a stop (notice.sh, group "stuck"): the limit; frozen as before 0.25.2 (an
// excused session whose excuse ran out, or a stop whose state couldn't be kept: never started fresh);
// frozen-unhealed (the fresh start didn't bring him back); frozen-again (a fresh start brought him back,
// then he froze again within FRESH_GAP_S); frozen-tried (a fresh start was tried within FRESH_GAP_S, and
// it isn't known to have brought him back); frozen-nostart (no fresh start could be asked for, or the
// run wasn't taken, ended or replaced in time).
export type StopTell = StopKind | "frozen-unhealed" | "frozen-again" | "frozen-tried" | "frozen-nostart";
// At most one quiet fresh start of his session an hour, from the confirmed restart: a second freeze
// within it is told at once.
export const FRESH_GAP_S = 3600;
// One deadline for each step of a fresh start (round 2, 3 and 5): the run script uses no mark older than
// FRESH_WAIT_S (probe/main.ts freshTake), and the owner is told it could not be started fresh only once a
// step is FRESH_WAIT_S + SLACK_S late: the mark not taken, the taken run not ended (fresh-done), or no
// replacement run recorded after that end.
export const FRESH_WAIT_S = PASS_EVERY_S;
// A take abandoned (Cain 0.25.3, follow-up 2): the run script answers end and ends the run, and confirms it
// with fresh-done, within TAKE_WORST_S of the taken marker at worst: the rest of fresh-take (its own 30
// second timeout), end_his_session's own timeouts (session-asked 30, kill-session 10, then three rounds of a
// 10 second kill and a 1 second sleep), then fresh-done's 30 seconds. Round 2, F: the bound is that worst
// case plus one probe interval, so a pass never reads a take that is still being carried out as abandoned.
// A take older than this with no fresh-done and no replacement run no longer holds the stop pending: from
// then on an answer to an ask made after the take counts as his session back, and clears quietly.
export const TAKE_WORST_S = 30 + 30 + 10 + 3 * (10 + 1) + 30;
export const TAKEN_EXPIRE_S = TAKE_WORST_S + PASS_EVERY_S;
// The no-start deadline of a mark taken and not shown ended (round 3, 2), measured from the taken marker's
// time: a full probe interval past TAKEN_EXPIRE_S, plus half a pass of slack for jitter, so at least one pass
// lands between the expiry and the tell. A pass there that reads an answer to an ask made after the take
// brings the stop down quietly; with none, the tell comes at this deadline. 7 min 13 s + 5 min + 2 min 30 s.
export const TAKEN_NOSTART_S = TAKEN_EXPIRE_S + PASS_EVERY_S + SLACK_S;
// Quiet heals that brought him back are counted over a day; the HEALS_TELL_N-th within it is told once.
export const HEALS_DAY_S = 24 * 3600;
export const HEALS_TELL_N = 4;
// The day's heals line (follow-up 3): queued, never overwritten (at most SAYS_MAX kept), said once, and
// dropped once the day it counts has passed. After SAY_TRIES failed sends, one grouped alarm takes every
// line still owed (notice.sh heals-unsaid).
export const SAYS_MAX = 3;
export const SAY_TRIES = 3;
// id: the line's stable delivery id (sayId); flight: when its send began, kept until notice.sh reports it
// delivered (round 2, B); batch: the ref of the grouped alarm that carries it, kept before its first send and
// told again unchanged until notice.sh reports it delivered (round 3, 1).
export interface Said { n: number; at: number; tries?: number; id?: string; flight?: number; batch?: string }
export const sayId = (e: { n: number; at: number }): string => `${e.at}-${e.n}`;
const dayIn = (s: number, tz: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(s * 1000));
const clockIn = (s: number, tz: string) => new Date(s * 1000).toLocaleTimeString("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" });
// When the count was made, as people say it: "today at 9:15 PM" or "yesterday at 9:15 PM". A time ahead of
// now (a clock set back) is read as now (round 2, G).
export function healsWhen(at: number, now: number, tz: string): string {
  const t = Math.min(at, now);
  return `${dayIn(t, tz) === dayIn(now, tz) ? "today" : "yesterday"} at ${clockIn(t, tz)}`;
}
// The line his bot says for a count made at `at`, as of now: null once the day it counts has passed; on
// the day it was made, as before ("today"); the day after, reworded to the day it counts. A count dated
// ahead of now is clamped to now, never dropped (round 2, G).
export function healsLine(e: Said, now: number, tz: string): string | null {
  const at = Math.min(e.at, now);
  if (now - at >= HEALS_DAY_S) return null;
  if (dayIn(at, tz) === dayIn(now, tz)) return `Cain froze and was restarted ${e.n} times today. Each fresh start brought him back.`;
  return `In the 24 hours up to ${healsWhen(at, now, tz)}, Cain froze and was restarted ${e.n} times. Each fresh start brought him back.`;
}
// raised: the stop and its time. told: the owner was told of it (only then is the clear told); false
// marks a quiet frozen raise, and a raised record with no told field (from before 0.25.2) counts as told,
// so its clear still goes out. fresh: when the App asked for a fresh start for it, freshRun and
// freshPass the run it named and the probe pass that asked; taken: when the run script took the mark
// (its taken marker); ended: when it ended that run (fresh-done, round 2); restarted: when the
// replacement run started, as root's run record has it (only that confirms the fresh start). freshAt:
// the last confirmed fresh start, kept across clears (FRESH_GAP_S); freshOk: that one brought him back.
// heals: the confirmed fresh starts that brought him back within HEALS_DAY_S; healsTold: when their count
// was due; says: each count owed to him, oldest first, with when it was made and its failed sends (sayOwed:
// 0.25.2's single line, read once as a count made at healsTold; probe/main.ts readStuck). up: a frozen raise
// already named usage-limit; sig: a limit line already told (or seen at the clear), not told again while
// it stays in sight.
export interface Stuck {
  raised?: StopKind; at?: number; told?: boolean; life?: number;   // life: his last sign of life at the raise
  fresh?: number; freshRun?: string; freshPass?: string; taken?: number; ended?: number; restarted?: number;
  freshAt?: number; freshOk?: true; heals?: number[]; healsTold?: number; says?: Said[]; sayOwed?: string;
  up?: true; sig?: string;
}
export const stopTold = (st: Stuck): boolean => st.raised !== undefined && st.told !== false;
export interface StopFacts {
  now: number; h: Hourly;
  limit: string | null;                          // limitOnScreen or limitInTranscript, this pass
  hint?: boolean;                                // limitHint: the limit's words elsewhere on his screen
  excused: boolean;
  judge: boolean;                                // asks run and can be answered (not a restart, a failed layer, the App's own stop)
  elsewhere?: boolean;                           // the owner heard of it another way (the probe group, the App's own stop)
  life?: number;                                 // alive, by his transcript's own time, not the pass that saw it change
  alive?: number;                                // his last sign of life: an answer, a transcript change, a restart
  since?: number;                                // the judgement (re)started: an ask made before it isn't judged
  run?: string;                                  // his session's current run, root's record, when one runs
  pass?: string;                                 // this probe pass's own id, for the fresh mark
  taken?: number;                                // the run script took this stop's mark (probe/main.ts freshSeen)
  ended?: number;                                // it ended the run the mark named (fresh-done)
  started?: number;                              // a replacement run started after the ask: its recorded start
}
const mins = (s: number) => Math.floor(s / 60);
// What lasts across stops: the last fresh start, whether it healed, the day's heals and a line owed.
export function across(st: Stuck): Stuck {
  return { ...(st.freshAt !== undefined ? { freshAt: st.freshAt } : {}), ...(st.freshOk ? { freshOk: true as const } : {}),
    ...(st.heals?.length ? { heals: st.heals } : {}), ...(st.healsTold !== undefined ? { healsTold: st.healsTold } : {}),
    ...(st.says?.length ? { says: st.says } : {}) };
}
// The quiet heal's rules, numbered (the pull request names each one's test):
//   1. A frozen session nothing excuses is started fresh with nobody told: a fresh mark names the run and
//      the pass that asked, and the stop's state is kept before the mark (none kept: told as before).
//   2. A session excused (a draft, a dialog, a turn at work) until the cap ran out is never started fresh.
//   3. fresh-take uses only a mark that still holds (this run, the App's own way, under FRESH_WAIT_S old,
//      still asked for, no answer or transcript change since, his screen read again with nothing that
//      excuses him), and checks the request and the answer again under the fresh lock before it publishes
//      the taken marker; any other mark is removed and nothing is ended.
//   4. Only the replacement run's own recorded start confirms the fresh start; the hour runs from it. The bound
//      runs from his last sign of life, whatever step the fresh start is at, and the fresh start goes on after.
//   5. While a take is pending (taken, no replacement run yet) no answer clears, and only an answer to an
//      ask made after the end (after the replacement start, once one did) heals. A quiet clear reads the
//      taken marker again under the fresh lock and keeps the stop pending when one stands for it. A take
//      with no fresh-done TAKEN_EXPIRE_S on holds nothing: an answer to an ask after it clears quietly.
//   6. Each step has one deadline, FRESH_WAIT_S + SLACK_S: not taken, not ended, or no replacement run is
//      told as frozen-nostart, after fresh-done, the run record and his answer are read again. A mark taken
//      and not shown ended has TAKEN_NOSTART_S from the taken marker instead (round 3, 2), so a pass lands
//      after the take expires, and an answer to an ask after the take clears quietly there.
//   7. A freeze within FRESH_GAP_S of a confirmed fresh start is told at once: frozen-again when that one
//      brought him back, frozen-tried otherwise.
//   8. The HEALS_TELL_N-th quiet heal within a day is told once in one line from his bot, queued behind
//      any line still owed, dropped once its day has passed, kept marked in flight while it is sent and
//      taken off only once delivered, and after SAY_TRIES failed sends (or a send whose outcome was lost)
//      told as one grouped alarm whose ref and lines are kept before its first send and told again unchanged
//      until notice.sh reports it delivered (round 3, 1).
// tell: notice.sh tells the owner (state kept only on its exit 0); fresh: the App asks the run script to
// start this run of his session fresh, nobody told (cause: for the tell when that can't be asked); clear
// with told: notice.sh takes the told stop down; clear without: back quietly. The day's heals lines are
// kept in st.says, and probe/main.ts says each until notice.sh delivers it.
export function stopJudge(st: Stuck, f: StopFacts): {
  st: Stuck; tell?: { kind: StopTell; cause: string }; fresh?: { run: string; pass: string; cause: string }; clear?: true; told?: true;
} {
  const sig = f.limit ?? undefined;
  const h = f.h;
  if (st.raised) {
    const told = stopTold(st);
    let s: Stuck = st;
    const quiet = !told && s.fresh !== undefined;
    // The fresh start's steps as root saw them (round 2): taken, the old run ended, and the replacement
    // run's recorded start, which alone confirms it. The hour runs from that start.
    if (s.fresh !== undefined) {
      if (s.taken === undefined && f.taken !== undefined) s = { ...s, taken: f.taken };
      if (s.ended === undefined && f.ended !== undefined) s = { ...s, ended: f.ended };
      if (s.restarted === undefined && f.started !== undefined) {
        s = { ...s, restarted: f.started, freshAt: f.started };
        delete s.freshOk;
      }
    }
    // Taken, and no replacement run yet: the old run may still answer before it ends, so nothing clears.
    // A take with no fresh-done and no replacement run TAKEN_EXPIRE_S after it was abandoned (fresh-take
    // killed before it printed end, or the run script never ended the run; follow-up 2): it holds nothing.
    const abandoned = quiet && s.restarted === undefined && s.ended === undefined && s.taken !== undefined && f.now - s.taken >= TAKEN_EXPIRE_S;
    const pending = quiet && s.restarted === undefined && !abandoned && (s.taken !== undefined || s.ended !== undefined);
    // Only an answer to an ask made after the raise, and once a fresh start ended the old run, after
    // that end (after the replacement run started, once one did; after the take, once it was abandoned):
    // root's own fact. An answer from the old run between the take and its end never counts.
    const from = s.at === undefined ? undefined : Math.max(s.at, s.restarted !== undefined ? s.restarted - 1 : s.ended ?? s.taken ?? 0);   // -1: an ask in that very second went to the new run
    if (!pending && h.asked !== undefined && from !== undefined && h.asked > from && h.answered !== undefined && h.answered >= h.asked) {
      const keep: Stuck = { ...across(s), ...(sig ? { sig } : {}) };
      if (told) return { st: keep, clear: true, told: true };
      // Back by himself before any fresh start, or after a take that was abandoned (round 2, E): no fresh
      // start happened, so nothing is counted and freshOk isn't set; only a confirmed restart heals.
      const restarted = s.restarted;
      if (restarted === undefined) return { st: keep, clear: true };
      // Healed quietly: counted, and the HEALS_TELL_N-th within a day told once.
      const heals = [...(s.heals ?? []).filter((t) => f.now - t < HEALS_DAY_S), restarted];
      const out: Stuck = { ...keep, freshOk: true, heals };
      // Queued behind any line still owed, never in its place (follow-up 3).
      if (heals.length >= HEALS_TELL_N && !(s.healsTold !== undefined && f.now - s.healsTold < HEALS_DAY_S))
        return { st: { ...out, healsTold: f.now, says: [...(s.says ?? []), { n: heals.length, at: f.now }].slice(-SAYS_MAX) }, clear: true };
      return { st: out, clear: true };
    }
    // Frozen, then the limit seen: named once more as what it is (and told, whether or not frozen was).
    if (s.raised === "frozen" && !s.up && (sig || f.hint))
      return { st: { ...s, raised: "usage-limit", up: true, told: true, ...(sig ? { sig } : {}) }, tell: { kind: "usage-limit", cause: "seen after he stopped answering" } };
    if (s.raised === "frozen" && quiet) {
      // Heard another way: none of the tells below, and the bound runs from when that is over.
      const late = FRESH_WAIT_S + SLACK_S, over = (from: number, by: number) => !f.elsewhere && f.now - from >= by;
      if (f.elsewhere) s = { ...s, life: f.now };
      if (s.restarted !== undefined) {
        // Started fresh: only the bound below is left.
      } else if (s.ended !== undefined) {
        // The old run ended, and no replacement run recorded within one probe interval of it.
        if (over(s.ended, late))
          return { st: { ...s, told: true }, tell: { kind: "frozen-nostart", cause: `his session was ended ${mins(f.now - s.ended)} minutes ago and no new one started` } };
      } else if (s.taken !== undefined) {
        // Taken, and the run not shown ended by TAKEN_NOSTART_S after the take (round 3, 2: from the taken
        // marker's time, a pass's room after the take expires; an answer to an ask after the take, read by
        // then, cleared quietly above).
        if (over(s.taken, TAKEN_NOSTART_S))
          return { st: { ...s, told: true }, tell: { kind: "frozen-nostart", cause: `taken ${mins(f.now - s.taken)} minutes ago and his session not seen ended` } };
      } else {
        // Back by himself before the take (an answer seen by root's broker, or his transcript moved, since
        // the ask; the run script then ends nothing): down quietly, judged afresh from here.
        if ((h.answered ?? 0) > s.fresh! || (h.grew ?? 0) > s.fresh!)
          return { st: { ...across(s), ...(sig ? { sig } : {}) }, clear: true };
        // Not taken by the age past which the run script no longer takes it (no run took the mark, or one
        // declined it).
        if (over(s.fresh!, late))
          return { st: { ...s, told: true }, tell: { kind: "frozen-nostart", cause: `asked ${mins(f.now - s.fresh!)} minutes ago and not taken` } };
      }
      // The bound, from his last sign of life.
      const life = s.life ?? s.at!;
      if (over(life, HEAL_MAX_S))
        return { st: { ...s, told: true }, tell: { kind: "frozen-unhealed", cause: `no sign of life for ${mins(f.now - life)} minutes, ${s.restarted !== undefined ? `started fresh ${mins(f.now - s.restarted)} minutes ago` : "the fresh start not made yet"}` } };
    }
    return { st: s };
  }
  if (sig && sig !== st.sig) {
    return { st: { ...across(st), raised: "usage-limit", at: f.now, told: true, sig }, tell: { kind: "usage-limit", cause: sig.startsWith("screen") ? "seen on his screen" : "seen in his session's transcript" } };
  }
  const keep: Stuck = { ...across(st), ...(sig ? { sig } : {}) };
  if (!f.judge) return { st: keep };
  const open = h.asked !== undefined && h.asked >= (f.since ?? 0) && !(h.answered !== undefined && h.answered >= h.asked);
  const late = open && !f.excused && f.now - h.asked! >= ANSWER_S - SLACK_S;
  const quiet = f.alive !== undefined ? f.now - f.alive : 0;
  if (late || quiet >= HOLD_MAX_S - SLACK_S) {
    const cause = late ? `asked ${mins(f.now - h.asked!)} minutes ago` : `no answer and no change in his session for ${mins(quiet)} minutes`;
    const told = { ...keep, raised: "frozen" as const, at: f.now, told: true };
    // The limit's words on his screen and an unanswered ask: the limit, corroborated, and told.
    if (f.hint) return { st: { ...told, raised: "usage-limit" }, tell: { kind: "usage-limit", cause } };
    // Excused (an unsent draft, a dialog waiting on the owner, a turn at work) until the cap ran out:
    // never started fresh, told as before 0.25.2.
    if (f.excused) return { st: told, tell: { kind: "frozen", cause } };
    // A fresh start within the hour: told at once, as "froze again" only when that one brought him back.
    if (st.freshAt !== undefined && f.now - st.freshAt < FRESH_GAP_S)
      return { st: told, tell: { kind: st.freshOk ? "frozen-again" : "frozen-tried", cause: `${cause}, ${mins(f.now - st.freshAt)} minutes after his session was started fresh` } };
    // No run to name, or no pass id: no fresh start can be asked for.
    if (!f.run || !f.pass) return { st: told, tell: { kind: "frozen-nostart", cause: `${cause}, and there was no run of his session to start fresh` } };
    // Frozen: his session starts fresh, nobody told.
    return { st: { ...keep, raised: "frozen", at: f.now, told: false, life: f.life ?? f.alive ?? f.now, fresh: f.now, freshRun: f.run, freshPass: f.pass }, fresh: { run: f.run, pass: f.pass, cause } };
  }
  return { st: keep };
}
// An ask still open from before his session's current run started went to a session that is gone:
// asked again, not judged, so a restart neither raises nor clears.
export function askStale(h: Hourly, runAt: number | null): boolean {
  return h.asked !== undefined && runAt !== null && runAt > h.asked && !(h.answered !== undefined && h.answered >= h.asked);
}

// -- starts of his session, and of the App's container -----------------------------------------------
// The starts file: one "<epoch seconds> <how the run before it ended>" line per start of his
// session, root's, in /data, so nothing in his session or its restart can reset it. How the run
// before ended comes from what root alone saw (endKind):
//   boot           the first start in this container (no session ran here before it);
//   asked          the run script recorded its own stop request for that very run before it ended
//                  (a root-owned mark naming the run, matching the run script's own memory of the
//                  run, never a guess from an exit code or a signal);
//   early-<how>    unasked, within SHORT_RUN_S of its start: <how> is the exit code kept, "clean"
//                  for 0, or "unknown" when none was kept. Only these count toward the early-exit
//                  alarm;
//   clean, unknown unasked, later than that, exit 0 or no code kept, the end seen;
//   unseen         a run with no recorded exit and no valid asked mark (s6 restarted the run script
//                  meanwhile, or it died before its exit handlers ran), however long it ran: how it
//                  ended is unknown, so it counts in its own three windows, as a restart cadence (more
//                  than 3 in 30 minutes, more than 6 in 60, or more than 8 in 24 hours);
//   self-<code>    unasked, later than that, a non-zero exit, seen. His own user can end his session
//                  with any code, so these count apart, in their own hour-long window.
export const END_KINDS = /^(boot|asked|clean|unknown|unseen|early-(clean|unknown|\d{1,3})|self-\d{1,3})$/;
// ran: seconds from the run's start to when root saw it end. seen false: root never saw it end: unseen,
// however long it ran (sixth round; it was an early exit under 5 minutes before, which claimed an exit
// root never saw).
export function endKind(o: { first: boolean; asked: boolean; code: number | null; ran: number | null; seen?: boolean }): string {
  if (o.first) return "boot";
  if (o.asked) return "asked";
  if (o.seen === false) return "unseen";
  const code = o.code === null ? null : Math.abs(Math.trunc(o.code)) % 1000;
  const how = code === null ? "unknown" : code === 0 ? "clean" : String(code);
  if (o.ran === null || o.ran < 0) return "unknown";
  const short = o.ran <= SHORT_RUN_S;
  if (short) return `early-${how}`;
  if (code === null) return "unknown";
  if (code === 0) return "clean";
  return `self-${code}`;
}
const startLines = (text: string, kind: RegExp) => text.split("\n").map((l) => l.trim().split(/\s+/)).filter((p) => kind.test(p[1] ?? ""))
  .map((p) => Number(p[0])).filter((n) => Number.isSafeInteger(n) && n > 0);
// The starts after an early exit only.
export function parseStarts(text: string): number[] { return startLines(text, /^early-/); }
// The starts after a late error exit (self).
export function parseSelf(text: string): number[] { return startLines(text, /^self-\d+$/); }
// The starts after a run whose end root never saw (unseen).
export function parseUnseen(text: string): number[] { return startLines(text, /^unseen$/); }
export function startsIn(starts: number[], now: number, since = 0, window = STARTS_WINDOW_S): number {
  return starts.filter((t) => t > now - window && t <= now && t >= since).length;
}
export function tooManyStarts(starts: number[], now: number, since = 0): boolean {
  return startsIn(starts, now, since) > STARTS_MAX;
}
export function tooManySelf(self: number[], now: number): boolean { return startsIn(self, now, 0, SELF_WINDOW_S) > SELF_MAX; }
// Unseen ends, in three windows: more than 3 in 30 minutes, more than 6 in 60 minutes, or (seventh
// round) more than 8 in 24 hours, so a restart every 11 minutes all day can't stay under them.
export function tooManyUnseen(unseen: number[], now: number): boolean {
  return startsIn(unseen, now) > UNSEEN_TIGHT_MAX || startsIn(unseen, now, 0, UNSEEN_WINDOW_S) > UNSEEN_MAX
    || startsIn(unseen, now, 0, UNSEEN_DAY_S) > UNSEEN_DAY_MAX;
}
// The count an unseen alarm gives, with its window: the tightest window that tripped.
export function unseenCount(unseen: number[], now: number): string {
  const n30 = startsIn(unseen, now), n60 = startsIn(unseen, now, 0, UNSEEN_WINDOW_S), nDay = startsIn(unseen, now, 0, UNSEEN_DAY_S);
  if (n30 > UNSEEN_TIGHT_MAX) return `${n30} in 30 minutes`;
  if (n60 > UNSEEN_MAX) return `${n60} in 60 minutes`;
  return `${nDay} in 24 hours`;
}
// The last exit code root kept with a start (early-<code>, self-<code>, clean as 0), or null.
export function lastCode(text: string): string | null {
  const kinds = text.split("\n").map((l) => l.trim().split(/\s+/)[1] ?? "").filter((k) => END_KINDS.test(k));
  for (const k of kinds.reverse()) {
    const m = /^(?:early|self)-(\d{1,3})$/.exec(k);
    if (m) return m[1];
    if (k === "clean" || k === "early-clean") return "0";
    if (k !== "boot" && k !== "asked") return null;
  }
  return null;
}
// A line of his session's log, as it may go into an alarm: his user writes that log, so only plain
// characters, links taken out, and short.
export function logLine(raw: string): string | null {
  const last = raw.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean).at(-1);
  if (!last) return null;
  const s = last.replace(/[a-z][a-z0-9+.-]*:\/\/\S*/gi, "(a link)").replace(/[^A-Za-z0-9 .,:;()'_=+-]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60).trim();
  return s || null;
}
// The cause an exit alarm carries: the count and window, the last exit code, and the last line of his
// session's log when one was captured. Short enough for notice.sh (it keeps 160 characters).
export function exitCause(count: string, code: string | null, line: string | null): string {
  return [count, code === null ? "" : `last exit code ${code}`, line ? `session log says: ${line}` : ""].filter(Boolean).join(", ");
}
// The boots file: one "<epoch seconds> <kind>" line per start of the App's container, in /data:
// "boot" counts; "asked" (after a stop the Supervisor asked for) and "update" (one of the first two
// within UPDATE_BOOT_S of a version change) don't.
export type BootKind = "boot" | "asked" | "update";
export function bootKind(o: { now: number; stopAsked: boolean; install: Install | null; bootsText: string }): BootKind {
  if (o.stopAsked) return "asked";
  const i = o.install;
  if (i && i.at > 0 && o.now >= i.at && o.now - i.at <= UPDATE_BOOT_S) {
    const since = o.bootsText.split("\n").map((l) => l.trim().split(/\s+/)).filter((p) => Number(p[0]) >= i.at && p[1] === "update").length;
    if (since < UPDATE_BOOTS) return "update";
  }
  return "boot";
}
export function parseBoots(text: string): number[] { return startLines(text, /^boot$/); }
export function tooManyBoots(boots: number[], now: number): boolean { return startsIn(boots, now) > BOOTS_MAX; }
// The asked starts (seventh round): a stop asked of the Supervisor is the same SIGTERM whoever asked, so a
// loop of them (an automation, repeated restarts from the App's page, a watchdog) counts in its own window.
export function parseAsked(text: string): number[] { return startLines(text, /^asked$/); }
// Asked starts in two windows: more than 6 in 60 minutes, or (eighth round) more than 12 in 24 hours, so a
// requested restart every 11 minutes (at most 6 an hour) all day can't stay under them.
export function tooManyAsked(asked: number[], now: number): boolean {
  return startsIn(asked, now, 0, ASKED_WINDOW_S) > ASKED_MAX || startsIn(asked, now, 0, ASKED_DAY_S) > ASKED_DAY_MAX;
}
// The count an asked alarm gives, with its window: the tighter window that tripped.
export function askedCount(asked: number[], now: number): string {
  const n60 = startsIn(asked, now, 0, ASKED_WINDOW_S);
  return n60 > ASKED_MAX ? `${n60} in 60 minutes` : `${startsIn(asked, now, 0, ASKED_DAY_S)} in 24 hours`;
}

// -- every start together (eighth round) -------------------------------------------------------------
// Each class of start is counted in its own windows, so a loop that mixes them (5 asked and 3 unseen in
// an hour) or paces one class under its own limits stayed silent. Here every start counts, whatever its
// kind: each container start from the boots file (boot, asked, update), and each restart of his session
// from the starts file after an early exit, an unseen end or a late error exit. A container start also
// writes a "boot" line to the starts file (the first session in it), and a requested or clean end of his
// session is no restart of the App: neither is counted again here.
export type StartClass = "asked" | "unseen" | "early" | "self" | "update" | "plain";
export interface AnyStart { at: number; kind: StartClass }
const CLASS_WORDS: [StartClass, string][] = [
  ["asked", "asked"], ["unseen", "with no clean stop recorded"], ["early", "after an early exit"],
  ["self", "after an error exit"], ["update", "after the update"], ["plain", "plain"],
];
export function allStarts(bootsText: string, startsText: string): AnyStart[] {
  const out: AnyStart[] = [];
  const rows = (t: string) => t.split("\n").map((l) => l.trim().split(/\s+/)).map((p) => ({ at: Number(p[0]), k: p[1] ?? "" }))
    .filter((r) => Number.isSafeInteger(r.at) && r.at > 0);
  for (const r of rows(bootsText)) {
    if (r.k === "boot") out.push({ at: r.at, kind: "plain" });
    else if (r.k === "asked") out.push({ at: r.at, kind: "asked" });
    else if (r.k === "update") out.push({ at: r.at, kind: "update" });
  }
  for (const r of rows(startsText)) {
    if (r.k === "unseen") out.push({ at: r.at, kind: "unseen" });
    else if (/^early-(clean|unknown|\d{1,3})$/.test(r.k)) out.push({ at: r.at, kind: "early" });
    else if (/^self-\d{1,3}$/.test(r.k)) out.push({ at: r.at, kind: "self" });
  }
  return out.sort((a, b) => a.at - b.at);
}
export function tooManyAll(all: AnyStart[], now: number): boolean {
  const at = all.map((s) => s.at);
  return startsIn(at, now, 0, ALL_WINDOW_S) > ALL_MAX || startsIn(at, now, 0, ALL_DAY_S) > ALL_DAY_MAX;
}
// The cause the combined alarm carries: the count in the tighter window that tripped, then the counts by
// kind in that window ("9 starts in an hour: 5 asked, 3 with no clean stop recorded, 1 plain").
export function allCount(all: AnyStart[], now: number): string {
  const in60 = all.filter((s) => s.at > now - ALL_WINDOW_S && s.at <= now);
  const hour = in60.length > ALL_MAX;
  const inWin = hour ? in60 : all.filter((s) => s.at > now - ALL_DAY_S && s.at <= now);
  const parts = CLASS_WORDS.map(([k, w]) => [inWin.filter((s) => s.kind === k).length, w] as const).filter(([n]) => n > 0).map(([n, w]) => `${n} ${w}`);
  return `${inWin.length} starts in ${hour ? "an hour" : "24 hours"}: ${parts.join(", ")}`;
}
// A file kept short: the last day, at most 500 lines.
export function pruneStarts(text: string, now: number): string {
  const keep = text.split("\n").filter((l) => { const n = Number(l.trim().split(/\s+/)[0]); return Number.isSafeInteger(n) && n > now - 86400; });
  return keep.slice(-500).map((l) => `${l}\n`).join("");
}

// -- installs ---------------------------------------------------------------------------------------
export interface Install { id: string; version: string; previous: string | null; at: number }
const VERSION = /^\d+\.\d+\.\d+$/;
// The install record after a start that runs this version. A version that can't be read changes nothing.
// Cain 0.15.0: a first record (none before) is an install too, at this start, so its day is watched. On
// Nov 20 0.14.0, the first version to keep this record, was installed that morning, found no record
// before it, and kept "at 0" (no window): the replay drill's loop never said "since his update". A first
// record is either the App's first install or the update to the first version that keeps one; both are
// an install whose day matters. A record kept as "at 0" by 0.14.0 is taken as it is (that day is past).
export function afterStart(prev: Install | null, version: string, now: number): { install: Install | null; fresh: boolean } {
  if (!VERSION.test(version)) return { install: prev, fresh: false };
  if (!prev) return { install: { id: `${version}@${now}`, version, previous: null, at: now }, fresh: true };
  if (prev.version === version) return { install: prev, fresh: false };
  return { install: { id: `${version}@${now}`, version, previous: prev.version, at: now }, fresh: true };
}
// Inside the 24 hours after an install: from its start up to, not including, 24 hours on.
export function inWindow(i: Install | null, now: number): boolean {
  return !!i && i.at > 0 && now >= i.at && now - i.at < INSTALL_WINDOW_S;
}
// How long ago, in words, for the alarm that names the update ("3 hours", "40 minutes").
export function ago(s: number): string {
  const n = Math.max(0, Math.floor(s));
  if (n < 120) return "a minute";
  if (n < 7200) return `${Math.floor(n / 60)} minutes`;
  return `${Math.floor(n / 3600)} hours`;
}
// The cause the install-correlated alarm carries: the version and how long ago it went in.
export function updateCause(i: Install, now: number): string { return `Cain ${i.version}, installed ${ago(now - i.at)} ago`; }

// -- the App restarting itself (Cain 0.15.0) ----------------------------------------------------------
// When his Discord channel stays down across 3 restarts of his session, or for 10 minutes, the run
// script asks here whether the App restarts itself (cain/docs/self-restart-followup.md): one restart per
// incident (any further one due within 30 minutes of the last coalesces into it), never while the
// Supervisor's watchdog switch is off (the App would stay down: it alarms once, naming the switch),
// and 3 answers in a row from the Supervisor that can't be read alarm with the reason. Every restart is
// kept in /data with its cause and time, for the morning check-in; 3 in 24 hours, or 2 for the same
// cause, alarm.
export const SELF_INCIDENT_S = 30 * 60;
export const SELF_REFUSALS_MAX = 3;
export const SELF_DAY_S = 24 * 3600;
export const SELF_DAY_MAX = 3;
export const SELF_SAME_MAX = 2;
export const SELF_MARK_S = 15 * 60;              // the mark the next container start reads, at most this old
export const SELF_KINDS = /^(channel-down|channel-restarts)$/;
export type Switch = "on" | "off" | "unknown";
export interface SelfRow { at: number; kind: string; cause: string }
export interface SelfState { refusals: number; offTold: boolean }
export type SelfAlarm = { kind: "self-off" | "self-refused" | "self-loops"; cause: string } | { clear: "watchdog" };
export function parseSelfRows(text: string): SelfRow[] {
  const out: SelfRow[] = [];
  for (const l of text.split("\n")) {
    try { const r = JSON.parse(l); if (Number.isSafeInteger(r?.at) && typeof r?.kind === "string" && typeof r?.cause === "string") out.push({ at: r.at, kind: r.kind, cause: r.cause }); }
    catch { /* not a row */ }
  }
  return out;
}
const KIND_WORDS: Record<string, string> = {
  "channel-down": "his Discord channel down 10 minutes",
  "channel-restarts": "his Discord channel down across 3 restarts of his session",
};
export function selfWords(kind: string): string { return KIND_WORDS[kind] ?? kind; }
export function selfDecide(rows: SelfRow[], st: SelfState, sw: Switch, kind: string, cause: string, now: number):
  { decision: "restart" | "wait" | "off" | "unknown"; state: SelfState; row: SelfRow | null; alarms: SelfAlarm[] } {
  const alarms: SelfAlarm[] = [];
  if (rows.some((r) => r.at <= now && now - r.at < SELF_INCIDENT_S)) return { decision: "wait", state: st, row: null, alarms };
  if (sw === "unknown") {
    const refusals = st.refusals + 1;
    if (refusals === SELF_REFUSALS_MAX) alarms.push({ kind: "self-refused", cause: `the Supervisor didn't say whether its watchdog is on, ${refusals} times in a row` });
    return { decision: "unknown", state: { ...st, refusals }, row: null, alarms };
  }
  if (sw === "off") {
    if (!st.offTold) alarms.push({ kind: "self-off", cause });
    return { decision: "off", state: { refusals: 0, offTold: true }, row: null, alarms };
  }
  if (st.offTold) alarms.push({ clear: "watchdog" });
  const row = { at: now, kind, cause };
  const day = [...rows, row].filter((r) => r.at <= now && now - r.at < SELF_DAY_S);
  const same = day.filter((r) => r.kind === kind).length;
  if (day.length >= SELF_DAY_MAX) alarms.push({ kind: "self-loops", cause: `${day.length} in 24 hours, the last for ${selfWords(kind)}` });
  else if (same >= SELF_SAME_MAX) alarms.push({ kind: "self-loops", cause: `${same} in 24 hours for ${selfWords(kind)}` });
  return { decision: "restart", state: { refusals: 0, offTold: false }, row, alarms };
}
// The morning check-in's line: each self-restart in the 24 hours before, with its time and cause.
export function selfReport(rows: SelfRow[], now: number, tz: string): string {
  const day = rows.filter((r) => r.at <= now && now - r.at < SELF_DAY_S);
  if (!day.length) return "";
  const t = (s: number) => new Date(s * 1000).toLocaleTimeString("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" });
  return `Your App restarted itself ${day.length === 1 ? "once" : `${day.length} times`} in the last 24 hours: ${day.map((r) => `at ${t(r.at)}, for ${selfWords(r.kind)}`).join("; ")}. It did that itself and it's back; tell him in one line in the morning message, and nothing for him to do.`;
}
