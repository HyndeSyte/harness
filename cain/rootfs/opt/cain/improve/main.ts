// The daily problem-finder (Cain 0.20.0): the first piece of the harness improving itself, so Dane no
// longer has to push on what is stuck or wasteful. Run by the review service (review/main.ts), as root,
// outside Cain's own Claude Code session, once a day after REVIEW_IMPROVE_AT (03:30 in his zone):
//   1. read the signals (signals.ts): his messages, the open list, the record's history, GitHub, the
//      review rounds, spend;
//   2. classify his messages and spot escaped defects (one Haiku call), rank up to 3 causes (one Opus
//      call), both on the Claude seat's key, after the privacy check, within $0.50 a day;
//   3. write state/scoreboard.md through the record keeper, and file the top cause not yet filed as an
//      open item for Cain to build (at most one a day), or, when its fix would loosen a limit, ask Cain
//      to put it to Dane as one question;
//   4. tell Cain in one line made from a template (ids, counts, the cause's key; never model text).
// The day it last ran is kept in /data/improve/last-run.json, so a restart doesn't run it twice. While
// Dane's Stop holds it does nothing. Every failure is soft: it is logged, and Cain hears at most one
// line about it a day.
import { closeSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, writeFileSync, constants } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { itemKnown, openRows } from "../record/core.ts";
import { readRounds, type Rounds } from "../review/rounds.ts";
import * as planUsage from "../plan-usage.ts";
import { CLASSIFY_MAX_TOKENS, CLASSIFY_SCHEMA, CLASSIFY_SYSTEM, RANK_MAX_TOKENS, RANK_SCHEMA, RANK_SYSTEM, callOnce, classifyPrompt, costOf, estimateUsd,
  validateClassify, validateRank, type Cause, type ClassifyIn, type ClaudeCall, type Classified } from "./rank.ts";
import { GitHub, emptyCache, pruneCache, readGitHub, type GhCache, type GhData } from "./github.ts";
import { DAY, HOUR, askToLanded, daysBefore, failedChecks, inWindow, mergedIn, nextItemId, parseIntake, parseLog, parsePending, passes, redact, redoBuilds,
  reviewRounds, spendIn, stuckItems, weekOf, windowPulls, ymd, type Commit, type PendingRow, type QueueReview } from "./signals.ts";
import { line, plain, renderBoard, rollWeeks, type Filing, type WeekRow } from "./scoreboard.ts";

export type ImproveConfig = {
  dir: string;                 // the finder's own files (/data/improve), root's
  recordDir: string;           // the record keeper's copy, read only (/data/record)
  recordQueue: string;         // where requests from "cain" go (/data/record-queue)
  recordOutcomes: string;      // where the keeper says how each ended (/data/record-outcomes)
  roundsFile?: string; queueDir: string; spendDaysFile: string; termsFile: string;
  planFile: string;            // Cain's week's plan reading, when his status line writes one (/data/cain/plan-usage.json)
  tz: string; days: number; at: string;
  models: { classify: string; rank: string };
  dailyUsd: number;            // both calls together, estimated before sending
  roundCap: number; ghBudget: number;
};
export const IMPROVE_DEFAULTS = { days: 7, at: "0330", dailyUsd: 0.5, ghBudget: 25, models: { classify: "claude-haiku-5-5", rank: "claude-opus-5-5" } };

export type ImproveDeps = {
  now?: () => Date; log?: (m: string) => void;
  relay: (text: string) => void;
  stopped: () => boolean;                       // Dane's Stop (../stop.ts); an unreadable state counts as stopped
  claude?: ClaudeCall;                          // the Claude seat's key; none: no model calls
  claudeSpent: () => number;                    // the Claude seat's spend this month (the runner's ledger)
  claudeCap: number;                            // its monthly cap
  addSpend: (usd: number) => void;              // into the runner's ledger, so its caps see it
  fetch?: (url: string, init: RequestInit) => Promise<Response>;   // GitHub
  git?: (dir: string) => string;                // `git log` of the record, for tests
  callTimeoutMs?: number;
};

