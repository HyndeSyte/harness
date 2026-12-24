// A message of his in Discord without an answer (rootfs/opt/cain/link/owed.ts, core.ts dmAfter, notice.sh unanswered).
// Every time and word here is made up.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dueCause, holdNow, judge, nudgeLine, Owed, type OwedFile, reactionsCount, type Seen, settle, sinceNow, standing } from "../rootfs/opt/cain/link/owed";
import { BOT, DM, HOUR, MIN, rig } from "./link-rig";

const T0 = 1_700_000_000_000;                         // a made-up day
const id = (min: number, n = 0) => String(((BigInt(T0 + min * MIN) - 1420070400000n) << 22n) + BigInt(n));
const his = (m: number, x: Partial<Seen> = {}): Seen => ({ id: id(m), at: T0 + m * MIN, who: "his", ...x });
const cain = (m: number, x: Partial<Seen> = {}): Seen => ({ id: id(m), at: T0 + m * MIN, who: "cain", ...x });
// The minutes as they pass: a look (unless the chat can't be read), then the judge.
const run = (msgs: Seen[], until: number, o: { since?: number; hold?: (m: number) => "" | "told" | "healing"; blind?: (m: number) => boolean; closed?: (id: string, m: number) => boolean } = {}) => {
  let f: OwedFile = { v: 1, from: id(-1), looked: T0, open: {} }, up: "" | "due" | "blind" = "";
  const ev: string[] = [];
  for (let m = 0; m <= until; m++) {
    const now = T0 + m * MIN;
    if (!o.blind?.(m)) f = settle(f, msgs.filter((x) => x.at <= now), { now, since: T0 + (o.since ?? -1) * MIN, closed: (x) => !!o.closed?.(x, m) });
    const j = judge(f, { now, start: T0, hold: o.hold?.(m) ?? "", up });
    f = j.f;
    if (j.nudge.length) ev.push(`line${j.nudge.length}@${m}`);
    if (j.raise) { ev.push(`${j.raise}@${m}`); up = j.raise; }
    if (j.clear) { ev.push(`${f.aged ? "old" : "clear"}@${m}`); up = ""; delete f.aged; }
  }
  return ev;
};
const LOUD = ["line1@10", "due@25"];

describe("what closes a message of his, and nothing else does", () => {
  test("a reply of Cain's to it, a reaction of the bot's, answered, or a later reply that names nothing", () => {
    expect(run([his(0)], 60)).toEqual(LOUD);
    expect(run([his(0), cain(5, { ref: id(0) })], 60)).toEqual([]);
    expect(run([his(0), cain(5, { who: "link", ref: id(0) })], 60)).toEqual([]);      // a card or an ask, as a reply to it
    expect(run([his(0, { mine: true })], 60)).toEqual([]);
    expect(run([his(0)], 60, { closed: (x, m) => x === id(0) && m >= 5 })).toEqual([]);
    expect(run([his(0), cain(5)], 60)).toEqual([]);
  });
  test("the App's own notice, a card that names nothing and an earlier reply close nothing", () => {
    expect(run([his(0), cain(5, { who: "app" })], 60)).toEqual(LOUD);
    expect(run([his(0), cain(5, { who: "link" })], 60)).toEqual(LOUD);
    expect(run([cain(-0.5), his(0)], 60)).toEqual(LOUD);
  });
  test("a reply that names one closes that one only; three in a row, all closed by one that names none", () => {
    expect(run([his(0), his(1), cain(5, { ref: id(1) })], 60)).toEqual(LOUD);
    expect(run([his(0), his(1), his(2), cain(5)], 60)).toEqual([]);
    expect(run([his(0), his(1), his(2)], 60)).toEqual(["line1@10", "line1@11", "line1@12", "due@25"]);   // one alarm for all
  });
  test("sent while his session was down: only an answer that names it counts", () => {
    expect(run([his(0), cain(5)], 60, { since: 3 })).toEqual(LOUD);
    expect(run([his(0), cain(5, { ref: id(0) })], 60, { since: 3 })).toEqual([]);
  });
  test("one he took back is off the list", () => {
    const f = settle({ v: 1, from: id(-1), looked: T0, open: {} }, [his(0), his(1)], { now: T0, since: 0 });
    expect(Object.keys(settle(f, [his(1)], { now: T0 + MIN, since: 0 }).open)).toEqual([id(1)]);
  });
});

