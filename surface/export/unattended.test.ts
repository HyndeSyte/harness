// The unattended upload (Cain 0.21.0, Dane's decision of Dec 1): --put --unattended needs no approval,
// always runs --strict with the private terms and the config, goes into an empty store with no
// --first-upload when this machine has no record of a last upload, and ends every refusal with one
// line naming its class, never the word.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { snapshotId, verifyVerdict, keyList } from "../shared/snapshot";
import { EXIT_PREFLIGHT, gateClass, lastUploadFile, leftOutLine, main, refusalLine, strictClass, UNATTENDED_STORED, type IO } from "./index";
import { gitIn, gitRecordFrom, primeLastUpload } from "./fixtures/temp-record";

const FIX = join(import.meta.dir, "fixtures");
const TERMS = join(FIX, "private-terms.txt");
const CONFIG = join(FIX, "exporter.json");
const URL_ = "https://surface.example.com/snapshot";
const putEnv = {
  SURFACE_PUT_HOST: "surface.example.com",
  SURFACE_ACCESS_CLIENT_ID: "id-example",
  SURFACE_ACCESS_CLIENT_SECRET: "secret-example",
  SURFACE_PUBLISHER_TOKEN: "publisher-example",
};
const NOW = Date.parse("2026-12-01T15:00:00.000Z");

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
const held = (d: string) => () =>
  new Response(JSON.stringify({ digest: d, seq: 3, commit: "b".repeat(40), key_id: "c".repeat(16) }), { status: 200 });

async function setup(record: string) {
  const keyDir = mkdtempSync(join(tmpdir(), "surface-unattended-key-"));
  await capture(() => main(["--keygen", keyDir]));
  const key = join(keyDir, "surface.key");
  const base = ["--record", record, "--private-terms", TERMS, "--config", CONFIG, "--key", key];
  const put = (flags: string[], io: Partial<IO> & Pick<IO, "fetch">) =>
    capture(() => main([...base, "--put", URL_, "--unattended", ...flags], { env: putEnv, sleep: async () => {}, now: () => NOW, ...io }));
  return { keyDir, key, record, base, put };
}

// The synthetic record with one more open row, as a git checkout with an upstream.
function recordWith(row: string): string {
  const r = gitRecordFrom(join(FIX, "synthetic"));
  const p = join(r, "state", "PENDING.md");
  writeFileSync(p, readFileSync(p, "utf8").trimEnd() + "\n" + row + "\n");
  gitIn(r, "commit", "-qam", "a row");
  gitIn(r, "push", "-q");
  return r;
}

