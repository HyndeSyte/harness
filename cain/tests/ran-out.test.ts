// A laptop hold that ran out goes to Cain, and a day later to the morning message (record/ran-out.ts). Every value is made up.
import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { cycle } from "../rootfs/opt/cain/record/main";
import { givenLine, morningLine, MORNING_HEAD, MORNING_TAIL, noteRanOut, ranOutPass, reviveRanOut, UNKNOWN, type Entry, type RanOut, type Unsaved } from "../rootfs/opt/cain/record/ran-out";
import { A, B, hrs, PENDING, rig } from "./rig";

// hrs(0) is Nov 11, 8:00 AM in New York.
const SEEN = "a".repeat(40);   // a made-up record commit
const line = (id: string, title: string) => `| ${id} | dock | app | ${title} | Being built. |  | It shows on his site. | cain |  |  |\n`;
const SITE = `| Id | Area | Theme | Title | Status | Waits | Done | Move | Asked | Written |\n|---|---|---|---|---|---|---|---|---|---|\n${line("P33", "Clearer lamp cards")}${line("P44", "A hidden thing #private")}`;
const LAMP = morningLine(["Clearer lamp cards"]);
const hold = (holder: string, at: number, branches: string[] = []) => ({ holder, for: "secret words", branches, taken: hrs(at).toISOString(), renewed: hrs(at).toISOString() });

function world(ids = ["P33"], list: string | null = PENDING) {
  const w = { holds: {} as any, list: PENDING as string | null, downtime: [] as any, said: [] as string[], tries: 0, saves: 0,
    failSay: (_l: string) => false, failSave: false as boolean | ((n: number) => boolean), unsaved: new Map() as Unsaved, logs: [] as string[],
    changed: (_id: string, _e: Entry): boolean | null => false,
    disk: JSON.stringify(noteRanOut(undefined, ids.map((id) => [id, hold(A, 0)]), list, hrs(24), list === null ? SEEN : null)),
    get kept(): RanOut { return JSON.parse(w.disk); } };
  // Only what was saved, as text, goes from one round to the next, as over a restart (the memory of what was told
  // and not saved stays, as it does while the keeper runs).
  const at = (h: number) => {
    ranOutPass(reviveRanOut(JSON.parse(w.disk), (m) => w.logs.push(m)).entries, { holds: w.holds, downtime: w.downtime, list: w.list, site: SITE, now: hrs(h), tz: "America/New_York",
      unsaved: w.unsaved, changedAfter: (id, e) => w.changed(id, e),
      say: (l) => { w.tries++; if (w.failSay(l)) return false; w.said.push(l); return true; },
      save: (k) => { w.saves++; if (typeof w.failSave === "function" ? w.failSave(w.saves) : w.failSave) return false; w.disk = JSON.stringify(k); return true; } });
  };
  const rounds = (from: number, to: number) => { for (let h = from; h < to; h += 1 / 4) at(h); return w.said; };
  return { w, at, rounds };
}
const GIVEN = givenLine("P33", A, []);

