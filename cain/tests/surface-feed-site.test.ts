// Cain 0.28.0: the surface feed's part in answering from the site. Root reads the link's site file
// (/data/link/site.json, shared/v6.ts SiteFile) strictly and whole, filters it as it filters the row texts, and
// hands it to the exporter as the waiting file's `site` field; its seq and a digest of its answers, devices and
// pending enrollment join the key that makes an upload due. The pure parts here (no root, no rig); the loop itself is in
// surface-feed.test.ts ("0.28.0: answering from the site"). Invented values only.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as C from "../rootfs/opt/cain/feed/core.ts";
import { livePolicy, readSite, siteInput } from "../rootfs/opt/cain/feed/main.ts";
import { COMMITMENTS_PATH, emptyCommitments, ITEM, parseRequest, PENDING_PATH, plan } from "../rootfs/opt/cain/record/core.ts";
import { PENDING } from "./rig.ts";
import { buildSnapshot, waitingText, WHY_HELD } from "../rootfs/opt/cain/surface/export/lib.ts";
import type { SiteFile } from "../rootfs/opt/cain/surface/shared/v6.ts";
import { makeBoxPair, newContentKey, rawOf, sealEntry, type Talk, talkProblem } from "../rootfs/opt/cain/surface/shared/talk.ts";

const DM = "100000000000000001";
const id = (n: number) => String(200000000000000000n + BigInt(n));
const REV = "0123456789abcdef";
const NONCE = (n: number) => n.toString(16).padStart(32, "0");
const DEV = (n: number) => n.toString(16).padStart(16, "0");
const site = (o: Partial<SiteFile> = {}): SiteFile => ({
  v: 1, seq: 4, offers: { [id(1)]: { rev: REV, choices: [{ label: "Filed", strong: false }, { label: "Not filed", strong: false }] } },
  answers: [{ nonce: NONCE(1), state: "applied", why: null }], devices: [{ id: DEV(1), label: "Safari on iPhone" }], pending: null, talk: null, ...o,
});
// The policy as root makes it (feed/main.ts livePolicy), from the same kind of files the rig pins.
const policy = livePolicy({ terms: Buffer.from("Juniper\n"), config: Buffer.from('{"owner_names": ["Robin"], "names": []}\n'), added: Buffer.from("") }, {})!;

