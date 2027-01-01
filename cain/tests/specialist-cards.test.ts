// A specialist's card is the specialist talking to him (Cain 0.7.2). The item Cain
// files it under is only a label: it lets a newer card for the same item and question
// replace an older one, and it's kept for the record. So no hold and no closed item
// stops the card going out, takes its buttons off, or turns a tap on it away. It ends
// only when it's answered, expires, is replaced or is forgotten. Cain's own asks and
// Ship cards keep their hold and closed checks. And a card with buttons reaches him
// within its life whatever Cain is doing: if Cain hasn't shown it within about 2
// minutes, it goes out by itself, and Cain is told when one can't.
import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RequestLog, SignedOps } from "../rootfs/opt/cain/link/auth";
import { digest, EXPIRED_TAP, excerpt, RESUME, STOP } from "../rootfs/opt/cain/link/core";
import { BOT, DAY, DM, HOUR, keeperHolds, MIN, pendingWith, PR, rig, SHA1 } from "./link-rig";

const NOV11_644PM = Date.UTC(2026, 10, 11, 23, 44);                  // Wed Nov 11 2026, 6:44 PM local
const LAPSES = NOV11_644PM + 15 * MIN;                               // the card's own 15 minutes
// The calendar specialist's approval card as the Harness builds it: Approve and
// Decline, its Stop row, and an expiry.
const TEXT = "Approve the change? Only your tap applies it. *Expires in 15 min.*";
const ROWS = [
  { type: 1, components: [{ type: 2, style: 2, label: "Approve", custom_id: "k:c:ok49" },
                          { type: 2, style: 2, label: "Decline", custom_id: "k:c:no49" }] },
  { type: 1, components: [{ type: 2, style: 2, label: "Stop", custom_id: STOP }] },
];
const BUTTONS = ["Approve", "Decline", "Stop"];
const elsewhere = (item: string) => keeperHolds({ [item]: { holder: "laptop:s1" } });
const snap = (m: any) => structuredClone(m);                         // the card as his phone shows it
const tick = () => new Promise((ok) => setTimeout(ok, 0));
// What Cain is told about a card the link handles by itself, with what it was.
const byItself = (card: number, message: string, text = TEXT, buttons = BUTTONS) =>
  `Card ${card} ("${excerpt(text, 60)}") went out to him by itself (Discord message ${message}): you hadn't shown it within 2 minutes. ${buttons.length ? `Its buttons: ${buttons.join(", ")}.` : "It has no buttons."} No need to show it unless it belongs under an item.`;
const failed = (card: number, how: "refused" | "unanswered", text = TEXT, expires = true) =>
  `Card ${card} ("${excerpt(text, 60)}") ${how === "refused" ? "didn't go out: Discord refused it" : "may not have gone out: Discord didn't answer"}. Tell him in your own words if it matters; I'll keep trying${expires ? " until it expires" : ""}.`;
const lapsed = (card: number, text = TEXT) =>
  `Card ${card} ("${excerpt(text, 60)}") expired before it reached him. Tell him in your own words, or get a fresh card through /opt/cain/keeper.sh handover (see Calendars).`;
const unsureLapsed = (card: number, how: string, text = TEXT) =>
  `Card ${card} ("${excerpt(text, 60)}") expired, and I can't tell yet whether it reached him (${how}). I'll check again.`;
const foundLine = (card: number, message: string, text = TEXT, buttons = BUTTONS) =>
  `Card ${card} ("${excerpt(text, 60)}") reached him after all (Discord message ${message}): the answer to your show of it was lost. ${buttons.length ? `Its buttons: ${buttons.join(", ")}.` : "It has no buttons."} Nothing more was posted.`;
const told = (card: number) => `You were already told card ${card} expired before it reached him; nothing was posted.`;
// A second approval from the specialist, for the same question.
const TEXT2 = "Approve the new time? Only your tap applies it. *Expires in 15 min.*";
const ROWS2 = [{ type: 1, components: [{ type: 2, style: 2, label: "Approve", custom_id: "k:c:ok50" },
                                       { type: 2, style: 2, label: "Decline", custom_id: "k:c:no50" }] }];
const STOP_ONLY = [{ type: 1, components: [{ type: 2, style: 2, label: "Stop", custom_id: STOP }] }];
// A receipt for something the specialist already did, with its Undo.
const RECEIPT = "Moved the call to Thu 2 PM.";
const UNDO = [{ type: 1, components: [{ type: 2, style: 2, label: "Undo", custom_id: "k:c:undo1" }] }];
const until = async (ok: () => boolean) => { for (let i = 0; i < 200 && !ok(); i++) await tick(); };

// That evening: P49 and P50 open in the record, and P49 held by a laptop session.
const evening = (o: { holds?: string | null; pending?: string | null } = {}) =>
  rig({ now: NOV11_644PM, pending: pendingWith(["P49", "P50"], []), holds: elsewhere("P49"), ...o });
const approval = (r: ReturnType<typeof rig>) =>
  r.link.addCard({ text: TEXT, rows: ROWS, kind: "card", expires: new Date(LAPSES).toISOString() });
async function asked(r: ReturnType<typeof rig>, item: string, question = "Q1"): Promise<string> {
  const out = await r.link.ask({ text: `${item} ${question}: Filed?`, options: ["Filed", "Not filed"], item, question });
  if (out.status !== "posted") throw new Error(`not posted: ${out.said}`);
  return out.message;
}

describe("(a) a specialist's card goes out whoever holds its item", () => {
  test("Nov 11, 6:44 PM: the approval card filed under P49, which another session holds, is posted", async () => {
    const r = evening();
    const card = await approval(r);
    expect(Object.keys(r.posted)).toEqual([]);                        // it waits for Cain
    const id = await r.link.show(card, { item: "P49" });             // keeper.sh show <card> --item P49
    expect(id).toMatch(/^\d{15,22}$/);                                // a Discord message id
    expect(r.msg(id).content).toBe(TEXT);                             // unchanged
    expect(r.buttons(id)).toEqual(BUTTONS);
    expect(r.state().messages[id]).toMatchObject({ kind: "card", card, item: "P49", buttons: true, expires: LAPSES });
    expect(r.link.cardInfo(id)).toEqual({ card, item: "P49", question: null, buttons: BUTTONS, live: true });
    expect(await r.link.show(card, { item: "P49" })).toBe(id);       // shown once
    expect(r.cards().length).toBe(1);
  });

  test("...and under an item that's closed, or while the holds can't be read", async () => {
    const closed = evening({ holds: null, pending: pendingWith(["P50"], ["P49"]) });
    expect(closed.buttons(await closed.link.show(await approval(closed), { item: "P49" }))).toEqual(BUTTONS);
    const unread = evening({ holds: "{half a fi" });
    expect(unread.buttons(await unread.link.show(await approval(unread), { item: "P49" }))).toEqual(BUTTONS);
  });

  test("its item is still checked for shape", async () => {
    const r = evening();
    const card = await approval(r);
    await expect(r.link.show(card, {})).rejects.toThrow("needs an item");
    await expect(r.link.show(card, { item: "P 49" })).rejects.toThrow("PENDING id");
    expect(Object.keys(r.posted)).toEqual([]);
  });

  test("the line Cain gets for it says the item is only a label", async () => {
    const r = evening();
    const card = await approval(r);
    expect(r.relayed).toHaveLength(1);
    expect(r.relayed[0]).toContain(`It has buttons: show it now, or it goes out by itself in about 2 minutes. Run /opt/cain/keeper.sh show ${card} --item`);
    expect(r.relayed[0]).toEndWith("The item is only its label: the card goes out whoever holds the item, open or closed.");
    await r.link.addCard({ text: "Long words. ".repeat(200), rows: ROWS });
    expect(r.relayed[1].length).toBeLessThanOrEqual(600);             // main.ts cuts a relayed line at 600 characters
    expect(r.relayed[1]).toEndWith("open or closed.");
  });
});

