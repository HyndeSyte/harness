// Snapshot version 4 (shared/v4.ts; surface/README.md, The plain lines): the exporter's items and theme
// counts from state/surface.md, its privacy gates on the plain cells, the shape every reader checks, the
// signer's run-time gate, the command line, and the nightly lines check.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { sign } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isLine, itemProblem, READ_VERSIONS, signedBytes, SNAPSHOT_VERSION, themesProblem, toBase64, wellFormed } from "../shared/canonical";
import { instant } from "../shared/instant";
import { keyList, verifySnapshot } from "../shared/snapshot";
import { ITEM_FIELDS, SIGNED_FIELDS_V4, SNAPSHOT_VERSION_4, THEMES, TITLE_MAX, LINE_MAX } from "../shared/v4";
import { statSync } from "node:fs";
import {
  buildSnapshot,
  checkSigned,
  diskSource,
  gateForSigning,
  keyIdOfPrivate,
  makeKeyPair,
  makePolicy,
  MATCH_SPAN,
  parseRowSeen,
  privateKey,
  rowSeenText,
  signSnapshot,
  withKeyId,
  type RowSeen,
} from "./lib";
import { main, ROW_SEEN } from "./index";
import { linesCheck } from "./tools/lines-check";

const FIX = join(import.meta.dir, "fixtures");
const PLAIN = join(FIX, "plain");
const TERMS = join(FIX, "private-terms.txt");
const CONFIG = join(FIX, "exporter.json");
const NOW = new Date("2026-12-03T12:00:00Z");
const policy = makePolicy(readFileSync(TERMS, "utf8"), JSON.parse(readFileSync(CONFIG, "utf8")));
const key = makeKeyPair();
const pk = privateKey(key.privatePem);
const built = buildSnapshot(PLAIN, policy, NOW);
const snap = built.snapshot;
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

const OPEN_HEAD = "| ID | Item | Who | Next step | Waits for | Done when | Since |\n|----|------|-----|-----------|-----------|-----------|-------|\n";
const LINE_HEAD = "| Id | Area | Theme | Title | Status | Waits | Done | Move | Asked | Written |\n|----|------|-------|-------|--------|-------|------|------|-------|---------|\n";
// A record in a temporary folder: these open rows, and these plain lines (none: no surface.md).
function record(rows: string[], lines?: string[]): string {
  const dir = mkdtempSync(join(tmpdir(), "surface-v4-"));
  mkdirSync(join(dir, "state"), { recursive: true });
  writeFileSync(join(dir, "state", "PENDING.md"), "# Pending\n\n" + OPEN_HEAD + rows.join("\n") + "\n");
  if (lines) writeFileSync(join(dir, "state", "surface.md"), "# Surface\n\n" + LINE_HEAD + lines.join("\n") + "\n");
  return dir;
}
const row = (id: string, item = "Tidy the shed.", who = "Cain", waits = "", since = "2026-11-20") => `| ${id} | ${item} | ${who} | Sort it. | ${waits} | Done. | ${since} |`;
const line = (id: string, o: Partial<Record<"area" | "theme" | "title" | "status" | "waits" | "done" | "move" | "asked" | "written", string>> = {}) =>
  `| ${id} | ${o.area ?? "home"} | ${o.theme ?? ""} | ${o.title ?? "Tidy the shed"} | ${o.status ?? "The shelves are drafted."} | ${o.waits ?? ""} | ${o.done ?? "Shelves are up."} | ${o.move ?? "cain"} | ${o.asked ?? ""} | ${o.written ?? "2026-12-01T10:00:00Z"} |`;
const one = (rows: string[], lines?: string[]) => buildSnapshot(record(rows, lines), policy, NOW);

