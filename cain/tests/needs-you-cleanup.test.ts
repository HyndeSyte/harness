// Cain 0.27.6: Needs you lists only what is current and readable. A card with buttons and no expiry of its own goes
// after a set life (a drill or retry notice two days, a specialist's card a week); his Stop card and a key rotation stay
// until done. The link's own notices show a plain line instead of the generic one, and a question held only for a name
// is sent with the name replaced.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CARD_LIFE_MS, lifeOver, NOTICE_LIFE_MS } from "../rootfs/opt/cain/link/core";
import * as C from "../rootfs/opt/cain/feed/core.ts";
import { makePolicy, waitingText } from "../rootfs/opt/cain/surface/export/lib.ts";
import { DAY, rig } from "./link-rig";

const FIX = join(import.meta.dir, "..", "..", "surface", "export", "fixtures");
const policy = makePolicy(readFileSync(join(FIX, "private-terms.txt"), "utf8"), JSON.parse(readFileSync(join(FIX, "exporter.json"), "utf8")));

describe("Cain 0.27.6: a card with no expiry of its own has a life", () => {
  const NOW = Date.parse("2026-12-07T12:00:00Z");
  const base = { until: NOW + 30 * DAY, expires: null as number | null };
  test("a drill or retry notice two days, a specialist's card a week; Stop, a rotation and an expiring card never by age", () => {
    expect(lifeOver({ ...base, kind: "notice", retry: { attempt: "a" }, posted: NOW - NOTICE_LIFE_MS }, NOW)).toBe(true);
    expect(lifeOver({ ...base, kind: "notice", retry: { attempt: "a" }, posted: NOW - NOTICE_LIFE_MS + 1 }, NOW)).toBe(false);
    expect(lifeOver({ ...base, kind: "notice", drill: { mode: "x" }, posted: NOW - 3 * DAY }, NOW)).toBe(true);
    expect(lifeOver({ ...base, kind: "card", question: "", posted: NOW - CARD_LIFE_MS }, NOW)).toBe(true);
    expect(lifeOver({ ...base, kind: "card", question: "", posted: NOW - 6 * DAY }, NOW)).toBe(false);
    expect(lifeOver({ ...base, kind: "card", question: "stop", posted: NOW - 30 * DAY }, NOW)).toBe(false);
    expect(lifeOver({ ...base, kind: "notice", question: "rotation:abc", posted: NOW - 30 * DAY }, NOW)).toBe(false);
    expect(lifeOver({ ...base, kind: "card", question: "", expires: NOW + DAY, posted: NOW - 30 * DAY }, NOW)).toBe(false);
    expect(lifeOver({ ...base, kind: "ask", posted: NOW - 30 * DAY }, NOW)).toBe(false);
    // No posted time: read from when it is remembered until.
    expect(lifeOver({ until: NOW + 35 * DAY - 8 * DAY, kind: "card", expires: null }, NOW)).toBe(true);
  });

  test("the sweep takes the buttons off an old card with no expiry, and leaves a newer one", async () => {
    const r = rig();
    const rows = [{ type: 1, components: [{ type: 2, style: 1, label: "Use new", custom_id: "k:c:n1" }, { type: 2, style: 2, label: "Keep old", custom_id: "k:c:k1" }] }];
    const old = await r.link.show(await r.link.addCard({ text: "Use the new pickup time?", rows, kind: "card" }), { item: "none" });
    r.later(5 * DAY);
    const fresh = await r.link.show(await r.link.addCard({ text: "Use the new drop-off time?", rows, kind: "card" }), { item: "none" });
    r.later(2 * DAY + 1);
    await r.link.sweep();
    const s = r.state().messages;
    expect(s[old]).toMatchObject({ outcome: "expired", why: "expired" });
    expect(s[fresh].outcome).toBeUndefined();
    expect(s[fresh].buttons).toBe(true);
  });
});

describe("Cain 0.27.6: every row reads as what it asks", () => {
  test("each of the link's own notices has a plain line, and every line passes the privacy rules as it is", () => {
    for (const kind of ["rotation", "drill", "drill-page", "retry"]) {
      const line = C.NOTICE_LINES[kind];
      expect(line).toBeTruthy();
      expect(waitingText(line, policy)).toEqual({ text: line, held: false });
    }

    const w = C.waitingOf({ dm: "100000000000000001", next: 1, cards: {}, messages: {
      "200000000000000001": { digest: "d", until: Date.now() + DAY, kind: "notice", item: "none", question: "retry:abc", buttons: true, expires: null, posted: Date.now() - 1 },
    } }, Date.now())!;
    expect(w.rows[0].text).toBe(C.NOTICE_LINES.retry);
  });

  test("a question held only for a name goes with the name replaced; anything else the rules hold stays held", () => {
    expect(waitingText("Call Morgan about the fence?", policy)).toMatchObject({ text: "Call someone about the fence?", held: false });
    expect(waitingText("Call Morgan about the $120 invoice?", policy)).toMatchObject({ held: true });
    // A name that opened the line: the line still starts with a capital.
    expect(waitingText("Robin, is the packet filed?", policy)).toMatchObject({ text: "You, is the packet filed?", held: false });
  });
});
