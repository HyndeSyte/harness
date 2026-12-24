// Snapshot version 7 (shared/v7.ts; the talk-on-site spec): version 6 plus the sealed conversation he has with
// Cain from the site, as the link wrote it in its site file (`talk`). Built only when the site file's talk is
// set (else version 6 exactly as before), copied as sealed (sealed bytes pass no word filter), its oldest
// entries dropped past TALK_MAX_BYTES, checked by the signer's gate, signed over SIGNED_FIELDS_V7, and still
// opened by a device after the round trip.
import "../../cain/tests/own-git.ts";
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { keyList } from "../shared/snapshot";
import { makeBoxPair, newContentKey, openEntry, rawOf, sealEntry, type Entry, type Talk } from "../shared/talk";
import { type SiteFile } from "../shared/v6";
import { SIGNED_FIELDS_V7 } from "../shared/v7";
import { signedBytesOf as signedBytesAny } from "../shared/canonical";
import { verifyVerdict as verifyVerdictAny } from "../shared/snapshot";
import { DOWNGRADE_V7 as WORKER_DOWNGRADE_V7 } from "../worker/src/worker";
import {
  buildSnapshot,
  checkSigned,
  DOWNGRADE_V7,
  makeKeyPair,
  makePolicy,
  parseSite,
  privateKey,
  signSnapshot,
  TALK_MAX_BYTES,
  talkWithin,
  type WaitingInput,
} from "./lib";
import { main } from "./index";

const FIX = join(import.meta.dir, "fixtures");
const PLAIN = join(FIX, "plain");
const TERMS = join(FIX, "private-terms.txt");
const CONFIG = join(FIX, "exporter.json");
const NOW = new Date("2026-12-09T12:00:00Z");
const policy = makePolicy(readFileSync(TERMS, "utf8"), JSON.parse(readFileSync(CONFIG, "utf8")));
const key = makeKeyPair();
const pk = privateKey(key.privatePem);
const DM = "100000000000000001";
const MSG = (n: number) => String(200000000000000000n + BigInt(n));
const DEV = "00000000000000a1";
const site = (talk: Talk | null, o: Partial<SiteFile> = {}): SiteFile => ({ v: 1, seq: 3, offers: {}, answers: [], devices: [{ id: DEV, label: "Chrome on Windows" }], pending: null, talk, ...o });
const input = (s?: SiteFile): WaitingInput => ({ live: 7, dm: DM, rows: [{ message: MSG(1), text: "Is the packet filed?", posted: Date.parse("2026-12-09T09:00:00Z"), item: null }], ...(s ? { site: s } : {}) });
const build = (w: WaitingInput) => buildSnapshot(PLAIN, policy, NOW, null, undefined, null, w);

// A real sealed talk: the Pi's inbox key, and two entries sealed for one device's box key.
const inbox = await makeBoxPair();
const box = await makeBoxPair();
const inboxRaw = await rawOf(inbox.publicKey);
const entry = (n: number, from: Entry["from"], text: string): Entry => ({
  id: MSG(100 + n),
  from,
  at: new Date(Date.parse("2026-12-09T10:00:00Z") + n * 60_000).toISOString(),
  about: null,
  text,
  nonce: from === "you" ? n.toString(16).padStart(32, "0") : null,
  key: newContentKey(),
});
const boxes = { [DEV]: await rawOf(box.publicKey) };
const TALK: Talk = {
  inbox: inboxRaw,
  thread: [await sealEntry(inbox.privateKey, entry(1, "you", "Book the dentist for Juniper"), boxes), await sealEntry(inbox.privateKey, entry(2, "cain", "On it."), boxes)],
};

