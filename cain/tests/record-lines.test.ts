// His site's lines (state/surface.md): the line op, and the lines a request leaves owed. All items are invented.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { check, clone, fetch } from "../tools/record-lib.ts";
import { MAX_BYTES, OWED_MAX, openRow, owedLines, parseRequest, plan, rowHash, stillOld, type Request, type Tree } from "../rootfs/opt/cain/record/core.ts";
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

  test("an item that goes to Done takes its line with it, so opened again it owes one", () => {
    for (const nl of ["\n", "\r\n"]) {
      const out = run([{ op: "row-close", item: "P33", evidence: "done" }], { [P]: PENDING, [S]: LINES.replace(/\n/g, nl) });
      expect(out.writes.get(S)).toBe((HEAD + line("P11") + line("P44")).replace(/\n/g, nl));
      expect(out.owed).toBeUndefined();
    }
    const closed = PENDING.replace(/\| P44 .*\n/, "");
    expect(run([{ op: "put", path: P, content: PENDING, base: blobSha(closed) }], { [P]: closed, [S]: HEAD + line("P11") + line("P33") }).owed.items).toEqual(["P44"]);
  });
});

describe("a line older than its row's last edit", () => {
  const row = (set: Record<string, string>) => ({ op: "row", item: "P33", base: base("P33"), set });
  test("is owed when any cell changes, not when the line is written with it", () => {
    for (const set of [{ Who: "Sam" }, { "Waits for": "the paint to dry" }, { "Next step": "Paint it" }, { Item: "Another name" }, { "Done when": "It shines" }]) {
      expect(run([row(set)])).toMatchObject({ state: "ok", owed: { count: 1, items: ["P33"] } });
      expect(run([row(set), { op: "line", item: "P33", base: base("P33"), set: {} }]).owed).toBeUndefined();
    }
  });
  test("a note, a hold, the same text again, other spacing or a sort of either file makes none old", () => {
    const sorted = (t: string) => t.replace(/(\| P33 .*\n)(\| P44 .*\n)/, "$2$1");
    const sort = (path: string, t: string) => ({ op: "put", path, content: sorted(t), base: blobSha(t) });
    const spaced = PENDING.replace(/^\| P33 \| /m, "|  P33 |   ").replace(/\n/g, "\r\n"), who = /^\| P33 \|[^|]*\|\s*([^|]*?)\s*\|/m.exec(PENDING)![1];
    expect(sorted(PENDING)).not.toBe(PENDING);
    expect(spaced).toContain("|  P33 |   ");
    for (const ops of [[{ op: "note", item: "P33", text: "Sam rang" }], [{ op: "take", item: "P33", for: "chat: paint" }],
      [row({ Who: who }), { op: "note", item: "P33", text: "x" }], [{ op: "put", path: P, content: spaced, base: blobSha(PENDING) }], [sort(P, PENDING), sort(S, LINES)]]) {
      const out = run(ops);
      expect([out.state, out.owed, out.old]).toEqual(["ok", undefined, {}]);
    }
  });
  const FAR = "2099-01-01T00:00:00.000Z", at = (min: number) => new Date(T0.getTime() + min * 60_000).toISOString();
  const wrote = (t: string, was = LINES) => was.replace(/(\| P33 .*\| )\S+ \|\n/, `$1${t} |\n`);
  test("only a later Written that isn't past now counts as written again", () => {
    const put = (t: string, was = LINES) => run([row({ Who: "Sam" }), { op: "put", path: S, content: wrote(t, was), base: blobSha(was) }], { [P]: PENDING, [S]: was }).owed?.items;
    for (const t of ["2026-11-09T12:00:00.000Z", FAR, at(6), "soon"]) expect(put(t)).toEqual(["P33"]);
    for (const t of [at(-1), at(0), at(4)]) expect(put(t)).toBeUndefined();
    expect(put(at(0), wrote(FAR))).toBeUndefined();   // the time before was no time at all
  });
  test("a line op is later than the Written it replaces, though its clock is a little behind; a time far ahead is replaced by now's", () => {
    for (const [was, now] of [[at(4), at(4).replace(".000Z", ".001Z")], [at(-9), at(0)], [FAR, at(0)], ["soon", at(0)]]) {
      const out = run([row({ "Next step": "Paint it" }), { op: "line", item: "P33", base: base("P33"), set: {} }], { [P]: PENDING, [S]: wrote(was) });
      expect([out.owed, out.old]).toEqual([undefined, {}]);
      expect(/\| P33 .*\| (\S+) \|\n/.exec(out.writes.get(S))![1]).toBe(now);
    }
  });
  test("an old time is let go once its line is written again or gone, and kept while the lines can't be read", () => {
    const old = { P33: "2026-11-10T12:00:00.000Z" }, now = T0.getTime();
    expect(stillOld(LINES, old, now)).toEqual(old);
    for (const text of [wrote(at(0)), LINES.replace(line("P33"), "")]) expect(stillOld(text, old, now)).toEqual({});
    for (const text of [null, LINES + "\n" + LINES]) expect(stillOld(text, old, now)).toEqual(old);
  });
  test("the check-in's list names it until the line is written again, over a restart too", () => {
    const early = "2026-11-09T12:00:00.000Z";
    const r = rig({ [P]: PENDING, [S]: LINES.replace(line("P33"), line("P33", "Being built now.", early)) });
    const next = `${r.cfg.holds}.next`, clock = r.cfg.now!;
    let pushed = "";   // the keeper's own note of a push, read before its save takes it away
    r.cfg.now = () => { if (existsSync(next)) pushed = readFileSync(next, "utf8"); return clock(); };
    const owed = (id: string, ops: unknown[]) => { r.cain({ id, ops }); cycle(r.cfg); expect(r.outcome(id).state).toBe("done"); return r.kept().owed; };
    expect(owed("cain-who-1", [row({ Who: "Sam" })])).toEqual({ count: 1, items: ["P33"] });
    expect(owed("cain-note-1", [{ op: "note", item: "P44", text: "x" }])).toEqual({ count: 1, items: ["P33"] });
    // It stopped right after its push: the note of what it pushed is there, its save isn't.
    expect(JSON.parse(pushed).state.old).toEqual({ P33: early });
    const { old: _, ...before } = r.kept();
    writeFileSync(next, pushed);
    writeFileSync(r.cfg.holds!, JSON.stringify(before));
    const text = r.upstream(S)!;
    expect(owed("cain-put-1", [{ op: "put", path: S, content: wrote(FAR, text), base: blobSha(text) }])).toEqual({ count: 1, items: ["P33"] });
    expect(r.kept().old).toEqual({ P33: early });
    const now = rowHash(openRow(r.upstream(P), "P33")!);
    expect(owed("cain-line-1", [{ op: "line", item: "P33", base: now, set: {} }])).toEqual({ count: 0, items: [] });
    expect(r.kept().old).toEqual({});
  }, 60_000);
});

