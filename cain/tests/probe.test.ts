// Cain 0.14.0: the probe (liveness, the hourly liveness check), the counts kept in /data (early exits
// and late error exits of his session, starts of his App's container) and their alarms. Alarms only:
// no restore code ships, no Supervisor access, no map and no switch in config.yaml.
import { describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterStart, ago, allCount, allStarts, alarmFor, askDue, askedCount, bootKind, tooManyAll, endKind, exitCause, type Facts, hourlyState, inWindow, type Install,
  lastCode, lastSlot, layers, localTime, logLine, parseAsked, parseBoots, parseSelf, parseStarts, parseUnseen, pass, PROBE_CHAT, PROBE_LINE,
  PROBE_REPLY, screenOf, shouldPing, startsIn, tooManyAsked, tooManyBoots, tooManySelf, tooManyStarts, tooManyUnseen, unseenCount,
  BOOTS_KEEP_S, excuseFor, freshStarts, leftOut, pruneStarts, readVersion, restartMessage, savedBreaches, savedWords,
} from "../rootfs/opt/cain/probe/core";
import {
  checkBoots, checkStarts, classify, markAsked, markGone, paths, since, recordBoot, recordInstall, recordStart, runPass, sessionLogLine, sessionStart, stopAsked, stopFinish, takeStopMark,
  writeWhole, type PassDeps,
} from "../rootfs/opt/cain/probe/main";
import { aboveWhy, chainVerdicts, folderWhy } from "../rootfs/opt/cain/probe/folder";
import { chmodSync, linkSync, realpathSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { BrokerSession } from "../rootfs/opt/cain/discord/broker";
import { INTENTS } from "../rootfs/opt/cain/link/core";

const TZ = "America/New_York";
const T = localTime(2026, 11, 20, 10, 0, TZ);          // a Friday, 10:00 in New York
const tmp = () => mkdtempSync(join(tmpdir(), "probe-"));
// Start ids of the run script (one per start of it).
const S1 = "1111111111111111", S2 = "2222222222222222", S3 = "3333333333333333";
const ROOT = join(import.meta.dir, "..");
const MAIN = join(ROOT, "rootfs/opt/cain/probe/main.ts");
const src = (p: string) => readFileSync(join(ROOT, p), "utf8");

function good(now = T): Facts {
  return { now, plugin: true, tmux: true, gateway: { state: "connected", ack: now - 30 }, delivered: now - 600, slot: lastSlot(now, TZ) };
}

describe("the liveness layers, each failing alone", () => {
  test("all up passes", () => { expect(layers(good())).toEqual([]); });
  test("the plugin's process", () => { expect(layers({ ...good(), plugin: false })).toEqual(["plugin"]); });
  test("the tmux session", () => { expect(layers({ ...good(), tmux: false })).toEqual(["tmux"]); });
  test("the gateway: down, never acknowledged, or acknowledged too long ago", () => {
    expect(layers({ ...good(), gateway: { state: "down", ack: T - 10 } })).toEqual(["gateway"]);
    expect(layers({ ...good(), gateway: null })).toEqual(["gateway"]);
    expect(layers({ ...good(), gateway: { state: "connected", ack: 0 } })).toEqual(["gateway"]);
    expect(layers({ ...good(), gateway: { state: "connected", ack: T - 181 } })).toEqual(["gateway"]);
    expect(layers({ ...good(), gateway: { state: "connected", ack: T - 180 } })).toEqual([]);
  });
  test("typed input since the last check-in over an hour old", () => {
    const slot = lastSlot(T, TZ)!;
    expect(slot).toBe(localTime(2026, 11, 20, 7, 10, TZ));
    expect(layers({ ...good(), delivered: slot - 1 })).toEqual(["input"]);
    expect(layers({ ...good(), delivered: null })).toEqual(["input"]);
    expect(layers({ ...good(), delivered: slot })).toEqual([]);
    expect(lastSlot(localTime(2026, 11, 20, 13, 0, TZ), TZ)).toBe(slot);
    expect(lastSlot(localTime(2026, 11, 21, 0, 5, TZ), TZ)).toBe(localTime(2026, 11, 20, 17, 30, TZ));
  });
});

describe("no second Discord connection, no message text", () => {
  test("the link's gateway asks for reactions only, and keeps no message ids", () => {
    expect(INTENTS).toBe(1 << 13);
    const main = src("rootfs/opt/cain/link/main.ts");
    expect(main).not.toContain("seenMessage");
    expect(main).not.toContain("MESSAGE_CREATE");
    expect(src("rootfs/opt/cain/link/core.ts")).not.toContain("MESSAGE_CREATE");
    for (const f of ["rootfs/opt/cain/discord/broker.ts", "rootfs/opt/cain/discord/broker-main.ts", "rootfs/opt/cain/probe/main.ts", "rootfs/opt/cain/probe/core.ts"]) {
      expect(src(f)).not.toMatch(/reached|probe\/seen|lostMessages|parseIds/);
    }
  });
  test("the broker notes nothing of his messages", () => {
    const notes: string[] = [];
    const s = new BrokerSession({ toClient: () => {}, toServer: () => {}, close: () => {}, gate: async () => ({ kind: "refuse", reason: "x" }), sent: () => {},
      readsOk: () => "", outbox: { make: () => ({ dir: "", paths: [] }), drop: () => {} }, log: (m) => notes.push(m), session: "t" });
    s.fromServer(JSON.stringify({ jsonrpc: "2.0", method: "notifications/claude/channel", params: { content: "hi", meta: { chat_id: "9", message_id: "111111111111111111" } } }));
    expect(notes.join(" ")).not.toContain("111111111111111111");
  });
  test("the messages alarm is gone", () => {
    const r = Bun.spawnSync(["bash", join(ROOT, "rootfs/opt/cain/notice.sh"), "text", "messages", ""]);
    expect(r.exitCode).toBe(2);
    expect(src("rootfs/opt/cain/notice.sh")).not.toContain("Messages aren't reaching Cain");
  });
});

describe("the hourly liveness check of his session", () => {
  test("asked only when his screen is free, hourly, never while one waits", () => {
    expect(askDue({}, T, false)).toBe(false);
    expect(askDue({}, T, true)).toBe(true);
    expect(askDue({ asked: T - 60 }, T, true)).toBe(false);
    expect(askDue({ asked: T - 3599, answered: T - 3500 }, T, true)).toBe(false);
    expect(askDue({ asked: T - 3600, answered: T - 3500 }, T, true)).toBe(true);
  });
  test("no answer within 20 minutes fails the pass", () => {
    expect(hourlyState({ asked: T - 1199 }, T)).toBe("waiting");
    expect(hourlyState({ asked: T - 1200 }, T)).toBe("timeout");
    expect(hourlyState({ asked: T - 5000, answered: T - 4900 }, T)).toBe("answered");
    const p = pass(good(), { asked: T - 1200 });
    expect(p.failed).toEqual(["answer"]);
    expect(alarmFor([p])).toBe("probe");
    expect(shouldPing(p)).toBe(false);
  });
  test("a long turn with his screen at work is not a missed answer, up to a bound", () => {
    expect(hourlyState({ asked: T - 1200 }, T, true)).toBe("waiting");
    expect(hourlyState({ asked: T - 4799 }, T, true)).toBe("waiting");
    expect(hourlyState({ asked: T - 4800 }, T, true)).toBe("timeout");     // 20 minutes and the hour's bound
    expect(pass(good(), { asked: T - 1500 }, { screen: "working" }).ok).toBe(true);
  });
  test("named as what it is", () => {
    expect(PROBE_LINE).toContain("liveness check");
    expect(src("rootfs/opt/cain/CLAUDE.md")).toContain("liveness check");
  });
});

function passDeps(dir: string, over: Partial<PassDeps> = {}) {
  const p = paths({ PROBE_DIR: join(dir, "probe"), PROBE_RUN: join(dir, "run"), CHECKIN_DELIVERED: join(dir, "delivered"), PROBE_GATEWAY: join(dir, "gw") });
  const pings: number[] = [], notices: string[][] = [];
  const d: PassDeps = {
    p, now: T, tz: TZ, mode: "own", plugin: () => true, tmux: () => true, screen: () => "other",
    ping: async () => { pings.push(d.now); return true; }, notice: (...a) => { notices.push(a); return 0; }, ...over,
  };
  return { d, p, pings, notices };
}
function world(dir: string, now = T) {
  writeFileSync(join(dir, "delivered"), `${now - 600}\n`);
  writeFileSync(join(dir, "gw"), `connected ${now - 20}\n`);
}

describe("the probe's alarms and its outside heartbeat", () => {
  test("pinged after a pass that passed, never after one that failed; two failed passes in a row alarm", async () => {
    const dir = tmp(); world(dir);
    const { d, pings, notices } = passDeps(dir);
    expect((await runPass(d)).ok).toBe(true);
    expect(pings.length).toBe(1);
    world(dir, T + 300);
    expect((await runPass({ ...d, plugin: () => false, now: T + 300 })).ok).toBe(false);
    expect(notices).toEqual([]);                                  // one alone doesn't alarm
    world(dir, T + 600);
    expect((await runPass({ ...d, tmux: () => false, now: T + 600 })).ok).toBe(false);
    expect(notices).toEqual([["tell", "probe", "his session isn't there"]]);
    world(dir, T + 900);
    expect((await runPass({ ...d, now: T + 900 })).ok).toBe(true);
    expect(notices.at(-1)).toEqual(["clear", "probe"]);
    expect(pings.length).toBe(2);
  });
  test("the hourly ask goes to the broker, and no answer alarms without a ping", async () => {
    const dir = tmp(); world(dir);
    const { d, p, pings, notices } = passDeps(dir, { screen: () => "ready" });
    await runPass(d);
    expect(readFileSync(p.ask, "utf8").startsWith(`${T} `)).toBe(true);
    world(dir, T + 1200);
    expect((await runPass({ ...d, now: T + 1200 })).failed).toEqual(["answer"]);
    expect(pings.length).toBe(1);
    expect(notices[0][1]).toBe("probe");
  });
  test("only the App's own stopped mode (mode none) silences the alarm and the ask", async () => {
    const dir = tmp(); world(dir);
    const { d, p, pings, notices } = passDeps(dir, { mode: "none", screen: () => "ready", plugin: () => false });
    for (const t of [T, T + 300, T + 600]) { world(dir, t); expect((await runPass({ ...d, now: t })).status).toBe("stopped"); }
    expect(notices).toEqual([]);
    expect(pings).toEqual([]);
    expect(existsSync(p.ask)).toBe(false);
  });
  test("the owner's Stop doesn't touch the probe: it reads no stop.json, and his session's failures alarm as usual", async () => {
    const main = src("rootfs/opt/cain/probe/main.ts"), core = src("rootfs/opt/cain/probe/core.ts");
    for (const f of [main, core]) expect(f).not.toMatch(/readStop|stop\.json"|d\.stopped|o\.stopped/);
    expect(main).not.toContain('from "../stop"');
    const dir = tmp(); world(dir);
    const { d, notices } = passDeps(dir, { plugin: () => false });
    await runPass(d);
    world(dir, T + 300);
    await runPass({ ...d, now: T + 300 });
    expect(notices.map((n) => n[1])).toEqual(["probe"]);
  });
  test("a sign-in screen alarms that he needs sign-in, an API error screen that the model's API isn't answering, never as failures", async () => {
    const dir = tmp(); world(dir);
    const { d, notices } = passDeps(dir, { screen: () => "signin", tmux: () => false });
    expect((await runPass(d)).status).toBe("signin");
    expect(notices).toEqual([["tell", "needs-signin", ""]]);
    world(dir, T + 300);
    await runPass({ ...d, now: T + 300 });
    expect(notices.length).toBe(1);                                // once a stretch
    world(dir, T + 600);
    expect((await runPass({ ...d, screen: () => "api", now: T + 600 })).status).toBe("api");
    expect(notices.at(-1)).toEqual(["tell", "api-down", ""]);
    world(dir, T + 900);
    await runPass({ ...d, screen: () => "other", tmux: () => true, now: T + 900 });
    expect(notices.at(-1)).toEqual(["clear", "probe"]);
  });
  test("his screen, read", () => {
    const box = "─".repeat(20);
    expect(screenOf(`hello\n${box}\n> \n${box}\n? for shortcuts\n`, "ready")).toBe("ready");
    expect(screenOf("Thinking…\n✻ Working (12s · esc to interrupt)\n", "other")).toBe("working");
    expect(screenOf("Invalid API key · Please run /login\n", "other")).toBe("signin");
    expect(screenOf("Paste code here if prompted >\n", "other")).toBe("signin");
    expect(screenOf("⎿ API Error: 529 overloaded_error\n", "ready")).toBe("api");
    expect(screenOf("Retrying in 8 seconds… (attempt 3/10)\n✻ Working (esc to interrupt)\n", "other")).toBe("api");
    expect(screenOf("", "other")).toBe("other");
  });
  test("the old way has no broker: no hourly ask", async () => {
    const dir = tmp(); world(dir);
    const { d, p } = passDeps(dir, { mode: "old", screen: () => "ready" });
    expect((await runPass(d)).ok).toBe(true);
    expect(existsSync(p.ask)).toBe(false);
  });
});

describe("the hourly liveness line waits for a turn and for the owner", () => {
  test("not while a turn is at work, nor within 5 minutes of a message of the owner's; asked at the next pass", () => {
    expect(askDue({}, T, false)).toBe(false);                          // a turn at work: his screen isn't free
    expect(askDue({}, T, true, T - 299)).toBe(false);                  // the owner wrote 4:59 ago
    expect(askDue({}, T, true, T - 300)).toBe(true);
    expect(askDue({}, T, true, null)).toBe(true);
  });
  test("a pass skips the ask while the owner's note is fresh, and the next pass asks", async () => {
    const dir = tmp(); world(dir);
    const { d, p } = passDeps(dir, { screen: () => "ready" });
    mkdirSync(p.run, { recursive: true, mode: 0o700 });
    writeFileSync(p.heard, `${T - 60}\n`);
    await runPass(d);
    expect(existsSync(p.ask)).toBe(false);
    world(dir, T + 300);
    await runPass({ ...d, screen: () => "working", now: T + 300 });     // a turn at work now
    expect(existsSync(p.ask)).toBe(false);
    world(dir, T + 600);
    await runPass({ ...d, now: T + 600 });
    expect(readFileSync(p.ask, "utf8").startsWith(`${T + 600} `)).toBe(true);
  });
  test("the broker notes when a message of the owner's reaches his session, and nothing of it", () => {
    const notes: string[] = [];
    let heard = 0;
    const s = new BrokerSession({ toClient: () => {}, toServer: () => {}, close: () => {}, gate: async () => ({ kind: "refuse", reason: "x" }), sent: () => {},
      readsOk: () => "", outbox: { make: () => ({ dir: "", paths: [] }), drop: () => {} }, log: (m) => notes.push(m), session: "t", heard: () => { heard++; } });
    s.fromServer(JSON.stringify({ jsonrpc: "2.0", method: "notifications/claude/channel", params: { content: "hi", meta: { chat_id: "9", message_id: "111111111111111111" } } }));
    s.fromServer(JSON.stringify({ jsonrpc: "2.0", method: "notifications/message", params: { level: "info", data: "x" } }));
    expect(heard).toBe(1);
    expect(notes.join(" ")).not.toContain("111111111111111111");
    const bm = src("rootfs/opt/cain/discord/broker-main.ts");
    expect(bm).toContain('heard: () => probeMark("heard")');
    expect(bm).toContain('flag: "wx"');
  });
});

describe("the probe's second heartbeat check during the owner's Stop", () => {
  test("pings go on while the owner's Stop holds: his session keeps running", async () => {
    const dir = tmp(); world(dir);
    mkdirSync(join(dir, "trust"), { recursive: true });
    writeFileSync(join(dir, "trust", "stop.json"), JSON.stringify({ stopped: true, at: T - 60 }));
    const { d, pings, notices } = passDeps(dir);
    const r = await runPass(d);
    expect(r.ok).toBe(true);
    expect(r.status).toBe("ok");
    expect(shouldPing(r)).toBe(true);
    expect(pings).toEqual([T]);
    expect(notices).toEqual([]);
  });
  test("no ping in the App's own stopped mode, even if every check passed", () => {
    const r = pass(good(), {}, { appStopped: true });
    expect(r.status).toBe("stopped");
    expect(shouldPing(r)).toBe(false);
    expect(alarmFor([r, r])).toBeNull();
  });
});

describe("the hourly line's wait is capped, and a long turn alarms once a stretch", () => {
  test("after 2 hours held back by a turn at work, the line goes in anyway", () => {
    expect(askDue({ deferred: T - 7199 }, T, false)).toBe(false);
    expect(askDue({ deferred: T - 7200 }, T, false)).toBe(true);
    expect(askDue({ deferred: T - 7200 }, T, true, T - 10)).toBe(true);           // the owner's 5 minutes too
    expect(askDue({ deferred: T - 9000, asked: T - 600 }, T, false)).toBe(false);  // one is still waiting
  });
  test("a pass: held back while he works, in at the 2-hour mark, and the long turn alarmed once, cleared when it ends", async () => {
    const dir = tmp(); world(dir);
    const { d, p, notices } = passDeps(dir, { screen: () => "working" });
    let t = T;
    for (; t < T + 7200; t += 300) { world(dir, t); await runPass({ ...d, now: t }); expect(existsSync(p.ask)).toBe(false); }
    world(dir, t);
    await runPass({ ...d, now: t });
    expect(readFileSync(p.ask, "utf8").startsWith(`${t} `)).toBe(true);
    expect(notices.filter((x) => x[0] === "tell")).toEqual([["tell", "turn-long", "120"]]);
    for (const k of [1, 2]) { world(dir, t + k * 300); await runPass({ ...d, now: t + k * 300 }); }
    expect(notices.filter((x) => x[1] === "turn-long").length).toBe(1);             // once a stretch
    world(dir, t + 900);
    await runPass({ ...d, screen: () => "ready", now: t + 900 });
    expect(notices.at(-1)).toEqual(["clear", "turn"]);
    const h = JSON.parse(readFileSync(p.hourly, "utf8"));
    expect(h.busy).toBeUndefined();
    expect(h.turnTold).toBeUndefined();
  });
  test("the local liveness layers never wait on turn activity", async () => {
    const dir = tmp(); world(dir);
    const { d, notices } = passDeps(dir, { screen: () => "working", tmux: () => false });
    expect((await runPass(d)).failed).toEqual(["tmux"]);
    world(dir, T + 300);
    await runPass({ ...d, now: T + 300 });
    expect(notices).toEqual([["tell", "probe", "his session isn't there"]]);
    expect(layers.toString()).not.toMatch(/working|screen|busy/);
  });
});

// A starts world: the probe's records and this container's marks, in a temp folder.
function startsWorld(run = "run") {
  const dir = tmp();
  const notices: string[][] = [];
  const n = (...a: string[]) => { notices.push(a); return 0; };
  const at = (r = run) => paths({ PROBE_DIR: join(dir, "probe"), PROBE_RUN: join(dir, r) });
  return { dir, notices, n, p: at(), at };
}
const tells = (notices: string[][]) => notices.filter((x) => x[0] === "tell").map((x) => x[1]);

describe("early exits of his session, kept in /data", () => {
  test("how the run before ended", () => {
    expect(endKind({ first: true, asked: false, code: 1, ran: 10 })).toBe("boot");
    expect(endKind({ first: false, asked: true, code: 1, ran: 10 })).toBe("asked");
    expect(endKind({ first: false, asked: true, code: 137, ran: 9000 })).toBe("asked");
    // Seen ending within 5 minutes of its start, unasked: an early exit, whatever code it kept.
    expect(endKind({ first: false, asked: false, code: null, ran: 150 })).toBe("early-unknown");
    expect(endKind({ first: false, asked: false, code: 0, ran: 150 })).toBe("early-clean");
    expect(endKind({ first: false, asked: false, code: 1, ran: 300 })).toBe("early-1");
    expect(endKind({ first: false, asked: false, code: 143, ran: 20 })).toBe("early-143");    // a signal is no proof it was asked
    // Seen ending later: exit 0 clean, no code unknown, a non-zero exit "self".
    expect(endKind({ first: false, asked: false, code: 0, ran: 301 })).toBe("clean");
    expect(endKind({ first: false, asked: false, code: null, ran: 301 })).toBe("unknown");
    expect(endKind({ first: false, asked: false, code: 137, ran: 301 })).toBe("self-137");
    // Never seen ending: "unseen", whatever the gap and whatever code (sixth round).
    expect(endKind({ first: false, asked: false, code: null, ran: 300, seen: false })).toBe("unseen");
    expect(endKind({ first: false, asked: false, code: 0, ran: 20, seen: false })).toBe("unseen");
    expect(endKind({ first: false, asked: true, code: null, ran: 20, seen: false })).toBe("asked");
    expect(endKind({ first: false, asked: false, code: 1, ran: 301, seen: false })).toBe("unseen");
    expect(endKind({ first: false, asked: false, code: 137, ran: 3600, seen: false })).toBe("unseen");
  });
  test("only early exits count toward the early-exit alarm; late error exits are counted apart", () => {
    const text = [`${T} boot`, `${T + 10} asked`, `${T + 20} clean`, `${T + 30} unknown`, `${T + 40} self-1`, `${T + 50} early-1`,
      `${T + 60} early-unknown`, `${T + 70} early-clean`].join("\n");
    expect(parseStarts(text)).toEqual([T + 50, T + 60, T + 70]);
    expect(parseSelf(text)).toEqual([T + 40]);
    expect(parseUnseen(`${text}\n${T + 80} unseen`)).toEqual([T + 80]);
  });
  test("the windows' edges", () => {
    expect(startsIn([T - 1800, T - 1799, T - 10, T], T)).toBe(3);
    expect(tooManyStarts([T - 1799, T - 900, T - 10, T], T)).toBe(true);
    expect(tooManyStarts([T - 1800, T - 900, T - 10, T], T)).toBe(false);
    expect(tooManySelf([T - 3599, T - 2000, T - 1000, T - 10, T], T)).toBe(true);
    expect(tooManySelf([T - 3600, T - 2000, T - 1000, T - 10, T], T)).toBe(false);
    expect(tooManyUnseen([T - 3599, T - 3000, T - 2000, T - 1900, T - 1850, T - 10, T], T)).toBe(true);
    expect(tooManyUnseen([T - 3000, T - 2000, T - 1900, T - 1850, T - 10, T], T)).toBe(false);
    // A tight loop: more than 3 in 30 minutes, as early exits.
    expect(tooManyUnseen([T - 1799, T - 900, T - 10, T], T)).toBe(true);
    expect(tooManyUnseen([T - 1800, T - 900, T - 10, T], T)).toBe(false);
    expect(unseenCount([T - 1799, T - 900, T - 10, T], T)).toBe("4 in 30 minutes");
    expect(unseenCount([T - 3599, T - 3000, T - 2000, T - 1900, T - 1850, T - 10, T], T)).toBe("7 in 60 minutes");
  });
  test("asked only by root's mark for that very run, matching the id the run script holds in memory", () => {
    const { p } = startsWorld();
    const n = () => 0;
    expect(markAsked(p, "")).toBe(false);                                 // no run to mark
    const first = sessionStart(p, T, null, n, "");
    expect(first.kind).toBe("boot");                                      // the first start in this container
    expect(markAsked(p, "0123456789abcdef")).toBe(false);                 // not the run the script holds
    expect(markAsked(p, first.id)).toBe(true);
    expect(classify(p, T + 60, 143, first.id)).toBe("asked");
    // The file alone isn't enough: a run script that lost its memory (s6 restarted it) can't count it
    // asked, and root never saw that end: unseen.
    expect(classify(p, T + 60, 143, "")).toBe("unseen");
    expect(classify(p, T + 60, 143, "fedcba9876543210")).toBe("unseen");
    // A mark naming another run is no mark.
    writeFileSync(p.asked, "0000000000000000\n");
    expect(classify(p, T + 60, 143, first.id)).toBe("unseen");
    // A run already seen gone can't be marked asked after the fact.
    markGone(p, T + 30, first.id);
    expect(markAsked(p, first.id)).toBe(false);
    expect(classify(p, T + 900, 1, first.id)).toBe("early-1");            // it ran 30 s, as root saw it
  });
  test("the Nov 19 shape, every end seen or none: a start every 2.5 minutes for an hour, within a day of an install, alarms", () => {
    for (const seenEvery of [true, false]) {
      const { p, notices, n } = startsWorld();
      recordInstall(p, "0.13.3", T - 86400 * 3);
      recordInstall(p, "0.13.4", T - 3 * 3600);                           // installed three hours before
      let id = sessionStart(p, T, null, n, "").id;
      const kinds: string[] = [];
      for (let i = 1; i <= 24; i++) {
        const t = T + i * 150;
        if (seenEvery) markGone(p, t - 10, id);
        // Unseen: s6 restarted the run script each time, so it holds no id and never saw the end.
        const r = sessionStart(p, t, i % 2 ? null : 0, n, seenEvery ? id : "");
        kinds.push(r.kind); id = r.id;
      }
      if (seenEvery) {
        expect(new Set(kinds)).toEqual(new Set(["early-unknown", "early-clean"]));
        // once for the loop, not each start; the ninth start in the hour trips the combined window too (eighth round),
        // told as the one restart message (Cain 0.20.6), its update line inside it
        expect(tells(notices)).toEqual(["restarts", "update-exits", "restart-needs"]);
      } else {
        // No exit recorded and no asked mark (the finish script suppressed): unseen, alarmed as a tight loop.
        expect(new Set(kinds)).toEqual(new Set(["unseen"]));
        expect(tells(notices)).toEqual(["unseen-loop", "update-unseen", "restart-needs"]);
      }
      const told = notices.filter((x) => x[0] === "tell");
      expect(told[0][2]).toMatch(seenEvery ? /^4 in 30 minutes, last exit code (0|1)$/ : /^4 in 30 minutes$/);
      expect(told[1][2]).toBe("Cain 0.13.4, installed 3 hours ago");
    }
  });
  test("a single unseen end, then a start an hour later, counts nothing", () => {
    const { p, notices, n } = startsWorld();
    sessionStart(p, T, null, n, "");
    // s6 restarted the run script: no id in memory, and the end never seen.
    const r = sessionStart(p, T + 3600, 1, n, "");
    expect(r.kind).toBe("unseen");
    expect(parseStarts(readFileSync(p.starts, "utf8"))).toEqual([]);
    expect(parseSelf(readFileSync(p.starts, "utf8"))).toEqual([]);
    expect(notices).toEqual([]);
  });
  test("six late error exits, spaced 5 minutes and a second apart: never early exits, and they alarm as ending on their own", () => {
    const { p, notices, n } = startsWorld();
    recordInstall(p, "0.13.5", T - 86400);
    recordInstall(p, "0.14.0", T - 600);
    let t = T;
    let id = sessionStart(p, t, null, n, "").id;
    for (let i = 0; i < 6; i++) {
      markGone(p, t + 301, id);                                           // ended 5 minutes and a second in
      t += 301;
      const r = sessionStart(p, t, 137, n, id);
      expect(r.kind).toBe("self-137");
      id = r.id;
    }
    expect(parseStarts(readFileSync(p.starts, "utf8"))).toEqual([]);
    expect(notices).toEqual([["tell", "self-loop", "5 in 60 minutes, last exit code 137"]]);  // at the fifth, once for the stretch
    // Down once the hour's count is back under.
    recordStart(p, t + 3600, "clean", n);
    expect(notices.at(-1)).toEqual(["clear", "self"]);
  });
  test("a restart every 5 minutes 30 seconds, every end unseen: \"keeps restarting\" with the update line, and no other alarm", () => {
    const { p, notices, n } = startsWorld();
    recordInstall(p, "0.13.5", T - 86400);
    recordInstall(p, "0.14.0", T - 600);                                  // within a day of an install too
    sessionStart(p, T, null, n, "");
    const kinds: string[] = [];
    for (let i = 1; i <= 12; i++) kinds.push(sessionStart(p, T + i * 330, i % 3 ? 1 : null, n, "").kind);   // s6 restarted the run script each time
    expect(new Set(kinds)).toEqual(new Set(["unseen"]));
    // The fourth, once for the stretch (4 in 30 minutes), and within a day of an install the update line too.
    // Eighth round: the ninth start in the hour trips the combined window as well, with its counts by kind.
    expect(notices).toEqual([["tell", "unseen-loop", "4 in 30 minutes"], ["tell", "update-unseen", "Cain 0.14.0, installed 32 minutes ago"],
      ["tell", "restart-needs", "9 starts of every kind in an hour (9 with no clean stop recorded), the last 0 minutes ago, over the limit of more than 8 starts of every kind in an hour, since the update to Cain 0.14.0, installed 59 minutes ago, in an hour, 0 not counted"]]);
    expect(parseStarts(readFileSync(p.starts, "utf8"))).toEqual([]);
    expect(parseSelf(readFileSync(p.starts, "utf8"))).toEqual([]);
    // Twelve unseen ends in a day stay over the 24-hour window (more than 8): still up an hour on.
    // The combined window (12 in a day is not more than 12) comes down; the unseen one stays.
    recordStart(p, T + 12 * 330 + 3600, "clean", n);
    expect(notices.filter((x) => x[0] === "clear")).toEqual([["clear", "all"], ["clear", "restartloop"]]);
    recordStart(p, T + 12 * 330 + 86400, "clean", n);
    expect(notices.slice(-2)).toEqual([["clear", "unseen"], ["clear", "update"]]);
  });
  test("four late error exits in an hour don't alarm", () => {
    const { p, notices, n } = startsWorld();
    for (const t of [T, T + 900, T + 1800, T + 2700]) recordStart(p, t, "self-1", n);
    expect(notices).toEqual([]);
  });
  test("a sliding window across a new process; a new loop after the last cleared names the update again", () => {
    const { dir, notices, n, at } = startsWorld();
    recordInstall(at(), "0.13.5", T - 86400 * 2);
    recordInstall(at(), "0.14.0", T - 60);
    for (const t of [T, T + 400, T + 800]) recordStart(at(), t, "early-1", n);
    expect(recordStart(at(), T + 900, "asked", n)).toBe(3);
    expect(notices).toEqual([]);
    expect(recordStart(at(), T + 1000, "early-unknown", n)).toBe(4);
    expect(tells(notices)).toEqual(["restarts", "update-exits"]);
    expect(recordStart(at(), T + 2600, "early-1", n)).toBe(2);
    expect(notices.slice(-2)).toEqual([["clear", "restarts"], ["clear", "update"]]);
    for (const t of [T + 2700, T + 2800, T + 2900]) recordStart(at(), t, "early-1", n);
    expect(tells(notices).filter((k) => k === "update-exits").length).toBe(2);     // the new loop says it again
    // A kind that isn't one is kept as unknown, so it never counts.
    recordStart(at(), T + 9000, "early-1; rm -rf /", n);
    expect(readFileSync(join(dir, "probe", "starts"), "utf8").trim().split("\n").at(-1)).toBe(`${T + 9000} unknown`);
    // A separate process on the same files, and it hands back the new run's id.
    const b = Bun.spawnSync(["bun", MAIN, "session-start", "1", ""], { env: { ...process.env, PROBE_DIR: join(dir, "probe"), PROBE_RUN: join(dir, "run"), PROBE_NOTICE: "/bin/true" } });
    expect(b.stdout.toString().trim()).toMatch(/^run [0-9a-f]{16} boot$/);
  });
  test("outside a day of an install, a loop says only what it measures", () => {
    const { p, notices, n } = startsWorld();
    recordInstall(p, "0.14.0", T - 86400 * 3);
    for (const t of [T, T + 100, T + 200, T + 300]) recordStart(p, t, "early-1", n);
    expect(tells(notices)).toEqual(["restarts"]);
  });
  test("during the owner's saved Stop the loop alarms still fire: they read no Stop", () => {
    const main = src("rootfs/opt/cain/probe/main.ts");
    const fns = main.slice(main.indexOf("export function recordStart"), main.indexOf("export function recordInstall"));
    expect(fns).not.toMatch(/readStop|stop\.json|d\.stopped|stopped\(/);
  });
  test("the update line's words", () => {
    expect(ago(30)).toBe("a minute");
    expect(ago(40 * 60)).toBe("40 minutes");
    expect(ago(3 * 3600 + 100)).toBe("3 hours");
  });
});

describe("stops that are asked", () => {
  test("the Supervisor's stop: root marks the run it holds asked before the session ends, and the next start says asked", () => {
    const { p, notices, n } = startsWorld();
    const r = sessionStart(p, T, null, n, "");
    expect(stopAsked(p, T + 20, r.id, S1)).toBe(true);                   // the run script's TERM trap
    expect(classify(p, T + 30, 143, r.id)).toBe("asked");
    expect(sessionStart(p, T + 30, 143, n, r.id).kind).toBe("asked");
    expect(existsSync(p.stopAsked)).toBe(true);
    expect(notices).toEqual([]);
  });
  test("an owner's stop or update from Home Assistant, again and again, never counts: neither as early exits nor as container starts", () => {
    const { notices, n, at } = startsWorld();
    recordInstall(at("c0"), "0.13.5", T - 86400 * 3);
    let t = T;
    for (let i = 0; i < 6; i++) {
      const p = at(`c${i}`);                                              // each a new container
      if (i === 3) recordInstall(p, "0.14.0", t);                         // one of them an update
      const sid = `${i}`.padStart(16, "a");                               // each start of the run script its own id
      expect(recordBoot(p, t, n, sid)).toBe(i === 0 ? "boot" : "asked");
      const r = sessionStart(p, t + 5, null, n, "");
      expect(r.kind).toBe("boot");                                        // the first start in a container
      stopAsked(p, t + 60, r.id, sid);                                    // the owner stops it within a minute
      expect(stopFinish(p, t + 61, 256, 15)).toBe(true);                  // and s6's finish script sees 256/15
      t += 120;
    }
    expect(parseBoots(readFileSync(at().boots, "utf8"))).toEqual([T]);
    expect(notices).toEqual([]);
  });
  test("the run script's TERM trap marks the stop before it dies of the signal; the finish script marks it too and doesn't halt", () => {
    const run = src("rootfs/etc/services.d/cain/run");
    expect(run).toContain(`trap 'term_caught=1; stop_asked; trap - TERM; kill -TERM $$' TERM`);
    expect(run).toContain('stop_asked() { timeout 6 bun "$OPT/probe/main.ts" stop-asked "${run_id:-}" "${start_id:-}"');
    expect(run.indexOf('start_id="$(od')).toBeLessThan(run.indexOf("stop_asked() {"));
    // The trap is set before anything starts his session, and the loops' waits are interruptible.
    expect(run.indexOf("trap 'term_caught=1; stop_asked")).toBeLessThan(run.indexOf("start_his_session() {"));
    expect(run).toContain("nap() { sleep \"$1\" & wait $! 2>/dev/null || true; }");
    const loop = run.slice(run.lastIndexOf("while session_up; do"));
    expect(loop).toContain("nap 10");
    expect(loop).not.toMatch(/^\s*sleep 10$/m);
    const fin = src("rootfs/etc/services.d/cain/finish");
    const mark = fin.indexOf('probe/main.ts stop-finish "${APP_EXIT_CODE}" "${2:-}"');
    expect(mark).toBeGreaterThan(0);
    expect(fin.slice(0, mark)).toContain("if [ -e /run/cain/probe/term ]; then");
    expect(fin).not.toContain("stop-asked");
    expect(mark).toBeLessThan(fin.indexOf("halt"));
  });
  test("the run script's TERM trap, run for real: the mark is written, then the script dies of SIGTERM", async () => {
    const dir = tmp();
    const script = join(dir, "t.sh");
    writeFileSync(script, `#!/bin/bash
mark() { echo "stop-asked \${run_id:-}" > "${dir}/mark"; }
run_id=0123456789abcdef
trap 'mark; trap - TERM; kill -TERM $$' TERM
nap() { sleep "$1" & wait $! 2>/dev/null || true; }
echo up > "${dir}/up"
while true; do nap 10; done
`);
    const p = Bun.spawn(["bash", script]);
    for (let i = 0; i < 50 && !existsSync(join(dir, "up")); i++) await Bun.sleep(50);
    const t0 = Date.now();
    p.kill("SIGTERM");
    await p.exited;
    expect(Date.now() - t0).toBeLessThan(3000);                           // well inside s6's grace
    expect(p.signalCode).toBe("SIGTERM");                                 // so s6 passes 256 and 15 to finish
    expect(readFileSync(join(dir, "mark"), "utf8")).toBe("stop-asked 0123456789abcdef\n");
  });
  test("a Claude Code self-update can't end his session: the updater is off in the image and in session.sh", () => {
    expect(src("Dockerfile")).toMatch(/^ENV DISABLE_AUTOUPDATER=1$/m);
    expect(src("rootfs/opt/cain/session.sh")).toContain("DISABLE_AUTOUPDATER=1");
  });
});

describe("starts of the App's container, kept in /data", () => {
  test("counted once per container: more than 3 in 30 minutes alarms that the App keeps restarting", () => {
    const { dir, notices, n, at } = startsWorld();
    for (let i = 0; i < 3; i++) expect(recordBoot(at(`c${i}`), T + i * 300, n)).toBe("boot");
    expect(recordBoot(at("c2"), T + 700, n)).toBeNull();                 // the run script again, same container
    expect(notices).toEqual([]);
    recordBoot(at("c3"), T + 900, n);
    expect(notices).toEqual([["tell", "boots", "4 in 30 minutes"]]);
    expect(parseBoots(readFileSync(join(dir, "probe", "boots"), "utf8")).length).toBe(4);
    expect(tooManyBoots([T, T + 1, T + 2], T + 2)).toBe(false);
    recordBoot(at("c4"), T + 3000, n);
    expect(notices.at(-1)).toEqual(["clear", "boots"]);
  });
  test("the count and the install record survive container restarts: they live in /data, the marks in /run", () => {
    const { dir, n, at } = startsWorld();
    recordInstall(at("c0"), "0.13.5", T - 86400);
    recordInstall(at("c0"), "0.14.0", T);
    recordBoot(at("c0"), T, n);
    // A new container: a fresh /run, the same /data.
    const p1 = at("c1");
    expect(existsSync(p1.booted)).toBe(false);
    expect(JSON.parse(readFileSync(p1.install, "utf8"))).toMatchObject({ version: "0.14.0", previous: "0.13.5", at: T });
    expect(recordInstall(p1, "0.14.0", T + 900)!.at).toBe(T);             // the same version is no new install
    recordBoot(p1, T + 900, n);
    expect(readFileSync(join(dir, "probe", "boots"), "utf8").trim().split("\n").length).toBe(2);
    expect(p1.boots.startsWith(join(dir, "probe"))).toBe(true);
    expect(p1.install.startsWith(join(dir, "probe"))).toBe(true);
    expect(p1.booted.startsWith(join(dir, "c1"))).toBe(true);
    // The run script records the install before the start, so the start can tell an update's own restart.
    const run = src("rootfs/etc/services.d/cain/run");
    expect(run.indexOf('probe/main.ts" install')).toBeLessThan(run.indexOf('probe/main.ts" boot'));
  });
  test("the first two starts within 10 minutes of a version change aren't counted; a third is", () => {
    const i: Install = { id: "x", version: "0.14.0", previous: "0.13.5", at: T };
    expect(bootKind({ now: T, stopAsked: false, install: i, bootsText: "" })).toBe("update");
    expect(bootKind({ now: T + 100, stopAsked: false, install: i, bootsText: `${T} update\n` })).toBe("update");
    expect(bootKind({ now: T + 200, stopAsked: false, install: i, bootsText: `${T} update\n${T + 100} update\n` })).toBe("boot");
    expect(bootKind({ now: T + 601, stopAsked: false, install: i, bootsText: "" })).toBe("boot");
    expect(bootKind({ now: T + 601, stopAsked: true, install: i, bootsText: "" })).toBe("asked");
  });
  test("a boot loop within a day of an install raises the update line too, and it comes down once neither loop stands", () => {
    const { notices, n, at } = startsWorld();
    recordInstall(at("c0"), "0.13.5", T - 86400 * 2);
    recordInstall(at("c0"), "0.14.0", T);
    let t = T;
    for (let k = 0; k < 6; k++) { recordBoot(at(`c${k}`), t, n); t += 60; }
    // Two update starts not counted, then four counted: the loop, with the line that names the update.
    expect(tells(notices)).toEqual(["boots", "update-boots"]);
    expect(notices.find((x) => x[1] === "update-boots")![2]).toBe("Cain 0.14.0, installed 5 minutes ago");
    recordBoot(at("c9"), T + 4000, n);
    expect(notices.slice(-2)).toEqual([["clear", "boots"], ["clear", "update"]]);
  });
  test("the update line stays while the other loop still stands", () => {
    const { notices, n, at } = startsWorld();
    recordInstall(at("c0"), "0.13.5", T - 86400 * 2);
    recordInstall(at("c0"), "0.14.0", T - 3600);
    for (let k = 0; k < 4; k++) recordBoot(at(`c${k}`), T + k * 60, n);
    for (const s of [T, T + 60, T + 120, T + 180]) recordStart(at("c3"), s, "early-1", n);
    expect(tells(notices)).toEqual(["boots", "update-boots", "restarts", "update-exits"]);
    recordStart(at("c3"), T + 3000, "clean", n);                          // the exits clear, the boots still stand
    expect(notices.at(-1)).toEqual(["clear", "restarts"]);
    expect(notices.some((x) => x[0] === "clear" && x[1] === "update")).toBe(false);
  });
});

describe("installs and the 24-hour window", () => {
  test("a first record opens a window too (Cain 0.15.0: 0.14.0's install found none and opened none); a changed version does", () => {
    const first = afterStart(null, "0.14.0", T);
    expect(first.fresh).toBe(true);
    expect(first.install).toEqual({ id: `0.14.0@${T}`, version: "0.14.0", previous: null, at: T });
    expect(inWindow(first.install, T + 3600)).toBe(true);
    // A record 0.14.0 kept at 0 stays as it is: no window, and the next version opens one.
    expect(afterStart({ id: "0.14.0@0", version: "0.14.0", previous: null, at: 0 }, "0.14.0", T).fresh).toBe(false);
    const next = afterStart(first.install, "0.14.1", T + 100);
    expect(next.install).toEqual({ id: `0.14.1@${T + 100}`, version: "0.14.1", previous: "0.14.0", at: T + 100 });
    expect(afterStart(next.install, "unknown", T + 200).install).toBe(next.install);
  });
  test("the edges: from the install up to, not including, 24 hours on", () => {
    const i: Install = { id: "x", version: "0.14.1", previous: "0.14.0", at: T };
    expect(inWindow(i, T - 1)).toBe(false);
    expect(inWindow(i, T)).toBe(true);
    expect(inWindow(i, T + 86399)).toBe(true);
    expect(inWindow(i, T + 86400)).toBe(false);
  });
});

describe("the marks folder", () => {
  test("every mark written whole: a fresh temp name created exclusively, then renamed; root's modes", () => {
    const dir = tmp();
    const f = join(dir, "probe", "m");
    writeWhole(f, "a\n");
    writeWhole(f, "b\n");
    expect(readFileSync(f, "utf8")).toBe("b\n");
    expect(statSync(f).mode & 0o777).toBe(0o600);
    expect(statSync(join(dir, "probe")).mode & 0o777).toBe(0o700);
    const main = src("rootfs/opt/cain/probe/main.ts");
    expect(main).toContain('openSync(tmp, "wx", mode)');
    expect(main).not.toMatch(/appendFileSync|writeFileSync\(/);
    expect(main).not.toMatch(/`\$\{p\}\.tmp`/);
  });
  test("no path under /run/cain/probe or /data/probe is writable by uid 1000: lock.sh's modes and the Dockerfile", () => {
    const lock = src("rootfs/opt/cain/c1/lock.sh");
    // /run/cain: root's, his group may pass through but neither list nor write.
    const run = /install -d -m (\d+) -o (\S+) -g (\S+) \/run\/cain \|\|/.exec(lock)!;
    expect(run[2]).toBe("root");
    expect(Number.parseInt(run[1], 8) & 0o022).toBe(0);
    // Every install of a path under /run/cain/probe or /data/probe: root:root, nothing for group or others.
    const under = [...lock.matchAll(/install -d -m (\d+) -o (\S+) -g (\S+) ([^\n|]*)/g)].filter((m) => /\/run\/cain\/probe|\$D\/probe/.test(m[4]));
    expect(under.length).toBeGreaterThanOrEqual(2);
    for (const m of under) { expect(m[2]).toBe("root"); expect(m[3]).toBe("root"); expect(Number.parseInt(m[1], 8) & 0o077).toBe(0); }
    expect(lock).toContain('own "$D/probe" root:root 0700');
    // Nothing else hands any of it to him: no chown, chmod or other install of it in lock.sh or the image.
    for (const l of lock.split("\n").filter((x) => /probe/.test(x) && !x.trimStart().startsWith("#")))
      expect(l).toMatch(/install -d -m 0700 -o root -g root|own "\$D\/probe" root:root 0700/);
    expect(src("Dockerfile")).not.toMatch(/probe/);
    // What writes there writes root's files: the probe through writeWhole (0600), the broker's marks 0600.
    expect(src("rootfs/opt/cain/discord/broker-main.ts")).toContain('mode: 0o600, flag: "wx"');
    expect(src("rootfs/opt/cain/link/main.ts")).toContain("{ mode: 0o600 }");
  });
  test("the image test checks it on the real image, as uid 1000", () => {
    const img = src("tests/image/in.sh");
    expect(img).toContain("probe_marks_root_only");
  });
});

describe("the broker's hourly liveness check", () => {
  function session() {
    const toClient: any[] = [], toServer: any[] = [];
    let answered = 0;
    const s = new BrokerSession({
      toClient: (l) => toClient.push(JSON.parse(l)), toServer: (l) => toServer.push(JSON.parse(l)), close: () => {},
      gate: async () => ({ kind: "refuse", reason: "the gate would refuse a chat that isn't his DM" }), sent: () => {}, readsOk: () => "only his DM",
      outbox: { make: () => ({ dir: "", paths: [] }), drop: () => {} }, log: () => {}, session: "t", probeAnswered: () => { answered++; },
    });
    return { s, toClient, toServer, answered: () => answered };
  }
  test("handed only after Claude Code's initialize, as a message of his channel", async () => {
    const t = session();
    expect(t.s.probe("0000123")).toBe(false);
    await t.s.fromClient(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }));
    t.s.fromServer(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { capabilities: {} } }));
    expect(t.s.probe("0000123")).toBe(true);
    expect(t.toClient.at(-1).params.content).toBe(PROBE_LINE);
    expect(t.toClient.at(-1).params.meta.chat_id).toBe(PROBE_CHAT);
  });
  test("the fixed answer is taken here and never sent on; anything else to that chat is refused", async () => {
    const t = session();
    await t.s.fromClient(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "reply", arguments: { chat_id: PROBE_CHAT, text: PROBE_REPLY } } }));
    expect(t.answered()).toBe(1);
    await t.s.fromClient(JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "reply", arguments: { chat_id: PROBE_CHAT, text: "something else" } } }));
    expect(t.toClient.at(-1).result.isError).toBe(true);
    expect(t.answered()).toBe(1);
    expect(t.toServer.filter((m) => m.method === "tools/call")).toEqual([]);
  });
});

