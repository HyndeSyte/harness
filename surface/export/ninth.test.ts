// The ninth round's exporter tests (surface/README.md, Tests): the signer's capitalised-word and
// number checks, every input that shapes the output committed, the approved bytes end to end, the
// inputs read from the commit's tree, the fetch before the revision and the last upload's ancestry.
// (The store's one-snapshot-per-revision rule, the read-back after an unresolved try and the Access
// assertion cases are in worker/worker.test.ts.)
import { describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { signedBytes } from "../shared/canonical";
import { snapshotId } from "../shared/snapshot";
import {
  buildSnapshot,
  buildSnapshotV3,
  capitalProblem,
  gateForSigning,
  inputsProblem,
  isExcluded,
  makePolicy,
  recordRevision,
  treeSource,
  uncommitted,
} from "./lib";
import { APPROVAL_MAX_AGE_MS, lastUploadFile, main, type IO } from "./index";
import { gitIn, gitRecordFrom, primeLastUpload } from "./fixtures/temp-record";

const FIX = join(import.meta.dir, "fixtures");
const TERMS = join(FIX, "private-terms.txt");
const CONFIG = join(FIX, "exporter.json");
const policy = makePolicy(readFileSync(TERMS, "utf8"), JSON.parse(readFileSync(CONFIG, "utf8")));
const URL_ = "https://surface.example.com/snapshot";
const putEnv = {
  SURFACE_PUT_HOST: "surface.example.com",
  SURFACE_ACCESS_CLIENT_ID: "id-example",
  SURFACE_ACCESS_CLIENT_SECRET: "secret-example",
  SURFACE_PUBLISHER_TOKEN: "publisher-example",
};

const capture = async (f: () => Promise<number>) => {
  const err: string[] = [], out: string[] = [];
  const e = console.error, l = console.log;
  console.error = (m: string) => void err.push(String(m));
  console.log = (m: string) => void out.push(String(m));
  try {
    return { code: await f(), err: err.join("\n"), out: out.join("\n") };
  } finally {
    console.error = e;
    console.log = l;
  }
};

// A Worker stand-in: records every request, answers a PUT with the identity of what it was sent.
function fakeWorker() {
  const puts: string[] = [];
  let gets = 0;
  const fetch: IO["fetch"] = async (_url, init) => {
    if (init.method === "GET") return (gets++, new Response("{}", { status: 404 }));
    const body = String(init.body);
    puts.push(body);
    return new Response(JSON.stringify({ stored: "t", id: await snapshotId(JSON.parse(body)) }), { status: 200 });
  };
  return { fetch, puts, gets: () => gets };
}

// A key, a record checkout with an upstream (the synthetic record), and the dry run's approval.
async function setup() {
  const keyDir = mkdtempSync(join(tmpdir(), "surface-ninth-key-"));
  await capture(() => main(["--keygen", keyDir]));
  const record = gitRecordFrom(join(FIX, "synthetic"));
  // This machine's record of an earlier upload (tenth round: without one, a --put needs --first-upload).
  primeLastUpload(join(keyDir, "surface.key"), record);
  const base = ["--record", record, "--private-terms", TERMS, "--config", CONFIG, "--key", join(keyDir, "surface.key")];
  const approve = async (io?: IO) => {
    const report = join(mkdtempSync(join(tmpdir(), "surface-ninth-report-")), "report.txt");
    const r = await capture(() => main([...base, "--dry-run", "--report", report], io));
    const m = /add: --approved (\S+) --approve ([0-9a-f]{64})/.exec(r.err);
    if (!m) throw new Error("no approval: " + r.err);
    return { file: m[1], digest: m[2], flags: ["--approved", m[1], "--approve", m[2]], stdout: r.out };
  };
  const put = (flags: string[], io: Partial<IO> & Pick<IO, "fetch">) =>
    capture(() => main([...base, "--put", URL_, ...flags], { env: putEnv, sleep: async () => {}, ...io }));
  return { keyDir, record, base, approve, put };
}

// A clone of the record's upstream, one commit ahead of it once pushed.
function pushFromAnotherCheckout(record: string, edit: (text: string) => string) {
  const upstream = execFileSync("git", ["-C", record, "remote", "get-url", "origin"], { encoding: "utf8" }).trim();
  const other = mkdtempSync(join(tmpdir(), "surface-ninth-other-"));
  execFileSync("git", ["clone", "-q", upstream, other]);
  const p = join(other, "state", "PENDING.md");
  writeFileSync(p, edit(readFileSync(p, "utf8")));
  gitIn(other, "commit", "-qam", "another machine's change");
  gitIn(other, "push", "-q");
  return other;
}

// A plain gated snapshot of the synthetic record whose one thread's field is replaced (the caller's
// object is never trusted: the signer checks it on its own).
function withField(field: "title" | "step" | "outcome" | "waits_for", value: string) {
  const s = buildSnapshotV3(join(FIX, "synthetic"), policy, new Date("2026-11-18T12:00:00Z")).snapshot;
  return { ...s, threads: s.threads.map((t, i) => (i === 1 ? { ...t, [field]: value } : t)) };
}

describe("ninth round, item 1: a capitalised word passes the signer only from a list", () => {
  test("capitalProblem: refused unless its lower-case form is an allowed word, a date's month or day, or a name replacement", () => {
    for (const bad of ["Zorblat moved the bins.", "Will read it.", "ask May about it", "J.R. read it.", "Ask May 5 times", "KESTREL"])
      expect([bad, capitalProblem(bad, policy)]).toEqual([bad, expect.any(String)]);
    for (const good of ["Fix the gate.", "Read it on May 5.", "OK, you read it.", "Someone read it.", "I read it."])
      expect([good, capitalProblem(good, policy)]).toEqual([good, null]);
  });
  test("the signer refuses a capitalised unknown word in every free-text field, naming the path only", () => {
    for (const field of ["title", "step", "outcome", "waits_for"] as const) {
      const s = withField(field, "Zorblat read it.");
      expect(() => gateForSigning(s, "0".repeat(16), policy)).toThrow(new RegExp(`snapshot\\.threads\\[1\\]\\.${field}`));
      try {
        gateForSigning(s, "0".repeat(16), policy);
      } catch (e) {
        expect(String(e)).not.toContain("Zorblat");
      }
    }
  });
  test("bare digit runs: 8-digit numbers, phone numbers and card numbers without cues leave the row out", () => {
    for (const t of [
      "Read 12345678 in the app.",
      "ring 555 123 4567",
      "ring 5551234567",
      "ring +44 7700 900123",
      "use 4111 1111 1111 1111",
      "use 4111-1111-1111-1111",
      "use 4111111111111111",
      "the 98765432 one",
    ])
      expect([t, isExcluded(policy, t)]).toEqual([t, true]);
    // Dates and a year stay.
    for (const t of ["Read it on 2026-11-20.", "Read it on 11/20/2026.", "Read it in 2026."]) expect([t, isExcluded(policy, t)]).toEqual([t, false]);
  });
  test("and the signer refuses one that reaches it anyway (sanitise leaves an 8-digit run as it is)", () => {
    for (const field of ["title", "step", "outcome", "waits_for"] as const) {
      const s = withField(field, "Read 12345678 in the app.");
      expect(() => gateForSigning(s, "0".repeat(16), policy)).toThrow(/a number, an amount, an account shape/);
    }
    // Money and an account cue too.
    expect(() => gateForSigning(withField("step", "Read the $40 in the app."), "0".repeat(16), policy)).toThrow(/a number, an amount/);
  });
});

describe("ninth round, item 2: every input that shapes the signed output is committed", () => {
  test("a policy given in the environment means no revision", () => {
    for (const k of ["SURFACE_OWNER_NAMES", "SURFACE_NAMES", "SURFACE_EXCLUDE_STEMS"])
      expect(inputsProblem({ env: { [k]: "Someone" } })).toMatch(new RegExp(`${k} in the environment`));
    expect(inputsProblem({ env: { SURFACE_NAMES: " " } })).toBeNull();
  });
  test("a config or terms file outside any work tree, or with changes not committed, means no revision", () => {
    const loose = join(mkdtempSync(join(tmpdir(), "surface-ninth-loose-")), "exporter.json");
    cpSync(CONFIG, loose);
    expect(inputsProblem({ config: loose })).toMatch(/the config file is not in a git work tree/);
    expect(inputsProblem({ terms: loose })).toMatch(/the private terms file is not in a git work tree/);
    const repo = mkdtempSync(join(tmpdir(), "surface-ninth-policy-"));
    gitIn(repo, "init", "-q");
    cpSync(CONFIG, join(repo, "exporter.json"));
    cpSync(TERMS, join(repo, "terms.txt"));
    // Tenth round: an untracked file is named as that, before its status is read.
    expect(inputsProblem({ config: join(repo, "exporter.json") })).toMatch(/the config file (has changes not committed|is not tracked by git)/);
    gitIn(repo, "add", "-A");
    gitIn(repo, "commit", "-qm", "policy");
    expect(inputsProblem({ config: join(repo, "exporter.json"), terms: join(repo, "terms.txt") })).toBeNull();
    writeFileSync(join(repo, "terms.txt"), readFileSync(TERMS, "utf8") + "another-term\n");
    expect(inputsProblem({ config: join(repo, "exporter.json"), terms: join(repo, "terms.txt") })).toMatch(/the private terms file has changes not committed/);
  });
  test("the exporter's own code (and its word lists) with changes not committed means no revision", () => {
    const code = mkdtempSync(join(tmpdir(), "surface-ninth-code-"));
    gitIn(code, "init", "-q");
    cpSync(join(import.meta.dir, "common-words.txt"), join(code, "common-words.txt"));
    gitIn(code, "add", "-A");
    gitIn(code, "commit", "-qm", "code");
    expect(inputsProblem({}, [code])).toBeNull();
    writeFileSync(join(code, "common-words.txt"), "zorblat\n", { flag: "a" });
    expect(inputsProblem({}, [code])).toMatch(/the exporter's code .* has changes not committed/);
    expect(uncommitted(join(tmpdir(), "surface-no-such-folder"), "x")).toMatch(/can't be read/);
  });
  test("recordRevision gives none when an input isn't committed, naming it", () => {
    const record = gitRecordFrom(join(FIX, "synthetic"));
    expect(recordRevision(record, { config: CONFIG, terms: TERMS }).revision).not.toBeNull();
    const loose = join(mkdtempSync(join(tmpdir(), "surface-ninth-loose-")), "exporter.json");
    cpSync(CONFIG, loose);
    const r = recordRevision(record, { config: loose, terms: TERMS });
    expect(r.revision).toBeNull();
    expect(r.why).toMatch(/the config file/);
  });
});

describe("ninth round, item 3: the approved bytes", () => {
  test("end to end: the dry run's file is byte for byte the signed bytes of the request body sent; made_at is the file's", async () => {
    const t = await setup();
    const a = await t.approve();
    const file = readFileSync(a.file);
    expect(createHash("sha256").update(file).digest("hex")).toBe(a.digest);
    const w = fakeWorker();
    // The clock moved on by hours: made_at still comes from the file.
    const madeAt = JSON.parse(file.toString("utf8")).made_at as string;
    const r = await t.put(a.flags, { fetch: w.fetch, now: () => Date.parse(madeAt) + 5 * 3600_000 });
    expect(r.code).toBe(0);
    expect(w.puts.length).toBe(1);
    const sent = JSON.parse(w.puts[0]);
    expect(sent.made_at).toBe(madeAt);
    expect(Buffer.from(signedBytes(sent)).equals(file)).toBe(true);
    expect(await snapshotId(sent)).toBe(a.digest);
    // The dry run printed exactly that object (the snapshot it would sign, key id included).
    expect(JSON.parse(a.stdout)).toEqual(JSON.parse(file.toString("utf8")));
  });
  test("a mismatch sends nothing: the record moved on, or the file was changed", async () => {
    const t = await setup();
    const a = await t.approve();
    // The record changed since the dry run (a new commit, pulled into this checkout).
    pushFromAnotherCheckout(t.record, (x) => x.replace("Read it in the app.", "Read it in the app soon."));
    gitIn(t.record, "pull", "-q");
    const w = fakeWorker();
    const r = await t.put(a.flags, { fetch: w.fetch });
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/not the ones approved/);
    expect(w.puts.length + w.gets()).toBe(0);
    // The file changed after approval: its digest no longer matches.
    const b = await t.approve();
    // (version 4: the text is the plain line's, state/surface.md, which the open row's edit left alone)
    const was = readFileSync(b.file, "utf8");
    expect(was).toContain("Read it in the app.");
    writeFileSync(b.file, was.replace("Read it in the app.", "Read it in the app now."));
    const r2 = await t.put(b.flags, { fetch: w.fetch });
    expect(r2.code).toBe(2);
    expect(r2.err).toMatch(/SHA-256 is not the --approve digest/);
    expect(w.puts.length + w.gets()).toBe(0);
  });
  test("an approval expires 24 hours after its made_at", async () => {
    const t = await setup();
    const a = await t.approve();
    const madeAt = Date.parse(JSON.parse(readFileSync(a.file, "utf8")).made_at);
    const w = fakeWorker();
    const late = await t.put(a.flags, { fetch: w.fetch, now: () => madeAt + APPROVAL_MAX_AGE_MS + 1000 });
    expect(late.code).toBe(2);
    expect(late.err).toMatch(/the approval has expired/);
    expect(w.puts.length).toBe(0);
    const ahead = await t.put(a.flags, { fetch: w.fetch, now: () => madeAt - 10 * 60_000 });
    expect(ahead.code).toBe(2);
    expect(ahead.err).toMatch(/ahead of this machine's clock/);
    const inTime = await t.put(a.flags, { fetch: w.fetch, now: () => madeAt + APPROVAL_MAX_AGE_MS - 60_000 });
    expect(inTime.code).toBe(0);
    expect(w.puts.length).toBe(1);
  });
  test("no approval without --report, and none without a record revision", async () => {
    const t = await setup();
    const r = await capture(() => main([...t.base, "--dry-run"]));
    expect(r.err).toMatch(/no approval digest without --report/);
    const plain = await capture(() =>
      main(["--record", join(FIX, "synthetic"), ...t.base.slice(2), "--dry-run", "--report", join(mkdtempSync(join(tmpdir(), "surface-ninth-r-")), "r.txt")]),
    );
    expect(plain.err).toMatch(/no approval digest: there is no record revision/);
  });
});

describe("ninth round, item 4: the export inputs come from the commit's tree", () => {
  test("a checkout edited (and even committed to and pushed) during the export changes nothing signed", async () => {
    const t = await setup();
    const before = recordRevision(t.record, { config: CONFIG, terms: TERMS }).revision!;
    const out = join(mkdtempSync(join(tmpdir(), "surface-ninth-out-")), "snap.json");
    const p = join(t.record, "state", "PENDING.md");
    const io: IO = {
      fetch: async () => new Response("{}"),
      env: {},
      afterRevision: () => {
        writeFileSync(p, readFileSync(p, "utf8").replace("A second synthetic row.", "An edited row."));
        const lines = join(t.record, "state", "surface.md");
        writeFileSync(lines, readFileSync(lines, "utf8").replace("A second placeholder", "An edited line"));
        writeFileSync(join(t.record, "state", "holds.json"), JSON.stringify({ S1: { taken: "2026-11-30T00:00:00Z" } }));
        gitIn(t.record, "add", "-A");
        gitIn(t.record, "commit", "-qm", "an edit during the export");
        gitIn(t.record, "push", "-q");
      },
    };
    const r = await capture(() => main([...t.base, "--out", out], io));
    expect(r.code).toBe(0);
    const s = JSON.parse(readFileSync(out, "utf8"));
    expect(s.revision).toEqual(before);
    // The bytes are the resolved commit's: neither the edit nor the hold is in them.
    expect(s.items.map((x: { title: string }) => x.title)).toContain("A second placeholder");
    expect(JSON.stringify(s)).not.toContain("edited");
    expect(s.items.find((x: { id: string }) => x.id === "S1").last_moved).toBe("2026-11-18T00:00:00.000Z");
    // And they are exactly what that commit's tree gives.
    const fromTree = buildSnapshot(t.record, policy, new Date(s.made_at), before, treeSource(t.record, before.commit)).snapshot;
    expect(fromTree.items).toEqual(s.items);
  });
  test("treeSource reads the open list, the holds and the notes from the commit, not the checkout", () => {
    const record = gitRecordFrom(join(FIX, "record"));
    const head = gitIn(record, "rev-parse", "HEAD");
    const src = treeSource(record, head);
    writeFileSync(join(record, "state", "PENDING.md"), "changed\n");
    writeFileSync(join(record, "state", "holds.json"), "{");
    expect(src.read("state/PENDING.md")).toBe(execFileSync("git", ["-C", record, "show", `${head}:state/PENDING.md`], { encoding: "utf8" }));
    expect(JSON.parse(src.read("state/holds.json")!)).toEqual(JSON.parse(execFileSync("git", ["-C", record, "show", `${head}:state/holds.json`], { encoding: "utf8" })));
    expect(src.read("state/notes/P41.md")).toBeString();
    expect(src.read("state/notes/P999.md")).toBeUndefined();
    expect(() => treeSource(record, "not-a-commit")).toThrow();
  });
});

describe("ninth round, item 5: a stale upstream, and the last upload's ancestry", () => {
  test("the upstream is fetched before the revision is read: a checkout behind it is refused, nothing sent", async () => {
    const t = await setup();
    const a = await t.approve();
    // Another machine pushed; this checkout hasn't pulled. Without the fetch it would still look at
    // its upstream's tip.
    pushFromAnotherCheckout(t.record, (x) => x.replace("Read it in the app.", "Read it later."));
    const w = fakeWorker();
    const r = await t.put(a.flags, { fetch: w.fetch });
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/no record revision can be signed \(the record is not at its upstream branch's tip\)/);
    expect(w.puts.length).toBe(0);
  });
  test("an upstream that can't be fetched fails --put closed; a dry run says so and prints no approval", async () => {
    const t = await setup();
    const a = await t.approve();
    gitIn(t.record, "remote", "set-url", "origin", join(tmpdir(), "surface-no-such-upstream.git"));
    const w = fakeWorker();
    const r = await t.put(a.flags, { fetch: w.fetch });
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/upstream could not be fetched/);
    expect(w.puts.length).toBe(0);
    const d = await capture(() => main([...t.base, "--dry-run", "--report", join(mkdtempSync(join(tmpdir(), "surface-ninth-r-")), "r.txt")]));
    expect(d.err).toMatch(/upstream could not be fetched/);
    expect(d.err).not.toMatch(/add: --approved/);
  });
  test("the last stored upload's commit is kept beside the key; the next must descend from it", async () => {
    const t = await setup();
    const a = await t.approve();
    const w = fakeWorker();
    expect((await t.put(a.flags, { fetch: w.fetch })).code).toBe(0);
    const last = JSON.parse(readFileSync(lastUploadFile(join(t.keyDir, "surface.key")), "utf8"));
    expect(last.commit).toBe(gitIn(t.record, "rev-parse", "HEAD"));
    expect(last.id).toBe(a.digest);
    // A descendant: fine.
    pushFromAnotherCheckout(t.record, (x) => x.replace("Read it in the app.", "Read it next."));
    gitIn(t.record, "pull", "-q");
    const b = await t.approve();
    expect((await t.put(b.flags, { fetch: w.fetch })).code).toBe(0);
    // A history rewritten under it (an orphan commit force-pushed upstream, pulled here): refused.
    gitIn(t.record, "checkout", "-q", "--orphan", "rewritten");
    gitIn(t.record, "commit", "-qm", "rewritten history");
    gitIn(t.record, "branch", "-q", "-D", "main");
    gitIn(t.record, "branch", "-q", "-m", "main");
    gitIn(t.record, "push", "-q", "--force", "-u", "origin", "main");
    const c = await t.approve();
    const r = await t.put(c.flags, { fetch: w.fetch });
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/is not an ancestor of this one/);
    expect(w.puts.length).toBe(2);
    // An unreadable record of the last upload refuses too (fixed or removed by hand).
    writeFileSync(lastUploadFile(join(t.keyDir, "surface.key")), "{");
    const r2 = await t.put(c.flags, { fetch: w.fetch });
    expect(r2.code).toBe(2);
    expect(r2.err).toMatch(/can't be read/);
    expect(existsSync(lastUploadFile(join(t.keyDir, "surface.key")))).toBe(true);
  });
});
