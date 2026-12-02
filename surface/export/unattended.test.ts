// The unattended mode (Cain 0.21.0; surface/README.md, Unattended uploads): the check leaves a row with a
// word off the lists out and counts it, and the put sends only the bytes the check approved.
import { expect, test } from "bun:test";
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { snapshotId } from "../shared/snapshot";
import { lastUploadFile, main, ROW_PRINTS, type IO } from "./index";
import { policyDigest, rowPrint } from "./lib";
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
async function setup(extraRow = "") {
  const src = mkdtempSync(join(tmpdir(), "surface-un-src-"));
  cpSync(join(FIX, "synthetic"), src, { recursive: true });
  if (extraRow) writeFileSync(join(src, "state", "PENDING.md"), readFileSync(join(src, "state", "PENDING.md"), "utf8") + extraRow + "\n");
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
  return { check, put, report, policy, keyDir };
}

test("the check counts the rows, leaves out a row with an unknown word, and the put sends exactly its bytes", async () => {
  const t = await setup("| S3 | A zorblat row. | Cain | Fix the zorblat. | | Done. | 2026-11-18 |");
  const c = await t.check();
  expect(c.code).toBe(0);
  expect(c.err).toContain("unattended: 3 in, 0 term, 1 word, 0 other, 2 up, 0 by the vocabulary, 2 by the allow list.");
  expect(c.err).not.toContain("zorblat");
  expect(readFileSync(t.report, "utf8")).toContain("zorblat");
  const w = worker();
  const p = await t.put(c, { fetch: w.f });
  expect(p.code).toBe(0);
  expect(w.puts.length).toBe(1);
  expect(JSON.parse(w.puts[0]).threads.length).toBe(2);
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

test("unattended takes no --first-upload, and needs the terms and config", async () => {
  expect((await run(["--record", "x", "--unattended", "--dry-run"])).code).toBe(2);
  expect((await run(["--record", "x", "--private-terms", "a", "--config", "b", "--unattended", "--put", "https://surface.example.com/snapshot", "--first-upload"])).code).toBe(2);
});

// Cain 0.21.0, round 1 (points 1 and 10): the assistant's added terms in a file of their own, parsed only
// as plain terms; a row with a name-like word left out; the rows up only by the vocabulary counted.
test("added terms are their own file: they leave a row out whatever the owner's file ends with, and only plain terms parse", async () => {
  const t = await setup("| S3 | A walrus row. | Cain | Read the turnip notes. | | Done. | 2026-11-18 |");
  // The owner's file ends in a note line with no newline: the added terms are read apart from it.
  writeFileSync(join(t.policy, "private-terms.txt"), readFileSync(join(t.policy, "private-terms.txt"), "utf8") + "# notes below\n# re:");
  writeFileSync(join(t.policy, "added-terms.txt"), "walrus\n");
  gitIn(t.policy, "add", "-A");
  gitIn(t.policy, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "a");
  const added = ["--added-terms", join(t.policy, "added-terms.txt")];
  const c = await t.check(added);
  expect(c.code).toBe(0);
  expect(c.err).toContain("unattended: 3 in, 1 term, 0 word, 0 other, 2 up, 0 by the vocabulary, 2 by the allow list.");
  for (const bad of ["re:wal.*\n", "# a note\n", "[names]\n", "a".repeat(70) + "\n", "x\n".repeat(40_000)]) {
    writeFileSync(join(t.policy, "added-terms.txt"), bad);
    gitIn(t.policy, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qam", "b");
    const r = await t.check(added);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/the added terms file/);
  }
  expect((await t.check(["--added-terms", join(t.policy, "none.txt")])).code).toBe(2);
});

test("unattended: a row with a name-like word is left out, and the rows up only by the vocabulary are counted", async () => {
  const t = await setup("| S3 | A walrus row. | Cain | Read the turnip notes. | | Done. | 2026-11-18 |\n| S4 | The build will run. | Cain | Fix it. | | Done. | 2026-11-18 |");
  const c = await t.check();
  expect(c.code).toBe(0);
  expect(c.err).toContain("unattended: 4 in, 0 term, 1 word, 0 other, 3 up, 1 by the vocabulary, 3 by the allow list.");
  expect(c.err).not.toContain("walrus");
  expect(readFileSync(t.report, "utf8")).toContain("will");
});

// Cain 0.21.0, round 2 (points 5 and 6): a row a name-like word would leave out but for the owner's allow
// list is counted (the synthetic rows hold two such already); an empty added terms file is a policy digest like any other.
test("unattended: a row kept only because its name-like word is on the allow list is counted", async () => {
  const t = await setup("| S4 | The build will run. | Cain | Fix it. | | Done. | 2026-11-18 |");
  const cfg = JSON.parse(readFileSync(join(t.policy, "exporter.json"), "utf8"));
  cfg.allow_words.push("will");
  writeFileSync(join(t.policy, "exporter.json"), JSON.stringify(cfg));
  gitIn(t.policy, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qam", "w");
  const c = await t.check();
  expect(c.code).toBe(0);
  expect(c.err).toMatch(/unattended: 3 in, 0 term, 0 word, 0 other, 3 up, \d+ by the vocabulary, 3 by the allow list\./);
});

test("policyDigest: an empty added terms file is a digest, apart from none and from one with a term", () => {
  const base = { termsText: "Juniper\n", configText: "{}" };
  const none = policyDigest(base, []), empty = policyDigest({ ...base, added: "added-terms.txt", addedText: "" }, []);
  const one = policyDigest({ ...base, added: "added-terms.txt", addedText: "Oak\n" }, []);
  expect(empty).toMatch(/^[0-9a-f]{64}$/);
  expect(new Set([none, empty, one]).size).toBe(3);
  expect(policyDigest({ ...base, added: join(tmpdir(), "no-such-added-terms.txt") }, [])).toBeNull();
});

// Cain 0.22.0 (points 1 and 3): the private report carries a digest of each row up only through the large word
// list or the allow list, never its text; a row seen before keeps its digest, and a new one adds one.
test("unattended: the report names rows up through a word list or the allow list by digest only", async () => {
  const prints = (t: string) => readFileSync(t, "utf8").split("\n").find((l) => l.startsWith(ROW_PRINTS))!.slice(ROW_PRINTS.length).split(" ").filter(Boolean);
  const row = "| S4 | The build will run. | Cain | Fix it. | | Done. | 2026-11-18 |";
  const a = await setup();
  expect((await a.check()).code).toBe(0);
  const before = prints(a.report);
  expect(before).toHaveLength(2);
  expect(before.every((x) => /^[0-9a-f]{16}$/.test(x))).toBe(true);
  expect(before).toContain(rowPrint("| S1 | A synthetic row for projects/surface. | Cain | Nothing; this snapshot is a placeholder. | | A real snapshot replaces it. | 2026-11-18 |"));
  const b = await setup(row);
  const cfg = JSON.parse(readFileSync(join(b.policy, "exporter.json"), "utf8"));
  cfg.allow_words.push("will");
  writeFileSync(join(b.policy, "exporter.json"), JSON.stringify(cfg));
  gitIn(b.policy, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qam", "w");
  expect((await b.check()).code).toBe(0);
  const after = prints(b.report);
  expect(after).toEqual([...before, rowPrint(row)]);
  expect(readFileSync(b.report, "utf8").split("\n").find((l) => l.startsWith(ROW_PRINTS))).not.toMatch(/build|will|S4/);
});
