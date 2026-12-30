import { readFileSync } from "fs";
import { join } from "path";
import * as ed from "@noble/ed25519";
import { sha256 } from "@noble/hashes/sha2.js";
import { canonical, hex, toBase64 } from "../../shared/canonical";
import { SIGNED_FIELDS_V4 } from "../../shared/v4";
import { SIGNED_FIELDS_V7 } from "../../shared/v7";
import { makeFixture } from "../src/dev/fixture";
import { askLine, movedLine, NO_STEP, UNCHECKED, unchecked, waitLine, whenLine, stateLine, notice } from "../src/model";
import { check, LOAD_LIMIT, loadSnapshot, signedBytesV4, sortItems, toBoard, verify, wellFormedV4 } from "../src/snapshot";

// Version 4 is signed here with a throwaway key, in the canonical form the exporter uses
// (surface/shared/canonical.ts). The version 3 fixture the exporter signed (fixtures/snapshot.json) is
// kept to prove an older snapshot is refused as unsupported, before its signature is read.
const v3 = JSON.parse(readFileSync(join(__dirname, "fixtures/snapshot.json"), "utf8"));
const v3pub = readFileSync(join(__dirname, "fixtures/snapshot.pub"), "utf8").trim();

const key = ed.utils.randomSecretKey();
const pubRaw = ed.getPublicKey(key);
const keyId = hex(sha256(pubRaw)).slice(0, 16);
const pub = `${keyId}:${toBase64(pubRaw)}`;

function signed(over: Record<string, unknown> = {}, k = key, id = keyId) {
  const { sig: _s, mark: _m, ...base } = makeFixture();
  const s: Record<string, unknown> = { ...base, key_id: id, ...over };
  s.sig = toBase64(ed.sign(signedBytesV4(s), k));
  return s;
}
const raw = signed();
const clone = () => JSON.parse(JSON.stringify(raw));
const fetchOf = (body: unknown, ok = true, over: Record<string, unknown> = {}) => async () => ({
  ok,
  status: ok ? 200 : 500,
  type: "basic",
  redirected: false,
  json: async () => body,
  ...over,
});

describe("version 4: shape and signature", () => {
  test("a signed version 4 snapshot verifies and loads, in the order shown", () => {
    expect(wellFormedV4(raw)).toBe(true);
    expect(verify(raw, pub)).toBe(true);
    const loaded = check(raw, pub);
    if (!loaded.ok) throw new Error("did not load");
    expect(loaded.board.items.map((i) => i.move)).toEqual(["you", "cain", "cain", "queued", "queued", "queued", "parked"]);
    expect(loaded.board.themes.map((t) => t.theme)).toEqual(["installs", "checks", "calendars", "discord", "app", "other"]);
    expect(loaded.board.unwritten).toBe(0);
    expect(loaded.board.asks).toBeUndefined();
  });

  test("the signed bytes are the canonical form of exactly the version 4 signed fields", () => {
    const picked = Object.fromEntries(SIGNED_FIELDS_V4.map((k) => [k, raw[k]]));
    expect(Array.from(signedBytesV4(raw))).toEqual(Array.from(Buffer.from(canonical(picked), "utf8")));
  });

  test("one changed character, a changed count or made_at fails", () => {
    const a = clone();
    a.items[0].status = a.items[0].status.replace("Cain", "cain");
    expect(check(a, pub)).toEqual({ ok: false, reason: "unverified" });
    expect(verify({ ...clone(), unwritten_rows: 3 }, pub)).toBe(false);
    expect(verify({ ...clone(), made_at: "2026-12-03T15:00:00.000Z" }, pub)).toBe(false);
  });

  test("any field outside the signed ones, in the snapshot, an item or a theme, is refused", () => {
    expect(verify({ ...clone(), note: "x" }, pub)).toBe(false);
    const b = clone();
    b.items[0].secret = "x";
    expect(verify(b, pub)).toBe(false);
    const c = clone();
    c.themes[0].extra = 1;
    expect(verify(c, pub)).toBe(false);
    const d = clone();
    delete d.unwritten_rows;
    expect(verify(d, pub)).toBe(false);
  });

  test("no key, a missing signature, another key, a retired key, a list with a mistake", () => {
    expect(verify(raw, "")).toBe(false);
    const s = clone();
    delete s.sig;
    expect(verify(s, pub)).toBe(false);
    expect(verify(signed({}, ed.utils.randomSecretKey()), pub)).toBe(false);
    expect(verify(raw, `${pub}:retired`)).toBe(false);
    expect(verify(raw, `${pub},${pub}`)).toBe(false);
    expect(verify(raw, `0000000000000000:${pub.split(":")[1]}`)).toBe(false);
  });

  test("the key is picked from a key list by the signed key_id, never moved under another id", () => {
    const k2 = ed.utils.randomSecretKey();
    const p2 = ed.getPublicKey(k2);
    const id2 = hex(sha256(p2)).slice(0, 16);
    const list = `${id2}:${toBase64(p2)},${pub}`;
    expect(verify(raw, list)).toBe(true);
    expect(verify(signed({}, k2, id2), list)).toBe(true);
    expect(verify({ ...clone(), key_id: id2 }, list)).toBe(false);
  });

  test("version 3, 1 or 9, another app or another purpose is unsupported, before the signature is read", () => {
    expect(check(v3, v3pub)).toEqual({ ok: false, reason: "unsupported" });
    for (const over of [{ version: 1 }, { version: 3 }, { version: 9 }, { app: "other" }, { purpose: "command" }]) {
      expect(check({ ...clone(), ...over }, pub)).toEqual({ ok: false, reason: "unsupported" });
    }
  });
});

