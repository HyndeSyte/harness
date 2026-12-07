// Cain 0.27.6: Needs you lists only what is current and readable. No notice closes for its age, and none closes because
// a Ship card exists. A question held only for a name goes with the name replaced by "someone".
import { describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as C from "../rootfs/opt/cain/feed/core.ts";
import { buildSnapshot, makePolicy, parseWaiting, waitingText } from "../rootfs/opt/cain/surface/export/lib.ts";
import { DAY, MIN, rig } from "./link-rig";
import { WAITING_GENERIC } from "../rootfs/opt/cain/surface/shared/v5.ts";

const FIX = join(import.meta.dir, "..", "..", "surface", "export", "fixtures");
const policy = makePolicy(readFileSync(join(FIX, "private-terms.txt"), "utf8"), JSON.parse(readFileSync(join(FIX, "exporter.json"), "utf8")));

const btn = (label: string, custom_id: string) => ({ type: 2, style: 2, label, custom_id });
const APPROVE = [{ type: 1, components: [btn("Approve", "k:a:p1"), btn("Decline", "k:d:p1")] }];
const UNDO = [{ type: 1, components: [btn("Undo", "k:c:u1")] }];
type R = ReturnType<typeof rig>;
async function card(r: R, rows: any[], role: string, text: string) {
  return r.link.show(await r.link.addCard({ text, rows, kind: "card", role }), { item: "none" });
}

describe("Cain 0.27.6: a notice closes only when its tap has nothing left to do", () => {
  test("a still-usable retry tap and drill arm tap survive a sweep three days later, with everything else the link wrote", async () => {
    const r = rig();
    const drill = (await r.link.drillCard("verdict-fail", "0.19.1")).message!;
    const retry = (await r.link.retryCard("ship-41-harness-12345678", "claim")).message!;
    const rotation = (await r.link.rotationCard("a1b2c3d4e5f6")).message!;
    const page = (await r.link.drillPage("refused", "refused:0123456789abcdef")).message!;
    const approve = await card(r, APPROVE, "approval", "Add Swim at 4:30?");
    const undo = await card(r, UNDO, "receipt", "Moved Swim to 4:30.");
    const stopNotice = await r.link.notice("The calendar specialist is answering again.");
    const s0 = r.state().messages;
    // As the link writes them.
    expect(s0[drill]).toMatchObject({ kind: "notice", question: "drill:verdict-fail", expires: null, buttons: true });
    expect(s0[retry]).toMatchObject({ kind: "notice", question: "retry:ship-41-harness-12345678", expires: null, buttons: true });
    expect(s0[rotation]).toMatchObject({ kind: "notice", question: "rotation:a1b2c3d4e5f6", expires: null, buttons: true });
    expect(s0[page]).toMatchObject({ kind: "notice", question: "drill-page:refused", expires: null, buttons: true, drillPage: { clear: true } });

    r.later(3 * DAY);
    await r.link.sweep();
    const s = r.state().messages;
    for (const id of [drill, retry, rotation, page, approve, undo, stopNotice]) {
      expect(s[id].outcome).toBeUndefined();
      expect(s[id].buttons).toBe(true);
    }
    expect(r.buttons(drill)).toEqual(["Arm the drill"]);
    expect(r.buttons(retry)).toEqual(["Try again"]);
    // Two weeks on, still nothing has closed for its age.
    r.later(12 * DAY);
    await r.link.sweep();
    for (const id of [drill, retry, rotation, page, approve, undo, stopNotice]) expect(r.state().messages[id].outcome).toBeUndefined();
  });

  test("an older retry notice for the same attempt stays open beside the newer one", async () => {
    const r = rig();
    const first = (await r.link.retryCard("ship-41-harness-12345678", "claim")).message!;
    r.later(MIN);
    const second = (await r.link.retryCard("ship-41-harness-12345678", "cancel")).message!;
    r.later(3 * DAY);
    await r.link.sweep();
    const s = r.state().messages;
    expect(s[first].outcome).toBeUndefined();
    expect(r.buttons(first)).toEqual(["Try again"]);
    expect(s[second].outcome).toBeUndefined();
    expect(r.buttons(second)).toEqual(["Try again"]);
    // A retry card for another attempt is about another thing: both stand.
    const other = (await r.link.retryCard("ship-42-harness-12345678", "claim")).message!;
    r.later(3 * DAY);
    await r.link.sweep();
    expect(r.state().messages[second].outcome).toBeUndefined();
    expect(r.state().messages[other].outcome).toBeUndefined();
  });

  test("review of 0.27.6: a gone replacer, or one the same sweep closes, leaves the old notice open", async () => {
    for (const how of ["gone", "forgetting"] as const) {
      const r = rig();
      const first = (await r.link.retryCard("ship-41-harness-12345678", "claim")).message!;
      r.later(MIN);
      const second = (await r.link.retryCard("ship-41-harness-12345678", "cancel")).message!;
      const s = r.state();
      if (how === "gone") s.messages[second].gone = true;
      else s.messages[second].until = r.t.now + 2 * DAY;
      r.setState(s);
      r.later(3 * DAY);
      await r.link.sweep();
      const after = r.state().messages;
      expect(after[first].outcome).toBeUndefined();
      expect(r.buttons(first)).toEqual(["Try again"]);
      if (how === "forgetting") expect(after[second]).toMatchObject({ outcome: "expired", why: "forgetting" });
    }
  });

  test("fix round of 0.27.6: an older notice with no expiry and a newer one that expires stays open, and is still listed after the newer one expires", async () => {
    const r = rig();
    const first = (await r.link.retryCard("ship-41-harness-12345678", "claim")).message!;
    r.later(MIN);
    const second = (await r.link.retryCard("ship-41-harness-12345678", "cancel")).message!;
    const s = r.state();
    expect(s.messages[first].expires).toBeNull();
    s.messages[second].expires = r.t.now + DAY;
    r.setState(s);
    await r.link.sweep();
    expect(r.state().messages[first].outcome).toBeUndefined();
    r.later(2 * DAY);
    await r.link.sweep();
    const after = r.state();
    expect(after.messages[second]).toMatchObject({ outcome: "expired", why: "expired" });
    expect(after.messages[first].outcome).toBeUndefined();
    expect(r.buttons(first)).toEqual(["Try again"]);
    expect(C.listedInNeedsYou(after.messages[first], r.t.now)).toBe(true);
    expect(C.waitingOf({ ...after, dm: "100000000000000001" }, r.t.now)!.rows.map((x) => x.message)).toEqual([first]);
  });

  test("a Ship card never closes a retry notice: not one with no buttons, not a closed one, not another repository's", async () => {
    const r = rig();
    const retry = (await r.link.retryCard("ship-41-harness-12345678", "claim")).message!;
    r.later(MIN);
    const s = r.state();
    const ship = (n: number, o: Record<string, unknown>) => {
      s.messages[String(300000000000000000n + BigInt(n))] = { digest: "d", until: r.t.now + 5 * DAY, item: "P41", kind: "ship",
        question: "ship:41", posted: r.t.now, expires: null, buttons: true, ...o } as any;
    };
    const head = "c".repeat(40);
    ship(1, { buttons: false, ship: { pr: "https://github.com/HyndeSyte/harness/pull/41", head } });
    ship(2, { outcome: "expired", why: "expired", ship: { pr: "https://github.com/HyndeSyte/harness/pull/41", head } });
    ship(3, { ship: { pr: "https://github.com/someone/else/pull/41", head } });
    ship(4, { ship: { pr: "https://github.com/HyndeSyte/harness/pull/41", head } });
    r.setState(s);
    r.later(3 * DAY);
    await r.link.sweep();
    expect(r.state().messages[retry].outcome).toBeUndefined();
    expect(r.buttons(retry)).toEqual(["Try again"]);
  });

  test("what Needs you lists: a live notice, and not one with no kind or one due to be forgotten", () => {
    const NOW = 1_800_000_000_000;
    const id = (n: number) => String(200000000000000000n + BigInt(n));
    const rec = (o: Record<string, unknown>) => ({ digest: "d", until: NOW + 5 * DAY, item: "none", buttons: true, expires: null, posted: NOW - 30 * DAY, ...o }) as any;
    const drill = rec({ kind: "notice", question: "drill:verdict-fail", drill: { mode: "verdict-fail", version: "0.19.1" } });
    const retry = rec({ kind: "notice", question: "retry:ship-41-harness-12345678", retry: { attempt: "ship-41-harness-12345678", what: "claim" } });
    const pr41 = "https://github.com/HyndeSyte/harness/pull/41";
    const beside = {
      [id(1)]: drill, [id(2)]: retry,
      [id(3)]: rec({ kind: "notice", question: "drill-page:refused", drillPage: { key: "refused:a", clear: true } }),
      [id(4)]: rec({ kind: "notice", question: "rotation:hc-old-1", rotation: { id: "hc-old-1" } }),
      [id(5)]: rec({ kind: "card", question: "stop", toggle: "STOP" }),
      [id(6)]: rec({ kind: "card", question: "", role: "approval", labels: ["Approve", "Decline"] }),
      [id(7)]: rec({ kind: "card", question: "", role: "receipt", labels: ["Undo"] }),
      [id(8)]: rec({ kind: "ask", item: "P41", question: "Q1", expires: NOW + DAY }),
      [id(9)]: rec({ kind: "morning", question: "morning" }),
      [id(10)]: rec({ kind: "ship", item: "P41", question: "ship:41", posted: NOW - DAY, ship: { pr: pr41, head: "a".repeat(40) } }),
      [id(11)]: rec({ kind: "ship", item: "P41", question: "ship:41", posted: NOW - DAY, buttons: false, ship: { pr: pr41, head: "b".repeat(40) } }),
      [id(12)]: rec({ kind: "ship", item: "P41", question: "ship:41", posted: NOW - DAY, outcome: "expired", ship: { pr: pr41, head: "c".repeat(40) } }),
      [id(13)]: rec({ kind: "ship", item: "P41", question: "ship:41", posted: NOW - DAY, ship: { pr: "https://github.com/someone/else/pull/41", head: "d".repeat(40) } }),
    };

    const newerRetry = { ...beside, [id(21)]: rec({ ...retry, posted: NOW - DAY, retry: { attempt: "ship-41-harness-12345678", what: "cancel" } }) };
    // Each of these live notices is listed.
    for (const x of [
      rec({ ...drill, posted: NOW - DAY, drill: { mode: "verdict-fail", version: "0.19.2" } }),
      rec({ ...retry, posted: NOW - DAY, question: "retry:ship-41-harness-87654321", retry: { attempt: "ship-41-harness-87654321", what: "claim" } }),
      rec({ ...retry, posted: NOW - DAY, question: "retry:ship-41-cain-12345678", retry: { attempt: "ship-41-cain-12345678", what: "claim" } }),
      rec({ ...retry, posted: NOW - DAY, question: "retry:ship-410-harness-12345678", retry: { attempt: "ship-410-harness-12345678", what: "claim" } }),
    ]) expect(C.listedInNeedsYou(x, NOW)).toBe(true);
    // One with no kind, or one due to be forgotten, is not listed, and the site doesn't list it either.
    for (const x of [(() => { const { kind: _k, ...rest } = newerRetry[id(21)]; return rest; })(), { ...newerRetry[id(21)], until: NOW + DAY }]) {
      expect(C.listedInNeedsYou(x, NOW)).toBe(false);
    }
    expect(C.listedInNeedsYou(newerRetry[id(21)], NOW)).toBe(true);
    const forgotten = C.waitingOf({ dm: "100000000000000001", cards: {}, messages: { [id(21)]: { ...newerRetry[id(21)], until: NOW + DAY } } }, NOW)!;
    expect(forgotten.rows).toEqual([]);
  });
});

describe("Cain 0.27.6: every row reads as what it asks", () => {
  const DM = "100000000000000001";
  const at = Date.now();
  const rec = (o: Record<string, unknown>) => ({ digest: "d", until: at + 30 * DAY, item: "none", buttons: true, expires: null, posted: at - 1, ...o });

  test("a notice the link recorded carries no text and no kind, and the exporter writes the generic line", () => {
    const record = join(FIX, "plain");
    for (const kind of ["rotation", "drill", "drill-page", "retry"] as const) {
      const state = { dm: DM, next: 1, cards: {}, messages: { "200000000000000001": rec({ kind: "notice", question: `${kind}:abc` }) } };
      const w = C.waitingOf(state, at)!;
      expect(w.rows).toEqual([{ message: Object.keys(state.messages)[0], text: null, posted: at - 1, item: null }]);
      // As feed/main.ts hands them over, with a copy of the link's records beside them, which the exporter never reads.
      const rows = parseWaiting(JSON.stringify({ live: 1, dm: DM, rows: [{ message: "200000000000000001", text: null, posted: at - 1, item: null }] }));
      const f = join(mkdtempSync(join(tmpdir(), "link-records-")), "state.json");
      writeFileSync(f, JSON.stringify(state));
      chmodSync(f, 0o600);
      const b = buildSnapshot(record, policy, new Date(at), null, undefined, null, rows);
      expect(b.snapshot.version === 5 && b.snapshot.waiting[0].text).toBe(WAITING_GENERIC);
    }
  });

  test("an ask whose words read like a notice gets no bypass: it is checked like any other text", () => {
    const line = "An install did not start: tap to see the Ship card again";
    const w = C.waitingOf({ dm: DM, next: 1, cards: {}, messages: { "200000000000000002": rec({ kind: "ask", item: "P8", question: "Q2", expires: at + DAY, q: { q: line, options: ["Filed"], used: false } }) } }, at)!;
    expect(w.rows[0]).toEqual({ message: "200000000000000002", text: line, posted: at - 1, item: "P8" });
    expect("notice" in w.rows[0]).toBe(false);
    expect(waitingText(w.rows[0].text, policy)).toMatchObject({ text: "A question waits in Discord", held: true });
    // A question prefix that only looks like a kind, on a record that isn't a notice, is no notice either.
    const x = C.waitingOf({ dm: DM, next: 1, cards: {}, messages: { "200000000000000003": rec({ kind: "ask", item: "P8", question: "retry:abc", expires: at + DAY, q: { q: "Is the packet filed?", options: ["Filed"], used: false } }) } }, at)!;
    expect("notice" in x.rows[0]).toBe(false);
  });

  test("a question held only for a name goes with the name replaced by someone, never you; any other hold stays", () => {
    expect(waitingText("Ask Morgan about the fence?", policy)).toMatchObject({ text: "Ask someone about the fence?", held: false });
    // Round 2: the excerpt that will be shown is what is judged, so a stand-in opening the line keeps the row generic.
    expect(waitingText("Morgan, is the packet filed?", policy)).toMatchObject({ text: "A question waits in Discord", held: true });
    expect(waitingText("Ask Morgan whether Harry filed it?", policy)).toMatchObject({ text: "A question waits in Discord", held: true });
    expect(waitingText("Robin?", policy)).toMatchObject({ text: "A question waits in Discord", held: true });
    expect(waitingText("Mark called about the fence?", policy)).toMatchObject({ text: "A question waits in Discord", held: true });
    expect(waitingText("Call Morgan about the $120 invoice?", policy)).toMatchObject({ held: true });
  });
});
