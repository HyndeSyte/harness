// The review runner: one record per review in /data/review-queue, moved forward
// one tick at a time. Seats run independently and in parallel; a down seat is
// retried with backoff, then stood in for by Claude (marked substituted, never
// counted as independent); a consequential review waits for two non-Claude
// families, retrying hourly for up to a day. Every step re-runs the privacy gate.
// A seat's calls that may cost are bounded (core.ts PAID_TRIES); Cain is told once of a long wait (WAIT_TELL_MS).
// Each finished review's Reviewed line is published to /data/trust/reviewed.json
// (../reviewed.ts) before Cain hears it's done, and the file is rebuilt from the queue
// at start, so it survives a restart.
import { appendFileSync, chmodSync, chownSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { CAIN_UID, readOwned } from "../owned.ts";
import { keptReviewed, type Reviewed, writeReviewed } from "../reviewed.ts";
import {
  BACKOFF_S, FINAL, JUDGES, inputTokens, LABEL, SEATS, SeatError, cutResult, privacyCheck, backoffMs, checkBrief, earlierCheck, prepareEarlier, termsDigest, earlierSource, TermsUnreadable, readMark, estimate, fixFor, independent, markBlocked, oneLine, outbound, recordRequest,
  newReview, parseBrief, relayLine, reviewCheck, safeId, sayLine, seatName, seriousLeft, shownId, retryLimit, seatRun, lessThinking, LEAST_THINKING, type Brief, type ErrorKind, type Outbound, type Review, type SeatName, type SeatRun, type TermsText,
} from "./core.ts";
import { pick, roundOf, trialFor } from "./models.ts";
import { ROUTES, asUse, chooseRound, fromTable, type Choice, type Rated } from "./picker.ts";
import { modelsNow, readModels } from "./vendors.ts";
import type { SeatFn } from "./seats/common.ts";
import { codexCredentialGone, failureOnFile, type AuthStreak, type CredentialFailure } from "./seats/openai.ts";
import { DEFAULT_ROUND_CAP, addRound, admit, countedRounds, decisionOf, readRounds, writeRounds, type CutRec, type DecisionRec, type Rounds } from "./rounds.ts";
import { effectiveCap, emptyGrants, readGrants, type Grants } from "./grants.ts";
import { DEFAULT_RESERVE_PERCENT, SETTINGS_FORMAT, guard, labelOf, seatSpare } from "../guard.ts";
import { CANT_CHECK, CUT_BASE, CUT_EARLIER_MAX, admitCut, answeredSince, checkCutBrief, cutBody, cutDiffPart, fetchCutDiff, isCutBrief, type Answers, type CutBrief } from "./cut.ts";
import { PartialDiff } from "./diff.ts";
import { readDecided } from "../link/cap.ts";
import { recordStart } from "../other-cap.ts";
import type { PlanReading } from "../plan-usage.ts";
import { holdNext, needNext } from "./rounds.ts";
import { askedOut, judgeOut, mayCost, readClass, seatsToGuard, splitNext, waitLine, type Next } from "./core.ts";
import type { TrialFn } from "./seats/router.ts";
import { SAID, byMonth, daysFrom, goodCopy, highest, readRefusal, readSpend, rebuilt, refusalFile, setAside, turned, type Refusal } from "./spend.ts";
import { SPEND_UNREAD, lateTrial, trialFix, trialRun, wantsTrial, type Spender, type TrialRun } from "./core.ts";

export type RunnerConfig = {
  queueDir: string; spendFile: string; healthFile: string; termsFile: string; recordQueue: string; relayFile: string;
  reviewedFile?: string;             // where the Reviewed lines are published (configFromEnv); none: not published
  // Where Cain's briefs wait (C1): review.sh, run as his user, writes there and never in the
  // queue, so only the runner writes the files the Reviewed lines are published from.
  // None: no inbox (the tests that queue directly).
  inboxDir?: string;
  inboxUid?: number;                 // whose files the inbox takes (default his user, ../owned.ts)
  spendDaysFile?: string;            // spend per day and seat, for the security watch (none: beside spendFile)
  caps: { gemini: number; perplexity: number; claude: number; openaiRuns: number; router?: number };   // router: the trial seat's; none or 0: it is off
  trialS?: number;                   // the trial seat's time limit, in seconds (absent: TRIAL_S)
  trialGraceS?: number;              // absent: TRIAL_GRACE_S
  reviewLimit: number;
  timeoutS: Record<SeatName, number>;
  maxOut: Record<SeatName, number>;
  hourlyS: number; tz: string;
  // Cain 0.16.0: the review-round cap and the usage guard's reserve floor (the App's options, root's),
  // where the rounds are kept, where the runner writes the settings it really uses (for review.sh and
  // the Build hook), and the guard's log. Absent files: the cap and guard aren't kept (tests that queue directly).
  roundCap?: number; reservePercent?: number;
  rules?: "today" | "two-round";     // Cain 0.32.0: the App's review_rules option; absent: today's
  roundsFile?: string; settingsFile?: string; guardLog?: string; otherStartsFile?: string;
  // Cain 0.18.0: the owner's grants of extra rounds (grants.ts), written by the link on his tap only.
  // Absent: no grants count.
  grantsFile?: string;
  // Cain 0.26.0: the cut check (cut.ts): the folder, root's alone, where the runner fetches and diffs a cut, and (tests
  // only) where that fetch goes instead of GitHub.
  cutDir?: string;
  cutRemote?: (owner: string, repo: string) => string;
  // Cain 0.26.0 review round 1: the owner's taps at the review cap (the link's decisions file, link/cap.ts), so a cut
  // check is refused once he has answered the decision.
  decisionsFile?: string;
  modelsFile?: string; modelsState?: string;   // Cain 0.35.37: the picker's list and the vendors' own (vendors.ts); absent: the table
};

// Cain 0.26.0 review round 2: how long a resumed cut check held by the usage guard waits before it asks the guard again.
export const CUT_GUARD_RETRY_MS = 30 * 60_000;

// Cain 0.21.0: the Gemini seat's output budget, first for a fix-only round, which carries every earlier finding and
// ran out of room at 8,192. Cain 0.31.4: the same budget on every round kind, since Gemini 3.x counts its thinking
// toward maxOutputTokens and full rounds of long briefs ran out of room too. Its estimate is checked against the same
// per-review limit before the call.
export const GEMINI_OUT = 32_768;
export function maxOutFor(cfg: Pick<RunnerConfig, "maxOut">, seat: SeatName): number {
  return seat === "gemini" ? GEMINI_OUT : cfg.maxOut[seat];
}

// What it may write when asked again after an answer that was cut off (core.ts lessThinking). Gemini counts its thinking in
// here, and at the lowest level needs less. Small enough that the ask still fits the $1.50 per review: for the longest diff
// part (50,000 characters, about 17,400 tokens) at $4 and $20 per million, the cut-off try $0.725 + Claude $0.45 + this
// ask $0.310 = $1.485. At 16,000 it would be $1.565. Where it doesn't fit, the cost limit stops it, as before.
export const GEMINI_AGAIN_OUT = 12_000;
export function roomFor(cfg: Pick<RunnerConfig, "maxOut">, s: Pick<SeatRun, "seat" | "cut_off">): number {
  return lessThinking(s) ? GEMINI_AGAIN_OUT : maxOutFor(cfg, s.seat);
}

// Cain 0.35.9: how long a call may take. The big Gemini model wrote 23,067 tokens in under 239 s, so its whole budget
// (GEMINI_OUT) can take about 340 s: it gets 360 s and a second per 200 characters sent, never over 600 s, the most
// Google allows a call that isn't streamed (aistudio.google.com/docs/long-decode, read 2026-12-23). Others: timeoutS, as set.
export const BIG_BASE_S = 360, SEAT_MAX_S = 600;
export function seatTimeoutS(cfg: Pick<RunnerConfig, "timeoutS">, seat: SeatName, b: Outbound, big = b.consequential): number {
  if (seat !== "gemini" || !big) return cfg.timeoutS[seat];        // their own limits (round 1 of its review)
  const chars = [b.topic, b.question, b.body, ...(b.earlier ?? [])].join("").length;
  return Math.min(SEAT_MAX_S, BIG_BASE_S + Math.ceil(chars / 200));
}
// Cain 0.35.9: a review with no full answer this long after it was sent is told to Cain, once.
export const WAIT_TELL_MS = 90 * 60_000;

export const DEFAULTS: Omit<RunnerConfig, "queueDir" | "spendFile" | "healthFile" | "termsFile" | "recordQueue" | "relayFile"> = {
  caps: { gemini: 8, perplexity: 4, claude: 30, openaiRuns: 200, router: 5 },
  reviewLimit: 1.5,
  timeoutS: { openai: 600, gemini: 240, perplexity: 180, claude: 420 },
  maxOut: { openai: 0, gemini: GEMINI_OUT, perplexity: 4_000, claude: 16_000 },
  hourlyS: 3_600, tz: "America/New_York",
  roundCap: DEFAULT_ROUND_CAP, reservePercent: DEFAULT_RESERVE_PERCENT,
};

// The trial seat (Cain 0.35.35): its time limit and the most it may write, thinking included.
export const TRIAL_S = 240, TRIAL_OUT = 16_000;
export const TRIAL_GRACE_S = 20;   // how long a round waits for it once its seats settled

export type Unavailable = { kind: ErrorKind; detail: string } | null;
export type RunnerDeps = {
  trial?: TrialFn;                                 // the trial seat (seats/router.ts); absent with no key
  seats: Partial<Record<SeatName, SeatFn>>;
  unavailable?: (seat: SeatName) => Unavailable;   // e.g. Codex not signed in
  now?: () => Date; rand?: () => number; log?: (m: string) => void;
  stopped?: () => boolean;                         // Dane's Stop (../stop.ts): nothing is sent while it holds
  plan?: () => PlanReading;                        // the plan-usage reading (../plan-usage.ts), for the guard
  cutCrash?: () => void;                           // tests only: throws between a cut check's reservation and its queue file
};

export type SpendRow = { usd: number; runs: number; findings: number; searches: number; switches?: Record<string, number> };
export type Ledger = Record<string, Partial<Record<Spender, SpendRow>>>;
// Spend per day (YYYY-MM-DD in the runner's time zone) and seat, kept 62 days: the security
// watch's daily lines and its jump rule read it (../security/core.ts).
export type DayRow = { usd: number; runs: number };
export type DayLedger = Record<string, Partial<Record<Spender, DayRow>>>;
export const DAYS_KEPT = 62;
// Whether a seat's monthly cap is reached already (runs for Codex, dollars for the others):
// review.sh refuses a review whose seats are all there, and the security watch says so.
export function atCap(ledger: Ledger, month: string, caps: RunnerConfig["caps"], seat: SeatName): boolean {
  const row = ledger[month]?.[seat];
  if (seat === "openai") return (row?.runs ?? 0) >= caps.openaiRuns;
  return (row?.usd ?? 0) >= caps[seat];
}
export const daysFileOf = (cfg: Pick<RunnerConfig, "spendFile" | "spendDaysFile">) =>
  cfg.spendDaysFile ?? join(dirname(cfg.spendFile), "review-spend-days.json");
// auth_version: the openai seat's auth.json version the run started with; credential: its last
// credential-gone failure, kept through the seat being off for it (Cain 0.19.6, round 1); attention:
// its run of other auth failures on one auth.json with no success between them (round 2).
export type Health = Partial<Record<SeatName, { ok: boolean; at: string; kind?: ErrorKind; detail?: string; fix?: string;
  auth_version?: string; credential?: CredentialFailure; attention?: AuthStreak }>>;

const GROUNDING_FREE = 5_000, GROUNDING_USD = 0.014;   // Gemini 3+: 5,000 grounded searches a month free, then $14 / 1,000

export const SELFTEST: Brief = {
  id: "nightly-self-test", topic: "Nightly self-test", question: "Is the claim correct?",
  body: "Claim: 2 + 2 = 4. Approve if it is correct, with no findings.", needs_facts: false, consequential: false,
};

// sync: on the disk before the rename, so a power cut leaves the old file or the new one, never an empty one.
export function writeAtomic(path: string, text: string, sync = false) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = join(dirname(path), `.${Date.now()}-${Math.random().toString(36).slice(2)}.tmp`);
  // Readable by the folder's group (C1: his user's group), so review.sh can show status and
  // results to him; only root writes here. A file already there keeps its group and mode: in
  // /data (no setgid) a new one would come out root:root, and lock.sh's root:cain on the spend
  // and health files was lost at the first rewrite (Cain 0.13.5).
  try {
    writeFileSync(tmp, text, { mode: 0o640 });
    try { const s = statSync(path); chownSync(tmp, s.uid, s.gid); chmodSync(tmp, s.mode & 0o777); } catch { /* a new file */ }
    if (sync) { const fd = openSync(tmp, "r+"); try { fsyncSync(fd); } finally { closeSync(fd); } }
    renameSync(tmp, path);
  } catch (e) { rmSync(tmp, { force: true }); throw e; }                          // a full disk isn't filled with halves
}
function readJson<T>(path: string, fallback: T): T {
  try { return JSON.parse(readFileSync(path, "utf8")); } catch { return fallback; }
}