describe("the board", () => {
  const base = makeFixture().items[0];
  test("an unknown area is Everything else and an unknown move is Queued: shown, never dropped", () => {
    const b = toBoard({ made_at: "x", items: [{ ...base, id: "a", area: "garden" }, { ...base, id: "b", move: "soon" }], themes: [] });
    expect(b.items.find((i) => i.id === "a")?.area).toBe("else");
    expect(b.items.find((i) => i.id === "b")?.move).toBe("queued");
    expect(b.hidden).toBe(0);
  });
  test("an item that can't be drawn is dropped and counted with the signed counts", () => {
    const b = toBoard({ made_at: "x", items: [{ ...base, title: 3 }, null, { ...base, title: "  " }, base], themes: [], excluded_rows: 2, skipped_rows: 1 });
    expect(b.items.length).toBe(1);
    expect(b.hidden).toBe(6);
  });
  // An item is never dropped for its last move: one that isn't an instant, or can't be read at all, leaves it on
  // the board as can't be checked, never counted as hidden.
  test("an item whose last move can't be read stays on the board as can't be checked", () => {
    const at = (last_moved: unknown) => toBoard({ made_at: "2026-12-03T14:02:00.000Z", items: [{ ...base, move: "cain", last_moved }], themes: [] });
    expect(at("2026-12-02T14:02:00.000Z").items.length).toBe(1);
    expect(at("2026-12-02T09:02:00.250-05:00").items.length).toBe(1);
    for (const kept of ["2026-12-02T14:02:00", "2026-02-30T10:00:00Z", "garbage", "2026-12-02T10:00:00+05:60"]) {
      const b = at(kept);
      expect([kept, b.items.length, b.hidden]).toEqual([kept, 1, 0]);
      expect([kept, unchecked(b).map((i) => i.id), movedLine(b, b.items[0])]).toEqual([kept, [base.id], UNCHECKED]);
    }
    for (const none of ["", null, 7]) expect([none, at(none).hidden, movedLine(at(none), at(none).items[0])]).toEqual([none, 0, NO_STEP]);
    // His own item's lines say so too, never an age made from nothing.
    const his = { ...at("garbage").items[0], asked: null };
    expect(whenLine(his, new Date("2026-12-03T14:02:00.000Z"))).toMatch(/ · last move can't be checked$/);
    expect(askLine(his, new Date("2026-12-03T14:02:00.000Z"))).toBe("Outdoors · last move can't be checked");
  });
  test("an item whose asked or since time can't be read stays on the board: its other time says its age, or none does", () => {
    const now = new Date("2026-12-03T14:02:00.000Z");
    const line = (over: object) => {
      const b = toBoard({ made_at: now.toISOString(), items: [{ ...base, ...over }], themes: [] });
      expect([over, b.items.length, b.hidden, stateLine(b, now)]).toEqual([over, 1, 0, "One thing needs you."]);
      return whenLine(b.items[0], now, false);
    };
    for (const bad of ["garbage", "", 7, undefined]) {
      // Text that names no day still says he asked; nothing there says he didn't.
      const asked = bad === "garbage";
      expect(line({ asked: bad })).toBe(asked ? "Outdoors · You asked · on the list 18 days" : "Outdoors · On the list 18 days");
      expect(line({ since: bad })).toBe("Outdoors · You asked 18 days ago");
      expect(line({ asked: bad, since: bad })).toBe(asked ? "Outdoors · You asked" : "Outdoors");
    }
    // A day with no offset would be another day on another phone, so it is no day here either, in every line that says one.
    const loose = toBoard({ made_at: now.toISOString(), items: [{ ...base, asked: "2026-11-15T00:00:00", since: "2026-11-15T00:00:00" }], themes: [] }).items[0];
    expect([whenLine(loose, now, false), askLine(loose, now), waitLine("2026-12-03T10:00:00", now), waitLine("2026-12-03T10:00:00Z", now)]).toEqual(["Outdoors · You asked", "Outdoors · you asked", "In Discord", "In Discord · asked today"]);
    const none = toBoard({ made_at: now.toISOString(), items: [{ ...base, asked: null, since: "x", last_moved: "" }], themes: [] }).items[0];
    expect([whenLine(none, now), askLine(none, now)]).toEqual(["Outdoors · last move can't be checked", "Outdoors · last move can't be checked"]);
  });
  test("a waiting row whose posted time has no offset is kept", () => {
    const link = "https://discord.com/channels/@me/100000000000000001/200000000000000001";
    const b = toBoard({ made_at: "2026-12-03T14:02:00.000Z", items: [], themes: [], waiting: [{ text: "Sight-in slot?", link, posted: "2026-12-03T10:00:00" }] });
    expect(b.waiting?.length).toBe(1);
  });
  test("every theme is present, zero counts included, and paused is never more than the count", () => {
    const b = toBoard({ made_at: "x", items: [], themes: [{ theme: "checks", count: 2, paused: 9 }] });
    expect(b.themes).toEqual([
      { theme: "installs", count: 0, paused: 0 },
      { theme: "checks", count: 2, paused: 2 },
      { theme: "calendars", count: 0, paused: 0 },
      { theme: "discord", count: 0, paused: 0 },
      { theme: "app", count: 0, paused: 0 },
      { theme: "other", count: 0, paused: 0 },
    ]);
  });
  test("order: your move, Cain's, queued, parked; newest move first within each; ties keep their order", () => {
    const at = (d: string) => `2026-12-0${d}T00:00:00.000Z`;
    const it = (id: string, move: "you" | "cain" | "queued" | "parked", d: string) => ({ ...base, id, move, last_moved: at(d) });
    const sorted = sortItems([it("a", "parked", "3"), it("b", "cain", "1"), it("c", "you", "1"), it("d", "cain", "3"), it("e", "queued", "2"), it("f", "cain", "3")]);
    expect(sorted.map((x) => x.id)).toEqual(["c", "d", "f", "b", "e", "a"]);
    const unread = (id: string) => ({ ...it(id, "cain", "1"), last_moved: "garbage" });
    expect(sortItems([unread("x"), it("b", "cain", "1"), unread("y"), it("d", "cain", "3")]).map((x) => x.id)).toEqual(["d", "b", "x", "y"]);
  });
});

describe("the loader", () => {
  test("reads the Worker's route without following redirects", async () => {
    let seen: { url?: string; init?: RequestInit } = {};
    const spy = async (url: string, init?: RequestInit) => {
      seen = { url, init };
      return fetchOf(raw)();
    };
    expect((await loadSnapshot("/snapshot", pub, spy)).ok).toBe(true);
    expect(seen.url).toBe("/snapshot");
    expect(seen.init?.redirect).toBe("manual");
    expect(seen.init?.credentials).toBe("same-origin");
    // The Worker gives version 8 only to a page that names it.
    expect(seen.init?.headers).toEqual({ "x-surface-reads": "8" });
  });

  test("a server error or bad JSON is unreadable", async () => {
    expect(await loadSnapshot("/s", pub, fetchOf(raw, false))).toEqual({ ok: false, reason: "unreadable" });
    const broken = fetchOf(raw, true, { json: async () => { throw new Error("bad"); } });
    expect(await loadSnapshot("/s", pub, broken)).toEqual({ ok: false, reason: "unreadable" });
  });

  test("only an opaque redirect, a 3xx, a 401 or a redirect flag asks to sign in again", async () => {
    const signin = { ok: false, reason: "signin" };
    expect(await loadSnapshot("/s", pub, fetchOf(raw, false, { type: "opaqueredirect", status: 0 }))).toEqual(signin);
    expect(await loadSnapshot("/s", pub, fetchOf(raw, true, { redirected: true }))).toEqual(signin);
    expect(await loadSnapshot("/s", pub, fetchOf(raw, false, { status: 302 }))).toEqual(signin);
    expect(await loadSnapshot("/s", pub, fetchOf(raw, false, { status: 401 }))).toEqual(signin);
  });

  test("a fetch that throws without an HTTP answer is offline", async () => {
    for (const err of [new TypeError("Failed to fetch"), new Error("getaddrinfo ENOTFOUND")]) {
      expect(await loadSnapshot("/s", pub, async () => { throw err; })).toEqual({ ok: false, reason: "offline" });
    }
  });

  test("no whole answer in time is slow, whether the answer or only its body stalls, and the request is dropped", async () => {
    jest.useFakeTimers();
    try {
      const never = () => new Promise<never>(() => {});
      for (const stalled of [never, fetchOf(raw, true, { json: never })]) {
        let signal: AbortSignal | null | undefined;
        let got: unknown = null;
        void loadSnapshot("/s", pub, (_u, init) => ((signal = init?.signal), stalled())).then((r) => (got = r));
        await jest.advanceTimersByTimeAsync(LOAD_LIMIT - 1);
        expect([got, signal?.aborted]).toEqual([null, false]);
        await jest.advanceTimersByTimeAsync(1);
        expect([got, signal?.aborted]).toEqual([{ ok: false, reason: "slow" }, true]);
      }
    } finally {
      jest.useRealTimers();
    }
    const at = "2026-12-03T14:02:00.000Z";
    expect(notice("problem", "slow", at, new Date("2026-12-03T14:30:00.000Z"))).toEqual({ text: expect.stringMatching(/^The site is taking too long to answer\. Showing what came in at \d+:02 [AP]M\.$/), action: "retry" });
    expect(notice("failed", "slow", null, new Date(at))?.text).toBe("The site is taking too long to answer.");
  });

  test("a 403 from the Worker itself is not allowed; any other 403 is unreadable", async () => {
    expect(await loadSnapshot("/s", pub, fetchOf(null, false, { status: 403, json: async () => ({ error: "not the owner" }) }))).toEqual({ ok: false, reason: "notallowed" });
    expect(await loadSnapshot("/s", pub, fetchOf(null, false, { status: 403, json: async () => { throw new SyntaxError("x"); } }))).toEqual({ ok: false, reason: "unreadable" });
  });
});

describe("one canonical form, across runtimes", () => {
  // The exporter signed this vector (emoji, non-BMP text, an ellipsis) in the canonical form version 4
  // shares; the app's Ed25519 code must agree with it byte for byte.
  const vector = JSON.parse(readFileSync(join(__dirname, "fixtures/vector.json"), "utf8"));
  const { signedBytesOf, fromBase64 } = require("../../shared/canonical");
  const raw32 = fromBase64(v3pub.split(":")[1]);
  test("the exporter-signed vector verifies over the canonical bytes", () => {
    expect(ed.verify(fromBase64(vector.sig), signedBytesOf(vector), raw32)).toBe(true);
  });
  test("one changed code point fails", () => {
    const v = JSON.parse(JSON.stringify(vector));
    v.threads[0].step = v.threads[0].step.replace("𝄞", "𝄢");
    expect(ed.verify(fromBase64(v.sig), signedBytesOf(v), raw32)).toBe(false);
  });
});

// Cain 0.27.0: version 5, what waits on his tap in Discord.
describe("version 5: the waiting rows", () => {
  const DM = "100000000000000001";
  const row = (n: number, posted: string, item: string | null = null) => ({ text: `Question ${n}?`, link: `https://discord.com/channels/@me/${DM}/${String(200000000000000000n + BigInt(n))}`, posted, item });
  test("toBoard keeps rows that fit, and drops an item code no item has", () => {
    const b = toBoard({ made_at: "2026-12-03T12:00:00.000Z", items: [], themes: [], waiting: [row(1, "2026-12-03T10:00:00.000Z", "P9"), { text: "x", link: "https://evil.example/x", posted: "2026-12-03T10:00:00.000Z", item: null }] });
    expect(b.waiting).toEqual([{ ...row(1, "2026-12-03T10:00:00.000Z", null), about: "else" }]);
  });
  test("a version 4 board has none", () => {
    expect(toBoard({ made_at: "2026-12-03T12:00:00.000Z", items: [], themes: [] }).waiting).toEqual([]);
  });
});

// fixtures/v5.json: signed by the exporter itself (fixtures/make-v5.ts), one row held by the filter.
describe("version 5: the exporter's own signed snapshot", () => {
  const v5 = JSON.parse(readFileSync(join(__dirname, "fixtures/v5.json"), "utf8"));
  const v5pub = readFileSync(join(__dirname, "fixtures/v5.pub"), "utf8").trim();
  test("verifies here, and its board carries the rows, a held one as the generic line", () => {
    const r = check(v5, v5pub);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.board.waiting!.map((w) => [w.text, w.item])).toEqual([["Is the shed layout right?", "P204"], ["A question waits in Discord", null]]);
  });
  test("a changed row, an extra field or a dropped live no longer verifies", () => {
    const text = JSON.parse(JSON.stringify(v5));
    text.waiting[0].text = "Something else?";
    const extra = JSON.parse(JSON.stringify(v5));
    extra.waiting[0].more = 1;
    const live = JSON.parse(JSON.stringify(v5));
    delete live.live;
    const more = JSON.parse(JSON.stringify(v5));
    delete more.waiting_more;
    const counted = JSON.parse(JSON.stringify(v5));
    counted.waiting_more = 4;
    for (const bad of [text, extra, live, more, counted]) expect(check(bad, v5pub).ok).toBe(false);
  });
  test("round 1, fix 5: its signed overflow count reads into the board with his DM's link", () => {
    const r = check(v5, v5pub);
    if (!r.ok) throw new Error("not ok");
    expect([r.board.waitingMore, r.board.dmLink]).toEqual([0, "https://discord.com/channels/@me/100000000000000001"]);
  });
});

