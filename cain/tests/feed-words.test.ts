// Cain 0.35.7: the baseline of a carried approval is a row's words, not its number; the dry run his card is for; and
// the pause told to Cain once. The rules alone, on invented rows (the loop is in surface-feed.test.ts).
import { describe, expect, test } from "bun:test";
import * as C from "../rootfs/opt/cain/feed/core.ts";
import { rowTexts } from "../rootfs/opt/cain/feed/main.ts";
import { rowIdPrint } from "../rootfs/opt/cain/surface/export/lib.ts";

const HEAD = "| id | area | theme | title | status | waits | done | move | asked | written |\n|--|--|--|--|--|--|--|--|--|--|\n";
const line = (id: string, title: string, status = "open", written = "") => `| ${id} | home | | ${title} | ${status} | | when it is booked | you | | ${written} |\n`;
const P = (id: string) => rowIdPrint({ id, raw: "" });
const R = P("P7"), S = P("P8"), U = P("P9");
const words = (...l: string[]) => rowTexts(HEAD + l.join(""));

describe("a row's words, as root reads them from the record", () => {
  test("the digest moves with the title, status, waits or done, and with nothing else of the line", () => {
    const a = words(line("P7", "Juniper visit"))[R];
    expect(a).toMatch(/^[0-9a-f]{16}$/);
    expect(words(line("p7", "Juniper visit", "open", "2026-12-01T10:00:00Z"))[R]).toBe(a);
    expect(words(line("P7", "Juniper visit").replace("| home |", "| work |").replace("| you |", "| cain |"))[R]).toBe(a);
    expect(words(line("P7", "A visit"))[R]).not.toBe(a);
    expect(words(line("P7", "Juniper visit", "booked"))[R]).not.toBe(a);
    expect(words(line("P8", "Juniper visit"))[R]).toBeUndefined();
  });
  test("no line, two lines for one row, no table, or no file: no words, so nothing rests on them", () => {
    expect(words(line("P7", "One"), line("P7", "Two"), line("P8", "Other"))).toEqual({ [S]: words(line("P8", "Other"))[S] });
    expect(rowTexts("no table here\n")).toEqual({});
    expect(rowTexts(null)).toEqual({});
    expect(rowTexts(HEAD + line("P7", "One") + "\n" + HEAD + line("P8", "Other"))).toEqual({});
  });
});

