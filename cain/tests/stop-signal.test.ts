// Cain 0.21.0: the session stop signal (probe/core.ts stopJudge, probe/main.ts runPass, notice.sh group
// "stuck"). A fake clock drives every case: the probe's pass takes its time as `now`, and nothing here
// sleeps. When his session stops on a usage limit, the owner's phone and chat hear it within 30 minutes; a
// frozen one is started fresh first, quietly (0.25.2), and told only if that didn't bring him back. It
// clears only when he answers a liveness check asked after the raise, out loud only if it was told.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
// Room for a busy CI runner: these tests run real processes, and the image test builds beside them, so one that
// takes 3 to 4.6 s alone can pass bun's 5 s default (one took 5.2 s). 30 seconds is room, not a wait.
setDefaultTimeout(30_000);
import { closeSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ANSWER_S, ASK_EVERY_S, askStale, FRESH_GAP_S, FRESH_WAIT_S, HEAL_MAX_S, HEAL_PASS_S, HEALS_DAY_S, healsLine, HOLD_MAX_S, LIMIT_PATTERNS, limitHint, SAY_TRIES, TAKE_WORST_S, TAKEN_EXPIRE_S, TAKEN_NOSTART_S, SLACK_S, limitInTranscript, limitOnScreen, localTime, PASS_EVERY_S, stopExcused, stopJudge, STOP_BOUND_S, toolLive,
} from "../rootfs/opt/cain/probe/core";
import { type Faults, flockCheck, flockLoad, freshDone, freshLockTry, freshTake, markAsked, ownLibcs, paths, readStuck, restOf, runPass, transcriptTail, TX_ENTRIES, TX_MS, withFreshLock, type PassDeps } from "../rootfs/opt/cain/probe/main";

const TZ = "America/New_York";
const T = localTime(2026, 11, 20, 10, 0, TZ);
const ROOT = join(import.meta.dir, "..");
const NOTICE = join(ROOT, "rootfs/opt/cain/notice.sh");
const box = "─".repeat(20);
// Screens as prompt-state.sh and screenOf read them.
const READY = `● Done.\n${box}\n> \n${box}\n? for shortcuts\n`;
const LIMIT_SCREEN = `● Working on it.\n  ⎿  5-hour limit reached ∙ resets 3pm\n${box}\n> \n${box}\n? for shortcuts\n`;
const working = (s: number) => `● Reading files\n✻ Working… (${s}s · ↓ 1.2k tokens · esc to interrupt)\n`;
const LIMIT_ENTRY = JSON.stringify({ type: "assistant", uuid: "u-limit-1", isApiErrorMessage: true, timestamp: "2026-11-20T15:00:00Z",
  message: { model: "<synthetic>", role: "assistant", content: [{ type: "text", text: "Claude AI usage limit reached|1795700000" }] } });
const REAL_ENTRY = (n: number) => JSON.stringify({ type: "assistant", uuid: `u-${n}`, message: { model: "claude", role: "assistant", content: [{ type: "text", text: "probe answered" }] } });

type View = { capture: string; prompt: string; screen: "ready" | "working" | "other" | "signin" };
// A world: the probe's folders, a session that answers or not, a screen and a transcript, all set by the test.
function world() {
  const dir = mkdtempSync(join(tmpdir(), "stop-"));
  const p = paths({ PROBE_DIR: join(dir, "probe"), PROBE_RUN: join(dir, "run"), CHECKIN_DELIVERED: join(dir, "delivered"), PROBE_GATEWAY: join(dir, "gw"), PROBE_MODE_FILE: join(dir, "mode") });
  writeFileSync(p.mode, "own\n");                                 // as the run script leaves it (restOf)
  const notices: string[][] = [];
  const w = {
    dir, p, notices, now: T, mode: "own", answers: true, transcript: "" as string, wrote: undefined as number | undefined, tmux: true, capture: true, code: 0,
    view: { capture: READY, prompt: "ready", screen: "ready" } as View,
    // The run script's loop (services.d/cain/run, the fresh_for block): 10 seconds after each pass it takes
    // the fresh mark, and for "end" ends the run, confirms it, and starts a new run 20 seconds later.
    // takes: what each take said; runs: how many runs started (the first included).
    toldAt: null as number | null, runner: true, takes: [] as string[], runs: 1, nextRun: 0, between: undefined as undefined | (() => void),
    typed: undefined as number | undefined, usage: undefined as undefined | PassDeps["usage"], fails: 0, say: undefined as undefined | ((line: string) => number),
    // Round 3: notice.sh itself (a real run of it) in place of the fake, and a ping the test settles.
    real: undefined as undefined | ((...a: string[]) => number), ping: undefined as undefined | (() => Promise<boolean>),
    // A removal or a write made to fail, handed in through the pass's and the take's own dependencies.
    faults: {} as Faults,
    // One 5 minute pass at w.now: a live session answers an ask left for it (the broker's mark).
    // quick: the look between two of them while a fresh start is under way (restOf).
    async pass(at = w.now, quick = false) {
      w.now = at;
      writeFileSync(join(dir, "delivered"), `${w.typed ?? at - 60}\n`);
      writeFileSync(join(dir, "gw"), `connected ${at - 20}\n`);
      const d: PassDeps = {
        p, now: at, quick, usage: w.usage, tz: TZ, mode: w.mode, plugin: () => true, tmux: () => w.tmux, screen: () => w.capture ? w.view.screen as any : "other",
        view: () => w.capture ? { capture: w.view.capture, prompt: w.view.prompt } : null,
        transcript: () => w.tx(),
        between: w.between, faults: w.faults, ping: w.ping ?? (async () => true), notice: (...a) => {
          notices.push(a);
          if (a[0] === "tell") w.toldAt = at;
          if (w.real) return w.real(...a);
          if (a[0] === "say" && w.say) return w.say(a[1]);
          if (!(a[0] === "tell" || a[0] === "say" || (a[0] === "clear" && a[1] === "stuck"))) return 0;
          if (w.fails > 0) { w.fails--; return 1; }                 // fails, then goes through
          return w.code;
        },
      };
      const r = await runPass(d);
      if (w.answers && existsSync(p.ask)) { writeFileSync(p.answered, `${at + 30}\n`); rmSync(p.ask); }
      if (w.runner && existsSync(p.fresh)) w.take(at + 10);
      return r;
    },
    take(at: number) {
      const id = JSON.parse(readFileSync(p.session, "utf8")).id as string;
      const out = freshTake(p, at, id, w.mode, w.io());
      w.takes.push(out);
      if (out.startsWith("end ")) {
        markAsked(p, id);
        freshDone(p, at + 5, id, out.slice(4));
        rmSync(p.asked, { force: true });
        w.runs++;
        w.session((w.nextRun++ % 16).toString(16).repeat(16), at + 20);
      }
      return out;
    },
    // What fresh-take reads again right before it answers: his screen and his transcript, as the pass does.
    io: () => ({ view: () => w.capture ? { capture: w.view.capture, prompt: w.view.prompt } : null,
      transcript: () => w.tx(), faults: w.faults }),
    // wrote: the file's own time, last in its sig (transcriptTail).
    tx: () => w.transcript ? { sig: w.wrote === undefined ? w.transcript : `x.jsonl ${w.transcript.length} ${w.wrote * 1000}`, tail: w.transcript } : null,
    tells: () => notices.filter((n) => n[0] === "tell" && (n[1] === "usage-limit" || n[1].startsWith("frozen"))),
    clears: () => notices.filter((n) => n[0] === "clear" && n[1] === "stuck"),
    // The stop's state as the probe reads it: the fallback when stuck.json couldn't be written (round 2, 8).
    stuck: () => readStuck(p),
    raised: () => readStuck(p).raised !== undefined,
    // His session's current run as root (session.json), as the run script records it.
    session(id: string, at: number) { mkdirSync(p.run, { recursive: true, mode: 0o700 }); writeFileSync(p.session, JSON.stringify({ id, at })); },
    fresh: () => existsSync(join(p.run, "fresh")) ? readFileSync(join(p.run, "fresh"), "utf8").trim() : null,
  };
  w.session("e".repeat(16), T - 600);
  return w;
}

// The fresh lock is free: taken and let go at once (the kernel lock, round 2, D; its file stays).
function lockFree(w: ReturnType<typeof world>): boolean {
  const fd = freshLockTry(w.p);
  if (fd === null) return false;
  closeSync(fd);
  return true;
}
// Passes every 5 minutes from `from` until `until` (inclusive), with an optional change before each.
async function run(w: ReturnType<typeof world>, from: number, until: number, each?: (t: number) => void) {
  for (let t = from; t <= until; t += PASS_EVERY_S) await step(w, t, each);
}
// The pass at `t`, and the App's own rest before it (the quick looks while a fresh start is under way).
async function step(w: ReturnType<typeof world>, t: number, each?: (t: number) => void) {
  let at = w.now;
  if (at < t && at >= t - PASS_EVERY_S) await restOf(w.p, async () => { if (at < t) await w.pass(at, true); }, async (ms) => { at += ms / 1000; });
  each?.(t);
  await w.pass(t);
}
// The first pass at which a stop was raised (told, or healed quietly), from `from` on, or null.
async function toldAt(w: ReturnType<typeof world>, from: number, until: number, each?: (t: number) => void): Promise<number | null> {
  for (let t = from; t <= until; t += PASS_EVERY_S) { await step(w, t, each); if (w.tells().length || w.raised()) return t; }
  return null;
}
// The steps' own deadlines, judged alone: his last sign of life moved to the raise, so the 30 minutes come after them.
function fromRaise(w: ReturnType<typeof world>) {
  const st = w.stuck();
  writeFileSync(w.p.stuck, JSON.stringify({ ...st, life: st.at }));
}
// A transcript entry: a tool call (no result yet) started at `at`.
const toolCall = (at: number, id = "toolu_1") => JSON.stringify({ type: "assistant", timestamp: new Date(at * 1000).toISOString(),
  message: { model: "claude", role: "assistant", content: [{ type: "tool_use", id, name: "Bash", input: {} }] } });

describe("the bound: ask, deadline and one pass add up to at most 30 minutes", () => {
  test("the constants, in one place, and their sum", () => {
    expect(ASK_EVERY_S).toBe(15 * 60);
    expect(ANSWER_S).toBe(10 * 60);
    expect(PASS_EVERY_S).toBe(5 * 60);
    expect(STOP_BOUND_S).toBe(ASK_EVERY_S + ANSWER_S + PASS_EVERY_S);
    expect(STOP_BOUND_S).toBeLessThanOrEqual(30 * 60);
    expect(HOLD_MAX_S - PASS_EVERY_S / 2 + PASS_EVERY_S + 1).toBeLessThanOrEqual(STOP_BOUND_S);   // the cap's worst pass, with jitter
    const core = readFileSync(join(ROOT, "rootfs/opt/cain/probe/core.ts"), "utf8");
    expect(core).toContain("15 + 10 + 5 = 30 minutes");
  });
  test("frozen at any moment between two passes is raised within 30 minutes of the freeze, and healed quietly", async () => {
    for (let off = 0; off < ASK_EVERY_S; off += 60) {
      const w = world();
      w.runner = false;
      await w.pass(T);                                         // the first ask, answered
      const freeze = T + PASS_EVERY_S + off;
      const told = await toldAt(w, T + PASS_EVERY_S, T + 4 * 3600, (t) => { w.answers = t < freeze; });
      expect([off, told !== null && told - freeze <= 30 * 60]).toEqual([off, true]);
      expect(w.tells()).toEqual([]);
      const st = w.stuck();
      expect(st).toMatchObject({ raised: "frozen", told: false, fresh: told, freshRun: "e".repeat(16) });
      expect(st.freshAt).toBeUndefined();                     // the hour runs from a confirmed restart only
      // The run script's mark names this run and the pass that asked, with its time.
      expect(w.fresh()!.split(" ").slice(0, 3)).toEqual(["e".repeat(16), st.freshPass, String(told)]);
    }
  });
  test("with 1 second of jitter on every pass, early or late, the bound still holds", async () => {
    for (const jit of [(k: number) => (k % 3) - 1, (k: number) => (k % 2 ? 1 : -1), () => 1, () => -1]) {
      for (let off = 0; off < ASK_EVERY_S; off += 60) {
        const w = world();
        const freeze = T + PASS_EVERY_S + off;
        let told: number | null = null;
        for (let k = 0; k < 60 && told === null; k++) {
          const t = T + k * PASS_EVERY_S + jit(k);
          w.answers = t < freeze;
          await w.pass(t);
          if (w.raised()) told = t;
        }
        expect([off, told !== null && told - freeze <= 30 * 60]).toEqual([off, true]);
      }
    }
  }, 120_000);
  test("a limit is told on the pass that first sees it: at most one pass after it shows", async () => {
    const w = world();
    await run(w, T, T + 600);
    expect(w.tells()).toEqual([]);
    w.view = { capture: LIMIT_SCREEN, prompt: "ready", screen: "ready" };
    await w.pass(T + 900);
    expect(w.tells()).toEqual([["tell", "usage-limit", "seen on his screen"]]);
  });
});

describe("every excuse is capped, and his screen moving is never progress (round 1, point 1)", () => {
  test("a working screen whose only change is Claude Code's timer is frozen in time", async () => {
    const w = world();
    w.transcript = REAL_ENTRY(1) + "\n";
    await w.pass(T);                                                    // asked and answered at T
    w.answers = false;                                                  // frozen mid-turn: the timer still ticks
    const told = await toldAt(w, T + 300, T + 4 * 3600, (t) => { w.view = { capture: working(t - T), prompt: "other", screen: "working" }; });
    expect(told).not.toBeNull();
    expect(told! - T).toBeLessThanOrEqual(STOP_BOUND_S);
    expect(w.tells()).toEqual([]);
    expect(w.stuck().raised).toBe("frozen");
  });
  test("a dialog and a draft that never clear both raise by a fixed time, told as before and never started fresh (0.25.2 round 1)", async () => {
    for (const prompt of ["dialog", "draft\nhalf a sentence"]) {
      const w = world();
      await w.pass(T);                                                  // asked and answered at T
      w.answers = false;
      w.view = { capture: `Do you want to proceed?\n❯ 1. Yes\n  2. No\nEsc to cancel\n`, prompt, screen: "other" };
      const told = await toldAt(w, T + 300, T + 4 * 3600);
      expect([prompt, told !== null && told - T <= STOP_BOUND_S]).toEqual([prompt, true]);
      // The expired hold alerts at once, as before 0.25.2, and writes no fresh mark: nothing is ended.
      expect([prompt, w.tells()]).toEqual([prompt, [["tell", "frozen", "no answer and no change in his session for 24 minutes"]]]);
      expect([prompt, w.stuck().raised, w.stuck().told, w.stuck().fresh, w.fresh(), w.takes, w.runs]).toEqual([prompt, "frozen", true, undefined, null, [], 1]);
      await run(w, told! + 300, told! + 3 * 3600);
      expect([prompt, w.tells().length, w.fresh(), w.runs]).toEqual([prompt, 1, null, 1]);
    }
  });
  test("excused: a draft or a dialog, or a turn whose transcript moves or whose tool runs; never the screen alone", () => {
    expect(stopExcused("other", "draft\nx", false)).toBe(true);
    expect(stopExcused("other", "dialog", false)).toBe(true);
    expect(stopExcused("working", "other", true)).toBe(true);
    expect(stopExcused("working", "other", false)).toBe(false);
    expect(stopExcused("ready", "ready", true)).toBe(false);
  });
  test("a long working turn whose transcript keeps growing: no alarm for hours", async () => {
    const w = world();
    w.answers = false;
    await w.pass(T);
    await run(w, T + 300, T + 3 * 3600, (t) => { w.view = { capture: working(t - T), prompt: "other", screen: "working" }; w.transcript = `${REAL_ENTRY(t)}\n`; });
    expect(w.tells()).toEqual([]);
  });
});