// Round 2 of review, fix 4: fixtures/v5-no-more.json is a version 5 signed with no waiting_more at all
// (fixtures/make-v5-no-more.ts). The count is optional in the signed shape and reads as 0.
describe("version 5 signed without waiting_more", () => {
  const v5n = JSON.parse(readFileSync(join(__dirname, "fixtures/v5-no-more.json"), "utf8"));
  const v5npub = readFileSync(join(__dirname, "fixtures/v5-no-more.pub"), "utf8").trim();
  test("verifies, and its board counts no more rows", () => {
    expect("waiting_more" in v5n).toBe(false);
    const r = check(v5n, v5npub);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.board.waitingMore).toBe(0);
    expect(r.board.waiting!.map((w) => w.text)).toEqual(["Is the shed layout right?"]);
  });
  test("a count added after signing no longer verifies", () => {
    expect(check({ ...v5n, waiting_more: 0 }, v5npub).ok).toBe(false);
  });
  test("a present count must be a count: a signed null (or any other non-count) is refused; absent stays fine", () => {
    const { sig: _s, ...rest } = v5n;
    const resign = (over: Record<string, unknown>) => {
      const o: Record<string, unknown> = { ...rest, key_id: keyId, ...over };
      for (const [k, v] of Object.entries(over)) if (v === undefined) delete o[k];
      o.sig = toBase64(ed.sign(signedBytesV4(o), key));
      return o;
    };
    expect(check(resign({}), pub).ok).toBe(true);
    for (const bad of [null, "0", -1, 1.5]) {
      const s = resign({ waiting_more: bad });
      expect(wellFormedV4(s)).toBe(false);
      expect(check(s, pub).ok).toBe(false);
    }
  });
});

