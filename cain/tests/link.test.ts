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

// Cain 0.27.5: the site filter's card (link/core.ts feedDry, feedDryTap; link/feed-switch.ts writes the switch).
import { CAIN_ROUTES, routeAllowed } from "../rootfs/opt/cain/link/auth";
import { linkRoutes } from "../rootfs/opt/cain/link/http";
import { EXPIRED_TAP, FEED_OFF, FEED_OFF_LINE, FEED_ON, FEED_ON_LINE, FEED_REPLACED, FEED_TITLE, feedCountsOf } from "../rootfs/opt/cain/link/core";
import { feedSwitch, readId } from "../rootfs/opt/cain/link/feed-switch";
import { mkdtempSync, readFileSync, existsSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const RUN_A = "0123456789abcdef", RUN_B = "fedcba9876543210";
const COUNTS = { rowsIn: 12, up: 8, term: 1, word: 2, other: 1, vocab: 3, allow: 1 };
async function feedCard(r: ReturnType<typeof rig>, id = RUN_A, extra: object = {}) {
  r.feed.pending = id;
  const a = await r.link.feedDry({ id, counts: COUNTS, ...extra });
  expect(a.status).toBe("posted");
  return r.msg(a.message!);
}

describe("the site filter's card (Cain 0.27.5)", () => {
  test("is built from the counts alone: the title, the counts in words, Turn on and Keep off; no id and no command", async () => {
    const r = rig();
    const m = await feedCard(r);
    expect(m.content.split("\n")[0]).toBe(FEED_TITLE);
    expect(m.content).toContain("Of 12 rows checked, 8 would go up and 4 would stay home: 1 for a private term, 3 for an unknown or name-like word.");
    expect(m.content).toContain("3 pass only because of the large word list and 1 only through your allow list");
    expect(m.content).not.toContain(RUN_A);
    expect(m.content).not.toMatch(/docker|sudo|\/data\/|echo /);
    expect(r.buttons(m.id)).toEqual(["Turn on", "Keep off"]);
    expect(r.ids(m.id)).toEqual([`${FEED_ON}${RUN_A}`, `${FEED_OFF}${RUN_A}`]);
    expect(r.state().messages[m.id].feedDry).toEqual({ id: RUN_A });
    // The same run asked again: the card stands, nothing new is posted.
    expect((await r.link.feedDry({ id: RUN_A, counts: COUNTS })).status).toBe("open");
    expect(r.posts()).toBe(1);
    // The run-again and word-list cases add one sentence each.
    const again = await feedCard(rig(), RUN_A, { why: "again" });
    expect(again.content).toContain("This is your filter run again");
    const vocab = await feedCard(rig(), RUN_A, { why: "vocab" });
    expect(vocab.content).toContain("Many new rows would go up only through a word list");
  });

  test("his Turn on writes exactly the run's id, once; the card says so and a second press is dead", async () => {
    const r = rig();
    const m = structuredClone(await feedCard(r));
    expect(await r.tap(m, `${FEED_ON}${RUN_A}`)).toBe("filter turned on");
    expect(r.feed.enabled).toEqual([RUN_A]);
    expect(r.feed.declined).toEqual([]);
    expect(r.msg(m.id).content.endsWith(`\n\n${FEED_ON_LINE}`)).toBe(true);
    expect(r.msg(m.id).components).toEqual([]);
    expect(r.relayed.at(-1)).toContain("Nothing to tell him");
    expect(await r.tap(m, `${FEED_ON}${RUN_A}`)).toMatch(/^dead/);
    expect(await r.tap(m, `${FEED_OFF}${RUN_A}`)).toMatch(/^dead/);
    expect(r.feed.enabled).toEqual([RUN_A]);
    expect(r.feed.declined).toEqual([]);
  });

  test("Keep off writes only declined", async () => {
    const r = rig();
    const m = structuredClone(await feedCard(r));
    expect(await r.tap(m, `${FEED_OFF}${RUN_A}`)).toBe("filter kept off");
    expect(r.feed.declined).toEqual([RUN_A]);
    expect(r.feed.enabled).toEqual([]);
    expect(r.msg(m.id).content.endsWith(FEED_OFF_LINE)).toBe(true);
    expect(await r.tap(m, `${FEED_ON}${RUN_A}`)).toMatch(/^dead/);
    expect(r.feed.enabled).toEqual([]);
  });

  for (const [over, why] of [
    [{ user: { id: "333" } }, "not the owner"],
    [{ guild_id: "5", member: {} }, "not in the DM"],
    [{ channel_id: "444" }, "not the DM"],
  ] as const) {
    test(`a tap from anyone or anywhere else writes nothing: ${why}`, async () => {
      const r = rig();
      const m = await feedCard(r);
      expect(await r.tap(m, `${FEED_ON}${RUN_A}`, over)).toContain(why);
      expect([r.feed.enabled, r.feed.declined]).toEqual([[], []]);
      expect(r.buttons(m.id)).toEqual(["Turn on", "Keep off"]);
    });
  }

  test("an edited card, a stopped link, a pending file naming another run, or a superseded card writes nothing", async () => {
    // Edited after it was posted
    const r = rig();
    const m = await feedCard(r);
    expect(await r.tap({ ...m, content: m.content.replace("12", "99") }, `${FEED_ON}${RUN_A}`)).toContain("changed");
    // Everything stopped: nothing written, the card stays up, and he is told privately
    r.stop.stopped = true;
    expect(await r.tap(structuredClone(m), `${FEED_ON}${RUN_A}`)).toBe("refused: stopped");
    expect(r.ephemerals().at(-1).content).toContain("Everything is stopped");
    expect(r.buttons(m.id)).toEqual(["Turn on", "Keep off"]);
    r.stop.stopped = false;
    // The switch can't be written: told privately, the card stays up
    r.feed.fail = true;
    expect(await r.tap(structuredClone(m), `${FEED_ON}${RUN_A}`)).toBe("refused: not written");
    expect(r.buttons(m.id)).toEqual(["Turn on", "Keep off"]);
    r.feed.fail = false;
    expect([r.feed.enabled, r.feed.declined]).toEqual([[], []]);
    // pending names another run: a dead tap, the card's buttons off
    r.feed.pending = RUN_B;
    expect(await r.tap(structuredClone(m), `${FEED_ON}${RUN_A}`)).toMatch(/^dead/);
    expect(r.msg(m.id).components).toEqual([]);
    expect(r.msg(m.id).content.endsWith(EXPIRED_TAP)).toBe(true);
    expect([r.feed.enabled, r.feed.declined]).toEqual([[], []]);
    // A newer run's card replaces the older one: its buttons come off, and a press on it as his phone still shows it is dead
    const q = rig();
    const a = structuredClone(await feedCard(q, RUN_A));
    const b = await feedCard(q, RUN_B);
    expect(q.msg(a.id).components).toEqual([]);
    expect(q.msg(a.id).content.endsWith(FEED_REPLACED)).toBe(true);
    expect(await q.tap(a, `${FEED_ON}${RUN_A}`)).toMatch(/^dead/);
    expect(q.feed.enabled).toEqual([]);
    // A button naming another run than its card's: dead
    expect(await q.tap(structuredClone(b), `${FEED_ON}${RUN_A}`)).toMatch(/^dead/);
    expect(q.feed.enabled).toEqual([]);
  });

  test("a filter button on any other card is dead, never passed on to the specialist", async () => {
    const r = rig();
    await r.link.ask({ text: "Book it?", options: ["Yes"], item: "none" });
    r.feed.pending = RUN_A;
    expect(await r.tap(r.last(), `${FEED_ON}${RUN_A}`)).toMatch(/^dead/);
    expect(r.harness).toEqual([]);
    expect(r.feed.enabled).toEqual([]);
  });

  test("after the upload the card he turned on says when, and other open filter cards come off", async () => {
    const r = rig();
    const m = structuredClone(await feedCard(r, RUN_A));
    await r.tap(m, `${FEED_ON}${RUN_A}`);
    r.feed.pending = RUN_B;
    const b = await r.link.feedDry({ id: RUN_B, counts: COUNTS });
    expect((await r.link.feedDry({ id: RUN_A, uploaded: r.t.now })).status).toBe("done");
    expect(r.msg(m.id).content.endsWith(`${FEED_ON_LINE}\n\nUpdated 8:00 AM.`)).toBe(true);
    expect(r.msg(b.message!).components).toEqual([]);
    expect(r.state().messages[m.id].feedDry).toEqual({ id: RUN_A, updated: true });
    // Asked again (an answer lost): nothing more is added
    await r.link.feedDry({ id: RUN_A, uploaded: r.t.now });
    expect(r.msg(m.id).content.match(/Updated/g)!.length).toBe(1);
    // An answered card isn't posted again
    expect((await r.link.feedDry({ id: RUN_A, counts: COUNTS })).status).toBe("done");
  });

  test("a bad id or counts are refused; the counts must be whole numbers that add up", async () => {
    const r = rig();
    for (const id of ["0123", "0123456789ABCDEF", "0123456789abcdeg", 7, null]) await expect(r.link.feedDry({ id, counts: COUNTS })).rejects.toThrow("16 hex");
    for (const counts of [{ ...COUNTS, up: 8.5 }, { ...COUNTS, up: -1 }, { ...COUNTS, up: "8" }, { ...COUNTS, extra: 1 }, { ...COUNTS, rowsIn: 13 }, { ...COUNTS, vocab: 9 }, null, [1]])
      await expect(r.link.feedDry({ id: RUN_A, counts })).rejects.toThrow("whole numbers");
    await expect(r.link.feedDry({ id: RUN_A, counts: COUNTS, why: "please" })).rejects.toThrow("again or vocab");
    expect(feedCountsOf(COUNTS)).toEqual(COUNTS);
    expect(r.posts()).toBe(0);
  });

  test("every route of Cain's leaves the switch untouched, and /feed-dry is root's alone", async () => {
    const r = rig();
    const m = await feedCard(r);
    const routes = linkRoutes({ link: r.link, toHarness: async () => true });
    const bodies = [{}, { id: RUN_A, counts: COUNTS }, { id: RUN_A, uploaded: 1 }, { m: m.id, item: "none", question: "feed-dry:" + RUN_A, text: "x", options: ["Turn on"], custom_id: `${FEED_ON}${RUN_A}` }];
    for (const path of [...CAIN_ROUTES, "/feed-dry"]) for (const b of bodies) {
      const raw = JSON.stringify(b);
      const res = await routes(new Request(`http://link${path}`, { method: "POST", body: raw }), new URL(`http://link${path}`), "cain", raw);
      if (path === "/feed-dry") expect(res.status).toBe(403);
    }
    for (const caller of ["cain", "specialist", "none"] as const) expect(routeAllowed(caller, "/feed-dry")).toBe(false);
    expect(routeAllowed("root", "/feed-dry")).toBe(true);
    expect([r.feed.enabled, r.feed.declined]).toEqual([[], []]);
    // Root's socket: a bad id or counts are refused, a good one answers
    const bad = JSON.stringify({ id: "nope", counts: COUNTS });
    expect((await routes(new Request("http://link/feed-dry", { method: "POST", body: bad }), new URL("http://link/feed-dry"), "root", bad)).status).toBe(400);
    const good = JSON.stringify({ id: RUN_A, counts: COUNTS });
    expect(await (await routes(new Request("http://link/feed-dry", { method: "POST", body: good }), new URL("http://link/feed-dry"), "root", good)).json()).toMatchObject({ status: "open" });
  });
});

describe("the site filter's switch on disk (link/feed-switch.ts)", () => {
  test("writes the id whole, root's 0600; reads only a plain file holding one run's id", () => {
    const d = mkdtempSync(join(tmpdir(), "feed-switch-"));
    const sw = feedSwitch(d);
    expect(sw.pending()).toBeNull();
    writeFileSync(join(d, "pending"), `${RUN_A}\n`);
    expect(sw.pending()).toBe(RUN_A);
    expect(sw.enable(RUN_A)).toEqual({ ok: true, why: "" });
    expect(readFileSync(join(d, "enabled"), "utf8")).toBe(`${RUN_A}\n`);
    expect(statSync(join(d, "enabled")).mode & 0o777).toBe(0o600);
    expect(existsSync(join(d, "enabled.tmp"))).toBe(false);
    expect(sw.decline(RUN_A).ok).toBe(true);
    expect(readFileSync(join(d, "declined"), "utf8")).toBe(`${RUN_A}\n`);
    expect(sw.enable("not an id").ok).toBe(false);
    writeFileSync(join(d, "big"), "x".repeat(100));
    expect(readId(join(d, "big"))).toBeNull();
    symlinkSync(join(d, "pending"), join(d, "link"));
    expect(readId(join(d, "link"))).toBeNull();
    expect(feedSwitch(join(d, "enabled")).enable(RUN_A).ok).toBe(false);   // a folder that can't be written: told, not thrown
  });
});
