// Cain 0.27.6, round 3 of review (pull request 188's first outside review): retired cards are picked only by a
// positive marker, a legacy record is a receipt only on its card record's own receipt role, the sweep's one-time
// passes never stop it, an unreadable edit answer is a mismatch told once a sweep, and a retired card Discord
// no longer has, or refuses for good, stops being tried.
import { describe, expect, test } from "bun:test";
import { judgeLegacy, readableRows, retiredKind, RETIRED_GRANT, STOP } from "../rootfs/opt/cain/link/core";
import { HOLD, RISK } from "../rootfs/opt/cain/link/cap.ts";
import * as F from "../rootfs/opt/cain/feed/core.ts";
import { keeperHolds, MIN, NOV11_8AM, PR, rig, SHA1 } from "./link-rig";

const btn = (label: string, custom_id: string) => ({ type: 2, style: 2, label, custom_id });
const toggle = { type: 1, components: [{ ...btn("Stop", STOP), style: 4 }] };
const UNDO = [{ type: 1, components: [btn("Undo", "k:c:u1")] }, toggle];
const QUESTION = [{ type: 1, components: [btn("Undo", "k:c:q1"), btn("Undo", "k:c:q2")] }, toggle];

type R = ReturnType<typeof rig>;
const site = (r: R) => F.waitingOf({ ...r.state(), dm: "123456789012345678" }, r.t.now)!.rows.map((x) => x.message);
async function posted(r: R, rowsIn: any[], role?: string, text = "Moved Swim to 4:30.") {
  const card = await r.link.addCard({ text, rows: rowsIn, kind: "card", ...(role ? { role } : {}) });
  return { card, id: await r.link.show(card, { item: "none" }) };
}
// A card record as a link from before 0.27.5 left it: no role mark and no role on the message.
function preRole(r: R, id: string) {
  const s = r.state();
  delete s.messages[id].roled;
  delete s.messages[id].role;
  r.setState(s);
}
// An ask made into an old grant or ship-or-hold card: its field, and its kept labels as given.
async function oldAsk(r: R, kind: "grant" | "decision", labels: string[], text = "More rounds for the rollback keeper?") {
  const res: any = await r.link.ask({ text, options: ["One", "Two"], item: "none" });
  expect(res.status).toBe("posted");
  const s = r.state();
  const m: any = s.messages[res.message];
  if (kind === "grant") m.grant = { key: "pr-46", rounds: 1, pr: null, reason: "x", used: 3, cap: 3, head: null, decision: null };
  else m.decision = { id: "pr-46#3", key: "pr-46", pr: null };
  m.labels = labels;
  m.q.options = labels;
  r.setState(s);
  return res.message as string;
}
const GRANT = ["Grant 1 more round", "No"];