describe("when it speaks", () => {
  test("an answer at 12 minutes: one line, no alarm; at 30: one alarm, then its end", () => {
    expect(run([his(0), cain(12)], 90)).toEqual(["line1@10"]);
    expect(run([his(0), cain(30)], 90)).toEqual([...LOUD, "clear@30"]);
  });
  test("a line to Cain names at most 12; the rest go the next minute", () => {
    expect(run(Array.from({ length: 14 }, (_, i) => his(0, { id: id(0, i) })), 20)).toEqual(["line12@10", "line2@11"]);
  });
  test("one alarm for the whole stretch, and the next stretch gets its own", () => {
    expect(run([his(0), his(40), cain(60)], 200)).toEqual([...LOUD, "line1@50", "clear@60"]);
    expect(run([his(0), cain(30), his(100)], 130)).toEqual([...LOUD, "clear@30", "line1@110", "due@125"]);
  });
  test("a day after he was handed it the App stops waiting, and says that, never that he answered", () => {
    expect(run([his(0)], 1500)).toEqual([...LOUD, "old@1450"]);
  });
  test("an alarm that explains the silence holds it; then it is handed over anew, with its 15 minutes, even a day later", () => {
    expect(run([his(0)], 90, { hold: (m) => (m >= 5 && m < 60 ? "told" : "") })).toEqual(["line1@60", "due@75"]);
    expect(run([his(0)], 90, { hold: (m) => (m >= 12 && m < 60 ? "told" : "") })).toEqual(["line1@10", "line1@60", "due@75"]);
    expect(run([his(0)], 1640, { hold: (m) => (m < 1600 ? "told" : "") })).toEqual(["line1@1600", "due@1615"]);
    // It stands already when the other comes: its end isn't said, since nothing was answered.
    expect(run([his(0)], 120, { hold: (m) => (m >= 30 && m < 60 ? "told" : "") })).toEqual([...LOUD, "line1@60"]);
  });
  test("a quiet fresh start holds the alarm, never past 45 minutes", () => {
    expect(run([his(0)], 90, { hold: (m) => (m < 30 ? "healing" : "") })).toEqual(["line1@10", "due@30"]);
    expect(run([his(0)], 90, { hold: () => "healing" })).toEqual(["line1@10", "due@45"]);
  });
  test("the chat can't be read: after 20 minutes that is told, once, and nothing is claimed about his message", () => {
    expect(run([his(0)], 120, { blind: (m) => m >= 5 })).toEqual(["blind@24"]);
    expect(run([], 120, { blind: (m) => m >= 5 && m < 40 })).toEqual(["blind@24", "clear@40"]);
    expect(run([], 120, { blind: (m) => m >= 5 && m < 20 })).toEqual([]);
    // It reads again and his message still has no answer: that is news.
    expect(run([his(0)], 120, { blind: (m) => m >= 12 && m < 50 })).toEqual(["line1@10", "blind@31", "due@50"]);
  });
});

