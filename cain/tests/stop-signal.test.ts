// Cain 0.21.0: the session stop signal (probe/core.ts stopJudge, probe/main.ts runPass, notice.sh group
// "stuck"). A fake clock drives every case: the probe's pass takes its time as `now`, and nothing here
// sleeps. When his session stops on a usage limit, the owner's phone and chat hear it within 30 minutes; a
// frozen one is started fresh first, quietly (0.25.2), and told only if that didn't bring him back. It
// clears only when he answers a liveness check asked after the raise, out loud only if it was told.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ANSWER_S, ASK_EVERY_S, FRESH_GAP_S, HOLD_MAX_S, LIMIT_PATTERNS, SLACK_S, limitInTranscript, limitOnScreen, localTime, PASS_EVERY_S, stopExcused, stopJudge, STOP_BOUND_S, toolLive,
} from "../rootfs/opt/cain/probe/core";
import { paths, runPass, transcriptTail, TX_ENTRIES, TX_MS, type PassDeps } from "../rootfs/opt/cain/probe/main";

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
  const p = paths({ PROBE_DIR: join(dir, "probe"), PROBE_RUN: join(dir, "run"), CHECKIN_DELIVERED: join(dir, "delivered"), PROBE_GATEWAY: join(dir, "gw") });
  const notices: string[][] = [];
  const w = {
    dir, p, notices, now: T, mode: "own", answers: true, transcript: "" as string, tmux: true, capture: true, code: 0,
    view: { capture: READY, prompt: "ready", screen: "ready" } as View,
    // One 5 minute pass at w.now: a live session answers an ask left for it (the broker's mark).
    async pass(at = w.now) {
      w.now = at;
      writeFileSync(join(dir, "delivered"), `${at - 60}\n`);
      writeFileSync(join(dir, "gw"), `connected ${at - 20}\n`);
      const d: PassDeps = {
        p, now: at, tz: TZ, mode: w.mode, plugin: () => true, tmux: () => w.tmux, screen: () => w.capture ? w.view.screen as any : "other",
        view: () => w.capture ? { capture: w.view.capture, prompt: w.view.prompt } : null,
        transcript: () => w.transcript ? { sig: w.transcript, tail: w.transcript } : null,
        ping: async () => true, notice: (...a) => { notices.push(a); return a[0] === "tell" || (a[0] === "clear" && a[1] === "stuck") ? w.code : 0; },
      };
      const r = await runPass(d);
      if (w.answers && existsSync(p.ask)) { writeFileSync(p.answered, `${at + 30}\n`); rmSync(p.ask); }
      return r;
    },
    tells: () => notices.filter((n) => n[0] === "tell" && (n[1] === "usage-limit" || n[1] === "frozen")),
    clears: () => notices.filter((n) => n[0] === "clear" && n[1] === "stuck"),
    stuck: () => JSON.parse(readFileSync(p.stuck, "utf8")),
    raised: () => existsSync(p.stuck) && JSON.parse(readFileSync(p.stuck, "utf8")).raised !== undefined,
    // His session's current run as root (session.json), as the run script records it.
    session(id: string, at: number) { mkdirSync(p.run, { recursive: true, mode: 0o700 }); writeFileSync(p.session, JSON.stringify({ id, at })); },
    fresh: () => existsSync(join(p.run, "fresh")) ? readFileSync(join(p.run, "fresh"), "utf8").trim() : null,
  };
  return w;
}