describe("a usage limit (point 2: only Claude Code's own line, or corroborated)", () => {
  test("on his screen: raised at once, once, and held while it stays", async () => {
    const w = world();
    w.view = { capture: LIMIT_SCREEN, prompt: "ready", screen: "ready" };
    w.answers = false;
    await run(w, T, T + 3600);
    expect(w.tells()).toEqual([["tell", "usage-limit", "seen on his screen"]]);
    expect(w.stuck().raised).toBe("usage-limit");
    expect(w.clears()).toEqual([]);
  });
  test("the limit's words in a code block, a diff or a chat message raise nothing", async () => {
    const quoted = [
      `● Here is the log:\n  \`\`\`\n  5-hour limit reached ∙ resets 3pm\n  Claude AI usage limit reached|1795700000\n  \`\`\`\n${box}\n> \n${box}\n`,
      `● Update(notice.sh)\n  ⎿  Updated notice.sh with 1 addition\n     12 +  You've hit your limit · resets 3pm\n     13    done\n${box}\n> \n${box}\n`,
      `> Did you hit the weekly limit reached ∙ resets Mon 9am thing again?\n● No, all good.\n${box}\n> \n${box}\n`,
    ];
    for (const capture of quoted) {
      expect(limitOnScreen(capture)).toBeNull();
      const w = world();
      w.view = { capture, prompt: "ready", screen: "ready" };
      await run(w, T, T + 2 * 3600);
      expect([capture.slice(0, 20), w.tells()]).toEqual([capture.slice(0, 20), []]);
    }
  });
  test("the words on a line of their own without Claude Code's mark, and the next ask unanswered: told as the limit", async () => {
    const w = world();
    await w.pass(T);
    w.answers = false;
    w.view = { capture: `  5-hour limit reached ∙ resets 3pm\n${box}\n> \n${box}\n`, prompt: "ready", screen: "ready" };
    await run(w, T + 300, T + 1800);
    expect([w.tells().map((n) => n[1]), w.runs]).toEqual([["usage-limit"], 1]);
  });
  // (0.35.11) What Claude Code 2.1.317 says. HARD: he can't work on; SOFT: another model, or paid use, may.
  const HARD = ["You've hit your 5-hour limit · resets 3pm (America/New_York)", "You’ve hit your 5-hour limit · resets 3pm · progress saved", "You've hit your weekly limit · resets Mon at 9am"];
  const SOFT = ["You've hit your Opus limit · resets Mon at 9am", "You've hit your Sonnet limit · resets 3pm", "You've reached your Fable limit.", "You've hit your monthly spend limit.",
    "You've hit your channel's monthly spend limit.", "You’ve hit your team’s shared budget. /model to switch models.", "You're out of usage credits. /model to switch models.", "Usage limit reached · limit resets 3pm"];
  const NEITHER = ["You've hit your fast limit · resets in 5m", "Fable limit reached · continuing on Opus uses usage credits", "Now using usage credits for Opus · Your Opus limit resets 3pm",
    "5-hour limit reset · next reset available Mon", "Fast mode disabled · Out of usage credits"];
  const QUOTED = ["← discord · owner: it said You've hit your 5-hour limit · resets 3pm", "> You've hit your 5-hour limit · resets 3pm", "❯ You've hit your 5-hour limit · resets 3pm", "│ > You've hit your 5-hour limit · resets 3pm │", "● You've hit your Opus limit · resets 3pm, says the mail.",
    "● The mail says \"You've hit your 5-hour limit · resets 3pm\" and \"You're out of usage credits\".", "  ⎿  Read mail.txt: You've hit your 5-hour limit · resets 3pm",
    "  ⎿  Read mail.txt: You've reached your Fable limit.", "     You've reached your Fable limit."];
  const under = (s: string) => `● Working on it.\n  ⎿  ${s}\n${box}\n> \n${box}\n`;
  const plain = (s: string) => `${s}\n${box}\n> \n${box}\n`;
  const entry = (text: string, error = true) => JSON.stringify({ type: "assistant", uuid: "u-x", ...(error ? { isApiErrorMessage: true } : {}), message: { model: error ? "<synthetic>" : "claude", content: [{ type: "text", text }] } });
  test("0.35.11. the program's own words: the 5-hour limit raises, a limit another model may work past only hints, the rest and quotes are nothing", () => {
    const reads = (s: string) => [s, limitOnScreen(under(s)) !== null, limitInTranscript(entry(s)) !== null, limitHint(under(s)), limitHint(plain(""), entry(s))];
    for (const s of HARD) expect(reads(s)).toEqual([s, true, true, true, false]);
    for (const s of SOFT) expect(reads(s)).toEqual([s, false, false, true, true]);
    for (const s of NEITHER) expect(reads(s)).toEqual([s, false, false, false, false]);
    for (const s of QUOTED) expect([s, limitOnScreen(plain(s)), limitHint(plain(s))]).toEqual([s, null, false]);
    // Drawn another way, without its mark: a hint, no raise.
    for (const m of ["", "│ ", "● ", "• ", "│ ● "]) expect([m, limitOnScreen(plain(`${m}${HARD[0]}`)), limitHint(plain(`${m}${HARD[0]}`))]).toEqual([m, null, true]);
    for (const s of [...HARD, ...SOFT]) {                               // his own words, no error entry; an error entry he worked past
      expect([s, limitInTranscript(entry(s, false)), limitHint("", entry(s, false))]).toEqual([s, null, false]);
      expect([s, limitInTranscript(`${entry(s)}\n${REAL_ENTRY(2)}`), limitHint("", `${entry(s)}\n${REAL_ENTRY(2)}`)]).toEqual([s, null, false]);
    }
  });
  test("0.35.11. the 5-hour limit is told on the pass that sees it, on his screen or in his transcript, with no fresh start", async () => {
    for (const where of ["screen", "transcript"]) {
      const w = world();
      await w.pass(T);
      w.answers = false;
      if (where === "screen") w.view = { capture: under(HARD[0]), prompt: "ready", screen: "ready" }; else w.transcript = `${entry(HARD[0])}\n`;
      await w.pass(T + 300);
      expect([where, w.tells().map((n) => n[1])]).toEqual([where, ["usage-limit"]]);
      await run(w, T + 600, T + 3600);
      expect([where, w.tells().length, w.runs]).toEqual([where, 1, 1]);
    }
  });
  test("0.35.11. one model's limit: nothing while he answers on another; unanswered, told as the limit with no fresh start", async () => {
    for (const where of ["screen", "transcript"]) for (const answers of [true, false]) {
      const w = world();
      await w.pass(T);
      w.answers = answers;
      if (where === "screen") w.view = { capture: under(SOFT[0]), prompt: "ready", screen: "ready" }; else w.transcript = `${entry(SOFT[0])}\n`;
      const told = await toldAt(w, T + 300, T + 3600);
      expect([where, answers, w.tells().map((n) => n[1]), w.runs, told]).toEqual([where, answers, answers ? [] : ["usage-limit"], 1, answers ? null : T + 1500]);
    }
  });
  test("0.35.11. a quoted limit and an unanswered ask: a freeze, started fresh, never told as the limit", async () => {
    for (const s of QUOTED) {
      const w = world();
      await w.pass(T);
      w.answers = false;
      w.view = { capture: plain(s), prompt: "ready", screen: "ready" };
      await run(w, T + 300, T + 3600);
      expect([s, w.runs, w.tells().map((n) => n[1])]).toEqual([s, 2, ["frozen-unhealed"]]);
    }
  });
  test("in the active session's transcript: Claude Code's own error entry as the last assistant entry raises it", async () => {
    const w = world();
    w.transcript = [REAL_ENTRY(1), LIMIT_ENTRY].join("\n") + "\n";
    await w.pass(T);
    expect(w.tells()).toEqual([["tell", "usage-limit", "seen in his session's transcript"]]);
  });
  test("raised during a planned restart too: the App's own stopped mode and the old way don't hold it", async () => {
    for (const mode of ["none", "old"]) {
      const w = world();
      w.mode = mode;
      w.view = { capture: LIMIT_SCREEN, prompt: "other", screen: "other" };
      await w.pass(T);
      expect([mode, w.tells().map((n) => n[1])]).toEqual([mode, ["usage-limit"]]);
    }
  });
  test("the patterns: Claude Code's known wordings on its own line, and nothing of his own prose", () => {
    expect(LIMIT_PATTERNS.length).toBeGreaterThan(0);
    for (const s of ["  ⎿  Claude AI usage limit reached|1795700000", "  ⎿  Claude usage limit reached. Your limit will reset at 3pm (America/New_York).",
      "  ⎿  5-hour limit reached ∙ resets 3pm", "  ⎿  Weekly limit reached ∙ resets Mon 9am", "  ⎿  You've hit your limit · resets 3pm",
      "  1. Stop and wait for limit to reset"]) expect([s, limitOnScreen(`x\n${s}\n`) !== null]).toEqual([s, true]);
    for (const s of ["The usage guard holds other work below its floor.", "I'll check the weekly limit later.", "rate limit on the store's catalog",
      "5-hour limit reached ∙ resets 3pm", "  ⎿  grep found: 5-hour limit reached in notes.md"])
      expect([s, limitOnScreen(`${s}\n`)]).toEqual([s, null]);
    expect(limitInTranscript(JSON.stringify({ type: "assistant", message: { model: "claude", content: [{ type: "text", text: "Claude AI usage limit reached" }] } }))).toBeNull();
    expect(limitInTranscript([LIMIT_ENTRY, REAL_ENTRY(2)].join("\n"))).toBeNull();
  });
});

describe("a long tool run (point 3)", () => {
  test("a 20 minute static working screen with a live tool raises nothing", async () => {
    const w = world();
    w.transcript = REAL_ENTRY(1) + "\n";
    await w.pass(T);                                                    // asked and answered at T
    const still = { capture: working(42), prompt: "other", screen: "working" as const };
    w.transcript = `${REAL_ENTRY(1)}\n${toolCall(T + 60)}\n`;             // the tool starts at T + 60 and runs 20 minutes
    await run(w, T + 300, T + 3 * 3600, (t) => {
      const busy = t < T + 60 + 20 * 60;
      w.answers = !busy;
      w.view = busy ? still : { capture: READY, prompt: "ready", screen: "ready" };
      if (!busy) w.transcript = `${REAL_ENTRY(1)}\n${toolCall(T + 60)}\n${REAL_ENTRY(2)}\n`;
    });
    expect(w.tells()).toEqual([]);
  });
  test("a hung turn with the same static screen still raises in time", async () => {
    const w = world();
    w.transcript = REAL_ENTRY(1) + "\n";
    await w.pass(T);
    w.answers = false;
    w.view = { capture: working(42), prompt: "other", screen: "working" };
    w.transcript = `${REAL_ENTRY(1)}\n${toolCall(T + 60)}\n`;
    const told = await toldAt(w, T + 300, T + 4 * 3600);
    expect(told).not.toBeNull();
    expect(told! - (T + 60)).toBeLessThanOrEqual(STOP_BOUND_S);
  });
  test("a tool runs while its call has no result, inside its own bound", () => {
    expect(toolLive(toolCall(T), T + 60)).toBe(true);
    expect(toolLive(toolCall(T), T + HOLD_MAX_S)).toBe(false);
    const result = JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_1" }] } });
    expect(toolLive(`${toolCall(T)}\n${result}\n`, T + 60)).toBe(false);
    expect(toolLive("", T)).toBe(false);
  });
});

describe("restarts (point 5)", () => {
  test("no frozen judgement during a planned restart; an ask made before it is dropped", async () => {
    const w = world();
    writeFileSync(join(w.dir, "x"), "");
    await w.pass(T);                                                    // asked and answered
    w.answers = false;
    await w.pass(T + 900);                                              // asked, never answered by this run
    writeFileSync(w.p.session, JSON.stringify({ id: "c".repeat(16), at: T - 100 }));
    writeFileSync(w.p.asked, `${"c".repeat(16)}\n`);                     // the run script asked his session to stop
    await run(w, T + 1200, T + 3000);                                   // a slow restart
    expect(w.tells()).toEqual([]);
    rmSync(w.p.asked);
    writeFileSync(w.p.session, JSON.stringify({ id: "d".repeat(16), at: T + 3100 }));   // the new run
    w.answers = true;
    await run(w, T + 3300, T + 6000);
    expect(w.tells()).toEqual([]);
  });
  test("a restart during a stop neither raises again nor clears: state is root's, in the probe's folder", async () => {
    const w = world();
    w.answers = false;
    w.runner = false;
    await run(w, T, T + 600);
    expect(w.stuck()).toMatchObject({ raised: "frozen", fresh: T + 600 });
    // The container restarts (its /run is gone, the run script's confirmation with it) and a new run of
    // his session starts at T + 1000: the restart is confirmed by that run's start.
    rmSync(w.p.run, { recursive: true, force: true });
    mkdirSync(w.p.run, { recursive: true, mode: 0o700 });
    writeFileSync(w.p.session, JSON.stringify({ id: "a".repeat(16), at: T + 1000 }));
    await run(w, T + 1200, T + 1500);
    expect(w.tells()).toEqual([]);
    expect(w.clears()).toEqual([]);
    expect(w.stuck()).toMatchObject({ raised: "frozen", at: T + 600, restarted: T + 1000, freshAt: T + 1000 });
    // 30 minutes from his last sign of life and still no answer: told once, whatever the restarts since.
    await run(w, T + 1800, T + 4800);
    expect(w.tells()).toEqual([["tell", "frozen-unhealed", "no sign of life for 29 minutes"]]);
    expect(w.toldAt! - T).toBeLessThanOrEqual(STOP_BOUND_S);
    expect(w.stuck()).toMatchObject({ raised: "frozen", told: true });
  });
  test("a session restart with an ask still open asks again instead of raising", async () => {
    const w = world();
    w.answers = false;
    await w.pass(T);
    writeFileSync(w.p.session, JSON.stringify({ id: "b".repeat(16), at: T + 200 }));
    w.answers = true;
    await run(w, T + 300, T + 3600);
    expect(w.tells()).toEqual([]);
  });
});

describe("while raised (point 6)", () => {
  test("the week's allowance: 80 percent is told, then the limit when his session meets it; nothing of the usage while that stands", async () => {
    const w = world(), pushes = () => w.notices.filter((n) => n[0] === "tell").map((n) => n[1]);
    let used = 97;
    w.usage = () => ({ used, resets: T + 86400, at: w.now });
    await w.pass(T);
    used = 100; w.answers = false;
    w.view = { capture: LIMIT_SCREEN, prompt: "ready", screen: "ready" };
    await run(w, T + 300, T + 3600);
    expect(pushes()).toEqual(["usage-most", "usage-limit"]);
    // He resets it: Cain answers, and once the count is seen anew, one line. Nothing is raised again.
    used = 0; w.answers = true; w.view = { capture: READY, prompt: "ready", screen: "ready" };
    await run(w, T + 3900, T + 9000);
    expect([pushes().length, w.notices.filter((n) => n[0] === "clear").map((n) => n[1])]).toEqual([2, ["stuck", "usage"]]);
    // Stopped on a limit before any 80 was seen: that one alarm.
    const v = world();
    v.usage = () => ({ used: 100, resets: T + 86400, at: v.now });
    v.view = { capture: LIMIT_SCREEN, prompt: "ready", screen: "ready" }; v.answers = false;
    await run(v, T, T + 7200);
    expect(v.notices.filter((n) => n[0] === "tell").map((n) => n[1])).toEqual(["usage-limit"]);
  });
  test("frozen is upgraded once to usage-limit when the limit shows, and only once", async () => {
    const w = world();
    w.answers = false;
    await run(w, T, T + 900);
    w.view = { capture: LIMIT_SCREEN, prompt: "ready", screen: "ready" };
    await run(w, T + 1200, T + 3600);
    expect(w.tells().map((n) => n[1])).toEqual(["usage-limit"]);    // the quiet freeze, then the limit, told
    expect(w.stuck()).toMatchObject({ raised: "usage-limit", up: true, told: true });
  });
  test("a raised stop is asked every 15 minutes whatever excuses him, and clears when he answers", async () => {
    const w = world();
    w.answers = false;
    await run(w, T, T + 600);                                           // frozen at T + 600
    w.view = { capture: "Allow this?\nEsc to cancel\n", prompt: "dialog", screen: "other" };
    const asks: number[] = [];
    for (let t = T + 900; t <= T + 3600; t += PASS_EVERY_S) { await w.pass(t); if (existsSync(w.p.ask)) { asks.push(t); rmSync(w.p.ask); } }
    expect(asks).toEqual([T + 900, T + 1800, T + 2700, T + 3600]);
    w.answers = true;
    await run(w, T + 3900, T + 4800);
    expect(w.clears()).toEqual([["clear", "stuck"]]);
  });
  test("frozen and usage-limit have the same rank in notice.sh", () => {
    const n = readFileSync(NOTICE, "utf8");
    const line = n.split("\n").find((l) => l.includes("held|switch-restart|session|"))!;
    expect(line).toContain("|usage-limit|frozen|frozen-unhealed|frozen-again|frozen-tried|frozen-nostart) echo 1");
    expect(n).toContain("usage-limit|frozen|frozen-unhealed|frozen-again|frozen-tried|frozen-nostart) echo stuck");
  });
});

describe("the stop state is kept only on notice.sh's exit 0 (point 7)", () => {
  test("exit 1 keeps nothing, and the next pass tells it again", async () => {
    const w = world();
    w.answers = false;
    w.code = 1;
    w.view = { capture: LIMIT_SCREEN, prompt: "ready", screen: "ready" };
    await w.pass(T);
    expect(w.tells().length).toBe(1);
    expect(existsSync(w.p.stuck) ? w.stuck().raised : undefined).toBeUndefined();
    w.code = 0;
    await w.pass(T + 300);
    expect(w.tells().length).toBe(2);
    expect(w.stuck().raised).toBe("usage-limit");
    await run(w, T + 600, T + 2400);
    expect(w.tells().length).toBe(2);
  });
});

describe("the transcript walk (point 8)", () => {
  test("only the active session's project folder, bounded, without following a link", () => {
    const dir = mkdtempSync(join(tmpdir(), "tx-"));
    expect(TX_ENTRIES).toBeLessThanOrEqual(2000);
    expect(TX_MS).toBeLessThanOrEqual(1000);
    expect(paths({}).transcripts.endsWith("/.claude/projects/-data-work")).toBe(true);
    writeFileSync(join(dir, "old.jsonl"), REAL_ENTRY(1) + "\n");
    const later = new Date(Date.now() + 5000);
    writeFileSync(join(dir, "new.jsonl"), LIMIT_ENTRY + "\n");
    require("node:fs").utimesSync(join(dir, "new.jsonl"), later, later);
    expect(limitInTranscript(transcriptTail(dir)?.tail ?? "")).not.toBeNull();
    // A newer file below it (another session's subagents, or another project) isn't read.
    mkdirSync(join(dir, "sub"));
    writeFileSync(join(dir, "sub", "x.jsonl"), REAL_ENTRY(9) + "\n");
    const t2 = new Date(Date.now() + 9000);
    require("node:fs").utimesSync(join(dir, "sub", "x.jsonl"), t2, t2);
    expect(transcriptTail(dir)?.sig.startsWith("new.jsonl ")).toBe(true);
    require("node:fs").symlinkSync(join(dir, "old.jsonl"), join(dir, "link.jsonl"));
    expect(transcriptTail(dir)?.sig.startsWith("new.jsonl ")).toBe(true);
    expect(transcriptTail(join(dir, "none"))).toBeNull();
  });
});

