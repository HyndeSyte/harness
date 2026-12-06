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
    // 0.27.6 (point 6): each pre-role shape is saved to the link's state, and Needs you is read from what was saved.
    const s = r.state();
    delete s.messages[id].roled;
    delete s.messages[id].role;
    r.setState(s);
    expect(r.state().messages[id].roled).toBeUndefined();
    expect(r.state().messages[id].labels).toEqual(["Undo all 3", "Stop"]);
    expect(rows(r)).toEqual([id]);
    s.messages[id].labels = ["Undo", "Stop"];
    r.setState(s);
    expect(r.state().messages[id].roled).toBeUndefined();
    expect(r.state().messages[id].labels).toEqual(["Undo", "Stop"]);
    expect(rows(r)).toEqual([]);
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

// Cain 0.27.6: follow-ups to the last review round of 0.27.5.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buttonPairs, judgeLegacy, RETIRED_DECISION, RETIRED_GRANT } from "../rootfs/opt/cain/link/core";
import { HOLD, RISK } from "../rootfs/opt/cain/link/cap.ts";
import { keeperHolds } from "./link-rig";

// A card record as a link from before 0.27.5 left it: no role mark, no role, and (for a truly old card) no role on its
// card record either.
function preRole(r: R, id: string, card: number, o: { cardRole?: boolean } = {}) {
  const s = r.state();
  delete s.messages[id].roled;
  delete s.messages[id].role;
  if (!o.cardRole) delete s.cards[String(card)].role;
  r.setState(s);
}
const legacyPass = (r: R) => (r.link as any).legacyRoles();

describe("0.27.6, point 1: a card record from before roles stays a row unless its callbacks show a receipt", () => {
  test("a legacy card whose Undo button runs a real choice stays a row", async () => {
    const r = rig();
    // A "which one do you want reversed?" card with a single choice button labelled Undo: a question, not a receipt.
    const { card, id } = await posted(r, [{ type: 1, components: [btn("Undo", "k:c:q1")] }, toggle], "question");
    preRole(r, id, card);
    expect(rows(r)).toEqual([]);                 // the feed's fallback alone would hide it by its labels
    legacyPass(r);
    expect(r.state().messages[id]).toMatchObject({ roled: true, labels: ["Undo", "Stop"] });
    expect(r.state().messages[id].role).toBeUndefined();
    expect(rows(r)).toEqual([id]);
  });

  test("a legacy card the link's record shows is a receipt on those exact callbacks drops out", async () => {
    const r = rig();
    const { card, id } = await posted(r, UNDO, "receipt");
    preRole(r, id, card, { cardRole: true });
    legacyPass(r);
    expect(r.state().messages[id]).toMatchObject({ roled: true, role: "receipt" });
    expect(rows(r)).toEqual([]);
  });

  test("no record of its callbacks (its card forgotten, or showing elsewhere), and it stays a row", async () => {
    const r = rig();
    const a = await posted(r, UNDO, "receipt");
    const b = await posted(r, UNDO, "receipt", "Moved Run to 5:00.");
    preRole(r, a.id, a.card, { cardRole: true });
    preRole(r, b.id, b.card, { cardRole: true });
    const s = r.state();
    delete s.cards[String(a.card)];                          // forgotten
    s.cards[String(b.card)].shown = "1".repeat(18);          // its card record is about another message
    r.setState(s);
    legacyPass(r);
    expect(rows(r).sort()).toEqual([a.id, b.id].sort());
    // labels that don't match the card's own rows aren't evidence either
    const s2 = r.state();
    const m = { ...s2.messages[a.id], labels: ["Undo both", "Stop"] } as any;
    delete m.roled;
    s2.cards[String(a.card)] = { text: "x", rows: UNDO, kind: "card", created: r.t.now, shown: a.id, role: "receipt" } as any;
    judgeLegacy(s2, a.id, m);
    expect(m.role).toBeUndefined();
    expect(m.roled).toBe(true);
  });

  test("the sweep looks them over at start, once, and never touches records this link wrote", async () => {
    const r = rig();
    const q = await posted(r, [{ type: 1, components: [btn("Undo", "k:c:q1")] }, toggle], "question");
    const k = await posted(r, UNDO, "receipt", "Moved Run to 5:00.");
    preRole(r, q.id, q.card);
    r.restart();
    await r.link.sweep();
    expect(r.state().messages[q.id]).toMatchObject({ roled: true });
    expect(r.state().messages[k.id]).toMatchObject({ roled: true, role: "receipt" });
    expect(rows(r)).toEqual([q.id]);
    expect(r.logs.filter((l) => l.includes("from before roles"))).toEqual(["[cain] link: looked over 1 card record from before roles"]);
    await r.link.sweep();
    expect(r.logs.filter((l) => l.includes("from before roles")).length).toBe(1);
  });
});

