// Snapshot version 5 (shared/v5.ts; surface/README.md, Needs you, live): what waits on the owner's tap in
// Discord, as the Cain App's feed hands it in (--waiting). Its rows, the privacy filter on their text, the
// shape every reader checks, the signer's run-time gate, the command line, and the Worker's order at one
// record revision.
import "../../cain/tests/own-git.ts";
import { afterAll, describe, expect, mock, test } from "bun:test";
import { chmodSync, chownSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { sign } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { canonical, READ_VERSIONS, SCHEMA_V5, signedBytes, toBase64, waitingMoreOf, wellFormed } from "../shared/canonical";
import { keyList, snapshotId, verifySnapshot } from "../shared/snapshot";
import { DOWNGRADE as V5_DOWNGRADE, HELD_LINES, NOTICE_LINES, REFUSED_409, REFUSED_DOWNGRADE, SIGNED_FIELDS_V5, WAITING_GENERIC, WAITING_MAX, WAITING_TEXT_MAX } from "../shared/v5";
import { compareAndWrite, DOWNGRADE, type Stored } from "../worker/src/worker";
import { buildSnapshot, buildSnapshotForSigning, linkNoticesKey, waitingRows, checkSigned, checkSignedV5, gateBuiltForSigning, gateForSigning, keyIdOfPrivate, liveExcerpt, liveTextProblem, makeKeyPair, LIVE_RULES, linkNotices, namesReplaced, makePolicy, nonNameProblem, parseWaiting, privateKey, RESERVED, signGated, signSnapshot, standInProblem, waitingText, type WaitingInput } from "./lib";
import { main, reportText, upload } from "./index";
import * as SEAM from "./link-records";

const FIX = join(import.meta.dir, "fixtures");
const PLAIN = join(FIX, "plain");
const TERMS = join(FIX, "private-terms.txt");
const CONFIG = join(FIX, "exporter.json");
const NOW = new Date("2026-12-03T12:00:00Z");
const policy = makePolicy(readFileSync(TERMS, "utf8"), JSON.parse(readFileSync(CONFIG, "utf8")));
const key = makeKeyPair();
const pk = privateKey(key.privatePem);
const DM = "100000000000000001";
// Fix round 1 of 0.28.2: the run root wrote the waiting file in, which its records copy names too.
const RUN = "0123456789abcdef0123456789abcdef";
const MSG = (n: number) => String(200000000000000000n + BigInt(n));
const at = (iso: string) => Date.parse(iso);
const input = (rows: WaitingInput["rows"], live = 7): WaitingInput => ({ live, dm: DM, rows });
const build = (w: WaitingInput | null) => buildSnapshot(PLAIN, policy, NOW, null, undefined, null, w);

describe("version 5: what waits on his tap", () => {
  test("an open ask appears with its question, its age and a link to that very message", async () => {
    const b = build(input([{ message: MSG(1), text: "Is the business-license packet filed?", posted: at("2026-12-03T09:30:00Z"), item: null }]));
    const s = b.snapshot;
    expect(s.version).toBe(5);
    if (s.version !== 5) throw new Error("not version 5");
    expect(s.waiting).toEqual([
      { text: "Is the business-license packet filed?", link: `https://discord.com/channels/@me/${DM}/${MSG(1)}`, posted: "2026-12-03T09:30:00.000Z", item: null },
    ]);
    expect(s.live).toBe(7);
    expect(Object.keys(s).sort()).toEqual(SIGNED_FIELDS_V5.filter((k) => k !== "key_id").sort());
    const signed = signSnapshot(s, pk, policy);
    expect(wellFormed(signed)).toBe(true);
    expect(await verifySnapshot(signed, await keyList(key.publicEntry))).toBe(true);
    expect(READ_VERSIONS).toContain(5);
  });

  test("answered and expired asks leave: only the rows handed in are sent, newest first, each message once", () => {
    const b = build(input([
      { message: MSG(1), text: "First question?", posted: at("2026-12-03T08:00:00Z"), item: null },
      { message: MSG(2), text: "Second question?", posted: at("2026-12-03T10:00:00Z"), item: null },
      { message: MSG(1), text: "First question?", posted: at("2026-12-03T08:00:00Z"), item: null },
    ]));
    if (b.snapshot.version !== 5) throw new Error("not version 5");
    expect(b.snapshot.waiting.map((w) => w.text)).toEqual(["Second question?", "First question?"]);
    // The next upload, after the first was answered and the second expired, carries none.
    const later = build(input([], 8));
    if (later.snapshot.version !== 5) throw new Error("not version 5");
    expect(later.snapshot.waiting).toEqual([]);
  });

  test("a text the filter would hold shows only the generic line, with its link and nothing else", () => {
    for (const held of ["Ask Juniper about the dock?", "Pay the $120 invoice now?", "Call Morgan about the fence?", "Is this the one? #private", "Card 4111 1111 1111 1111 ok?", "Ask the lawyer today?", null]) {
      expect(waitingText(held, policy)).toMatchObject({ text: WAITING_GENERIC, held: true });
      const b = build(input([{ message: MSG(3), text: held, posted: at("2026-12-03T11:00:00Z"), item: "P204" }]));
      if (b.snapshot.version !== 5) throw new Error("not version 5");
      expect(b.snapshot.waiting).toEqual([{ text: WAITING_GENERIC, link: `https://discord.com/channels/@me/${DM}/${MSG(3)}`, posted: "2026-12-03T11:00:00.000Z", item: "P204" }]);
      expect(b.waitingHeld).toBe(1);
      if (held !== null) expect(JSON.stringify(signSnapshot(b.snapshot, pk, policy))).not.toContain(held);
    }
    expect(waitingText("Tidy the shed this weekend?", policy)).toEqual({ text: "Tidy the shed this weekend?", held: false });
  });

  test("a hand-kept row and a live ask for the same item: the row carries the item's code, so it shows once", () => {
    const b = build(input([
      { message: MSG(4), text: "Tidy the shed on Saturday?", posted: at("2026-12-03T11:00:00Z"), item: "p204" },
      { message: MSG(5), text: "Something with no item?", posted: at("2026-12-03T10:00:00Z"), item: "P999" },
    ]));
    if (b.snapshot.version !== 5) throw new Error("not version 5");
    // P204 is a hand-kept "you" row; P999 is no item of the snapshot, so its code is never sent.
    expect(b.snapshot.items.find((i) => i.id === "P204")?.move).toBe("you");
    expect(b.snapshot.waiting.map((w) => w.item)).toEqual(["P204", null]);
    expect(JSON.stringify(b.snapshot)).not.toContain("P999");
  });

  test("the run-time gate refuses a waiting row that holds a term, a bad link, a stranger's item, or one out of order", () => {
    const base = build(input([
      { message: MSG(1), text: "First question?", posted: at("2026-12-03T10:00:00Z"), item: null },
      { message: MSG(2), text: "Second question?", posted: at("2026-12-03T08:00:00Z"), item: null },
    ])).snapshot;
    type Loose = { waiting: Record<string, unknown>[]; live: number; [k: string]: unknown };
    const tweak = (f: (s: Loose) => void) => {
      const c = JSON.parse(JSON.stringify(signSnapshot(base, pk, policy)));
      delete c.sig;
      f(c);
      return () => checkSigned(c, policy);
    };
    expect(tweak(() => {})).not.toThrow();
    expect(tweak((c) => (c.waiting[0].text = "Ask Juniper?"))).toThrow(/snapshot\.waiting\[0\]: .*private term/);
    expect(tweak((c) => (c.waiting[0].text = "Call Morgan?"))).toThrow(/configured name/);
    expect(tweak((c) => (c.waiting[0].link = "https://example.com/x"))).toThrow(/link/);
    expect(tweak((c) => (c.waiting[0].link = `https://discord.com/channels/123/${MSG(1)}`))).toThrow(/link/);
    expect(tweak((c) => (c.waiting[0].item = "P999"))).toThrow(/item/);
    expect(tweak((c) => c.waiting.reverse())).toThrow(/newest first/);
    expect(tweak((c) => (c.waiting[1].link = c.waiting[0].link))).toThrow(/twice/);
    expect(tweak((c) => (c.waiting[0].extra = 1))).toThrow();
    expect(tweak((c) => (c.live = -1))).toThrow(/live/);
    expect(tweak((c) => (c.waiting_more = 3))).toThrow(/waiting_more/);
  });

  test("round 1, fix 1: the rules run on the full text before any title is taken or anything cut", () => {
    // A card: its title (the first line) is clean, but a later line holds a private term, an amount or the marker.
    for (const rest of ["Juniper said so.", "It costs $120.", "Keep this one #private"]) {
      expect(waitingText(`Tidy the shed this weekend?\n${rest}`, policy, "first-line")).toMatchObject({ text: WAITING_GENERIC, held: true });
      const b = build(input([{ message: MSG(1), text: `Tidy the shed this weekend?\n${rest}`, posted: at("2026-12-03T09:00:00Z"), item: null, title: "first-line" }]));
      if (b.snapshot.version !== 5) throw new Error("not version 5");
      expect(b.snapshot.waiting[0].text).toBe(WAITING_GENERIC);
    }
    expect(waitingText("Tidy the shed this weekend?\nFrom your message.", policy, "first-line")).toEqual({ text: "Tidy the shed this weekend?", held: false });
    // An ask: what would be cut off the excerpt is checked too.
    const long = "Tidy the shed this weekend? " + "Then tidy the shed again. ".repeat(10);
    expect(waitingText(long, policy)).toMatchObject({ held: false });
    expect(waitingText(long + "Ask Juniper.", policy)).toMatchObject({ text: WAITING_GENERIC, held: true });
    // The excerpt is cut at a word, within the cap, and checked again before signing.
    const ex = liveExcerpt(long);
    expect(ex.length).toBeLessThanOrEqual(WAITING_TEXT_MAX);
    expect(ex.endsWith("...")).toBe(true);
    expect(long.startsWith(ex.slice(0, -3))).toBe(true);
    // A text too long to check whole is read as no text at all: the generic line.
    expect(parseWaiting(JSON.stringify(input([{ message: MSG(1), text: "a ".repeat(3000), posted: 1, item: null }]))).rows[0].text).toBeNull();
  });

  test("round 1, fix 2: live text gets the unattended vocabulary rule; the signing gate runs it again whatever built the snapshot", () => {
    const cases = ["Tidy the zorblaxian shed?", "Ask Bartholomew about the shed?", "ask bartholomew about the shed?", "Book the therapist for Friday?", "Is the doctor visit still on?"];
    for (const held of cases) {
      expect(waitingText(held, policy)).toMatchObject({ text: WAITING_GENERIC, held: true });
      const b = build(input([{ message: MSG(1), text: held, posted: at("2026-12-03T09:00:00Z"), item: null }]));
      if (b.snapshot.version !== 5) throw new Error("not version 5");
      expect(b.snapshot.waiting[0].text).toBe(WAITING_GENERIC);
      expect(b.waitingHeld).toBe(1);
    }
    const base = build(input([{ message: MSG(1), text: "Tidy the shed this weekend?", posted: at("2026-12-03T09:00:00Z"), item: null }])).snapshot;
    const signed = JSON.parse(JSON.stringify(signSnapshot(base, pk, policy)));
    delete signed.sig;
    expect(() => checkSigned(signed, policy)).not.toThrow();
    for (const [text, why] of [[cases[0], /a word off the lists/], [cases[1], /a capitalised word off the lists/], [cases[2], /a word off the lists/], [cases[3], /stem/]] as const) {
      const c = JSON.parse(JSON.stringify(signed));
      c.waiting[0].text = text;
      expect(() => checkSigned(c, policy)).toThrow(why);
    }
  });

  test("round 1, fix 5: past 50 rows the newest 50 are sent and the rest counted, signed; the input is never refused for size", async () => {
    const many = Array.from({ length: 600 }, (_, i) => ({ message: MSG(i + 1), text: "Tidy the shed this weekend?", posted: at("2026-12-03T00:00:00Z") + i * 1000, item: null }));
    const parsed = parseWaiting(JSON.stringify(input(many)));
    expect(parsed.rows.length).toBe(600);
    const b = build(parsed);
    if (b.snapshot.version !== 5) throw new Error("not version 5");
    expect(b.snapshot.waiting.length).toBe(WAITING_MAX);
    expect(b.snapshot.waiting_more).toBe(550);
    expect(b.snapshot.waiting[0].link).toBe(`https://discord.com/channels/@me/${DM}/${MSG(600)}`);
    const signed = signSnapshot(b.snapshot, pk, policy);
    expect(wellFormed(signed)).toBe(true);
    expect(await verifySnapshot(signed, await keyList(key.publicEntry))).toBe(true);
    expect(wellFormed({ ...signed, waiting_more: 1, waiting: signed.waiting.slice(1) })).toBe(false);
    expect(wellFormed({ ...signed, waiting_more: -1 })).toBe(false);
    const few = build(input(many.slice(0, 3)));
    if (few.snapshot.version !== 5) throw new Error("not version 5");
    expect(few.snapshot.waiting_more).toBe(0);
  });

  test("round 1, fix 6: each held live text goes to the private report, like a left-out row", () => {
    const b = build(input([
      { message: MSG(1), text: "Ask Juniper about the dock?", posted: at("2026-12-03T09:00:00Z"), item: null },
      { message: MSG(2), text: "Tidy the shed this weekend?", posted: at("2026-12-03T08:00:00Z"), item: null },
    ]));
    const text = reportText(b);
    expect(text).toContain("live texts held");
    expect(text).toContain(`message ${MSG(1)}: a number, an amount, an account shape, a stem or a private term: "Ask Juniper about the dock?"`);
    expect(text).not.toContain("Tidy the shed");
  });

  test("a malformed waiting file is refused whole", () => {
    expect(() => parseWaiting("nope")).toThrow(/not JSON/);
    expect(() => parseWaiting(JSON.stringify({ live: 1, dm: "abc", rows: [] }))).toThrow(/dm/);
    expect(() => parseWaiting(JSON.stringify({ live: 1, dm: DM, rows: [{ message: "1", text: null, posted: 1, item: null }] }))).toThrow(/message/);
    expect(parseWaiting(JSON.stringify(input([])))).toEqual(input([]));
  });

  test("version 5's schema is the one pinned for it", async () => {
    const fp = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical({
      signed: SCHEMA_V5.signed, item: SCHEMA_V5.item, theme: SCHEMA_V5.theme, revision: SCHEMA_V5.revision, waiting: SCHEMA_V5.waiting,
    }))));
    expect([SCHEMA_V5.version, Array.from(fp, (b) => b.toString(16).padStart(2, "0")).join("").slice(0, 16)]).toEqual([5, "f2cf5ba76e9b4ce3"]);
  });
});