describe("a failed layer or no capture is the probe group's (point 9)", () => {
  for (const [what, set] of [["tmux", (w: any) => { w.tmux = false; }], ["no capture", (w: any) => { w.capture = false; }],
    ["a sign-in screen", (w: any) => { w.view = { capture: "Invalid API key · Please run /login\n", prompt: "other", screen: "signin" }; }]] as const) {
    test(`${what}: no frozen for hours, and a fresh judgement once it is back`, async () => {
      const w = world();
      await w.pass(T);
      w.answers = false;
      set(w);
      await run(w, T + 300, T + 3 * 3600);
      expect(w.tells()).toEqual([]);
      w.tmux = true; w.capture = true; w.view = { capture: READY, prompt: "ready", screen: "ready" };
      const back = T + 3 * 3600 + 300;
      await w.pass(back);
      expect([w.tells(), w.raised()]).toEqual([[], false]);              // not raised on the first pass back
      const told = await toldAt(w, back + 300, back + 3 * 3600);
      expect(told! - back).toBeLessThanOrEqual(STOP_BOUND_S);
    });
  }
});

describe("the owner's quiet hold is inside the bound (point 11)", () => {
  test("messages of the owner's every 4 minutes to a frozen session don't hold the signal past 30 minutes", async () => {
    const w = world();
    await w.pass(T);
    w.answers = false;
    const told = await toldAt(w, T + 300, T + 4 * 3600, (t) => writeFileSync(w.p.heard, `${t - 60}\n`));
    expect(told).not.toBeNull();
    expect(told! - T).toBeLessThanOrEqual(STOP_BOUND_S);
  });
  test("the broker's note is read, and its comment names the hold", () => {
    expect(readFileSync(join(ROOT, "rootfs/opt/cain/probe/main.ts"), "utf8")).toContain("num(p.heard)");
    const broker = readFileSync(join(ROOT, "rootfs/opt/cain/discord/broker.ts"), "utf8");
    expect(broker).toMatch(/keeps 5 minutes clear\s+\/\/ of it \(probe\/core\.ts askDue\)/);
  });
});

describe("the clear", () => {
  test("cleared only by an answer to an ask made after the raise", async () => {
    const w = world();
    w.answers = false;
    w.view = { capture: LIMIT_SCREEN, prompt: "ready", screen: "ready" };
    await w.pass(T);
    expect(w.stuck()).toMatchObject({ raised: "usage-limit", at: T });
    writeFileSync(w.p.answered, `${T + 60}\n`);
    w.view = { capture: READY, prompt: "ready", screen: "ready" };
    w.transcript = REAL_ENTRY(3) + "\n";
    await w.pass(T + 300);
    expect(w.clears()).toEqual([]);
    w.answers = true;
    await run(w, T + 600, T + 2400);
    expect(w.clears()).toEqual([["clear", "stuck"]]);
    expect(w.stuck().raised).toBeUndefined();
    expect(w.tells().length).toBe(1);
  });
  test("a limit line left in sight after the clear isn't told again; a new one is", async () => {
    const w = world();
    w.view = { capture: LIMIT_SCREEN, prompt: "ready", screen: "ready" };
    await run(w, T, T + 1800);
    expect(w.tells().length).toBe(1);
    expect(w.clears().length).toBe(1);
    await run(w, T + 2100, T + 2700);
    expect(w.tells().length).toBe(1);
    w.view = { capture: READY, prompt: "ready", screen: "ready" };
    await w.pass(T + 3000);
    w.view = { capture: LIMIT_SCREEN, prompt: "ready", screen: "ready" };
    await w.pass(T + 3300);
    expect(w.tells().length).toBe(2);
  });
  test("the judge: what the session writes raises, never clears", () => {
    const h = { asked: T, answered: T + 10 };
    const raised = { raised: "usage-limit" as const, at: T + 100, sig: "screen x" };
    expect(stopJudge(raised, { now: T + 200, h, limit: null, excused: false, judge: true }).clear).toBeUndefined();
    expect(stopJudge(raised, { now: T + 2000, h: { asked: T + 1000, answered: T + 1010 }, limit: null, excused: false, judge: true }).clear).toBe(true);
    expect(stopJudge(raised, { now: T + 2000, h: { asked: T + 1000 }, limit: null, excused: false, judge: true }).clear).toBeUndefined();
  });
});

