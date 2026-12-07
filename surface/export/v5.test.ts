// Snapshot version 5 (shared/v5.ts; surface/README.md, Needs you, live): what waits on the owner's tap in
// Discord, as the Cain App's feed hands it in (--waiting). Its rows, the privacy filter on their text, the
// shape every reader checks, the signer's run-time gate, the command line, and the Worker's order at one
// record revision.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { sign } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonical, READ_VERSIONS, SCHEMA_V5, signedBytes, toBase64, waitingMoreOf, wellFormed } from "../shared/canonical";
import { keyList, snapshotId, verifySnapshot } from "../shared/snapshot";
import { DOWNGRADE as V5_DOWNGRADE, NOTICE_LINES, REFUSED_409, REFUSED_DOWNGRADE, SIGNED_FIELDS_V5, WAITING_GENERIC, WAITING_MAX, WAITING_TEXT_MAX } from "../shared/v5";
import { compareAndWrite, DOWNGRADE, type Stored } from "../worker/src/worker";
import { buildSnapshot, checkSigned, checkSignedV5, gateBuiltForSigning, gateForSigning, keyIdOfPrivate, liveExcerpt, liveTextProblem, makeKeyPair, namesReplaced, makePolicy, parseWaiting, privateKey, signGated, signSnapshot, standInProblem, waitingText, type WaitingInput } from "./lib";
import { main, reportText, upload } from "./index";

const FIX = join(import.meta.dir, "fixtures");
const PLAIN = join(FIX, "plain");
const TERMS = join(FIX, "private-terms.txt");
const CONFIG = join(FIX, "exporter.json");
const NOW = new Date("2026-12-03T12:00:00Z");
const policy = makePolicy(readFileSync(TERMS, "utf8"), JSON.parse(readFileSync(CONFIG, "utf8")));
const key = makeKeyPair();
const pk = privateKey(key.privatePem);
const DM = "100000000000000001";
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
      // The owner's own name: someone, not you.
      ["Ask robin about the fence?", "Ask someone about the fence?"],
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
    for (const text of ["Robin, is the packet filed?", "Morgan, is the packet filed?", "Morgan Vale, is the packet filed?", "Harry: is the packet filed?"]) {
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
});

describe("Cain 0.27.6: the link's own notices", () => {
  const kid = keyIdOfPrivate(pk);
  // Rows the link recorded, as the feed hands them in: a notice row of the given kind, and an ordinary ask beside it.
  const built = (kind: string) => {
    const b = build(parseWaiting(JSON.stringify({ live: 1, dm: DM, rows: [
      { message: MSG(1), text: null, posted: at("2026-12-03T09:00:00Z"), item: null, notice: kind },
      { message: MSG(2), text: "Tidy the shed this weekend?", posted: at("2026-12-03T08:00:00Z"), item: null },
    ] })));
    if (b.snapshot.version !== 5) throw new Error("not version 5");
    return b.snapshot;
  };

  test("round trip: a recorded drill or retry row is built, gated and signed on the exporter's own path", async () => {
    for (const [kind, line] of NOTICE_LINES) {
      expect(waitingText(null, policy, undefined, kind)).toEqual({ text: line, held: false, notice: kind });
      const s = built(kind);
      expect(s.waiting[0].text).toBe(line);
      expect(Object.keys(s.waiting[0]).sort()).toEqual(["item", "link", "posted", "text"]);
      const signed = signGated(gateBuiltForSigning(s, kid, policy), pk, policy);
      expect(await verifySnapshot(signed, await keyList(key.publicEntry))).toBe(true);
      expect((signed as typeof s).waiting[0].text).toBe(line);
    }
  });

  test("the same fixed text on a row without the kind goes through the ordinary gate, which refuses it", () => {
    for (const [kind, line] of NOTICE_LINES) {
      const s = built(kind);
      // Every public entry point applies the ordinary rules, even to the very snapshot the exporter built.
      expect(() => signSnapshot(s, pk, policy)).toThrow(/snapshot\.waiting\[0\]: /);
      expect(() => gateForSigning(s, kid, policy)).toThrow(/snapshot\.waiting\[0\]: /);
      const json = JSON.parse(JSON.stringify(signGated(gateBuiltForSigning(s, kid, policy), pk, policy)));
      delete json.sig;
      expect(() => checkSigned(json, policy)).toThrow(/snapshot\.waiting\[0\]: /);
      expect(() => checkSignedV5(json, policy)).toThrow(/snapshot\.waiting\[0\]: /);
      // A copy of the built snapshot is not the object the exporter recorded: no provenance.
      expect(() => gateBuiltForSigning(structuredClone(s), kid, policy)).toThrow(/snapshot\.waiting\[0\]: /);
      // The other row of that snapshot given the fixed line: only the recorded row's link carries the kind.
      const other = built(kind);
      other.waiting[1] = { ...other.waiting[1], text: line };
      expect(() => gateBuiltForSigning(other, kid, policy)).toThrow(/snapshot\.waiting\[1\]: /);
      // Another kind's line on the recorded row passes nothing either.
      for (const [k, l] of NOTICE_LINES) {
        if (k === kind) continue;
        const swapped = built(kind);
        swapped.waiting[0] = { ...swapped.waiting[0], text: l };
        expect(() => gateBuiltForSigning(swapped, kid, policy)).toThrow(/snapshot\.waiting\[0\]: /);
      }
    }
  });

  test("ordinary text that reads like a fixed line gets no bypass: it goes through the gate like any other", () => {
    for (const line of NOTICE_LINES.values()) {
      expect(waitingText(line, policy)).toMatchObject({ text: WAITING_GENERIC, held: true });
      const b = build(input([{ message: MSG(1), text: line, posted: at("2026-12-03T09:00:00Z"), item: null }]));
      if (b.snapshot.version !== 5) throw new Error("not version 5");
      expect(b.snapshot.waiting[0].text).toBe(WAITING_GENERIC);
      expect(() => signSnapshot(b.snapshot, pk, policy)).not.toThrow();
    }
  });

  test("the lookup is by own key: an inherited name is no notice kind", () => {
    for (const kind of ["constructor", "__proto__", "toString", "hasOwnProperty", "rotation:abc", ""]) {
      expect(waitingText(null, policy, undefined, kind)).toMatchObject({ text: WAITING_GENERIC, held: true });
      expect(() => parseWaiting(JSON.stringify({ live: 1, dm: DM, rows: [{ message: MSG(1), text: null, posted: 1, item: null, notice: kind }] }))).toThrow(/notice kinds/);
    }
  });
});