// Only a safe id names a file, so no id can reach outside the queue folder.
export const reviewFile = (dir: string, id: string) => {
  if (!safeId(id)) throw new Error("not a safe review id");
  return join(dir, `${id}.json`);
};
// A file whose review names a different id than its own is not read at all.
export function loadReview(dir: string, id: string): Review | null {
  if (!safeId(id)) return null;
  const r = readJson<Review | null>(reviewFile(dir, id), null);
  return r && typeof r === "object" && r.id === id ? r : null;
}
export function saveReview(dir: string, r: Review) { writeAtomic(reviewFile(dir, r.id), JSON.stringify(r, null, 1)); }

// Cain 0.30.6, round 2: the reasons a send-time recheck of a fix-only round's earlier findings blocks it.
const BLOCKED = "blocked: privacy";
export const RECHECK_NO_ROUNDS = "the review rounds file can't be read, so the earlier findings can't be checked again against the private-terms list as it is now";
export const RECHECK_CHANGED = "the earlier findings changed since the round was taken, so they can't be checked again as they were";
export const RECHECK_NO_SOURCE = "the round was taken before its earlier findings' source was kept, so they can't be checked again as they were";

// Cain 0.30.6, round 2: null only when there is no list file at all; a list that is there but can't be read, or
// isn't valid UTF-8 text, is a TermsUnreadable, and every check fails closed on it with its own reason.
// Cain 0.31.2: the one reading of the list, for the runner and for review.sh alike (cli.ts), so no caller takes a
// list it couldn't read for an absent one, or a list that isn't valid text for its readable lines.
export function readTerms(file: string): TermsText {
  let buf: Buffer;
  try { buf = readFileSync(file); }
  catch (e) {
    const code = String((e as NodeJS.ErrnoException)?.code ?? "an error");
    if (code === "ENOENT") return null;
    return new TermsUnreadable(`the private-terms list (/data/review-private-terms.txt) is there but can't be read (${code}), so nothing can be checked against it`);
  }
  try { return new TextDecoder("utf-8", { fatal: true }).decode(buf); }
  catch { return new TermsUnreadable("the private-terms list (/data/review-private-terms.txt) is there but isn't valid UTF-8 text, so nothing can be checked against it"); }
}

export class Runner {
  private now: () => Date; private rand: () => number; private log: (m: string) => void;
  constructor(public cfg: RunnerConfig, public deps: RunnerDeps) {
    this.now = deps.now ?? (() => new Date());
    this.rand = deps.rand ?? Math.random;
    this.log = deps.log ?? ((m) => console.log(`[review] ${m}`));
  }

  // ---- reading and writing ----
  terms(): TermsText { return readTerms(this.cfg.termsFile); }
  month(): string { return this.now().toLocaleDateString("en-CA", { timeZone: this.cfg.tz }).slice(0, 7); }
  day(): string { return this.now().toLocaleDateString("en-CA", { timeZone: this.cfg.tz }); }
  // The month's spend. One that can't be read is put back at once (spend.ts), or this throws a cap and nothing paid is
  // sent, until a later month begins. Only this process writes it, with no await between read and write, so two reviews
  // ending at once both count.
  private held?: Refusal;
  private even = false;                            // the file and its copy were both written, or looked at, since the start
  private tell(text: string): boolean {
    this.log(text);
    try { this.relay(text); return true; } catch (e) { this.log(`that couldn't be passed on: ${(e as Error).message}`); return false; }
  }
  // spending: a cost is being added, so a higher count that can't be saved yet is what it is added to.
  ledger(spending = false): Ledger {
    const f = this.cfg.spendFile, m = this.month(), main = readSpend(f), files = [f, goodCopy(f), daysFileOf(this.cfg)];
    let h = this.held ??= readRefusal(f, m), got: Ledger | null = main ?? null, why = "";
    const was = JSON.stringify(h);
    if (main) {
      if (!this.even) {                              // a stop between the two writes, or a file that reads and is behind
        const read = JSON.stringify(main);
        this.even = JSON.stringify(highest(main, readSpend(files[1]), byMonth(readSpend(files[2])))) === read;
        if (!this.even) try { this.keepDamaged(files[1]); this.keepLedger(main); } catch (e) { why = `; the higher count can't be written: ${(e as Error).message.slice(0, 80)}`; }
      }
      if (why && spending) return main;
      if (!why) this.release(main);
      if (main[m] === null) throw new SeatError("cap", SPEND_UNREAD);              // the clock went back into the lost month
      if (!why) return main;
    } else {
      got = h && m < h.month ? null : rebuilt(f, files[2], m, h, this.cfg.tz);            // the clock went back: nothing opens
      if (got && !Object.keys(got).length) return got;                                // a fresh install
      const open = !!h && turned(h, files, this.now(), this.cfg.tz), back = !!got;
      if (h && open) got ??= { ...readSpend(files[1]), ...h.late, [h.month]: null!, [m]: h.late?.[m] ?? {} };
      if (got && h && h.month !== m) got[h.month] ??= null!;
      if (got) try {
        setAside(files, h?.month ?? m);
        this.keepLedger(got);
        this.release(got);
        if (back && !(h && got[h.month] === null)) this.tell(SAID.back);
        return got;
      } catch (e) { why = `; it can't be written: ${(e as Error).message.slice(0, 80)}`; }
    }
    const text = got ? SAID.unsaved : SAID.lost(h?.month ?? m), say = !h?.told.includes(text);
    if (say) this.log(`nothing paid is sent for ${h?.month ?? m}; can't be read: ${files.filter((x) => readSpend(x) === null).join(", ") || "none"}${why}`);
    const sent = say && this.tell(text);                                           // told only once it is passed on: else again
    if (h || sent || !got) {                                                       // not saved and not said yet: nothing to keep
      h ??= this.held = { month: m, told: [] };
      if (sent) h.told.push(text);
      if (JSON.stringify(h) !== was) this.keepRefusal(h);
    }
    throw new SeatError("cap", SPEND_UNREAD);
  }
  private ledgerOr(spending = false): Ledger | null { try { return this.ledger(spending); } catch { return null; } }
  // A damaged copy or day's record beside a file that reads: kept before a new one takes its place, when it can be.
  private keepDamaged(...files: string[]): void {
    for (const f of files) try { setAside([f], this.month()); } catch (e) { this.log(`a damaged ${f} wasn't kept: ${(e as Error).message.slice(0, 80)}`); }
  }
  private keepRefusal(h: Refusal) {
    try { writeAtomic(refusalFile(this.cfg.spendFile), JSON.stringify(h), true); } catch (e) { this.log(`the refusal wasn't kept: ${(e as Error).message.slice(0, 80)}`); }
  }
  // The file reads again. A refusal left on disk could open a later one early, so one that can't be removed holds on.
  private release(l: Ledger): void {
    const file = refusalFile(this.cfg.spendFile);
    if (!this.held && !existsSync(file)) return;
    const h = this.held ?? readRefusal(this.cfg.spendFile, this.month())!;
    try { rmSync(file, { force: true }); } catch { throw new SeatError("cap", SPEND_UNREAD); }
    this.held = undefined;
    if (l[h.month] === null) this.tell(SAID.again);
  }
  // The good copy first. One that can't take in new spend is removed once the file has it, so it is never left behind the
  // file; with no new spend, one that reads stays as it is, and the file waits for it.
  private keepLedger(l: Ledger, spent = false): void {
    const f = this.cfg.spendFile, good = goodCopy(f), text = JSON.stringify(l, null, 1), old = spent ? null : readSpend(good);
    let behind = false;
    this.even = false;
    if (!old || JSON.stringify(old, null, 1) !== text) try { writeAtomic(good, text, true); } catch (e) {
      if (old) throw e;
      behind = spent;
      this.log(`the spend file's good copy wasn't written: ${(e as Error).message.slice(0, 80)}`);
    }
    writeAtomic(f, text, true);
    if (behind) try { unlinkSync(good); } catch { /* the day-by-day record still holds the count up */ }
    this.even = true;
  }
  health(): Health { return readJson<Health>(this.cfg.healthFile, {}); }
  relay(text: string) { mkdirSync(dirname(this.cfg.relayFile), { recursive: true }); appendFileSync(this.cfg.relayFile, JSON.stringify({ text }) + "\n"); }

  // at: a trial settles where its money was set aside.
  addSpend(seat: Spender, usd: number, findings: number, searches = 0, runs = 1, at = { month: this.month(), day: this.day() }): number {
    const kept = this.ledgerOr(true), m = at.month, lost = kept?.[m] === null, l = lost ? {} : kept ?? {}, file = daysFileOf(this.cfg);
    const read = readSpend(file);                    // with nothing of this month it starts from the month so far, or not at all
    const days: DayLedger | null = read && byMonth(read)[m] ? read : kept && !lost ? { ...read, ...daysFrom(kept[m], m) } : null;
    const row = (l[m] ??= {})[seat] ??= { usd: 0, runs: 0, findings: 0, searches: 0 };
    let extra = 0;
    if (seat === "gemini" && searches) {
      const over = Math.max(0, row.searches + searches - Math.max(GROUNDING_FREE, row.searches));
      extra = over * GROUNDING_USD;
    }
    row.usd = Number((row.usd + usd + extra).toFixed(6)); row.runs += runs; row.findings += findings; row.searches += searches;
    if (kept && !lost) this.keepDamaged(goodCopy(this.cfg.spendFile), file);
    if (kept && !lost) this.keepLedger(kept, true);  // else only the day's record has this, and the way back counts it
    if (!days && (this.held || !kept && readSpend(this.cfg.spendFile) == null)) {   // or the refusal: for the month that begins after it
      const h = this.held ??= { month: this.month(), told: [] };
      const late = ((h.late ??= {})[m] ??= {})[seat] ??= { usd: 0, runs: 0, findings: 0, searches: 0 };
      late.usd = Number((late.usd + usd + extra).toFixed(6)); late.runs += runs; late.findings += findings; late.searches += searches;
      this.keepRefusal(h);
    }
    try {
      const d = at.day;
      if (!days) throw new Error("no record of the month reads");                // one from zero would pass for a whole month
      const r = (days[d] ??= {})[seat] ??= { usd: 0, runs: 0 };
      r.usd = Number((r.usd + usd + extra).toFixed(6)); r.runs += runs;
      const oldest = new Date(Date.parse(`${d}T12:00:00Z`) - DAYS_KEPT * 86_400_000).toISOString().slice(0, 10);
      for (const k of Object.keys(days)) if (k < oldest) delete days[k];
      writeAtomic(file, JSON.stringify(days, null, 1));
    } catch (e) { this.log(`couldn't keep the day's spend: ${(e as Error).message.slice(0, 80)}`); }
    return usd + extra;
  }

