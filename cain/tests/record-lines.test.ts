// His site's lines (state/surface.md): the line op, and the lines a request leaves owed. All items are invented.
import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { check, clone, fetch } from "../tools/record-lib.ts";
import { MAX_BYTES, OWED_MAX, openRow, owedLines, parseRequest, plan, rowHash, type Request, type Tree } from "../rootfs/opt/cain/record/core.ts";
import { blobSha, cycle } from "../rootfs/opt/cain/record/main.ts";
import { A, B, PENDING, SA, T0, cleanEnv, rig, sh } from "./rig.ts";

const P = "state/PENDING.md", S = "state/surface.md";
const HEAD = "# Surface lines\n\n| Id | Area | Theme | Title | Status | Waits | Done | Move | Asked | Written |\n|---|---|---|---|---|---|---|---|---|---|\n";
const line = (id: string, status = "Being built now.", written = "2026-11-10T12:00:00.000Z") =>
  `| ${id} | home |  | A thing of his | ${status} |  | It works. | cain |  | ${written} |\n`;
const LINES = HEAD + line("P11") + line("P33") + line("P44");
const GOOD = { Area: "home", Title: "Fix the porch light", Status: "The part is ordered.", Done: "The light comes on.", Move: "cain" };
const base = (id: string) => rowHash(openRow(PENDING, id)!);
const add = (item: string, more = {}) => ({ op: "row-add", item, cells: { Item: "Porch light", Who: "Cain", ...more } });
const run = (ops: unknown[], files: Record<string, string> = { [P]: PENDING, [S]: LINES }, from = "cain") => {
  const { req, error } = parseRequest(JSON.stringify({ id: "lines-1", from, kind: "change", summary: "s", ops }));
  if (error) return { state: "rejected", reason: error } as any;
  const tree: Tree = { read: (p) => files[p] ?? null, sha: (p) => (p in files ? blobSha(files[p]) : null) };
  return plan(req as Request, tree, { at: T0 }) as any;
};

describe("a new item without its line", () => {
  test("lands whole, its take, note and pass with it, and the answer names the line owed", () => {
    const r = rig({ [P]: PENDING, [S]: LINES });
    r.inbox(["1.json", { id: "lap-add-1", from: A, ops: [add("P50"), { op: "take", item: "P50", for: "chat: porch" },
      { op: "note", item: "P50", text: "the switch is fine" }, { op: "pass", item: "P50", to: B }] }]);
    cycle(r.cfg);
    expect(r.log().at(-1)).toMatchObject({ id: "lap-add-1", state: "done", owed: { count: 1, items: ["P50"] }, knows: ["line"] });
    expect(r.holds().P50.holder).toBe(B);
    expect(r.upstream("state/notes/P50.md")).toContain("the switch is fine");
    expect(r.upstream(S)).toBe(LINES);
    expect(r.kept().owed).toEqual({ count: 1, items: ["P50"] });   // what the check-in reads
  }, 60_000);

  test("owes nothing with its line in the same request, in any order, closed in it, or marked private", () => {
    const out = run([{ op: "line", item: "P50", set: GOOD }, add("P50")]);
    expect(out).toMatchObject({ state: "ok" });
    expect(out.owed).toBeUndefined();
    expect(out.writes.get(P)).toContain("| P50 | Porch light |");
    expect(out.writes.get(S)).toBe(LINES + `| P50 | home | | Fix the porch light | The part is ordered. | | The light comes on. | cain | | ${T0.toISOString()} |\n`);
    expect(run([add("P50"), { op: "row-close", item: "P50", evidence: "done" }]).owed).toBeUndefined();
    expect(run([add("P50", { "Next step": "#private ring them" })]).owed).toBeUndefined();
  });

  test("a line taken away is owed; a note or a take on an item is not asked for one", () => {
    expect(run([{ op: "put", path: S, content: HEAD + line("P11") + line("P33"), base: blobSha(LINES) }]).owed).toEqual({ count: 1, items: ["P44"] });
    expect(run([{ op: "note", item: "P44", text: "x" }], { [P]: PENDING, [S]: HEAD }).owed).toBeUndefined();
  });

  test("the owed list names an item once, is capped, and is empty when nothing is owed", () => {
    expect(owedLines(PENDING, LINES)).toEqual([]);
    const twice = PENDING.replace("| P44 |", "| p33 | Again | Cain | | | | Nov 9 |\n| P44 |");
    expect(owedLines(twice, HEAD + line("P11") + line("P44"))).toEqual(["P33"]);
    expect(owedLines(PENDING, LINES + line("P44"))).toEqual(["P44"]);          // two lines: the site shows neither
    const many = run(Array.from({ length: 30 }, (_, i) => add(`P${60 + i}`)));
    expect(many.owed.count).toBe(30);
    expect(many.owed.items).toHaveLength(OWED_MAX);
  });

  test("an item that leaves the open list takes its line with it, so opened again it owes one", () => {
    for (const nl of ["\n", "\r\n"]) {
      const out = run([{ op: "row-close", item: "P33", evidence: "done" }], { [P]: PENDING, [S]: LINES.replace(/\n/g, nl) });
      expect(out.writes.get(S)).toBe((HEAD + line("P11") + line("P44")).replace(/\n/g, nl));
      expect(out.owed).toBeUndefined();
    }
    const closed = PENDING.replace(/\| P44 .*\n/, "");
    expect(run([{ op: "put", path: P, content: PENDING, base: blobSha(closed) }], { [P]: closed, [S]: HEAD + line("P11") + line("P33") }).owed.items).toEqual(["P44"]);
  });
});