describe("a put of the whole file is held to the same words", () => {
  const put = (content: string, was = LINES, more: unknown[] = []) => run([{ op: "put", path: S, content, base: blobSha(was) }, ...more], { [P]: PENDING, [S]: was });
  const refused = (r: any, why: string) => expect([r.state, r.reason, r.writes]).toEqual(["rejected", `${S} isn't in plain words: ${why}`, undefined]);
  const OLD = LINES.replace(line("P44"), line("P44", "The pull request for P33 is open."));

  test("one bad line refuses it whole, naming the line and the word", () => {
    refused(put(LINES.replace(line("P33"), line("P33", "Waits on P11 now.")), LINES, [add("P50")]), 'P33 Status "P11"');
    refused(put(LINES + line("P99", "It is in notes.md now.")), 'P99 Status "notes.md"');
    refused(put(LINES.replace(line("P33"), line("P33", "After P50.")), LINES, [add("P50")]), 'P33 Status "P50"');   // added later in the same request
    refused(run([{ op: "append", path: S, text: line("P99", "PR 12 is open.") }]), 'P99 Status "PR 12"');
    refused(put(LINES + line("P99").replace("A thing of his", "Fix PR 12").replace("|  | It works.", "| After #345. | See P11.")), 'P99 Title "PR 12"; P99 Waits "#345"; P99 Done "P11"');
    // A row kept outside the table was never on his site: joined to it, it is a new line.
    for (const gap of ["\n", "\n| Id | Other |\n|---|---|\n"]) {
      const bad = line("P99", "PR 12 is open."), aside = put(LINES + gap + bad);
      expect(aside.writes.get(S)).toBe(LINES + gap + bad);
      refused(put(LINES + bad, LINES + gap + bad), 'P99 Status "PR 12"');
    }
    const many = put(HEAD + ["P11", "P33", "P44"].map((id) => line(id, `The ${"n".repeat(40)}.json file and PR 12.`)).join(""));
    refused(many, `P11 Status "${"n".repeat(20)}"; P11 Status "PR 12"; P33 Status "${"n".repeat(20)}" and 3 more`);
    expect(many.reason.length).toBeLessThanOrEqual(160);
  });

  test("a line that was there never blocks one, however the rest changes; nor does a private one", () => {
    const edit = OLD.replace(line("P33"), line("P33", "Nearly there."));
    const [p11, p33, p44] = edit.split("\n").slice(-4);
    for (const [now, was] of [[edit, OLD], [HEAD + [p44, p33, p11, ""].join("\n"), OLD], [edit.replace(/\n/g, " \r\n"), OLD], [OLD, OLD + "\n" + HEAD],
      [LINES + line("P99", "#private see PR 12."), LINES]]) expect(put(now, was)).toMatchObject({ state: "ok" });
    refused(put(OLD.replace("P33 is open", "P33 is shut"), OLD), 'P44 Status "pull request"; P44 Status "P33"');
  });
});

