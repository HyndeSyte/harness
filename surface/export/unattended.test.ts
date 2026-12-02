// The unattended mode (Cain 0.22.0; surface/README.md, Unattended uploads): the check leaves a row with a
// word off the lists out and counts it, and the put sends only the bytes the check approved.
import { expect, test } from "bun:test";
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { snapshotId } from "../shared/snapshot";
import { lastUploadFile, main, type IO } from "./index";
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
  const check = () => run([...base, "--dry-run", "--report", report]);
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
  expect(c.err).toContain("unattended: 3 in, 0 term, 1 word, 0 other, 2 up.");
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