describe("version 5: the command line", () => {
  const capture = async (args: string[]) => {
    const err: string[] = [];
    const e = console.error, l = console.log;
    console.error = (m: string) => void err.push(String(m));
    console.log = () => {};
    try {
      return { code: await main(args, { fetch, env: {}, sleep: async () => {} }), err: err.join("\n") };
    } finally {
      console.error = e;
      console.log = l;
    }
  };
  const dir = mkdtempSync(join(tmpdir(), "surface-v5-"));
  writeFileSync(join(dir, "surface.key"), key.privatePem);
  const common = ["--record", PLAIN, "--private-terms", TERMS, "--config", CONFIG, "--key", join(dir, "surface.key"), "--made-at", NOW.toISOString()];

  test("--waiting writes a version 5 snapshot that verifies; without it, version 4 as before", async () => {
    writeFileSync(join(dir, "waiting.json"), JSON.stringify(input([{ message: MSG(1), text: "Is it filed?", posted: at("2026-12-03T09:00:00Z"), item: null }])));
    const out5 = join(dir, "five.json"), out4 = join(dir, "four.json");
    expect((await capture([...common, "--out", out5, "--waiting", join(dir, "waiting.json")])).code).toBe(0);
    expect((await capture([...common, "--out", out4])).code).toBe(0);
    const five = JSON.parse(readFileSync(out5, "utf8")), four = JSON.parse(readFileSync(out4, "utf8"));
    expect([five.version, five.waiting.length, five.waiting_more, five.live, four.version, "waiting" in four]).toEqual([5, 1, 0, 7, 4, false]);
    expect(await verifySnapshot(five, await keyList(key.publicEntry))).toBe(true);
  });

  test("a waiting file that doesn't parse is exit 2, nothing written", async () => {
    writeFileSync(join(dir, "bad.json"), "{");
    const out = join(dir, "never.json");
    const r = await capture([...common, "--out", out, "--waiting", join(dir, "bad.json")]);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/waiting file is not JSON; nothing written/);
  });
});

describe("version 5: the Worker's order at one record revision", () => {
  const rev = { seq: 4, commit: "a".repeat(40), policy: "b".repeat(64) };
  const stored = async (live: number | null, text = "Is it filed?", policyDigest = rev.policy): Promise<Stored> => {
    const s = build(live === null ? null : input([{ message: MSG(1), text, posted: at("2026-12-03T09:00:00Z"), item: null }], live)).snapshot;
    const signed = signSnapshot({ ...s, revision: { ...rev, policy: policyDigest } } as typeof s, pk, policy);
    return { id: await snapshotId(signed), made_at: signed.made_at, received_at: signed.made_at, key_id: signed.key_id, revision: signed.revision, snapshot: { ...signed } };
  };
  const store = () => {
    const m = new Map<string, unknown>();
    return { m, state: { storage: { get: async (k: string) => m.get(k), put: async (k: string, v: unknown) => void m.set(k, v), delete: async (k: string) => m.delete(k) }, blockConcurrencyWhile: <T,>(f: () => Promise<T>) => f() } };
  };

  test("a higher live replaces, a lower one is older, an equal live with other bytes and another policy are conflicts", async () => {
    const { state } = store();
    const kid = (await stored(1)).key_id;
    expect((await compareAndWrite(state, await stored(5), [kid])).result).toBe("stored");
    expect((await compareAndWrite(state, await stored(6, "Something new?"), [kid])).result).toBe("stored");
    expect((await compareAndWrite(state, await stored(5), [kid])).result).toBe("older");
    expect((await compareAndWrite(state, await stored(6, "Other bytes?"), [kid])).result).toBe("conflict");
    expect((await compareAndWrite(state, await stored(9, "New policy?", "c".repeat(64)), [kid])).result).toBe("conflict");
    // Version 4 at the same revision, after version 5: a conflict naming the downgrade.
    const down = await compareAndWrite(state, await stored(null), [kid]);
    expect([down.result, "why" in down ? down.why : ""]).toEqual(["conflict", DOWNGRADE]);
  });

  test("round 1, fix 3: the upgrade is taken: version 4 held, version 5 at the same revision, commit and policy replaces it; never the reverse", async () => {
    const { state } = store();
    const v4 = await stored(null), v5 = await stored(3);
    expect((await compareAndWrite(state, v4, [v4.key_id])).result).toBe("stored");
    expect((await compareAndWrite(state, v5, [v4.key_id])).result).toBe("stored");
    const back = await compareAndWrite(state, v4, [v4.key_id]);
    expect([back.result, "why" in back ? back.why : ""]).toEqual(["conflict", DOWNGRADE]);
    // Under another policy at that revision the upgrade is a conflict as before.
    const other = store();
    expect((await compareAndWrite(other.state, v4, [v4.key_id])).result).toBe("stored");
    expect((await compareAndWrite(other.state, await stored(3, "Is it filed?", "c".repeat(64)), [v4.key_id])).result).toBe("conflict");
  });
});

