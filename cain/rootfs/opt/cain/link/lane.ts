// The lane (RELEASING.md "The lane"): changes land one at a time, each through one transaction this file owns. It is
// OFF (LANE_ON) but where landing.ts, the one place that makes one, says so. It never installs anything.
//
// waiting -> building -> pushing -> checks -> landing -> landed -> complete, or handed back from any before landed:
//    building   the candidate C is made in the link's own copy: the reviewed head R, main N merged in if R is behind, the stamp
//    pushing    C goes to the pull request's own branch, only from exactly R
//    checks     CI runs on C
//    landing    everything is read again (merge.ts land), then main goes to C, only from exactly N
//    landed     main has C; its version tags are pushed (a record, not a gate)
//    returning  before handed back: the branch goes back to R, only from exactly C, never over newer work. After a push to
//               main was started, only once it has had time to end and main, read again, doesn't have C
// No wait proves that such a push won't still go, so main is looked at for C at every later look, before the next candidate
// is made, until main has moved on without it (its lease is then dead).
//
// Only its own record (/data/link/lane.jsonl, root's 0600) says what is its candidate, never a commit's message, author
// or branch. A line is a change's whole state, synced before the step it allows, and each step starts from it and from
// GitHub as it is. An entry has one candidate, ever; another try is another entry. A revert of what landed (a later
// piece) is another caller of join. A record lost or restored older no longer knows a candidate left on a branch: one that
// is by its content exactly what the lane makes of the reviewed head is taken off it again (merge.ts putBackOwn), never landed.
import { existsSync, readFileSync, truncateSync } from "node:fs";
import { appendSynced, writeSynced } from "./auth";
import { land, LANE_BRANCH, laneChecks, laneHeads, lanePush, MAIN_MOVED, MAIN_PUSH_MS, makeCandidate, RATE_LIMITED, refusalOf, unreached, type Candidate, type MergeDeps } from "./merge";

export const LANE_ON: boolean = false;
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
// How long a state may last. It is tried once more before that counts, so a restart settles what is true first.
// checks: bun alone runs 22 to 27 minutes, plus its wait in GitHub's queue.
const LIMIT = { waiting: 1440 * MIN, building: 10 * MIN, pushing: 5 * MIN, checks: 120 * MIN, landing: 5 * MIN, landed: 5 * MIN, returning: 10 * MIN };
// In these GitHub out of reach is no part of the time either, for as long as a Ship tap is tried (core.ts LANDING_TRY_MS).
const QUICK: readonly string[] = ["building", "pushing", "landing"], OUT_MS = 2 * HOUR;
const NO_RUN_MS = 10 * MIN;                        // a check not started this long after the push
// How long a push to main has to end: its own timeout to be cut off in (even with the link gone), two more for GitHub to
// finish with what it had by then.
export const SETTLE_MS = 3 * MAIN_PUSH_MS;
const PARK_AFTER = 3;                              // hand-backs of a pull request before it can't rejoin by itself
// Past this size the record is written anew: the newest line of each change that isn't over, and of the last this many that are.
export const RECORD_MAX = 256 * 1024, RECORD_KEEPS = 100;

export interface Change extends Partial<Candidate> {
  id: number; state: keyof typeof LIMIT | "complete" | "handed back"; at: number;   // at: when it came into this state
  repo: string; pr: number; head: string;          // head: R
  since: number;                                   // when its go was given: a Stop after it voids it
  pushed?: number;                                 // when a push of C to main was last started, kept before it
  past?: boolean;                                  // handed back, and main has moved on without it: it can't land any more
  owed?: string; toldAt?: number;                  // a line still to be told; when it was last told held or untagged
  dry?: number; out?: number;                      // since when GitHub's reads are used up, or it is out of reach (QUICK), in this state
  dark?: number;                                   // handed back after a push: since when main can't be read for it
  waits?: string; why?: string; stopped?: boolean; branchNow?: string; untagged?: string;   // what it waits on; how it ended
}
export interface LaneDeps extends MergeDeps {
  file: string; now: () => number; log: (line: string) => void;
  voided: (since: number) => boolean | string;     // a Stop since then, or why else a go from then counts no more
  admit?: () => string | null;                     // why the next in line can't start now
  review: (repo: string, pr: number, head: string) => boolean | null;   // it stands for exactly that head; null: can't be read
  tell: (line: string) => void;                    // for Cain; throws when it didn't go
}
type Full = Change & Candidate;
type Heads = Awaited<ReturnType<typeof laneHeads>>;
const SHA = /^[0-9a-f]{40}$/, REPO = /^[\w.-]+\/[\w.-]+$/;
const isOpen = (c: Change) => c.state in LIMIT;
export const STOP = "Stop came before it landed";
const UNREAD = "GitHub couldn't be read";
const FIXED = ["repo", "pr", "head", "since", "branch", "main", "candidate", "tags"] as const;   // once kept, the same on every line of a change