test("Cain gets it once, at once; the owner one line in the second morning after, never at another hour", () => {
  const { w, at, rounds } = world();
  expect(rounds(24, 70.5)).toEqual([GIVEN]);               // 6:30 AM the day after next comes a full day after 8 AM
  at(70.5);
  expect(w.said).toEqual([GIVEN, LAMP]);
  expect(rounds(70.75, 200)).toHaveLength(2);
  expect(w.kept).toEqual({});
});
test("the morning is missed: the next one has it", () => {
  const { w, at } = world();
  at(24); at(71.1); expect(w.said).toHaveLength(1);        // 7:06 AM
  at(95); expect(w.said).toEqual([GIVEN, LAMP]);
});
test("taken up, sent on, its row changed or done: the owner hears nothing", () => {
  for (const f of [(w: any) => { w.holds.P33 = hold("cain", 30); }, (w: any) => { w.holds.P33 = hold(B, 30); },
    (w: any) => { w.list = PENDING.replace("The laptop session holds", "Waits on a part;"); }, (w: any) => { w.list = PENDING.replace(/\| P33 .*\n/, ""); }]) {
    const { w, at, rounds } = world();
    at(24); f(w); at(30); w.holds = {}; w.list = PENDING;
    expect(rounds(30, 120)).toEqual([GIVEN]);
  }
});
test("taken again before Cain was told: he isn't; time the App was down gives him his full day", () => {
  const a = world(); a.w.holds.P33 = hold(A, 24);
  expect(a.rounds(24, 100)).toEqual([]);
  const b = world(); b.at(24); b.w.downtime = [[hrs(25).toISOString(), hrs(60).toISOString()]];
  expect(b.rounds(60, 90)).toHaveLength(1);
  expect(b.rounds(90, 120)).toHaveLength(2);
});
test("the list can't be read: nothing is said or dropped", () => {
  const { w, rounds } = world(), kept = w.kept;
  w.list = null; expect(rounds(24, 30)).toEqual([]);
  expect(w.kept).toEqual(kept);
});
test("only laptop holds on open items; what isn't an entry is left out when read back", () => {
  expect(noteRanOut(undefined, [["P33", hold("cain", 0)], ["P06", hold(A, 0)]], PENDING, hrs(24))).toEqual({});
  const one = noteRanOut(undefined, [["P33", hold(A, 0)]], PENDING, hrs(24));
  expect(Object.keys(noteRanOut(one, [["P44", hold(B, 1)]], PENDING, hrs(25)))).toEqual(["P33", "P44"]);
  const logs: string[] = [], log = (m: string) => logs.push(m);
  expect(reviveRanOut({ ...one, P11: { row: 1 }, P44: null, P45: { ...one.P33, given: "x" } }, log)).toEqual({ entries: one, dropped: 3 });
  // Every value that goes into a line is checked as it is read back.
  const bad = { "P1 x": one.P33, "../P2": one.P33, P46: { ...one.P33, was: "cain" }, P47: { ...one.P33, was: "laptop:" },
    P48: { ...one.P33, was: "dane: take it" }, P49: { ...one.P33, branches: ["main"] }, P50: { ...one.P33, branches: [7] },
    P51: { ...one.P33, branches: ["claude/a b"] }, P52: { ...one.P33, branches: "claude/x" }, P53: { ...one.P33, row: "not a hash" },
    P54: { ...one.P33, at: undefined }, P55: { ...one.P33, at: "soon" }, P56: { ...one.P33, row: UNKNOWN, seen: "HEAD" } };
  expect(reviveRanOut({ ...one, ...bad }, log)).toEqual({ entries: one, dropped: Object.keys(bad).length });
  expect(logs).toHaveLength(3 + Object.keys(bad).length);
  expect(logs.join("\n")).not.toContain("P1 x");
  expect(logs.join("\n")).not.toContain("../P2");
  expect(logs.join("\n")).not.toContain("dane");
  const odd = { P33: { ...one.P33, row: UNKNOWN, seen: SEEN, branches: ["claude/lamp-2", "feature/x.y"], given: hrs(1).toISOString() } };
  expect(reviveRanOut(odd, log)).toEqual({ entries: odd, dropped: 0 });
  for (const j of ["x", [one.P33], null]) expect(reviveRanOut(j)).toEqual({ entries: {}, dropped: 0 });
});
test("several are one line, by their names on his site; none shows the list's or the hold's words", () => {
  const { w, rounds } = world(["P11", "P33", "P44"]);
  rounds(24, 71);
  expect(w.said.slice(0, 3)).toEqual([givenLine("P11", A, []), GIVEN, givenLine("P44", A, [])]);
  // Three items, two without a title the site shows (P11 isn't on his site, P44's is private): the one line names
  // the third and counts the two, word for word.
  const head = `For his next morning message, one small line under Needs you, as it is: "-# Stopped on your laptop, and not picked up yet: `;
  const tail = `." No push and no other message about it.`;
  expect(w.said).toHaveLength(4);
  expect(w.said[3]).toBe(head + ["Clearer lamp cards", "2 other things on your open list"].join("; ") + tail);
  expect(w.said.join()).not.toMatch(/secret|Calendar|private/);
});
test("with the real keeper: the hold runs out, Cain's line names the laptop and its branch, once over restarts", () => {
  const r = rig({ "state/PENDING.md": PENDING, "state/surface.md": SITE }), to = (h: number) => { r.running(hrs(h)); cycle(r.cfg); };
  r.inbox(["1.json", { id: "lap-take-1", from: A, ops: [{ op: "take", item: "P33", for: "x", branches: ["claude/lamp"] }] }]);
  cycle(r.cfg); to(23.9);
  expect(r.relayed()).toBe("");
  to(24.1);
  expect(r.holds()).toEqual({});
  const said = givenLine("P33", A, ["claude/lamp"]);
  expect(said).toContain("Held on the laptop: it may have work there that was never pushed");
  expect(r.relayed()).toBe(said);
  to(24.2); to(71);
  expect(r.relayed()).toBe(`${said} / ${LAMP}`);
  to(71.05);
  expect(r.relayed()).toBe(`${said} / ${LAMP}`);
  // A stop after the round was saved and before Cain got his line: the next round gives it.
  const st = r.kept();
  writeFileSync(r.cfg.holds!, JSON.stringify({ ...st, ranOut: noteRanOut(undefined, [["P44", hold(A, 0)]], PENDING, hrs(24)) }));
  to(72);
  expect(r.relayed()).toEndWith(givenLine("P44", A, []));
  expect(JSON.parse(readFileSync(r.cfg.holds!, "utf8")).ranOut.P44.given).toBe(hrs(72).toISOString());
}, 60_000);

