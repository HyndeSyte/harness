// The unattended mode (Cain 0.21.0; surface/README.md, Unattended uploads): the check counts the rows it
// leaves out (from version 4, by a gate or with no plain line yet), and the put sends only the bytes it approved.
import { expect, test } from "bun:test";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { snapshotId } from "../shared/snapshot";
import { EXIT_DRY_REFUSED, lastUploadFile, main, ROW_OUT, ROW_PRINTS, ROW_SEEN, type IO } from "./index";
import { heldBack, policyDigest, rowPrint } from "./lib";
import { OUT_ID } from "../shared/v4";
import { gitIn, gitRecordFrom } from "./fixtures/temp-record";

const FIX = join(import.meta.dir, "fixtures");
const env = { SURFACE_PUT_HOST: "surface.example.com", SURFACE_ACCESS_CLIENT_ID: "id-x", SURFACE_ACCESS_CLIENT_SECRET: "secret-x", SURFACE_PUBLISHER_TOKEN: "token-x" };
const run = async (args: string[], io?: Partial<IO>) => {
  const err: string[] = [];
  const e = console.error, l = console.log;
  console.error = (m: string) => void err.push(String(m));
  console.log = () => {};
  try {
    return { code: await main(args, { fetch: fetch, env, sleep: async () => {}, ...io }), err: err.join("\n") };
  } finally {
    console.error = e;
    console.log = l;
  }
};
function worker(held = false) {
  const puts: string[] = [];
  const f: IO["fetch"] = async (_u, init) => {
    if (init.method === "GET") return held ? new Response(JSON.stringify({ id: "a".repeat(64) }), { status: 200 }) : new Response("{}", { status: 404 });
    puts.push(String(init.body));
    return new Response(JSON.stringify({ stored: "t", id: await snapshotId(JSON.parse(String(init.body))) }), { status: 200 });
  };
  return { f, puts };
}
// The synthetic record, with extra open rows and extra plain lines (state/surface.md) when given.
async function setup(extraRow = "", extraLines: string[] = []) {
  const src = mkdtempSync(join(tmpdir(), "surface-un-src-"));
  cpSync(join(FIX, "synthetic"), src, { recursive: true });
  if (extraRow) writeFileSync(join(src, "state", "PENDING.md"), readFileSync(join(src, "state", "PENDING.md"), "utf8") + extraRow + "\n");
  if (extraLines.length) writeFileSync(join(src, "state", "surface.md"), readFileSync(join(src, "state", "surface.md"), "utf8") + extraLines.join("\n") + "\n");
  const record = gitRecordFrom(src);
  const policy = mkdtempSync(join(tmpdir(), "surface-un-pol-"));
  for (const f of ["private-terms.txt", "exporter.json"]) cpSync(join(FIX, f), join(policy, f));
  gitIn(policy, "init", "-q");
  gitIn(policy, "add", "-A");
  gitIn(policy, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "p");
  const keyDir = mkdtempSync(join(tmpdir(), "surface-un-key-"));
  await run(["--keygen", keyDir]);
  const base = ["--record", record, "--private-terms", join(policy, "private-terms.txt"), "--config", join(policy, "exporter.json"), "--key", join(keyDir, "surface.key"), "--unattended"];
  const report = join(mkdtempSync(join(tmpdir(), "surface-un-rep-")), "report.txt");
  const check = (more: string[] = []) => run([...base, ...more, "--dry-run", "--report", report]);
  const put = (r: { err: string }, io: Partial<IO>, more: string[] = []) => {
    const m = /--approved (\S+) --approve ([0-9a-f]{64})/.exec(r.err)!;
    return run([...base, "--put", "https://surface.example.com/snapshot", "--approved", m[1], "--approve", m[2], ...more], io);
  };
  return { check, put, report, policy, keyDir, base };
}