describe("what the App keeps on disk", () => {
  const dir = () => mkdtempSync(join(tmpdir(), "owed-"));
  test("an alarm stands until it is cleared; only the groups that explain the silence hold", () => {
    const d = dir(), stuck = join(d, "stuck.json");
    expect([holdNow(d, stuck), standing(d, "stop")]).toEqual(["", ""]);
    for (const g of ["stop", "session", "probe", "login", "stuck", "deliver"]) {
      writeFileSync(join(d, g), "kind x\ncause a b\nclear 0\n");
      expect([g, holdNow(d, stuck), standing(d, g)]).toEqual([g, "told", "a b"]);
      writeFileSync(join(d, g), "kind x\ncause a b\nclear 1\n");
      expect([g, holdNow(d, stuck)]).toEqual([g, ""]);
    }
    writeFileSync(join(d, "surfacewd"), "kind x\ncause \nclear 0\n");
    expect(holdNow(d, stuck)).toBe("");
    writeFileSync(stuck, JSON.stringify({ raised: "frozen", told: false }));
    expect(holdNow(d, stuck)).toBe("healing");
    for (const t of [JSON.stringify({ raised: "frozen", told: true }), JSON.stringify({ raised: "frozen" }), "{}", "{ damaged"]) { writeFileSync(stuck, t); expect(holdNow(d, stuck)).toBe(""); }
  });
  test("the session's connection, and whether a reaction is Cain's: what can't be read never counts for an answer", () => {
    const d = dir(), p = join(d, "f");
    expect([sinceNow(p), reactionsCount(p)]).toEqual([Infinity, false]);
    writeFileSync(p, "connected 1700000000\n"); expect(sinceNow(p)).toBe(T0);
    for (const t of ["down 1700000000\n", "server-down 1700000000\n", "connected\n"]) { writeFileSync(p, t); expect(sinceNow(p)).toBe(Infinity); }
    for (const [t, ok] of [["{}", true], ['{"ackReaction":""}', true], ['{"ackReaction":"👀"}', false], ["[]", false], ["{ damaged", false]] as const) {
      writeFileSync(p, t); expect([t, reactionsCount(p)]).toEqual([t, ok]);
    }
  });
});

test("the words: plain, no ids to him, the right day, and each kind of line", () => {
  const at = Date.UTC(2026, 0, 13, 20, 12), tz = "America/New_York";                 // a Tuesday, 3:12 PM in New York
  expect(dueCause([{ at }], at + 25 * MIN, tz)).toBe("Cain hasn't answered your message from 3:12 PM, and handing it to him again didn't help");
  expect(dueCause([{ at: at + MIN }, { at }], at + 25 * HOUR, tz)).toBe("Cain hasn't answered 2 of your messages, the first from Tuesday 3:12 PM, and handing it to him again didn't help");
  expect(dueCause([{ at: at - HOUR, drill: true }, { at }], at + 25 * MIN, tz)).toContain("your message from 3:12 PM");
  expect(dueCause([{ at, drill: true }], at, tz)).toStartWith("this is a test");
  const many = Array.from({ length: 12 }, (_, i) => id(i)), open = Object.fromEntries(many.map((x) => [x, { at }]));
  const line = nudgeLine(many, open);
  expect(line.length).toBeLessThan(1000);                                              // main.ts cuts a line there
  for (const x of many) expect(line).toContain(x);
  expect(line).toContain("never do again what it asked for");
  expect(nudgeLine([id(0)], { [id(0)]: { at, drill: true } })).toStartWith(`Message ${id(0)} is the App's own alarm test`);
});

// The watch itself over the fake Discord, its files real, notice.sh a stand-in that keeps the group's state.
function watch(o: { rc?: () => number; r?: ReturnType<typeof rig> } = {}) {
  const r = o.r ?? rig(), dir = mkdtempSync(join(tmpdir(), "owed-")), notices = join(dir, "n");
  mkdirSync(notices);
  const paths = { file: join(dir, "owed.json"), drill: join(dir, "owed-drill"), notices, stuck: join(dir, "stuck.json"), session: join(dir, "discord.state") };
  writeFileSync(paths.session, `connected ${Math.floor(r.t.now / 1000) - 60}\n`);
  const told: string[][] = [], logs: string[] = [];
  const deps = {
    look: (after: string) => r.link.dmAfter(after, true), closed: (x: string) => r.link.named(x),
    notice: async (...a: string[]) => {
      told.push(a);
      const rc = o.rc?.() ?? 0;
      if (rc === 0) { if (a[0] === "tell") writeFileSync(join(notices, a[1]), `kind ${a[1]}\ncause ${a[2]}\nclear 0\n`); else unlinkSync(join(notices, "unanswered")); }
      return rc;
    },
    relay: (x: string) => r.link.relayLine(x), save: (b: string) => writeFileSync(paths.file, b), now: () => r.t.now, log: (l: string) => { logs.push(l); }, tz: "America/New_York", paths,
  };
  const w = { r, dir, paths, told, logs, owed: new Owed(deps), restart: () => { w.owed = new Owed(deps); },
    pass: async (min: number) => { for (let i = 0; i < min; i++) { r.later(MIN); await w.owed.look(); await w.owed.judge(); } },
    kept: () => JSON.parse(readFileSync(paths.file, "utf8")) as OwedFile };
  return w;
}
const lines = (w: { r: ReturnType<typeof rig> }) => w.r.relayed.filter((x) => x.includes("No answer of yours"));