describe("version 4 from the record", () => {
  test("the version and the readers' versions", () => {
    expect(SNAPSHOT_VERSION).toBe(4);
    expect(READ_VERSIONS).toEqual([3, 4, 5, 6, 7, 8]);
    // One version 4 constant (shared/v4.ts): canonical's version, the builder's and the dispatch's.
    expect(SNAPSHOT_VERSION).toBe(SNAPSHOT_VERSION_4);
    expect(snap.version).toBe(SNAPSHOT_VERSION_4);
    expect(signSnapshot(snap, pk, policy).version).toBe(SNAPSHOT_VERSION_4);
    expect(Object.keys(snap).sort()).toEqual(SIGNED_FIELDS_V4.filter((k) => k !== "key_id").sort());
    for (const t of snap.items) expect(Object.keys(t).sort()).toEqual([...ITEM_FIELDS].sort());
  });

  test("items in the app's order: Move (you, cain, queued, parked), then last moved newest first", () => {
    expect(snap.items.map((t) => [t.id, t.move])).toEqual([
      ["P204", "you"],
      ["P205", "cain"],
      ["P211", "cain"],
      ["P206", "queued"],
      ["P209", "parked"],
      ["P201", "parked"],
    ]);
  });

  test("the fixture: a fresh line over a row naming the owner keeps its Move; a stale one is forced to you", () => {
    const byId = Object.fromEntries(snap.items.map((t) => [t.id, t]));
    // P201: Who is the owner, Since Nov 20, its line (Dec 1) fresh and parked: parked.
    expect(byId.P201).toMatchObject({ since: "2026-11-20T00:00:00.000Z", fresh: true, move: "parked" });
    // P204: Waits for names the owner, Since Dec 2, after its line (Dec 1, queued): stale, forced to you.
    expect(byId.P204).toMatchObject({ since: "2026-12-02T00:00:00.000Z", fresh: false, move: "you" });
  });

  test("a fresh line's Move is the answer; a stale one is forced to you when the row waits on the owner", () => {
    // Dec 3 ("TWENTY things needs me"): rows whose Waits said "Robin, only if he wants" showed as asks.
    const move = (who: string, waits: string, since: string, m: string) => one([row("P1", "Tidy the shed.", who, waits, since)], [line("P1", { move: m })]).snapshot.items[0].move;
    // Fresh (written Dec 1, the row last moved Nov 20): the line decides, whoever the row names.
    expect(move("Robin", "", "2026-11-20", "cain")).toBe("cain");
    expect(move("Cain", "Robin, only if he wants it", "2026-11-20", "parked")).toBe("parked");
    // Stale (the row moved Dec 2, after the line): the row waiting on him wins.
    expect(move("Robin", "", "2026-12-02", "cain")).toBe("you");
    expect(move("Cain", "Robin's OK on the layout", "2026-12-02", "queued")).toBe("you");
    // Stale but not waiting on him: still the line's.
    expect(move("Cain", "", "2026-12-02", "queued")).toBe("queued");
  });

  test("since, last moved, asked and fresh", () => {
    const byId = Object.fromEntries(snap.items.map((t) => [t.id, t]));
    expect(byId.P205).toMatchObject({
      since: "2026-11-21T00:00:00.000Z",
      last_moved: "2026-11-30T08:00:00.000Z", // its holder took it (the renewal an hour later is no move)
      asked: "2026-11-20T00:00:00.000Z", // "Nov 20", placed in the year of made_at
      fresh: true,
    });
    // P206 moved (a note) after its line was written: stale, still shown.
    expect(byId.P206).toMatchObject({ last_moved: "2026-12-02T09:00:00.000Z", fresh: false });
    expect(built.stale).toBe(2);
    expect(byId.P201.asked).toBeNull();
  });

  test("the assistant's own work is counted by theme, every theme listed, zero counts included", () => {
    expect(snap.themes).toEqual([
      { theme: "installs", count: 2, paused: 1 },
      { theme: "checks", count: 1, paused: 0 },
      { theme: "calendars", count: 0, paused: 0 },
      { theme: "discord", count: 0, paused: 0 },
      { theme: "app", count: 0, paused: 0 },
      { theme: "other", count: 0, paused: 0 },
    ]);
    expect(snap.items.map((t) => t.id)).not.toContain("P202");
    expect(built.themed).toBe(3);
  });

  test("the counts: left out, skipped (with a warning), with no line yet; a line for a closed item is ignored", () => {
    // Left out: P208 (the private marker) and P210 (a private term in its line). P211, a money row,
    // is shown (the owner's decision of Dec 3: his money and health items show on his signed-in site).
    expect([snap.excluded_rows, snap.skipped_rows, snap.unwritten_rows]).toEqual([2, 1, 1]);
    expect(built.leftOut.term).toBe(1);
    expect(built.warnings).toHaveLength(1);
    expect(built.warnings[0]).toMatch(/PENDING\.md:\d+: row skipped, no valid Since time$/);
    expect(JSON.stringify(snap)).not.toContain("P299");
  });

  test("nothing from the open list's own cells is sent", () => {
    const text = JSON.stringify(snap);
    for (const w of ["Juniper", "R-013", "projects/home", "vet", "Pick a latch from", "Robin", "#private", "media server"]) expect([w, text.includes(w)]).toEqual([w, false]);
  });

  test("without state/surface.md every open row is unwritten; a file with no table refuses", () => {
    const b = one([row("P1"), row("P2")]);
    expect([b.snapshot.items.length, b.snapshot.unwritten_rows]).toEqual([0, 2]);
    const dir = record([row("P1")], []);
    writeFileSync(join(dir, "state", "surface.md"), "no table here\n");
    expect(() => buildSnapshot(dir, policy, NOW)).toThrow(/state\/surface\.md has no table/);
  });

  test("an id on more than one open row (any case): every copy skipped before the join and any theme count, the rows named, never their text", () => {
    const b = one(
      [row("P1", "Secret shed plan."), row("p1", "Other shed plan."), row("P2")],
      [line("P1", { area: "dock", theme: "installs", title: "Nightly install" }), line("P2")],
    );
    expect([b.snapshot.skipped_rows, b.snapshot.excluded_rows, b.snapshot.unwritten_rows]).toEqual([2, 0, 0]);
    expect(b.snapshot.items.map((t) => t.id)).toEqual(["P2"]);
    expect(b.snapshot.themes.every((t) => t.count === 0)).toBe(true);
    expect(b.themed).toBe(0);
    expect(b.warnings).toHaveLength(2);
    expect(b.warnings[0]).toMatch(/PENDING\.md:5: row skipped, its id is on more than one open row \(rows 5, 6\)$/);
    expect(b.warnings[1]).toMatch(/PENDING\.md:6: row skipped, its id is on more than one open row \(rows 5, 6\)$/);
    for (const w of b.warnings) expect(w).not.toMatch(/shed|Nightly/);
  });

  test("more than one plain lines table refuses the export, naming the file only", () => {
    const dir = record([row("P1")], [line("P1", { title: "Hidden shed title" })]);
    const text = readFileSync(join(dir, "state", "surface.md"), "utf8");
    writeFileSync(join(dir, "state", "surface.md"), text + "\n" + LINE_HEAD + line("P1", { title: "Another shed title" }) + "\n");
    let msg = "";
    try {
      buildSnapshot(dir, policy, NOW);
    } catch (e) {
      msg = e instanceof Error ? e.message : String(e);
    }
    expect(msg).toMatch(/^state\/surface\.md has more than one table/);
    expect(msg).not.toMatch(/shed|P1/);
    expect(() => linesCheck(dir, NOW.getTime())).toThrow(/state\/surface\.md has more than one table/);
  });

  test("a themed dock line whose open row waits on the owner is sent as an item, Move you, once the line is stale", () => {
    // Fresh: the line's judgment stands, a count.
    const f = one([row("P1", "Approve the install.", "Robin")], [line("P1", { area: "dock", theme: "installs", title: "Approve the install", move: "cain" })]);
    expect([f.snapshot.items.length, f.snapshot.themes[0].count]).toEqual([0, 1]);
    const b = one([row("P1", "Approve the install.", "Robin", "", "2026-12-02")], [line("P1", { area: "dock", theme: "installs", title: "Approve the install", move: "cain" })]);
    expect(b.snapshot.items.map((t) => [t.id, t.area, t.move, t.title])).toEqual([["P1", "dock", "you", "Approve the install"]]);
    expect(b.snapshot.themes.every((t) => t.count === 0)).toBe(true);
    expect(b.themed).toBe(0);
    // A fresh themed dock line whose own Move is you is an item too, Move you, not a count.
    const y = one([row("P1", "Approve the install.")], [line("P1", { area: "dock", theme: "installs", title: "Approve the install", move: "you" })]);
    expect(y.snapshot.items.map((t) => [t.id, t.move, t.fresh])).toEqual([["P1", "you", true]]);
    expect([y.snapshot.themes.every((t) => t.count === 0), y.themed]).toEqual([true, 0]);
    // Not waiting on him: still a theme count.
    const c = one([row("P1", "Approve the install.")], [line("P1", { area: "dock", theme: "installs", title: "Approve the install" })]);
    expect([c.snapshot.items.length, c.snapshot.themes[0].count]).toEqual([0, 1]);
  });

  test("a line that can't be read is skipped with a warning: lengths, fixed words, Theme's place, Asked, twice", () => {
    const cases: [string, string | string[]][] = [
      ["a title over 60 characters", line("P1", { title: "x".repeat(TITLE_MAX + 1) })],
      ["a status over 160 characters", line("P1", { status: "y".repeat(LINE_MAX + 1) })],
      ["an empty done", line("P1", { done: "" })],
      ["a Move off the list", line("P1", { move: "soon" })],
      ["an Area off the list", line("P1", { area: "garden" })],
      ["a Theme off the list", line("P1", { area: "dock", theme: "builds" })],
      ["a Theme outside dock", line("P1", { area: "home", theme: "checks" })],
      ["a Theme with an Asked", line("P1", { area: "dock", theme: "checks", asked: "Nov 20" })],
      ["an Asked that isn't a day", line("P1", { area: "dock", asked: "last week" })],
      ["two lines", [line("P1"), line("P1", { title: "Again" })]],
    ];
    for (const [what, l] of cases) {
      const b = one([row("P1")], Array.isArray(l) ? l : [l]);
      expect([what, b.snapshot.items.length, b.snapshot.skipped_rows, b.warnings.length]).toEqual([what, 0, 1, 1]);
    }
    // At the limits, it is sent.
    const ok = one([row("P1")], [line("P1", { title: "x".repeat(TITLE_MAX), status: "y".repeat(LINE_MAX) })]);
    expect(ok.snapshot.items).toHaveLength(1);
  });

  test("an unreadable Written shows the item as not fresh", () => {
    expect(one([row("P1")], [line("P1", { written: "" })]).snapshot.items[0].fresh).toBe(false);
    expect(one([row("P1")], [line("P1", { written: "soon" })]).snapshot.items[0].fresh).toBe(false);
  });

  test("a dock item he asked for is an item; a dock line with neither Theme nor Asked is an item too", () => {
    const b = one([row("P1"), row("P2")], [line("P1", { area: "dock", asked: "2026-11-15" }), line("P2", { area: "dock" })]);
    expect(b.snapshot.items.map((t) => [t.id, t.asked])).toEqual([["P1", "2026-11-15T00:00:00.000Z"], ["P2", null]]);
  });
});