describe("notice.sh", () => {
  const NOTICE = join(ROOT, "rootfs/opt/cain/notice.sh");
  const t = (k: string, c = "") => Bun.spawnSync(["bash", NOTICE, "text", k, c]).stdout.toString();
  test("each 0.14.0 alarm has a title and a text with no em dash, named by what it measures", () => {
    for (const k of ["probe", "needs-signin", "api-down", "restarts", "self-loop", "boots", "update-exits", "update-boots"]) {
      const r = Bun.spawnSync(["bash", NOTICE, "text", k, "a cause"]);
      expect(r.exitCode).toBe(0);
      const [title, msg] = r.stdout.toString().split("\n");
      expect(title.length).toBeGreaterThan(5);
      expect(msg).not.toContain("—");
      expect(`${title} ${msg}`).not.toMatch(/crash|rollback|rolled back|would have run/i);
    }
    expect(t("probe")).toContain("liveness checks");
    expect(t("probe")).toContain("not that he answers you");
    expect(t("needs-signin")).toContain("Cain needs sign-in");
    expect(t("api-down")).toContain("The model's API isn't answering");
    expect(t("restarts")).toContain("Cain's session keeps exiting early");
    expect(t("restarts")).toContain("within 5 minutes of starting");
    expect(t("self-loop")).toContain("Cain's session keeps ending on its own");
    expect(t("self-loop")).toContain("more than 4 times in an hour");
    expect(t("boots")).toContain("Cain's App container keeps starting");
    expect(t("boots")).toContain("not counting stops and updates asked from Home Assistant");
  });
  test("the update line is factual: what happened since which update, and no step of his (Cain 0.15.0)", () => {
    const m = t("update-exits", "Cain 0.14.0, installed 3 hours ago").split("\n")[1];
    expect(m).toContain("Cain's session has exited early several times since the update to Cain 0.14.0, installed 3 hours ago.");
    expect(m).toContain("nothing rolls back by itself.");
    expect(m).toContain("The App keeps starting it by itself");
    expect(m).not.toMatch(/backup|restor/i);
    const u = t("update-unseen", "Cain 0.14.0, installed 3 hours ago").split("\n")[1];
    expect(u).toContain("since the update to Cain 0.14.0, installed 3 hours ago, its exits unseen");
    expect(u).not.toMatch(/backup|restor/i);
    const b = t("update-boots", "Cain 0.14.0, installed 5 minutes ago").split("\n")[1];
    expect(b).toContain("Cain's App container has started several times since the update to Cain 0.14.0, installed 5 minutes ago.");
    expect(b).toContain("nothing rolls back by itself.");
  });
  test("the alarms of earlier rounds are gone", () => {
    for (const k of ["messages", "rollback", "rollback-disarmed", "rollback-failed", "rollback-again", "rollback-unsigned", "rollback-nobackup", "rollback-record", "rollback-unavailable", "self-ended"])
      expect(Bun.spawnSync(["bash", NOTICE, "text", k, ""]).exitCode).toBe(2);
    const n = src("rootfs/opt/cain/notice.sh");
    expect(n).not.toMatch(/rollback|^\s*flush\)/m);
    for (const f of ["rootfs/opt/cain/notice.sh", "DOCS.md", "CHANGELOG.md"]) expect(src(f)).not.toMatch(/stays silent[^.]*restore[^.]*failed|silence[^.]*restore[^.]*failed/i);
  });
  test("each loop clears its own group, and the update group has its own clear", () => {
    const n = src("rootfs/opt/cain/notice.sh");
    expect(n).toContain('restarts) groups="restarts" ;;');
    expect(n).toContain('update) groups="update" ;;');
    expect(n).toContain("update-exits|update-unseen|update-boots|update-asked|update-starts) echo update ;;");
    expect(n).toContain('asked) groups="asked" ;;');
    expect(n).toContain("asked-loop) echo asked ;;");
  });
});

