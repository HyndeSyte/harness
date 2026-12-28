// The sign-in alarm (probe/core.ts signedOut and transcriptSays, c1/signin-facts.ts state, notice.sh's needs-signin):
// told once when Claude refuses his sign-in or it is gone, never while he works, whatever his screen or his output says.
// The entries have the shape Claude Code 2.1.317 writes (seen in real transcripts); their text and ids are made up.
import { describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
setDefaultTimeout(30_000);
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { alarmFor, type Hourly, limitInTranscript, type Pass, pass, screenOf, shouldPing, signedOut, transcriptSays } from "../rootfs/opt/cain/probe/core";
import { type Faults, paths, restOf, runPass, signinLook, TAIL_MAX, transcriptTail, watchedTail, type PassDeps } from "../rootfs/opt/cain/probe/main";
import { signinState, type SigninState } from "../rootfs/opt/cain/c1/signin-facts";

const NOTICE = join(import.meta.dir, "../rootfs/opt/cain/notice.sh");
const T = Date.parse("2026-11-20T15:00:00Z") / 1000, MIN = 60;
let n = 0;
const entry = (at: number, o: object) => JSON.stringify({ parentUuid: `u${n}`, isSidechain: false, type: "assistant", uuid: `u${++n}`,
  timestamp: new Date(Math.round(at * 1000)).toISOString(), userType: "external", entrypoint: "cli", version: "2.1.317", ...o });
const text = (model: string, t: string) => ({ message: { model, role: "assistant", type: "message", content: [{ type: "text", text: t }] } });
const LOGIN = "Please run /login · API Error: 401 Invalid authentication credentials";
const refusal = (at: number, o: object = {}) => entry(at, { ...text("<synthetic>", LOGIN), isApiErrorMessage: true, error: "authentication_failed", apiErrorStatus: 401, ...o });
const failed = (at: number, error: string, t: string) => refusal(at, { ...text("<synthetic>", t), error, apiErrorStatus: undefined });
const reply = (at: number, t = "Done.") => entry(at, text("claude-opus-5-5", t));
const call = (at: number) => entry(at, { message: { model: "claude-opus-5-5", role: "assistant", content: [{ type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "tail log" } }] } });
const result = (at: number, out: string) => entry(at, { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: out }] } });
// Everything that looks like a refusal, as a tool prints it: the screen's lines and a raw transcript line.
const LOOKALIKE = `● ${LOGIN}\n  ⎿  Not logged in · Please run /login\n${refusal(T)}\n`;
const box = "─".repeat(20);
const IDLE = `● Done.\n${box}\n> \n${box}\n? for shortcuts\n`;
const NONE = { refused: 0, worked: 0 };

// His session, seen as the probe sees it. claude: what a turn does now (null: nothing takes one, as at a login menu).
function world(dir = mkdtempSync(join(tmpdir(), "signin-"))) {
  const p = paths({ PROBE_DIR: join(dir, "probe"), PROBE_RUN: join(dir, "run"), CHECKIN_DELIVERED: join(dir, "delivered"), PROBE_GATEWAY: join(dir, "gw"), PROBE_MODE_FILE: join(dir, "mode") });
  const w = {
    dir, p, said: [] as string[], pings: 0, tmux: true, code: 0, mode: "own", file: "ok" as SigninState, faults: {} as Faults,
    lines: [] as string[] | null, other: null as string[] | null, sid: "s1", capture: IDLE, prompt: "ready", claude: "works" as "works" | "refused" | null,
    send: null as null | ((...a: string[]) => number),                   // notice.sh itself (sender, below), in place of the code
    async pass(at: number, more: Partial<PassDeps> = {}) {
      writeFileSync(join(dir, "delivered"), `${at - 60}\n`); writeFileSync(join(dir, "gw"), `connected ${at - 20}\n`);
      const tail = w.lines?.join("\n") ?? "", newest = (w.other ?? w.lines)?.join("\n") ?? "", view = { capture: w.capture, prompt: w.prompt };
      const d: PassDeps = { p, now: at, tz: "America/New_York", mode: w.mode, plugin: () => true, tmux: () => w.tmux, screen: () => screenOf(w.capture, w.prompt),
        view: () => view, transcript: () => w.other ?? w.lines ? { sig: String(newest.length), tail: newest } : null,
        session: () => w.lines ? { id: w.sid, tail } : null, signin: () => w.file, faults: w.faults,
        ping: async () => { w.pings++; return true; }, notice: (...a) => { if (a[1] !== "fresh-lock") w.said.push(a.slice(0, 2).join(" ")); return w.send ? w.send(...a) : w.code; }, ...more };   // fresh-lock: a machine without flock
      const r = await runPass(d);
      if (existsSync(p.ask) && w.claude) {
        rmSync(p.ask);
        if (w.claude === "works") writeFileSync(p.answered, `${at + 5}\n`);
        w.lines?.push(w.claude === "works" ? reply(at + 4) : refusal(at + 4));
      }
      return r;
    },
    async run(from: number, to: number) { for (let t = from; t <= to; t += 5 * MIN) await w.pass(t); },
    session(at: number) { mkdirSync(p.run, { recursive: true, mode: 0o700 }); writeFileSync(p.session, JSON.stringify({ id: "a".repeat(16), at })); },
    hourly: () => JSON.parse(readFileSync(p.hourly, "utf8")) as Hourly,
  };
  w.session(T - 3600);
  p.c1Marks = [join(dir, "c1"), join(dir, "c1run")];
  return w;
}
const TOLD = "tell needs-signin", OVER = "clear login";