describe("(b) once it's up, a specialist's card keeps its buttons whoever holds its item", () => {
  test("the Nov 11 card keeps its buttons while P49 is held elsewhere and after P49 closes, until its own 15 minutes are up", async () => {
    const r = evening();
    const id = await r.link.show(await approval(r), { item: "P49" });
    r.relayed.length = 0;
    r.later(MIN);
    await r.link.sweep();                                             // 6:45, P49 still held by the laptop session
    expect(r.buttons(id)).toEqual(BUTTONS);
    r.files.pending = pendingWith(["P50"], ["P49"]);                  // P49 closes
    r.later(MIN);
    await r.link.sweep();
    expect(r.buttons(id)).toEqual(BUTTONS);
    r.t.now = LAPSES - 1;
    await r.link.sweep();
    expect(r.buttons(id)).toEqual(BUTTONS);
    expect(r.state().messages[id].outcome).toBeUndefined();
    r.t.now = LAPSES;                                                 // 6:59: its own expiry
    await r.link.sweep();
    expect(r.buttons(id)).toEqual([]);
    expect(r.msg(id).content).toBe(`${TEXT}\n\nExpired`);
    expect(r.state().messages[id]).toMatchObject({ outcome: "expired", why: "expired", buttons: false });
    expect(r.relayed).toEqual([]);                                    // a specialist's card: nothing for Cain
  });

  test("a card already up keeps its buttons when its item moves to another session, and when it closes", async () => {
    const r = evening({ holds: null });                               // P49 is free when the card goes up
    const id = await r.link.show(await approval(r), { item: "P49" });
    r.files.holds = elsewhere("P49");
    r.later(MIN);
    await r.link.sweep();
    expect(r.buttons(id)).toEqual(BUTTONS);
    r.files.pending = pendingWith(["P50"], ["P49"]);
    r.later(MIN);
    await r.link.sweep();
    expect(r.buttons(id)).toEqual(BUTTONS);
    expect(r.calls.filter((c) => c.method === "PATCH")).toEqual([]);   // never touched
    expect(r.relayed.filter((l) => l.includes("taken off"))).toEqual([]);
  });

  test("a newer card for the same item and question still replaces it", async () => {
    const r = evening();
    const first = await r.link.show(await approval(r), { item: "P49", question: "Q1" });
    const second = await r.link.show(await approval(r), { item: "P49", question: "Q1" });
    expect(r.buttons(first)).toEqual([]);
    expect(r.msg(first).content).toBe(`${TEXT}\n\nReplaced by a newer card`);
    expect(r.buttons(second)).toEqual(BUTTONS);
  });

  test("a tap on it still reaches the specialist once its item is held elsewhere, or closed", async () => {
    const r = evening({ holds: null });
    const held = await approval(r), done = await approval(r);
    const a = await r.link.show(held, { item: "P49" });
    const b = await r.link.show(done, { item: "P50" });
    r.files.holds = elsewhere("P49");
    r.files.pending = pendingWith(["P49"], ["P50"]);
    expect(await r.tap(snap(r.msg(a)), "k:c:ok49")).toBe("to specialist");
    expect(await r.tap(snap(r.msg(b)), "k:c:no49")).toBe("to specialist");
    expect(r.harness.map(([path, body]) => [path, body.custom_id, body.message_id]))
      .toEqual([["/press", "k:c:ok49", held], ["/press", "k:c:no49", done]]);
    expect(r.ephemerals()).toEqual([]);                               // never "This card expired"
    expect(r.state().messages[a].outcome).toBeUndefined();
    expect(r.state().messages[b].outcome).toBeUndefined();
  });
});

describe("(c) Cain's own asks and Ship cards keep the hold and closed checks", () => {
  test("an ask or a Ship card under an item another session holds is refused, and so is an ask under a closed item", async () => {
    const r = evening({ pending: pendingWith(["P49"], ["P50"]) });
    await expect(asked(r, "P49")).rejects.toThrow("held by another session");
    await expect(r.link.ship({ text: "ready.", item: "P49", pr: PR, head: SHA1 })).rejects.toThrow("held by another session");
    await expect(asked(r, "P50")).rejects.toThrow("P50 is closed");
    expect(Object.keys(r.posted)).toEqual([]);
  });

  test("an open ask and a Ship card lose their buttons when their item moves to another session, and Cain is told", async () => {
    const r = evening({ holds: null });
    const a = await asked(r, "P49");
    const s = ((await r.link.ship({ text: "ready.", item: "P49", pr: PR, head: SHA1 })) as any).message as string;
    r.files.holds = elsewhere("P49");
    await r.link.sweep();
    expect(r.buttons(a)).toEqual([]);
    expect(r.msg(a).content).toBe("Filed?\n\nExpired");
    expect(r.buttons(s)).toEqual([]);
    expect(r.relayed).toEqual([
      `Your question P49 Q1 (Discord message ${a}) was taken off: P49 is now held by another session. Don't ask him about it or say who has it. Nothing to tell him.`,
      `Your Ship card for ${PR} (Discord message ${s}) was taken off: P49 is now held by another session. Don't ask him about it or say who has it. Nothing to tell him.`,
    ]);
  });

  test("an open ask loses its buttons when its item closes, and Cain is told", async () => {
    const r = evening({ holds: null });
    const a = await asked(r, "P49");
    r.files.pending = pendingWith(["P50"], ["P49"]);
    await r.link.sweep();
    expect(r.buttons(a)).toEqual([]);
    expect(r.relayed).toEqual([`Your question P49 Q1 (Discord message ${a}) was taken off: P49 is closed in PENDING.md. Nothing to tell him.`]);
  });

  test("a tap on Cain's ask after its item moved does nothing, and a held ask whose item moved is dropped unasked", async () => {
    const r = evening({ holds: null });
    const open = await asked(r, "P49");
    expect((await r.link.ask({ text: "Signed?", options: ["Signed"], item: "P50", question: "Q1" })).status).toBe("held");
    const m = snap(r.msg(open));
    r.files.holds = keeperHolds({ P49: { holder: "laptop:s1" }, P50: { holder: "laptop:s2" } });
    expect(await r.tap(m, r.ids(open)[0])).toBe("dead: held elsewhere");
    expect(r.ephemerals().at(-1).content).toBe(EXPIRED_TAP);
    expect(r.harness).toEqual([]);
    await r.link.sweep();
    expect(r.state().held).toEqual([]);
    expect(r.cards().length).toBe(1);                                 // P50's ask never went out
    expect(r.relayed).toEqual(["Your held question P50 Q1 was dropped unasked: P50 is now held by another session. Don't ask him about it or say who has it. Nothing to tell him."]);
  });
});

