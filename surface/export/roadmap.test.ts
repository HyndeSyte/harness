// The roadmap (surface/README.md, The roadmap): each open row's phase, in motion, next or later,
// decided in code from the row's own cells and the holds file only; the order the snapshot keeps; and
// that the phase is a fixed word only, so nothing new can carry a private term.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { verifySnapshot } from "../shared/snapshot";
import { canonical, signedBytes, THREAD_FIELDS_V2, toBase64, wellFormed } from "../shared/canonical";
import {
  buildSnapshot,
  checkSigned,
  codesNamed,
  keyId,
  keyIdOfPrivate,
  LATER_AFTER_MS,
  makeKeyPair,
  makePolicy,
  phaseOf,
  privateKey,
  rawPublicKey,
  signSnapshot,
  toOpenRow,
  withKeyId,
  type OpenRow,
} from "./lib";
import { signableRecord, tempRecord } from "./fixtures/temp-record";
import { sign } from "node:crypto";

const FIX = join(import.meta.dir, "fixtures");
const policy = makePolicy(readFileSync(join(FIX, "private-terms.txt"), "utf8"), JSON.parse(readFileSync(join(FIX, "exporter.json"), "utf8")));
const NOW = new Date("2026-11-18T12:00:00Z");
const DAY = 24 * 60 * 60_000;

// One open row from its cells.
const row = (id: string, who: string, next = "Do it.", waits = "", since = "2026-11-17"): OpenRow =>
  toOpenRow({
    cells: { id, item: `Item ${id}.`, who, "next step": next, "waits for": waits, "done when": "Done.", since },
    line: 1,
    raw: `| ${id} | Item ${id}. | ${who} | ${next} | ${waits} | Done. | ${since} |`,
  });
const ids = new Set(["P1", "P2", "P3"]);
const at = NOW.getTime();
// A plain copy whose threads can be changed field by field.
const loose = (v: object): { threads: Record<string, unknown>[] } => JSON.parse(JSON.stringify(v));
const owners = ["robin", "owner", "the owner"];

describe("the rule: in motion", () => {
  test("a held row is in motion, whoever it names", () => {
    expect(phaseOf(row("P1", "Cain"), { holder: "cain" }, ids, at, owners)).toBe("in motion");
    expect(phaseOf(row("P1", "Cain", "After P2."), { job: "build-x" }, ids, at, owners)).toBe("in motion");
    expect(phaseOf(row("P1", "Cain", "Do it.", "", "2026-01-01"), { holder: "laptop:desk" }, ids, at, owners)).toBe("in motion");
  });
  test("anyone but the assistant having it is in motion: the owner, a build, a laptop, at his PC, another person", () => {
    for (const who of ["Robin", "Build", "laptop:desk", "At his PC", "Kestrel"])
      expect([who, phaseOf(row("P1", who, "Do it.", "", "2026-01-01"), undefined, ids, at, owners)]).toEqual([who, "in motion"]);
  });
  test("the assistant's row waiting on the owner is in motion", () => {
    expect(phaseOf(row("P1", "Cain", "Ask.", "Robin's pick", "2026-01-01"), undefined, ids, at, owners)).toBe("in motion");
  });
});