describe("round 3, point 1: a retired card only by a positive marker", () => {
  test("retiredKind wants the field and exactly that card's options", () => {
    const g = { kind: "ask", grant: { key: "k", rounds: 2, pr: null, reason: "x" } } as any;
    expect(retiredKind({ ...g, labels: ["Grant 2 more rounds", "No"] })).toBe("grant");
    expect(retiredKind({ ...g, labels: GRANT })).toBeUndefined();                  // another n's label
    expect(retiredKind({ ...g, labels: ["Grant 2 more rounds", "No", "Stop"] })).toBeUndefined();
    expect(retiredKind({ ...g, kind: "ship", labels: ["Grant 2 more rounds", "No"] })).toBeUndefined();
    const d = { kind: "ask", decision: { id: "k#1", key: "k", pr: null } } as any;
    expect(retiredKind({ ...d, labels: [HOLD, RISK] })).toBe("decision");
    expect(retiredKind({ ...d, labels: [RISK, HOLD] })).toBeUndefined();
    expect(retiredKind({ ...d, labels: ["Ship it", "Hold"] })).toBeUndefined();
    expect(retiredKind({ ...d })).toBeUndefined();                                // no labels kept
    expect(retiredKind({ kind: "ask", labels: [HOLD, RISK] } as any)).toBeUndefined();   // labels alone aren't it
    expect(retiredKind({ ...d, ...g, labels: [HOLD, RISK] })).toBeUndefined();     // both fields: not either kind
  });

  test("a current Ship card and a current ask survive several sweeps with buttons and their Needs you rows", async () => {
    const r = rig({ facts: true, holds: keeperHolds({}) });
    r.github.facts = { head: SHA1, commits: 4, files: 12, areas: ["Cain's link"], title: "Cain 0.11.0: Ship cards", bumps: [{ app: "Cain", version: "0.11.0" }], merged: false };
    r.reviews.list = [{ id: "2026-11-11-ship", line: "Reviewed: OpenAI, approve.", finished_at: new Date(NOV11_8AM - 10 * MIN).toISOString(), pr: PR, head: SHA1 }];
    const ship = ((await r.link.ship({ text: "Stop stays in reach of your newest message.", item: "P64", pr: PR, head: SHA1 })) as any).message as string;
    const ask: any = await r.link.ask({ text: "Which morning works for the dentist?", options: ["Tuesday", "Thursday"], item: "none" });
    expect(ask.status).toBe("posted");
    const before = { ship: r.buttons(ship), ask: r.buttons(ask.message) };
    const rowsBefore = site(r).sort();
    expect(rowsBefore).toEqual([ship, ask.message].sort());
    const holds = () => {
      for (const id of [ship, ask.message]) {
        const m = r.state().messages[id];
        expect(m.outcome).toBeUndefined();
        expect(m.retired).toBeUndefined();
        expect(m.buttons).toBe(true);
      }
      expect({ ship: r.buttons(ship), ask: r.buttons(ask.message) }).toEqual(before);
      expect(site(r).sort()).toEqual(rowsBefore);
      expect(r.logs.some((l) => l.includes("retired grant or ship-or-hold"))).toBe(false);
    };
    for (let i = 0; i < 3; i++) { r.restart(); await r.link.sweep(); r.t.now += MIN; }
    holds();
    // A decision field left on the ask (its labels something else), or on the Ship card, is not a retired card either.
    const s = r.state();
    (s.messages[ask.message] as any).decision = { id: "pr-46#3", key: "pr-46", pr: null };
    (s.messages[ship] as any).decision = { id: "pr-46#4", key: "pr-46", pr: null };
    r.setState(s);
    for (let i = 0; i < 3; i++) { r.restart(); await r.link.sweep(); r.t.now += MIN; }
    holds();
  });

  test("a grant record with the grant card's labels is retired, one already gone from Discord is skipped", async () => {
    const r = rig({ holds: keeperHolds({}) });
    const live = await oldAsk(r, "grant", GRANT);
    const gone = await oldAsk(r, "grant", GRANT, "More rounds for the drill card?");
    const s = r.state();
    s.messages[gone].gone = true;
    r.setState(s);
    await r.link.sweep();
    expect(r.state().messages[live]).toMatchObject({ outcome: "expired", why: RETIRED_GRANT, buttons: false });
    expect(r.state().messages[gone].outcome).toBeUndefined();
    expect(r.state().messages[gone].retired).toBeUndefined();
  });
});

describe("round 3, point 2: a legacy record is a receipt only on its card record's receipt role", () => {
  const state = (cardRole: string | undefined, shown: string, labels: string[]) => ({
    cards: { "7": { text: "x", rows: UNDO, kind: "card", created: 1, shown, ...(cardRole ? { role: cardRole } : {}) } },
    messages: { "100": { digest: "", until: 2, card: 7, kind: "card", labels } },
  }) as any;

  test("the card record names a receipt, is shown on this message and its labels match: a receipt", () => {
    const s = state("receipt", "100", ["Undo", "Stop"]);
    judgeLegacy(s, "100", s.messages["100"]);
    expect(s.messages["100"]).toMatchObject({ role: "receipt", roled: true });
  });

  test("anything less (another role, none, shown elsewhere, other labels, unreadable rows) and it counts", () => {
    const cases = [
      state("question", "100", ["Undo", "Stop"]),
      state(undefined, "100", ["Undo", "Stop"]),
      state("receipt", "200", ["Undo", "Stop"]),
      state("receipt", "100", ["Undo both", "Stop"]),
    ];
    const odd = state("receipt", "100", ["Undo", "Stop"]);
    odd.cards["7"].rows = [null, { components: "Undo" }];
    cases.push(odd);
    for (const s of cases) {
      s.messages["100"].role = "receipt";                  // whatever it held before is not evidence
      judgeLegacy(s, "100", s.messages["100"]);
      expect(s.messages["100"].role).toBeUndefined();
      expect(s.messages["100"].roled).toBe(true);
    }
  });

  test("in use: a legacy card whose card record is a question stays a row, a receipt one drops out", async () => {
    const r = rig();
    const q = await posted(r, UNDO, "question", "Which do you want reversed?");
    const k = await posted(r, UNDO, "receipt", "Moved Run to 5:00.");
    preRole(r, q.id);
    preRole(r, k.id);
    r.restart();
    await r.link.sweep();
    expect(r.state().messages[q.id].role).toBeUndefined();
    expect(r.state().messages[k.id].role).toBe("receipt");
    expect(site(r)).toEqual([q.id]);
  });
});