  private fnFor(seat: SeatName): SeatFn | undefined { return this.deps.seats[seat]; }
  unavailable(seat: SeatName): Unavailable {
    if (!this.fnFor(seat)) return { kind: "unconfigured", detail: `no ${LABEL[seat]} key in the add-on's options` };
    return this.deps.unavailable?.(seat) ?? null;
  }
  // Cain 0.35.37: the worst case of each call that is out, set aside until its real cost is known.
  private out = new Map<SeatRun, number>();
  private aside(seat: SeatName) {
    let mine = 0, all = 0;
    for (const [s, usd] of this.out) { all += usd; if (s.seat === seat) mine += usd; }
    return { seat: mine, all };
  }

  // Cain 0.35.37: every seat's model and effort for its next call, in one step for the round (picker.ts). No review says
  // yet what its text is, so each counts as private. No list set up: the table, as before.
  // own: only this review's cost limit counts, and every listed model as on its vendor's list, which can change (overReview).
  // After a cut-off answer, whichever model is picked is asked with the lowest thinking level (picker.ts place, the exception).
  private picks(r: Review, out: Outbound, own = false): { by: Map<SeatRun, Choice>; short: boolean } {
    const got = this.picked(r, out, own);
    for (const [s, c] of got.by) if (lessThinking(s)) got.by.set(s, { ...c, effort: LEAST_THINKING });
    return got;
  }
  private picked(r: Review, out: Outbound, own: boolean): { by: Map<SeatRun, Choice>; short: boolean } {
    const { modelsFile, modelsState } = this.cfg, job = roundOf(out);
    if (!modelsFile || !modelsState) return { by: new Map(r.seats.map((s) => [s, fromTable(s.seat, job, this.day())])), short: false };
    const { list, live } = modelsNow(modelsFile, modelsState), spent = this.ledgerOr()?.[this.month()];   // unread: capCheck refuses
    r.not_connected = list?.entries.filter((e) => e.status === "not connected").map((e) => e.name);
    const { picks, short } = chooseRound(list, r.seats.map((s) => ({ seat: s.seat, job, needsFacts: out.needs_facts || s.role === "facts-stand-in",
      input: inputTokens(out), output: roomFor(this.cfg, s), day: this.day(), skip: s.skip,
      live: own ? [pick(s.seat, out).model, ...(list?.entries.flatMap((e) => e.id ?? []) ?? [])] : live[s.seat],
      usdLeft: s.seat === "openai" ? Infinity : Math.min(own ? Infinity : this.cfg.caps[s.seat] - (spent?.[s.seat]?.usd ?? 0), this.cfg.reviewLimit - r.cost_usd),
      outside: s.counts && JUDGES.includes(s.seat), done: s.state === "done" })), r.consequential);
    return { by: new Map(r.seats.map((s, i) => [s, picks[i]])), short };
  }
  // A switch away from a seat's model, or from the seat: counted by why, on the review and in the month's spend file. A
  // count that can't be kept never stops what comes after it.
  private switched(r: Review, seat: SeatName, why: string): void {
    const add = (o: Record<string, number>, k: string) => { o[k] = (o[k] ?? 0) + 1; };
    add(r.switches ??= {}, `${seat}: ${why}`);
    try {
      const l = this.ledger(), row = (l[this.month()] ??= {})[seat] ??= { usd: 0, runs: 0, findings: 0, searches: 0 };
      add(row.switches ??= {}, why);
      this.keepLedger(l);
    } catch (e) { this.log(`a switch of ${LABEL[seat]} wasn't counted in the spend file: ${(e as Error).message}`); }
  }
  // Monthly caps per seat, and the per-review limit, checked before every call. aside: what calls still out may cost.
  capCheck(seat: SeatName, b: Outbound, spentThisReview: number, selftest = false, maxOut = maxOutFor(this.cfg, seat),
    use: Rated = pick(seat, b, selftest), aside = { seat: 0, all: 0 }): Unavailable {
    const l = this.ledgerOr(), row = l?.[this.month()]?.[seat];
    if (!l) return { kind: "cap", detail: SPEND_UNREAD };
    if (seat === "openai") {
      return (row?.runs ?? 0) >= this.cfg.caps.openaiRuns ? { kind: "cap", detail: `the monthly cap of ${this.cfg.caps.openaiRuns} Codex runs is reached` } : null;
    }
    const est = estimate(seat, use.model, b, selftest ? 2_048 : maxOut, this.day(), use);
    const cap = this.cfg.caps[seat];
    if ((row?.usd ?? 0) + aside.seat + est > cap) return { kind: "cap", detail: `the monthly cap of $${cap} for ${LABEL[seat]} is reached` };
    if (!selftest && spentThisReview + aside.all + est > this.cfg.reviewLimit) return { kind: "cap", detail: `over the per-review limit of $${this.cfg.reviewLimit}` };
    return null;
  }

  // Whether a seat's hold can never clear by itself: beside what this review has really spent, no model it could use fits
  // the per-review limit. The calls still out, the monthly cap, a vendor's own list and a list of models that is there but
  // can't be read don't count here: all can clear. Two things do count: a model that refused it (skip: runSeat only ever
  // adds to it, and it is saved with the review, so it can't clear), and one our own list marks "not connected" (no route:
  // picker.ts wrong() and place()). That mark can clear: the list is read again each time, so an edit could give the
  // seat a cheaper model after this made it final. It stays final all the same: nothing is sent, and a new review asks again.
  private overReview(r: Review, s: SeatRun, out: Outbound): boolean {
    const { modelsFile } = this.cfg;
    if (s.seat === "openai" || (modelsFile && existsSync(modelsFile) && !readModels(modelsFile))) return false;
    const c = this.picks(r, out, true).by.get(s)!;
    if (c.stop) return c.stop === "cost";
    return r.cost_usd + estimate(s.seat, c.model, out, roomFor(this.cfg, s), this.day(), c) > this.cfg.reviewLimit;
  }
  // A seat this review may do without: never for "other" work while it is below the reserve floor (../guard.ts seatSpare).
  private spare(r: Review, seat: "gemini" | "router"): boolean {
    const { settingsFile, spendFile, tz } = this.cfg;
    return labelOf(r.brief?.label) !== "other" || !settingsFile || !spendFile || seatSpare(seat, { settingsFile, spendFile, tz, now: this.now() });
  }

  // Dane's Stop: nothing goes out to an outside model while it holds. A state that can't
  // be read counts as stopped.
  isStopped(): boolean {
    try { return this.deps.stopped?.() ?? false; } catch { return true; }
  }

  // ---- the Reviewed lines, for the link and the reply hooks (../reviewed.ts) ----
  // Rebuilt whole from the queue: every review that's done and has a line, with the pull
  // request and head it was of, never one blocked for privacy, from the last 30 days, at most
  // 200. also: a review that changed and isn't saved yet. A queue file that can't be read is
  // left out, said once; a write that fails is tried again at the end of each tick until it lands.
  private publishOwed = false;
  private unreadable = new Set<string>();
  publishReviewed(also?: Review): boolean {
    const path = this.cfg.reviewedFile;
    if (!path) return true;
    try {
      mkdirSync(this.cfg.queueDir, { recursive: true });
      const list: Reviewed[] = [];
      const ids = readdirSync(this.cfg.queueDir).filter((n) => n.endsWith(".json") && !n.startsWith(".")).map((n) => n.slice(0, -5));
      for (const id of new Set([...ids, ...(also ? [also.id] : [])])) {
        try {
          const r = also?.id === id ? also : loadReview(this.cfg.queueDir, id);
          if (!r) throw new Error("it can't be read as a review");
          if (r.status !== "done" || r.id_private || !safeId(r.id) || !r.finished_at) continue;
          const line = sayLine(r);
          if (line) list.push({ id: r.id, line, finished_at: r.finished_at, pr: r.brief?.pr ?? null, head: r.brief?.head ?? null,
            ...(r.cut ? { cut: { pass: cutResult(r)?.pass === true, reviewed: r.cut.reviewed, last: r.cut.last } } : {}) });
        } catch (e) {
          if (this.unreadable.has(id)) continue;
          this.unreadable.add(id);
          this.log(`a queue file was left out of the Reviewed lines: ${String((e as Error)?.message ?? e).slice(0, 120)}`);
        }
      }
      writeReviewed(keptReviewed(list, this.now().getTime()), path);
      this.publishOwed = false;
      return true;
    } catch (e) {
      this.publishOwed = true;
      this.log(`couldn't publish the reviews' lines; tried again next tick: ${String((e as Error)?.message ?? e).slice(0, 120)}`);
      return false;
    }
  }

  // ---- the loop ----
  // Cain's briefs, from his inbox into the queue. Only the brief's own fields are read
  // (parseBrief refuses any other), and the review is made here, fresh: nothing in his file
  // can make a review look run, or put a line on a Ship card. Each file is taken once and
  // removed, whatever it held; one that isn't a plain file of his, or isn't a brief, is
  // refused and he hears why.
  ingest(): void {
    const dir = this.cfg.inboxDir;
    if (!dir) return;
    let names: string[];
    try { names = readdirSync(dir).filter((n) => n.endsWith(".json") && !n.startsWith(".")).sort(); }
    catch { return; }
    for (const name of names) {
      const path = join(dir, name);
      const got = readOwned(path, this.cfg.inboxUid ?? CAIN_UID, 256 * 1024);
      try { unlinkSync(path); } catch { /* already gone */ }
      if (!got.ok) { this.relay(`A review brief in the inbox (${name.slice(0, 80)}) wasn't taken (${got.why}). Submit it again with review.sh. Nothing to tell him.`); continue; }
      if (isCutBrief(got.text)) {
        let j: any = null;
        try { j = JSON.parse(got.text); } catch { /* isCutBrief read it */ }
        const c = checkCutBrief(j);
        if (!c.brief) { this.relay(`A cut check's brief in the inbox (${name.slice(0, 80)}) wasn't taken: not a cut check's brief: ${c.error}. Nothing to tell him.`); continue; }
        if (existsReview(this.cfg.queueDir, c.brief.id)) { this.relay(`Cut check ${c.brief.id} wasn't taken: a review with that id already exists; use a new id. Nothing to tell him.`); continue; }
        const why = this.admitCutCheck(c.brief);
        if (why) this.relay(why.startsWith(CANT_CHECK) ? `Cut check ${c.brief.id}: ${why}` : `Cut check ${c.brief.id} wasn't taken: ${why} Nothing to tell him.`);
        continue;
      }
      const p = parseBrief(got.text);
      if (!p.brief) { this.relay(`A review brief in the inbox (${name.slice(0, 80)}) wasn't taken: not a brief: ${p.error}. Nothing to tell him.`); continue; }
      if (existsReview(this.cfg.queueDir, p.brief.id)) { this.relay(`Review brief ${p.brief.id} wasn't taken: a review with that id already exists; use a new id. Nothing to tell him.`); continue; }
      const why = this.admitAndQueue(p.brief);
      if (why) this.relay(`Review brief ${p.brief.id} wasn't taken: ${why} Nothing to tell him.`);
    }
  }

