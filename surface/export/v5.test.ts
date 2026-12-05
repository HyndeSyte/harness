// Snapshot version 5 (shared/v5.ts; surface/README.md, Needs you, live): what waits on the owner's tap in
// Discord, as the Cain App's feed hands it in (--waiting). Its rows, the privacy filter on their text, the
// shape every reader checks, the signer's run-time gate, the command line, and the Worker's order at one
// record revision.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonical, READ_VERSIONS, SCHEMA_V5, wellFormed } from "../shared/canonical";
import { keyList, snapshotId, verifySnapshot } from "../shared/snapshot";
import { SIGNED_FIELDS_V5, WAITING_GENERIC } from "../shared/v5";
import { compareAndWrite, type Stored } from "../worker/src/worker";
import { buildSnapshot, checkSigned, makeKeyPair, makePolicy, parseWaiting, privateKey, signSnapshot, waitingText, type WaitingInput } from "./lib";
import { main } from "./index";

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
      expect(waitingText(held, policy)).toEqual({ text: WAITING_GENERIC, held: true });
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
    expect([SCHEMA_V5.version, Array.from(fp, (b) => b.toString(16).padStart(2, "0")).join("").slice(0, 16)]).toEqual([5, "897ba01745063d00"]);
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
    expect([five.version, five.waiting.length, five.live, four.version, "waiting" in four]).toEqual([5, 1, 7, 4, false]);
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
    // Version 4 at the same revision, after version 5, keeps today's rule: a conflict.
    expect((await compareAndWrite(state, await stored(null), [kid])).result).toBe("conflict");
  });
});
