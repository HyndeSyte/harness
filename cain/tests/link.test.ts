import { describe, expect, test } from "bun:test";
import { INTENTS, Protocol, STOP } from "../rootfs/opt/cain/link/core";
import { BOT, DM, OWNER, rig } from "./link-rig";

const undoRows = [{ type: 1, components: [{ type: 2, style: 2, label: "Undo", custom_id: "k:c:abc" },
                                           { type: 2, style: 2, label: "Stop", custom_id: STOP }] }];

describe("cards from the calendar specialist", () => {
  test("are held for Cain, who is told, and shown unchanged when he says so", async () => {
    const r = rig();
    const id = await r.link.addCard({ text: "Moved the dentist to Thu 2 PM.", rows: undoRows, kind: "reply" });
    expect(Object.keys(r.posted)).toEqual([]);
    expect(r.relayed[0]).toContain(`card ${id}`);
    expect(r.relayed[0]).toContain(`keeper.sh show ${id} --item`);
    await r.link.show(id, { item: "none" });
    expect(r.last().content).toBe("Moved the dentist to Thu 2 PM.");
    expect(r.last().components).toEqual(undoRows);
    await r.link.show(id, { item: "none" });
    expect(Object.keys(r.posted).length).toBe(1);                     // shown once
  });

  test("are shown only with an item: its PENDING id, or none", async () => {
    const r = rig();
    const id = await r.link.addCard({ text: "Moved it.", rows: undoRows });
    await expect(r.link.show(id, {})).rejects.toThrow("needs an item");
    await expect(r.link.show(id, { item: "P 08" })).rejects.toThrow("PENDING id");
    expect(Object.keys(r.posted)).toEqual([]);
  });

  test("Stop notices go straight out", async () => {
    const r = rig();
    await r.link.addCard({ text: "Stopped.", rows: [], kind: "stopped" });
    expect(r.last().content).toBe("Stopped.");
    expect(r.relayed).toEqual([]);
  });

  test("a specialist can't make buttons that speak for Cain", async () => {
    const r = rig();
    const bad = [{ type: 1, components: [{ type: 2, style: 2, label: "Yes", custom_id: "q:x:0" }] }];
    const id = await r.link.addCard({ text: "x", rows: bad });
    await r.link.show(id, { item: "none" });
    expect(r.last().components).toEqual([]);
  });

  test("/card-of says which card a message is, and its item and question", async () => {
    const r = rig();
    const id = await r.link.addCard({ text: "Moved it.", rows: undoRows });
    const m = await r.link.show(id, { item: "P06", question: "Q1" });
    expect(r.link.cardInfo(m)).toEqual({ card: id, item: "P06", question: "Q1", buttons: ["Undo", "Stop"], live: true });
    expect(r.link.cardOf(m)).toBe(id);
    expect(r.link.cardInfo("123")).toEqual({ card: null, item: null, question: null, buttons: [], live: null });
  });
});