// His bot and Home Assistant as stand-ins; down: the bot takes nothing.
function sender(hook: boolean) {
  const d = mkdtempSync(join(tmpdir(), "signin-notice-"));
  mkdirSync(join(d, "opt")); mkdirSync(join(d, "bin"));
  writeFileSync(join(d, "opt", "alert.sh"), `#!/bin/bash\n[ ! -f "${d}/down" ] || exit 1\nprintf '%s\\n' "\${1//$'\\n'/ }" >> "${d}/bot"\n`, { mode: 0o755 });
  // Home Assistant: each post counted (ha) and its body kept (habody); hadown: it takes nothing.
  writeFileSync(join(d, "bin", "curl"), `#!/bin/bash\ncat > /dev/null\n[ ! -f "${d}/hadown" ] || exit 7\necho post >> "${d}/ha"\n`
    + `p=""; for a in "$@"; do [ "$p" != --data-binary ] || printf '%s\\n' "$a" >> "${d}/habody"; p="$a"; done\n`, { mode: 0o755 });
  if (!Bun.which("flock")) writeFileSync(join(d, "bin", "flock"), "#!/bin/bash\nexit 0\n", { mode: 0o755 });
  writeFileSync(join(d, "options.json"), JSON.stringify(hook ? { notice_hook: "h".repeat(40) } : {}));
  const env = { ...process.env, PATH: [join(d, "bin"), process.env.PATH ?? ""].join(process.platform === "win32" ? ";" : ":"), NOTICE_OPT: join(d, "opt"), NOTICE_DATA: d, NOTICE_DAY_S: "0",
    NOTICE_BOOT: String(Math.floor(Date.now() / 1000)) };   // the App just started, however long this machine has been up
  return { d, run: (...a: string[]) => Bun.spawnSync(["bash", NOTICE, ...a], { env }).exitCode,
    full: (...a: string[]) => { const r = Bun.spawnSync(["bash", NOTICE, ...a], { env }); return { rc: r.exitCode, err: r.stderr.toString() }; },
    lines: (f: string) => existsSync(join(d, f)) ? readFileSync(join(d, f), "utf8").trim().split("\n") : [] };
}
describe("never while he works", () => {
  test("a long healthy turn whose output is full of refusal text, on his screen and in a tool result", async () => {
    const w = world();
    await w.pass(T);
    w.claude = null; w.prompt = "other"; w.capture = `${LOOKALIKE}✻ Working… (600s · esc to interrupt)\n`;
    for (let t = T + 5 * MIN; t <= T + 60 * MIN; t += 5 * MIN) { w.lines!.push(call(t - 30), result(t - 20, LOOKALIKE)); await w.pass(t); }
    expect(w.said).toEqual([]);
    expect(w.pings).toBe(13);
  });
  test("the refusal text within a second of a reply, and in his own words", () => {
    for (const d of [-0.9, 0, 0.9]) expect(transcriptSays([reply(T), result(T + d, LOOKALIKE)].join("\n"), T + 60)).toEqual({ refused: 0, worked: T * 1000 });
    expect(transcriptSays(reply(T, LOOKALIKE), T + 60)).toEqual({ refused: 0, worked: T * 1000 });
  });
  test("an idle screen left with the refusal's own line on it", async () => {
    const w = world(); w.capture = `● ${LOGIN}\n${IDLE}`;
    await w.run(T, T + 60 * MIN);
    expect([w.said, w.pings]).toEqual([[], 13]);
  });
  test("a usage limit, a network error or a server error is not a sign-in fault, and hides none", () => {
    const limit = failed(T, "rate_limit", "You've hit your weekly limit · resets 3pm");
    for (const e of [limit, failed(T, "server_error", "API Error: Connection lost mid-response."), failed(T, "unknown", LOGIN), failed(T, "billing_error", "x")]) {
      expect(transcriptSays(e, T + 60)).toEqual(NONE);
      expect(transcriptSays([refusal(T - 60), e].join("\n"), T + 60)).toEqual({ refused: (T - 60) * 1000, worked: 0 });
    }
    expect(limitInTranscript(limit)).not.toBeNull();                       // it keeps its own alarm
  });
  test("a refusal that passes: asked again at once, answered, and nobody is told", async () => {
    const w = world();
    await w.pass(T);
    w.lines!.push(refusal(T + 4 * MIN)); w.pings = 0;
    const r = await w.pass(T + 5 * MIN);
    expect([r.ok, r.status, w.pings, w.hourly().asked]).toEqual([true, "pending", 1, T + 5 * MIN]);
    await w.run(T + 10 * MIN, T + 60 * MIN);
    expect([w.said, w.hourly().out]).toEqual([[], undefined]);
  });
  test("signed in again by a turn of his own while the ask waits: that reply counts", async () => {
    const w = world();
    await w.pass(T);
    w.claude = null; w.lines!.push(refusal(T + 4 * MIN));
    await w.pass(T + 5 * MIN);
    w.lines!.push(call(T + 6 * MIN)); w.prompt = "other"; w.capture = "✻ Working… (esc to interrupt)\n";
    await w.run(T + 10 * MIN, T + 30 * MIN);
    expect(w.said).toEqual([]);
  });
});

describe("told once when it is refused or gone, and once when it is over", () => {
  // from: the first pass that can see it. Told by 10 minutes on, with the refusal's own ask in between.
  async function toldOnce(w: ReturnType<typeof world>, from: number) {
    await w.run(from, from + 5 * MIN);
    expect(w.said).toEqual([]);
    await w.pass(from + 10 * MIN);
    expect(w.said).toEqual([TOLD]);
    await w.run(from + 15 * MIN, from + 3 * 60 * MIN);
    expect(w.said).toEqual([TOLD]);                                        // no repeat, and no other alarm for the same thing
  }
  test("mid-turn, in the same second as a reply, with refusal text in a tool result too", async () => {
    const w = world();
    await w.pass(T);
    w.claude = "refused"; w.capture = `${LOOKALIKE}${IDLE}`;
    w.lines!.push(call(T + 60.1), result(T + 60.4, LOOKALIKE), refusal(T + 60.4));
    await toldOnce(w, T + 5 * MIN);
  });
  test("idle: his own check is refused, and asked again at each pass until he is told", async () => {
    const w = world();
    await w.pass(T);
    w.claude = "refused";
    await w.pass(T + 5 * MIN); await w.pass(T + 10 * MIN);
    await w.pass(T + 15 * MIN);                                            // the check that is refused
    const at = T + 20 * MIN;
    await w.pass(at); expect(w.hourly().asked).toBe(at);
    await w.pass(at + 5 * MIN); expect(w.hourly().asked).toBe(at + 5 * MIN);
    expect(w.said).toEqual([]);
    await w.pass(at + 10 * MIN);
    expect(w.said).toEqual([TOLD]);
    // Signed in again: only what works ends it, a good file or a clean screen doesn't.
    w.claude = null;
    await w.run(at + 15 * MIN, at + 60 * MIN);
    expect(w.said).toEqual([TOLD]);
    w.claude = "works";
    await w.run(at + 65 * MIN, at + 180 * MIN);
    expect(w.said).toEqual([TOLD, OVER]);
  });
  test("the App or his session restarted, before and after it is told, his transcript missing or a new one", async () => {
    for (const lines of [null, [] as string[], [result(T + 12 * MIN, "x")]]) {
      const w = world();
      await w.pass(T);
      w.claude = null; w.lines!.push(refusal(T + 4 * MIN));
      await w.pass(T + 5 * MIN);
      const again = () => { const v = world(w.dir); v.claude = null; v.lines = lines; v.session(T + 6 * MIN); return v; };
      const b = again();
      await b.run(T + 10 * MIN, T + 20 * MIN);                            // 10 minutes from the new run's first pass
      expect(b.said).toEqual([TOLD]);
      const c = again();
      await c.run(T + 25 * MIN, T + 3 * 60 * MIN);
      expect(c.said).toEqual([]);
      c.claude = "works";                                                  // the check he answers is enough, with no transcript
      await c.run(T + 185 * MIN, T + 240 * MIN);
      expect(c.said).toEqual([OVER]);
    }
  });
  test("a restart inside the wait starts it again: the new run is asked before he is told", async () => {
    const w = world();
    await w.pass(T);
    w.claude = null; w.lines!.push(refusal(T + 4 * MIN));
    await w.pass(T + 5 * MIN); await w.pass(T + 10 * MIN);
    w.session(T + 11 * MIN); w.claude = "works";
    await w.run(T + 15 * MIN, T + 60 * MIN);
    expect(w.said).toEqual([]);
  });
  test("restarted before every pass, he is told all the same 30 minutes after it was first seen", async () => {
    const w = world();
    await w.pass(T);
    w.claude = null; w.lines!.push(refusal(T + 60));
    for (let m = 5; m <= 30; m += 5) { w.session(T + (m - 1) * MIN); await w.pass(T + m * MIN); }
    expect(w.said).toEqual([]);
    w.session(T + 34 * MIN); await w.pass(T + 35 * MIN);
    expect(w.said).toEqual([TOLD]);
  });
  test("told, then run the old way: no word that he is signed in again until it is shown", async () => {
    const w = world();
    await w.pass(T);
    w.claude = "refused"; w.lines!.push(refusal(T + 60));
    await w.run(T + 5 * MIN, T + 15 * MIN);
    w.mode = "old";
    await w.run(T + 20 * MIN, T + 60 * MIN);
    expect(w.said).toEqual([TOLD]);
    w.mode = "own"; w.claude = "works";
    await w.run(T + 65 * MIN, T + 90 * MIN);
    expect(w.said).toEqual([TOLD, OVER]);
  });
  test("the outside heartbeat goes on while he is only signed out, and stops for anything else", async () => {
    const w = world();
    await w.pass(T);
    w.claude = null; w.lines!.push(refusal(T + 60));
    await w.run(T + 5 * MIN, T + 90 * MIN);
    expect([w.said, w.pings]).toEqual([[TOLD], 19]);
    const f = { now: T, plugin: true, tmux: true, gateway: { state: "connected", ack: T }, delivered: null, slot: null } as any;
    const ping = (facts: any, h: Hourly, out?: "open" | "proven") => shouldPing(pass(facts, h, { out }));
    const late = { asked: T - 3600 };
    expect([ping(f, {}, "open"), ping(f, late, "proven"), ping(f, late), ping({ ...f, tmux: false }, {}, "proven")]).toEqual([true, true, false, false]);
  });
  test("no transcript, or one that can't be read, says nothing by itself", async () => {
    const w = world(); w.lines = null;
    await w.run(T, T + 60 * MIN);
    expect(w.said).toEqual([]);
    expect(transcriptSays(`${refusal(T).slice(40)}\nnot json\n{"type":"assistant"}\n`, T)).toEqual(NONE);
  });
  test("the file holds no sign-in and nothing works: told once it stays gone past the wait, over once he works and it is back", async () => {
    const w = world();
    await w.pass(T);
    w.file = "out"; w.claude = null;
    await w.run(T + 5 * MIN, T + 10 * MIN);
    expect(w.said).toEqual([]);
    await w.pass(T + 15 * MIN);
    expect(w.said).toEqual([TOLD]);
    w.file = "ok"; w.claude = "works";
    await w.run(T + 20 * MIN, T + 90 * MIN);
    expect(w.said).toEqual([TOLD, OVER]);
  });
  test("a file good again before he is told takes back what only it said; one that can't be read changes nothing", () => {
    const h: Hourly = {};
    const look = (at: number, f: SigninState) => signedOut(h, at, NONE, f, false, null);
    expect(look(T, "out")).toBe("open");
    expect(look(T + 5 * MIN, "unread")).toBe("open");
    expect(look(T + 6 * MIN, "ok")).toBeUndefined();
  });
  test("told only on notice.sh's exit 0, tried again at the next pass; a mark that couldn't be kept tells it again", async () => {
    const w = world();
    await w.pass(T);
    w.claude = "refused"; w.lines!.push(refusal(T + 60)); w.code = 1;
    await w.run(T + 5 * MIN, T + 20 * MIN);
    expect(w.said).toEqual([TOLD, TOLD]);
    w.code = 0; w.faults.write = (f) => { if (f === w.p.signinTold) throw new Error("the App ended here"); };
    await expect(w.pass(T + 25 * MIN)).rejects.toThrow();
    w.faults = {};
    await w.run(T + 30 * MIN, T + 90 * MIN);
    expect(w.said.length).toBe(4);                                         // notice.sh itself sends the same raise once (below)
  });
  test("an earlier alarm isn't cleared, nor a frozen session started fresh, while it is open", async () => {
    const w = world();
    await w.pass(T);
    writeFileSync(w.p.alarmed, `${T} probe\n`);
    w.claude = null; w.lines!.push(refusal(T + 60));
    await w.run(T + 5 * MIN, T + 90 * MIN);
    expect(w.said).toEqual([TOLD]);
    expect(existsSync(w.p.fresh)).toBe(false);
  });
  test("not judged in the old way or while the App stopped him", async () => {
    for (const mode of ["old", "none"]) {
      const w = world(); w.mode = mode; w.file = "out"; w.lines = [refusal(T)];
      await w.run(T, T + 60 * MIN);
      expect([mode, w.said, w.pings]).toEqual([mode, [], mode === "old" ? 13 : 0]);
    }
  });
});