// Version 7 (shared/v7.ts, Cain 0.29.0): version 6 plus the sealed talk, signed over SIGNED_FIELDS_V7.
describe("version 7: the sealed talk", () => {
  const b64 = (n: number, fill: number) => toBase64(new Uint8Array(n).fill(fill));
  const DEVICE = "00000000000000a1";
  const talk = {
    inbox: b64(65, 4),
    thread: [
      { id: "300000000000000001", at: "2026-12-09T10:00:00.000Z", iv: b64(12, 1), ct: b64(48, 2), keys: { [DEVICE]: { iv: b64(12, 3), wrapped: b64(48, 5) } } },
      { id: "300000000000000002", at: "2026-12-09T10:01:00.000Z", iv: b64(12, 1), ct: b64(48, 2), keys: {} },
    ],
  };
  const v6 = { version: 6, waiting: [], waiting_more: 0, live: 3, answers: [], devices: [{ id: DEVICE, label: "Safari on iPhone" }], pending: null };
  const seven = signed({ ...v6, version: 7, talk });

  test("verifies and loads, its talk on the board as signed; version 6 carries none", () => {
    expect(wellFormedV4(seven)).toBe(true);
    const loaded = check(seven, pub);
    if (!loaded.ok) throw new Error("did not load");
    expect(loaded.board.talk).toEqual(talk);
    expect(loaded.board.devices).toEqual([{ id: DEVICE, label: "Safari on iPhone" }]);
    const six = check(signed(v6), pub);
    if (!six.ok) throw new Error("did not load");
    expect(six.board.talk).toBeUndefined();
  });

  test("the signed bytes are exactly SIGNED_FIELDS_V7: talk is signed, and a changed or dropped talk no longer verifies", () => {
    const picked = Object.fromEntries(SIGNED_FIELDS_V7.map((k) => [k, seven[k]]));
    expect(Array.from(signedBytesV4(seven))).toEqual(Array.from(Buffer.from(canonical(picked), "utf8")));
    expect(check({ ...seven, talk: { ...talk, thread: talk.thread.slice(1) } }, pub)).toEqual({ ok: false, reason: "unverified" });
    const { talk: _t, ...noTalk } = seven;
    expect(check(noTalk, pub)).toEqual({ ok: false, reason: "unverified" });
  });

  test("version 8 carries the overdue count, signed: added, changed or dropped after signing it doesn't verify, and version 7 has none", () => {
    const overdue = { count: 2, list: [{ item: "F2", days: 4 }, { item: null, days: 1 }] };
    const eight = (over: unknown) => signed({ ...v6, version: 8, talk, overdue: over, later: null });
    const over = eight(overdue);
    const board = (s: unknown) => {
      const r = check(s, pub);
      return r.ok ? r.board.overdue : r.reason;
    };
    expect([board(over), board(seven), board(eight(null))]).toEqual([overdue, undefined, null]);
    const { overdue: _o, ...dropped } = over;
    for (const bad of [dropped, { ...seven, overdue }, { ...over, overdue: { count: 0, list: [] } }]) expect(board(bad)).toBe("unverified");
    // Signed but not a count, or on a thing this snapshot doesn't have: the rest still loads, and the count can't be told.
    for (const bad of [{ count: 0, list: overdue.list }, { count: 1, list: [{ item: "P999", days: 4 }] }, { count: 1, list: [{ item: "any words", days: 4 }] }])
      expect(board(eight(bad))).toBeNull();
    // No other version carries it.
    for (const v of [v6, { ...v6, version: 7, talk }]) expect(board(signed({ ...v, overdue }))).toBe("unverified");
  });

  test("a talk outside its shape is refused, signed or not", () => {
    for (const bad of [
      { ...talk, inbox: "AAAA" },
      { ...talk, extra: 1 },
      { ...talk, thread: [talk.thread[1], talk.thread[0]] },
      { ...talk, thread: [{ ...talk.thread[0], keys: { x: { iv: b64(12, 3), wrapped: b64(48, 5) } } }] },
      null,
    ]) expect(check(signed({ ...v6, version: 7, talk: bad }), pub)).toEqual({ ok: false, reason: "unverified" });
  });
});