describe("a card with buttons goes out within about 2 minutes, whatever Cain is doing", () => {
  test("(d) one Cain hasn't shown goes out by itself about 2 minutes after it came, under no item, and Cain is told once", async () => {
    const r = evening();
    await r.link.sweep();                                             // the link's sweep at start
    const card = await approval(r);                                   // Cain is busy with something else
    r.relayed.length = 0;
    r.later(MIN);
    await r.link.sweep();
    expect(r.cards()).toEqual([]);                                    // a minute in: still Cain's to show
    r.later(MIN);
    await r.link.sweep();                                             // two minutes in: out by itself
    expect(r.cards().length).toBe(1);
    const id = r.cards()[0].id;
    expect(r.msg(id).content).toBe(TEXT);                             // unchanged
    expect(r.buttons(id)).toEqual(BUTTONS);
    expect(r.state().cards[card].shown).toBe(id);
    expect(r.state().messages[id]).toMatchObject({ kind: "card", card, item: "none", question: "", buttons: true, expires: LAPSES, byItself: true });
    expect(r.state().cards[card].posting).toBeUndefined();            // up and recorded: nothing left to look for
    expect(r.relayed).toEqual([byItself(card, id)]);
    r.later(MIN);
    await r.link.sweep();
    // His late show (the old "show it now" line) posts nothing; it only files it.
    expect(await r.link.showCard(card, { item: "P49" })).toEqual({ status: "already out", message: id, buttons: BUTTONS,
      said: "It had gone out by itself; this only filed it under P49. Nothing more was posted. Write no lead-in for it." });
    expect(r.link.cardInfo(id)).toEqual({ card, item: "P49", question: null, buttons: BUTTONS, live: true });
    expect(r.cards().length).toBe(1);
    expect(r.posts()).toBe(1);
    expect(r.relayed).toEqual([byItself(card, id)]);                  // told once
  });

  test("(e) one Cain shows within the 2 minutes goes out once, and the sweep leaves it be", async () => {
    const r = evening({ holds: null });
    const card = await approval(r);
    r.later(90_000);
    const id = await r.link.show(card, { item: "P49" });
    r.relayed.length = 0;
    for (let i = 0; i < 3; i++) { r.later(MIN); await r.link.sweep(); }
    expect(r.cards().length).toBe(1);
    expect(r.posts()).toBe(1);                                        // Discord was asked once
    expect(r.state().messages[id].item).toBe("P49");                  // Cain's own label stays
    expect(r.relayed).toEqual([]);
    expect(await r.link.showCard(card, { item: "P50" })).toEqual({ status: "already out", message: id, buttons: BUTTONS,
      said: "It's already in front of him; nothing more was posted." });
    expect(r.state().messages[id].item).toBe("P49");                  // a second show of his doesn't relabel it
  });

  test("(f) one without buttons keeps waiting for Cain, and Stop notices still go straight out, once", async () => {
    const r = evening();
    const plain = await r.link.addCard({ text: RECEIPT, rows: [] });
    expect(r.relayed[0]).toContain("fold it into the morning message");
    r.later(3 * MIN);
    await r.link.sweep();
    r.later(HOUR);
    await r.link.sweep();
    expect(r.cards()).toEqual([]);
    expect(r.state().cards[plain].shown).toBeNull();
    const id = await r.link.show(plain, { item: "none" });           // still Cain's to show, whenever he likes
    expect(r.msg(id).content).toBe(RECEIPT);
    const turnBackOn = [{ type: 1, components: [{ type: 2, style: 2, label: "Turn back on", custom_id: RESUME }] }];
    await r.link.addCard({ text: "Stopped.", rows: turnBackOn, kind: "stopped" });
    expect(r.cards().length).toBe(2);                                 // straight out
    r.failing.add(`POST /channels/${DM}/messages`);
    await expect(r.link.addCard({ text: "Stopped.", rows: turnBackOn, kind: "stopped" })).rejects.toThrow("discord 500");
    r.failing.clear();                                                // the specialist sends it again itself
    r.later(3 * MIN);
    await r.link.sweep();
    expect(r.cards().length).toBe(2);                                 // the sweep posts neither again
  });

  for (const first of ["Cain", "the sweep"] as const) {
    test(`(g) Cain's show and the sweep at the same moment post once, one Discord message (${first} first)`, async () => {
      const r = evening({ holds: null });
      await r.link.sweep();                                           // the link's sweep at start
      const card = await approval(r);
      r.relayed.length = 0;
      r.later(2 * MIN);                                               // it's due to go out by itself...
      r.gate.posts = true;                                            // ...and Discord is slow to answer
      const go = { Cain: () => r.link.show(card, { item: "P49" }), "the sweep": () => r.link.sweep() };
      const one = go[first]();
      await until(() => r.posts() === 1);
      const other = go[first === "Cain" ? "the sweep" : "Cain"]();
      for (let i = 0; i < 20; i++) await tick();                     // every chance for the other to post too
      expect(r.posts()).toBe(1);                                      // it waits for the first: one post, not two
      r.release();
      await Promise.all([one, other]);
      expect(r.cards().length).toBe(1);
      const id = r.cards()[0].id;
      expect(r.state().cards[card].shown).toBe(id);
      expect(Object.keys(r.state().messages)).toEqual([id]);
      expect(r.state().messages[id].item).toBe("P49");                // Cain's item, whoever posted it
      expect(r.relayed).toEqual(first === "Cain" ? [] : [byItself(card, id)]);
      r.later(MIN);
      await r.link.sweep();
      expect(r.posts()).toBe(1);
    });
  }

  test("(g) its life ending while its post is on its way leaves no second message and nothing unrecorded", async () => {
    const r = evening({ holds: null });
    await r.link.sweep();
    const card = await r.link.addCard({ text: TEXT, rows: ROWS, kind: "card", expires: new Date(NOV11_644PM + 150_000).toISOString() });
    r.later(2 * MIN);
    r.gate.posts = true;
    const swept = r.link.sweep();                                     // the sweep posts it by itself...
    await until(() => r.posts() === 1);
    const mine = r.link.show(card, { item: "P49" });                 // ...Cain's show joins...
    r.later(MIN);                                                     // ...and its 2.5 minutes run out meanwhile
    for (let i = 0; i < 20; i++) await tick();
    r.release();
    await Promise.all([swept, mine]);
    await r.link.sweep();
    expect(r.posts()).toBe(1);
    expect(r.cards().length).toBe(1);
    for (const m of r.cards()) expect(r.state().messages[m.id]?.card).toBe(card);   // nothing on Discord the link doesn't know
    expect(r.buttons(r.cards()[0].id)).toEqual([]);                   // and it expired on time
  });

  test("(h) one whose own expiry passed before it went out is never posted; it's marked expired, and Cain hears what it was", async () => {
    const r = evening();
    const short = await r.link.addCard({ text: RECEIPT, rows: UNDO, kind: "reply", expires: new Date(NOV11_644PM + MIN).toISOString() });
    const card = await approval(r);                                   // 15 minutes
    r.relayed.length = 0;
    r.later(MIN);
    await r.link.sweep();                                             // the one-minute receipt lapses before it's due
    expect(r.state().cards[short]).toMatchObject({ shown: null, outcome: "expired" });
    expect(r.relayed).toEqual([lapsed(short, RECEIPT)]);              // says what it was, so he can tell the owner
    r.restart();                                                      // the link is down until the other has lapsed too
    r.later(20 * MIN);
    await r.link.sweep();
    await r.link.sweep();
    expect(r.cards()).toEqual([]);
    expect(r.state().cards[card]).toMatchObject({ shown: null, outcome: "expired" });
    expect(r.relayed).toEqual([lapsed(short, RECEIPT), lapsed(card)]);   // once each
    // Showing it now posts nothing and doesn't tell him a second time.
    expect(await r.link.showCard(card, { item: "P49" })).toEqual({ status: "expired", message: null, said: told(card) });
    const late = await r.link.addCard({ text: TEXT, rows: ROWS, kind: "card", expires: new Date(r.t.now + MIN).toISOString() });
    r.later(MIN);                                                     // Cain shows it after it lapsed, before any sweep
    expect(await r.link.showCard(late, { item: "none" })).toEqual({ status: "expired", message: null, said: lapsed(late) });
    expect(r.state().cards[late].outcome).toBe("expired");
    await r.link.sweep();
    expect(r.relayed.filter((l) => l.includes("expired before it reached him"))).toEqual([lapsed(short, RECEIPT), lapsed(card)]);
    expect(r.posts()).toBe(0);
  });

  test("(i) one that can't go out: Cain hears once what it was and why, the link keeps trying, and he hears when it lapses", async () => {
    const r = evening();
    await r.link.sweep();
    const card = await approval(r);                                   // 15 minutes
    r.relayed.length = 0;
    r.limited.add(`POST /channels/${DM}/messages`);                   // first Discord's rate limit: nothing to tell
    r.later(2 * MIN);
    await r.link.sweep();
    expect(r.relayed).toEqual([]);
    r.limited.clear();
    r.failing.add(`POST /channels/${DM}/messages`);                   // then it refuses outright
    r.later(MIN);
    await r.link.sweep();
    expect(r.relayed).toEqual([failed(card, "refused")]);
    for (let i = 0; i < 5; i++) { r.later(MIN); await r.link.sweep(); }
    expect(r.relayed).toEqual([failed(card, "refused")]);   // once, though it kept trying
    r.t.now = LAPSES;
    await r.link.sweep();
    expect(r.relayed).toEqual([failed(card, "refused"), lapsed(card)]);
    expect(r.cards()).toEqual([]);
  });

  test("(j) one with no expiry that keeps failing is told once, not tried silently forever, and goes out when Discord is back", async () => {
    const r = evening();
    await r.link.sweep();
    const today = "Today: 9:00 call, 2:00 review.";
    const stop = [{ type: 1, components: [{ type: 2, style: 2, label: "Stop", custom_id: STOP }] }];
    const card = await r.link.addCard({ text: today, rows: stop, kind: "digest" });   // its only button is Stop; no expiry
    r.relayed.length = 0;
    r.failing.add(`POST /channels/${DM}/messages`);
    r.later(2 * MIN);
    await r.link.sweep();
    expect(r.relayed).toEqual([failed(card, "refused", today, false)]);
    for (let i = 0; i < 30; i++) { r.later(MIN); await r.link.sweep(); }
    expect(r.relayed.length).toBe(1);
    r.failing.clear();
    r.later(MIN);
    await r.link.sweep();
    expect(r.cards().length).toBe(1);
    expect(r.relayed).toEqual([failed(card, "refused", today, false), byItself(card, r.cards()[0].id, today, ["Stop"])]);
  });
});