describe("review round 1 of the sign-in alarm", () => {
  const tells = (w: { said: string[] }, what: string) => w.said.filter((x) => x === what).length;
  test("1. a sign-in pending is not a failed pass: a refusal at 0, passes at 0, 5 and 10 minutes, only the sign-in told at 10", async () => {
    const w = world(); w.lines = [refusal(T)]; w.claude = "refused";
    const rs = [await w.pass(T), await w.pass(T + 5 * MIN)];
    expect(rs.map((r) => [r.ok, r.status])).toEqual([[true, "pending"], [true, "pending"]]);
    expect(w.said).toEqual([]);
    expect((await w.pass(T + 10 * MIN)).status).toBe("signin");
    expect(w.said).toEqual([TOLD]);
    await w.run(T + 15 * MIN, T + 60 * MIN);
    expect([tells(w, "tell probe"), tells(w, TOLD)]).toEqual([0, 1]);
    // Never in the count of failed passes in a row, nor an all-clear's pass.
    const at = (status: Pass["status"], failed: string[] = []): Pass => ({ at: T, ok: failed.length === 0, failed, hourly: "none", status });
    expect([alarmFor([at("pending"), at("failed", ["tmux"])]), alarmFor([at("signin"), at("failed", ["tmux"])]), alarmFor([at("failed", ["tmux"]), at("failed", ["tmux"])])]).toEqual([null, null, "probe"]);
    expect(pass({ now: T, plugin: true, tmux: false, gateway: { state: "connected", ack: T }, delivered: null, slot: null } as any, {}, { out: "open" }).status).toBe("failed");
  });
  test("1. a refusal that clears at 5 minutes raises nothing at all", async () => {
    const w = world(); w.lines = [refusal(T)];
    await w.run(T, T + 60 * MIN);
    expect([w.said, w.hourly().out]).toEqual([[], undefined]);
  });
  test("2. an old refusal in his transcript, with a good file and no new refusal, raises nothing; nor one from before a new session's start", async () => {
    const w = world(); w.lines = [reply(T - 7300), refusal(T - 3700)]; w.claude = null;   // before his session's start
    await w.run(T, T + 60 * MIN);
    expect(tells(w, TOLD)).toBe(0);
    w.sid = "s2"; w.session(T + 62 * MIN); w.lines = [refusal(T + 61 * MIN)];
    await w.run(T + 65 * MIN, T + 120 * MIN);
    expect(tells(w, TOLD)).toBe(0);
  });
  test("2. another session's newer success doesn't hide a refusal in the watched one", async () => {
    const w = world(); w.claude = null;
    await w.pass(T);
    w.lines!.push(refusal(T + 60)); w.other = [reply(T + 120), reply(T + 9 * MIN)];
    await w.run(T + 5 * MIN, T + 30 * MIN);
    expect(w.said).toEqual([TOLD]);
  });
  test("2. the watched transcript is the one named by his session's id, never the newest", () => {
    const d = mkdtempSync(join(tmpdir(), "signin-sid-")), id = "0f2b6a3c-1d4e-4f5a-8b6c-7d8e9f0a1b2c";
    writeFileSync(join(d, `${id}.jsonl`), refusal(T) + "\n");
    writeFileSync(join(d, "b.jsonl"), reply(T + 1) + "\n");
    // Two files written one after the other can carry the same modified time, so each is given its own.
    utimesSync(join(d, `${id}.jsonl`), T, T);
    utimesSync(join(d, "b.jsonl"), T + 1, T + 1);
    const sid = join(d, "claude.sid");
    expect(watchedTail(d, sid)).toBeNull();                               // no id: nothing
    writeFileSync(sid, `${id}\n`);
    expect(transcriptSays(watchedTail(d, sid)!.tail, T + 9)).toEqual({ refused: T * 1000, worked: 0 });
    expect(transcriptSays(transcriptTail(d)!.tail, T + 9).worked).toBe((T + 1) * 1000);
    writeFileSync(sid, "../b\n");
    expect(watchedTail(d, sid)).toBeNull();
  });
  test("4. the sign-in keeps its own told and over: another alarm, in either way, neither repeats it nor loses it", async () => {
    const w = world();
    await w.pass(T);
    w.claude = "refused"; w.lines!.push(refusal(T + 60));
    await w.run(T + 5 * MIN, T + 15 * MIN);
    expect(w.said).toEqual([TOLD]);
    w.mode = "old"; w.tmux = false;                                        // the old way, and his parts fail
    await w.run(T + 20 * MIN, T + 30 * MIN);
    w.tmux = true;
    await w.run(T + 35 * MIN, T + 45 * MIN);
    w.mode = "own"; w.tmux = false;                                        // the new way, still refused, another failure
    await w.run(T + 50 * MIN, T + 60 * MIN);
    w.tmux = true; w.claude = "works";
    await w.run(T + 65 * MIN, T + 120 * MIN);
    expect(w.said).toEqual([TOLD, "tell probe", "clear probe", "tell probe", "clear probe", OVER]);
  });
});

