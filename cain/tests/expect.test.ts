// The expect op (a check that changes nothing and fails the whole request), and the one
// change the nightly stall check may make to a row someone else holds. The keeper's rules
// (core.ts), then one round end to end for what Cain hears (main.ts).
import { describe, expect, test } from "bun:test";
import {
  MARK_CONTEXT, MARK_WINDOW_MS, NEVER, SAFE_WAIT, STALL, readDay, namedItems, openCell, openRow, parseRequest, plan, rowHash, stallMark,
  type Holds, type Plan, type Request, type Tree,
} from "../rootfs/opt/cain/record/core.ts";
import { createHmac } from "node:crypto";
import { chmodSync, chownSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { KEY_AGAIN_LINE, MARK_FAILED_LINE, STALL_KEEP_MS, cycle, ensureStallKey, lentLines, readKeyFile, readStallKey, startStallKey,
  type KeyRead } from "../rootfs/opt/cain/record/main.ts";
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
function world(text = PENDING, held: Holds = {}, keyed = true, at = T0) {
  const files: Record<string, string> = { [P]: text };
  let holds = held, n = 0;
  const t: Tree = { read: (p) => files[p] ?? null, sha: () => null };
  return {
    files,
    get holds() { return holds; },
    run(from: string, ops: any[]): Plan {
      const parsed = parseRequest(JSON.stringify({ id: `req-${++n}-abcd`, from, kind: "change", summary: "s", ops }));
      if (parsed.error) return { state: "rejected", reason: parsed.error };
      const p = plan(parsed.req as Request, t, { at, holds, tz: "America/New_York", ...(keyed ? { keyed: true } : {}) });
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
    // The vector with a key as the keeper makes one (DOCS.md gives it for the check's own tests): the key
    // is the key file's hex text as its 64 ASCII bytes, never the 32 bytes it decodes to. Python:
    // hmac.new(key.encode("ascii"), ("harness-stall-check-v1\n" + text).encode("utf-8"), hashlib.sha256).hexdigest()
    // Built here, as KEY is, so no scan reads a made-up vector as a key.
    const hexKey = ["0123", "4567", "89ab", "cdef"].join("").repeat(4), mark = "685da13658664fad37035b5c64c1ab2545a434896edec236085851eafeea3d23";
    const file = `${text.slice(0, -2)},\n "mark": "v1:${mark}"\n}\n`;
    expect(stallMark(file, `${hexKey}\n`, "stall-20261111T081700-001", new Date("2026-11-11T09:00:00Z"))).toBe("good");
    // Under the decoded bytes the mark is another one, which the keeper never takes.
    const decoded = createHmac("sha256", Buffer.from(hexKey, "hex")).update(`${MARK_CONTEXT}\n${text}`, "utf8").digest("hex");
    expect(decoded).toBe("c5114b1affb079b18b2a25f1e357c068cb8c0dfdcebc2ac43789bb18dad882a6");
    expect(stallMark(file.replace(mark, decoded), hexKey, "stall-20261111T081700-001", new Date("2026-11-11T09:00:00Z"))).toBe("bad");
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
    // A path that isn't a plain file can't be read as one: no key, and never replaced.
    rmSync(r.cfg.stallKey!);
    mkdirSync(r.cfg.stallKey!);
    expect(readStallKey(r.cfg)).toBe("");
    expect(ensureStallKey(r.cfg)).toBe("unreadable");
    expect(lstatSync(r.cfg.stallKey!).isDirectory()).toBe(true);
  });

  test("the key file is read once, without following a link: a link, a group-readable file or another user's is no key", () => {
    const r = rig({ [P]: FREE });
    const f = r.cfg.stallKey!, good = "ab".repeat(32) + "\n";
    mkdirSync(`${r.root}/pi`, { recursive: true });
    writeFileSync(f, good, { mode: 0o600 });
    expect(readStallKey(r.cfg)).toBe("ab".repeat(32));
    // A link to a good key file is no key, and is left as it is (not followed, not replaced).
    const target = `${r.root}/elsewhere.key`;
    writeFileSync(target, good, { mode: 0o600 });
    rmSync(f);
    symlinkSync(target, f);
    expect(readStallKey(r.cfg)).toBe("");
    expect(readKeyFile(r.cfg).state).toBe("fault");
    expect(ensureStallKey(r.cfg)).toBe("unreadable");
    expect(lstatSync(f).isSymbolicLink()).toBe(true);
    expect(readFileSync(target, "utf8")).toBe(good);
    // Group-readable: no key (and, as a file that reads as no key, made again).
    rmSync(f);
    writeFileSync(f, good, { mode: 0o600 });
    chmodSync(f, 0o640);
    expect(readStallKey(r.cfg)).toBe("");
    expect(readKeyFile(r.cfg)).toEqual({ state: "invalid", why: "others could read it" });
    chmodSync(f, 0o604);
    expect(readStallKey(r.cfg)).toBe("");
    expect(ensureStallKey(r.cfg)).toBe("remade");
    expect(lstatSync(f).mode & 0o777).toBe(0o600);
  });

  test("a 0600 key file another user owns is no key", () => {
    const r = rig({ [P]: FREE });
    const f = r.cfg.stallKey!;
    mkdirSync(`${r.root}/pi`, { recursive: true });
    writeFileSync(f, "cd".repeat(32) + "\n", { mode: 0o600 });
    // Giving a file away takes root: skipped where the tests can't (CI runs them as a plain user).
    if (typeof process.getuid !== "function" || process.getuid() !== 0) {
      console.log("skipped: only root can make a file another user owns here");
      return;
    }
    chownSync(f, 4242, 4242);
    expect(readStallKey(r.cfg)).toBe("");
    expect(readKeyFile(r.cfg)).toEqual({ state: "invalid", why: "another user owns it" });
    chownSync(f, 0, 0);
    expect(readStallKey(r.cfg)).toBe("cd".repeat(32));
  });

  test("a read fault never rotates the key, and a key another start made first is kept", () => {
    const r = rig({ [P]: FREE });
    expect(ensureStallKey(r.cfg)).toBe("made");
    const k = readStallKey(r.cfg);
    // The first read throws (an I/O fault): kept as it is, not made again; the next read finds the same key.
    let n = 0;
    const flaky = (c: typeof r.cfg): KeyRead => { if (n++ === 0) throw Object.assign(new Error("EIO: i/o error, read"), { code: "EIO" }); return readKeyFile(c); };
    expect(ensureStallKey(r.cfg, flaky)).toBe("unreadable");
    expect(readStallKey(r.cfg)).toBe(k);
    expect(ensureStallKey(r.cfg, flaky)).toBe("kept");
    expect(readStallKey(r.cfg)).toBe(k);
    // Absent when this start looked, but another start linked its key in first (EEXIST): that key is kept.
    expect(ensureStallKey(r.cfg, () => ({ state: "absent" }))).toBe("kept");
    expect(readStallKey(r.cfg)).toBe(k);
    // Another start left something there that isn't a key: left as it is, an error for the log.
    writeFileSync(r.cfg.stallKey!, "", { mode: 0o600 });
    expect(() => ensureStallKey(r.cfg, () => ({ state: "absent" }))).toThrow("left as it is");
    expect(readFileSync(r.cfg.stallKey!, "utf8")).toBe("");
  });

  test("a FIFO at the key path answers at once, never hangs: from the start's key step and from the per-round read", () => {
    const r = rig({ [P]: FREE });
    const f = r.cfg.stallKey!;
    mkdirSync(`${r.root}/pi`, { recursive: true });
    if (process.platform === "win32" || !Bun.which("mkfifo")) {
      console.log("skipped: no mkfifo on this platform");
      return;
    }
    expect(Bun.spawnSync(["mkfifo", "-m", "600", f]).exitCode).toBe(0);
    // Run in a child with a short timeout: a blocking open would hang it, and the timeout kills it.
    const main = new URL("../rootfs/opt/cain/record/main.ts", import.meta.url).pathname;
    const script = `const m = await import(${JSON.stringify(main)}); const cfg = { stallKey: ${JSON.stringify(f)} };
      console.log(JSON.stringify([m.readKeyFile(cfg).state, m.ensureStallKey(cfg), m.readStallKey(cfg)]));`;
    const t0 = Date.now();
    const p = Bun.spawnSync([process.execPath, "-e", script], { stdout: "pipe", stderr: "pipe", timeout: 5_000 });
    expect(Date.now() - t0).toBeLessThan(5_000);
    expect(p.exitCode).toBe(0);
    expect(JSON.parse(p.stdout.toString().trim().split("\n").at(-1)!)).toEqual(["fault", "unreadable", ""]);
    expect(lstatSync(f).isFIFO()).toBe(true);
  }, 15_000);

  test("two starts against one file that isn't a key end with one key: the second keeps the first's", () => {
    const r = rig({ [P]: FREE });
    mkdirSync(`${r.root}/pi`, { recursive: true });
    writeFileSync(r.cfg.stallKey!, "", { mode: 0o600 });
    // The second start read the file as no key before the first replaced it; it reads again just before its own rename.
    const stale = (): KeyRead => ({ state: "invalid", why: "its text isn't a key" });
    expect(ensureStallKey(r.cfg)).toBe("remade");
    const k = readStallKey(r.cfg);
    expect(k).toMatch(/^[0-9a-f]{64}$/);
    expect(ensureStallKey(r.cfg, stale)).toBe("kept");
    expect(readStallKey(r.cfg)).toBe(k);
    // No temporary file is left beside it.
    expect(readdirSync(`${r.root}/pi`).filter((n) => n.startsWith("record-stall.key"))).toEqual(["record-stall.key"]);
  });

  test("Cain hears one line when the key is made again after the check has sent requests, never with the key in it", () => {
    const r = rig({ [P]: FREE });
    // First start: made, and nothing from the check yet, so nothing to tell.
    expect(startStallKey(r.cfg)).toBe("made");
    expect(r.relayed()).toBe("");
    expect(startStallKey(r.cfg)).toBe("kept");
    r.inboxRaw("1.json", marked(stallReq("stall-20261111T081700-001", [note("P44")]), readStallKey(r.cfg)));
    cycle(r.cfg);
    expect(r.states("stall-20261111T081700-001")).toEqual(["done"]);
    expect(r.relayed()).toBe("");
    // The key is lost (made again from nothing) or spoiled (remade): one line each start.
    rmSync(r.cfg.stallKey!);
    expect(startStallKey(r.cfg)).toBe("made");
    expect(r.relayed()).toBe(KEY_AGAIN_LINE);
    const k = readStallKey(r.cfg);
    writeFileSync(r.cfg.stallKey!, "x");
    expect(startStallKey(r.cfg)).toBe("remade");
    expect(startStallKey(r.cfg)).toBe("kept");
    expect(r.relayed()).toBe([KEY_AGAIN_LINE, KEY_AGAIN_LINE].join(" / "));
    expect(r.relayed()).not.toContain(k);
    expect(r.relayed()).not.toContain(readStallKey(r.cfg));
  }, 30_000);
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
    // Cain hears one fixed line for each request whose mark failed (2 and 5), nothing for the unmarked ones.
    expect(r.relayed()).toBe([MARK_FAILED_LINE, MARK_FAILED_LINE].join(" / "));
    expect(r.relayed()).not.toContain(key);
    expect(r.holds().P44).toMatchObject({ holder: "cain" });
    // The check's own requests with those ids still go through afterwards.
    r.inboxRaw("6.json", marked(stallReq("stall-20261111T081700-001", ops), key));
    r.inboxRaw("8.json", marked(stallReq("stall-20261111T081700-007", [note("P44")]), key));
    cycle(r.cfg);
    expect(r.states("stall-20261111T081700-001")).toEqual(["done"]);
    expect(r.states("stall-20261111T081700-007")).toEqual(["done"]);
    expect(openRow(r.upstream(P)!, "P44")).toContain(`| ${STEP} | |`);
  }, 30_000);

  test("end to end: a spoof with the check's id is logged under the id~file form, never its own id, and the real one goes through after a restart", () => {
    const r = rig({ [P]: FREE });
    ensureStallKey(r.cfg);
    const id = "stall-20261111T081700-001";
    r.inboxRaw("1.json", marked(stallReq(id, [note("P44", "spoof")])));   // the test key, not the keeper's
    cycle(r.cfg);
    expect(r.log().filter((o) => o.id.startsWith("stall-")).map((o) => [o.id, o.state])).toEqual([[`${id}~1.json`, "rejected"]]);
    expect(r.states(id)).toEqual([]);
    expect(r.outcome(id)).toBeNull();
    expect(Object.keys(r.kept().stallIds ?? {})).not.toContain(id);
    // The keeper restarts (its state read from /data), then the check's own signed request with that id.
    r.running(new Date(T0.getTime() + 60 * 60_000));
    r.inboxRaw("2.json", marked(stallReq(id, [note("P44", "the real one")]), readStallKey(r.cfg)));
    cycle(r.cfg);
    expect(r.states(id)).toEqual(["done"]);
    expect(r.upstream("state/notes/P44.md")).toContain("the real one");
    expect(r.upstream("state/notes/P44.md")).not.toContain("spoof");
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

  test("end to end: the check's own marked report applies; unmarked, wrongly marked or another writer's is refused", () => {
    const r = rig({ [P]: FREE });
    ensureStallKey(r.cfg);
    const R = "state/stall-check.md", put = (text: string) => [{ op: "put", path: R, content: `# Stall check\n\nLast run: 2026-11-11T08:17:00Z\n\n${text}\n`, base: "new" }];
    r.inboxRaw("1.json", JSON.stringify(stallReq("stall-20261111T081700-001", put("no mark")), null, 1));
    r.inboxRaw("2.json", marked(stallReq("stall-20261111T081700-002", put("another key"))));
    r.inboxRaw("3.json", JSON.stringify({ id: "laptop-report-1", from: "laptop:abc", kind: "change", summary: "s", ops: put("a laptop") }));
    r.inboxRaw("4.json", marked({ ...stallReq("stall-20261111T081700-003", put("marked, another name")), from: "laptop:abc" }, readStallKey(r.cfg)));
    r.cain({ id: "cain-report-1", ops: put("Cain") });
    cycle(r.cfg);
    expect(r.upstream(R)).toBeNull();
    expect(r.outcome("cain-report-1")).toMatchObject({ state: "rejected", reason: `${R}: only the nightly stall check's own marked request may write it` });
    expect(r.log().filter((o) => o.id !== "cain-report-1").map((o) => o.state)).toEqual(["rejected", "rejected", "rejected", "rejected"]);
    r.inboxRaw("5.json", marked(stallReq("stall-20261111T081700-004", put("the real one")), readStallKey(r.cfg)));
    cycle(r.cfg);
    expect(r.states("stall-20261111T081700-004")).toEqual(["done"]);
    expect(r.upstream(R)).toContain("the real one");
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
    // The keeper's rules: with no year, the first such day on or after the row's Since.
    expect(readDay("Dec 30", "2026-12-21", "2026-12-20")).toBe("2026-12-30");
    expect(readDay("Dec 30", "2027-01-05", "2026-12-20")).toBe("2026-12-30");
    // With no year and no Since, never a guess from today's year.
    expect(readDay("Jan 2", "2026-12-21")).toBeNull();
    expect(readDay("Dec 21", "2026-12-21")).toBeNull();
    expect(readDay("Nov 8", "2026-12-21", null, true)).toBe("2026-11-08");
    // A date with its year is read as written, with or without a Since.
    expect(readDay("Dec 30, 2026", "2026-12-21")).toBe("2026-12-30");
    expect(readDay("2026-12-30", "2026-12-21", "2027-01-01")).toBe("2026-12-30");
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

  test("a wait with no year is placed only from the row's Since: none, or one that doesn't read, refuses", () => {
    const NO_SINCE = not("its wait's day can't be placed without Since");
    const row = (wait: string, since: string) => FREE.replace("| Start the Build on Nov 11 | after Nov 11 | His words find his PT event | Nov 11 |",
      `| Start the Build on Nov 11 | ${wait} | His words find his PT event | ${since} |`);
    const lend = (text: string) => { const w = world(text, { P44: hold(B) }); return w.run(STALL, reopen(w, "P44")); };
    // An empty Since, or one that isn't a day.
    for (const since of ["", "soon", "Nov 31", "2026-11-31"]) expect(lend(row("after Nov 10", since))).toEqual(NO_SINCE);
    // No Since column at all: openCell gives null, so the same refusal. A dated wait with its year needs no Since.
    const noColumn = row("after Nov 10", "Nov 11").split("\n").map((l) => l.startsWith("| ID ") || l.startsWith("|---") || l.startsWith("| P")
      ? l.replace(/ [^|]*\|$/, "").replace(/---\|$/, "") : l).join("\n");
    expect(openCell(noColumn, "P44", "Since")).toBeNull();
    expect(openCell(row("after Nov 10", "Nov 11"), "P44", "Since")).toBe("Nov 11");
    expect(lend(noColumn)).toEqual(NO_SINCE);
    expect(lend(noColumn.replace("after Nov 10", "after Nov 10, 2026")).state).toBe("ok");
    expect(lend(noColumn.replace("after Nov 10", "after 2026-11-10")).state).toBe("ok");
  });

  test("a wait with no year is its first such day on or after Since, counted from Since's year, and lent only once that day has come", () => {
    const row = (wait: string, since: string) => FREE.replace("| Start the Build on Nov 11 | after Nov 11 | His words find his PT event | Nov 11 |",
      `| Start the Build on Nov 11 | ${wait} | His words find his PT event | ${since} |`);
    const on = (day: string, text: string) => {
      const at = new Date(`${day}T15:00:00Z`);
      const w = world(text, { P44: { ...hold(B), taken: at.toISOString(), renewed: at.toISOString() } }, true, at);
      return w.run(STALL, reopen(w, "P44", { "Waits for": "", "Next step": STEP.replace("2026-11-11", day) }));
    };
    // A row since March waiting "after Dec 21": refused all year until Dec 21, never read as last year's.
    const march = row("after Dec 21", "2026-03-04");
    for (const day of ["2026-03-04", "2026-06-30", "2026-12-20"]) expect(on(day, march)).toEqual(not("its wait's day (2026-12-21) hasn't come"));
    for (const day of ["2026-12-21", "2027-01-05"]) expect(on(day, march).state).toBe("ok");
    expect(readDay("Dec 21", "2026-03-10", "2026-03-04")).toBe("2026-12-21");
    // The same with a Since written without a year: it is the latest such day not after today.
    expect(on("2026-12-20", row("after Dec 21", "Mar 4"))).toEqual(not("its wait's day (2026-12-21) hasn't come"));
    expect(on("2026-12-21", row("after Dec 21", "Mar 4")).state).toBe("ok");
    // A Since more than a year back: its own first such day, not one near today.
    expect(readDay("Mar 1", "2026-12-21", "2023-06-01")).toBe("2024-03-01");
    expect(readDay("Jun 1", "2026-12-21", "2023-06-01")).toBe("2023-06-01");
    expect(on("2026-11-11", row("after Mar 1", "2023-06-01")).state).toBe("ok");
    // Feb 29: the first leap day on or after Since; never a day that isn't real.
    expect(readDay("Feb 29", "2026-12-21", "2026-03-01")).toBe("2028-02-29");
    expect(readDay("Feb 29", "2026-12-21", "2024-01-10")).toBe("2024-02-29");
    expect(readDay("Feb 29", "2026-12-21", "2097-01-01")).toBe("2104-02-29");
    expect(on("2026-11-11", row("after Feb 29", "2026-03-01"))).toEqual(not("its wait's day (2028-02-29) hasn't come"));
    expect(on("2028-02-28", row("after Feb 29", "2026-03-01"))).toEqual(not("its wait's day (2028-02-29) hasn't come"));
    expect(on("2028-02-29", row("after Feb 29", "2026-03-01")).state).toBe("ok");
    expect(on("2026-11-11", row("after Feb 29", "2024-01-10")).state).toBe("ok");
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

  test("end to end: its id stays used across a restart for the mark's whole window, even when the request log is trimmed", () => {
    expect(STALL_KEEP_MS).toBeGreaterThanOrEqual(MARK_WINDOW_MS + 10 * 60_000);
    const r = rig({ [P]: FREE });
    ensureStallKey(r.cfg);
    const id = "stall-20261111T130000-001", sent = new Date("2026-11-11T12:50:00Z");   // sent 10 minutes ahead of its id's time
    const file = marked(stallReq(id, [note("P44")]), readStallKey(r.cfg));
    r.running(sent);
    r.inboxRaw("1.json", file);
    cycle(r.cfg);
    expect(r.states(id)).toEqual(["done"]);
    expect(Object.keys(r.kept().stallIds)).toEqual([id]);
    // Someone who can push to the record drops the request log; the keeper restarts (its state read from /data).
    r.pull();
    r.g("rm", "-r", "--quiet", "log/requests");
    r.g("commit", "--quiet", "-m", "trim the log");
    r.g("push", "--quiet", "origin", "HEAD:main");
    // The same file, its own id, at the very end of its mark's window: rejected as already used.
    const last = new Date(Date.UTC(2026, 10, 11, 13) + MARK_WINDOW_MS);
    expect(stallMark(file, readStallKey(r.cfg), id, last)).toBe("good");
    r.at(last);
    r.inboxRaw("2.json", file);
    cycle(r.cfg);
    expect(r.states(id)).toEqual(["rejected"]);
    expect(r.reason(id)).toBe("an id that was already used");
    expect(r.upstream("state/notes/P44.md")!.match(/a word/g)).toHaveLength(1);
    // Once no mark on it could be good, the keeper lets the id go from its own list.
    r.running(new Date(sent.getTime() + STALL_KEEP_MS + 60_000));
    cycle(r.cfg);
    expect(r.kept().stallIds).toEqual({});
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