describe("the line op", () => {
  test("changes only the cells set and the time; an empty set only the time; the row must be as it was read", () => {
    const out = run([{ op: "line", item: "p33", base: base("P33"), set: { Status: "Waiting for the part." } }]).writes.get(S);
    expect(out).toBe(LINES.replace(line("P33"), `| P33 | home | | A thing of his | Waiting for the part. | | It works. | cain | | ${T0.toISOString()} |\n`));
    expect(run([{ op: "line", item: "P33", base: base("P33"), set: {} }]).writes.get(S)).toContain(`| Being built now. | | It works. | cain | | ${T0.toISOString()} |`);
    expect(run([{ op: "line", item: "P33", set: {} }])).toMatchObject({ state: "rejected", reason: "line P33: needs base, its row's hash as read" });
    expect(run([{ op: "line", item: "P33", base: base("P11"), set: {} }])).toMatchObject({ state: "conflict" });
    // The first line of an empty table, Windows line ends kept.
    const crlf = run([add("P50"), { op: "line", item: "P50", set: GOOD }], { [P]: PENDING, [S]: HEAD.replace(/\n/g, "\r\n") }).writes.get(S);
    expect(crlf).toMatch(/\|---\|\r\n\| P50 \| home .*Z \|\r\n$/);
  });

  test("refuses what the site can't take, and says why", () => {
    const why = (set: Record<string, string>) => { const r = run([add("P50"), { op: "line", item: "P50", set: { ...GOOD, ...set } }]); expect(r.state).toBe("rejected"); return r.reason; };
    expect(why({ Area: "garage" })).toContain("Area is not one of");
    expect(why({ Area: "dock", Theme: "paint" })).toContain("Theme is not one of");
    expect(why({ Move: "later" })).toContain("Move is not one of");
    expect(why({ Status: "a | b" })).toContain("Status: a cell can't hold | or a new line");
    expect(why({ Title: "a\nb" })).toContain("Title: a cell can't hold | or a new line");
    expect(why({ Title: "x".repeat(61) })).toContain("longer than 60");
    for (const k of ["Status", "Waits", "Done"]) expect(why({ [k]: "x".repeat(161) })).toContain(`${k} is `);
    expect(why({ Written: "now" })).toContain("Written isn't a column");
    expect(why({ Waits: "After P33 is in." })).toBe("line P50: Waits names an item id, a file, a pull request or a commit; use plain words");
    for (const word of ["The pull request is open.", "PR 12 is open.", "See #345.", "It is in notes.md now.", "On claude/porch now.", "Built as 1a2b3c4."])
      expect(why({ Status: word })).toContain("Status names");
    expect(why({ Status: "#private ring them" })).toBe("line P50: it carries the private marker");
    expect(run([add("P50"), { op: "line", item: "P50", set: { ...GOOD, Waits: "The W2 form, the M4 bolts, unit #12 and order 1234567." } }]).state).toBe("ok");
  });

  test("never for an item that isn't open", () => {
    for (const ops of [[{ op: "line", item: "P06", set: GOOD }], [{ op: "line", item: "P99", set: GOOD }],
      [{ op: "row-close", item: "P44", evidence: "done" }, { op: "line", item: "P44", base: base("P44"), set: {} }]])
      expect(run(ops)).toMatchObject({ state: "conflict", reason: expect.stringContaining("isn't an open item") });
  });

  test("two requests in the same minute on different lines both land", () => {
    const r = rig({ [P]: PENDING, [S]: LINES });
    const one = (item: string, s: string) => [{ op: "line", item, base: base(item), set: { Status: s } }];
    r.inbox(["1.json", { id: "lap-line-1", from: A, ops: one("P33", "First.") }], ["2.json", { id: "lap-line-2", from: B, ops: one("P44", "Second.") }]);
    cycle(r.cfg);
    expect([...r.states("lap-line-1"), ...r.states("lap-line-2")]).toEqual(["done", "done"]);
    expect(r.upstream(S)).toMatch(/P33 .* First\. [\s\S]*P44 .* Second\. /);
  }, 60_000);
});