// Round 2 of review, fix 4: waiting_more is optional in the signed shape. A version 5 signed without it (as an
// exporter from before the count signed it) still verifies everywhere the shared check runs (the Worker, the
// exporter's --verify, the app), and reads as 0. The fixture is the app's (make-v5-no-more.ts).
describe("round 2, fix 4: a version 5 signed without waiting_more", () => {
  const APPFIX = join(import.meta.dir, "..", "app", "__tests__", "fixtures");
  const snap = JSON.parse(readFileSync(join(APPFIX, "v5-no-more.json"), "utf8"));
  const pub = readFileSync(join(APPFIX, "v5-no-more.pub"), "utf8").trim();
  test("is well formed and verifies; a count added after signing, or a bad one, does not", async () => {
    expect(Object.hasOwn(snap, "waiting_more")).toBe(false);
    expect(wellFormed(snap)).toBe(true);
    const keys = await keyList(pub + "\n");
    expect(await verifySnapshot(snap, keys)).toBe(true);
    expect(await verifySnapshot({ ...snap, waiting_more: 0 }, keys)).toBe(false);
    expect(wellFormed({ ...snap, waiting_more: -1 })).toBe(false);
    expect(wellFormed({ ...snap, waiting_more: 3 })).toBe(false);
  });
  test("a present count must be a count: a signed null is refused by the shared check, while absent stays fine", async () => {
    const k = makeKeyPair(), pk2 = privateKey(k.privatePem);
    const keys = await keyList(k.publicEntry + "\n");
    const { sig: _s, ...rest } = snap;
    const resign = (over: Record<string, unknown>) => {
      const o: Record<string, unknown> = { ...rest, key_id: k.publicEntry.split(":")[0], ...over };
      return { ...o, sig: toBase64(new Uint8Array(sign(null, signedBytes(o), pk2))) };
    };
    expect(await verifySnapshot(resign({}), keys)).toBe(true);
    for (const bad of [null, "0", 1.5]) {
      const s = resign({ waiting_more: bad });
      expect(wellFormed(s)).toBe(false);
      expect(await verifySnapshot(s, keys)).toBe(false);
    }
    expect(waitingMoreOf({})).toBe(0);
    expect(waitingMoreOf({ waiting_more: 2 })).toBe(2);
    expect(waitingMoreOf({ waiting_more: null })).toBeNull();
  });
  test("the exporter's --verify takes it", async () => {
    const d = mkdtempSync(join(tmpdir(), "v5-no-more-"));
    writeFileSync(join(d, "s.json"), JSON.stringify(snap));
    const out: string[] = [];
    const log = console.log;
    console.log = (m: string) => out.push(m);
    try {
      expect(await main(["--verify", join(d, "s.json"), "--pub", pub])).toBe(0);
    } finally {
      console.log = log;
    }
    expect(out).toEqual(["verified"]);
  });
});

// Round 2 of review, fix 6: a 409 from the Worker is printed in a fixed form the Cain App's feed reads: its
// DOWNGRADE refusal by name, any other with the Worker's own words.
describe("round 2, fix 6: the Worker's 409 in a fixed form", () => {
  const run = async (error: string) => {
    const err: string[] = [];
    const e = console.error, l = console.log;
    console.error = (m: string) => void err.push(String(m));
    console.log = () => {};
    try {
      await upload("https://ingest.example.com/snapshot", "{}", "d".repeat(64), {
        env: { SURFACE_ACCESS_CLIENT_ID: "id-example", SURFACE_ACCESS_CLIENT_SECRET: "secret-example", SURFACE_PUBLISHER_TOKEN: "publisher-example" },
        sleep: async () => {},
        fetch: async () => Response.json({ error, id: "e".repeat(64) }, { status: 409 }),
      });
    } finally {
      console.error = e;
      console.log = l;
    }
    return err;
  };
  test("the Worker's DOWNGRADE body is named; another conflict carries the Worker's words", async () => {
    expect(V5_DOWNGRADE).toBe(DOWNGRADE); // the Worker's own words, from one place
    const down = await run(DOWNGRADE);
    expect(down).toContain(REFUSED_DOWNGRADE);
    expect(down.filter((x) => x.startsWith(REFUSED_409))).toEqual([]);
    const other = await run("another commit at the stored snapshot's record revision");
    expect(other).toContain(`${REFUSED_409}another commit at the stored snapshot's record revision`);
    expect(other).not.toContain(REFUSED_DOWNGRADE);
  });
});

