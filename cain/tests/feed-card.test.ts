// Cain 0.27.6: the site filter's card in Discord (link/core.ts feedDry, feedDryTap, feedDryOwed) and its switch on disk
// (feed/switch.ts commit, under the answers lock). The link's tests use the rig's stand-in switch; the switch's own tests use a
// temp folder and the real flock.
import { describe, expect, test } from "bun:test";
import { closeSync, mkdirSync, mkdtempSync, readFileSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rig, MIN } from "./link-rig";
import { EXPIRED_TAP, FEED_BUSY, FEED_LOST, FEED_NONE, FEED_OFF, FEED_OFF_LINE, FEED_ON, FEED_ON_LINE, FEED_REPLACED, FEED_TITLE, FEED_UNCERTAIN,
  FEED_UNREADABLE, FEED_UNSAVED, FEED_BLOCKED, FEED_ENDED, FEED_SUPERSEDED, digest, feedAlready } from "../rootfs/opt/cain/link/core";
import { commit, decidedFor, pendingText, readDecision, Renamed, writeSynced } from "../rootfs/opt/cain/feed/switch.ts";
import { raiseAlarm } from "../rootfs/opt/cain/capfiles";
import { feedCli, takeLock } from "../rootfs/opt/cain/feed/main.ts";

const RUN_A = "0123456789abcdef";
const GEN_1 = "a1a1a1a1a1a1a1a1", GEN_2 = "b2b2b2b2b2b2b2b2";
const COUNTS = { rowsIn: 12, up: 8, term: 1, word: 2, other: 1, vocab: 3, allow: 1 };
// The rig's pending carries this filter digest and exporter; the feed asks with the whole binding (review round 1, item 6).
const OWN_EXP = { owner: "1".repeat(16), exporter: "2".repeat(16) };
async function feedCard(r: ReturnType<typeof rig>, id = RUN_A, gen = GEN_1, extra: object = {}) {
  r.feed.pending = gen; r.feed.id = id; r.feed.counts = COUNTS;
  const a = await r.link.feedDry({ id, gen, ...OWN_EXP, ...extra });
  expect(a.status).toBe("posted");
  return structuredClone(r.msg(a.message!));
}
const on = (id = RUN_A, gen = GEN_1) => `${FEED_ON}${id}:${gen}`;
const off = (id = RUN_A, gen = GEN_1) => `${FEED_OFF}${id}:${gen}`;
// Review round 2, item 1: the reply's own alarm, naming the tap's time.
const REPLY_ALARM = expect.stringMatching(/^surface-reply: a reply to your tap at \d{1,2}:\d\d [AP]M couldn't be sent$/);
const texts = (r: ReturnType<typeof rig>) => r.ephemerals().map((b: any) => b.content);

describe("the site filter's card (Cain 0.27.6)", () => {
  test("design 6: built from the counts alone, as 186 had it: the title, the counts in words, Turn on and Keep off; no id, generation or command", async () => {
    const r = rig();
    const m = await feedCard(r);
    expect(m.content.split("\n")[0]).toBe(FEED_TITLE);
    expect(m.content).toContain("Of 12 rows checked, 8 would go up and 4 would stay home: 1 for a private term, 3 for an unknown or name-like word.");
    expect(m.content).toContain("3 pass only because of the large word list and 1 only through your allow list");
    expect(m.content).toContain("Until you tap, your site keeps what it last showed.");
    for (const x of [RUN_A, GEN_1]) expect(m.content).not.toContain(x);
    expect(m.content).not.toMatch(/docker|sudo|\/data\/|bun |enable/);
    expect(r.buttons(m.id)).toEqual(["Turn on", "Keep off"]);
    expect(r.ids(m.id)).toEqual([on(), off()]);
    expect((await r.link.feedDry({ id: RUN_A, gen: GEN_1, ...OWN_EXP })).status).toBe("open");
    expect(r.posts()).toBe(1);
    expect((await feedCard(rig(), RUN_A, GEN_1, { why: "again" })).content).toContain("This is your filter run again");
    expect((await feedCard(rig(), RUN_A, GEN_1, { why: "vocab" })).content).toContain("Many new rows would go up only through a word list");
  });

  test("one request is one generation: a new one replaces the old card, whose buttons then commit nothing", async () => {
    const r = rig();
    const a = await feedCard(r, RUN_A, GEN_1);
    const b = await feedCard(r, RUN_A, GEN_2);
    expect(r.ids(b.id)).toEqual([on(RUN_A, GEN_2), off(RUN_A, GEN_2)]);
    expect(r.msg(a.id).content.endsWith(FEED_REPLACED)).toBe(true);
    expect(await r.tap(a, on())).toMatch(/^dead/);
    expect(r.feed.commits).toBe(0);
  });

  test("a card goes only to the request pending names; another, none or an unreadable pending is refused; bad input too", async () => {
    const r = rig();
    r.feed.pending = GEN_2;
    await expect(r.link.feedDry({ id: RUN_A, gen: GEN_1, ...OWN_EXP })).rejects.toThrow("another filter run waits");
    r.feed.pending = null;
    await expect(r.link.feedDry({ id: RUN_A, gen: GEN_1, ...OWN_EXP })).rejects.toThrow("no filter run waits");
    r.feed.bad = true;
    await expect(r.link.feedDry({ id: RUN_A, gen: GEN_1, ...OWN_EXP })).rejects.toThrow("can't be read");
    r.feed.bad = false; r.feed.pending = GEN_1;
    await expect(r.link.feedDry({ id: "x", gen: GEN_1, ...OWN_EXP })).rejects.toThrow("16 hex");
    await expect(r.link.feedDry({ id: RUN_A, gen: GEN_1, ...OWN_EXP, why: "x" })).rejects.toThrow("again or vocab");
    r.feed.id = "f".repeat(16);
    await expect(r.link.feedDry({ id: RUN_A, gen: GEN_1, ...OWN_EXP })).rejects.toThrow("another filter run waits");
    expect(r.posts()).toBe(0);
  });

  test("a tap from anyone else, or a filter button on another card, commits nothing and leaves the card up", async () => {
    const r = rig();
    const m = await feedCard(r);
    expect(await r.tap(m, on(), { user: { id: "333" } })).toContain("not the owner");
    expect(r.buttons(m.id)).toEqual(["Turn on", "Keep off"]);
    const other = r.his("hello");
    (r.link as any).d.save({ ...r.state(), messages: { ...r.state().messages, [other.id]: { digest: digest("hello", []), until: Date.now() + 1e9, kind: "plain", item: "none" } } });
    expect(await r.tap(other, on())).toMatch(/^dead: a filter button on another card/);
    expect(r.feed.commits).toBe(0);
  });

});

describe("design 2: a tap changes nothing unless Discord confirmed the acknowledgement", () => {
  test("an acknowledgement that failed (or whose answer is unknown) commits nothing, keeps no intent and leaves the card up", async () => {
    const r = rig();
    const m = await feedCard(r);
    r.failing.add("/interactions/");
    expect(await r.tap(m, on())).toBe("refused: not acknowledged");
    expect(r.feed.commits).toBe(0);
    expect(r.state().messages[m.id].feedDry!.taps).toBeUndefined();
    expect(r.state().messages[m.id].outcome).toBeUndefined();
    expect(r.buttons(m.id)).toEqual(["Turn on", "Keep off"]);
    expect(r.logs.some((l) => l.includes("wasn't acknowledged"))).toBe(true);
    // He taps again once Discord answers: it goes through.
    r.failing.delete("/interactions/");
    expect(await r.tap(m, on())).toBe("filter enabled");
    expect(r.feed.enabled).toEqual([GEN_1]);
  });

  test("after the acknowledgement: intent kept, then commit, then the outcome, the card's edit and the follow-up, in that order", async () => {
    const r = rig();
    const m = await feedCard(r);
    const d = (r.link as any).d, orig = d.feedCommit;
    const order: string[] = [];
    let seen: any;
    r.spy.onCall = (method, path) => { order.push(path.startsWith("/interactions/") ? "ack" : method === "PATCH" ? "edit" : path.startsWith("/webhooks/") ? "follow-up" : ""); };
    d.feedCommit = async (w: any, g: any) => { order.push("commit"); seen = r.state().messages[m.id].feedDry!.taps; return orig(w, g); };
    expect(await r.tap(m, on())).toBe("filter enabled");
    expect(order.filter(Boolean)).toEqual(["ack", "commit", "edit", "follow-up"]);
    // The intent carries the request's whole binding; its token stays in memory only (review round 1, items 6 and 11).
    expect(Object.values(seen)).toEqual([{ which: "enabled", at: r.t.now, bind: { id: RUN_A, gen: GEN_1, ...OWN_EXP } }]);
    expect(JSON.stringify(r.state())).not.toContain('"token"');
    expect(r.msg(m.id).content.endsWith(`\n\n${FEED_ON_LINE}`)).toBe(true);
    expect(r.msg(m.id).components).toEqual([]);
    expect(texts(r)).toEqual([FEED_ON_LINE]);
    expect(r.state().messages[m.id].feedDry).toEqual({ id: RUN_A, gen: GEN_1, ...OWN_EXP });
    expect(r.relayed).toEqual([]);   // nothing for Cain to say: the card says it
    expect(await r.tap(m, off())).toMatch(/^dead/);
    expect(r.feed.commits).toBe(1);
  });

  test("an intent that can't be kept touches no switch, and he is told", async () => {
    const r = rig();
    const m = await feedCard(r);
    r.saveFail.in = 1;
    expect(await r.tap(m, on())).toBe("refused: unsaved");
    expect(r.feed.commits).toBe(0);
    expect(texts(r)).toEqual([FEED_UNSAVED]);
  });

  test("a save that fails after the commit leaves the intent; the worker settles it from the answer on disk", async () => {
    const r = rig();
    const m = await feedCard(r, RUN_A, GEN_1);
    r.saveFail.in = 2;
    expect(await r.tap(m, off())).toBe("done: settled later");
    expect(r.feed.declined).toEqual([GEN_1]);
    expect(Object.values(r.state().messages[m.id].feedDry!.taps!)[0].say).toBeUndefined();
    // An answer file that can't be read leaves it for the next try: never taken as nothing kept.
    r.feed.answersBad = true;
    expect(await r.link.feedDryConfirmOwed()).toBe(0);
    expect(r.state().messages[m.id].feedDry!.taps).toBeDefined();
    r.feed.answersBad = false;
    expect(await r.link.feedDryConfirmOwed()).toBe(1);
    expect(r.msg(m.id).content.endsWith(FEED_OFF_LINE)).toBe(true);
    expect(texts(r)).toEqual([FEED_OFF_LINE]);
    expect(r.state().messages[m.id].feedDry!.taps).toBeUndefined();
    expect(r.feed.commits).toBe(1);
  });

  test("item 11: an intent whose commit never ran (the link restarted mid-tap) is settled as nothing changed; with no token, the alarm tells him", async () => {
    const r = rig();
    const m = await feedCard(r);
    const s = r.state();
    s.messages[m.id].feedDry!.taps = { "77": { which: "enabled", at: r.t.now, bind: { id: RUN_A, gen: GEN_1, ...OWN_EXP } } };
    (r.link as any).d.save(s);
    r.alarmRefuse.n = 1;
    await r.link.feedDryConfirmOwed();
    // notice.sh didn't take it: kept, settled, not told yet.
    expect(r.alarms).toEqual([]);
    expect(r.state().messages[m.id].feedDry!.taps!["77"]).toMatchObject({ say: FEED_LOST });
    expect(r.state().messages[m.id].feedDry!.taps!["77"].told).toBeUndefined();
    await r.link.feedDryConfirmOwed();
    await r.link.feedDryConfirmOwed();
    expect(texts(r)).toEqual([]);
    expect(r.alarms).toEqual([REPLY_ALARM]);
    expect(r.state().messages[m.id].feedDry!.taps).toBeUndefined();
    expect(r.state().messages[m.id].outcome).toBeUndefined();
    expect(r.buttons(m.id)).toEqual(["Turn on", "Keep off"]);
  });

  test("item 2: an unresolved intent is checked against its deadline too: told once, kept until it settles, never told again", async () => {
    const r = rig();
    const m = await feedCard(r);
    r.saveFail.in = 2;
    expect(await r.tap(m, on())).toBe("done: settled later");
    r.feed.answersBad = true;
    await r.link.feedDryConfirmOwed();
    expect(r.alarms).toEqual([]);
    r.t.now += 15 * MIN;
    await r.link.feedDryConfirmOwed();
    await r.link.feedDryConfirmOwed();
    expect(r.alarms).toEqual([REPLY_ALARM]);
    const tap = Object.values(r.state().messages[m.id].feedDry!.taps!)[0];
    expect([tap.told, tap.say]).toEqual([true, undefined]);
    r.feed.answersBad = false;
    await r.link.feedDryConfirmOwed();
    expect(r.state().messages[m.id].feedDry!.taps).toBeUndefined();
    expect(r.msg(m.id).content.endsWith(FEED_ON_LINE)).toBe(true);
    expect(texts(r)).toEqual([]);
    expect(r.alarms.length).toBe(1);
    // Review round 2, item 1: the record it was raised for is settled, so the link clears it.
    expect(r.cleared).toEqual(["surfacereply"]);
  });

  test("item 4: an answer file that can't be read blocks the tap: he's told it can't be saved and he's been alerted, never to tap again", async () => {
    const r = rig();
    const m = await feedCard(r);
    r.feed.blocked = true;
    expect(await r.tap(m, on())).toBe("refused: blocked");
    expect(texts(r)).toEqual([FEED_BLOCKED]);
    expect(FEED_BLOCKED).not.toMatch(/tap again/i);
    expect(r.buttons(m.id)).toEqual(["Turn on", "Keep off"]);
  });

  test("item 3: an open card is checked in Discord: posted again only once Discord says it was deleted; a check that can't tell fails the ask", async () => {
    const r = rig();
    const m = await feedCard(r);
    expect((await r.link.feedDry({ id: RUN_A, gen: GEN_1, ...OWN_EXP })).status).toBe("open");
    r.failing.add(`GET /channels/`);
    await expect(r.link.feedDry({ id: RUN_A, gen: GEN_1, ...OWN_EXP })).rejects.toThrow("discord 500");
    r.failing.clear();
    expect(r.posts()).toBe(1);
    r.spy.onCall = (method, path) => { if (method === "GET" && path.endsWith(`/messages/${m.id}`)) throw new Error("discord 404: Unknown Message"); };
    const again = await r.link.feedDry({ id: RUN_A, gen: GEN_1, ...OWN_EXP });
    r.spy.onCall = null;
    expect(again.status).toBe("posted");
    expect(again.message).not.toBe(m.id);
    expect(r.posts()).toBe(2);
    expect(r.state().messages[m.id]).toMatchObject({ outcome: "expired", buttons: false });
    expect((await r.link.feedDry({ id: RUN_A, gen: GEN_1, ...OWN_EXP })).status).toBe("open");
  });

  test("item 6: the card goes only for pending's whole binding: another filter digest or exporter is another run", async () => {
    const r = rig();
    r.feed.pending = GEN_1; r.feed.id = RUN_A;
    for (const x of [{ owner: "3".repeat(16) }, { exporter: "3".repeat(16) }])
      await expect(r.link.feedDry({ id: RUN_A, gen: GEN_1, ...OWN_EXP, ...x })).rejects.toThrow("another filter run waits");
    await expect(r.link.feedDry({ id: RUN_A, gen: GEN_1 })).rejects.toThrow("16 hex");
    expect(r.posts()).toBe(0);
  });

  test("item 13: a request that ends without an answer has its card retired, the current one kept", async () => {
    const r = rig();
    const a = await feedCard(r, RUN_A, GEN_1);
    expect(await r.link.feedDry({ end: true, keep: GEN_1 })).toEqual({ status: "ended", said: "" });
    expect(r.buttons(a.id)).toEqual(["Turn on", "Keep off"]);
    expect(await r.link.feedDry({ end: true })).toEqual({ status: "ended", said: "" });
    expect(r.msg(a.id).content.endsWith(FEED_ENDED)).toBe(true);
    expect(r.msg(a.id).components).toEqual([]);
    expect(await r.tap(a, on())).toMatch(/^dead/);
    expect(r.feed.commits).toBe(0);
  });

  test("every outcome that changed nothing is told as a follow-up, and the card stays up", async () => {
    for (const [set, say] of [["busy", FEED_BUSY], ["answersBad", FEED_UNREADABLE], ["uncertain", FEED_UNCERTAIN]] as const) {
      const r = rig();
      const m = await feedCard(r);
      (r.feed as any)[set] = true;
      expect(await r.tap(m, on())).toBe(`refused: ${set === "answersBad" ? "unreadable" : set}`);
      expect(texts(r)).toEqual([say]);
      expect(r.buttons(m.id)).toEqual(["Turn on", "Keep off"]);
      expect(r.feed.enabled).toEqual([]);
    }
    const r = rig();
    const m = await feedCard(r);
    r.feed.pending = null;
    expect(await r.tap(m, on())).toBe("refused: none");
    expect(texts(r)).toEqual([FEED_NONE]);
    // Another run waits: the buttons come off.
    const r2 = rig();
    const m2 = await feedCard(r2);
    r2.feed.pending = GEN_2;
    expect(await r2.tap(m2, on())).toBe("dead: not the waiting filter run");
    expect(texts(r2)).toEqual([EXPIRED_TAP]);
    expect(r2.msg(m2.id).components).toEqual([]);
  });

  test("design 3, as the tap sees it: the opposite answer is refused and the kept one shown", async () => {
    const r = rig();
    const m = await feedCard(r);
    r.feed.declined.push(GEN_1);
    expect(await r.tap(m, on())).toBe("refused: already declined");
    expect(r.feed.enabled).toEqual([]);
    expect(texts(r)).toEqual([feedAlready("declined")]);
    expect(r.msg(m.id).content.endsWith(FEED_OFF_LINE)).toBe(true);
  });

  test("owed follow-ups are kept per interaction: a later tap never overwrites an earlier one's", async () => {
    const r = rig();
    const m = await feedCard(r);
    r.failing.add("/webhooks/");
    r.feed.busy = true;
    expect(await r.tap(m, on())).toBe("refused: busy");
    r.feed.busy = false;
    expect(await r.tap(m, on(), { id: "12", token: "t2" })).toBe("filter enabled");
    const taps = r.state().messages[m.id].feedDry!.taps!;
    expect(Object.keys(taps).sort()).toEqual(["11", "12"]);
    expect([taps["11"].say, taps["12"].say]).toEqual([FEED_BUSY, FEED_ON_LINE]);
    r.failing.delete("/webhooks/");
    await r.link.feedDryConfirmOwed();
    const sent = r.calls.filter((c) => c.path.startsWith("/webhooks/") && !r.failing.size).map((c) => `${c.path.split("/").pop()} ${c.body.content}`);
    expect(sent.slice(-2).sort()).toEqual([`t ${FEED_BUSY}`, `t2 ${FEED_ON_LINE}`]);
    expect(r.state().messages[m.id].feedDry!.taps).toBeUndefined();
  });

  test("a follow-up that can't be delivered within its window raises the card's alarm once", async () => {
    const r = rig();
    const m = await feedCard(r);
    r.failing.add("/webhooks/");
    expect(await r.tap(m, on())).toBe("filter enabled");
    await r.link.feedDryConfirmOwed();
    expect(r.alarms).toEqual([]);
    r.t.now += 15 * MIN;
    await r.link.feedDryConfirmOwed();
    await r.link.feedDryConfirmOwed();
    expect(r.alarms).toEqual([REPLY_ALARM]);
    expect(r.state().messages[m.id].feedDry!.taps).toBeUndefined();
  });

  test("a card edit Discord didn't take is tried again by the link's sweep from the record, never by committing again", async () => {
    const r = rig();
    const m = await feedCard(r);
    r.failing.add("PATCH");
    expect(await r.tap(m, on())).toBe("filter enabled");
    expect(r.state().messages[m.id].buttons).toBe(true);
    r.failing.delete("PATCH");
    await (r.link as any).stripDue();
    expect(r.msg(m.id).content.endsWith(FEED_ON_LINE)).toBe(true);
    expect(r.state().messages[m.id].feedDry).toEqual({ id: RUN_A, gen: GEN_1, ...OWN_EXP });
    expect(r.feed.commits).toBe(1);
  });
});

// The switch on disk: a temp feed folder, the real flock.
const C0 = { rowsIn: 10, term: 1, word: 1, other: 0, up: 8, vocab: 0, allow: 0 };
const OWNER = "1".repeat(16), EXP = "2".repeat(16);
const B = (gen: string, more: object = {}) => ({ id: RUN_A, gen, owner: OWNER, exporter: EXP, ...more });
function folder(gen = GEN_1) {
  const dir = mkdtempSync(join(tmpdir(), "feed-switch-"));
  writeFileSync(join(dir, "pending"), pendingText({ gen, id: RUN_A, owner: OWNER, exporter: EXP, at: Date.UTC(2026, 11, 1), counts: C0 }));
  return dir;
}

describe("design 3: one answer per run, exclusive (feed/switch.ts commit)", () => {
  test("done writes the whole binding and consumes pending; already; the opposite answer is refused", async () => {
    const dir = folder();
    expect(await commit(dir, "enabled", B(GEN_1))).toEqual({ status: "done", id: RUN_A });
    expect(readFileSync(join(dir, "enabled"), "utf8")).toBe(`${RUN_A} ${GEN_1} ${OWNER} ${EXP}\n`);
    expect(existsSync(join(dir, "pending"))).toBe(false);
    expect(await commit(dir, "enabled", B(GEN_1))).toEqual({ status: "already", id: RUN_A });
    expect(await commit(dir, "declined", B(GEN_1))).toEqual({ status: "decided", id: RUN_A, was: "enabled" });
    expect(existsSync(join(dir, "declined"))).toBe(false);
    const d2 = folder();
    expect((await commit(d2, "declined", B(GEN_1))).status).toBe("done");
    writeFileSync(join(d2, "pending"), pendingText({ gen: GEN_1, id: RUN_A, owner: OWNER, exporter: EXP, at: 1, counts: C0 }));
    expect(await commit(d2, "enabled", B(GEN_1))).toEqual({ status: "decided", id: RUN_A, was: "declined" });
    expect(existsSync(join(d2, "enabled"))).toBe(false);
  });

  test("none, other, an unreadable pending, and a bad generation", async () => {
    const dir = folder(GEN_2);
    expect((await commit(dir, "enabled", B(GEN_1))).status).toBe("other");
    writeFileSync(join(dir, "pending"), "{");
    expect((await commit(dir, "enabled", B(GEN_1))).status).toBe("unreadable");
    const none = mkdtempSync(join(tmpdir(), "feed-switch-"));
    expect((await commit(none, "enabled", B(GEN_1))).status).toBe("none");
    expect((await commit(none, "enabled", B("zz"))).status).toBe("failed");
  });

  test("an unreadable or invalid answer file refuses, never treated as absent", async () => {
    for (const bad of ["garbage\n", `${RUN_A} ${GEN_1}\n`, "dir"]) {
      for (const name of ["enabled", "declined"]) {
        const dir = folder();
        if (bad === "dir") mkdirSync(join(dir, name)); else writeFileSync(join(dir, name), bad);
        const r = await commit(dir, name === "enabled" ? "declined" : "enabled", B(GEN_1));
        expect(r.status).toBe("blocked");
        expect(existsSync(join(dir, "pending"))).toBe(true);
        expect(readDecision(dir, name).state).toBe("bad");
      }
    }
  });

  test("a sync error after the rename is read back: done when the answer is on disk, uncertain when it isn't", async () => {
    const dir = folder();
    const after = await commit(dir, "enabled", B(GEN_1), { write: (p, b) => { writeSynced(p, b); throw new Renamed("EIO"); } });
    expect(after).toEqual({ status: "done", id: RUN_A });
    const d2 = folder();
    const lost = await commit(d2, "enabled", B(GEN_1), { write: () => { throw new Renamed("EIO"); } });
    expect(lost.status).toBe("uncertain");
    expect(existsSync(join(d2, "pending"))).toBe(true);
    const d3 = folder();
    expect((await commit(d3, "enabled", B(GEN_1), { write: () => { throw new Error("ENOSPC"); } })).status).toBe("failed");
  });
});

describe("review round 1 of 0.27.6: the switch's binding and its sync", () => {
  test("item 6: the whole binding is compared: pending with another filter digest or exporter is another run, and an answer for one is no answer for the other", async () => {
    for (const x of [{ owner: "3".repeat(16) }, { exporter: "3".repeat(16) }, { id: "4".repeat(16) }]) {
      const dir = folder();
      expect((await commit(dir, "enabled", B(GEN_1, x))).status).toBe("other");
      expect(existsSync(join(dir, "enabled"))).toBe(false);
      expect(existsSync(join(dir, "pending"))).toBe(true);
      // An answer kept for this generation under another binding: no answer for this request, and pending is kept.
      writeFileSync(join(dir, "enabled"), `${RUN_A} ${GEN_1} ${OWNER} ${EXP}\n`);
      writeFileSync(join(dir, "pending"), pendingText({ gen: GEN_1, id: RUN_A, owner: OWNER, exporter: EXP, at: 1, counts: C0, ...x }));
      expect((await commit(dir, "declined", B(GEN_1, x))).status).toBe("done");
    }
  });

  test("item 10: the folder's sync is tried again; if it still fails, the commit is uncertain even when the answer reads back", async () => {
    const dir = folder();
    let n = 0;
    const r = await commit(dir, "enabled", B(GEN_1), { write: (p, b) => { writeSynced(p, b); throw new Renamed("EIO"); }, sync: () => { n++; throw new Error("EIO"); } });
    expect(r.status).toBe("uncertain");
    expect(n).toBe(1);
    expect(existsSync(join(dir, "pending"))).toBe(true);
    // A sync that takes after the failed one: done.
    expect((await commit(folder(), "enabled", B(GEN_1), { write: (p, b) => { writeSynced(p, b); throw new Renamed("EIO"); }, sync: () => {} })).status).toBe("done");
  });
});

describe("design 1: the answers lock is apart from the tick lock", () => {
  test("a commit goes through while the tick lock is held; a held answers lock is busy only after its tries", async () => {
    const dir = folder();
    const tick = takeLock(join(dir, ".lock"))!;
    expect(tick).not.toBeNull();
    const held = takeLock(join(dir, ".answers.lock"))!;
    const t0 = Date.now();
    expect((await commit(dir, "enabled", B(GEN_1), { tries: 3 })).status).toBe("busy");
    expect(Date.now() - t0).toBeGreaterThanOrEqual(450);
    expect(existsSync(join(dir, "enabled"))).toBe(false);
    closeSync(held);
    expect((await commit(dir, "enabled", B(GEN_1))).status).toBe("done");
    closeSync(tick);
  });
});

describe("design 5: the shell fallback, root only, through the same commit", () => {
  test("waiting reports the run and exits 0; enable <generation> commits it; non-root and bad usage refused", async () => {
    const dir = folder();
    expect((await feedCli(["waiting"], dir, 1000)).code).toBe(1);
    const w = await feedCli(["waiting"], dir, 0);
    expect(w.code).toBe(0);
    expect(w.out).toContain("of 10 rows, 8 would go up");
    expect(w.out).toContain(`enable ${GEN_1}`);
    expect((await feedCli(["enable", GEN_2], dir, 0)).code).toBe(1);
    expect(await feedCli(["enable", GEN_1], dir, 0)).toEqual({ code: 0, out: "turned on: your site uploads within a few minutes" });
    expect(readFileSync(join(dir, "enabled"), "utf8")).toBe(`${RUN_A} ${GEN_1} ${OWNER} ${EXP}\n`);
    expect((await feedCli(["waiting"], dir, 0)).code).toBe(1);
    expect((await feedCli(["enable", GEN_1, "x"], dir, 0)).code).toBe(2);
    const held = takeLock(join(dir, ".answers.lock"))!;
    writeFileSync(join(dir, "pending"), pendingText({ gen: GEN_2, id: RUN_A, owner: OWNER, exporter: EXP, at: 1, counts: C0 }));
    expect((await feedCli(["enable", GEN_2], dir, 0)).code).toBe(75);
    closeSync(held);
  });
});

describe("review round 2 of 0.27.6", () => {
  test("item 1: a committed tap whose reply fails raises surface-reply; a card check and the request ending never clear it", async () => {
    const r = rig();
    const m = await feedCard(r);
    r.failing.add("/webhooks/");
    expect(await r.tap(m, on())).toBe("filter enabled");
    r.t.now += 15 * MIN;
    await r.link.feedDryConfirmOwed();
    expect(r.alarms).toEqual([REPLY_ALARM]);
    expect(r.alarms[0]).not.toContain("surface-card");
    // The feed's card check succeeds (the card is answered: done) and its request ends: neither clears the reply's alarm.
    expect((await r.link.feedDry({ id: RUN_A, gen: GEN_1, ...OWN_EXP })).status).toBe("done");
    expect(await r.link.feedDry({ end: true })).toEqual({ status: "ended", said: "" });
    await r.link.feedDryConfirmOwed();
    expect(r.cleared).toEqual([]);
    expect(r.alarms).toEqual([REPLY_ALARM]);
  });

  test("item 1: notice.sh keeps surface-reply in its own group: clearing the card's group leaves it standing", () => {
    const src = readFileSync(join(import.meta.dir, "..", "rootfs", "opt", "cain", "notice.sh"), "utf8");
    expect(src).toContain("surface-reply) echo surfacereply ;;");
    const d = mkdtempSync(join(tmpdir(), "reply-alarm-"));
    mkdirSync(join(d, "opt"));
    writeFileSync(join(d, "opt", "alert.sh"), "#!/bin/bash\nexit 0\n", { mode: 0o755 });
    const env = { ...process.env, NOTICE_OPT: join(d, "opt"), NOTICE_DATA: d, NOTICE_OPTIONS: join(d, "none.json"), NOTICE_PROBED: join(d, "probed") };
    const run = (...a: string[]) => Bun.spawnSync(["bash", join(import.meta.dir, "..", "rootfs", "opt", "cain", "notice.sh"), ...a], { env, stdout: "pipe", stderr: "pipe" });
    expect(run("tell", "surface-reply", "a reply to your tap at 3:42 PM couldn't be sent").exitCode).toBe(0);
    expect(run("tell", "surface-card", "tried 5 times").exitCode).toBe(0);
    expect(run("clear", "surfacecard").exitCode).toBe(0);
    const state = (g: string) => readFileSync(join(d, "c1", "notice.d", g), "utf8");
    expect(existsSync(join(d, "c1", "notice.d", "surfacecard"))).toBe(false);
    expect(state("surfacereply")).toContain("surface-reply");
    expect(run("clear", "surfacereply").exitCode).toBe(0);
    expect(existsSync(join(d, "c1", "notice.d", "surfacereply"))).toBe(false);
  });

  test("item 2: told means notice.sh exit 0; any other code, or an alarm that answers nothing, isn't told", async () => {
    const d = mkdtempSync(join(tmpdir(), "raise-"));
    const stub = (code: number) => { const f = join(d, `n${code}`); writeFileSync(f, `#!/bin/sh\nexit ${code}\n`, { mode: 0o755 }); return f; };
    const quiet = () => {};
    expect(raiseAlarm("x", quiet, "surface-reply", stub(0))).toBe(true);
    for (const c of [1, 2, 5, 75]) expect([c, raiseAlarm("x", quiet, "surface-reply", stub(c))]).toEqual([c, false]);
    expect(raiseAlarm("x", quiet, "surface-reply", join(d, "missing"))).toBe(false);
    expect(readFileSync(join(import.meta.dir, "..", "rootfs", "opt", "cain", "link", "main.ts"), "utf8")).toContain("alarm: (kind, cause) => raiseAlarm(cause, capLog, kind),");
    const r = rig();
    const m = await feedCard(r);
    r.failing.add("/webhooks/");
    (r.link as any).d.alarm = () => undefined;
    expect(await r.tap(m, on())).toBe("filter enabled");
    r.t.now += 15 * MIN;
    await r.link.feedDryConfirmOwed();
    const tap = Object.values(r.state().messages[m.id].feedDry!.taps!)[0];
    expect(tap.told).toBeUndefined();
  });

  test("item 3: a tap still owed on a card a newer request replaced is settled as that, never from the answer on disk", async () => {
    const r = rig();
    const m = await feedCard(r, RUN_A, GEN_1);
    const s = r.state();
    s.messages[m.id].feedDry!.taps = { "77": { which: "enabled", at: r.t.now, bind: { id: RUN_A, gen: GEN_1, ...OWN_EXP } } };
    (r.link as any).d.save(s);
    r.feed.enabled.push(GEN_1);   // an answer on disk for the old request, kept before the feed replaced it
    await feedCard(r, RUN_A, GEN_2);
    await r.link.feedDryConfirmOwed();
    expect(r.state().messages[m.id].outcome).toBe("replaced");
    expect(r.state().messages[m.id].feedDry!.taps).toBeUndefined();
    expect(texts(r)).toEqual([]);
    expect(r.alarms).toEqual([REPLY_ALARM]);
    expect(FEED_SUPERSEDED).toContain("changed nothing");
  });

  test("item 4: a card is reused only with all four fields and both its buttons; otherwise it is retired and a new one posted", async () => {
    const r = rig();
    const a = await feedCard(r);
    const s = r.state();
    s.messages[a.id].feedDry!.owner = "3".repeat(16);   // a record of this generation under another binding
    (r.link as any).d.save(s);
    const b = await r.link.feedDry({ id: RUN_A, gen: GEN_1, ...OWN_EXP });
    expect(b.status).toBe("posted");
    expect(r.state().messages[a.id].outcome).toBe("replaced");
    expect(r.msg(a.id).components).toEqual([]);
    // There in Discord, but its buttons aren't: retired, a new card posted.
    r.posted[b.message!].components = [];
    const c = await r.link.feedDry({ id: RUN_A, gen: GEN_1, ...OWN_EXP });
    expect(c.status).toBe("posted");
    expect(c.message).not.toBe(b.message);
    expect(r.state().messages[b.message!]).toMatchObject({ outcome: "replaced", buttons: false });
    expect(r.posts()).toBe(3);
    expect((await r.link.feedDry({ id: RUN_A, gen: GEN_1, ...OWN_EXP })).status).toBe("open");
    // Its record without buttons isn't reused either.
    const t = r.state();
    t.messages[c.message!].buttons = false;
    (r.link as any).d.save(t);
    expect((await r.link.feedDry({ id: RUN_A, gen: GEN_1, ...OWN_EXP })).status).toBe("posted");
  });

  test("item 5: an answer already on disk is confirmed only once the folder syncs; otherwise it stays uncertain", async () => {
    const dir = folder();
    expect((await commit(dir, "enabled", B(GEN_1))).status).toBe("done");
    let n = 0;
    const r = await commit(dir, "enabled", B(GEN_1), { sync: () => { n++; throw new Error("EIO"); } });
    expect(r.status).toBe("uncertain");
    expect(n).toBe(1);
    expect((await commit(dir, "declined", B(GEN_1), { sync: () => { throw new Error("EIO"); } })).status).toBe("uncertain");
    expect(await commit(dir, "enabled", B(GEN_1), { sync: () => {} })).toEqual({ status: "already", id: RUN_A });
    // The owed tap's recovery reads through decidedFor: a failed sync throws, so the tap waits (never confirmed).
    expect(() => decidedFor(dir, B(GEN_1), () => { throw new Error("EIO"); })).toThrow("EIO");
    expect(decidedFor(dir, B(GEN_1), () => {})).toBe("enabled");
    expect(decidedFor(dir, B(GEN_2), () => { throw new Error("EIO"); })).toBeNull();
  });

  test("item 6: the shell enable with an unreadable pending says why", async () => {
    const dir = folder();
    writeFileSync(join(dir, "pending"), "{");
    const r = await feedCli(["enable", GEN_1], dir, 0);
    expect(r).toEqual({ code: 1, out: "nothing changed: the waiting run can't be read (pending isn't JSON)" });
  });
});