describe("the boundary", () => {
  test("no restore code ships: no helper, no Supervisor access, no map and no switch", () => {
    expect(existsSync(join(ROOT, "rootfs/opt/cain/rollback"))).toBe(false);
    const cfg = readFileSync(join(ROOT, "config.yaml"), "utf8");
    expect(cfg).toContain("hassio_api: false\n");
    expect(cfg).not.toMatch(/hassio_role|addon_config|^map:|rollback|restore\/partial|rollback-record/m);
    const lock = src("rootfs/opt/cain/c1/lock.sh");
    expect(lock).not.toMatch(/C1_CONFIG|\/config|watcher|-g watch|rollback/);
    expect(src("Dockerfile")).not.toMatch(/watch|as-watch|rollback/);
    expect(existsSync(join(ROOT, "rootfs/opt/cain/as-watch"))).toBe(false);
    // Nothing a later token or map could re-arm: no restore call, no backups API, no record of restores.
    for (const f of ["rootfs/opt/cain/probe/core.ts", "rootfs/opt/cain/probe/main.ts", "rootfs/etc/services.d/cain/run", "rootfs/etc/services.d/cain/finish", "rootfs/opt/cain/notice.sh"])
      expect(src(f)).not.toMatch(/restore\/partial|\/backups|SUPERVISOR_TOKEN[^\n]*probe|rollback-record|restoreBody|signedFromLink|decide\(/);
  });
  test("/run/cain is root's, and his group may pass through it but not list it; what root keeps there is root's alone", () => {
    const lock = src("rootfs/opt/cain/c1/lock.sh");
    expect(lock).toContain("install -d -m 0710 -o root -g cain /run/cain ");
    expect(lock).toContain("install -d -m 0700 -o root -g root /run/cain/probe");
    expect(lock).toContain('install -d -m 0700 -o root -g root "$D/probe"');
    expect(src("rootfs/opt/cain/link/main.ts")).toContain('writeFileSync(`${GATEWAY_STATE}.tmp`, `${connected ? "connected" : "down"} ${Math.floor(proto.lastAck / 1000)}\\n`, { mode: 0o600 })');
    const contract = src("rootfs/opt/cain/c1/contract.ts");
    const allowList = contract.slice(contract.indexOf("const ROOT_FOR_HIM"), contract.indexOf("];", contract.indexOf("const ROOT_FOR_HIM")));
    expect(allowList).not.toMatch(/probe|gateway|config|watcher/);
  });
  test("the run script: the start kept, its own stop request marked with the run it holds, the end seen, the code passed on", () => {
    const run = src("rootfs/etc/services.d/cain/run");
    expect(run).toContain('timeout 30 bun "$OPT/probe/main.ts" boot');
    expect(run).toContain('session-start "$(last_code)" "${run_id:-}"');
    expect(run).toContain('session-gone "${run_id:-}"');
    const end = run.slice(run.indexOf("end_his_session() {"), run.indexOf("end_his_session() {") + 500);
    expect(end).toContain('session-asked "${run_id:-}"');
    expect(end.indexOf("session-asked")).toBeLessThan(end.indexOf("kill-session"));
    expect(run.split("session_gone").length - 1).toBeGreaterThanOrEqual(4);
    expect(run).not.toMatch(/129\|130\|143|first_start|ended_by_us/);
    expect(src("rootfs/opt/cain/session.sh")).toContain('printf \'%s\\n\' "$rc" > "$exitf"');
  });
  test("the probe URL reaches no command line or log", () => {
    const run = src("rootfs/etc/services.d/cain/run");
    const unset = run.indexOf("unset HEARTBEAT_URL PROBE_PING_URL");
    expect(unset).toBeGreaterThan(0);
    for (const child of ["tmux -u new-session", "link/main.ts", "checkin.sh", "probe/main.ts"]) expect(unset).toBeLessThan(run.indexOf(child));
    expect(run.split("PROBE_PING_URL=").length).toBe(2);
    const at = run.indexOf("PROBE_PING_URL=");
    expect(run.slice(at, run.indexOf(") &", at))).toContain('bun "$OPT/probe/main.ts" loop');
    expect(run).not.toMatch(/echo[^\n]*PROBE_PING_URL|log[^\n]*PROBE_PING_URL/);
    const main = src("rootfs/opt/cain/probe/main.ts");
    expect(main).toContain("delete env.PROBE_PING_URL");
    expect(main.match(/Bun\.spawnSync\(/g)!.length).toBe(main.match(/PROBE_PING_URL: _drop/g)!.length);
    expect(main).not.toMatch(/log\([^)]*\$\{url|console\.[a-z]+\([^)]*\$\{url/);
    const drill = src("tools/probe-drill.sh");
    expect(drill).not.toMatch(/HASSIO_TOKEN|PROBE_PING_URL|probe_heartbeat_url|options\.json/);
    expect(drill).not.toMatch(/curl[^\n]*[Aa]uthorization/);
  });
});

describe("the asked mark (sixth round): bound to the run script's start, kept only for a real stop", () => {
  test("stop-asked keeps the start's id and the time; the next container start counts it once", () => {
    const { p, n, at } = startsWorld();
    recordBoot(at("c0"), T - 100, n, S1);                                 // the run script's start: the last start record
    stopAsked(at("c0"), T, "", S1);
    expect(JSON.parse(readFileSync(p.stopAsked, "utf8"))).toEqual({ at: T, id: S1, state: "pending" });
    expect(readFileSync(at("c0").term, "utf8")).toBe(`${S1}\n`);          // the trap's nonce, in /run
    expect(stopFinish(at("c0"), T + 1, 256, 15)).toBe(true);
    expect(JSON.parse(readFileSync(p.stopAsked, "utf8"))).toEqual({ at: T + 1, id: S1, state: "asked" });
    expect(recordBoot(at("c1"), T + 20, n, S2)).toBe("asked");
    expect(existsSync(p.stopAsked)).toBe(false);                          // taken
    expect(JSON.parse(readFileSync(p.start, "utf8"))).toEqual({ id: S2, at: T + 20 });
    expect(recordBoot(at("c2"), T + 40, n, S3)).toBe("boot");
  });
  test("a stale mark (over 5 minutes old) doesn't count, and is taken", () => {
    const { p, n, at } = startsWorld();
    recordBoot(at("c0"), T - 100, n, S1);
    stopAsked(at("c0"), T, "", S1);
    stopFinish(at("c0"), T, 256, 15);
    expect(recordBoot(at("c1"), T + 301, n, S2)).toBe("boot");
    expect(existsSync(p.stopAsked)).toBe(false);
    stopAsked(at("c1"), T, "", S2);
    stopFinish(at("c1"), T, 256, 15);
    expect(takeStopMark(p, T + 300, S2)).toBe(true);                      // the edge: 5 minutes counts
  });
  test("a mark from another start of the run script never counts; no hostname is involved", () => {
    const { p, n, at } = startsWorld();
    recordBoot(at("c0"), T - 100, n, S1);
    stopAsked(at("c0"), T, "", S2);                                       // a mark naming another start
    expect(recordBoot(at("c1"), T + 10, n, S3)).toBe("boot");
    expect(existsSync(p.stopAsked)).toBe(false);
    for (const f of ["rootfs/opt/cain/probe/main.ts", "rootfs/opt/cain/probe/core.ts", "DOCS.md", "rootfs/etc/services.d/cain/run", "rootfs/etc/services.d/cain/finish"])
      expect(src(f)).not.toMatch(/hostname|containerId|container: "/);
  });
  test("a mark in the old form, or garbled, doesn't count", () => {
    const { p } = startsWorld();
    for (const body of [`${T}\n`, "{", JSON.stringify({ at: "x", id: S1 }), JSON.stringify({ at: T }), JSON.stringify({ at: T, container: "cain-host" }), JSON.stringify({ at: T, id: "x" })]) {
      writeWhole(p.stopAsked, body);
      expect(takeStopMark(p, T + 10, S1)).toBe(false);
    }
  });
  test("a mark left by an s6-only restart of the run script is cleared before the next container start", () => {
    const { p, n, at } = startsWorld();
    const c0 = at("c0");
    expect(recordBoot(c0, T, n, S1)).toBe("boot");
    stopAsked(c0, T + 60, "", S1);                                        // s6 sends the run script TERM: the trap marks
    expect(stopFinish(c0, T + 61, 256, 15)).toBe(true);                   // finish: 256/15, but s6 restarts the script
    expect(recordBoot(c0, T + 62, n, S2)).toBeNull();                     // the same container: no new start counted
    expect(existsSync(p.stopAsked)).toBe(false);                          // the mark is cleared
    expect(existsSync(c0.term)).toBe(false);
    // Then the container dies without a TERM: its next start is counted, the stale mark absorbs nothing.
    expect(recordBoot(at("c1"), T + 120, n, S3)).toBe("boot");
  });
  test("the finish script keeps the mark only for a real stop the TERM trap left its nonce for", () => {
    const real = (code: number, sig: number, trap: boolean) => {
      const { p, n, at } = startsWorld();
      const c0 = at("c0");
      recordBoot(c0, T, n, S1);
      if (trap) stopAsked(c0, T + 60, "", S1);
      const kept = stopFinish(c0, T + 61, code, sig);
      return { kept, mark: existsSync(p.stopAsked), next: recordBoot(at("c1"), T + 90, n, S2) };
    };
    expect(real(256, 15, true)).toEqual({ kept: true, mark: true, next: "asked" });
    // Seventh round: a plain exit 15 is no stop, even with the trap's nonce and pending mark.
    expect(real(15, 0, true)).toEqual({ kept: false, mark: false, next: "boot" });
    // No nonce from the trap (a TERM it never handled): never asked.
    expect(real(256, 15, false)).toEqual({ kept: false, mark: false, next: "boot" });
    // SIGKILL (the OOM killer), SIGSEGV, SIGABRT, an exit of its own: never asked, even after the trap ran.
    for (const [code, sig] of [[256, 9], [256, 11], [256, 6], [1, 0], [0, 0], [143, 0]])
      expect(real(code, sig, true)).toEqual({ kept: false, mark: false, next: "boot" });
    // A nonce that isn't the last start's: not kept.
    const { p, n, at } = startsWorld();
    recordBoot(at("c0"), T, n, S1);
    writeWhole(at("c0").term, `${S2}\n`);
    expect(stopFinish(at("c0"), T + 1, 256, 15)).toBe(false);
    expect(existsSync(p.stopAsked)).toBe(false);
  });
  test("a SIGKILL'd and a SIGSEGV'd run each count as unseen or early, never asked", () => {
    for (const sig of [9, 11]) {
      const { p, notices, n, at } = startsWorld();
      const c0 = at("c0");
      recordBoot(c0, T, n, S1);
      const r = sessionStart(c0, T + 5, null, n, "");
      // Killed outright: no TERM trap, so no session-asked, no stop-asked and no nonce; finish sees 256/sig.
      expect(existsSync(c0.term)).toBe(false);
      expect(stopFinish(c0, T + 100, 256, sig)).toBe(false);
      // s6 restarts the run script (its memory gone): the run before is unseen, never asked.
      expect(recordBoot(c0, T + 101, n, S2)).toBeNull();
      expect(sessionStart(c0, T + 105, null, n, "").kind).toBe("unseen");
      // Seen gone by a run script that held its id, within 5 minutes: an early exit, never asked.
      const r2 = sessionStart(c0, T + 200, null, n, "");
      markGone(c0, T + 230, r2.id);
      expect(sessionStart(c0, T + 240, null, n, r2.id).kind).toBe("early-unknown");
      // A whole container killed: the next one is counted.
      expect(recordBoot(at("c1"), T + 300, n, S3)).toBe("boot");
      expect(readFileSync(p.starts, "utf8")).not.toMatch(/ asked$/m);
      expect(r.kind).toBe("boot");
      expect(notices).toEqual([]);
    }
  });
  test("the finish script and the trap, and s6's budget inside the Supervisor's 30 seconds with margin", () => {
    const fin = src("rootfs/etc/services.d/cain/finish");
    expect(fin).toMatch(/if \[ -e \/run\/cain\/probe\/term \]; then\n\s+timeout (\d) bun \/opt\/cain\/probe\/main\.ts stop-finish/);
    const finT = Number(/timeout (\d) bun \/opt\/cain\/probe\/main\.ts stop-finish/.exec(fin)![1]);
    const trapT = Number(/stop_asked\(\) \{ timeout (\d+) bun/.exec(src("rootfs/etc/services.d/cain/run"))![1]);
    const docker = src("Dockerfile");
    const g = /^ENV S6_SERVICES_GRACETIME=(\d+) S6_KILL_FINISH_MAXTIME=(\d+) S6_KILL_GRACETIME=(\d+)$/m.exec(docker)!;
    expect(g).not.toBeNull();
    const [svc, fin2, kill] = g.slice(1).map(Number);
    expect([svc, fin2, kill]).toEqual([8000, 5000, 3000]);
    expect(trapT * 1000).toBeLessThan(svc);                               // the trap's 6 s inside the services' 8
    expect(finT * 1000).toBeLessThan(fin2);                               // the finish script's 4 s inside its 5
    const timeout = Number(/^timeout: (\d+)$/m.exec(src("config.yaml"))![1]);
    expect(svc + fin2 + kill).toBeLessThanOrEqual(timeout * 1000 - 10_000); // 16 s of the 30, with margin
  });
});

describe("alarm texts (fifth round)", () => {
  const NOTICE = join(ROOT, "rootfs/opt/cain/notice.sh");
  const msg = (k: string, c = "") => Bun.spawnSync(["bash", NOTICE, "text", k, c]).stdout.toString().split("\n");
  test("the update sentence only in the update line; the others give what was measured", () => {
    for (const k of ["restarts", "self-loop", "unseen-loop", "boots"]) {
      const [title, m] = msg(k, "4 in 30 minutes, last exit code 1");
      expect(`${title} ${m}`).not.toMatch(/the update|his update|backup|restore|roll/i);
      expect(m).toContain("(4 in 30 minutes, last exit code 1)");
    }
    for (const k of ["update-exits", "update-unseen", "update-boots"]) {
      expect(msg(k, "Cain 0.14.0, installed 3 hours ago")[1]).toContain("since the update to Cain 0.14.0, installed 3 hours ago");
      expect(msg(k, "Cain 0.14.0, installed 3 hours ago")[1]).toContain("nothing rolls back by itself");
    }
    // The update line goes out only within a day of an install (the probe's own rule).
    const main = src("rootfs/opt/cain/probe/main.ts");
    const say = main.slice(main.indexOf("function sayUpdate"), main.indexOf("function updateDown"));
    expect(say).toContain("if (!inWindow(i, now)) return;");
  });
  test("confirmed early exits and inferred restarts stay apart", () => {
    const [rt, rm] = msg("restarts");
    expect(rt).toBe("Cain's session keeps exiting early");
    expect(rm).toContain("Each exit was seen.");
    expect(rm).not.toMatch(/keeps restarting|cadence/);
    const [ut, um] = msg("unseen-loop", "7 in 60 minutes");
    expect(ut).toBe("Cain's session keeps restarting");
    expect(um).toContain("The restarts were seen but not the exits, so this is a cadence, not a confirmed crash.");
    expect(um).not.toMatch(/exiting early|exited early/);
    expect(msg("self-loop")[1]).not.toMatch(/exiting early|keeps restarting/);
  });
  test("late exits name the model's API or the network as possible causes first", () => {
    const m = msg("self-loop", "5 in 60 minutes, last exit code 1")[1];
    expect(m).toContain("Possible causes: the model's API or the network");
    expect(m).not.toMatch(/update/i);
  });
  test("the cause: count and window, the last exit code, the last log line, plain", () => {
    expect(exitCause("4 in 30 minutes", "1", "Error: connect ETIMEDOUT")).toBe("4 in 30 minutes, last exit code 1, session log says: Error: connect ETIMEDOUT");
    expect(exitCause("7 in 60 minutes", null, null)).toBe("7 in 60 minutes");
    expect(lastCode(`${T} boot\n${T + 1} early-3\n${T + 2} asked\n`)).toBe("3");
    expect(lastCode(`${T} self-137\n${T + 1} clean\n`)).toBe("0");
    expect(lastCode(`${T} early-1\n${T + 1} unseen\n`)).toBeNull();
    expect(logLine("a\n\x1b[31mAPI Error: 529 \u2014 see https://evil.example/x?y \u201ctap\u201d\n\n")).toBe("API Error: 529 see (a link) tap");
    expect(logLine("x".repeat(200))!.length).toBe(60);
    expect(logLine("\n\n")).toBeNull();
  });
  test("the session log is read only as a plain file with one name: no symlink, no hard link", () => {
    const dir = tmp();
    const p = paths({ PROBE_DIR: join(dir, "probe"), PROBE_RUN: join(dir, "run"), PROBE_SESSION_LOG: join(dir, "session.log") });
    writeFileSync(join(dir, "session.log"), "start\nclaude exited (1): the App starts his session again\n");
    expect(sessionLogLine(p)).toBe("claude exited (1): the App starts his session again");
    writeFileSync(join(dir, "secret"), "token=abc\n");
    const q = paths({ PROBE_DIR: join(dir, "probe"), PROBE_RUN: join(dir, "run"), PROBE_SESSION_LOG: join(dir, "link.log") });
    symlinkSync(join(dir, "secret"), join(dir, "link.log"));
    expect(sessionLogLine(q)).toBeNull();
    const h = paths({ PROBE_DIR: join(dir, "probe"), PROBE_RUN: join(dir, "run"), PROBE_SESSION_LOG: join(dir, "hard.log") });
    linkSync(join(dir, "secret"), join(dir, "hard.log"));
    expect(sessionLogLine(h)).toBeNull();
  });
  test("an alarm carries them from the probe", () => {
    const { p, notices, n } = startsWorld();
    for (const t of [T, T + 100, T + 200, T + 300]) recordStart(p, t, "early-2", n);
    expect(notices[0][0]).toBe("tell");
    expect(notices[0][2]).toMatch(/^4 in 30 minutes, last exit code 2/);
  });
});

describe("the probe's folders are looked at before every read or write (fifth round)", () => {
  function tamperWorld() {
    const dir = tmp(); world(dir);
    const t = passDeps(dir);
    writeWhole(join(t.p.dir, "x"), "1\n");
    writeWhole(join(t.p.run, "x"), "1\n");
    return { dir, ...t };
  }
  test("right: root's (here the test's own user), 0700, not a symlink", () => {
    const { p } = tamperWorld();
    expect(folderWhy(p.dir)).toBeNull();
    expect(folderWhy(p.run)).toBeNull();
  });
  test("a symlinked folder: the pass refuses, writes nothing through it, and the alarm goes once", async () => {
    const { dir, d, p, notices } = tamperWorld();
    renameSync(p.run, join(dir, "elsewhere"));
    symlinkSync(join(dir, "elsewhere"), p.run);
    await expect(runPass(d)).rejects.toThrow(/is a symlink/);
    expect(existsSync(join(dir, "elsewhere", "hourly.json"))).toBe(false);
    const { onTamper } = await import("../rootfs/opt/cain/probe/main");
    const err = await runPass(d).catch((e) => e);
    expect(onTamper(err, d.notice)).toBe(true);
    expect(onTamper(err, d.notice)).toBe(true);
    expect(notices.filter((x) => x[1] === "tampered").length).toBe(1);
    expect(notices.find((x) => x[1] === "tampered")![2]).toMatch(new RegExp(`^${p.run} is owned by (root|user \\d+), mode \\d{4}, and is a symlink$`));
  });
  test("a folder opened to others: refused; a session start refused too", () => {
    const { p } = tamperWorld();
    chmodSync(p.dir, 0o755);
    expect(folderWhy(p.dir)).toMatch(new RegExp(`^${p.dir} is owned by (root|user \\d+), mode 0755, not (root|user \\d+)'s with mode 0700$`));
    expect(() => sessionStart(p, T, null, () => 0, "")).toThrow(/0755/);
    expect(() => stopAsked(p, T, "", S1)).toThrow(/0755/);
  });
  test("a folder replaced by a file", () => {
    const dir = tmp();
    writeFileSync(join(dir, "probe"), "x");
    const p = paths({ PROBE_DIR: join(dir, "probe"), PROBE_RUN: join(dir, "run") });
    expect(() => recordInstall(p, "0.14.0", T)).toThrow(/isn't a folder/);
  });
  test("the command refuses with exit 3; the broker writes no mark there either", () => {
    const dir = tmp();
    mkdirSync(join(dir, "run"), { mode: 0o777 });
    chmodSync(join(dir, "run"), 0o777);
    const b = Bun.spawnSync(["bun", MAIN, "session-start", "1", ""], { env: { ...process.env, PROBE_DIR: join(dir, "probe"), PROBE_RUN: join(dir, "run"), PROBE_NOTICE: "/bin/true" } });
    expect(b.exitCode).toBe(3);
    const bm = src("rootfs/opt/cain/discord/broker-main.ts");
    const mark = bm.slice(bm.indexOf("function probeMark"), bm.indexOf("function probeAsk"));
    expect(mark.indexOf("checkFolder(PROBE_RUN)")).toBeLessThan(mark.indexOf("writeFileSync"));
    expect(bm).toContain("folderWhy(PROBE_RUN) !== null");
  });
  test("notice.sh has the alarm", () => {
    const r = Bun.spawnSync(["bash", join(ROOT, "rootfs/opt/cain/notice.sh"), "text", "tampered", "/data/probe is a symlink"]).stdout.toString();
    expect(r.split("\n")[0]).toBe("Cain's probe folder isn't the App's alone");
  });
  test("the folders above can't be written by him: lock.sh, and the image test's parent-rename case", () => {
    expect(src("rootfs/opt/cain/c1/lock.sh")).toContain('chmod go-w "$D" /run/cain');
    const img = src("tests/image/in.sh");
    expect(img).toContain('mv \'"$D"\'/probe \'"$D"\'/probe.moved');
    expect(img).toContain("mv /run/cain/probe /run/cain/probe.moved");
    expect(img).toContain("a symlinked probe folder wasn't refused");
  });
});

describe("Claude Code's version", () => {
  test("its updater stays off; CI notes a newer release without failing", () => {
    const ci = readFileSync(join(ROOT, "../.github/workflows/tests.yml"), "utf8");
    const step = ci.slice(ci.indexOf("- name: Claude Code's pinned version"), ci.indexOf("- name: Names and imports"));
    expect(step).toContain("::warning");
    expect(step).toContain("|| true");
    expect(step).not.toMatch(/exit 1|continue-on-error/);
    expect(src("DOCS.md")).toContain("Claude Code fixes arrive with App releases");
  });
});

describe("the drill", () => {
  test("its steps match this release, and nothing in it restores", () => {
    const drill = src("tools/probe-drill.sh");
    for (const n of ["1", "1b", "2", "3", "4", "5"]) expect(drill).toMatch(new RegExp(`^  ${n}\\)`, "m"));
    expect(drill).toContain("docker exec -u 1000");
    expect(drill).not.toMatch(/rollback|restore\/partial|helper\.ts|\/config\//);
    expect(drill).toContain("alarm_up self");
    expect(drill).toContain("alarm_up update");
    expect(drill).toContain("/run/cain/probe");
    // Sixth round: drill 5 in three parts, each checking the classification kept and the alarms.
    for (const part of ["      ha)", "      kill)", "      s6)"]) expect(drill).toContain(part);
    expect(drill).toContain('docker kill "$C"');
    expect(drill).toContain("s6-svc -r /run/service/cain");
    expect(drill).toContain('[ "$k" = boot ] || fail');
    expect(drill).toContain("in_c test -e /data/probe/stop-asked && fail");
    const docs = src("DOCS.md");
    expect(docs).not.toMatch(/rollback_armed|rollback\/helper|restore release/);
    expect(docs).toContain("Cain's session keeps ending on its own");
    expect(docs).toContain("Your Stop doesn't touch any of this.");
    expect(docs).toContain("rare, and always caused by the App");
    expect(docs).not.toMatch(/During your saved Stop|Stop looks like a failure|pause that check at the service/i);
  });
});

describe("the tamper response doesn't silence liveness for good (sixth round)", () => {
  function tw() {
    const dir = tmp(); world(dir);
    const t = passDeps(dir);
    writeWhole(join(t.p.dir, "x"), "1\n");
    writeWhole(join(t.p.run, "x"), "1\n");
    return { dir, ...t };
  }
  test("every folder above the probe's must be root's (here the test's own user's) and not writable by others", () => {
    const { dir, p } = tw();
    expect(aboveWhy(p.dir)).toBeNull();
    chmodSync(dir, 0o777);
    const u = process.getuid!() === 0 ? "root" : `user ${process.getuid!()}`;
    expect(folderWhy(p.dir)).toBe(`${realpathSync(dir)} is owned by ${u}, mode 0777 (above ${p.dir})`);
    expect(folderWhy(p.run)).toMatch(/is owned by .*, mode 0777 \(above .*\)$/);
    expect(() => recordInstall(p, "0.14.0", T)).toThrow(/mode 0777/);
    chmodSync(dir, 0o1777);                                               // sticky, but not root's here unless the test runs as root
    expect(folderWhy(p.dir) === null).toBe(statSync(dir).uid === 0);
    chmodSync(dir, 0o700);
    expect(folderWhy(p.dir)).toBeNull();
    // The real chain on the Pi: lock.sh fixes / and /run and the folder above /data where it can.
    const lock = src("rootfs/opt/cain/c1/lock.sh");
    expect(lock).toContain('for a in / /run "$(dirname "$D")"; do');
    expect(lock).toContain('[ -k "$a" ] || chmod go-w "$a"');
    expect(src("tests/image/in.sh")).toContain('for p in / /run "$(dirname \'"$D"\')"; do [ -w "$p" ] && [ ! -k "$p" ] && echo "writable: $p"; done');
  });
  test("a missing folder is made with the right owner and mode, not refused", () => {
    const { p } = tw();
    rmSync(p.run, { recursive: true, force: true });
    expect(folderWhy(p.run)).toBeNull();
    const r = sessionStart(p, T, null, () => 0, "");
    expect(r.kind).toBe("boot");
    expect(statSync(p.run).mode & 0o7777).toBe(0o700);
    expect(statSync(p.run).uid).toBe(process.getuid!());
    // A missing folder whose parent others can write is refused, and nothing is made.
    const dir = tmp();
    chmodSync(dir, 0o777);
    const q = paths({ PROBE_DIR: join(dir, "probe"), PROBE_RUN: join(dir, "run") });
    expect(() => recordInstall(q, "0.14.0", T)).toThrow(/mode 0777/);
    expect(existsSync(join(dir, "probe"))).toBe(false);
  });
  test("while the probe refuses, the heartbeat ping stops, so the outside service fires", async () => {
    const { dir, d, p, pings } = tw();
    expect((await runPass(d)).ok).toBe(true);
    expect(pings.length).toBe(1);
    chmodSync(p.dir, 0o755);
    world(dir, T + 300);
    await expect(runPass({ ...d, now: T + 300 })).rejects.toThrow(/0755/);
    chmodSync(p.dir, 0o700);
    renameSync(p.run, join(dir, "elsewhere"));
    symlinkSync(join(dir, "elsewhere"), p.run);
    await expect(runPass({ ...d, now: T + 600 })).rejects.toThrow(/symlink/);
    expect(pings.length).toBe(1);
    const main = src("rootfs/opt/cain/probe/main.ts");
    const body = main.slice(main.indexOf("export async function runPass"));
    expect(body.indexOf("checkFolder(p.dir); checkFolder(p.run);")).toBeLessThan(body.indexOf("d.ping()"));
  });
  test("the tamper alarm repeats daily while it lasts, and comes down once both folders are right", async () => {
    const { dir, d, p, notices } = tw();
    const { onTamper, tamperCleared } = await import("../rootfs/opt/cain/probe/main");
    tamperCleared(p, d.notice, true);                                     // a clean slate for this process
    notices.length = 0;
    chmodSync(p.dir, 0o755);
    const err = await runPass(d).catch((e) => e);
    for (const t of [T, T + 300, T + 86399]) expect(onTamper(err, d.notice, t)).toBe(true);
    expect(notices.filter((x) => x[1] === "tampered").length).toBe(1);
    onTamper(err, d.notice, T + 86400);
    expect(notices.filter((x) => x[1] === "tampered").length).toBe(2);   // a day on: told again
    chmodSync(p.dir, 0o700);
    tamperCleared(p, d.notice);
    expect(notices.at(-1)).toEqual(["clear", "tampered"]);
    expect(dir).toBeTruthy();
  });
  test("notice.sh sends the standing tamper alarm to his bot again once a day has passed, not before", () => {
    const dir = tmp();
    mkdirSync(join(dir, "opt"));
    writeFileSync(join(dir, "opt", "alert.sh"), `#!/bin/bash\necho sent >> "${dir}/sent"\n`, { mode: 0o755 });
    const env = { ...process.env, NOTICE_OPT: join(dir, "opt"), NOTICE_DATA: dir, NOTICE_OPTIONS: join(dir, "none.json"), NOTICE_DAY_S: "86400" };
    const tell = () => Bun.spawnSync(["bash", join(ROOT, "rootfs/opt/cain/notice.sh"), "tell", "tampered", "/data/probe is a symlink"], { env });
    const sent = () => (existsSync(join(dir, "sent")) ? readFileSync(join(dir, "sent"), "utf8").trim().split("\n").length : 0);
    tell(); tell();
    expect(sent()).toBe(1);
    const state = join(dir, "c1", "notice.d", "tamper");
    expect(readFileSync(state, "utf8")).toMatch(/^told \d+$/m);
    writeFileSync(state, readFileSync(state, "utf8").replace(/^told \d+$/m, `told ${Math.floor(Date.now() / 1000) - 86400}`));
    tell();
    expect(sent()).toBe(2);
    tell();
    expect(sent()).toBe(2);
  });
  test("the probe's files are opened without following a link, and only plain files are read", () => {
    const { dir, p } = tw();
    writeFileSync(join(dir, "secret"), JSON.stringify({ asked: T }));
    symlinkSync(join(dir, "secret"), p.hourly);
    const main = src("rootfs/opt/cain/probe/main.ts");
    expect(main).toContain("openSync(p, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)");
    expect(main).toContain("fstatSync(fd).isFile() ? readFileSync(fd, \"utf8\") : null");
    // The session log's descriptor is checked after the open, before the read.
    const log = main.slice(main.indexOf("export function sessionLogLine"), main.indexOf("// -- the facts"));
    expect(log.indexOf("fstatSync(fd)")).toBeLessThan(log.indexOf("readSync(fd"));
    expect(log).toContain("st.nlink !== 1");
  });
});

describe("the Nov 19 cadence with the finish script suppressed (sixth round)", () => {
  test("a container start every 2.5 minutes, no stop mark and no exits recorded: the container alarm fires", () => {
    const { notices, n, at } = startsWorld();
    recordInstall(at("c0"), "0.13.5", T - 86400 * 3);
    recordInstall(at("c0"), "0.14.0", T - 3600);
    for (let i = 0; i < 8; i++) {
      const c = at(`c${i}`);
      expect(recordBoot(c, T + i * 150, n, `${i}`.padStart(16, "b"))).toBe("boot");
      sessionStart(c, T + i * 150 + 5, null, n, "");                     // the first start in each container
    }
    expect(tells(notices)).toEqual(["boots", "update-boots"]);
  });
  test("a session start every 2.5 minutes, s6 restarting the run script, no exits recorded: unseen, alarmed in 30 minutes", () => {
    const { p, notices, n } = startsWorld();
    sessionStart(p, T, null, n, "");
    const kinds: string[] = [];
    for (let i = 1; i <= 4; i++) kinds.push(sessionStart(p, T + i * 150, null, n, "").kind);
    expect(kinds).toEqual(["unseen", "unseen", "unseen", "unseen"]);
    expect(notices).toEqual([["tell", "unseen-loop", "4 in 30 minutes"]]); // no install within a day: no update line
  });
});

describe("alarm texts (sixth round)", () => {
  const NOTICE = join(ROOT, "rootfs/opt/cain/notice.sh");
  const msg = (k: string, c = "") => Bun.spawnSync(["bash", NOTICE, "text", k, c]).stdout.toString().split("\n");
  test("the quoted log line is prefixed \"session log says:\"; the restore line; the long turn may be normal", () => {
    expect(exitCause("4 in 30 minutes", null, "x")).toBe("4 in 30 minutes, session log says: x");
    expect(src("rootfs/opt/cain/probe/core.ts")).not.toContain("last log line:");
    for (const k of ["update-exits", "update-unseen", "update-boots"]) {
      expect(msg(k, "Cain 0.14.0, installed 3 hours ago")[1]).toContain("since the update to Cain 0.14.0, installed 3 hours ago");
      expect(msg(k, "Cain 0.14.0, installed 3 hours ago")[1]).toContain("nothing rolls back by itself");
    }
    expect(src("rootfs/opt/cain/notice.sh")).not.toContain("you can restore it from its Backups page");
    expect(msg("turn-long", "130")[1]).toContain("This may be normal for a long job");
    const u = msg("unseen-loop", "4 in 30 minutes")[1];
    expect(u).toContain("more than 3 times in half an hour, more than 6 times in an hour, or more than 8 times in a day (4 in 30 minutes)");
    expect(msg("tampered", "x")[1]).toContain("this alarm comes again each day meanwhile");
  });
});

describe("asked restarts counted, a two-phase stop mark, a 24-hour unseen window (seventh round)", () => {
  const NOTICE = join(ROOT, "rootfs/opt/cain/notice.sh");
  const msg = (k: string, c = "") => Bun.spawnSync(["bash", NOTICE, "text", k, c]).stdout.toString().split("\n");
  // One container: the run script starts, his session starts, then the Supervisor stops it (the trap,
  // then the finish script with 256/15).
  function askedStop(at: (r?: string) => ReturnType<typeof paths>, n: (...a: string[]) => number, c: string, t: number, sid: string) {
    const p = at(c);
    const kind = recordBoot(p, t, n, sid);
    const r = sessionStart(p, t + 5, null, n, "");
    stopAsked(p, t + 140, r.id, sid);
    expect(stopFinish(p, t + 141, 256, 15)).toBe(true);
    return kind;
  }
  test("the Nov 19 pace, every stop asked: \"Cain's App keeps being restarted\" at the seventh asked start, with the update line", () => {
    const { notices, n, at } = startsWorld();
    recordInstall(at("c0"), "0.13.5", T - 86400 * 3);
    recordInstall(at("c0"), "0.14.0", T - 3 * 3600);
    const kinds: string[] = [];
    for (let i = 0; i <= 7; i++) {
      kinds.push(askedStop(at, n, `c${i}`, T + i * 150, `${i}`.padStart(16, "c"))!);
      if (i === 6) expect(notices.filter((x) => x[0] === "tell")).toEqual([]);   // six asked starts: under the limit
    }
    expect(kinds).toEqual(["boot", "asked", "asked", "asked", "asked", "asked", "asked", "asked"]);
    // The seventh asked start alarms, once, with the update line; no container-start alarm (one boot).
    // Cain 0.20.6: one message, the update line inside it.
    // Round 1: the container's first, plain start is in the hour, so the heading is "This needs you:".
    expect(notices.filter((x) => x[0] === "tell")).toEqual([["tell", "restart-needs",
      "8 starts of every kind in an hour (1 crash or plain start, 7 requested), the last 0 minutes ago, over the limit of more than 6 requested restarts in an hour, since the update to Cain 0.14.0, installed 3 hours ago, in an hour, 0 not counted"]]);
    expect(parseAsked(readFileSync(at().boots, "utf8")).length).toBe(7);
    // Down once the hour holds no more than 6, and the one message with it.
    recordBoot(at("c9"), T + 7 * 150 + 3600, n, "9".padStart(16, "c"));
    expect(notices.slice(-2)).toEqual([["clear", "asked"], ["clear", "restartloop"]]);
  });
  test("outside a day of an install the asked-restart alarm carries no update line; the window's edges", () => {
    const { notices, n, at } = startsWorld();
    for (let i = 0; i <= 7; i++) askedStop(at, n, `c${i}`, T + i * 300, `${i}`.padStart(16, "d"));
    expect(tells(notices)).toEqual(["restart-needs"]);
    expect(notices.find((x) => x[0] === "tell")![2]).not.toContain("since the update");
    expect(tooManyAsked([T - 3599, T - 3000, T - 2000, T - 1000, T - 500, T - 10, T], T)).toBe(true);
    expect(tooManyAsked([T - 3600, T - 3000, T - 2000, T - 1000, T - 500, T - 10, T], T)).toBe(false);
  });
  test("the asked-restart alarm's text: who asked, the Supervisor log, nothing rolls back by itself; the update kind is in the update group", () => {
    const [t, m] = msg("asked-loop", "7 in 60 minutes");
    expect(t).toBe("Cain's App keeps being restarted");
    expect(m).toContain("more than 6 times in an hour or more than 12 times in a day (7 in 60 minutes)");
    expect(m).toContain("The stops were requested");
    expect(m).toContain("Nothing rolls back by itself");
    expect(m).not.toContain("—");
    const [ut, um] = msg("update-asked", "Cain 0.14.0, installed 3 hours ago");
    expect(ut).toBe("Cain's App keeps being restarted since his update");
    expect(um).toContain("since the update to Cain 0.14.0, installed 3 hours ago. The stops were requested");
    expect(um).toContain("Nothing rolls back by itself.");
    expect(src("rootfs/opt/cain/notice.sh")).toContain("update-exits|update-unseen|update-boots|update-asked|update-starts) echo update ;;");
  });
  test("a pending mark alone is never asked: the next container start is a plain boot, and the mark is cleared", () => {
    const { p, notices, n, at } = startsWorld();
    recordBoot(at("c0"), T, n, S1);
    stopAsked(at("c0"), T + 60, "", S1);                                  // the trap ran; the finish script never did
    expect(JSON.parse(readFileSync(p.stopAsked, "utf8")).state).toBe("pending");
    expect(takeStopMark(p, T + 70, S1)).toBe(false);
    expect(existsSync(p.stopAsked)).toBe(false);
    stopAsked(at("c0"), T + 80, "", S1);
    expect(recordBoot(at("c1"), T + 90, n, S2)).toBe("boot");             // the container killed, power lost
    expect(existsSync(p.stopAsked)).toBe(false);
    expect(notices).toEqual([]);
  });
  test("promotion only on 256 with signal 15 and the nonce the last start record's id; exit 15 with a nonce is never asked", () => {
    const run = (o: { code: number; sig: number; nonce?: string; pending?: boolean }) => {
      const { p, n, at } = startsWorld();
      const c0 = at("c0");
      recordBoot(c0, T, n, S1);
      if (o.pending !== false) stopAsked(c0, T + 60, "", S1);
      if (o.nonce !== undefined) writeWhole(c0.term, `${o.nonce}\n`);
      const kept = stopFinish(c0, T + 61, o.code, o.sig);
      const state = existsSync(p.stopAsked) ? JSON.parse(readFileSync(p.stopAsked, "utf8")).state : null;
      return { kept, state, next: recordBoot(at("c1"), T + 90, n, S2) };
    };
    expect(run({ code: 256, sig: 15 })).toEqual({ kept: true, state: "asked", next: "asked" });
    expect(run({ code: 15, sig: 0 })).toEqual({ kept: false, state: null, next: "boot" });
    expect(run({ code: 15, sig: 15 })).toEqual({ kept: false, state: null, next: "boot" });
    expect(run({ code: 256, sig: 15, nonce: S2 })).toEqual({ kept: false, state: null, next: "boot" });   // another start's nonce
    expect(run({ code: 256, sig: 15, nonce: S1, pending: false })).toEqual({ kept: false, state: null, next: "boot" });   // no pending mark
    for (const [code, sig] of [[256, 9], [256, 11], [256, 6], [1, 0], [0, 0]]) expect(run({ code, sig }).next).toBe("boot");
    // A pending mark the trap wrote for another start is no mark to promote either.
    const { p, n, at } = startsWorld();
    recordBoot(at("c0"), T, n, S1);
    writeWhole(at("c0").term, `${S1}\n`);
    writeWhole(p.stopAsked, JSON.stringify({ at: T, id: S2, state: "pending" }));
    expect(stopFinish(at("c0"), T + 1, 256, 15)).toBe(false);
    // The finish script no longer names exit 15 as a stop.
    expect(src("rootfs/etc/services.d/cain/finish")).not.toMatch(/or exit 15|, or 15\)/);
    expect(src("rootfs/opt/cain/probe/main.ts")).toContain("const real = code === 256 && sig === 15;");
  });
  test("the start id is absent from the session child's environment: a shell variable of the run script, never exported", () => {
    const run = src("rootfs/etc/services.d/cain/run");
    expect(run).not.toMatch(/export[^\n]*\bstart_id\b|declare -[a-z]*x[a-z]* start_id|set -a|set -o allexport/);
    const line = run.split("\n").find((l) => l.startsWith("start_id="))!;
    expect(line).toBeTruthy();
    // Run the very line, then start a child as the run script starts his session: it sees no start id.
    const dir = tmp();
    writeFileSync(join(dir, "t.sh"), `#!/bin/bash\n${line}\nprintf 'parent %s\\n' "$start_id"\nenv | grep -c '^start_id=' || true\nbash -c 'printf "child %s\\n" "\${start_id:-none}"'\n`);
    const out = Bun.spawnSync(["bash", join(dir, "t.sh")]).stdout.toString().split("\n");
    expect(out[0]).toMatch(/^parent [0-9a-f]{16}$/);
    expect(out[1]).toBe("0");
    expect(out[2]).toBe("child none");
  });
  test("the trap and the finish script hand in their start time; how long each took is kept for the stop drills", () => {
    expect(src("rootfs/etc/services.d/cain/run")).toContain('stop-asked "${run_id:-}" "${start_id:-}" "${EPOCHREALTIME:-}"');
    const fin = src("rootfs/etc/services.d/cain/finish");
    expect(fin).toContain('t0="${EPOCHREALTIME:-}"');
    expect(fin.indexOf('t0="${EPOCHREALTIME:-}"')).toBeLessThan(fin.indexOf("timeout 4 bun"));
    expect(fin).toContain('stop-finish "${APP_EXIT_CODE}" "${2:-}" "$t0"');
    expect(since("1700000000.250000", 1700000001000)).toBe(750);
    expect(since("1700000000,25", 1700000000500)).toBe(250);
    for (const bad of [undefined, "", "x", "1700000000.5; rm", "-1"]) expect(since(bad, 1700000001000)).toBeNull();
    const { p, n, at } = startsWorld();
    recordBoot(at("c0"), T, n, S1);
    stopAsked(at("c0"), T + 60, "", S1, `${(Date.now() - 1200) / 1000}`);
    stopFinish(at("c0"), T + 61, 256, 15, "garbled");
    const lines = readFileSync(p.stopTimes, "utf8").trim().split("\n");
    expect(lines[0]).toMatch(new RegExp(`^${T + 60} trap \\d+ms$`));
    expect(Number(/ (\d+)ms$/.exec(lines[0])![1])).toBeGreaterThanOrEqual(1200);
    expect(lines[1]).toBe(`${T + 61} finish promoted unmeasured`);
  });
  test("a restart every 11 minutes, every end unseen: under 30 and 60 minutes, alarmed in 24 hours at the ninth", () => {
    const { p, notices, n } = startsWorld();
    sessionStart(p, T, null, n, "");
    const told: number[] = [];
    for (let i = 1; i <= 12; i++) {
      sessionStart(p, T + i * 660, null, n, "");                          // s6 restarted the run script each time
      if (notices.length && !told.length) told.push(i);
    }
    expect(told).toEqual([9]);
    expect(notices).toEqual([["tell", "unseen-loop", "9 in 24 hours"]]);
    const unseen = parseUnseen(readFileSync(p.starts, "utf8"));
    expect(unseenCount(unseen, T + 9 * 660)).toBe("9 in 24 hours");
    expect(tooManyUnseen([T - 86399, ...Array.from({ length: 8 }, (_, k) => T - k * 3600)], T)).toBe(true);
    expect(tooManyUnseen([T - 86400, ...Array.from({ length: 8 }, (_, k) => T - k * 3600)], T)).toBe(false);
  });
  test("no text claims a loop is caught at any pace or whatever the gap: the three windows are named", () => {
    for (const f of ["rootfs/opt/cain/probe/core.ts", "rootfs/opt/cain/probe/main.ts", "rootfs/etc/services.d/cain/run", "rootfs/etc/services.d/cain/finish", "rootfs/opt/cain/notice.sh", "DOCS.md", "CHANGELOG.md"])
      expect(src(f)).not.toMatch(/any pace|whatever the gap|at any cadence|any cadence/i);
    const u = msg("unseen-loop", "9 in 24 hours")[1];
    expect(u).toContain("no clean stop was recorded (a crash, a kill, a power cut, or a stop that took too long to finish (the stop drill timings show it))");
    expect(u).toContain("more than 3 times in half an hour, more than 6 times in an hour, or more than 8 times in a day (9 in 24 hours)");
    const docs = src("DOCS.md");
    expect(docs).toContain("more than 3 in 30 minutes, more than 6 in 60 minutes, or more than 8 in 24 hours");
    expect(src("CHANGELOG.md")).toContain("more than 8 in 24 hours");
  });
  test("the folder alarm: its title claims no intent, its cause names the path with its owner and mode, and the way out", () => {
    const [t, m] = msg("tampered", "/run is owned by user 1000, mode 0777 (above /run/cain/probe)");
    expect(t).toBe("Cain's probe folder isn't the App's alone");
    expect(m).toContain("(/run is owned by user 1000, mode 0777 (above /run/cain/probe))");
    expect(m).toContain("The App sets its own folders up again at its next start and fixes what it can above them; Cain files the path for a fix if it stays.");
    expect(m).toContain("this alarm comes again each day meanwhile");
    for (const f of ["rootfs/opt/cain/notice.sh", "rootfs/opt/cain/probe/folder.ts", "rootfs/opt/cain/probe/main.ts", "DOCS.md", "CHANGELOG.md"])
      expect(src(f)).not.toContain("tampered with");
    const docs = src("DOCS.md").replace(/\s+/g, " ");
    expect(docs).toContain("Cain's probe folder isn't the App's alone");
    expect(docs).toContain("restarting the App sets its own folders up again and fixes what it can above them; if this alarm comes back with the same path, that path needs fixing by hand");
  });
  test("each folder's verdict, from the probe's two up to /, for the first drill", () => {
    const dir = tmp();
    const p = paths({ PROBE_DIR: join(dir, "probe"), PROBE_RUN: join(dir, "run") });
    mkdirSync(p.dir, { mode: 0o700 });
    chmodSync(dir, 0o777);
    const v = chainVerdicts(p.dir);
    const u = process.getuid!() === 0 ? "root" : `user ${process.getuid!()}`;
    expect(v[0]).toBe(`${p.dir} is owned by ${u}, mode 0700: ok`);
    expect(v[1]).toBe(`${realpathSync(dir)} is owned by ${u}, mode 0777: REFUSED, others can write it`);
    expect(v.at(-1)).toMatch(/^\/ is owned by /);
    expect(chainVerdicts(p.run)[0]).toBe(`${p.run}: missing, made ${u}'s with mode 0700 at its next use`);
    chmodSync(dir, 0o700);
    const b = Bun.spawnSync(["bun", MAIN, "folders"], { env: { ...process.env, PROBE_DIR: p.dir, PROBE_RUN: p.run, PROBE_NOTICE: "/bin/true" } });
    expect(b.exitCode).toBe(0);
    const out = b.stdout.toString();
    expect(out).toContain(`${p.run}:\n`);
    expect(out).toContain(`${p.dir}:\n  ${p.dir} is owned by ${u}, mode 0700: ok`);
  });
  test("the drills: a first one for the folders, and the three stop drills print the trap's and the finish script's time", () => {
    const drill = src("tools/probe-drill.sh");
    expect(drill).toMatch(/^  0\)/m);
    expect(drill).toContain("bun /opt/cain/probe/main.ts folders");
    expect(drill).toContain("/data/probe/stop-times");
    expect(drill.split('stop_times "$').length - 1).toBe(3);
    const docs = src("DOCS.md");
    expect(docs).toContain("on the Pi after the install, before the alarms are relied on");
  });
});

describe("one window over every start, asked restarts over a day, alarm texts that point at the cause (eighth round)", () => {
  const NOTICE = join(ROOT, "rootfs/opt/cain/notice.sh");
  const msg = (k: string, c = "") => Bun.spawnSync(["bash", NOTICE, "text", k, c]).stdout.toString().split("\n");
  // One container: the run script starts, his session starts, then, stop seconds later, the Supervisor stops
  // it (the trap, then the finish script with 256/15). The next start follows within seconds of the stop.
  function askedStop(at: (r?: string) => ReturnType<typeof paths>, n: (...a: string[]) => number, c: string, t: number, sid: string, stop = 140) {
    const p = at(c);
    const kind = recordBoot(p, t, n, sid);
    const r = sessionStart(p, t + 5, null, n, "");
    stopAsked(p, t + stop, r.id, sid);
    expect(stopFinish(p, t + stop + 1, 256, 15)).toBe(true);
    return kind;
  }
  test("a requested restart every 11 minutes (at most 6 an hour) alarms within a day: the combined window, then the asked one", () => {
    const { notices, n, at } = startsWorld();
    const firstAt: Record<string, number> = {};
    for (let i = 0; i <= 13; i++) {
      expect(askedStop(at, n, `c${i}`, T + i * 660, `${i}`.padStart(16, "e"), 650)).toBe(i === 0 ? "boot" : "asked");
      for (const k of tells(notices)) firstAt[k] ??= i;
    }
    // Never more than 6 asked starts in any hour: the hour windows stay quiet.
    expect(tooManyAsked(parseAsked(readFileSync(at().boots, "utf8")), T + 6 * 660)).toBe(false);
    // The thirteenth start (one plain, twelve asked) trips the combined day window; the thirteenth asked start the asked one.
    // Each is a message of its own: they trip in different passes, each at the same moment as before.
    expect(firstAt).toEqual({ "restart-needs": 12 });
    // Round 1: one standing message; the asked count tripping a pass later sends it once more, updated.
    expect(notices.filter((x) => x[0] === "tell")).toEqual([
      ["tell", "restart-needs", "13 starts of every kind in 24 hours (1 crash or plain start, 12 requested), the last 0 minutes ago, over the limit of more than 12 starts of every kind in 24 hours, in 24 hours, 0 not counted"],
      ["tell", "restart-needs", "14 starts of every kind in 24 hours (1 crash or plain start, 13 requested), the last 0 minutes ago, over the limit of more than 12 requested restarts in 24 hours and more than 12 starts of every kind in 24 hours, in 24 hours, 0 not counted"],
    ]);
    expect(13 * 660).toBeLessThan(86400);                                  // within a day: under two and a half hours
  });
  test("a mixed loop in an hour: 5 asked and 3 unseen after a plain start alarms \"Cain's App keeps starting\", with the counts by kind", () => {
    const { notices, n, at } = startsWorld();
    recordInstall(at("c0"), "0.13.5", T - 86400 * 3);
    recordInstall(at("c0"), "0.14.0", T - 2 * 3600);
    let t = T;
    askedStop(at, n, "c0", t, "0".padStart(16, "f"));                     // the plain first start, its stop asked
    for (let i = 1; i <= 5; i++) { t += 360; askedStop(at, n, `c${i}`, t, `${i}`.padStart(16, "f")); }
    // Then, in the last container, s6 restarts the run script three times and no clean stop is recorded.
    const c5 = at("c5");
    for (let k = 0; k < 3; k++) {
      t += 360;
      expect(recordBoot(c5, t, n, `${k}`.padStart(16, "a"))).toBeNull();
      expect(sessionStart(c5, t + 5, null, n, "").kind).toBe("unseen");
      if (k === 1) expect(notices.filter((x) => x[0] === "tell")).toEqual([]);   // 8 starts: under the limit
    }
    expect(t - T).toBeLessThan(3600);
    // No one kind is over its own limit (5 asked, 3 unseen in half an hour), but all 9 together are.
    expect(notices.filter((x) => x[0] === "tell")).toEqual([
      ["tell", "restart-needs", "9 starts of every kind in an hour (1 crash or plain start, 3 with no clean stop recorded, 5 requested), the last 0 minutes ago, over the limit of more than 8 starts of every kind in an hour, since the update to Cain 0.14.0, installed 2 hours ago, in an hour, 0 not counted"],
    ]);
    // Down once the hour and the day are back under (9 in a day is not more than 12), and the one message with it.
    recordBoot(at("c9"), t + 3600, n, "9".padStart(16, "a"));
    expect(notices.filter((x) => x[0] === "clear")).toEqual([["clear", "all"], ["clear", "restartloop"]]);
  });
  test("a quiet day with a few restarts of each kind raises nothing", () => {
    const { notices, n, at } = startsWorld();
    // Three restarts from Home Assistant through the day, each asked; then a crash and a plain start.
    let last = T;
    askedStop(at, n, "c0", T, "0".padStart(16, "9"), 2 * 3600 - 20);
    for (const [i, h, next] of [[1, 2, 7], [2, 7, 15], [3, 15, 18]] as const) {
      expect(askedStop(at, n, `c${i}`, T + h * 3600, `${i}`.padStart(16, "9"), i === 3 ? 60 : (next - h) * 3600 - 20)).toBe("asked");
      last = T + h * 3600;
    }
    expect(last).toBe(T + 15 * 3600);
    recordBoot(at("c4"), T + 18 * 3600, n, "4".padStart(16, "9"));        // a plain start after a crash
    const c4 = at("c4");
    sessionStart(c4, T + 18 * 3600 + 5, null, n, "");
    sessionStart(c4, T + 20 * 3600, null, n, "");                         // unseen
    recordStart(c4, T + 21 * 3600, "early-1", n);
    recordStart(c4, T + 22 * 3600, "self-1", n);
    expect(notices).toEqual([]);
  });
  test("the combined window and the asked day window, at their edges", () => {
    const hour = (k: number, last: number) => [...Array.from({ length: k - 1 }, (_, j) => `${T - j * 60} asked`), `${T - last} boot`].join("\n");
    expect(tooManyAll(allStarts(hour(9, 3599), ""), T)).toBe(true);
    expect(tooManyAll(allStarts(hour(9, 3600), ""), T)).toBe(false);
    expect(tooManyAll(allStarts(hour(8, 100), ""), T)).toBe(false);
    const day = (k: number, last: number) => [...Array.from({ length: k - 1 }, (_, j) => `${T - j * 7000} asked`), `${T - last} boot`].join("\n");
    expect(tooManyAll(allStarts(day(13, 86399), ""), T)).toBe(true);
    expect(tooManyAll(allStarts(day(13, 86400), ""), T)).toBe(false);
    const asked = (k: number, last: number) => [...Array.from({ length: k - 1 }, (_, j) => T - j * 7000), T - last];
    expect(tooManyAsked(asked(13, 86399), T)).toBe(true);
    expect(tooManyAsked(asked(13, 86400), T)).toBe(false);
    expect(askedCount(asked(13, 86399), T)).toBe("13 in 24 hours");
    // Every kind is counted, once: a session's own "boot" line (the first in a container), a requested or
    // clean end of his session are not starts of the App.
    const all = allStarts(`${T - 9} boot\n${T - 8} asked\n${T - 7} update\n`, `${T - 9} boot\n${T - 6} unseen\n${T - 5} early-1\n${T - 4} self-137\n${T - 3} asked\n${T - 2} clean\n${T - 1} unknown\n`);
    expect(all.map((x) => x.kind)).toEqual(["plain", "asked", "update", "unseen", "early", "self"]);
    expect(allCount([...all, ...all].map((x, i) => ({ ...x, at: x.at - (i < 6 ? 0 : 1) })), T)).toBe(
      "12 starts in an hour: 2 asked, 2 with no clean stop recorded, 2 after an early exit, 2 after an error exit, 2 after the update, 2 plain");
  });
  test("the combined alarm's text and group; its update line; its clear", () => {
    const [t, m] = msg("start-loop", "9 starts in an hour: 5 asked, 3 with no clean stop recorded, 1 plain");
    expect(t).toBe("Cain's App keeps starting");
    expect(m).toContain("more than 8 times in an hour or more than 12 times in a day (9 starts in an hour: 5 asked, 3 with no clean stop recorded, 1 plain)");
    expect(m).toContain("Nothing rolls back by itself");
    const [ut, um] = msg("update-starts", "Cain 0.14.0, installed 3 hours ago");
    expect(ut).toBe("Cain's App keeps starting since his update");
    expect(um).toContain("since the update to Cain 0.14.0, installed 3 hours ago. It comes back each time, and nothing rolls back by itself.");
    const nsh = src("rootfs/opt/cain/notice.sh");
    expect(nsh).toContain("start-loop) echo all ;;");
    expect(nsh).toContain('all) groups="all" ;;');
    expect(nsh).toMatch(/GROUPS_ALL="[^"]* all [^"]*"/);
    expect(Bun.spawnSync(["bash", NOTICE, "text", "start-loop", "x"]).exitCode).toBe(0);
  });
  test("no asked or combined text tells the owner to turn something off; each names the Supervisor log and the watchdog", () => {
    for (const k of ["asked-loop", "update-asked", "start-loop"]) {
      const m = msg(k, "7 in 60 minutes")[1];
      expect(m).not.toMatch(/turn (it|them|that|this)? ?off|switch (it )?off|disable|look for an automation/i);
      // Cain 0.15.0: a fact, never a step of his: the Supervisor's log names who asked.
      expect(m).toMatch(/Supervisor's log/);
      expect(m).not.toMatch(/[Cc]heck the Supervisor log/);
      expect(m).toMatch(/[Nn]othing rolls back by itself\./);
      expect(m).not.toContain("—");
    }
    for (const k of ["asked-loop", "update-asked"]) {
      const m = msg(k, "7 in 60 minutes")[1];
      expect(m).toContain("The stops were requested: a Restart or update from Home Assistant, a backup, an automation, the Supervisor's watchdog, or the App restarting itself.");
    }
    expect(src("rootfs/opt/cain/notice.sh")).not.toMatch(/turn it off/i);
  });
  test("a session child ending with signal 15 while the run script keeps running leaves no asked mark", () => {
    for (const ranS of [60, 600]) {
      const { p, notices, n, at } = startsWorld();
      const c0 = at("c0");
      expect(recordBoot(c0, T, n, S1)).toBe("boot");
      const r = sessionStart(c0, T + 5, null, n, "");
      // His session (a child, under tmux) ends by its own SIGTERM: exit 143. The run script keeps running, so
      // no TERM trap ran and no finish script: it only saw the session gone, and starts it again.
      markGone(c0, T + 5 + ranS, r.id);
      const next = sessionStart(c0, T + 6 + ranS, 143, n, r.id);
      expect(next.kind).toBe(ranS <= 300 ? "early-143" : "self-143");
      expect(existsSync(p.stopAsked)).toBe(false);
      expect(existsSync(c0.term)).toBe(false);
      expect(existsSync(c0.asked)).toBe(false);
      // A finish script never ran: the next container start is a plain boot, never asked.
      expect(recordBoot(at("c1"), T + 900, n, S2)).toBe("boot");
      expect(notices).toEqual([]);
    }
  });
  test("the run script never execs: his session is started as a child (under tmux), never in the run script's place", () => {
    const run = src("rootfs/etc/services.d/cain/run");
    const code = run.split("\n").filter((l) => !/^\s*#/.test(l)).map((l) => l.replace(/\s#.*$/, ""));
    expect(code.filter((l) => /(^|[;&|({]\s*|\s)exec(\s|$)/.test(l))).toEqual([]);
    const start = run.slice(run.indexOf("start_session() {"), run.indexOf("\n}\n", run.indexOf("start_session() {")));
    expect(start).toContain("new-session -d -s cain");
    expect(start).not.toMatch(/\bexec\b/);
    // The image test checks the same in the real image, as uid 1000.
    const img = src("tests/image/in.sh");
    expect(img).toContain("run_script_boundary");
    expect(img).toContain("kill -0");
  });
  test("DOCS.md and CHANGELOG.md name the combined window and the three asked and unseen windows", () => {
    for (const f of ["DOCS.md", "CHANGELOG.md"]) {
      // The 0.14.0 section of the CHANGELOG, whitespace folded.
      const d = (f === "CHANGELOG.md" ? src(f).split(/^## /m).find((x) => x.startsWith("0.14.0"))! : src(f)).replace(/\s+/g, " ");
      expect(d).toContain("Cain's App keeps starting");
      expect(d).toContain("more than 8 in 60 minutes, or more than 12 in 24 hours");
      expect(d).toContain("more than 6 in 60 minutes, or more than 12 in 24 hours");
      expect(d).toContain("more than 3 in 30 minutes, more than 6 in 60 minutes, or more than 8 in 24 hours");
      expect(d).not.toMatch(/turn it off/i);
    }
    expect(src("DOCS.md").replace(/\s+/g, " ")).toContain("a stop that took too long to finish (the stop drill timings show it)");
  });
});

// -- Cain 0.20.6: installs don't raise restart alarms, and one message instead of four ----------------
describe("an install's start isn't counted, and the restart alarms come as one message (Cain 0.20.6)", () => {
  const NOTICE = join(ROOT, "rootfs/opt/cain/notice.sh");
  const msg = (k: string, c = "", r = "") => Bun.spawnSync(["bash", NOTICE, "text", k, c, r]).stdout.toString().split("\n");
  type At = (r?: string) => ReturnType<typeof paths>;
  // One container start whose stop is requested `stop` seconds later (the trap, then the finish script with
  // 256/15), so the next container start is an asked one. The run script runs install, then boot, each start.
  // A null stop is a crash: the container ends with no stop recorded, so the next container start is a plain one.
  function start(at: At, n: (...a: string[]) => number, c: string, t: number, sid: string, version: string, stop: number | null) {
    const p = at(c);
    if (version && version !== "unknown") recordInstall(p, version, t);
    const kind = recordBoot(p, t, n, sid, version);
    const r = sessionStart(p, t + 5, null, n, "");
    if (stop !== null) {
      stopAsked(p, t + stop, r.id, sid);
      expect(stopFinish(p, t + stop + 1, 256, 15)).toBe(true);
    }
    return kind;
  }
  const bootsOf = (at: At) => readFileSync(at().boots, "utf8");
  const startsOf = (at: At) => (existsSync(at().starts) ? readFileSync(at().starts, "utf8") : "");
  const read = (f: string) => { try { return readFileSync(f, "utf8"); } catch { return null; } };
  // The Dec 1 day: the App had run since the day before; seven ordinary requested restarts, and three
  // installs, each a cold backup stop and start (the old version) and then the update's stop and the new
  // version's start. 13 requested starts in 24 hours, against a limit of 12.
  const H = 3600;
  const DEC1: [number, string][] = [
    [1 * H, "0.20.3"], [2 * H, "0.20.3"], [2 * H + 600, "0.20.4"],           // ordinary; the first install
    [4 * H, "0.20.4"], [6 * H, "0.20.4"], [8 * H, "0.20.4"], [8 * H + 600, "0.20.5"],   // two ordinary; the second
    [10 * H, "0.20.5"], [12 * H, "0.20.5"], [14 * H, "0.20.5"], [14 * H + 600, "0.20.6"], // two ordinary; the third
    [16 * H, "0.20.6"], [17 * H, "0.20.6"],                                   // two ordinary
  ];
  function day(extra: [number, string][] = [], versions = true) {
    const w = startsWorld();
    const { at, n, notices } = w;
    const plan = [...DEC1, ...extra];
    // The start the day before: outside the day's window, its stop requested just before the first start.
    start(at, n, "c0", T - 2 * 86400, "0".padStart(16, "a"), versions ? "0.20.3" : "", 2 * 86400 + plan[0][0] - 20);
    const firstAt: Record<string, number> = {};
    plan.forEach(([h, v], i) => {
      const next = plan[i + 1]?.[0] ?? h + 3 * H;
      expect(start(at, n, `c${i + 1}`, T + h, `${i + 1}`.padStart(16, "b"), versions ? v : "", next - h - 20)).toBe("asked");
      for (const k of tells(notices)) firstAt[k] ??= i;
    });
    return { ...w, firstAt, boots: bootsOf(at), starts: startsOf(at) };
  }
  test("the Dec 1 day: three installs among ordinary restarts raise no alarm; 10 counted, the margin the DOCS give", () => {
    const { notices, boots } = day();
    expect(notices.filter((x) => x[0] === "tell")).toEqual([]);
    expect(parseAsked(boots).length).toBe(10);                             // 13 requested starts, 3 left out
    expect(freshStarts(boots)).toEqual([T + 2 * H + 600, T + 8 * H + 600, T + 14 * H + 600]);
    // Only the update's start is left out: each backup's start (the old version) is counted.
    expect(boots).toContain(`${T + 2 * H} asked v=0.20.3\n`);
    expect(boots).toContain(`${T + 2 * H + 600} asked v=0.20.4 excused\n`);
    // The same day with no version kept on the starts (as before this release) alarms: 13 against 12.
    expect(tells(day([], false).notices).length).toBeGreaterThan(0);
    const docs = src("DOCS.md").replace(/\s+/g, " ");
    expect(docs).toContain("The real Dec 1 day had 13 requested starts, 10 of them counted");
    expect(docs).toContain("more than 12 counted starts in 24 hours raises one message");
  });

  // -- the rule: a version that started on no start of the 48 hours before it ---------------------------
  test("an install's start is left out, decided at that start, and raises no alarm", () => {
    const { at, n, notices } = startsWorld();
    start(at, n, "c0", T, "0".padStart(16, "a"), "0.20.5", 600);
    expect(start(at, n, "c1", T + 610, "1".padStart(16, "a"), "0.20.6", 600)).toBe("asked");
    expect(bootsOf(at)).toBe(`${T} update v=0.20.5\n${T + 610} asked v=0.20.6 excused\n`);
    expect(tells(notices)).toEqual([]);
    // The next start of the same version counts, and so does a crash of it: the line already kept stays as it is.
    start(at, n, "c2", T + 1220, "2".padStart(16, "a"), "0.20.6", null);
    start(at, n, "c3", T + 1300, "3".padStart(16, "a"), "0.20.6", 600);
    expect(bootsOf(at)).toBe(`${T} update v=0.20.5\n${T + 610} asked v=0.20.6 excused\n${T + 1220} asked v=0.20.6\n${T + 1300} boot v=0.20.6\n`);
    expect(freshStarts(bootsOf(at))).toEqual([T + 610]);
    expect(parseAsked(bootsOf(at))).toEqual([T + 1220]);
    expect(allStarts(bootsOf(at), startsOf(at)).map((s) => s.at)).toEqual([T, T + 1220, T + 1300]);
    // The rule directly: read on both sides and different, nothing else.
    const ex = (b: string | null, v: string) => excuseFor(b, v, T, true).excused;
    expect(ex(`${T - 60} asked v=0.20.5\n`, "0.20.6")).toBe(true);
    expect(ex(`${T - 60} asked v=0.20.6\n`, "0.20.6")).toBe(false);
    expect(ex(`${T - 7200} boot v=0.20.7 excused\n${T - 60} boot v=0.20.7\n`, "0.20.5")).toBe(true);   // a rollback is a new version too
    expect(ex(`${T - 7200} boot v=0.20.5\n${T - 60} boot v=0.20.7\n`, "0.20.5")).toBe(false);          // but not one seen in 48 hours
    expect(ex("", "0.20.6")).toBe(false);                                             // no start before it
    expect(ex(`${T - 60} asked\n`, "0.20.6")).toBe(false);                            // the start before kept no version
    // Round 2: and only a start the install record marks as its version's first.
    expect(excuseFor(`${T - 60} asked v=0.20.5\n`, "0.20.6", T, false)).toEqual({ excused: false, why: "no fresh install record marks it as its version's first start" });
    // The run script passes the version from bashio's addon.version.
    expect(src("rootfs/etc/services.d/cain/run")).toContain(`timeout 30 bun "$OPT/probe/main.ts" boot "\${start_id:-}" "$version"`);
    // No settle, no later re-evaluation: nothing in the probe waits on a new version.
    const main = src("rootfs/opt/cain/probe/main.ts"), core = src("rootfs/opt/cain/probe/core.ts");
    for (const gone of ["settleExcuse", "excuseDue", "EXCUSE_SETTLE_S", "p.excused", "p.versions"]) expect(main + core).not.toContain(gone);
  });
  test("1: caps: at most 1 start left out in any hour and 4 in any 24 hours, the start itself included", () => {
    // Five new versions ten minutes apart: only the first is left out (the hour cap), and nothing alarms.
    const quick = startsWorld();
    const plan: [number, string][] = [[0, "0.21.0"], [600, "0.21.1"], [1200, "0.21.2"], [1800, "0.21.3"], [2400, "0.21.4"], [3000, "0.21.4"]];
    plan.forEach(([d, v], i) => start(quick.at, quick.n, `c${i}`, T + d, `${i}`.padStart(16, "5"), v, 590));
    expect(freshStarts(bootsOf(quick.at))).toEqual([T + 600]);
    expect(tells(quick.notices)).toEqual([]);
    // Seven new versions two hours apart: four are left out, the fifth and sixth in the 24 hours count (the day cap).
    const slow = startsWorld();
    for (let i = 0; i < 7; i++) start(slow.at, slow.n, `c${i}`, T + i * 2 * H, `${i}`.padStart(16, "6"), `0.22.${i}`, 2 * H - 10);
    expect(freshStarts(bootsOf(slow.at))).toEqual([T + 2 * H, T + 4 * H, T + 6 * H, T + 8 * H]);
    expect(excuseFor(`${T - 4000} asked v=0.1.0\n${T - 3000} asked v=0.1.1 excused\n`, "0.1.2", T, true).why).toBe("a start was already left out in the hour before it");
    // A plain one-a-day story: the backup's start (the old version) counts, the update's start doesn't.
    expect(freshStarts(day().boots).length).toBe(3);
  });
  // -- 3: an excused breach counts again once any start follows it within 24 hours ------------------------
  // Eight counted starts in the hour (the first start, three requested, a crash's plain start, and three early
  // exits of his session; none over its own limit), then an install that, counted, would be the ninth: over 8.
  function eight(versions = true) {
    const w = startsWorld();
    const v = (x: string) => (versions ? x : "");
    start(w.at, w.n, "c0", T, "0".padStart(16, "9"), v("0.20.5"), 290);
    for (let i = 1; i <= 3; i++) start(w.at, w.n, `c${i}`, T + i * 300, `${i}`.padStart(16, "9"), v("0.20.5"), i === 3 ? null : 290);
    // c3 crashed: c4 is a plain start; his session then exits early three times.
    start(w.at, w.n, "c4", T + 1200, "4".padStart(16, "9"), v("0.20.5"), null);
    const p4 = w.at("c4");
    for (let k = 1; k <= 3; k++) sessionStart(p4, T + 1200 + k * 300, 1, w.n, "");
    // The install's start (requested), 40 minutes on.
    stopAsked(p4, T + 2390, "", "4".padStart(16, "9")); stopFinish(p4, T + 2391, 256, 15);
    if (versions) recordInstall(w.at("c6"), "0.20.6", T + 2400);
    const kind = recordBoot(w.at("c6"), T + 2400, w.n, "6".padStart(16, "9"), v("0.20.6"));
    return { ...w, kind };
  }
  test("3: 8 counted starts, then an install that would cross a limit, then a crash 20 minutes later: the alarm comes at the crash", () => {
    const w = eight();
    expect(allStarts(bootsOf(w.at), startsOf(w.at)).filter((s) => s.at > T + 2400 - 3600).length).toBe(8);
    expect(bootsOf(w.at)).toContain(`${T + 2400} ${w.kind} v=0.20.6 excused breach:every-hour-9\n`);
    expect(tells(w.notices)).toEqual([]);                                  // the install raises nothing by itself
    // Twenty minutes on, the new version crashes: the first start after T has left the hour, so 8 are counted
    // without the install's start; with it, 9, and the alarm comes at this start.
    start(w.at, w.n, "c7", T + 3600, "7".padStart(16, "9"), "0.20.6", null);
    expect(tells(w.notices)).toEqual(["restart-needs"]);
    const cause = w.notices.find((x) => x[0] === "tell")![2];
    expect(cause).toContain("9 starts of every kind in an hour");
    expect(cause).toContain("in an hour, 0 not counted");
    expect(leftOut(bootsOf(w.at), startsOf(w.at))).toEqual([]);            // it counts from then on
    // Without the re-arm (the install's start left out for good) the crash would be the eighth: no alarm.
    const without = bootsOf(w.at).replace(" excused breach:every-hour-9", " excused");
    expect(allStarts(without, startsOf(w.at)).filter((s) => s.at > T).length).toBe(8);
  });
  test("3: 8 counted starts, then an install that would cross a limit, then nothing: no alarm, then or later", () => {
    const w = eight();
    expect(tells(w.notices)).toEqual([]);
    for (const t of [T + 2700, T + 3 * H, T + 30 * H]) { checkStarts(w.at("c6"), t, w.n); checkBoots(w.at("c6"), t, w.n); }
    expect(tells(w.notices)).toEqual([]);
    expect(leftOut(bootsOf(w.at), startsOf(w.at))).toEqual([{ at: T + 2400, v: "0.20.6" }]);
    // With no versions kept, the install's start is the ninth and alarms at once.
    expect(tells(eight(false).notices)).toEqual(["restart-needs"]);
    // A start that follows more than 24 hours later doesn't re-arm it.
    expect(leftOut(`${bootsOf(w.at)}${T + 2400 + 24 * H + 1} asked v=0.20.6\n`)).toEqual([{ at: T + 2400, v: "0.20.6" }]);
    expect(leftOut(`${bootsOf(w.at)}${T + 2400 + 24 * H} asked v=0.20.6\n`)).toEqual([]);
    // A start left out that wouldn't cross a limit stays left out whatever follows.
    expect(leftOut(`${T} asked v=0.20.5\n${T + 60} asked v=0.20.6 excused\n${T + 120} boot v=0.20.6\n`)).toEqual([{ at: T + 60, v: "0.20.6" }]);
    const docs = src("DOCS.md").replace(/\s+/g, " ");
    expect(docs).toContain("an install that is the start that would cross a limit raises no alarm unless another start follows within 24 hours; then the alarm comes at that next start.");
  });
  test("3: a session restart (not a container start) after the excused breach also re-arms it", () => {
    const w = eight();
    recordStart(w.at("c6"), T + 3600, "early-1", w.n);
    expect(tells(w.notices)).toContain("restart-needs");
  });
  // -- round 2, 1: a saved breach is told at the next start, as an earlier breach with its own time ---------
  const clockAt = (t: number) => Bun.spawnSync(["date", "-d", `@${t}`, "+%-I:%M %p"], { env: { ...process.env, TZ: process.env.CHECKIN_TZ ?? "America/New_York" } }).stdout.toString().trim();
  test("1: 8 starts, an install, then the next start 20 minutes, 50 minutes or 2 hours later: each alarms at that start", () => {
    for (const after of [20 * 60, 50 * 60, 2 * H]) {
      const w = eight();
      expect(tells(w.notices)).toEqual([]);
      // The breach is kept on the install's line: which count, which window, the count then.
      expect(bootsOf(w.at)).toContain(`${T + 2400} ${w.kind} v=0.20.6 excused breach:every-hour-9\n`);
      start(w.at, w.n, "c7", T + 2400 + after, "7".padStart(16, "9"), "0.20.6", null);
      expect([after, tells(w.notices)]).toEqual([after, ["restart-needs"]]);
      const cause = w.notices.find((x) => x[0] === "tell")![2];
      expect(cause).toContain(`earlier, at ${clockAt(T + 2400)}, 9 starts in an hour, including an install that wasn't counted`);
      // Told once: the next start, and the passes after, don't tell it again.
      start(w.at, w.n, "c8", T + 2400 + after + 600, "8".padStart(16, "9"), "0.20.6", null);
      checkStarts(w.at("c8"), T + 2400 + after + 900, w.n); checkBoots(w.at("c8"), T + 2400 + after + 900, w.n);
      expect([after, tells(w.notices).length]).toEqual([after, 1]);
    }
    // Two hours on, the windows no longer show it (the hour holds only the new start, the day 10): only the saved breach alarms.
    const w = eight();
    start(w.at, w.n, "c7", T + 2400 + 2 * H, "7".padStart(16, "9"), "0.20.6", null);
    const all = allStarts(bootsOf(w.at), startsOf(w.at));
    expect(all.filter((x) => x.at > T + 2400 + 2 * H - 3600).length).toBeLessThanOrEqual(8);
    expect(all.length).toBeLessThanOrEqual(12);
    // A restart of his session is a start too; a start more than 24 hours on tells nothing.
    const s = eight();
    recordStart(s.at("c6"), T + 2400 + 2 * H, "early-1", s.n);
    expect(s.notices.find((x) => x[0] === "tell")![2]).toContain("earlier, at ");
    const late = eight();
    start(late.at, late.n, "c7", T + 2400 + 24 * H + 60, "7".padStart(16, "9"), "0.20.6", null);
    expect(tells(late.notices)).toEqual([]);
    // The words, for a requested-restart breach over a day.
    expect(savedWords({ at: T, count: "asked", win: "day", n: 13 }, "America/New_York")).toBe(`earlier, at ${clockAt(T)}, 13 requested restarts in 24 hours, including an install that wasn't counted`);
    expect(src("DOCS.md").replace(/\s+/g, " ")).toContain("worded as an earlier breach with its own time");
  });
  // -- round 2, 2: only a real install's first start is left out ----------------------------------------
  test("2: only the start the install record marks as a fresh install's first is left out, and the mark is taken once", () => {
    // The install step marks this container's start; boot takes the mark.
    const a = startsWorld();
    start(a.at, a.n, "c0", T, "0".padStart(16, "3"), "0.20.5", 590);
    recordInstall(a.at("c1"), "0.20.6", T + 600);
    expect(readFileSync(a.at("c1").installStart, "utf8")).toBe("0.20.6\n");
    recordBoot(a.at("c1"), T + 600, a.n, "1".padStart(16, "3"), "0.20.6");
    expect(existsSync(a.at("c1").installStart)).toBe(false);
    expect(freshStarts(bootsOf(a.at))).toEqual([T + 600]);
    // A version change with no fresh install record counts: the record already names the version (written before).
    const b = startsWorld();
    start(b.at, b.n, "c0", T, "0".padStart(16, "3"), "0.20.5", 590);
    writeFileSync(b.p.install, JSON.stringify({ id: `0.20.6@${T - 60}`, version: "0.20.6", previous: "0.20.5", at: T - 60 }));
    start(b.at, b.n, "c1", T + 600, "1".padStart(16, "3"), "0.20.6", 590);
    expect(bootsOf(b.at)).toBe(`${T} update v=0.20.5\n${T + 600} asked v=0.20.6\n`);
    // A start with no install step at all counts too.
    const c = startsWorld();
    start(c.at, c.n, "c0", T, "0".padStart(16, "3"), "0.20.5", 590);
    recordBoot(c.at("c1"), T + 600, c.n, "1".padStart(16, "3"), "0.20.6");
    expect(freshStarts(bootsOf(c.at))).toEqual([]);
    // A mark for another version than the start runs counts, and is taken all the same.
    const d = startsWorld();
    start(d.at, d.n, "c0", T, "0".padStart(16, "3"), "0.20.5", 590);
    recordInstall(d.at("c1"), "0.20.6", T + 600);
    recordBoot(d.at("c1"), T + 600, d.n, "1".padStart(16, "3"), "0.20.7");
    expect(freshStarts(bootsOf(d.at))).toEqual([]);
    expect(existsSync(d.at("c1").installStart)).toBe(false);
    // The never-seen rule still holds: a fresh record for a version seen in the 48 hours before counts.
    const e = startsWorld();
    start(e.at, e.n, "c0", T, "0".padStart(16, "3"), "0.20.6", 590);
    start(e.at, e.n, "c1", T + 600, "1".padStart(16, "3"), "0.20.5", 590);
    start(e.at, e.n, "c2", T + 2 * H, "2".padStart(16, "3"), "0.20.6", 590);
    expect(freshStarts(bootsOf(e.at))).toEqual([T + 600]);
  });
  // -- round 2, 4: effective decisions, recomputed at every start -----------------------------------------
  test("4: a line's counted or left-out state is recomputed from the history, and the not-counted figure uses it", () => {
    const eightLines = Array.from({ length: 8 }, (_, i) => `${T - 3300 + i * 300} asked v=0.20.5`);
    // A saved breach followed by a start: counted again, so it is in the counts and not in "not counted".
    const re = world([...eightLines, `${T - 900} asked v=0.20.6 excused breach:every-hour-9`, `${T - 60} boot v=0.20.6`]);
    re.check(T);
    const cause = re.notices.find((x) => x[0] === "tell")![2];
    expect(cause).toContain("10 starts of every kind in an hour");
    expect(cause).toContain("in an hour, 0 not counted");
    expect(leftOut(readFileSync(re.p.boots, "utf8"))).toEqual([]);
    // The same line kept "excused" with no breach stays left out whatever follows: 9 counted, 1 not counted.
    const kept = world([...eightLines, `${T - 900} asked v=0.20.6 excused`, `${T - 60} boot v=0.20.6`]);
    kept.check(T);
    const c2 = kept.notices.find((x) => x[0] === "tell")![2];
    expect(c2).toContain("9 starts of every kind in an hour");
    expect(c2).toContain("in an hour, 1 not counted: install of 0.20.6");
    // A saved breach with no start after it yet is still left out (the stored decision stands until a start re-arms it).
    expect(leftOut(`${T - 900} asked v=0.20.6 excused breach:every-hour-9\n`)).toEqual([{ at: T - 900, v: "0.20.6" }]);
  });
  // -- round 2, 5: a history that can't be written still counts the start -----------------------------------
  test("5: when the start line can't be written, the start counts in memory, the checks run, and one line says so", () => {
    const w = startsWorld();
    mkdirSync(w.p.dir, { recursive: true, mode: 0o700 });
    mkdirSync(w.p.boots, { mode: 0o700 });                                // the boots file can't be written over
    writeFileSync(w.p.starts, Array.from({ length: 8 }, (_, i) => `${T - 3000 + i * 300} unseen\n`).join(""));
    const lines: string[] = [];
    const spy = spyOn(console, "log").mockImplementation((m: string) => { lines.push(String(m)); });
    try {
      recordInstall(w.at("c1"), "0.20.6", T);
      recordBoot(w.at("c1"), T, w.n, "1".padStart(16, "8"), "0.20.6");
    } finally { spy.mockRestore(); }
    expect(lines.filter((l) => l.includes("the start history can't be written")).length).toBe(1);
    expect(tells(w.notices)).toEqual(["restart-needs"]);
    expect(w.notices.find((x) => x[0] === "tell")![2]).toContain("9 starts of every kind in an hour (8 with no clean stop recorded, 1 at the update with no requested stop)");
  });
  // -- round 2, 7: a crash loop of the new version after an install ----------------------------------------
  test("7: a crash loop of the new version after an install alarms one start later on the requested and every-start counts, the container-start count unchanged", () => {
    const { at, n, notices } = startsWorld();
    start(at, n, "c0", T, "0".padStart(16, "b"), "0.20.5", 590);
    let probeNeeds = -1, probeBoots = -1, beforeNeeds = -1, beforeBoots = -1;
    for (let i = 1; i <= 14; i++) {
      const t = T + 600 + (i - 1) * 150;
      start(at, n, `c${i}`, t, `${i}`.padStart(16, "b"), "0.20.6", null);
      const b = bootsOf(at), s = startsOf(at), plain = b.replace(/ excused( breach:\S+)?$/gm, "");
      if (beforeNeeds < 0 && (tooManyAsked(parseAsked(plain, s), t) || tooManyAll(allStarts(plain, s), t))) beforeNeeds = i;
      if (beforeBoots < 0 && tooManyBoots(parseBoots(plain), t)) beforeBoots = i;
      if (probeNeeds < 0 && tells(notices).includes("restart-needs")) probeNeeds = i;
      if (probeBoots < 0 && tells(notices).includes("boots")) probeBoots = i;
    }
    expect(freshStarts(bootsOf(at))).toEqual([T + 600]);                   // the new version's first start
    expect(beforeNeeds).toBe(8);
    expect(probeNeeds).toBe(9);                                            // exactly one start later
    expect(beforeBoots).toBe(7);
    expect(probeBoots).toBe(7);                                            // the container-start count: the same start
    const docs = src("DOCS.md").replace(/\s+/g, " ");
    expect(docs).toContain("A crash loop of the new version after an install alarms one start later on the requested and every-start counts; the container-start count is unchanged");
  });
  // A sequence of container starts: [gap before it, version, how its run ends: "stop" (requested) or "crash"].
  type Step = [number, string, "stop" | "crash"];
  // The probe driven through the sequence, and at each start the pre-131 decision (no start left out: the
  // container-start, asked and every-start counts as main had them) and this one's, on the same files.
  function drive(steps: Step[]) {
    const { at, n, notices } = startsWorld();
    let t = T;
    const out: { probe: boolean; before: boolean; now: boolean; fresh: boolean }[] = [];
    steps.forEach(([gap, v, end], i) => {
      t += gap;
      const next = steps[i + 1]?.[0] ?? 600;
      start(at, n, `c${i}`, t, `${i}`.padStart(16, "7"), v, end === "stop" ? next - 10 : null);
      const b = bootsOf(at), s = startsOf(at), plain = b.replace(/ excused( breach:\S+)?$/gm, "");
      const decide = (x: string) => tooManyBoots(parseBoots(x), t + 5) || tooManyAsked(parseAsked(x, s), t + 5) || tooManyAll(allStarts(x, s), t + 5);
      out.push({ probe: tells(notices).some((k) => k === "boots" || k === "restart-needs"), before: decide(plain), now: decide(b) || savedBreaches(b, s, t + 5).length > 0, fresh: freshStarts(b).includes(t) });
    });
    return out;
  }
  const first = (xs: boolean[]) => xs.indexOf(true);
  test("a loop of the new version after an install alarms at the same start it would have before", () => {
    // Container crashes of the new version, every 150 seconds, after its install.
    const crash: Step[] = [[0, "0.20.5", "stop"], [600, "0.20.6", "crash"], ...Array.from({ length: 10 }, (): Step => [150, "0.20.6", "crash"])];
    const r = drive(crash);
    expect(r.filter((x) => x.fresh).length).toBe(1);
    expect(first(r.map((x) => x.probe))).toBe(first(r.map((x) => x.before)));
    expect(first(r.map((x) => x.probe))).toBeGreaterThan(1);
    // His session exiting early, again and again, in the new version's first container.
    const w = startsWorld();
    start(w.at, w.n, "c0", T, "0".padStart(16, "e"), "0.20.5", 600);
    start(w.at, w.n, "c1", T + 610, "1".padStart(16, "e"), "0.20.6", null);
    const p1 = w.at("c1");
    let exits = 0;
    for (let k = 1; k <= 6 && !tells(w.notices).includes("restarts"); k++) { recordStart(p1, T + 610 + k * 60, "early-1", w.n); exits = k; }
    expect(tells(w.notices)).toContain("restarts");
    expect(exits).toBe(4);                                                    // more than 3 in 30 minutes, as before
  });
  test("a version that can't be read counts, and so does the start after it (a start before it with no version)", () => {
    for (const bad of ["", "unknown", "ghcr.io/hyndesyte/cain:0.20.6", "0.20", "V0.20.6", "0.20.6 extra", "version 0.20.6"]) {
      const { at, n } = startsWorld();
      start(at, n, "c0", T, "0".padStart(16, "d"), "0.20.5", 600);
      start(at, n, "c1", T + 610, "1".padStart(16, "d"), bad, 600);
      start(at, n, "c2", T + 1220, "2".padStart(16, "d"), "0.20.6", 600);
      expect(bootsOf(at)).toBe(`${T} update v=0.20.5\n${T + 610} asked\n${T + 1220} asked v=0.20.6\n`);
      expect(freshStarts(bootsOf(at))).toEqual([]);
      expect(parseAsked(bootsOf(at))).toEqual([T + 610, T + 1220]);
    }
  });
  test("the history survives a probe restart and keeps 48 hours, so the version before is known", () => {
    const { at, n, dir } = startsWorld();
    start(at, n, "c0", T, "0".padStart(16, "1"), "0.20.5", 47 * H - 10);
    // A new probe (another process, fresh paths) reads what the last one kept.
    const again = paths({ PROBE_DIR: join(dir, "probe"), PROBE_RUN: join(dir, "c1") });
    recordInstall(again, "0.20.6", T + 47 * H);
    expect(recordBoot(again, T + 47 * H, n, "1".padStart(16, "1"), "0.20.6")).toBe("asked");
    expect(bootsOf(at)).toBe(`${T} update v=0.20.5\n${T + 47 * H} asked v=0.20.6 excused\n`);
    // A start more than 48 hours after the one before: that one is gone, so nothing is known before it, and it counts.
    const late = startsWorld();
    start(late.at, late.n, "c0", T, "0".padStart(16, "2"), "0.20.5", 49 * H - 10);
    start(late.at, late.n, "c1", T + 49 * H, "1".padStart(16, "2"), "0.20.6", 600);
    expect(bootsOf(late.at)).toBe(`${T + 49 * H} asked v=0.20.6\n`);
    // The boots file keeps 48 hours; the other files a day, as before.
    expect(BOOTS_KEEP_S).toBe(48 * 3600);
    expect(pruneStarts(`${T - 48 * H} a\n${T - 48 * H + 1} b\n${T - 24 * H} c\n`, T, BOOTS_KEEP_S)).toBe(`${T - 48 * H + 1} b\n${T - 24 * H} c\n`);
    expect(pruneStarts(`${T - 24 * H} c\n${T - 24 * H + 1} d\n`, T)).toBe(`${T - 24 * H + 1} d\n`);
  });
  // -- round 2, 3: no flip-back rule; an alternating loop alarms at most one start later ------------------
  test("3: A,B,A,B and A,B,C,A,B,C: one start later per start left out, or once it leaves the window at a limit's exact rate", () => {
    const seen: Record<string, number> = {};
    for (const vs of [["0.30.1", "0.30.2"], ["0.30.1", "0.30.2", "0.30.3"]]) for (const end of ["stop", "crash"] as const) for (const gap of [150, 400, 900, 5400]) {
      const steps: Step[] = Array.from({ length: 30 }, (_, i): Step => [i ? gap : 0, vs[i % vs.length], end]);
      const r = drive(steps);
      const a = first(r.map((x) => x.probe)), b = first(r.map((x) => x.before));
      const outs = r.map((x, i) => (x.fresh ? i : -1)).filter((i) => i >= 0);
      expect(b).toBeGreaterThan(0);
      expect(a).toBeGreaterThanOrEqual(b);
      // Left out: only a version's first start, and only one an hour (A,B,A,B: the first B alone; A,B,C: the first
      // C too when it comes more than an hour after B).
      expect(outs).toEqual(vs.length === 3 && gap >= 3600 ? [1, 2] : [1]);
      // Later by at most one start for each start left out; more only for a loop at exactly a limit's rate, and then
      // at the first start after the left-out start has left the hour.
      const leftHour = (a - outs[0]) * gap >= 3600 && (a - 1 - outs[0]) * gap < 3600;
      expect([vs.length, end, gap, a - b <= outs.length || leftHour]).toEqual([vs.length, end, gap, true]);
      seen[`${vs.join(",")} ${end} ${gap}`] = a - b;
    }
    // The cases the DOCS name: A,B,A,B one start later; a crash loop every 400 seconds (9 starts an hour, the limit
    // plus one) two, at the first start after the left-out one leaves the hour; A,B,C every 90 minutes two (two left out).
    expect(seen["0.30.1,0.30.2 stop 150"]).toBe(1);
    expect(seen["0.30.1,0.30.2 crash 900"]).toBe(1);
    expect(seen["0.30.1,0.30.2 crash 400"]).toBe(2);
    expect(seen["0.30.1,0.30.2,0.30.3 crash 5400"]).toBe(2);
    // The flip-back rule is gone.
    expect(src("rootfs/opt/cain/probe/core.ts")).not.toContain("flip");
    const docs = src("DOCS.md").replace(/\s+/g, " ");
    expect(docs).toContain("An alternating loop (A, B, A, B) leaves out one start, its first B, so it alarms at most one start later than with no versions kept");
  }, 30_000);
  // -- round 2, 6: exact normalisation -----------------------------------------------------------------
  test("6: after trimming and one leading v, only exactly digits.digits.digits is read; anything else counts", () => {
    expect(readVersion(" v0.20.6 ")).toBe("0.20.6");
    expect(readVersion("1.2.0")).toBe("1.2.0");
    for (const bad of ["v1.2", "1.2.3-rc1", "1.2.3+abc", "3f9a2c1d", "0123456789abcdef0123456789abcdef01234567", "vv1.2.3", "V1.2.3", "", "unknown", "1.2.3.4", "1.2.3 x"])
      expect([bad, readVersion(bad)]).toEqual([bad, ""]);
    // Through the probe: a suffixed version is unreadable, so its start counts and keeps no version.
    for (const bad of ["1.2.3-rc1", "1.2.3+abc", "v1.2", "3f9a2c1d"]) {
      const { at, n } = startsWorld();
      start(at, n, "c0", T, "0".padStart(16, "f"), "0.20.5", 290);
      start(at, n, "c1", T + 300, "1".padStart(16, "f"), bad, 290);
      expect([bad, bootsOf(at)]).toEqual([bad, `${T} update v=0.20.5\n${T + 300} asked\n`]);
    }
    // And 1.2.0 is read and, as a fresh install, left out.
    const ok = startsWorld();
    start(ok.at, ok.n, "c0", T, "0".padStart(16, "f"), "0.20.5", 290);
    start(ok.at, ok.n, "c1", T + 300, "1".padStart(16, "f"), "1.2.0", 290);
    expect(bootsOf(ok.at)).toBe(`${T} update v=0.20.5\n${T + 300} asked v=1.2.0 excused\n`);
  });

  // -- 2: a history that can't be read whole counts ------------------------------------------------------
  test("2: unknown history counts: missing, empty, damaged, cut off, old lines, pruned, the clock gone back", () => {
    const prev = `${T - 600} asked v=0.20.5\n`;
    const cases: [string, string | null, string][] = [
      ["missing", null, "no start is kept before it"],
      ["empty", "", "no start is kept before it"],
      ["damaged", `${T - 900} asked v=0.20.5\nnot a line\n`, "the start history has a line that can't be read"],
      ["damaged kind", `${T - 900} restarted v=0.20.5\n`, "the start history has a line that can't be read"],
      ["cut off", `${prev}${T - 300} ask`, "the start history ends in a cut-off line"],
      ["cut off in a version", `${T - 300} asked v=0.20.`, "the start history ends in a cut-off line"],
      ["old lines", `${T - 600} asked\n`, "a start in the 48 hours before it kept no version"],
      ["an old line among new", `${T - 3 * H} boot\n${prev}`, "a start in the 48 hours before it kept no version"],
      ["pruned after a long power-off", `${T - 49 * H} asked v=0.20.5\n`, "no start is kept in the 48 hours before it"],
      ["the clock gone back", `${T + 600} asked v=0.20.5\n`, "the start history has a start later than now (the clock went back)"],
      ["out of order", `${T - 300} asked v=0.20.5\n${T - 900} asked v=0.20.5\n`, "the start history is out of time order (the clock went back)"],
      ["at the line cap", Array.from({ length: 500 }, (_, i) => `${T - 40 * H + i * 60} asked v=0.20.5\n`).join(""), "the start history may have been cut short"],
    ];
    for (const [name, before, why] of cases) {
      expect([name, excuseFor(before, "0.20.6", T, true)]).toEqual([name, { excused: false, why }]);
      // Through the probe: the start is kept counted.
      const w = startsWorld();
      mkdirSync(w.p.dir, { recursive: true, mode: 0o700 });
      if (before !== null) writeFileSync(w.p.boots, before);
      recordInstall(w.at("c1"), "0.20.6", T);
      recordBoot(w.at("c1"), T, w.n, "1".padStart(16, "2"), "0.20.6");
      expect([name, freshStarts(bootsOf(w.at))]).toEqual([name, []]);
    }
    // The same history, intact, leaves it out.
    expect(excuseFor(prev, "0.20.6", T, true)).toEqual({ excused: true, why: "the first start of Cain 0.20.6, freshly installed, which started in none of the 48 hours before it" });
  });

  // -- 4: which counts leave it out ---------------------------------------------------------------------
  test("4: a left-out start is out of all four counts (requested and every start, in an hour and in 24 hours), and in the container-start count", () => {
    const boots = `${T - 600} asked v=0.20.5\n${T - 300} boot v=0.20.6 excused\n${T - 200} asked v=0.20.6 excused\n`;
    expect(parseAsked(boots)).toEqual([T - 600]);
    expect(allStarts(boots, "").map((x) => x.at)).toEqual([T - 600]);
    expect(parseBoots(boots)).toEqual([T - 300]);                        // the container-start count keeps it
    const docs = src("DOCS.md").replace(/\s+/g, " ");
    expect(docs).toContain("left out of all four of these counts: requested restarts in an hour, requested restarts in 24 hours, every start in an hour and every start in 24 hours");
    expect(docs).toContain("The container-start count (more than 3 in 30 minutes) still counts it");
  });

  // -- 5: the decision is on disk before anything else of the start -------------------------------------
  test("5: a start killed before its line is written leaves at most one start of that version left out", () => {
    const { at, n } = startsWorld();
    start(at, n, "c0", T, "0".padStart(16, "4"), "0.20.5", 590);
    // c1 runs 0.20.6 but is killed before its line: its install is kept, its start isn't.
    recordInstall(at("c1"), "0.20.6", T + 600);
    // Round 2: the install's mark was c1's alone (its container), so the next start of 0.20.6 is no install's
    // first start: it counts, and so does every one after.
    start(at, n, "c2", T + 700, "2".padStart(16, "4"), "0.20.6", 290);
    start(at, n, "c3", T + 1000, "3".padStart(16, "4"), "0.20.6", 290);
    expect(freshStarts(bootsOf(at))).toEqual([]);
    // In recordBoot the line (synced, file and folder) comes before taking the marks and before every check.
    const main = src("rootfs/opt/cain/probe/main.ts");
    const body = main.slice(main.indexOf("export function recordBoot("), main.indexOf("export function checkBoots("));
    const line = body.indexOf("addLine(p.boots,");
    expect(line).toBeGreaterThan(0);
    expect(body.slice(line, body.indexOf("\n", line))).toContain("BOOTS_KEEP_S, true)");
    for (const later of ["rm(p.installStart)", "rm(p.selfAsked)", "rm(p.stopAsked)", "checkBoots(p, now, notice, unwritten)"]) expect(body.indexOf(later)).toBeGreaterThan(line);
    expect(body.slice(0, line)).toContain("takeSelfMark(p, now, last, false)");
    expect(body.slice(0, line)).toContain("takeStopMark(p, now, last, false)");
    expect(main).toContain("if (syncDir) { const d = openSync(dirname(p), constants.O_RDONLY); try { fsyncSync(d); } finally { closeSync(d); } }");
  });

  // -- 6: the "not counted" figure, in each tripped window, naming the version ----------------------------
  test("6: the not-counted figure uses each tripped alarm's window and names the version left out", () => {
    const all = Array.from({ length: 7 }, (_, i) => ({ at: T - 3000 + i * 100, kind: "asked" as const }));
    const hour = restartMessage({ all, fresh: [{ at: T - 3300, v: "0.20.6" }, { at: T - 5 * H, v: "0.20.5" }], now: T, asked: "hour", every: null, install: null });
    expect(hour.cause.endsWith(", in an hour, 1 not counted: install of 0.20.6")).toBe(true);
    const both = restartMessage({ all, fresh: [{ at: T - 5 * H, v: "0.20.5" }, { at: T - 3300, v: "0.20.6" }], now: T, asked: "hour", every: "day", install: null });
    expect(both.cause.endsWith(", in an hour, 1 not counted: install of 0.20.6, in 24 hours, 2 not counted: installs of 0.20.5 and 0.20.6")).toBe(true);
    const none = restartMessage({ all, fresh: [{ at: T - 5 * H, v: "0.20.5" }], now: T, asked: "hour", every: null, install: null });
    expect(none.cause.endsWith(", in an hour, 0 not counted")).toBe(true);
    // Four left out and both windows tripped: it fits the message, whole.
    const long = restartMessage({ all: Array.from({ length: 14 }, (_, i) => ({ at: T - 80000 + i * 5000, kind: (i % 2 ? "asked" : "unseen") as "asked" | "unseen" })),
      fresh: [1, 2, 3, 4].map((i) => ({ at: T - i * 3 * H, v: `0.20.${10 + i}` })), now: T, asked: "day", every: "day", install: { id: "x", version: "0.20.14", previous: "0.20.13", at: T - 2 * H }, own: ["channel-down"] });
    const [, text] = msg(long.kind, long.cause);
    expect(text).toContain(`${long.cause}.`);
  });

  test("alarm timing: at every start the pre-131 decision on that start's counts, with no delay (table)", () => {
    // A small seeded table of sequences: requested restarts and crashes, some with installs, some with none.
    let seed = 20261201;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    const table: Step[][] = [];
    for (let k = 0; k < 40; k++) {
      let ver = 5;
      const installs = k % 4 !== 0;                                        // a quarter of them never change version
      table.push(Array.from({ length: 16 }, (_, i): Step => {
        if (installs && i > 0 && rnd() < 0.25) ver++;
        return [i === 0 ? 0 : 60 + Math.floor(rnd() * 900), `0.20.${ver}`, rnd() < 0.3 ? "crash" : "stop"];
      }));
    }
    let differs = 0;
    for (const steps of table) {
      const r = drive(steps);
      const changes = steps.filter((s, i) => i > 0 && s[1] !== steps[i - 1][1]).length;
      // At most one start left out per new version, and only a start whose version changed.
      expect(r.filter((x) => x.fresh).length).toBeLessThanOrEqual(changes);
      r.forEach((x, i) => { if (x.fresh) expect(steps[i][1]).not.toBe(steps[i - 1][1]); });
      // The probe alarms at the very start its counts cross a line, never later: no settle, no wait.
      expect(first(r.map((x) => x.probe))).toBe(first(r.map((x) => x.now)));
      // With no version change, every start counts, and the alarm comes at the same start as before 131.
      if (!changes) expect(first(r.map((x) => x.probe))).toBe(first(r.map((x) => x.before)));
      // With installs, the only difference from before is the starts left out: never an earlier alarm, and a
      // later one only when a left-out start is in the window that would have tripped.
      const a = first(r.map((x) => x.probe)), b = first(r.map((x) => x.before));
      if (b >= 0) expect(a === -1 || a >= b).toBe(true);
      if (a !== b) { differs++; expect(b).toBeGreaterThanOrEqual(0); expect(r.slice(0, b + 1).some((x) => x.fresh)).toBe(true); }
    }
    expect(differs).toBeGreaterThan(0);                                    // the table does reach the left-out case
  }, 60_000);                                                            // 40 sequences driven through the probe: past 5 s on CI

  // -- one standing message, as the probe decides it -----------------------------------------------------
  // A world whose boots and starts files are written whole, then checked as a pass would.
  function world(boots: string[], starts: string[] = []) {
    const w = startsWorld();
    mkdirSync(w.p.dir, { recursive: true, mode: 0o700 });
    const put = (b: string[], s: string[]) => { writeFileSync(w.p.boots, b.map((l) => `${l}\n`).join("")); writeFileSync(w.p.starts, s.map((l) => `${l}\n`).join("")); };
    put(boots, starts);
    return { ...w, put, check: (t: number) => { checkStarts(w.p, t, w.n); checkBoots(w.p, t, w.n); } };
  }
  const asked = (from: number, k: number, step = 100) => Array.from({ length: k }, (_, i) => `${from + i * step} asked v=0.20.6`);
  test("staggered trips across passes: the requested count first, every start later; one re-send each, never one per start", () => {
    const w = world(asked(T - 3000, 7));
    w.check(T);
    expect(tells(w.notices)).toEqual(["restart-needs"]);
    w.put(asked(T - 3000, 8), []); w.check(T + 60); w.check(T + 120);
    expect(tells(w.notices)).toEqual(["restart-needs"]);
    w.put(asked(T - 3000, 9), []); w.check(T + 180); w.check(T + 240);
    const told = w.notices.filter((x) => x[0] === "tell");
    expect(told.map((x) => x[1])).toEqual(["restart-needs", "restart-needs"]);
    expect(told[1][2]).toContain("over the limit of more than 6 requested restarts in an hour and more than 8 starts of every kind in an hour");
    expect(w.notices.filter((x) => x[0] === "clear" && x[1] === "restartloop")).toEqual([]);
  });
  test("a count that re-arms and trips again while the message is up sends one re-send", () => {
    const unseen = Array.from({ length: 6 }, (_, i) => `${T - 80000 + i * 1000} unseen`);
    const w = world(asked(T - 3000, 7), unseen);
    w.check(T);
    expect(tells(w.notices)).toEqual(["restart-needs"]);
    w.check(T + 700);
    expect(w.notices.filter((x) => x[0] === "clear").map((x) => x[1])).toEqual(["asked"]);
    w.put([...asked(T - 3000, 7), ...asked(T + 800, 6, 30)], unseen); w.check(T + 1100);
    expect(tells(w.notices)).toEqual(["restart-needs", "restart-needs"]);
    w.check(T + 1200);
    expect(tells(w.notices).length).toBe(2);
  });
  test("an escalation (a start that wasn't requested joins the message while it is up) sends one re-send", () => {
    const w = world(asked(T - 3000, 7));
    w.check(T);
    w.put(asked(T - 3000, 7), [`${T + 30} unseen`]); w.check(T + 60);
    w.check(T + 120);
    const told = w.notices.filter((x) => x[0] === "tell");
    expect(told.map((x) => x[1])).toEqual(["restart-needs", "restart-needs"]);
    expect(told[1][2]).toContain("(1 with no clean stop recorded, 7 requested)");
    expect(readFileSync(`${w.p.alarmed}-loop`, "utf8")).toBe("unrequested\n");
  });
  test("the message comes down only once neither count stands, in either order", () => {
    const a = world(asked(T - 3500, 7), Array.from({ length: 6 }, (_, i) => `${T - 20000 + i * 1000} unseen`));
    const ours = (w: { notices: string[][] }, k: string) => w.notices.filter((x) => x[0] === k && /^(restart-|asked$|all$|restartloop$)/.test(x[1])).map((x) => x[1]);
    a.check(T);
    expect(ours(a, "tell")).toEqual(["restart-needs"]);
    a.check(T + 700);
    expect(ours(a, "clear")).toEqual(["asked"]);
    a.check(T + 3 * H);
    expect(ours(a, "clear")).toEqual(["asked"]);
    a.check(T + 86400);
    expect(ours(a, "clear")).toEqual(["asked", "all", "restartloop"]);
    const b = world(asked(T - 3000, 7), [`${T - 3500} unseen`, `${T - 3400} unseen`]);
    b.check(T);
    expect(ours(b, "tell")).toEqual(["restart-needs"]);
    b.check(T + 300);
    expect(ours(b, "clear")).toEqual(["all"]);
    b.check(T + 700);
    expect(ours(b, "clear")).toEqual(["all", "asked", "restartloop"]);
    expect(ours(b, "tell")).toEqual(["restart-needs"]);
  });

  // -- 4. one visible message, through notice.sh itself -------------------------------------------------
  // The probe's checks wired to the real notice.sh, his bot a script that keeps each message it takes (and
  // refuses while a "fail" file is there).
  function wired(boots: string[], starts: string[] = []) {
    const w = world(boots, starts);
    mkdirSync(join(w.dir, "opt"));
    writeFileSync(join(w.dir, "opt", "alert.sh"), `#!/bin/bash\n[ -e "${w.dir}/fail" ] && exit 1\nprintf '%s\\n' "$1" >> "${w.dir}/sent"\n`, { mode: 0o755 });
    const env = { ...process.env, NOTICE_OPT: join(w.dir, "opt"), NOTICE_DATA: w.dir, NOTICE_OPTIONS: join(w.dir, "none.json"), CHECKIN_TZ: "America/New_York" };
    const sh = (...a: string[]) => Bun.spawnSync(["bash", NOTICE, ...a], { env }).exitCode;
    const sent = () => (read(join(w.dir, "sent")) ?? "").split("\n").filter(Boolean);
    const state = () => read(join(w.dir, "c1", "notice.d", "restartloop")) ?? "";
    const told = () => Number(/^told (\d+)$/m.exec(state())![1]);
    const clock = (t: number) => Bun.spawnSync(["date", "-d", `@${t}`, "+%-I:%M %p"], { env: { ...process.env, TZ: "America/New_York" } }).stdout.toString().trim();
    const check = (t: number) => { checkStarts(w.p, t, sh); checkBoots(w.p, t, sh); };
    return { ...w, sh, sent, state, told, clock, check };
  }
  const HEAD = "This needs you: Cain's App keeps restarting. ";
  test("4: after a staggered trip, the latest restart message carries the combined counts and names the one it replaces", () => {
    const w = wired(asked(T - 3000, 7));
    w.check(T);
    expect(w.sent().length).toBe(1);
    expect(w.sent()[0].startsWith(HEAD)).toBe(true);
    expect(w.sent()[0]).not.toContain("Replaces");
    const first = w.told();
    w.put(asked(T - 3000, 9), []); w.check(T + 180);
    expect(w.sent().length).toBe(2);
    const latest = w.sent()[1];
    expect(latest.startsWith(`${HEAD}9 starts of every kind in an hour (9 requested)`)).toBe(true);
    expect(latest).toContain("over the limit of more than 6 requested restarts in an hour and more than 8 starts of every kind in an hour");
    expect(latest).toContain(` Replaces the restart message from ${w.clock(first)}.`);
    // A third re-send names the second, the last one his bot took.
    w.put([...asked(T - 3000, 9)], [`${T + 200} unseen`]); w.check(T + 240);
    expect(w.sent().length).toBe(3);
    expect(w.sent()[2]).toContain(` Replaces the restart message from ${w.clock(w.told())}.`);
  });
  test("4: after an escalation, the latest restart message carries the combined counts and names the one it replaces", () => {
    const w = wired(asked(T - 3000, 7));
    w.check(T);
    const first = w.told();
    w.put(asked(T - 3000, 7), [`${T + 30} unseen`]); w.check(T + 60);
    expect(w.sent().length).toBe(2);
    expect(w.sent()[1].startsWith(`${HEAD}8 starts of every kind in an hour (1 with no clean stop recorded, 7 requested)`)).toBe(true);
    expect(w.sent()[1]).toContain(` Replaces the restart message from ${w.clock(first)}.`);
  });
  test("4: a re-send his bot doesn't take stays queued, the earlier one stands, and the re-send goes on retry", () => {
    const w = wired(asked(T - 3000, 7));
    w.check(T);
    const first = w.told();
    writeFileSync(join(w.dir, "fail"), "");
    w.put(asked(T - 3000, 9), []); w.check(T + 180);
    expect(w.sent().length).toBe(1);                                         // the earlier one is still the latest word
    expect(w.state()).toMatch(/^discord 0$/m);
    expect(w.state()).toContain(`replaces ${first}\n`);
    expect(w.sh("tick")).not.toBe(2);                                        // tried again: refused again
    expect(w.sent().length).toBe(1);
    rmSync(join(w.dir, "fail"));
    w.sh("tick");                                                            // the next tick takes it
    expect(w.sent().length).toBe(2);
    expect(w.sent()[1]).toContain("more than 8 starts of every kind in an hour");
    expect(w.sent()[1]).toContain(` Replaces the restart message from ${w.clock(first)}.`);
    expect(w.state()).toMatch(/^discord 1$/m);
    w.sh("tick");
    expect(w.sent().length).toBe(2);                                         // once
  });

  // -- 5. one heading for every breach ------------------------------------------------------------------
  test("5: a clean requested loop and a loop with one unrelated crash both get \"This needs you: Cain's App keeps restarting.\"", () => {
    const clean = restartMessage({ all: Array.from({ length: 7 }, (_, i) => ({ at: T - 3000 + i * 100, kind: "asked" as const })), fresh: [{ at: T - 3300, v: "0.20.6" }],
      now: T, asked: "hour", every: null, install: { id: "x", version: "0.20.6", previous: "0.20.5", at: T - 2 * H } });
    expect(clean.kind).toBe("restart-needs");
    expect(clean.unrequested).toBe(false);
    expect(clean.cause).toBe("7 starts of every kind in an hour (7 requested), the last 40 minutes ago, over the limit of more than 6 requested restarts in an hour, "
      + "since the update to Cain 0.20.6, installed 2 hours ago, in an hour, 1 not counted: install of 0.20.6");
    const crash = restartMessage({ all: [{ at: T - 5, kind: "plain" }, ...Array.from({ length: 8 }, (_, i) => ({ at: T - 3000 + i * 100, kind: "asked" as const }))],
      fresh: [], now: T, asked: "hour", every: "hour", install: null });
    expect(crash.kind).toBe("restart-needs");
    expect(crash.unrequested).toBe(true);
    expect(crash.cause).toBe("9 starts of every kind in an hour (1 crash or plain start, 8 requested), the last 0 minutes ago, "
      + "over the limit of more than 6 requested restarts in an hour and more than 8 starts of every kind in an hour, in an hour, 0 not counted");
    for (const m of [clean, crash]) {
      const [title, text] = msg(m.kind, m.cause);
      expect(title).toBe("Cain's App keeps restarting");
      expect(text.startsWith(HEAD)).toBe(true);
      expect(text).not.toContain("—");
      for (const fact of ["starts of every kind", "minutes ago", "over the limit of", "not counted"]) expect(text).toContain(fact);
    }
    // Through the probe: both loops raise that heading, and nothing else.
    for (const starts of [[], [`${T - 200} unseen`]]) {
      const w = world(asked(T - 3000, 7), starts);
      w.check(T);
      expect(w.notices.filter((x) => x[0] === "tell").map((x) => x[1])).toEqual(["restart-needs"]);
      expect(msg("restart-needs", w.notices.find((x) => x[0] === "tell")![2])[1].startsWith(HEAD)).toBe(true);
    }
    // No calmer variant is left.
    const nsh = src("rootfs/opt/cain/notice.sh");
    expect(nsh).not.toContain("restart-requested");
    expect(nsh).not.toContain("Restart loop:");
    expect(nsh).toContain("restart-needs) echo restartloop ;;");
    expect(nsh).toMatch(/GROUPS_ALL="[^"]* restartloop [^"]*"/);
    expect(msg("restart-needs", "x".repeat(500))[1]).toContain("x".repeat(500));
    expect(msg("restart-needs", "9 starts", "1764620000")[1]).toMatch(/\. Replaces the restart message from \d{1,2}:\d{2} [AP]M\. /);
  });

  // -- 6. the backup's start still counts -------------------------------------------------------------
  test("6: the backup's start still counts, so a busier install day can still raise one message", () => {
    const { notices, firstAt, boots } = day([[18 * H, "0.20.6"], [19 * H, "0.20.6"], [20 * H, "0.20.6"]]);
    const told = notices.filter((x) => x[0] === "tell");
    expect(told.length).toBe(1);
    expect(firstAt).toEqual({ "restart-needs": 15 });                       // the 16th start of the day, the third extra
    expect(told[0][2]).toBe("13 starts of every kind in 24 hours (13 requested), the last 0 minutes ago, "
      + "over the limit of more than 12 requested restarts in 24 hours and more than 12 starts of every kind in 24 hours, "
      + "since the update to Cain 0.20.6, installed 5 hours ago, in 24 hours, 3 not counted: installs of 0.20.4, 0.20.5 and 0.20.6");
    expect(boots).toContain(`${T + 14 * H} asked v=0.20.5\n`);
    // A fourth install that day is left out too: the cap is 4 in 24 hours, this one included.
    const four = day([[18 * H, "0.20.6"], [18 * H + 600, "0.20.7"], [19 * H, "0.20.7"]]);
    expect(four.boots).toContain(`${T + 18 * H + 600} asked v=0.20.7 excused\n`);
    expect(tells(four.notices)).toEqual([]);
  });
  test("a crash loop: one \"This needs you\" message, at the same start as the every-start alarm before", () => {
    const { at, n, notices } = startsWorld();
    recordInstall(at("c0"), "0.20.5", T - 3 * 86400);
    let tripped = -1, before = -1;
    for (let i = 0; i < 14; i++) {
      const p = at(`c${i}`);
      recordInstall(p, "0.20.6", T + i * 150);
      expect(recordBoot(p, T + i * 150, n, `${i}`.padStart(16, "c"), "0.20.6")).toBe(i === 0 ? "update" : i === 1 ? "update" : "boot");
      if (before < 0 && tooManyAll(allStarts(readFileSync(p.boots, "utf8"), ""), T + i * 150)) before = i;
      if (tripped < 0 && tells(notices).includes("restart-needs")) tripped = i;
    }
    expect(freshStarts(bootsOf(at))).toEqual([]);                         // no start before it kept a version
    expect(tripped).toBe(8);
    expect(before).toBe(8);
    expect(notices.filter((x) => x[0] === "tell" && x[1].startsWith("restart-")).length).toBe(1);
    expect(tells(notices)).toEqual(["boots", "update-boots", "restart-needs"]);
  });
});
