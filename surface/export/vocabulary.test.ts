// Cain 0.21.0, fixes for pull request 130. Item 1: a real vocabulary for the unattended strict gate,
// vocabulary.txt (SCOWL's common English words, pinned, names left out) as the lower-case allow list,
// so an ordinary real-shaped record passes --strict with no new allow_words, while private terms and
// capitalised names still refuse or are replaced. Item 2: a time written without a year takes the
// snapshot's year (or the year before, when that would be in the future), never 2001.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildSnapshot,
  CALENDAR_WORDS,
  COMMON_WORDS,
  makePolicy,
  NAME_WORDS,
  NAME_WORDS_COMMON,
  parseWordList,
  strictProblems,
  toTime,
  unknownTokens,
  VOCABULARY_WORDS,
} from "./lib";
import { main } from "./index";
import { strictOutcome } from "./fixtures/corpus";
import { tempRecord } from "./fixtures/temp-record";

const DIR = import.meta.dir;
const FIX = join(DIR, "fixtures");
const TERMS = join(FIX, "private-terms.txt");
const fixtureConfig = JSON.parse(readFileSync(join(FIX, "exporter.json"), "utf8"));
const vocabText = readFileSync(join(DIR, "vocabulary.txt"), "utf8");
const words = (f: string) => new Set(parseWordList(readFileSync(join(DIR, f), "utf8")));

// A made-up record shaped like the real one: lower-case task lines, ordinary household and admin words.
const REAL_SHAPED = [
  "| R1 | renew the truck registration | Cain | find the renewal form and fill it in | the post office to open | the new sticker is on the truck | 2026-11-20 |",
  "| R2 | call the clinic about the bill | owner | ask why the bill is higher than last month | the clinic to call back | the bill is paid or corrected | 2026-11-24 |",
  "| R3 | order the long pod heater | Cain | compare the two heaters and pick one | the delivery date | the heater is installed in the greenhouse | 2026-11-25 |",
  "| R4 | replace the kitchen tap washer | owner | buy a washer at the hardware store | | the tap stops dripping | 2026-11-26 |",
  "| R5 | sort the winter tyres before the frost | Cain | book a slot at the garage | a free slot | the winter tyres are fitted | 2026-11-27 |",
  "| R6 | cancel the unused streaming subscription | Cain | check which account pays for it | | the subscription is cancelled and confirmed by email | 2026-11-28 |",
  "| R7 | clean the gutters and check the drain | owner | borrow a ladder from next door | dry weather | the gutters are clear | 2026-11-29 |",
  "| R8 | renew the passport before the trip | owner | take new photos and post the forms | the photos | the new passport has arrived | 2026-11-30 |",
  "| R9 | fix the squeaky back door hinge | Cain | oil the hinge and tighten the screws | | the door closes quietly | 2026-12-01 |",
  "| R10 | update the insurance documents for the shed | Cain | scan the receipts and upload them | | the policy lists the new shed | 2026-12-01 |",
];

const bare = (allow: string[] = []) => makePolicy(readFileSync(TERMS, "utf8"), { ...fixtureConfig, allow_words: allow });
const NOW = new Date("2026-12-02T12:00:00Z");