describe("the overdue promises for his site, from the record keeper's status", () => {
  const now = Date.parse("2026-12-19T12:00:00.000Z");
  const row = (item: string, days: number) => ({ id: "K3", item, due: "2026-12-10", class: "assistant", days, area: "home", text: "Call the school about Juniper" });
  const status = (overdue: unknown, commitments: unknown = { next: 4, count: 3 }) => JSON.stringify({ holds: {}, waiting: [], overdue, commitments });
  const good = { count: 2, at: "2026-12-19T11:59:00.000Z", freeze: true, list: [row("P12", 9), row("P7", 4)] };
  test("only each one's item and days leave; none is a real empty list", () => {
    expect(C.lateOf(status(good), now)).toEqual([{ item: "P12", days: 9 }, { item: "P7", days: 4 }]);
    expect(C.lateOf(status({ ...good, count: 0, list: [] }), now)).toEqual([]);
  });
  test("an item is a code as the record keeper takes one; words in its place are no count, and never leave", () => {
    expect(String(C.LATE_ITEM)).toBe(String(ITEM));
    expect(C.lateOf(status({ ...good, list: [row("P12", 9), row("cain-voice.2", 4)] }), now)?.[1]).toEqual({ item: "cain-voice.2", days: 4 });
    for (const item of ["Call the school about Juniper", "", "P12\n", " P7", "x".repeat(33)]) expect([item, C.lateOf(status({ ...good, list: [row("P12", 9), row(item, 4)] }), now)]).toEqual([item, null]);
  });
  test("with no promise ever recorded a zero is null, so the site can't tell; one kept and none late is a real zero", () => {
    const zero = { ...good, count: 0, list: [] };
    for (const none of [null, {}, "x", { next: 1, count: 0 }, { next: 1, count: 3 }, { next: "2", count: 1 }, { count: 1 }]) expect([none, C.lateOf(status(zero, none), now)]).toEqual([none, null]);
    expect(C.lateOf(JSON.stringify({ holds: {}, overdue: zero }), now)).toBeNull();
    expect(C.lateOf(status(zero, { next: 2, count: 1 }), now)).toEqual([]);
    // Review of 0.35.8: ever recorded is the lifetime marker, so every promise cleared is still a real zero, not "can't tell".
    expect(C.lateOf(status(zero, { next: 2, count: 0 }), now)).toEqual([]);
  });
  test("next means what record/core.ts makes it: 1 in an empty store, past 1 once any promise was made", () => {
    expect(emptyCommitments().next).toBe(1);
    const tree = { read: (p: string) => (p === PENDING_PATH ? PENDING : null), sha: () => null };
    const req = parseRequest(JSON.stringify({ id: "req-late-1", from: "cain", kind: "change", summary: "s",
      ops: [{ op: "commit", item: "P33", step: { type: "outcome-recorded", text: "ship the fix" }, due: "2026-12-22", waits: "assistant" }] })).req!;
    const p: any = plan(req, tree, { at: new Date("2026-12-19T15:00:00Z"), tz: "America/New_York", link: null });
    const next = JSON.parse(p.writes.get(COMMITMENTS_PATH)).next;
    expect(next).toBe(2);
    const zero = { ...good, count: 0, list: [] };
    expect([C.lateOf(status(zero, { next: emptyCommitments().next, count: 0 }), now), C.lateOf(status(zero, { next, count: 0 }), now)]).toEqual([null, []]);
  });
  test("a time from the future is no count past a small skew; both edges of freshness hold", () => {
    const zero = { ...good, count: 0, list: [] }, at = (ms: number) => new Date(now + ms).toISOString();
    expect(C.LATE_SKEW).toBe(5 * 60_000);
    expect(C.lateOf(status({ ...zero, at: at(C.LATE_SKEW + 1) }), now)).toBeNull();
    expect(C.lateOf(status({ ...zero, at: at(C.LATE_MAX_AGE) }), now)).toBeNull();
    expect(C.lateOf(status({ ...zero, at: at(C.LATE_SKEW) }), now)).toEqual([]);
    expect(C.lateOf(status({ ...good, at: at(C.LATE_SKEW + 1) }), now)).toBeNull();
    expect(C.lateOf(status({ ...zero, at: at(-C.LATE_MAX_AGE) }), now)).toEqual([]);
    expect(C.lateOf(status({ ...zero, at: at(-C.LATE_MAX_AGE - 1) }), now)).toBeNull();
  });
  test("anything but a current count is null, never none: unreadable, an error, marked stale, over an hour old, or not adding up", () => {
    for (const bad of [null, "", "{broken", "[]", status(undefined), status({ error: "the store went missing", at: good.at }), status({ ...good, stale: { since: good.at, why: "x" } }),
      status({ ...good, at: "2026-12-19T10:59:00.000Z" }), status({ ...good, at: "noon" }), status({ ...good, count: 0 }), status({ ...good, list: [row("P12", 0), row("P7", 4)] }), status({ ...good, list: "none" })])
      expect([bad, C.lateOf(bad, now)]).toEqual([bad, null]);
  });
});

