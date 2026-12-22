// Cain 0.28.3: a retry card closes once his Ship tap on a newer Ship card for the same pull request has landed it. Its
// one use (his tap asks Cain for a new Ship card for that pull request, then his Ship tap on it) is done then. Read from
// the link's own records only, and nothing is told to anyone.
import { describe, expect, test } from "bun:test";
import { RETRY_LANDED, retryLanded } from "../rootfs/opt/cain/link/core";
import * as C from "../rootfs/opt/cain/feed/core.ts";
import { DAY, MIN, rig } from "./link-rig";

const OURS = "https://github.com/HyndeSyte/harness/pull/41";
const HEAD = "c".repeat(40);
let n = 0;
// A Ship card record as the link keeps one, put straight into its state.
function shipRecord(r: ReturnType<typeof rig>, o: Record<string, unknown>): string {
  const s = r.state();
  const id = String(300000000000000000n + BigInt(++n));
  s.messages[id] = { digest: "d", until: r.t.now + 5 * DAY, item: "P41", kind: "ship", question: "ship:41", posted: r.t.now,
    expires: null, buttons: false, outcome: "answered", label: "Ship", ship: { pr: OURS, head: HEAD }, ...o } as any;
  r.setState(s);
  return id;
}
const landed = (at: number) => ({ shipping: { state: "landed", at, text: "t", line: "Shipped", edited: true } });

describe("Cain 0.28.3: a retry card closes once his Ship tap on a newer Ship card landed it", () => {
  test("a landing after the retry card closes it at the sweep: buttons off, gone from Needs you, nothing relayed", async () => {
    const r = rig();
    const retry = (await r.link.retryCard("ship-41-harness-12345678", "claim")).message!;
    r.later(10 * MIN);
    shipRecord(r, landed(r.t.now));
    const relays = r.relayed.length;
    r.later(MIN);
    await r.link.sweep();
    const m = r.state().messages[retry];
    expect(m).toMatchObject({ outcome: "expired", why: RETRY_LANDED });
    expect(r.buttons(retry)).toEqual([]);
    expect(C.listedInNeedsYou(m, r.t.now)).toBe(false);
    expect(r.relayed.length).toBe(relays);
  });

  test("it stays for every other Ship record: posted only, still landing, not landed, landed before it, another pull request or repository", async () => {
    const r = rig();
    const before = r.t.now - MIN;
    const retry = (await r.link.retryCard("ship-41-harness-12345678", "claim")).message!;
    r.later(10 * MIN);
    const now = r.t.now;
    shipRecord(r, { buttons: true, outcome: undefined, label: undefined });                     // a card he hasn't tapped
    shipRecord(r, { shipping: { state: "landing", at: now, text: "t" } });
    shipRecord(r, { shipping: { state: "not landed", at: now, text: "t", why: "stopped" } });
    shipRecord(r, landed(before));                                                              // landed before the retry
    shipRecord(r, { ship: { pr: "https://github.com/HyndeSyte/harness/pull/42", head: HEAD }, ...landed(now) });
    shipRecord(r, { ship: { pr: "https://github.com/someone/else/pull/41", head: HEAD }, ...landed(now) });
    shipRecord(r, { kind: "ask", ...landed(now) });                                             // not a Ship card
    r.later(3 * DAY);
    await r.link.sweep();
    expect(r.state().messages[retry].outcome).toBeUndefined();
    expect(r.buttons(retry)).toEqual(["Try again"]);
  });

  test("what the rule reads: only a retry notice with its own posted time, never a drill notice", () => {
    const at = 1_800_000_000_000;
    const ship = { kind: "ship", ship: { pr: OURS, head: HEAD }, shipping: { state: "landed", at: at + 1, text: "t" } } as any;
    const retry = { kind: "notice", question: "retry:ship-41-harness-12345678", retry: { attempt: "ship-41-harness-12345678", what: "claim" },
      posted: at, buttons: true, until: at + 30 * DAY } as any;
    expect(retryLanded(retry, { s: ship })).toBe(true);
    expect(retryLanded({ ...retry, posted: undefined }, { s: ship })).toBe(false);
    expect(retryLanded({ ...retry, question: "retry:other" }, { s: ship })).toBe(false);
    expect(retryLanded({ ...retry, kind: "card" }, { s: ship })).toBe(false);
    expect(retryLanded({ ...retry, retry: { attempt: "drill-41-harness-12345678", what: "claim" }, question: "retry:drill-41-harness-12345678" },
      { s: { ...ship, ship: { pr: "https://github.com/HyndeSyte/harness/pull/99", head: HEAD } } })).toBe(false);
    const drill = { kind: "notice", question: "drill:verdict-fail", drill: { version: "0.19.1" }, posted: at, buttons: true } as any;
    expect(retryLanded(drill, { s: ship })).toBe(false);
    expect(retryLanded(retry, { s: { ...ship, shipping: { ...ship.shipping, at } } })).toBe(false);   // not after it
  });
});