describe("lines that can't be read stop nothing", () => {
  test("the rest of a request lands, its line set aside and named; the round and the count go on", () => {
    for (const bad of [undefined, "# nothing here\n", LINES + "\n" + LINES]) {
      const files = { [P]: PENDING, ...(bad ? { [S]: bad } : {}) };
      expect(run([add("P50")], files)).toMatchObject({ state: "ok" });
      const out = run([add("P50"), { op: "take", item: "P50", for: "x" }, { op: "line", item: "P50", set: GOOD }], files);
      expect(out).toMatchObject({ state: "ok", owed: { items: ["P50"], why: expect.stringContaining("can't be read") } });
      expect([...out.writes.keys()]).toEqual([P]);
    }
    const throws: Tree = { read: (p) => { if (p === S) throw new Error("EIO"); return PENDING; }, sha: () => null };
    expect(plan({ id: "lines-2", from: "cain", kind: "change", summary: "s", ops: [add("P50")] } as any, throws, { at: T0 }).state).toBe("ok");
    const r = rig({ [P]: PENDING, [S]: "# nothing here\n" });
    r.cain({ id: "cain-add-1", ops: [add("P50")] });
    expect(cycle(r.cfg).ok).toBe(true);
    expect(r.states("cain-add-1")).toEqual(["done"]);
    expect(r.kept().owed).toMatchObject({ count: 0, why: expect.stringContaining("can't be read") });
  }, 60_000);

  test("a full file: the rest lands, the line is set aside and named with the reason, and a closed item makes room", () => {
    const full = LINES + "\n" + "x".repeat(MAX_BYTES - Buffer.byteLength(LINES) - 20) + "\n", files = { [P]: PENDING, [S]: full };
    const both = [add("P50"), { op: "line", item: "P50", set: GOOD }];
    const out = run(both, files);
    expect(out).toMatchObject({ state: "ok", owed: { count: 1, items: ["P50"], why: `${S} is at its 200 KB limit` } });
    expect([...out.writes.keys()]).toEqual([P]);
    expect(run([{ op: "line", item: "P33", base: base("P33"), set: { Status: "x".repeat(150) } }], files)).toMatchObject({ state: "rejected", reason: `${S} is at its 200 KB limit, so no line was written` });
    const room = run([...both, { op: "row-close", item: "P44", evidence: "done" }], files);
    expect(room.owed).toBeUndefined();
    expect(room.writes.get(S)).toContain("| P50 | home |");
  });
});