describe("the watch over his DM", () => {
  test("no word of his reaches a file, a log, a line to Cain or an alarm", async () => {
    const w = watch(), m = w.r.his("zanzibar marmalade");
    await w.pass(30);
    expect(lines(w).length).toBe(1);
    expect(lines(w)[0]).toContain(m.id);
    expect(w.told.length).toBe(1);
    expect(w.told[0].slice(0, 2)).toEqual(["tell", "unanswered"]);
    const all = [...readdirSync(w.dir).filter((f) => statSync(join(w.dir, f)).isFile()).map((f) => readFileSync(join(w.dir, f), "utf8")), ...w.logs, ...w.r.logs, ...w.r.relayed, ...w.told.flat(), JSON.stringify(w.r.state())].join("\n");
    expect(all).not.toMatch(/zanzibar|marmalade/);
    // The control: his words were there to be read.
    expect(JSON.stringify(w.r.posted)).toContain("zanzibar");
  });
  test("Cain's reply that names nothing closes it, by its id in the link's record; the App's line doesn't", async () => {
    const w = watch(); w.r.his("hello");
    const line = { id: w.r.snowflake(), content: "**A notice**", components: [], author: { id: BOT } };
    w.r.posted[line.id] = line;
    await w.pass(3);
    expect(Object.keys(w.kept().open).length).toBe(1);
    await w.r.link.reply({ text: "Hello back." });
    await w.pass(40);
    expect([w.kept().open, lines(w), w.told]).toEqual([{}, [], []]);
  });
  test("a copy of a message from his site is skipped, and so is a pin of his", async () => {
    let copy = "";
    const w = watch({ r: rig({ extra: { siteSaid: (x: string) => x === copy } }) });
    copy = w.r.snowflake(); w.r.posted[copy] = { id: copy, content: "From your site: hi", components: [], author: { id: BOT } };
    (w.r.his("") as any).type = 6;
    writeFileSync(w.paths.drill, ""); utimesSync(w.paths.drill, w.r.t.now / 1000, w.r.t.now / 1000);
    await w.pass(40);
    expect([w.kept().open, w.told]).toEqual([{}, []]);
  });
  test("answered --message closes it, and the link keeps that id", async () => {
    const w = watch(), m = w.r.his("the second one");
    await w.pass(2);
    await w.r.link.answered({ item: "P900", question: "Q1", message: m.id });
    expect(w.r.link.named(m.id)).toBe(true);
    await w.pass(40);
    expect([w.kept().open, w.told]).toEqual([{}, []]);
  });
  test("the bot's own reaction closes it, someone else's doesn't", async () => {
    const w = watch(), a: any = w.r.his("a"), b: any = w.r.his("b");
    a.reactions = [{ me: true, emoji: { name: "👍" } }]; b.reactions = [{ me: false, emoji: { name: "👍" } }];
    await w.pass(2);
    expect(Object.keys(w.kept().open)).toEqual([b.id]);
    // Not when the plugin may react by itself.
    expect((await w.r.link.dmAfter(String(BigInt(a.id) - 1n), false)).some((x) => x.mine)).toBe(false);
  });
  test("more than one page is read whole, oldest first; a chat longer than that is no look at all", async () => {
    const w = watch(), first = w.r.his("first");
    for (let i = 0; i < 250; i++) { const x = w.r.snowflake(); w.r.posted[x] = { id: x, content: "", author: { id: BOT } }; }
    const last = w.r.his("last");
    await w.pass(1);
    expect(Object.keys(w.kept().open).sort()).toEqual([first.id, last.id].sort());
    for (let i = 0; i < 800; i++) { const x = w.r.snowflake(); w.r.posted[x] = { id: x, content: "", author: { id: BOT } }; }
    await expect(w.r.link.dmAfter(String(BigInt(first.id) - 1n), true)).rejects.toThrow("goes back further");
  });
  test("a restart between the line and the alarm repeats neither", async () => {
    const w = watch(); w.r.his("hello");
    await w.pass(12); w.restart(); await w.pass(18);
    expect([lines(w).length, w.told.length]).toEqual([1, 1]);
    w.restart(); await w.pass(60);
    expect([lines(w).length, w.told.length]).toEqual([1, 1]);
  });
  test("messages sent while the App was down are found once it is back", async () => {
    const w = watch(); await w.pass(1);
    w.r.later(5 * HOUR); w.r.his("while down"); w.r.later(HOUR);
    writeFileSync(w.paths.session, `connected ${Math.floor(w.r.t.now / 1000)}\n`);
    w.restart(); await w.pass(1);
    expect(lines(w).length).toBe(1);
    expect(w.told).toEqual([]);
  });
  test("a damaged list starts over from now, and the log says so", async () => {
    for (const bad of ["{ damaged", "[]", '{"v":1,"from":"x","looked":1,"open":{}}', '{"v":1,"from":"100000000000000000","looked":1,"open":{"a":{}}}']) {
      const w = watch(); w.r.his("before");
      await w.pass(1);
      w.r.later(MIN); writeFileSync(w.paths.file, bad); w.restart();
      expect(w.logs.some((l) => l.includes("damaged"))).toBe(true);
      await w.pass(1);
      expect(w.kept().open).toEqual({});
      const m = w.r.his("after"); await w.pass(1);
      expect(Object.keys(w.kept().open)).toEqual([m.id]);
    }
  });
  test("notice.sh busy: tried again in a minute, until it is kept; any other failure waits an hour", async () => {
    let rc = 75;
    const w = watch({ rc: () => rc }); w.r.his("hello");
    await w.pass(28);
    const busy = w.told.length; expect(busy).toBeGreaterThan(1);
    rc = 0; await w.pass(30);
    expect(w.told.length).toBe(busy + 1);
    const v = watch({ rc: () => 1 }); v.r.his("hello");
    await v.pass(60); expect(v.told.length).toBe(1);
    await v.pass(30); expect(v.told.length).toBe(2);
  });
  test("a line that couldn't be queued goes the next minute", async () => {
    const w = watch(); w.r.his("hello");
    await w.pass(9); w.r.relayFail.n = 1; w.r.later(MIN); await w.owed.look();
    await expect(w.owed.judge()).rejects.toThrow("EIO");
    expect(lines(w)).toEqual([]);
    await w.pass(1);
    expect(lines(w).length).toBe(1);
  });
  test("the DM can't be read: logged once, told after 20 minutes, cleared when it reads", async () => {
    const w = watch(); await w.pass(1);
    w.r.failing.add(`GET /channels/${DM}/messages`);
    await w.pass(30);
    expect(w.logs.filter((l) => l.includes("can't read his DM")).length).toBe(1);
    expect(w.told).toEqual([["tell", "unanswered", "Cain's App can't read your Discord chat, so it can't tell whether Cain has answered you"]]);
    w.r.failing.clear(); await w.pass(3);
    expect(w.told.at(-1)).toEqual(["clear", "unanswered"]);
    expect(w.told.length).toBe(2);
  });
  test("a message let go after a day is cleared with its own words", async () => {
    const w = watch(); w.r.his("hello");
    await w.pass(26 * 60);
    expect(w.told.map((x) => x.slice(0, 2))).toEqual([["tell", "unanswered"], ["clear", "unansweredold"]]);
  }, 30_000);
  test("the alarm test: one line of the App's is taken as his, once, says it is a test, and a reply ends it", async () => {
    const w = watch(); await w.pass(1);
    const put = () => { const x = w.r.snowflake(); w.r.posted[x] = { id: x, content: "Alarm test, nothing for you to do", author: { id: BOT } }; return x; };
    put(); w.r.later(MIN);                                                             // one from before it was armed isn't taken
    writeFileSync(w.paths.drill, ""); utimesSync(w.paths.drill, w.r.t.now / 1000, w.r.t.now / 1000);
    await w.pass(1); expect(existsSync(w.paths.drill)).toBe(true);
    const a = put(); await w.pass(1);
    expect([existsSync(w.paths.drill), Object.keys(w.kept().open)]).toEqual([false, [a]]);
    put(); await w.pass(30);
    expect(Object.keys(w.kept().open)).toEqual([a]);
    expect(w.r.relayed.at(-1)).toContain("alarm test");
    expect(w.told.length).toBe(1); expect(w.told[0][2]).toStartWith("this is a test");
    await w.r.link.reply({ text: "Seen.", replyTo: a }); await w.pass(2);
    expect(w.told.at(-1)).toEqual(["clear", "unanswered"]);
    // Armed and never used, it is put away after an hour.
    writeFileSync(w.paths.drill, ""); utimesSync(w.paths.drill, w.r.t.now / 1000, w.r.t.now / 1000);
    await w.pass(62); expect(existsSync(w.paths.drill)).toBe(false);
  });
});

