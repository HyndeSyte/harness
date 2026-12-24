// Snapshot version 8 (shared/v8.ts): version 7 plus the overdue promises and what is put off. Built only when the
// overdue promises are handed in (--overdue), which the App's feed does once the Worker reads version 8.
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, cpSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonical, SCHEMA_V8, wellFormed } from "../shared/canonical";
import { keyList, verifyVerdict } from "../shared/snapshot";
import { SIGNED_FIELDS_V8 } from "../shared/v8";
import { buildSnapshot, checkSigned, laterOf, LATE_MAX, LATER_MAX, makeKeyPair, makePolicy, parseOverdue, parseSite, parseWaiting, plainSignedCopy, privateKey, signSnapshot, type LateIn, type SignedV7 } from "./lib";
import { overdueFile } from "../../cain/rootfs/opt/cain/feed/core";
import { main } from "./index";

const FIX = join(import.meta.dir, "fixtures");
const policy = makePolicy(readFileSync(join(FIX, "private-terms.txt"), "utf8"), JSON.parse(readFileSync(join(FIX, "exporter.json"), "utf8")));
const NOW = new Date("2026-12-09T12:00:00Z");
const key = makeKeyPair(), pk = privateKey(key.privatePem);
const inbox = Buffer.alloc(65, 4).toString("base64");
const HEAD = "# Later\n\n| Id | Area | Title | Asked | Written |\n|---|---|---|---|---|\n";
const day = (d: string) => `${d}T00:00:00.000Z`;
const read = (rows: string) => laterOf(HEAD + rows, policy, NOW.getTime());
const waiting = (talk: unknown = { inbox, thread: [] }) => JSON.stringify({ live: 7, dm: "100000000000000001", rows: [],
  site: { v: 1, seq: 3, offers: {}, answers: [], devices: [], pending: null, talk } });
const record = (later: string | null) => {
  const dir = mkdtempSync(join(tmpdir(), "later-"));
  cpSync(join(FIX, "plain"), dir, { recursive: true });
  if (later !== null) writeFileSync(join(dir, "state", "later.md"), later);
  return dir;
};
const build = (later: string | null, overdue: LateIn[] | null | undefined, talk?: unknown) => buildSnapshot(record(later), policy, NOW, null, undefined, null, { ...parseWaiting(waiting(talk)), overdue });

