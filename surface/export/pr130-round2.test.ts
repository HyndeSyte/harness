// Round 2 of pull request 130 (Cain 0.21.0): the exporter's part of the fixes.
//   item 1: unattended, a row holding an unknown word or a private term is left out, not the whole upload
//           refused; one line gives the counts by reason, never a word or a row
//   item 2: --check runs the whole unattended run on the real record and stops before the network
//   item 4: the snapshot's made_at is the upload's own clock, which the site shows as "As of"
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { snapshotId } from "../shared/snapshot";
import { stateLine } from "../app/src/time";
import { lastUploadFile, leftOutLine, main, refusalLine, UNATTENDED_CHECKED, UNATTENDED_STORED, type IO } from "./index";
import { gitIn, gitRecordFrom } from "./fixtures/temp-record";

const FIX = join(import.meta.dir, "fixtures");
const TERMS = join(FIX, "private-terms.txt");
const CONFIG = join(FIX, "exporter.json");
const URL_ = "https://surface.example.com/snapshot";
const NOW = Date.parse("2026-12-01T15:00:00.000Z");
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
function recordWith(rows: string[]): string {
  const r = gitRecordFrom(join(FIX, "synthetic"));
  const p = join(r, "state", "PENDING.md");
  writeFileSync(p, readFileSync(p, "utf8").trimEnd() + "\n" + rows.join("\n") + "\n");
  gitIn(r, "commit", "-qam", "rows");
  gitIn(r, "push", "-q");
  return r;
}
async function setup(record: string) {
  const keyDir = mkdtempSync(join(tmpdir(), "surface-round2-key-"));
  await capture(() => main(["--keygen", keyDir]));
  const key = join(keyDir, "surface.key");
  const calls: string[] = [];
  const puts: string[] = [];
  const fetch: IO["fetch"] = async (_u, init) => {
    calls.push(String(init.method));
    if (init.method === "GET") return new Response("{}", { status: 404 });
    puts.push(String(init.body));
    return new Response(JSON.stringify({ stored: "t", id: await snapshotId(JSON.parse(String(init.body))) }), { status: 200 });
  };
  const put = (flags: string[]) =>
    capture(() =>
      main(["--record", record, "--private-terms", TERMS, "--config", CONFIG, "--key", key, "--put", URL_, "--unattended", ...flags], {
        env: putEnv, sleep: async () => {}, now: () => NOW, fetch,
      }),
    );
  return { keyDir, key, put, calls, puts };
}

const UNKNOWN = "| S3 | A row to zorblatquix soon. | Cain | Read it. | | Done. | 2026-11-18 |";
const TERM = "| S4 | Plan the Juniper visit. | Cain | Read it. | | Done. | 2026-11-18 |";

describe("item 1: unknown words and private terms drop rows, never the upload", () => {
  test("one row with an unknown word and one with a term: both left out, counted by reason, the rest uploaded", async () => {
    const t = await setup(recordWith([UNKNOWN, TERM]));
    const r = await t.put([]);
    expect(r.code).toBe(0);
    expect(r.err).toContain(leftOutLine({ term: 1, unknown: 1 }));
    expect(r.err).toContain(UNATTENDED_STORED);
    expect(t.puts.length).toBe(1);
    const sent = JSON.parse(t.puts[0]);
    expect(sent.excluded_rows).toBe(2);
    expect(JSON.stringify(sent.threads)).not.toMatch(/zorblatquix|juniper/i);
    expect(sent.threads.length).toBeGreaterThan(0);
    // Neither the word nor the row's text in anything printed.
    expect(r.err + r.out).not.toMatch(/zorblatquix|Juniper|A row to/);
  });

  test("the counts line names counts only", () => {
    expect(leftOutLine({ term: 2, unknown: 3 })).toBe("unattended: left out 2 row(s) for a term, 3 for an unknown word.");
  });

  test("the attended path is unchanged: --strict still refuses a row with an unknown word whole", async () => {
    const t = await setup(recordWith([UNKNOWN]));
    const out = join(t.keyDir, "s.json");
    const r = await capture(() => main(["--record", gitRecordFrom(join(FIX, "synthetic")), "--private-terms", TERMS, "--config", CONFIG, "--strict", "--out", out, "--key", t.key]));
    expect(r.code).toBe(0);
    const r2 = await capture(() =>
      main(["--record", recordWith([UNKNOWN]), "--private-terms", TERMS, "--config", CONFIG, "--strict", "--out", out + "2", "--key", t.key]),
    );
    expect(r2.code).toBe(1);
    expect(existsSync(out + "2")).toBe(false);
  });
});

describe("item 2: --check runs the whole gate on the real record and sends nothing", () => {
  test("a record that would upload: checked, no request of any kind, no marker written", async () => {
    const t = await setup(recordWith([UNKNOWN, TERM]));
    const r = await t.put(["--check"]);
    expect(r.code).toBe(0);
    expect(r.err).toContain(UNATTENDED_CHECKED);
    expect(r.err).toContain(leftOutLine({ term: 1, unknown: 1 }));
    expect(r.err).not.toContain(UNATTENDED_STORED);
    expect(t.calls).toEqual([]);
    expect(existsSync(lastUploadFile(t.key))).toBe(false);
  });

  test("a record the gate refuses: refused by class, nothing sent", async () => {
    const r0 = gitRecordFrom(join(FIX, "synthetic"));
    writeFileSync(join(r0, "state", "PENDING.md"), readFileSync(join(r0, "state", "PENDING.md"), "utf8") + "\n");
    const t = await setup(r0);
    const r = await t.put(["--check"]);
    expect(r.code).not.toBe(0);
    expect(r.err).toContain(refusalLine("revision"));
    expect(t.calls).toEqual([]);
  });

  test("--check goes only with --unattended, and not with --after-unknown", async () => {
    const t = await setup(recordWith([]));
    expect((await t.put(["--check", "--after-unknown"])).code).toBe(2);
    const r = await capture(() => main(["--record", "/x", "--private-terms", TERMS, "--dry-run", "--check"]));
    expect(r.code).toBe(2);
    expect(t.calls).toEqual([]);
  });
});

describe("item 4: the site shows the time of the last successful upload", () => {
  test("an unattended snapshot's made_at is the upload's clock, and the site's line reads it as As of", async () => {
    const t = await setup(recordWith([]));
    const r = await t.put([]);
    expect(r.code).toBe(0);
    const madeAt = JSON.parse(t.puts[0]).made_at;
    expect(madeAt).toBe(new Date(NOW).toISOString());
    expect(stateLine(madeAt, new Date(NOW + 60_000))).toMatch(/^As of /);
  });
});