export class Lane {
  private d: LaneDeps;
  private busy = false;
  private heldAt = 0; private tagsAt = 0;          // when it last told what its record can't hold, and tried missing tags
  private said = "";                               // a line told but not yet struck off
  private dry = false; private out = false;        // this step met GitHub's limit on reads, or didn't reach GitHub
  constructor(d: LaneDeps, private on = LANE_ON) {
    // Refs of its own in the link's copy: a tap's landing at the same time reads other ones.
    this.d = { ...d, git: async (args, o) => {
      const r = await d.git(args.map((a) => a.replaceAll("refs/ship/", "refs/lane/")), o);
      if (o?.ssh && unreached(r)) this.out = true;
      return r;
    },
      log: (line) => { try { d.log(line); } catch { /* a line lost, never a step */ } },
      api: async (path) => {
        const r = await d.api(path).catch((e) => { this.out = true; throw e; });
        if (r.status >= 500) this.out = true;
        // The link hands on no headers, so GitHub's own words count too.
        if (refusalOf(r, d.now())?.kind === "rate_limit" || (RATE_LIMITED.includes(r.status) && /rate limit/i.test(String(r.body?.message)))) this.dry = true;
        return r;
      } };
  }

  // Every change as its newest line has it, oldest first; null when the record can't be trusted whole: nothing moves then.
  changes(): Change[] | null {
    const all = new Map<number, Change>();
    try {
      // After the last line end: nothing, or a write cut off (even the only line), whose step was never taken.
      for (const line of existsSync(this.d.file) ? readFileSync(this.d.file, "utf8").split("\n").slice(0, -1) : []) {
        const x: Change = JSON.parse(line), was = all.get(x.id);
        const made = SHA.test(x.main!) && SHA.test(x.candidate!) && LANE_BRANCH.test(x.branch!) && Array.isArray(x.tags);
        if (![x.id, x.pr, x.at, x.since, x.pushed ?? 0, x.toldAt ?? 0, x.dry ?? 0, x.out ?? 0, x.dark ?? 0].every(Number.isFinite) || !REPO.test(x.repo) || !SHA.test(x.head) || !(isOpen(x) || ["complete", "handed back"].includes(x.state))
          || (!made && (x.candidate || !["waiting", "building", "handed back"].includes(x.state)))
          || (was && FIXED.some((k) => was[k] !== undefined && String(was[k]) !== String(x[k])))
          // After its end: only what is still owed or untagged, or that it landed after all.
          || (was && !isOpen(was) && was.state !== x.state && !(was.pushed && was.state === "handed back" && x.state === "complete"))) return null;
        all.set(x.id, x);
      }
    } catch { return null; }
    const out = [...all.values()];
    return out.filter((c) => isOpen(c) && c.state !== "waiting").length > 1 ? null : out;
  }
  private keep(c: Change): void {
    const f = this.d.file, text = existsSync(f) ? readFileSync(f, "utf8") : null, all = text && text.length > RECORD_MAX ? this.changes() : null;
    if (all) {
      const over = all.filter((x) => !isOpen(x) && !x.owed && !x.untagged && !(x.state === "handed back" && x.pushed && !x.past)), drop = new Set(over.slice(0, -RECORD_KEEPS));
      writeSynced(f, all.filter((x) => !drop.has(x)).map((x) => `${JSON.stringify(x)}\n`).join(""));
    } else if (text === null) writeSynced(f, "");  // 0600
    else if (text && !text.endsWith("\n")) truncateSync(f, Buffer.byteLength(text.slice(0, text.lastIndexOf("\n") + 1)));
    appendSynced(f, `${JSON.stringify(c)}\n`);
  }