// Cain 0.27.6: the gate is main's, unwidened; names are replaced only in a separate step that builds a
// waiting row's text, and only where the configured name rules call a token a name. Notice lines go by record kind.
describe("Cain 0.27.6: names in a waiting row", () => {
  const signedWith = (text: string) => {
    const b = build(input([{ message: MSG(1), text: "Tidy the shed this weekend?", posted: at("2026-12-03T09:00:00Z"), item: null }]));
    if (b.snapshot.version !== 5) throw new Error("not version 5");
    const c = JSON.parse(JSON.stringify(signSnapshot(b.snapshot, pk, policy)));
    delete c.sig;
    c.waiting[0].text = text;
    return c;
  };
  const exported = (text: string) => {
    const b = build(input([{ message: MSG(3), text, posted: at("2026-12-03T11:00:00Z"), item: null }]));
    if (b.snapshot.version !== 5) throw new Error("not version 5");
    return { row: b.snapshot.waiting[0].text, json: JSON.stringify(signSnapshot(b.snapshot, pk, policy)) };
  };

  test("a name the rules can't positively classify never reaches the site: the export path holds the row, the signing gate refuses it", () => {
    const cases: [string, string][] = [
      ["Mark called about the fence?", "Mark"],
      ["Grace asked to move Friday?", "Grace"],
      ["Will said the shed is done?", "Will"],
      ["Ask Baker about the shed?", "Baker"],
      ["Tidy the shed with Rose?", "Rose"],
      ["Ask Bartholomew about the shed?", "Bartholomew"],
    ];
    for (const [text, name] of cases) {
      expect(waitingText(text, policy)).toMatchObject({ text: WAITING_GENERIC, held: true });
      expect(namesReplaced(text, policy)).toBeNull();
      const e = exported(text);
      expect(e.row).toBe(WAITING_GENERIC);
      expect(e.json).not.toContain(name);
      expect(() => checkSigned(signedWith(text), policy)).toThrow(/snapshot\.waiting\[0\]: a capitalised word off the lists/);
    }
  });

  test("the gate is not widened: an ordinary word that is also a name, capitalised, still fails it", () => {
    for (const text of ["Call someone about the fence?", "Mark called about the fence?", "Ask Bartholomew about the shed?"]) {
      expect(liveTextProblem(text, policy)).toBe("a capitalised word off the lists");
      expect(() => checkSigned(signedWith(text), policy)).toThrow(/a capitalised word off the lists/);
    }
    // "Call" is a name word too, so "Call Morgan" keeps the row generic rather than guessing.
    expect(waitingText("Call Morgan about the fence?", policy)).toMatchObject({ text: WAITING_GENERIC, held: true });
  });

  test("a configured name or a word only the name lists hold becomes someone, at the start of a line too, never you", () => {
    const cases: [string, string][] = [
      ["Ask Morgan about the fence?", "Ask someone about the fence?"],
      ["Morgan asked about the fence?", "Someone asked about the fence?"],
      ["Ask Morgan Vale's crew about the fence?", "Ask someone's crew about the fence?"],
      ["Ask Harry about the shed?", "Ask someone about the shed?"],
    ];
    for (const [text, out] of cases) {
      expect(waitingText(text, policy)).toEqual({ text: out, held: false, named: true });
      expect(out).not.toMatch(/\byou\b/i);
      const e = exported(text);
      expect(e.row).toBe(out);
      for (const name of ["Morgan", "Vale", "Harry", "Robin", "robin"]) expect(e.json).not.toContain(name);
      expect(() => checkSigned(signedWith(out), policy)).not.toThrow();
    }
  });

  test("a row left with only stand-ins stays generic, and so does a name beside anything else the rules hold", () => {
    for (const text of ["Robin?", "Morgan, Robin?", "Morgan Vale!", "Call Morgan about the $120 invoice?", "Ask Morgan about the zorblaxian shed?", "Ask Morgan about the therapist?"])
      expect(waitingText(text, policy)).toMatchObject({ text: WAITING_GENERIC, held: true });
  });

  // The row shows its excerpt, so the excerpt is what is judged.
  test("a stand-in that opens the line as a vocative keeps the row generic", () => {
    for (const text of ["Morgan, is the packet filed?", "Morgan Vale, is the packet filed?", "Harry: is the packet filed?"]) {
      expect(waitingText(text, policy)).toMatchObject({ text: WAITING_GENERIC, held: true, why: "a stand-in opens the excerpt" });
      expect(standInProblem(namesReplaced(text, policy)!)).toBe("a stand-in opens the excerpt");
    }
  });

  test("a stand-in set off by a dash at the start keeps the row generic; an ordinary subject still goes", () => {
    for (const text of ["Someone - is the packet filed?", "Someone \u2014 is the packet filed?", "Someone\u2014is the packet filed?", "Someone \u2013 is the packet filed?", "Someone's - is it filed?"])
      expect(standInProblem(text)).toBe("a stand-in opens the excerpt");
    for (const text of ["Morgan - is the packet filed?", "Morgan \u2014 is the packet filed?"])
      expect(waitingText(text, policy)).toMatchObject({ text: WAITING_GENERIC, held: true, why: "a stand-in opens the excerpt" });
    expect(standInProblem("Someone left the gate open")).toBeNull();
    expect(waitingText("Morgan left the gate open?", policy)).toEqual({ text: "Someone left the gate open?", held: false, named: true });
  });

  test("more than one stand-in, or stand-ins in more than a third of the excerpt, keeps the row generic", () => {
    for (const text of ["Ask Morgan whether Harry filed the packet?", "Did Morgan ask Harry?"])
      expect(waitingText(text, policy)).toMatchObject({ text: WAITING_GENERIC, held: true, why: "more than one stand-in in the excerpt" });
    for (const text of ["Morgan filed?", "Ask Harry?"])
      expect(waitingText(text, policy)).toMatchObject({ text: WAITING_GENERIC, held: true, why: "stand-ins in more than a third of the excerpt" });
    // Exactly a third is not more than a third: three words with one stand-in still go.
    expect(waitingText("Did Morgan file?", policy)).toEqual({ text: "Did someone file?", held: false, named: true });
    // The excerpt it will show, not the whole text: a card's first line passes although the rest is mostly stand-ins.
    expect(waitingText("Ask Morgan about the fence?\nMorgan asked Harry.", policy, "first-line")).toEqual(
      { text: "Ask someone about the fence?", held: false, named: true });
    // And the other way about: a first line that is mostly stand-ins keeps the row generic, whatever follows it.
    expect(waitingText("Morgan filed?\nAsk about the fence by the shed this weekend.", policy, "first-line"))
      .toMatchObject({ text: WAITING_GENERIC, held: true, why: "stand-ins in more than a third of the excerpt" });
    expect(standInProblem("Is the packet filed?")).toBeNull();
  });

  test("fix round 2: a stand-in that ends the excerpt is held, in either form", () => {
    for (const ex of ["Is it filed someone?", "Is it filed someone", "Is it filed, then someone?!", "Is the folder by the door someone's?", "Is the folder by the door someone\u2019s"])
      expect([ex, standInProblem(ex)]).toEqual([ex, "a stand-in ends the excerpt"]);
    expect(waitingText("Is the packet filed Morgan?", policy)).toEqual({ text: WAITING_GENERIC, held: true, why: "a stand-in ends the excerpt" });
    expect(waitingText("Is the folder by the door Morgan's?", policy)).toEqual({ text: WAITING_GENERIC, held: true, why: "a stand-in ends the excerpt" });
    // Not at the end, or only inside another word: no hold for that.
    expect(standInProblem("Did someone file the packet?")).toBeNull();
    expect(waitingText("Did Morgan file the packet?", policy)).toEqual({ text: "Did someone file the packet?", held: false, named: true });
  });
});

