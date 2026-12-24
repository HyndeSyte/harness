// A mandatory CI gate (ninth round): it runs in the required `bun` job of .github/workflows/tests.yml
// beside the strict-mode corpus (corpus.test.ts), and in the surface workflow with the rest. sanitise is
// idempotent: run on its own output, for every field and three policies, over the fixture and strict
// corpora, it returns it unchanged (the signer re-runs it on every free text and refuses any change).
// A ninth-round test (gates.test.ts) fails if either file leaves that job.
import "../../cain/tests/own-git.ts";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { makePolicy, openRows, sanitise, STEP_MAX, TITLE_MAX } from "./lib";

const FIX = join(import.meta.dir, "fixtures");
const RECORD = join(FIX, "record");
const TERMS = join(FIX, "private-terms.txt");
const policy = makePolicy(readFileSync(TERMS, "utf8"), JSON.parse(readFileSync(join(FIX, "exporter.json"), "utf8")));

describe("eighth round: sanitise is idempotent, and the signer re-runs it with each field's cap", () => {
  // Every free-text cell of the fixture record (the fixture corpus, every row of which is the strict
  // corpus) and the synthetic record, under three policies.
  const cellsOf = (rec: string) =>
    openRows(readFileSync(join(rec, "state", "PENDING.md"), "utf8")).flatMap((r) => [r.item, r.next, r.waits ?? "", r.done_when]);
  const corpus = [...cellsOf(RECORD), ...cellsOf(join(FIX, "synthetic"))].filter(Boolean);
  const strictRows: Record<string, string> = JSON.parse(readFileSync(join(FIX, "strict-corpus.json"), "utf8"));
  const policies: [string, ReturnType<typeof makePolicy>][] = [
    ["the fixture config", policy],
    ["the owner only", makePolicy(readFileSync(TERMS, "utf8"), { owner_names: ["Robin"], names: [] })],
    ["more allowed words and names", makePolicy(readFileSync(TERMS, "utf8"), { owner_names: ["Robin"], names: ["Kestrel", "Ottoline"], allow_words: ["Penrose", "zorblat"] })],
  ];
  test("sanitising its own output returns it unchanged, for every field and policy, over the fixture and strict corpora", () => {
    expect(corpus.length).toBeGreaterThan(200);
    expect(Object.keys(strictRows).length).toBeGreaterThan(50);
    const fields: [string, number | undefined][] = [["title", TITLE_MAX], ["step", STEP_MAX], ["outcome", undefined], ["waits_for", undefined]];
    const bad: string[] = [];
    for (const [pname, p] of policies)
      for (const [field, max] of fields)
        for (const cell of corpus) {
          const once = sanitise(cell, p, max).text;
          const twice = sanitise(once, p, max).text;
          if (twice !== once) bad.push(`${pname}: ${field}: ${JSON.stringify(once)} -> ${JSON.stringify(twice)}`);
        }
    expect(bad).toEqual([]);
  });
  test("edge cases: a cut text, markdown, a name next to a sentence end, an abbreviation", () => {
    const edges = [
      "word ".repeat(80) + "end.",
      "Fix **the** _gate_ for Morgan Vale. Then more.",
      "Waiting on Mr. Vale. Then Dr. Penrose.",
      "a_b_c_d and `x` and *y*",
      "Ask Ｍｏｒｇａｎ at https://example.com about P41.",
      // A cut whose last kept character is a space, and an ellipsis inside the text.
      "abcd abcd abcd abc defg hijk lmno",
      "wait… then go. Then more.",
      "a… b",
    ];
    for (const [, p] of policies)
      for (const max of [TITLE_MAX, STEP_MAX, 20, 19, 21, undefined])
        for (const e of edges) {
          const once = sanitise(e, p, max).text;
          expect([e, max, sanitise(once, p, max).text]).toEqual([e, max, once]);
        }
  });
});
