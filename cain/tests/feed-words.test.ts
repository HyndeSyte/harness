// Cain 0.35.7: the baseline of a carried approval is a row's words, not its number; the dry run his card is for; and
// the pause told to Cain once. The rules alone, on invented rows (the loop is in surface-feed.test.ts).
import "./own-git.ts";
import { describe, expect, test } from "bun:test";
import * as C from "../rootfs/opt/cain/feed/core.ts";
import { rowTexts } from "../rootfs/opt/cain/feed/main.ts";
import { rowIdPrint } from "../rootfs/opt/cain/surface/export/lib.ts";

const HEAD = "| id | area | theme | title | status | waits | done | move | asked | written |\n|--|--|--|--|--|--|--|--|--|--|\n";
const line = (id: string, title: string, status = "open", written = "") => `| ${id} | home | | ${title} | ${status} | | when it is booked | you | | ${written} |\n`;
const P = (id: string) => rowIdPrint({ id, raw: "" });
const R = P("P7"), S = P("P8"), U = P("P9");
const words = (...l: string[]) => rowTexts(HEAD + l.join(""));
// Review round 1, point 1: a digest kept at his approval, or at a later check that held the row.
const ap = (d: string): C.Said => ({ d, how: "approval" }), hd = (d: string): C.Said => ({ d, how: "held" });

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
  const base = (texts?: Record<string, string[]>): C.Base => ({ id: "e", held: [R, S], noId: false, ...(texts ? { texts: Object.fromEntries(Object.entries(texts).map(([k, v]) => [k, v.map(ap)])) } : {}) });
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
    expect(b.texts![R]).toEqual([ap(w0[R]), hd(w2[R])]);
    C.noteHeld(b, rows([R, S], [U]), w2);
    expect(b.texts![R]).toHaveLength(2);
    expect(C.baseRefuses(b, rows([S], [R]), w2, true)).toBe(REFUSED);
    // Reworded again and let up; then the first words come back and the exporter lets them up: refused.
    expect(C.baseRefuses(b, rows([S], [R]), w1, true)).toBeNull();
    expect(C.baseRefuses(b, rows([S], [R]), w0, true)).toBe(REFUSED);
    // A row up, a row outside the baseline, or a row with no words adds nothing.
    C.noteHeld(b, rows([U], [R]), { ...w1, [U]: "f".repeat(16) });
    C.noteHeld(b, rows([S], []), w1);
    expect(b.texts).toEqual({ [R]: [ap(w0[R]), hd(w2[R])] });
    // Review round 1, point 1: a baseline from before 0.35.7 learns a row's words only from a check that held it, and
    // those were never the words it was held with at his approval: no rewording lets it up.
    const old = base();
    C.noteHeld(old, rows([R, S], []), w0);
    expect(old.texts![R]).toEqual([hd(w0[R])]);
    expect([C.baseRefuses(old, rows([S], [R]), w0, true), C.baseRefuses(old, rows([S], [R]), w1, true)]).toEqual([REFUSED, REFUSED]);
    C.noteHeld(undefined, rows([R], []), w0);
    C.noteHeld({ id: "e", noId: false }, rows([R], []), w0);
  });
});

describe("the dry run his card is for, and the pause told to Cain", () => {
  test("the newest passing dry run under this filter since the last upload; its numbers, or its notice's", () => {
    const d = (owner: string, at: number, pass = true): { owner: string; pass: boolean; prints?: string[]; at: number } => ({ owner, pass, prints: [], at });
    const dry = { ["a".repeat(16)]: d("o1", 5), ["b".repeat(16)]: d("o1", 9), ["c".repeat(16)]: d("o2", 12), ["d".repeat(16)]: d("o1", 11, false), ["e".repeat(16)]: { ...d("o1", 13), prints: undefined }, bad: d("o1", 20) };
    expect(C.standingDry(dry, "o1", 4)).toBeNull();
    const older = { ...Object.fromEntries(Object.entries(dry).filter(([, x]) => x.at <= 9)), ["e".repeat(16)]: { ...dry["e".repeat(16)], at: 3 } };
    expect(C.standingDry(older, "o1", 4)![0]).toBe("b".repeat(16));
    expect(C.standingDry(older, "o1", 9)).toBeNull();
    expect(C.standingDry({}, "o1", 0)).toBeNull();
    // Round 2, point 1: filter A passed, B failed after it, back to A: A's old run is not the one waiting.
    expect(C.standingDry({ ["a".repeat(16)]: d("o1", 5), ["b".repeat(16)]: d("o2", 6, false) }, "o1", 0)).toBeNull();
    const id = "0123456789abcdef";
    // 0.35.8 round 1, point 5: the notice's word and other together go in as other.
    expect(C.dryNumbers(`${id} 212 9 5 198 3 2`, id)).toEqual([212, 9, 0, 198, 3, 2]);
    expect(C.dryNumbers(`${id} 212 9 5 198 3 2 again`, id)).toEqual([212, 9, 0, 198, 3, 2]);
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
    expect(C.pauseStep(told, true, t0 + C.DAY)).toEqual({ say: "back" });
  });
});