// Fix round of 0.27.6: the link's own records, as a file the way the link writes it (0600, this test's user standing in
// for root). Fix round 2: the reader also wants every directory above the file owned by an accepted owner and not
// writable by group or others, so the copies go under a folder in this user's home (secureTemp), never the shared /tmp.
const OWNERS: ReadonlySet<number> = new Set([0, process.getuid?.() ?? 0]);
const secureBase = (() => {
  for (const cand of [homedir(), join(import.meta.dir, "..", "..", "..")]) {
    let ok = true;
    for (let d = resolve(cand); ; d = dirname(d)) {
      const st = lstatSync(d);
      if (st.isSymbolicLink() || !OWNERS.has(st.uid) || st.mode & 0o022) { ok = false; break; }
      if (dirname(d) === d) break;
    }
    if (ok) return resolve(cand);
  }
  throw new Error("no folder here whose parents only this user or root can write");
})();
const made: string[] = [];
afterAll(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const secureTemp = () => {
  const d = mkdtempSync(join(secureBase, ".link-records-test-"));
  chmodSync(d, 0o700);
  made.push(d);
  return d;
};
// Fix round 1 of 0.28.2: root's copy for one run, the closed projection (feed/core.ts recordsCopy): each record its kind
// and whether it is open, nothing else.
const recordsFile = (messages: Record<string, unknown>, o: { dm?: string | null; mode?: number; run?: string } = {}) => {
  const f = join(secureTemp(), "link-records.json");
  writeFileSync(f, JSON.stringify({ format: 1, run: o.run ?? RUN, dm: o.dm === undefined ? DM : o.dm, messages }));
  chmodSync(f, o.mode ?? 0o600);
  return f;
};
const noticeRecords = (kinds: Record<string, string>, o: Record<string, unknown> = {}) =>
  Object.fromEntries(Object.entries(kinds).map(([id, k]) => [id, { kind: k, open: true, ...o }]));
const read = (f: string, owners = OWNERS, run: string | undefined = RUN) => linkNotices(DM, run, f, owners);
const recorded = (kinds: Record<string, string>, o: { dm?: string | null; mode?: number } = {}) => read(recordsFile(noticeRecords(kinds), o));
// The test-only seam (link-records.ts): the signing path's fixed path, replaced for one call by bun:test's
// mock.module and put back after. Nothing a library caller can import changes them.
// Fix round 3 of 0.27.6: the signing path accepts the link's records only when root owns them and every folder above
// them, so the seam's copy is made root's: directly when this runs as root, otherwise through passwordless sudo (the CI
// runner has it; without it these tests fail, never skip). The copy keeps the file's mode, plus read for all, so this
// test's own user can read it; its folder is a fresh one in a system folder only root can write, root's and writable by no one else.
const asRoot = (args: string[]) => {
  const r = Bun.spawnSync(process.getuid?.() === 0 ? args : ["sudo", "-n", ...args]);
  if (r.exitCode !== 0) throw new Error(`as root: ${args.join(" ")}: ${r.stderr.toString().trim()}`);
  return r.stdout.toString().trim();
};
let rootBase: string | null = null;
let copies = 0;
afterAll(() => { if (rootBase) asRoot(["rm", "-rf", rootBase]); });
function rootCopy(file: string, owner = 0): string {
  if (!rootBase) {
    // The first system folder that root alone owns and can write, every folder above it too (a CI runner's /opt is 0777).
    const rootOnly = (dir: string): boolean => {
      const st = lstatSync(dir);
      return !st.isSymbolicLink() && st.uid === 0 && !(st.mode & 0o022) && (dirname(dir) === dir || rootOnly(dirname(dir)));
    };
    const base = ["/var/lib", "/usr/local", "/opt", "/srv"].find((d) => { try { return rootOnly(d); } catch { return false; } });
    if (!base) throw new Error("no system folder only root can write");
    rootBase = asRoot(["mktemp", "-d", `${base}/link-records-test-XXXXXX`]);
    asRoot(["chmod", "755", rootBase]);
  }
  const d = join(rootBase, String(++copies));
  asRoot(["mkdir", "-m", "755", d]);
  const out = join(d, "link-records.json");
  asRoot(["install", "-o", String(owner), "-g", "0", "-m", ((lstatSync(file).mode & 0o7777) | 0o044).toString(8), file, out]);
  return out;
}
const REAL = { LINK_RECORDS: SEAM.LINK_RECORDS };
async function atRecords<T>(file: string, f: () => T | Promise<T>, owner = 0): Promise<T> {
  const copy = rootCopy(file, owner);
  mock.module("./link-records", () => ({ LINK_RECORDS: copy }));
  try {
    return await f();
  } finally {
    mock.module("./link-records", () => REAL);
  }
}
const v5 = (b: { snapshot: { version: number } }) => {
  if (b.snapshot.version !== 5) throw new Error("not version 5");
  return b.snapshot as Extract<ReturnType<typeof buildSnapshot>["snapshot"], { version: 5 }>;
};

describe("Cain 0.27.6: the link's own notices", () => {
  const kid = keyIdOfPrivate(pk);
  const rowsIn = () => parseWaiting(JSON.stringify({ live: 1, dm: DM, run: RUN, rows: [
    { message: MSG(1), text: null, posted: NOW.getTime() - 3 * 3_600_000, item: null },
    { message: MSG(2), text: "Tidy the shed this weekend?", posted: NOW.getTime() - 4 * 3_600_000, item: null },
  ] }));
  // Rows as the feed hands them in, and apart from them the link's own record of the notice, read by the signing path.
  const built = (kind: string, p = policy) =>
    atRecords(recordsFile(noticeRecords({ [MSG(1)]: kind })), () => v5(buildSnapshotForSigning(PLAIN, p, NOW, null, undefined, null, rowsIn())));
  // Review of 0.27.6: a policy that allows every word of the four lines (and no stems: "card" is one), so only the
  // reservation holds them.
  const loose = { ...makePolicy(readFileSync(TERMS, "utf8"), (() => {
    const c = JSON.parse(readFileSync(CONFIG, "utf8"));
    c.allow_words.push("An", "Arm", "Clear", "Ship", "backups", "key", "page", "to", "see", "card");
    return c;
  })()), stems: /(?!)/ };

  test("round trip: a row the link's records name is built, gated and signed on the exporter's own path", async () => {
    for (const [kind, line] of NOTICE_LINES) {
      const s = await built(kind);
      expect(s.waiting[0].text).toBe(line);
      expect(Object.keys(s.waiting[0]).sort()).toEqual(["item", "link", "posted", "text"]);
      const signed = signGated(gateBuiltForSigning(s, kid, policy), pk, policy);
      expect(await verifySnapshot(signed, await keyList(key.publicEntry))).toBe(true);
      expect((signed as typeof s).waiting[0].text).toBe(line);
    }
  });

  test("fix round 2: the exported builder takes no provenance; only the signing path's builder reads the records", async () => {
    const f = recordsFile(noticeRecords({ [MSG(1)]: "drill" }));
    const forged = new Map([[`https://discord.com/channels/@me/${DM}/${MSG(1)}`, "drill"]]);
    // buildSnapshot and waitingRows ignore anything past their own arguments: the row is generic.
    expect(buildSnapshot.length).toBeLessThanOrEqual(7);
    const plain = v5((buildSnapshot as (...a: unknown[]) => ReturnType<typeof buildSnapshot>)(PLAIN, policy, NOW, null, undefined, null, rowsIn(), forged));
    expect(plain.waiting[0].text).toBe(WAITING_GENERIC);
    expect((waitingRows as (...a: unknown[]) => ReturnType<typeof waitingRows>)(rowsIn(), policy, [], forged).rows[0].text).toBe(WAITING_GENERIC);
    // Even with real records in place at the seam, buildSnapshot reads nothing.
    await atRecords(f, () => expect(v5(buildSnapshot(PLAIN, policy, NOW, null, undefined, null, rowsIn())).waiting[0].text).toBe(WAITING_GENERIC));
    // And the signing path's builder, outside the seam, reads only the real fixed path (none here, or not this DM's).
    expect(v5(buildSnapshotForSigning(PLAIN, policy, NOW, null, undefined, null, rowsIn())).waiting[0].text).toBe(WAITING_GENERIC);
  });

  test("fix round 2: a library caller cannot get a fabricated notice line through the signing gate by any exported entry point", async () => {
    for (const [kind, line] of NOTICE_LINES) {
      // Every builder a caller can reach, given a forged kind where it would take one, and the line then put in by hand.
      const forged = new Map([[`https://discord.com/channels/@me/${DM}/${MSG(1)}`, kind]]);
      const fromPlain = v5((buildSnapshot as (...a: unknown[]) => ReturnType<typeof buildSnapshot>)(PLAIN, loose, NOW, null, undefined, null, rowsIn(), forged));
      const fromSigning = v5(buildSnapshotForSigning(PLAIN, loose, NOW, null, undefined, null, rowsIn()));
      for (const s of [fromPlain, fromSigning]) {
        expect(s.waiting[0].text).toBe(WAITING_GENERIC);
        s.waiting[0].text = line;
        expect(() => signSnapshot(s, pk, loose)).toThrow(/snapshot\.waiting\[0\]: a reserved notice line/);
        expect(() => gateForSigning(s, kid, loose)).toThrow(/a reserved notice line/);
        expect(() => gateBuiltForSigning(s, kid, loose)).toThrow(/a reserved notice line/);
        const json = { ...JSON.parse(JSON.stringify(s)), key_id: kid };
        expect(() => checkSigned(json, loose)).toThrow(/a reserved notice line/);
        expect(() => checkSignedV5(json, loose)).toThrow(/a reserved notice line/);
        expect(() => signGated(Object.freeze(json), pk, loose)).toThrow(/a reserved notice line/);
      }
      // A records file a caller writes anywhere it likes gives the signing path nothing: the path is fixed.
      recordsFile(noticeRecords({ [MSG(1)]: kind }));
      expect(v5(buildSnapshotForSigning(PLAIN, loose, NOW, null, undefined, null, rowsIn())).waiting[0].text).toBe(WAITING_GENERIC);
    }
    // In the source: no exported function takes kinds or a reader's result, and the record of kinds is written in one
    // place, the private builder, which only buildSnapshotForSigning hands a read of the fixed path.
    for (const f of [join(import.meta.dir, "lib.ts"), join(import.meta.dir, "index.ts")]) {
      const src = readFileSync(f, "utf8");
      for (const m of src.matchAll(/^export (?:async )?function (\w+)\(([^)]*)\)/gm)) {
        if (m[1] === "linkNotices" || m[1] === "linkNoticesKey") continue;
        expect([m[1], /RecordedNotices|LinkRead|notices|kinds/i.test(m[2])]).toEqual([m[1], false]);
      }
    }
    const lib = readFileSync(join(import.meta.dir, "lib.ts"), "utf8");
    expect(lib.match(/BUILT_NOTICES\.set\(/g)!.length).toBe(1);
    expect(lib.match(/GATED_NOTICES\.set\(/g)!.length).toBe(1);
    expect(lib.match(/buildWith\(/g)!.length).toBe(3); // its definition, buildSnapshot (null) and buildSnapshotForSigning
    expect(lib).toContain("return buildWith(record, policy, now, revision, source, seen, waitingIn, null);");
    expect(lib).toContain("const read = waitingIn ? linkNotices(waitingIn.dm, waitingIn.run, LINK_RECORDS, ROOT_ONLY) : null;");
    expect(lib).toContain("const ROOT_ONLY: Owners = Object.freeze({ has: (uid: number) => uid === 0 });");
    expect(lib).not.toMatch(/export[^\n]*ROOT_ONLY/);
    const seam = readFileSync(join(import.meta.dir, "link-records.ts"), "utf8");
    expect(seam).toMatch(/^export const LINK_RECORDS = "\/data\/surface-feed\/run\/link-records\.json";$/m);
    expect(seam.match(/^export /gm)!.length).toBe(1);
    expect(REAL.LINK_RECORDS).toBe("/data/surface-feed/run/link-records.json");
  });

  test("fix round 2: end to end, the exporter's main signs a notice row with its fixed line (through the test-only seam)", async () => {
    const dir = secureTemp();
    writeFileSync(join(dir, "surface.key"), key.privatePem);
    writeFileSync(join(dir, "waiting.json"), JSON.stringify({ live: 3, dm: DM, run: RUN, rows: [
      { message: MSG(1), text: null, posted: NOW.getTime() - 3 * 3_600_000, item: null },
      { message: MSG(2), text: null, posted: NOW.getTime() - 4 * 3_600_000, item: null },
    ] }));
    const args = (out: string) => ["--record", PLAIN, "--private-terms", TERMS, "--config", CONFIG, "--key", join(dir, "surface.key"),
      "--made-at", NOW.toISOString(), "--waiting", join(dir, "waiting.json"), "--out", out];
    const run = async (a: string[]) => {
      const e = console.error, l = console.log;
      console.error = () => {};
      console.log = () => {};
      try {
        return await main(a, { fetch, env: {}, sleep: async () => {} });
      } finally {
        console.error = e;
        console.log = l;
      }
    };
    const f = recordsFile(noticeRecords({ [MSG(1)]: "retry" }));
    expect(await atRecords(f, () => run(args(join(dir, "with.json"))))).toBe(0);
    const signed = JSON.parse(readFileSync(join(dir, "with.json"), "utf8"));
    expect(signed.waiting.map((r: { text: string }) => r.text)).toEqual([NOTICE_LINES.get("retry"), WAITING_GENERIC]);
    expect(await verifySnapshot(signed, await keyList(key.publicEntry))).toBe(true);
    // Without the seam, main reads only the real fixed path: the same input signs the generic line.
    expect(await run(args(join(dir, "without.json")))).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, "without.json"), "utf8")).waiting[0].text).toBe(WAITING_GENERIC);
  });

  test("fix round 2: the private report names what the reader gave, and its key changes when a repaired copy brings the lines back", async () => {
    const f = recordsFile(noticeRecords({ [MSG(1)]: "drill" }), { mode: 0o666 });
    const bad = await atRecords(f, () => buildSnapshotForSigning(PLAIN, policy, NOW, null, undefined, null, rowsIn()));
    expect(bad.linkRecords).toBe("refused: link-records.json: mode 0666 lets group or others write");
    expect(v5(bad).waiting[0].text).toBe(WAITING_GENERIC);
    expect(reportText(bad)).toContain("the link's records of its notices and cards: refused: link-records.json: mode 0666 lets group or others write");
    chmodSync(f, 0o600);
    const good = await atRecords(f, () => buildSnapshotForSigning(PLAIN, policy, NOW, null, undefined, null, rowsIn()));
    expect(good.linkRecords).toBe(`read: drill https://discord.com/channels/@me/${DM}/${MSG(1)}`);
    expect(v5(good).waiting[0].text).toBe(NOTICE_LINES.get("drill"));
    expect(reportText(good)).toContain(`the link's records of its notices and cards: read: drill https://discord.com/channels/@me/${DM}/${MSG(1)}`);
    expect(linkNoticesKey(read(f))).not.toBe(bad.linkRecords);
    // Only the signing path's builder sets it, and the report says nothing of records it never read.
    expect(buildSnapshot(PLAIN, policy, NOW, null, undefined, null, rowsIn()).linkRecords).toBeUndefined();
    expect(reportText(buildSnapshot(PLAIN, policy, NOW))).not.toContain("the link's records");
  });

  test("a notice field in the waiting input is never proof: the row stays generic", async () => {
    for (const kind of NOTICE_LINES.keys()) {
      const w = parseWaiting(JSON.stringify({ live: 1, dm: DM, run: RUN, rows: [{ message: MSG(1), text: null, posted: 1, item: null, notice: kind }] }));
      expect(w.rows[0]).toEqual({ message: MSG(1), text: null, posted: 1, item: null });
      expect(v5(build(w)).waiting[0].text).toBe(WAITING_GENERIC);
    }
    // The record is by message id: another message's record gives this row nothing.
    const w = parseWaiting(JSON.stringify({ live: 1, dm: DM, run: RUN, rows: [{ message: MSG(1), text: null, posted: 1, item: null }] }));
    const b = await atRecords(recordsFile(noticeRecords({ [MSG(9)]: "drill" })), () => buildSnapshotForSigning(PLAIN, policy, NOW, null, undefined, null, w));
    expect(v5(b).waiting[0].text).toBe(WAITING_GENERIC);
  });

  test("fix round 1 of 0.28.2: a record root marked not open gets the generic line, and the copy carries no times to judge", async () => {
    const w = parseWaiting(JSON.stringify({ live: 1, dm: DM, run: RUN, rows: [{ message: MSG(1), text: null, posted: 1, item: null }] }));
    const shut = recordsFile(noticeRecords({ [MSG(1)]: "drill" }, { open: false }));
    expect(read(shut)).toEqual({ notices: new Map(), why: null });
    expect(v5(await atRecords(shut, () => buildSnapshotForSigning(PLAIN, policy, NOW, null, undefined, null, w))).waiting[0].text).toBe(WAITING_GENERIC);
    // Root judges openness for the run (listedInNeedsYou at its clock); a copy carrying any field of the link's own, a
    // time included, is outside the closed shape and refused whole.
    for (const o of [{ expires: 1 }, { until: 9e15 }, { buttons: true }, { question: "drill:x" }, { labels: ["Arm"] }, { open: 1 }, { open: "true" }]) {
      const f = recordsFile(noticeRecords({ [MSG(1)]: "drill" }, o));
      expect(read(f)).toEqual({ notices: null, why: "link-records.json: a record outside the copy's closed shape" });
      expect(v5(await atRecords(f, () => buildSnapshotForSigning(PLAIN, policy, NOW, null, undefined, null, w))).waiting[0].text).toBe(WAITING_GENERIC);
    }
  });

  test("fix round 3: nothing the signing modules export can make the signing path accept records root doesn't own", async () => {
    const w = parseWaiting(JSON.stringify({ live: 1, dm: DM, run: RUN, rows: [{ message: MSG(1), text: null, posted: 1, item: null }] }));
    const f = recordsFile(noticeRecords({ [MSG(1)]: "drill" }));
    const uid = 65534;
    // Root's own copy is read.
    expect(v5(await atRecords(f, () => buildSnapshotForSigning(PLAIN, policy, NOW, null, undefined, null, w))).waiting[0].text).toBe(NOTICE_LINES.get("drill"));
    // Every export of the signing modules: a rebinding throws, and every exported set or map gets the uid added.
    const LIB = await import("./lib");
    const INDEX = await import("./index");
    const RECORDS = await import("./link-records");
    for (const ns of [LIB, INDEX, RECORDS, SEAM] as Record<string, unknown>[]) {
      for (const k of Object.keys(ns)) {
        expect(() => { Reflect.set(ns, k, { has: () => true }) || (() => { throw new Error("read-only"); })(); }).toThrow();
        const v = ns[k];
        if (v instanceof Set) { try { v.add(uid); } catch {} }
        if (v instanceof Map) { try { v.set(uid, uid); } catch {} }
      }
    }
    // With those sets widened, a copy owned by another user is still refused, by its owner, and its row is generic.
    const b = await atRecords(f, () => buildSnapshotForSigning(PLAIN, policy, NOW, null, undefined, null, w), uid);
    expect(b.linkRecords).toBe(`refused: link-records.json: owner ${uid} not accepted`);
    expect(v5(b).waiting[0].text).toBe(WAITING_GENERIC);
    // Even with every Set in the process answering yes, the owner rule holds: it is no Set.
    const has = Set.prototype.has;
    Set.prototype.has = () => true;
    let why: string | undefined;
    try {
      why = (await atRecords(f, () => buildSnapshotForSigning(PLAIN, policy, NOW, null, undefined, null, w), uid)).linkRecords;
    } finally {
      Set.prototype.has = has;
    }
    expect(why).toBe(`refused: link-records.json: owner ${uid} not accepted`);
    for (const ns of [LIB, INDEX, RECORDS] as Record<string, unknown>[])
      for (const v of Object.values(ns)) { if (v instanceof Set) v.delete(uid); if (v instanceof Map) v.delete(uid); }
  });

  test("the four lines are reserved: under a policy that allows their words, a text matching one exactly is generic at export and refused at signing", () => {
    for (const line of NOTICE_LINES.values()) {
      expect(liveTextProblem(line, loose)).toBeNull();
      expect(waitingText(line, loose)).toEqual({ text: WAITING_GENERIC, held: true, why: RESERVED });
      const b = buildSnapshot(PLAIN, loose, NOW, null, undefined, null, input([{ message: MSG(1), text: line, posted: NOW.getTime() - 3 * 3_600_000, item: null }]));
      expect(v5(b).waiting[0].text).toBe(WAITING_GENERIC);
      // Put back by hand, every signing path refuses it.
      const forged = structuredClone(v5(b));
      forged.waiting[0].text = line;
      expect(() => signSnapshot(forged, pk, loose)).toThrow(/snapshot\.waiting\[0\]: a reserved notice line/);
      expect(() => gateForSigning(forged, kid, loose)).toThrow(/a reserved notice line/);
      expect(() => gateBuiltForSigning(forged, kid, loose)).toThrow(/a reserved notice line/);
      const json = JSON.parse(JSON.stringify(forged));
      json.key_id = kid;
      expect(() => checkSigned(json, loose)).toThrow(/a reserved notice line/);
    }
  });

  test("a recorded line passes only on its own row, through the exporter's own path, as its own kind", async () => {
    for (const [kind, line] of NOTICE_LINES) {
      const s = await built(kind, loose);
      // Every public entry point refuses it, even on the very snapshot the exporter built.
      expect(() => signSnapshot(s, pk, loose)).toThrow(/snapshot\.waiting\[0\]: a reserved notice line/);
      expect(() => gateForSigning(s, kid, loose)).toThrow(/snapshot\.waiting\[0\]: /);
      const json = JSON.parse(JSON.stringify(signGated(gateBuiltForSigning(s, kid, loose), pk, loose)));
      delete json.sig;
      expect(() => checkSigned(json, loose)).toThrow(/snapshot\.waiting\[0\]: /);
      expect(() => checkSignedV5(json, loose)).toThrow(/snapshot\.waiting\[0\]: /);
      // A copy of the built snapshot is not the object the exporter recorded: no provenance.
      expect(() => gateBuiltForSigning(structuredClone(s), kid, loose)).toThrow(/snapshot\.waiting\[0\]: /);
      // The other row given the line: only the recorded row's link carries the kind.
      const other = await built(kind, loose);
      other.waiting[1] = { ...other.waiting[1], text: line };
      expect(() => gateBuiltForSigning(other, kid, loose)).toThrow(/snapshot\.waiting\[1\]: a reserved notice line/);
      // Another kind's line on the recorded row passes nothing either.
      for (const [k, l] of NOTICE_LINES) {
        if (k === kind) continue;
        const swapped = await built(kind, loose);
        swapped.waiting[0] = { ...swapped.waiting[0], text: l };
        expect(() => gateBuiltForSigning(swapped, kid, loose)).toThrow(/snapshot\.waiting\[0\]: a reserved notice line/);
      }
    }
  });

  test("the link's records give only the four kinds, by question prefix, bound to the waiting feed's DM", () => {
    expect(recorded({ [MSG(1)]: "drill", [MSG(2)]: "drill-page", [MSG(3)]: "rotation", [MSG(4)]: "retry" })).toEqual({ why: null, notices: new Map([
      [`https://discord.com/channels/@me/${DM}/${MSG(1)}`, "drill"], [`https://discord.com/channels/@me/${DM}/${MSG(2)}`, "drill-page"],
      [`https://discord.com/channels/@me/${DM}/${MSG(3)}`, "rotation"], [`https://discord.com/channels/@me/${DM}/${MSG(4)}`, "retry"]]) });
    // Fix round 1 of 0.28.2: a kind off the fixed list refuses the whole copy; the held kinds are read as themselves.
    for (const kind of ["constructor", "__proto__", "toString", "stop", "", "card", "notice"])
      expect(recorded({ [MSG(1)]: kind })).toEqual({ notices: null, why: "link-records.json: a record outside the copy's closed shape" });
    expect(recorded({ [MSG(1)]: "calendar", [MSG(2)]: "ask", [MSG(3)]: "ship" }).notices).toEqual(new Map([
      [`https://discord.com/channels/@me/${DM}/${MSG(1)}`, "calendar"], [`https://discord.com/channels/@me/${DM}/${MSG(2)}`, "ask"],
      [`https://discord.com/channels/@me/${DM}/${MSG(3)}`, "ship"]]));
    // Records for another DM give nothing; nor do records with none, or none at all.
    expect(recorded({ [MSG(1)]: "drill" }, { dm: "100000000000000009" })).toEqual({ notices: null, why: "link-records.json: DM mismatch" });
    expect(recorded({ [MSG(1)]: "drill" }, { dm: null })).toEqual({ notices: null, why: "link-records.json: DM mismatch" });
    expect(read(join(secureTemp(), "link-records.json"))).toEqual({ notices: null, why: "link-records.json: missing" });
  });

  test("fix round: a waiting message id that the records don't list as a notice gets no fixed line", async () => {
    const w = parseWaiting(JSON.stringify({ live: 1, dm: DM, run: RUN, rows: [
      { message: MSG(1), text: null, posted: NOW.getTime() - 3 * 3_600_000, item: null },
      { message: MSG(2), text: null, posted: NOW.getTime() - 4 * 3_600_000, item: null },
    ] }));
    const f = recordsFile({ ...noticeRecords({ [MSG(1)]: "drill" }), [MSG(2)]: { kind: "ask", open: true } });
    const b = await atRecords(f, () => buildSnapshotForSigning(PLAIN, policy, NOW, null, undefined, null, w));
    // Cain 0.28.2: the ask's held row shows the ask's plain line, never the notice its question names.
    expect(v5(b).waiting.map((r) => r.text)).toEqual([NOTICE_LINES.get("drill"), HELD_LINES.get("ask")]);
  });

  test("fix round 2: each refusal says why: owner, mode, a link, hard links, a loose or foreign parent, DM, parse, size, unreadable", () => {
    for (const mode of [0o620, 0o602, 0o660, 0o666])
      expect(recorded({ [MSG(1)]: "drill" }, { mode }).why).toBe(`link-records.json: mode ${mode.toString(8).padStart(4, "0")} lets group or others write`);
    // Owned by someone the reader doesn't accept (the file, then its folder).
    const f0 = recordsFile(noticeRecords({ [MSG(1)]: "drill" }));
    expect(read(f0, new Set([4242424]))).toMatchObject({ notices: null, why: expect.stringMatching(/owner \d+ not accepted$/) });
    if (process.getuid?.() === 0) {
      chownSync(f0, 4242424, 4242424);
      expect(read(f0)).toEqual({ notices: null, why: "link-records.json: owner 4242424 not accepted" });
    }
    // A link to a good file is not the file.
    const good = recordsFile(noticeRecords({ [MSG(1)]: "drill" }));
    const linked = join(secureTemp(), "link-records.json");
    symlinkSync(good, linked);
    expect(read(good).notices!.size).toBe(1);
    expect(read(linked)).toEqual({ notices: null, why: "link-records.json: a link, not the file" });
    // A second hard link to it: another name could be swapped in or kept, so refused.
    const hard = recordsFile(noticeRecords({ [MSG(1)]: "drill" }));
    linkSync(hard, join(secureTemp(), "elsewhere.json"));
    expect(read(hard)).toEqual({ notices: null, why: "link-records.json: 2 hard links" });
    // A folder above it writable by group or others, or a link in its place.
    const loose = recordsFile(noticeRecords({ [MSG(1)]: "drill" }));
    chmodSync(dirname(loose), 0o770);
    expect(read(loose).why).toBe(`a parent directory: ${dirname(loose)}: mode 0770 lets group or others write`);
    chmodSync(dirname(loose), 0o757);
    expect(read(loose).why).toBe(`a parent directory: ${dirname(loose)}: mode 0757 lets group or others write`);
    chmodSync(dirname(loose), 0o755);
    expect(read(loose).notices!.size).toBe(1);
    const via = join(secureTemp(), "via");
    symlinkSync(dirname(loose), via);
    expect(read(join(via, "link-records.json")).why).toBe(`a parent directory: ${via}: a link, not a directory`);
    // The shared /tmp is writable by everyone: a copy under it is refused whatever its own mode.
    const shared = join(mkdtempSync(join(tmpdir(), "link-records-")), "link-records.json");
    writeFileSync(shared, JSON.stringify({ format: 1, run: RUN, dm: DM, messages: noticeRecords({ [MSG(1)]: "drill" }) }));
    chmodSync(shared, 0o600);
    expect(read(shared).why).toMatch(/^a parent directory: .*: mode \d{4} lets group or others write$|^a parent directory: .*: owner \d+ not accepted$/);
    // Not JSON, or not the link's records.
    const junk = recordsFile({});
    writeFileSync(junk, "{");
    expect(read(junk)).toEqual({ notices: null, why: "link-records.json: parse error" });
    writeFileSync(junk, "[]");
    expect(read(junk)).toEqual({ notices: null, why: "link-records.json: parse error (not root's copy of the link's records)" });
    // The link's own records, as the link writes them, are not the copy: refused whole, words and all.
    writeFileSync(junk, JSON.stringify({ dm: DM, saveGen: 1, cards: {}, messages: { [MSG(1)]: { kind: "notice", question: "drill:x", buttons: true, until: 9e15 } } }));
    expect(read(junk).why).toBe("link-records.json: parse error (not root's copy of the link's records)");
    // A folder where the file should be.
    const d = join(secureTemp(), "link-records.json");
    mkdirSync(d, { mode: 0o700 });
    expect(read(d).why).toMatch(/^link-records\.json: (not a plain file|unreadable)/);
    // Built from loose records, the notice row is generic.
    expect(recorded({ [MSG(1)]: "drill" }, { mode: 0o666 }).notices).toBeNull();
  });

  test("fix round 1 of 0.28.2: exactly the one file, bound to the waiting file's run; a stray .2 is ignored; an oversized copy is refused unread", async () => {
    // A ".2" beside it is never read, whatever it holds or however loose it is, and never named in a refusal.
    const f = recordsFile(noticeRecords({ [MSG(1)]: "drill" }));
    writeFileSync(`${f}.2`, JSON.stringify({ format: 1, run: RUN, dm: "100000000000000009", messages: noticeRecords({ [MSG(1)]: "retry" }) }));
    chmodSync(`${f}.2`, 0o666);
    expect(read(f)).toEqual({ why: null, notices: new Map([[`https://discord.com/channels/@me/${DM}/${MSG(1)}`, "drill"]]) });
    // With the file itself gone, the .2 doesn't stand in for it.
    rmSync(f);
    expect(read(f)).toEqual({ notices: null, why: "link-records.json: missing" });
    // The run: a copy from another run, or a waiting file that names none, gives nothing.
    const g = recordsFile(noticeRecords({ [MSG(1)]: "drill" }), { run: "f".repeat(32) });
    expect(read(g)).toEqual({ notices: null, why: "link-records.json: from another run" });
    expect(linkNotices(DM, undefined, recordsFile(noticeRecords({ [MSG(1)]: "drill" })), OWNERS)).toEqual({ notices: null, why: "the waiting file names no run" });
    const unbound = parseWaiting(JSON.stringify({ live: 1, dm: DM, rows: [{ message: MSG(1), text: null, posted: 1, item: null }] }));
    const b = await atRecords(recordsFile(noticeRecords({ [MSG(1)]: "drill" })), () => buildSnapshotForSigning(PLAIN, policy, NOW, null, undefined, null, unbound));
    expect([b.linkRecords, v5(b).waiting[0].text]).toEqual(["refused: the waiting file names no run", WAITING_GENERIC]);
    expect(() => parseWaiting(JSON.stringify({ live: 1, dm: DM, run: "x", rows: [] }))).toThrow(/run is not a run id/);
    // Over 8 MiB: refused before it is parsed, even when it would parse.
    const big = recordsFile(noticeRecords({ [MSG(1)]: "drill" }));
    const v = JSON.parse(readFileSync(big, "utf8"));
    writeFileSync(big, JSON.stringify({ ...v, pad: "x".repeat(8 << 20) }));
    chmodSync(big, 0o644);
    expect(read(big).why).toMatch(/^link-records\.json: size \d+ over 8 MiB$/);
  });
});