  // ---- the review-round cap and the usage guard (Cain 0.16.0; rounds.ts, ../guard.ts) ----
  get roundCap(): number { const c = this.cfg.roundCap; return Number.isInteger(c) && c! >= 1 ? c! : DEFAULT_ROUND_CAP; }
  // What the runner really uses, for review.sh and the Build hook, which run as Cain.
  writeSettings(): void {
    if (!this.cfg.settingsFile) return;
    writeAtomic(this.cfg.settingsFile, JSON.stringify({ format: SETTINGS_FORMAT, written_at: this.now().toISOString(), round_cap: this.roundCap,
      reserve_percent: this.cfg.reservePercent ?? DEFAULT_RESERVE_PERCENT, caps: this.cfg.caps, review_limit: this.cfg.reviewLimit }, null, 1));
  }
  // A brief of Cain's into the queue, as a new round of its change, or the reason it isn't (null: queued).
  // The install-time self-check's finding (../capfiles.ts, main.ts): while set, the cap and guard are off,
  // so no brief is taken (fail closed) and no round is settled or decision card posted.
  capOff: string | null = null;
  admitAndQueue(given: Brief & Next): string | null {
    // Only a brief's own fields go in (Cain 0.18.1): a brief carrying anything else, earlier findings
    // included, is refused whole, so the findings a fix-only round sends are only ever the ones the
    // runner loads itself from its own record of the change's previous round (earlierFindings).
    const s = splitNext(given, this.cfg.rules);            // two-round only: successor or close, kept with the round
    const c = s.error ? { error: s.error } : checkBrief(s.j);
    if (!c.brief) return `not a brief: ${c.error}. Nothing was queued.`;
    const b = c.brief;
    const file = this.cfg.roundsFile;
    if (!file) { saveReview(this.cfg.queueDir, newReview(b, this.now())); return null; }
    if (this.capOff) return `the review cap's files aren't right (${this.capOff}), so no round can be counted: the App's alarm says so, and it's logged for a Build item. Nothing was queued.`;
    const rounds = readRounds(file);
    if (!rounds) return "the review rounds file (/data/review-rounds.json) can't be read, so no round can be counted: it's logged for a Build item. Nothing was queued.";
    const a = admit(rounds, b, this.roundCap, this.grants(), this.cfg.tz);
    if (!a.ok) return a.why;
    // Cain 0.32.0, two-round: the last round's brief names what a hold does next, exactly one of the two.
    const last = this.cfg.rules === "two-round" && a.round >= a.cap;
    if (last && !s.next?.close === !s.next?.successor) return needNext(a.key, a.round, a.cap);
    // A round id is one change's (Cain 0.18.1): an id already kept as a round of another change is refused,
    // so no round's record can stand for two changes and a fix-only round never reads another's findings.
    const other = Object.entries(rounds.changes).find(([k, c]) => k !== a.key && c.rounds.some((x) => x.id === b.id));
    if (other) return `refused: the id ${b.id} is already a round of another change, so it can't be a round of ${a.key}: give this round a new id. Nothing was queued.`;
    const label = labelOf(b.label)!;
    if (this.cfg.settingsFile && this.cfg.guardLog && this.cfg.spendFile) {
      const g = guard(label, `review ${b.id} (${a.key}, round ${a.round})`, { settingsFile: this.cfg.settingsFile, spendFile: this.cfg.spendFile,
        logFile: this.cfg.guardLog, tz: this.cfg.tz, now: this.now(), plan: this.deps.plan, seats: seatsToGuard(b, a.kind) });
      if (!g.ok) return `held by the usage guard: it's labelled ${label}, and ${g.why}. Core, commitment and necessary-fix work still run; this is on the guard's log (review.sh guard). Nothing was queued.`;
      // 0.20.0: every review the guard lets through is recorded in root's start counts (../other-cap.ts), the
      // same file the link records Build starts in, so review.sh guard's line shows ordinary and urgent apart.
      // Cain 0.20.3: a count, never a refusal; a record that can't be kept holds nothing.
      if (this.cfg.otherStartsFile) {
        const u = recordStart(this.cfg.otherStartsFile, "review", label, `review ${b.id} (${a.key}, round ${a.round})`, { now: () => this.now().getTime() });
        if (!u.ok) this.log(`couldn't record a ${label} review start: ${u.why}`);
      }
    }
    const r = newReview(b, this.now(), undefined, a.kind);
    Object.assign(r, { change: a.key, round: a.round, cap: a.cap, round_kind: a.kind,
      ...(a.granted.length ? { granted: a.granted.map((g) => ({ rounds: g.rounds, at: g.at })), base_cap: this.roundCap } : {}) });
    // Cain 0.30.4: the one place a fix-only round's earlier findings are assembled for sending. They are
    // checked as they were (every pattern but the account one, and the list), then number-like runs are blanked
    // and the whole check runs over what will be sent (prepareEarlier), so what advance() checks is exactly what
    // runSeat sends. Held, the round keeps only the reasons, never the findings, and advance() blocks it as an
    // earlierCheck failure: counted now, then blocked, so it doesn't count.
    if (a.kind === "fixes") {
      const terms = this.terms();
      const src = this.earlierFindings(rounds, a.key);
      const e = prepareEarlier(src.earlier, terms);
      if (e.ok) { r.earlier = e.earlier; r.earlier_blanked = e.blanked; r.earlier_terms = termsDigest(terms); r.earlier_src = earlierSource(src.id, src.earlier); }
      else r.earlier_held = e.why;
    }
    // The round is kept before the review is queued: a stop between the two counts a round that never
    // ran (fails safe), never runs one that wasn't counted.
    addRound(rounds, b, a, this.now().toISOString());
    if (last) rounds.changes[a.key].rounds.at(-1)!.next = s.next;
    writeRounds(file, rounds);
    saveReview(this.cfg.queueDir, r);
    return null;
  }
  // ---- the cut check (Cain 0.26.0, cut.ts) ----
  // The head a round reviewed, for a round kept before 0.26.0: its queue file's brief, when it is that round of that change.
  private roundHead(id: string, key: string): string | null {
    const r = loadReview(this.cfg.queueDir, id);
    return r && r.change === key && r.brief?.head ? r.brief.head : null;
  }
  // The one seat: OpenAI when it is on and its last health reading isn't a failure, else Gemini; never Claude. null: neither.
  private cutSeat(): SeatName | null {
    const h = this.health();
    if (!this.unavailable("openai") && h.openai?.ok !== false) return "openai";
    if (!this.unavailable("gemini") && h.gemini?.ok !== false) return "gemini";
    return null;
  }
  // The owner's grants for the cut check's cap: none configured counts as none (tests); a file that can't be read is null.
  private cutGrants(): Grants | null { return this.cfg.grantsFile ? readGrants(this.cfg.grantsFile) : emptyGrants(); }
  // His taps at the review cap (the link's decisions file, root's): none configured counts as none; unreadable is null.
  private cutAnswers(): Answers | null { return this.cfg.decisionsFile ? readDecided(this.cfg.decisionsFile) : {}; }

  // A cut check's brief into the queue, or why it isn't (null: queued). Every refusal before the cut is reserved counts
  // for nothing, so a fetch that failed can be tried again; once reserved, there is never a second. A cut whose seat
  // could see only part of it (diff.ts PartialDiff, or the last round's serious findings not fitting whole) is reserved
  // and ends there: can't check, the change stays held.
  admitCutCheck(given: CutBrief): string | null {
    // Cain 0.32.0: the two-round rules have no cut check.
    if (this.cfg.rules === "two-round") return "refused: under the two-round rules a held change ends in its successor or a closure, so it has no cut check. Nothing was queued.";
    const c = checkCutBrief(given);
    if (!c.brief) return `not a cut check's brief: ${c.error}. Nothing was queued.`;
    const b = c.brief;
    const file = this.cfg.roundsFile;
    if (!file) return "the review rounds aren't kept here, so no held change can be found. Nothing was queued.";
    if (this.capOff) return `the review cap's files aren't right (${this.capOff}), so no held change can be read: it's logged for a Build item. Nothing was queued.`;
    const rounds = readRounds(file);
    if (!rounds) return "the review rounds file can't be read, so no held change can be found: it's logged for a Build item. Nothing was queued.";
    const a = admitCut(rounds, b, this.roundCap, this.cutGrants(), this.cutAnswers(), (id, key) => this.roundHead(id, key));
    if (!a.ok) return a.why;
    const seat = this.cutSeat();
    if (!seat) return "neither OpenAI nor Gemini can answer now, and a cut check is never Claude's: submit it again once one is back (review.sh health). Nothing was queued.";
    const rec: CutRec = { id: b.id, at: this.now().toISOString(), reviewed: a.reviewed, head: b.cut_head, owner: a.owner, repo: a.repo, base: CUT_BASE, seat,
      claim: b.cut, last_id: a.last_id, pr: a.pr, ...(b.label ? { label: b.label } : {}) };
    const built = this.buildCut(a.key, rec);
    if ("partial" in built) {
      rec.state = "unchecked";
      rounds.changes[a.key].cut = rec;
      writeRounds(file, rounds);
      this.log(`cut check ${b.id} for ${a.key} ended: ${CANT_CHECK} (${built.partial})`);
      return `${CANT_CHECK} (${built.partial}). That ends the one cut check of ${a.key}: it never passes on a partial view, so the change stays held by his review rule, with no second cut and no second check. Tell him in one line that it's held, plainly: the cut was too big or partly hidden to check.`;
    }
    if ("why" in built) return built.why;
    const held = this.cutGuard(b.id, a.key, b.label);
    if (held) return `${held} Nothing was queued.`;
    // Reserved with all it needs to build the same check again (its id, heads, claim and label): a stop before the
    // queue file is written is resumed under that id and head at the next tick (resumeCuts), never a second check.
    rounds.changes[a.key].cut = rec;
    writeRounds(file, rounds);
    if (this.deps.cutCrash) this.deps.cutCrash();         // tests only: a stop between the reservation and the queue
    saveReview(this.cfg.queueDir, built.review);
    this.log(`cut check ${b.id} for ${a.key} queued (${LABEL[seat]})`);
    return null;
  }

  // The usage guard and the start count for a cut check, as for any review: null when it may go, else why it's held.
  // The one step admission and a resumed cut (review round 2) both take before the queue file is written.
  private cutGuard(id: string, key: string, labelIn: string | undefined): string | null {
    const label = labelOf(labelIn)!;
    const what = `cut check ${id} (${key})`;
    if (this.cfg.settingsFile && this.cfg.guardLog && this.cfg.spendFile) {
      const gv = guard(label, what, { settingsFile: this.cfg.settingsFile, spendFile: this.cfg.spendFile,
        logFile: this.cfg.guardLog, tz: this.cfg.tz, now: this.now(), plan: this.deps.plan, seats: JUDGES });
      if (!gv.ok) return `held by the usage guard: it's labelled ${label}, and ${gv.why}. Core, commitment and necessary-fix work still run; this is on the guard's log (review.sh guard).`;
      if (this.cfg.otherStartsFile) {
        const u = recordStart(this.cfg.otherStartsFile, "review", label, what, { now: () => this.now().getTime() });
        if (!u.ok) this.log(`couldn't record a ${label} cut check start: ${u.why}`);
      }
    }
    return null;
  }