  // A reviewed head with its go, into line. again: someone chose to let a parked one try once more.
  join(c: { repo: string; pr: number; head: string; since: number }, again = false): { ok: boolean; why?: string } {
    if (!this.on) return { ok: false, why: "the lane is off" };
    const all = this.changes(), mine = all?.filter((x) => x.pr === c.pr && x.repo === c.repo) ?? [], now = mine.find(isOpen);
    if (!all) return { ok: false, why: "the lane's record can't be read" };
    if (!SHA.test(c.head) || !REPO.test(c.repo) || !Number.isInteger(c.pr) || !Number.isFinite(c.since)) return { ok: false, why: "that isn't a pull request's full commit sha" };
    if (now) return now.head === c.head ? { ok: true } : { ok: false, why: "an earlier head of it is in the lane: it can join once that one is settled" };
    const back = mine.filter((x) => x.state === "handed back" && !x.stopped).map((x) => x.why);
    if (back.length >= PARK_AFTER && !again) return { ok: false, why: `it is parked: the lane handed it back ${back.length} times (${back.slice(-PARK_AFTER).join("; ")})` };
    this.keep({ id: Math.max(0, ...all.map((x) => x.id)) + 1, state: "waiting", at: this.d.now(), repo: c.repo, pr: c.pr, head: c.head, since: c.since });
    return { ok: true };
  }

  // As far as it can go now, never two at once. For a timer, every 2 minutes.
  async tick(): Promise<void> {
    if (!this.on || this.busy) return;
    this.busy = true;
    try {
      for (const part of [async () => { while (await this.step()); }, () => this.retag(), async () => this.say()])
        try { await part(); } catch (e) { this.d.log(`the lane hit an error and tries again: ${String(e).slice(0, 120)}`); }
    } finally { this.busy = false; }
  }

  // One step of the change under way, else of the next in line. true: it moved to another state.
  private async step(): Promise<boolean> {
    const all = this.changes(), now = this.d.now();
    this.dry = this.out = false;
    if (!all) {
      if (now - this.heldAt >= DAY) { this.d.tell("The lane's record can't be read, so no change lands through it until a laptop session repairs it. Log it as a Build item."); this.heldAt = now; }
      return false;
    }
    const known = await this.landedLate(all), open = all.filter(isOpen), was = open.find((x) => x.state !== "waiting") ?? open[0];
    if (!was) return false;
    // Its time stands still while GitHub's reads are used up (a day at most) or GitHub is out of reach, and starts again after.
    const c = now - (was.dry ?? -Infinity) < DAY || now - (was.out ?? -Infinity) < OUT_MS ? { ...was, at: now } : was;
    const late = now - c.at >= LIMIT[c.state as keyof typeof LIMIT];
    try { return await this.act(c, late, known); }
    catch (e) {
      // It counts against the state's time like any wait. Past it: handed back, or held when that is what fails.
      const why = `an error in the link (${String(e).slice(0, 120)})`;
      try { if (late && c.state !== "landed" && c.state !== "returning") return this.back(c, why); } catch { /* held */ }
      return this.hold(c, late, why, "It goes on once that stops; if it doesn't, a laptop session has to look at the link's log and disk.");
    }
  }

