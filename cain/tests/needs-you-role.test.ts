// Cain 0.27.5, round 1 of review: Needs you on his site decides from what a specialist's card is, kept by the link
// per message (Shown.role, next to its labels), never from its wording alone; every in-place edit of a card's buttons
// rewrites the kept labels and role, or clears the role so the card counts.
import { describe, expect, test } from "bun:test";
import { cardRole, roleOf, RESUME, STOP } from "../rootfs/opt/cain/link/core";
import * as F from "../rootfs/opt/cain/feed/core.ts";
import { rig } from "./link-rig";

const btn = (label: string, custom_id: string) => ({ type: 2, style: 2, label, custom_id });
const toggle = { type: 1, components: [{ ...btn("Stop", STOP), style: 4 }] };
const UNDO = [{ type: 1, components: [btn("Undo", "k:c:u1")] }, toggle];
const QUESTION = [{ type: 1, components: [btn("Undo", "k:c:q1"), btn("Undo", "k:c:q2")] }, toggle];   // "which one?" with Undo twice
const APPROVE = [{ type: 1, components: [btn("Approve", "k:a:p1"), btn("Decline", "k:d:p1")] }, toggle];
const STORED = [{ type: 1, components: [btn("Stored: None", "k:c:s1")] }, toggle];

type R = ReturnType<typeof rig>;
const rows = (r: R) => {
  const s = r.state();
  return F.waitingOf({ ...s, dm: "123456789012345678" }, r.t.now)!.rows.map((x) => x.message);   // the rig's DM isn't a Discord id
};
async function posted(r: R, rowsIn: any[], role?: string, text = "Moved Swim to 4:30.") {
  const card = await r.link.addCard({ text, rows: rowsIn, kind: "card", ...(role ? { role } : {}) });
  return { card, id: await r.link.show(card, { item: "none" }) };
}