describe("version 4: an edit to a row's Who or Waits for makes its line stale (the exporter's state)", () => {
  // Robin is the owner (the fixture config). The line is parked, written Dec 1; the row's Since is Nov 20.
  const DEC2 = new Date("2026-12-02T12:00:00Z");
  const runAt = (rec: string, at: Date, seen: RowSeen | null) => buildSnapshot(rec, policy, at, null, diskSource(rec), seen);
  const edit = (rec: string, rows: string[]) => writeFileSync(join(rec, "state", "PENDING.md"), "# Pending\n\n" + OPEN_HEAD + rows.join("\n") + "\n");
  const parked = [line("P1", { move: "parked" })];
  // The first run (Dec 2) on `before`, then `after` written in, then a run at NOW with that state.
  const twoRuns = (before: string, after: string) => {
    const rec = record([before], parked);
    const first = runAt(rec, DEC2, {});
    edit(rec, [after]);
    return { first, second: runAt(rec, NOW, first.seen) };
  };

  test("a Who-only edit after Written forces you", () => {
    const { second } = twoRuns(row("P1", "Tidy the shed.", "Cain"), row("P1", "Tidy the shed.", "Robin"));
    expect(second.snapshot.items[0]).toMatchObject({ move: "you", fresh: false, last_moved: NOW.toISOString() });
    expect(second.seen!.P1.changed).toBe(true);
  });

  test("a Waits-only edit after Written forces you", () => {
    const { second } = twoRuns(row("P1", "Tidy the shed.", "Cain", ""), row("P1", "Tidy the shed.", "Cain", "Robin's OK on the layout"));
    expect(second.snapshot.items[0]).toMatchObject({ move: "you", fresh: false, last_moved: NOW.toISOString() });
  });

  test("an unchanged row keeps the line's Move: an intentional parked line stays parked", () => {
    const r = row("P1", "Tidy the shed.", "Cain", "Robin, only if he wants");
    const { first, second } = twoRuns(r, r);
    expect(second.snapshot.items[0]).toMatchObject({ move: "parked", fresh: true, last_moved: "2026-11-20T00:00:00.000Z" });
    // The sighting is kept as it was: the time it first saw these values, not a change.
    expect(second.seen).toEqual(first.seen);
    expect(first.seen!.P1).toMatchObject({ seen: DEC2.toISOString(), changed: false });
  });

  test("a line written after the change is fresh again, and keeps its Move", () => {
    const rec = record([row("P1", "Tidy the shed.", "Cain")], parked);
    const first = runAt(rec, new Date("2026-11-29T00:00:00Z"), {});
    edit(rec, [row("P1", "Tidy the shed.", "Robin")]);
    // Seen changed Nov 30, before the line's Written (Dec 1): the next runs keep that time.
    const second = runAt(rec, new Date("2026-11-30T00:00:00Z"), first.seen);
    const third = runAt(rec, NOW, second.seen);
    expect(third.seen!.P1).toEqual({ ...second.seen!.P1, seen: "2026-11-30T00:00:00.000Z", changed: true });
    expect(third.snapshot.items[0]).toMatchObject({ move: "parked", fresh: true, last_moved: "2026-11-30T00:00:00.000Z" });
  });

  test("the first run changes nothing: every row is a first sighting, no time counts", () => {
    const rec = record([row("P1", "Tidy the shed.", "Robin"), row("P2", "Tidy.", "Cain", "Robin, only if he wants")], [line("P1", { move: "parked" }), line("P2", { move: "queued" })]);
    const first = runAt(rec, NOW, {});
    expect(first.snapshot).toEqual(runAt(rec, NOW, null).snapshot);
    expect(first.snapshot.items.map((t) => [t.id, t.move, t.fresh])).toEqual([["P2", "queued", true], ["P1", "parked", true]]);
    expect(Object.values(first.seen!).map((e) => e.changed)).toEqual([false, false]);
    // The fixture record too.
    expect(buildSnapshot(PLAIN, policy, NOW, null, diskSource(PLAIN), {}).snapshot).toEqual(snap);
  });

  test("lost state changes nothing: an edit before it was lost is a first sighting after", () => {
    const rec = record([row("P1", "Tidy the shed.", "Cain")], parked);
    runAt(rec, DEC2, {});
    edit(rec, [row("P1", "Tidy the shed.", "Robin")]);
    for (const lost of [{}, parseRowSeen(undefined), parseRowSeen("not json"), parseRowSeen('{"rows":{"P1":{"who":1}}}')]) {
      const b = runAt(rec, NOW, lost);
      expect(b.snapshot.items[0]).toMatchObject({ move: "parked", fresh: true });
      expect(b.seen!.P1.changed).toBe(false);
    }
  });

  test("the state keeps open rows only, by digest, never a cell's text", () => {
    const { second } = twoRuns(row("P1", "Tidy the shed.", "Cain", "Morgan's reply"), row("P1", "Tidy the shed.", "Robin", "Morgan's reply"));
    const text = rowSeenText(second.seen!);
    expect(text).not.toMatch(/Robin|Morgan|Cain/);
    expect(parseRowSeen(text)).toEqual(second.seen!);
    const rec = record([row("P1"), row("P2")], [line("P1"), line("P2")]);
    const s1 = runAt(rec, DEC2, {}).seen!;
    edit(rec, [row("P2")]);
    expect(Object.keys(runAt(rec, NOW, s1).seen!)).toEqual(["P2"]);
  });
});