describe("0.27.6, point 2: an edit keeps its role only when Discord's answer holds the buttons asked for", () => {
  // Discord's answer to the next PATCH, rewritten: its buttons as the test says they came back.
  function answerWith(r: R, change: (comps: any[]) => any[]) {
    const d = (r.link as any).d;
    const real = d.rest;
    d.rest = async (method: string, path: string, body?: any, ...rest: any[]) => {
      const out = await real(method, path, body, ...rest);
      if (method === "PATCH" && out && Array.isArray(body?.components)) { d.rest = real; return { ...out, components: change(out.components) }; }
      return out;
    };
  }

  test("the same label with a different callback clears the role, so the card counts", async () => {
    const r = rig();
    const { card, id } = await posted(r, QUESTION, "question", "Which do you want reversed?");
    answerWith(r, (c) => [{ type: 1, components: [btn("Undo", "k:c:other")] }, c[1]]);
    await r.link.editButtons(card, UNDO, "receipt");
    expect(r.state().messages[id].role).toBeUndefined();
    expect(r.state().cards[String(card)].role).toBeUndefined();
    expect(r.state().messages[id]).toMatchObject({ roled: true, labels: ["Undo", "Stop"] });
    expect(rows(r)).toEqual([id]);
    await r.link.sweep();                                    // round 3: the mismatch is told once, at the sweep
    expect(r.logs.some((l) => l.includes("without the buttons asked for"))).toBe(true);
  });

  test("a toggle row that came back different, or no buttons in the answer, clears it too; the same answer keeps it", async () => {
    const r = rig();
    const { card, id } = await posted(r, QUESTION, "question", "Which do you want reversed?");
    answerWith(r, (c) => [c[0], { type: 1, components: [btn("Stop", "k:c:not-the-toggle")] }]);
    await r.link.editButtons(card, UNDO, "receipt");
    expect(r.state().messages[id].role).toBeUndefined();
    answerWith(r, () => undefined as any);
    await r.link.editButtons(card, UNDO, "receipt");
    expect(r.state().messages[id].role).toBeUndefined();
    await r.link.editButtons(card, UNDO, "receipt");               // Discord's answer is exactly what was asked
    expect(r.state().messages[id].role).toBe("receipt");
    expect(rows(r)).toEqual([]);
    expect(buttonPairs(UNDO)).toBe(JSON.stringify([["Undo", "k:c:u1"], ["Stop", STOP]]));
  });
});