// notice.sh itself, with a stand-in for his bot and for Home Assistant's webhook.
const NOTICE = join(import.meta.dir, "../rootfs/opt/cain/notice.sh");
const has = (c: string) => Bun.spawnSync(["bash", "-c", `command -v ${c}`]).exitCode === 0;
test.skipIf(!has("jq") || !has("sha256sum"))("notice.sh: one alarm to his bot and his phone, not again the next day, and an end that says what is true", () => {
  const ends: [string, string, string][] = [
    ["Cain hasn't answered your message from 3:12 PM, and handing it to him again didn't help", "unanswered", "Cain has caught up"],
    ["Cain hasn't answered your message from 3:12 PM, and handing it to him again didn't help", "unansweredold", "his App stopped waiting"],
    ["Cain's App can't read your Discord chat, so it can't tell whether Cain has answered you", "unanswered", "can read your Discord chat again"],
    ["this is a test of the alarm for a message without an answer, and there is nothing for you to do", "unanswered", "The alarm test is over"]];
  for (const [cause, name, end] of ends) {
    const d = mkdtempSync(join(tmpdir(), "owed-n-")), opt = join(d, "opt"), bin = join(d, "bin"), data = join(d, "data");
    for (const x of [opt, bin, data]) mkdirSync(x);
    writeFileSync(join(opt, "alert.sh"), '#!/bin/bash\nprintf "%s\\n" "${1//$\'\\n\'/ }" >> "$STUB/bot"\n', { mode: 0o755 });
    writeFileSync(join(bin, "curl"), '#!/bin/bash\ncat > /dev/null\nfor a in "$@"; do l="$a"; done\nprintf "%s\\n" "$l" >> "$STUB/ha"\n', { mode: 0o755 });
    if (!has("flock")) writeFileSync(join(bin, "flock"), "#!/bin/bash\nexit 0\n", { mode: 0o755 });
    writeFileSync(join(data, "options.json"), JSON.stringify({ notice_hook: "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6" }));
    const sh = (...a: string[]) => {
      const p = Bun.spawnSync(["bash", "-c", 'PATH="$(cd "$STUB/bin" && pwd):$PATH" exec bash "$0" "$@"', NOTICE, ...a], { env: { ...process.env, STUB: d.replaceAll("\\", "/"), NOTICE_OPT: opt.replaceAll("\\", "/"),
        NOTICE_DATA: data.replaceAll("\\", "/"), NOTICE_DAY_S: "0", NOTICE_BOOT: String(Math.floor(Date.now() / 1000)) } });
      return p.exitCode;
    };
    const got = (f: string) => (existsSync(join(d, f)) ? readFileSync(join(d, f), "utf8").trim().split("\n") : []);
    expect(sh("tell", "unanswered", cause)).toBe(0);
    expect(sh("tell", "unanswered", cause)).toBe(0);
    expect([got("bot").length, got("ha").length]).toEqual([1, 1]);
    // What the watch reads back is what it raised.
    expect(standing(join(data, "c1/notice.d"), "unanswered")).toBe(cause);
    expect(sh("clear", name)).toBe(0);
    expect(got("bot").length).toBe(2);
    expect(got("bot")[1]).toContain(end);
    expect(standing(join(data, "c1/notice.d"), "unanswered")).toBe("");
    for (const x of got("bot")) expect(x).not.toMatch(/\bP\d+\b|—|\b\d{15,}\b/);
  }
}, 60_000);
