// The lane (RELEASING.md "The lane"): changes land one at a time, each through one transaction this file owns. It is
// OFF (LANE_ON), and nothing makes one yet. It never installs anything.
//
// waiting -> building -> pushing -> checks -> landing -> landed -> complete, or handed back from any before landed:
//    building   the candidate C is made in the link's own copy: the reviewed head R, main N merged in if R is behind,
//               the stamp on top. C, N and the branch are kept before any push
//    pushing    C goes to the pull request's own branch, only from exactly R
//    checks     CI runs on C
//    landing    everything is read again (merge.ts land), then main goes to C, only from exactly N
//    landed     main has C; its version tags are pushed (a record, not a gate)
//    returning  before handed back: the branch goes back to R, only from exactly C, never over newer work
//
// Only its own record (/data/link/lane.jsonl, root's 0600) says what is its candidate, never a commit's message, author
// or branch. A line is a change's whole state, synced before the step it allows, and each step starts from it and from
// GitHub as it is: a restart goes on to the same result or hands back. An entry has one candidate, ever; another try is
// another entry. A revert of what landed (a later piece) is another caller of join.
import { existsSync, readFileSync, truncateSync } from "node:fs";
import { appendSynced, writeSynced } from "./auth";
import { land, LANE_BRANCH, laneChecks, laneHeads, lanePush, MAIN_MOVED, makeCandidate, type Candidate, type MergeDeps } from "./merge";

export const LANE_ON: boolean = false;
const MIN = 60_000;
// How long a state may last. It is tried once more before that counts, so a restart settles what is true first.
const LIMIT = { waiting: 1440 * MIN, building: 10 * MIN, pushing: 5 * MIN, checks: 30 * MIN, landing: 5 * MIN, landed: 5 * MIN, returning: 10 * MIN };
const NO_RUN_MS = 10 * MIN;                        // a check not started this long after the push
const PARK_AFTER = 3;                              // hand-backs of a pull request before it can't rejoin by itself

export interface Change extends Partial<Candidate> {
  id: number; state: keyof typeof LIMIT | "complete" | "handed back"; at: number;   // at: when it came into this state
  repo: string; pr: number; head: string;          // head: R
  since: number;                                   // when its go was given: a Stop after it voids it
  tried?: boolean;                                 // main may have been pushed
  waits?: string; why?: string; stopped?: boolean; branchNow?: string; untagged?: string;   // what it waits on; how it ended
}
export interface LaneDeps extends MergeDeps {
  file: string; now: () => number; log: (line: string) => void;
  voided: (since: number) => boolean;              // a Stop since then
  review: (repo: string, pr: number, head: string) => boolean | null;   // it stands for exactly that head; null: can't be read
  tell: (line: string) => void;                    // how a change ended, for Cain
}
type Full = Change & Candidate;
type Heads = Awaited<ReturnType<typeof laneHeads>>;
const SHA = /^[0-9a-f]{40}$/, REPO = /^[\w.-]+\/[\w.-]+$/;
const isOpen = (c: Change) => c.state in LIMIT;
const STOP = "Stop came before it landed", UNREAD = "GitHub couldn't be read";

export class Lane {
  private d: LaneDeps;
  private busy = false;
  private told = false;                            // that the record can't be read, once a start
  constructor(d: LaneDeps, private on = LANE_ON) {
    // Refs of its own in the link's copy: a tap's landing at the same time reads other ones.
    this.d = { ...d, git: (args, o) => d.git(args.map((a) => a.replaceAll("refs/ship/", "refs/lane/")), o) };
  }

  // Every change as its newest line has it, oldest first; null when the record can't be trusted whole: nothing moves then.
  changes(): Change[] | null {
    const all = new Map<number, Change>();
    try {
      // After the last line end: nothing, or a write cut off, whose step was never taken.
      for (const line of existsSync(this.d.file) ? readFileSync(this.d.file, "utf8").split("\n").slice(0, -1) : []) {
        const x: Change = JSON.parse(line), was = all.get(x.id);
        const made = SHA.test(x.main!) && SHA.test(x.candidate!) && LANE_BRANCH.test(x.branch!) && Array.isArray(x.tags);
        if (![x.id, x.pr, x.at, x.since].every(Number.isFinite) || !REPO.test(x.repo) || !SHA.test(x.head) || !(isOpen(x) || ["complete", "handed back"].includes(x.state))
          || (!made && (x.candidate || !["waiting", "building", "handed back"].includes(x.state)))
          || (was && (!isOpen(was) || was.pr !== x.pr || was.head !== x.head || (was.candidate && was.candidate !== x.candidate)))) return null;
        all.set(x.id, x);
      }
    } catch { return null; }
    const out = [...all.values()];
    return out.filter((c) => isOpen(c) && c.state !== "waiting").length > 1 ? null : out;
  }
  private keep(c: Change): void {
    const f = this.d.file, text = existsSync(f) ? readFileSync(f, "utf8") : null;
    if (text === null) writeSynced(f, "");         // 0600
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
    try { while (await this.step()); }
    catch (e) { this.d.log(`the lane hit an error and tries again: ${String(e).slice(0, 120)}`); }
    finally { this.busy = false; }
  }