// ---- small file helpers (root's files in /data/improve: 0600, written whole) ----
function readJson<T>(path: string, fallback: T): T { try { return JSON.parse(readFileSync(path, "utf8")); } catch { return fallback; } }
function writeWhole(path: string, text: string, mode = 0o600) {
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, text, { mode });
  renameSync(tmp, path);
}
const readText = (p: string) => { try { return readFileSync(p, "utf8"); } catch { return null; } };
// git's blob sha of a file as it is on disk ("new" when absent): the base a put needs.
export function blobShaOf(path: string): string {
  let buf: Buffer;
  try { buf = readFileSync(path); } catch { return "new"; }
  return createHash("sha1").update(`blob ${buf.length}\0`).update(buf).digest("hex");
}
export function gitLog(dir: string): string {
  const p = Bun.spawnSync(["git", "-C", dir, "log", "--since=60 days ago", "--format=%ct%x09%s"], { stdout: "pipe", stderr: "ignore" });
  return p.exitCode === 0 ? p.stdout.toString() : "";
}
// The week's plan share, when Cain's status line has written one. Read as root, so defensively: a
// regular file (no symlink), at most 4 KB. The reader in ../plan-usage.ts is used when it has one
// (planFraction); otherwise the figure is taken only when it is fresh (2 hours) and its week hasn't reset.
export function readPlanShare(path: string, now: Date): number | null {
  let fd: number | null = null;
  try {
    const l = lstatSync(path);
    if (!l.isFile() || l.size > 4096) return null;
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > 4096) return null;
    const buf = Buffer.alloc(4097);
    const text = buf.subarray(0, readSync(fd, buf, 0, 4097, 0)).toString("utf8");
    const pf = (planUsage as any).planFraction;
    if (typeof pf === "function") { const r = pf(text, now, st.mtimeMs); return typeof r?.fraction === "number" ? r.fraction : null; }
    const j = JSON.parse(text);
    const at = Date.parse(String(j?.at ?? "")), pctUsed = Number(j?.used_percentage), resets = Number(j?.resets_at) * 1000;
    if (!Number.isFinite(at) || !Number.isFinite(pctUsed) || pctUsed < 0 || pctUsed > 100 || !(resets > now.getTime()) || now.getTime() - at > 2 * HOUR) return null;
    return pctUsed / 100;
  } catch { return null; } finally { if (fd !== null) try { closeSync(fd); } catch { /* closed */ } }
}
// The review queue's records, for each round's head (bounded: the newest 400 files).
export function readQueue(dir: string): QueueReview[] {
  let names: string[];
  try { names = readdirSync(dir).filter((n) => n.endsWith(".json") && !n.startsWith(".")).sort().slice(-400); } catch { return []; }
  const out: QueueReview[] = [];
  for (const n of names) {
    const j = readJson<any>(join(dir, n), null);
    if (j && typeof j.id === "string") out.push({ id: j.id, created_at: String(j.created_at ?? ""), status: String(j.status ?? ""), change: j.change, head: j.brief?.head ?? null });
  }
  return out;
}