  // The job for a reserved cut check, built from its reservation alone (so the same check can be rebuilt after a
  // stop): the last round's line and serious findings from the runner's queue, the diff fetched and made here.
  // partial: the seat would see only part of the cut (it ends, never passes); why: not built now (nothing spent).
  private buildCut(key: string, c: CutRec): { review: Review } | { partial: string } | { why: string } {
    const last = c.last_id ? loadReview(this.cfg.queueDir, c.last_id) : null;
    const lastLine = last && last.change === key ? sayLine(last) : null;
    if (!last || !lastLine) return { why: `refused: ${key}'s last round has no Reviewed line on record, so no Ship card could carry it. Nothing was queued.` };
    const terms = this.terms();
    const claim = c.claim ?? "";
    // The statement first, on its own, so a private term in it is refused before anything is fetched.
    const probe = privacyCheck({ id: c.id, topic: "Cut check", question: "Cut check", body: claim, needs_facts: false, consequential: false }, terms);
    if (!probe.ok) return { why: `blocked: privacy (${probe.why.join("; ")}). Nothing was fetched or sent.` };
    // The last round's serious findings, whole: each in full, never shortened, and all of them, or the check can't run.
    const earlier = last.seats.filter((s) => s.state === "done").flatMap((s) => (s.findings ?? []).filter((f) => readMark(f).severity === "serious")
      .map((f) => `${seatName(s)}: ${oneLine(readMark(f).problem, Number.MAX_SAFE_INTEGER)}`));
    if (earlier.join("\n").length > CUT_EARLIER_MAX) return { partial: `the last round's serious findings don't fit whole (${earlier.join("\n").length} characters, over ${CUT_EARLIER_MAX})` };
    const e = earlierCheck(earlier, terms, { joined: true });
    if (!e.ok) return { partial: `the privacy check would hide part of the last round's serious findings (${e.why.join("; ")})` };
    const got = fetchCutDiff({ dir: this.cfg.cutDir ?? "/data/review-cut", owner: c.owner, repo: c.repo, reviewed: c.reviewed, head: c.head, remote: this.cfg.cutRemote });
    if (!got.ok) return { why: `${got.why}. Nothing was queued; submit it again once that's fixed.` };
    let part: string;
    try { part = cutDiffPart(got.diff, terms); }
    catch (err) {
      if (err instanceof PartialDiff) return { partial: err.message };
      return { why: `no cut diff to check: ${String((err as Error)?.message ?? err).slice(0, 200)}. Nothing was queued.` };
    }
    const pr = c.pr ?? `https://github.com/${c.owner}/${c.repo}/pull/${key.replace(/^pr-/, "")}`;
    const brief: Brief = { id: c.id, topic: `Cut check of a held change (${key})`,
      question: "Does the cut remove each serious risk, and does it add a serious one?",
      body: cutBody(part), needs_facts: false, consequential: false, seats: [c.seat as SeatName], pr, head: c.head,
      ...(c.label ? { label: c.label as Brief["label"] } : {}) };
    const checked = checkBrief(brief);
    if (!checked.brief) return { why: `the cut check's brief came out wrong (${checked.error}). Nothing was queued.` };
    const g = privacyCheck(checked.brief, terms);
    if (!g.ok) return { partial: `the privacy check would hide part of what the seat reads (${g.why.join("; ")})` };
    const r = newReview(checked.brief, this.now());
    r.seats = [seatRun(c.seat as SeatName, "reviewer")];
    r.cut = { key, pr, reviewed: c.reviewed, head: c.head, last: lastLine, last_id: c.last_id!, owner: c.owner, repo: c.repo, base: c.base };
    r.earlier = earlier;
    return { review: r };
  }

  // A cut check reserved but never queued (the runner stopped between the two): built again under its own id and head,
  // from its reservation, and queued; never a second check. One whose seat would see only part of the cut ends there.
  // One that can't be built just now (GitHub not answering) is tried again at the next tick.
  resumeCuts(): void {
    const file = this.cfg.roundsFile;
    if (!file || this.capOff) return;
    const rounds = readRounds(file);
    if (!rounds) return;
    for (const [key, ch] of Object.entries(rounds.changes)) {
      const c = ch.cut;
      if (!c || c.state || existsReview(this.cfg.queueDir, c.id)) continue;
      if (!c.last_id || c.claim === undefined) {             // reserved before 0.26.0's round 1: can't be rebuilt
        c.state = "incomplete";
        writeRounds(file, rounds);
        this.relay(`Cut check ${c.id} of ${key} was reserved but never queued, and can't be rebuilt, so it didn't pass: the change stays held, with no second check. Tell him in one line that it's held.`);
        continue;
      }
      const built = this.buildCut(key, c);
      if ("partial" in built) {
        c.state = "unchecked";
        writeRounds(file, rounds);
        this.relay(`Cut check ${c.id} of ${key} ended: ${CANT_CHECK} (${built.partial}). The change stays held by his review rule, with no second cut and no second check. Tell him in one line that it's held, plainly: the cut was too big or partly hidden to check.`);
        continue;
      }
      const wait = (why: string) => {
        if (!this.cutWaiting.has(c.id)) { this.cutWaiting.add(c.id); this.log(`cut check ${c.id} for ${key} waits to be queued again: ${why}`); }
      };
      if ("why" in built) { wait(built.why); continue; }
      // Review round 2: his answer is checked again, as at admission: a tap on the decision, or a grant since it,
      // makes it his, and the reserved check ends without a pass. Answers or grants that can't be read: it waits.
      const d = decisionOf(rounds, key);
      const grants = this.cutGrants(), answers = this.cutAnswers();
      if (!grants || !answers) { wait("the owner's grants or answers at the review cap can't be read"); continue; }
      if (!d || answeredSince(rounds, key, d, grants, answers, Date.parse(d.at))) {
        c.state = "answered";
        writeRounds(file, rounds);
        this.cutWaiting.delete(c.id);
        this.relay(`Cut check ${c.id} of ${key} was reserved but never queued, and the owner has answered its decision at the review cap since, so it is his, not a cut check's: it didn't run and didn't pass, with no second check. Nothing to ask him.`);
        continue;
      }
      // The same usage guard and start count as admission; after a hold it is asked again only every half hour, so
      // the guard's log gets one line per try, not one per tick.
      const heldAt = this.cutGuardHeld.get(c.id);
      if (heldAt !== undefined && this.now().getTime() - heldAt < CUT_GUARD_RETRY_MS) continue;
      const held = this.cutGuard(c.id, key, c.label);
      if (held) { this.cutGuardHeld.set(c.id, this.now().getTime()); wait(held); continue; }
      this.cutGuardHeld.delete(c.id);
      this.cutWaiting.delete(c.id);
      saveReview(this.cfg.queueDir, built.review);
      this.log(`cut check ${c.id} for ${key} resumed and queued under its own id and head`);
    }
  }
  private cutWaiting = new Set<string>();
  private cutGuardHeld = new Map<string, number>();
  // A finished cut check's outcome, kept once on the change's record.
  private settleCut(r: Review): void {
    const file = this.cfg.roundsFile;
    if (!file || !r.cut || !FINAL.includes(r.status)) return;
    const rounds = readRounds(file);
    const c = rounds?.changes[r.cut.key]?.cut;
    if (!rounds || !c || c.id !== r.id || c.state) return;
    c.state = r.status === "done" ? (cutResult(r)?.pass ? "pass" : "fail") : "incomplete";
    writeRounds(file, rounds);
  }