  // One step of the change under way, else of the next in line. true: it moved to another state.
  private async step(): Promise<boolean> {
    const all = this.changes(), open = all?.filter(isOpen) ?? [];
    if (!all && !this.told) { this.told = true; this.d.tell("The lane's record can't be read, so no change lands through it until a laptop session repairs it. Log it as a Build item."); }
    const c = open.find((x) => x.state !== "waiting") ?? open[0];
    if (!c) return false;
    const late = this.d.now() - c.at >= LIMIT[c.state as keyof typeof LIMIT];
    if (!["landing", "landed", "returning"].includes(c.state) && this.halted(c)) return this.back(c, STOP, true);
    if (c.state === "waiting") return late ? this.back(c, "it waited a day for its turn") : this.to(c, "building");
    if (c.state === "building") {
      const r = await makeCandidate(this.d, { repo: c.repo, pr: c.pr, head: c.head }, c.at);
      return r.ok === true ? this.to(c, "pushing", r.made) : r.again ? this.wait(c, late, r.why) : this.back(c, r.why);
    }
    const f = c as Full, h = await laneHeads(this.d, c.repo, f);
    return c.state === "pushing" ? this.push(f, h, late) : c.state === "checks" ? this.checks(f, h, late) : c.state === "landing" ? this.land(f, h, late)
      : c.state === "landed" ? this.tag(f, late) : this.putBack(f, h, late);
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
    if (!slow) return this.to(c, "landing", { tried: true });
    if (none && this.d.now() - c.at >= NO_RUN_MS) return this.back(c, `CI didn't start ${none.name} on it within 10 minutes`);
    return this.wait(c, late, `CI's ${slow.name} check hasn't finished`);
  }

  // Main first: a push may have gone before a restart or a lost answer. While main can't be read, whether it landed
  // can't be told, so it is never called handed back (nothing behind it could land then either).
  private async land(c: Full, h: Heads, late: boolean): Promise<boolean> {
    if (!h) return this.wait(c, false, UNREAD);
    if (h.landed) return this.to(c, "landed");
    if (this.halted(c)) return this.back(c, STOP, true);
    if (this.moved(c, h, c.candidate)) return this.back(c, this.moved(c, h, c.candidate)!);
    if (late) return this.wait(c, late, c.waits ?? "");
    let review: boolean | null = true;                                // read with Stop, right before the push
    const stopped = () => (review = this.d.review(c.repo, c.pr, c.head)) !== true || this.halted(c);
    const r = await land({ ...this.d, stopped }, { repo: c.repo, pr: c.pr, head: c.candidate, candidate: { reviewed: c.head, main: c.main } });
    if (r.ok === true) return this.to(c, "landed");
    if (r.stopped && review) return this.back(c, STOP, true);
    if (r.stopped) return review === null ? this.wait(c, late, "its review can't be read") : this.back(c, "its review no longer stands");
    return r.again ? this.wait(c, late, r.why) : this.back(c, r.why);
  }

  private async tag(c: Full, late: boolean): Promise<boolean> {
    let untagged: string | null = null;
    for (const t of c.tags) untagged ??= this.d.stopped() ? "everything is stopped" : await lanePush(this.d, c.repo, c.candidate, `refs/tags/${t}`);
    return untagged && !late ? this.wait(c, false, `its version tag didn't go (${untagged})`) : this.end(c, "complete", untagged ? { untagged } : {});
  }

  private async putBack(c: Full, h: Heads, late: boolean): Promise<boolean> {
    if (h?.landed) return this.to(c, "landed", { why: undefined, stopped: undefined });   // the push's answer was lost, and it had gone
    if (!h && (c.tried || !late)) return this.wait(c, false, UNREAD);
    if (h?.branch !== c.candidate) return this.end(c, "handed back", { branchNow: !h ? "couldn't be read" : h.branch === c.head ? "is at the reviewed head" : "has newer work, left alone" });
    if (this.d.stopped()) return false;                               // put back once things are on again
    const said = await lanePush(this.d, c.repo, c.head, `refs/heads/${c.branch}`, c.candidate);
    return said !== null && !late ? this.wait(c, false, said)
      : this.end(c, "handed back", { branchNow: said === null ? "is back at the reviewed head" : `still holds the lane's candidate (${said})` });
  }

  private halted(c: Change): boolean { return this.d.stopped() || this.d.voided(c.since); }
  private moved(c: Full, h: NonNullable<Heads>, branch: string): string | null {
    return h.branch !== branch ? "its branch has newer work than the lane's" : h.main !== c.main ? MAIN_MOVED : null;
  }
  // Not now: tried again at the next look, until its time is up.
  private wait(c: Change, late: boolean, why: string): boolean {
    if (late) return this.back(c, `the lane's ${c.state} step took too long${why ? `: ${why}` : ""}`);
    if (why !== c.waits) { this.d.log(`the lane waits on pull request ${c.pr} (${c.state}): ${why}`); this.keep({ ...c, waits: why }); }
    return false;
  }
  private back(c: Change, why: string, stopped?: boolean): boolean {
    return c.candidate ? this.to(c, "returning", { why, stopped }) : this.end(c, "handed back", { why, stopped });
  }
  // Told before it is kept: a crash between the two tells it twice, never not at all.
  private end(c: Change, state: "complete" | "handed back", more: Partial<Change>): boolean {
    const x = { ...c, ...more };
    this.d.tell(state === "complete" ? `Pull request ${c.pr} landed in main through the lane (${c.tags!.join(", ") || "no version step"}). Nothing was installed.${x.untagged ? ` Its version tag didn't go: ${x.untagged}.` : ""}`
      : `The lane handed pull request ${c.pr} back, and nothing of it landed: ${x.why}.${x.branchNow ? ` Its branch ${x.branchNow}.` : ""}`);
    return this.to(c, state, more);
  }
  private to(c: Change, state: Change["state"], more: Partial<Change> = {}): boolean {
    this.keep({ ...c, waits: undefined, ...more, state, at: this.d.now() });
    return true;
  }
}