describe("version 4 privacy: the plain cells skip the rewrite, never the exclusion gates", () => {
  const sent = (rows: string[], lines: string[]) => one(rows, lines).snapshot;

  test("the plain text is sent as written: no name replacement, no proper-noun gate, no word list", () => {
    const s = sent([row("P1")], [line("P1", { title: "Zorblat the Kestrel shed", status: "The neighbour has the key." })]);
    expect([s.items[0].title, s.items[0].status]).toEqual(["Zorblat the Kestrel shed", "The neighbour has the key."]);
  });

  test("a configured name in a plain cell leaves the row out (the rewrite is gone, the name still never leaves)", () => {
    // The config names Morgan Vale, and Robin as the owner: any part, any case or accent.
    for (const text of ["Morgan has the key.", "Ask VALE first.", "For Rōbin to sign.", "Robin's call."]) {
      const s = sent([row("P1")], [line("P1", { status: text })]);
      expect([text, s.items.length, s.excluded_rows]).toEqual([text, 0, 1]);
    }
    // In the open row only (its Who, say), it is text that is never sent.
    expect(sent([row("P1", "Tidy the shed.", "Morgan Vale")], [line("P1")]).items).toHaveLength(1);
    // The role words are not names.
    expect(sent([row("P1")], [line("P1", { status: "The owner has the key." })]).items).toHaveLength(1);
  });

  test("the private marker: on the open row, or in the line", () => {
    expect(sent([row("P1", "Tidy the shed. #private")], [line("P1")]).excluded_rows).toBe(1);
    expect(sent([row("P1")], [line("P1", { status: "Nothing here. #private" })]).excluded_rows).toBe(1);
    // Marked private and no line: left out, not unwritten.
    expect(sent([row("P1", "Tidy. #private")]).excluded_rows).toBe(1);
  });

  test("a private term in any plain cell leaves the row out; in the open row only, it is still sent", () => {
    for (const k of ["title", "status", "waits", "done"] as const) {
      const s = sent([row("P1")], [line("P1", { [k]: "Ask Juniper first" })]);
      expect([k, s.items.length, s.excluded_rows]).toEqual([k, 0, 1]);
    }
    const s = sent([row("P1", "Ask Juniper about the shed.")], [line("P1")]);
    expect([s.items.length, s.excluded_rows]).toEqual([1, 0]);
    // A term as an expression, and in another form (full-width letters), is caught in a plain cell too.
    expect(sent([row("P1")], [line("P1", { status: "A surprises list." })]).excluded_rows).toBe(1);
    expect(sent([row("P1")], [line("P1", { status: "Ask ｊｕｎｉｐｅｒ." })]).excluded_rows).toBe(1);
  });

  // The owner's decision of Dec 3: his money and health items show on his signed-in site. No gate asks
  // what a row is about: the generic money and health stems apply to neither the plain cells nor the open row.
  test("a money or health topic is shown: in a plain cell, and over an open row that names one", () => {
    for (const [open, cells] of [
      ["Tidy the shed.", { title: "Student loan plan" }],
      ["Call the bank about the card.", { title: "Student loan plan", status: "The plan is drafted." }],
      ["Ring the clinic.", { title: "The patient portal", status: "Your patient portal is locked." }],
      ["Book the dentist.", { title: "The dentist visit", done: "Teeth cleaned." }],
      ["Pay the $40 vet bill.", { title: "The vet visit" }],
    ] as const) {
      const s = sent([row("P1", open)], [line("P1", cells)]);
      expect([open, s.items.length, s.excluded_rows]).toEqual([open, 1, 0]);
    }
    expect(sent([row("P1")], [line("P1", { status: "Your patient portal is locked." })]).items[0].status).toBe("Your patient portal is locked.");
  });

  test("in a plain cell, an amount, an account number, a long number or an added stem leaves the row out", () => {
    for (const cells of [
      { status: "It came to $40." },
      { title: "Student loan, 40 dollars" },
      { waits: "The acct number" },
      { status: "Reference 88812345." },
      // The config's own added stem (exclude_stems: lawyer).
      { title: "Ask the lawyer" },
    ]) {
      const s = sent([row("P1")], [line("P1", cells)]);
      expect([cells, s.items.length, s.excluded_rows]).toEqual([cells, 0, 1]);
    }
    // In the open row only, none of them leaves it out: that text is never sent.
    for (const open of ["Return the $40 drill.", "Shelf kit 88812345.", "Call the lawyer.", "The acct number."])
      expect([open, sent([row("P1", open)], [line("P1")]).items.length]).toEqual([open, 1]);
  });

  test("a cell too long to match whole, in the open row, leaves the row out with a warning", () => {
    const b = one([row("P1", "x".repeat(MATCH_SPAN + 1))], [line("P1")]);
    expect([b.snapshot.excluded_rows, b.warnings.length]).toEqual([1, 1]);
    expect(b.warnings[0]).toMatch(/longer than 4000 characters/);
  });

  test("a row counted by theme sends no text: a stem or a term in its open row doesn't stop the count", () => {
    const s = sent([row("P1", "Nightly check of the card scanner, ask Juniper.")], [line("P1", { area: "dock", theme: "checks", title: "Nightly check" })]);
    expect([s.excluded_rows, s.themes[1]]).toEqual([0, { theme: "checks", count: 1, paused: 0 }]);
    // The private marker still leaves it out.
    expect(sent([row("P1", "Nightly. #private")], [line("P1", { area: "dock", theme: "checks" })]).themes[1].count).toBe(0);
  });

  test("the private marker on the line: as written or in its normal form, in any cell, before the item or theme branch", () => {
    // Zero-width split, in a themed row's Title: left out, not counted.
    const t = sent([row("P1")], [line("P1", { area: "dock", theme: "checks", title: "Nightly #pri\u200bvate check" })]);
    expect([t.excluded_rows, t.themes[1].count]).toEqual([1, 0]);
    // Full-width, in an item's Status.
    const i = sent([row("P1")], [line("P1", { status: "Nothing here ＃ｐｒｉｖａｔｅ." })]);
    expect([i.excluded_rows, i.items.length]).toEqual([1, 0]);
    // In metadata cells: Written (a soft hyphen inside), Asked (full-width: left out, not skipped), Theme.
    for (const cells of [{ written: "#pri\u00advate" }, { asked: "＃private" }, { area: "dock", theme: "#pri\u200bvate" }]) {
      const s = sent([row("P1")], [line("P1", cells)]);
      expect([cells, s.excluded_rows, s.skipped_rows, s.items.length]).toEqual([cells, 1, 0, 0]);
    }
  });

  test("plain cells are put in the one normal form", () => {
    const s = sent([row("P1")], [line("P1", { title: "Ｔｉｄｙ the​ shed" })]);
    expect(s.items[0].title).toBe("Tidy the shed");
  });
});