  private async act(c: Change, late: boolean, known: boolean): Promise<boolean> {
    // Before any push to main was started, a Stop ends it without reading main.
    if (!c.pushed && !["landed", "returning"].includes(c.state) && this.halted(c)) return this.back(c, STOP, true);
    // Neither a candidate nor a push to main while an earlier change's push can't be accounted for.
    if (!known && c.pushed && c.state === "landing") return this.unread(c, this.long(c));
    if (!known && (!c.candidate || c.state === "landing")) return this.wait(c, late, "whether an earlier change landed after all can't be read");
    const not = c.state === "waiting" && !late && this.d.admit?.();
    if (not) return this.wait(c, false, not);
    if (c.state === "waiting") return late ? this.back(c, "it waited a day for its turn") : this.to(c, "building");
    if (c.state === "building") {
      const r = await makeCandidate(this.d, { repo: c.repo, pr: c.pr, head: c.head }, c.at);
      return r.ok === true ? this.to(c, "pushing", r.made) : r.stopped ? this.back(c, STOP, true) : r.again ? this.wait(c, late, r.why) : this.back(c, r.why);
    }
    const f = c as Full;
    if (c.state === "landed") return this.tag(f, late);
    const settled = !c.pushed || this.d.now() - c.pushed >= SETTLE_MS;  // before main is read
    const h = await laneHeads(this.d, c.repo, f);
    return c.state === "pushing" ? this.push(f, h, late) : c.state === "checks" ? this.checks(f, h, late) : c.state === "landing" ? this.land(f, h, late) : this.putBack(f, h, late, settled);
  }

  // Changes handed back whose push to main went after all. false: it can't be told now; that too is told once a day,
  // whether or not anything is in line.
  private async landedLate(all: Change[]): Promise<boolean> {
    try {
      for (const c of all.filter((x) => x.state === "handed back" && x.pushed && !x.past)) {
        const h = await laneHeads(this.d, c.repo, c as Full).catch(() => null), now = this.d.now();
        if (!h) {
          if (!c.dark) this.keep(Object.assign(c, { dark: now }));
          this.unread(c, now - c.dark! >= LIMIT.returning);
          return false;
        }
        if (h.landed) this.to(c, "complete", { why: undefined, stopped: undefined, branchNow: undefined, untagged: "it landed late",
          owed: `Pull request ${c.pr} landed in main after all: its push finished after the lane had handed it back (${c.why}). Nothing was installed.` });
        else if (h.main !== c.main || c.dark) this.keep({ ...c, past: h.main !== c.main, dark: undefined, waits: undefined });
      }
      return true;
    } catch (e) { this.d.log(`the lane couldn't look for a late landing: ${String(e).slice(0, 120)}`); return false; }
  }

  private async push(c: Full, h: Heads, late: boolean): Promise<boolean> {
    if (!h) return this.wait(c, late, UNREAD);
    if (h.branch === c.candidate) return this.to(c, "checks");        // it went, before a restart or a lost answer
    if (this.moved(c, h, c.head)) return this.back(c, this.moved(c, h, c.head)!);
    if (late) return this.wait(c, late, c.waits ?? "");
    if (this.halted(c)) return this.back(c, STOP, true);              // nothing waits between this and the push
    const said = await lanePush(this.d, c.repo, c.candidate, `refs/heads/${c.branch}`, c.head);
    return said === null ? this.to(c, "checks") : this.wait(c, late, `the push to its branch didn't go (${said})`);
  }

  private async checks(c: Full, h: Heads, late: boolean): Promise<boolean> {
    if (!h) return this.wait(c, late, UNREAD);
    if (this.moved(c, h, c.candidate)) return this.back(c, this.moved(c, h, c.candidate)!);
    const all = await laneChecks(this.d, c.repo, c.candidate);
    if (!all) return this.wait(c, late, "GitHub didn't answer about its checks");
    const is = (s: string) => all.find((x) => x.state === s), bad = is("failed"), none = is("missing"), slow = none ?? is("running");
    if (bad) return this.back(c, `CI's ${bad.name} check didn't pass on it (${bad.conclusion})`);
    if (!slow) return this.to(c, "landing");
    if (none && this.d.now() - c.at >= NO_RUN_MS) return this.back(c, `CI didn't start ${none.name} on it within 10 minutes`);
    return this.wait(c, late, `CI's ${slow.name} check hasn't finished`);
  }

