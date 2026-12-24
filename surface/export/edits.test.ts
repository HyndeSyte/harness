// Which came last, a row's edit or its line (lib.ts rowEdits): read from the record's own commits, never a clock. A made-up
// record in a repository of its own; every case is asked of the exporter and of the lines check, which must agree.
import { describe, expect, spyOn, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSnapshot, gitEnv, makePolicy, parseRowSeen, rowEdits, rowSeenText, treeSource, type RowSeen } from "./lib";
import { linesCheck } from "./tools/lines-check";

const FIX = join(import.meta.dir, "fixtures");
const policy = makePolicy(readFileSync(join(FIX, "private-terms.txt"), "utf8"), JSON.parse(readFileSync(join(FIX, "exporter.json"), "utf8")));
const NOW = new Date("2026-12-03T12:00:00Z");
type Row = { who?: string; next?: string; waits?: string; written?: string; status?: string; since?: string };

function record(ids = ["P1"], first = "2026-12-01T10:00:05Z", cells: Row = {}) {
  const dir = mkdtempSync(join(tmpdir(), "surface-edits-"));
  mkdirSync(join(dir, "state"));
  const rows: Record<string, Row> = Object.fromEntries(ids.map((id) => [id, { ...cells }]));
  const git = (args: string[], at = first) => execFileSync("git", ["-C", dir, "-c", "user.name=Zebulon", "-c", "user.email=zebulon-mail", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "-c", "core.autocrlf=false", ...args],
    { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], env: { ...gitEnv(), GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at } }).trim();
  const write = (order = Object.keys(rows)) => {
    writeFileSync(join(dir, "state", "PENDING.md"), "# Pending\n\n| ID | Item | Who | Next step | Waits for | Done when | Since |\n|--|--|--|--|--|--|--|\n"
      + order.map((id) => `| ${id} | Tidy the shed. | ${rows[id].who ?? "Cain"} | ${rows[id].next ?? "Sort it."} | ${rows[id].waits ?? ""} | Done. | ${rows[id].since ?? "2026-11-20"} |\n`).join(""));
    writeFileSync(join(dir, "state", "surface.md"), "# Surface\n\n| Id | Area | Theme | Title | Status | Waits | Done | Move | Asked | Written |\n|--|--|--|--|--|--|--|--|--|--|\n"
      + order.map((id) => `| ${id} | home | | Tidy the shed | ${rows[id].status ?? "The shelves are drafted."} | | Shelves are up. | cain | | ${rows[id].written ?? "2026-12-01T10:00:00Z"} |\n`).join(""));
  };
  git(["init", "-q", "-b", "main"]);
  const r = {
    dir, git, write,
    // One request: these rows' new cells, as one commit made at `at`. `holds` and `order` when it changes them.
    step(at: string, change: Record<string, Row>, o: { holds?: unknown; order?: string[] } = {}) {
      for (const [id, c] of Object.entries(change)) Object.assign(rows[id], c);
      write(o.order);
      if (o.holds) writeFileSync(join(dir, "state", "holds.json"), JSON.stringify(o.holds));
      git(["add", "-A"], at);
      git(["commit", "-q", "--allow-empty", "-m", "Quokka moved the marmalade"], at);
    },
    // Each id's freshness and last move, as the site gets them; the check must name the same lines.
    read(seen: RowSeen | null = null) {
      const commit = git(["rev-parse", "HEAD"]);
      const snap = buildSnapshot(dir, policy, NOW, { seq: 1, commit, policy: "0".repeat(64) }, treeSource(dir, commit), seen).snapshot;
      expect(linesCheck(dir, NOW.getTime()).stale.sort()).toEqual(snap.items.filter((i) => !i.fresh).map((i) => i.id).sort());
      for (const w of ["Zebulon", "zebulon-mail", "Quokka", "marmalade", "PENDING"]) expect(JSON.stringify(snap.items)).not.toContain(w);
      return Object.fromEntries(snap.items.map((i) => [i.id, [i.fresh, String(i.last_moved)]]));
    },
  };
  r.step(first, {});
  return r;
}