describe("a frozen session is healed first, and he hears only if that fails (0.25.2)", () => {
  const E = "e".repeat(16);
  // Frozen from T + 300 on: the pass that raises it, quietly, with the fresh mark.
  async function frozen(w: ReturnType<typeof world>) {
    await w.pass(T);
    w.answers = false;
    return (await toldAt(w, T + 300, T + 3600))!;
  }
  test("started fresh and back: nothing told, nothing cleared out loud, the restart confirmed by the replacement run's start", async () => {
    const w = world();
    const at = await frozen(w);
    expect(w.takes).toEqual([`end ${w.stuck().freshPass}`]);        // the run script took the mark and ended that run
    expect(w.fresh()).toBeNull();
    expect(w.runs).toBe(2);
    w.answers = true;
    await run(w, at + 300, at + 3600);
    expect(w.tells()).toEqual([]);
    expect(w.clears()).toEqual([]);
    expect(w.notices.filter((n) => n[1] === "stuck" || n[1]?.startsWith("frozen") || n[0] === "say")).toEqual([]);
    expect(w.stuck()).toEqual({ freshAt: at + 30, freshOk: true, heals: [at + 30] });   // down; the hour runs from the replacement run's start
  });
  test("an excused session's expired hold is never started fresh, whatever the hour (round 1, 1)", () => {
    const f = { h: { asked: T }, limit: null, excused: true, judge: true, since: T - 60, run: E, pass: "a".repeat(16) };
    const j = stopJudge({}, { ...f, now: T + HOLD_MAX_S, alive: T });
    expect(j.fresh).toBeUndefined();
    expect(j.tell).toEqual({ kind: "frozen", cause: "no answer and no change in his session for 25 minutes" });
    expect(j.st).toMatchObject({ raised: "frozen", told: true });
    expect(j.st.fresh).toBeUndefined();
  });
  test("the same run answers before the run script reads the mark: the mark is dropped and nothing is ended (round 1, 2)", async () => {
    const w = world();
    w.runner = false;
    const at = await frozen(w);
    expect(w.fresh()).not.toBeNull();
    writeFileSync(w.p.answered, `${at + 20}\n`);                     // the broker: he answered after all
    expect(w.take(at + 30)).toBe("set aside: he answered since");
    expect([w.fresh(), w.runs]).toEqual([null, 1]);
    w.answers = true;
    await run(w, at + 300, at + 3600);
    expect(w.tells()).toEqual([]);
    expect(w.clears()).toEqual([]);
    expect(w.raised()).toBe(false);
    expect(w.stuck().freshAt).toBeUndefined();                      // no fresh start happened: the hour isn't used
  });
  test("his transcript moved after the mark: nothing is ended (round 1, 2)", async () => {
    const w = world();
    w.runner = false;
    const tdir = join(w.dir, "tx");
    mkdirSync(tdir);
    const p = paths({ PROBE_DIR: join(w.dir, "probe"), PROBE_RUN: join(w.dir, "run"), CAIN_TRANSCRIPTS: tdir });
    await frozen(w);
    // The mark carries the transcript's signature as the probe saw it (none here); a write since changes it.
    writeFileSync(join(tdir, "s.jsonl"), REAL_ENTRY(1) + "\n");
    expect(freshTake(p, w.now + 10, E, "own")).toBe("set aside: his transcript moved since");
    expect(w.fresh()).toBeNull();
  });
  test("a mark it can't use is removed and ends nothing: wrong mode, another run, stale, not asked for (round 1, 2)", async () => {
    for (const [what, at, mem, mode, why] of [
      ["mode", 10, E, "old", "set aside: not the App's own way"],
      ["run", 10, "f".repeat(16), "own", "set aside: another run"],
      ["none held", 10, "", "own", "set aside: another run"],
      ["stale", PASS_EVERY_S + 1, E, "own", "set aside: stale"],
    ] as const) {
      const w = world();
      w.runner = false;
      const t = await frozen(w);
      expect([what, freshTake(w.p, t + at, mem, mode), w.fresh()]).toEqual([what, why, null]);
    }
    const w = world();
    w.runner = false;
    const t = await frozen(w);
    const mark = w.fresh()!;
    writeFileSync(w.p.fresh, mark.replace(/^(\S+) \S+/, `$1 ${"b".repeat(16)}`) + "\n");   // another pass's id
    expect(freshTake(w.p, t + 10, E, "own")).toBe("set aside: no quiet stop asks for it");
    expect(freshTake(w.p, t + 10, E, "own")).toBe("none");
  });
  test("no run to name: told at once that he couldn't be started fresh (round 1, 3)", async () => {
    const w = world();
    rmSync(w.p.session);
    await w.pass(T);
    w.answers = false;
    await toldAt(w, T + 300, T + 3600);
    expect(w.tells()).toEqual([["tell", "frozen-nostart", "asked 10 minutes ago, and there was no run of his session to start fresh"]]);
    expect(w.fresh()).toBeNull();
    expect(w.stuck()).toMatchObject({ raised: "frozen", told: true });
  });
  test("a mark that can't be written: told at once (round 1, 3)", async () => {
    const w = world();
    w.runner = false;
    mkdirSync(w.p.fresh, { recursive: true });                        // a directory where the mark goes
    await w.pass(T);
    w.answers = false;
    await toldAt(w, T + 300, T + 3600);
    expect(w.tells()).toEqual([["tell", "frozen-nostart", "asked 10 minutes ago, and the App couldn't ask for a fresh start"]]);
    expect(w.stuck()).toMatchObject({ raised: "frozen", told: true });
  });
  test("a mark never taken: told once it is past the age fresh-take still takes it, plus the slack (round 2, 5)", async () => {
    const w = world();
    w.runner = false;
    const at = await frozen(w);
    fromRaise(w);
    await w.pass(at + PASS_EVERY_S);                                 // fresh-take would still take it
    expect(w.tells()).toEqual([]);
    expect(freshTake(w.p, at + FRESH_WAIT_S + 1, E, "own", w.io())).toBe("set aside: stale");
    await w.pass(at + 2 * PASS_EVERY_S);
    expect(w.tells()).toEqual([["tell", "frozen-nostart", "asked 10 minutes ago and not taken"]]);
    expect(w.fresh()).toBeNull();
    // The judge: one deadline, FRESH_WAIT_S + SLACK_S from the ask.
    const st = { raised: "frozen" as const, at, told: false, fresh: at, freshRun: E, freshPass: "a".repeat(16) };
    const f = { h: { asked: at - ANSWER_S }, limit: null, excused: false, judge: true };
    expect(stopJudge(st, { ...f, now: at + FRESH_WAIT_S + SLACK_S - 1 }).tell).toBeUndefined();
    expect(stopJudge(st, { ...f, now: at + FRESH_WAIT_S + SLACK_S }).tell?.kind).toBe("frozen-nostart");
  });
  test("the no-start alarm reads fresh-done and the run record again first: a replacement that just landed counts (round 2, 5)", async () => {
    const w = world();
    w.runner = false;
    const at = await frozen(w);
    fromRaise(w);
    const pass = w.stuck().freshPass;
    expect(freshTake(w.p, at + 10, E, "own", w.io())).toBe(`end ${pass}`);
    freshDone(w.p, at + 15, E, pass);
    // The replacement run's record lands between the pass's first judgement and its second read.
    const later = at + 15 + FRESH_WAIT_S + SLACK_S + 100;
    w.between = () => w.session("a".repeat(16), later - 5);
    await w.pass(later);
    expect(w.tells()).toEqual([]);
    expect(w.stuck()).toMatchObject({ restarted: later - 5, told: false });
  });
  test("a slow replacement start moves nothing: told once by 30 minutes from his last sign of life, one line when he is back", async () => {
    const w = world();
    w.runner = false;
    const at = await frozen(w);
    const pass = w.stuck().freshPass;
    expect(freshTake(w.p, at + 10, E, "own", w.io())).toBe(`end ${pass}`);
    markAsked(w.p, E);
    freshDone(w.p, at + 20, E, pass);                                // the old run ended, the replacement is slow
    rmSync(w.p.asked);
    await run(w, at + PASS_EVERY_S, at + PASS_EVERY_S);
    expect(w.tells()).toEqual([["tell", "frozen", "no sign of life for 29 minutes"]]);
    expect(w.toldAt! - (T + 30)).toBeLessThanOrEqual(STOP_BOUND_S);
    const started = at + 350;                                        // told already: the run script goes on by itself
    w.session("a".repeat(16), started);
    w.answers = true;
    await run(w, at + 2 * PASS_EVERY_S, at + 3600);
    expect(w.tells().length).toBe(1);
    expect(w.clears()).toEqual([["clear", "stuck"]]);
  });
  test("never told later than 30 minutes from his last sign of life, wherever it falls and whichever step the fresh start stops at", async () => {
    for (const stops of ["back never", "not taken", "not ended"]) for (const off of [10, 290, 640]) {
      const w = world();
      w.runner = stops === "back never";
      const last = T + PASS_EVERY_S + off;                           // his transcript's last change; he answers nothing after
      w.wrote = T; w.transcript = "a";
      for (let t = T; t <= T + 3600 && !w.tells().length; t += PASS_EVERY_S) {
        await step(w, t, () => { w.answers = t <= last; if (t >= last && w.wrote !== last) { w.wrote = last; w.transcript = "b"; } });
        if (stops === "not ended" && w.fresh()) freshTake(w.p, t + 10, E, "own", w.io());
      }
      const alive = Math.max(last, Math.floor((last - T) / ASK_EVERY_S) * ASK_EVERY_S + T + 30);
      expect([stops, off, w.tells().length, w.toldAt! - alive <= STOP_BOUND_S]).toEqual([stops, off, 1, true]);
    }
  }, 120_000);
  test("the clock set forward, or the App not looking for long: he gets his fresh start first, and nothing is told at once", async () => {
    const w = world();
    await run(w, T, T + 600);
    await run(w, T + 4 * 3600, T + 4 * 3600 + 3600);
    expect([w.tells(), w.raised()]).toEqual([[], false]);
    const v = world(); v.runner = false;
    await run(v, T, T + 600);
    v.answers = false;
    await run(v, T + 4 * 3600, T + 4 * 3600 + 900);
    expect([v.tells().length, v.toldAt === null || v.toldAt >= T + 4 * 3600 + FRESH_WAIT_S]).toEqual([v.toldAt === null ? 0 : 1, true]);
    await run(v, T + 4 * 3600 + 1200, T + 6 * 3600);
    expect(v.tells().length).toBe(1);
  });
  test("a tampered folder doesn't end the loop: it rests the 5 minutes whole, and the next pass tells it", async () => {
    const w = world(), slept: number[] = [];
    rmSync(w.p.dir, { recursive: true, force: true });
    writeFileSync(w.p.dir, "not a folder");
    expect(() => readStuck(w.p)).toThrow();
    await restOf(w.p, async () => { slept.push(-1); }, async (ms) => { slept.push(ms / 1000); });
    expect(slept).toEqual([PASS_EVERY_S]);
  });
  test("an ask left in the very second his new session started is asked again, not lost", () => {
    expect([askStale({ asked: T }, T), askStale({ asked: T + 1 }, T), askStale({ asked: T, answered: T }, T)]).toEqual([true, false, false]);
  });
  test("while a fresh start is under way the App looks every 30 seconds, and otherwise rests the 5 minutes whole", async () => {
    const w = world();
    const slept: number[] = [];
    let looks = 0;
    const sleep = async (ms: number) => { slept.push(ms / 1000); };
    await restOf(w.p, async () => { looks++; }, sleep);
    expect([slept, looks]).toEqual([[PASS_EVERY_S], 0]);
    w.runner = false;
    await frozen(w);
    slept.length = 0;
    await restOf(w.p, async () => { if (++looks === 3) rmSync(w.p.stuck); }, sleep);
    expect([slept, looks]).toEqual([[30, 30, 30, 210], 3]);
    // A quick look judges and asks; it isn't one of the counted passes, and pings nothing.
    const before = readFileSync(w.p.passes, "utf8");
    let pings = 0;
    w.ping = async () => { pings++; return true; };
    await w.pass(w.now + 30, true);
    expect([readFileSync(w.p.passes, "utf8") === before, pings]).toEqual([true, 0]);
  });
  test("no replacement run within one probe interval of fresh-done: told at once that he couldn't be started fresh (round 2, 3)", async () => {
    const w = world();
    w.runner = false;
    const at = await frozen(w);
    fromRaise(w);
    const pass = w.stuck().freshPass;
    expect(freshTake(w.p, at + 10, E, "own", w.io())).toBe(`end ${pass}`);
    markAsked(w.p, E);
    freshDone(w.p, at + 15, E, pass);
    let told: number | null = null;
    for (let t = at + PASS_EVERY_S; t <= at + 3600 && told === null; t += PASS_EVERY_S) { await step(w, t); if (w.tells().length) told = w.toldAt; }
    expect(told! - (at + 15)).toBeGreaterThanOrEqual(FRESH_WAIT_S + SLACK_S);
    expect(told! - (at + 15)).toBeLessThanOrEqual(FRESH_WAIT_S + SLACK_S + PASS_EVERY_S);
    expect(w.tells()).toEqual([["tell", "frozen-nostart", "his session was ended 7 minutes ago and no new one started"]]);
  });
  test("taken, and the run never shown ended: told at the no-start deadline from the take (round 2, 6; round 3, 2)", async () => {
    const w = world();
    w.runner = false;
    const at = await frozen(w);
    fromRaise(w);
    expect(freshTake(w.p, at + 10, E, "own", w.io())).toBe(`end ${w.stuck().freshPass}`);
    await run(w, at + PASS_EVERY_S, at + 2 * PASS_EVERY_S);
    expect(w.tells()).toEqual([]);                                     // inside the window after the take expires
    await run(w, at + 3 * PASS_EVERY_S, at + 4 * PASS_EVERY_S);
    expect(w.tells()).toEqual([["tell", "frozen-nostart", "taken 14 minutes ago and his session not seen ended"]]);
  });
  test("the old run answers between the take and its end, the replacement never does: no clear, and told at the bound (round 2, 2 and 6)", async () => {
    const w = world();
    w.runner = false;
    const at = await frozen(w);
    const pass = w.stuck().freshPass;
    expect(freshTake(w.p, at + 10, E, "own", w.io())).toBe(`end ${pass}`);
    expect(existsSync(w.p.freshTaken)).toBe(true);                  // written before the answer end
    // The old run answers the open ask; a pass sees the answer and the taken marker, before the run ended.
    writeFileSync(w.p.answered, `${at + 12}\n`);
    await w.pass(at + 13);
    expect(w.clears()).toEqual([]);
    expect(w.stuck()).toMatchObject({ raised: "frozen", told: false, taken: at + 10 });   // still tracked
    markAsked(w.p, E);
    freshDone(w.p, at + 15, E, pass);
    rmSync(w.p.asked);
    w.session("a".repeat(16), at + 20);
    let told: number | null = null;
    for (let t = at + PASS_EVERY_S; t <= at + 3 * 3600 && told === null; t += PASS_EVERY_S) { await step(w, t); if (w.tells().length) told = w.toldAt; }
    expect(w.clears()).toEqual([]);
    expect(w.notices.filter((n) => n[0] === "say")).toEqual([]);
    expect(w.tells().map((n) => n[1])).toEqual(["frozen-unhealed"]);
    expect(told! - T).toBeLessThanOrEqual(STOP_BOUND_S + 30);         // his last answer counted: T + 30
    // The judge: an answer to an ask made before the replacement started never heals.
    const st = { raised: "frozen" as const, at, told: false, fresh: at, freshRun: E, freshPass: pass, taken: at + 10, ended: at + 15, restarted: at + 20, freshAt: at + 20 };
    const f = { limit: null, excused: false, judge: true };
    expect(stopJudge(st, { ...f, h: { asked: at + 5, answered: at + 12 }, now: at + 300 }).clear).toBeUndefined();
    expect(stopJudge(st, { ...f, h: { asked: at + 19, answered: at + 25 }, now: at + 300 }).clear).toBeUndefined();
    expect(stopJudge(st, { ...f, h: { asked: at + 21, answered: at + 25 }, now: at + 300 }).clear).toBe(true);
    // Taken, nothing ended yet: an answer keeps the restart tracked; untaken, it is back by himself.
    const taken = { raised: "frozen" as const, at, told: false, fresh: at, freshRun: E, freshPass: pass };
    expect(stopJudge(taken, { ...f, h: { asked: at + 5, answered: at + 12 }, now: at + 13, taken: at + 10 })).toEqual({ st: { ...taken, taken: at + 10 } });
    expect(stopJudge(taken, { ...f, h: { asked: at + 5, answered: at + 12 }, now: at + 13 }).clear).toBe(true);
  });
  test("a stop kept before 0.25.2, with no told field, still has its clear told: frozen and usage-limit alike (round 1, 4)", async () => {
    for (const raised of ["frozen", "usage-limit"] as const) {
      const w = world();
      mkdirSync(w.p.dir, { recursive: true, mode: 0o700 });
      writeFileSync(w.p.stuck, JSON.stringify({ raised, at: T - 60 }));
      await run(w, T, T + 1800);
      expect([raised, w.clears()]).toEqual([raised, [["clear", "stuck"]]]);
      expect([raised, w.tells()]).toEqual([raised, []]);
    }
    expect(stopJudge({ raised: "frozen", at: T }, { now: T + 7200, h: { asked: T + 60 }, limit: null, excused: false, judge: true }).tell).toBeUndefined();
  });
  test("the replacement run held in a restart is told by the same bound; not one the App stopped itself, or whose parts he already heard are down", async () => {
    for (const how of ["restart", "stopped", "heard"]) {
      const w = world();
      w.runner = false;
      const at = await frozen(w);
      w.take(at + 10);
      if (how === "restart") markAsked(w.p, JSON.parse(readFileSync(w.p.session, "utf8")).id);
      if (how === "stopped") w.mode = "none";
      if (how === "heard") writeFileSync(w.p.alarmed, `${at} probe\n`);
      w.tmux = how !== "heard";
      await run(w, at + PASS_EVERY_S, at + 2 * PASS_EVERY_S);
      expect([how, w.tells().map((n) => n[1])]).toEqual([how, how === "restart" ? ["frozen-unhealed"] : []]);
    }
  });
  test("while another alarm owns the outage the looks fall back to 5 minutes, and a fresh start in flight leads to no second one and no second alarm", async () => {
    for (const taken of [true, false]) {
      const w = world(), pass = w.pass;
      let quick = 0;
      w.pass = (at?: number, q?: boolean) => { if (q) quick++; return pass.call(w, at, q); };
      w.runner = taken;
      const at = await frozen(w);                                      // taken 10 seconds on, or left until the mark is too old
      writeFileSync(w.p.alarmed, `${at} probe\n`);
      w.tmux = false;
      w.runner = true;
      await run(w, at + PASS_EVERY_S, at + 3 * 3600);
      expect([taken, quick, w.tells(), w.raised()]).toEqual([taken, 0, [], true]);
      const runs = w.runs;
      w.tmux = true; w.answers = true;                                 // his parts are back, and he answers
      await run(w, w.now + PASS_EVERY_S, w.now + 3600);
      expect([taken, runs, w.runs, w.tells(), w.raised(), w.stuck().heals?.length]).toEqual(taken ? [taken, 2, 2, [], false, 1] : [taken, 1, 1, [], false, undefined]);
    }
    const w = world();                                                 // the App's own stop, the same
    w.runner = false;
    await frozen(w);
    w.p.mode = join(w.dir, "mode");
    writeFileSync(w.p.mode, "none\n");
    let at = 0, looks = 0;
    await restOf(w.p, async () => { looks++; }, async (ms) => { at += ms / 1000; });
    expect([looks, at]).toEqual([0, PASS_EVERY_S]);
  });
  test("no step of the fresh start is told while he already heard of the outage, nor right after it is over", () => {
    const f = { h: { asked: T }, limit: null, excused: false, judge: true };
    const st = { raised: "frozen" as const, at: T, told: false, life: T, fresh: T, freshRun: E, freshPass: "a".repeat(16) };
    for (const step of [{}, { taken: T + 10 }, { taken: T + 10, ended: T + 15 }, { taken: T + 10, ended: T + 15, restarted: T + 20 }]) {
      const now = T + STOP_BOUND_S, j = stopJudge({ ...st, ...step }, { ...f, now, elsewhere: 2 });
      expect([step, j.tell, j.st.told, j.st.life]).toEqual([step, undefined, false, now]);
      if ("restarted" in step) expect(stopJudge(j.st, { ...f, now: now + 30 }).tell).toBeUndefined();   // his new session gets its time
      else expect(stopJudge(j.st, { ...f, now: now + 30 }).tell?.kind).toBe("frozen-nostart");         // still true once that is over
    }
  });
  test("a sign-in that stays unsettled for hours holds the freeze at most twice the bound; one already told holds it for good", () => {
    const f = { h: { asked: T }, limit: null, excused: false, judge: true };
    for (const e of [1, 2]) {
      let st: ReturnType<typeof stopJudge>["st"] = { raised: "frozen", at: T, told: false, life: T, fresh: T, freshRun: E, freshPass: "a".repeat(16) }, told: number | undefined;
      for (let now = T + PASS_EVERY_S; now <= T + 6 * 3600 && told === undefined; now += PASS_EVERY_S) {
        const j = stopJudge(st, { ...f, now, elsewhere: e });
        st = j.st;
        if (j.tell) told = now;
      }
      expect([e, told]).toEqual(e === 1 ? [1, T + 2 * STOP_BOUND_S] : [2, undefined]);
    }
  });
  test("a sign-in settled just before the hour: judged from his last sign of life, not from the hold", () => {
    const f = { h: { asked: T }, limit: null, excused: false, judge: true };
    let st: ReturnType<typeof stopJudge>["st"] = { raised: "frozen", at: T, told: false, life: T, fresh: T, freshRun: E, freshPass: "a".repeat(16), taken: T + 10, ended: T + 15, restarted: T + 20 };
    for (let now = T + PASS_EVERY_S; now < T + 2 * STOP_BOUND_S; now += PASS_EVERY_S) {
      const j = stopJudge(st, { ...f, now, elsewhere: 1 });
      expect(j.tell).toBeUndefined();
      st = j.st;
    }
    expect(stopJudge(st, { ...f, now: T + 2 * STOP_BOUND_S - 30 }).tell?.kind).toBe("frozen-unhealed");
  });
  test("a probe alarm left standing from before this outage holds the freeze only the hour", async () => {
    const w = world();
    w.runner = false;
    const at = await frozen(w);
    writeFileSync(w.p.alarmed, `${T - 3600} probe\n`);
    w.tmux = false;
    await run(w, at + PASS_EVERY_S, at + 3 * 3600);
    expect([w.tells().map((n) => n[1]), w.toldAt! - at <= 2 * STOP_BOUND_S + PASS_EVERY_S]).toEqual([["frozen"], true]);
  });
  test("a probe alarm of this outage holds the freeze while a part still fails, raised before the freeze or after; his parts back, for an hour more at most", async () => {
    for (const raised of [-10 * 60, 0, 60]) {
      const w = world();
      w.runner = false;
      const at = await frozen(w), back = at + 3 * 3600;
      writeFileSync(w.p.alarmed, `${at + raised} probe\n`);
      w.tmux = false;
      await run(w, at + PASS_EVERY_S, back);
      expect([raised, w.tells()]).toEqual([raised, []]);
      w.tmux = true;                                                 // his parts work again, he still doesn't answer, and
      w.real = (...a) => a[0] === "clear" && a[1] === "probe" ? 6 : 0;   // the alarm can't be taken down: it stays up
      await run(w, back + PASS_EVERY_S, back + 2 * 3600);
      expect([raised, existsSync(w.p.alarmed), w.tells().map((n) => n[1])]).toEqual([raised, true, ["frozen"]]);
      expect([raised, w.toldAt! - back > STOP_BOUND_S, w.toldAt! - back <= 2 * STOP_BOUND_S + PASS_EVERY_S]).toEqual([raised, true, true]);
    }
  });
  test("an alarm for nothing typed going in, raised just before the freeze: the freeze is told all the same, within the hour", async () => {
    const w = world();
    w.runner = false;
    const at = await frozen(w);
    writeFileSync(w.p.alarmed, `${at - 600} probe\n`);
    w.typed = T - 3 * 86400;
    await run(w, at + PASS_EVERY_S, at + 3 * 3600);
    expect([existsSync(w.p.alarmed), w.tells().map((n) => n[1]), w.toldAt! - at <= 2 * STOP_BOUND_S + PASS_EVERY_S]).toEqual([true, ["frozen"], true]);
  });
  test("a freeze first judged by a late pass, the passes before it on time: told at the next look, for the last judged pass is kept", async () => {
    const w = world();
    w.runner = false;
    await w.pass(T);                                                 // asked, and answered 30 seconds on
    w.answers = false;
    for (let t = T + PASS_EVERY_S; t <= T + 4 * PASS_EVERY_S; t += PASS_EVERY_S) await w.pass(t);
    expect([w.raised(), JSON.parse(readFileSync(w.p.hourly, "utf8")).judged]).toEqual([false, T + 4 * PASS_EVERY_S]);
    const late = T + STOP_BOUND_S + 90;                              // 11.5 minutes after the last pass
    await w.pass(late);
    expect([w.stuck().raised, w.stuck().life, w.tells()]).toEqual(["frozen", T, []]);   // the answer went with the next ask
    await w.pass(late + 2 * HEAL_PASS_S, true);
    expect(w.tells().map((n) => n[1])).toEqual(["frozen"]);
  });
  test("a long stretch of passes that didn't judge: a freeze then found runs its bound from now", async () => {
    const w = world();
    w.runner = false;
    w.session("e".repeat(16), T - 7200);
    await w.pass(T - 7200);
    writeFileSync(w.p.alive, `${T - 300}\n`);                         // passes ran since, none judged
    w.answers = false;
    await w.pass(T);
    expect([w.stuck().raised, w.stuck().life]).toEqual(["frozen", T]);
    await w.pass(T + 2 * HEAL_PASS_S, true);
    expect(w.tells()).toEqual([]);
  });
  test("a freeze first judged past the bound: told at the next look when the passes ran on time, from now after a gap", () => {
    const f = { h: { asked: T - 3600, answered: T - 3600 }, limit: null, excused: false, judge: true, since: T - 3600, run: E, pass: "a".repeat(16) };
    const now = T, alive = T - STOP_BOUND_S - 120;
    // A late pass (the last one 7 minutes ago): his last sign of life stands, and the next look tells.
    const late = stopJudge({}, { ...f, now, alive, prev: now - 420 });
    expect([late.fresh !== undefined, late.st.life]).toEqual([true, alive]);
    expect(stopJudge(late.st, { ...f, now: now + 2 * HEAL_PASS_S }).tell?.kind).toBe("frozen");
    // The previous pass past the bound too, the clock set back, or none: the bound runs from here.
    for (const prev of [now - STOP_BOUND_S - 60, now + 600, undefined]) {
      const j = stopJudge({}, { ...f, now, alive, prev });
      expect([prev, j.st.life, stopJudge(j.st, { ...f, now: now + 2 * HEAL_PASS_S }).tell]).toEqual([prev, now, undefined]);
    }
  });
  test("the state is kept before the mark: when it can't be, no mark, and told as before (round 1, 6)", async () => {
    const w = world();
    w.runner = false;
    mkdirSync(w.p.dir, { recursive: true, mode: 0o700 });
    mkdirSync(w.p.stuck);                                             // stuck.json can't be written
    await w.pass(T);
    w.answers = false;
    for (let t = T + 300; t <= T + 3600 && !w.tells().length; t += PASS_EVERY_S) await w.pass(t);
    expect(w.tells()).toEqual([["tell", "frozen", "asked 10 minutes ago"]]);
    expect(w.fresh()).toBeNull();
  });
  test("the fourth quiet heal within a day is told once, in one short line (round 1, 7)", async () => {
    const w = world();
    let t = T;
    const says = () => w.notices.filter((n) => n[0] === "say");
    for (let k = 1; k <= 5; k++) {
      await w.pass(t);
      w.answers = false;
      const at = (await toldAt(w, t + 300, t + 3600))!;
      w.answers = true;
      await run(w, at + 300, at + 900);
      expect([k, w.raised(), w.stuck().heals.length]).toEqual([k, false, k]);
      expect([k, says().length]).toEqual([k, k >= 4 ? 1 : 0]);
      t = at + FRESH_GAP_S + 300;
    }
    expect(says()).toEqual([["say", "Cain froze and was restarted 4 times today. Each fresh start brought him back.", "quiet"]]);
    expect(w.tells()).toEqual([]);
  });
  test("a second freeze within the hour of a fresh start is told at once, worded apart, and its clear is told (round 1, 8)", async () => {
    const w = world();
    const first = await frozen(w);
    w.answers = true;
    await run(w, first + 300, first + 900);                          // back: answered an ask after the raise
    expect(w.raised()).toBe(false);
    w.answers = false;
    const second = (await toldAt(w, first + 1200, first + 3 * 3600))!;
    expect(second - (first + 15)).toBeLessThan(FRESH_GAP_S);
    expect(w.tells().map((n) => n[1])).toEqual(["frozen-again"]);
    expect(w.tells()[0][2]).toMatch(/^(asked \d+ minutes ago|no answer and no change in his session for \d+ minutes), \d+ minutes after his session was started fresh$/);
    expect(w.stuck()).toMatchObject({ raised: "frozen", told: true, freshAt: first + 30, freshOk: true });
    expect(w.stuck().fresh).toBeUndefined();
    expect(w.runs).toBe(2);                                          // not started fresh again
    w.answers = true;
    await run(w, second + 300, second + 1800);
    expect(w.clears()).toEqual([["clear", "stuck"]]);
  });
  test("past the hour, a new freeze is healed quietly again", async () => {
    const w = world();
    const first = await frozen(w);
    w.answers = true;
    await run(w, first + 300, first + FRESH_GAP_S);
    w.answers = false;
    await toldAt(w, first + FRESH_GAP_S + 300, first + 4 * 3600);
    expect(w.tells()).toEqual([]);
    expect(w.stuck().fresh).toBeGreaterThanOrEqual(first + FRESH_GAP_S);
    expect(w.runs).toBe(3);
  });
  test("a notice that fails at the bound and goes through at the next look is told exactly once (round 1, 9)", async () => {
    const w = world();
    const at = await frozen(w);
    w.fails = 1;
    await run(w, at + PASS_EVERY_S, at + 3 * 3600);
    expect(w.tells().map((n) => n[1])).toEqual(["frozen-unhealed", "frozen-unhealed"]);   // one failed, one told
    expect(w.stuck()).toMatchObject({ told: true });
  });
  test("the judge: a quiet raise, the confirmation, the bound and the hour", () => {
    const f = { h: { asked: T } as { asked: number; answered?: number }, limit: null, excused: false, judge: true, since: T - 60, run: E, pass: "a".repeat(16) };
    const j = stopJudge({}, { ...f, now: T + ANSWER_S, alive: T + 30 });
    expect(j).toEqual({ st: { raised: "frozen", at: T + ANSWER_S, told: false, life: T + 30, fresh: T + ANSWER_S, freshRun: E, freshPass: "a".repeat(16) }, fresh: { run: E, pass: "a".repeat(16), cause: "asked 10 minutes ago" } });
    const st = j.st;
    // Not taken by FRESH_WAIT_S + SLACK_S after the ask: told.
    expect(stopJudge({ ...st, life: st.at }, { ...f, now: T + ANSWER_S + FRESH_WAIT_S + SLACK_S - 1 }).tell).toBeUndefined();
    expect(stopJudge({ ...st, life: st.at }, { ...f, now: T + ANSWER_S + FRESH_WAIT_S + SLACK_S }).tell?.kind).toBe("frozen-nostart");
    // Taken, ended, and the replacement run's start confirms it: the hour from that start, the bound from his last sign of life.
    const r = T + ANSWER_S + 200;
    const c = stopJudge(st, { ...f, now: r + 100, taken: r - 20, ended: r - 10, started: r });
    expect(c).toEqual({ st: { ...st, taken: r - 20, ended: r - 10, restarted: r, freshAt: r } });
    const bound = T + 30 + HEAL_MAX_S;
    expect(HEAL_MAX_S + 2 * HEAL_PASS_S).toBe(STOP_BOUND_S);
    expect(stopJudge(c.st, { ...f, now: bound - 1 }).tell).toBeUndefined();
    const told = stopJudge(c.st, { ...f, now: bound, judge: false });
    expect(told).toMatchObject({ st: { ...c.st, told: true }, tell: { kind: "frozen-unhealed" } });
    expect(stopJudge(c.st, { ...f, now: bound, elsewhere: 2 }).tell).toBeUndefined();     // he heard another way
    // A stop kept before this version, with no life: from the raise.
    const old = { ...c.st, life: undefined };
    expect(stopJudge(old, { ...f, now: T + ANSWER_S + HEAL_MAX_S - 1 }).tell).toBeUndefined();
    expect(stopJudge(old, { ...f, now: T + ANSWER_S + HEAL_MAX_S }).tell?.kind).toBe("frozen-unhealed");
    expect(stopJudge({ ...c.st, told: true }, { ...f, now: r + 3 * STOP_BOUND_S }).tell).toBeUndefined();
    const back = stopJudge(c.st, { ...f, h: { asked: r + 900, answered: r + 930 }, now: r + 1200 });
    expect(back).toEqual({ st: { freshAt: r, freshOk: true, heals: [r] }, clear: true });
    expect(stopJudge({ ...c.st, told: true }, { ...f, h: { asked: r + 900, answered: r + 930 }, now: r + 1200 }).told).toBe(true);
    // Within the hour of the restart: told at once; past it, quiet again.
    expect(stopJudge(back.st, { ...f, h: { asked: r + FRESH_GAP_S - 700 }, now: r + FRESH_GAP_S - 1 }).tell?.kind).toBe("frozen-again");
    expect(stopJudge(back.st, { ...f, h: { asked: r + FRESH_GAP_S }, now: r + FRESH_GAP_S + ANSWER_S }).fresh).toBeDefined();
    // A limit is still told at once, and keeps the last fresh start.
    expect(stopJudge({ freshAt: T }, { ...f, now: T + 60, limit: "screen x" })).toMatchObject({ st: { raised: "usage-limit", told: true, freshAt: T }, tell: { kind: "usage-limit" } });
  });
  test("a dialog appears after the mark is written: fresh-take declines, the mark is removed and the run is not ended (round 2, 1)", async () => {
    const w = world();
    w.runner = false;
    const at = await frozen(w);
    fromRaise(w);
    expect(w.fresh()).not.toBeNull();
    w.view = { capture: `Do you want to proceed?\n❯ 1. Yes\n  2. No\nEsc to cancel\n`, prompt: "dialog", screen: "other" };
    expect(w.take(at + 10)).toBe("set aside: a dialog on his screen");
    expect([w.fresh(), w.runs, existsSync(w.p.freshTaken), existsSync(w.p.asked)]).toEqual([null, 1, false, false]);
    expect(JSON.parse(readFileSync(w.p.session, "utf8")).id).toBe(E);   // the same run, still running
    w.runner = true;
    await run(w, at + PASS_EVERY_S, at + 3 * 3600);
    expect(w.runs).toBe(1);
    expect(w.tells()).toEqual([["tell", "frozen-nostart", "asked 7 minutes ago and not taken"]]);
  });
  test("each reason fresh-take declines: the mark is removed, nothing is taken and nothing ended (round 2, 9)", async () => {
    const DIALOG = `Do you want to proceed?\n❯ 1. Yes\n  2. No\nEsc to cancel\n`;
    const cases: [string, (w: ReturnType<typeof world>, at: number) => void, string][] = [
      ["draft", (w) => { w.view = { capture: READY, prompt: "draft\nhalf a sentence", screen: "other" }; }, "an unsent draft on his screen"],
      ["dialog", (w) => { w.view = { capture: DIALOG, prompt: "dialog", screen: "other" }; }, "a dialog on his screen"],
      ["turn", (w, at) => { w.view = { capture: working(30), prompt: "other", screen: "working" }; }, "a turn at work on his screen"],
      ["no screen", (w) => { w.capture = false; }, "his screen couldn't be read"],
      ["answered", (w, at) => { writeFileSync(w.p.answered, `${at + 5}\n`); }, "he answered since"],
      ["transcript", (w) => { w.transcript = REAL_ENTRY(9) + "\n"; }, "his transcript moved since"],
      ["unreadable", (w) => { writeFileSync(w.p.fresh, "nonsense\n"); }, "unreadable"],
      ["not a file", (w) => { rmSync(w.p.fresh); mkdirSync(w.p.fresh); }, "not a plain file"],
      ["mode", (w) => { w.mode = "old"; }, "not the App's own way"],
      ["another run", (w) => { w.session("f".repeat(16), w.now); }, "another run"],
      ["his run asked to stop", (w) => { markAsked(w.p, E); }, "another run"],
      ["stale", (w, at) => { w.now = at + FRESH_WAIT_S + 1; }, "stale"],
      ["not asked for", (w) => { writeFileSync(w.p.stuck, JSON.stringify({ ...w.stuck(), freshPass: "b".repeat(16) })); }, "no quiet stop asks for it"],
      ["taken marker", (w) => { mkdirSync(w.p.freshTaken); }, "the taken marker couldn't be written"],
    ];
    for (const [what, set, why] of cases) {
      const w = world();
      w.runner = false;
      // A tool call that is still running, from before the freeze, so a working screen is a turn at work.
      if (what === "turn") w.transcript = toolCall(T + 600) + "\n";
      const at = await frozen(w);
      w.now = at + 10;
      set(w, at);
      const out = freshTake(w.p, w.now, E, w.mode, w.io());
      expect([what, out, existsSync(w.p.fresh) && !(what === "not a file")]).toEqual([what, `set aside: ${why}`, false]);
      expect([what, w.runs, existsSync(join(w.p.run, "fresh-done"))]).toEqual([what, 1, false]);
      if (what !== "taken marker") expect([what, existsSync(w.p.freshTaken)]).toEqual([what, false]);
    }
  });
  test("a fresh start within the hour that didn't bring him back: told as tried, never as froze again (round 2, 7)", async () => {
    for (const [prior, kind] of [[{ freshAt: T - 600 }, "frozen-tried"], [{ freshAt: T - 600, freshOk: true }, "frozen-again"]] as const) {
      const w = world();
      mkdirSync(w.p.dir, { recursive: true, mode: 0o700 });
      writeFileSync(w.p.stuck, JSON.stringify(prior));
      await w.pass(T);
      w.answers = false;
      await toldAt(w, T + 300, T + 3600);
      expect([kind, w.tells().map((n) => n[1]), w.runs]).toEqual([kind, [kind], 1]);
    }
    // A new confirmed fresh start replaces an earlier heal's mark: it isn't known to heal until he answers.
    const st = { raised: "frozen" as const, at: T, told: false, fresh: T, freshRun: E, freshPass: "a".repeat(16), freshAt: T - 7200, freshOk: true as const };
    expect(stopJudge(st, { now: T + 60, h: {}, limit: null, excused: false, judge: true, started: T + 30 }).st.freshOk).toBeUndefined();
    // After an unhealed fresh start told and then cleared, the next freeze within the hour is "tried".
    const after = stopJudge({ ...st, restarted: T + 30, freshAt: T + 30, told: true, freshOk: undefined }, { now: T + 2400, h: { asked: T + 2000, answered: T + 2010 }, limit: null, excused: false, judge: true });
    expect(after).toEqual({ st: { freshAt: T + 30 }, clear: true, told: true });
    expect(stopJudge(after.st, { now: T + 3000, h: { asked: T + 2300 }, limit: null, excused: false, judge: true, since: T, run: E, pass: "c".repeat(16) }).tell?.kind).toBe("frozen-tried");
  });
  test("stuck.json can't be written: a fallback under the probe's run folder keeps the frozen tell from repeating (round 2, 8)", async () => {
    const w = world();
    mkdirSync(w.p.dir, { recursive: true, mode: 0o700 });
    mkdirSync(w.p.stuck);                                             // stuck.json can't be written
    await w.pass(T);
    w.answers = false;
    await run(w, T + 300, T + 4 * 3600);
    expect(w.tells()).toEqual([["tell", "frozen", "asked 10 minutes ago"]]);
    expect(JSON.parse(readFileSync(w.p.stuckTold, "utf8"))).toMatchObject({ raised: "frozen", told: true });
    expect(w.fresh()).toBeNull();
    w.answers = true;
    await run(w, T + 4 * 3600 + 300, T + 5 * 3600);
    expect(w.clears()).toEqual([["clear", "stuck"]]);
    expect(w.raised()).toBe(false);
    expect(JSON.parse(readFileSync(w.p.stuckTold, "utf8")).raised).toBeUndefined();
    expect(w.tells().length).toBe(1);
  });
  test("every way a stop is told, with a notice that fails once and then goes through: delivered exactly once (round 2, 9)", async () => {
    const setups: [string, string, (w: ReturnType<typeof world>) => Promise<void>][] = [
      ["excused", "frozen", async (w) => { w.view = { capture: "Do you want to proceed?\n", prompt: "dialog", screen: "other" }; w.fails = 1; await w.pass(T); w.answers = false; }],
      ["state not kept", "frozen", async (w) => { mkdirSync(w.p.dir, { recursive: true, mode: 0o700 }); mkdirSync(w.p.stuck); w.fails = 1; await w.pass(T); w.answers = false; }],
      ["again", "frozen-again", async (w) => { mkdirSync(w.p.dir, { recursive: true, mode: 0o700 }); writeFileSync(w.p.stuck, JSON.stringify({ freshAt: T - 600, freshOk: true })); w.fails = 1; await w.pass(T); w.answers = false; }],
      ["tried", "frozen-tried", async (w) => { mkdirSync(w.p.dir, { recursive: true, mode: 0o700 }); writeFileSync(w.p.stuck, JSON.stringify({ freshAt: T - 600 })); w.fails = 1; await w.pass(T); w.answers = false; }],
      ["no run", "frozen-nostart", async (w) => { rmSync(w.p.session); w.fails = 1; await w.pass(T); w.answers = false; }],
      ["mark not written", "frozen-nostart|frozen-unhealed|frozen", async (w) => { w.runner = false; mkdirSync(w.p.fresh, { recursive: true }); w.fails = 1; await w.pass(T); w.answers = false; }],
      ["not taken", "frozen-nostart", async (w) => { w.runner = false; await frozen(w); fromRaise(w); w.fails = 1; }],
      ["taken, not ended", "frozen-nostart", async (w) => { w.runner = false; const at = await frozen(w); fromRaise(w); freshTake(w.p, at + 10, E, "own", w.io()); w.fails = 1; }],
      ["no replacement", "frozen-nostart", async (w) => {
        w.runner = false; const at = await frozen(w); fromRaise(w); const pass = w.stuck().freshPass;
        freshTake(w.p, at + 10, E, "own", w.io()); markAsked(w.p, E); freshDone(w.p, at + 15, E, pass); w.fails = 1;
      }],
      ["unhealed", "frozen-unhealed", async (w) => { await frozen(w); w.fails = 1; }],
    ];
    for (const [what, kind, setup] of setups) {
      const w = world();
      await setup(w);
      await run(w, w.now + PASS_EVERY_S, w.now + 4 * 3600);
      const tells = w.tells();
      expect([what, tells.length, tells.every((n) => kind.split("|").includes(n[1]))]).toEqual([what, 2, true]);   // one failed, one delivered
      expect([what, w.fails, w.raised()]).toEqual([what, 0, true]);
    }
  }, 120_000);
  test("the day's heals line, with the real notice.sh: its bot fails once, the line is kept and said on the next pass, once (round 2, 4)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "stuck-say-"));
    mkdirSync(join(dir, "opt"));
    // alert.sh: the first send fails, every later one is delivered.
    writeFileSync(join(dir, "opt", "alert.sh"), `#!/bin/bash\nif [ ! -e "${dir}/failed" ]; then : > "${dir}/failed"; exit 1; fi\nprintf '%s\\n' "\${1//$'\\n'/ }" >> "${dir}/bot"\n`, { mode: 0o755 });
    const env = { ...process.env, NOTICE_OPT: join(dir, "opt"), NOTICE_DATA: dir, NOTICE_OPTIONS: join(dir, "options.json") };
    const real = (line: string) => Bun.spawnSync(["bash", NOTICE, "say", line], { env }).exitCode;
    // notice.sh say: exit 0 only on delivery.
    expect(real("a line")).toBe(1);
    expect(real("a line")).toBe(0);
    expect(real("")).toBe(2);
    rmSync(join(dir, "failed"));
    rmSync(join(dir, "bot"));
    const w = world();
    w.say = real;
    mkdirSync(w.p.dir, { recursive: true, mode: 0o700 });
    writeFileSync(w.p.stuck, JSON.stringify({ heals: [T - 3 * 3600, T - 2 * 3600, T - 3600] }));
    const logs: string[] = [];
    const orig = console.log;
    console.log = (m: string) => { logs.push(String(m)); };
    try {
      await w.pass(T);
      w.answers = false;
      const at = (await toldAt(w, T + 300, T + 3600))!;
      w.answers = true;
      let said: number | null = null;
      for (let t = at + HEAL_PASS_S; t <= at + 3600; t += said === null ? HEAL_PASS_S : PASS_EVERY_S) {
        await w.pass(t, said === null);
        if (said === null && w.notices.some((n) => n[0] === "say")) {
          said = t;
          expect(w.stuck().says).toMatchObject([{ n: 4, tries: 1 }]);          // kept, its failed send counted (0.25.3)
          expect(logs).toContain("[cain] probe: the day's quiet heals weren't delivered to his bot: tried again at the next pass");
        }
      }
      expect(w.notices.filter((n) => n[0] === "say").length).toBe(2);   // failed once, then delivered
      expect(readFileSync(join(dir, "bot"), "utf8")).toBe("Cain froze and was restarted 4 times today. Each fresh start brought him back.\n");
      expect(w.stuck().says).toBeUndefined();
      expect(w.stuck().heals.length).toBe(4);
      expect(w.tells()).toEqual([]);
    } finally { console.log = orig; }
  });
  test("the run script asks the probe right before it ends a run for the mark, and confirms after (round 1, 9)", () => {
    const run = readFileSync(join(ROOT, "rootfs/etc/services.d/cain/run"), "utf8");
    // Cain 0.34.1 (PR 284 review round 1): run as "& wait" (bg_wait), its output read from a file, so a TERM isn't held up.
    const from = run.indexOf('bg_wait timeout 30 bun "$OPT/probe/main.ts" fresh-take "${run_id:-}" "$mode" > "$fresh_out"');
    expect(from).toBeGreaterThan(0);
    const block = run.slice(from, run.indexOf("A question waiting on his screen", from));
    expect(block).toMatch(/"end "\*\)\s+fresh_pass="[^\n]+"\s+bashio::log\.warning "[^"]+"\s+end_his_session \|\| fail_closed\s+bg_wait timeout 30 bun "\$OPT\/probe\/main\.ts" fresh-done "\$\{run_id:-\}" "\$fresh_pass"[^\n]+\s+break ;;/);
    expect(block.match(/end_his_session/g)!.length).toBe(1);
    expect(run.slice(run.lastIndexOf("\n", from - 120), from)).toContain("if [ -e /run/cain/probe/fresh ]; then");
    expect(paths({}).fresh).toBe("/run/cain/probe/fresh");
    expect(paths({}).freshDone).toBe("/run/cain/probe/fresh-done");
  });
});

