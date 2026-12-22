// The one way into main (RELEASING.md "The lane"): his Ship taps' landings (merge.ts land) and the lane (lane.ts) take
// turns here, so two never run at once. main itself, never the lane's record, says whether something landed; and git takes
// a push to main only on top of the main it was made for, so of two that race one goes and the other is refused.
//
// The lane's switch is off as shipped, and only his tap on the link's own card sets it (core.ts laneCard). While it has
// never been on, a tap lands exactly as before. While it is on:
//   - a tapped change that installs nothing (NOTHING_INSTALLED) and whose newest review stands (reviewStands) goes
//     through the lane, unless another Ship is open (held). Every other tapped change lands as before;
//   - the lane starts nothing, and pushes nothing to main, while another Ship is open;
//   - nothing joins the lane but his own tap: a change's go is that tap, for that repository, pull request and head,
//     from its time on, and it is over after GO_MS or a Stop.
// Switched off, or stopped, what is in the lane and not landed is handed back.
//
// What a switch-on allows is SCOPE. A release that lets the lane do more steps it, and his earlier "on" counts no more.
import { existsSync, readFileSync } from "node:fs";
import type { Reviewed } from "../reviewed";
import type { StopState } from "../stop";
import { writeSynced } from "./auth";
import { Lane, STOP, type Change } from "./lane";
import { changedIn, land, laneMade, remote, type Landed, type Landing, type MergeDeps } from "./merge";

export const SCOPE = 1;
export const GO_MS = 2 * 3_600_000;                // as long as a Ship tap lands (core.ts LANDING_TRY_MS)
// How long a Ship that landed counts as open: its token is good for 2 hours, and a run it started has the design's 20
// minutes to install and 15 to watch. Nothing says when an install is done, so no answer is looked for.
export const OPEN_MS = GO_MS + 35 * 60_000;
const OFF = "the lane was switched off before it landed", OVER = "his Ship tap was over 2 hours old";

// His switch: a file of root's, in /data/link (0700) and left out of backups. Missing, unreadable, or for another scope: off.
export interface Switch { on: () => boolean; set: (on: boolean) => void }
export function laneSwitch(file: string, now: () => number): Switch {
  return {
    on: () => { try { const j = JSON.parse(readFileSync(file, "utf8")); return j?.on === true && j.scope === SCOPE; } catch { return false; } },
    set: (on) => writeSynced(file, JSON.stringify({ on, scope: SCOPE, at: now() })),
  };
}