describe("the rule: the newest proof counts, and a tie is a refusal", () => {
  const judge = (refused: number, worked: number) => signedOut({}, T, { refused, worked }, "unread", false, null) !== undefined;
  test("strictly newer, to the millisecond", () => {
    const t = T * 1000 - 5000;
    expect([judge(t, t - 1), judge(t, t), judge(t, t + 1), judge(0, 0)]).toEqual([true, true, false, false]);
  });
  test("a new refusal after a reply counts anew, and an old one seen again doesn't", () => {
    const h: Hourly = {};
    const see = (at: number, says: { refused?: number; worked?: number }) => signedOut(h, at, { ...NONE, ...says }, "unread", false, null) !== undefined;
    const old = { refused: (T - 50) * 1000 };
    expect([see(T, old), see(T + 5, { worked: (T + 1) * 1000 }), see(T + 10, old), see(T + 20, { refused: (T + 15) * 1000 })]).toEqual([true, false, false, true]);
  });
  test("whatever their order in the file: a refusal written before an older or same-moment reply still stands", () => {
    for (const d of [0, 0.4]) {
      const says = transcriptSays([refusal(T), reply(T - d)].join("\n"), T + 9);
      expect(says).toEqual({ refused: T * 1000, worked: (T - d) * 1000 });
      expect(signedOut({}, T + 9, says, "unread", false, null)).toBe("open");
    }
  });
  test("told on the file alone, with an older refusal long answered: the file good again doesn't end it", () => {
    const h: Hourly = { refused: (T - 900) * 1000, worked: (T - 800) * 1000 };
    signedOut(h, T, NONE, "out", false, null);
    expect(signedOut(h, T + 600, NONE, "out", false, null)).toBe("proven");
    expect(signedOut(h, T + 900, NONE, "ok", true, null)).toBe("proven");
  });
  test("told, with what showed it lost: only a success ends it", () => {
    const h: Hourly = {};
    expect(signedOut(h, T, NONE, "ok", true, null)).toBe("proven");
    expect(signedOut(h, T + 300, NONE, "ok", true, null)).toBe("proven");
    expect(signedOut(h, T + 600, { refused: 0, worked: (T + 500) * 1000 }, "ok", true, null)).toBeUndefined();
  });
  test("a time ahead of the clock proves nothing, and a clock put right hides nothing after it", () => {
    expect(transcriptSays([reply(T + 3600), refusal(T + 3600), refusal(T, { timestamp: "x" })].join("\n"), T)).toEqual(NONE);
    const h: Hourly = { worked: (T + 3600) * 1000 };
    signedOut(h, T, NONE, "unread", false, null);
    const g: Hourly = { gone: T + 3600 };                                  // the same for the file's own time, and a run's start
    expect(signedOut(g, T, NONE, "out", false, T + 3600)).toBe("open");
    expect(signedOut(g, T + 60, { refused: 0, worked: (T + 30) * 1000 }, "out", false, T + 3600)).toBeUndefined();
    expect(signedOut(h, T + 60, { refused: (T + 30) * 1000, worked: 0 }, "unread", false, null)).toBe("open");
  });
  test("only his main line counts: not a helper's, nor Claude Code's filler, nor an error under a model's name", () => {
    expect(transcriptSays(failed(T, "server_error", "x").replace("<synthetic>", "claude-opus-5-5"), T + 9)).toEqual(NONE);
    expect(transcriptSays([refusal(T), entry(T + 1, { ...text("claude-opus-5-5", "x"), isSidechain: true }), entry(T + 2, text("<synthetic>", "No response requested."))].join("\n"), T + 9)).toEqual({ refused: T * 1000, worked: 0 });
    // Claude Code held the login back itself for an organization's settings: no refusal, and /login doesn't fix it.
    expect(transcriptSays(refusal(T, { error: "invalid_request", apiError: "stored_login_refused" }), T + 9)).toEqual(NONE);
  });
});

describe("the transcript's tail reaches back to what settles it", () => {
  const read = (lines: string[]) => { const d = mkdtempSync(join(tmpdir(), "signin-tx-")); writeFileSync(join(d, "a.jsonl"), lines.join("\n") + "\n"); return transcriptTail(d)!.tail; };
  test("a reply behind a large tool result, or behind that and another error, is seen", () => {
    const big = result(T + 2, "y".repeat(300_000));
    for (const after of [[big], [big, failed(T + 3, "server_error", "x")]]) {
      expect(transcriptSays(read([refusal(T), reply(T + 1), ...after]), T + 9).worked).toBe((T + 1) * 1000);
    }
  });
  test("bounded, and no further than needed", () => {
    expect(read([reply(T), ...Array.from({ length: 6 }, () => result(T + 1, "y".repeat(1_000_000)))]).length).toBeLessThanOrEqual(TAIL_MAX);
    expect(read([result(T, "y".repeat(300_000)), reply(T + 1)]).length).toBeLessThan(64 * 1024);
  });
});

describe("his sign-in file, as the probe asks for it", () => {
  const now = T * 1000, day = 86400_000;
  const st = (o: unknown) => signinState("/x", now, () => ({ ok: true, raw: Buffer.from(typeof o === "string" ? o : JSON.stringify({ claudeAiOauth: o })) }));
  test("gone only when it surely holds none that can work", () => {
    const both = { accessToken: "a", refreshToken: "r" };
    expect(st({ ...both, expiresAt: now + 1, refreshTokenExpiresAt: now + day })).toBe("ok");
    expect(st({ ...both, expiresAt: now + day, refreshTokenExpiresAt: now - 1 })).toBe("ok");
    expect(st({ ...both, expiresAt: now - 1 })).toBe("ok");                            // no limit given: it renews itself
    for (const o of [{ ...both, expiresAt: now - 1, refreshTokenExpiresAt: now }, { accessToken: "", refreshToken: "", refreshTokenExpiresAt: now + day }, undefined]) expect(st(o)).toBe("out");
    expect(st('{"claudeAi')).toBe("unread");
    for (const why of ["missing", "denied", "link", "unreadable"] as const) expect([why, signinState("/x", now, () => ({ ok: false, why }))]).toEqual([why, why === "missing" ? "out" : "unread"]);
  });
  test("its word, and anything else is unread", () => {
    expect(["ok", "out", "unread", "", "out\nok", "error"].map(signinLook)).toEqual(["ok", "out", "unread", "unread", "unread", "unread"]);
  });
});

describe("notice.sh sends it once and its end once", () => {
  test("told again with the same words it sends nothing, a day later too", () => {
    const s = sender(true);
    for (let i = 0; i < 3; i++) expect(s.run("tell", "needs-signin", "")).toBe(0);
    expect([s.lines("bot").length, s.lines("ha").length]).toEqual([1, 1]);
    expect(s.lines("bot")[0]).toContain("Only you can sign him in.");
    expect(s.run("clear", "login")).toBe(0); s.run("clear", "login");
    expect(s.lines("bot").slice(1)).toEqual(["Cain's Claude sign-in works again."]);
  });
  test("4. its own group: a liveness alarm and its end leave it standing, and its end comes once", () => {
    const s = sender(false);
    expect(s.run("tell", "needs-signin", "")).toBe(0);
    expect(s.run("tell", "probe", "his tmux isn't running")).toBe(0);
    expect(s.run("clear", "probe")).toBe(0);
    expect(s.run("tell", "needs-signin", "")).toBe(0);                     // still raised: nothing sent again
    expect(s.run("clear", "login")).toBe(0); s.run("clear", "login");
    const bot = s.lines("bot");
    expect(bot.length).toBe(4);
    expect([bot[0], bot[3]].map((l) => l.includes("sign"))).toEqual([true, true]);
    expect(bot[3]).toBe("Cain's Claude sign-in works again.");
  });
  test("its end isn't lost while his bot is down: it stays raised, and is said once the bot is back", () => {
    const s = sender(false);
    expect(s.run("tell", "needs-signin", "")).toBe(0);
    writeFileSync(join(s.d, "down"), "");
    expect(s.run("clear", "login")).toBe(5);
    rmSync(join(s.d, "down"));
    expect(s.run("clear", "login")).toBe(0);
    expect(s.lines("bot").length).toBe(2);
  });
});