describe("the quiet heal's follow-ups (0.25.3)", () => {
  const E = "e".repeat(16);
  async function frozen(w: ReturnType<typeof world>) {
    await w.pass(T);
    w.answers = false;
    return (await toldAt(w, T + 300, T + 3600))!;
  }
  const says = (w: ReturnType<typeof world>) => w.notices.filter((n) => n[0] === "say");
  const owe = (w: ReturnType<typeof world>, st: object) => { mkdirSync(w.p.dir, { recursive: true, mode: 0o700 }); writeFileSync(w.p.stuck, JSON.stringify(st)); };

  // -- follow-up 1: the quiet clear and the take, one at a time --------------------------------------
  test("a take lands between the quiet clear's two reads: the stop stays pending, its marker stands, and the restart is tracked and counted (follow-up 1)", async () => {
    const w = world();
    w.runner = false;
    const at = await frozen(w);
    const pass = w.stuck().freshPass!;
    writeFileSync(w.p.answered, `${at + 12}\n`);                    // back by himself, as the pass first reads it
    w.between = () => writeFileSync(w.p.freshTaken, `${E} ${pass} ${at + 14}\n`);   // fresh-take publishes meanwhile
    await w.pass(at + 15);
    w.between = undefined;
    expect(w.clears()).toEqual([]);
    expect(w.stuck()).toMatchObject({ raised: "frozen", told: false, taken: at + 14 });
    expect(readFileSync(w.p.freshTaken, "utf8")).toBe(`${E} ${pass} ${at + 14}\n`);   // not dropped
    expect(lockFree(w)).toBe(true);
    // The run script ends that run as the take said; the replacement answers: healed, tracked and counted.
    markAsked(w.p, E);
    freshDone(w.p, at + 20, E, pass);
    rmSync(w.p.asked);
    w.session("a".repeat(16), at + 25);
    w.answers = true;
    await run(w, at + 300, at + 1500);
    expect(w.tells()).toEqual([]);
    expect(w.clears()).toEqual([]);
    expect(w.stuck()).toEqual({ freshAt: at + 25, freshOk: true, heals: [at + 25] });
  });
  test("with no take meanwhile, the quiet clear goes as before, and lets go of the lock (follow-up 1)", async () => {
    const w = world();
    w.runner = false;
    const at = await frozen(w);
    writeFileSync(w.p.answered, `${at + 12}\n`);
    let reread = 0;
    w.between = () => { reread++; };
    await w.pass(at + 15);
    expect(reread).toBe(1);
    expect(w.raised()).toBe(false);
    expect(w.clears()).toEqual([]);
    expect(w.fresh()).toBeNull();
    expect(lockFree(w)).toBe(true);
  });
  test("fresh-take reads the request and his answer again under the lock before it publishes: what landed after its screen read ends nothing (follow-up 1)", async () => {
    const cases: [string, (w: ReturnType<typeof world>, at: number) => void, string][] = [
      ["answered", (w, at) => writeFileSync(w.p.answered, `${at + 8}\n`), "set aside: he answered since"],
      ["cleared quietly", (w) => writeFileSync(w.p.stuck, JSON.stringify({})), "set aside: no quiet stop asks for it now"],
      ["transcript moved", (w, at) => writeFileSync(w.p.hourly, JSON.stringify({ ...JSON.parse(readFileSync(w.p.hourly, "utf8")), grew: at + 8 })), "set aside: his transcript moved since"],
      ["a newer mark", (w, at) => writeFileSync(w.p.fresh, `${E} ${"b".repeat(16)} ${at + 8} none\n`), "declined: the mark changed meanwhile"],
    ];
    for (const [what, land, said] of cases) {
      const w = world();
      w.runner = false;
      const at = await frozen(w);
      const out = freshTake(w.p, at + 10, E, "own", { ...w.io(), between: () => land(w, at) });
      expect([what, out]).toEqual([what, said]);
      expect([what, existsSync(w.p.freshTaken)]).toEqual([what, false]);
      expect([what, lockFree(w)]).toEqual([what, true]);
    }
  });
  test("fresh-take waits while the lock is held, and takes it once its holder lets go (follow-up 1)", async () => {
    const w = world();
    w.runner = false;
    const at = await frozen(w);
    const pass = w.stuck().freshPass!;
    const held = freshLockTry(w.p)!;
    expect(held).not.toBeNull();
    expect(freshTake(w.p, at + 10, E, "own", w.io())).toBe("wait: the fresh lock is held");
    expect(w.fresh()).not.toBeNull();                               // kept for the next look
    expect(existsSync(w.p.freshTaken)).toBe(false);
    closeSync(held);
    expect(freshTake(w.p, at + 20, E, "own", w.io())).toBe(`end ${pass}`);
    expect(lockFree(w)).toBe(true);
  });

  // -- follow-up 2: a take abandoned ----------------------------------------------------------------
  test("the judge: a take with no fresh-done expires after TAKEN_EXPIRE_S, and only an answer to an ask after it clears, quietly (follow-up 2)", () => {
    const at = T;
    const st = { raised: "frozen" as const, at, told: false, fresh: at, freshRun: E, freshPass: "a".repeat(16), taken: at + 10 };
    const f = { limit: null, excused: false, judge: true };
    const after = { asked: at + 60, answered: at + 70 };
    expect(stopJudge(st, { ...f, h: after, now: at + 10 + TAKEN_EXPIRE_S - 1 }).clear).toBeUndefined();   // still pending
    const j = stopJudge(st, { ...f, h: after, now: at + 10 + TAKEN_EXPIRE_S });
    expect(j.clear).toBe(true);
    expect(j.told).toBeUndefined();
    expect(j.tell).toBeUndefined();
    expect(j.st.raised).toBeUndefined();
    expect(j.st.heals).toBeUndefined();                              // nothing was restarted: no heal counted
    expect(stopJudge(st, { ...f, h: { asked: at + 5, answered: at + 70 }, now: at + 600 }).clear).toBeUndefined();   // asked before the take
    expect(stopJudge({ ...st, ended: at + 15 }, { ...f, h: after, now: at + 300 }).clear).toBeUndefined();          // fresh-done: not abandoned
    expect(TAKEN_EXPIRE_S).toBeLessThan(FRESH_WAIT_S + SLACK_S);    // it expires before the no-start tell
  });
  test("a take whose run is never ended: his next answer clears quietly, with no false no-start tell (follow-up 2)", async () => {
    const w = world();
    w.runner = false;
    const at = await frozen(w);
    fromRaise(w);
    expect(freshTake(w.p, at + 10, E, "own", w.io())).toBe(`end ${w.stuck().freshPass}`);   // killed before it printed end
    w.answers = true;
    await run(w, at + PASS_EVERY_S, at + 3600);
    expect(w.tells()).toEqual([]);
    expect(w.clears()).toEqual([]);
    expect(w.raised()).toBe(false);
    expect(existsSync(w.p.freshTaken)).toBe(false);
    expect(w.stuck().freshAt).toBeUndefined();                       // no fresh start happened
  });
  test("an abandoned take with no answer is still told that he couldn't be started fresh, at the no-start deadline (follow-up 2; round 3, 2)", async () => {
    const w = world();
    w.runner = false;
    const at = await frozen(w);
    fromRaise(w);
    freshTake(w.p, at + 10, E, "own", w.io());
    await run(w, at + PASS_EVERY_S, at + 2 * PASS_EVERY_S);
    expect(w.tells()).toEqual([]);                                     // inside the window after the take expires
    await run(w, at + 3 * PASS_EVERY_S, at + 4 * PASS_EVERY_S);
    expect(w.tells()).toEqual([["tell", "frozen-nostart", "taken 14 minutes ago and his session not seen ended"]]);
  });
  test("the run script confirms with fresh-done right after it ends the run for end (follow-up 2)", () => {
    const run = readFileSync(join(ROOT, "rootfs/etc/services.d/cain/run"), "utf8");
    expect(run).toMatch(/end_his_session \|\| fail_closed\n\s+bg_wait timeout 30 bun "\$OPT\/probe\/main\.ts" fresh-done "\$\{run_id:-\}" "\$fresh_pass"/);
    expect(run).toContain('""|"wait: "*|"declined: "*) ;;');
  });

  // -- follow-up 3: the day's heals line --------------------------------------------------------------
  test("the line, on its day, the day after, and once its day has passed (follow-up 3)", () => {
    const at = localTime(2026, 11, 20, 21, 15, TZ);
    expect(healsLine({ n: 4, at }, at + 60, TZ)).toBe("Cain froze and was restarted 4 times today. Each fresh start brought him back.");
    expect(healsLine({ n: 4, at }, localTime(2026, 11, 21, 8, 0, TZ), TZ))
      .toBe("In the 24 hours up to yesterday at 9:15 PM, Cain froze and was restarted 4 times. Each fresh start brought him back.");
    expect(healsLine({ n: 4, at }, at + HEALS_DAY_S - 1, TZ)).not.toBeNull();
    expect(healsLine({ n: 4, at }, at + HEALS_DAY_S, TZ)).toBeNull();
  });
  test("a line whose day passed before it reached him is dropped, never said (follow-up 3)", async () => {
    const w = world();
    owe(w, { says: [{ n: 4, at: T - HEALS_DAY_S }] });
    await run(w, T, T + 1800);
    expect(says(w)).toEqual([]);
    expect(w.stuck().says).toBeUndefined();
  });
  test("a newer day's count queues behind a line still owed, never in its place (follow-up 3)", () => {
    const at = T;
    const old = { n: 4, at: at - HEALS_DAY_S + 600 };
    const st = { raised: "frozen" as const, at, told: false, fresh: at, freshRun: E, freshPass: "a".repeat(16), taken: at + 10, ended: at + 15,
      restarted: at + 25, freshAt: at + 25, heals: [at - 3000, at - 2000, at - 1000], healsTold: at - HEALS_DAY_S - 10, says: [old] };
    const j = stopJudge(st, { limit: null, excused: false, judge: true, h: { asked: at + 300, answered: at + 330 }, now: at + 600 });
    expect(j.clear).toBe(true);
    expect(j.st.says).toEqual([old, { n: 4, at: at + 600 }]);
  });
  test("the line is taken off before it is said: a state write that fails after delivery never says it twice (follow-up 3)", async () => {
    const w = world();
    owe(w, { says: [{ n: 4, at: T - 60 }] });
    const broken = (f: string) => { if (f === w.p.stuck || f === w.p.stuckTold) throw new Error("disk"); };
    w.say = () => { w.faults.write = broken; return 0; };
    try { await w.pass(T); } finally { w.faults.write = undefined; }
    await run(w, T + 300, T + 3600);
    expect(says(w).length).toBe(1);
    expect(w.stuck().says).toBeUndefined();
  });
  test("a write that fails before the send: nothing said that pass, and said once at the next (follow-up 3)", async () => {
    const w = world();
    owe(w, { says: [{ n: 4, at: T - 60 }] });
    w.faults.write = (f: string) => { if (f === w.p.stuck || f === w.p.stuckTold) throw new Error("disk"); };
    try { await w.pass(T); } finally { w.faults.write = undefined; }
    expect(says(w)).toEqual([]);
    await run(w, T + 300, T + 3600);
    expect(says(w)).toEqual([["say", "Cain froze and was restarted 4 times today. Each fresh start brought him back.", "quiet"]]);
  });
  test(`after ${SAY_TRIES} failed sends, every line still owed goes as one grouped alarm, once (follow-up 3)`, async () => {
    const w = world();
    owe(w, { says: [{ n: 4, at: T - 7200 }, { n: 5, at: T - 60 }] });
    w.say = () => 1;
    await run(w, T, T + 3 * 3600);
    expect(says(w).length).toBe(SAY_TRIES);
    const alarms = w.notices.filter((n) => n[0] === "tell" && n[1] === "heals-unsaid");
    expect(alarms.map((a) => a.slice(0, 3))).toEqual([["tell", "heals-unsaid", "4 times in the 24 hours up to today at 8:00 AM; 5 times in the 24 hours up to today at 9:59 AM"]]);
    expect(alarms[0][3]).toMatch(/^[0-9a-f]{16}$/);                  // the raise's own fingerprint (round 2, C)
    expect(w.stuck().says).toBeUndefined();
    const NOTICE_TEXT = Bun.spawnSync(["bash", NOTICE, "text", "heals-unsaid", alarms[0][2]], { stdout: "pipe" }).stdout.toString();
    expect(NOTICE_TEXT).toContain("each fresh start brought him back (4 times in the 24 hours up to today at 8:00 AM; 5 times");
  });
  test("a line kept by 0.25.2 (sayOwed) is read as a count made when it came due, and said once (follow-up 3)", async () => {
    const w = world();
    owe(w, { healsTold: T - 600, sayOwed: "Cain froze and was restarted 4 times today. Each fresh start brought him back." });
    await run(w, T, T + 1800);
    expect(says(w)).toEqual([["say", "Cain froze and was restarted 4 times today. Each fresh start brought him back.", "quiet"]]);
    expect(JSON.parse(readFileSync(w.p.stuck, "utf8")).sayOwed).toBeUndefined();
  });

  // -- follow-up 4: the fallback never shadows stuck.json -------------------------------------------
  test("a fallback whose removal failed never hides a later stuck.json: the clear is told once and stays (follow-up 4)", async () => {
    const w = world();
    mkdirSync(w.p.dir, { recursive: true, mode: 0o700 });
    mkdirSync(w.p.stuck);                                             // stuck.json can't be written: the fallback keeps it
    await w.pass(T);
    w.answers = false;
    await run(w, T + 300, T + 3600);
    expect(w.tells()).toEqual([["tell", "frozen", "asked 10 minutes ago"]]);
    expect(existsSync(w.p.stuckTold)).toBe(true);
    rmSync(w.p.stuck, { recursive: true });                           // writable again
    w.faults.rm = (f: string) => { if (f === w.p.stuckTold) throw new Error("busy"); };
    try {
      w.answers = true;
      await run(w, T + 3600 + 300, T + 5 * 3600);
    } finally { w.faults.rm = undefined; }
    expect(existsSync(w.p.stuckTold)).toBe(true);                    // its removal failed every time
    expect(w.clears()).toEqual([["clear", "stuck"]]);
    expect(w.raised()).toBe(false);
    expect(w.tells().length).toBe(1);
  });
  test("readStuck: the newer of the two files, by the sequence both carry; equal or unnumbered, the fallback (follow-up 4)", () => {
    const w = world();
    mkdirSync(w.p.dir, { recursive: true, mode: 0o700 });
    mkdirSync(w.p.run, { recursive: true, mode: 0o700 });
    writeFileSync(w.p.stuck, JSON.stringify({ heals: [1], kept: 5 }));
    writeFileSync(w.p.stuckTold, JSON.stringify({ raised: "frozen", at: 1, kept: 4 }));
    expect(readStuck(w.p)).toEqual({ heals: [1] });
    writeFileSync(w.p.stuckTold, JSON.stringify({ raised: "frozen", at: 1, kept: 6 }));
    expect(readStuck(w.p)).toEqual({ raised: "frozen", at: 1 });
    writeFileSync(w.p.stuck, JSON.stringify({ heals: [1] }));
    writeFileSync(w.p.stuckTold, JSON.stringify({ raised: "frozen", at: 1 }));
    expect(readStuck(w.p)).toEqual({ raised: "frozen", at: 1 });
  });

  // -- point 5: the run script's comment reads whole --------------------------------------------------
  test("the run script's fresh-mark comment reads whole, even with any line naming the owner taken out", () => {
    const run = readFileSync(join(ROOT, "rootfs/etc/services.d/cain/run"), "utf8");
    const to = run.indexOf("  if [ -e /run/cain/probe/fresh ]; then");
    const from = run.lastIndexOf("  # His session didn't answer the liveness check and nothing moved", to);
    const lines = run.slice(from, to).split("\n").filter((l) => l.trim());
    expect(lines.every((l) => l.startsWith("  # "))).toBe(true);
    expect(lines.filter((l) => /Dane/.test(l))).toEqual([]);
    const said = lines.map((l) => l.slice(4)).join(" ");
    expect(said).toContain("the probe's hour runs from it; the 30 minutes run from his last sign of life.");
    expect(said).toMatch(/when one was already made within the hour before this freeze\.$/);
  });
});

