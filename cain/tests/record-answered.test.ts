// An ask on his list leaves only when it is named (a line op with its line's Written). A decisions row by him never takes one off:
// its sender gets the op that would, and each check-in names it. All items are invented.
import { describe, expect, test } from "bun:test";
import { MAX_BYTES, asksUp, openRow, parseRequest, plan, rowHash, type Request, type Tree } from "../rootfs/opt/cain/record/core.ts";
import { blobSha, cycle } from "../rootfs/opt/cain/record/main.ts";
import { surfaceLines } from "../rootfs/opt/cain/surface/export/lib.ts";
import { A, B, T0, rig } from "./rig.ts";

const P = "state/PENDING.md", S = "state/surface.md", D = "state/decisions.md";
const row = (id: string, more: { who?: string; next?: string; waits?: string } = {}) =>
  `| ${id} | A thing of his | ${more.who ?? "Cain"} | ${more.next ?? "Compare three"} | ${more.waits ?? ""} | It works | Nov 7 |\n`;
const list = (...rows: string[]) => "# Pending\n\n## Open\n\n| ID | Item | Who | Next step | Waits for | Done when | Since |\n|---|---|---|---|---|---|---|\n"
  + rows.join("") + "\n## Done\n\n| Item | Date |\n|---|---|\n| P06 Old: done | Nov 1 |\n";
const HEAD = "# Surface lines\n\n| Id | Area | Theme | Title | Status | Waits | Done | Move | Asked | Written |\n|---|---|---|---|---|---|---|---|---|---|\n";
const line = (id: string, move = "you", waits = id === "P90" ? "Your pick of two." : "Your pick of gate.", written = "2026-10-01T12:00:00.000Z") =>
  `| ${id} | home |  | Garden shed | Two sheds \\| both fit. | ${waits} | One is up. | ${move} | Nov 9 | ${written} |\n`;
const PEND = list(row("P90"), row("P91"), row("P92")), LINES = HEAD + line("P90") + line("P91") + line("P92", "cain", "Cain: a quote.");
const HEADD = "# Decisions\n\n| Date | Decision | By | Why |\n|---|---|---|---|\n", OLD = "| Nov 9, 2026 | P90 Q1, wood or metal? | Dane | Wood |\n";
const FILES = { [P]: PEND, [S]: LINES, [D]: HEADD + OLD };
type Files = Record<string, string>;
const treeOf = (files: Files): Tree => ({ read: (p) => files[p] ?? null, sha: (p) => (p in files ? blobSha(files[p]) : null) });
const run = (ops: unknown[], files: Files = FILES, at = T0, more = {}) => {
  const { req, error } = parseRequest(JSON.stringify({ id: "answer-1", from: "cain", kind: "change", summary: "s", ops }));
  if (error) throw new Error(error);
  return plan(req as Request, treeOf(files), { at, ...more }) as any;
};
const say = (text: string, path = D) => ({ op: "append", path, text });
const lineOp = (item: string, set = {}, pend = PEND) => ({ op: "line", item, base: rowHash(openRow(pend, item)!), set });
const W = "2026-10-01T12:00:00.000Z";
const named = (item: string, written = W, pend = PEND) => ({ op: "line", item, base: rowHash(openRow(pend, item)!), written, set: { Move: "cain", Waits: "" } });
const Q = "| Nov 11, 2026 7:30 AM | P90 Q2, which shed? | Owner | \"the small one\" |";
const asksHim = (t: string) => surfaceLines(t)!.filter((l) => l.move === "you").map((l) => l.id);

