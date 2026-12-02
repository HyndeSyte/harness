// Round 1 of pull request 130 (Cain 0.21.0): the exporter's part of the fixes.
//   item 4: --after-unknown reads the store's revision and digest back before sending again or recording
//   item 6: --rejected-tokens writes a word refusal's words alone (no row, no place, no snapshot)
//   item 7: plain private terms matched normalised: case, inflection by suffix, punctuation, lookalikes,
//           and across a row's fields joined
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { snapshotId } from "../shared/snapshot";
import { EXIT_UNKNOWN, lastUploadFile, main, refusalLine, rejectedTokensText, UNATTENDED_STORED, type IO } from "./index";
import { isExcluded, makePolicy, termForms, termNormal } from "./lib";
import { gitIn, gitRecordFrom } from "./fixtures/temp-record";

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
function recordWith(row?: string): string {
  const r = gitRecordFrom(join(FIX, "synthetic"));
  if (row) {
    const p = join(r, "state", "PENDING.md");
    writeFileSync(p, readFileSync(p, "utf8").trimEnd() + "\n" + row + "\n");
    gitIn(r, "commit", "-qam", "a row");
    gitIn(r, "push", "-q");
  }
  return r;
}
async function setup(record: string) {
  const keyDir = mkdtempSync(join(tmpdir(), "surface-round1-key-"));
  await capture(() => main(["--keygen", keyDir]));
  const key = join(keyDir, "surface.key");
  const keyId = readFileSync(join(keyDir, "surface.pub.entry"), "utf8").trim().split(":")[0];
  const put = (flags: string[], fetch: IO["fetch"]) =>
    capture(() =>
      main(["--record", record, "--private-terms", TERMS, "--config", CONFIG, "--key", key, "--put", URL_, "--unattended", ...flags], {
        env: putEnv, sleep: async () => {}, now: () => Date.parse("2026-12-01T15:00:00.000Z"), fetch,
      }),
    );
  return { keyDir, key, keyId, record, put };
}

describe("item 4: after an unknown outcome, the store is read back first", () => {
  test("the store holds this record commit under this key: recorded as the last upload, nothing sent again", async () => {
    const t = await setup(recordWith());
    const commit = gitIn(t.record, "rev-parse", "HEAD");
    const seq = Number(gitIn(t.record, "rev-list", "--count", "HEAD"));
    const digest = "e".repeat(64);
    let puts = 0, gets = 0;
    const r = await t.put(["--after-unknown"], async (_u, init) => {
      if (init.method === "GET") return (gets++, new Response(JSON.stringify({ digest, seq, commit, key_id: t.keyId }), { status: 200 }));
      return (puts++, new Response("{}", { status: 500 }));
    });
    expect(r.code).toBe(0);
    expect(r.err).toContain(UNATTENDED_STORED);
    expect([gets, puts]).toEqual([1, 0]);
    expect(JSON.parse(readFileSync(lastUploadFile(t.key), "utf8"))).toMatchObject({ commit, seq, id: digest });
  });

  test("the read-back fails: still unknown, nothing sent, nothing recorded", async () => {
    const t = await setup(recordWith());
    let puts = 0;
    const r = await t.put(["--after-unknown"], async (_u, init) => (init.method === "GET" ? new Response("", { status: 503 }) : (puts++, new Response("{}"))));
    expect(r.code).toBe(EXIT_UNKNOWN);
    expect(r.err).toContain(refusalLine("unknown-outcome"));
    expect(puts).toBe(0);
    expect(existsSync(lastUploadFile(t.key))).toBe(false);
  });

  test("the store holds nothing (or another revision): the upload goes as usual, and is recorded once stored", async () => {
    const t = await setup(recordWith());
    const puts: string[] = [];
    const r = await t.put(["--after-unknown"], async (_u, init) => {
      if (init.method === "GET") return new Response("{}", { status: 404 });
      puts.push(String(init.body));
      return new Response(JSON.stringify({ stored: "t", id: await snapshotId(JSON.parse(String(init.body))) }), { status: 200 });
    });
    expect(r.code).toBe(0);
    expect(puts.length).toBe(1);
    expect(existsSync(lastUploadFile(t.key))).toBe(true);
  });

  test("both flags go only with --unattended", async () => {
    const r = await capture(() => main(["--record", "/x", "--private-terms", TERMS, "--dry-run", "--after-unknown"]));
    expect(r.code).toBe(2);
  });
});