// Version 4: the plain lines skip the word lists, so "word", "by the vocabulary" and "by the allow list"
// are 0; a row left out with no line yet (or skipped) is "other"; a row counted by theme is "up".
test("the check counts the rows, a row with no line yet is other, and the put sends exactly its bytes", async () => {
  const t = await setup("| S3 | A zorblat row. | Cain | Fix the zorblat. | | Done. | 2026-11-18 |");
  const c = await t.check();
  expect(c.code).toBe(0);
  expect(c.err).toContain("unattended: 3 in, 0 term, 0 word, 1 other, 2 up, 0 by the vocabulary, 0 by the allow list.");
  expect(c.err).not.toContain("zorblat");
  expect(readFileSync(t.report, "utf8")).not.toContain("zorblat");
  const w = worker();
  const p = await t.put(c, { fetch: w.f });
  expect(p.code).toBe(0);
  expect(w.puts.length).toBe(1);
  expect(JSON.parse(w.puts[0]).items.length).toBe(2);
  expect(JSON.parse(w.puts[0]).unwritten_rows).toBe(1);
  expect(existsSync(lastUploadFile(join(t.keyDir, "surface.key")))).toBe(true);
});

test("a policy change after the check sends nothing; with no last upload here a held store refuses", async () => {
  const t = await setup();
  const c = await t.check();
  writeFileSync(join(t.policy, "private-terms.txt"), "Juniper\nPinecrest\n");
  gitIn(t.policy, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qam", "q");
  const w = worker();
  expect((await t.put(c, { fetch: w.f })).code).toBe(2);
  expect(w.puts.length).toBe(0);
  const c2 = await t.check();
  const h = worker(true);
  expect((await t.put(c2, { fetch: h.f })).code).toBe(2);
  expect(h.puts.length).toBe(0);
});

// Cain 0.27.1, review round 1: exit 5 only when the bytes themselves are refused (here, a row the policy blocks:
// a row warning, which --strict refuses), after its counts line. No key to sign with, no report, a missing or
// unreadable key or config is the machine, not the record: another code, so the feed retries it.
test("unattended: the check's own refusal of the bytes is exit 5, after its counts; nothing else is", async () => {
  expect(EXIT_DRY_REFUSED).toBe(5);
  const bad = await setup("| S3 | A row. | Cain | Do it. | | Done. | not a date |");
  const r = await bad.check();
  expect(r.code).toBe(EXIT_DRY_REFUSED);
  expect(r.err).toMatch(/^unattended: \d+ in, /m);
  expect(r.err).not.toContain("--approve ");
  const t = await setup();
  expect((await t.check()).code).toBe(0);
  // No key to sign with: the check runs and counts, but there is no approval only because the key is missing.
  const k = t.base.indexOf("--key"), noKey = [...t.base.slice(0, k), ...t.base.slice(k + 2)];
  const nk = await run([...noKey, "--dry-run", "--report", t.report]);
  expect(nk.err).toMatch(/^unattended: \d+ in, /m);
  expect([nk.code === EXIT_DRY_REFUSED, nk.code === 0]).toEqual([false, false]);
  // No key with refused bytes is still not the refusal: the key comes first.
  const bk = bad.base.indexOf("--key");
  expect((await run([...bad.base.slice(0, bk), ...bad.base.slice(bk + 2), "--dry-run", "--report", bad.report])).code).not.toBe(EXIT_DRY_REFUSED);
  // No report: no approval file to write beside it, so no approval, and not the refusal.
  expect((await run([...t.base, "--dry-run"])).code).not.toBe(EXIT_DRY_REFUSED);
  // A key file gone or unreadable, a config gone: 2, never the refusal.
  const gone = t.base.map((x) => (x.endsWith("surface.key") ? join(t.keyDir, "missing.key") : x));
  expect((await run([...gone, "--dry-run", "--report", t.report])).code).toBe(2);
  writeFileSync(join(t.keyDir, "junk.key"), "not a key\n");
  const junk = t.base.map((x) => (x.endsWith("surface.key") ? join(t.keyDir, "junk.key") : x));
  expect((await run([...junk, "--dry-run", "--report", t.report])).code).toBe(2);
  const noConf = t.base.map((x) => (x.endsWith("exporter.json") ? join(t.policy, "missing.json") : x));
  expect((await run([...noConf, "--dry-run", "--report", t.report])).code).toBe(2);
  // A usage error is still 2, never the refusal.
  expect((await run(["--record", "x", "--unattended", "--dry-run"])).code).toBe(2);
});

test("unattended takes no --first-upload, and needs the terms and config", async () => {
  expect((await run(["--record", "x", "--unattended", "--dry-run"])).code).toBe(2);
  expect((await run(["--record", "x", "--private-terms", "a", "--config", "b", "--unattended", "--put", "https://surface.example.com/snapshot", "--first-upload"])).code).toBe(2);
});

// Cain 0.21.0, round 1 (points 1 and 10): the assistant's added terms in a file of their own, parsed only
// as plain terms. From version 4 a term leaves a row out when its plain line holds it (the line is the
// text sent; the open row's text never is).
const S3 = "| S3 | A walrus row. | Cain | Read the turnip notes. | | Done. | 2026-11-18 |";
const S3_LINE = "| S3 | else | | The walrus row | Reading the walrus notes. | | Done. | cain | | 2026-11-18T00:00:00Z |";
test("added terms are their own file: they leave a row out whatever the owner's file ends with, and only plain terms parse", async () => {
  const t = await setup(S3, [S3_LINE]);
  // The owner's file ends in a note line with no newline: the added terms are read apart from it.
  writeFileSync(join(t.policy, "private-terms.txt"), readFileSync(join(t.policy, "private-terms.txt"), "utf8") + "# notes below\n# re:");
  writeFileSync(join(t.policy, "added-terms.txt"), "walrus\n");
  gitIn(t.policy, "add", "-A");
  gitIn(t.policy, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "a");
  const added = ["--added-terms", join(t.policy, "added-terms.txt")];
  const c = await t.check(added);
  expect(c.code).toBe(0);
  expect(c.err).toContain("unattended: 3 in, 1 term, 0 word, 0 other, 2 up, 0 by the vocabulary, 0 by the allow list.");
  for (const bad of ["re:wal.*\n", "# a note\n", "[names]\n", "a".repeat(70) + "\n", "x\n".repeat(40_000)]) {
    writeFileSync(join(t.policy, "added-terms.txt"), bad);
    gitIn(t.policy, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qam", "b");
    const r = await t.check(added);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/the added terms file/);
  }
  expect((await t.check(["--added-terms", join(t.policy, "none.txt")])).code).toBe(2);
});

// Version 4: the plain lines skip the word lists. A name-like word or a word on no list is sent as the
// line says, whatever the allow list holds, and no row is counted by a list.
test("unattended: the plain lines skip the word lists: a name-like or unknown word is sent, the allow list changes nothing", async () => {
  const S4 = "| S4 | The build will run. | Cain | Fix it. | | Done. | 2026-11-18 |";
  const S4_LINE = "| S4 | dock | | The build | The build will run. | | Done. | cain | 2026-11-18 | 2026-11-18T00:00:00Z |";
  const t = await setup(`${S3}\n${S4}`, [S3_LINE, S4_LINE]);
  const c = await t.check();
  expect(c.code).toBe(0);
  expect(c.err).toContain("unattended: 4 in, 0 term, 0 word, 0 other, 4 up, 0 by the vocabulary, 0 by the allow list.");
  expect(c.err).not.toContain("walrus");
  const cfg = JSON.parse(readFileSync(join(t.policy, "exporter.json"), "utf8"));
  cfg.allow_words.push("will");
  writeFileSync(join(t.policy, "exporter.json"), JSON.stringify(cfg));
  gitIn(t.policy, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qam", "w");
  const d = await t.check();
  expect(d.code).toBe(0);
  expect(d.err).toContain("unattended: 4 in, 0 term, 0 word, 0 other, 4 up, 0 by the vocabulary, 0 by the allow list.");
});

test("policyDigest: an empty added terms file is a digest, apart from none and from one with a term", () => {
  const base = { termsText: "Juniper\n", configText: "{}" };
  const none = policyDigest(base, []), empty = policyDigest({ ...base, added: "added-terms.txt", addedText: "" }, []);
  const one = policyDigest({ ...base, added: "added-terms.txt", addedText: "Oak\n" }, []);
  expect(empty).toMatch(/^[0-9a-f]{64}$/);
  expect(new Set([none, empty, one]).size).toBe(3);
  expect(policyDigest({ ...base, added: join(tmpdir(), "no-such-added-terms.txt") }, [])).toBeNull();
});

// Cain 0.24.0 (points 1 and 3): the private report carries a digest of each row up only through the large word
// list or the allow list, never its text. From version 4 no row is up through a list, so the line is empty;
// version 3's digests stay tested on rowPrint itself.
test("unattended: the report's row digests line is there and empty: no row is up through a word list", async () => {
  const prints = (t: string) => readFileSync(t, "utf8").split(/\r?\n/).find((l) => l.startsWith(ROW_PRINTS))!.slice(ROW_PRINTS.length).split(" ").filter(Boolean);
  const a = await setup();
  expect((await a.check()).code).toBe(0);
  expect(prints(a.report)).toEqual([]);
  const row = "| S1 | A synthetic row for projects/surface. | Cain | Nothing; this snapshot is a placeholder. | | A real snapshot replaces it. | 2026-11-18 |";
  expect(rowPrint(row)).toMatch(/^[0-9a-f]{16}$/);
  expect(rowPrint(row)).not.toBe(rowPrint(row.replace("S1", "S9")));
});

// Cain 0.27.4: the report lists the open rows not up, by id, for the feed's approval carry; and the feed's
// replay (--keep-row-state) reads the row sightings but never writes them.
test("unattended: the report lists the rows not up by id; --keep-row-state writes no row sightings", async () => {
  const t = await setup("| S3 | A zorblat row. | Cain | Fix the zorblat. | | Done. | 2026-11-18 |");
  const seen = join(t.keyDir, ROW_SEEN);
  rmSync(seen, { force: true });
  expect((await t.check(["--keep-row-state"])).code).toBe(0);
  expect(existsSync(seen)).toBe(false);
  const out = readFileSync(t.report, "utf8").split(/\r?\n/).filter((l) => l.startsWith(ROW_OUT));
  expect(out).toEqual([`${ROW_OUT}S3`]);
  expect((await t.check()).code).toBe(0);
  expect(existsSync(seen)).toBe(true);
  const before = readFileSync(seen, "utf8");
  expect((await t.check(["--keep-row-state"])).code).toBe(0);
  expect(readFileSync(seen, "utf8")).toBe(before);
});

// Cain 0.27.4: the replay pins its time (--made-at only with --keep-row-state), and the rows held back come from
// the final result: a row whose item a later gate drops counts as held back, a theme row never does.
test("unattended: the replay's --made-at pins made_at; --made-at and --keep-row-state go nowhere else", async () => {
  const t = await setup();
  const at = "2026-12-01T10:00:00.000Z";
  const r = await t.check(["--keep-row-state", "--made-at", at]);
  expect(r.code).toBe(0);
  expect(JSON.parse(readFileSync(`${t.report}.signed.json`, "utf8")).made_at).toBe(at);
  expect((await t.check(["--made-at", at])).code).toBe(2);
  expect((await run([...t.base, "--keep-row-state", "--put", "https://surface.example.com/snapshot"])).code).toBe(2);
});

test("unattended: heldBack takes the rows held back from the final result, by the one shared id pattern", () => {
  const b = { rowIds: ["S1", "S2", "S3", "line:9"], themedIds: ["S3"] };
  expect(heldBack(b, { items: [{ id: "S1" }, { id: "S2" }] })).toEqual(["line:9"]);
  // S2's item dropped after the build (a later word gate): held back.
  expect(heldBack(b, { items: [{ id: "S1" }] })).toEqual(["S2", "line:9"]);
  expect(["S2", "line:9"].every((x) => OUT_ID.test(x))).toBe(true);
  expect(["s2", "S2 ", "line:", "LINE:9"].some((x) => OUT_ID.test(x))).toBe(false);
});