// Review of 0.35.8, the exporter as Cain's image carries it: one row's unsendable text is left out alone, any other
// fault fails the build, so no snapshot goes up showing less open than there is. Cain 0.35.13: a hold whose time isn't
// text leaves out its own row, for certain and counted with the rows that can't be read; any other broken hold still fails.
describe("the vendored exporter: a processing fault fails the build", () => {
  test("a broken word list or holds file throws; a hold with a broken time takes its own row out, never up", () => {
    const dir = mkdtempSync(join(tmpdir(), "feed-fault-"));
    mkdirSync(join(dir, "state"));
    const open = (id: string) => `| ${id} | Tidy the shed. | Cain | Sort it. |  | Done. | 2026-11-20 |`;
    const line = (id: string) => `| ${id} | home |  | Tidy the shed | Drafted. |  | Up. | cain |  | 2026-12-01T10:00:00Z |`;
    writeFileSync(join(dir, "state", "PENDING.md"), "# Pending\n\n| ID | Item | Who | Next step | Waits for | Done when | Since |\n|----|------|-----|-----------|-----------|-----------|-------|\n" + ["P301", "P302"].map(open).join("\n") + "\n");
    writeFileSync(join(dir, "state", "surface.md"), "# S\n\n| Id | Area | Theme | Title | Status | Waits | Done | Move | Asked | Written |\n|----|------|-------|-------|--------|-------|------|------|-------|---------|\n" + ["P301", "P302"].map(line).join("\n") + "\n");
    const at = new Date("2026-12-03T12:00:00Z");
    expect(buildSnapshot(dir, policy, at).snapshot.items.length).toBe(2);
    expect(() => buildSnapshot(dir, { ...policy, names: null } as any, at)).toThrow();
    const hold = (h: unknown) => writeFileSync(join(dir, "state", "holds.json"), JSON.stringify({ P301: h }));
    for (const bad of [5, 0, true, false, {}, ["2026-12-01"]]) for (const k of ["taken", "renewed"]) {
      hold({ holder: "laptop:x", [k]: bad });
      const b = buildSnapshot(dir, policy, at);
      expect([b.snapshot.items.map((x) => String(x.id)), b.snapshot.skipped_rows, b.upPrints?.length, b.heldPrints?.length]).toEqual([["P302"], 1, 1, 1]);
      expect(JSON.stringify(b.snapshot)).not.toContain("P301");
      expect(b.warnings).toEqual([expect.stringMatching(/PENDING\.md:5: row skipped, its hold has a time that isn't text$/)]);
    }
    // A hold with no time at all is no fault.
    for (const none of [{ taken: null, renewed: null }, {}]) { hold({ holder: "laptop:x", ...none }); expect(buildSnapshot(dir, policy, at).snapshot.items.length).toBe(2); }
    writeFileSync(join(dir, "state", "holds.json"), "{broken");
    expect(() => buildSnapshot(dir, policy, at)).toThrow();
  });
});

describe("0.28.0: the link's site file", () => {
  test("read strictly and whole: missing, a link, not JSON or the wrong shape is no site file, with why", () => {
    const d = mkdtempSync(join(tmpdir(), "feed-site-"));
    const f = join(d, "site.json");
    expect(readSite(f)).toEqual({ site: null, why: "site.json is missing or a link" });
    writeFileSync(f, "{");
    expect(readSite(f)).toEqual({ site: null, why: "site.json is not JSON" });
    for (const [bad, why] of [
      [{ ...site(), v: 2 }, "site.json: v is not 1"],
      [{ ...site(), seq: "4" }, "site.json: seq is not a count"],
      [{ ...site(), offers: { "12": site().offers[id(1)] } }, "site.json: offers: a key that is not a Discord message id"],
      [{ ...site(), answers: [{ nonce: "x", state: "applied", why: null }] }, "site.json: answers[0].nonce: not a fresh nonce"],
      [{ ...site(), devices: [{ id: DEV(1), label: "" }] }, "site.json: devices[0].label: not a line of at most 40 characters"],
      [{ ...site(), pending: { id: DEV(2), code: "123456" } }, "site.json: pending: code: not six digits as 123 456"],
      [(({ pending: _p, ...r }) => r)(site()), "site.json: not exactly v, seq, offers, answers, devices, pending and talk"],
    ] as const) {
      writeFileSync(f, JSON.stringify(bad));
      expect(readSite(f)).toEqual({ site: null, why });
    }
    writeFileSync(f, JSON.stringify(site()));
    expect(readSite(f)).toEqual({ site: site(), why: null });
    writeFileSync(f, JSON.stringify(site({ pending: { id: DEV(2), code: "123 456" } })));
    expect(readSite(f)).toEqual({ site: site({ pending: { id: DEV(2), code: "123 456" } }), why: null });
    // Never through a link (one descriptor, O_NOFOLLOW), as the link's records are read.
    if (process.platform !== "win32") {
      symlinkSync(f, join(d, "other.json"));
      expect(readSite(join(d, "other.json")).site).toBeNull();
    }
  });

  test("filtered as the rows are: an offer only on a row sent whole with every label passing, whys held, devices whose label fails left out, pending as written", () => {
    const t = (text: string | null, title?: "first-line") => waitingText(text, policy, title);
    const s = site({
      offers: {
        [id(1)]: { rev: REV, choices: [{ label: "Filed", strong: false }] },
        [id(2)]: { rev: REV, choices: [{ label: "Filed", strong: false }] },
        [id(3)]: { rev: REV, choices: [{ label: "Filed", strong: false }, { label: "Ask Juniper", strong: false }] },
        [id(4)]: { rev: REV, choices: [{ label: "Done", strong: true }] },
        [id(9)]: { rev: REV, choices: [{ label: "Done", strong: true }] },
      },
      answers: [{ nonce: NONCE(1), state: "refused", why: "Juniper tapped first" }, { nonce: NONCE(2), state: "expired", why: "Too late" }],
      devices: [{ id: DEV(1), label: "Safari on iPhone" }, { id: DEV(2), label: "Juniper's phone" }],
      pending: { id: DEV(3), code: "123 456" },
    });
    const rows = [
      { message: id(1), t: t("Is the packet filed?") },
      { message: id(2), t: t("Is the packet filed for Juniper?") },
      { message: id(3), t: t("Is the packet filed?") },
      { message: id(4), t: t("Is the packet filed? ".repeat(20)) },
    ];
    const out = siteInput(s, rows, policy);
    expect(out.site).toEqual({
      v: 1, seq: 4,
      offers: { [id(1)]: { rev: REV, choices: [{ label: "Filed", strong: false }] } },
      answers: [{ nonce: NONCE(1), state: "refused", why: WHY_HELD }, { nonce: NONCE(2), state: "expired", why: "Too late" }],
      devices: [{ id: DEV(1), label: "Safari on iPhone" }],
      // A device id and six digits, nothing he wrote: never through the word rules (the code is digits by design).
      pending: { id: DEV(3), code: "123 456" },
      talk: null,
    });
    expect(out.held).toEqual([
      `message ${id(2)}: offer left off: the row's text is held`,
      `message ${id(3)}: offer left off: choice 2: a number, an amount, an account shape, a stem or a private term`,
      `message ${id(4)}: offer left off: the row's text was cut short`,
    ]);
    expect(out.devicesHeld).toBe(1);
    // Nothing the filter held reaches the uploader's file.
    expect(JSON.stringify(out.site)).not.toContain("Juniper");
  });

  test("the due key: the rows' key alone with no site file; the site file's seq, answers, devices and pending each change it", () => {
    const w: C.Waiting = { dm: DM, rows: [{ message: id(1), text: "Is the packet filed?", posted: 1, item: null }] };
    expect(C.liveKey(null, site())).toBe("none");
    expect(C.liveKey(w, null)).toBe(C.waitingKey(w));
    const k = C.liveKey(w, site());
    expect(k).not.toBe(C.waitingKey(w));
    expect(C.liveKey(w, site())).toBe(k);
    expect(C.liveKey(w, site({ seq: 5 }))).not.toBe(k);
    expect(C.liveKey(w, site({ answers: [{ nonce: NONCE(1), state: "refused", why: "Too late" }] }))).not.toBe(k);
    expect(C.liveKey(w, site({ answers: [] }))).not.toBe(k);
    expect(C.liveKey(w, site({ devices: [] }))).not.toBe(k);
    expect(C.liveKey(w, site({ devices: [{ id: DEV(2), label: "Safari on iPhone" }] }))).not.toBe(k);
    // Review round 2: an enrollment waiting, or another one, is due even under the same seq.
    const waits = C.liveKey(w, site({ pending: { id: DEV(2), code: "123 456" } }));
    expect(waits).not.toBe(k);
    expect(C.liveKey(w, site({ pending: { id: DEV(3), code: "123 456" } }))).not.toBe(waits);
    expect(C.liveKey(w, site({ pending: { id: DEV(2), code: "654 321" } }))).not.toBe(waits);
    expect(C.liveKey(w, site({ pending: { id: DEV(2), code: "123 456" } }))).toBe(waits);
    // An offer changes only with a new seq (the link grows it on every write): the same seq is the same key.
    expect(C.liveKey(w, site({ offers: {} }))).toBe(k);
    expect(C.liveKey({ ...w, rows: [] }, site())).not.toBe(k);
  });

  test("review round 2: the empty site file the feed sends when the link's is missing or malformed is version 6's, with nothing in it", () => {
    expect(C.EMPTY_SITE).toEqual({ v: 1, seq: 0, offers: {}, answers: [], devices: [], pending: null, talk: null });
    expect(Object.isFrozen(C.EMPTY_SITE)).toBe(true);
    // It passes the exporter's own strict read, so the waiting file carrying it is never refused for it.
    expect(siteInput({ ...C.EMPTY_SITE }, [], policy).site).toEqual(C.EMPTY_SITE);
  });
});

// Cain 0.30.0: the sealed talk on the site file passes through untouched (nothing in it is readable without a private
// key, so no word rule runs on it), and joins the due key so a new entry uploads at once.
async function sealedTalk(texts: string[]): Promise<Talk> {
  const pi = await makeBoxPair(), dev = await makeBoxPair();
  const boxes = { [DEV(1)]: await rawOf(dev.publicKey) };
  const thread = [];
  for (const [i, text] of texts.entries())
    thread.push(await sealEntry(pi.privateKey, { id: id(100 + i), from: i % 2 ? "cain" : "you", at: new Date(Date.UTC(2026, 11, 9, 12, i)).toISOString(),
      about: null, text: `${text} Juniper`, nonce: null, key: newContentKey() }, boxes));
  return { inbox: await rawOf(pi.publicKey), thread };
}

describe("0.30.0: the talk on the link's site file", () => {
  test("read whole, and passed to the exporter untouched: no word rule runs on sealed bytes", async () => {
    const talk = await sealedTalk(["Can you look at the fence?", "Yes, tomorrow."]);
    expect(talkProblem(talk)).toBeNull();
    const d = mkdtempSync(join(tmpdir(), "feed-site-"));
    const f = join(d, "site.json");
    writeFileSync(f, JSON.stringify(site({ talk })));
    const r = readSite(f);
    expect(r.why).toBeNull();
    expect(r.site!.talk).toEqual(talk);
    const out = siteInput(r.site!, [], policy);
    expect(out.site.talk).toEqual(talk);
    // A site file with no talk field at all (from 0.28) reads as talk null.
    const { talk: _t, ...old } = site();
    writeFileSync(f, JSON.stringify(old));
    expect(readSite(f).site!.talk).toBeNull();
  });

  test("the due key: a talk changes it, a new entry changes it again, the same talk keeps it; no talk keeps 0.28's key", async () => {
    const w: C.Waiting = { dm: DM, rows: [{ message: id(1), text: "Is the packet filed?", posted: 1, item: null }] };
    const k = C.liveKey(w, site());
    // No talk: the key 0.28 made, so installing this uploads nothing new by itself.
    expect(C.siteKey(site())).toMatch(/^4:[0-9a-f]{16}$/);
    const one = await sealedTalk(["Can you look at the fence?"]);
    const two: Talk = { inbox: one.inbox, thread: [...one.thread, ...(await sealedTalk(["x", "Yes, tomorrow."])).thread.slice(1)] };
    const k1 = C.liveKey(w, site({ talk: one }));
    expect(k1).not.toBe(k);
    expect(C.liveKey(w, site({ talk: two }))).not.toBe(k1);
    expect(C.liveKey(w, site({ talk: JSON.parse(JSON.stringify(one)) }))).toBe(k1);
  });
});

test("the next tick comes after a minute, or as soon as the link's site file changes, during the tick too", async () => {
  const { nextTick, siteMark } = await import("../rootfs/opt/cain/feed/main.ts");
  const f = join(mkdtempSync(join(tmpdir(), "feed-next-")), "site.json");
  let slept = 0;
  const wait = async (writeAt?: number) => { slept = 0; await nextTick(f, siteMark(f), async (ms) => { if ((slept += ms) === writeAt) writeFileSync(f, "{}"); }); return slept; };
  expect(await wait()).toBe(60_000);
  expect(await wait(3_000)).toBe(3_000);
  expect(await wait()).toBe(60_000);
  await nextTick(f, "as it was before the tick", async () => { throw new Error("waited"); });
});