describe("item 6 (round 2: rows left out): the dropped rows' words, alone, in the file", () => {
  test("the words of the rows left out in the file (mode 0600), sorted and once each; no row text, place or snapshot", async () => {
    const t = await setup(recordWith("| S3 | Ask Kestrelvane to zorblatquix the shed, then zorblatquix again. | Cain | Read it. | | Done. | 2026-11-18 |"));
    const file = join(t.keyDir, "rejected-tokens.txt");
    const r = await t.put(["--rejected-tokens", file], async (_u, init) =>
      init.method === "GET" ? new Response("{}", { status: 404 }) : new Response(JSON.stringify({ stored: "t", id: await snapshotId(JSON.parse(String(init.body))) }), { status: 200 }),
    );
    expect(r.code).toBe(0);
    expect(r.err).not.toContain("zorblatquix");
    const text = readFileSync(file, "utf8");
    expect(text).toBe("# unknown words\nzorblatquix\n# capitalised words\nKestrelvane\n");
    expect(text).not.toContain("shed");
    expect(text).not.toContain("PENDING");
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  test("no file when no row was left out for a word", async () => {
    const t = await setup(recordWith());
    const file = join(t.keyDir, "rejected-tokens.txt");
    const r = await t.put(["--rejected-tokens", file], async (_u, init) =>
      init.method === "GET" ? new Response("{}", { status: 404 }) : new Response(JSON.stringify({ stored: "t", id: await snapshotId(JSON.parse(String(init.body))) }), { status: 200 }),
    );
    expect(r.code).toBe(0);
    expect(existsSync(file)).toBe(false);
    expect(rejectedTokensText({ unknown: [{ word: "b" }, { word: "a" }, { word: "b" }], leftovers: [] })).toBe("# unknown words\na\nb\n# capitalised words\n");
  });
});

describe("item 7: private terms matched normalised", () => {
  const p = makePolicy("Juniper\nOak Lane\nO'Brien\nStraße\n");
  test("case", () => {
    for (const t of ["juniper", "JUNIPER", "jUnIpEr"]) expect([t, isExcluded(p, t)]).toEqual([t, true]);
  });
  test("inflection by suffix, whole word only", () => {
    for (const t of ["junipers", "Juniper's", "junipered", "junipering"]) expect([t, isExcluded(p, t)]).toEqual([t, true]);
    for (const t of ["juniperberry", "subjuniper", "the oak", "lane"]) expect([t, isExcluded(p, t)]).toEqual([t, false]);
  });
  test("punctuation, inside a word or between words", () => {
    for (const t of ["Ju-niper", "Juni.per", "oak-lane", "Oak, Lane", "obrien", "O Brien", "O’Brien"]) expect([t, isExcluded(p, t)]).toEqual([t, true]);
  });
  test("lookalikes: full-width, accents, Cyrillic and Greek letters, ß", () => {
    for (const t of ["ＪＵＮＩＰＥＲ", "Juníper", "Junіper", "Јuniper", "Junιper", "STRASSE", "strasse"])
      expect([t, isExcluded(p, t)]).toEqual([t, true]);
    expect(termNormal("Junіper")).toBe("juniper");
    expect(termForms("O'Brien")).toEqual(["o brien", "obrien"]);
  });
  test("across a row's fields joined: a term split between two cells", () => {
    expect(isExcluded(p, "Walk to Oak", "Lane soon")).toBe(true);
    expect(isExcluded(p, "Walk to Oak", "soon")).toBe(false);
  });
  test("a row in the record split across fields is left out of the upload whole", async () => {
    const t = await setup(recordWith("| S3 | Plan the weekend walk. | Cain | Walk to Oak | Lane on the weekend. | Done. | 2026-11-18 |"));
    // The fixture's terms file has Juniper; this one adds the two-word term, committed beside the record.
    const termsDir = mkdtempSync(join(tmpdir(), "surface-round1-terms-"));
    gitIn(termsDir, "init", "-q", "-b", "main");
    writeFileSync(join(termsDir, "terms.txt"), "Juniper\nOak Lane\n");
    gitIn(termsDir, "add", "-A");
    gitIn(termsDir, "commit", "-qm", "terms");
    const puts: string[] = [];
    const r = await capture(() =>
      main(["--record", t.record, "--private-terms", join(termsDir, "terms.txt"), "--config", CONFIG, "--key", t.key, "--put", URL_, "--unattended"], {
        env: putEnv, sleep: async () => {}, now: () => Date.parse("2026-12-01T15:00:00.000Z"),
        fetch: async (_u, init) =>
          init.method === "GET" ? new Response("{}", { status: 404 }) : (puts.push(String(init.body)), new Response(JSON.stringify({ stored: "t", id: await snapshotId(JSON.parse(String(init.body))) }), { status: 200 })),
      }),
    );
    expect(r.code).toBe(0);
    // The threads' text only: the signature's base64 can hold any three letters.
    expect(JSON.stringify(JSON.parse(puts[0]).threads).toLowerCase()).not.toMatch(/\boak\b/);
    expect(JSON.parse(puts[0]).excluded_rows).toBe(1);
  });
});