describe("the baseline under a carried approval", () => {
  const rows = (held: string[], up: string[]) => ({ held, up });
  const base = (texts?: Record<string, string[]>): C.Base => ({ id: "e", held: [R, S], noId: false, ...(texts ? { texts } : {}) });
  const REFUSED = "1 row the last approved upload held back would go up";
  const w0 = words(line("P7", "Juniper visit")), w1 = words(line("P7", "A visit")), w2 = words(line("P7", "Juniper again"));
  test("a held row let up with the words it was held with is refused: the code let it up, not the record", () => {
    const b = base({ [R]: [w0[R]] });
    expect(C.baseRefuses(b, rows([S], [R, U]), w0, true)).toBe(REFUSED);
    expect(C.baseRefuses(b, rows([S], [R, U]), w0)).toBe(REFUSED);
  });
  test("under a proven carry the same row with words never held goes up, as under his own approval; a new row is untouched", () => {
    const b = base({ [R]: [w0[R]] });
    expect(C.baseRefuses(b, rows([S], [R, U]), w1, true)).toBeNull();
    expect(C.baseRefuses(b, rows([R, S], [U]), w0, true)).toBeNull();
  });
  test("a new exporter's first upload lets up no baseline row for new words: only one on his site already with these very words", () => {
    const b = base({ [R]: [w0[R]] });
    expect(C.baseRefuses(b, rows([S], [R, U]), w1)).toBe(REFUSED);
    expect(C.baseRefuses(b, rows([S], [R, U]), w1, false)).toBe(REFUSED);
    // It went up under the proven carry with w1: the next exporter may keep it up with w1, and with nothing else.
    C.noteUp(b, rows([S], [R, U]), { ...w1, [U]: "f".repeat(16) });
    expect(b.out).toEqual({ [R]: w1[R] });
    expect(C.baseRefuses(b, rows([S], [R, U]), w1)).toBeNull();
    expect(C.baseRefuses(b, rows([S], [R, U]), w2)).toBe(REFUSED);
    expect(C.baseRefuses(b, rows([S], [R, U]), w0)).toBe(REFUSED);
    expect(C.baseRefuses(b, rows([S], [R, U]), {})).toBe(REFUSED);
    // Held again at a later upload: no longer on his site, so nothing of it is kept as up.
    C.noteUp(b, rows([R, S], [U]), w1);
    expect(b.out).toEqual({});
    expect(C.baseRefuses(b, rows([S], [R, U]), w1)).toBe(REFUSED);
    C.noteUp(b, rows([S], [R]), {});
    expect(b.out).toEqual({});
  });
  test("no words kept for the row, none readable now, or a baseline from before 0.35.7: refused as before", () => {
    const no = (bb: C.Base | undefined, r: { held: string[]; up: string[] } | null, now?: C.Texts) => C.baseRefuses(bb, r, now, true);
    expect(no(base(), rows([S], [R]), w1)).toBe(REFUSED);
    expect(no(base({ [S]: ["0".repeat(16)] }), rows([S], [R]), w1)).toBe(REFUSED);
    expect(no(base({ [R]: [] }), rows([S], [R]), w1)).toBe(REFUSED);
    expect(no(base({ [R]: [w0[R]] }), rows([S], [R]), {})).toBe(REFUSED);
    expect(no(base({ [R]: [w0[R]] }), rows([S], [R]))).toBe(REFUSED);
    expect(no(base({ [R]: [w0[R]] }), rows([S], [R]), words(line("P7", "One"), line("P7", "Two")))).toBe(REFUSED);
    expect(no({ ...base({ [R]: [w0[R]] }), noId: true }, rows([S], []), w1)).toMatch(/no stable id/);
    expect(no(base({ [R]: [w0[R]] }), null, w1)).toMatch(/no row digests/);
    expect(no(undefined, rows([], []), w1)).not.toBeNull();
  });
  test("words a later check still held are kept, so the exporter can't let them up afterwards, nor words put back", () => {
    const b = base({ [R]: [w0[R]] });
    // Reworded, still private, still held: those words join the baseline.
    C.noteHeld(b, rows([R, S], [U]), w2);
    expect(b.texts![R]).toEqual([w0[R], w2[R]]);
    C.noteHeld(b, rows([R, S], [U]), w2);
    expect(b.texts![R]).toHaveLength(2);
    expect(C.baseRefuses(b, rows([S], [R]), w2, true)).toBe(REFUSED);
    // Reworded again and let up; then the first words come back and the exporter lets them up: refused.
    expect(C.baseRefuses(b, rows([S], [R]), w1, true)).toBeNull();
    expect(C.baseRefuses(b, rows([S], [R]), w0, true)).toBe(REFUSED);
    // A row up, a row outside the baseline, or a row with no words adds nothing.
    C.noteHeld(b, rows([U], [R]), { ...w1, [U]: "f".repeat(16) });
    C.noteHeld(b, rows([S], []), w1);
    expect(b.texts).toEqual({ [R]: [w0[R], w2[R]] });
    // A baseline from before 0.35.7 learns a row's words only from a check that held it.
    const old = base();
    C.noteHeld(old, rows([R, S], []), w0);
    expect([C.baseRefuses(old, rows([S], [R]), w0, true), C.baseRefuses(old, rows([S], [R]), w1, true)]).toEqual([REFUSED, null]);
    C.noteHeld(undefined, rows([R], []), w0);
    C.noteHeld({ id: "e", noId: false }, rows([R], []), w0);
  });
});