const second = (r: ReturnType<typeof rig>) =>
  r.link.addCard({ text: TEXT2, rows: ROWS2, kind: "card", expires: new Date(r.t.now + 15 * MIN).toISOString() });
const live = (r: ReturnType<typeof rig>) => r.cards().filter((m: any) => r.buttons(m.id).length).map((m: any) => m.id);

describe("a card that went out by itself is still filed and replaceable", () => {
  test("(k) v1 goes out by itself, Cain's late show files it under P49 Q1, and v2 shown under P49 Q1 replaces it: one live card", async () => {
    const r = evening({ holds: null });
    await r.link.sweep();
    const v1 = await approval(r);
    r.later(2 * MIN);
    await r.link.sweep();                                             // v1 out by itself, under no item
    const m1 = r.cards()[0].id;
    expect(r.link.cardInfo(m1)).toMatchObject({ card: v1, item: "none", question: null });
    expect(await r.link.showCard(v1, { item: "P49", question: "Q1" })).toEqual({ status: "already out", message: m1, buttons: BUTTONS,
      said: "It had gone out by itself; this only filed it under P49 Q1. Nothing more was posted. Write no lead-in for it." });
    expect(r.posts()).toBe(1);
    expect(r.link.cardInfo(m1)).toMatchObject({ card: v1, item: "P49", question: "Q1" });   // /card-of
    const reply = r.his("approved?", m1);
    expect(await r.link.replied(reply.id)).toMatchObject({ reply_to: m1, card: v1, item: "P49", question: "Q1" });
    r.later(MIN);
    const m2 = await r.link.show(await second(r), { item: "P49", question: "Q1" });
    expect(live(r)).toEqual([m2]);
    expect(r.msg(m1).content).toBe(`${TEXT}\n\nReplaced by a newer card`);
  });

  test("(k) ...and when v2 was shown first, filing v1 late makes v1 give way, not v2", async () => {
    const r = evening({ holds: null });
    await r.link.sweep();
    const v1 = await approval(r);
    r.later(2 * MIN);
    await r.link.sweep();                                             // v1 out by itself
    const m1 = r.cards()[0].id;
    r.later(MIN);
    const m2 = await r.link.show(await second(r), { item: "P49", question: "Q1" });
    const out = await r.link.showCard(v1, { item: "P49", question: "Q1" });   // the old line about v1 comes last
    expect(out.said).toBe("It had gone out by itself; this filed it under P49 Q1, and as a newer card for the same question is up, its buttons came off. Nothing more was posted. Write no lead-in for it.");
    expect(live(r)).toEqual([m2]);
    expect(r.msg(m1).content).toBe(`${TEXT}\n\nReplaced by a newer card`);
  });
});