describe("what is put off, from the record", () => {
  test("each row is listed with its days, or counted: no title yet, or held back", () => {
    const { later, held } = read(`| L001 | farm | Second gate |  | 2026-12-05 |
| L002 | Home | Sort the garage | Nov 20 | soon |
| L003 | money |  |  | 2026-12-05 |
| L004 | garden | Prune the roses |  | 2026-12-05 |
| L005 | farm | ${"x".repeat(61)} |  | 2026-12-05 |
`);
    expect(later).toEqual({ unwritten: 1, excluded: 2, list: [
      { area: "farm", title: "Second gate", asked: null, since: day("2026-12-05") }, { area: "home", title: "Sort the garage", asked: day("2026-11-20"), since: null },
    ] } as never);
    expect(held).toEqual([8, 9]);
  });

  test("a title passes the open items' own filter: a private term, a listed name, an amount, a long number, an added word or the private marker holds it back", () => {
    const bad = ["Fence for Juniper", "Fence for JUNIPER's pony", "Lunch with Robin", "Ask Morgan Vale", "Save $4,000 for a roof", "Call 555 014 2368 99", "Find a lawyer", "Roof #private"];
    const { later } = read(bad.map((t, i) => `| L${i} | home | ${t} |  | 2026-12-05 |\n`).join("") + "| L90 | home |  | #private | 2026-12-05 |\n| L91 | home | Roof |  | 2026-12-05 |\n");
    expect([later!.excluded, later!.list.map((r) => String(r.title))]).toEqual([9, ["Roof"]]);
  });

  test("a day still to come is no day, as one that can't be read is; the day of the update is one", () => {
    const { later } = read("| L001 | farm | Second gate | 2026-12-10 | 2027-01-05 |\n| L002 | home | Sort the garage | Dec 10 | 2026-12-09 |\n");
    expect(later!.list.map((r) => [r.asked, r.since])).toEqual([[null, null], [null, day("2026-12-09")]] as never);
  });

  test("a runaway file never makes an upload too big: past the most listed, a row is only counted", () => {
    const { later, held } = read(Array.from({ length: LATER_MAX + 2 }, (_, i) => `| L${i} | home | Idea ${i} |  | 2026-12-05 |\n`).join("") + "| L999 | home |  |  | 2026-12-05 |\n");
    expect([later!.list.length, String(later!.list.at(-1)!.title), later!.excluded, later!.unwritten, held.length]).toEqual([LATER_MAX, `Idea ${LATER_MAX - 1}`, 2, 1, 2]);
  });

  test("whatever a row says, what is listed passes the signing gate, and a row that gate would refuse alone is held", () => {
    const base = plainSignedCopy(build(null, []).snapshot, "0".repeat(16)) as SignedV7;
    const signs = (later: unknown) => { try { checkSigned({ ...base, later } as never, policy); return true; } catch { return false; } };
    const bits = ["Sort", "the garage", "Juniper", "Robin", "$5", "555 014 2368 99", "#private", "\u200d", "\u0301", "\ufdfa", "\ufb01g", "\u0007", "\u2028", "\ud800", "x".repeat(58), "Caf\u00e9", "lawyer"];
    const days = ["", "2026-12-05", "Nov 20", "0000-00-00", "+275760-09-12T00:00:00Z", "-000001-01-01"];
    let seed = 7, listed = 0, out = 0;
    const pick = <T,>(a: readonly T[]) => a[(seed = (seed * 48271) % 2147483647) % a.length];
    for (let i = 0; i < 1500; i++) {
      const [area, title, asked, since] = [pick(["home", "farm", "Home", "garden"]), Array.from({ length: pick([1, 2, 3]) }, () => pick(bits)).join(" "), pick(days), pick(days)];
      const { later } = read(`| L1 | ${area} | ${title} | ${asked} | ${since} |\n`);
      expect([title, asked, since, signs(later)]).toEqual([title, asked, since, true]);
      if (later!.list.length) listed++;
      else if (!signs({ unwritten: 0, excluded: 0, list: [{ area: area.toLowerCase(), title, asked: null, since: null }] })) out++;
    }
    expect([listed > 100, out > 100]).toEqual([true, true]);
  });

  test("no file, no such table or two of them can't be shown; a table with no rows is a real nothing", () => {
    for (const text of [undefined, "", "# Later\n", HEAD.replace("Title", "Name"), `${HEAD}\n${HEAD}`]) expect([text, laterOf(text, policy, 0).later]).toEqual([text, null]);
    expect(read("").later).toEqual({ unwritten: 0, excluded: 0, list: [] });
  });
});