describe("version 7: the sealed talk", () => {
  test("with the site file's talk set the snapshot is version 6 plus talk, copied as sealed; it signs, verifies, and still opens on his device", async () => {
    const seven = build(input(site(TALK))).snapshot;
    const six = build(input(site(null))).snapshot;
    expect([seven.version, six.version]).toEqual([7, 6]);
    if (seven.version !== 7) throw new Error("not version 7");
    expect(Object.keys(seven).sort()).toEqual(SIGNED_FIELDS_V7.filter((k) => k !== "key_id").sort());
    expect(seven.talk).toEqual(TALK);
    // Everything else is version 6's, unchanged.
    const { talk: _t, version: _v, ...rest7 } = seven;
    const { version: _w, ...rest6 } = six;
    expect(rest7).toEqual(rest6);
    const signed = signSnapshot(seven, pk, policy);
    const keys = await keyList(key.publicEntry);
    expect(await verifyVerdictAny(signed, keys)).toBe("ok");
    // The Worker's own stand-in reads it the same way, and the two name the same downgrade refusal.
    expect(await verifyVerdictAny(signed, keys)).toBe("ok");
    expect(DOWNGRADE_V7).toBe(WORKER_DOWNGRADE_V7);
    // The signature covers the talk: another entry list no longer verifies.
    expect(await verifyVerdictAny({ ...signed, talk: { ...TALK, thread: TALK.thread.slice(1) } }, keys)).toBe("bad");
    // The signed bytes carry it, and his device opens each entry from them.
    expect(new TextDecoder().decode(signedBytesAny(signed))).toContain(TALK.thread[0].ct);
    const back = JSON.parse(JSON.stringify(signed)) as { talk: Talk };
    const opened = await Promise.all(back.talk.thread.map((e) => openEntry(box.privateKey, back.talk.inbox, DEV, e)));
    expect(opened.map((o) => [o?.from, o?.text])).toEqual([["you", "Book the dentist for Juniper"], ["cain", "On it."]]);
    // His words are nowhere in the clear: the private term in them is sealed.
    expect(JSON.stringify(signed)).not.toContain("Juniper");
  });

  test("without the talk (a link with no inbox key yet) it is version 6 exactly; without the site file, version 5", () => {
    const six = build(input(site(null))).snapshot;
    expect(six.version).toBe(6);
    expect(Object.keys(six)).not.toContain("talk");
    expect(build(input()).snapshot.version).toBe(5);
  });

  test("sealed bytes pass no word filter: a ct that spells a private term is signed as sealed", () => {
    const t: Talk = { inbox: inboxRaw, thread: [{ ...TALK.thread[0], ct: "JuniperJuniperJuniperAAA" }] };
    const s = build(input(site(t))).snapshot;
    expect(() => signSnapshot(s, pk, policy)).not.toThrow();
  });

  test("the oldest entries past TALK_MAX_BYTES are left off, newest kept", () => {
    const big = (n: number) => ({ ...TALK.thread[0], id: MSG(1000 + n), at: new Date(Date.parse("2026-12-09T10:00:00Z") + n * 1000).toISOString(), ct: "A".repeat(18_000) });
    const t: Talk = { inbox: inboxRaw, thread: Array.from({ length: 30 }, (_, i) => big(i)) };
    const within = talkWithin(t);
    expect(within.dropped).toBeGreaterThan(0);
    expect(new TextEncoder().encode(JSON.stringify(within.talk)).byteLength).toBeLessThanOrEqual(TALK_MAX_BYTES);
    expect(within.talk.thread.at(-1)!.id).toBe(MSG(1029));
    const b = build(input(site(t)));
    if (b.snapshot.version !== 7) throw new Error("not version 7");
    expect(b.snapshot.talk.thread.length).toBe(30 - within.dropped);
    expect(b.site?.talk).toEqual({ entries: 30 - within.dropped, dropped: within.dropped });
    expect(() => signSnapshot(b.snapshot, pk, policy)).not.toThrow();
  });

  test("the run-time gate refuses a talk outside its shape, a missing talk, and a talk past its size", () => {
    const base = build(input(site(TALK))).snapshot;
    type Loose = Record<string, unknown> & { talk: { inbox: string; thread: Record<string, unknown>[]; [k: string]: unknown } };
    const tweak = (f: (s: Loose) => void) => {
      const c = JSON.parse(JSON.stringify(signSnapshot(base, pk, policy)));
      delete c.sig;
      f(c);
      return () => checkSigned(c, policy);
    };
    expect(tweak(() => {})).not.toThrow();
    expect(tweak((c) => (c.talk.inbox = "AAAA"))).toThrow(/snapshot\.talk\.inbox/);
    expect(tweak((c) => (c.talk.extra = 1))).toThrow(/talk/);
    expect(tweak((c) => (c.talk.thread[0].extra = 1))).toThrow(/talk\.thread/);
    expect(tweak((c) => (c.talk.thread = [c.talk.thread[1], c.talk.thread[0]]))).toThrow(/not oldest first/);
    expect(tweak((c) => (c.talk.thread[1].id = c.talk.thread[0].id))).toThrow(/an entry twice/);
    expect(tweak((c) => (c.talk.thread[0].keys = { x: { iv: "AAAA", wrapped: "AAAA" } }))).toThrow(/keys/);
    expect(tweak((c) => delete c.talk)).toThrow(/talk/);
    expect(tweak((c) => Object.assign(c, { talk: null }))).toThrow(/talk/);
    expect(tweak((c) => (c.version = 6))).toThrow();
    expect(tweak((c) => (c.talk.thread = Array.from({ length: 20 }, (_, i) => ({ ...c.talk.thread[0], id: MSG(1000 + i), ct: "A".repeat(18_000) }))))).toThrow(/over/);
  });

  test("the site file's talk is read strictly: null, absent (a link before it) as null, or the sealed shape", () => {
    expect(parseSite(JSON.parse(JSON.stringify(site(TALK)))).talk).toEqual(TALK);
    expect(parseSite(JSON.parse(JSON.stringify(site(null)))).talk).toBeNull();
    const { talk: _t, ...old } = site(null);
    expect(parseSite(old).talk).toBeNull();
    for (const [bad, why] of [
      [{ inbox: "AAAA", thread: [] }, /talk\.inbox/],
      [{ inbox: inboxRaw }, /talk: not exactly inbox and thread/],
      [{ ...TALK, thread: [{ ...TALK.thread[0], at: "today" }] }, /talk\.thread: at/],
      ["sealed", /talk/],
    ] as const) expect(() => parseSite({ ...site(null), talk: bad })).toThrow(why);
  });
});