describe("a card's buttons and record stay true", () => {
  test("(l) buttons the specialist changes while the card is on its way are what he gets, and what the link records", async () => {
    const r = evening({ holds: null });
    await r.link.sweep();
    const stopOnly = [{ type: 1, components: [{ type: 2, style: 2, label: "Stop", custom_id: STOP }] }];
    const card = await approval(r);
    r.gate.posts = true;
    const shown = r.link.show(card, { item: "P49" });
    await until(() => r.posts() === 1);
    await r.link.editButtons(card, stopOnly);                         // the specialist acts while Discord is slow
    r.release();
    const id = await shown;
    expect(r.buttons(id)).toEqual(["Stop"]);                          // the message follows
    expect(r.state().messages[id].buttons).toBe(true);
    expect(await r.tap(snap(r.msg(id)), STOP)).toBe("to specialist");   // and its record matches what he sees
    const other = await approval(r);
    r.gate.posts = true;
    const shown2 = r.link.show(other, { item: "none" });
    await until(() => r.posts() === 2);
    await r.link.editButtons(other, []);                              // all its buttons gone in flight
    r.release();
    const id2 = await shown2;
    expect(r.buttons(id2)).toEqual([]);
    expect(r.state().messages[id2].buttons).toBe(false);
  });

  test("(m) buttons taken off before the 2 minutes are up: it waits for Cain; buttons added later: 2 minutes from then", async () => {
    const r = evening();
    await r.link.sweep();
    const card = await approval(r);
    r.later(MIN);
    await r.link.editButtons(card, []);                               // the specialist took them off
    for (let i = 0; i < 3; i++) { r.later(MIN); await r.link.sweep(); }
    expect(r.cards()).toEqual([]);
    expect(r.state().cards[card].due).toBeNull();
    const plain = await r.link.addCard({ text: RECEIPT, rows: [] });
    r.later(5 * MIN);
    await r.link.editButtons(plain, UNDO);                            // it gained an Undo
    r.later(MIN);
    await r.link.sweep();
    expect(r.cards()).toEqual([]);
    r.later(MIN);
    await r.link.sweep();                                             // 2 minutes after it gained it
    expect(r.cards().length).toBe(1);
    expect(r.buttons(r.cards()[0].id)).toEqual(["Undo"]);
  });

  test("(n) an expiry given in seconds is read as seconds; one that isn't a time is logged once, and the card has none", async () => {
    const r = evening();
    const secs = await r.link.addCard({ text: TEXT, rows: ROWS, kind: "card", expires: Math.floor(LAPSES / 1000) });
    expect(r.state().cards[secs].expires).toBe(LAPSES);
    const odd = await r.link.addCard({ text: TEXT, rows: ROWS, kind: "card", expires: "in a bit" });
    expect(r.state().cards[odd].expires).toBeNull();
    for (let i = 0; i < 3; i++) { r.later(MIN); await r.link.sweep(); }
    expect(r.logs.filter((l) => l.includes("isn't a time"))).toEqual([`[cain] link: card ${odd}: its expiry isn't a time (in a bit), so it has none`]);
  });

  test("(o) a card stored before this version (no due time) is never posted by itself", async () => {
    const r = evening();
    const s = r.state();
    s.cards["77"] = { text: TEXT, rows: ROWS, kind: "card", created: NOV11_644PM - 10 * MIN, shown: null, expires: LAPSES };
    r.setState(s);
    for (let i = 0; i < 5; i++) { r.later(MIN); await r.link.sweep(); }
    expect(r.cards()).toEqual([]);
    expect(r.relayed).toEqual([]);
    expect(await r.link.show(77, { item: "none" })).toBeTruthy();     // still Cain's to show
  });

  test("(p) a tap on a specialist's card from before 0.7.0 (no kind on its record) still reaches the specialist", async () => {
    const r = evening();                                              // P49 held elsewhere, and no sweep has run yet
    const id = r.snowflake(NOV11_644PM - DAY);
    r.posted[id] = { id, content: TEXT, author: { id: BOT }, components: ROWS };
    const s = r.state();
    s.migrated = undefined as any;
    s.cards["77"] = { text: TEXT, rows: ROWS, kind: "card", created: NOV11_644PM - DAY, shown: id };
    s.messages[id] = { digest: digest(TEXT, ROWS), until: NOV11_644PM + 34 * DAY, card: 77 };
    r.setState(s);
    expect(await r.tap(snap(r.posted[id]), "k:c:ok49")).toBe("to specialist");
    expect(r.harness[0][1]).toMatchObject({ custom_id: "k:c:ok49", message_id: 77 });
  });

  test("(q) a post whose answer was lost, tried again after Discord's nonce forgot it, is found in his DM, not posted twice", async () => {
    const r = evening({ holds: null });
    await r.link.sweep();
    const card = await approval(r);
    r.relayed.length = 0;
    r.lose.posts = 1;                                                 // Discord makes it, but its answer never comes
    r.later(2 * MIN);
    await r.link.sweep();
    expect(r.cards().length).toBe(1);
    expect(r.state().cards[card].shown).toBeNull();
    r.failing.add(`/channels/${DM}/messages`);                        // then Discord is down for 6 minutes
    for (let i = 0; i < 6; i++) { r.later(MIN); await r.link.sweep(); }
    r.failing.clear();
    r.later(MIN);
    await r.link.sweep();
    expect(r.cards().length).toBe(1);                                 // the same message, found and recorded
    const id = r.cards()[0].id;
    expect(r.state().cards[card].shown).toBe(id);
    expect(r.state().cards[card].posting).toBeUndefined();
    expect(r.relayed).toEqual([failed(card, "unanswered"), byItself(card, id)]);
  });

  test("(q) ...and one whose life ran out meanwhile is found too, so Cain is never told it didn't reach him", async () => {
    const r = evening({ holds: null });
    await r.link.sweep();
    const card = await approval(r);                                   // 15 minutes
    r.relayed.length = 0;
    r.lose.posts = 1;
    r.later(2 * MIN);
    await r.link.sweep();                                             // on Discord, but the link never heard
    r.failing.add(`/channels/${DM}/messages`);
    for (let i = 0; i < 15; i++) { r.later(MIN); await r.link.sweep(); }   // down until past its expiry
    r.failing.clear();
    r.later(MIN);
    await r.link.sweep();
    const id = r.cards()[0].id;
    expect(r.cards().length).toBe(1);
    expect(r.state().cards[card]).toMatchObject({ shown: id });
    expect(r.relayed).toEqual([failed(card, "unanswered"), byItself(card, id)]);
    expect(r.relayed.join("\n")).not.toContain("expired before it reached him");
    expect(r.buttons(id)).toEqual([]);                                // its buttons come off: it has expired
  });
});

describe("filing a card that went out by itself weighs only against the specialist's cards", () => {
  for (const askFirst of [true, false]) {
    test(`(r) it never takes the buttons off Cain's own ask for the same question, nor gives way to it (${askFirst ? "his ask first" : "the card first"})`, async () => {
      const r = evening({ holds: null });
      await r.link.sweep();
      let ask = askFirst ? await asked(r, "P49", "Q1") : "";
      r.later(MIN);
      const card = await approval(r);
      r.later(2 * MIN);
      await r.link.sweep();                                           // out by itself, under no item
      const m = r.state().cards[card].shown!;
      if (!askFirst) { r.later(MIN); ask = await asked(r, "P49", "Q1"); }
      const out = await r.link.showCard(card, { item: "P49", question: "Q1" });
      expect(r.buttons(ask)).toEqual(["Filed", "Not filed"]);         // his ask keeps its buttons
      expect(r.buttons(m)).toEqual(BUTTONS);                          // and so does the card
      for (let i = 0; i < 2; i++) { r.later(MIN); await r.link.sweep(); }   // nor does the sweep settle it between them
      expect(r.buttons(ask)).toEqual(["Filed", "Not filed"]);
      expect(r.buttons(m)).toEqual(BUTTONS);
      expect(out.said).toBe("It had gone out by itself; this only filed it under P49 Q1. Nothing more was posted. Write no lead-in for it.");
    });
  }

  test("(r) it takes the buttons off an older card of the specialist's for the same question, says so, and leaves Cain's held ask alone", async () => {
    const r = evening({ holds: null });
    await r.link.sweep();
    const older = await r.link.show(await second(r), { item: "P49", question: "Q1" });
    await asked(r, "P50", "Q1");                                      // his open ask, so his P49 Q1 ask waits
    expect((await r.link.ask({ text: "Filed?", options: ["Filed", "Not filed"], item: "P49", question: "Q1" })).status).toBe("held");
    r.later(MIN);
    const card = await approval(r);
    r.later(2 * MIN);
    await r.link.sweep();                                             // out by itself
    const m = r.state().cards[card].shown!;
    const out = await r.link.showCard(card, { item: "P49", question: "Q1" });
    expect(r.buttons(older)).toEqual([]);
    expect(r.buttons(m)).toEqual(BUTTONS);
    expect(r.state().held!.map((h) => `${h.item} ${h.question}`)).toEqual(["P49 Q1"]);   // still waiting its turn
    expect(out.said).toBe("It had gone out by itself; this filed it under P49 Q1 and took the buttons off an older card for the same question. Nothing more was posted. Write no lead-in for it.");
  });
});