// ---- the inputs, read; the signals, computed ----
export type Inputs = {
  now: Date; today: string; days: number;
  pendingText: string | null; intakeText: string | null; log: Commit[];
  rounds: Rounds | null; queue: QueueReview[]; dayLedger: any; planShare: number | null; roundCap: number;
  gh: GhData;
};
export async function readInputs(cfg: ImproveConfig, o: { now: Date; gh: GitHub; git?: (dir: string) => string }): Promise<Inputs> {
  const today = ymd(o.now, cfg.tz);
  const since = daysBefore(today, cfg.days);
  const from = new Date(o.now.getTime() - cfg.days * DAY);
  const gh = await readGitHub(o.gh, {
    sinceDay: since,
    windowPulls: (all) => windowPulls(all, o.now, cfg.days),
    mergedPulls: (all) => mergedIn(windowPulls(all, o.now, cfg.days), from.toISOString()),
  });
  return {
    now: o.now, today, days: cfg.days,
    pendingText: readText(join(cfg.recordDir, "state/PENDING.md")), intakeText: readText(join(cfg.recordDir, "state/intake.md")),
    log: parseLog((o.git ?? gitLog)(cfg.recordDir)),
    rounds: cfg.roundsFile ? readRounds(cfg.roundsFile) : null, queue: readQueue(cfg.queueDir),
    dayLedger: readJson(cfg.spendDaysFile, {}), planShare: readPlanShare(cfg.planFile, o.now), roundCap: cfg.roundCap, gh,
  };
}