describe("0.27.6, point 5: every link path that writes a card record sets the role mark", () => {
  const SRC = readFileSync(join(import.meta.dir, "../rootfs/opt/cain/link/core.ts"), "utf8");
  // Each this.remember(...) call, its whole argument list (parentheses balanced, strings skipped).
  function rememberCalls(): { line: number; args: string }[] {
    const out: { line: number; args: string }[] = [];
    let at = SRC.indexOf("this.remember(");
    while (at >= 0) {
      let i = at + "this.remember(".length, depth = 1, quote = "";
      for (; i < SRC.length && depth > 0; i++) {
        const ch = SRC[i];
        if (quote) { if (ch === "\\") i++; else if (ch === quote) quote = ""; continue; }
        if (ch === '"' || ch === "'" || ch === "`") quote = ch;
        else if (ch === "(") depth++;
        else if (ch === ")") depth--;
      }
      out.push({ line: SRC.slice(0, at).split("\n").length, args: SRC.slice(at, i) });
      at = SRC.indexOf("this.remember(", i);
    }
    return out;
  }
  const writesCard = (args: string) => /kind: "card"/.test(args) || /[{,]\s*card: /.test(args);

  test("every remember(...) that writes a kind card record names roled: true", () => {
    const calls = rememberCalls();
    expect(calls.length).toBeGreaterThan(15);
    const cardCalls = calls.filter((c) => writesCard(c.args));
    // post or show, the button edit, the tap recovery and the Stop toggle's (re)post, at least
    expect(cardCalls.length).toBeGreaterThanOrEqual(4);
    const missing = cardCalls.filter((c) => !/roled: true/.test(c.args)).map((c) => `core.ts:${c.line}`);
    expect(missing).toEqual([]);
    // and the one-time look over cards from before 0.7.0 (no remember call) marks each card record it writes
    const migrate = SRC.slice(SRC.indexOf("private async migrate("), SRC.indexOf("private async decide("));
    expect(migrate.match(/kind: (?:rec\.card !== undefined \? )?"card"/g)?.length).toBe(2);
    expect(migrate.match(/judgeLegacy\(s, id, rec\)/g)?.length).toBe(2);
  });

  test("and in use: post, show, edit, a post found again, a tap recovery and the toggle all leave the mark", async () => {
    const r = rig();
    const a = await posted(r, UNDO, "receipt");
    await r.link.editButtons(a.card, QUESTION, "question");
    const b = await posted(r, APPROVE, "approval", "Add Swim at 4:30?");
    await r.link.editButtons(b.card, []);
    const lost = await r.link.addCard({ text: "Moved Run to 5:00.", rows: UNDO, kind: "card", role: "receipt" });
    r.lose.posts = 1;
    await r.link.show(lost, { item: "none" }).catch(() => {});
    const up = Object.keys(r.posted).find((k) => r.posted[k].content?.includes("Moved Run"))!;
    await r.tap(r.msg(up), "k:c:u1");                   // the tap shows the lost post is up after all
    await r.link.show(lost, { item: "none" }).catch(() => {});
    await (r.link as any).postToggle("Everything is stopped.", true);
    const cards = Object.entries(r.state().messages).filter(([, m]) => m.kind === "card");
    expect(cards.length).toBeGreaterThanOrEqual(4);
    expect(cards.filter(([, m]) => m.roled !== true).map(([k]) => k)).toEqual([]);
  });
});

describe("0.27.6, point 8: the link takes a retired kind's buttons off by itself", () => {
  async function oldCard(r: R, kind: "grant" | "decision") {
    const res: any = await r.link.ask({ text: kind === "grant" ? "More rounds for the rollback keeper?" : "Ship or hold the rollback keeper?",
      options: ["One", "Two"], item: "none" });
    expect(res.status).toBe("posted");
    const s = r.state();
    const m: any = s.messages[res.message];
    if (kind === "grant") {
      m.grant = { key: "pr-46", rounds: 1, pr: null, reason: "The rollback keeper", used: 3, cap: 3, head: null, decision: null };
      m.q.options = ["Grant 1 more round", "No"];
      m.labels = ["Grant 1 more round", "No"];          // round 3: its kept labels are the marker, with the field
    } else {
      m.decision = { id: "pr-46#3", key: "pr-46", pr: null };
      m.q.options = [HOLD, RISK];
      m.labels = [HOLD, RISK];
    }
    r.setState(s);
    return res.message as string;
  }
  const site = (r: R) => F.waitingOf({ ...r.state(), dm: "123456789012345678" }, r.t.now)!.rows.map((x) => x.message);

  test("a live grant card and a live ship-or-hold card leave Needs you at the first sweep, buttons off, recorded", async () => {
    const r = rig({ holds: keeperHolds({}) });
    const g = await oldCard(r, "grant");
    const d = await oldCard(r, "decision");
    expect(r.state().messages[g].outcome).toBeUndefined();
    expect(site(r).sort()).toEqual([g, d].sort());          // both still show in Needs you, as on the live site now
    r.restart();
    await r.link.sweep();
    expect(site(r)).toEqual([]);
    expect(r.state().messages[g]).toMatchObject({ outcome: "expired", why: RETIRED_GRANT, buttons: false });
    expect(r.state().messages[d]).toMatchObject({ outcome: "expired", why: RETIRED_DECISION, buttons: false });
    for (const id of [g, d]) {
      expect(typeof r.state().messages[id].retired).toBe("number");
      expect(r.buttons(id)).toEqual([]);
    }
    expect(String(r.msg(g).content)).toContain(RETIRED_GRANT);
    expect(String(r.msg(d).content)).toContain(RETIRED_DECISION);
    expect(r.logs.filter((l) => l.includes("retired grant or ship-or-hold")).length).toBe(1);
    await r.link.sweep();                     // once: nothing more to do
    expect(r.logs.filter((l) => l.includes("retired grant or ship-or-hold")).length).toBe(1);
  });
});

describe("0.27.6, point 8: buttons that won't come off", () => {
  test("Discord refusing the edit still drops the card from Needs you, and a later sweep takes the buttons off", async () => {
    const r = rig({ holds: keeperHolds({}) });
    const res: any = await r.link.ask({ text: "More rounds for the rollback keeper?", options: ["One", "Two"], item: "none" });
    const s = r.state();
    (s.messages[res.message] as any).grant = { key: "pr-46", rounds: 1, pr: null, reason: "x", used: 3, cap: 3, head: null, decision: null };
    s.messages[res.message].labels = ["Grant 1 more round", "No"];
    r.setState(s);
    r.failing.add("PATCH");
    await r.link.sweep();
    expect(r.state().messages[res.message]).toMatchObject({ outcome: "expired", why: RETIRED_GRANT, buttons: true });
    expect(F.waitingOf({ ...r.state(), dm: "123456789012345678" }, r.t.now)!.rows).toEqual([]);
    r.failing.delete("PATCH");
    await r.link.sweep();
    expect(r.state().messages[res.message].buttons).toBe(false);
    expect(r.buttons(res.message)).toEqual([]);
  });
});