describe("review of 0.27.6: the name step", () => {
  test("the original text meets every rule but the name ones before a name is replaced; both checks still run on the result", () => {
    for (const text of [
      "Ask Morgan about Juniper?",             // a private term beside a name
      "Ask Morgan-Juniper about the shed?",    // a private term joined to a name: one token, gone whole by the name step
      "Ask morgan-zorblax about the shed?",    // a word off the lists joined to a name
      "Did Morgan pay the $120 invoice?",
      "Ask Morgan about the lawyer?",
      "Ask Morgan about it? #private",
    ]) {
      expect(nonNameProblem(text, policy)).not.toBeNull();
      expect(waitingText(text, policy)).toMatchObject({ text: WAITING_GENERIC, held: true });
    }
    // An overlapping match: a private term that spans a name and the word after it.
    const p = makePolicy("Juniper\nmorgan fence\n", JSON.parse(readFileSync(CONFIG, "utf8")));
    expect(nonNameProblem("Ask Morgan Fence about the shed?", p)).not.toBeNull();
    expect(waitingText("Ask Morgan Fence about the shed?", p)).toMatchObject({ text: WAITING_GENERIC, held: true });
    expect(waitingText("Ask Morgan about the fence?", p)).toEqual({ text: "Ask someone about the fence?", held: false, named: true });
    expect(nonNameProblem("Ask morgan about the fence?", policy)).toBeNull();
  });

  test("a stand-in set off as a vocative anywhere keeps the row generic", () => {
    for (const text of ["Is the packet filed, Morgan?", "Thanks, Morgan - is it filed?", "Thanks, Morgan \u2014 is it filed?", "Is it filed, Morgan."]) {
      expect(waitingText(text, policy)).toMatchObject({ text: WAITING_GENERIC, held: true, why: "a stand-in set off as a vocative" });
    }
    expect(standInProblem("Is the packet filed, someone?")).toBe("a stand-in set off as a vocative");
    expect(standInProblem("Thanks, someone - is it filed?")).toBe("a stand-in set off as a vocative");
    // A stand-in that is the subject or object stays.
    expect(standInProblem("Did someone file the packet, or not?")).toBeNull();
    expect(waitingText("When the shed is done, ask Morgan about the fence?", policy)).toEqual(
      { text: "When the shed is done, ask someone about the fence?", held: false, named: true });
  });

  test("a configured part that is also a common word is not replaced on its own: the row stays generic", () => {
    const p = makePolicy(readFileSync(TERMS, "utf8"), { ...JSON.parse(readFileSync(CONFIG, "utf8")), owner_names: ["Tamsin"], names: ["Morgan Rose"] });
    for (const text of ["Tidy the shed with Rose?", "Ask Rose about the fence?", "Did rose file the packet?"]) {
      expect(namesReplaced(text, p)).toBeNull();
      expect(waitingText(text, p)).toMatchObject({ text: WAITING_GENERIC, held: true });
    }
    // Written out with a part that isn't common, it is the name.
    expect(waitingText("Ask Morgan Rose about the fence?", p)).toEqual({ text: "Ask someone about the fence?", held: false, named: true });
    expect(waitingText("Ask Morgan about the fence?", p)).toEqual({ text: "Ask someone about the fence?", held: false, named: true });
    // The owner's own name: someone, never you.
    expect(waitingText("Ask Tamsin about the fence?", p)).toEqual({ text: "Ask someone about the fence?", held: false, named: true });
    // Robin (the fixture owner) is a common word too: alone, generic.
    for (const text of ["Ask Robin about the fence?", "Ask robin about the fence?", "Robin, is the packet filed?"])
      expect(waitingText(text, policy)).toMatchObject({ text: WAITING_GENERIC, held: true });
  });

  test("a stand-in after a sentence's end or a line break is capitalised, and the checks run again on that", () => {
    expect(namesReplaced("The shed is done. Morgan asked about the fence?", policy)).toBe("The shed is done. Someone asked about the fence?");
    expect(namesReplaced("Is the shed done? Morgan asked.", policy)).toBe("Is the shed done? Someone asked.");
    expect(namesReplaced("Shed done!\nMorgan asked about the fence?", policy)).toBe("Shed done!\nSomeone asked about the fence?");
    expect(namesReplaced("Ask Morgan about the fence?", policy)).toBe("Ask someone about the fence?");
    expect(waitingText("The shed is done. Morgan asked about the fence?", policy)).toEqual(
      { text: "The shed is done. Someone asked about the fence?", held: false, named: true });
    expect(waitingText("Shed done!\nMorgan asked about the fence?", policy, "first-line")).toEqual({ text: "Shed done!", held: false, named: true });
  });

  test("fix round: a common-word part is replaced only inside an exact match for one configured full name", () => {
    const p = makePolicy(readFileSync(TERMS, "utf8"), { ...JSON.parse(readFileSync(CONFIG, "utf8")), names: ["Will Smith", "Zach Jones"] });
    expect(namesReplaced("Will Zach sign the packet?", p)).toBeNull();
    expect(waitingText("Will Zach sign the packet?", p)).toMatchObject({ text: WAITING_GENERIC, held: true });
    expect(waitingText("Ask Zach about the fence?", p)).toEqual({ text: "Ask someone about the fence?", held: false, named: true });
    const q = makePolicy(readFileSync(TERMS, "utf8"), { ...JSON.parse(readFileSync(CONFIG, "utf8")), names: ["Morgan Rose", "Zach Jones"] });
    expect(waitingText("Ask Morgan Rose about the fence?", q)).toEqual({ text: "Ask someone about the fence?", held: false, named: true });
    for (const text of ["Ask Zach Rose about the fence?", "Ask Rose Morgan about the fence?", "Ask Rose about the fence?"])
      expect(namesReplaced(text, q)).toBeNull();
    // Rebuild: the limit the changelog states, pinned. A listed name that is also a common word, opening a sentence,
    // is capitalised as written, so the row stays generic (it fails safe; the rule is not loosened).
    for (const text of ["Will you ask the plumber?", "Done. Will you ask the plumber?"])
      expect(waitingText(text, p)).toMatchObject({ text: WAITING_GENERIC, held: true });
  });

  test("fix round: a vocative that opens a later sentence keeps the row generic", () => {
    expect(standInProblem("Done. Someone, is it filed?")).toBe("a stand-in opens a sentence as a vocative");
    for (const text of ["Done. Morgan, is it filed?", "Done! Morgan - is it filed?", "Is the shed done? Morgan: is it filed?"])
      expect(waitingText(text, policy)).toMatchObject({ text: WAITING_GENERIC, held: true, why: "a stand-in opens a sentence as a vocative" });
    expect(waitingText("The shed is done. Morgan asked about the fence?", policy)).toMatchObject({ held: false, named: true });
  });

  test("rebuild: a vocative stand-in after a stop with no space, or after a line break, keeps the row generic", () => {
    for (const ex of ["Done.Someone, is it filed?", "Done!Someone - is it filed?", "Done Someone, is it filed?", "Done Someone: is it filed?"])
      expect(standInProblem(ex)).toBe("a stand-in opens a sentence as a vocative");
    for (const text of ["Done.Morgan, is it filed?", "Done\nMorgan, is it filed?", "Is the shed done?\nMorgan - is it filed?"])
      expect(waitingText(text, policy)).toMatchObject({ text: WAITING_GENERIC, held: true });
    // A stand-in that isn't set off still reads as a person, and passes.
    expect(standInProblem("Did someone file the packet?")).toBeNull();
    expect(waitingText("Done.\nMorgan asked about the fence?", policy)).toMatchObject({ held: false, named: true });
  });

  test("fix round: a name run starts and extends only on capitalised tokens; lower-case will or may beside a name doesn't make the row generic", () => {
    const c = JSON.parse(readFileSync(CONFIG, "utf8"));
    const p = makePolicy(readFileSync(TERMS, "utf8"), { ...c, allow_words: [...c.allow_words, "will", "may"] });
    expect(waitingText("Morgan will sign the packet?", p)).toEqual({ text: "Someone will sign the packet?", held: false, named: true });
    expect(waitingText("Ask Morgan if the shed will be done?", p)).toEqual({ text: "Ask someone if the shed will be done?", held: false, named: true });
    // "may" is a month word too, which the unchanged gate judges on its own; the name step itself still replaces the name.
    expect(namesReplaced("Morgan may sign the packet?", p)).toBe("Someone may sign the packet?");
    expect(waitingText("Will Morgan sign the packet?", p)).toEqual({ text: "Will someone sign the packet?", held: false, named: true });
    expect(waitingText("Ask morgan will sign the packet?", p)).toMatchObject({ text: WAITING_GENERIC, held: true });
  });

  test("fix round: the original-text check is liveTextProblem's rule list without its name rules, so a rule added there applies to the original", () => {
    const text = "Ask Morgan about the fence?";
    expect(waitingText(text, policy)).toEqual({ text: "Ask someone about the fence?", held: false, named: true });
    const rule = { why: "a test rule", test: (t: string) => /Morgan/.test(t) };
    LIVE_RULES.push(rule);
    try {
      expect(liveTextProblem("Morgan", policy)).toBe("a configured name");
      expect(nonNameProblem(text, policy)).toBe("a test rule");
      expect(waitingText(text, policy)).toEqual({ text: WAITING_GENERIC, held: true, why: "a test rule" });
    } finally {
      LIVE_RULES.splice(LIVE_RULES.indexOf(rule), 1);
    }
    expect(waitingText(text, policy)).toMatchObject({ held: false });
  });
});