describe("a line leaves only with its item", () => {
  const putList = (content: string, files: Record<string, string> = { [P]: PENDING, [S]: LINES }, more: unknown[] = []) =>
    run([{ op: "put", path: P, content, base: blobSha(files[P]) }, ...more], files);
  const SEP = "|---|---|---|---|---|---|---|\n", again = PENDING.replace("| P06 Turkey", "| P44 Again: done once | Nov 2 |\n| P06 Turkey");

  test("an open list that can't be read takes none off", () => {
    for (const broken of [PENDING.replace("## Open\n", "## Open\n\n### x\n"), PENDING.replace("## Open", "## Opened"), PENDING.replace(SEP, "")]) {
      expect(broken).not.toBe(PENDING);
      const out = putList(broken);
      expect(out.state).toBe("ok");
      expect([...out.writes.keys()]).toEqual([P]);
      expect(out.note).toBeUndefined();
      // Nor the line of an item opened again, which has an old row in Done.
      const old = putList(broken.replace("| P06 Turkey", "| P44 Again: done once | Nov 2 |\n| P06 Turkey"), { [P]: again, [S]: LINES });
      expect([...old.writes.keys()]).toEqual([P]);
      expect(old.note).toBeUndefined();
    }
    // Moved out of the list but not to Done: the line stays.
    expect(putList(PENDING.replace(/\| P44 .*\n/, "")).writes.has(S)).toBe(false);
  });

  test("a put that damages the list and closes one item takes that item's line only", () => {
    const shut = (t: string) => t.replace(/\| P33 .*\n/, "").replace("| P06 Turkey", "| P33 Org: done | Nov 11 |\n| P06 Turkey");
    // P44 was opened again, so it has an old row in Done; its row in the list can't be read, or was cut away.
    for (const broken of [shut(again).replace(SEP, ""), shut(again).replace("| P44 | Calendar", "\n| P44 | Calendar")]) {
      const out = putList(broken, { [P]: again, [S]: LINES });
      expect(out).toMatchObject({ state: "ok" });
      expect(out.writes.get(S)).toBe(HEAD + line("P11") + line("P44"));
      expect(out.note).toBeUndefined();
    }
    // Nor does a line for P44 put in with the damaged list come off.
    const less = HEAD + line("P11") + line("P33");
    expect(putList(again.replace(SEP, ""), { [P]: again, [S]: less }, [{ op: "put", path: S, content: LINES, base: blobSha(less) }]).writes.get(S)).toBe(LINES);
    // Closed again, it goes: its second row in Done counts.
    expect(run([{ op: "row-close", item: "P44", evidence: "done" }], { [P]: again, [S]: LINES }).writes.get(S)).toBe(HEAD + line("P11") + line("P33"));
  });

  test("two rows whose ids differ only in case share the line until both are closed", () => {
    const twin = PENDING.replace("| P44 |", "| p33 | Again | Cain | | | | Nov 9 |\n| P44 |");
    for (const [id, open] of [["p33", /\| p33 .*\n/], ["P33", /\| P33 .*\n/]] as const) {
      const once = run([{ op: "put", path: P, content: twin.replace(open, "").replace("| P06 Turkey", `| ${id} Again: done | Nov 11 |\n| P06 Turkey`), base: blobSha(twin) }], { [P]: twin, [S]: LINES });
      expect(once).toMatchObject({ state: "ok" });
      expect(once.writes.has(S)).toBe(false);
    }
  });

  test("a put that brings back a closed item's line has it taken off; any other line stays", () => {
    const put = (content: string, files: Record<string, string> = { [P]: PENDING, [S]: LINES }) => run([{ op: "put", path: S, content, base: blobSha(files[S]) }], files);
    const out = put(LINES.replace("Being built now.", "Nearly there.") + line("P06") + line("P99"));
    expect(out.writes.get(S)).toBe(LINES.replace("Being built now.", "Nearly there.") + line("P99"));
    const why = "the line put back for P06 was taken off his site: in Done, not open";
    expect(out.note).toBe(why);
    // Nothing else in it: the refusal names the item too. Two lines for it both go.
    expect(put(LINES + line("P06") + line("P06", "Again."))).toMatchObject({ state: "rejected", reason: why });
    const r = rig({ [P]: PENDING, [S]: LINES });
    r.cain({ id: "cain-put-1", ops: [{ op: "put", path: S, content: LINES.replace("Being built now.", "Nearly there.") + line("P06"), base: blobSha(LINES) }] });
    cycle(r.cfg);
    expect(r.outcome("cain-put-1")).toMatchObject({ state: "done", reason: why });
    expect(r.relayed()).toContain(`Request cain-put-1, from cain, is done, but ${why}.`);
    // One there before the request isn't this request's.
    const had = LINES + line("P06");
    expect(put(had + line("P99"), { [P]: PENDING, [S]: had }).writes.get(S)).toBe(had + line("P99"));
  }, 60_000);
});