test("the list can't be read when the hold runs out: kept with its row unknown, Cain told once when it can be read", () => {
  const { w, at, rounds } = world(["P33"], null);
  expect(w.kept.P33.row).toBe(UNKNOWN);
  w.list = null; expect(rounds(24, 30)).toEqual([]);
  w.list = PENDING; at(30);
  expect(w.said).toEqual([GIVEN]);
  expect(w.kept.P33.row).not.toBe(UNKNOWN);
  expect(rounds(30.25, 70.5)).toEqual([GIVEN]);   // told at 2 PM: a full day later, then the next 6:30 AM
  at(70.5);
  expect(w.said).toEqual([GIVEN, LAMP]);
  // Gone from the list, or held again, by the time it can be read: nothing.
  const gone = world(["P33"], null); gone.w.list = PENDING.replace(/\| P33 .*\n/, "");
  expect(gone.rounds(24, 100)).toEqual([]); expect(gone.w.kept).toEqual({});
  const held = world(["P33"], null); held.w.holds.P33 = hold(B, 23);
  expect(held.rounds(24, 30)).toEqual([]); expect(held.w.kept).toEqual({});
});
test("a relay that keeps failing holds only its own line: the first is told once and saved before the second", () => {
  for (const fail of [(l: string) => l.startsWith("P44"), (l: string) => { if (l.startsWith("P44")) throw new Error("no relay"); return false; }]) {
    const { w, rounds } = world(["P33", "P44"]);
    w.failSay = fail;
    expect(rounds(24, 30)).toEqual([GIVEN]);
    expect(w.tries).toBeGreaterThan(20);
    expect(w.kept.P33.given).toBe(hrs(24).toISOString());
    expect(w.kept.P44.given).toBeUndefined();
    w.failSay = () => false;
    expect(rounds(30, 40)).toEqual([GIVEN, givenLine("P44", A, [])]);
  }
});
test("a relay that fails, then works: told once, given set only when it went", () => {
  const { w, at, rounds } = world();
  let n = 0; w.failSay = () => ++n <= 3;
  at(24); at(24.25); at(24.5);
  expect(w.said).toEqual([]); expect(w.kept.P33.given).toBeUndefined();
  at(24.75);
  expect(w.said).toEqual([GIVEN]); expect(w.kept.P33.given).toBe(hrs(24.75).toISOString());
  expect(rounds(25, 70)).toEqual([GIVEN]);
  // The morning line, failing once: tried again the next round, told once, and only then the entry goes.
  n = 0; w.failSay = () => ++n <= 1;
  at(70.75); expect(w.said).toHaveLength(1); expect(Object.keys(w.kept)).toEqual(["P33"]);
  at(71); expect(w.said).toEqual([GIVEN, LAMP]); expect(w.kept).toEqual({});
});
test("a save that keeps failing: no line is told again while it fails, and progress is kept once it works", () => {
  const { w, at, rounds } = world(["P33", "P44"]);
  w.failSave = true;
  expect(rounds(24, 30)).toEqual([GIVEN]);   // the first save failed: nothing more this round, and P33 not again
  expect(w.kept.P33.given).toBeUndefined();
  expect(w.unsaved.size).toBe(1);
  w.failSave = false; at(30);
  expect(w.kept.P33.given).toBe(hrs(24).toISOString());
  expect(w.said).toEqual([GIVEN, givenLine("P44", A, [])]);
  expect(w.unsaved.size).toBe(0);
  // The morning line, with saves failing: told once, the entries stay on disk until a save works.
  w.failSave = true;
  expect(rounds(30.25, 72)).toEqual([GIVEN, givenLine("P44", A, []), morningLine(["Clearer lamp cards", null])]);
  expect(Object.keys(w.kept)).toEqual(["P33", "P44"]);
  w.failSave = false; at(72);
  expect(w.kept).toEqual({});
  expect(rounds(72.25, 120)).toHaveLength(3);
});
test("the morning line, word for word: its head, the parts joined, its tail; no name in its fixed words", () => {
  const head = `For his next morning message, one small line under Needs you, as it is: "-# Stopped on your laptop, and not picked up yet: `;
  const tail = `." No push and no other message about it.`;
  expect([MORNING_HEAD, MORNING_TAIL]).toEqual([head, tail]);
  expect(head + tail).not.toMatch(/Dane/);
  expect(morningLine(["Clearer lamp cards"])).toBe(`${head}Clearer lamp cards${tail}`);
  expect(morningLine(["Clearer lamp cards", "Quieter nights", "Clearer lamp cards"])).toBe(`${head}Clearer lamp cards (2 items); Quieter nights${tail}`);
  expect(morningLine(["Quieter nights", null])).toBe(`${head}Quieter nights; 1 other thing on your open list${tail}`);
  expect(morningLine([null])).toBe(`${head}something on your open list${tail}`);
  expect(morningLine([null, null, null])).toBe(`${head}3 things on your open list${tail}`);
});
test("with the real keeper: the list can't be read when the hold runs out; Cain is told once it can be", () => {
  const r = rig({ "state/PENDING.md": PENDING, "state/surface.md": SITE }), to = (h: number) => { r.running(hrs(h)); cycle(r.cfg); };
  r.inbox(["1.json", { id: "lap-take-1", from: A, ops: [{ op: "take", item: "P33", for: "x", branches: ["claude/lamp"] }] }]);
  cycle(r.cfg); to(23.8);
  r.pull(); r.g("rm", "--quiet", "state/PENDING.md"); r.g("commit", "--quiet", "-m", "gone"); r.g("push", "--quiet", "origin", "HEAD:main");
  to(24.1);
  expect(r.holds()).toEqual({});
  expect(r.relayed()).toBe("");
  expect(r.kept().ranOut.P33.row).toBe(UNKNOWN);
  r.pull(); writeFileSync(`${r.seed}/state/PENDING.md`, PENDING); r.g("add", "-A"); r.g("commit", "--quiet", "-m", "back"); r.g("push", "--quiet", "origin", "HEAD:main");
  to(24.2); to(24.3);
  expect(r.relayed()).toBe(givenLine("P33", A, ["claude/lamp"]));
}, 60_000);

