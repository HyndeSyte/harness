// Cain 0.21.0: the session stop signal (probe/core.ts stopJudge, probe/main.ts runPass, notice.sh group
// "stuck"). A fake clock drives every case: the probe's pass takes its time as `now`, and nothing here
// sleeps. When his session stops on a usage limit or is frozen, the owner's phone and chat hear it within
// 30 minutes; it clears only when he answers a liveness check asked after the raise.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ANSWER_S, ASK_EVERY_S, LIMIT_PATTERNS, limitInTranscript, limitOnScreen, localTime, PASS_EVERY_S, stopExcused, stopJudge, STOP_BOUND_S,
} from "../rootfs/opt/cain/probe/core";
import { paths, runPass, transcriptTail, type PassDeps } from "../rootfs/opt/cain/probe/main";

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

type View = { capture: string; prompt: string; screen: "ready" | "working" | "other" };
// A world: the probe's folders, a session that answers or not, a screen and a transcript, all set by the test.
function world() {
  const dir = mkdtempSync(join(tmpdir(), "stop-"));
  const p = paths({ PROBE_DIR: join(dir, "probe"), PROBE_RUN: join(dir, "run"), CHECKIN_DELIVERED: join(dir, "delivered"), PROBE_GATEWAY: join(dir, "gw") });
  const notices: string[][] = [];
  const w = {
    dir, p, notices, now: T, mode: "own", answers: true, transcript: "" as string,
    view: { capture: READY, prompt: "ready", screen: "ready" } as View,
    // One 5 minute pass at w.now: a live session answers an ask left for it (the broker's mark).
    async pass(at = w.now) {
      w.now = at;
      writeFileSync(join(dir, "delivered"), `${at - 60}\n`);
      writeFileSync(join(dir, "gw"), `connected ${at - 20}\n`);
      const d: PassDeps = {
        p, now: at, tz: TZ, mode: w.mode, plugin: () => true, tmux: () => true, screen: () => w.view.screen,
        view: () => ({ capture: w.view.capture, prompt: w.view.prompt }), transcript: () => w.transcript,
        ping: async () => true, notice: (...a) => { notices.push(a); return 0; },
      };
      const r = await runPass(d);
      if (w.answers && existsSync(p.ask)) { writeFileSync(p.answered, `${at + 30}\n`); rmSync(p.ask); }
      return r;
    },
    tells: () => notices.filter((n) => n[0] === "tell" && (n[1] === "usage-limit" || n[1] === "frozen")),
    clears: () => notices.filter((n) => n[0] === "clear" && n[1] === "stuck"),
    stuck: () => JSON.parse(readFileSync(p.stuck, "utf8")),
  };
  return w;
}
// Passes every 5 minutes from `from` until `until` (inclusive), with an optional change before each.
async function run(w: ReturnType<typeof world>, from: number, until: number, each?: (t: number) => void) {
  for (let t = from; t <= until; t += PASS_EVERY_S) { each?.(t); await w.pass(t); }
}

describe("the bound: ask, deadline and one pass add up to at most 30 minutes", () => {
  test("the two constants, in one place, and their sum", () => {
    expect(ASK_EVERY_S).toBe(15 * 60);
    expect(ANSWER_S).toBe(10 * 60);
    expect(PASS_EVERY_S).toBe(5 * 60);
    expect(STOP_BOUND_S).toBe(ASK_EVERY_S + ANSWER_S + PASS_EVERY_S);
    expect(STOP_BOUND_S).toBeLessThanOrEqual(30 * 60);
    const docs = readFileSync(join(ROOT, "DOCS.md"), "utf8");
    expect(docs).toContain("15 + 10 + 5 =\n  30 minutes at most");
    const core = readFileSync(join(ROOT, "rootfs/opt/cain/probe/core.ts"), "utf8");
    expect(core).toContain("15 + 10 + 5 = 30 minutes");
  });
  test("frozen at any moment between two passes is told within 30 minutes of the freeze", async () => {
    // He answers every ask until the freeze, then never again; the freeze lands at each minute of a 15 minute cycle.
    for (let off = 0; off < ASK_EVERY_S; off += 60) {
      const w = world();
      await w.pass(T);                                         // the first ask, answered
      const freeze = T + PASS_EVERY_S + off;
      let told: number | null = null;
      for (let t = T + PASS_EVERY_S; t <= T + 4 * 3600 && told === null; t += PASS_EVERY_S) {
        w.answers = t < freeze;
        w.view = { capture: READY, prompt: "ready", screen: "ready" };
        await w.pass(t);
        if (w.tells().length) told = t;
      }
      expect(told).not.toBeNull();
      expect([off, told! - freeze <= 30 * 60]).toEqual([off, true]);
      expect(w.tells()).toEqual([["tell", "frozen", "asked 10 minutes ago"]]);
    }
  });
  test("a limit is told on the pass that first sees it: at most one pass after it shows", async () => {
    const w = world();
    await run(w, T, T + 600);
    expect(w.tells()).toEqual([]);
    w.view = { capture: LIMIT_SCREEN, prompt: "ready", screen: "ready" };
    await w.pass(T + 900);
    expect(w.tells()).toEqual([["tell", "usage-limit", "seen on his screen"]]);
    expect(PASS_EVERY_S).toBeLessThanOrEqual(30 * 60);
  });
});

