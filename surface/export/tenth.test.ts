// The tenth round's exporter tests (surface/README.md, Tests): the follow-ups from pull request 84.
// Git hardening (2), the signer's schema walk, denylist and parsed dates (3), the first upload (4), the
// policy digest in the revision and the re-check after reading (6), and the read-back's exits (8). The
// store's way out (1), the digest's exact keys (9) and the publisher's routes (10) are in
// worker/worker.test.ts; the deploy's own scripts in deploy/deploy.test.ts.
import { describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { snapshotId } from "../shared/snapshot";
import {
  buildSnapshot,
  capitalProblem,
  DENIED_WORDS,
  gateForSigning,
  gitEnv,
  makePolicy,
  nextToNumber,
  recordRevision,
  revisionStill,
  sanitise,
  treeSource,
} from "./lib";
import { EXIT_PREFLIGHT, EXIT_UNKNOWN, EXIT_UNRESOLVED, lastUploadFile, main, parseDigest, type IO } from "./index";
import { gitIn, gitRecordFrom, primeLastUpload } from "./fixtures/temp-record";

const FIX = join(import.meta.dir, "fixtures");
const TERMS = join(FIX, "private-terms.txt");
const CONFIG = join(FIX, "exporter.json");
const configJson = JSON.parse(readFileSync(CONFIG, "utf8"));
const policy = makePolicy(readFileSync(TERMS, "utf8"), configJson);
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
const inputs = { config: CONFIG, terms: TERMS };

describe("follow-up 2: git's view of the record is hardened", () => {
  const fresh = () => gitRecordFrom(join(FIX, "synthetic"));
  test("a clean checkout signs a revision", () => {
    expect(recordRevision(fresh(), inputs).revision).not.toBeNull();
  });
  test("a graft file or a replace ref refuses", () => {
    const a = fresh();
    writeFileSync(join(a, ".git", "info", "grafts"), "");
    expect(recordRevision(a, inputs).why).toMatch(/graft file/);
    const b = fresh();
    writeFileSync(join(b, "state", "PENDING.md"), readFileSync(join(b, "state", "PENDING.md"), "utf8") + "\n");
    gitIn(b, "commit", "-qam", "second");
    gitIn(b, "push", "-q");
    gitIn(b, "replace", "HEAD", "HEAD~1");
    expect(recordRevision(b, inputs).why).toMatch(/replace refs/);
  });
  test("a skip-worktree or assume-unchanged flag on a tracked file refuses, whatever the file holds", () => {
    for (const flag of ["--skip-worktree", "--assume-unchanged"]) {
      const r = fresh();
      gitIn(r, "update-index", flag, "state/PENDING.md");
      writeFileSync(join(r, "state", "PENDING.md"), "edited behind git's back\n");
      expect([flag, recordRevision(r, inputs).why]).toEqual([flag, expect.stringMatching(/skip-worktree or assume-unchanged/)]);
    }
  });
  test("a filter or ident attribute on a file the exporter reads refuses", () => {
    for (const attr of ["filter=example", "ident"]) {
      const r = fresh();
      writeFileSync(join(r, ".git", "info", "attributes"), `state/** ${attr}\n`);
      expect([attr, recordRevision(r, inputs).why]).toEqual([attr, expect.stringMatching(/attribute/)]);
    }
  });
  test("the open list must be tracked: a pathspec that matches nothing is no clean bill", () => {
    const r = fresh();
    gitIn(r, "rm", "-q", "--cached", "state/PENDING.md");
    writeFileSync(join(r, ".git", "info", "exclude"), "state/PENDING.md\n");
    gitIn(r, "commit", "-qm", "untrack it");
    gitIn(r, "push", "-q");
    expect(recordRevision(r, inputs).why).toMatch(/state\/PENDING\.md is not tracked/);
  });
  test("only regular files under state/ are read: a link in the commit refuses the read", () => {
    const r = fresh();
    const blob = execFileSync("git", ["-C", r, "hash-object", "-w", "--stdin"], { input: "PENDING.md", encoding: "utf8" }).trim();
    gitIn(r, "update-index", "--add", "--cacheinfo", `120000,${blob},state/link`);
    gitIn(r, "commit", "-qm", "a link");
    expect(() => treeSource(r, gitIn(r, "rev-parse", "HEAD"))).toThrow(/a link or a submodule/);
  });
  test("the caller's GIT_DIR and the like never reach git; replace objects are off", () => {
    // The record is made first: the tests' own git helper takes the environment as it is.
    const r = fresh();
    const old = process.env.GIT_DIR;
    process.env.GIT_DIR = "/nowhere";
    try {
      const env = gitEnv();
      expect(env.GIT_DIR).toBeUndefined();
      expect(env.GIT_NO_REPLACE_OBJECTS).toBe("1");
      expect(recordRevision(r, inputs).revision).not.toBeNull();
    } finally {
      if (old === undefined) delete process.env.GIT_DIR;
      else process.env.GIT_DIR = old;
    }
  });
  test("a record reached through a link is resolved first", () => {
    if (process.platform === "win32") return;
    const r = fresh();
    const link = join(mkdtempSync(join(tmpdir(), "surface-link-")), "record");
    symlinkSync(r, link);
    expect(recordRevision(link, inputs).revision?.commit).toBe(gitIn(r, "rev-parse", "HEAD"));
  });
});

describe("follow-up 3: the signer checks by schema, with a denylist and parsed dates", () => {
  test("a name-only word or a month is never an allow word, whatever the config lists", () => {
    const loose = makePolicy(readFileSync(TERMS, "utf8"), { ...configJson, allow_words: [...configJson.allow_words, "Bob", "May", "Friday"] });
    for (const w of ["bob", "may", "friday"]) {
      expect(DENIED_WORDS.has(w)).toBe(true);
      expect(loose.allowWords.has(w)).toBe(false);
    }
    expect(sanitise("Bob fixes the gate.", loose).text).toBe("someone fixes the gate.");
    // An ordinary word that is a name too (name-words.txt's [common]) still stands when the config allows it.
    expect(loose.allowWords.has("fix")).toBe(true);
  });
  test("the signer refuses a capitalised name-only word even on an allow list it was handed", () => {
    const forced = { ...policy, allowWords: new Set([...policy.allowWords, "bob"]) };
    expect(capitalProblem("Bob read it.", forced)).toMatch(/denylist/);
  });
  test("a month or weekday stands only beside a parsed date", () => {
    const at = (t: string, w: string) => nextToNumber(t, t.indexOf(w), w.length);
    for (const [t, w] of [["on May 5", "May"], ["May 31", "May"], ["June 2026", "June"], ["the 3rd of May", "May"], ["on 12 May", "May"], ["Friday 2026-11-20", "Friday"], ["2026-11-20, Friday", "Friday"], ["Friday, the 20th", "Friday"]])
      expect([t, at(t, w)]).toEqual([t, true]);
    for (const [t, w] of [["May 45", "May"], ["May 32", "May"], ["May 5000", "May"], ["May 3.5", "May"], ["Friday 2026-02-30", "Friday"], ["May y", "May"], ["v2 May", "May"]])
      expect([t, at(t, w)]).toEqual([t, false]);
    expect(sanitise("Fix it for May 45.", policy).text).toBe("Fix it for someone 45.");
  });
  test("every string in the signed object is in the one normal form: a zero-width space or a full-width letter is refused, naming the path", () => {
    const s = buildSnapshot(join(FIX, "synthetic"), policy, new Date("2026-11-18T12:00:00Z")).snapshot;
    for (const bad of ["A second​ synthetic row.", "A second ｓynthetic row."]) {
      const t = { ...s, threads: s.threads.map((x, i) => (i === 1 ? { ...x, title: bad } : x)) };
      expect(() => gateForSigning(t, "0".repeat(16), policy)).toThrow(/snapshot\.threads\[1\]\.title: a string not in the normal form/);
    }
    // The cut's ellipsis is the one exception, as the pipeline writes it.
    expect(() => gateForSigning(s, "0".repeat(16), policy)).not.toThrow();
  });
});

// A key, the synthetic record as a git checkout with an upstream, and its dry run's approval.
async function setup(prime = true) {
  const keyDir = mkdtempSync(join(tmpdir(), "surface-tenth-key-"));
  await capture(() => main(["--keygen", keyDir]));
  const record = gitRecordFrom(join(FIX, "synthetic"));
  const key = join(keyDir, "surface.key");
  if (prime) primeLastUpload(key, record);
  const base = ["--record", record, "--private-terms", TERMS, "--config", CONFIG, "--key", key];
  const approve = async () => {
    const report = join(mkdtempSync(join(tmpdir(), "surface-tenth-report-")), "report.txt");
    const r = await capture(() => main([...base, "--dry-run", "--report", report]));
    const m = /add: --approved (\S+) --approve ([0-9a-f]{64})/.exec(r.err);
    if (!m) throw new Error("no approval: " + r.err);
    return ["--approved", m[1], "--approve", m[2]];
  };
  const put = (flags: string[], io: Partial<IO> & Pick<IO, "fetch">) =>
    capture(() => main([...base, "--put", URL_, ...flags], { env: putEnv, sleep: async () => {}, ...io }));
  return { keyDir, key, record, base, approve, put };
}

// A Worker stand-in: GET /snapshot/digest answers `digest`; a PUT is stored and answered with its id.
function stand(digest: () => Response) {
  const puts: string[] = [];
  let gets = 0;
  const fetch: IO["fetch"] = async (_u, init) => {
    if (init.method === "GET") return (gets++, digest());
    const body = String(init.body);
    puts.push(body);
    return new Response(JSON.stringify({ stored: "t", id: await snapshotId(JSON.parse(body)) }), { status: 200 });
  };
  return { fetch, puts, gets: () => gets };
}
const empty = () => new Response(JSON.stringify({ error: "no snapshot yet" }), { status: 404 });
const heldDigest = (d: string) => () =>
  new Response(JSON.stringify({ digest: d, seq: 3, commit: "b".repeat(40), key_id: "c".repeat(16) }), { status: 200 });

describe("follow-up 4: a first upload needs --first-upload and an empty store", () => {
  test("no record of a last upload, and no flag: refused, nothing sent", async () => {
    const t = await setup(false);
    const w = stand(empty);
    const r = await t.put(await t.approve(), { fetch: w.fetch });
    expect(r.code).toBe(EXIT_PREFLIGHT);
    expect(r.err).toMatch(/needs --first-upload/);
    expect(w.puts.length + w.gets()).toBe(0);
  });
  test("--first-upload into a store that holds something, or can't be read: refused, nothing put", async () => {
    for (const answer of [heldDigest("d".repeat(64)), () => new Response("", { status: 503 }), () => new Response("", { status: 302, headers: { location: "https://x.cloudflareaccess.com/" } })]) {
      const t = await setup(false);
      const w = stand(answer);
      const r = await t.put([...(await t.approve()), "--first-upload"], { fetch: w.fetch });
      expect(r.code).toBe(EXIT_PREFLIGHT);
      expect(r.err).toMatch(/first upload goes only into an empty store/);
      expect(w.puts.length).toBe(0);
      expect(existsSync(lastUploadFile(t.key))).toBe(false);
    }
  });
  test("--first-upload into an empty store is stored, and the record of it written; the flag again is refused", async () => {
    const t = await setup(false);
    const w = stand(empty);
    const flags = await t.approve();
    const r = await t.put([...flags, "--first-upload"], { fetch: w.fetch });
    expect(r.code).toBe(0);
    expect(w.puts.length).toBe(1);
    expect(JSON.parse(readFileSync(lastUploadFile(t.key), "utf8")).commit).toBe(gitIn(t.record, "rev-parse", "HEAD"));
    const again = await t.put([...flags, "--first-upload"], { fetch: w.fetch });
    expect(again.code).toBe(EXIT_PREFLIGHT);
    expect(again.err).toMatch(/records an earlier upload/);
    const bad = await capture(() => main([...t.base, "--dry-run", "--first-upload"]));
    expect(bad.code).toBe(2);
  });
  test("--first-upload --replaces <digest>: over exactly the one snapshot named (the synthetic one), and nothing else", async () => {
    const synthetic = "d".repeat(64);
    const t = await setup(false);
    const flags = await t.approve();
    const other = stand(heldDigest("e".repeat(64)));
    const refused = await t.put([...flags, "--first-upload", "--replaces", synthetic], { fetch: other.fetch });
    expect(refused.code).toBe(EXIT_PREFLIGHT);
    expect(refused.err).toMatch(/other than the one --replaces names/);
    expect(other.puts.length).toBe(0);
    const w = stand(heldDigest(synthetic));
    expect((await t.put([...flags, "--first-upload", "--replaces", synthetic], { fetch: w.fetch })).code).toBe(0);
    expect(w.puts.length).toBe(1);
    for (const extra of [["--replaces", synthetic], ["--first-upload", "--replaces", "not-a-digest"]]) {
      const r = await t.put([...flags, ...extra], { fetch: w.fetch });
      expect([extra, r.code]).toEqual([extra, 2]);
    }
  });
});

describe("follow-up 6: the policy digest is in the signed revision, and checked again after reading", () => {
  // The config and terms in a repository of their own, so a test can commit a change to them.
  function inputsRepo() {
    const dir = mkdtempSync(join(tmpdir(), "surface-inputs-"));
    cpSync(CONFIG, join(dir, "exporter.json"));
    cpSync(TERMS, join(dir, "private-terms.txt"));
    gitIn(dir, "init", "-q", "-b", "main");
    gitIn(dir, "add", "-A");
    gitIn(dir, "commit", "-qm", "inputs");
    return { dir, config: join(dir, "exporter.json"), terms: join(dir, "private-terms.txt") };
  }
  test("the revision carries a policy digest; another config or terms file is another digest, the same commit and seq", () => {
    const record = gitRecordFrom(join(FIX, "synthetic"));
    const a = recordRevision(record, inputs).revision!;
    expect(a.policy).toMatch(/^[0-9a-f]{64}$/);
    const other = inputsRepo();
    writeFileSync(other.config, JSON.stringify({ ...configJson, areas: ["harness"] }));
    gitIn(other.dir, "commit", "-qam", "another area list");
    const b = recordRevision(record, { config: other.config, terms: other.terms }).revision!;
    expect([b.seq, b.commit]).toEqual([a.seq, a.commit]);
    expect(b.policy).not.toBe(a.policy);
    expect(recordRevision(record, inputs).revision!.policy).toBe(a.policy);
  });
  test("an input committed anew while the export reads: the re-check refuses the upload and the dry run's approval", async () => {
    const other = inputsRepo();
    const keyDir = mkdtempSync(join(tmpdir(), "surface-tenth-key6-"));
    await capture(() => main(["--keygen", keyDir]));
    const record = gitRecordFrom(join(FIX, "synthetic"));
    const key = join(keyDir, "surface.key");
    primeLastUpload(key, record);
    const base = ["--record", record, "--private-terms", other.terms, "--config", other.config, "--key", key];
    const report = join(mkdtempSync(join(tmpdir(), "surface-tenth-r6-")), "r.txt");
    const change = () => {
      writeFileSync(other.terms, readFileSync(other.terms, "utf8") + "another-made-up-term\n");
      gitIn(other.dir, "commit", "-qam", "a term added mid-export");
    };
    const dry = await capture(() => main([...base, "--dry-run", "--report", report], { fetch: async () => new Response(""), env: {}, afterRevision: change }));
    expect(dry.err).toMatch(/changed (after it was read|while it was read)/);
    expect(dry.err).not.toMatch(/add: --approved/);
    expect(revisionStill(record, recordRevision(record, { config: other.config, terms: other.terms })!.revision!, { config: other.config, terms: other.terms })).toBeNull();
  });
});

describe("follow-up 8: the read-back's three ends, each its own exit", () => {
  test("the digest's answer is read against its exact schema", () => {
    const good = { digest: "a".repeat(64), seq: 3, commit: "b".repeat(40), key_id: "c".repeat(16) };
    expect(parseDigest(JSON.stringify(good))).toEqual(good);
    expect(parseDigest(JSON.stringify({ ...good, seq: null, commit: null }))).toEqual({ ...good, seq: null, commit: null });
    for (const bad of [
      { ...good, extra: 1 },
      { digest: good.digest, seq: 3, commit: good.commit },
      { ...good, digest: "A".repeat(64) },
      { ...good, seq: 0 },
      { ...good, seq: null },
      { ...good, commit: "b".repeat(39) },
      { ...good, key_id: "x" },
      [good],
    ])
      expect([bad, parseDigest(JSON.stringify(bad))]).toEqual([bad, null]);
    expect(parseDigest(JSON.stringify({ ...good, pad: "x".repeat(600) }))).toBeNull();
    expect(parseDigest("not json")).toBeNull();
  });
  // Every PUT's answer lost; then the read-back.
  const lostThen = (digest: () => Response) => {
    let puts = 0;
    const fetch: IO["fetch"] = async (_u, init) => {
      if (init.method === "GET") return digest();
      puts++;
      throw new Error("the connection reset after the request was sent");
    };
    return { fetch, puts: () => puts };
  };
  test("the read-back finds another snapshot: unresolved, exit 4, logged as that", async () => {
    const t = await setup();
    const w = lostThen(heldDigest("d".repeat(64)));
    const r = await t.put(await t.approve(), { fetch: w.fetch });
    expect(r.code).toBe(EXIT_UNRESOLVED);
    expect(r.err).toMatch(/unresolved after the read-back \(exit 4\).*the stored snapshot read back is another one/s);
    expect(w.puts()).toBe(3);
  });
  test("the read-back finds nothing stored: unresolved, exit 4", async () => {
    const t = await setup();
    const r = await t.put(await t.approve(), { fetch: lostThen(empty).fetch });
    expect(r.code).toBe(EXIT_UNRESOLVED);
    expect(r.err).toMatch(/nothing is stored/);
  });
  test("the read-back fails, or answers outside the schema: unknown, exit 3, logged as that", async () => {
    for (const answer of [() => new Response("", { status: 500 }), () => new Response(JSON.stringify({ digest: "a".repeat(64) }), { status: 200 })]) {
      const t = await setup();
      const r = await t.put(await t.approve(), { fetch: lostThen(answer).fetch });
      expect(r.code).toBe(EXIT_UNKNOWN);
      expect(r.err).toMatch(/unknown remote outcome \(exit 3\).*the read-back failed/s);
    }
  });
  test("the read-back finds this snapshot: already stored, exit 0, and the record of the upload written", async () => {
    const t = await setup();
    const flags = await t.approve();
    const id = flags[3];
    const r = await t.put(flags, { fetch: lostThen(heldDigest(id)).fetch });
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/already stored/);
    expect(JSON.parse(readFileSync(lastUploadFile(t.key), "utf8")).id).toBe(id);
  });
});