describe("the rule: next and later", () => {
  test("the assistant's row, free to start and touched within 14 days, is next", () => {
    expect(phaseOf(row("P1", "Cain"), undefined, ids, at, owners)).toBe("next");
    expect(phaseOf(row("P1", "Cain", "Wait.", "The registrar's notice"), undefined, ids, at, owners)).toBe("next");
  });
  test("queued behind another open row (its Next step or Waits for names that row's code) is later", () => {
    expect(phaseOf(row("P1", "Cain", "After P2 is done."), undefined, ids, at, owners)).toBe("later");
    expect(phaseOf(row("P1", "Cain", "Do it.", "p3 first"), undefined, ids, at, owners)).toBe("later");
  });
  test("naming itself, or a code that isn't an open row, is not queued", () => {
    expect(phaseOf(row("P1", "Cain", "Redo P1."), undefined, ids, at, owners)).toBe("next");
    expect(phaseOf(row("P1", "Cain", "After Q7."), undefined, ids, at, owners)).toBe("next");
    expect(codesNamed(row("P1", "Cain", "After P2 and Q7, then P1.", "P3"))).toEqual(["P2", "Q7", "P3"]);
  });
  test("untouched for more than 14 days by its Since cell, at the snapshot's time, is later; exactly 14 is next", () => {
    const sinceAgo = (ms: number) => new Date(at - ms).toISOString();
    expect(phaseOf(row("P1", "Cain", "Do it.", "", sinceAgo(LATER_AFTER_MS + 60_000)), undefined, ids, at, owners)).toBe("later");
    expect(phaseOf(row("P1", "Cain", "Do it.", "", sinceAgo(LATER_AFTER_MS)), undefined, ids, at, owners)).toBe("next");
    expect(LATER_AFTER_MS).toBe(14 * DAY);
  });
  test("the phase follows the snapshot's made_at, not the clock: the same record a day later moves a row to later", () => {
    const rec = tempRecord(["| P1 | Tidy the shed. | Cain | Sort it. | | Done. | 2026-11-04 |"]);
    expect(buildSnapshot(rec, policy, new Date("2026-11-18T00:00:00Z")).snapshot.threads[0].phase).toBe("next");
    expect(buildSnapshot(rec, policy, new Date("2026-11-19T00:00:00Z")).snapshot.threads[0].phase).toBe("later");
  });
});

describe("the fixture record", () => {
  const snap = buildSnapshot(join(FIX, "record"), policy, NOW).snapshot;
  const phase = Object.fromEntries(snap.threads.map((t) => [t.id, t.phase]));
  test("each row's phase", () => {
    // Held: P40 (a job), P43 (a laptop), P45 (the assistant, drafting).
    for (const id of ["P40", "P43", "P45"]) expect([id, phase[id]]).toEqual([id, "in motion"]);
    // The owner's, a build's, at his PC, waiting on the owner, another person's.
    for (const id of ["P41", "P42", "P44", "P56", "P77"]) expect([id, phase[id]]).toEqual([id, "in motion"]);
    // The assistant's, free, touched within 14 days (one waiting on a thing, not a person).
    expect([phase.P122, phase.P123]).toEqual(["next", "next"]);
    // Queued behind P41 (and untouched for four weeks); untouched since early November.
    for (const id of ["P48", "P49", "P54", "P100", "P121"]) expect([id, phase[id]]).toEqual([id, "later"]);
  });
  test("every phase is a fixed word and all three occur", () => {
    expect(new Set(snap.threads.map((t) => t.phase))).toEqual(new Set(["in motion", "next", "later"]));
  });
  test("threads keep the open table's order, so next and later read in it", () => {
    const order = snap.threads.map((t) => Number(t.id.slice(1)));
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });
  test("rows left out or skipped are in no phase, and the counts still cover them", () => {
    const shown = new Set(snap.threads.map((t) => t.id));
    for (const id of ["P46", "P47", "P52", "P53", "P55"]) expect([id, shown.has(id)]).toEqual([id, false]);
    expect(snap.excluded_rows).toBe(47);
    expect(snap.skipped_rows).toBe(2);
  });
});