describe("item 1: vocabulary.txt, the lower-case allow list", () => {
  test("its header names the source, the pinned version and the licence", () => {
    const head = vocabText.split("\n").filter((l) => l.startsWith("#")).join("\n");
    expect(head).toContain("http://wordlist.aspell.net/");
    expect(head).toContain("https://registry.npmjs.org/wordlist-english/-/wordlist-english-1.2.1.tgz");
    expect(head).toMatch(/integrity\n# sha512-[A-Za-z0-9+/=]+/);
    expect(head).toContain("Copyright 2000-2016 by Kevin Atkinson");
    expect(head).toContain("Permission to use, copy, modify, distribute and sell these word");
  });
  test("between 20,000 and 50,000 words, each lower-case a to z, sorted, once, and the header's count is true", () => {
    const list = parseWordList(vocabText);
    expect(list.length).toBeGreaterThanOrEqual(20000);
    expect(list.length).toBeLessThanOrEqual(50000);
    expect(list.filter((w) => !/^[a-z]+$/.test(w))).toEqual([]);
    expect([...new Set(list)].sort()).toEqual(list);
    expect(vocabText).toContain(`# ${list.length} words.`);
    expect(VOCABULARY_WORDS.length).toBe(list.length);
  });
  test("no word on it is a given name, a surname, a name-words.txt word, a month or a weekday", () => {
    const given = words("names/given-names.txt"), surnames = words("names/surnames.txt");
    const bad = VOCABULARY_WORDS.filter((w) => given.has(w) || surnames.has(w) || NAME_WORDS.has(w) || CALENDAR_WORDS.includes(w));
    expect(bad).toEqual([]);
    expect(parseWordList(vocabText).filter((w) => given.has(w) || surnames.has(w))).toEqual([]);
  });
  test("it is lower case only: none of its words joins the capitalised allow list", () => {
    const p = bare();
    expect(VOCABULARY_WORDS.includes("truck")).toBe(true);
    expect(p.vocabulary.has("truck")).toBe(true);
    expect(p.allowWords.has("truck")).toBe(false);
    const capitalOnly = new Set(COMMON_WORDS.map((w) => w.toLowerCase()));
    expect(VOCABULARY_WORDS.filter((w) => p.allowWords.has(w) && !capitalOnly.has(w))).toEqual([]);
  });
  test("the ordinary words that are names too are name-words.txt [common] words: known in lower case, gated capitalised", () => {
    // "heater", "long", "case" and "bill" are Census surnames: known lower case, reported, never on the allow list.
    for (const w of ["heater", "long", "case", "bill", "order", "worth"].filter((x) => NAME_WORDS.has(x)))
      expect([w, NAME_WORDS_COMMON.has(w), bare().allowWords.has(w)]).toEqual([w, true, false]);
    // The given names a task line uses as a name stay unknown in lower case.
    for (const w of ["ken", "chuck", "sally", "peter", "martin", "jim"]) expect([w, bare().vocabulary.has(w)]).toEqual([w, false]);
  });
  test("a made-up real-shaped record passes --strict with no allow_words at all, row by row", () => {
    const p = bare();
    let exported = 0;
    for (const row of REAL_SHAPED) {
      // Every word of every cell is known, whether or not the row's stems leave it out.
      const cells = row.split("|").slice(2, 7).join(" . ");
      expect([row, unknownTokens(cells, p.vocabulary)]).toEqual([row, []]);
      const b = buildSnapshot(tempRecord([row]), p, NOW);
      const s = strictProblems(b);
      expect([row, s.unknown, s.leftovers, s.warnings]).toEqual([row, [], [], []]);
      exported += b.snapshot.threads.length;
    }
    // The clinic and the bill (health and money stems), the account and the insurance rows are left out
    // whole, as before; the other seven export.
    expect(exported).toBe(7);
  });
  test("the whole made-up record: a strict dry run with the fixture config exits 0 and its report lists no failure", async () => {
    const rec = tempRecord(REAL_SHAPED);
    const report = join(mkdtempSync(join(tmpdir(), "surface-vocab-")), "report.txt");
    const err: string[] = [];
    const e = console.error, l = console.log;
    console.error = (m: string) => void err.push(String(m));
    console.log = () => {};
    let code: number;
    try {
      code = await main(["--record", rec, "--private-terms", TERMS, "--config", join(FIX, "exporter.json"), "--dry-run", "--report", report]);
    } finally {
      console.error = e;
      console.log = l;
    }
    expect([code, err.join("\n")]).toEqual([0, expect.any(String)]);
    expect(readFileSync(report, "utf8")).toMatch(/strict failures: 0/);
  });
  test("a private term still leaves the row out, and a capitalised name still fails --strict or is replaced", () => {
    // Juniper and surprise... are the fixture's private terms.
    expect(strictOutcome("| R20 | order the long pod heater for juniper | Cain | pick one | | done | 2026-11-25 |")).toBe("excluded");
    expect(strictOutcome("| R21 | plan the surprise party | Cain | book the hall | | done | 2026-11-25 |")).toBe("excluded");
    // A capitalised name, mid-sentence and at the start.
    expect(strictOutcome("| R22 | renew the truck registration with Kestrelvane | Cain | ask | | done | 2026-11-25 |")).toBe("fail:capitalised");
    expect(strictOutcome("| R23 | renew the truck registration | Cain | ask Heater about it | | done | 2026-11-25 |")).toBe("fail:capitalised");
    const b = buildSnapshot(tempRecord(["| R24 | order the long pod heater from Kestrelvane | Cain | ask Heater | | done | 2026-11-25 |"]), bare(), NOW);
    expect(b.snapshot.threads[0].title).toBe("order the long pod heater from someone");
    expect(b.snapshot.threads[0].step).toBe("ask someone");
    // A word on no list, and a lower-case given name, still fail as unknown.
    expect(strictOutcome("| R25 | order the zorblatquix | Cain | pick one | | done | 2026-11-25 |")).toBe("fail:unknown");
    expect(strictOutcome("| R26 | renew the truck registration | Cain | ask ken | | done | 2026-11-25 |")).toBe("fail:unknown");
    // Digits, amounts and account shapes are as before: an amount leaves the row out.
    expect(strictOutcome("| R27 | order the long pod heater for $240 | Cain | ask | | done | 2026-11-25 |")).toBe("excluded");
    expect(strictOutcome("| R28 | order the long pod heater, order 48213377 | Cain | ask | | done | 2026-11-25 |")).not.toBe("pass");
  });
});

describe("item 2: a time written without a year", () => {
  const now = Date.parse("2026-12-02T12:00:00Z");
  const iso = (t: number | null) => (t === null ? null : new Date(t).toISOString().slice(0, 10));
  test("takes the snapshot's year, never the parser's 2001", () => {
    for (const s of ["Dec 1", "1 Dec", "December 1", "Dec 1 10:30", "12/01", "Mon Dec 1"]) expect([s, iso(toTime(s, now))]).toEqual([s, "2026-12-01"]);
    expect(iso(toTime("Nov 28", now))).toBe("2026-11-28");
    expect(iso(toTime("Dec 3", now))).toBe("2026-12-03"); // within a day: this year
  });
  test("the year before, when this year's would be in the future", () => {
    expect(iso(toTime("Dec 20", now))).toBe("2025-12-20");
    expect(iso(toTime("Jan 5", Date.parse("2026-01-02T00:00:00Z")))).toBe("2025-01-05");
    expect(iso(toTime("Jan 1", Date.parse("2026-01-02T00:00:00Z")))).toBe("2026-01-01");
  });
  test("a written year, four digits or two, is kept; a time that doesn't parse is none", () => {
    expect(iso(toTime("2026-11-30", now))).toBe("2026-11-30");
    expect(iso(toTime("Nov 30 2024", now))).toBe("2024-11-30");
    expect(iso(toTime("2024-11-30T09:00:00Z", now))).toBe("2024-11-30");
    expect(iso(toTime("12/01/26", now))).toBe("2026-12-01");
    expect(toTime("not a date", now)).toBeNull();
    expect(toTime("", now)).toBeNull();
  });
  test("a thread whose note has no year: last_moved is this year's, at the snapshot's made_at", () => {
    const rec = tempRecord(["| R30 | renew the truck registration | Cain | fill in the form | | the sticker is on | Nov 28 |"]);
    const notes = join(rec, "state", "notes");
    require("node:fs").mkdirSync(notes, { recursive: true });
    writeFileSync(join(notes, "R30.md"), "| When | What |\n|---|---|\n| Dec 1 | asked |\n");
    const t = buildSnapshot(rec, bare(), NOW).snapshot.threads[0];
    expect(t.last_moved.slice(0, 10)).toBe("2026-12-01");
    const later = buildSnapshot(rec, bare(), new Date("2027-01-03T12:00:00Z")).snapshot.threads[0];
    expect(later.last_moved.slice(0, 10)).toBe("2026-12-01");
  });
});