describe("0.27.5: the link keeps what a specialist's card is, per message", () => {
  test("cardRole takes only the five roles", () => {
    for (const r of ["approval", "question", "receipt", "answered", "notice"]) expect(cardRole(r)).toBe(r as any);
    for (const r of ["Receipt", "", null, 3, undefined, "stored"]) expect(cardRole(r)).toBeUndefined();
  });

  test("a receipt drops out of Needs you, a question with the same Undo labels stays, an approval stays", async () => {
    const r = rig();
    const a = await posted(r, UNDO, "receipt");
    const b = await posted(r, QUESTION, "question", "Which do you want reversed?");
    const c = await posted(r, APPROVE, "approval", "Add Swim at 4:30?");
    const s = r.state().messages;
    expect(s[a.id]).toMatchObject({ role: "receipt", labels: ["Undo", "Stop"] });
    expect(s[b.id]).toMatchObject({ role: "question", labels: ["Undo", "Undo", "Stop"] });
    expect(rows(r).sort()).toEqual([b.id, c.id].sort());
  });

  test("an unknown role isn't kept, and a card this link posts with no role counts whatever its labels", async () => {
    const r = rig();
    const a = await posted(r, QUESTION, "nonsense");
    expect(r.state().messages[a.id].role).toBeUndefined();
    expect(r.state().messages[a.id].roled).toBe(true);
    expect(r.state().cards[String(a.card)].role).toBeUndefined();
    expect(rows(r)).toEqual([a.id]);       // round 2: Undo, Undo, Stop with no role is no longer read as a receipt
  });

  test("round 2: an untagged edit by this link that puts up a real choice labelled Undo all 3 stays a row", async () => {
    const r = rig();
    const { card, id } = await posted(r, UNDO, "receipt");
    expect(rows(r)).toEqual([]);
    await r.link.editButtons(card, [{ type: 1, components: [btn("Undo all 3", "k:c:q9")] }, toggle]);
    expect(r.state().messages[id]).toMatchObject({ roled: true, labels: ["Undo all 3", "Stop"] });
    expect(r.state().messages[id].role).toBeUndefined();
    expect(rows(r)).toEqual([id]);
    // A record from before roles (no roled mark) still falls back on the exact proven labels, never the Undo all form.
    const s = r.state();
    delete s.messages[id].roled;
    expect(F.waitingOf({ ...s, dm: "123456789012345678" }, r.t.now)!.rows.map((x) => x.message)).toEqual([id]);
    s.messages[id].labels = ["Undo", "Stop"];
    expect(F.waitingOf({ ...s, dm: "123456789012345678" }, r.t.now)!.rows).toEqual([]);
  });

  test("round 2: the role stays only on the exact buttons it was named for, the toggle row aside", async () => {
    const r = rig();
    const { card, id } = await posted(r, UNDO, "receipt");
    expect(r.state().messages[id].role).toBe("receipt");
    // A normal edit to the same buttons with the toggle row turned to Turn back on keeps it.
    const resumed = [UNDO[0], { type: 1, components: [btn("Turn back on", RESUME)] }];
    await r.link.editButtons(card, resumed, "receipt");
    expect(r.state().messages[id]).toMatchObject({ role: "receipt", labels: ["Undo", "Turn back on"] });
    expect(roleOf({ role: "receipt", rows: UNDO } as any, resumed)).toBe("receipt");
    expect(roleOf({ role: "receipt", rows: UNDO } as any, [UNDO[0]])).toBe("receipt");
    // The same label on another choice, another label, or another order isn't the card it was named for.
    expect(roleOf({ role: "receipt", rows: UNDO } as any, [{ type: 1, components: [btn("Undo", "k:c:other")] }, toggle])).toBeUndefined();
    expect(roleOf({ role: "receipt", rows: UNDO } as any, [{ type: 1, components: [btn("Undo both", "k:c:u1")] }, toggle])).toBeUndefined();
    expect(roleOf({ role: "question", rows: QUESTION } as any,
      [{ type: 1, components: [btn("Undo", "k:c:q2"), btn("Undo", "k:c:q1")] }, toggle])).toBeUndefined();
    expect(roleOf({ rows: UNDO } as any, UNDO)).toBeUndefined();
  });

  test("round 2: a post found again holding other buttons than the card's keeps no role, so it counts", async () => {
    const r = rig();
    const card = await r.link.addCard({ text: "Moved Swim to 4:30.", rows: UNDO, kind: "card", role: "receipt" });
    r.lose.posts = 1;
    await r.link.show(card, { item: "none" }).catch(() => {});
    const id = Object.keys(r.posted).find((k) => r.posted[k].author?.id && r.ids(k).includes("k:c:u1"))!;
    expect(id).toBeTruthy();
    // On Discord it holds other buttons, and bringing them up to date fails.
    r.posted[id].components = [{ type: 1, components: [btn("Use new", "k:c:n1")] }, toggle];
    r.failing.add("PATCH");
    const shown = await r.link.show(card, { item: "none" });
    expect(shown).toBe(id);
    expect(r.state().messages[id]).toMatchObject({ roled: true, labels: ["Use new", "Stop"] });
    expect(r.state().messages[id].role).toBeUndefined();
    expect(rows(r)).toEqual([id]);
  });

  test("a card first posted as a receipt and then edited to ask a choice counts, and back", async () => {
    const r = rig();
    const { card, id } = await posted(r, UNDO, "receipt");
    expect(rows(r)).toEqual([]);
    await r.link.editButtons(card, QUESTION, "question");
    expect(r.state().messages[id]).toMatchObject({ role: "question", labels: ["Undo", "Undo", "Stop"] });
    expect(rows(r)).toEqual([id]);
    await r.link.editButtons(card, UNDO, "receipt");
    expect(r.state().messages[id].role).toBe("receipt");
    expect(rows(r)).toEqual([]);
  });

  test("an edit that doesn't say what the card is clears the kept role, so the labels decide and a choice counts", async () => {
    const r = rig();
    const { card, id } = await posted(r, UNDO, "receipt");
    await r.link.editButtons(card, APPROVE);
    expect(r.state().messages[id].role).toBeUndefined();
    expect(r.state().cards[String(card)].role).toBeUndefined();
    expect(r.state().messages[id].labels).toEqual(["Approve", "Decline", "Stop"]);
    expect(rows(r)).toEqual([id]);
  });

  test("an edit before the card is up changes the role it goes out with", async () => {
    const r = rig();
    const card = await r.link.addCard({ text: "Moved Swim to 4:30.", rows: UNDO, kind: "card", role: "receipt" });
    await r.link.editButtons(card, QUESTION, "question");
    expect(r.state().cards[String(card)].role).toBe("question");
    const id = await r.link.show(card, { item: "none" });
    expect(r.state().messages[id].role).toBe("question");
    expect(rows(r)).toEqual([id]);
  });

  test("Stored: drops a card only when the specialist says its choice is stored", async () => {
    const r = rig();
    const told = await posted(r, STORED, "answered", "Which school runs?");
    const not = await posted(r, STORED, undefined, "Which school runs?");
    expect(r.state().messages[told.id].role).toBe("answered");
    expect(rows(r)).toEqual([not.id]);
  });
});