describe("version 4: the shape every reader checks", () => {
  const signed = signSnapshot(snap, pk, policy);
  const resign = (v: Record<string, unknown>) => {
    const { sig: _s, ...rest } = v;
    return { ...rest, sig: toBase64(new Uint8Array(sign(null, signedBytes(rest), pk))) };
  };

  test("a signed version 4 is well formed and verifies", async () => {
    expect(wellFormed(signed)).toBe(true);
    expect(await verifySnapshot(signed, await keyList(key.publicEntry))).toBe(true);
  });

  test("every malformed shape is refused before the signature, signed or not", async () => {
    const keys = await keyList(key.publicEntry);
    const bad: [string, (s: ReturnType<typeof clone<typeof signed>> & Record<string, unknown>) => void][] = [
      ["a title over 60", (s) => void (s.items[0].title = "x".repeat(61))],
      ["an empty status", (s) => void (s.items[0].status = "")],
      ["a waits over 160", (s) => void (s.items[0].waits = "w".repeat(161))],
      ["a move off the list", (s) => void ((s.items[0] as Record<string, unknown>).move = "soon")],
      ["an area off the list", (s) => void ((s.items[0] as Record<string, unknown>).area = "garden")],
      ["asked not a time", (s) => void (s.items[0].asked = "Nov 20")],
      ["since not a time", (s) => void (s.items[0].since = "2026-11-22")],
      ["fresh not a boolean", (s) => void ((s.items[0] as Record<string, unknown>).fresh = "true")],
      ["an id not a code", (s) => void (s.items[0].id = "shed")],
      ["a field outside an item", (s) => void ((s.items[0] as Record<string, unknown>).note = "x")],
      ["a missing item field", (s) => void delete (s.items[0] as Partial<(typeof s.items)[0]>).done],
      ["themes out of order", (s) => void s.themes.reverse()],
      ["a theme missing", (s) => void s.themes.pop()],
      ["paused over count", (s) => void (s.themes[0].paused = s.themes[0].count + 1)],
      ["a negative count", (s) => void (s.themes[2].count = -1)],
      ["no unwritten_rows", (s) => void delete (s as Record<string, unknown>).unwritten_rows],
      ["threads on version 4", (s) => void ((s as Record<string, unknown>).threads = [])],
      ["a control character", (s) => void (s.items[0].title = "Tidy\nthe shed")],
    ];
    for (const [what, f] of bad) {
      const s = clone(signed) as ReturnType<typeof clone<typeof signed>> & Record<string, unknown>;
      f(s);
      expect([what, wellFormed(s)]).toEqual([what, false]);
      // Signed in that shape, it still doesn't verify.
      expect([what, await verifySnapshot(resign(s), keys)]).toEqual([what, false]);
    }
  });

  test("the shape's helpers", () => {
    expect(isLine("x".repeat(60), 60)).toBe(true);
    expect(isLine("😀".repeat(60), 60)).toBe(true); // code points, not UTF-16 units
    expect(isLine(" padded", 60)).toBe(false);
    expect(itemProblem(signed.items[0])).toBeNull();
    expect(themesProblem(signed.themes)).toBeNull();
    expect(themesProblem(THEMES.map((theme) => ({ theme, count: 0, paused: 0 })))).toBeNull();
  });
});