describe("version 8 built, signed and checked", () => {
  const ROWS = `${HEAD}| L001 | farm | Second gate |  | 2026-12-05 |\n`;
  test("with the overdue promises handed in it is version 7 plus both; each is on one of its own items or none; it signs, verifies and is the readers' shape", async () => {
    const eight = build(ROWS, [{ item: "P206", days: 9 }, { item: "p204", days: 2 }, { item: "P999", days: 1 }]).snapshot;
    const seven = build(ROWS, undefined).snapshot;
    expect([eight.version, seven.version, build(ROWS, [], null).snapshot.version]).toEqual([8, 7, 6]);
    if (eight.version !== 8 || seven.version !== 7) throw new Error("not the versions");
    expect(Object.keys(eight).sort()).toEqual(SIGNED_FIELDS_V8.filter((k) => k !== "key_id").sort());
    expect(eight.overdue).toEqual({ count: 3, list: [{ item: "P206", days: 9 }, { item: "P204", days: 2 }, { item: null, days: 1 }] });
    expect(eight.later?.list.map((r) => String(r.title))).toEqual(["Second gate"]);
    const { overdue: _o, later: _l, version: _v, ...rest } = eight;
    const { version: _w, ...rest7 } = seven;
    expect(rest).toEqual(rest7);
    const signed = signSnapshot(eight, pk, policy), keys = await keyList(key.publicEntry);
    expect([await verifyVerdict(signed, keys), wellFormed(JSON.parse(JSON.stringify(signed)))]).toEqual(["ok", true]);
    expect(await verifyVerdict({ ...signed, later: null } as never, keys)).toBe("bad");
    // Neither source to read: both can't be told, and the rest still goes.
    expect(signSnapshot(build(null, null).snapshot, pk, policy)).toMatchObject({ version: 8, overdue: null, later: null });
    // Nor one that can't be read at all: a folder where the ideas' file should be.
    const dir = record(null);
    mkdirSync(join(dir, "state", "later.md"));
    expect(signSnapshot(buildSnapshot(dir, policy, NOW, null, undefined, null, { ...parseWaiting(waiting()), overdue: [] }).snapshot, pk, policy)).toMatchObject({ version: 8, overdue: { count: 0 }, later: null });
    // Overdue promises that came by another way than the file are held to its shape and its most, else not known.
    for (const [list, n] of [[Array(LATE_MAX).fill({ item: "P206", days: 1 }), LATE_MAX], [Array(LATE_MAX + 1).fill({ item: "P206", days: 1 }), null], [[{ item: "P206", days: 0 }], null], [[null], null], [[{ item: 5, days: 1 }], null], ["P206", null]] as const)
      expect((signSnapshot(build(null, list as never).snapshot, pk, policy) as SignedV7).overdue?.count ?? null).toBe(n);
  });

  test("the last gate reads the titles and the codes again, whatever built them", () => {
    const base = plainSignedCopy(build(ROWS, [{ item: "P206", days: 9 }]).snapshot, "0".repeat(16)) as SignedV7;
    const row = base.later!.list[0], later = (o: object) => ({ ...base, later: { ...base.later!, list: [{ ...row, ...o }] } });
    expect(() => checkSigned(base, policy)).not.toThrow();
    for (const [bad, why] of [
      [later({ title: "Fence for Juniper" }), "private term"], [later({ title: "Lunch with Robin" }), "configured name"], [later({ title: "Roof #private" }), "private marker"],
      [later({ id: "L001" }), "later"], [{ ...base, overdue: { count: 1, list: [{ item: "P999", days: 1 }] } }, "overdue"],
    ] as const) expect(() => checkSigned(bad, policy)).toThrow(why);
  });

  test("the overdue file is null or a count with its list; one that doesn't add up or can't be read is null, never an empty list, and holds nothing up; the feed's own file reads back", () => {
    for (const l of [null, [], [{ item: "P1", days: 2 }]]) expect(parseOverdue(() => overdueFile(l))).toEqual(l);
    const late = (list: unknown, count: unknown = Array.isArray(list) ? list.length : 1) => parseOverdue(() => JSON.stringify({ count, list }));
    expect([late([]), late([{ item: "P1", days: 2, text: "x" }]), late(Array(LATE_MAX).fill({ item: "P1", days: 2 }))?.length]).toEqual([[], [{ item: "P1", days: 2 }], LATE_MAX]);
    for (const bad of [null, {}, [null], [{ item: "P1" }], [{ item: 1, days: 2 }], [{ item: "P1", days: 0 }], Array(LATE_MAX + 1).fill({ item: "P1", days: 2 })]) expect(late(bad)).toBeNull();
    for (const n of [0, 2, "1", null]) expect(late([{ item: "P1", days: 2 }], n)).toBeNull();
    for (const text of ["null", "[]", "3", "{", ""]) expect(parseOverdue(() => text)).toBeNull();
  });

  test("with no rows waiting on him, on the command line: version 8 only with --overdue, read from that file alone; the feed's own file reads back, and a missing one is null", async () => {
    const dir = mkdtempSync(join(tmpdir(), "overdue-")), at = (f: string) => join(dir, f), rec = record(ROWS);
    writeFileSync(at("key"), key.privatePem);
    writeFileSync(at("waiting"), JSON.stringify({ ...JSON.parse(waiting()), overdue: [{ item: "P206", days: 40 }] }));
    writeFileSync(at("late"), overdueFile([{ item: "P206", days: 9 }, { item: "P999", days: 1 }]));
    const run = async (...more: string[]) => [await main(["--record", rec, "--private-terms", join(FIX, "private-terms.txt"), "--config", join(FIX, "exporter.json"), "--key", at("key"), "--out", at("out"), ...more]),
      JSON.parse(readFileSync(at("out"), "utf8"))].map((x) => (typeof x === "number" ? x : [x.version, x.overdue]));
    expect(await run("--waiting", at("waiting"))).toEqual([0, [7, undefined]]);
    expect(await run("--waiting", at("waiting"), "--overdue", at("late"))).toEqual([0, [8, { count: 2, list: [{ item: "P206", days: 9 }, { item: null, days: 1 }] }]]);
    expect(await run("--waiting", at("waiting"), "--overdue", at("gone"))).toEqual([0, [8, null]]);
    expect((await run("--overdue", at("late")))[0]).toBe(2);
  });
});