describe("0.35.7: rows with no line yet and the jump rule", () => {
  // The exporter's own two lines, as surface/export/index.ts prints them.
  const err = (rowsIn: number, term: number, other: number, noLine: number) => `Dry run: 3 items (0 stale), ${rowsIn - term - other - 3} counted by theme, ${term} rows left out, 0 skipped, ${noLine} with no line in state/surface.md yet. Nothing written.\n`
    + `unattended: ${rowsIn} in, ${term} term, 0 word, ${other} other, ${rowsIn - term - other} up, 0 by the vocabulary, 0 by the allow list.\n`;
  const of = (e: string, lost: number | null = 0) => C.lineRows(C.countsOf(e), e, lost)!;
  test("161 rows with 8 out, then 174 with 8 for terms and 19 with no line: no jump; 8 to 27 by private terms: a jump", () => {
    const first = of(err(161, 8, 0, 0)), work = of(err(174, 8, 19, 19)), terms = of(err(174, 27, 0, 0));
    expect([C.leftOf(first), work.rowsIn, C.leftOf(work), work.up, C.leftOf(terms)]).toEqual([8, 155, 8, 147, 27]);
    expect(C.gate(work, C.leftOf(first), [], [], 0)).toBe("ok");
    expect(C.gate(terms, C.leftOf(first), [], [], 0)).toBe("jump");
    // Rows held for a term beside the new ones with no line still trip it.
    expect(C.gate(of(err(180, 20, 19, 19)), 8, [], [], 0)).toBe("jump");
  });
  test("a count the exporter's lines don't bear out is not taken: more than its other rows, no such line, or no counts", () => {
    expect(C.leftOf(of(err(174, 8, 19, 20)))).toBe(27);
    expect(C.leftOf(of(err(174, 8, 19, 19).split("\n")[1] + "\n"))).toBe(27);
    expect(C.lineRows(null, err(174, 8, 19, 19))).toBeNull();
  });
});