describe("the line op", () => {
  test("changes only the cells set and the time; an empty set only the time; the row must be as it was read", () => {
    const out = run([{ op: "line", item: "p33", base: base("P33"), set: { Status: "Waiting for the part." } }]).writes.get(S);
    expect(out).toBe(LINES.replace(line("P33"), `| P33 | home | | A thing of his | Waiting for the part. | | It works. | cain | | ${T0.toISOString()} |\n`));
    expect(run([{ op: "line", item: "P33", base: base("P33"), set: {} }]).writes.get(S)).toContain(`| Being built now. | | It works. | cain | | ${T0.toISOString()} |`);
    expect(run([{ op: "line", item: "P33", set: {} }])).toMatchObject({ state: "rejected", reason: "line P33: needs base, its row's hash as read" });
    expect(run([{ op: "line", item: "P33", base: base("P11"), set: {} }])).toMatchObject({ state: "conflict" });
    // A line keeps its own line end, whatever the one above has.
    const mixed = HEAD.replace(/\n/g, "\r\n") + line("P11") + line("P33").replace("\n", "\r\n") + line("P44");
    const one = (id: string) => run([{ op: "line", item: id, base: base(id), set: {} }], { [P]: PENDING, [S]: mixed }).writes.get(S).split("\n").map((l: string) => l.endsWith("\r"));
    for (const id of ["P11", "P33", "P44"]) expect(one(id)).toEqual(mixed.split("\n").map((l) => l.endsWith("\r")));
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
  const help = Bun.spawnSync([process.execPath, resolve(import.meta.dir, "../tools/record-send.ts")], { cwd: r.root, env: cleanEnv({ RECORD_CLONE: dir, CLAUDE_CODE_SESSION_ID: SA }) });
  expect(help.stdout.toString()).toContain("for an item's line on his site use a line op, not a put of state/surface.md");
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