// tools/record-send.sh runs the tools as main has them, so from the merge to the install they are newer than the keeper.
test("the laptop's tool works with the keeper before and after the install", async () => {
  const r = rig({ [P]: PENDING, [S]: LINES });
  const dir = join(r.root, "laptop");
  sh(["git", "clone", "--quiet", r.remote, dir], r.root);
  sh(["git", "config", "user.name", "t"], dir); sh(["git", "config", "user.email", "t@t.example"], dir);
  const c = clone(dir) as any;
  const judged = (ops: unknown[]) => { fetch(c); return check(JSON.stringify({ id: "lap-new-1", from: A, kind: "change", summary: "s", ops }), c, T0); };
  const both = [add("P50"), { op: "line", item: "P50", set: GOOD }];
  // Before: the newest outcome is an older keeper's.
  mkdirSync(join(r.seed, "log/requests"), { recursive: true });
  writeFileSync(join(r.seed, "log/requests/2026-11.jsonl"), JSON.stringify({ id: "old-req-1", from: A, state: "done", at: T0.toISOString() }) + "\n");
  r.g("add", "-A"); r.g("commit", "--quiet", "-m", "log"); r.g("push", "--quiet", "origin", "HEAD:main");
  expect(judged(both)).toMatchObject({ state: "rejected", line: expect.stringContaining("doesn't take a line op yet. Send the rest without it") });
  expect(judged([add("P50")])).toMatchObject({ state: "ok", line: `ok: writes ${P}. Still owed: a line on his site for P50` });
  // After: any request the new keeper has answered shows that it takes one.
  writeFileSync(join(r.root, "req.json"), JSON.stringify({ kind: "change", summary: "Porch light", ops: [add("P50")] }));
  const p = Bun.spawn([process.execPath, resolve(import.meta.dir, "../tools/record-send.ts"), join(r.root, "req.json"), "--wait", "60"],
    { cwd: r.root, env: cleanEnv({ RECORD_CLONE: dir, RECORD_SEND_POLL_MS: "100", CLAUDE_CODE_SESSION_ID: SA }), stdout: "pipe", stderr: "pipe" });
  for (let i = 0; i < 300 && !sh(["git", "ls-tree", "--name-only", "main", "inbox/"], r.remote); i++) await Bun.sleep(100);
  cycle(r.cfg);
  expect(await p.exited).toBe(0);
  expect((await new Response(p.stdout).text()).trim().split("\n").at(-1)).toBe("done. Still owed: a line on his site for P50 (a line op)");
  const row = rowHash(openRow(readFileSync(join(r.cfg.dir, P), "utf8"), "P50")!);
  expect(judged([{ op: "line", item: "P50", base: row, set: GOOD }])).toMatchObject({ state: "ok", line: `ok: writes ${S}` });
}, 90_000);

test.skipIf(!Bun.which("jq"))("record.sh status names the line owed", () => {
  const r = rig({ [P]: PENDING, [S]: LINES });
  r.cain({ id: "cain-add-1", ops: [add("P50")] });
  r.cain({ id: "cain-add-2", ops: [add("P51"), { op: "line", item: "P51", set: GOOD }] });
  cycle(r.cfg);
  const status = (id: string) => sh(["bash", resolve(import.meta.dir, "../rootfs/opt/cain/record.sh"), "status", id], r.root, { env: cleanEnv({ RECORD_OUTCOMES: r.cfg.outcomes }) });
  expect(status("cain-add-1")).toBe("done. Still owed: a line on his site for P50 (1)");
  expect(status("cain-add-2")).toBe("done");
}, 60_000);
