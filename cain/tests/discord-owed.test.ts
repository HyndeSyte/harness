// A message of his in Discord without an answer (rootfs/opt/cain/link/owed.ts, core.ts dmAfter, notice.sh unanswered).
// Every time and word here is made up.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dueCause, holdNow, judge, LOOP, lostLine, nudgeLine, Owed, type OwedFile, pluginReaction, type Seen, settle, sinceNow, standing, thumbCounts, TOLD } from "../rootfs/opt/cain/link/owed";
import { BOT, DM, HOUR, MIN, rig } from "./link-rig";

const T0 = 1_700_000_000_000;                         // a made-up day
const id = (min: number, n = 0) => String(((BigInt(T0 + min * MIN) - 1420070400000n) << 22n) + BigInt(n));
const his = (m: number, x: Partial<Seen> = {}): Seen => ({ id: id(m), at: T0 + m * MIN, who: "his", ...x });
const cain = (m: number, x: Partial<Seen> = {}): Seen => ({ id: id(m), at: T0 + m * MIN, who: "cain", ...x });
// The minutes as they pass: a look (unless the chat can't be read), then the judge.
// line: to Cain; due, blind: his phone; quiet: the line a day later about one no alarm named.
const run = (msgs: Seen[], until: number, o: { since?: number; hold?: (m: number) => "" | "told" | "healing" | "loop" | "working"; blind?: (m: number) => boolean; closed?: (id: string, m: number) => boolean } = {}) => {
  let f: OwedFile = { v: 1, from: id(-1), looked: T0, open: {} }, up: "" | "due" | "blind" = "";
  const ev: string[] = [];
  for (let m = 0; m <= until; m++) {
    const now = T0 + m * MIN;
    if (!o.blind?.(m)) f = settle(f, msgs.filter((x) => x.at <= now), { now, since: T0 + (o.since ?? -1) * MIN, closed: (x) => !!o.closed?.(x, m) });
    const j = judge(f, { now, start: T0, hold: o.hold?.(m) ?? "", up });
    f = j.f;
    if (j.nudge.length) ev.push(`line${j.nudge.length}@${m}`);
    if (j.raise) { ev.push(`${j.raise}@${m}`); up = j.raise; }
    if (up === "due") for (const r of j.due) r.told = true;
    if (j.clear) { ev.push(`${f.aged ? "old" : "clear"}@${m}`); up = ""; delete f.aged; }
    if (f.lost) { ev.push(`quiet@${m}`); delete f.lost; }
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
  test("the App's own notice, a card the link sent by itself and an earlier reply close nothing", () => {
    expect(run([his(0), cain(5, { who: "app" })], 60)).toEqual(LOUD);
    expect(run([his(0), cain(5, { who: "link" })], 60)).toEqual(LOUD);
    expect(run([cain(-0.5), his(0)], 60)).toEqual(LOUD);
  });
  test("a reply that names one closes that one only; three in a row, all closed by one that names none", () => {
    expect(run([his(0), his(1), cain(5, { ref: id(1) })], 60)).toEqual(["line1@10"]);
    expect(run([his(0), his(1), his(2), cain(5)], 60)).toEqual([]);
    expect(run([his(0), his(1), his(2)], 60)).toEqual(["line1@10", "line1@11", "line1@12", "due@25"]);   // one alarm for all
  });
  test("an answer that names nothing closes his newest messages in a row, never an older one", () => {
    // Several short ones, then one answer: none is left, also with a line of the App's among them.
    expect(run([his(0), his(1), his(1, { id: id(1, 1) }), his(4), cain(6)], 90)).toEqual([]);
    expect(run([his(0), cain(1, { who: "app" }), his(2), cain(4)], 90)).toEqual([]);
    // However slow it is, and however long the row was.
    expect(run([his(0), his(9), cain(11)], 90)).toEqual(["line1@10"]);
    expect(run([his(0), his(40), cain(41)], 90)).toEqual([...LOUD, "clear@41"]);
    // One from before Cain last said or showed something stays open, and Cain has it by id.
    expect(run([his(0), his(3), cain(4, { ref: id(3) }), cain(5)], 60)).toEqual(["line1@10"]);
    expect(run([his(0), cain(1, { who: "link", own: true }), his(2), cain(4)], 60)).toEqual(["line1@10"]);
  });
  test("a card, then an answer that names nothing: closed, whoever's card it was", () => {
    for (const own of [true, false]) expect(run([his(0), cain(3, { who: "link", own }), cain(4)], 60)).toEqual([]);
    // The link's own card or confirmation parts nothing.
    expect(run([his(0), cain(1, { who: "link" }), his(2), cain(4)], 60)).toEqual([]);
    expect(run([his(0), cain(1, { who: "link", ref: id(-9) }), cain(4)], 60)).toEqual([]);
  });
  test("an answer counts by its own time: from the session that runs now, also to a message sent while he was down", () => {
    expect(run([his(0), cain(5)], 60, { since: 3 })).toEqual([]);
    expect(run([his(0), cain(5)], 60, { since: 6 })).toEqual(["line1@10"]);
    expect(run([his(0), cain(5, { ref: id(0) })], 60, { since: 6 })).toEqual([]);
  });
  test("one he took back is off the list", () => {
    const f = settle({ v: 1, from: id(-1), looked: T0, open: {} }, [his(0), his(1)], { now: T0, since: 0 });
    expect(Object.keys(settle(f, [his(1)], { now: T0 + MIN, since: 0 }).open)).toEqual([id(1)]);
  });
});