describe("round 3, point 3: the sweep's one-time passes never stop it", () => {
  test("a corrupt card record and a record that throws: the others are looked over and the later steps run", async () => {
    const r = rig({ holds: keeperHolds({}) });
    const good = await posted(r, UNDO, "receipt", "Moved Run to 5:00.");
    const bad1 = await posted(r, UNDO, "receipt", "Moved Swim to 4:00.");
    const bad2 = await posted(r, UNDO, "receipt", "Moved Golf to 3:00.");
    const thrower = await posted(r, UNDO, "receipt", "Moved Chess to 2:00.");
    const grant = await oldAsk(r, "grant", GRANT);
    for (const x of [good, bad1, bad2, thrower]) preRole(r, x.id);
    const s = r.state();
    (s.cards[String(bad1.card)] as any).rows = [null, 5];                      // odd rows shapes
    (s.cards[String(bad2.card)] as any).rows = [{ components: "Undo" }];
    r.setState(s);
    r.restart();
    const link: any = r.link;
    // One record that throws when either pass reads it (a getter on the copy they load), only inside those passes.
    const real = link.d.load;
    let arm = false;
    link.d.load = () => {
      const st = real();
      if (arm && st.messages[thrower.id]) {
        let held: unknown;
        Object.defineProperty(st.messages[thrower.id], "kind", { configurable: true, enumerable: false,
          get() { throw new Error("odd record"); }, set(v) { held = v; } });
        void held;
      }
      return st;
    };
    for (const k of ["legacyRoles", "retireOld"]) {
      const f = link[k].bind(link);
      link[k] = () => { arm = true; try { return f(); } finally { arm = false; } };
    }
    const ran: string[] = [];
    for (const k of ["retryLandings", "stripDue"]) {
      const f = link[k].bind(link);
      link[k] = async () => { ran.push(k); return f(); };
    }
    await r.link.sweep();
    expect(ran).toEqual(["retryLandings", "stripDue"]);
    const m = r.state().messages;
    expect(m[good.id]).toMatchObject({ role: "receipt", roled: true });
    for (const x of [bad1, bad2]) { expect(m[x.id].roled).toBe(true); expect(m[x.id].role).toBeUndefined(); }
    expect(m[grant]).toMatchObject({ outcome: "expired", why: RETIRED_GRANT, buttons: false });   // stripDue took it off
    expect(r.logs.some((l) => l.includes("couldn't look over card record") && l.includes("odd record"))).toBe(true);
    expect(r.logs.some((l) => l.includes("for a retired card") && l.includes("odd record"))).toBe(true);
  });

  test("a pass that fails outright is logged and the sweep carries on", async () => {
    const r = rig({ holds: keeperHolds({}) });
    const link: any = r.link;
    link.legacyRoles = () => { throw new Error("state unreadable"); };
    link.retireOld = () => { throw new Error("state unreadable"); };
    const ran: string[] = [];
    for (const k of ["retryLandings", "stripDue"]) {
      const f = link[k].bind(link);
      link[k] = async () => { ran.push(k); return f(); };
    }
    await r.link.sweep();
    expect(ran).toEqual(["retryLandings", "stripDue"]);
    expect(r.logs.filter((l) => l.includes("state unreadable")).length).toBe(2);
  });
});