describe("beside a freeze being healed, and the warning before it ends", () => {
  // Frozen at T, and its quiet fresh start under way.
  const frozen = (w: ReturnType<typeof world>, o: object = {}) => {
    mkdirSync(w.p.dir, { recursive: true, mode: 0o700 });
    writeFileSync(w.p.mode, "own\n");
    writeFileSync(w.p.stuck, JSON.stringify({ raised: "frozen", at: T, told: false, life: T, fresh: T, freshRun: "a".repeat(16), freshPass: "b".repeat(16), taken: T + 5, ended: T + 10, restarted: T + 20, freshAt: T + 20, ...o }));
  };
  const stuck = (w: ReturnType<typeof world>) => JSON.parse(readFileSync(w.p.stuck, "utf8"));
  test("a quick look sends no heartbeat, tells nothing of the sign-in, and its wait goes on", async () => {
    const w = world(); w.claude = null; w.file = "out";
    await w.pass(T);
    const before = w.hourly(), kept = () => [w.pings, readFileSync(w.p.passes, "utf8"), readFileSync(w.p.alive, "utf8")], full = kept();
    for (let i = 1; i < 10; i++) await w.pass(T + i * 30, { quick: true });
    expect(w.said).toEqual([]);
    expect(kept()).toEqual(full);                                          // the App's own watch and heartbeat count whole passes only
    expect(w.hourly()).toMatchObject({ gone: before.gone, out: before.out, first: before.first });
    await w.pass(T + 5 * MIN); await w.pass(T + 10 * MIN);
    expect(w.said).toEqual([TOLD]);
  });
  test("told that he is signed out, he isn't told of a freeze too, and the looks fall back to 5 minutes; told of it if it lasts", async () => {
    const w = world(); w.claude = null;
    await w.pass(T);
    writeFileSync(w.p.signinTold, `${T}\n`);
    w.lines = [refusal(T + 1)];
    frozen(w);
    const looks = async () => { let n = 0; await restOf(w.p, async () => { n++; }, async () => {}); return n; };
    expect(await looks()).toBe(0);
    await w.run(T + 5 * MIN, T + 60 * MIN);
    expect([w.said, stuck(w).told, stuck(w).life]).toEqual([[], false, T + 60 * MIN]);
    w.lines.push(reply(T + 61 * MIN));                                     // signed in again, still frozen
    await w.pass(T + 65 * MIN);
    expect([w.said, await looks()]).toEqual([[OVER], 9]);
    await w.run(T + 70 * MIN, T + 85 * MIN);
    expect(w.said).toEqual([OVER]);
    await w.pass(T + 95 * MIN);
    expect(w.said).toEqual([OVER, "tell frozen-unhealed"]);
  });
  test("the fresh session is refused: only the sign-in is told, though the freeze's 30 minutes pass while that is being settled", async () => {
    const w = world(); w.claude = null;
    await w.pass(T);
    w.lines!.push(refusal(T + 60));
    frozen(w, { life: T - 20 * MIN });
    await w.run(T + 5 * MIN, T + 40 * MIN);
    expect([w.said, stuck(w).told]).toEqual([[TOLD], false]);
  });
  test("a pass warns once before it ends, kept across an App restart; signed out, that alarm alone; signed in anew, its own line alone", async () => {
    const w = world(), day = 86400, signinEnds = () => T + 5 * day;
    await w.run(T, T + 30 * MIN); expect(w.said).toEqual([]);
    for (const t of [T + day, T + 2 * day]) await w.pass(t, { signinEnds });
    expect(w.said).toEqual(["tell signin-ends"]);
    const x = world(w.dir); x.file = "out"; x.claude = "refused";
    const t = T + 5 * day;
    for (let i = 0; i <= 6; i++) await x.pass(t + i * 5 * MIN, { signinEnds });
    expect(x.said).toEqual([TOLD, "clear signinend"]);                     // the second without a word (notice.sh)
    x.file = "ok"; x.claude = "works"; x.lines = [reply(t + 40 * MIN)]; x.said = [];
    for (let i = 9; i <= 12; i++) await x.pass(t + i * 5 * MIN, { signinEnds: () => t + 30 * day });
    expect(x.said).toEqual([OVER]);
  });
});

describe("review round 2 of the sign-in alarm", () => {
  const WORKS = "Cain's Claude sign-in works again.";
  test("1. a lone refusal written after his session started and before the first pass that sees it is told", async () => {
    const w = world(); w.lines = [refusal(T - 60)]; w.claude = null;
    await w.run(T, T + 5 * MIN);
    expect(w.said).toEqual([]);
    await w.pass(T + 10 * MIN);
    expect(w.said).toEqual([TOLD]);
    expect([w.hourly().sid, w.hourly().base]).toEqual(["s1", T - 3600]);   // the id and its run's start, kept together
  });
  test("1. a refusal from before his session started is not; nor is anything when its start is ahead of the clock", async () => {
    const w = world(); w.lines = [refusal(T - 3601)]; w.claude = null;
    await w.run(T, T + 60 * MIN);
    expect(w.said.filter((x) => x === TOLD)).toEqual([]);                 // (frozen, nothing answering, is the stop signal's)
    const v = world(); v.session(T + 3600); v.lines = [refusal(T - 60)]; v.claude = null;
    await v.pass(T);
    expect([v.said, v.hourly().base, v.hourly().refused]).toEqual([[], T, 0]);
  });
  test("2. upgraded with 0.35.3's sign-in alarm standing, then an API or liveness failure: one alarm of each, one all-clear", async () => {
    for (const fail of ["api", "tmux"]) {
      const s = sender(false), w = world();
      await w.pass(T);
      // What 0.35.3 left: its sign-in alarm, delivered, in the probe group, and alarmed naming it.
      mkdirSync(join(s.d, "c1", "notice.d"), { recursive: true });
      writeFileSync(join(s.d, "c1", "notice.d", "probe"), "kind needs-signin\ncause \nsent 0\nfp \ndiscord 1\nclear 0\nshown 0\ntold 1\nref \n");
      writeFileSync(w.p.alarmed, `${T} needs-signin\n`);
      w.send = s.run; w.claude = null;
      if (fail === "api") { w.prompt = "other"; w.capture = "API Error: 529 overloaded_error · Retrying in 5s\n✻ Working… (esc to interrupt)\n"; }
      else w.tmux = false;
      await w.run(T + 5 * MIN, T + 15 * MIN);
      w.prompt = "ready"; w.capture = IDLE; w.tmux = true; w.claude = "works";
      await w.run(T + 20 * MIN, T + 90 * MIN);
      const bot = s.lines("bot");
      expect([fail, bot.filter((l) => l.includes("Cain needs sign-in")).length, bot.filter((l) => l === WORKS).length]).toEqual([fail, 0, 1]);
      expect([fail, bot.filter((l) => l.includes(fail === "api" ? "API isn't answering" : "liveness checks failed")).length, bot.filter((l) => l === "Cain's liveness checks pass again.").length]).toEqual([fail, 1, 1]);
      expect([existsSync(w.p.signinTold), existsSync(w.p.alarmed), existsSync(join(s.d, "c1", "notice.d", "login"))]).toEqual([false, false, false]);
    }
  });
  test("3. his file holds no sign-in while his replies keep succeeding: nothing is told", async () => {
    const w = world();
    await w.pass(T);
    w.file = "out";                                                        // he works on the sign-in he holds in memory
    await w.run(T + 5 * MIN, T + 3 * 60 * MIN);
    expect(w.said).toEqual([]);
  });
  test("3. told on the file alone, then he works again with it still gone: over once, and not told again while he works", async () => {
    const w = world();
    await w.pass(T);
    w.file = "out"; w.claude = null;
    await w.run(T + 5 * MIN, T + 15 * MIN);
    expect(w.said).toEqual([TOLD]);
    w.claude = "works";
    await w.run(T + 20 * MIN, T + 2 * 60 * MIN);
    w.file = "ok";
    await w.run(T + 125 * MIN, T + 3 * 60 * MIN);
    expect(w.said).toEqual([TOLD, OVER]);
  });
  test("4. the told mark stays until the clear is saved: a save that fails, a restart and the retry", async () => {
    const s = sender(false), w = world(); w.send = s.run;
    await w.pass(T);
    w.claude = "refused"; w.lines!.push(refusal(T + 60));
    await w.run(T + 5 * MIN, T + 15 * MIN);
    expect([w.said, existsSync(w.p.signinTold)]).toEqual([[TOLD], true]);
    const nd = join(s.d, "c1", "notice.d");
    mkdirSync(join(nd, ".login.tmp"));                                     // its state can't be saved
    w.claude = "works";
    await w.run(T + 20 * MIN, T + 40 * MIN);
    expect(w.said).toContain(OVER);
    expect(s.run("clear", "login")).toBe(6);
    expect([existsSync(w.p.signinTold), readFileSync(join(nd, "login"), "utf8").includes("clear 0")]).toEqual([true, true]);
    rmSync(join(nd, ".login.tmp"), { recursive: true });
    const v = world(w.dir); v.send = s.run;                                // the App restarted
    await v.run(T + 45 * MIN, T + 50 * MIN);
    expect([v.said, existsSync(w.p.signinTold), existsSync(join(nd, "login"))]).toEqual([[OVER], false, false]);
    expect(s.lines("bot")).toContain(WORKS);
  });
  test("5. the App stopped past the cap: nothing told meanwhile, and the waits start anew once it is back", async () => {
    for (const how of ["no passes", "its stopped mode"]) {
      const w = world();
      await w.pass(T);
      w.claude = null; w.lines!.push(refusal(T + 60));
      await w.pass(T + 5 * MIN);
      if (how === "its stopped mode") { w.mode = "none"; await w.run(T + 10 * MIN, T + 45 * MIN); w.mode = "own"; }
      w.session(T + 49 * MIN);
      await w.run(T + 50 * MIN, T + 55 * MIN);
      expect([how, w.said]).toEqual([how, []]);
      await w.pass(T + 60 * MIN);
      expect([how, w.said]).toEqual([how, [TOLD]]);
    }
  });
  test("5. told before the stop: the mark stays through it, and its end comes once he works", async () => {
    for (const how of ["no passes", "its stopped mode"]) {
      const w = world();
      await w.pass(T);
      w.claude = "refused"; w.lines!.push(refusal(T + 60));
      await w.run(T + 5 * MIN, T + 15 * MIN);
      if (how === "its stopped mode") { w.mode = "none"; await w.run(T + 20 * MIN, T + 55 * MIN); w.mode = "own"; }
      expect([how, w.said, existsSync(w.p.signinTold)]).toEqual([how, [TOLD], true]);
      w.session(T + 59 * MIN); w.claude = "works";
      await w.run(T + 60 * MIN, T + 120 * MIN);
      expect([how, w.said]).toEqual([how, [TOLD, OVER]]);
    }
  });
  test("6. his file newly seen gone while an ask waits for its answer: asked again at once", async () => {
    const w = world(); w.claude = null;
    await w.pass(T);
    expect(w.hourly().asked).toBe(T);
    w.file = "out";
    await w.pass(T + 5 * MIN);
    expect(w.hourly().asked).toBe(T + 5 * MIN);
  });
});