// Every way to answer him, and every way to miss him, that the link can meet (discord-owed-proof.md has the table).
describe("his phone never says an answered message has no answer", () => {
  const phone = (ev: string[]) => ev.filter((x) => /^(due|blind)/.test(x));
  const cases: [string, Seen[], Parameters<typeof run>[2]?][] = [
    ["a reply to it, late", [his(0), cain(24, { ref: id(0) })]],
    ["an answer that names nothing, late", [his(0), cain(24)]],
    ["the last of three in a row, named", [his(0), his(1), his(2), cain(12, { ref: id(2) })]],
    ["two answers, only the second bare", [his(0), his(1), cain(5, { ref: id(1) }), cain(6)]],
    ["a question of Cain's on a card", [his(0), cain(5, { who: "link", own: true })]],
    ["a card, then his next message and its answer", [his(0), cain(1, { who: "link", own: true }), his(2), cain(4)]],
    ["bare, just before a restart of Cain's", [his(0), cain(5)], { since: 6 }],
    ["bare, the running session not known", [his(0), cain(5)], { since: Infinity }],
    ["his reply not yet in the link's record, naming another", [his(0), his(1), cain(5, { who: "app", ref: id(1) })]],
    ["bare, not in the link's record", [his(0), cain(5, { who: "app", own: true })]],
    ["a reaction that may be the plugin's", [his(0, { maybe: true })]],
    ["answered while the chat couldn't be read", [his(0), cain(20)], { blind: (m) => m >= 11 && m < 28 }],
    ["answered during a long job", [his(0), cain(90)], { hold: (m) => (m < 90 ? "working" : "") }],
  ];
  for (const [what, msgs, o] of cases) test(what, () => { expect(phone(run(msgs, 300, o))).toEqual([]); });
  test("what can't be told is told to Cain once, and to him in one quiet line a day later", () => {
    expect(run([his(0), his(1), cain(5, { ref: id(1) })], 1600)).toEqual(["line1@10", "quiet@1450"]);
    expect(lostLine(Date.UTC(2026, 0, 13, 20, 12), Date.UTC(2026, 0, 14, 20, 30), "America/New_York")).toBe("Cain's App saw no clear answer to your message from Tuesday 3:12 PM, and has stopped waiting for one.");
  });
  test("said after the alarm, it ends nothing and starts nothing; and it never keeps up an alarm about the chat", () => {
    expect(run([his(0), his(30), cain(35, { ref: id(30) })], 1600)).toEqual([...LOUD, "old@1450"]);
    expect(run([his(0), his(1), cain(5, { ref: id(1) })], 120, { blind: (m) => m >= 12 && m < 50 })).toEqual(["line1@10", "blind@31", "clear@50"]);
  });
  test("an alarm left standing for one he may have been answered on doesn't hide the next real one", () => {
    expect(run([his(0), his(30), cain(35, { ref: id(30) }), his(100)], 1600)).toEqual([...LOUD, "line1@110", "due@125", "quiet@1450", "old@1550"]);
    expect(run([his(0), his(30), cain(35, { ref: id(30) }), his(100), cain(130, { ref: id(100) })], 200)).toEqual([...LOUD, "line1@110", "due@125", "clear@130"]);
  });
  test("the alarm test isn't ended by other talk of Cain's, only by a reply to its line", () => {
    const t = his(0, { drill: true });
    expect(run([t, cain(3), cain(8, { who: "link", own: true })], 60)).toEqual(LOUD);
    expect(run([t, cain(30, { ref: id(0) })], 60)).toEqual([...LOUD, "clear@30"]);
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
  test("an alarm that comes and goes brings one more handover, never a third", () => {
    const flaps = (m: number) => (m >= 20 && m < 62 && m % 10 < 2 ? "told" as const : "" as const);
    expect(run([his(0)], 120, { hold: flaps })).toEqual(["line1@10", "line1@22", "due@76"]);
    // One that stood before the first handover takes nothing from it.
    expect(run([his(0)], 120, { hold: (m) => (m < 15 ? "told" : flaps(m)) })).toEqual(["line1@15", "line1@22", "due@76"]);
  });
  test("a quiet fresh start holds the alarm, never past 45 minutes, and leaves him his 15 after it", () => {
    expect(run([his(0)], 90, { hold: (m) => (m < 21 ? "healing" : "") })).toEqual(["line1@10", "due@35"]);
    expect(run([his(0)], 90, { hold: () => "healing" })).toEqual(["line1@10", "due@44"]);
  });
  test("a job of his longer than 25 minutes sets nothing off; one that never ends does, once the message is 2 hours old", () => {
    expect(run([his(0), cain(61)], 200, { hold: (m) => (m < 60 ? "working" : "") })).toEqual(["line1@10"]);
    expect(run([his(0)], 200, { hold: (m) => (m < 60 ? "working" : "") })).toEqual(["line1@10", "due@74"]);
    expect(run([his(0)], 200, { hold: () => "working" })).toEqual(["line1@10", "due@134"]);
    // It stands already when a job starts: said once.
    expect(run([his(0)], 200, { hold: (m) => (m >= 40 && m < 90 ? "working" : "") })).toEqual(LOUD);
  });
  test("an alarm that he keeps restarting stands for up to a day: the line still goes, and the alarm by an hour", () => {
    expect(run([his(0)], 300, { hold: () => "loop" })).toEqual(["line1@10", "due@59"]);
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
  const put = (d: string, g: string, clear = 0) => writeFileSync(join(d, g), `kind x\ncause a b\nclear ${clear}\n`);
  const places = (d: string) => ({ notices: d, stuck: join(d, "stuck.json"), hourly: join(d, "hourly.json") });
  test("an alarm stands until it is cleared; each group that explains the silence holds, the others don't", () => {
    const now = Date.now();
    for (const [groups, hold] of [[TOLD, "told"], [LOOP, "loop"], [["surfacewd", "unanswered", "usage"], ""]] as const) for (const g of groups) {
      const d = dir(), p = places(d);
      expect([holdNow(p, now), standing(d, g)]).toEqual(["", ""]);
      put(d, g); expect([g, holdNow(p, now), standing(d, g)]).toEqual([g, hold, "a b"]);
      put(d, g, 1); expect([g, holdNow(p, now)]).toEqual([g, ""]);
    }
  });
  test("every group notice.sh keeps is sorted: it explains a silence, or it is named here as one that doesn't", () => {
    const not = ["phone", "tamper", "panel", "review", "decisions", "holds", "surfaceoff", "surfacedrop", "surfaceempty", "surfacerot", "surfacelock", "surfacestale", "surfacesetup",
      "surfaceready", "surfacedry", "surfacewd", "siteanswers", "heals", "freshlock", "usage", "signinend", "unanswered"];
    const src = readFileSync(join(import.meta.dir, "../rootfs/opt/cain/notice.sh"), "utf8");
    const all = new Set([...[...src.matchAll(/^GROUPS_ALL\+?="([^"]*)"/gm)].flatMap((m) => m[1].trim().split(/\s+/)),
      ...[...src.slice(src.indexOf("group_of() {"), src.indexOf("alarm() {")).matchAll(/\) echo ([a-z]+) ;;/g)].map((m) => m[1])]);
    expect(all.size).toBeGreaterThan(30);
    expect([...TOLD, ...LOOP, ...not].sort()).toEqual([...all].sort());
  });
  test("a quiet fresh start, and a turn at work as the probe's last pass saw it", () => {
    const d = dir(), p = places(d), now = Date.now(), s = Math.floor(now / 1000);
    writeFileSync(p.stuck, JSON.stringify({ raised: "frozen", told: false }));
    expect(holdNow(p, now)).toBe("healing");
    for (const t of [JSON.stringify({ raised: "frozen", told: true }), JSON.stringify({ raised: "frozen" }), "{}", "{ damaged"]) { writeFileSync(p.stuck, t); expect(holdNow(p, now)).toBe(""); }
    const hourly = (h: object, minAgo = 0) => { writeFileSync(p.hourly, JSON.stringify(h)); utimesSync(p.hourly, s - minAgo * 60, s - minAgo * 60); return holdNow(p, now); };
    expect(hourly({ busy: s - 3000, grew: s - 60 })).toBe("working");
    expect(hourly({ busy: s - 60 })).toBe("working");
    put(d, "boots"); expect(hourly({ busy: s - 60 })).toBe("working");
    put(d, "turn"); expect(hourly({ busy: s - 8000, grew: s })).toBe("told");
    put(d, "turn", 1); put(d, "boots", 1);
    expect(hourly({ grew: s })).toBe("");                              // no turn on his screen
    // One tool call of over half an hour, his transcript still: at work, until the probe says frozen.
    expect(hourly({ busy: s - 3000, grew: s - 2500 })).toBe("working");
    writeFileSync(p.stuck, JSON.stringify({ raised: "frozen", told: true })); put(d, "stuck");
    expect(hourly({ busy: s - 3000, grew: s - 2500 })).toBe("told");
    put(d, "stuck", 1); writeFileSync(p.stuck, "{}");
    expect(hourly({ busy: s - 3000, grew: s - 60 }, 12)).toBe("");     // the probe has stopped
    writeFileSync(p.hourly, "{ damaged"); expect(holdNow(p, now)).toBe("");
  });
  test("the session's connection, and whether a reaction is Cain's: what can't be read never counts for an answer", () => {
    const d = dir(), p = join(d, "f");
    expect([sinceNow(p), pluginReaction(p)]).toEqual([Infinity, null]);
    writeFileSync(p, "connected 1700000000\n"); expect(sinceNow(p)).toBe(T0);
    for (const t of ["down 1700000000\n", "server-down 1700000000\n", "connected\n"]) { writeFileSync(p, t); expect(sinceNow(p)).toBe(Infinity); }
    for (const [t, k, thumb] of [["{}", "", true], ['{"ackReaction":""}', "", true], ['{"ackReaction":"👀"}', "👀", true], ['{"ackReaction":"👍"}', "👍", false],
      ['{"ackReaction":"<:a:1>"}', null, false], ['{"ackReaction":true}', null, false], ["[]", null, false], ["{ damaged", null, false]] as const) {
      writeFileSync(p, t); expect([t, pluginReaction(p), thumbCounts(pluginReaction(p))]).toEqual([t, k, thumb]);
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
  const line = nudgeLine(many, open, true);
  expect(line.length).toBeLessThan(1000);                                              // main.ts cuts a line there
  for (const x of many) expect(line).toContain(x);
  expect(line).toContain("never do again what it asked for");
  const reply = nudgeLine(many, open, false);
  expect([line.includes("put your thumbs up on it"), reply.includes("put your thumbs up"), reply.includes("reply with reply_to set to its id")]).toEqual([true, false, true]);
  expect(reply.length).toBeLessThan(1000);
  expect(nudgeLine([id(0)], { [id(0)]: { at, drill: true } }, true)).toStartWith(`Message ${id(0)} is the App's own alarm test`);
});

// The watch itself over the fake Discord, its files real, notice.sh a stand-in that keeps the group's state.
function watch(o: { rc?: () => number; r?: ReturnType<typeof rig>; reactions?: () => string | null } = {}) {
  const r = o.r ?? rig(), dir = mkdtempSync(join(tmpdir(), "owed-")), notices = join(dir, "n");
  mkdirSync(notices);
  const paths = { file: join(dir, "owed.json"), drill: join(dir, "owed-drill"), notices, stuck: join(dir, "stuck.json"), hourly: join(dir, "hourly.json"), session: join(dir, "discord.state") };
  writeFileSync(paths.session, `connected ${Math.floor(r.t.now / 1000) - 60}\n`);
  const told: string[][] = [], logs: string[] = [], skew = { ms: 0 };
  const deps = {
    look: (after: string, plugin: string | null) => r.link.dmAfter(after, plugin), reactions: () => (o.reactions ? o.reactions() : ""), mono: () => r.t.now - skew.ms, closed: (x: string) => r.link.named(x),
    notice: async (...a: string[]) => {
      told.push(a);
      const rc = o.rc?.() ?? 0;
      if (rc === 0 && a[0] !== "say") { if (a[0] === "tell") writeFileSync(join(notices, a[1]), `kind ${a[1]}\ncause ${a[2]}\nclear 0\n`); else unlinkSync(join(notices, "unanswered")); }
      // As notice.sh leaves it: 5 (not said yet) and 124 (stopped midway) are saved as over; 1, 2, 6 and 75 here saved nothing.
      else if (a[0] === "clear" && [5, 7, 124].includes(rc)) writeFileSync(join(notices, "unanswered"), "kind unanswered\ncause x\nclear 1\n");
      return rc;
    },
    relay: (x: string) => r.link.relayLine(x), save: (b: string) => writeFileSync(paths.file, b), now: () => r.t.now, log: (l: string) => { logs.push(l); }, tz: "America/New_York", paths,
  };
  const w = { r, dir, paths, skew, told, logs, owed: new Owed(deps), restart: () => { w.owed = new Owed(deps); },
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
  test("a bot line that isn't on record is Cain's unless the App marked it as its own", async () => {
    for (const [flags, phone] of [[0, 0], [4, 1], [4100, 1]] as const) {
      const w = watch(); w.r.his("hello");
      const x = w.r.snowflake(); w.r.posted[x] = { id: x, content: "Hi.", flags, components: [], author: { id: BOT } };
      await w.pass(40); expect([flags, w.told.length, lines(w).length]).toEqual([flags, phone, 1]);
    }
    // The App's own sender does mark it, loud or quiet.
    expect(readFileSync(join(import.meta.dir, "../rootfs/opt/cain/alert.sh"), "utf8")).toMatch(/^flags=4; \[ "\$\{2:-\}" = quiet \] && flags=4100$/m);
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
  test("answered --message closes it, also when his tap had closed the question; one that is refused doesn't", async () => {
    const w = watch(), early = w.r.his("before it");
    await w.r.link.ask({ text: "Want me to draft it?", options: ["Draft it"], item: "P900", question: "Q1" });
    const m = w.r.his("the second one");
    await w.pass(2);
    await expect(w.r.link.answered({ item: "P900", question: "Q1", message: early.id })).rejects.toThrow("came before");
    expect([w.r.link.named(early.id), w.r.link.named(m.id)]).toEqual([false, false]);
    expect((await w.r.link.answered({ item: "P900", question: "Q1", message: m.id })).status).toBe("closed");
    const again = w.r.his("yes, that one");
    expect((await w.r.link.answered({ item: "P900", question: "Q1", message: again.id })).status).toBe("none open");
    expect([w.r.link.named(m.id), w.r.link.named(again.id)]).toEqual([true, true]);
    await w.pass(40);
    expect(Object.keys(w.kept().open)).toEqual([early.id]);
  });
  test("the bot's own reaction closes it, someone else's doesn't", async () => {
    const w = watch(), a: any = w.r.his("a"), b: any = w.r.his("b");
    a.reactions = [{ me: true, emoji: { name: "👍" } }]; b.reactions = [{ me: false, emoji: { name: "👍" } }];
    await w.pass(2);
    expect(Object.keys(w.kept().open)).toEqual([b.id]);
    // Not the one the plugin puts on by itself; when that can't be read, it may be.
    const seen = async (plugin: string | null) => (await w.r.link.dmAfter(String(BigInt(a.id) - 1n), plugin)).seen.filter((x) => x.id === a.id).map((x) => [x.mine, x.maybe])[0];
    expect([await seen("👍"), await seen("👀"), await seen(null)]).toEqual([[undefined, undefined], [true, undefined], [undefined, true]]);
  });
  test("a card Cain asked for is told from one the link sent by itself, and his phone stays quiet after it", async () => {
    const w = watch(), m = w.r.his("can you book the plumber");
    await w.r.link.ask({ text: "Tuesday or Friday?", options: ["Tuesday", "Friday"], item: "none" });
    const notice = w.r.snowflake(); w.r.posted[notice] = { id: notice, content: "", flags: 4100, components: [], author: { id: BOT } };
    const seen = async () => (await w.r.link.dmAfter(m.id, "")).seen.map((x) => [x.who, x.own]).sort();
    expect(await seen()).toEqual([["app", undefined], ["link", true]]);
    await w.pass(60); expect([w.told, lines(w).length]).toEqual([[], 1]);
  });
  test("more than one page is read whole, oldest first", async () => {
    const w = watch(), first = w.r.his("first");
    for (let i = 0; i < 250; i++) { const x = w.r.snowflake(); w.r.posted[x] = { id: x, content: "", author: { id: BOT } }; }
    const last = w.r.his("last");
    await w.pass(1);
    expect(Object.keys(w.kept().open).sort()).toEqual([first.id, last.id].sort());
  });
  test("over 1000 messages: it goes on from the newest page, says so once, and never says he answered", async () => {
    const w = watch(); w.r.his("first");
    await w.pass(27);
    expect(w.told.map((x) => x[0])).toEqual(["tell"]);
    for (let i = 0; i < 1100; i++) { const x = w.r.snowflake(); w.r.posted[x] = { id: x, content: "", author: { id: BOT } }; }
    const last = w.r.his("last");
    await w.pass(5);
    expect(w.logs.filter((l) => l.includes("over 1000 messages")).length).toBe(1);
    expect(w.logs.some((l) => l.includes("can't read his DM"))).toBe(false);
    expect(Object.keys(w.kept().open)).toEqual([last.id]);
    expect(w.told.at(-1)).toEqual(["clear", "unansweredold"]);
    // One no alarm had named gets its own quiet line.
    const v = watch(); v.r.his("first"); await v.pass(3);
    for (let i = 0; i < 1100; i++) { const x = v.r.snowflake(); v.r.posted[x] = { id: x, content: "", author: { id: BOT } }; }
    await v.pass(5); expect(v.told.map((x) => [x[0], x[2]])).toEqual([["say", "quiet"]]);
  });
  test("the line to Cain and the check agree: a thumbs up is asked for only where it closes the message", async () => {
    let plugin = "👍";
    const w = watch({ reactions: () => plugin }), m: any = w.r.his("thanks");
    await w.pass(10);
    expect(lines(w)[0]).toContain("a thumbs up doesn't count");
    m.reactions = [{ me: true, emoji: { name: "👍" } }];
    await w.pass(2); expect(Object.keys(w.kept().open)).toEqual([m.id]);
    plugin = ""; await w.pass(1); expect(w.kept().open).toEqual({});
    w.r.his("thanks again"); await w.pass(10);
    expect(lines(w)[1]).toContain("put your thumbs up on it");
  });
  test("a clock that jumps, forward or back, brings no alarm at once; the real wait still ends in one", async () => {
    for (const jump of [6 * HOUR, -6 * HOUR]) {
      const w = watch(); await w.pass(1);
      w.r.t.now += jump; w.skew.ms += jump; await w.pass(2);
      expect([w.told, w.logs.filter((l) => l.includes("the clock jumped")).length]).toEqual([[], 1]);
      const v = watch(); v.r.his("hello"); await v.pass(12);
      v.r.t.now += 6 * HOUR; v.skew.ms += 6 * HOUR; await v.pass(3);
      expect([v.told, lines(v).length]).toEqual([[], 1]);
      await v.pass(15); expect(v.told.length).toBe(1);
      // The chat can't be read when it jumps.
      const u = watch(); await u.pass(1); u.r.failing.add(`GET /channels/${DM}/messages`);
      u.r.t.now += jump; u.skew.ms += jump; await u.pass(15); expect(u.told).toEqual([]);
      await u.pass(10); expect(u.told.length).toBe(1);
    }
  });
  test("back after hours down, a message he was handed before gets its 15 minutes anew", async () => {
    const w = watch(); w.r.his("hello"); await w.pass(12);
    w.r.later(5 * HOUR); w.restart(); await w.pass(5);
    expect(w.told).toEqual([]);
    await w.pass(12); expect([w.told.length, lines(w).length]).toEqual([1, 1]);
  });
  test("the list is written when it changes, not every minute", async () => {
    const w = watch(); w.r.his("hello"); await w.pass(1);
    const was = readFileSync(w.paths.file, "utf8"); await w.pass(5);
    expect(readFileSync(w.paths.file, "utf8")).toBe(was);
  });
  test("a restart between the line and the alarm repeats neither", async () => {
    const w = watch(); w.r.his("hello");
    await w.pass(12); w.restart(); await w.pass(18);
    expect([lines(w).length, w.told.length]).toEqual([1, 1]);
    w.restart(); await w.pass(60);
    expect([lines(w).length, w.told.length]).toEqual([1, 1]);
  });
  test("a link that restarts every few minutes still raises the alarm, about a message and about the chat", async () => {
    for (const every of [4, 9, 14]) {
      const w = watch(); w.r.his("hello");
      const v = watch(); await v.pass(1); v.r.failing.add(`GET /channels/${DM}/messages`);
      for (let m = 0; m < 60; m += every) { await w.pass(every); w.restart(); await v.pass(every); v.restart(); }
      expect([every, lines(w).length, w.told.map((x) => x[0]), v.told.map((x) => x[0])]).toEqual([every, 1, ["tell"], ["tell"]]);
    }
    // Down each time the wait runs out: put off once, not for good.
    const w = watch(); w.r.his("hello"); await w.pass(12);
    for (let i = 0; i < 2; i++) { w.r.later(16 * MIN); w.restart(); await w.pass(2); }
    expect(w.told.length).toBe(1);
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
    await v.pass(30); v.r.failing.add(`GET /channels/${DM}/messages`); await v.pass(2); v.r.failing.clear();   // a look that fails doesn't shorten it
    await v.pass(28); expect(v.told.length).toBe(1);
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
  test("the end of an alarm about the chat never says a message was let go, and one let go meanwhile isn't lost", async () => {
    const w = watch(); await w.pass(1);
    w.r.failing.add(`GET /channels/${DM}/messages`); await w.pass(25);
    (w.owed as any).f.aged = w.r.t.now;
    w.r.failing.clear(); await w.pass(2);
    expect(w.told.map((x) => [x[0], x[0] === "say" || x[1]])).toEqual([["tell", "unanswered"], ["clear", "unanswered"], ["say", true]]);
    expect([w.kept().aged, w.kept().lost]).toEqual([undefined, undefined]);
    // A look lets one go while notice.sh is still at work on the end.
    let during = () => {};
    const v = watch({ rc: () => { during(); return 0; } }), m = v.r.his("hello");
    await v.pass(27); await v.r.link.reply({ text: "Hi.", replyTo: m.id });
    during = () => { during = () => {}; (v.owed as any).f = { ...(v.owed as any).f, lost: 5 }; };
    await v.pass(1);
    expect(v.told.slice(1).map((x) => x[0])).toEqual(["clear", "say"]);
  });
  test("while another alarm or a job holds the wait, the list isn't written each minute, and the wait still starts anew after it", async () => {
    for (const hold of ["stop", "boots"]) {
      const w = watch(); w.r.his("hello"); await w.pass(12);
      writeFileSync(join(w.paths.notices, hold), "kind x\ncause a b\nclear 0\n");
      await w.pass(13);                                                                  // the second handover after the first is over
      if (hold === "stop") { unlinkSync(join(w.paths.notices, hold)); await w.pass(2); writeFileSync(join(w.paths.notices, hold), "kind x\ncause a b\nclear 0\n"); await w.pass(2); }
      const was = readFileSync(w.paths.file, "utf8"); await w.pass(10);
      expect([hold, readFileSync(w.paths.file, "utf8") === was]).toEqual([hold, true]);
      w.restart(); await w.pass(5); unlinkSync(join(w.paths.notices, hold));
      await w.pass(13); expect([hold, w.told]).toEqual([hold, []]);
      await w.pass(3); expect([hold, w.told.length]).toEqual([hold, 1]);
    }
  });
  test("the quiet line a day later goes once; one that didn't get through is tried again in an hour", async () => {
    let rc = 1;
    const w = watch({ rc: () => rc }); w.r.his("one"); const b = w.r.his("two");
    await w.r.link.reply({ text: "Hi.", replyTo: b.id });
    await w.pass(24 * 60 + 12);
    expect(w.told.map((x) => x[0])).toEqual(["say"]);
    w.restart(); rc = 0; await w.pass(3); expect(w.told.length).toBe(2);
    await w.pass(90); expect([w.told.length, w.kept().lost, lines(w).length]).toEqual([2, undefined, 1]);
  }, 30_000);
  test("an answer in the last minute before the line or the alarm stops it: neither goes on an old look", async () => {
    for (const min of [9, 24]) {
      // Seen without an answer at that minute; answered before the judge, which comes ahead of the next look.
      const w = watch(); w.r.his("hello"); await w.pass(min); w.r.later(MIN); await w.owed.look();
      await w.r.link.reply({ text: "Hi." });
      w.r.later(MIN); await w.owed.judge();
      expect([min, w.told, lines(w).length]).toEqual([min, [], min === 9 ? 0 : 1]);
      // Nor when that look fails: it can't tell then.
      const v = watch(); v.r.his("hello"); await v.pass(min); v.r.later(MIN); await v.owed.look();
      v.r.failing.add(`GET /channels/${DM}/messages`); v.r.later(MIN); await v.owed.judge();
      expect([min, v.told, lines(v).length]).toEqual([min, [], min === 9 ? 0 : 1]);
    }
  });
  test("a look under way is shared, so an old one never undoes a newer", async () => {
    const w = watch(); w.r.his("hello");
    const a = w.owed.look(); expect(w.owed.look()).toBe(a); await a;
    const b = w.owed.look(); expect(b).not.toBe(a); await b;
  });
  test("a kept list and a clock that went back or on: a wait of 15 minutes from the start, put off once", async () => {
    for (const held of [false, true]) for (const [jump, late] of [[-6 * HOUR, undefined], [6 * HOUR, true]] as const) {
      const w = watch(), m = w.r.his("hello"); await w.pass(12);
      const f = w.kept(); if (held) { f.open[m.id].held = true; writeFileSync(w.paths.file, JSON.stringify(f)); }
      w.r.t.now += jump; w.restart();
      const r = () => w.kept().open[m.id];
      expect([jump, r().nudged, r().late, r().held]).toEqual([jump, w.r.t.now, late, undefined]);
      // Restarted again before its first look: not put off again.
      const first = w.r.t.now; w.r.later(16 * MIN); w.restart();
      if (late) expect(r().nudged).toBe(first);
    }
    // A wait that starts afresh may be put off once again.
    for (const alarm of ["boots", "stop"]) {
      const w = watch(), m = w.r.his("hello"); await w.pass(12); w.r.later(16 * MIN); w.restart();
      expect(w.kept().open[m.id].late).toBe(true);
      writeFileSync(join(w.paths.notices, alarm), "kind x\ncause a b\nclear 0\n"); await w.pass(1);
      expect([alarm, w.kept().open[m.id].late]).toEqual([alarm, undefined]);
    }
  });
  test("a message let go after a day is cleared with its own words", async () => {
    const w = watch(); w.r.his("hello");
    await w.pass(26 * 60);
    expect(w.told.map((x) => x.slice(0, 2))).toEqual([["tell", "unanswered"], ["clear", "unansweredold"]]);
  }, 30_000);
  test("an all-clear that didn't go through is asked for again, in the same words, until it did, then never again", async () => {
    for (const bad of [1, 2, 5, 6, 7, 75, 124]) for (const old of [false, true]) {
      let rc = 0;
      const w = watch({ rc: () => rc }), m = w.r.his("hello"), words = old ? "unansweredold" : "unanswered";
      await w.pass(27); expect(w.told.length).toBe(1);
      rc = bad;
      if (old) { const f = w.kept(); f.open[m.id].nudged = w.r.t.now - 25 * HOUR; writeFileSync(w.paths.file, JSON.stringify(f)); w.restart(); (w.owed as any).f.open[m.id].nudged = w.r.t.now - 25 * HOUR; }
      else await w.r.link.reply({ text: "Hi.", replyTo: m.id });
      await w.pass(1); expect([bad, w.told.slice(1)]).toEqual([bad, [["clear", words]]]);
      w.restart();                                                                      // still owed after a restart
      rc = 0; await w.pass(30);
      expect([bad, w.told.slice(1), w.kept().aged, w.kept().ending]).toEqual([bad, [["clear", words], ["clear", words]], undefined, undefined]);
    }
  }, 30_000);
  test("1 with the alarm down is over: Home Assistant's part is notice.sh's own to finish", async () => {
    let rc = 0;
    const w = watch({ rc: () => { if (rc) writeFileSync(join(w.paths.notices, "unanswered"), "kind unanswered\ncause x\nclear 1\n"); return rc; } }), m = w.r.his("hello");
    await w.pass(27); rc = 1;
    await w.r.link.reply({ text: "Hi.", replyTo: m.id }); await w.pass(30);
    expect(w.told.map((x) => x[0])).toEqual(["tell", "clear"]);
  });
  test("the log names each message the alarm is about once, by id and time, with none of his words", async () => {
    const raised = (w: { logs: string[] }) => w.logs.filter((l) => l.startsWith("alarm raised"));
    let rc = 75;
    const w = watch({ rc: () => rc }), sent = [w.r.his("zanzibar marmalade"), w.r.his("quince and saffron")];
    await w.pass(27); expect([w.told.length > 0, raised(w)]).toEqual([true, []]);        // busy: nothing was raised yet
    const busy = w.told.length;
    rc = 1; await w.pass(130);                                                           // not kept: asked for again each hour
    expect(w.told.length - busy).toBe(3);
    const time = "\\d{4}-\\d\\d-\\d\\dT[\\d:.]+Z";
    expect(raised(w).length).toBe(2);
    sent.forEach((m, i) => expect(raised(w)[i]).toMatch(new RegExp(`^alarm raised at ${time}: no answer to his message ${m.id} of ${time}$`)));
    rc = 0; w.restart(); await w.pass(90);
    expect(raised(w).length).toBe(2);                                                    // nor again after a restart
    expect(w.logs.join("\n")).not.toMatch(/zanzibar|marmalade|quince|saffron/);
    // One that comes due while the alarm stands is named too, once.
    const n = w.r.his("nutmeg"); await w.pass(60);
    expect(w.logs.filter((l) => l.startsWith("alarm still up at ") && l.includes(`his message ${n.id} of `)).length).toBe(1);
    expect(raised(w).length).toBe(2);
    // The chat unread raises the same alarm, about no message.
    const v = watch(); await v.pass(1); v.r.failing.add(`GET /channels/${DM}/messages`); await v.pass(30);
    expect([v.told.length, raised(v)]).toEqual([1, []]);
  });
  test("a new alarm replaces an all-clear still owed, and its own end is said once", async () => {
    let rc = 0;
    const w = watch({ rc: () => rc }), m = w.r.his("hello");
    await w.pass(27); rc = 5;
    await w.r.link.reply({ text: "Hi.", replyTo: m.id });
    const n = w.r.his("and this?"); await w.pass(24); rc = 0;
    const before = w.told.length; await w.pass(1);
    expect([before > 1, w.told.slice(before).map((x) => x[0])]).toEqual([true, ["tell"]]);
    await w.pass(20); expect(w.told.length).toBe(before + 1);
    await w.r.link.reply({ text: "Yes.", replyTo: n.id }); await w.pass(20);
    expect(w.told.slice(before).map((x) => x.slice(0, 2))).toEqual([["tell", "unanswered"], ["clear", "unanswered"]]);
  });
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
    expect(w.logs.filter((l) => l.startsWith("alarm raised") && l.includes(`the alarm test's line ${a} `)).length).toBe(1);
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
    ["Cain hasn't answered your message from 3:12 PM, and handing it to him again didn't help", "unansweredold", "has stopped waiting for one"],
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
