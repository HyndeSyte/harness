// The one way into main (RELEASING.md "The lane"): his Ship taps' landings (merge.ts land) and the lane (lane.ts) take
// turns here, so two never run at once, and none starts while the other has a change under way.
//
// The lane's switch is off, and nothing here turns it on yet: the card for his tap comes in the next piece. While it has
// never been on, a tap lands exactly as before. While it is on:
//   - a tapped change that installs nothing (NOTHING_INSTALLED) and whose newest review stands (reviewStands) goes
//     through the lane. Every other tapped change lands as before;
//   - nothing lands while an earlier landing's install is open (openInstall);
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
import { changedIn, land, laneMade, type Landed, type Landing, type MergeDeps } from "./merge";

export const SCOPE = 1;
export const GO_MS = 2 * 3_600_000;                // as long as a Ship tap lands (core.ts LANDING_TRY_MS)
export const INSTALL_MS = 35 * 60_000;             // the design's 20 minutes to install and 15 to watch
const TURN_MS = 16 * 60_000;                       // a tap that had to wait is tried again within 15 minutes (core.ts)
const OFF = "the lane was switched off before it landed", OVER = "his Ship tap was over 2 hours old";

// His switch: a file of root's, in /data/link (0700). Missing, unreadable, or for another scope: off.
export interface Switch { on: () => boolean; set: (on: boolean) => void }
export function laneSwitch(file: string, now: () => number): Switch {
  return {
    on: () => { try { const j = JSON.parse(readFileSync(file, "utf8")); return j?.on === true && j.scope === SCOPE; } catch { return false; } },
    set: (on) => writeSynced(file, JSON.stringify({ on, scope: SCOPE, at: now() })),
  };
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

// A landing that gave a Ship token for an install: the token's id in the Ship passes.
export interface Installing { pr: string; head: string; at: number; pass: string }
// Why nothing may land yet: an install one of them opened hasn't ended. It ends when its Ship run is refused, or
// INSTALL_MS after the run was asked for (nothing says sooner that it is done); one never asked for, when its token is
// over or a Stop voids it. passes null: they can't be read, so any that may be open is.
export function openInstall(list: readonly Installing[], passes: readonly { id: string; state: string; at: number }[] | null, stop: StopState,
  now: number, but?: { pr: string; head: string }): string | null {
  const open = list.some((x) => {
    if (but && x.pr === but.pr && x.head === but.head) return false;
    const run = passes?.find((p) => p.id === x.pass);
    if (run) return run.state !== "refused" && now - run.at < INSTALL_MS;
    return now - x.at < GO_MS + (passes ? 0 : INSTALL_MS) && !(passes && stop.at !== null && stop.at > x.at);
  });
  return open ? "the change before it is still being installed" : null;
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
  installing: (but?: { pr: string; head: string }) => string | null;   // openInstall, now
}
const no = (why: string, again = false): Landed => ({ ok: false, why, again });

// One per link, for as long as it runs.
export class LandingPath {
  private lane: Lane;
  private line: Promise<unknown> = Promise.resolve();
  private turned = new Map<string, number>();      // taps that had to wait, and when: the lane starts nothing new ahead of them
  constructor(private d: PathDeps) {
    this.lane = new Lane({ ...d.git, file: d.file, now: d.now, log: d.log, review: d.review, tell: d.tell, stopped: () => d.stop().stopped,
      voided: (since) => { const s = d.stop(); return s.stopped || (s.at !== null && s.at > since) ? STOP : !this.on() ? OFF : d.now() - since >= GO_MS ? OVER : false; },
      admit: () => {
        for (const [k, at] of this.turned) if (d.now() - at >= TURN_MS) this.turned.delete(k);
        return this.turned.size ? "another Ship tap goes first" : d.installing();
      } }, true);
  }
  private on(): boolean { return this.d.cut && this.d.sw.on(); }
  // Without the cut-off the lane never moves, so its record then holds back no tap.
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
  tap(l: Landing & { tapped: number; address: string }, stopped: () => boolean): Promise<Landed> {
    return this.alone(async () => {
      const on = this.on(), all = this.changes(), key = `${l.repo}#${l.pr}`;
      const direct = () => land({ ...this.d.git, stopped }, { repo: l.repo, pr: l.pr, head: l.head, ...(l.reviewed ? { reviewed: l.reviewed } : {}) });
      // Switched off, a damaged record keeps no tap from landing as before: the lane moves nothing on one either.
      if (!all) return on ? no("the record of what is landing can't be read", true) : direct();
      this.turned.delete(key);
      const open = all.filter((c) => c.state in WHERE), mine = open.find((c) => this.is(c, l)) ?? all.findLast((c) => this.is(c, l) && (c.state === "complete" || c.since === l.tapped));
      if (mine) return this.outcome(mine);
      if (stopped()) return { ok: false, why: "everything is stopped", again: false, stopped: true };
      if (open.some((c) => c.pr === l.pr && c.repo === l.repo)) return no("an earlier version of it is still in line", true);
      if (on && !l.reviewed && this.d.review(l.repo, l.pr, l.head) === true) {
        const paths = await changedIn(this.d.git, l);
        // One the lane handed back three times (parked) lands as before, on this tap, if it can.
        if (paths?.length && paths.every((p) => NOTHING_INSTALLED.test(p)) && this.lane.join({ repo: l.repo, pr: l.pr, head: l.head, since: l.tapped }).ok) {
          void this.tick().catch((e) => this.d.log(`the lane hit an error: ${String(e).slice(0, 120)}`));
          return no(WHERE.waiting, true);
        }
      }
      // dark: a push of the lane's to main that GitHub can't account for yet (lane.ts landedLate).
      const wait = open.some((c) => c.state !== "waiting") || all.some((c) => c.dark) ? "another change is landing" : on ? this.d.installing({ pr: l.address, head: l.head }) : null;
      if (!wait) return direct();
      this.turned.set(key, this.d.now());
      return no(wait, true);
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

  // Whether the lane may have moved main to that head: a Stop then can't say nothing of it landed.
  has(l: Landing): boolean {
    return !!this.changes()?.some((c) => this.is(c, l) && ["landing", "landed", "returning", "complete"].includes(c.state));
  }

  // Whether that head is in main now, for a tap whose time is up: "lane", it went through the lane; null: it can't be told
  // yet, as while the lane still has it.
  landed(l: Landing, inMain: () => Promise<boolean | null>): Promise<boolean | "lane" | null> {
    const c = this.changes()?.findLast((x) => this.is(x, l));
    return c && c.state in WHERE ? Promise.resolve(null) : c?.state === "complete" ? Promise.resolve("lane") : this.alone(inMain);
  }
}