describe("version 7: the command line", () => {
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
  const dir = mkdtempSync(join(tmpdir(), "surface-v7-"));
  writeFileSync(join(dir, "surface.key"), key.privatePem);
  const common = ["--record", PLAIN, "--private-terms", TERMS, "--config", CONFIG, "--key", join(dir, "surface.key"), "--made-at", NOW.toISOString()];

  test("--waiting with a site file holding talk writes a version 7 snapshot that verifies; the dry run counts its entries", async () => {
    writeFileSync(join(dir, "w7.json"), JSON.stringify(input(site(TALK))));
    const out = join(dir, "seven.json");
    expect((await capture([...common, "--out", out, "--waiting", join(dir, "w7.json")])).code).toBe(0);
    const seven = JSON.parse(readFileSync(out, "utf8"));
    expect([seven.version, seven.talk.thread.length]).toEqual([7, 2]);
    expect(await verifyVerdictAny(seven, await keyList(key.publicEntry))).toBe("ok");
    const dry = await capture(["--record", PLAIN, "--private-terms", TERMS, "--config", CONFIG, "--dry-run", "--waiting", join(dir, "w7.json")]);
    expect(dry.code).toBe(0);
    expect(dry.err).toContain("Dry run: the sealed conversation from the site, 2 entries (0 oldest left off for size), copied as sealed.");
  });
});