describe("the look-up in his DM never misses into a second message", () => {
  test("(s) it never takes an older bot message with the same words, one he wrote himself, or one the link already knows", async () => {
    const r = evening({ holds: null });
    await r.link.sweep();
    const old = r.snowflake(NOV11_644PM - 10 * MIN);                  // an identical card of ours from before, forgotten
    r.posted[old] = { id: old, content: TEXT, components: ROWS, author: { id: BOT } };
    const card = await approval(r);
    r.failing.add(`POST /channels/${DM}/messages`);
    r.later(2 * MIN);
    await r.link.sweep();                                             // its post is refused: the look-up counts from now
    r.failing.clear();
    r.later(MIN);
    await r.link.sweep();
    const shown = r.state().cards[card].shown!;
    expect(shown).not.toBe(old);
    expect(r.msg(shown).content).toBe(TEXT);
    const plain = await r.link.addCard({ text: RECEIPT, rows: [] });
    r.failing.add(`POST /channels/${DM}/messages`);
    await expect(r.link.show(plain, { item: "none" })).rejects.toThrow("discord 500");
    r.failing.clear();
    const his = r.his(RECEIPT);                                       // he typed the same words himself
    const mine = await r.link.show(plain, { item: "none" });
    expect(mine).not.toBe(his.id);
    expect(r.msg(mine).author.id).toBe(BOT);
    const twin = await approval(r);
    r.failing.add(`POST /channels/${DM}/messages`);
    r.later(3 * MIN);
    await r.link.sweep();                                             // the twin's post is refused
    r.failing.clear();
    const known = await r.link.show(await approval(r), { item: "none" });   // the same words and buttons, up and recorded since
    r.later(MIN);
    await r.link.sweep();
    expect(r.state().cards[twin].shown).toBeTruthy();
    expect(r.state().cards[twin].shown).not.toBe(known);
  });

  test("(t) while his DM can't be read, a card whose post never heard back isn't posted again, even before it expires", async () => {
    const r = evening({ holds: null });
    await r.link.sweep();
    const card = await approval(r);
    r.relayed.length = 0;
    r.lose.posts = 1;
    r.later(2 * MIN);
    await r.link.sweep();                                             // on Discord, but the link never heard
    r.failing.add(`GET /channels/${DM}/messages?`);                   // his DM can't be read; posting still works
    for (let i = 0; i < 6; i++) { r.later(MIN); await r.link.sweep(); }
    expect(r.posts()).toBe(1);                                        // nothing posted again
    r.failing.clear();
    r.later(MIN);
    await r.link.sweep();
    expect(r.cards().length).toBe(1);
    const id = r.cards()[0].id;
    expect(r.state().cards[card].shown).toBe(id);
    expect(r.relayed).toEqual([failed(card, "unanswered"), byItself(card, id)]);
  });

  test("(u) it pages back past the time its post began, so a card under many newer messages is still found", async () => {
    const r = evening({ holds: null });
    await r.link.sweep();
    const card = await approval(r);
    r.lose.posts = 1;
    r.later(2 * MIN);
    await r.link.sweep();
    const lost = r.last().id;
    r.failing.add(`/channels/${DM}/messages`);                        // Discord is down for 6 minutes...
    for (let i = 0; i < 6; i++) { r.later(MIN); await r.link.sweep(); }
    r.failing.clear();
    for (let i = 0; i < 120; i++) r.his(`message ${i}`);              // ...and he wrote a lot meanwhile
    const before = r.reads();
    r.later(MIN);
    await r.link.sweep();
    expect(r.state().cards[card].shown).toBe(lost);
    expect(r.cards().length).toBe(1);
    expect(r.reads() - before).toBe(2);                               // two pages of his DM
  });

  test("(v) when its buttons changed since its post began, its words alone find it, and the message gets the new buttons", async () => {
    const r = evening({ holds: null });
    await r.link.sweep();
    const card = await approval(r);
    r.lose.posts = 1;
    r.later(2 * MIN);
    await r.link.sweep();                                             // on Discord with Approve, Decline, Stop; unheard
    const lost = r.last().id;
    await r.link.editButtons(card, STOP_ONLY);                        // the specialist changed its buttons meanwhile
    r.failing.add(`/channels/${DM}/messages`);
    for (let i = 0; i < 6; i++) { r.later(MIN); await r.link.sweep(); }
    r.failing.clear();
    r.later(MIN);
    await r.link.sweep();
    expect(r.state().cards[card].shown).toBe(lost);
    expect(r.cards().length).toBe(1);
    expect(r.buttons(lost)).toEqual(["Stop"]);
  });

  test("a button about a device of his, under a line the App posted: every tap of his goes to the App and the line keeps it; nobody else's does", async () => {
    const r = evening({ holds: null });
    const id = r.snowflake(), off = `k:dev:off:${"a".repeat(16)}`;
    r.posted[id] = { id, content: "From your site on Chrome on Windows", author: { id: BOT },
      components: [{ type: 1, components: [{ type: 2, style: 4, label: "Remove this device", custom_id: off }] }] };
    const before = r.harness.length;
    expect(await r.tap(snap(r.posted[id]), off, { user: { id: "333" } })).toContain("not the owner");
    expect(r.harness.length).toBe(before);
    for (const _ of [1, 2]) expect(await r.tap(snap(r.posted[id]), off)).toBe("to specialist");
    expect(r.harness.slice(before)).toMatchObject([["/press", { custom_id: off, message_id: 0 }], ["/press", { custom_id: off, message_id: 0 }]]);
    expect(r.buttons(id)).toEqual(["Remove this device"]);
  });

  test("(x) a tap on the card's message while its post never heard back is that card's tap; another unknown message gets today's answer", async () => {
    const r = evening({ holds: null });
    await r.link.sweep();
    const card = await approval(r);
    r.relayed.length = 0;
    r.lose.posts = 1;
    r.later(2 * MIN);
    await r.link.sweep();                                             // on Discord, unheard; he sees it and taps
    const lost = r.last().id;
    const other = r.snowflake(NOV11_644PM - DAY);                     // an old card of ours the link doesn't know
    r.posted[other] = { id: other, content: "Old card", author: { id: BOT },
      components: [{ type: 1, components: [{ type: 2, style: 2, label: "Undo", custom_id: "k:c:old" }] }] };
    expect(await r.tap(snap(r.posted[other]), "k:c:old")).toBe("dead: not a card the link knows");
    expect(await r.tap(snap(r.posted[lost]), "k:c:ok49")).toBe("to specialist");
    expect(r.harness.at(-1)[1]).toMatchObject({ custom_id: "k:c:ok49", message_id: card });
    expect(r.state().cards[card].shown).toBe(lost);
    expect(r.state().cards[card].posting).toBeUndefined();
    expect(r.relayed).toEqual([failed(card, "unanswered"), byItself(card, lost)]);
  });
});