describe("no row takes an ask off his list", () => {
  test("the shapes the real rows have: filed whole, every line as it was, and the sender gets the op for each ask still up", () => {
    const rows: [string, string[]][] = [
      ["| Nov 11, 2026 7:30 AM | P90 (no question): the shed colour | Owner | \"eh, maybe blue\" |", ["P90"]],   // a remark
      ["| Nov 11, 2026 7:30 AM | P90, the shed colour | Owner | \"not now\" |", ["P90"]],
      ["| Nov 11, 2026 7:30 AM | P90 Q1, wood or metal? | Owner (tap) | Metal |", ["P90"]],                        // an older question's tap
      ["| Nov 11, 2026 7:30 AM | P90 Q2, which shed? | Owner | small |", ["P90"]], ["| P90 Q2 | Nov 11 2026 7:30 AM | Owner (from his site) | small |", ["P90"]],
      ["| Nov 11, 2026, about 7:30 AM (tap relayed 7:35 AM) | P90 Q2, which shed? | Owner | small |", ["P90"]], ["| Nov 11, 2026 7:30 AM (by the clock when relayed) | P90 Q2 | Owner | small |", ["P90"]],
      ["| Nov 11, 2026 | P90 Q2, which shed? | Owner | small |", ["P90"]], ["| 2026-11-11 | p90 | owner: small | |", ["P90"]],   // a day only
      ["| Nov 11, 2026 7:30 AM | P90 and P91, the two sheds | Owner | yes |", ["P90", "P91"]], ["| Nov 11, 2026 7:30 AM | P90, P91 - which first? | Owner | P90 |", ["P90", "P91"]],
      ["| Nov 11, 2026 7:30 AM | P90 Q2, P91 Q1, P92: all three | Owner | yes |", ["P90", "P91"]], ["| Nov 11, 2026 7:30 AM | The gate goes before P91 | Owner | yes |", ["P91"]],
      ["| Nov 2, 2026 | P90, the roof | Owner | tin |", ["P90"]], ["| Nov 11, 2026 7:30 AM | P901, the well, and P9 | Owner | deep |", []], ["| Nov 11, 2026 7:30 AM | P92, the quote | Owner | fine |", []],
      ["| Nov 11, 2026 7:30 AM | P90, which shed? | Robin | small |", []], ["- Nov 11, 2026 7:30 AM, Owner: P90, small.", []]];
    for (const [r, ids] of rows) {
      const out = run([say(r)]);
      expect([r, out.state, [...out.writes.keys()], out.writes.get(D)]).toEqual([r, "ok", [D], `${FILES[D]}${r}\n`]);
      expect([r, out.asks]).toEqual([r, Object.fromEntries(ids.map((id) => [id, W]))]);
      expect(out.note).toBe(ids.length ? `still asking him: ${ids.join(", ")}. If he settled it, send ${ids.map((id) => JSON.stringify(named(id))).join(" and ")}` : undefined);
    }
    // All of them at once, in any decisions.md, a new one too.
    for (const op of [say(rows.map(([r]) => r).join("\n")), say(Q, "areas/home/decisions.md"), { op: "put", path: "areas/home/decisions.md", content: HEADD + Q, base: "new" }]) {
      const out = run([op]);
      expect([out.state, out.writes.has(S), Object.keys(out.asks).includes("P90")]).toEqual(["ok", false, true]);
    }
    expect(run([say(Q, "areas/home/open.md")]).asks).toEqual({});
  });

  test("a row already there, an ask written in the same request, a private line or a list that can't be read says nothing", () => {
    expect(run([say(Q)], { ...FILES, [D]: HEADD + Q + "\n" }).note).toBeUndefined();
    const put = (content: string) => ({ op: "put", path: S, content, base: blobSha(LINES) });
    expect(run([say(Q), put(LINES.replace(line("P90"), line("P90", "you", "Your pick of colour.", "2026-11-11T12:59:00.000Z")))]).asks).toEqual({});
    expect(run([say(Q), { op: "line", item: "P90", base: named("P90").base, set: {} }]).note).toBeUndefined();   // still true: judged
    expect(run([say(Q), { op: "row-close", item: "P90", evidence: "done" }]).note).toBeUndefined();
    expect(run([say(Q)], { ...FILES, [S]: LINES.replace("pick of two.", "pick of two. #private") }).note).toBeUndefined();
    for (const more of [{ [S]: "# nothing here\n" }, { [P]: "# Pending\n" }]) expect(run([say(Q)], { ...FILES, ...more })).toMatchObject({ state: "ok", asks: {} });
  });
});

describe("an ask leaves when the sender names it", () => {
  test("the op the sender was given takes that ask off, alone or with the row, and no other line changes", () => {
    const op = JSON.parse(run([say(Q)]).note.split(", send ")[1]);
    for (const ops of [[op], [say(Q), op], [op, say(Q)]]) {
      const out = run(ops);
      expect(out.note).toBeUndefined();
      expect(out.asks).toEqual({});
      expect(asksHim(out.writes.get(S))).toEqual(["P91"]);
      expect(out.writes.get(S)).toContain(line("P91"));
      // Sent as given: no words to fill in reach his site, and the settled ask's own are gone.
      expect(surfaceLines(out.writes.get(S))!.find((l) => l.id === "P90")!.waits).toBeNull();
    }
    // The row beside it, changed in the same request.
    const row2 = run([say(Q), { op: "row", item: "P90", base: op.base, set: { "Next step": "Order it" } }]);
    expect(JSON.parse(row2.note.split(", send ")[1]).base).toBe(rowHash(openRow(row2.writes.get(P), "P90")!));
  });

  test("an op that names no ask, or an older one, takes nothing off; the rest of its request lands, and it gets the op that fits", () => {
    const newer = "2026-11-11T12:00:00.000Z", files = { ...FILES, [S]: LINES.replace(line("P90"), line("P90", "you", "Your pick of colour.", newer)) };
    const { written: _, ...bare } = named("P90");
    for (const op of [bare, named("P90"), { ...named("P90"), written: 5 }, { ...bare, set: { Move: "queued" } }]) {
      const why = `the line op for P90 doesn't name the ask now up (its line's Written), so it stays. Also, still asking him: P90. If he settled it, send ${JSON.stringify(named("P90", newer))}`;
      expect(run([say(Q), op], files)).toMatchObject({ state: "ok", note: why, asks: { P90: newer } });
      expect(run([say(Q), op], files).writes.has(S)).toBe(false);
      expect(run([op], files)).toMatchObject({ state: "rejected", reason: why });
    }
    expect(asksHim(run([named("P90", newer)], files).writes.get(S))).toEqual(["P91"]);
    // What takes nothing off needs no name: other words on an ask, a new ask, a line that is Cain's.
    for (const op of [{ ...bare, set: { Status: "Two are left." } }, { ...bare, set: { Move: "you" } }, { ...bare, set: { Move: " You " } }, { ...bare, item: "P92", base: named("P92").base, set: { Move: "queued" } }]) expect(run([op], files).writes.has(S)).toBe(true);
  });
});