describe("a row's edit against its line, by the record's commits", () => {
  test("changed in one request: the line is fresh, though the commit and the exporter's look come after its Written", () => {
    const r = record();
    const seen = buildSnapshot(r.dir, policy, new Date("2026-12-02T09:55:00Z"), null, undefined, {}).seen!;
    r.step("2026-12-02T10:00:04Z", { P1: { who: "Robin", written: "2026-12-02T10:00:00Z" } });
    expect(r.read(seen)).toEqual({ P1: [true, "2026-12-02T10:00:00.000Z"] });
  });

  test("row then line is fresh; line then row is stale, even within one second or with the line's clock ahead", () => {
    const r = record(["P1", "P2", "P3"]);
    r.step("2026-12-02T10:00:00Z", { P1: { waits: "The paint" }, P2: { written: "2026-12-02T10:00:00.400Z" }, P3: { written: "2026-12-02T10:04:00Z" } });
    r.step("2026-12-02T10:00:00Z", { P1: { written: "2026-12-02T10:00:00.700Z" }, P2: { waits: "The paint" }, P3: { waits: "The paint" } });
    expect(r.read()).toEqual({ P1: [true, "2026-12-02T10:00:00.000Z"], P2: [false, "2026-12-02T10:00:00.401Z"], P3: [false, "2026-12-02T10:04:00.001Z"] });
  });

  test("three edits: the last one decides; three rows in one request are each judged by their own line", () => {
    const r = record(["P1", "P2", "P3", "P4", "P5"]);
    r.step("2026-12-02T10:00:00Z", { P1: { who: "Robin" }, P2: { who: "Robin" } });
    r.step("2026-12-02T10:01:00Z", { P1: { written: "2026-12-02T10:00:59Z" }, P2: { waits: "The paint" } });
    r.step("2026-12-02T10:02:00Z", { P1: { who: "Cain" }, P2: { written: "2026-12-02T10:01:59Z" } });
    r.step("2026-12-02T10:03:00Z", { P3: { who: "Robin", written: "2026-12-02T10:02:59Z" }, P4: { who: "Robin" }, P5: { who: "Robin", written: "2026-11-30T10:00:00Z" } });
    const got = r.read();
    expect(Object.keys(got).filter((id) => got[id][0]).sort()).toEqual(["P2", "P3"]); // P5's line went back to an older time
  });

  test("any cell's new text is a move; a renewal, a release and take, the same text again, a sort or a reworded line is none", () => {
    const r = record(["P1", "P2", "P3"]);
    const hold = (renewed: string) => ({ P1: { holder: "cain", for: "Tidying.", branches: [], taken: "2026-11-25T08:00:00Z", renewed } });
    r.step("2026-12-02T08:00:00Z", {}, { holds: hold("2026-12-02T08:00:00Z") });
    r.step("2026-12-02T09:00:00Z", { P2: { status: "The shelves are cut." } }, { holds: hold("2026-12-02T09:00:00Z"), order: ["P3", "P2", "P1"] });
    writeFileSync(join(r.dir, "state", "PENDING.md"), readFileSync(join(r.dir, "state", "PENDING.md"), "utf8").replace("| P2 | Tidy", "|  P2  | Tidy"));
    r.git(["commit", "-qam", "Spaces"], "2026-12-02T09:30:00Z");
    expect(r.read()).toEqual({ P1: [true, "2026-11-25T08:00:00.000Z"], P2: [true, "2026-11-20T00:00:00.000Z"], P3: [true, "2026-11-20T00:00:00.000Z"] });
    r.step("2026-12-02T10:00:00Z", { P1: { next: "Paint it." } });
    expect(r.read().P1).toEqual([false, "2026-12-02T10:00:00.000Z"]);
  });

  test("an old line is read against every edit since it was written", () => {
    const r = record(["P1"], "2026-11-01T10:00:00Z", { since: "2026-11-01", written: "2026-11-01T10:00:00Z" });
    r.step("2026-11-02T10:00:00Z", { P1: { next: "Paint it." } });
    r.step("2026-12-02T10:00:00Z", {});
    expect(r.read()).toEqual({ P1: [false, "2026-11-02T10:00:00.000Z"] });
  });

  test("a line's time over 5 minutes ahead says nothing: not fresh, and its row hasn't just moved", () => {
    const r = record(["P1", "P2", "P3", "P4"]);
    r.step("2026-12-02T10:00:00Z", { P1: { who: "Robin", written: "2099-01-01T00:00:00Z" }, P2: { written: "2026-12-03T12:06:00Z" }, P3: { written: "2026-12-03T12:04:00Z" } });
    r.step("2026-12-02T11:00:00Z", { P4: { written: "2099-01-01T00:00:00Z" } });
    expect(r.read()).toEqual({ P1: [false, "2026-12-02T10:00:00.000Z"], P2: [false, "2026-11-20T00:00:00.000Z"], P3: [true, "2026-11-20T00:00:00.000Z"], P4: [false, "2026-11-20T00:00:00.000Z"] });
    // Put right again, it counts, also in the commit that changes the row.
    r.step("2026-12-02T12:00:00Z", { P1: { written: "2026-12-02T11:59:59Z" }, P4: { who: "Robin", written: "2026-12-02T11:59:59Z" } });
    expect(r.read()).toMatchObject({ P1: [true, "2026-12-02T10:00:00.000Z"], P4: [true, "2026-12-02T11:59:59.000Z"] });
    r.step("2026-12-02T12:10:00Z", { P1: { written: "2099-01-01T00:00:00Z" } });
    expect(r.read().P1).toEqual([false, "2026-12-02T10:00:00.000Z"]);
  });

  test("a run reads only the commits since the last one, by the exporter's state, and says what a whole read says", () => {
    const r = record(["P1", "P2", "P3"]);
    // The state after a run, through its file; `edit` changes what it says the commits said.
    const after = (seen: RowSeen | null, edit = (t: string) => t) => {
      const commit = r.git(["rev-parse", "HEAD"]);
      return parseRowSeen(edit(rowSeenText(buildSnapshot(r.dir, policy, NOW, { seq: 1, commit, policy: "0".repeat(64) }, treeSource(r.dir, commit), seen).seen!)));
    };
    const same = (seen: RowSeen) => { expect(r.read(seen)).toEqual(r.read()); return r.read(seen); };
    r.step("2026-12-02T10:00:00Z", { P1: { who: "Robin" }, P2: { who: "Robin", written: "2026-12-02T09:59:59Z" } });
    let seen = after({});
    expect(same(seen)).toEqual({ P1: [false, "2026-12-02T10:00:00.000Z"], P2: [true, "2026-12-02T09:59:59.000Z"], P3: [true, "2026-11-20T00:00:00.000Z"] });
    r.step("2026-12-02T11:00:00Z", { P1: { written: "2026-12-02T10:59:59Z" }, P2: { waits: "The paint" }, P3: { next: "Paint it." } });
    expect(same(seen)).toEqual({ P1: [true, "2026-12-02T10:00:00.000Z"], P2: [false, "2026-12-02T11:00:00.000Z"], P3: [false, "2026-12-02T11:00:00.000Z"] });
    seen = after(seen);
    same(seen);
    // Nothing before the last read is read again: a time the state alone gives is the one that shows.
    const told = after(seen, (t) => t.replaceAll(String(Date.parse("2026-12-02T11:00:00Z")), String(Date.parse("2026-12-02T08:00:00Z"))));
    r.step("2026-12-02T12:00:00Z", { P1: { who: "Cain" } });
    expect(r.read(told)).toMatchObject({ P1: [false, "2026-12-02T12:00:00.000Z"], P3: [false, "2026-12-02T08:00:00.000Z"] });
    // An edit from before what a whole read goes back to is let go.
    for (const state of [seen, null]) expect(rowEdits(r.dir, "HEAD", [], NOW.getTime() + 30 * 86_400_000, state)).toEqual(new Map());
    // A line with an older time than that read went back to, a rewritten history or a damaged state: all are read whole.
    r.step("2026-12-02T12:30:00Z", { P2: { written: "2026-11-01T10:00:00Z" } });
    expect(same(told).P3).toEqual([false, "2026-12-02T11:00:00.000Z"]);
    const late = after({}, (t) => t.replaceAll(String(Date.parse("2026-12-02T11:00:00Z")), String(Date.parse("2026-12-02T08:00:00Z"))));
    r.step("2026-12-02T12:40:00Z", {});
    r.git(["checkout", "-q", "--orphan", "again"]);
    r.git(["commit", "-qam", "All of it"], "2026-12-02T13:00:00Z");
    same(late);
    // A commit taken back since takes its edit with it.
    r.step("2026-12-02T14:00:00Z", { P1: { next: "Oil it." } });
    const back = after({});
    r.git(["reset", "-q", "--hard", "HEAD~1"]);
    same(back);
    for (const bad of [{ commit: "--all", since: 0, rows: {} }, { commit: 5 }, null, "x"]) same(parseRowSeen(JSON.stringify({ rows: {}, commits: bad })));
  });

  test("with no commits to read, or a cut-off history, it says so, and the exporter's state stands in", () => {
    const r = record();
    r.step("2026-12-02T10:00:00Z", { P1: { who: "Robin" } });
    writeFileSync(join(r.dir, ".git", "shallow"), r.git(["rev-parse", "HEAD"]) + "\n");
    const said = spyOn(console, "error").mockImplementation(() => {});
    expect(rowEdits(r.dir, "HEAD", [], NOW.getTime())).toBeNull();
    expect(said.mock.calls).toEqual([["note: the record's commits can't be read (cut off); the exporter's last look stands in"]]);
    said.mockRestore();
    expect(rowEdits(join(FIX, "plain"), "HEAD", [], NOW.getTime())).toBeNull();
    expect(linesCheck(r.dir, NOW.getTime(), undefined, undefined, {})).toMatchObject({ stale: [], judged: [] }); // a first run
  });
});