describe("taps", () => {
  test("on a shown card go back to the specialist with the card's id", async () => {
    const r = rig();
    const id = await r.link.addCard({ text: "Moved it.", rows: undoRows });
    await r.link.show(id, { item: "none" });
    expect(await r.tap(r.last(), "k:c:abc")).toBe("to specialist");
    expect(r.answers()).toEqual([6]);
    expect(r.harness[0]).toEqual(["/press", { id: "11", token: "t", app: BOT, custom_id: "k:c:abc", message_id: id }]);
  });

  test("on a card someone rewrote are refused", async () => {
    const r = rig();
    await r.link.show(await r.link.addCard({ text: "Undo: dentist Thu?", rows: undoRows }), { item: "none" });
    const msg = { ...r.last(), content: "Undo: add lunch Friday?" };
    expect(await r.tap(msg, "k:c:abc")).toContain("changed");
    expect(r.harness).toEqual([]);
  });

  for (const [over, why] of [
    [{ user: { id: "333" } }, "not the owner"],
    [{ guild_id: "5", member: {} }, "not in the DM"],
    [{ channel_id: "444" }, "not the DM"],
  ] as const) {
    test(`from anyone or anywhere else are refused: ${why}`, async () => {
      const r = rig();
      await r.link.show(await r.link.addCard({ text: "x", rows: undoRows }), { item: "none" });
      expect(await r.tap(r.last(), "k:c:abc", over)).toContain(why);
      expect(r.harness).toEqual([]);
      expect(r.answers()).toEqual([6]);                               // acknowledged, nothing changed
    });
  }

  test("are refused when Cain is paired with someone other than the bot's owner", async () => {
    const r = rig({ paired: "31337" });
    await r.link.show(await r.link.addCard({ text: "x", rows: undoRows }), { item: "none" });
    expect(await r.tap(r.last(), "k:c:abc")).toContain("paired");
  });

  test("on Cain's question go to Cain once, and the card says what he answered", async () => {
    const r = rig();
    await r.link.ask({ text: "Book the plumber for Tuesday?", options: ["Yes", "Not now"], item: "none" });
    const q = structuredClone(r.last());                               // as his phone still shows it
    expect(q.components[0].components.map((c: any) => c.label)).toEqual(["Yes", "Not now"]);
    expect(await r.tap(q, q.components[0].components[0].custom_id)).toBe("to Cain");
    expect(r.answers()).toEqual([7]);
    expect(r.updates()[0]).toEqual({ content: "Book the plumber for Tuesday?\n\nYou answered: Yes", components: [],
      allowed_mentions: { parse: [] }, flags: 4 });   // previews off (0.13.0)
    expect(r.relayed).toEqual([`Dane tapped "Yes" on your question: "Book the plumber for Tuesday?" (Discord message ${q.id}; its card shows his answer. If it needs words from you, reply with reply_to ${q.id})`]);
    expect(await r.tap(q, q.components[0].components[1].custom_id)).toBe("dead: answered");
    expect(r.relayed.length).toBe(1);
  });

  test("Cain's plugin keeps its own buttons", async () => {
    const r = rig();
    expect(await r.tap({ id: "1" }, "perm:allow:abcde")).toBe("ignored");
    expect(r.answers()).toEqual([]);
  });

  test("the morning message carries Stop, and asks nothing", async () => {
    const r = rig();
    await r.link.morning("## Sat\nNothing needs you today.");
    expect(r.last().components[0].components[0].custom_id).toBe(STOP);
    expect(r.ids(r.last().id)).toEqual([STOP]);
  });
});

describe("reactions", () => {
  test("his reaction to the bot's message goes to Cain, with the message; others don't", async () => {
    const r = rig();
    await r.link.ask({ text: "Want me to draft it?", options: ["Draft it"], item: "P17", question: "Q1" });
    const mid = r.last().id;
    expect(r.last().content).toBe("Want me to draft it?");            // the link names it
    expect(await r.link.onReaction({ user_id: OWNER, channel_id: DM, message_id: mid, emoji: { name: "👍" } })).toBe("to Cain");
    expect(await r.link.onReaction({ user_id: "333", channel_id: DM, message_id: mid, emoji: { name: "👎" } })).toBe("ignored");
    expect(await r.link.onReaction({ user_id: OWNER, channel_id: DM, message_id: "1", emoji: { name: "👍" } })).toBe("ignored");
    expect(r.relayed).toEqual([`Dane reacted 👍 to your message (P17 Q1): "Want me to draft it?" (Discord message ${mid})`]);
  });
});

describe("the gateway protocol", () => {
  test("identifies for reactions only, then resumes its session", () => {
    const sent: any[] = [];
    const seen: any[] = [];
    const p = new Protocol((o) => sent.push(o), () => "tok", { interaction: (d) => seen.push(d) }, () => 0);
    p.handle({ op: 10, d: { heartbeat_interval: 41250 } });
    expect(sent[0].op).toBe(2);
    expect(sent[0].d.intents).toBe(INTENTS);
    expect(INTENTS).toBe(1 << 13);
    p.handle({ op: 0, s: 1, t: "READY", d: { session_id: "s", resume_gateway_url: "wss://gateway-x.discord.gg" } });
    p.handle({ op: 0, s: 2, t: "INTERACTION_CREATE", d: { id: "i" } });
    expect(seen).toEqual([{ id: "i" }]);
    expect(p.closed(1006)).toBe("resume");
    p.handle({ op: 10, d: { heartbeat_interval: 41250 } });
    expect(sent[1]).toEqual({ op: 6, d: { token: "tok", session_id: "s", seq: 2 } });
    expect(p.closed(4004)).toBe("fatal");
    expect(p.closed(4009)).toBe("fresh");
    expect(p.session).toBeNull();
  });
});