describe("nothing new can carry a private term", () => {
  const key = makeKeyPair();
  const pk = privateKey(key.privatePem);
  const signable = buildSnapshot(signableRecord(), policy, NOW).snapshot;
  const gated = () => loose(withKeyId(signable, keyIdOfPrivate(pk)));
  test("the phase is only one of the three fixed words: free text, a private term or a missing phase is refused", () => {
    for (const bad of ["Morgan Vale", "lawyer", "soon", "", null, 3]) {
      const s = gated();
      s.threads[0].phase = bad;
      expect(() => checkSigned(s, policy)).toThrow(/threads\[0\]\.phase: not a fixed word/);
      expect(() => signSnapshot(s as never, pk, policy)).toThrow();
    }
    const missing = gated();
    delete missing.threads[0].phase;
    expect(() => checkSigned(missing, policy)).toThrow(/threads\[0\]\.phase: missing/);
  });
  test("the refusal names the path only, never the value", () => {
    const s = gated();
    s.threads[0].phase = "Morgan Vale";
    try {
      checkSigned(s, policy);
    } catch (e) {
      expect(String(e)).not.toContain("Morgan");
    }
  });
  test("a row's private words never decide anything shown: a private row is left out before its phase is read", () => {
    const rec = tempRecord([
      "| P1 | See the lawyer. | Cain | After P2. | | Done. | 2026-11-17 |",
      "| P2 | Tidy the shed. #private | Cain | Sort it. | | Done. | 2026-11-17 |",
      "| P3 | Tidy the shed. | Cain | After P2. | | Done. | 2026-11-17 |",
    ]);
    const s = buildSnapshot(rec, policy, NOW).snapshot;
    expect(s.threads.map((t) => [t.id, t.phase])).toEqual([["P3", "later"]]);
    expect(s.excluded_rows).toBe(2);
    expect(JSON.stringify(s)).not.toContain("lawyer");
  });
  test("the signed fixture snapshot carries only the snapshot's known words in its phases", async () => {
    const signed = signSnapshot(signable, pk, policy);
    expect(await verifySnapshot(signed, [{ id: keyId(rawPublicKey(key.publicPem)), raw: rawPublicKey(key.publicPem), retired: false }])).toBe(true);
    for (const t of signed.threads) expect(["in motion", "next", "later"]).toContain(t.phase);
  });
});

describe("shape checks", () => {
  const key = makeKeyPair();
  const pk = privateKey(key.privatePem);
  const raw = rawPublicKey(key.publicPem);
  const keys = [{ id: keyId(raw), raw, retired: false }];
  const signed = signSnapshot(buildSnapshot(signableRecord(), policy, NOW).snapshot, pk, policy);

  test("version 3 is well formed with a phase on every thread, and not without one", () => {
    expect(wellFormed(signed)).toBe(true);
    const noPhase = loose(signed);
    delete noPhase.threads[0].phase;
    expect(wellFormed(noPhase)).toBe(false);
    const extra = loose(signed);
    extra.threads[0].note = "x";
    expect(wellFormed(extra)).toBe(false);
  });

  test("an older version 2 snapshot, signed in its own form (no phase), still verifies", async () => {
    const v2 = {
      ...signed,
      version: 2,
      threads: signed.threads.map((t) => Object.fromEntries(THREAD_FIELDS_V2.map((k) => [k, t[k]]))),
    };
    const sig = toBase64(new Uint8Array(sign(null, signedBytes(v2 as never), pk)));
    expect(wellFormed({ ...v2, sig })).toBe(true);
    expect(await verifySnapshot({ ...v2, sig }, keys)).toBe(true);
    // A version 2 thread carrying a phase is not version 2's shape.
    const mixed = { ...signed, version: 2 };
    expect(wellFormed(mixed)).toBe(false);
  });

  test("version 1 and an unknown version are refused", async () => {
    for (const version of [1, 4]) expect([version, await verifySnapshot({ ...signed, version }, keys)]).toEqual([version, false]);
  });

  test("the canonical form sorts the phase in with the other thread fields", () => {
    const text = canonical(signed.threads[0]);
    expect(text.indexOf('"phase"')).toBeGreaterThan(text.indexOf('"outcome"'));
    expect(text.indexOf('"phase"')).toBeLessThan(text.indexOf('"state"'));
  });
});