describe("review round 1", () => {
  const rows = (held: string[], up: string[]) => ({ held, up });
  const REFUSED = "1 row the last approved upload held back would go up";
  const A = words(line("P7", "Juniper visit")), B = words(line("P7", "Juniper again")), W = words(line("P7", "A visit"));
  test("point 1: originally held A, reworded to B and still held, then a carry: A stays held, and so does any other words", () => {
    // An existing install: its baseline kept no words at his approval, so B is the first it ever read.
    const old: C.Base = { id: "e", held: [R, S], noId: false };
    C.noteHeld(old, rows([R, S], []), B);
    for (const now of [A, B, W]) expect(C.baseRefuses(old, rows([S], [R]), now, true)).toBe(REFUSED);
    // Kept at his approval as A, then B held: A and B stay held, only words never held go up.
    const fresh: C.Base = { id: "e", held: [R, S], noId: false };
    C.noteHeld(fresh, rows([R, S], []), A, "approval");
    C.noteHeld(fresh, rows([R, S], []), B);
    expect(fresh.texts![R]).toEqual([ap(A[R]), hd(B[R])]);
    expect([C.baseRefuses(fresh, rows([S], [R]), A, true), C.baseRefuses(fresh, rows([S], [R]), B, true), C.baseRefuses(fresh, rows([S], [R]), W, true)]).toEqual([REFUSED, REFUSED, null]);
    // A digest kept in an unmarked shape never counts as one kept at his approval.
    const bare = { id: "e", held: [R, S], noId: false, texts: { [R]: [A[R]] } } as unknown as C.Base;
    expect(C.baseRefuses(bare, rows([S], [R]), W, true)).toBe(REFUSED);
  });
  test("point 8: at most 32 digests a row, the newest; rows no longer open lose theirs; a row past the cap loses its exception", () => {
    const b: C.Base = { id: "e", held: [R, S], noId: false };
    C.noteHeld(b, rows([R, S], []), { ...A, [S]: "5".repeat(16) }, "approval");
    for (let i = 0; i < 40; i++) C.noteHeld(b, rows([R], []), { [R]: i.toString(16).padStart(16, "0") });
    expect(b.texts![R]).toHaveLength(C.SAID_MAX);
    expect(b.texts![R][0]).toEqual(hd((40 - C.SAID_MAX).toString(16).padStart(16, "0")));
    expect(C.baseRefuses(b, rows([S], [R]), W, true)).toBe(REFUSED);
    expect(b.texts![S]).toEqual([ap("5".repeat(16))]);
    // P8 closed: its words go; an unreadable open table (null) drops nothing.
    C.noteHeld(b, rows([R], []), A, "held", null);
    expect(Object.keys(b.texts!).sort()).toEqual([R, S].sort());
    C.noteHeld(b, rows([R], []), A, "held", new Set([R]));
    expect(Object.keys(b.texts!)).toEqual([R]);
  });
  test("point 3: only a row never on his site leaves the count; one that was on it and lost its line counts as left out", () => {
    const onSite = new Set([R, S, U]);
    // 0.35.8 round 1, point 4: P8 lost its line (the exporter's no line digests); P9 closed; P7 still up; a new row with
    // no line was never on the site.
    expect(C.lostRows(onSite, { noLine: [S, "9".repeat(16)] })).toBe(1);
    expect(C.lostRows(null, { noLine: [S] })).toBeNull();
    expect(C.lostRows(onSite, null)).toBeNull();
    expect(C.lostRows(onSite, rows([], [R]))).toBeNull();
    // A row that was up and is held now for another reason is counted where it is held, not as lost.
    expect(C.lostRows(onSite, { ...rows([S], [R]), noLine: [] })).toBe(0);
    const e = "Dry run: 0 items (0 stale), 0 counted by theme, 0 rows left out, 0 skipped, 22 with no line in state/surface.md yet. Nothing written.\nunattended: 50 in, 5 term, 0 word, 22 other, 23 up, 0 by the vocabulary, 0 by the allow list.\n";
    const at = (lost: number | null) => C.leftOf(C.lineRows(C.countsOf(e), e, lost)!);
    expect([at(0), at(10), at(22), at(30), at(null)]).toEqual([5, 15, 27, 27, 27]);
  });
  test("point 2: a count from before this version is worked out again from its held rows, never larger; none: null", () => {
    expect(C.leftBase({ left: 35, basis: C.BASIS }, ["x"])).toBe(35);
    expect(C.leftBase({ left: 35 }, ["a", "b", "b", "c", "d", "e"])).toBe(5);
    expect(C.leftBase({ left: 35 }, undefined)).toBeNull();
    expect(C.leftBase({ left: 35, basis: 1 }, null)).toBeNull();
  });
  test("point 6: a setup wait or the failed dry run's backoff alone starts no pause, and ends none told", () => {
    const t0 = 1_000_000;
    expect([C.tickKind("uploaded", false), C.tickKind("up to date", false), C.tickKind("the dry run failed; it runs again later", false), C.tickKind("no record yet", true),
      C.tickKind("uploads are off until the owner enables the dry run", false), C.tickKind("the upload failed", false)]).toEqual(["ok", "ok", "benign", "benign", "paused", "paused"]);
    // 0.35.8 round 1, point 1: a single benign tick leaves only a soft pause, which an ok tick ends.
    expect(C.pauseStep(undefined, "benign", t0)).toEqual({ pause: { since: t0, soft: true } });
    expect(C.pauseStep({ since: t0, soft: true }, "ok", t0 + C.HOUR)).toEqual({});
    const told = { since: t0, told: true };
    expect(C.pauseStep(told, "benign", t0 + C.DAY)).toEqual({ pause: told });
    expect(C.pauseStep(told, "ok", t0 + C.DAY)).toEqual({ say: "back" });
  });
});
describe("0.35.7 review round 2", () => {
  test("point 4: a pause outlives benign ticks between failed ones, and is told after half an hour", () => {
    const t0 = 1_000_000;
    let p: C.Pause | undefined, told = -1;
    for (let i = 0; i < 12 && told < 0; i++) {
      const s = C.pauseStep(p, i % 2 ? "benign" : "paused", t0 + i * 5 * C.MIN);
      p = s.pause;
      if (s.say === "paused") told = i * 5 * C.MIN;
    }
    expect([told, p]).toEqual([C.PAUSE_TELL, { since: t0 }]);
  });
});
describe("0.35.8 review round 1", () => {
  const t0 = 1_000_000;
  test("point 1: benign ticks in a row start the clock from the first, and a pause advances to its tell on them", () => {
    let p: C.Pause | undefined, says: string[] = [];
    for (let i = 0; i <= 8; i++) { const s = C.pauseStep(p, "benign", t0 + i * 5 * C.MIN); p = s.say ? { ...s.pause!, told: true } : s.pause; if (s.say) says.push(`${s.say} ${i}`); }
    expect([says, p]).toEqual([["paused 6"], { since: t0, told: true }]);
    // A paused tick after a lone benign one starts the clock at itself.
    expect(C.pauseStep({ since: t0, soft: true }, "paused", t0 + C.HOUR)).toEqual({ pause: { since: t0 + C.HOUR } });
    // An existing pause reaches its tell on a benign tick.
    expect(C.pauseStep({ since: t0 }, "benign", t0 + C.PAUSE_TELL)).toEqual({ pause: { since: t0 }, say: "paused" });
  });
  test("point 2: consecutive ok ticks after a told pause give one back: the pause is not handed back with it", () => {
    let p: C.Pause | undefined = { since: t0, told: true };
    const says: (string | undefined)[] = [];
    for (let i = 1; i <= 3; i++) { const s = C.pauseStep(p, "ok", t0 + i * C.MIN); says.push(s.say); p = s.pause; }
    expect(says).toEqual(["back", undefined, undefined]);
  });
});
describe("0.35.8 review round 1, point 7: a refusal names its cause", () => {
  const rows = (held: string[], up: string[]) => ({ held, up });
  const REFUSED = "1 row the last approved upload held back would go up";
  const A = words(line("P7", "Juniper visit")), W = words(line("P7", "A plain visit"));
  const nth = (i: number) => ({ [R]: `${i}`.padStart(16, "c") });
  test("the 33rd rewording: 32 rewordings pushed his approval's record out, and the refusal says so", () => {
    const b: C.Base = { id: "e", held: [R, S], noId: false };
    C.noteHeld(b, rows([R, S], []), A, "approval");
    for (let i = 1; i <= 31; i++) C.noteHeld(b, rows([R], []), nth(i));
    // 31 rewordings: the approval is still the first record, so the 33rd words may go up.
    expect([C.baseRefuses(b, rows([S], [R]), W, true), b.cut]).toEqual([null, undefined]);
    C.noteHeld(b, rows([R], []), nth(32));
    expect(C.baseRefuses(b, rows([S], [R]), W, true)).toBe(REFUSED);
    expect(C.whyRefused(b, rows([S], [R]), W, true)).toEqual([`a row held back at his approval was reworded more than ${C.SAID_MAX} times, which pushed out its record of his approval`]);
  });
  test("a row that left the open list and reopened: refused, and said so", () => {
    const b: C.Base = { id: "e", held: [R, S], noId: false };
    C.noteHeld(b, rows([R, S], []), A, "approval");
    C.noteHeld(b, rows([S], []), {}, "held", new Set([S]));
    C.noteHeld(b, rows([R, S], []), A, "held", new Set([R, S]));
    expect(C.baseRefuses(b, rows([S], [R]), W, true)).toBe(REFUSED);
    expect(C.whyRefused(b, rows([S], [R]), W, true)).toEqual(["a row held back at his approval left the open list and reopened, so its words at his approval are gone"]);
  });
  test("the other causes, each once; nothing when nothing is refused", () => {
    const b: C.Base = { id: "e", held: [R, S], noId: false };
    C.noteHeld(b, rows([R, S], []), { ...A, [S]: "5".repeat(16) }, "approval");
    expect(C.whyRefused(b, rows([], [R, S]), { ...A, [S]: "5".repeat(16) }, true)).toEqual(["a row's words now are words held back before"]);
    expect(C.whyRefused(b, rows([S], [R]), W, false)).toEqual(["a new exporter's first upload lets up no row held back at his approval"]);
    expect(C.whyRefused(b, rows([S], [R]), {}, true)).toEqual(["a row's words can't be read now"]);
    expect(C.whyRefused(b, rows([S], [R]), W, true)).toEqual([]);
  });
});
