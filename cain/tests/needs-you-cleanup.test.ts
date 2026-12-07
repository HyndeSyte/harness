// Cain 0.27.6: Needs you lists only what is current and readable. Review round 1: only a drill or retry notice ages
// out (two days, keyed on the notice kind the link recorded); a card that still asks a choice or carries a usable Undo
// keeps its own expiry, and a drill page, a key rotation and his Stop card never age out. The link's own notices show a
// fixed line by their recorded kind; a question held only for a name goes with the name replaced by "someone".
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { lifeOver, NOTICE_LIFE_MS } from "../rootfs/opt/cain/link/core";
import * as C from "../rootfs/opt/cain/feed/core.ts";
import { makePolicy, waitingText } from "../rootfs/opt/cain/surface/export/lib.ts";
import { DAY, MIN, rig } from "./link-rig";

const FIX = join(import.meta.dir, "..", "..", "surface", "export", "fixtures");
const policy = makePolicy(readFileSync(join(FIX, "private-terms.txt"), "utf8"), JSON.parse(readFileSync(join(FIX, "exporter.json"), "utf8")));

const btn = (label: string, custom_id: string) => ({ type: 2, style: 2, label, custom_id });
const APPROVE = [{ type: 1, components: [btn("Approve", "k:a:p1"), btn("Decline", "k:d:p1")] }];
const UNDO = [{ type: 1, components: [btn("Undo", "k:c:u1")] }];
type R = ReturnType<typeof rig>;
async function card(r: R, rows: any[], role: string, text: string) {
  return r.link.show(await r.link.addCard({ text, rows, kind: "card", role }), { item: "none" });
}

describe("Cain 0.27.6: only a drill or retry notice ages out", () => {
  test("the sweep closes a drill and a retry notice two days after posting, and nothing else the link wrote", async () => {
    const r = rig();
    const drill = (await r.link.drillCard("verdict-fail", "0.19.1")).message!;
    const retry = (await r.link.retryCard("ship-41-harness-12345678", "claim")).message!;
    const rotation = (await r.link.rotationCard("a1b2c3d4e5f6")).message!;
    const page = (await r.link.drillPage("refused", "refused:0123456789abcdef")).message!;
    const asked = (await r.link.ask({ text: "P41 Q1: Filed?", options: ["Filed", "Not filed"], item: "P41", question: "Q1" })).message!;
    const approve = await card(r, APPROVE, "approval", "Add Swim at 4:30?");
    const undo = await card(r, UNDO, "receipt", "Moved Swim to 4:30.");
    const stopNotice = await r.link.notice("The calendar specialist is answering again.");
    const s0 = r.state().messages;
    // As the link writes them.
    expect(s0[drill]).toMatchObject({ kind: "notice", question: "drill:verdict-fail", expires: null, buttons: true });
    expect(s0[retry]).toMatchObject({ kind: "notice", question: "retry:ship-41-harness-12345678", expires: null, buttons: true });
    expect(s0[rotation]).toMatchObject({ kind: "notice", question: "rotation:a1b2c3d4e5f6", expires: null, buttons: true });
    expect(s0[page]).toMatchObject({ kind: "notice", question: "drill-page:refused", expires: null, buttons: true, drillPage: { clear: true } });
    expect(s0[approve]).toMatchObject({ kind: "card", role: "approval", buttons: true });
    expect(s0[undo]).toMatchObject({ kind: "card", role: "receipt", buttons: true });

    r.later(NOTICE_LIFE_MS - MIN);
    await r.link.sweep();
    for (const id of [drill, retry]) expect(r.state().messages[id].outcome).toBeUndefined();

    r.later(MIN);
    await r.link.sweep();
    const s = r.state().messages;
    for (const id of [drill, retry]) expect(s[id]).toMatchObject({ outcome: "expired", why: "expired" });
    for (const id of [drill, retry]) expect(r.buttons(id)).toEqual([]);
    // Two weeks on, nothing else has closed by age: a choice keeps its own expiry, an Undo stays usable, and the
    // drill page, the rotation and the Stop notice stay until done.
    r.later(12 * DAY);
    await r.link.sweep();
    const later = r.state().messages;
    for (const id of [rotation, page, approve, undo, stopNotice]) {
      expect(later[id].outcome).toBeUndefined();
      expect(later[id].buttons).toBe(true);
    }
    // His ask keeps its own expiry, whatever that is: never closed for its age.
    expect(lifeOver(later[asked], r.t.now)).toBe(false);
  });

  test("keyed on the recorded notice kind, never on a drill or retry field; every other shape the link writes never ages", () => {
    const NOW = Date.parse("2026-12-07T12:00:00Z");
    const old = { posted: NOW - 30 * DAY, until: NOW + 5 * DAY, expires: null };
    // Shaped as link/core.ts remembers each.
    expect(lifeOver({ ...old, kind: "notice", question: "drill:verdict-fail", drill: { mode: "verdict-fail", version: "0.19.1" } } as any, NOW)).toBe(true);
    expect(lifeOver({ ...old, kind: "notice", question: "retry:ship-41-harness-12345678", retry: { attempt: "x", what: "claim" } } as any, NOW)).toBe(true);
    // A drill or retry field without that kind: no age.
    expect(lifeOver({ ...old, kind: "card", question: "", drill: { mode: "x" }, retry: { attempt: "a" } } as any, NOW)).toBe(false);
    expect(lifeOver({ ...old, kind: "notice", question: "notice", retry: { attempt: "a" } } as any, NOW)).toBe(false);
    for (const q of ["drill-page:refused", "rotation:hc-old-1", "notice", "connector", "space:5", "drill", "retry", "drillx:a"])
      expect(lifeOver({ ...old, kind: "notice", question: q }, NOW)).toBe(false);
    expect(lifeOver({ ...old, kind: "card", question: "stop", toggle: "STOP" } as any, NOW)).toBe(false);
    expect(lifeOver({ ...old, kind: "card", question: "", role: "approval", labels: ["Approve", "Decline"] } as any, NOW)).toBe(false);
    expect(lifeOver({ ...old, kind: "card", question: "", role: "receipt", labels: ["Undo"] } as any, NOW)).toBe(false);
    expect(lifeOver({ ...old, kind: "ask", item: "P41", question: "" }, NOW)).toBe(false);
    expect(lifeOver({ ...old, kind: "ship", item: "P41", question: "ship:5", expires: NOW + DAY }, NOW)).toBe(false);
    expect(lifeOver({ ...old, kind: "morning", question: "morning" }, NOW)).toBe(false);
    // A drill or retry notice with an expiry of its own keeps it; one with no posted time is read from its until.
    expect(lifeOver({ ...old, kind: "notice", question: "retry:a", expires: NOW + DAY }, NOW)).toBe(false);
    expect(lifeOver({ until: NOW + 35 * DAY - 3 * DAY, kind: "notice", question: "retry:a", expires: null }, NOW)).toBe(true);
    expect(lifeOver({ until: NOW + 35 * DAY - DAY, kind: "notice", question: "retry:a", expires: null }, NOW)).toBe(false);
  });
});