// Signing refuses the whole snapshot over one text it can't take, so a bad row in any list must be left out alone.
describe("one bad row never stops an upload", () => {
  const BAD = ["Cafe\u200d\u0301 plan", "Cafe\u00ad\u0301", "\u0301x", "a\u0007b", "x\u0085y", "\ufeffTitle", "\ufdfa\ufdfa\ufdfa\ufdfa", "a\u2028b", "\u202eabc", "\ud800", "\u1100\u00ad\u1161",
    "+275760-09-12T00:00:00Z", "-000001-01-01", "0000-00-00", "Feb 31", "__proto__", "x".repeat(5000), "#private", "$5", "|", "\\"];
  const signs = (dir: string, w = waiting()) => signSnapshot(buildSnapshot(dir, policy, NOW, null, undefined, null, { ...parseWaiting(w), overdue: [{ item: "P206", days: 9 }] }).snapshot, pk, policy) as SignedV7;
  test("a bad text in any cell of a put-off row: it signs, and the rows beside it are there (an open row's: v4.test.ts)", () => {
    for (const n of [0, 1, 2, 3, 4]) for (const bad of BAD) {
      const cells = ["L002", "home", "Sort the garage", "Nov 20", "2026-12-05"].map((c, i) => (i === n ? bad : c));
      let got: unknown;
      try { got = signs(record(`${HEAD}| L001 | farm | Second gate |  |  |\n| ${cells.join(" | ")} |\n| L003 | home | Paint |  |  |\n`)).later!.list.map((r) => r.title).filter((x) => x === "Second gate" || x === "Paint"); }
      catch (e) { got = String(e); }
      expect([n, bad, got]).toEqual([n, bad, ["Second gate", "Paint"]]);
    }
  }, 60_000);
  test("nor a bad text on what waits on his tap, an answer's button, why an answer didn't go, or a device's name", () => {
    const m = (n: number) => `10000000000000000${n}`, offer = (label: string) => ({ rev: "0".repeat(16), choices: [{ label, strong: false }] });
    for (const bad of BAD) {
      let site: object = { v: 1, seq: 3, offers: { [m(2)]: offer(bad), [m(3)]: offer("Yes") }, pending: null, talk: { inbox, thread: [] },
        answers: [{ nonce: "0".repeat(32), state: "refused", why: bad }], devices: [{ id: "0".repeat(16), label: bad }, { id: "1".repeat(16), label: "Phone" }] };
      // The feed reads the link's own file strictly: with a text there that is no line at all it goes on with an empty one (readSite).
      try { parseSite(site); } catch { site = { v: 1, seq: 3, offers: {}, answers: [], devices: [{ id: "1".repeat(16), label: "Phone" }], pending: null, talk: { inbox, thread: [] } }; }
      const rows = [bad, "Is this one?", "And this one?"].map((text, i) => ({ message: m(i + 1), text, posted: NOW.getTime() - i * 1000, item: null }));
      let got: unknown;
      try {
        const s = signs(record(null), JSON.stringify({ live: 7, dm: "100000000000000001", rows, site }));
        got = [s.waiting.length, s.waiting.slice(1).map((r) => r.text), s.devices.some((d) => d.label === "Phone")];
      } catch (e) { got = String(e); }
      expect([bad, got]).toEqual([bad, [3, ["Is this one?", "And this one?"], true]]);
    }
  });
});

describe("version 8: overdue and put off", () => {
  test("its schema is the one pinned for it: another field is another version", () => {
    const { version, ...fields } = SCHEMA_V8;
    expect([version, createHash("sha256").update(canonical(fields)).digest("hex").slice(0, 16)]).toEqual([8, "64c967e70c5ba1f3"]);
  });
});
