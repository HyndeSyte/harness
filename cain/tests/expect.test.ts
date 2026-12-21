// The expect op (a check that changes nothing and fails the whole request), and the one
// change the nightly stall check may make to a row someone else holds. The keeper's rules
// (core.ts), then one round end to end for what Cain hears (main.ts).
import { describe, expect, test } from "bun:test";
import {
  MARK_CONTEXT, NEVER, SAFE_WAIT, STALL, readDay, namedItems, openCell, openRow, parseRequest, plan, rowHash, stallMark,
  type Holds, type Plan, type Request, type Tree,
} from "../rootfs/opt/cain/record/core.ts";
import { createHmac } from "node:crypto";
import { lstatSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { cycle, ensureStallKey, lentLines, readStallKey } from "../rootfs/opt/cain/record/main.ts";
import { A, B, PENDING, T0, rig } from "./rig.ts";

const P = "state/PENDING.md";
const take = (item: string, f: string) => ({ op: "take", item, for: f });
const want = (item: string, x: Record<string, unknown>) => ({ op: "expect", item, ...x });
const note = (item: string, text = "a word") => ({ op: "note", item, text });
const hold = (holder: string) => ({ holder, for: "x", branches: [], taken: T0.toISOString(), renewed: T0.toISOString() });
// P44 as a row the stall check may be lent: a dated wait, no hold or approval in its cells, no other item.
const FREE = PENDING.replace("| Hold the Build until P33 lifts | after P33 |", "| Start the Build on Nov 11 | after Nov 11 |");
// The reopen of FREE's P44, as the stall check writes it on Nov 11: the old step kept word for word.
const STEP = "Reopened 2026-11-11: Nov 11 has come. Start the Build on Nov 11";

// keyed: plan as main.ts does a request from the stall check whose mark is good.
function world(text = PENDING, held: Holds = {}, keyed = true) {
  const files: Record<string, string> = { [P]: text };
  let holds = held, n = 0;
  const t: Tree = { read: (p) => files[p] ?? null, sha: () => null };
  return {
    files,
    get holds() { return holds; },
    run(from: string, ops: any[]): Plan {
      const parsed = parseRequest(JSON.stringify({ id: `req-${++n}-abcd`, from, kind: "change", summary: "s", ops }));
      if (parsed.error) return { state: "rejected", reason: parsed.error };
      const p = plan(parsed.req as Request, t, { at: T0, holds, tz: "America/New_York", ...(keyed ? { keyed: true } : {}) });
      if (p.state === "ok") {
        for (const [k, v] of p.writes) { if (v === null) delete files[k]; else files[k] = v; }
        holds = p.holds;
      }
      return p;
    },
    row: (id: string) => openRow(files[P], id)!,
    base: (id: string) => rowHash(openRow(files[P], id)!),
  };
}
// The reopen the stall check sends for a held row: the expect, then the two cells.
const reopen = (w: ReturnType<typeof world>, id: string, set: Record<string, string> = { "Waits for": "", "Next step": STEP }) =>
  [want(id, { hash: w.base(id) }), { op: "row", item: id, base: w.base(id), set }];

describe("expect", () => {
  test("its shape: an item, and a hash or a state, never both or neither", () => {
    const r = (op: any) => parseRequest(JSON.stringify({ id: "abc123", from: A, kind: "change", summary: "s", ops: [op] })).error;
    expect(r(want("P33", { hash: "a".repeat(40) }))).toBeUndefined();
    expect(r(want("p33", { state: "open" }))).toBeUndefined();
    expect(r(want("P33", { state: "done" }))).toBeUndefined();
    expect(r(want("P33", {}))).toContain("needs hash");
    expect(r(want("P33", { hash: "a".repeat(40), state: "open" }))).toContain("one of them");
    expect(r(want("P33", { hash: "xyz" }))).toContain("hash must be");
    // Upper-case hex is the same hash: read in lower case.
    const up = parseRequest(JSON.stringify({ id: "abc123", from: A, kind: "change", summary: "s", ops: [want("P33", { hash: "AB".repeat(20) })] }));
    expect(up.error).toBeUndefined();
    expect((up.req!.ops![0] as any).hash).toBe("ab".repeat(20));
    expect(r(want("P33", { state: "closed" }))).toContain("state must be open or done");
    expect(r({ op: "expect", hash: "a".repeat(40) })).toContain("needs an item id");
  });

  test("one that holds lets the rest through and writes nothing of its own", () => {
    const w = world();
    const before = w.files[P];
    const p = w.run(A, [want("P33", { hash: w.base("P33") }), want("P44", { state: "open" }), want("P06", { state: "done" }), note("P33")]);
    expect(p.state).toBe("ok");
    expect(w.files[P]).toBe(before);
    expect(Object.keys(w.files).sort()).toEqual(["state/PENDING.md", "state/notes/P33.md"]);
    expect(w.holds).toEqual({});
  });

  test("one that doesn't hold is a conflict, and nothing in the request is applied", () => {
    for (const [op, why] of [
      [want("P33", { hash: "b".repeat(40) }), "expect P33: its row changed since it was read"],
      [want("P99", { hash: "b".repeat(40) }), "expect P99: it isn't an open row in state/PENDING.md"],
      [want("P06", { state: "open" }), "expect P06: it isn't open"],
      [want("P33", { state: "done" }), "expect P33: it isn't in Done"],
      [want("P99", { state: "done" }), "expect P99: it isn't in Done"],
    ] as const) {
      const w = world();
      // The check comes last: the take and the note before it are dropped with it.
      const p = w.run(A, [take("P44", "x"), note("P44"), op]);
      expect(p).toEqual({ state: "conflict", reason: why });
      expect(w.files).toEqual({ [P]: PENDING });
      expect(w.holds).toEqual({});
    }
  });

  test("it reads the record as the ops before it left it", () => {
    const w = world();
    const was = w.base("P44");
    // After the edit the old hash no longer holds; after the close the item is in Done.
    expect(w.run("cain", [{ op: "row", item: "P44", base: was, set: { "Waits for": "" } }, want("P44", { hash: was })]).state).toBe("conflict");
    expect(w.run("cain", [want("P44", { state: "open" }), { op: "row-close", item: "P44", evidence: "done" }, want("P44", { state: "done" })]).state).toBe("ok");
    expect(w.run("cain", [want("P44", { state: "open" }), note("P44")]).state).toBe("conflict");
  });

  test("ids that differ only in case are one item: a doubled row or a variant still open is a conflict", () => {
    const twin = PENDING.replace("| P44 |", "| p44 | A twin in lower case | Build | x | | y | Nov 11 |\n| P44 |");
    let w = world(twin);
    const hash = rowHash(openRow(twin, "P44")!);
    expect(w.run(A, [want("P44", { hash }), note("P33")])).toEqual({ state: "conflict", reason: "expect P44: more than one open row has that id (in any case)" });
    expect(w.run(A, [want("P44", { state: "open" }), note("P33")])).toEqual({ state: "conflict", reason: "expect P44: more than one open row has that id (in any case)" });
    // The held row is not lent either, whatever the expect.
    w = world(twin, { P44: hold(B) });
    expect(w.run(STALL, [want("P44", { hash }), { op: "row", item: "P44", base: hash, set: { "Waits for": "" } }]).state).toBe("conflict");
    expect(w.files[P]).toBe(twin);
    // In Done, and open again in lower case: not done.
    const back = PENDING.replace("| P44 |", "| p06 | Open again in lower case | Build | x | | y | Nov 11 |\n| P44 |");
    w = world(back);
    expect(w.run(A, [want("P06", { state: "done" }), note("P33")])).toEqual({ state: "conflict", reason: "expect P06: it isn't in Done" });
    expect(w.run(A, [want("P06", { state: "open" }), note("P33")]).state).toBe("ok");
    // A sole row written in lower case is that item's row; an upper-case hash is the same hash.
    const lower = PENDING.replace("| P44 |", "| p44 |");
    w = world(lower);
    expect(w.run(A, [want("P44", { hash: rowHash(openRow(lower, "p44")!).toUpperCase() }), want("p44", { state: "open" }), note("P33")]).state).toBe("ok");
  });

  test("the hash is of the line as it stands, trailing spaces included: the hash from before they came is stale", () => {
    const w = world(FREE, { P44: hold(B) });
    const old = reopen(w, "P44");
    w.files[P] = w.files[P].replace("| Nov 11 |\n\n## Done", "| Nov 11 |  \n\n## Done");
    expect(w.row("P44").endsWith("|  ")).toBe(true);
    expect(w.run(A, [want("P44", { hash: (old[0] as any).hash }), note("P33")])).toEqual({ state: "conflict", reason: "expect P44: its row changed since it was read" });
    expect(w.run(STALL, old).state).toBe("conflict");
    expect(w.run(A, [want("P44", { hash: w.base("P44") }), note("P33")]).state).toBe("ok");
    // The lend reads the same line: the current hash lends, and the edit lands on that row.
    expect(w.run(STALL, reopen(w, "P44"))).toMatchObject({ state: "ok", lent: [{ item: "P44", holder: B }] });
    expect(w.row("P44")).toContain(`| ${STEP} | |`);
  });

  test("alone it is a request that changes nothing; anyone may send one, held item or not", () => {
    const w = world(PENDING, { P33: hold(B) });
    expect(w.run(A, [want("P33", { state: "open" })])).toEqual({ state: "rejected", reason: "changes nothing" });
    expect(w.run("page", [want("P33", { hash: w.base("P33") }), note("P33")]).state).toBe("ok");
    expect(w.holds.P33.renewed).toBe(T0.toISOString());
  });
});

// A made-up key, built here so no scan reads it as one.
const KEY = ["test", "only", "stall", "check", "key"].join("-");
// A request file as the stall check writes it: json.dumps(req, indent=1), then the mark before the closing brace.
function marked(req: Record<string, unknown>, key = KEY): string {
  const text = JSON.stringify(req, null, 1);
  const mac = createHmac("sha256", key).update(`${MARK_CONTEXT}\n${text}`, "utf8").digest("hex");
  return `${text.slice(0, -2)},\n "mark": "v1:${mac}"\n}\n`;
}
const stallReq = (id: string, ops: any[]) => ({ id, from: STALL, kind: "change", summary: "Stall check: P44 reopened", ops });

describe("the stall check's mark", () => {
  const at = new Date("2026-11-11T09:00:00Z"), id = "stall-20261111T081700-001";
  const signed = marked(stallReq(id, [note("P44")]));

  test("good only under its key, for its own ids of the last 36 hours", () => {
    expect(stallMark(signed, KEY, id, at)).toBe("good");
    expect(stallMark(signed, ` ${KEY}\n`, id, at)).toBe("good");   // the key file's line ending
    expect(stallMark(signed, KEY + "x", id, at)).toBe("bad");
    expect(stallMark(signed, "", id, at)).toBe("bad");
    expect(stallMark(signed, KEY, id, new Date("2026-11-12T20:17:01Z"))).toBe("bad");   // 36 hours and a second
    expect(stallMark(signed, KEY, id, new Date("2026-11-12T20:16:59Z"))).toBe("good");
    expect(stallMark(signed, KEY, id, new Date("2026-11-11T08:06:00Z"))).toBe("bad");   // more than 10 minutes ahead
    for (const other of ["stall-claimed-0001", "req-1-abcd", "stall-20261111T081700-1"]) {
      const r = marked(stallReq(other, [note("P44")]));
      expect(stallMark(r, KEY, other, at)).toBe("bad");
    }
  });

  test("any change to the file's bytes, before or after the mark, spoils it; no mark member at all is none", () => {
    expect(stallMark(signed.replace("P44", "P45"), KEY, id, at)).toBe("bad");
    expect(stallMark(signed.replace('"ops": [', '"ops":  ['), KEY, id, at)).toBe("bad");
    expect(stallMark(signed.replace(/\n$/, ""), KEY, id, at)).toBe("good");   // its last line ending is optional
    expect(stallMark(signed + "\n", KEY, id, at)).toBe("bad");   // a mark member not where it belongs
    expect(stallMark(signed.replace('"mark": "v1:', '"mark": "v2:'), KEY, id, at)).toBe("bad");
    expect(stallMark(JSON.stringify(stallReq(id, [note("P44")]), null, 1), KEY, id, at)).toBe("none");
    // The mark member anywhere else is bad, not none: a writer can't hide a spoiled one.
    const moved = JSON.stringify({ mark: "v1:" + "0".repeat(64), ...stallReq(id, [note("P44")]) }, null, 1);
    expect(stallMark(moved, KEY, id, at)).toBe("bad");
    // The parsed request is the same with or without its mark.
    expect(parseRequest(signed).req).toMatchObject(stallReq(id, [note("P44")]));
  });

  test("the same bytes and key give the same mark in Python (stall_check.py's sign)", () => {
    // Made with: python -c 'import hmac,hashlib; ...' over this exact text (see stall_check.py sign()).
    const text = '{\n "id": "stall-20261111T081700-001",\n "from": "laptop:stall-check",\n "kind": "change",\n "summary": "Stall check: caf\u00e9",\n "ops": []\n}';
    expect(createHmac("sha256", KEY).update(`${MARK_CONTEXT}\n${text}`, "utf8").digest("hex")).toBe("65de3006dba07e793baeb6b8c4fc07a12b7c3e7c82c988487979dd61dff0e221");
  });

  test("the keeper makes its key once and reads it back each round; a cut-off or odd key file is made again", () => {
    const r = rig({ [P]: FREE });
    expect(readStallKey(r.cfg)).toBe("");
    expect(ensureStallKey(r.cfg)).toBe("made");
    const k = readStallKey(r.cfg);
    expect(k).toMatch(/^[0-9a-f]{64}$/);
    expect(ensureStallKey(r.cfg)).toBe("kept");
    expect(readStallKey(r.cfg)).toBe(k);
    for (const bad of ["", k.slice(0, 20), `${k}x\n`, k.toUpperCase(), " " + k]) {
      writeFileSync(r.cfg.stallKey!, bad);
      expect(readStallKey(r.cfg)).toBe("");
      expect(ensureStallKey(r.cfg)).toBe("remade");
      expect(readStallKey(r.cfg)).toMatch(/^[0-9a-f]{64}$/);
      expect(readStallKey(r.cfg)).not.toBe(k);
    }
    // A path that isn't a plain file is never replaced.
    rmSync(r.cfg.stallKey!);
    mkdirSync(r.cfg.stallKey!);
    expect(() => ensureStallKey(r.cfg)).toThrow("left as it is");
    expect(lstatSync(r.cfg.stallKey!).isDirectory()).toBe(true);
  });
});

describe("a held row and the stall check without its good mark", () => {
  test("unmarked: refused on a held row exactly as any other sender's", () => {
    for (const text of [PENDING, FREE]) {
      const w = world(text, { P44: hold(B) }, false);
      expect(w.run(STALL, reopen(w, "P44"))).toEqual({ state: "refused", reason: `P44 is held by ${B}` });
      expect(w.files).toEqual({ [P]: text });
    }
  });

  test("end to end: unmarked, marked under another key, its ids on another sender, bad bytes: rejected, no id spent", () => {
    const r = rig({ [P]: FREE });
    ensureStallKey(r.cfg);
    r.cain({ id: "cain-take-44", ops: [take("P44", "his Start tap")] });
    cycle(r.cfg);
    const base = rowHash(openRow(FREE, "P44")!);
    const ops = [want("P44", { hash: base }), { op: "row", item: "P44", base, set: { "Waits for": "", "Next step": STEP } }];
    const key = readStallKey(r.cfg);
    r.inbox(["1.json", { id: "stall-20261111T081700-001", from: STALL, ops }]);
    r.inboxRaw("2.json", marked(stallReq("stall-20261111T081700-002", ops)));   // the test key, not the keeper's
    r.inboxRaw("3.json", marked({ ...stallReq("stall-20261111T081700-003", ops), from: A }, key));
    r.inbox(["4.json", { id: "stall-20261111T081700-004", from: A, ops: [note("P44")] }]);
    r.inbox(["7.json", { id: "stall-20261111T081700-007", from: "cain", ops: [note("P44")] }]);
    r.inboxRaw("5.json", marked(stallReq("stall-20261111T081700-005", [note("P44", "caf\u00e9")]), key).replace("caf\u00e9", "caf\ufffd"));
    cycle(r.cfg);
    const log = r.log().filter((o) => o.id.startsWith("stall-"));
    expect(log.map((o) => [o.id, o.state])).toEqual([1, 2, 3, 4, 5, 7].map((n) => [`stall-20261111T081700-00${n}~${n}.json`, "rejected"]));
    expect(log[0].reason).toContain("with no mark");
    expect(log[1].reason).toContain("mark doesn't hold");
    expect(openRow(r.upstream(P)!, "P44")).toBe(openRow(FREE, "P44"));
    expect(r.upstream("state/notes/P44.md")).toBeNull();
    expect(r.relayed()).not.toContain("stall check");
    expect(r.holds().P44).toMatchObject({ holder: "cain" });
    // The check's own requests with those ids still go through afterwards.
    r.inboxRaw("6.json", marked(stallReq("stall-20261111T081700-001", ops), key));
    r.inboxRaw("8.json", marked(stallReq("stall-20261111T081700-007", [note("P44")]), key));
    cycle(r.cfg);
    expect(r.states("stall-20261111T081700-001")).toEqual(["done"]);
    expect(r.states("stall-20261111T081700-007")).toEqual(["done"]);
    expect(openRow(r.upstream(P)!, "P44")).toContain(`| ${STEP} | |`);
  }, 30_000);

  test("end to end: bytes that aren't UTF-8 as written never verify, even when they decode to the marked text", () => {
    const r = rig({ [P]: FREE });
    ensureStallKey(r.cfg);
    const text = marked(stallReq("stall-20261111T081700-001", [note("P44", "caf\ufffd")]), readStallKey(r.cfg));
    // A lone 0xFF byte decodes to U+FFFD: the same text, other bytes.
    const bytes = Buffer.concat(Buffer.from(text, "utf8").toString("utf8").split("\ufffd").flatMap((part, i) => i ? [Buffer.from([0xff]), Buffer.from(part, "utf8")] : [Buffer.from(part, "utf8")]));
    expect(bytes.toString("utf8")).toBe(text);
    r.inboxRaw("1.json", bytes as unknown as string);
    cycle(r.cfg);
    expect(r.log().filter((o) => o.id.startsWith("stall-")).map((o) => o.state)).toEqual(["rejected"]);
  }, 30_000);

  test("end to end: no key on the keeper: every marked request is rejected whole", () => {
    const r = rig({ [P]: FREE });
    r.inboxRaw("1.json", marked(stallReq("stall-20261111T081700-001", [note("P44")]), ""));
    cycle(r.cfg);
    expect(r.log().filter((o) => o.id.startsWith("stall-")).map((o) => o.state)).toEqual(["rejected"]);
  }, 30_000);
});

describe("a held row and the stall check with its good mark", () => {
  const not = (why: string) => ({ state: "refused", reason: `P44 is held by ${B}; not lent to the stall check: ${why}` });
  const ONLY = not("only its reopen: Waits for emptied and Next step prefixed");

  test("it reopens a row someone else holds, with the expect; the hold stays, and its holder gets a note", () => {
    const held = { P44: { ...hold(B), renewed: "2026-11-11T09:00:00.000Z" } };
    const w = world(FREE, held);
    const p = w.run(STALL, reopen(w, "P44"));
    expect(p).toMatchObject({ state: "ok", holdsChanged: false, lent: [{ item: "P44", holder: B }] });
    expect(w.row("P44")).toBe(`| P44 | Calendar specialist fails his plain commands | Build | ${STEP} | | His words find his PT event | Nov 11 |`);
    expect(w.holds).toEqual(held);
    // The note is for its holder, whoever that is (here a laptop session, not Cain).
    expect(w.files["state/notes/P44.md"]).toContain(`| ${STALL} | The nightly stall check changed this row (request req-1-abcd): it set Waits for or Next step, nothing else. Read the row again before your next step on it. |`);
  });

  test("only the reopen form: both cells, the wait emptied, a real day near today, a reason, the old step word for word at the end", () => {
    const w = world(FREE, { P44: hold(B) });
    for (const set of [{ Who: "Cain" }, { "Waits for": "", "Done when": "x" }, { Item: "x", "Next step": "y" }, { "Waits for": "" },
      { "Next step": STEP }, { "Waits for": "after Nov 20", "Next step": STEP }, { "Waits for": "", "Next step": "Start the Build on Nov 11" },
      { "Waits for": "", "Next step": "Reopened on 2026-11-11: the day. Start the Build on Nov 11" }])
      expect(w.run(STALL, reopen(w, "P44", set))).toEqual(ONLY);
    for (const step of ["Reopened 2026-11-11: Nov 11 has come. Start it", "Reopened 2026-11-11: Nov 11 has come. Start the Build on Nov 11 now",
      "Reopened 2026-11-11: Start the Build on Nov 11", "Reopened 2026-11-11: x.Start the Build on Nov 11", "Reopened 2026-11-11: . Start the Build on Nov 11",
      "Reopened 2026-11-11: no full stop Start the Build on Nov 11", "Reopened 2026-11-11:  Start the Build on Nov 11"])
      expect(w.run(STALL, reopen(w, "P44", { "Waits for": "", "Next step": step }))).toEqual(ONLY);
    for (const d of ["2026-11-14", "2026-99-99", "2026-02-30"])
      expect(w.run(STALL, reopen(w, "P44", { "Waits for": "", "Next step": STEP.replace("2026-11-11", d) }))).toEqual(not(`its reopen is dated ${d}, not today`));
    expect(w.run(STALL, reopen(w, "P44", { "Waits for": "", "Next step": "Reopened 2026-11-11: his approval came. Start the Build on Nov 11" })))
      .toEqual(not("its reopen's reason speaks of an approval, a hold or a go-ahead"));
    // A day either side is today somewhere between the check's clock and the keeper's.
    for (const d of ["2026-11-10", "2026-11-12"]) {
      const w2 = world(FREE, { P44: hold(B) });
      expect(w2.run(STALL, reopen(w2, "P44", { "Waits for": "", "Next step": STEP.replace("2026-11-11", d) })).state).toBe("ok");
    }
    // An empty Next step: the reopen is the prefix alone.
    const empty = world(FREE.replace("| Start the Build on Nov 11 | after Nov 11 |", "|  | after Nov 11 |"), { P44: hold(B) });
    expect(empty.run(STALL, reopen(empty, "P44", { "Waits for": "", "Next step": "Reopened 2026-11-11: Nov 11 has come. x" }))).toEqual(ONLY);
    expect(empty.run(STALL, reopen(empty, "P44", { "Waits for": "", "Next step": "Reopened 2026-11-11: Nov 11 has come." })).state).toBe("ok");
    expect(w.files).toEqual({ [P]: FREE });
  });

  test("only a wait it reopens: after a date, or after named items", () => {
    for (const wait of ["after 2026-11-11", "after Nov 11", "after Nov. 11, 2026", "After november 11.", "after P33", "after P33, D2 and T1", "after P33 + T1"])
      expect(SAFE_WAIT.test(wait)).toBe(true);
    for (const wait of ["Nov 11", "after P33 lands", "after Pat calls", "when P33 is done", "after the drill", "after P33 or Dec 1", "someone, some day", ""])
      expect(SAFE_WAIT.test(wait)).toBe(false);
    for (const wait of ["Nov 11", "after the drill", "his word", "after Pat calls"]) {
      const w = world(FREE.replace("| Start the Build on Nov 11 | after Nov 11 |", `| Start the Build on Nov 11 | ${wait} |`), { P44: hold(B) });
      expect(w.run(STALL, reopen(w, "P44"))).toEqual(not("its Waits for isn't a wait the stall check reopens (after a date, or after named items)"));
    }
  });

  test("the keeper reads the wait's day itself: only one that has come, and only a real day", () => {
    // read_day's rules (stall_check.py): with no year, the first such day on or after the row's Since.
    expect(readDay("Dec 30", "2026-12-21", "2026-12-20")).toBe("2026-12-30");
    expect(readDay("Dec 30", "2027-01-05", "2026-12-20")).toBe("2026-12-30");
    expect(readDay("Jan 2", "2026-12-21")).toBe("2027-01-02");
    expect(readDay("Nov 8", "2026-12-21", null, true)).toBe("2026-11-08");
    for (const bad of ["Feb 30", "2026-13-01", "2026-02-29", "Smarch 3"]) expect(readDay(bad, "2026-12-21")).toBeNull();
    const at = (wait: string, since = "Nov 11") => {
      const w = world(FREE.replace("| Start the Build on Nov 11 | after Nov 11 | His words find his PT event | Nov 11 |",
        `| Start the Build on Nov 11 | ${wait} | His words find his PT event | ${since} |`), { P44: hold(B) });
      return w.run(STALL, reopen(w, "P44"));
    };
    for (const wait of ["after Nov 11", "after 2026-11-11", "after Nov 10, 2026"]) expect(at(wait).state).toBe("ok");
    expect(at("after Nov 12")).toEqual(not("its wait's day (2026-11-12) hasn't come"));
    expect(at("after 2027-12-21")).toEqual(not("its wait's day (2027-12-21) hasn't come"));
    expect(at("after Feb 30")).toEqual(not("its wait's day can't be read"));
    // With no year, the first such day on or after the row's Since: "Nov 1" on a row since Nov 11 is next year's.
    expect(at("after Nov 1", "Nov 11")).toEqual(not("its wait's day (2027-11-01) hasn't come"));
    expect(at("after Nov 1", "Oct 20")).toMatchObject({ state: "ok" });
    expect(at("after Nov 10", "Nov 10")).toMatchObject({ state: "ok" });
    expect(at("after Nov 9", "Nov 11")).toEqual(not("its wait's day (2027-11-09) hasn't come"));
  });

  test("refused: no expect, an expect of another hash or item, or after the row op", () => {
    const edit = (w: ReturnType<typeof world>) => reopen(w, "P44")[1];
    const noExpect = not("no expect of the row's hash, equal to the op's base, before it");
    let w = world(FREE, { P44: hold(B) });
    expect(w.run(STALL, [edit(w)])).toEqual(noExpect);
    expect(w.run(STALL, [want("P44", { state: "open" }), edit(w)])).toEqual(noExpect);
    expect(w.run(STALL, [want("P33", { hash: w.base("P33") }), edit(w)])).toEqual(noExpect);
    expect(w.run(STALL, [edit(w), want("P44", { hash: w.base("P44") })])).toEqual(noExpect);
    // A row that changed after it was read: the expect itself stops it.
    w = world(FREE, { P44: hold(B) });
    const stale = reopen(w, "P44");
    w.files[P] = w.files[P].replace("Start the Build on Nov 11", "Start the Build");
    expect(w.run(STALL, stale)).toEqual({ state: "conflict", reason: "expect P44: its row changed since it was read" });
    expect(w.row("P44")).toContain("| Start the Build | after Nov 11 |");
    expect(w.files["state/notes/P44.md"]).toBeUndefined();
  });

  test("refused: any other sender, a take, a close, a put of the list", () => {
    const w = world(FREE, { P44: hold(B) });
    for (const from of [A, "cain", "laptop", "laptop:stall-check-2"]) expect(w.run(from, reopen(w, "P44"))).toEqual({ state: "refused", reason: `P44 is held by ${B}` });
    const ok = want("P44", { hash: w.base("P44") });
    expect(w.run(STALL, [ok, take("P44", "nightly stall check")])).toEqual({ state: "refused", reason: `P44 is held by ${B}` });
    expect(w.run(STALL, [ok, { op: "row-close", item: "P44", evidence: "x" }])).toEqual(not("only a row op"));
    expect(w.run(STALL, [ok, { op: "put", path: P, content: FREE.replace("after Nov 11 | His", " | His"), base: "new" }]).state).toBe("refused");
    expect(w.files).toEqual({ [P]: FREE });
  });

  test("later in the same request, a second row op or a put on the lent row is refused, and nothing is applied", () => {
    const w = world(FREE, { P44: hold(B) });
    const first = reopen(w, "P44");
    const after = FREE.replace("| Start the Build on Nov 11 | after Nov 11 |", `| ${STEP} | |`);
    const mid = rowHash(openRow(after, "P44")!);
    // Even with an expect of the row as the first edit left it.
    expect(w.run(STALL, [...first, want("P44", { hash: mid }), { op: "row", item: "P44", base: mid, set: { "Waits for": "", "Next step": `Reopened 2026-11-11: again. ${STEP}` } }]))
      .toEqual(not("one change of a lent row a request"));
    expect(w.run(STALL, [...first, { op: "put", path: P, content: after.replace("His words find his PT event", "x"), base: "new" }]).state).toBe("refused");
    expect(w.files).toEqual({ [P]: FREE });
  });

  test("never when Waits for or Next step speaks of an approval, a hold or a go-ahead, anywhere, in any case", () => {
    const said = ["awaiting his approval", "needs approval", "your approval", "pending approval", "after his approval", "on hold",
      "Dane's approval", "Pat's approval", "approval", "Owner approval", "approve the plan", "Approved by him first", "HOLD until spring",
      "Safety hold: the drill", "his go-ahead", "Go-ahead from him", "holding pattern"];
    for (const words of said) {
      expect(NEVER.test(words)).toBe(true);
      for (const cell of ["waits", "next"]) {
        const row = cell === "waits" ? `| Start the Build on Nov 11 | ${words} |` : `| Start once there is ${words} | after Nov 11 |`;
        const w = world(FREE.replace("| Start the Build on Nov 11 | after Nov 11 |", row), { P44: hold(B) });
        const step = cell === "waits" ? STEP : `Reopened 2026-11-11: Nov 11 has come. Start once there is ${words}`;
        expect(w.run(STALL, reopen(w, "P44", { "Waits for": "", "Next step": step }))).toEqual(not("its Waits for or Next step speaks of an approval, a hold or a go-ahead"));
        expect(w.files["state/notes/P44.md"]).toBeUndefined();
      }
    }
    // The real P44 row: its Next step says Hold.
    const w = world(PENDING, { P44: hold(B) });
    expect(w.run(STALL, reopen(w, "P44"))).toEqual(not("its Waits for or Next step speaks of an approval, a hold or a go-ahead"));
    for (const words of ["after P33", "household chores", "behold the county", "Nov 11"]) expect(NEVER.test(words)).toBe(false);
    // A row whose cells can't be told apart safely is never lent.
    const pipe = world(FREE.replace("Start the Build on Nov 11", "Start \\| wait"), { P44: hold(B) });
    expect(openCell(pipe.files[P], "P44", "Waits for")).toBeNull();
    expect(pipe.run(STALL, reopen(pipe, "P44"))).toEqual(not("its row can't be read safely"));
  });

  test("a wait on other items clears only when every one of them is expected done earlier in the request", () => {
    expect(namedItems("after P33", "P44")).toEqual(["P33"]);
    expect(namedItems("after p33 and D2.", "P44")).toEqual(["P33", "D2"]);
    expect(namedItems("P44 itself, on Nov 11", "p44")).toEqual([]);
    const AFTER = FREE.replace("| Start the Build on Nov 11 | after Nov 11 |", "| Start the Build | after P33 |");
    const set = { "Waits for": "", "Next step": "Reopened 2026-11-11: P33 is done. Start the Build" };
    const blocked = (id: string) => not(`its wait names ${id}, and no expect earlier in the request holds that ${id} is done`);
    // P44 waits "after P33", P33 open: refused, with or without an expect.
    let w = world(AFTER, { P44: hold(B) });
    expect(w.run(STALL, reopen(w, "P44", set))).toEqual(blocked("P33"));
    expect(w.run(STALL, [want("P33", { state: "open" }), ...reopen(w, "P44", set)])).toEqual(blocked("P33"));
    expect(w.run(STALL, [want("P33", { state: "done" }), ...reopen(w, "P44", set)])).toEqual({ state: "conflict", reason: "expect P33: it isn't in Done" });
    // P33 done: without the expect, still refused; expected done, allowed.
    w = world(AFTER, { P44: hold(B) });
    expect(w.run("cain", [{ op: "row-close", item: "P33", evidence: "landed" }]).state).toBe("ok");
    expect(w.run(STALL, reopen(w, "P44", set))).toEqual(blocked("P33"));
    expect(w.run(STALL, [want("P33", { state: "done" }), ...reopen(w, "P44", set)])).toMatchObject({ state: "ok", lent: [{ item: "P44", holder: B }] });
    expect(w.row("P44")).toContain("| Reopened 2026-11-11: P33 is done. Start the Build | |");
    // Two items named, P33 done and expected, D2 still open: refused for D2, with or without an expect of it.
    const TWO = AFTER.replace("| after P33 |", "| after P33 and D2 |").replace("| P44 |", "| D2 | Second wait | Build | x | | y | Nov 11 |\n| P44 |");
    w = world(TWO, { P44: hold(B) });
    expect(w.run("cain", [{ op: "row-close", item: "P33", evidence: "landed" }]).state).toBe("ok");
    expect(w.run(STALL, [want("P33", { state: "done" }), ...reopen(w, "P44", set)])).toEqual(blocked("D2"));
    expect(w.run(STALL, [want("P33", { state: "done" }), want("D2", { state: "open" }), ...reopen(w, "P44", set)])).toEqual(blocked("D2"));
    expect(w.run(STALL, [want("P33", { state: "done" }), want("D2", { state: "done" }), ...reopen(w, "P44", set)]).state).toBe("conflict");
    // D2 done too and both expected: allowed.
    expect(w.run("cain", [{ op: "row-close", item: "D2", evidence: "done" }]).state).toBe("ok");
    expect(w.run(STALL, [want("P33", { state: "done" }), ...reopen(w, "P44", set)])).toEqual(blocked("D2"));
    expect(w.run(STALL, [want("P33", { state: "done" }), want("D2", { state: "done" }), ...reopen(w, "P44", set)]).state).toBe("ok");
    // A wait on the item itself is never cleared, alone or beside done items.
    for (const wait of ["after P44", "after p44", "after P33 and P44"]) {
      const self = world(AFTER.replace("| after P33 |", `| ${wait} |`), { P44: hold(B) });
      expect(self.run("cain", [{ op: "row-close", item: "P33", evidence: "landed" }]).state).toBe("ok");
      expect(self.run(STALL, [want("P33", { state: "done" }), ...reopen(self, "P44", set)])).toEqual(not("its wait names the item itself"));
    }
  });

  test("a sole row written in lower case, with a hold: refused, marked or not, nothing changed", () => {
    const lower = FREE.replace("| P44 |", "| p44 |");
    for (const keyed of [true, false]) {
      const w = world(lower, { P44: hold(B) }, keyed);
      const base = rowHash(openRow(lower, "p44")!);
      const p = w.run(STALL, [want("P44", { hash: base }), { op: "row", item: "P44", base, set: { "Waits for": "", "Next step": STEP } }]);
      expect(p.state).toBe("refused");
      expect((p as any).reason).toStartWith(`P44 is held by ${B}`);
      expect(w.files).toEqual({ [P]: lower });
    }
  });

  test("a free row is still taken first, and its own held row is edited as any holder's", () => {
    const w = world(FREE);
    expect(w.run(STALL, reopen(w, "P44"))).toEqual({ state: "refused", reason: "P44 is Cain's (nobody holds it); take it first" });
    const p = w.run(STALL, [take("P44", "nightly stall check"), ...reopen(w, "P44"), { op: "release", item: "P44" }]);
    expect(p.state).toBe("ok");
    expect((p as any).lent).toBeUndefined();
    expect(w.files["state/notes/P44.md"]).toBeUndefined();
  });

  test("Cain hears of his own row only: one line for each", () => {
    const o = { id: "stall-1", from: STALL, kind: "change", summary: "s", state: "done" as const, at: T0.toISOString() };
    expect(lentLines(o)).toEqual([]);
    expect(lentLines(o, [{ item: "P44", holder: B }])).toEqual([]);
    expect(lentLines(o, [{ item: "P44", holder: "cain" }, { item: "P33", holder: B }])).toEqual([
      "The nightly stall check changed P44, which you hold (request stall-1): it set Waits for or Next step, nothing else. Read the row again before your next step on it.",
    ]);
  });

  test("end to end: a marked request that waits behind one of Cain's jobs is planned again unmarked, so the lend is refused", () => {
    const r = rig({ [P]: FREE });
    ensureStallKey(r.cfg);
    r.cain({ id: "cain-take-44", ops: [take("P44", "his Start tap")] });
    r.cain({ id: "cain-job-33", ops: [{ ...take("P33", "his Start tap"), job: "build one" }] });
    cycle(r.cfg);
    const base = rowHash(openRow(FREE, "P44")!);
    r.inboxRaw("1.json", marked(stallReq("stall-20261111T081700-001", [take("P33", "nightly stall check"), want("P44", { hash: base }),
      { op: "row", item: "P44", base, set: { "Waits for": "", "Next step": STEP } }]), readStallKey(r.cfg)));
    cycle(r.cfg);
    expect(r.states("stall-20261111T081700-001")).toEqual(["waiting"]);
    r.cain({ id: "cain-job-done", ops: [{ op: "release", item: "P33" }] });
    cycle(r.cfg);
    expect(r.states("stall-20261111T081700-001")).toEqual(["waiting", "refused"]);
    expect(openRow(r.upstream(P)!, "P44")).toBe(openRow(FREE, "P44"));
    expect(r.relayed()).not.toContain("nightly stall check changed");
  }, 30_000);

  test("end to end: the keeper applies it, keeps Cain's hold, notes it, and tells him once", () => {
    const r = rig({ [P]: FREE });
    ensureStallKey(r.cfg);
    r.cain({ id: "cain-take-44", ops: [take("P44", "his Start tap")] });
    cycle(r.cfg);
    const base = rowHash(openRow(FREE, "P44")!);
    const ops = [want("P44", { hash: base }), want("P33", { state: "open" }), { op: "row", item: "P44", base, set: { "Waits for": "", "Next step": STEP } }];
    r.inboxRaw("1.json", marked(stallReq("stall-20261111T081700-001", ops), readStallKey(r.cfg)));
    expect(cycle(r.cfg)).toEqual({ applied: 1, ok: true });
    expect(r.states("stall-20261111T081700-001")).toEqual(["done"]);
    expect(openRow(r.upstream(P)!, "P44")).toContain(`| ${STEP} | |`);
    expect(r.upstream("state/notes/P44.md")).toContain("The nightly stall check changed this row (request stall-20261111T081700-001)");
    expect(r.holds().P44).toMatchObject({ holder: "cain" });
    expect(r.relayed().match(/The nightly stall check changed P44, which you hold \(request stall-20261111T081700-001\)/g)).toHaveLength(1);
    // The same edit again under a new id: the row moved on, so the expect stops it and Cain hears nothing more.
    r.inboxRaw("2.json", marked(stallReq("stall-20261111T081700-002", ops), readStallKey(r.cfg)));
    cycle(r.cfg);
    expect(r.states("stall-20261111T081700-002")).toEqual(["conflict"]);
    // The same file again, as it was: its id was used.
    r.inboxRaw("3.json", marked(stallReq("stall-20261111T081700-001", ops), readStallKey(r.cfg)));
    cycle(r.cfg);
    expect(r.states("stall-20261111T081700-001")).toEqual(["done", "rejected"]);
    expect(r.relayed().match(/nightly stall check/g)).toHaveLength(1);
  }, 30_000);
});