describe("what Cain hears stays true, and once", () => {
  test("(y) a card that lapsed while his DM can't be read: he hears it can't be told yet, then that it reached him", async () => {
    const r = evening({ holds: null });
    await r.link.sweep();
    const card = await r.link.addCard({ text: TEXT, rows: ROWS, kind: "card", expires: new Date(NOV11_644PM + MIN).toISOString() });
    r.relayed.length = 0;
    r.lose.posts = 1;
    await expect(r.link.show(card, { item: "P49" })).rejects.toThrow("timed out");   // Discord's answer to his show is lost
    const lost = r.last().id;
    r.failing.add(`GET /channels/${DM}/messages?`);
    r.later(2 * MIN);
    await r.link.sweep();                                             // lapsed, and his DM can't be read
    expect(r.relayed).toEqual([unsureLapsed(card, "Discord refused it")]);
    r.later(MIN);
    await r.link.sweep();
    expect(r.relayed.length).toBe(1);                                 // once
    r.failing.clear();
    r.later(MIN);
    await r.link.sweep();                                             // readable again: it did reach him
    expect(r.state().cards[card].shown).toBe(lost);
    expect(r.state().messages[lost]).toMatchObject({ item: "P49", buttons: false });   // his item; expired, so its buttons came off
    expect(r.relayed).toEqual([unsureLapsed(card, "Discord refused it"), foundLine(card, lost)]);
  });

  test("(z) when Cain's show and the sweep find a card lapsed at the same moment, he hears it once", async () => {
    const r = evening({ holds: null });
    await r.link.sweep();
    const card = await r.link.addCard({ text: TEXT, rows: ROWS, kind: "card", expires: new Date(NOV11_644PM + 3 * MIN).toISOString() });
    r.failing.add(`POST /channels/${DM}/messages`);
    r.later(2 * MIN);
    await r.link.sweep();                                             // its post is refused: nothing on Discord
    r.failing.clear();
    r.later(2 * MIN);                                                 // and now it has lapsed
    r.gate.history = true;                                            // the sweep's look in his DM is slow...
    const swept = r.link.sweep();
    await until(() => r.reads() === 2);
    const answer = r.link.showCard(card, { item: "none" });          // ...and his show comes in meanwhile
    for (let i = 0; i < 20; i++) await tick();
    r.release();
    await swept;
    expect(await answer).toEqual({ status: "expired", message: null, said: lapsed(card) });
    expect(r.relayed.filter((l) => l.includes("expired before it reached him"))).toEqual([]);
  });

  test("(z) ...and one after the other, either way round, he still hears it once", async () => {
    const r = evening();
    const a = await r.link.addCard({ text: TEXT, rows: ROWS, kind: "card", expires: new Date(NOV11_644PM + MIN).toISOString() });
    const b = await r.link.addCard({ text: RECEIPT, rows: UNDO, kind: "reply", expires: new Date(NOV11_644PM + MIN).toISOString() });
    r.relayed.length = 0;
    r.later(MIN);
    expect(await r.link.showCard(b, { item: "none" })).toEqual({ status: "expired", message: null, said: lapsed(b, RECEIPT) });
    await r.link.sweep();                                             // the sweep tells him about a, not b again
    expect(r.relayed).toEqual([lapsed(a)]);
    expect(await r.link.showCard(a, { item: "none" })).toEqual({ status: "expired", message: null, said: told(a) });
    expect(r.relayed).toEqual([lapsed(a)]);
  });
});

describe("the details the reviews asked to pin down", () => {
  test("(w) a card from before 0.7.2 that gains buttons still never goes out by itself", async () => {
    const r = evening();
    const s = r.state();
    s.cards["77"] = { text: RECEIPT, rows: [], kind: "reply", created: NOV11_644PM - 10 * MIN, shown: null };
    r.setState(s);
    await r.link.editButtons(77, UNDO);
    expect(r.state().cards["77"].due).toBeUndefined();
    for (let i = 0; i < 4; i++) { r.later(MIN); await r.link.sweep(); }
    await r.link.editButtons(77, []);
    await r.link.editButtons(77, UNDO);                               // nor after losing and regaining them
    for (let i = 0; i < 4; i++) { r.later(MIN); await r.link.sweep(); }
    expect(r.cards()).toEqual([]);
    expect(r.state().cards["77"].due).toBeUndefined();
  });

  test("(aa) a post found later keeps its own time, so a card shown after it still counts as newer", async () => {
    const r = evening({ holds: null });
    await r.link.sweep();
    const a = await approval(r);
    r.lose.posts = 1;
    r.later(2 * MIN);
    await r.link.sweep();                                             // a's post made at 6:46, unheard
    const lost = r.last().id;
    r.later(MIN);
    const mb = await r.link.show(await second(r), { item: "P49", question: "Q1" });   // b up at 6:47
    r.failing.add(`/channels/${DM}/messages`);
    for (let i = 0; i < 6; i++) { r.later(MIN); await r.link.sweep(); }
    r.failing.clear();
    r.later(MIN);
    await r.link.sweep();                                             // a found at 6:54
    expect(r.state().messages[lost].posted).toBe(NOV11_644PM + 2 * MIN);
    expect((await r.link.showCard(a, { item: "P49", question: "Q1" })).said).toContain("as a newer card for the same question is up");
    expect(live(r)).toEqual([mb]);
  });

  test("(aa) a Stop notice whose post failed never gets a due time, even when it gains buttons", async () => {
    const r = evening();
    await r.link.sweep();
    r.failing.add(`POST /channels/${DM}/messages`);
    await expect(r.link.addCard({ text: "Stopped.", rows: [], kind: "stopped" })).rejects.toThrow("discord 500");
    r.failing.clear();
    const id = Number(Object.keys(r.state().cards)[0]);
    await r.link.editButtons(id, [{ type: 1, components: [{ type: 2, style: 2, label: "Turn back on", custom_id: RESUME }] }]);
    expect(r.state().cards[id].due).toBeNull();
    for (let i = 0; i < 4; i++) { r.later(MIN); await r.link.sweep(); }
    expect(r.cards()).toEqual([]);                                    // the specialist sends its notices again itself
  });
});