// Cain 0.27.5: the site filter's card (link/core.ts feedDry, feedDryTap; feed/switch.ts commits his tap under the feed's lock).
import { CAIN_ROUTES, routeAllowed } from "../rootfs/opt/cain/link/auth";
import { linkRoutes } from "../rootfs/opt/cain/link/http";
import { EXPIRED_TAP, FEED_BUSY, FEED_DONE, FEED_GONE, FEED_NONE, FEED_OFF, FEED_OFF_LINE, FEED_ON, FEED_ON_LINE, FEED_REPLACED, FEED_TITLE, FEED_UNREADABLE,
  feedCountsOf, feedEditLate } from "../rootfs/opt/cain/link/core";
import { feedSwitch } from "../rootfs/opt/cain/link/feed-switch";
import { mkdtempSync, readFileSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const RUN_A = "0123456789abcdef", RUN_B = "fedcba9876543210";
const GEN_1 = "a1a1a1a1a1a1a1a1", GEN_2 = "b2b2b2b2b2b2b2b2";
const COUNTS = { rowsIn: 12, up: 8, term: 1, word: 2, other: 1, vocab: 3, allow: 1 };
async function feedCard(r: ReturnType<typeof rig>, id = RUN_A, gen = GEN_1, extra: object = {}) {
  r.feed.pending = gen; r.feed.id = id;
  const a = await r.link.feedDry({ id, gen, counts: COUNTS, ...extra });
  expect(a.status).toBe("posted");
  return r.msg(a.message!);
}
const on = (id = RUN_A, gen = GEN_1) => `${FEED_ON}${id}:${gen}`;
const off = (id = RUN_A, gen = GEN_1) => `${FEED_OFF}${id}:${gen}`;

describe("the site filter's card (Cain 0.27.5)", () => {
  test("is built from the counts alone: the title, the counts in words, Turn on and Keep off; no id, no generation and no command", async () => {
    const r = rig();
    const m = await feedCard(r);
    expect(m.content.split("\n")[0]).toBe(FEED_TITLE);
    expect(m.content).toContain("Of 12 rows checked, 8 would go up and 4 would stay home: 1 for a private term, 3 for an unknown or name-like word.");
    expect(m.content).toContain("3 pass only because of the large word list and 1 only through your allow list");
    expect(m.content).not.toContain(RUN_A);
    expect(m.content).not.toContain(GEN_1);
    expect(m.content).not.toMatch(/docker|sudo|\/data\/|echo /);
    expect(r.buttons(m.id)).toEqual(["Turn on", "Keep off"]);
    expect(r.ids(m.id)).toEqual([on(), off()]);
    expect(r.state().messages[m.id].feedDry).toEqual({ id: RUN_A, gen: GEN_1 });
    // The same request asked again: the card stands, nothing new is posted.
    expect((await r.link.feedDry({ id: RUN_A, gen: GEN_1, counts: COUNTS })).status).toBe("open");
    expect(r.posts()).toBe(1);
    // The run-again and word-list cases add one sentence each.
    const again = await feedCard(rig(), RUN_A, GEN_1, { why: "again" });
    expect(again.content).toContain("This is your filter run again");
    const vocab = await feedCard(rig(), RUN_A, GEN_1, { why: "vocab" });
    expect(vocab.content).toContain("Many new rows would go up only through a word list");
  });

  test("review round 1, point 1: one request is one generation: the same run id in a new request gets its own card, replacing the old", async () => {
    const r = rig();
    const a = structuredClone(await feedCard(r, RUN_A, GEN_1));
    const b = await feedCard(r, RUN_A, GEN_2);
    expect(b.id).not.toBe(a.id);
    expect(r.ids(b.id)).toEqual([on(RUN_A, GEN_2), off(RUN_A, GEN_2)]);
    expect(r.msg(a.id).content.endsWith(FEED_REPLACED)).toBe(true);
    // The old card's buttons, as his phone still shows them, commit nothing for the new request.
    expect(await r.tap(a, on(RUN_A, GEN_1))).toMatch(/^dead/);
    expect(r.feed.enabled).toEqual([]);
    expect(r.feed.commits).toBe(0);
  });

  test("review round 1, point 1: a card goes only to the request pending names; another, none or an unreadable pending is refused", async () => {
    const r = rig();
    r.feed.pending = GEN_2;
    await expect(r.link.feedDry({ id: RUN_A, gen: GEN_1, counts: COUNTS })).rejects.toThrow("another filter run waits");
    r.feed.pending = null;
    await expect(r.link.feedDry({ id: RUN_A, gen: GEN_1, counts: COUNTS })).rejects.toThrow("no filter run waits");
    r.feed.bad = true;
    await expect(r.link.feedDry({ id: RUN_A, gen: GEN_1, counts: COUNTS })).rejects.toThrow("can't be read");
    expect(r.posts()).toBe(0);
  });

  test("review round 1, point 4: a card taken down while its request still waits is posted again", async () => {
    const r = rig();
    const m = await feedCard(r);
    const s = r.state();
    s.messages[m.id].outcome = "expired";
    (r.link as any).d.save(s);
    const again = await r.link.feedDry({ id: RUN_A, gen: GEN_1, counts: COUNTS });
    expect(again.status).toBe("posted");
    expect(again.message).not.toBe(m.id);
  });

  test("his Turn on commits exactly the card's generation, once; the card says so and a second press is dead", async () => {
    const r = rig();
    const m = structuredClone(await feedCard(r));
    expect(await r.tap(m, on())).toBe("filter turned on");
    expect(r.feed.enabled).toEqual([GEN_1]);
    expect(r.feed.declined).toEqual([]);
    expect(r.msg(m.id).content.endsWith(`\n\n${FEED_ON_LINE}`)).toBe(true);
    expect(r.msg(m.id).components).toEqual([]);
    expect(r.state().messages[m.id].feedDry).toEqual({ id: RUN_A, gen: GEN_1 });
    expect(r.relayed.at(-1)).toContain("Nothing to tell him");
    expect(await r.tap(m, on())).toMatch(/^dead/);
    expect(await r.tap(m, off())).toMatch(/^dead/);
    expect(r.feed.commits).toBe(1);
  });

  test("Keep off commits only declined", async () => {
    const r = rig();
    const m = structuredClone(await feedCard(r));
    expect(await r.tap(m, off())).toBe("filter kept off");
    expect(r.feed.declined).toEqual([GEN_1]);
    expect(r.feed.enabled).toEqual([]);
    expect(r.msg(m.id).content.endsWith(FEED_OFF_LINE)).toBe(true);
    expect(await r.tap(m, on())).toMatch(/^dead/);
    expect(r.feed.enabled).toEqual([]);
  });

  test("review round 1, point 8: Keep off is about its generation: the same run in a new request gets a card he can turn on", async () => {
    const r = rig();
    const a = structuredClone(await feedCard(r, RUN_A, GEN_1));
    expect(await r.tap(a, off())).toBe("filter kept off");
    const b = structuredClone(await feedCard(r, RUN_A, GEN_2));
    expect(await r.tap(b, on(RUN_A, GEN_2))).toBe("filter turned on");
    expect([r.feed.declined, r.feed.enabled]).toEqual([[GEN_1], [GEN_2]]);
  });

  for (const [over, why] of [
    [{ user: { id: "333" } }, "not the owner"],
    [{ guild_id: "5", member: {} }, "not in the DM"],
    [{ channel_id: "444" }, "not the DM"],
  ] as const) {
    test(`a tap from anyone or anywhere else commits nothing: ${why}`, async () => {
      const r = rig();
      const m = await feedCard(r);
      expect(await r.tap(m, on(), over)).toContain(why);
      expect(r.feed.commits).toBe(0);
      expect(r.buttons(m.id)).toEqual(["Turn on", "Keep off"]);
    });
  }

  test("review round 1, point 7: who he is comes first: someone else's tap on a changed card, or a filter button on another card, changes nothing", async () => {
    const r = rig();
    const m = await feedCard(r);
    const before = JSON.stringify(r.state().messages[m.id]);
    // A changed card from someone else: refused as not the owner, before the card is compared or read.
    expect(await r.tap({ ...m, content: m.content.replace("12", "99") }, on(), { user: { id: "333" } })).toBe("refused: not the owner");
    // Pending naming another request: still refused for who it is, and the card isn't marked.
    r.feed.pending = GEN_2;
    expect(await r.tap(structuredClone(m), on(), { user: { id: "333" } })).toBe("refused: not the owner");
    expect(JSON.stringify(r.state().messages[m.id])).toBe(before);
    expect(r.buttons(m.id)).toEqual(["Turn on", "Keep off"]);
    // A filter button on an ask, from someone else: the ask is left as it was.
    await r.link.ask({ text: "Book it?", options: ["Yes"], item: "none" });
    const ask = r.last();
    const was = JSON.stringify(r.state().messages[ask.id]);
    expect(await r.tap(ask, on(), { user: { id: "333" } })).toBe("refused: not the owner");
    expect(JSON.stringify(r.state().messages[ask.id])).toBe(was);
    expect(r.feed.commits).toBe(0);
  });

  test("an edited card, a stopped link, or a write that fails commits nothing and keeps the card up", async () => {
    const r = rig();
    const m = await feedCard(r);
    expect(await r.tap({ ...m, content: m.content.replace("12", "99") }, on())).toContain("changed");
    r.stop.stopped = true;
    expect(await r.tap(structuredClone(m), on())).toBe("refused: stopped");
    expect(r.ephemerals().at(-1).content).toContain("Everything is stopped");
    expect(r.buttons(m.id)).toEqual(["Turn on", "Keep off"]);
    r.stop.stopped = false;
    r.feed.fail = true;
    expect(await r.tap(structuredClone(m), on())).toBe("refused: failed");
    expect(r.ephemerals().at(-1).content).toContain("the switch couldn't be written (disk full)");
    expect(r.buttons(m.id)).toEqual(["Turn on", "Keep off"]);
    expect(r.state().messages[m.id].outcome).toBeUndefined();
    expect([r.feed.enabled, r.feed.declined]).toEqual([[], []]);
  });

  test("review round 1, points 2 and 4: busy, an unreadable pending or nothing waiting is told privately; nothing changes and the card stays up", async () => {
    for (const [set, say, out] of [
      [(r: any) => { r.feed.busy = true; }, FEED_BUSY, "refused: busy"],
      [(r: any) => { r.feed.bad = true; }, FEED_UNREADABLE, "refused: unreadable"],
      [(r: any) => { r.feed.pending = null; }, FEED_NONE, "refused: none"],
    ] as const) {
      const r = rig();
      const m = await feedCard(r);
      set(r);
      expect(await r.tap(structuredClone(m), on())).toBe(out);
      expect(r.ephemerals().at(-1).content).toBe(say);
      expect(r.buttons(m.id)).toEqual(["Turn on", "Keep off"]);
      expect(r.state().messages[m.id].outcome).toBeUndefined();
      expect([r.feed.enabled, r.feed.declined]).toEqual([[], []]);
    }
    // Once the lock is free, the same tap goes through.
    const r = rig();
    const m = structuredClone(await feedCard(r));
    r.feed.busy = true;
    await r.tap(m, on());
    r.feed.busy = false;
    expect(await r.tap(m, on())).toBe("filter turned on");
    expect(r.feed.enabled).toEqual([GEN_1]);
  });

  test("review round 1, point 4: only a pending naming another request takes the card's buttons off", async () => {
    const r = rig();
    const m = await feedCard(r);
    r.feed.pending = GEN_2;
    expect(await r.tap(structuredClone(m), on())).toMatch(/^dead/);
    expect(r.msg(m.id).components).toEqual([]);
    expect(r.msg(m.id).content.endsWith(EXPIRED_TAP)).toBe(true);
    expect([r.feed.enabled, r.feed.declined]).toEqual([[], []]);
  });

  test("review round 1, point 6: a tap is never silent: the card's edit failing is told privately and tried again from the kept answer, never by a second write", async () => {
    const r = rig();
    const m = structuredClone(await feedCard(r));
    r.failing.add("PATCH");
    expect(await r.tap(m, on())).toBe("filter turned on");
    expect(r.feed.enabled).toEqual([GEN_1]);
    expect(r.ephemerals().at(-1).content).toBe(feedEditLate(FEED_ON_LINE));
    const rec = r.state().messages[m.id];
    expect([rec.outcome, rec.label, rec.feedDry.confirm]).toEqual(["answered", "Turn on", true]);
    // Still failing: nothing changes; a second press only tries the edit again.
    expect(await r.link.feedDryConfirmOwed()).toBe(0);
    expect(await r.tap(structuredClone(m), on())).toBe("answered already: its card's edit tried again");
    expect(r.feed.commits).toBe(1);
    r.failing.delete("PATCH");
    expect(await r.link.feedDryConfirmOwed()).toBe(1);
    expect(r.msg(m.id).content.endsWith(`\n\n${FEED_ON_LINE}`)).toBe(true);
    expect(r.msg(m.id).components).toEqual([]);
    expect(r.state().messages[m.id].feedDry.confirm).toBeUndefined();
    expect(await r.link.feedDryConfirmOwed()).toBe(0);
    expect(r.feed.commits).toBe(1);
  });

  test("review round 1, point 6: an upload's Updated line waits for his answer's own edit, and both land once Discord takes them", async () => {
    const r = rig();
    const m = structuredClone(await feedCard(r));
    r.failing.add("PATCH");
    expect(await r.tap(m, on())).toBe("filter turned on");
    await expect(r.link.feedDry({ retire: true, gen: GEN_1, uploaded: r.t.now })).rejects.toThrow();
    r.failing.delete("PATCH");
    expect((await r.link.feedDry({ retire: true, gen: GEN_1, uploaded: r.t.now })).status).toBe("done");
    expect(r.msg(m.id).content.endsWith(`${FEED_ON_LINE}\n\nUpdated 8:00 AM.`)).toBe(true);
    expect(r.state().messages[m.id].feedDry).toEqual({ id: RUN_A, gen: GEN_1, updated: true });
    expect(r.feed.commits).toBe(1);
  });

  test("a decision already committed for the card's generation (an answer lost) is taken as his answer, with no second write", async () => {
    const r = rig();
    const m = structuredClone(await feedCard(r));
    r.feed.enabled.push(GEN_1);
    expect(await r.tap(m, on())).toBe("filter turned on");
    expect(r.feed.enabled).toEqual([GEN_1]);
    expect(r.state().messages[m.id].outcome).toBe("answered");
  });

  test("a filter button on any other card is dead, never passed on to the specialist", async () => {
    const r = rig();
    await r.link.ask({ text: "Book it?", options: ["Yes"], item: "none" });
    r.feed.pending = GEN_1;
    expect(await r.tap(r.last(), on())).toMatch(/^dead/);
    expect(r.harness).toEqual([]);
    expect(r.feed.commits).toBe(0);
  });

  test("after the upload the card he turned on says when, other open filter cards come off, and the waiting request's card stays", async () => {
    const r = rig();
    const m = structuredClone(await feedCard(r, RUN_A, GEN_1));
    await r.tap(m, on());
    const b = await feedCard(r, RUN_B, GEN_2);
    // Point 9: the upload's retirement arrives after a newer request's card: that card stays up.
    expect((await r.link.feedDry({ retire: true, gen: GEN_1, uploaded: r.t.now })).status).toBe("done");
    expect(r.msg(m.id).content.endsWith(`${FEED_ON_LINE}\n\nUpdated 8:00 AM.`)).toBe(true);
    expect(r.buttons(b.id)).toEqual(["Turn on", "Keep off"]);
    expect(r.state().messages[m.id].feedDry).toEqual({ id: RUN_A, gen: GEN_1, updated: true });
    // Asked again (an answer lost): nothing more is added
    await r.link.feedDry({ retire: true, gen: GEN_1, uploaded: r.t.now });
    expect(r.msg(m.id).content.match(/Updated/g)!.length).toBe(1);
    // An answered card isn't posted again
    r.feed.pending = GEN_1;
    expect((await r.link.feedDry({ id: RUN_A, gen: GEN_1, counts: COUNTS })).status).toBe("done");
    // With nothing waiting any more, an upload's retirement takes the open card off; one without an upload says the run is gone.
    r.feed.pending = null;
    await r.link.feedDry({ retire: true, uploaded: r.t.now });
    expect(r.msg(b.id).components).toEqual([]);
    expect(r.msg(b.id).content.endsWith(FEED_DONE)).toBe(true);
    const q = rig();
    const c = await feedCard(q);
    q.feed.pending = null;
    await q.link.feedDry({ retire: true });
    expect(q.msg(c.id).content.endsWith(FEED_GONE)).toBe(true);
  });

  test("a bad id, generation or counts are refused; the counts must be whole numbers that add up", async () => {
    const r = rig();
    r.feed.pending = GEN_1;
    for (const id of ["0123", "0123456789ABCDEF", "0123456789abcdeg", 7, null]) await expect(r.link.feedDry({ id, gen: GEN_1, counts: COUNTS })).rejects.toThrow("16 hex");
    for (const gen of ["0123", "A1A1A1A1A1A1A1A1", undefined, 7]) await expect(r.link.feedDry({ id: RUN_A, gen, counts: COUNTS })).rejects.toThrow("generation is 16 hex");
    for (const counts of [{ ...COUNTS, up: 8.5 }, { ...COUNTS, up: -1 }, { ...COUNTS, up: "8" }, { ...COUNTS, extra: 1 }, { ...COUNTS, rowsIn: 13 }, { ...COUNTS, vocab: 9 }, null, [1]])
      await expect(r.link.feedDry({ id: RUN_A, gen: GEN_1, counts })).rejects.toThrow("whole numbers");
    await expect(r.link.feedDry({ id: RUN_A, gen: GEN_1, counts: COUNTS, why: "please" })).rejects.toThrow("again or vocab");
    expect(feedCountsOf(COUNTS)).toEqual(COUNTS);
    expect(r.posts()).toBe(0);
  });

  test("every route of Cain's leaves the switch untouched, and /feed-dry is root's alone", async () => {
    const r = rig();
    const m = await feedCard(r);
    const routes = linkRoutes({ link: r.link, toHarness: async () => true });
    const bodies = [{}, { id: RUN_A, gen: GEN_1, counts: COUNTS }, { retire: true, uploaded: 1 }, { m: m.id, item: "none", question: "feed-dry:" + GEN_1, text: "x", options: ["Turn on"], custom_id: on() }];
    for (const path of [...CAIN_ROUTES, "/feed-dry"]) for (const b of bodies) {
      const raw = JSON.stringify(b);
      const res = await routes(new Request(`http://link${path}`, { method: "POST", body: raw }), new URL(`http://link${path}`), "cain", raw);
      if (path === "/feed-dry") expect(res.status).toBe(403);
    }
    for (const caller of ["cain", "specialist", "none"] as const) expect(routeAllowed(caller, "/feed-dry")).toBe(false);
    expect(routeAllowed("root", "/feed-dry")).toBe(true);
    expect(r.feed.commits).toBe(0);
    const bad = JSON.stringify({ id: "nope", gen: GEN_1, counts: COUNTS });
    expect((await routes(new Request("http://link/feed-dry", { method: "POST", body: bad }), new URL("http://link/feed-dry"), "root", bad)).status).toBe(400);
    const good = JSON.stringify({ id: RUN_A, gen: GEN_1, counts: COUNTS });
    expect(await (await routes(new Request("http://link/feed-dry", { method: "POST", body: good }), new URL("http://link/feed-dry"), "root", good)).json()).toMatchObject({ status: "open" });
  });
});

describe("the site filter's switch on disk, as the link reads and commits it (link/feed-switch.ts over feed/switch.ts)", () => {
  test("commits through the feed folder's lock: pending consumed, the decision written whole with its generation", () => {
    const d = mkdtempSync(join(tmpdir(), "feed-switch-"));
    const sw = feedSwitch(d);
    expect(sw.pending()).toEqual({ state: "none" });
    writeFileSync(join(d, "pending"), JSON.stringify({ gen: GEN_1, id: RUN_A, owner: "1".repeat(16), exporter: "2".repeat(16), at: 5 }));
    expect(sw.pending()).toMatchObject({ state: "ok", rec: { gen: GEN_1, id: RUN_A } });
    expect(sw.commit("enabled", GEN_2)).toMatchObject({ status: "other" });
    expect(existsSync(join(d, "enabled"))).toBe(false);
    expect(sw.commit("enabled", GEN_1)).toEqual({ status: "done", id: RUN_A });
    expect(readFileSync(join(d, "enabled"), "utf8")).toBe(`${RUN_A} ${GEN_1}\n`);
    expect(existsSync(join(d, "pending"))).toBe(false);
    expect(sw.commit("enabled", GEN_1)).toEqual({ status: "already", id: RUN_A });
    expect(sw.commit("declined", GEN_1)).toMatchObject({ status: "none" });
    writeFileSync(join(d, "pending"), "{not json");
    expect(sw.pending()).toMatchObject({ state: "bad" });
    expect(sw.commit("declined", GEN_2)).toMatchObject({ status: "unreadable" });
    expect(existsSync(join(d, "declined"))).toBe(false);
  });
});