// Round 2 of the review.
test("unsaved lines are matched to the entry as last saved: two settle together, the second's save keeps failing; each told once, and a new lapse is told", () => {
  const { w, at, rounds } = world(["P33", "P44"], null);
  w.list = PENDING;
  w.failSave = (n) => n >= 2;   // the save after P33's line works; every save after it fails
  at(30);
  expect(w.said).toEqual([GIVEN, givenLine("P44", A, [])]);
  expect(w.kept.P33.given).toBe(hrs(30).toISOString());
  expect(w.kept.P44.row).not.toBe(UNKNOWN);   // settled on the disk by that first save
  expect(w.kept.P44.given).toBeUndefined();
  expect(rounds(30.25, 40)).toHaveLength(2);    // no line told again while saves fail
  // A new lapse for the same item (another session took it and went quiet in its turn): the old marker isn't used.
  w.disk = JSON.stringify({ ...w.kept, P44: noteRanOut(undefined, [["P44", hold(B, 40)]], PENDING, hrs(64)).P44 });
  at(64.25);
  expect(w.said).toEqual([GIVEN, givenLine("P44", A, []), givenLine("P44", B, [])]);
  w.failSave = false;
  expect(rounds(64.5, 70)).toHaveLength(3);
  expect(w.kept.P44.given).toBe(hrs(64.25).toISOString());
});
test("a restart before a told line is saved, while saves keep failing, repeats that line once", () => {
  const { w, rounds } = world();
  w.failSave = true;
  expect(rounds(24, 30)).toEqual([GIVEN]);
  w.unsaved = new Map();   // a restart: the memory of what was told and not saved is gone
  expect(rounds(30, 40)).toEqual([GIVEN, GIVEN]);
  w.failSave = false;
  expect(rounds(40, 60)).toEqual([GIVEN, GIVEN]);
  expect(w.kept.P33.given).toBe(hrs(30).toISOString());
});
test("an unknown row that changed after the lapse is dropped when it settles; history that can't be read waits", () => {
  const { w, at } = world(["P33"], null);
  expect(w.kept.P33.seen).toBe(SEEN);
  w.list = PENDING; w.changed = () => null;
  at(30); expect(w.said).toEqual([]); expect(w.kept.P33.row).toBe(UNKNOWN);
  w.changed = (id, e) => id === "P33" && e.seen === SEEN;
  at(31); expect(w.said).toEqual([]); expect(w.kept).toEqual({});
});
const lapsed = () => {
  const r = rig({ "state/PENDING.md": PENDING, "state/surface.md": SITE }), to = (h: number) => { r.running(hrs(h)); cycle(r.cfg); };
  r.inbox(["1.json", { id: "lap-take-1", from: A, ops: [{ op: "take", item: "P33", for: "x", branches: ["claude/lamp"] }] }]);
  cycle(r.cfg);
  return { r, to };
};
test("with the real keeper: a relay that fails without throwing is no success; the line is told once it goes", () => {
  const { r, to } = lapsed(), queue = r.cfg.relay;
  to(23.9);
  r.cfg.relay = "/dev/null";   // takes every line and keeps none, and never throws
  to(24.1); to(24.2);
  expect(r.holds()).toEqual({});
  expect(r.kept().ranOut.P33.given).toBeUndefined();
  r.cfg.relay = queue;
  to(24.3); to(24.4);
  expect(r.relayed()).toBe(givenLine("P33", A, ["claude/lamp"]));
  expect(r.kept().ranOut.P33.given).toBe(hrs(24.3).toISOString());
}, 60_000);
test("with the real keeper: the list unreadable at the lapse and its row changed after it: dropped, nothing told", () => {
  const { r, to } = lapsed();
  to(23.8);
  r.pull(); r.g("rm", "--quiet", "state/PENDING.md"); r.g("commit", "--quiet", "-m", "gone"); r.g("push", "--quiet", "origin", "HEAD:main");
  to(24.1);
  expect(r.kept().ranOut.P33.row).toBe(UNKNOWN);
  expect(r.kept().ranOut.P33.seen).toMatch(/^[0-9a-f]{40}$/);
  const changed = PENDING.replace("The laptop session holds", "Waits on a part;");
  expect(changed).not.toBe(PENDING);
  r.pull(); writeFileSync(`${r.seed}/state/PENDING.md`, changed); r.g("add", "-A"); r.g("commit", "--quiet", "-m", "back, changed"); r.g("push", "--quiet", "origin", "HEAD:main");
  to(24.2); to(24.3); to(71);
  expect(r.relayed()).toBe("");
  expect(r.kept().ranOut).toEqual({});
}, 60_000);
test("with the real keeper: a malformed entry is dropped and saved off the disk once, even when the round then fails", () => {
  const r = rig({ "state/PENDING.md": PENDING, "state/surface.md": SITE });
  r.inbox(["1.json", { id: "lap-take-1", from: A, ops: [{ op: "take", item: "P33", for: "x", branches: ["claude/lamp"] }] }]);
  cycle(r.cfg);
  const good = noteRanOut(undefined, [["P44", hold(A, 0)]], PENDING, hrs(0));
  writeFileSync(r.cfg.holds!, JSON.stringify({ ...r.kept(), ranOut: { ...good, P45: { row: "not a hash" } } }));
  r.inbox(["2.json", { id: "lap-take-2", from: B, ops: [{ op: "take", item: "P44", for: "y", branches: [] }] }]);
  writeFileSync(`${r.remote}/hooks/pre-receive`, "#!/bin/sh\nexit 1\n", { mode: 0o755 });   // every push refused from now on
  expect(cycle(r.cfg).ok).toBe(false);
  expect(r.kept().ranOut).toEqual(good);
}, 60_000);