describe("the dry run his card is for, and the pause told to Cain", () => {
  test("the newest passing dry run under this filter since the last upload; its numbers, or its notice's", () => {
    const d = (owner: string, at: number, pass = true): { owner: string; pass: boolean; prints?: string[]; at: number } => ({ owner, pass, prints: [], at });
    const dry = { ["a".repeat(16)]: d("o1", 5), ["b".repeat(16)]: d("o1", 9), ["c".repeat(16)]: d("o2", 12), ["d".repeat(16)]: d("o1", 11, false), ["e".repeat(16)]: { ...d("o1", 13), prints: undefined }, bad: d("o1", 20) };
    expect(C.standingDry(dry, "o1", 4)![0]).toBe("b".repeat(16));
    expect(C.standingDry(dry, "o1", 9)).toBeNull();
    expect(C.standingDry({}, "o1", 0)).toBeNull();
    const id = "0123456789abcdef";
    expect(C.dryNumbers(`${id} 212 9 5 198 3 2`, id)).toEqual([212, 9, 5, 198, 3, 2]);
    expect(C.dryNumbers(`${id} 212 9 5 198 3 2 again`, id)).toEqual([212, 9, 5, 198, 3, 2]);
    for (const c of [undefined, "failed exit 1", `${"f".repeat(16)} 1 2 3 4 5 6`, `${id} 1 2 3 4 5`, `${id} 1 2 3 4 5 x`]) expect(C.dryNumbers(c, id)).toBeUndefined();
  });
  test("told once after half an hour behind, not for a retry that heals, and once more when it clears", () => {
    const t0 = 1_000_000;
    expect(C.pauseStep(undefined, true, t0)).toEqual({});
    const a = C.pauseStep(undefined, false, t0);
    expect(a).toEqual({ pause: { since: t0 } });
    expect(C.pauseStep(a.pause, true, t0 + C.MIN)).toEqual({});
    expect(C.pauseStep(a.pause, false, t0 + C.PAUSE_TELL - 1).say).toBeUndefined();
    expect(C.pauseStep(a.pause, false, t0 + C.PAUSE_TELL)).toEqual({ pause: { since: t0 }, say: "paused" });
    const told = { since: t0, told: true };
    expect(C.pauseStep(told, false, t0 + C.DAY)).toEqual({ pause: told });
    expect(C.pauseStep(told, true, t0 + C.DAY)).toEqual({ pause: told, say: "back" });
  });
});

describe("0.35.7: rows with no line yet and the jump rule", () => {
  // The exporter's own two lines, as surface/export/index.ts prints them.
  const err = (rowsIn: number, term: number, other: number, noLine: number) => `Dry run: 3 items (0 stale), ${rowsIn - term - other - 3} counted by theme, ${term} rows left out, 0 skipped, ${noLine} with no line in state/surface.md yet. Nothing written.\n`
    + `unattended: ${rowsIn} in, ${term} term, 0 word, ${other} other, ${rowsIn - term - other} up, 0 by the vocabulary, 0 by the allow list.\n`;
  test("161 rows with 8 out, then 174 with 8 for terms and 19 with no line: no jump; 8 to 27 by private terms: a jump", () => {
    const first = C.countsOf(err(161, 8, 0, 0))!, work = C.countsOf(err(174, 8, 19, 19))!, terms = C.countsOf(err(174, 27, 0, 0))!;
    expect([C.heldOf(first), C.leftOf(work), C.heldOf(work), C.heldOf(terms)]).toEqual([8, 27, 8, 27]);
    expect(C.gate(work, C.heldOf(first), [], [], 0)).toBe("ok");
    expect(C.gate(terms, C.heldOf(first), [], [], 0)).toBe("jump");
    // Rows held for a term beside the new ones with no line still trip it.
    expect(C.gate(C.countsOf(err(180, 20, 19, 19))!, 8, [], [], 0)).toBe("jump");
  });
  test("a count the exporter's lines don't bear out is not taken: more than its other rows, or no such line", () => {
    expect(C.countsOf(err(174, 8, 19, 20))!.noLine).toBeUndefined();
    expect(C.heldOf(C.countsOf(err(174, 8, 19, 20))!)).toBe(27);
    expect(C.heldOf(C.countsOf(err(174, 8, 19, 19).split("\n")[1] + "\n")!)).toBe(27);
    // A carried check counts rows in as the last upload kept them, so rows up still grow no faster than rows in.
    const last = { owner: "o", added: "a", left: 8, up: 147, rowsIn: 174, prints: [], held: [] };
    expect(C.carryHolds({ ...C.countsOf(err(174, 8, 0, 0))!, up: 166 }, [], last, { held: [], up: [] })).toBe("166 up against 147, with 174 rows in against 174");
  });
});