describe("--put --unattended", () => {
  test("into an empty store with no record of a last upload: stored, exactly the signed bytes, made at the clock's time", async () => {
    const t = await setup(gitRecordFrom(join(FIX, "synthetic")));
    const w = stand(empty);
    const r = await t.put([], { fetch: w.fetch });
    expect(r.code).toBe(0);
    expect(r.err).toContain(UNATTENDED_STORED);
    expect(w.puts.length).toBe(1);
    const body = JSON.parse(w.puts[0]);
    expect(body.made_at).toBe(new Date(NOW).toISOString());
    // The body is the signed object and its signature, nothing else, and verifies under the exporter's key.
    const keys = await keyList(readFileSync(join(t.keyDir, "surface.pub.entry"), "utf8").trim());
    expect(await verifyVerdict(body, keys)).toBe("ok");
    // One serialization of the signed snapshot, sent as it is.
    expect(w.puts[0]).toBe(JSON.stringify(body, null, 2) + "\n");
    expect(Object.keys(body).sort()).toEqual(["app", "excluded_rows", "key_id", "made_at", "purpose", "revision", "sig", "skipped_rows", "threads", "version"]);
    // The record of the upload is written, so the next one checks its ancestry.
    const last = JSON.parse(readFileSync(lastUploadFile(t.key), "utf8"));
    expect(last.commit).toBe(gitIn(t.record, "rev-parse", "HEAD"));
    expect(last.id).toBe(await snapshotId(body));
  });

  test("with no record of a last upload, a store that holds something (or can't be read) is refused, nothing put", async () => {
    for (const [answer, cls] of [[held("d".repeat(64)), "history"], [() => new Response("", { status: 503 }), "preflight"]] as const) {
      const t = await setup(gitRecordFrom(join(FIX, "synthetic")));
      const w = stand(answer);
      const r = await t.put([], { fetch: w.fetch });
      expect(r.code).toBe(EXIT_PREFLIGHT);
      expect(r.err).toContain(refusalLine(cls));
      expect(w.puts.length).toBe(0);
      expect(existsSync(lastUploadFile(t.key))).toBe(false);
    }
  });

  test("with a record of a last upload: no store read first, stored on its ancestry", async () => {
    const t = await setup(gitRecordFrom(join(FIX, "synthetic")));
    primeLastUpload(t.key, t.record);
    const w = stand(held("d".repeat(64)));
    const r = await t.put([], { fetch: w.fetch });
    expect(r.code).toBe(0);
    expect(w.gets()).toBe(0);
    expect(w.puts.length).toBe(1);
  });

  test("takes no approval, time or first-upload flag, and needs the config", async () => {
    const t = await setup(gitRecordFrom(join(FIX, "synthetic")));
    const w = stand(empty);
    for (const extra of [["--approve", "a".repeat(64)], ["--approved", "/x"], ["--made-at", "2026-12-01T00:00:00.000Z"], ["--first-upload"], ["--replaces", "d".repeat(64)]]) {
      const r = await t.put(extra, { fetch: w.fetch });
      expect([extra, r.code]).toEqual([extra, 2]);
      expect(r.err).toContain(refusalLine("usage"));
    }
    const noConfig = await capture(() =>
      main(["--record", t.record, "--private-terms", TERMS, "--key", t.key, "--put", URL_, "--unattended"], { env: putEnv, fetch: w.fetch }),
    );
    expect(noConfig.code).toBe(2);
    expect(noConfig.err).toContain(refusalLine("config"));
    const noPut = await capture(() => main([...t.base, "--out", join(t.keyDir, "s.json"), "--unattended"]));
    expect(noPut.code).toBe(2);
    expect(w.puts.length + w.gets()).toBe(0);
  });

  test("an unknown lower-case word leaves its row out (round 2 of pull request 130); the rest goes, never the word", async () => {
    const word = "zorblatquix";
    const t = await setup(recordWith(`| S3 | A row to ${word} soon. | Cain | Read it. | | Done. | 2026-11-18 |`));
    const w = stand(empty);
    const r = await t.put([], { fetch: w.fetch });
    expect(r.code).toBe(0);
    expect(r.err).toContain(leftOutLine({ term: 0, unknown: 1 }));
    expect(r.err + r.out).not.toContain(word);
    expect(w.puts.length).toBe(1);
    expect(w.puts[0]).not.toContain(word);
    expect(JSON.parse(w.puts[0]).excluded_rows).toBe(1);
  });

  test("a capitalised word off the allow list leaves its row out the same way, never the word", async () => {
    const word = "Kestrelvane";
    const t = await setup(recordWith(`| S3 | Ask ${word} about the shed. | Cain | Read it. | | Done. | 2026-11-18 |`));
    const w = stand(empty);
    const r = await t.put([], { fetch: w.fetch });
    expect(r.code).toBe(0);
    expect(r.err).toContain(leftOutLine({ term: 0, unknown: 1 }));
    expect((r.err + r.out + w.puts.join("")).toLowerCase()).not.toContain(word.toLowerCase());
    expect(w.puts.length).toBe(1);
  });

  test("a row holding a private term never leaves: it is left out whole and counted, the term in no byte sent", async () => {
    const t = await setup(recordWith("| S3 | Plan the Juniper visit. | Cain | Read it. | | Done. | 2026-11-18 |"));
    const w = stand(empty);
    const r = await t.put([], { fetch: w.fetch });
    expect(r.code).toBe(0);
    expect(w.puts[0].toLowerCase()).not.toContain("juniper");
    expect(JSON.parse(w.puts[0]).excluded_rows).toBe(1);
  });

  test("a record that isn't committed and pushed has no revision: refused as that, nothing sent", async () => {
    const r0 = gitRecordFrom(join(FIX, "synthetic"));
    writeFileSync(join(r0, "state", "PENDING.md"), readFileSync(join(r0, "state", "PENDING.md"), "utf8") + "\n");
    const t = await setup(r0);
    const w = stand(empty);
    const r = await t.put([], { fetch: w.fetch });
    expect(r.code).toBe(EXIT_PREFLIGHT);
    expect(r.err).toContain(refusalLine("revision"));
    expect(w.puts.length + w.gets()).toBe(0);
  });

  test("the classes: strict problems in order, and the signer's check read from its refusal", () => {
    expect(strictClass({ warnings: [1], leftovers: [1], unknown: [1] })).toBe("unknown-word");
    expect(strictClass({ warnings: [1], leftovers: [1], unknown: [] })).toBe("capitalised-word");
    expect(strictClass({ warnings: [1], leftovers: [], unknown: [] })).toBe("row-warning");
    expect(gateClass("snapshot.threads[0].title: a number, an amount, an account shape, a stem or a private term")).toBe("private-term");
    expect(gateClass("snapshot.threads[0].step: an unknown lower-case or uncased word (not in the word list)")).toBe("unknown-word");
    expect(gateClass("snapshot.threads[0].step: a capitalised word on no word list")).toBe("capitalised-word");
    expect(gateClass("snapshot.version: not the version this exporter signs")).toBe("gate");
  });
});