test("an op refused on its own: its sender and Cain read the whole op to send, with the longest id and every cell a full one", () => {
  const id = "ABC1234567", at = "2026-10-01T12:00:00.000Z", pend = list(row(id, { next: "x".repeat(400) }), row("P91"), row("P92"));
  const files = { ...FILES, [P]: pend, [S]: LINES + line(id, "you", "y".repeat(150), at) }, { written: _, ...old } = named(id, at, pend);
  const r = rig(files);
  r.inbox(["1.json", { id: "lap-old-1", from: A, ops: [old] }]);
  r.cain({ id: "cain-old-1", ops: [old, ...["P91"].map((i) => ({ op: "line", item: i, base: rowHash(openRow(pend, i)!), set: { Move: "cain" } }))] });
  cycle(r.cfg);
  expect(r.states("lap-old-1")).toEqual(["rejected"]);
  expect(r.reason("lap-old-1")).toEndWith(`, send ${JSON.stringify(named(id, at, pend))}`);
  const both = `, send ${JSON.stringify(named(id, at, pend))} and ${JSON.stringify(named("P91"))}`;
  expect(r.reason("cain-old-1")).toEndWith(both);
  expect(r.relayed().replaceAll("\\\"", "\"")).toContain(both);
  expect(asksHim(r.upstream(S)!)).toContain(id);
}, 60_000);

describe("each check-in names an ask that may be answered, until it is settled", () => {
  test("let go once its line is written again, goes or stops asking, or its item closes; not when the file can't be read", () => {
    const at = { P90: W };
    expect(asksUp(PEND, LINES, at)).toEqual(at);
    for (const s of [HEAD + line("P90", "you", "Your pick of colour.", "2026-11-11T13:00:00.000Z"), HEAD + line("P90", "cain"), HEAD + line("P91")]) expect(asksUp(PEND, s, at)).toEqual({});
    expect(asksUp(list(row("P91")), LINES, at)).toEqual({});
    for (const s of [null, "# nothing here\n"]) expect(asksUp(PEND, s, at)).toEqual(at);
  });

  test("through the keeper: the row is on record, its sender and Cain get the op, and the list lasts over a restart until each is settled", () => {
    const r = rig(FILES);
    r.inbox(["1.json", { id: "lap-row-1", from: A, ops: [say(`${Q}\n| Nov 11, 2026 | P91, which gate? | Owner | oak |`)] }]);
    expect(cycle(r.cfg).ok).toBe(true);
    expect(r.states("lap-row-1")).toEqual(["done"]);
    expect(r.upstream(D)).toContain(Q);
    expect(asksHim(r.upstream(S)!)).toEqual(["P90", "P91"]);
    for (const said of [r.reason("lap-row-1"), r.relayed()]) expect(String(said).replaceAll("\\\"", "\"")).toContain(JSON.stringify(named("P91")));
    expect(r.kept().asks).toEqual({ P90: W, P91: W });
    r.running(new Date(T0.getTime() + 30 * 3_600_000));
    r.cain({ id: "cain-note-1", ops: [{ op: "note", item: "P92", text: "x" }] });
    cycle(r.cfg);
    expect(r.kept().asks).toEqual({ P90: W, P91: W });
    r.cain({ id: "cain-line-1", ops: [named("P90")] });
    cycle(r.cfg);
    expect(r.kept().asks).toEqual({ P91: W });
    r.cain({ id: "cain-line-2", ops: [{ op: "line", item: "P91", base: named("P91").base, set: {} }] });   // the ask stands
    cycle(r.cfg);
    expect(r.kept().asks).toEqual({});
    expect(asksHim(r.upstream(S)!)).toEqual(["P91"]);
  }, 90_000);
});