describe("a usage limit", () => {
  test("on his screen: raised at once, once, and held while it stays", async () => {
    const w = world();
    w.view = { capture: LIMIT_SCREEN, prompt: "ready", screen: "ready" };
    w.answers = false;
    await run(w, T, T + 3600);
    expect(w.tells()).toEqual([["tell", "usage-limit", "seen on his screen"]]);
    expect(w.stuck().raised).toBe("usage-limit");
    expect(w.clears()).toEqual([]);
  });
  test("in his transcript: Claude Code's own error entry as the last assistant entry raises it", async () => {
    const w = world();
    w.transcript = [REAL_ENTRY(1), LIMIT_ENTRY].join("\n") + "\n";
    await w.pass(T);
    expect(w.tells()).toEqual([["tell", "usage-limit", "seen in his session's transcript"]]);
  });
  test("a dismissed limit prompt is still seen in the transcript", async () => {
    const w = world();
    w.view = { capture: READY, prompt: "ready", screen: "ready" };       // Esc closed it: nothing on screen
    w.transcript = LIMIT_ENTRY + "\n";
    await w.pass(T);
    expect(w.tells().map((n) => n[1])).toEqual(["usage-limit"]);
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
  test("the patterns: Claude Code's known wordings, and nothing of his own prose", () => {
    expect(LIMIT_PATTERNS.length).toBeGreaterThan(0);
    for (const s of ["Claude AI usage limit reached|1795700000", "Claude usage limit reached. Your limit will reset at 3pm (America/New_York).",
      "5-hour limit reached ∙ resets 3pm", "Weekly limit reached ∙ resets Mon 9am", "You've hit your limit · resets 3pm",
      "  1. Stop and wait for limit to reset"]) expect([s, limitOnScreen(`x\n${s}\n`) !== null]).toEqual([s, true]);
    for (const s of ["The usage guard holds other work below its floor.", "I'll check the weekly limit later.", "rate limit on the store's catalog"])
      expect([s, limitOnScreen(`${s}\n`)]).toEqual([s, null]);
    // His own words in the transcript don't count: only Claude Code's own error entry.
    expect(limitInTranscript(JSON.stringify({ type: "assistant", message: { model: "claude", content: [{ type: "text", text: "Claude AI usage limit reached" }] } }))).toBeNull();
    // An answer after the limit entry: it's over.
    expect(limitInTranscript([LIMIT_ENTRY, REAL_ENTRY(2)].join("\n"))).toBeNull();
  });
  test("his newest transcript's tail is read without following a link", () => {
    const dir = mkdtempSync(join(tmpdir(), "tx-"));
    mkdirSync(join(dir, "proj"));
    writeFileSync(join(dir, "proj", "old.jsonl"), REAL_ENTRY(1) + "\n");
    const later = new Date(Date.now() + 5000);
    writeFileSync(join(dir, "proj", "new.jsonl"), LIMIT_ENTRY + "\n");
    require("node:fs").utimesSync(join(dir, "proj", "new.jsonl"), later, later);
    expect(limitInTranscript(transcriptTail(dir) ?? "")).not.toBeNull();
    require("node:fs").symlinkSync(join(dir, "proj", "new.jsonl"), join(dir, "proj", "link.jsonl"));
    const t2 = new Date(Date.now() + 10000);
    require("node:fs").lutimesSync?.(join(dir, "proj", "link.jsonl"), t2, t2);
    expect(limitInTranscript(transcriptTail(dir) ?? "")).not.toBeNull();   // the link is passed over, the file read
    expect(transcriptTail(join(dir, "none"))).toBeNull();
  });
});

describe("frozen", () => {
  test("ready screen, no answer: told when the ask is 10 minutes old, once", async () => {
    const w = world();
    w.answers = false;
    await run(w, T, T + 3 * 3600);
    expect(w.tells()).toEqual([["tell", "frozen", "asked 10 minutes ago"]]);
    expect(w.stuck().raised).toBe("frozen");
    expect(w.stuck().at).toBe(T + ANSWER_S);
  });
  test("a turn at work whose screen doesn't move is frozen too", async () => {
    const w = world();
    w.answers = false;
    w.view = { capture: working(12), prompt: "other", screen: "working" };
    await run(w, T, T + 3600);
    expect(w.tells().map((n) => n[1])).toEqual(["frozen"]);
  });
  test("one signal per stop: a limit seen after frozen was told tells nothing more", async () => {
    const w = world();
    w.answers = false;
    await run(w, T, T + 900);
    w.view = { capture: LIMIT_SCREEN, prompt: "ready", screen: "ready" };
    await run(w, T + 1200, T + 3600);
    expect(w.tells().map((n) => n[1])).toEqual(["frozen"]);
  });
  test("a sign-in or API error screen is the probe group's to tell, not this one's", async () => {
    const w = world();
    w.answers = false;
    w.view = { capture: "Invalid API key · Please run /login\n", prompt: "other", screen: "signin" as any };
    const d = { ...w.view };
    await run(w, T, T + 3600, () => { w.view = d; });
    expect(w.tells()).toEqual([]);
    expect(stopExcused("signin", "other", "a", "a")).toBe(true);
    expect(stopExcused("api", "other", "a", "a")).toBe(true);
  });
});

describe("no alarm while he waits on the owner, or while a long turn moves", () => {
  test("a draft of the owner's own in his box, or a permission prompt: no ask, no alarm", async () => {
    for (const prompt of ["draft\nhalf a sentence", "dialog"]) {
      const w = world();
      w.answers = false;
      w.view = { capture: `Do you want to proceed?\n❯ 1. Yes\n  2. No\nEsc to cancel\n`, prompt, screen: "other" };
      await run(w, T, T + 2 * 3600 - 300);
      expect([prompt, w.tells()]).toEqual([prompt, []]);
      expect(existsSync(w.p.ask)).toBe(false);
    }
  });
  test("an ask already out isn't counted unanswered while he waits on a permission prompt", async () => {
    const w = world();
    w.answers = false;
    await w.pass(T);                                                    // asked at T, ready
    w.view = { capture: "Allow this?\nEsc to cancel\n", prompt: "dialog", screen: "other" };
    await run(w, T + 300, T + 1800);
    expect(w.tells()).toEqual([]);
    w.view = { capture: READY, prompt: "ready", screen: "ready" };       // back, and still no answer
    await w.pass(T + 2100);
    expect(w.tells().map((n) => n[1])).toEqual(["frozen"]);
  });
  test("a long working turn whose screen keeps moving: no alarm for hours", async () => {
    const w = world();
    w.answers = false;
    await w.pass(T);                                                    // asked at T, then a long turn starts
    await run(w, T + 300, T + 3 * 3600, (t) => { w.view = { capture: working(t - T), prompt: "other", screen: "working" }; });
    expect(w.tells()).toEqual([]);
  });
});

describe("restarts and the clear", () => {
  test("a restart during a stop neither raises again nor clears: state is root's, in the probe's folder", async () => {
    const w = world();
    w.answers = false;
    await run(w, T, T + 600);
    expect(w.tells().length).toBe(1);
    // The App restarts: /run is new (no ask, no answer marks), a new session run starts; /data/probe stays.
    rmSync(w.p.run, { recursive: true, force: true });
    mkdirSync(w.p.run, { recursive: true, mode: 0o700 });
    writeFileSync(w.p.session, JSON.stringify({ id: "a".repeat(16), at: T + 1000 }));
    await run(w, T + 1200, T + 2400);
    expect(w.tells().length).toBe(1);
    expect(w.clears()).toEqual([]);
    expect(w.stuck().raised).toBe("frozen");
  });
  test("a session restart with an ask still open asks again instead of raising", async () => {
    const w = world();
    w.answers = false;
    await w.pass(T);                                                    // asked at T
    writeFileSync(w.p.session, JSON.stringify({ id: "b".repeat(16), at: T + 200 }));   // his session restarted
    w.answers = true;
    await run(w, T + 300, T + 3600);
    expect(w.tells()).toEqual([]);
  });
  test("cleared only by an answer to an ask made after the raise", async () => {
    const w = world();
    w.answers = false;
    w.view = { capture: LIMIT_SCREEN, prompt: "ready", screen: "ready" };
    await w.pass(T);                                                    // asked at T, and the limit told at T
    expect(w.stuck()).toMatchObject({ raised: "usage-limit", at: T });
    // An answer to the ask made at T, the raise's own pass: not after the raise, so no clear.
    writeFileSync(w.p.answered, `${T + 60}\n`);
    w.view = { capture: READY, prompt: "ready", screen: "ready" };       // the screen moved on: his to write, no clear
    w.transcript = REAL_ENTRY(3) + "\n";
    await w.pass(T + 300);
    expect(w.clears()).toEqual([]);
    // The next ask (at T + 900) answered: cleared, once.
    w.answers = true;
    await run(w, T + 600, T + 2400);
    expect(w.clears()).toEqual([["clear", "stuck"]]);
    expect(w.stuck().raised).toBeUndefined();
    expect(w.tells().length).toBe(1);
  });
  test("a limit line left in sight after the clear isn't told again; a new one is", async () => {
    const w = world();
    w.view = { capture: LIMIT_SCREEN, prompt: "ready", screen: "ready" };
    await run(w, T, T + 1800);                                          // told at T, cleared by the answer to T + 900
    expect(w.tells().length).toBe(1);
    expect(w.clears().length).toBe(1);
    await run(w, T + 2100, T + 2700);                                   // same line still in scrollback
    expect(w.tells().length).toBe(1);
    w.view = { capture: READY, prompt: "ready", screen: "ready" };
    await w.pass(T + 3000);                                             // gone
    w.view = { capture: LIMIT_SCREEN, prompt: "ready", screen: "ready" };
    await w.pass(T + 3300);                                             // back: a new stop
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

describe("delivery: his bot and the phone, both at the raise, once", () => {
  test("notice.sh tell usage-limit posts to Home Assistant and his bot at once, never daily again, and clear stuck brings both down", async () => {
    const dir = mkdtempSync(join(tmpdir(), "stuck-notice-"));
    mkdirSync(join(dir, "opt"));
    writeFileSync(join(dir, "opt", "alert.sh"), `#!/bin/bash\nprintf '%s\\n' "$1" >> "${dir}/bot"\n`, { mode: 0o755 });
    const hook = "h".repeat(40);
    writeFileSync(join(dir, "options.json"), JSON.stringify({ notice_hook: hook }));
    const posts: any[] = [];
    const server = Bun.serve({ port: 0, async fetch(req) { posts.push({ path: new URL(req.url).pathname, body: await req.json() }); return new Response("ok"); } });
    const env = { ...process.env, NOTICE_OPT: join(dir, "opt"), NOTICE_DATA: dir, NOTICE_OPTIONS: join(dir, "options.json"),
      NOTICE_URL: `http://127.0.0.1:${server.port}`, NOTICE_PROBED: join(dir, "probed"), NOTICE_DAY_S: "1" };
    const call = async (...a: string[]) => { const pr = Bun.spawn(["bash", NOTICE, ...a], { env, stdout: "pipe", stderr: "pipe" }); return await pr.exited; };
    try {
      expect(await call("tell", "usage-limit", "seen on his screen")).toBe(0);
      expect(posts.map((x) => [x.path, x.body.state, x.body.group, x.body.alarm])).toEqual([[`/api/webhook/${hook}`, "on", "stuck", "usage-limit"]]);
      expect(posts[0].body.title).toBe("Cain hit his Claude usage limit");
      const bot = () => readFileSync(join(dir, "bot"), "utf8").trim().split("\n");
      expect(bot()).toEqual([posts[0].body.message]);
      await Bun.sleep(1100);                                            // past the (shortened) day
      expect(await call("tell", "usage-limit", "seen on his screen")).toBe(0);
      expect(await call("tick")).toBeLessThanOrEqual(1);
      expect(posts.filter((x) => x.body.state === "on").length).toBe(1);   // not repeated
      expect(bot().length).toBe(1);
      expect(await call("tell", "frozen", "asked 10 minutes ago")).toBe(0);
      expect(posts.filter((x) => x.body.state === "on").length).toBe(1);   // a lesser kind doesn't replace it
      expect(await call("clear", "stuck")).toBe(0);
      expect(posts.at(-1).body).toMatchObject({ state: "clear", group: "stuck", title: "Cain is answering again" });
      expect(bot().at(-1)).toContain("Cain answered the App's liveness check again");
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