describe("the quiet heal's follow-ups, round 2 (0.25.3)", () => {
  const E = "e".repeat(16);
  async function frozen(w: ReturnType<typeof world>) {
    await w.pass(T);
    w.answers = false;
    return (await toldAt(w, T + 300, T + 3600))!;
  }
  const says = (w: ReturnType<typeof world>) => w.notices.filter((n) => n[0] === "say");
  const alarms = (w: ReturnType<typeof world>) => w.notices.filter((n) => n[0] === "tell" && n[1] === "heals-unsaid");
  const owe = (w: ReturnType<typeof world>, st: object) => { mkdirSync(w.p.dir, { recursive: true, mode: 0o700 }); writeFileSync(w.p.stuck, JSON.stringify(st)); };
  const LINE = "Cain froze and was restarted 4 times today. Each fresh start brought him back.";

  // -- A: fresh-take reads his live screen, his transcript and the request's age again under the lock -----
  test("a draft, a dialog, a turn or a transcript change that starts while fresh-take waits for the lock ends nothing (round 2, A)", async () => {
    const DIALOG = `Do you want to proceed?\n❯ 1. Yes\n  2. No\nEsc to cancel\n`;
    const cases: [string, (w: ReturnType<typeof world>) => void, string][] = [
      ["draft", (w) => { w.view = { capture: READY, prompt: "draft\nhalf a sentence", screen: "other" }; }, "set aside: an unsent draft on his screen"],
      ["dialog", (w) => { w.view = { capture: DIALOG, prompt: "dialog", screen: "other" }; }, "set aside: a dialog on his screen"],
      ["turn", (w) => { w.view = { capture: working(30), prompt: "other", screen: "working" }; }, "set aside: a turn at work on his screen"],
      ["transcript", (w) => { w.transcript = `${w.transcript}${REAL_ENTRY(9)}\n`; }, "set aside: his transcript moved since"],
      ["no screen", (w) => { w.capture = false; }, "set aside: his screen couldn't be read"],
    ];
    for (const [what, land, said] of cases) {
      const w = world();
      w.runner = false;
      w.transcript = toolCall(T + 600) + "\n";                       // a tool call from before the freeze: a working screen is a turn
      const at = await frozen(w);
      const out = freshTake(w.p, at + 10, E, "own", { ...w.io(), between: () => land(w) });
      expect([what, out]).toEqual([what, said]);
      expect([what, existsSync(w.p.freshTaken)]).toEqual([what, false]);
      expect([what, w.fresh()]).toEqual([what, null]);
      expect([what, lockFree(w)]).toEqual([what, true]);
    }
  });
  test("a mark that went past its age while fresh-take waited for the lock ends nothing (round 2, A)", async () => {
    const w = world();
    w.runner = false;
    const at = await frozen(w);
    const out = freshTake(w.p, at + FRESH_WAIT_S, E, "own", { ...w.io(), between: () => Bun.sleepSync(1100) });
    expect(out).toBe("set aside: stale by the time the lock was had");
    expect(existsSync(w.p.freshTaken)).toBe(false);
  });

  // -- B: a line is kept in flight, never taken out before its send ------------------------------------
  test("the line stays in the state, marked in flight with its delivery id, while it is sent (round 2, B)", async () => {
    const w = world();
    owe(w, { says: [{ n: 4, at: T - 60 }] });
    let during: any[] | undefined;
    w.say = () => { during = w.stuck().says; return 0; };
    await w.pass(T);
    expect(during).toEqual([{ n: 4, at: T - 60, id: `${T - 60}-4`, flight: T }]);
    expect(w.stuck().says).toBeUndefined();                          // delivered: taken out only now
  });
  test("a send that fails while the state can't be written loses nothing: the line goes out once as the alarm (round 2, B)", async () => {
    const w = world();
    owe(w, { says: [{ n: 4, at: T - 60 }] });
    const broken = (f: string) => { if (f === w.p.stuck || f === w.p.stuckTold) throw new Error("disk"); };
    w.say = () => { w.faults.write = broken; return 1; };            // not delivered, and the put-back fails
    try { await w.pass(T); } finally { w.faults.write = undefined; w.say = undefined; }
    expect(w.stuck().says).toMatchObject([{ n: 4, flight: T }]);    // still there, in flight
    await run(w, T + 300, T + 3600);
    expect(says(w).length).toBe(1);
    expect(alarms(w).map((a) => a.slice(0, 3))).toEqual([["tell", "heals-unsaid", "4 times in the 24 hours up to today at 9:59 AM"]]);
    expect(w.stuck().says).toBeUndefined();
  });
  test("a line found in flight from an earlier pass (its send's outcome lost) goes once through the grouped alarm, never said again (round 2, B)", async () => {
    const w = world();
    owe(w, { says: [{ n: 4, at: T - 600, id: `${T - 600}-4`, flight: T - 300 }, { n: 5, at: T - 60 }] });
    await run(w, T, T + 3600);
    expect(says(w)).toEqual([]);
    expect(alarms(w).length).toBe(1);
    expect(alarms(w)[0][2]).toBe("4 times in the 24 hours up to today at 9:50 AM; 5 times in the 24 hours up to today at 9:59 AM");
    expect(w.stuck().says).toBeUndefined();
  });

  // -- C: only notice.sh's delivered code counts, and each raise is a new one ---------------------------
  test("the grouped alarm counts as delivered only on notice.sh's 0: an exit 1 or 5 keeps every line, told again with the same ref (round 2, C; round 3, 1)", async () => {
    for (const code of [1, 5]) {
      const w = world();
      owe(w, { says: [{ n: 4, at: T - 60, tries: SAY_TRIES }] });
      const orig = w.code;
      w.code = code;
      await w.pass(T);
      expect([code, w.stuck().says?.length]).toEqual([code, 1]);    // not delivered: kept
      w.code = orig;
      await w.pass(T + 300);
      const a = alarms(w);
      expect([code, a.length]).toEqual([code, 2]);
      expect(a[0][3]).toBe(a[1][3]);                                  // the same raise, retried (round 3, 1)
      expect([code, w.stuck().says]).toEqual([code, undefined]);
    }
  });
  function rig() {
    const dir = mkdtempSync(join(tmpdir(), "heals-notice-"));
    mkdirSync(join(dir, "opt"));
    writeFileSync(join(dir, "opt", "alert.sh"), `#!/bin/bash\nprintf '%s\\n' "\${1//$'\\n'/ }" >> "${dir}/bot"\n`, { mode: 0o755 });
    writeFileSync(join(dir, "options.json"), JSON.stringify({ notice_hook: "h".repeat(40) }));
    const posts: any[] = [];
    const server = Bun.serve({ port: 0, async fetch(req) { posts.push(await req.json()); return new Response("ok"); } });
    const env = { ...process.env, NOTICE_OPT: join(dir, "opt"), NOTICE_DATA: dir, NOTICE_OPTIONS: join(dir, "options.json"),
      NOTICE_URL: `http://127.0.0.1:${server.port}`, NOTICE_PROBED: join(dir, "probed"), NOTICE_BOOT: String(Math.floor(Date.now() / 1000)) };
    const call = async (...a: string[]) => { const pr = Bun.spawn(["bash", NOTICE, ...a], { env, stdout: "pipe", stderr: "pipe" }); return await pr.exited; };
    const bot = () => existsSync(join(dir, "bot")) ? readFileSync(join(dir, "bot"), "utf8").trim().split("\n") : [];
    return { server, call, bot, on: () => posts.filter((x) => x.state === "on" && x.alarm === "heals-unsaid") };
  }
  test("two heals-unsaid alarms on different days, worded the same, both reach the owner; the same raise told again after delivery sends nothing and exits 0 (round 2, C; round 3, 1)", async () => {
    const { server, call, bot, on } = rig();
    try {
      const words = "4 times in the 24 hours up to today at 8:00 AM";
      expect(await call("tell", "heals-unsaid", words, "a".repeat(16))).toBe(0);     // one day
      expect(await call("tell", "heals-unsaid", words, "a".repeat(16))).toBe(0);     // the same raise again: delivered already, nothing new
      expect(bot().length).toBe(1);
      expect(on().length).toBe(1);
      expect(await call("tell", "heals-unsaid", words, "b".repeat(16))).toBe(0);     // another day, the same words
      expect(bot().length).toBe(2);
      expect(on().length).toBe(2);
      expect(await call("tell", "frozen", "asked 10 minutes ago", "c".repeat(16))).toBe(0);   // other alarms take no fingerprint
      expect(await call("tell", "frozen", "asked 10 minutes ago", "d".repeat(16))).toBe(0);
      expect(bot().length).toBe(3);
    } finally { server.stop(true); }
  });

  // -- D: a kernel lock, never removed, never taken over ----------------------------------------------
  test("a held lock whose file looks old is never taken over or removed: fresh-take waits (round 2, D)", async () => {
    const w = world();
    w.runner = false;
    const at = await frozen(w);
    const held = freshLockTry(w.p)!;
    const old = Date.now() / 1000 - 3600;
    utimesSync(w.p.freshLock, old, old);                             // what the exclusive-create lock read as stale
    try {
      expect(freshTake(w.p, at + 10, E, "own", w.io())).toBe("wait: the fresh lock is held");
      expect(existsSync(w.p.freshLock)).toBe(true);
      expect(existsSync(w.p.freshTaken)).toBe(false);
      expect(freshLockTry(w.p)).toBeNull();                          // still the holder's
    } finally { closeSync(held); }
    expect(freshTake(w.p, at + 20, E, "own", w.io())).toBe(`end ${w.stuck().freshPass}`);
    expect(existsSync(w.p.freshLock)).toBe(true);                    // let go, never unlinked
    expect(lockFree(w)).toBe(true);
  });
  test("a holder that ends without letting go holds nothing: the kernel lets go with it (round 2, D)", () => {
    const w = world();
    mkdirSync(w.p.run, { recursive: true, mode: 0o700 });
    const script = join(w.dir, "holder.ts");
    writeFileSync(script, `import { freshLockTry, paths } from ${JSON.stringify(join(ROOT, "rootfs/opt/cain/probe/main.ts"))};
const fd = freshLockTry(paths({ PROBE_DIR: ${JSON.stringify(w.p.dir)}, PROBE_RUN: ${JSON.stringify(w.p.run)} }));
console.log(fd === null ? "busy" : "held");
process.exit(0);
`);
    const held = freshLockTry(w.p)!;
    expect(Bun.spawnSync(["bun", script]).stdout.toString().trim()).toBe("busy");   // another process sees it held
    closeSync(held);
    expect(Bun.spawnSync(["bun", script]).stdout.toString().trim()).toBe("held");   // took it, then exited holding it
    expect(lockFree(w)).toBe(true);
  });

  // -- E: an abandoned take's clear counts nothing ----------------------------------------------------
  test("an abandoned take's clear adds no heal and sets no freshOk (round 2, E)", () => {
    const at = T;
    const st = { raised: "frozen" as const, at, told: false, fresh: at, freshRun: E, freshPass: "a".repeat(16), taken: at + 10,
      heals: [at - 5000], freshAt: at - 5000 };
    const j = stopJudge(st, { limit: null, excused: false, judge: true, h: { asked: at + 500, answered: at + 520 }, now: at + 10 + TAKEN_EXPIRE_S });
    expect(j.clear).toBe(true);
    expect(j.st).toEqual({ heals: [at - 5000], freshAt: at - 5000 });   // nothing added: no null heal, no freshOk
  });

  // -- F: the bound covers the run script's worst case, plus one probe interval -------------------------
  test("a take still being carried out at the run script's worst case is not read as abandoned (round 2, F)", () => {
    const at = T;
    const st = { raised: "frozen" as const, at, told: false, fresh: at, freshRun: E, freshPass: "a".repeat(16), taken: at + 10 };
    // His old run answers an ask after the take, before the run script ends it: nothing clears yet.
    const j = stopJudge(st, { limit: null, excused: false, judge: true, h: { asked: at + 100, answered: at + 120 }, now: at + 10 + 300 });
    expect(j.clear).toBeUndefined();
    expect(TAKEN_EXPIRE_S).toBe(TAKE_WORST_S + PASS_EVERY_S);
    expect(TAKEN_EXPIRE_S).toBeLessThan(FRESH_WAIT_S + SLACK_S);
    // TAKE_WORST_S is the sum of the run script's own timeouts from the taken marker on.
    const run = readFileSync(join(ROOT, "rootfs/etc/services.d/cain/run"), "utf8");
    expect(run).toContain('bg_wait timeout 30 bun "$OPT/probe/main.ts" fresh-take');
    expect(run).toContain('timeout 30 bun "$OPT/probe/main.ts" fresh-done');
    const end = run.slice(run.indexOf("end_his_session() {"), run.indexOf("fail_closed() {"));
    expect(end).toContain('timeout 30 bun "${OPT:-/opt/cain}/probe/main.ts" session-asked');
    expect(end).toContain("timeout 10 $TMUX_CMD -u kill-session");
    expect(end).toContain("for i in 1 2 3; do");
    expect(end).toContain("timeout 10 setpriv");
    expect(TAKE_WORST_S).toBe(30 + 30 + 10 + 3 * (10 + 1) + 30);
  });

  // -- G: 0.25.2's line migrated, a future count clamped ----------------------------------------------
  test("a 0.25.2 line with no healsTold is migrated with the time now, and one that can't be read is dropped with a log line (round 2, G)", () => {
    const w = world();
    owe(w, { sayOwed: LINE });
    expect(readStuck(w.p, T)).toEqual({ says: [{ n: 4, at: T }] });
    owe(w, { sayOwed: "something else" });
    const logs: string[] = [];
    const orig = console.log;
    console.log = (m: string) => { logs.push(m); };
    try { expect(readStuck(w.p, T)).toEqual({}); } finally { console.log = orig; }
    expect(logs).toContain("[cain] probe: a line of the day's quiet heals kept by an earlier version couldn't be read: dropped");
  });
  test("a count dated ahead of now is said as today's, never dropped (round 2, G)", async () => {
    expect(healsLine({ n: 4, at: T + 120 }, T, TZ)).toBe(LINE);
    const w = world();
    owe(w, { says: [{ n: 4, at: T + 600 }] });
    await w.pass(T);
    expect(says(w)).toEqual([["say", LINE, "quiet"]]);
  });

  // -- H: no module-level fault hook ------------------------------------------------------------------
  test("faults come only through a pass's or a take's dependencies, and last only for that call (round 2, H)", async () => {
    const M = await import("../rootfs/opt/cain/probe/main");
    expect("faults" in M).toBe(false);
    const w = world();
    w.faults.write = (f: string) => { if (f === w.p.alive) throw new Error("disk"); };
    await expect(w.pass(T)).rejects.toThrow("disk");                 // inside the pass, it applies
    M.writeWhole(w.p.alive, "1\n");                                   // outside it, nothing is made to fail
    expect(readFileSync(w.p.alive, "utf8")).toBe("1\n");
  });
});