  // The findings of the change's latest round that answered, for a fix-only round to check the fixes against.
  // Read only from the runner's own files: the rounds recorded under this change's own key in the rounds file
  // (each round by its id; Cain 0.18.1: not a linked change's) and the queue record that round left, which
  // must be that round of this change. Nothing a brief or request carries reaches them.
  // before (Cain 0.30.6): a round's own id, to read only the rounds kept before it, as when it was taken.
  // Round 2: with the source round's id (null when none had findings to give), so a recheck can tell it is the same.
  private earlierFindings(rounds: Rounds, key: string, before?: string): { id: string | null; earlier: string[] } {
    let kept = rounds.changes[key]?.rounds ?? [];
    if (before !== undefined) { const i = kept.findIndex((x) => x.id === before); kept = i < 0 ? [] : kept.slice(0, i); }
    const own = kept.filter((x) => !x.blocked).sort((a, b) => a.at.localeCompare(b.at)).reverse();
    for (const x of own) {
      const prev = loadReview(this.cfg.queueDir, x.id);
      if (!prev || prev.id !== x.id || prev.change !== key || prev.status === "blocked: privacy") continue;
      const list = prev.seats.filter((s) => s.state === "done").flatMap((s) => (s.findings ?? []).map((f) =>
        `${seatName(s)}${f.severity ? ` [${f.severity}]` : ""}: ${oneLine(f.problem, 400)}`));
      if (list.length) return { id: x.id, earlier: list.slice(0, 30) };
    }
    return { id: null, earlier: [] };
  }
  // Cain 0.30.6: at send time, a fix-only round whose private-terms list changed since its earlier findings were
  // prepared has them prepared again from the originals (the previous round's own record, read as at admission)
  // with the list as it is now: every non-account rule over the findings as they were, then the blanking, then the
  // full check. So a term added after admission that overlaps a digit run blanked there still blocks the round.
  // Round 2: terms is the one read of the list this send's checks all use, so the digest stamped is that list's.
  // The originals must be the very ones taken: the same source round and the same text before blanking
  // (earlier_src), or the round is blocked; a round kept without that source (taken before it was kept) and
  // holding earlier findings can't be checked again as it was, so it is blocked too. Fails closed: a rounds file it
  // can't read, or originals that no longer blank to what was kept, block it as well.
  // null: the findings kept may go (the digest is brought up to date).
  private recheckEarlier(r: Review, terms: TermsText): string[] | null {
    const now = termsDigest(terms);
    if (r.earlier_terms === now) return null;
    if (!(r.earlier ?? []).length && !r.earlier_src) { r.earlier_terms = now; return null; }   // nothing to send, nothing to check
    const rounds = this.cfg.roundsFile ? readRounds(this.cfg.roundsFile) : null;
    if (!rounds || !r.change) return [RECHECK_NO_ROUNDS];
    const src = this.earlierFindings(rounds, r.change, r.id);
    if (!r.earlier_src) {
      const e = prepareEarlier(src.earlier, terms);
      return e.ok ? [RECHECK_NO_SOURCE] : e.why;
    }
    const was = earlierSource(src.id, src.earlier);
    if (was.id !== r.earlier_src.id || was.digest !== r.earlier_src.digest) return [RECHECK_CHANGED];
    const e = prepareEarlier(src.earlier, terms);
    if (!e.ok) return e.why;
    if (JSON.stringify(e.earlier) !== JSON.stringify(r.earlier ?? [])) return [RECHECK_CHANGED];
    r.earlier_terms = now;
    return null;
  }
  // Cain 0.30.6, round 2: the one gate every seat send goes through (first sends, retries, stand-ins, sends resumed
  // after a restart or a backoff), run by runSeat just before the call and by advance() before its first pass. The
  // list is read once, here, and that same text goes to every check: the brief, a fix-only round's held reasons, the
  // recheck of its earlier findings, and the check of what is sent. Returns why the round is blocked, or null.
  private sendGate(r: Review): string[] | null {
    const terms = this.terms();
    const g = reviewCheck(r, terms);
    if (!g.ok) return g.why;
    if (r.round_kind === "fixes" && r.earlier_held?.length) return r.earlier_held;
    if (r.round_kind === "fixes" && !r.cut) {
      const why = this.recheckEarlier(r, terms);
      if (why) return why;
    }
    const e = earlierCheck(r.round_kind === "fixes" || r.cut ? r.earlier : undefined, terms, { joined: !!r.cut });
    return e.ok ? null : e.why;
  }
  // A finished round, kept in the rounds file once: answered, or lost (no seat answered: it still counts);
  // a round blocked for privacy sent nothing and doesn't count. The cap's last round owes the owner one
  // decision card for the change when it left a serious finding, or when it was lost (round 2).
  private settleRound(r: Review): void {
    const file = this.cfg.roundsFile;
    if (!file || this.capOff || !r.change || r.rounded || !FINAL.includes(r.status)) return;
    const rounds = readRounds(file);
    if (!rounds) { this.log(`the rounds file can't be read; review ${shownId(r)}'s round is settled next tick`); return; }
    this.heldOwed = [];                                // a line from an earlier try whose write failed is made again
    this.holdRound = r.id;
    const rec = rounds.changes[r.change]?.rounds.find((x) => x.id === r.id);
    const serious = seriousLeft(r);
    if (rec) {
      rec.done = true;
      if (r.status === "blocked: privacy") rec.blocked = true;
      else rec.state = r.status === "done" ? "answered" : "lost";
      if (r.round_kind === "fixes" && rec.state === "answered") rec.serious = serious.length;
    }
    if (rec && !rec.blocked) {
      const b = r.brief;
      const c = rounds.changes[r.change];
      const base = { topic: oneLine(b?.topic ?? c.topic ?? r.change, 120), item: b?.item ?? null, pr: b?.pr ?? c.pr ?? null };
      if (rec.state === "lost") this.owe(rounds, r.change, { ...base, serious: 0, finding: "", lost: true }, `review ${shownId(r)}`);
      else if (r.round_kind === "fixes" && serious.length)
        this.owe(rounds, r.change, { ...base, serious: serious.length, finding: oneLine(serious[0].problem, 160) }, `review ${shownId(r)}`);
    }
    writeRounds(file, rounds);
    r.rounded = true;
    this.relayHeld();
  }
  // The owner's grants (0.18.0), read fresh each time; none count when the file can't be read (fail closed).
  grants(): Grants | null { return this.cfg.grantsFile ? readGrants(this.cfg.grantsFile) : null; }
  capFor(rounds: Rounds, key: string): number { return effectiveCap(this.roundCap, rounds, this.grants(), key); }
  // The hold at the cap (Cain 0.19.1: kept as the change's decision record, which refuses its Ship card;
  // no card goes to him). Before 0.19.1, the decision card, owed once per change group and round, when the group is at its cap (the base cap
  // plus his grants). Since 0.18.0 a granted round that leaves something serious at the raised cap owes
  // a new card, whatever he tapped on the one before (a Hold doesn't stop a granted round); the newest
  // decision is the one that counts, and the earlier one is kept under past.
  private owe(rounds: Rounds, key: string, d: Pick<DecisionRec, "topic" | "item" | "pr" | "serious" | "finding"> & { lost?: boolean }, what: string): void {
    const n = countedRounds(rounds, key).length;
    const prev = decisionOf(rounds, key);
    if (n < this.capFor(rounds, key) || (prev && prev.round >= n)) return;
    const c = rounds.changes[key];
    if (c.decision) (c.past ??= []).push(c.decision);
    c.decision = { id: `${key}#${n}`, key, round: n, ...d, ...(d.lost ? { lost: true } : {}), state: "owed", at: this.now().toISOString() };
    this.log(`${what}: the round cap is reached for ${key} ${d.lost ? "and its last round was lost" : `with ${d.serious} serious finding(s) left`}; held by the owner's review rule`);
    // Cain 0.19.1: no card to him (the owner's review rule, R-013): the change is held, and Cain tells him.
    // Relayed by the caller only after the rounds file holding the hold is written (heldOwed).
    this.heldOwed.push(`The review cap is reached for ${key}: ${d.lost ? "its last round was lost (it never produced a result)" : `its last round left ${d.serious} serious finding${d.serious === 1 ? "" : "s"}`}, so by his review rule it's held: no Ship card for it. Tell him in one line that it's held and why, with its Reviewed line, and ask him nothing about rounds, risk or cuts.`);
    // Cain 0.32.0, two-round: the hold keeps what the round that caused it named, and Cain hears it.
    if (this.cfg.rules === "two-round") this.heldOwed[this.heldOwed.length - 1] += holdNext(rounds, key, this.holdRound);
  }
  private heldOwed: string[] = [];
  private holdRound = "";            // the round being settled or found lost, which a hold owed now is caused by
  private relayHeld(): void { for (const l of this.heldOwed.splice(0)) this.relay(l); }
  // A round counted at intake whose review never reached the queue (the runner stopped between the
  // two writes) is lost, found once at the runner's start: it still counts, Cain hears it named, and
  // at the cap it's held (Cain 0.19.1; before, it owed the decision card).
  private recovered = false;
  recoverLost(): void {
    const file = this.cfg.roundsFile;
    if (this.recovered || !file || this.capOff) return;
    const rounds = readRounds(file);
    if (!rounds) return;                               // tried again next tick
    this.recovered = true;
    this.heldOwed = [];
    const lines: string[] = [];
    for (const [key, c] of Object.entries(rounds.changes)) {
      for (const x of c.rounds) {
        if (x.done || x.blocked || x.state === "lost" || x.state === "answered" || existsReview(this.cfg.queueDir, x.id)) continue;
        x.state = "lost"; x.done = true;
        this.holdRound = x.id;
        const n = countedRounds(rounds, key).findIndex((y) => y.id === x.id && y.key === key) + 1;
        lines.push(`Round ${n} of ${this.capFor(rounds, key)} for ${key} was lost: the review runner stopped before its review was queued, so it never ran. It still counts.`);
        this.owe(rounds, key, { topic: oneLine(c.topic ?? key, 120), item: null, pr: c.pr ?? null, serious: 0, finding: "", lost: true }, `round ${x.id}`);
      }
    }
    if (!lines.length) return;
    writeRounds(file, rounds);
    for (const l of lines) this.relay(`${l} Nothing to tell him.`);
    this.relayHeld();
  }
  async tick(): Promise<void> {
    this.ledgerOr();                                     // put back first when it can be: the guard reads the file itself
    try { this.recoverLost(); this.resumeCuts(); this.ingest(); await this.reviews(); }
    finally {
      if (this.publishOwed) this.publishReviewed();
    }
  }

  private async reviews(): Promise<void> {
    mkdirSync(this.cfg.queueDir, { recursive: true });
    for (const name of readdirSync(this.cfg.queueDir).filter((n) => n.endsWith(".json") && !n.startsWith(".")).sort()) {
      const r = loadReview(this.cfg.queueDir, name.slice(0, -5));
      if (!r) continue;
      // While stopped, an open review waits where it is: nothing is sent, nothing is given
      // up. Asked again for each review, since a seat's call can take minutes.
      if (!FINAL.includes(r.status) && this.isStopped()) continue;
      try {
        // The one its call writes to. "running" with no call out: a restart ended it.
        const before = JSON.stringify(r), trial = this.trials.get(r.id);
        if (trial) r.trial = trial;
        else if (r.trial?.state === "running") this.trialFailed(r.trial, "transient", "interrupted by a restart");
        if (FINAL.includes(r.status)) {
          this.after(r);
          if (JSON.stringify(r) !== before) { r.updated_at = this.now().toISOString(); saveReview(this.cfg.queueDir, r); }
          continue;
        }
        // A tick finishes every call it starts, so "running" here means the add-on
        // restarted mid-call: that try counts, and the seat goes back in line.
        for (const s of r.seats) if (s.state === "running") {
          s.state = "queued";
          s.error = { kind: "transient", detail: "interrupted by a restart", fix: fixFor(s.seat, "transient") };
          s.next_at = new Date(this.now().getTime() + backoffMs(Math.max(1, s.attempts), this.rand)).toISOString();
          (s.tries ??= []).push({ at: s.started_at ?? r.updated_at, why: s.error.detail });
          s.paid_tries = (s.paid_tries ?? 0) + 1;           // it may have been answered and billed
          if (s.attempts > retryLimit("transient")) { s.state = "failed"; delete s.next_at; s.finished_at = this.now().toISOString(); }
        }
        if (r.seats.some((s) => s.state === "failed" && s.error?.detail === "interrupted by a restart")) this.substitute(r);
        await this.advance(r);
      } catch (e) { this.log(`review ${shownId(r)}: ${(e as Error).message}`); }
      // Outside the try: a review that fails at every tick is told too. In its own try (round 1 of its review), so the
      // notice never stops the tick. Round 2: sent first, and marked told only once relay() returned, so a write that
      // fails is tried again next tick (a crash between the send and the save may repeat it once).
      // Not while everything is stopped: that wait is his, on purpose.
      if (!FINAL.includes(r.status) && !r.wait_told && !this.isStopped() && this.now().getTime() - Date.parse(r.created_at) >= WAIT_TELL_MS) {
        try {
          this.relay(waitLine(r, this.cfg.tz, this.heldByCap(r)));
          r.wait_told = this.now().toISOString();
        } catch (e) { this.log(`review ${shownId(r)}: its waiting notice wasn't sent: ${(e as Error).message}`); }
      }
      r.updated_at = this.now().toISOString();
      saveReview(this.cfg.queueDir, r);
    }
  }