describe("Cain 0.27.6: every row reads as what it asks", () => {
  const DM = "100000000000000001";
  const at = Date.now();
  const rec = (o: Record<string, unknown>) => ({ digest: "d", until: at + 30 * DAY, item: "none", buttons: true, expires: null, posted: at - 1, ...o });

  test("a notice the link recorded carries its kind, no text, and the exporter writes that kind's fixed line", () => {
    for (const kind of ["rotation", "drill", "drill-page", "retry"] as const) {
      const w = C.waitingOf({ dm: DM, next: 1, cards: {}, messages: { "200000000000000001": rec({ kind: "notice", question: `${kind}:abc` }) } }, at)!;
      expect(w.rows).toEqual([{ message: "200000000000000001", text: null, posted: at - 1, item: null, notice: kind }]);
      expect(waitingText(w.rows[0].text, policy, undefined, w.rows[0].notice)).toEqual({ text: C.NOTICE_LINES.get(kind)!, held: false });
    }
  });

  test("an ask whose words match a fixed line gets no bypass: it is checked like any other text", () => {
    const line = C.NOTICE_LINES.get("retry")!;
    const w = C.waitingOf({ dm: DM, next: 1, cards: {}, messages: { "200000000000000002": rec({ kind: "ask", item: "P8", question: "Q2", expires: at + DAY, q: { q: line, options: ["Filed"], used: false } }) } }, at)!;
    expect(w.rows[0]).toEqual({ message: "200000000000000002", text: line, posted: at - 1, item: "P8" });
    expect(waitingText(w.rows[0].text, policy, undefined, w.rows[0].notice)).toMatchObject({ text: "A question waits in Discord", held: true });
    // A question prefix that only looks like a kind, on a record that isn't a notice, is no notice either.
    const x = C.waitingOf({ dm: DM, next: 1, cards: {}, messages: { "200000000000000003": rec({ kind: "ask", item: "P8", question: "retry:abc", expires: at + DAY, q: { q: "Is the packet filed?", options: ["Filed"], used: false } }) } }, at)!;
    expect(x.rows[0].notice).toBeUndefined();
  });

  test("a question held only for a name goes with the name replaced by someone, never you; any other hold stays", () => {
    expect(waitingText("Ask Morgan about the fence?", policy)).toMatchObject({ text: "Ask someone about the fence?", held: false });
    expect(waitingText("Robin, is the packet filed?", policy)).toMatchObject({ text: "Someone, is the packet filed?", held: false });
    expect(waitingText("Robin?", policy)).toMatchObject({ text: "A question waits in Discord", held: true });
    expect(waitingText("Mark called about the fence?", policy)).toMatchObject({ text: "A question waits in Discord", held: true });
    expect(waitingText("Call Morgan about the $120 invoice?", policy)).toMatchObject({ held: true });
  });
});