describe("delivery: his bot and the phone, both at the raise, once a stop", () => {
  function rig() {
    const dir = mkdtempSync(join(tmpdir(), "stuck-notice-"));
    mkdirSync(join(dir, "opt"));
    writeFileSync(join(dir, "opt", "alert.sh"), `#!/bin/bash\nprintf '%s\\n' "\${1//$'\\n'/ }" >> "${dir}/bot"\n`, { mode: 0o755 });
    const hook = "h".repeat(40);
    writeFileSync(join(dir, "options.json"), JSON.stringify({ notice_hook: hook }));
    const posts: any[] = [];
    const server = Bun.serve({ port: 0, async fetch(req) { posts.push({ path: new URL(req.url).pathname, body: await req.json() }); return new Response("ok"); } });
    const env = { ...process.env, NOTICE_OPT: join(dir, "opt"), NOTICE_DATA: dir, NOTICE_OPTIONS: join(dir, "options.json"),
      NOTICE_URL: `http://127.0.0.1:${server.port}`, NOTICE_PROBED: join(dir, "probed"), NOTICE_DAY_S: "1",
      NOTICE_BOOT: String(Math.floor(Date.now() / 1000)) };   // the App just started: the site feed's watch (main's 0.21.0) stays quiet
    const call = async (...a: string[]) => { const pr = Bun.spawn(["bash", NOTICE, ...a], { env, stdout: "pipe", stderr: "pipe" }); return await pr.exited; };
    const bot = () => readFileSync(join(dir, "bot"), "utf8").trim().split("\n");
    return { hook, posts, server, call, bot, on: () => posts.filter((x) => x.body.state === "on") };
  }
  test("notice.sh tell usage-limit posts to Home Assistant and his bot at once, never daily again, and clear stuck brings both down", async () => {
    const { hook, posts, server, call, bot, on } = rig();
    try {
      expect(await call("tell", "usage-limit", "seen on his screen")).toBe(0);
      expect(posts.map((x) => [x.path, x.body.state, x.body.group, x.body.alarm])).toEqual([[`/api/webhook/${hook}`, "on", "stuck", "usage-limit"]]);
      expect(posts[0].body.title).toBe("Cain hit his Claude usage limit");
      // Cain 0.27.2, the format: his bot says the title in bold and the text without the stock sentence (one line here).
      expect(bot()).toEqual([`**Cain hit his Claude usage limit** ${posts[0].body.message.replace(" The Cain App's log has the details.", "")}`]);
      await Bun.sleep(1100);                                            // past the (shortened) day
      expect(await call("tell", "usage-limit", "seen on his screen")).toBe(0);
      expect(await call("tick")).toBeLessThanOrEqual(1);
      expect(on().length).toBe(1);                                      // not repeated
      expect(bot().length).toBe(1);
      expect(await call("clear", "stuck")).toBe(0);
      expect(posts.at(-1).body).toMatchObject({ state: "clear", group: "stuck", title: "Cain is answering again" });
      expect(bot().at(-1)).toContain("Cain answered the App's liveness check again");
    } finally { server.stop(true); }
  });
  test("tell frozen, clear, tell frozen: two sends to Home Assistant (point 10)", async () => {
    const { server, call, on } = rig();
    try {
      expect(await call("tell", "frozen", "asked 10 minutes ago")).toBe(0);
      expect(await call("clear", "stuck")).toBe(0);
      expect(await call("tell", "frozen", "asked 10 minutes ago")).toBe(0);
      expect(on().map((x) => x.body.alarm)).toEqual(["frozen", "frozen"]);
    } finally { server.stop(true); }
  });
  test("frozen upgraded to usage-limit reaches the phone too", async () => {
    const { server, call, on } = rig();
    try {
      expect(await call("tell", "frozen", "asked 10 minutes ago")).toBe(0);
      expect(await call("tell", "usage-limit", "seen after he stopped answering")).toBe(0);
      expect(on().map((x) => x.body.alarm)).toEqual(["frozen", "usage-limit"]);
    } finally { server.stop(true); }
  });
  test("the texts name the cause and ask nothing of him", () => {
    for (const k of ["usage-limit", "frozen", "frozen-unhealed", "frozen-again", "frozen-nostart"]) {
      const r = Bun.spawnSync(["bash", NOTICE, "text", k, "x"]);
      expect([k, r.exitCode]).toEqual([k, 0]);
      expect(r.stdout.toString()).not.toMatch(/—|restart|tap /i);
    }
  });
  test("each way a frozen session is told reads apart (0.25.2 round 1, 8)", () => {
    const text = (k: string) => Bun.spawnSync(["bash", NOTICE, "text", k, "x"]).stdout.toString();
    const all = ["frozen", "frozen-unhealed", "frozen-again", "frozen-nostart"].map(text);
    expect(new Set(all.map((t) => t.split("\n")[1])).size).toBe(4);
    expect(text("frozen")).not.toContain("fresh");                 // as before 0.25.2: nothing was started fresh
    expect(text("frozen-unhealed")).toContain("the fresh start did not bring him back");
    expect(text("frozen-again").split("\n")[0]).toBe("Cain froze again");
    expect(text("frozen-again")).toContain("froze again within the hour after a fresh start had brought him back");
    expect(text("frozen-nostart")).toContain("could not start it fresh");
  });
});