  // Main first: a push may have gone before a restart or a lost answer. While main can't be read after one, it is held,
  // never called handed back.
  private async land(c: Full, h: Heads, late: boolean): Promise<boolean> {
    if (!h) return c.pushed ? this.unread(c, this.long(c)) : this.wait(c, late, UNREAD);
    if (h.landed) return this.to(c, "landed");
    if (this.halted(c)) return this.back(c, STOP, true);
    if (this.moved(c, h, c.candidate)) return this.back(c, this.moved(c, h, c.candidate)!);
    if (late) return this.wait(c, late, c.waits ?? "");
    let review: boolean | null = true;                                // read with Stop, right before the push
    const stopped = () => (review = this.d.review(c.repo, c.pr, c.head)) !== true || this.halted(c);
    // land keeps its record right before the push: the lane's own line goes in just ahead.
    const landings = this.d.landings && { ...this.d.landings, keep: (head: string, before: string) => { this.keep(Object.assign(c, { pushed: this.d.now() })); this.d.landings!.keep(head, before); } };
    const r = await land({ ...this.d, stopped, landings }, { repo: c.repo, pr: c.pr, head: c.candidate, candidate: { reviewed: c.head, main: c.main } });
    if (r.ok === true) return this.to(c, "landed");
    if (r.stopped && review) return this.back(c, STOP, true);
    if (r.stopped) return review === null ? this.wait(c, late, "its review can't be read") : this.back(c, "its review no longer stands");
    return r.again ? this.wait(c, late, r.why) : this.back(c, r.why);
  }

  private async tag(c: Full, late: boolean): Promise<boolean> {
    const untagged = await this.pushTags(c);
    return untagged && !late ? this.wait(c, false, `its version tag didn't go (${untagged})`) : this.end(c, "complete", untagged ? { untagged } : {});
  }
  private async pushTags(c: Full): Promise<string | null> {
    try {
      for (const t of c.tags) {
        const said = this.d.stopped() ? "everything is stopped" : await lanePush(this.d, c.repo, c.candidate, `refs/tags/${t}`);
        if (said) return said;
      }
      return null;
    } catch (e) { return String(e).slice(0, 120); }
  }
  // Version tags still missing: tried again every hour, and told once when a day has gone.
  private async retag(): Promise<void> {
    const now = this.d.now(), all = (this.changes() ?? []).filter((c) => c.state === "complete" && c.untagged);
    if (!all.length || now - this.tagsAt < HOUR) return;
    this.tagsAt = now;
    for (const c of all) {
      const untagged = await this.pushTags(c as Full) ?? undefined, tell = untagged && now - c.at >= DAY && (c.toldAt ?? 0) < c.at + DAY;
      if (tell || untagged !== c.untagged) this.keep({ ...c, untagged, ...(tell ? { toldAt: now,
        owed: `Pull request ${c.pr} landed, but a day later its version tag (${c.tags!.join(", ")}) still isn't on GitHub: ${untagged}. The lane keeps trying; if the key may not push tags, a laptop session has to.` } : {}) });
    }
  }

  private async putBack(c: Full, h: Heads, late: boolean, settled: boolean): Promise<boolean> {
    if (!h) return this.unread(c, late);
    if (h.landed) return this.to(c, "landed", { why: undefined, stopped: undefined });   // the push's answer was lost, and it had gone
    if (!settled) return this.wait(c, false, "its push to main may still be under way");
    if (h.branch !== c.candidate) return this.end(c, "handed back", { branchNow: h.branch === c.head ? "is at the reviewed head" : "has newer work, left alone" });
    if (this.d.stopped()) return this.hold(c, late, "everything is stopped", "Its branch still holds the lane's commit: turning things back on puts it back.");
    const said = await lanePush(this.d, c.repo, c.head, `refs/heads/${c.branch}`, c.candidate);
    return said !== null && !late ? this.wait(c, false, said)
      : this.end(c, "handed back", { branchNow: said === null ? "is back at the reviewed head" : `still holds the lane's candidate (${said})` });
  }