  async advance(r: Review): Promise<void> {
    // A queued brief is read back from disk, so it is checked again in full: the
    // allowlist (an old or edited brief with any other field is refused, not
    // sent), the id (safe, and the brief's own), then the terms. No brief at all
    // on an open review is refused too.
    // Cain 0.30.6, round 2: the same gate runSeat runs before each send (sendGate), once here so a round that
    // can't go is blocked before any pass.
    const why = this.sendGate(r);
    if (why) return this.block(r, why);
    // Cain 0.35.37: two outside families can't be had, whoever stands in: it ends now, said out loud, and nothing is sent.
    if (r.consequential && !this.isStopped()) {
      const { by, short } = this.picks(r, this.outFor(r));
      if (short) {
        for (const [s, c] of by) if (c.stop && c.stop !== "cost" && s.state !== "done") this.fail(r, s, "no_model", c.reason, false, 0);
        r.short = true;
        return this.finish(r, "incomplete");
      }
    }
    const asked: Promise<void>[] = [];
    for (let pass = 0; pass < 4; pass++) {
      if (this.isStopped()) break;                       // Stop between passes: the rest waits
      const now = this.now().toISOString();
      const due = r.seats.filter((s) => this.isDue(r, s, now));
      if (due.length === 0) break;
      r.status = "running";
      asked.push(this.runTrial(r, due).catch((e) => this.log(`the trial reviewer: ${(e as Error).message}`)));
      await Promise.all(due.map((s) => this.runSeat(r, s)));
      if (r.status === BLOCKED) return;                  // a send's gate blocked it: nothing more goes, and it isn't settled
      this.substitute(r);
    }
    if (r.trial?.state === "running" && !r.seats.some((s) => s.state === "queued" || s.state === "running")) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([Promise.all(asked), new Promise((ok) => { timer = setTimeout(ok, (this.cfg.trialGraceS ?? TRIAL_GRACE_S) * 1000); })]);
      clearTimeout(timer);
    }
    this.settle(r);
  }

  private isDue(r: Review, s: SeatRun, now: string): boolean {
    if (s.state === "queued") return !s.next_at || s.next_at <= now;
    // Hourly retries: only a consequential review's judges, while it may still wait.
    return ["failed", "substituted", "blocked"].includes(s.state) && !!s.next_at && s.next_at <= now
      && r.consequential && JUDGES.includes(s.seat) && !s.stands_in_for;
  }

  private outFor(r: Review): Outbound {
    const out = outbound(r.brief!, r.round_kind === "fixes" ? { earlier: r.earlier ?? [] } : undefined,
      r.cut ? { earlier: r.earlier ?? [] } : undefined);
    if (this.cfg.rules === "two-round") out.rules = "two-round";
    return out;
  }
  // Round 2 of its review: the seats a cost limit holds now, each with its fix, by the very check runSeat makes before a
  // send (a seat that is down isn't held by a limit). Read for the waiting notice only. When the check can't run (a brief
  // or a time zone it can't read), undefined: the notice goes by each seat's last error instead of not going.
  private heldByCap(r: Review): Map<string, string> | undefined {
    try {
      const held = new Map<string, string>(), out = this.outFor(r), { by } = this.picks(r, out);
      for (const s of r.seats) {
        if (s.state === "done" || this.unavailable(s.seat)) continue;
        const c = this.capCheck(s.seat, out, r.cost_usd, false, roomFor(this.cfg, s), by.get(s));
        if (c) held.set(s.key, fixFor(s.seat, "cap", c.detail));
      }
      return held;
    } catch { return undefined; }
  }

  async runSeat(r: Review, s: SeatRun): Promise<void> {
    if (r.status === BLOCKED) return;
    // Cain 0.30.6, round 2: every send is gated here, at the one point all of them pass, with one read of the list.
    const why = this.sendGate(r);
    if (why) return this.block(r, why);
    const hourly = s.state !== "queued";
    const fn = this.fnFor(s.seat);
    const out = this.outFor(r);                          // throws on a wrong kind: nothing is sent
    const maxOut = roomFor(this.cfg, s);
    const use = this.picks(r, out).by.get(s)!, stop = use.stop && use.stop !== "cost";
    const down = this.unavailable(s.seat) ?? (stop ? { kind: "no_model" as const, detail: use.reason } : this.capCheck(s.seat, out, r.cost_usd, false, maxOut, use))
      ?? (use.stop ? { kind: "cap" as const, detail: use.reason } : null);     // no stopped pick goes past here
    if (down?.kind === "cap" && this.overReview(r, s, out)) {
      s.over_limit = true;
      down.detail = `over the per-review limit of $${this.cfg.reviewLimit}`;     // also when the month's cap is reached
    }
    if (down || !fn) return this.fail(r, s, down?.kind ?? "unconfigured", down?.detail ?? "not set up", hourly, 0);
    // It fits, but not beside the calls that are out: it stays as it is, and the next pass asks again.
    if (this.capCheck(s.seat, out, r.cost_usd, false, maxOut, use, this.aside(s.seat))) return;
    const send = asUse(use);
    s.started_at = this.now().toISOString();
    s.attempts++;
    s.model = use.model; s.effort = use.effort; s.picked = use.reason; s.route = ROUTES[s.seat].route;   // kept on a failure too; an answer names the one that answered
    const prev = s.state;
    s.state = "running";
    saveReview(this.cfg.queueDir, r);
    const ms = seatTimeoutS(this.cfg, s.seat, out, out.consequential || use.listed) * 1000;
    const tried = (why: string) => {
      const at = s.started_at!, took = Math.round((this.now().getTime() - Date.parse(at)) / 1000);
      (s.tries ??= []).push({ at, s: took, why: why.slice(0, 160) });
      return took;
    };
    const ctl = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, rej) => { timer = setTimeout(() => { ctl.abort(); rej(new SeatError("timeout", `no answer within ${ms / 1000} s`)); }, ms); });
    // Set aside only now, with the queue file written: from here the finally below always gives it back.
    this.out.set(s, s.seat === "openai" ? 0 : estimate(s.seat, use.model, out, maxOut, this.day(), use));
    try {
      const a = await Promise.race([fn({ brief: out, role: s.role, signal: ctl.signal, maxOutputTokens: maxOut, day: this.day(), use: send }), deadline]);
      const cost = this.addSpend(s.seat, a.cost_usd, a.findings.length, a.searches ?? 0);
      // Round 2: the round was blocked while this call was out (another send's gate): its spend counts, its answer
      // is not kept, and the seat stays blocked. Cain 0.31.2: kept at once, so the spend and the seat's state are
      // in the stored review whatever its caller does next.
      if (r.status === BLOCKED) { s.cost_usd += cost; r.cost_usd += cost; s.state = "blocked"; saveReview(this.cfg.queueDir, r); return; }
      if (this.cfg.rules === "two-round" && !r.cut) a.findings = a.findings.map(readClass);   // "SERIOUS <class>:"
      // A fix-only round's finding a seat didn't mark counts as serious: it fails safe.
      if (r.round_kind === "fixes" || r.cut) a.findings = a.findings.map((f) => { const m = readMark(f); return m.severity ? m : { ...m, severity: "serious" as const }; });
      Object.assign(s, { state: "done", verdict: a.verdict, findings: a.findings, model: a.model, tokens: a.tokens,
        cost_usd: s.cost_usd + cost, finished_at: this.now().toISOString() });
      delete s.error; delete s.next_at;
      tried("answered");
      r.cost_usd += cost;
      // Kept now: a restart while the other seat runs would pay for it again.
      try { saveReview(this.cfg.queueDir, r); } catch { /* saved again after the pass */ }
      this.markHealth(s.seat, null, true, a.auth_version);
    } catch (e) {
      const err = e instanceof SeatError ? e : new SeatError("transient", String((e as Error)?.message ?? e).slice(0, 200));
      if (err.cost_usd) { const c = this.addSpend(s.seat, err.cost_usd, 0); s.cost_usd += c; r.cost_usd += c; }
      else if (s.seat === "openai") this.addSpend("openai", 0, 0);   // a Codex run counts against the run cap either way
      if (r.status === BLOCKED) { s.state = "blocked"; saveReview(this.cfg.queueDir, r); return; }
      if (err.model) s.model = err.model;
      if (err.cut_off) s.cut_off ??= use.effort ?? "default";
      s.state = prev;
      const took = tried(`${err.kind}: ${err.message}`);
      if (mayCost(err, took)) s.paid_tries = (s.paid_tries ?? 0) + 1;
      this.log(`review ${shownId(r)}: ${LABEL[s.seat]} try ${s.attempts} failed after ${took} s (${err.kind})`);
      // Cain 0.35.37: a picked model that is refused or gone: the next in rank answers the next try, which counts as one.
      let next = false;
      if (use.listed && (err.kind === "refused" || (s.seat === "openai" && /\bmodel\b.*\b(not (supported|found|available)|does not exist)\b/i.test(err.message)))) {
        (s.skip ??= []).push(use.model);
        next = s.attempts <= BACKOFF_S.length && !this.picks(r, out).by.get(s)!.stop;
        if (next) this.switched(r, s.seat, err.kind);
      }
      this.fail(r, s, err.kind, err.message, hourly, s.attempts, err.auth_version, next);
      // Kept now: a restart while another seat's call is out would forget it, and ask in the same way again.
      if (err.cut_off) try { saveReview(this.cfg.queueDir, r); } catch { /* saved again after the pass */ }
    } finally { clearTimeout(timer); this.out.delete(s); }
  }

  private trials =new Map<string, TrialRun>();    // the trial calls out now, by review
  // The trial seat (Cain 0.35.35): one more reader beside a first review of public code, asked once. It is kept in
  // r.trial, apart from the seats, so no verdict, count, wait, stand-in or fix-only round reads it. Whatever happens
  // here is logged and never thrown, and the review waits for it only the grace. It goes only beside a Gemini call
  // that can be made, and is skipped when the round is short of money (hold). It gives way: no seat's check counts it.
  private async runTrial(r: Review, due: SeatRun[]): Promise<void> {
    const fn = this.deps.trial, cap = this.cfg.caps.router ?? 0;
    if (!fn || cap <= 0 || r.trial || r.status === BLOCKED || !wantsTrial(r) || !this.spare(r, "router")) return;
    const out = this.outFor(r), gemini = due.find((d) => d.seat === "gemini"), its = gemini && this.picks(r, out).by.get(gemini);
    if (!its || its.stop || this.unavailable("gemini") || this.capCheck("gemini", out, r.cost_usd, false, undefined, its)) return;
    let timer: ReturnType<typeof setTimeout> | undefined, held = 0, at = { month: this.month(), day: this.day() };
    const use = trialFor(r.id), t = trialRun(use.name), ctl = new AbortController(), s = this.cfg.trialS ?? TRIAL_S;
    const settle = (usd: number, findings: number) => { this.addSpend("router", usd - held, findings, 0, 0, at); t.cost_usd = usd; };
    // The route calls this just before its one paid request, with its worst case. A throw stops it.
    const hold = (most: number) => {
      if (held) throw new SeatError("transient", "only one paid request is made");   // a kind that gives nothing back
      const now = loadReview(this.cfg.queueDir, r.id);   // as it stands by now
      if (!now) throw new SeatError("refused", "the review couldn't be read, so nothing was sent");
      if (ctl.signal.aborted || this.isStopped() || this.sendGate(now)) throw new SeatError("refused", "stopped before anything was sent");
      const own = this.outFor(now), open = now.seats.filter((d) => ["queued", "running"].includes(d.state) && !this.unavailable(d.seat));
      const { by } = this.picks(now, own), worst = (seat: SeatName, use: Rated = pick(seat, own)) => estimate(seat, use.model, own, maxOutFor(this.cfg, seat), this.day(), use);
      // Every seat still out, and one more call of the dearest (a retry, a stand-in).
      const out = open.map((d) => worst(d.seat, by.get(d)));
      const room = this.cfg.reviewLimit - now.cost_usd - out.reduce((n, usd) => n + usd, 0) - Math.max(worst("gemini"), worst("perplexity"), worst("claude"), ...out);
      if (most > room) throw new SeatError("cap", "skipped: the round is short of money");
      at = { month: this.month(), day: this.day() };
      if ((this.ledger()[at.month]?.router?.usd ?? 0) + most > cap) throw new SeatError("cap", `the monthly cap of $${cap} is reached`);
      t.cost_usd = held = this.addSpend("router", most, 0, 0, 1, at);
      // On file before it goes, or it doesn't go: a restart never asks twice.
      try { saveReview(this.cfg.queueDir, Object.assign(now, { trial: t })); } catch {
        this.addSpend("router", -held, 0, 0, -1, at);
        t.cost_usd = held = 0;
        throw new SeatError("refused", "the review couldn't be saved, so nothing was sent");
      }
    };
    try {
      Object.assign(t, { model: use.model, effort: use.effort, started_at: this.now().toISOString() });
      r.trial = t;
      this.trials.set(r.id, t);
      const deadline = new Promise<never>((_, rej) => { timer = setTimeout(() => { ctl.abort(); rej(new SeatError("timeout", `no answer within ${s} s`)); }, s * 1000); });
      const a = await Promise.race([fn({ pr: r.brief!.pr!, head: r.brief!.head!, ask: use, signal: ctl.signal, maxOutputTokens: TRIAL_OUT, day: this.day(), hold }), deadline]);
      settle(a.cost_usd, a.findings.length);
      Object.assign(t, { state: "done", verdict: a.verdict, findings: a.findings.map((f) => readClass(readMark(f))),
        model: a.model, tokens: a.tokens, finished_at: this.now().toISOString() });
    } catch (e) {
      const err = e instanceof SeatError ? e : new SeatError("transient", "the trial seat had an error");
      if (err.model) t.model = err.model;
      this.trialFailed(t, err.kind, err.message);
      // What was set aside goes back only when the call is known to have cost less.
      try { if (held && (err.cost_usd || ["refused", "auth", "credit", "quota"].includes(err.kind))) settle(err.cost_usd, 0); } catch { /* the ledger can't be written */ }
      this.log(`review ${shownId(r)}: the trial reviewer didn't answer (${err.kind})`);
    } finally { clearTimeout(timer); }
    this.keepTrial(r.id, t);
  }
  // Writes the trial, and only it, into the review as it is on file now. Nothing is awaited in between, and the round's
  // own saves carry this same t (r.trial), so neither undoes the other. A write that fails is made by the next tick.
  private keepTrial(id: string, t: TrialRun): void {
    try {
      const r = loadReview(this.cfg.queueDir, id);
      if (r) saveReview(this.cfg.queueDir, Object.assign(r, { trial: t }));
      if (t.state !== "running") this.trials.delete(id);
    } catch (e) { this.log(`a trial's state wasn't written yet: ${(e as Error).message}`); }
  }
  private trialFailed(t: TrialRun, kind: ErrorKind, detail: string): void {
    Object.assign(t, { state: kind === "cap" ? "blocked" : "failed", error: { kind, detail, fix: trialFix(kind) }, finished_at: this.now().toISOString() });
  }

  private fail(r: Review, s: SeatRun, kind: ErrorKind, detail: string, hourly: boolean, attempts: number, version?: string, next = false) {
    const now = this.now();
    s.error = { kind, detail, fix: fixFor(s.seat, kind, detail) };
    if (!hourly && attempts > 0 && (next || attempts <= retryLimit(kind))) {
      s.state = "queued";
      s.next_at = new Date(now.getTime() + backoffMs(attempts, this.rand)).toISOString();
      return;
    }
    if (!hourly) s.state = kind === "cap" ? "blocked" : "failed";
    s.finished_at = now.toISOString();
    delete s.next_at;
    if (r.consequential && JUDGES.includes(s.seat) && !s.stands_in_for && !askedOut(s) && r.wait_until && now.toISOString() < r.wait_until)
      s.next_at = new Date(now.getTime() + this.cfg.hourlyS * 1000).toISOString();
    if (["auth", "credit", "unconfigured"].includes(kind)) this.markHealth(s.seat, s.error, true, version);
  }

  // Cain 0.35.33: a fix-only round whose brief names no seats leaves Gemini out (models.ts); when OpenAI is down, for
  // any reason, Gemini answers as itself, so it still counts as independent, instead of a second Claude. If Gemini is
  // down too, or too low to spare for this work, Claude stands in for it as for any seat.
  private geminiSteps(r: Review): boolean {
    return !r.brief?.seats && pick("gemini", { consequential: r.consequential, round_kind: r.round_kind }).runs === "stand-in"
      && (r.seats.some((s) => s.seat === "gemini") || (!this.unavailable("gemini") && this.spare(r, "gemini")));
  }

  // A stand-in only when a seat is down, once per seat, and only from Claude (but see geminiSteps).
  substitute(r: Review) {
    // A cut check is never Claude's: when OpenAI is down, Gemini answers it instead, once; otherwise it ends without a pass.
    if (r.cut) {
      const down = r.seats.find((s) => s.seat === "openai" && (s.state === "failed" || s.state === "blocked"));
      if (down && !r.seats.some((s) => s.seat === "gemini") && !this.unavailable("gemini")) {
        if (down.state === "failed") down.state = "substituted";
        r.seats.push(seatRun("gemini", "reviewer"));
        this.switched(r, "openai", down.error?.kind ?? "down");
        this.log(`cut check ${shownId(r)}: OpenAI is down (${down.error?.kind}); Gemini answers it instead`);
      }
      return;
    }
    for (const s of [...r.seats]) {
      if (s.seat === "claude" || !(s.state === "failed" || s.state === "blocked")) continue;
      if (r.seats.some((x) => x.stands_in_for === s.seat)) continue;
      if (s.seat === "openai" && this.geminiSteps(r)) {
        if (r.seats.some((x) => x.seat === "gemini")) continue;
        if (s.state === "failed") s.state = "substituted";
        r.seats.push(seatRun("gemini", "reviewer"));
        this.switched(r, "openai", s.error?.kind ?? "down");
        this.log(`review ${shownId(r)}: OpenAI is down (${s.error?.kind}); Gemini answers this fix-only round`);
        continue;
      }
      if (this.unavailable("claude")) continue;
      if (s.state === "failed") s.state = "substituted";
      r.seats.push(seatRun("claude", s.seat === "perplexity" ? "facts-stand-in" : "stand-in", s.seat));
      this.switched(r, s.seat, s.error?.kind ?? "down");
      this.log(`review ${shownId(r)}: ${LABEL[s.seat]} is down (${s.error?.kind}); Claude stands in, marked substituted`);
    }
  }

  settle(r: Review) {
    const now = this.now().toISOString();
    if (r.seats.some((s) => s.state === "queued" || s.state === "running")) {
      r.status = r.seats.some((s) => s.attempts > 0) ? "running" : "queued";
      return;
    }
    if (r.consequential) {
      if (independent(r).length >= 2) return this.finish(r, "done");
      // A judge that won't be asked again can't answer any more, so two never will: it ends now, with the answers it has.
      if (!judgeOut(r) && r.wait_until && now < r.wait_until) {
        r.status = "waiting for seats";
        for (const s of r.seats) if (JUDGES.includes(s.seat) && !s.stands_in_for && s.state !== "done" && !s.next_at)
          s.next_at = new Date(this.now().getTime() + this.cfg.hourlyS * 1000).toISOString();
        return;
      }
      return this.finish(r, "incomplete");
    }
    this.finish(r, r.seats.some((s) => s.state === "done") ? "done" : "incomplete");
  }

  private finish(r: Review, status: "done" | "incomplete") {
    r.status = status;
    r.finished_at = this.now().toISOString();
    for (const s of r.seats) delete s.next_at;
    this.after(r);
    this.log(`review ${shownId(r)}: ${status}`);
  }

  // Record first, then Cain's one line. Each happens once, even across restarts. Its
  // Reviewed line is published before he hears it, so a Ship card naming the review finds it:
  // while publishing fails he hears nothing yet, and the next tick tries both again (a final
  // review is looked at on every tick until it's relayed).
  private after(r: Review) {
    this.settleRound(r);
    this.settleCut(r);
    if (!r.recorded && r.brief && (r.status === "done" || r.status === "incomplete")) {
      // The same gate again before anything reaches the record: a review read
      // back as final may never have passed it, or the list may have grown.
      const g = reviewCheck(r, this.terms());
      if (!g.ok) return this.block(r, g.why);
      const req = recordRequest(r);
      const stamp = this.now().toISOString().replace(/[-:]/g, "").slice(0, 15);
      writeAtomic(join(this.cfg.recordQueue, `${stamp}-${req.id}.json`), JSON.stringify(req));
      r.recorded = true;
      if (r.trial && r.trial.state !== "running") r.trial.filed = true;
      r.record_dir = req.ops[0].path.split("/").slice(0, 2).join("/");
    }
    if (!r.relayed) {
      if (sayLine(r) && !this.publishReviewed(r)) return;
      this.relay(relayLine(r));
      r.relayed = true;
    }
    // A trial that ended later is filed once, in its own file.
    const t = r.trial;
    if (!t || t.filed || t.state === "running" || !reviewCheck(r, this.terms()).ok) return;
    const { req, line } = lateTrial(r);
    writeAtomic(join(this.cfg.recordQueue, `${this.now().toISOString().replace(/[-:]/g, "").slice(0, 15)}-${req.id}.json`), JSON.stringify(req));
    t.filed = true;
    if (line) this.relay(line);
  }

  block(r: Review, why: string[]) {
    // Never sent, never recorded: the brief itself is dropped from the queue too.
    markBlocked(r, why, this.now().toISOString());
    this.log(`review ${shownId(r)}: blocked: privacy (${why.join("; ")})`);
    this.after(r);
  }

  // ---- seat health ----
  markHealth(seat: SeatName, err: { kind: ErrorKind; detail: string; fix: string } | null, quiet: boolean, version?: string) {
    const h = this.health();
    const prev = h[seat];
    const at = this.now().toISOString();
    const entry: NonNullable<Health[SeatName]> = err ? { ok: false, at, kind: err.kind, detail: err.detail, fix: err.fix } : { ok: true, at };
    if (version) entry.auth_version = version;
    // The last credential-gone failure stays in its own field: the seat being off for it (an
    // unconfigured entry) or a later failure of another kind doesn't overwrite it. A success
    // clears it, unless that run started on another auth.json than the failure.
    // Any other auth failure adds to a streak on that auth.json (round 2), which a success on it ends.
    // An openai auth failure from before 0.19.6 (no version) is carried into those fields as it was,
    // so the seat being off doesn't overwrite it; whether it counts is read against the file's time.
    let cred = prev?.credential, att = prev?.attention;
    if (seat === "openai" && prev && !prev.ok && prev.kind === "auth" && !prev.auth_version) {
      if (codexCredentialGone(prev.detail)) cred ??= { at: prev.at, kind: "auth", detail: prev.detail };
      else att ??= { at: prev.at, detail: prev.detail, count: 1 };
    }
    const clears = (f: { at?: string; auth_version?: string }) => !version || failureOnFile(f, version);
    if (err && err.kind === "auth" && version) {
      if (codexCredentialGone(err.detail)) cred = { at, kind: "auth", detail: err.detail, auth_version: version };
      else att = { at, detail: err.detail, auth_version: version, count: att && failureOnFile(att, version) ? att.count + 1 : 1 };
    } else if (!err) {
      if (cred && clears(cred)) cred = undefined;
      if (att && clears(att)) att = undefined;
    }
    if (cred) entry.credential = cred;
    if (att) entry.attention = att;
    h[seat] = entry;
    writeAtomic(this.cfg.healthFile, JSON.stringify(h, null, 1));
    if (quiet) return;
    // Reported once per failure, with the fix; again only if the reason changes.
    if (err && (!prev || prev.ok || prev.kind !== err.kind))
      this.relay(`Review seat ${LABEL[seat]} failed its nightly check (${err.kind}): ${err.fix}.`);
    else if (!err && prev && !prev.ok) this.relay(`Review seat ${LABEL[seat]} passed its nightly check again.`);
  }

  async selftest(): Promise<Health> {
    // Not done, so it's tried again within the hour, and runs once he turns it back on.
    for (const seat of SEATS) {
      if (this.isStopped()) throw new Error("everything is stopped, so no seat is called");
      this.ledger();                                     // unread: throws, and it is tried again within the hour
      const down = this.unavailable(seat) ?? this.capCheck(seat, SELFTEST, 0, true);
      if (down) { this.markHealth(seat, { ...down, fix: fixFor(seat, down.kind, down.detail) }, false); continue; }
      const ctl = new AbortController();
      const ms = Math.min(this.cfg.timeoutS[seat], 300) * 1000;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const a = await Promise.race([
          this.fnFor(seat)!({ brief: outbound(SELFTEST), role: "reviewer", signal: ctl.signal, maxOutputTokens: 2_048, day: this.day(), selftest: true }),
          new Promise<never>((_, rej) => { timer = setTimeout(() => { ctl.abort(); rej(new SeatError("timeout", "no answer in time")); }, ms); }),
        ]);
        this.addSpend(seat, a.cost_usd, 0);
        this.markHealth(seat, null, false, a.auth_version);
      } catch (e) {
        const err = e instanceof SeatError ? e : new SeatError("transient", String(e).slice(0, 200));
        this.addSpend(seat, err.cost_usd, 0);
        this.markHealth(seat, { kind: err.kind, detail: err.message, fix: fixFor(seat, err.kind, err.message) }, false, err.auth_version);
      } finally { clearTimeout(timer); }
    }
    return this.health();
  }
}

export function existsReview(dir: string, id: string): boolean { return existsSync(reviewFile(dir, id)); }
