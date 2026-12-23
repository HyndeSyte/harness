// The sign-in alarm (probe/core.ts signedOut and transcriptSays, c1/signin-facts.ts state, notice.sh's needs-signin):
// told once when Claude refuses his sign-in or it is gone, never while he works, whatever his screen or his output says.
// The entries have the shape Claude Code 2.1.317 writes (seen in real transcripts); their text and ids are made up.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
setDefaultTimeout(120_000);
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { alarmFor, type Hourly, limitInTranscript, localTime, type Pass, pass, screenOf, shouldPing, signedOut, transcriptSays } from "../rootfs/opt/cain/probe/core";
import { type Faults, paths, restOf, runPass, signinLook, TAIL_MAX, transcriptTail, watchedTail, type PassDeps } from "../rootfs/opt/cain/probe/main";
import { signinDue, signinJudge, type SigninKept, signinWarn } from "../rootfs/opt/cain/probe/signin-ends";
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
  const p = paths({ PROBE_DIR: join(dir, "probe"), PROBE_RUN: join(dir, "run"), CHECKIN_DELIVERED: join(dir, "delivered"), PROBE_GATEWAY: join(dir, "gw") });
  const w = {
    dir, p, said: [] as string[], pings: 0, tmux: true, code: 0, mode: "own", file: "ok" as SigninState["state"], end: null as number | null, faults: {} as Faults,
    lines: [] as string[] | null, other: null as string[] | null, sid: "s1", capture: IDLE, prompt: "ready", claude: "works" as "works" | "refused" | null,
    send: null as null | ((...a: string[]) => number),                   // notice.sh itself (sender, below), in place of the code
    async pass(at: number, more: Partial<PassDeps> = {}) {
      writeFileSync(join(dir, "delivered"), `${at - 60}\n`); writeFileSync(join(dir, "gw"), `connected ${at - 20}\n`);
      const tail = w.lines?.join("\n") ?? "", newest = (w.other ?? w.lines)?.join("\n") ?? "", view = { capture: w.capture, prompt: w.prompt };
      const d: PassDeps = { p, now: at, tz: "America/New_York", mode: w.mode, plugin: () => true, tmux: () => w.tmux, screen: () => screenOf(w.capture, w.prompt),
        view: () => view, transcript: () => w.other ?? w.lines ? { sig: String(newest.length), tail: newest } : null,
        session: () => w.lines ? { id: w.sid, tail } : null, signin: () => ({ state: w.file, end: w.file === "ok" ? w.end : null }), faults: w.faults,
        ping: async () => { w.pings++; return true; }, notice: (...a) => { if (!["fresh-lock", "signin-unread"].includes(a[1])) w.said.push(a.slice(0, 2).join(" ")); return w.send ? w.send(...a) : w.code; }, ...more };   // fresh-lock: a machine without flock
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
  return w;
}
const TOLD = "tell needs-signin", OVER = "clear login";

// His bot and Home Assistant as stand-ins; down: the bot takes nothing.
function sender(hook: boolean) {
  const d = mkdtempSync(join(tmpdir(), "signin-notice-"));
  mkdirSync(join(d, "opt")); mkdirSync(join(d, "bin"));
  writeFileSync(join(d, "opt", "alert.sh"), `#!/bin/bash\n[ ! -f "${d}/down" ] || exit 1\nprintf '%s\\n' "\${1//$'\\n'/ }" >> "${d}/bot"\n`, { mode: 0o755 });
  writeFileSync(join(d, "bin", "curl"), `#!/bin/bash\ncat > /dev/null\necho post >> "${d}/ha"\n`, { mode: 0o755 });
  if (!Bun.which("flock")) writeFileSync(join(d, "bin", "flock"), "#!/bin/bash\nexit 0\n", { mode: 0o755 });
  writeFileSync(join(d, "options.json"), JSON.stringify(hook ? { notice_hook: "h".repeat(40) } : {}));
  const env = { ...process.env, PATH: [join(d, "bin"), process.env.PATH ?? ""].join(process.platform === "win32" ? ";" : ":"), NOTICE_OPT: join(d, "opt"), NOTICE_DATA: d, NOTICE_DAY_S: "0" };
  return { d, run: (...a: string[]) => Bun.spawnSync(["bash", NOTICE, ...a], { env }).exitCode,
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
    const look = (at: number, f: SigninState["state"]) => signedOut(h, at, NONE, f, false, null);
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
    expect(st({ ...both, expiresAt: now + 1, refreshTokenExpiresAt: now + day })).toEqual({ state: "ok", end: T + 86400 });
    expect(st({ ...both, expiresAt: now + 2 * day, refreshTokenExpiresAt: now + day }).end).toBe(T + 86400);   // the renewal's, though the access outlasts it
    expect(st({ ...both, expiresAt: now + day, refreshTokenExpiresAt: now - 1000 })).toEqual({ state: "ok", end: T - 1 });   // past, and still accepted
    expect(st({ accessToken: "a", expiresAt: now + day })).toEqual({ state: "ok", end: T + 86400 });                // no renewal saved
    expect(st({ ...both, expiresAt: now - 1 })).toEqual({ state: "ok", end: null });                            // no limit given: it renews itself
    for (const o of [{ ...both, expiresAt: now - 1, refreshTokenExpiresAt: now }, { accessToken: "", refreshToken: "", refreshTokenExpiresAt: now + day }, undefined]) expect(st(o)).toEqual({ state: "out", end: null });
    expect(st('{"claudeAi')).toEqual({ state: "unread", end: null });
    for (const why of ["missing", "denied", "link", "unreadable"] as const) expect([why, signinState("/x", now, () => ({ ok: false, why })).state]).toEqual([why, why === "missing" ? "out" : "unread"]);
  });
  test("its line, and anything else is unread", () => {
    expect(signinLook("ok 1795000000")).toEqual({ state: "ok", end: 1795000000 });
    expect(["ok -", "out -", "unread -", "", "ok", "out -\nok -", "ok sk-made-up"].map((l) => signinLook(l).state)).toEqual(["ok", "out", "unread", "unread", "unread", "unread", "unread"]);
  });
  test("the command prints that one line, and nothing of the tokens", () => {
    const d = mkdtempSync(join(tmpdir(), "signin-file-")), end = Math.floor(Date.now() / 1000) + 86400;
    writeFileSync(join(d, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "madeupaccess", refreshToken: "madeuprenew", expiresAt: 1, refreshTokenExpiresAt: end * 1000 } }), { mode: 0o600 });
    const r = Bun.spawnSync([process.execPath, join(import.meta.dir, "../rootfs/opt/cain/c1/signin-facts.ts"), "state", d]);
    expect(r.stdout.toString() + r.stderr.toString()).toBe(`ok ${end}\n`);
  });
});