// Passes every 5 minutes from `from` until `until` (inclusive), with an optional change before each.
async function run(w: ReturnType<typeof world>, from: number, until: number, each?: (t: number) => void) {
  for (let t = from; t <= until; t += PASS_EVERY_S) { each?.(t); await w.pass(t); }
}
// The first pass at which a stop was raised (told, or healed quietly), from `from` on, or null.
async function toldAt(w: ReturnType<typeof world>, from: number, until: number, each?: (t: number) => void): Promise<number | null> {
  for (let t = from; t <= until; t += PASS_EVERY_S) { each?.(t); await w.pass(t); if (w.tells().length || w.raised()) return t; }
  return null;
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
      w.session("e".repeat(16), T - 600);
      await w.pass(T);                                         // the first ask, answered
      const freeze = T + PASS_EVERY_S + off;
      const told = await toldAt(w, T + PASS_EVERY_S, T + 4 * 3600, (t) => { w.answers = t < freeze; });
      expect([off, told !== null && told - freeze <= 30 * 60]).toEqual([off, true]);
      expect(w.tells()).toEqual([]);
      expect(w.stuck()).toMatchObject({ raised: "frozen", fresh: told, freshAt: told });
      expect(w.stuck().told).toBeUndefined();
      expect(w.fresh()).toBe("e".repeat(16));                 // the run script's mark names this run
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
  });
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
  test("a dialog and a draft that never clear both raise by a fixed time", async () => {
    for (const prompt of ["dialog", "draft\nhalf a sentence"]) {
      const w = world();
      await w.pass(T);                                                  // asked and answered at T
      w.answers = false;
      w.view = { capture: `Do you want to proceed?\n❯ 1. Yes\n  2. No\nEsc to cancel\n`, prompt, screen: "other" };
      const told = await toldAt(w, T + 300, T + 4 * 3600);
      expect([prompt, told !== null && told - T <= STOP_BOUND_S]).toEqual([prompt, true]);
      expect([prompt, w.tells(), w.stuck().raised]).toEqual([prompt, [], "frozen"]);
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
  test("the words elsewhere on his screen and the next ask unanswered: told as the limit", async () => {
    const w = world();
    await w.pass(T);
    w.answers = false;
    w.view = { capture: `> are we near the 5-hour limit reached ∙ resets thing\n${box}\n> \n${box}\n`, prompt: "ready", screen: "ready" };
    await run(w, T + 300, T + 1800);
    expect(w.tells().map((n) => n[1])).toEqual(["usage-limit"]);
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
    await run(w, T, T + 600);
    expect(w.stuck()).toMatchObject({ raised: "frozen", fresh: T + 600 });
    rmSync(w.p.run, { recursive: true, force: true });
    mkdirSync(w.p.run, { recursive: true, mode: 0o700 });
    writeFileSync(w.p.session, JSON.stringify({ id: "a".repeat(16), at: T + 1000 }));
    await run(w, T + 1200, T + 2100);
    expect(w.tells()).toEqual([]);
    expect(w.clears()).toEqual([]);
    expect(w.stuck()).toMatchObject({ raised: "frozen", at: T + 600 });
    // 30 minutes after the fresh start and still no answer: told now, once.
    await run(w, T + 2400, T + 3600);
    expect(w.tells()).toEqual([["tell", "frozen", "his session was started fresh 30 minutes ago and still doesn't answer"]]);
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
    expect(line).toMatch(/\|usage-limit\|frozen\) echo 1|\|frozen\|usage-limit\) echo 1/);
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
  test("started fresh and back: nothing told, nothing cleared out loud, and the run script's mark names the run", async () => {
    const w = world();
    w.session("e".repeat(16), T - 600);
    await w.pass(T);
    w.answers = false;
    const at = await toldAt(w, T + 300, T + 3600);
    expect(w.fresh()).toBe("e".repeat(16));
    // The run script: his session stopped on purpose, and a new run a minute later answers.
    writeFileSync(w.p.asked, `${"e".repeat(16)}\n`);
    rmSync(join(w.p.run, "fresh"));
    await w.pass(at! + 300);
    rmSync(w.p.asked);
    w.session("f".repeat(16), at! + 360);
    w.answers = true;
    await run(w, at! + 600, at! + 3600);
    expect(w.tells()).toEqual([]);
    expect(w.clears()).toEqual([]);
    expect(w.notices.filter((n) => n[1] === "stuck" || n[1] === "frozen")).toEqual([]);
    expect(w.stuck()).toEqual({ freshAt: at });                      // down, the last fresh start kept
  });
  test("a second freeze within the hour of a fresh start is told at once, and its clear is told", async () => {
    const w = world();
    w.session("e".repeat(16), T - 600);
    await w.pass(T);
    w.answers = false;
    const first = (await toldAt(w, T + 300, T + 3600))!;
    w.answers = true;
    await run(w, first + 300, first + 900);                          // back: answered an ask after the raise
    expect(w.raised()).toBe(false);
    w.answers = false;
    const second = (await toldAt(w, first + 1200, first + 3 * 3600))!;
    expect(second - first).toBeLessThan(FRESH_GAP_S);
    expect(w.tells().map((n) => n[1])).toEqual(["frozen"]);
    expect(w.tells()[0][2]).toMatch(/^(asked \d+ minutes ago|no answer and no change in his session for \d+ minutes), and his session was already started fresh \d+ minutes ago$/);
    expect(w.stuck()).toMatchObject({ raised: "frozen", told: true, freshAt: first });
    expect(w.stuck().fresh).toBeUndefined();
    w.answers = true;
    await run(w, second + 300, second + 1800);
    expect(w.clears()).toEqual([["clear", "stuck"]]);
  });
  test("past the hour, a new freeze is healed quietly again", async () => {
    const w = world();
    w.session("e".repeat(16), T - 600);
    await w.pass(T);
    w.answers = false;
    const first = (await toldAt(w, T + 300, T + 3600))!;
    w.answers = true;
    await run(w, first + 300, first + FRESH_GAP_S);
    w.answers = false;
    await toldAt(w, first + FRESH_GAP_S + 300, first + 4 * 3600);
    expect(w.tells()).toEqual([]);
    expect(w.stuck().fresh).toBeGreaterThanOrEqual(first + FRESH_GAP_S);
  });
  test("the judge: a quiet raise, its bound, and the hour", () => {
    const f = { h: { asked: T } as { asked: number; answered?: number }, limit: null, excused: false, judge: true, since: T - 60 };
    const j = stopJudge({}, { ...f, now: T + ANSWER_S });
    expect(j).toEqual({ st: { raised: "frozen", at: T + ANSWER_S, fresh: T + ANSWER_S, freshAt: T + ANSWER_S }, fresh: true });
    const st = j.st;
    expect(stopJudge(st, { ...f, now: T + ANSWER_S + STOP_BOUND_S - SLACK_S - 1 }).tell).toBeUndefined();
    expect(stopJudge(st, { ...f, now: T + ANSWER_S + STOP_BOUND_S - SLACK_S }).tell?.kind).toBe("frozen");
    expect(stopJudge(st, { ...f, now: T + ANSWER_S + STOP_BOUND_S, judge: false }).tell).toBeUndefined();   // another path tells
    const told = stopJudge({ ...st, told: true }, { ...f, now: T + 2 * STOP_BOUND_S });
    expect(told.tell).toBeUndefined();
    const back = stopJudge(st, { ...f, h: { asked: T + 900, answered: T + 930 }, now: T + 1200 });
    expect(back).toEqual({ st: { freshAt: T + ANSWER_S }, clear: true });
    expect(stopJudge({ ...st, told: true }, { ...f, h: { asked: T + 900, answered: T + 930 }, now: T + 1200 }).told).toBe(true);
    // A limit is still told at once, and keeps the last fresh start.
    expect(stopJudge({ freshAt: T }, { ...f, now: T + 60, limit: "screen x" })).toMatchObject({ st: { raised: "usage-limit", told: true, freshAt: T }, tell: { kind: "usage-limit" } });
  });
  test("the run script starts his session fresh only for a mark naming its current run", () => {
    const run = readFileSync(join(ROOT, "rootfs/etc/services.d/cain/run"), "utf8");
    const block = run.slice(run.indexOf("the probe names this run in its fresh mark"), run.indexOf("A question waiting on his screen"));
    expect(block).toContain('[ "$mode" = own ] && [ -n "$run_id" ]');
    expect(block).toContain("rm -f /run/cain/probe/fresh");
    expect(block).toMatch(/if \[ "\$fresh_for" = "\$run_id" \]; then[\s\S]*end_his_session \|\| fail_closed\s+break/);
    expect(paths({}).fresh).toBe("/run/cain/probe/fresh");
  });
});

describe("delivery: his bot and the phone, both at the raise, once a stop", () => {
  function rig() {
    const dir = mkdtempSync(join(tmpdir(), "stuck-notice-"));
    mkdirSync(join(dir, "opt"));
    writeFileSync(join(dir, "opt", "alert.sh"), `#!/bin/bash\nprintf '%s\\n' "$1" >> "${dir}/bot"\n`, { mode: 0o755 });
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
      expect(bot()).toEqual([posts[0].body.message]);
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
    for (const k of ["usage-limit", "frozen"]) {
      const r = Bun.spawnSync(["bash", NOTICE, "text", k, "x"]);
      expect([k, r.exitCode]).toEqual([k, 0]);
      expect(r.stdout.toString()).not.toMatch(/—|restart|tap /i);
    }
  });
});