describe("the quiet heal's follow-ups, round 3 (0.25.3)", () => {
  const E = "e".repeat(16);
  const alarms = (w: ReturnType<typeof world>) => w.notices.filter((n) => n[0] === "tell" && n[1] === "heals-unsaid");
  const owe = (w: ReturnType<typeof world>, st: object) => { mkdirSync(w.p.dir, { recursive: true, mode: 0o700 }); writeFileSync(w.p.stuck, JSON.stringify(st)); };
  // notice.sh with his bot and Home Assistant each up or down: a "down" flag file makes each refuse.
  function rig() {
    const dir = mkdtempSync(join(tmpdir(), "heals-down-"));
    mkdirSync(join(dir, "opt"));
    writeFileSync(join(dir, "opt", "alert.sh"), `#!/bin/bash\n[ -e "${dir}/bot-down" ] && exit 1\nprintf '%s\\n' "\${1//$'\\n'/ }" >> "${dir}/bot"\n`, { mode: 0o755 });
    writeFileSync(join(dir, "options.json"), JSON.stringify({ notice_hook: "h".repeat(40) }));
    const posts: any[] = [];
    const server = Bun.serve({ port: 0, async fetch(req) {
      const body = await req.json();
      if (existsSync(join(dir, "ha-down"))) return new Response("down", { status: 500 });
      posts.push(body); return new Response("ok");
    } });
    const env = { ...process.env, NOTICE_OPT: join(dir, "opt"), NOTICE_DATA: dir, NOTICE_OPTIONS: join(dir, "options.json"),
      NOTICE_URL: `http://127.0.0.1:${server.port}`, NOTICE_PROBED: join(dir, "probed"), NOTICE_BOOT: String(Math.floor(Date.now() / 1000)) };
    const call = async (...a: string[]) => { const pr = Bun.spawn(["bash", NOTICE, ...a], { env, stdout: "pipe", stderr: "pipe" }); return await pr.exited; };
    const callSync = (...a: string[]) => Bun.spawnSync(["bash", NOTICE, ...a], { env, stdout: "pipe", stderr: "pipe" }).exitCode;
    const bot = () => existsSync(join(dir, "bot")) ? readFileSync(join(dir, "bot"), "utf8").trim().split("\n") : [];
    const down = (what: "bot" | "ha", on: boolean) => { if (on) writeFileSync(join(dir, `${what}-down`), ""); else rmSync(join(dir, `${what}-down`), { force: true }); };
    return { dir, server, call, callSync, bot, down, on: () => posts.filter((x) => x.state === "on" && x.alarm === "heals-unsaid") };
  }

  // -- 1: a heals-unsaid raise that reached no one is never replaced ----------------------------------
  test("both channels down across two raises: both counts survive, and are delivered once when a channel returns (round 3, 1)", async () => {
    const { server, call, bot, down, on } = rig();
    try {
      down("bot", true); down("ha", true);
      const one = "4 times in the 24 hours up to yesterday at 8:00 AM", two = "5 times in the 24 hours up to today at 9:00 AM";
      expect(await call("tell", "heals-unsaid", one, "a".repeat(16))).toBe(5);       // kept, not yet sent
      expect(await call("tell", "heals-unsaid", two, "b".repeat(16))).toBe(5);       // a new raise: folded in, never replacing
      expect(await call("tell", "heals-unsaid", one, "a".repeat(16))).toBe(5);       // a retry while still down
      expect([bot().length, on().length]).toEqual([0, 0]);
      down("bot", false);                                                              // his bot comes back
      expect(await call("tell", "heals-unsaid", one, "a".repeat(16))).toBe(0);       // delivered now
      expect(await call("tell", "heals-unsaid", two, "b".repeat(16))).toBe(0);       // the folded raise: acknowledged, nothing sent
      expect(await call("tick")).toBe(0);
      expect(bot().length).toBe(1);
      expect(bot()[0]).toContain(one);
      expect(bot()[0]).toContain(two);
      down("ha", false);
      expect(await call("tick")).toBe(0);                                             // Home Assistant gets it once, both counts in it
      expect(on().length).toBe(1);
      expect(on()[0].message).toContain(one);
      expect(on()[0].message).toContain(two);
      expect(await call("tick")).toBe(0);
      expect([bot().length, on().length]).toEqual([1, 1]);
    } finally { server.stop(true); }
  });
  test("the probe keeps a batch's ref and lines before its first send and tells the very same ref until notice.sh delivers it (round 3, 1)", async () => {
    const { dir, server, callSync, bot, down } = rig();
    try {
      // His bot only (a synchronous call here can't be answered by this process's own Home Assistant stand-in).
      writeFileSync(join(dir, "options.json"), "{}");
      const w = world();
      w.real = (...a: string[]) => (a[0] === "tell" && a[1] === "heals-unsaid") ? callSync(...a) : 0;
      down("bot", true);
      owe(w, { says: [{ n: 4, at: T - 600, tries: SAY_TRIES }] });
      let kept: any;
      const orig = w.real;
      w.real = (...a: string[]) => { if (a[1] === "heals-unsaid") kept = w.stuck().says; return orig(...a); };
      await w.pass(T);
      w.real = orig;
      expect(kept).toMatchObject([{ n: 4, flight: T, batch: alarms(w)[0][3] }]);        // kept with its ref before the send
      await run(w, T + 300, T + 900);
      expect(w.stuck().says?.length).toBe(1);                                            // not through: kept
      const refs = new Set(alarms(w).map((a) => a[3]));
      expect(refs.size).toBe(1);                                                          // one ref on every retry
      down("bot", false);
      await run(w, T + 1200, T + 1800);
      expect(bot().length).toBe(1);                                                       // delivered once
      expect(bot()[0]).toContain("4 times in the 24 hours up to today at 9:50 AM");
      expect(w.stuck().says).toBeUndefined();
    } finally { server.stop(true); }
  });

  // -- 2: an abandoned take has a pass's room before the no-start tell ---------------------------------
  const taken = (at: number) => ({ raised: "frozen" as const, at, told: false, fresh: at, freshRun: E, freshPass: "a".repeat(16), taken: at + 10 });
  test("the no-start deadline of a taken mark runs from the taken marker, a full probe interval past its expiry (round 3, 2)", () => {
    expect(TAKEN_NOSTART_S).toBeGreaterThanOrEqual(TAKEN_EXPIRE_S + PASS_EVERY_S);
    const at = T, st = taken(at);
    const f = { limit: null, excused: false, judge: true };
    // A pass inside the window, a full interval after the expiry, with an answer to an ask made after the take: down quietly.
    const inside = at + 10 + TAKEN_EXPIRE_S + PASS_EVERY_S;
    expect(inside).toBeLessThan(at + 10 + TAKEN_NOSTART_S);
    const j = stopJudge(st, { ...f, h: { asked: at + 300, answered: at + 330 }, now: inside });
    expect(j.clear).toBe(true);
    expect(j.tell).toBeUndefined();
    // The same pass with no answer: nothing told yet (before round 3 it was told at 7.5 minutes from the take).
    expect(stopJudge(st, { ...f, h: { asked: at + 300 }, now: inside }).tell).toBeUndefined();
    // An answer to an ask made before the take never counts.
    expect(stopJudge(st, { ...f, h: { asked: at + 5, answered: at + 330 }, now: inside }).clear).toBeUndefined();
    // No answer: told at the deadline.
    expect(stopJudge(st, { ...f, h: { asked: at + 300 }, now: at + 10 + TAKEN_NOSTART_S - 1 }).tell).toBeUndefined();
    expect(stopJudge(st, { ...f, h: { asked: at + 300 }, now: at + 10 + TAKEN_NOSTART_S }).tell?.kind).toBe("frozen-nostart");
  });
  async function abandoned(w: ReturnType<typeof world>) {
    w.runner = false;
    await w.pass(T);
    w.answers = false;
    const at = (await toldAt(w, T + 300, T + 3600))!;
    fromRaise(w);
    const out = freshTake(w.p, at + 10, E, "own", w.io());              // taken, then the run script never ends the run
    expect(out.startsWith("end ")).toBe(true);
    return at;
  }
  test("passes after an abandoned take: his answer to an ask after the take, read inside the window, brings it down quietly (round 3, 2)", async () => {
    const w = world();
    const at = await abandoned(w);
    w.answers = true;                                                   // the old run, never ended, answers the next ask
    await run(w, at + 300, at + 10 + TAKEN_NOSTART_S + 2 * PASS_EVERY_S);
    expect(w.tells()).toEqual([]);
    expect(w.raised()).toBe(false);
    expect(w.stuck().heals).toBeUndefined();                            // no fresh start happened: nothing counted
  });
  test("passes after an abandoned take with no answer: told once it reaches the deadline, not before (round 3, 2)", async () => {
    const w = world();
    const at = await abandoned(w);
    const when = await (async () => { for (let t = at + 300; t <= at + 3600; t += PASS_EVERY_S) { await w.pass(t); if (w.tells().length) return t; } return null; })();
    expect(w.tells().map((n) => n[1])).toEqual(["frozen-nostart"]);
    expect(when! - (at + 10)).toBeGreaterThanOrEqual(TAKEN_NOSTART_S);
    expect(when! - (at + 10)).toBeLessThan(TAKEN_NOSTART_S + PASS_EVERY_S);
  });
  test("an answer that lands just before the no-start tell is read again, and clears quietly instead (round 3, 2)", async () => {
    const w = world();
    const at = await abandoned(w);
    // The pass at the deadline: an ask after the take is open, and his answer lands between the two reads.
    const due = at + 10 + TAKEN_NOSTART_S;
    await run(w, at + 300, due - PASS_EVERY_S);
    expect(w.tells()).toEqual([]);
    const h = JSON.parse(readFileSync(w.p.hourly, "utf8"));
    expect(h.asked).toBeGreaterThan(at + 10);
    expect(h.answered).toBeUndefined();
    w.between = () => writeFileSync(w.p.answered, `${due - 5}\n`);
    await w.pass(due);
    expect(w.tells()).toEqual([]);
    expect(w.raised()).toBe(false);
  });

  // -- 3: flock from the process's own libc, any non-zero held, one alarm when it can't load -------------
  test("flock is found in the C library the process itself has mapped, before the list of names (round 3, 3)", () => {
    const dir = mkdtempSync(join(tmpdir(), "maps-"));
    const maps = join(dir, "maps");
    writeFileSync(maps, [
      "7f0000000000-7f0000001000 r-xp 00000000 08:01 123 /lib/ld-musl-aarch64.so.1",
      "7f0000002000-7f0000003000 r--p 00000000 08:01 124 /usr/lib/aarch64-linux-gnu/libc.so.6",
      "7f0000004000-7f0000005000 r--p 00000000 08:01 125 /usr/lib/aarch64-linux-gnu/libcrypto.so.3",
      "7f0000006000-7f0000007000 rw-p 00000000 00:00 0 [heap]",
    ].join("\n"));
    expect(ownLibcs(maps)).toEqual(["/lib/ld-musl-aarch64.so.1", "/usr/lib/aarch64-linux-gnu/libc.so.6"]);
    expect(ownLibcs().length).toBeGreaterThan(0);                       // this process's own
    expect(flockLoad()).not.toBeNull();
    expect(flockLoad(["no-such-libc.so"])).not.toBeNull();             // loaded once, kept
  });
  test("flock that can't be loaded is logged and raises one alarm, once (round 3, 3)", () => {
    const told: string[][] = [];
    const logs: string[] = [];
    const orig = console.log;
    console.log = (m: string) => { logs.push(m); };
    try {
      expect(flockCheck((...a) => { told.push(a); return 0; }, () => null)).toBe(false);
      expect(flockCheck((...a) => { told.push(a); return 0; }, () => null)).toBe(false);
    } finally { console.log = orig; }
    expect(told.map((a) => a.slice(0, 2))).toEqual([["tell", "fresh-lock"]]);
    expect(logs.filter((l) => l.includes("flock can't be loaded")).length).toBe(2);
    const t = Bun.spawnSync(["bash", NOTICE, "text", "fresh-lock", told[0][2]], { stdout: "pipe" }).stdout.toString();
    expect(t.split("\n")[0]).toBe("Cain's quiet fresh starts are off");
    expect(t).toContain("told as before");
  });
  test("a lock held by another process is waited for, whatever flock answers, and had once it is let go (round 3, 3)", () => {
    const w = world();
    mkdirSync(w.p.run, { recursive: true, mode: 0o700 });
    const script = join(w.dir, "holder.ts");
    writeFileSync(script, `import { closeSync } from "node:fs";
import { freshLockTry, paths } from ${JSON.stringify(join(ROOT, "rootfs/opt/cain/probe/main.ts"))};
const fd = freshLockTry(paths({ PROBE_DIR: ${JSON.stringify(w.p.dir)}, PROBE_RUN: ${JSON.stringify(w.p.run)} }))!;
console.log("held");
await Bun.sleep(800);
closeSync(fd);
`);
    const child = Bun.spawn(["bun", script], { stdout: "pipe" });
    for (let i = 0; i < 200 && lockFree(w); i++) Bun.sleepSync(20);  // until the child holds it
    const t0 = Date.now();
    expect(withFreshLock(w.p, () => "mine")).toBe("mine");
    expect(Date.now() - t0).toBeGreaterThan(100);                      // it waited, then had it
    child.kill();
  });
  test("the image build takes, sees held and lets go of the lock (lock-selftest, in the Dockerfile's check step) (round 3, 3)", () => {
    const dir = mkdtempSync(join(tmpdir(), "selftest-"));
    const r = Bun.spawnSync(["bun", join(ROOT, "rootfs/opt/cain/probe/main.ts"), "lock-selftest", join(dir, "lock")], { stdout: "pipe" });
    expect(r.stdout.toString().trim()).toBe("the fresh lock is taken, held and let go");
    expect(r.exitCode).toBe(0);
    const docker = readFileSync(join(ROOT, "Dockerfile"), "utf8");
    const check = docker.slice(docker.indexOf("RUN find / -xdev -type f -perm /6000"));
    expect(check).toContain('bun /opt/cain/probe/main.ts lock-selftest "$lockdir"');
  });

  // -- 4: the fault hook is the call's own, through an await ------------------------------------------
  test("two overlapping passes, one with a fault hook and one without: each keeps its own across the await (round 3, 4)", async () => {
    const a = world(), b = world();
    for (const w of [a, b]) { await w.pass(T); mkdirSync(w.p.dir, { recursive: true, mode: 0o700 }); writeFileSync(w.p.alarmed, `${T} probe\n`); }
    let goA!: (v: boolean) => void, goB!: (v: boolean) => void;
    a.ping = () => new Promise((r) => { goA = r; });
    b.ping = () => new Promise((r) => { goB = r; });
    b.faults.rm = (f: string) => { if (f.endsWith("alarmed")) throw new Error("b's hook"); };   // would hit A's too, if shared

    const pa = a.pass(T + 300);                                          // A waits at its ping, no hook
    await Bun.sleep(10);
    const pb = b.pass(T + 300).then(() => "done", (e) => String(e));     // B starts meanwhile, with its hook
    await Bun.sleep(10);
    goA(true);
    await pa;                                                            // A finishes while B is still at its await
    expect(existsSync(a.p.alarmed)).toBe(false);                         // A's removal ran without B's hook
    goB(true);
    expect(await pb).toContain("b's hook");                              // B's own hook still applies after A ended
    expect(existsSync(b.p.alarmed)).toBe(true);
  });
});