  private halted(c: Change): boolean { return this.d.stopped() || !!this.d.voided(c.since); }
  private moved(c: Full, h: NonNullable<Heads>, branch: string): string | null {
    return h.branch !== branch ? "its branch has newer work than the lane's" : h.main !== c.main ? MAIN_MOVED : null;
  }
  // Not now: tried again at the next look, until its time is up.
  private wait(c: Change, late: boolean, why: string): boolean {
    const now = this.d.now(), dry = now - (c.dry ?? now), out = now - (c.out ?? now);
    // GitHub's reads are used up (60 an hour, shared with the cards): no part of the state's time, for a day at most.
    if (this.dry && dry < DAY) return this.hold(c, dry >= 2 * HOUR, "GitHub's hourly allowance of reads is used up", "It comes back every hour, so if this lasts, a laptop session has to look at what else in the link uses it.");
    if (late && !(this.out && QUICK.includes(c.state) && out < OUT_MS)) return this.back(c, `the lane's ${c.state} step took too long${why ? `: ${why}` : ""}`);
    return this.note(c, why);
  }
  // What it waits on and since when GitHub doesn't answer it: a line only when one of them changes, never one a look.
  private note(c: Change, why: string, told?: Partial<Change>): boolean {
    const now = this.d.now(), dry = this.dry ? c.dry ?? now : undefined, out = this.out && QUICK.includes(c.state) ? c.out ?? now : undefined;
    if (!told && why === c.waits && dry === c.dry && out === c.out) return false;
    if (why !== c.waits) this.d.log(`the lane waits on pull request ${c.pr} (${c.state}): ${why}`);
    this.keep({ ...c, waits: why, dry, out, ...told });
    return false;
  }
  // Whether a change that may have landed is past its step's time, its wait for GitHub counted: told then, never handed back.
  private long(c: Change): boolean { return this.d.now() - (c.out ?? c.at) >= LIMIT.landing; }
  private back(c: Change, why: string, stopped?: boolean): boolean {
    const over = why === STOP && !this.d.stopped() && this.d.voided(c.since);
    if (typeof over === "string") why = over;
    return c.candidate ? this.to(c, "returning", { why, stopped }) : this.end(c, "handed back", { why, stopped });
  }
  // It can't end yet: past its time, told once a day while it lasts.
  private hold(c: Change, late: boolean, why: string, wayOut: string): boolean {
    const now = this.d.now();
    if (!late || now - Math.max(c.toldAt ?? 0, this.heldAt) < DAY) return this.note(c, why);
    const owed = `The lane is held on pull request ${c.pr}, and nothing behind it can land: ${why}. ${wayOut}`;
    try { this.note(c, why, { toldAt: now, owed }); }
    catch { this.d.tell(owed); this.heldAt = now; }                   // its record can't be written: told all the same
    return false;
  }
  private unread(c: Change, late: boolean): boolean {
    return this.hold(c, late, `${UNREAD}, so ${c.pushed ? "whether it landed can't be told" : "its branch can't be put back"}`, "It goes on once GitHub answers; if GitHub is up, a laptop session has to look at the link's network and deploy key.");
  }
  private end(c: Change, state: "complete" | "handed back", more: Partial<Change>): boolean {
    const x = { ...c, ...more };
    return this.to(c, state, { ...more, toldAt: undefined, owed: state === "complete" ? `Pull request ${c.pr} landed in main through the lane (${c.tags!.join(", ") || "no version step"}). Nothing was installed.${x.untagged ? ` Its version tag didn't go yet: ${x.untagged}.` : ""}`
      : `The lane handed pull request ${c.pr} back, and nothing of it landed: ${x.why}.${x.branchNow ? ` Its branch ${x.branchNow}.` : ""}` });
  }
  // Kept as owed, told, then struck off: one that didn't go is tried again, and a crash between tells it twice.
  private say(): void {
    for (const c of this.changes() ?? []) if (c.owed) {
      if (this.said !== c.owed) this.d.tell(c.owed);
      this.said = c.owed; this.keep({ ...c, owed: undefined }); this.said = "";
    }
  }
  private to(c: Change, state: Change["state"], more: Partial<Change> = {}): boolean {
    this.keep({ ...c, waits: undefined, dry: undefined, out: undefined, dark: undefined, ...more, state, at: this.d.now() });
    return true;
  }
}