describe("the sign-in follow-ups (0.35.8)", () => {
  const WORKS = "Cain's Claude sign-in works again.";
  const EASED = "Cain's sign-in works again; his bot may not have said so.";
  // The run script's hold and breach stop end his session with the mode file still saying own: c1/check.sh's marks say so.
  // His run ended with it, as the run script's no_session records it (session-gone).
  const mark = (dir: string, where: "c1" | "c1run", f: "check-held" | "check-failed", on: boolean) => {
    mkdirSync(join(dir, where), { recursive: true });
    if (on) writeFileSync(join(dir, where, f), "0.35.8 the check couldn't finish\n"); else rmSync(join(dir, where, f), { force: true });
    const run = join(dir, "run", "session.json");
    if (on) writeFileSync(run, JSON.stringify({ ...JSON.parse(readFileSync(run, "utf8")), ended: T }));
  };
  test("1. stopped in the new way past the cap: nothing told, the waits start anew on resume, and a told mark stays", async () => {
    for (const [where, f] of [["c1", "check-held"], ["c1run", "check-held"], ["c1", "check-failed"]] as const) {
      const w = world();
      await w.pass(T);
      w.claude = null; w.lines!.push(refusal(T + 60));
      await w.pass(T + 5 * MIN);
      mark(w.dir, where, f, true);                                         // held across the cap, mode still own
      await w.run(T + 10 * MIN, T + 45 * MIN);
      expect([where, f, w.said, w.hourly().out, w.hourly().first]).toEqual([where, f, [], undefined, undefined]);
      mark(w.dir, where, f, false);
      w.session(T + 49 * MIN);
      await w.run(T + 50 * MIN, T + 55 * MIN);                             // a fresh wait: not told yet
      expect([where, f, w.said]).toEqual([where, f, []]);
      await w.pass(T + 60 * MIN);
      expect([where, f, w.said]).toEqual([where, f, [TOLD]]);
    }
    const w = world();                                                     // told before the stop
    await w.pass(T);
    w.claude = "refused"; w.lines!.push(refusal(T + 60));
    await w.run(T + 5 * MIN, T + 15 * MIN);
    mark(w.dir, "c1", "check-held", true);
    w.claude = "works"; w.lines!.push(reply(T + 16 * MIN));               // nothing judged while stopped, not even this
    await w.run(T + 20 * MIN, T + 55 * MIN);
    expect([w.said, existsSync(w.p.signinTold)]).toEqual([[TOLD], true]);
    mark(w.dir, "c1", "check-held", false);
    w.session(T + 59 * MIN);
    await w.run(T + 60 * MIN, T + 70 * MIN);
    expect(w.said).toEqual([TOLD, OVER]);
  });
  test("0.35.11. while the App itself holds his session, nothing is said of his sign-in ending soon; it is once he is back", async () => {
    const w = world(), signinEnds = () => T + 5 * 86400;
    mark(w.dir, "c1", "check-held", true);
    for (let i = 0; i < 3; i++) await w.pass(T + i * 5 * MIN, { signinEnds });
    expect(w.said).toEqual([]);
    mark(w.dir, "c1", "check-held", false);
    w.session(T + 14 * MIN);
    await w.pass(T + 15 * MIN, { signinEnds });
    expect(w.said).toEqual(["tell signin-ends"]);
  });
  test("round 1, 1. a mark left behind while his session runs again silences nothing: told, and cleared once he works", async () => {
    for (const [where, f] of [["c1", "check-held"], ["c1run", "check-failed"]] as const) {
      const w = world();
      mkdirSync(join(w.dir, where), { recursive: true });
      writeFileSync(join(w.dir, where, f), "0.35.8 left from an earlier stop\n");   // his run on file is live: not ended, not asked
      await w.pass(T);
      w.claude = "refused"; w.lines!.push(refusal(T + 60));
      await w.run(T + 5 * MIN, T + 15 * MIN);
      expect([where, f, w.said]).toEqual([where, f, [TOLD]]);
      w.claude = "works"; w.lines!.push(reply(T + 16 * MIN));
      await w.run(T + 20 * MIN, T + 25 * MIN);
      expect([where, f, w.said, existsSync(w.p.signinTold)]).toEqual([where, f, [TOLD, OVER], false]);
    }
  });
  test("round 1, 1. a mark with the run the App asked to end holds judging, and a live run beside it doesn't", async () => {
    const w = world();
    mkdirSync(join(w.dir, "c1"), { recursive: true }); writeFileSync(join(w.dir, "c1", "check-held"), "0.35.8 held\n");
    writeFileSync(w.p.asked, `${"a".repeat(16)}\n`);                     // the run script's session-asked for this very run
    await w.pass(T);
    w.claude = null; w.lines!.push(refusal(T + 60));
    await w.run(T + 5 * MIN, T + 45 * MIN);
    expect([w.said, w.hourly().out]).toEqual([[], undefined]);
    rmSync(w.p.asked);                                                     // the asked mark is for another run now: his is live
    writeFileSync(w.p.asked, `${"b".repeat(16)}\n`);
    w.lines!.push(refusal(T + 46 * MIN));
    await w.run(T + 50 * MIN, T + 60 * MIN);
    expect(w.said).toEqual([TOLD]);
  });
  test("2. the all-clear is said to his bot exactly once through a save that fails after it was said, and a restart", async () => {
    const s = sender(false), w = world(); w.send = s.run;
    const nd = join(s.d, "c1", "notice.d");
    // His bot takes the all-clear, and the save right after it fails: the stand-in blocks the state's temp file.
    writeFileSync(join(s.d, "opt", "alert.sh"), `#!/bin/bash\n[ ! -f "${s.d}/down" ] || exit 1\nprintf '%s\\n' "\${1//$'\\n'/ }" >> "${s.d}/bot"\n`
      + `case "$1" in *"works again"*) [ ! -f "${s.d}/block" ] || mkdir -p "${nd}/.login.tmp" ;; esac\n`, { mode: 0o755 });
    await w.pass(T);
    w.claude = "refused"; w.lines!.push(refusal(T + 60));
    await w.run(T + 5 * MIN, T + 15 * MIN);
    expect([w.said, s.lines("bot").filter((l) => l.includes("sign-in")).length > 0]).toEqual([[TOLD], true]);
    writeFileSync(join(s.d, "block"), "");
    w.claude = "works";
    await w.run(T + 20 * MIN, T + 40 * MIN);                               // cleared again at each pass, exit 6
    const clears = () => s.lines("bot").filter((l) => l.includes(WORKS)).length;
    expect([clears(), existsSync(w.p.signinTold), w.said.filter((x) => x === OVER).length > 1]).toEqual([1, true, true]);
    rmSync(join(s.d, "block")); rmSync(join(nd, ".login.tmp"), { recursive: true });
    const v = world(w.dir); v.send = s.run;                                // the App restarted
    await v.run(T + 45 * MIN, T + 55 * MIN);
    expect([clears(), existsSync(w.p.signinTold), existsSync(join(nd, "login"))]).toEqual([1, false, false]);
  });
  test("2. his bot not taking the all-clear keeps it owed: said once it takes it, and only then", async () => {
    const s = sender(false), w = world(); w.send = s.run;
    await w.pass(T);
    w.claude = "refused"; w.lines!.push(refusal(T + 60));
    await w.run(T + 5 * MIN, T + 15 * MIN);
    writeFileSync(join(s.d, "down"), "");
    w.claude = "works";
    await w.run(T + 20 * MIN, T + 30 * MIN);
    const clears = () => s.lines("bot").filter((l) => l.includes(WORKS)).length;
    expect([clears(), existsSync(w.p.signinTold), readFileSync(join(s.d, "c1", "notice.d", "login"), "utf8")]).toEqual([0, true, expect.stringContaining("over owed")]);
    rmSync(join(s.d, "down"));
    await w.run(T + 35 * MIN, T + 50 * MIN);
    expect([clears(), existsSync(w.p.signinTold)]).toEqual([1, false]);
  });
  // A sign-in alarm's state as notice.sh keeps it, written straight into its folder.
  const state = (s: ReturnType<typeof sender>, g: string, o: Record<string, string>) => {
    const nd = join(s.d, "c1", "notice.d"); mkdirSync(nd, { recursive: true });
    const all = { kind: "needs-signin", cause: "", sent: "0", fp: "", discord: "1", clear: "0", shown: "0", told: "1", ref: "", over: "", overat: "0", ...o };
    writeFileSync(join(nd, g), Object.entries(all).map(([k, v]) => `${k} ${v}\n`).join(""));
    return join(nd, g);
  };
  test("round 1, 6. an end found under way isn't said again: a warning in the App log, and Home Assistant's notification stays up", () => {
    const s = sender(true), at = String(Math.floor(Date.now() / 1000) - 60);   // under a day ago: it isn't let go yet
    const f = state(s, "login", { clear: "1", shown: "1", sent: String(T), over: "sending", overat: at });
    const r = s.full("clear", "login");
    // (Round 2, 4) It stays up in plain words: one post, the all-clear's words, not the refusal's.
    expect([r.rc, s.lines("bot"), s.lines("ha")]).toEqual([0, [], ["post"]]);
    expect(s.lines("habody").map((l) => JSON.parse(l).message)).toEqual([EASED]);
    expect(r.err).toContain("[cain] warning: alarm 'needs-signin': its end was going to his bot at ");
    expect(r.err).toContain("it isn't said again, and Home Assistant's notification stays up");
    expect(readFileSync(f, "utf8")).toContain("over unsure\n");
    s.run("tick");                                                          // the tick takes nothing down either
    expect([existsSync(f), s.lines("bot").filter((l) => l.includes(WORKS)), s.lines("habody").filter((l) => !l.includes('"state":"test"')).length]).toEqual([true, [], 1]);
    expect(readFileSync(f, "utf8")).toContain("over unsure\n");
    const g = state(s, "login", { clear: "1", shown: "0", over: "sending", overat: String(T) });   // nothing shown: nothing to keep up
    expect([s.run("clear", "login"), existsSync(g), s.lines("bot").filter((l) => l.includes(WORKS))]).toEqual([0, false, []]);
  });
  test("round 1, 6. an end under way records when it went", () => {
    const s = sender(false);
    writeFileSync(join(s.d, "down"), "");
    const f = state(s, "login", {});
    expect(s.run("clear", "login")).toBe(5);
    expect(readFileSync(f, "utf8")).toMatch(/\nover owed\noverat [1-9][0-9]{9}\n/);
  });
  test("round 1, 7. shown in Home Assistant with his bot down: a code of its own, the told mark kept, and said once he is back", async () => {
    const s = sender(true), w = world(); w.send = s.run;
    await w.pass(T);
    w.claude = "refused"; w.lines!.push(refusal(T + 60));
    await w.run(T + 5 * MIN, T + 15 * MIN);
    const nd = join(s.d, "c1", "notice.d");
    expect([w.said, readFileSync(join(nd, "login"), "utf8")]).toEqual([[TOLD], expect.stringContaining("shown 1\n")]);
    writeFileSync(join(s.d, "down"), "");
    expect(s.run("clear", "login")).toBe(7);
    w.claude = "works";
    await w.run(T + 20 * MIN, T + 30 * MIN);
    const clears = () => s.lines("bot").filter((l) => l.includes(WORKS)).length;
    expect([clears(), existsSync(w.p.signinTold), readFileSync(join(nd, "login"), "utf8")]).toEqual([0, true, expect.stringContaining("over owed")]);
    s.run("tick");
    expect(existsSync(join(nd, "login"))).toBe(true);                       // the tick doesn't drop what is owed
    rmSync(join(s.d, "down"));
    await w.run(T + 35 * MIN, T + 45 * MIN);
    expect([clears(), existsSync(w.p.signinTold), existsSync(join(nd, "login"))]).toEqual([1, false, false]);
  });
  test("round 1, 8. a sign-in alarm in another group that can't be saved as over gives 1, the login group's 6", () => {
    // probe: 0.35.3 kept it there; all: never its group, so notice.sh doesn't take it for an alarm there (0, nothing done).
    for (const [g, want] of [["probe", 1], ["all", 0], ["login", 6]] as const) {
      const s = sender(false);
      state(s, g, {});
      mkdirSync(join(s.d, "c1", "notice.d", `.${g}.tmp`));                  // the save's temp file can't be written
      expect([g, s.run("clear", g), s.lines("bot")]).toEqual([g, want, []]);
    }
  });
});