describe("before it ends: a warning at 30 days or fewer and one at 7", () => {
  const TZ = "America/New_York", day = 86400, ok = (end: number | null): SigninState => ({ state: "ok", end }), unread: SigninState = { state: "unread", end: null };
  // What he hears, by the day (from T, 10 AM his time): one look a day, or more often.
  function hears(k: SigninKept, from: number, to: number, f: (i: number) => SigninState, step = 1) {
    const said: string[] = [];
    for (let i = from; i < to; i += step) {
      const j = signinJudge(k, f(i), T + i * day, TZ); k = j.k;
      if (j.tell) said.push(`${i} ${j.tell.join(" ")}`);
      if (j.clear) said.push(`${i} clear`);
    }
    return { k, said };
  }
  const LAST = ", and this is the last reminder before then";
  test("once each, not daily; signed in anew it is taken back, and he hears only the 7-day one", () => {
    const a = hears({}, 0, 39, () => ok(T + 40 * day));
    expect(a.said).toEqual(["10 signin-ends on or about Wednesday, December 30", `33 signin-ends on or about Wednesday, December 30${LAST}`]);
    expect(hears(a.k, 39, 69, () => ok(T + 69 * day)).said).toEqual(["39 clear", `62 signin-ends on or about Thursday, January 28${LAST}`]);
    expect(hears({}, 0, 60, (i) => ok(T + (i + 30) * day)).said.filter((s) => s.includes("signin-ends")).length).toBe(1);   // an end that moves at every use
  });
  test("looked at from 9 AM to 9 PM, once a day", () => {
    const at = (h: number, m: number) => localTime(2026, 11, 20, h, m, TZ);
    expect([signinDue({}, at(8, 59), TZ), signinDue({}, at(9, 0), TZ), signinDue({}, at(20, 59), TZ), signinDue({}, at(21, 0), TZ), signinDue({ day: "2026-11-20" }, at(12, 0), TZ)]).toEqual([false, true, true, false, false]);
  });
  test("an end that moves by a few days is no new sign-in, but one moved on by little steps is in the end", () => {
    for (const [told, left] of [[7, 2], [7, 6], [30, 9], [30, 14], [30, 25]]) for (const later of [3700, 2 * day, 3 * day]) {
      const k = { day: "2026-11-19", end: T + left * day, told, at: T + left * day };
      expect(signinJudge(k, ok(k.end + later), T, TZ)).toEqual({ k: { day: "2026-11-20", end: k.end + later, told, at: k.at } });
    }
    // Signed in anew two days after the 30-day warning: the end moves by 2 days, its whole term ahead.
    expect(signinJudge({ day: "2026-11-19", end: T + 28 * day, told: 30, at: T + 28 * day }, ok(T + 30 * day), T, TZ).clear).toBe(true);
    const k = { day: "2026-11-19", end: T + 6 * day, told: 7, at: T + 6 * day };
    const moved = hears(k, 0, 14, (i) => ok(T + Math.min(6 + 2 * i, 20) * day)).said.map((s) => s.split(" ").slice(0, 2).join(" "));
    expect([moved[0], ...moved.filter((s) => !s.includes("clear"))]).toEqual(["4 clear", "13 signin-ends"]);   // a clear with nothing up says nothing
    // Signed in anew for 7 days or fewer: told once the day he was told of has passed, and once.
    expect(hears({ day: "2026-11-19", end: T + 2 * day, told: 7, at: T + 2 * day }, 0, 7, () => ok(T + 7 * day)).said).toEqual([`2 signin-ends on or about Friday, November 27${LAST}`]);
  });
  test("a date that can't be read is told once, after three looks in a row, and taken back once it reads", () => {
    for (const f of [unread, ok(null)]) {
      const a = hears({ day: "2026-11-19", end: T + 3 * day, told: 30, at: T + 3 * day }, 0, 10, () => f, 0.5);   // its old end passes meanwhile
      expect(a.said).toEqual(["1 signin-unread no date could be read from the sign-in file"]);
      expect(hears(a.k, 10, 12, () => ok(T + 60 * day)).said).toEqual(["10 clear"]);
    }
    expect(hears({}, 0, 6, (i) => i % 3 ? unread : ok(T + 60 * day)).said).toEqual([]);
  });
  // The whole pass, from the first one after the install, with 15 days left as the App's clock would see it.
  async function installed() {
    const w = world(); w.end = T + 15 * day;
    await w.run(T, T + 60 * MIN);
    expect(w.said).toEqual(["tell signin-ends"]);                          // the first look, and no 7-day one yet
    const again = world(w.dir); again.end = w.end;                         // the App started anew
    await again.pass(T + day);
    expect(again.said).toEqual([]);
    await again.pass(T + 8 * day); await again.pass(T + 9 * day);
    expect(again.said).toEqual(["tell signin-ends"]);
    again.said = [];
    return again;
  }
  test("nothing done: the warning is dropped when the end has passed, and the sign-in alarm speaks, once", async () => {
    const w = await installed(), end = T + 15 * day;
    await w.pass(end - 5 * MIN);
    w.file = "out"; w.claude = "refused";
    await w.run(end, end + 2 * 60 * MIN);
    expect(w.said).toEqual(["clear signinend", TOLD]);
  });
  test("signed in 4 days before: taken back at the next pass, whatever the hour, and quiet until 7 days before the new end", async () => {
    const w = await installed(), t = T + 11 * day;
    await w.pass(t);
    w.end = t + 30 * day;
    await w.run(t + 5 * MIN, t + 30 * MIN);
    expect(w.said).toEqual(["clear signinend"]);
    for (let i = 1; i <= 22; i++) await w.pass(t + i * day);
    expect(w.said).toEqual(["clear signinend"]);
    await w.pass(t + 23 * day); await w.pass(t + 24 * day);
    expect(w.said).toEqual(["clear signinend", "tell signin-ends"]);
  });
  test("a whole pass keeps to 9 AM too: nothing at 8:55, however many passes, and told at 9", async () => {
    const w = world(); w.end = T + 15 * day;                               // T is 10 AM his time
    await w.run(T - 2 * 60 * MIN, T - 65 * MIN);
    expect(w.said).toEqual([]);
    await w.pass(T - 60 * MIN);
    expect(w.said).toEqual(["tell signin-ends"]);
  });
  test("one notice.sh didn't take is told again at the next pass", async () => {
    const w = world(); w.end = T + 15 * day; w.code = 75;
    await w.pass(T);
    w.code = 0;
    await w.run(T + 5 * MIN, T + 30 * MIN);
    expect(w.said).toEqual(["tell signin-ends", "tell signin-ends"]);
  });
});

