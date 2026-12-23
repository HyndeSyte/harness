// A laptop hold that ran out goes to Cain, and a day later to the morning message (record/ran-out.ts). Every value is made up.
import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { cycle } from "../rootfs/opt/cain/record/main";
import { givenLine, morningLine, noteRanOut, ranOutPass, reviveRanOut, type RanOut } from "../rootfs/opt/cain/record/ran-out";
import { A, B, hrs, PENDING, rig } from "./rig";

// hrs(0) is Nov 11, 8:00 AM in New York.
const line = (id: string, title: string) => `| ${id} | dock | app | ${title} | Being built. |  | It shows on his site. | cain |  |  |\n`;
const SITE = `| Id | Area | Theme | Title | Status | Waits | Done | Move | Asked | Written |\n|---|---|---|---|---|---|---|---|---|---|\n${line("P33", "Clearer lamp cards")}${line("P44", "A hidden thing #private")}`;
const LAMP = morningLine(["Clearer lamp cards"]);
const hold = (holder: string, at: number, branches: string[] = []) => ({ holder, for: "secret words", branches, taken: hrs(at).toISOString(), renewed: hrs(at).toISOString() });

function world(ids = ["P33"]) {
  const w = { holds: {} as any, list: PENDING as string | null, downtime: [] as any, said: [] as string[],
    kept: noteRanOut(undefined, ids.map((id) => [id, hold(A, 0)]), PENDING) as RanOut };
  // Only what was kept, as text, goes from one round to the next, as over a restart.
  const at = (h: number) => {
    w.kept = ranOutPass(reviveRanOut(JSON.parse(JSON.stringify(w.kept))), { holds: w.holds, downtime: w.downtime, list: w.list, site: SITE, now: hrs(h), tz: "America/New_York", say: (l) => { w.said.push(l); } });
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
  expect(noteRanOut(undefined, [["P33", hold("cain", 0)], ["P06", hold(A, 0)]], PENDING)).toEqual({});
  const one = noteRanOut(undefined, [["P33", hold(A, 0)]], PENDING);
  expect(Object.keys(noteRanOut(one, [["P44", hold(B, 1)]], PENDING))).toEqual(["P33", "P44"]);
  expect(reviveRanOut({ ...one, P11: { row: 1 }, P44: null, P45: { ...one.P33, given: "x" } })).toEqual(one);
  for (const j of ["x", [one.P33], null]) expect(reviveRanOut(j)).toEqual({});
});
test("several are one line, by their names on his site; none shows the list's or the hold's words", () => {
  const { w, rounds } = world(["P11", "P33", "P44"]);
  rounds(24, 71);
  expect(w.said).toHaveLength(4);
  expect(w.said[3]).toBe(morningLine(["something on your open list", "Clearer lamp cards"]));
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
  writeFileSync(r.cfg.holds!, JSON.stringify({ ...st, ranOut: noteRanOut(undefined, [["P44", hold(A, 0)]], PENDING) }));
  to(72);
  expect(r.relayed()).toEndWith(givenLine("P44", A, []));
  expect(JSON.parse(readFileSync(r.cfg.holds!, "utf8")).ranOut.P44.given).toBe(hrs(72).toISOString());
}, 60_000);