// Why the lane couldn't land anything yet, read from main's own copies of what judges its candidates; null: nothing there
// stands in its way. The card and his tap on it both ask (core.ts laneCard, laneTap). What main can't show is a listed step
// (RELEASING.md "The lane").
export async function laneReady(d: Pick<MergeDeps, "git" | "remote">, repo: string): Promise<string | null> {
  const f = await d.git(["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", d.remote?.(repo) ?? remote(repo), "+refs/heads/main:refs/ship/ready"], { ssh: true, timeoutMs: 60_000 });
  if (f.code !== 0) return "main can't be read from GitHub right now";
  const at = (await d.git(["rev-parse", "--verify", "refs/ship/ready^{commit}"])).out.trim();   // both files from one commit
  const read = async (path: string) => { const r = await d.git(["cat-file", "blob", `${at}:${path}`]); return r.code === 0 ? r.out.replaceAll("\r", "") : ""; };
  const set = (await read(".github/scripts/check_pr.py")).match(/^NOTE_FORM_ON\b.*$/gm) ?? [];
  if (set.length !== 1 || !/^NOTE_FORM_ON = True *(?:#.*)?$/.test(set[0])) return "main's check_pr.py doesn't have NOTE_FORM_ON = True, so its pr check fails every candidate";
  let steps: any[] = [];
  try { steps = Object.values((Bun.YAML.parse(await read(".github/workflows/pr.yml")) as any).jobs).flatMap((j: any) => j.steps ?? []); } catch { /* none read: refused */ }
  const out = steps.filter((s) => String(s?.uses).startsWith("actions/checkout@"));
  return out.length === 1 && out[0].with?.["fetch-depth"] === 0 && !JSON.stringify(steps).includes("--depth") ? null
    : "main's pr.yml doesn't fetch the whole history (fetch-depth: 0 on its checkout), so its pr check can't judge a head behind main";
}

// Paths that reach no App and nothing that runs: documents, tests, and an App's own tests and tools (check_pr.py leaves
// those two out of what an App ships). Only a change with nothing else in it goes through the lane.
export const NOTHING_INSTALLED = /^(?:docs\/|tests\/|(?:harness|cain|keeper)\/(?:tests|tools)\/|[A-Za-z]+\.md$)/;

// Whether the newest published review of the pull request is of exactly this head, with both outside seats' own answers
// and neither a reject. null: the reviews can't be read.
export function reviewStands(list: readonly Reviewed[] | null, repo: string, pr: number, head: string): boolean | null {
  if (!list) return null;
  const at = `https://github.com/${repo}/pull/${pr}`.toLowerCase();
  const r = list.filter((x) => x.pr?.toLowerCase() === at).sort((a, b) => Date.parse(b.finished_at) - Date.parse(a.finished_at))[0];
  return !!r && !r.cut && r.head === head && ["OpenAI", "Gemini"].every((s) => new RegExp(`(?:^Reviewed: |; )${s}, approve(?: with changes)?[;.]`).test(r.line));
}

const WHERE: Record<string, string> = { waiting: "it is in line behind another change", building: "main is being merged in",
  pushing: "main is being merged in", checks: "its checks are running on the version that lands", landing: "it is landing now", landed: "it is landing now",
  returning: "its branch is being put back" };

export interface PathDeps {
  git: MergeDeps; file: string; now: () => number; log: (line: string) => void;
  sw: Switch;
  cut: boolean;                                    // git calls are really cut off (timeout(1) is there): without it the lane never moves
  stop: () => StopState;                           // the link's own reading (core.ts stopped)
  review: (repo: string, pr: number, head: string) => boolean | null;
  tell: (line: string) => void;                    // durable; throws when it didn't go
  ships: () => string[];                           // the heads of his Ship taps that aren't over (core.ts openShips)
}
const no = (why: string, again = false): Landed => ({ ok: false, why, again });

// One per link, for as long as it runs.
export class LandingPath {
  private lane: Lane;
  private line: Promise<unknown> = Promise.resolve();
  constructor(private d: PathDeps) {
    this.lane = new Lane({ ...d.git, file: d.file, now: d.now, log: d.log, review: d.review, tell: d.tell, stopped: () => d.stop().stopped,
      voided: (since) => { const s = d.stop(); return s.stopped || (s.at !== null && s.at > since) ? STOP : !this.on() ? OFF : d.now() - since >= GO_MS ? OVER : false; },
      admit: () => this.held() }, true);
  }
  // Another Ship is open, other than what the lane has itself: it goes first.
  private held(but?: string): string | null {
    const own = this.lane.changes()?.filter((c) => c.state !== "handed back").map((c) => c.head) ?? [];
    return this.d.ships().some((h) => h !== but && !own.includes(h)) ? "another Ship is open" : null;
  }
  on(): boolean { return this.d.cut && this.d.sw.on(); }
  // null: the lane moves nothing (its record can't be read, or there is no cut-off), so a tap lands as before.
  private changes(): Change[] | null { return this.d.cut ? this.lane.changes() : null; }
  private alone<T>(f: () => Promise<T>): Promise<T> {
    const run = this.line.then(f);
    this.line = run.catch(() => {});
    return run;
  }
  settled(): Promise<unknown> { return this.line; }                      // everything asked for so far has ended (tests)

  // The timer's, every 2 minutes. Once the lane was used it goes on while off, so what is in it is handed back.
  tick(): Promise<void> {
    return this.alone(async () => { if (this.d.cut && (this.on() || existsSync(this.d.file))) await this.lane.tick(); });
  }

  // His Ship tap (made at tapped) on this very head: landed, on its way (again), or not.
  tap(l: Landing & { tapped: number }, stopped: () => boolean): Promise<Landed> {
    return this.alone(async () => {
      const all = this.changes(), over = () => this.d.now() - l.tapped >= GO_MS;
      const mine = all?.find((c) => c.state in WHERE && this.is(c, l)) ?? all?.findLast((c) => this.is(c, l) && (c.state === "complete" || c.since === l.tapped));
      if (mine) return this.outcome(mine);
      if (all && this.on() && !stopped() && !this.held(l.head) && !l.reviewed && this.d.review(l.repo, l.pr, l.head) === true) {
        const paths = await changedIn(this.d.git, l);
        // One the lane handed back three times (parked) lands as before, on this tap, if it can.
        if (paths?.length && paths.every((p) => NOTHING_INSTALLED.test(p)) && this.lane.join({ repo: l.repo, pr: l.pr, head: l.head, since: l.tapped }).ok) {
          void this.tick().catch((e) => this.d.log(`the lane hit an error: ${String(e).slice(0, 120)}`));
          return no(WHERE.waiting, true);
        }
      }
      // It never waits for the lane: land reads main first, and what the lane has under way is handed back once main moved.
      const r = await land({ ...this.d.git, stopped: () => stopped() || over() }, { repo: l.repo, pr: l.pr, head: l.head, ...(l.reviewed ? { reviewed: l.reviewed } : {}) });
      return !r.ok && r.stopped && !stopped() ? no("it couldn't land within 2 hours of the tap") : r;
    });
  }
  private is(c: Change, l: Landing): boolean { return c.repo === l.repo && c.pr === l.pr && c.head === l.head; }
  private outcome(c: Change): Landed {
    return c.state === "complete" ? { ok: true, already: false, lane: true } : c.state === "handed back" ? no(c.why ?? "it couldn't land")
      : { ...no(WHERE[c.state], true), ...(c.state === "returning" ? { ending: true } : {}) };
  }

  // Whether what the branch holds is the lane's own commit for that reviewed head (merge.ts laneMade): a Ship card for the
  // head is then still good, and his tap on it puts the branch back.
  made(l: Landing, tip: string): Promise<boolean> { return this.alone(async () => (await laneMade(this.d.git, l, tip)) === true); }

  // Whether that head is in main now, for a tap that is over: "lane", it went through the lane; null: it can't be told
  // yet, as while the lane still has it.
  landed(l: Landing, inMain: () => Promise<boolean | null>): Promise<boolean | "lane" | null> {
    const c = this.changes()?.findLast((x) => this.is(x, l));
    return c && c.state in WHERE ? Promise.resolve(null) : c?.state === "complete" ? Promise.resolve("lane") : this.alone(inMain);
  }
}