export type Signals = {
  messages: string[]; pending: PendingRow[]; lines: string[]; read: string[]; week: WeekRow;
  recent: ClassifyIn["recent"]; earlier: ClassifyIn["earlier"];
};
const s = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
export function computeSignals(i: Inputs): Signals {
  const from = new Date(i.now.getTime() - i.days * DAY).toISOString();
  const msgs = inWindow(parseIntake(i.intakeText, i.today), i.today, i.days);
  const pending = parsePending(i.pendingText);
  const st = stuckItems(pending, i.log, i.now, i.today, i.days);
  const pulls = i.gh.pulls ?? [];
  const win = windowPulls(pulls, i.now, i.days);
  const merged = mergedIn(win, from);
  const fc = failedChecks(win, i.gh.runs ?? [], i.gh.checks);
  const redo = redoBuilds(merged, i.gh.commits);
  const landed = askToLanded(merged);
  const rr = reviewRounds(i.rounds, i.queue, pulls, i.roundCap, i.now, i.days);
  const spend = spendIn(i.dayLedger, i.today, i.days);
  const lines: string[] = [];
  lines.push(`His messages in the window (state/intake.md): ${msgs.length}.`);
  if (st.stale) lines.push(`Open items for Cain or a Build untouched for the whole window (backlog, counted apart): ${st.stale}.`);
  lines.push(`Open items for Cain or a Build that moved in the window but not for over a day: ${st.stuck.length}${st.stuck.length ? `: ${st.stuck.slice(0, 12).map((x) => `${x.id} (${x.who}, ${x.idleHours < 0 ? "never" : `${x.idleHours} h`})`).join(", ")}` : ""}.`);
  if (st.manyRuns.length) lines.push(`Open items with 3 or more Build runs (commit subjects "Build running"): ${st.manyRuns.slice(0, 10).map((x) => `${x.id} (${x.runs} runs: ${line(x.item, 60)})`).join(", ")}.`);
  if (st.reopened.length) lines.push(`Items reopened in the window: ${st.reopened.join(", ")}.`);
  if (i.gh.pulls) {
    lines.push(`Pull requests in the window (HyndeSyte/harness, bots left out): ${win.length}, ${merged.length} merged.`);
    for (const c of fc.checks.slice(0, 8)) lines.push(`Check ${c.name} failed on ${s(c.prs.length, "pull request")} (${s(c.heads, "head")}): ${c.prs.slice(0, 12).map((p) => `#${p}`).join(", ")}${c.prs.length >= 2 ? " (a repeat)" : ""}.`);
    if (redo.read) lines.push(`Commits after opening, per merged pull request: mean ${redo.mean!.toFixed(1)}; ${redo.per.slice(0, 8).map((r) => `#${r.pr} ${r.after}${r.merges ? ` (${r.merges} taking main again)` : ""}`).join(", ")}.`);
    if (landed !== null) lines.push(`Median hours from opened to landed in main, merged pull requests: ${landed.toFixed(1)} (landed, not installed).`);
  } else lines.push("GitHub wasn't read today, so the check, rework and landing figures are not read.");
  lines.push(`Review rounds in the window (the runner's rounds file): ${rr.rounds} over ${s(rr.changes, "change")}${rr.atCap.length ? `; at the cap: ${rr.atCap.join(", ")}` : ""}${rr.held.length ? `; held there: ${rr.held.join(", ")}` : ""}${rr.movedAfterCap.length ? `; head moved after the last round: ${rr.movedAfterCap.join(", ")}` : ""}.`);
  lines.push(`Review spend in the window (review-spend-days.json): $${spend.toFixed(2)}${merged.length ? `, $${(spend / merged.length).toFixed(2)} per merged pull request` : ""}${i.planShare !== null ? `; plan week used ${Math.round(i.planShare * 100)}%` : ""}.`);
  const read = [
    i.gh.pulls ? `GitHub: ${s(i.gh.calls, "read")}${i.gh.stopped ? ` (stopped: ${i.gh.stopped})` : ""}; check runs read for ${i.gh.heads.read} of ${s(i.gh.heads.failing, "failing head")}; commits read for ${i.gh.merged.read} of ${s(i.gh.merged.total, "merged pull request")}. What wasn't read is read on the next days.` : `GitHub: not read (${i.gh.stopped ?? "no answer"}).`,
    `The record: state/PENDING.md (${pending.length} open), state/intake.md, ${s(i.log.length, "commit")} of history.`,
    `The review service: ${i.rounds ? "rounds file read" : "no rounds file"}, ${s(i.queue.length, "queue record")}, the day ledger${i.planShare === null ? "; no fresh plan reading" : ""}.`,
  ];
  const brief = (p: { number: number; merged_at: string | null; title: string; body: string }) =>
    ({ pr: p.number, merged: p.merged_at!, text: `${line(p.title, 160)}. ${line(p.body.replace(/\s+/g, " "), 400)}` });
  const earlierFrom = new Date(Date.parse(from) - 14 * DAY).toISOString();
  return {
    messages: msgs.map((m) => m.words), pending, lines, read,
    recent: merged.map(brief), earlier: mergedIn(pulls.filter((p) => !p.bot), earlierFrom, from).map(brief),
    week: {
      week: weekOf(i.today), day: i.today, messages: msgs.length, pushes: null,
      stuck: st.stuck.length, manyRuns: st.manyRuns.length,
      repeatChecks: fc.repeats.length, failedPrs: new Set(fc.checks.flatMap((c) => c.prs)).size,
      merged: merged.length, redoMean: redo.mean, mergesAfterOpen: redo.per.reduce((a, r) => a + r.merges, 0),
      landedHours: landed, roundsPerChange: rr.perChange, held: rr.held.length, movedAfterCap: rr.movedAfterCap.length,
      spendUsd: spend, planShare: i.planShare, escaped: null, cameBack: 0,
    },
  };
}

// ---- filing: which cause, if any, becomes today's item ----
export type FiledEntry = { state: "filed" | "asked"; item?: string; filed: string; request?: string };
export type Filed = Record<string, FiledEntry>;
// What became of a filed item: still open, closed (in Done), not applied (the keeper refused the
// request: it never existed), or not known yet (the keeper hasn't said, or its copy is behind).
export type ItemState = "open" | "closed" | "gone" | "pending";
export function itemState(e: FiledEntry, pendingText: string | null, outcome: (id: string) => string | null): ItemState {
  if (!e.item) return "gone";
  if (openRows(pendingText).has(e.item)) return "open";
  if (itemKnown(pendingText, e.item)) return "closed";
  const o = e.request ? outcome(e.request) : null;
  return o === "conflict" || o === "rejected" || o === "refused" ? "gone" : "pending";
}
export type Decision = { filing: Filing; filed: Filed; cameBack: boolean; filedKeys: Record<string, string> };
export function decide(causes: Cause[], filed: Filed, o: { today: string; pendingText: string | null; outcome: (id: string) => string | null; nextId: string; requestId: string }): Decision {
  const next: Filed = { ...filed };
  const filedKeys: Record<string, string> = {};
  for (const [k, e] of Object.entries(next)) {
    if (e.state !== "filed") continue;
    const st = itemState(e, o.pendingText, o.outcome);
    if (st === "gone") delete next[k];
    else if (st === "open" || st === "pending") filedKeys[k] = e.item!;
  }
  for (const c of causes) {
    const e = next[c.key];
    if (e?.state === "filed" && filedKeys[c.key]) continue;                       // filed and still open: not again
    if (e?.state === "asked" && Date.parse(`${o.today}T12:00:00Z`) - Date.parse(`${e.filed}T12:00:00Z`) < 14 * DAY) continue;   // asked lately
    const cameBack = e?.state === "filed";                                        // its item was closed, and it's back
    if (c.loosens) {
      next[c.key] = { state: "asked", filed: o.today };
      return { filing: { kind: "asked", key: c.key }, filed: next, cameBack: false, filedKeys };
    }
    next[c.key] = { state: "filed", item: o.nextId, filed: o.today, request: o.requestId };
    filedKeys[c.key] = o.nextId;
    return { filing: { kind: "filed", item: o.nextId, key: c.key, cameBack }, filed: next, cameBack, filedKeys };
  }
  return { filing: { kind: "none", why: causes.length ? "every cause is filed already or waits on his OK" : "no cause found" }, filed: next, cameBack: false, filedKeys };
}

// ---- the relay lines Cain hears: templates of ids, counts and the cause's key only ----
export const RELAY = {
  filed: (item: string, key: string, cameBack: boolean) =>
    `The daily problem-finder filed item ${item} for cause ${key}${cameBack ? " (it came back after its item was closed)" : ""}. Write the Build job from state/scoreboard.md (cause ${key}) and start it under the usual rules. Nothing to tell him unless it needs his go.`,
  asked: (key: string) =>
    `The daily problem-finder's top cause today is ${key}, and its smallest fix would loosen a limit or needs his OK, so nothing was filed. Read it in state/scoreboard.md (cause ${key}) and put it to Dane as one question, with your recommendation.`,
  failed: (why: keyof typeof FAIL) => `The daily problem-finder didn't finish today: ${FAIL[why]} Nothing was filed; it runs again tomorrow. Nothing to tell him.`,
};
export const FAIL = {
  privacy: "the private-terms list is missing or can't be used, so no text could leave the Pi.",
  cost: "today's two model calls were estimated over the $0.50 daily bound (or the Claude seat's monthly cap), so neither was sent.",
  nokey: "the Claude seat has no key in the App's options, so the causes couldn't be ranked.",
  shape: "the ranking answer wasn't in the agreed shape (or didn't come), so no cause was taken from it.",
  error: "it hit an error; the review service's log says where.",
};
export type FailWhy = keyof typeof FAIL;

// ---- the run ----
export type RunResult = { ran: boolean; why?: string; filing?: Filing; fail?: FailWhy; board?: string; requests?: any[]; relays?: string[]; signals?: Signals; causes?: Cause[] | null };
export class Improver {
  private now: () => Date; private log: (m: string) => void;
  private lastTry = 0;
  constructor(public cfg: ImproveConfig, public deps: ImproveDeps) {
    this.now = deps.now ?? (() => new Date());
    this.log = deps.log ?? ((m) => console.log(`[improve] ${m}`));
  }
  private path(name: string) { return join(this.cfg.dir, name); }
  private isStopped(): boolean { try { return this.deps.stopped(); } catch { return true; } }
  // Called on every tick of the review service: runs once a day, after its time.
  async maybeRun(): Promise<RunResult> {
    const now = this.now();
    const hm = now.toLocaleTimeString("en-GB", { timeZone: this.cfg.tz, hour: "2-digit", minute: "2-digit" }).replace(":", "");
    const day = ymd(now, this.cfg.tz);
    if (hm < this.cfg.at) return { ran: false, why: "not yet its time" };
    if (this.isStopped()) return { ran: false, why: "stopped" };          // the day isn't spent: it runs once he turns things back on
    const last = readJson<{ day?: string }>(this.path("last-run.json"), {});
    if (last.day === day) return { ran: false, why: "ran today" };
    if (now.getTime() - this.lastTry < HOUR) return { ran: false, why: "tried within the hour" };
    this.lastTry = now.getTime();
    mkdirSync(this.cfg.dir, { recursive: true, mode: 0o700 });
    // Kept before anything is read or sent, so a restart mid-run doesn't send twice in a day.
    writeWhole(this.path("last-run.json"), JSON.stringify({ day, at: now.toISOString() }));
    try { return await this.run(day); }
    catch (e) {
      this.log(`the daily run didn't finish: ${String((e as Error)?.message ?? e).slice(0, 160)}`);
      this.failOnce(day, "error");
      return { ran: true, fail: "error" };
    }
  }
  // At most one line a day about a failure.
  private failOnce(day: string, why: FailWhy) {
    const f = this.path("last-failure.json");
    if (readJson<{ day?: string }>(f, {}).day === day) return;
    try { writeWhole(f, JSON.stringify({ day, why })); } catch { /* still relayed */ }
    this.deps.relay(RELAY.failed(why));
  }

  // dry (the laptop's dry run, cli.ts): everything is computed and returned, nothing is written or relayed.
  async run(day: string, dry = false): Promise<RunResult> {
    const cfg = this.cfg, now = this.now();
    const relays: string[] = [];
    const say = (t: string) => { relays.push(t); if (!dry) this.deps.relay(t); };
    const cachePath = this.path("github-cache.json");
    const cache = readJson<GhCache>(cachePath, emptyCache());
    const gh = new GitHub({ fetch: this.deps.fetch, budget: cfg.ghBudget, cache, log: this.log });
    const inputs = await readInputs(cfg, { now, gh, git: this.deps.git });
    if (!dry) try { writeWhole(cachePath, JSON.stringify(pruneCache(gh.cache))); } catch (e) { this.log(`couldn't keep the GitHub cache: ${(e as Error).message.slice(0, 80)}`); }
    const sig = computeSignals(inputs);
    const terms = readText(cfg.termsFile);
    let fail: FailWhy | null = null;
    let classified: Classified | null = null;
    let causes: Cause[] | null = null;
    let rankWhy = "";

    // The privacy check first: what may leave, with every private match replaced.
    const msgs = redact(sig.messages.map((m) => line(m, 600)), terms);
    const prs = redact([...sig.recent, ...sig.earlier].map((p) => p.text), terms);
    const lines = redact(sig.lines, terms);
    if (!msgs.ok || !prs.ok || !lines.ok) { fail = "privacy"; rankWhy = "the private-terms list is missing or can't be used"; }
    else if (!this.deps.claude) { fail = "nokey"; rankWhy = "the Claude seat has no key"; }
    if (!fail && msgs.ok && prs.ok && lines.ok) {
      const nr = sig.recent.length;
      const cin: ClassifyIn = { messages: msgs.texts, recent: sig.recent.map((p, k) => ({ ...p, text: prs.texts[k] })), earlier: sig.earlier.map((p, k) => ({ ...p, text: prs.texts[nr + k] })) };
      const cUser = classifyPrompt(cin);
      // The rank prompt is built once the classification is in; its estimate uses the longest it can be.
      const rUserMax = this.rankPrompt(lines.texts, cin.messages.map((m) => m.slice(0, 240)), [], sig);
      const est = estimateUsd(cfg.models.classify, day, CLASSIFY_SYSTEM, cUser, CLASSIFY_MAX_TOKENS) + estimateUsd(cfg.models.rank, day, RANK_SYSTEM, rUserMax, RANK_MAX_TOKENS);
      if (est > cfg.dailyUsd || this.deps.claudeSpent() + est > this.deps.claudeCap) { fail = "cost"; rankWhy = `the estimate ($${est.toFixed(2)}) is over the daily bound or the monthly cap`; }
      else if (!passes(CLASSIFY_SYSTEM + "\n" + cUser, terms) || !passes(RANK_SYSTEM + "\n" + rUserMax, terms)) { fail = "privacy"; rankWhy = "the whole prompt didn't pass the privacy check"; }
      else {
        if (this.isStopped()) return { ran: true, why: "stopped mid-run" };
        classified = await this.call("classify", cfg.models.classify, CLASSIFY_SYSTEM, cUser, CLASSIFY_SCHEMA, CLASSIFY_MAX_TOKENS, "low", day,
          (t) => { const v = validateClassify(t, cin); return v.ok ? v.value : null; });
        if (classified) {
          sig.week.pushes = classified.push.filter(Boolean).length;
          sig.week.escaped = classified.escaped.length;
          if (classified.escaped.length) sig.lines.push(`Escaped defects (judged from titles and descriptions): ${classified.escaped.map((e) => `#${e.pr} fixes #${e.fixes}`).join(", ")}.`);
        }
        const pushes = classified ? cin.messages.filter((_, k) => classified!.push[k]).map((m) => m.slice(0, 240)) : [];
        const rUser = this.rankPrompt(lines.texts, pushes, classified?.escaped ?? [], sig, !classified);
        if (this.isStopped()) return { ran: true, why: "stopped mid-run" };
        if (!passes(RANK_SYSTEM + "\n" + rUser, terms)) { fail = "privacy"; rankWhy = "the whole prompt didn't pass the privacy check"; }
        else {
          causes = await this.call("rank", cfg.models.rank, RANK_SYSTEM, rUser, RANK_SCHEMA, RANK_MAX_TOKENS, "medium", day,
            (t) => { const v = validateRank(t); if (!v.ok) this.log(`the ranking answer was out of shape: ${v.why}`); return v.ok ? v.causes : null; });
          if (!causes) { fail = "shape"; rankWhy = "the ranking answer wasn't in the agreed shape"; }
        }
      }
    }
    if (this.isStopped()) return { ran: true, why: "stopped mid-run" };

    // Filing (only on a ranking that passed), then the scoreboard, then Cain's line.
    const filedPath = this.path("filed.json");
    const filed = readJson<Filed>(filedPath, {});
    const outcome = (id: string) => readJson<{ state?: string } | null>(join(cfg.recordOutcomes, `${id.replace(/[^A-Za-z0-9._:-]/g, "_")}.json`), null)?.state ?? null;
    const fileId = `cain-improve-${day}-file`;
    const nextId = nextItemId(inputs.pendingText, inputs.log, Object.values(filed).map((e) => e.item ?? ""));
    const d = causes ? decide(causes, filed, { today: day, pendingText: inputs.pendingText, outcome, nextId, requestId: fileId })
      : { filing: { kind: "none", why: rankWhy } as Filing, filed, cameBack: false, filedKeys: Object.fromEntries(Object.entries(filed).filter(([, e]) => e.item).map(([k, e]) => [k, e.item!])) };
    if (d.cameBack) sig.week.cameBack = 1;
    const weeksPath = this.path("weeks.json");
    const weeks = rollWeeks(readJson<WeekRow[]>(weeksPath, []), sig.week);
    const board = renderBoard({ day, days: cfg.days, weeks, signalLines: sig.lines, causes, rankWhy, filing: d.filing, filedKeys: d.filedKeys, read: sig.read });
    const requests: any[] = [];
    if (d.filing.kind === "filed") {
      const c = causes!.find((x) => x.key === (d.filing as any).key)!;
      requests.push({ id: fileId, from: "cain", kind: "change", summary: `${d.filing.item}: the daily problem-finder filed cause ${c.key}`.slice(0, 190),
        ops: [{ op: "row-add", item: d.filing.item, cells: {
          Item: line(`Fix the cause: ${plain(c.title)}${d.cameBack ? " (came back)" : ""}`, 200),
          Who: "Build",
          "Next step": `Cain: write the Build job from state/scoreboard.md (cause ${c.key}) and start it under the usual rules`,
          "Waits for": "the Build",
          "Done when": "the cause's signal is gone from the scoreboard for a week",
        } }] });
    }
    requests.push({ id: `cain-improve-${day}-board`, from: "cain", kind: "change", summary: `Scoreboard: the daily problem-finder's figures for ${day}`,
      ops: [{ op: "put", path: "state/scoreboard.md", content: board, base: blobShaOf(join(cfg.recordDir, "state/scoreboard.md")) }] });
    if (!dry) {
      mkdirSync(cfg.recordQueue, { recursive: true });
      const stamp = now.toISOString().replace(/[-:]/g, "").slice(0, 15);
      for (const r of requests) writeWhole(join(cfg.recordQueue, `${stamp}-${r.id}.json`), JSON.stringify(r), 0o640);
      writeWhole(filedPath, JSON.stringify(d.filed, null, 1));
      writeWhole(weeksPath, JSON.stringify(weeks, null, 1));
    }

    if (d.filing.kind === "filed") say(RELAY.filed(d.filing.item, d.filing.key, d.filing.cameBack));
    else if (d.filing.kind === "asked") say(RELAY.asked(d.filing.key));
    if (fail) { if (dry) relays.push(RELAY.failed(fail)); else this.failOnce(day, fail); }
    this.log(`daily run done: ${d.filing.kind}${fail ? ` (${fail})` : ""}; GitHub ${inputs.gh.calls} reads`);
    return { ran: true, filing: d.filing, fail: fail ?? undefined, board, requests, relays, signals: sig, causes };
  }

  // The rank call's user text: the signal lines, his pushes (after the privacy check) and the escaped pairs.
  rankPrompt(lines: string[], pushes: string[], escaped: { pr: number; fixes: number }[], sig: Signals, unjudged = false): string {
    return [
      `Window: the last ${this.cfg.days} days.`, "", "Signals:", ...lines.map((l) => `- ${l}`), "",
      unjudged ? "His messages couldn't be judged today." : `His pushes (${pushes.length} of ${sig.messages.length} messages), his words:`,
      ...pushes.map((p) => `- ${p}`), "",
      `Escaped defects: ${escaped.length ? escaped.map((e) => `#${e.pr} fixes #${e.fixes}`).join(", ") : "none judged"}.`, "",
      // Rounded, so no long run of digits reads as an account number to the privacy check.
      "The weekly figures so far:", JSON.stringify(sig.week, (_, v) => (typeof v === "number" ? Number(v.toFixed(2)) : v)),
    ].join("\n");
  }

  // One call: spend recorded either way (the runner's ledger), the answer checked, null on any failure.
  private async call<T>(what: string, model: string, system: string, user: string, schema: object, maxTokens: number, effort: "low" | "medium", day: string, check: (text: string) => T | null): Promise<T | null> {
    try {
      const o = await callOnce(this.deps.claude!, { model, system, user, schema, maxTokens, effort }, this.deps.callTimeoutMs ?? 300_000);
      this.deps.addSpend(costOf(model, day, o));
      return check(o.text);
    } catch (e: any) {
      if (e?.out) this.deps.addSpend(costOf(model, day, e.out));
      this.log(`the ${what} call failed: ${String(e?.message ?? e).slice(0, 120)}`);
      return null;
    }
  }
}