// C1: the specialist's signed request carries its id to the card. If the link stopped after
// making the card but before answering, the same request (retried with the same id) gets that
// card again, never a second one, and Cain hears about it once.
describe("one request, one card", () => {
  test("a retried request with the same id returns the card it made", async () => {
    const r = rig();
    const first = await r.link.addCard({ text: "A card for him", rows: [], kind: "card", req: "f".repeat(32) });
    const heard = r.relayed.length;
    const again = await r.link.addCard({ text: "A card for him", rows: [], kind: "card", req: "f".repeat(32) });
    expect(again).toBe(first);
    expect(r.relayed.length).toBe(heard);
    const other = await r.link.addCard({ text: "A card for him", rows: [], kind: "card", req: "e".repeat(32) });
    expect(other).not.toBe(first);
  });

  // C1 re-check R2 and R3: a card's request may run again after the link stopped or failed part
  // way, so a notice that goes out at once must still go out, and only once.
  test("a notice that goes out at once, cut off after the link kept it (Discord down), goes out once when the request comes again", async () => {
    const r = rig();
    const turnBackOn = [{ type: 1, components: [{ type: 2, style: 2, label: "Turn back on", custom_id: RESUME }] }];
    r.failing.add(`POST /channels/${DM}/messages`);
    await expect(r.link.addCard({ text: "Stopped.", rows: turnBackOn, kind: "stopped", req: "d".repeat(32) })).rejects.toThrow("discord 500");
    expect(r.cards().length).toBe(0);
    r.failing.clear();
    const id = await r.link.addCard({ text: "Stopped.", rows: turnBackOn, kind: "stopped", req: "d".repeat(32) });
    expect(r.cards().length).toBe(1);
    expect(r.state().cards[String(id)].shown).toBeTruthy();
    expect(await r.link.addCard({ text: "Stopped.", rows: turnBackOn, kind: "stopped", req: "d".repeat(32) })).toBe(id);
    expect(r.cards().length).toBe(1);
  });

  test("a card kept whose line to Cain failed: the request again tells him, once, and a card with buttons already out isn't told again", async () => {
    const r = rig();
    const told = (n: number) => r.relayed.filter((x) => x.includes(`has a card for Dane (card ${n})`)).length;
    r.relayFail.n = 1;
    await expect(r.link.addCard({ text: "A note for him", rows: [], kind: "card", req: "b".repeat(32) })).rejects.toThrow("relay queue");
    const id = Number(Object.keys(r.state().cards).at(-1));
    expect([told(id), r.state().cards[String(id)].announce !== undefined]).toEqual([0, true]);
    expect(await r.link.addCard({ text: "A note for him", rows: [], kind: "card", req: "b".repeat(32) })).toBe(id);
    expect([told(id), r.state().cards[String(id)].announce]).toEqual([1, undefined]);
    await r.link.addCard({ text: "A note for him", rows: [], kind: "card", req: "b".repeat(32) });
    expect(told(id)).toBe(1);
    // With buttons, out by itself before the request came again: he heard it went out.
    const rows = [{ type: 1, components: [{ type: 2, style: 2, label: "Undo", custom_id: "k:c:u9" }] }];
    r.relayFail.n = 1;
    await expect(r.link.addCard({ text: "Moved Swim.", rows, kind: "card", req: "9".repeat(32) })).rejects.toThrow("relay queue");
    const b = Number(Object.keys(r.state().cards).at(-1));
    r.later(3 * MIN);
    await r.link.sweep();
    expect(r.state().cards[String(b)].shown).toBeTruthy();
    await r.link.addCard({ text: "Moved Swim.", rows, kind: "card", req: "9".repeat(32) });
    expect([told(b), r.state().cards[String(b)].announce]).toEqual([0, undefined]);
  });

  test("the signed request is recorded done only once the card and Cain's line about it are kept (C1 re-check N2)", async () => {
    const r = rig();
    const ops = new SignedOps(new RequestLog(join(mkdtempSync(join(tmpdir(), "ops-")), "requests.json")));
    const req = "7".repeat(32);
    const act = async () => {
      try { return { status: 200, body: JSON.stringify({ id: await r.link.addCard({ text: "A note for him", rows: [], kind: "card", req }) }) }; }
      catch (e) { return { status: 500, body: JSON.stringify({ status: "error", said: String(e) }) }; }
    };
    r.relayFail.n = 1;
    expect((await ops.run(req, "/card", act)).status).toBe(500);         // his line didn't go: not done
    const a = await ops.run(req, "/card", act);
    expect(a.status).toBe(200);
    expect(r.relayed.filter((x) => x.includes("has a card for Dane")).length).toBe(1);
    expect(await ops.run(req, "/card", act)).toEqual(a);                 // done now: the stored answer
  });

  test("one Discord posted but whose answer was lost: the request again finds it in his DM and posts nothing more", async () => {
    const r = rig();
    r.lose.posts = 1;
    await expect(r.link.addCard({ text: "Something needs a look.", rows: [], kind: "alert", req: "c".repeat(32) })).rejects.toThrow();
    expect(r.cards().length).toBe(1);                                 // it's on Discord
    const id = await r.link.addCard({ text: "Something needs a look.", rows: [], kind: "alert", req: "c".repeat(32) });
    expect(r.cards().length).toBe(1);
    expect(r.state().cards[String(id)].shown).toBeTruthy();
  });
});

// Cain 0.20.3 (Harness 0.24.7, review round 2 of #115): a card too full to quote his whole message comes under it.
// The specialist posts his words first, as a notice that goes straight out, then the card naming it (`after`): the
// card is posted as a Discord reply to his words, and never before they are out.
describe("a card that goes under his words", () => {
  const WORDS = "You said: “move the lab elective to 1:15 on every friday through january”";
  test("is posted as a reply to the message of his words, by Cain's show or by itself", async () => {
    for (const how of ["show", "itself"] as const) {
      const r = evening({ holds: null });
      const lead = await r.link.addCard({ text: WORDS, rows: [], kind: "alert" });
      const above = r.state().cards[lead].shown!;
      expect(r.msg(above).content).toBe(WORDS);                       // out at once, with no buttons
      const card = await r.link.addCard({ text: TEXT, rows: ROWS, kind: "card", after: lead,
                                          expires: new Date(LAPSES).toISOString() });
      expect(r.state().cards[card].after).toBe(lead);
      let id: string;
      if (how === "show") id = await r.link.show(card, { item: "none", replyTo: undefined });
      else { r.later(2 * MIN); await r.link.sweep(); id = r.state().cards[card].shown!; }
      expect(r.msg(id).content).toBe(TEXT);
      expect(r.msg(id).message_reference?.message_id).toBe(above);    // a reply to his words
      expect(BigInt(id) > BigInt(above)).toBe(true);                  // and after them
    }
  });

  test("never goes out before his words are out, and names only a card the link holds", async () => {
    const r = evening({ holds: null });
    const lead = await r.link.addCard({ text: WORDS, rows: [], kind: "reply" });   // waits for Cain
    const card = await r.link.addCard({ text: TEXT, rows: ROWS, kind: "card", after: lead });
    r.later(2 * MIN);
    await r.link.sweep();
    expect(r.state().cards[card].shown).toBeNull();                   // held back: his words aren't out
    const above = await r.link.show(lead, { item: "none" });
    r.later(MIN);
    await r.link.sweep();
    const id = r.state().cards[card].shown!;
    expect(r.msg(id).message_reference?.message_id).toBe(above);
    await expect(r.link.addCard({ text: TEXT, rows: ROWS, kind: "card", after: 99999 })).rejects.toThrow(/after must be/);
  });
});