describe("review round 2 of the sign-in follow-ups (0.35.8)", () => {
  const WORKS = "Cain's Claude sign-in works again.";
  const EASED = "Cain's sign-in works again; his bot may not have said so.";
  const NOW = () => Math.floor(Date.now() / 1000);
  const state = (s: ReturnType<typeof sender>, g: string, o: Record<string, string>) => {
    const nd = join(s.d, "c1", "notice.d"); mkdirSync(nd, { recursive: true });
    const all = { kind: "needs-signin", cause: "", sent: "0", fp: "", discord: "1", clear: "0", shown: "0", told: "1", ref: "", over: "", overat: "0", eased: "0", ...o };
    writeFileSync(join(nd, g), Object.entries(all).map(([k, v]) => `${k} ${v}\n`).join(""));
    return join(nd, g);
  };
  // What Home Assistant was sent for the sign-in alarm (the tick's probe and the site feed's alarm left out).
  const posts = (s: ReturnType<typeof sender>) => s.lines("habody").map((l) => JSON.parse(l)).filter((b) => b.state !== "test" && b.alarm === "needs-signin");
  test("2. an owed all-clear of a 0.35.3 sign-in alarm in the probe group, with a notification shown, gives 5; the login group's 7", () => {
    for (const [g, want] of [["probe", 5], ["login", 7]] as const) {
      const s = sender(true);
      writeFileSync(join(s.d, "down"), "");
      const f = state(s, g, { shown: "1", sent: String(T) });
      expect([g, s.run("clear", g), readFileSync(f, "utf8")]).toEqual([g, want, expect.stringContaining("over owed\n")]);
    }
  });
  test("3. a new sign-in alarm after an end maybe never said, or owed, reaches his bot and Home Assistant, and its state starts afresh", () => {
    for (const o of [{ over: "unsure", clear: "1", shown: "1", eased: "1", sent: String(T), overat: String(NOW() - 60) },
      { over: "owed", clear: "1", shown: "1", eased: "1", sent: String(T), overat: String(NOW() - 60) }, { over: "owed", clear: "1", overat: String(NOW() - 60) }]) {
      const s = sender(true);
      const f = state(s, "login", o);
      expect([o.over, o.shown, s.run("tell", "needs-signin")]).toEqual([o.over, o.shown, 0]);
      expect([o.over, o.shown, s.lines("bot").length, posts(s).map((b) => b.state)]).toEqual([o.over, o.shown, 1, ["on"]]);
      const st = readFileSync(f, "utf8");
      for (const l of ["clear 0\n", "discord 1\n", "over \n", "overat 0\n", "eased 0\n", "shown 1\n"]) expect([o.over, o.shown, l, st.includes(l)]).toEqual([o.over, o.shown, l, true]);
      // Its own end then goes as any: said once, and the notification comes down with the all-clear's own words.
      expect([s.run("clear", "login"), existsSync(f), s.lines("bot").filter((l) => l.includes(WORKS)).length, posts(s).at(-1)?.message]).toEqual([0, false, 1, WORKS]);
    }
  });
  test("4. owed, Home Assistant's notification is replaced by plain words, by the tick when it can't be at once, and once only", () => {
    const s = sender(true);
    writeFileSync(join(s.d, "down"), ""); writeFileSync(join(s.d, "hadown"), "");
    const f = state(s, "login", { shown: "1", sent: String(T) });
    expect([s.run("clear", "login"), posts(s), readFileSync(f, "utf8")]).toEqual([7, [], expect.stringContaining("eased 0\n")]);
    rmSync(join(s.d, "hadown"));
    s.run("tick");
    expect([posts(s).map((b) => [b.state, b.message]), readFileSync(f, "utf8")]).toEqual([[["clear", EASED]], expect.stringContaining("eased 1\n")]);
    s.run("tick"); expect(s.run("clear", "login")).toBe(7);
    expect(posts(s).length).toBe(1);
    rmSync(join(s.d, "down"));
    expect([s.run("clear", "login"), existsSync(f), s.lines("bot").filter((l) => l.includes(WORKS)).length, posts(s).map((b) => b.message)]).toEqual([0, false, 1, [EASED, WORKS]]);
  });
  test("4. maybe never said, it stays a day in plain words, then the tick takes the notification down with the usual all-clear", () => {
    for (const [ago, eased, kept, said] of [[60, "1", true, []], [86_400 + 60, "1", false, [WORKS]], [86_400 + 60, "0", false, [WORKS]], [60, "0", true, [EASED]]] as [number, string, boolean, string[]][]) {
      const s = sender(true);
      const f = state(s, "login", { clear: "1", shown: "1", sent: String(T), over: "unsure", overat: String(NOW() - ago), eased });
      s.run("tick");
      const bot = s.lines("bot").filter((l) => l.includes("sign-in"));
      expect([ago, eased, existsSync(f), posts(s).map((b) => [b.state, b.message]), bot]).toEqual([ago, eased, kept, said.map((m) => ["clear", m]), []]);
    }
  });
  test("0.35.11. a day on with Home Assistant down, its state stays until the notification came down", () => {
    const s = sender(true), f = state(s, "login", { clear: "1", shown: "1", sent: String(T), over: "unsure", overat: String(NOW() - 86_400 - 60), eased: "1" });
    writeFileSync(join(s.d, "hadown"), "");
    s.run("tick");
    expect([existsSync(f), posts(s)]).toEqual([true, []]);
    rmSync(join(s.d, "hadown"));
    s.run("tick"); s.run("tick");
    expect([existsSync(f), posts(s).map((b) => b.message)]).toEqual([false, [WORKS]]);
  });
  test("5. every caller of notice.sh clear takes 7 as it takes 5, and the usage says what 5, 6 and 7 mean", () => {
    const root = join(import.meta.dir, "..", "rootfs");
    const files = [...new Bun.Glob("**/*").scanSync({ cwd: root, dot: true })].filter((f) => /\.(ts|sh)$|\/run$/.test(f) && !f.endsWith("notice.sh"));
    const callers: string[] = [];
    for (const f of files) {
      const ls = readFileSync(join(root, f), "utf8").split("\n");
      ls.forEach((l, i) => {
        if (/^\s*(#|\/\/)/.test(l) || !/notice(\.sh)?"?\)? clear\b|notice\("clear"|NOTICE, "clear"|alarm clear\b/.test(l)) return;
        const at = `${f}:${i + 1}`;
        callers.push(at);
        const near = ls.slice(i, i + 3).join("\n");
        // Done only on 0 (or 0 and 1); or the code unused, for groups that never give 5, 6 or 7; or unstick.sh's
        // wrapper, which takes only 0 and 1.
        const ok = /<= ?1|> ?1\b|=== 0|!== 0|-le 1|\|\| true/.test(near) || /capfiles\.ts$/.test(f) || /notice\("clear", a\.clear\);/.test(l)
          || (f.endsWith("unstick.sh") && /\[ "\$rc" -le 1 \]/.test(readFileSync(join(root, f), "utf8")));
        expect([at, ok]).toEqual([at, true]);
      });
    }
    expect(callers.length).toBeGreaterThanOrEqual(18);
    const usage = readFileSync(NOTICE, "utf8");
    for (const c of ["#   5  ", "#   6  ", "#   7  ", "5, 6 and 7 alike keep its mark"]) expect([c, usage.includes(c)]).toEqual([c, true]);
  });
  test("6. the App's stop of his session is logged when it starts and once when it ends, not every pass", async () => {
    const said: string[] = [];
    const spy = spyOn(console, "log").mockImplementation((m: string) => { said.push(String(m)); });
    try {
      const w = world();
      await w.pass(T);
      mkdirSync(join(w.dir, "c1"), { recursive: true }); writeFileSync(join(w.dir, "c1", "check-held"), "0.35.8 held\n");
      writeFileSync(w.p.session, JSON.stringify({ id: "a".repeat(16), at: T - 3600, ended: T }));
      await w.run(T + 5 * MIN, T + 30 * MIN);
      rmSync(join(w.dir, "c1", "check-held")); w.session(T + 31 * MIN);
      await w.run(T + 35 * MIN, T + 50 * MIN);
      expect([said.filter((l) => l.includes("session is stopped by the App")).length, said.filter((l) => l.includes("no longer stopped by the App")).length]).toEqual([1, 1]);
      expect(w.hourly().heldAt).toBeUndefined();
    } finally { spy.mockRestore(); }
  });
});