describe("round 3, point 4: an unreadable answer to a button edit is a mismatch, told once a sweep", () => {
  function answerWith(r: R, comps: unknown) {
    const d = (r.link as any).d;
    const real = d.rest;
    d.rest = async (method: string, path: string, body?: any, ...rest: any[]) => {
      const out = await real(method, path, body, ...rest);
      if (method === "PATCH" && out && Array.isArray(body?.components)) { d.rest = real; return { ...out, components: comps }; }
      return out;
    };
  }

  test("odd shapes clear the role without throwing; one log line with the count at the next sweep", async () => {
    expect(readableRows(UNDO)).toBe(UNDO);
    for (const v of ["x", [null], [{ components: "Undo" }], [{ components: [null] }], [{}], undefined]) expect(readableRows(v)).toBeUndefined();
    const r = rig();
    const { card, id } = await posted(r, QUESTION, "question", "Which do you want reversed?");
    for (const odd of ["x", [{ components: "Undo" }], [null, toggle]]) {
      answerWith(r, odd);
      await r.link.editButtons(card, UNDO, "receipt");
      expect(r.state().messages[id].role).toBeUndefined();
      expect(r.state().cards[String(card)].role).toBeUndefined();
      expect(r.state().messages[id]).toMatchObject({ roled: true, labels: ["Undo", "Stop"] });
    }
    expect(site(r)).toEqual([id]);
    expect(r.logs.some((l) => l.includes("without the buttons asked for"))).toBe(false);   // none an edit
    await r.link.sweep();
    expect(r.logs.filter((l) => l.includes("without the buttons asked for"))).toEqual(
      ["[cain] link: 3 card button edits since the last sweep came back from Discord without the buttons asked for (or unreadable); their roles were cleared"]);
    await r.link.sweep();
    expect(r.logs.filter((l) => l.includes("without the buttons asked for")).length).toBe(1);
    await r.link.editButtons(card, UNDO, "receipt");             // a readable, exact answer keeps it again
    expect(r.state().messages[id].role).toBe("receipt");
  });
});

describe("round 3, point 5: a retired card Discord no longer has, or refuses for good, stops being tried", () => {
  const patches = (r: R, id: string) => r.calls.filter((c) => c.method === "PATCH" && c.path.endsWith(`/${id}`)).length;

  test("its message gone (404): marked gone, logged once, never tried again", async () => {
    const r = rig({ holds: keeperHolds({}) });
    const id = await oldAsk(r, "grant", GRANT);
    delete r.posted[id];                                       // he deleted it, or Discord lost it
    for (let i = 0; i < 3; i++) await r.link.sweep();
    expect(r.state().messages[id]).toMatchObject({ outcome: "expired", why: RETIRED_GRANT, buttons: false, gone: true });
    expect(patches(r, id)).toBe(1);                             // tried once, answered 404, never again
    expect(r.logs.filter((l) => l.includes("retired card's message is gone")).length).toBe(1);
    expect(site(r)).toEqual([]);
  });

  test("refused for good (a 403): marked, logged once, never tried again; a 5xx is tried again", async () => {
    const r = rig({ holds: keeperHolds({}) });
    const id = await oldAsk(r, "decision", [HOLD, RISK], "Ship or hold the rollback keeper?");
    r.refusing.add("PATCH");
    for (let i = 0; i < 3; i++) await r.link.sweep();
    expect(patches(r, id)).toBe(1);
    const m = r.state().messages[id];
    expect(m).toMatchObject({ outcome: "expired", buttons: false });
    expect(typeof m.stripRefused).toBe("number");
    expect(m.gone).toBeUndefined();
    expect(r.logs.filter((l) => l.includes("refuses to take a retired card's buttons off")).length).toBe(1);
    expect(r.logs.some((l) => l.includes("couldn't take a card's buttons off"))).toBe(false);
    // A server error isn't a refusal: still tried at the next sweep (as before).
    const r2 = rig({ holds: keeperHolds({}) });
    const id2 = await oldAsk(r2, "grant", GRANT);
    r2.failing.add("PATCH");
    await r2.link.sweep();
    await r2.link.sweep();
    expect(patches(r2, id2)).toBe(2);
    expect(r2.state().messages[id2].buttons).toBe(true);
    expect(r2.state().messages[id2].stripRefused).toBeUndefined();
  });
});