// The file, the judge and the hours together, from an invented file: L, the renewal's limit in it; X, the access's.
describe("the warning through more than a month, a look every half hour", () => {
  const TZ = "America/New_York", H = 3600, day = 24 * H, NINE = T - H;
  type File = { L?: number; X?: number } | null;
  function month(file: (t: number) => File, o: { from?: number; days?: number; step?: number; k?: SigninKept; clock?: (t: number) => number } = {}) {
    const said: string[] = [], from = o.from ?? T;
    let k = o.k ?? {};
    for (let real = from; real < from + (o.days ?? 45) * day; real += o.step ?? H / 2) {
      const t = o.clock?.(real) ?? real, f = file(t);
      const s = signinState("/x", t * 1000, () => f ? { ok: true, raw: Buffer.from(JSON.stringify({ claudeAiOauth: { accessToken: "made-up-a", refreshToken: "made-up-r", expiresAt: (f.X ?? 0) * 1000, ...(f.L ? { refreshTokenExpiresAt: f.L * 1000 } : {}) } })) } : { ok: false, why: "missing" });
      k = signinWarn(k, signinLook(`${s.state} ${s.end ?? "-"}`), t, TZ, (...a) => {
        const h = Number(new Intl.DateTimeFormat("en-US", { timeZone: TZ, hour: "numeric", hourCycle: "h23" }).format(t * 1000));
        said.push(`${((t - T) / day).toFixed(1)} ${a.slice(0, 2).join(" ")}${a[0] === "tell" && (h < 9 || h >= 21) ? " AT NIGHT" : ""}`); return 0;
      }) ?? k;
    }
    return { said, k };
  }
  const rolling = (t: number) => (Math.floor(t / (8 * H)) + 1) * 8 * H, L = T + 29.5 * day;   // the access, renewed every 8 hours
  const TWO = ["0.0 tell signin-ends", "23.0 tell signin-ends"];
  test("nothing done: two pushes, by day, and dropped at the end", () => {
    expect(month((t) => ({ L, X: Math.min(rolling(t), L) })).said).toEqual([...TWO, "29.5 clear signinend"]);
  });
  test("the date passed and Claude still accepts him: the same, and nothing more for as long as that lasts", () => {
    expect(month((t) => ({ L, X: rolling(t) })).said).toEqual([...TWO, "29.5 clear signinend"]);
  });
  test("signed in early, at 10 PM: taken back at once, then one push 7 days before the new end", () => {
    const s = T + 25.5 * day;
    expect(month((t) => ({ L: t < s ? L : s + 30 * day, X: rolling(t) }), { days: 60 }).said).toEqual([...TWO, "25.5 clear signinend", "49.0 tell signin-ends", "55.5 clear signinend"]);
  });
  test("signed in late, 2 days after it ended: nothing at that sign-in, then one push 7 days before the new end", () => {
    const s = T + 31.5 * day;
    expect(month((t) => t < s ? { L, X: Math.min(rolling(t), L) } : { L: s + 30 * day, X: rolling(t) }, { days: 60 }).said).toEqual([...TWO, "29.5 clear signinend", "55.0 tell signin-ends"]);
  });
  test("the App first started with no sign-in, then signed in: only the push 7 days before the end", () => {
    const s = T + 2.5 * day;
    expect(month((t) => t < s ? null : { L: s + 30 * day, X: rolling(t) }, { days: 32 }).said).toEqual(["26.0 tell signin-ends"]);
  });
  test("no date in the file: one word, which is no push", () => {
    expect(month((t) => ({ X: rolling(t) })).said).toEqual(["0.0 tell signin-unread"]);
  });
  test("the date moves on at every renewal: one push, taken back", () => {
    const said = month((t) => ({ L: rolling(t) - 8 * H + 30 * day, X: rolling(t) })).said;
    expect(said.filter((x) => x.includes("tell"))).toEqual(["0.0 tell signin-ends"]);
  });
  test("the file out before its date: the warning is taken back at that very look, not at 9 AM", () => {
    const out = T + 12 * day + 5 * H;                                      // 3 PM
    expect(month((t) => t < out ? { L, X: rolling(t) } : null, { days: 14 }).said).toEqual(["0.0 tell signin-ends", "12.2 clear signinend"]);
  });
  test("a first look late in the evening waits for the morning", () => {
    expect(month((t) => ({ L, X: rolling(t) }), { from: T + 13.5 * H, days: 2 }).said).toEqual(["1.0 tell signin-ends"]);
  });
  test("one look that read it out at 9 AM, or a clock far ahead for a moment: neither warning comes again", () => {
    const seven = { day: "2026-11-19", end: T + 5 * day, told: 7, at: T + 5 * day }, f = (t: number) => ({ L: T + 5 * day, X: rolling(t) });
    expect(month((t) => t === NINE ? null : f(t), { from: T - 2 * H, days: 4, k: seven }).said).toEqual(["-0.0 clear signinend"]);
    expect(month(f, { from: T, days: 4, k: seven, clock: (t) => t === T + H ? t + 40 * day : t }).said).toEqual(["40.0 clear signinend"]);
    const thirty = { ...seven, end: T + 20 * day, told: 30, at: T + 20 * day };   // and the 7-day one still does
    expect(month((t) => t === NINE ? null : { L: T + 20 * day, X: rolling(t) }, { from: T - 2 * H, days: 19, k: thirty }).said).toEqual(["-0.0 clear signinend", "14.0 tell signin-ends"]);
    // Taken back at 8 AM, the day's own look still comes at 9.
    expect(month((t) => t === NINE - H ? null : { L: T + 6 * day, X: rolling(t) }, { from: T - 2 * H, days: 2, k: { ...thirty, end: T + 6 * day, at: T + 6 * day } }).said).toEqual(["-0.1 clear signinend", "-0.0 tell signin-ends"]);
    // Not told yet, and one such look: the first warning isn't lost.
    expect(month((t) => t === NINE ? null : { L: T + 32 * day, X: rolling(t) }, { from: T - 2 * H, days: 4, k: { day: "2026-11-19", end: T + 32 * day } }).said).toEqual(["-0.0 clear signinend", "3.0 tell signin-ends"]);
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
  test("the warning: once for each of its two texts, no daily repeat, the steps in both", () => {
    const s = sender(true), end = T + 20 * 86400, tz = "America/New_York", f: SigninState = { state: "ok", end };
    const [first, last] = [signinJudge({}, f, T, tz), signinJudge({ end, told: 30 }, f, end - 86400, tz)].map((j) => j.tell![1]);
    for (const c of [first, first, last, last]) expect(s.run("tell", "signin-ends", c)).toBe(0);
    expect([s.lines("bot").length, s.lines("ha").length]).toEqual([2, 2]);
    for (const l of s.lines("bot")) expect(l).toContain("type /login in the box");
    expect(s.run("clear", "signinend")).toBe(0);
    expect(s.lines("bot").at(-1)).toContain("is over");
    for (let i = 0; i < 2; i++) expect(s.run("tell", "signin-unread", "no date could be read from the sign-in file")).toBe(0);
    expect(s.lines("bot").length).toBe(4);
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

describe("beside a freeze that is being healed (the looks every 30 seconds)", () => {
  // Frozen at T, and its quiet fresh start under way.
  const frozen = (w: ReturnType<typeof world>, o: object = {}) => {
    mkdirSync(w.p.dir, { recursive: true, mode: 0o700 });
    writeFileSync(w.p.stuck, JSON.stringify({ raised: "frozen", at: T, told: false, life: T, fresh: T, freshRun: "a".repeat(16), freshPass: "b".repeat(16), taken: T + 5, ended: T + 10, restarted: T + 20, freshAt: T + 20, ...o }));
  };
  const stuck = (w: ReturnType<typeof world>) => JSON.parse(readFileSync(w.p.stuck, "utf8"));
  test("a quick look never opens the sign-in file, tells nothing of it and loses nothing of its wait", async () => {
    const w = world(); w.claude = null; w.file = "out";
    let read = 0;
    const signin = () => { read++; return { state: "out" as const, end: null }; };
    await w.pass(T, { signin });
    const before = w.hourly();
    for (let i = 1; i < 10; i++) await w.pass(T + i * 30, { signin, quick: true });
    expect([read, w.said]).toEqual([1, []]);
    expect(w.hourly()).toMatchObject({ gone: before.gone, out: before.out, first: before.first });
    await w.pass(T + 5 * MIN, { signin }); await w.pass(T + 10 * MIN, { signin });
    expect([read, w.said]).toEqual([3, [TOLD]]);
  });
  test("told that he is signed out, he isn't told of a freeze too, and the looks fall back to 5 minutes; told of it if it lasts", async () => {
    const w = world(); w.claude = null;
    await w.pass(T);
    writeFileSync(w.p.signinTold, `${T}\n`);
    w.lines = [refusal(T + 1)];
    frozen(w);
    const looks = async () => { let at = 0, n = 0; await restOf(w.p, async () => { n++; }, async (ms) => { at += ms / 1000; }, () => at); return n; };
    expect(await looks()).toBe(0);
    await w.run(T + 5 * MIN, T + 60 * MIN);
    expect([w.said, stuck(w).told, stuck(w).life]).toEqual([[], false, T + 60 * MIN]);
    w.lines.push(reply(T + 61 * MIN));                                     // signed in again, still frozen
    await w.pass(T + 65 * MIN);
    expect([w.said, await looks()]).toEqual([[OVER], 9]);
    await w.run(T + 70 * MIN, T + 90 * MIN);
    expect(w.said).toEqual([OVER]);
    await w.pass(T + 95 * MIN);
    expect(w.said).toEqual([OVER, "tell frozen-unhealed"]);
  });
  test("both due at one pass: only the sign-in is told", async () => {
    const w = world(); w.claude = null;
    await w.pass(T);
    w.lines!.push(refusal(T + 60));
    await w.pass(T + 5 * MIN);
    frozen(w, { life: T - 20 * MIN });
    await w.pass(T + 15 * MIN);
    expect([w.said, stuck(w).told]).toEqual([[TOLD], false]);
  });
  test("the clock set back: a refusal after it still counts", async () => {
    const w = world(); w.claude = null;
    await w.pass(T, { up: 86400 });
    const to = T - 4 * 3600;
    await w.pass(to, { up: 86400 });
    w.lines!.push(refusal(to + 60));
    await w.pass(to + 5 * MIN, { up: 86400 + 5 * MIN }); await w.pass(to + 15 * MIN, { up: 86400 + 15 * MIN });
    expect(w.said).toEqual([TOLD]);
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