describe("version 4: the signer's run-time gate", () => {
  const kid = keyIdOfPrivate(pk);
  const gated = () => clone(withKeyId(snap, kid)) as ReturnType<typeof withKeyId> & Record<string, unknown> & { items: Record<string, unknown>[]; themes: Record<string, unknown>[] };
  const refusal = (v: unknown) => {
    try {
      checkSigned(v, policy);
      return null;
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  };

  test("the built snapshot passes and signing verifies; the copy signed is the gate's", async () => {
    expect(refusal(gated())).toBeNull();
    const g = gateForSigning(snap, kid, policy);
    expect(Object.isFrozen(g)).toBe(true);
    expect(await verifySnapshot(signSnapshot(snap, pk, policy), await keyList(key.publicEntry))).toBe(true);
  });

  test("a private term, an amount, an account number, a long number, an added stem, a name or the marker in a plain cell is refused, naming the path only", () => {
    for (const text of ["Ask Juniper.", "It was $40.", "The acct number.", "Reference 88812345.", "Ask the lawyer.", "Hidden #private", "Morgan has it."]) {
      const g = gated();
      g.items[0].status = text;
      const r = refusal(g);
      expect(r).toMatch(/^snapshot\.items\[0\]: /);
      expect(r).not.toContain(text);
    }
  });

  test("what the gate runs on a plain cell: a generic health stem passes, an exclude_stems entry fails", () => {
    for (const [text, refused] of [["The health check is booked.", false], ["Ask the lawyer about it.", true]] as const) {
      const g = gated();
      g.items[0].status = text;
      expect([text, refusal(g) !== null]).toEqual([text, refused]);
    }
  });

  test("a money or health topic passes the signer's gate (the owner's decision of Dec 3)", () => {
    for (const text of ["Student loan plan.", "Your patient portal is locked.", "The dentist visit is booked."]) {
      const g = gated();
      g.items[0].status = text;
      expect([text, refusal(g)]).toEqual([text, null]);
    }
  });

  test("items out of order, an id twice, a theme out of place, a field outside the schema are refused", () => {
    const swapped = gated();
    swapped.items.reverse();
    expect(refusal(swapped)).toMatch(/not in the app's order/);
    const twice = gated();
    twice.items[1].id = twice.items[0].id;
    expect(refusal(twice)).toMatch(/a record code given twice/);
    const themes = gated();
    themes.themes.reverse();
    expect(refusal(themes)).toMatch(/^snapshot\.themes/);
    const extra = gated();
    extra.items[0].note = "x";
    expect(refusal(extra)).toMatch(/snapshot\.items\[0\]\.note: a field outside the schema/);
    const notNormal = gated();
    notNormal.items[0].title = "Tidy​ shed";
    expect(refusal(notNormal)).toMatch(/not in the normal form/);
  });
});

describe("version 4: the command line", () => {
  const capture = async (args: string[]) => {
    const err: string[] = [];
    const out: string[] = [];
    const e = console.error, l = console.log;
    console.error = (m: string) => void err.push(String(m));
    console.log = (m: string) => void out.push(String(m));
    try {
      return { code: await main(args, { fetch, env: {}, sleep: async () => {} }), err: err.join("\n"), out: out.join("\n") };
    } finally {
      console.error = e;
      console.log = l;
    }
  };
  const keyDir = mkdtempSync(join(tmpdir(), "surface-v4-key-"));
  writeFileSync(join(keyDir, "surface.key"), key.privatePem);

  // Review of 0.35.8: a fault in processing fails the run as before, with the sanitized line the feed's alarm shows.
  test("a processing fault writes nothing and says only that the record could not be read", async () => {
    const dir = record([row("P301"), row("P302")], [line("P301"), line("P302")]);
    writeFileSync(join(dir, "state", "holds.json"), JSON.stringify({ P301: { taken: 5 } }));
    const outFile = join(mkdtempSync(join(tmpdir(), "surface-v4-out-")), "snapshot.json");
    const r = await capture(["--record", dir, "--private-terms", TERMS, "--config", CONFIG, "--out", outFile, "--key", join(keyDir, "surface.key"), "--made-at", NOW.toISOString()]);
    expect([r.code, r.err.split("\n").at(-1), existsSync(outFile)]).toEqual([1, "the record could not be read (state/PENDING.md, state/surface.md, state/holds.json or a note); nothing written.", false]);
  });

  test("--out writes a version 4 snapshot that verifies", async () => {
    const outFile = join(mkdtempSync(join(tmpdir(), "surface-v4-out-")), "snapshot.json");
    const r = await capture(["--record", PLAIN, "--private-terms", TERMS, "--config", CONFIG, "--out", outFile, "--key", join(keyDir, "surface.key"), "--made-at", NOW.toISOString()]);
    expect(r.code).toBe(0);
    const s = JSON.parse(readFileSync(outFile, "utf8"));
    expect([s.version, s.items.length, s.unwritten_rows]).toEqual([4, 6, 1]);
    expect(await verifySnapshot(s, await keyList(key.publicEntry))).toBe(true);
    expect(r.out).toMatch(/Wrote 6 items/);
  });

  test("with --key, the exporter keeps its state beside the key (0600): a Who edit between runs forces you", async () => {
    const dir = mkdtempSync(join(tmpdir(), "surface-v4-seen-key-"));
    writeFileSync(join(dir, "surface.key"), key.privatePem);
    const rec = record([row("P1", "Tidy the shed.", "Cain")], [line("P1", { move: "parked" })]);
    const run = async (at: Date) => {
      const out = join(mkdtempSync(join(tmpdir(), "surface-v4-seen-out-")), "s.json");
      expect((await capture(["--record", rec, "--private-terms", TERMS, "--config", CONFIG, "--out", out, "--key", join(dir, "surface.key"), "--made-at", at.toISOString()])).code).toBe(0);
      return JSON.parse(readFileSync(out, "utf8")).items[0];
    };
    expect(await run(new Date("2026-12-02T12:00:00Z"))).toMatchObject({ move: "parked", fresh: true });
    expect(statSync(join(dir, ROW_SEEN)).mode & 0o777).toBe(0o600);
    writeFileSync(join(rec, "state", "PENDING.md"), "# Pending\n\n" + OPEN_HEAD + row("P1", "Tidy the shed.", "Robin") + "\n");
    expect(await run(NOW)).toMatchObject({ move: "you", fresh: false });
    expect(await run(NOW)).toMatchObject({ move: "you", fresh: false });
    // The state lost: a first sighting again, the line's Move.
    writeFileSync(join(dir, ROW_SEEN), "{");
    expect(await run(NOW)).toMatchObject({ move: "parked", fresh: true });
  });

  test("the dry run's counts; the unattended line keeps the feed's form and adds up", async () => {
    const report = join(mkdtempSync(join(tmpdir(), "surface-v4-report-")), "report.txt");
    // (--unattended takes no --made-at: the clock's time; the counts don't depend on it.)
    const r = await capture(["--record", PLAIN, "--private-terms", TERMS, "--config", CONFIG, "--dry-run", "--unattended", "--key", join(keyDir, "surface.key"), "--report", report]);
    expect(r.err).toMatch(/Dry run: 6 items \(\d+ stale\), 3 counted by theme, 2 rows left out, 1 skipped, 1 with no line in state\/surface\.md yet\./);
    const m = /^unattended: (\d+) in, (\d+) term, (\d+) word, (\d+) other, (\d+) up, (\d+) by the vocabulary, (\d+) by the allow list\.$/m.exec(r.err);
    expect(m).not.toBeNull();
    const [rowsIn, term, word, other, up, vocab, allow] = m!.slice(1).map(Number);
    expect([rowsIn, term, word, other, up, vocab, allow]).toEqual([13, 1, 0, 3, 9, 0, 0]);
    expect(rowsIn).toBe(term + word + other + up);
  });
});

describe("the lines check (export/tools/lines-check.ts)", () => {
  test("the fixture: one open row with no line, two stale lines, no rule broken, nothing judged without the state", () => {
    expect(linesCheck(PLAIN, NOW.getTime(), ["owner", "robin"])).toEqual({ noLine: ["P207"], stale: ["P204", "P206"], rules: [], judged: [] });
  });

  test("a hold's renewal is no change: a new holder, a new note or a changed row is, the same for the exporter", () => {
    // A usual evening, made up. Every line was written Dec 1. `renewed` is after it on every hold.
    const ids = ["P1", "P2", "P3", "P4", "P5", "P6"];
    const rec = record(ids.map((id) => row(id)), ids.map((id) => line(id)));
    const hold = (holder: string, taken: string) => ({ holder, for: "Tidying.", branches: [], taken, renewed: "2026-12-03T09:00:00.000Z" });
    writeFileSync(join(rec, "state", "holds.json"), JSON.stringify({
      P1: hold("laptop:made-up", "2026-11-25T08:00:00.000Z"), // renewed each day since
      P2: hold("cain", "2026-11-30T08:00:00.000Z"),
      P3: hold("laptop:made-up", "2026-12-02T08:00:00.000Z"), // a new holder since the line
      P4: hold("laptop:made-up", "2026-11-25T08:00:00.000Z"), // a note since the line
      P5: hold("cain", "2026-11-25T08:00:00.000Z"), // its Who changed since the line
    }));
    mkdirSync(join(rec, "state", "notes"), { recursive: true });
    writeFileSync(join(rec, "state", "notes", "P4.md"), "| When | From | Note |\n|---|---|---|\n| 2026-12-02T09:00:00Z | cain | The shelves came. |\n");
    const seen = buildSnapshot(rec, policy, new Date("2026-12-02T12:00:00Z"), null, diskSource(rec), {}).seen!;
    writeFileSync(join(rec, "state", "PENDING.md"), "# Pending\n\n" + OPEN_HEAD + ids.map((id) => row(id, undefined, id === "P5" ? "Robin" : "Cain")).join("\n") + "\n");
    const f = linesCheck(rec, NOW.getTime(), ["owner", "robin"], undefined, seen);
    expect([f.stale, f.judged]).toEqual([["P3", "P4"], ["P5"]]);
    const items = buildSnapshot(rec, policy, NOW, null, diskSource(rec), seen).snapshot.items;
    expect(items.filter((t) => !t.fresh).map((t) => t.id).sort()).toEqual(["P3", "P4", "P5"]);
    expect(Object.fromEntries(items.map((t) => [t.id, t.last_moved]))).toEqual({
      P1: "2026-11-25T08:00:00.000Z", P2: "2026-11-30T08:00:00.000Z", P3: "2026-12-02T08:00:00.000Z",
      P4: "2026-12-02T09:00:00.000Z", P5: NOW.toISOString(), P6: "2026-11-20T00:00:00.000Z",
    });
  });

  test("judged, with the exporter's state: a fresh non-you line whose row's Who or Waits for changed after its Written, Ids only", () => {
    const DEC2 = new Date("2026-12-02T12:00:00Z");
    const before = [row("P1", "Pick.", "Cain"), row("P2", "Tidy.", "Cain"), row("P3", "Tidy.", "Robin", "Robin, only if he wants"), row("P4", "Tidy.", "Cain"), row("P5", "Tidy.", "Cain"), row("P6", "Tidy.", "Cain")];
    const lines = [line("P1", { move: "parked" }), line("P2", { move: "queued" }), line("P3", { move: "parked" }), line("P4", { move: "you" }), line("P5", { move: "cain" }), line("P6", { move: "cain" })];
    const rec = record(before, lines);
    const seen = buildSnapshot(rec, policy, DEC2, null, diskSource(rec), {}).seen!;
    // P1 Who, P2 Waits, P4 (Move you) and P5 (to Cain's own name: not the owner) edited; P3 and P6 not.
    writeFileSync(join(rec, "state", "PENDING.md"), "# Pending\n\n" + OPEN_HEAD + [row("P1", "Pick.", "Robin"), row("P2", "Tidy.", "Cain", "Robin's OK"), before[2], row("P4", "Tidy.", "Robin"), row("P5", "Tidy.", "Cain", "the parts"), before[5]].join("\n") + "\n");
    // Seen at Dec 2 (after the lines' Dec 1): the exporter's next run forces P1 and P2 to you.
    const changed = buildSnapshot(rec, policy, NOW, null, diskSource(rec), seen);
    const f = linesCheck(rec, NOW.getTime(), ["owner", "robin"], undefined, changed.seen);
    expect([f.judged, f.stale, f.rules]).toEqual([["P1", "P2", "P5"], [], []]);
    expect(Object.fromEntries(changed.snapshot.items.map((t) => [t.id, t.move]))).toMatchObject({ P1: "you", P2: "you", P3: "parked", P5: "cain" });
    // The state from before the edit: the same Ids (the exporter will record the change on its next run).
    expect(linesCheck(rec, NOW.getTime(), ["owner", "robin"], undefined, seen).judged).toEqual(["P1", "P2", "P5"]);
    // No state, or lost state: nothing judged.
    expect(linesCheck(rec, NOW.getTime(), ["owner", "robin"]).judged).toEqual([]);
    expect(linesCheck(rec, NOW.getTime(), ["owner", "robin"], undefined, {}).judged).toEqual([]);
  });

  test("each rule, named by Id and field only", () => {
    const rec = record(
      [row("P1"), row("P2"), row("P3"), row("P4"), row("P5"), row("P6"), row("P7", "Nightly.", "Robin"), row("P8"), row("P9"), row("P10"), row("P11"), row("P12"), row("P13"), row("P14")],
      [
        line("P1", { title: "x".repeat(61) }),
        line("P2", { status: "Waiting on P123 first." }),
        line("P3", { waits: "The R-013 review" }),
        line("P4", { status: "Edit state/surface.md tonight." }),
        line("P5", { done: "The pull request is merged." }),
        line("P6", { move: "soon" }),
        line("P7", { area: "dock", theme: "checks" }),
        line("P12", { area: "dock", theme: "checks", move: "you" }),
        line("P13", { area: "home", theme: "checks", move: "you" }),
        line("P14", { area: "dock", theme: "nonsense", move: "you" }),
        line("P8", { status: "It came to $40.", written: "" }),
        line("P9", { waits: "Morgan's reply" }),
        line("P10", { title: "Ask the lawyer" }),
        line("P11", { title: "Student loan plan", status: "Your patient portal is locked." }),
      ],
    );
    const f = linesCheck(rec, NOW.getTime(), ["owner", "robin"], { ownerNames: ["Robin"], names: ["Morgan Vale"], stems: ["lawyer"] });
    const rules = f.rules.join("\n");
    expect(rules).toMatch(/^P1: Title is empty or longer than 60 characters$/m);
    expect(rules).toMatch(/^P2: Status has a code-like token$/m);
    expect(rules).toMatch(/^P3: Waits has a code-like token$/m);
    expect(rules).toMatch(/^P4: Status has a path$/m);
    expect(rules).toMatch(/^P5: Done says "pull request"$/m);
    expect(rules).toMatch(/^P6: Move is not one of the fixed moves$/m);
    // A Theme on a row whose Waits names him is no rule break: a fresh line's judgment stands (Dec 3).
    expect(rules).not.toMatch(/counted in a theme/);
    expect(rules).toMatch(/^P12: Theme on a line whose Move is you \(drop the Theme; it shows as an item\)$/m);
    // A Theme already out of place is flagged for that alone.
    expect(rules).toMatch(/^P13: a Theme is only for the assistant's own work \(Area dock, Asked empty\)$/m);
    expect(rules).toMatch(/^P14: Theme is not one of the fixed themes$/m);
    expect(rules).not.toMatch(/^P1[34]: Theme on a line whose Move is you/m);
    expect(rules).not.toMatch(/^P7:/m);
    expect(rules).toMatch(/^P8: Written is empty$/m);
    expect(rules).toMatch(/^P8: Status has an amount, an account number, a long number or one of your added words/m);
    expect(rules).toMatch(/^P9: Waits names a configured person/m);
    expect(rules).toMatch(/^P10: Title has an amount, an account number, a long number or one of your added words/m);
    // A money or health topic is no rule break: it shows (the owner's decision of Dec 3).
    expect(rules).not.toMatch(/^P11:/m);
    // Never a cell's text.
    for (const w of ["P123 first", "R-013 review", "state/surface.md", "$40", "Morgan", "lawyer"]) expect(rules).not.toContain(w);
  });

  test("the command: exit 1 with findings, 0 with none, 2 when the record can't be read", () => {
    const tool = join(import.meta.dir, "tools", "lines-check.ts");
    const runTool = (args: string[]) => Bun.spawnSync([process.execPath, tool, ...args], { stdout: "pipe", stderr: "pipe" });
    const found = runTool(["--record", PLAIN, "--config", CONFIG, "--now", NOW.toISOString()]);
    expect(found.exitCode).toBe(1);
    expect(found.stdout.toString()).toBe("no line: P207\nstale: P204\nstale: P206\nlines-check: 3 to fix\n");
    const clean = runTool(["--record", record([row("P1")], [line("P1")]), "--now", NOW.toISOString()]);
    expect([clean.exitCode, clean.stdout.toString()]).toEqual([0, "lines-check: every open row has a fresh line within the rules\n"]);
    expect(runTool(["--record", mkdtempSync(join(tmpdir(), "surface-v4-none-"))]).exitCode).toBe(2);
  });

  test("the command line: with --state, a run whose only findings are judged lines says so and exits 1", () => {
    const tool = join(import.meta.dir, "tools", "lines-check.ts");
    const runTool = (args: string[]) => Bun.spawnSync([process.execPath, tool, ...args], { stdout: "pipe", stderr: "pipe" });
    const rec = record([row("P1", "Tidy the shed.", "Cain")], [line("P1", { move: "parked" })]);
    const state = join(mkdtempSync(join(tmpdir(), "surface-v4-state-")), ROW_SEEN);
    writeFileSync(state, rowSeenText(buildSnapshot(rec, policy, new Date("2026-12-02T12:00:00Z"), null, diskSource(rec), {}).seen!));
    const args = ["--record", rec, "--config", CONFIG, "--now", NOW.toISOString(), "--state", state];
    // Unchanged: nothing to fix.
    const clean = runTool(args);
    expect([clean.exitCode, clean.stdout.toString()]).toEqual([0, "lines-check: every open row has a fresh line within the rules\n"]);
    writeFileSync(join(rec, "state", "PENDING.md"), "# Pending\n\n" + OPEN_HEAD + row("P1", "Tidy the shed.", "Robin") + "\n");
    const judged = runTool(args);
    expect([judged.exitCode, judged.stdout.toString()]).toEqual([
      1,
      "judged: P1\nlines-check: nothing else to fix, but 1 judged line to re-judge (the row's Who or Waits for changed after the line was written)\n",
    ]);
    // With another finding too, both are counted in the summary.
    writeFileSync(join(rec, "state", "PENDING.md"), "# Pending\n\n" + OPEN_HEAD + [row("P1", "Tidy the shed.", "Robin"), row("P2")].join("\n") + "\n");
    const both = runTool(args);
    expect([both.exitCode, both.stdout.toString()]).toEqual([
      1,
      "no line: P2\njudged: P1\nlines-check: 1 to fix, and 1 judged line to re-judge (the row's Who or Waits for changed after the line was written)\n",
    ]);
    // A missing state file is lost state: nothing judged.
    const lost = runTool(["--record", rec, "--config", CONFIG, "--now", NOW.toISOString(), "--state", state + ".gone"]);
    expect([lost.exitCode, lost.stdout.toString()]).toEqual([1, "no line: P2\nlines-check: 1 to fix\n"]);
  });
});

// The app believes a time only in the form its own check takes (surface/shared/instant.ts), so every time the
// exporter signs must be one. What it refuses to sign is its own rule (lib.ts, checkSignedV4), tested as it runs.
const lastMoves = (items: { id: string; last_moved: string }[]) =>
  items.map((i) => [i.id, instant(i.last_moved) === Date.parse(i.last_moved) && instant(i.last_moved) <= NOW.getTime()]);
describe("the times the exporter writes are ones the app reads", () => {
  test("a last_moved that is missing, or not an exact UTC time, is never signed", () => {
    const sign = (last_moved: unknown) => {
      const [first, ...rest] = JSON.parse(JSON.stringify(snap.items));
      return () => signSnapshot({ ...snap, items: [{ ...first, last_moved }, ...rest] }, pk, policy);
    };
    expect(sign(snap.items[0].last_moved)).not.toThrow();
    for (const bad of [undefined, null, "", "garbage", "2026-12-01T10:00:00", "2026-12-01T10:00:00+05:30", "2026-02-30T10:00:00.000Z"]) expect(sign(bad)).toThrow(/items\[0\]/);
  });

  test("made_at and every last_moved, as built and after signing", () => {
    const sent = JSON.parse(JSON.stringify(signSnapshot(snap, pk, policy)));
    expect(snap.items.length).toBeGreaterThan(0);
    for (const s of [snap, sent]) {
      expect(instant(s.made_at)).toBe(NOW.getTime());
      expect(lastMoves(s.items).filter(([, ok]) => !ok)).toEqual([]);
    }
  });

  // Signing refuses the whole snapshot over one text it can't take: an invisible character before an accent did it.
  test("a bad text in any cell of one open row or its line leaves out that row alone, and the rest still signs", () => {
    const bad = ["Cafe\u200d\u0301 plan", "\u0301x", "a\u0007b", "x\u0085y", "\ufeffTitle", "\ufdfa\ufdfa\ufdfa\ufdfa", "a\u2028b", "\ud800", "\u1100\u00ad\u1161", "+275760-09-12T00:00:00Z", "-000001-01-01", "Feb 31", "x".repeat(5000), "|"];
    const good = [row("P301"), line("P301")], other = [row("P302"), line("P302")];
    for (const which of [0, 1]) for (let n = 1; n < good[which].split("|").length - 1; n++) for (const b of bad) {
      const cut = good.map((l, i) => (i === which ? l.split("|").map((c, j) => (j === n ? ` ${b} ` : c)).join("|") : l));
      let got: unknown;
      try { got = signSnapshot(one([cut[0], other[0]], [cut[1], other[1]]).snapshot, pk, policy).items.some((i) => i.id === "P302"); } catch (e) { got = String(e); }
      expect([which, n, b, got]).toEqual([which, n, b, true]);
    }
  }, 60_000);

  // Review of 0.35.8: only the row's own unsendable text is left out alone. A fault anywhere else (a broken word list,
  // bad holds input, a bug) fails the build, never a snapshot that quietly shows less open than there is.
  test("a processing fault fails the build: no snapshot goes up with rows missing", () => {
    const rows = [row("P301"), row("P302")], lines = [line("P301"), line("P302")];
    expect(one(rows, lines).snapshot.items.length).toBe(2);
    for (const broken of ["names", "ownerNames", "terms"]) {
      const bad = { ...policy };
      Reflect.set(bad, broken, null);
      expect(() => buildSnapshot(record(rows, lines), bad, NOW)).toThrow();
    }
    const dir = record(rows, lines);
    writeFileSync(join(dir, "state", "holds.json"), JSON.stringify({ P301: { taken: 5 } }));
    expect(() => buildSnapshot(dir, policy, NOW)).toThrow();
  });

  // Dec 20. The rule when a time is missing: an item with no recorded step (no note, no hold, no change
  // seen) takes its Since as its last move, so last_moved is never missing; a row with no readable Since
  // is skipped and counted, never sent without a time. Every time is written as UTC with milliseconds
  // (Date.toISOString), whatever offset or fraction the record gave, so the app reads the same instant on
  // every phone and in every time zone this test runs in (each expected value is a fixed UTC instant).
  test("an item with no last move, a fractional second and a non-UTC offset", () => {
    const b = one(
      [row("P301", "Tidy the shed.", "Cain", "", "2026-11-30T08:15:30.250+05:30"), row("P302", "Tidy the shed.", "Cain", "", ""), row("P303", "Tidy the shed.", "Cain", "", "2026-11-28T19:00:00-05:00")],
      [line("P301"), line("P302"), line("P303")],
    );
    const sent = JSON.parse(JSON.stringify(signSnapshot(b.snapshot, pk, policy)));
    for (const s of [b.snapshot, sent]) {
      const byId = Object.fromEntries(s.items.map((i: { id: string }) => [i.id, i]));
      expect(Object.keys(byId).sort()).toEqual(["P301", "P303"]);
      expect(s.skipped_rows).toBe(1);
      // No recorded step: the last move is the Since, to the millisecond, in UTC.
      expect([byId.P301.since, byId.P301.last_moved]).toEqual(["2026-11-30T02:45:30.250Z", "2026-11-30T02:45:30.250Z"]);
      expect([byId.P303.since, byId.P303.last_moved]).toEqual(["2026-11-29T00:00:00.000Z", "2026-11-29T00:00:00.000Z"]);
      expect(instant(byId.P301.last_moved)).toBe(Date.UTC(2026, 10, 30, 2, 45, 30, 250));
      expect(instant(byId.P303.last_moved)).toBe(Date.UTC(2026, 10, 29));
      expect(lastMoves(s.items).filter(([, ok]) => !ok)).toEqual([]);
      for (const i of s.items) expect(itemProblem(i)).toBeNull();
    }
    expect(b.warnings.some((w) => /row skipped, no valid Since time$/.test(w))).toBe(true);
  });
});
