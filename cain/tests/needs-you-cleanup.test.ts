// Cain 0.27.6: Needs you lists only what is current and readable. No notice closes for its age, and none closes because
// a Ship card exists: a drill or retry notice closes only when a newer live notice of the same kind for the same
// install supersedes it (a retry: the same keeper attempt; a drill: the same Cain version). Everything else keeps its own
// expiry, and a drill page, a key rotation and his Stop card stay until done. The link's own notices show a fixed line
// by their recorded kind; a question held only for a name goes with the name replaced by "someone".
import { describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { noticeOver, noticeThing } from "../rootfs/opt/cain/link/core";
import * as C from "../rootfs/opt/cain/feed/core.ts";
import { buildSnapshot, linkNotices, makePolicy, parseWaiting, waitingText } from "../rootfs/opt/cain/surface/export/lib.ts";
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

  test("a superseded retry notice closes at the sweep; the newer one stands", async () => {
    const r = rig();
    const first = (await r.link.retryCard("ship-41-harness-12345678", "claim")).message!;
    r.later(MIN);
    const second = (await r.link.retryCard("ship-41-harness-12345678", "cancel")).message!;
    r.later(3 * DAY);
    await r.link.sweep();
    const s = r.state().messages;
    expect(s[first]).toMatchObject({ outcome: "replaced", why: "replaced by a newer retry card" });
    expect(r.buttons(first)).toEqual([]);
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

  test("what the sweep reads: the kind the link recorded and the install, and only a newer live notice for that install", () => {
    const NOW = 1_800_000_000_000;
    const id = (n: number) => String(200000000000000000n + BigInt(n));
    const rec = (o: Record<string, unknown>) => ({ digest: "d", until: NOW + 5 * DAY, item: "none", buttons: true, expires: null, posted: NOW - 30 * DAY, ...o }) as any;
    const drill = rec({ kind: "notice", question: "drill:verdict-fail", drill: { mode: "verdict-fail", version: "0.19.1" } });
    const retry = rec({ kind: "notice", question: "retry:ship-41-harness-12345678", retry: { attempt: "ship-41-harness-12345678", what: "claim" } });
    // What each notice is about: a drill the Cain version it arms, a retry its own keeper attempt.
    expect(noticeThing(drill)).toBe("drill\n0.19.1");
    expect(noticeThing(retry)).toBe("retry\nship-41-harness-12345678");
    for (const q of ["drill-page:refused", "rotation:hc-old-1", "notice", "connector", "space:5", "drill", "retry", "drillx:a"])
      expect(noticeThing(rec({ kind: "notice", question: q }))).toBeNull();
    // A drill or retry field on a record that isn't a notice of that kind is no notice either.
    expect(noticeThing(rec({ kind: "card", question: "", drill: { mode: "x" }, retry: { attempt: "a" } }))).toBeNull();
    // An install the record can't name never closes by this rule: no version, a malformed attempt, or a question
    // that disagrees with the attempt it carries.
    expect(noticeThing(rec({ kind: "notice", question: "drill:verdict-fail", drill: { mode: "verdict-fail" } }))).toBeNull();
    expect(noticeThing(rec({ kind: "notice", question: "retry:x", retry: { attempt: "x", what: "claim" } }))).toBeNull();
    expect(noticeThing(rec({ kind: "notice", question: "retry:ship-42-harness-12345678", retry: { attempt: "ship-41-harness-12345678", what: "claim" } }))).toBeNull();

    // Thirty days old, alone, with every other shape the link writes beside it, Ship cards for the same pull request
    // included (posted after the notice, live, closed or without buttons): nothing closes.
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
    for (const [key, m] of Object.entries(beside)) expect(noticeOver(key, m, beside, NOW)).toBeNull();

    // Superseded: a newer live notice of the same kind for the same install.
    const newerDrill = { ...beside, [id(20)]: rec({ ...drill, posted: NOW - DAY }) };
    expect(noticeOver(id(1), newerDrill[id(1)], newerDrill, NOW)).toEqual({ outcome: "replaced", why: "replaced by a newer drill card" });
    expect(noticeOver(id(20), newerDrill[id(20)], newerDrill, NOW)).toBeNull();
    const newerRetry = { ...beside, [id(21)]: rec({ ...retry, posted: NOW - DAY, retry: { attempt: "ship-41-harness-12345678", what: "cancel" } }) };
    expect(noticeOver(id(2), newerRetry[id(2)], newerRetry, NOW)).toEqual({ outcome: "replaced", why: "replaced by a newer retry card" });
    // Another install is another thing: a drill for another version, a retry for another attempt of the same pull
    // request or App, or the same attempt numbers for another pull request.
    for (const x of [
      rec({ ...drill, posted: NOW - DAY, drill: { mode: "verdict-fail", version: "0.19.2" } }),
      rec({ ...retry, posted: NOW - DAY, question: "retry:ship-41-harness-87654321", retry: { attempt: "ship-41-harness-87654321", what: "claim" } }),
      rec({ ...retry, posted: NOW - DAY, question: "retry:ship-41-cain-12345678", retry: { attempt: "ship-41-cain-12345678", what: "claim" } }),
      rec({ ...retry, posted: NOW - DAY, question: "retry:ship-410-harness-12345678", retry: { attempt: "ship-410-harness-12345678", what: "claim" } }),
    ]) {
      const all = { ...beside, [id(30)]: x };
      expect(noticeOver(id(1), drill, all, NOW)).toBeNull();
      expect(noticeOver(id(2), retry, all, NOW)).toBeNull();
    }
    // A newer one already answered or stripped supersedes nothing: the older tap still does something.
    for (const o of [{ outcome: "answered" }, { buttons: false }, { expires: NOW - 1 }]) {
      const all = { ...beside, [id(22)]: rec({ ...retry, posted: NOW - DAY, ...o }) };
      expect(noticeOver(id(2), retry, all, NOW)).toBeNull();
    }
    // Review of 0.27.6: a replacer gone from Discord, or closing in the same sweep, supersedes nothing.
    const gone = { ...beside, [id(23)]: rec({ ...retry, posted: NOW - DAY, gone: true }) };
    expect(noticeOver(id(2), retry, gone, NOW)).toBeNull();
    const closing = { ...beside, [id(24)]: rec({ ...retry, posted: NOW - DAY }) };
    expect(noticeOver(id(2), retry, closing, NOW, new Set([id(24)]))).toBeNull();
    expect(noticeOver(id(2), retry, closing, NOW, new Set())).toEqual({ outcome: "replaced", why: "replaced by a newer retry card" });
    // Fix round of 0.27.6: a replacement never leaves him with less. An older notice with an expiry of its own is retired
    // by a newer one with none, or one no sooner; a newer one that expires sooner retires nothing.
    const own = { ...newerRetry, [id(2)]: rec({ ...retry, expires: NOW + DAY }) };
    expect(noticeOver(id(2), own[id(2)], own, NOW)).toEqual({ outcome: "replaced", why: "replaced by a newer retry card" });
    for (const [x, out] of [[NOW + DAY, true], [NOW + 2 * DAY, true], [NOW + DAY - 1, false]] as const) {
      const all = { ...own, [id(21)]: { ...own[id(21)], expires: x } };
      expect(noticeOver(id(2), all[id(2)], all, NOW) !== null).toBe(out);
    }
    // An older one with no expiry is listed until the day before its until: one that expires before then never retires
    // it (rebuild: and one whose expiry falls after that point, so it is listed at least as long, does).
    const timed = { ...newerRetry, [id(21)]: { ...newerRetry[id(21)], expires: NOW + 2 * DAY } };
    expect(noticeOver(id(2), retry, timed, NOW)).toBeNull();
    const later = { ...newerRetry, [id(21)]: { ...newerRetry[id(21)], expires: NOW + 30 * DAY } };
    expect(noticeOver(id(2), retry, later, NOW)).toEqual({ outcome: "replaced", why: "replaced by a newer retry card" });
    // Fix round: the replacer must be listed in Needs you (feed/core.ts listedInNeedsYou): one with no kind, or one due to
    // be forgotten, replaces nothing, and the site doesn't list it either.
    for (const x of [(() => { const { kind: _k, ...rest } = newerRetry[id(21)]; return rest; })(), { ...newerRetry[id(21)], until: NOW + DAY }]) {
      const all = { ...newerRetry, [id(21)]: x };
      expect(C.listedInNeedsYou(x, NOW)).toBe(false);
      expect(noticeOver(id(2), retry, all, NOW)).toBeNull();
    }
    expect(C.listedInNeedsYou(newerRetry[id(21)], NOW)).toBe(true);
    const forgotten = C.waitingOf({ dm: "100000000000000001", cards: {}, messages: { [id(21)]: { ...newerRetry[id(21)], until: NOW + DAY } } }, NOW)!;
    expect(forgotten.rows).toEqual([]);
    // Rebuild: "as long" is the effective deadline, the earlier of the expiry and the day before the until. A newer
    // notice with no expiry but an earlier until (the link forgets it sooner) keeps the older one open, while both
    // are listed; one forgotten no sooner retires it.
    const until = (n: number) => ({ ...newerRetry, [id(2)]: rec({ ...retry, until: NOW + 10 * DAY }), [id(21)]: { ...newerRetry[id(21)], until: NOW + n * DAY } });
    for (const [n, out] of [[3, false], [9, false], [10, true], [12, true]] as const) {
      const all = until(n);
      expect(C.listedInNeedsYou(all[id(21)], NOW)).toBe(true);
      expect(noticeOver(id(2), all[id(2)], all, NOW) !== null).toBe(out);
    }
    // An older notice that expires on its own: the replacer's until counts against that expiry, too.
    const both = { ...newerRetry, [id(2)]: rec({ ...retry, expires: NOW + 4 * DAY, until: NOW + 10 * DAY }), [id(21)]: { ...newerRetry[id(21)], until: NOW + 4 * DAY } };
    expect(noticeOver(id(2), both[id(2)], both, NOW)).toBeNull();
    both[id(21)] = { ...both[id(21)], until: NOW + 5 * DAY };
    expect(noticeOver(id(2), both[id(2)], both, NOW)).toEqual({ outcome: "replaced", why: "replaced by a newer retry card" });
  });
});

describe("Cain 0.27.6: every row reads as what it asks", () => {
  const DM = "100000000000000001";
  const at = Date.now();
  const rec = (o: Record<string, unknown>) => ({ digest: "d", until: at + 30 * DAY, item: "none", buttons: true, expires: null, posted: at - 1, ...o });

  test("a notice the link recorded carries its kind, no text, and the exporter writes that kind's fixed line", () => {
    const record = join(FIX, "plain");
    for (const kind of ["rotation", "drill", "drill-page", "retry"] as const) {
      const state = { dm: DM, next: 1, cards: {}, messages: { "200000000000000001": rec({ kind: "notice", question: `${kind}:abc` }) } };
      const w = C.waitingOf(state, at)!;
      expect(w.rows).toEqual([{ message: "200000000000000001", text: null, posted: at - 1, item: null, notice: kind }]);
      // As feed/main.ts hands them over: the row without its kind. The exporter reads the kind from the link's own
      // records (fix round of 0.27.6), here a copy written as the link writes it, owned by this test's user.
      const rows = parseWaiting(JSON.stringify({ live: 1, dm: DM, rows: [{ message: "200000000000000001", text: null, posted: at - 1, item: null }] }));
      const f = join(mkdtempSync(join(tmpdir(), "link-records-")), "state.json");
      writeFileSync(f, JSON.stringify(state));
      chmodSync(f, 0o600);
      const b = buildSnapshot(record, policy, new Date(at), null, undefined, null, rows, linkNotices(DM, f, new Set([process.getuid?.() ?? 0])));
      expect(b.snapshot.version === 5 && b.snapshot.waiting[0].text).toBe(C.NOTICE_LINES.get(kind)!);
    }
  });

  test("an ask whose words match a fixed line gets no bypass: it is checked like any other text", () => {
    const line = C.NOTICE_LINES.get("retry")!;
    const w = C.waitingOf({ dm: DM, next: 1, cards: {}, messages: { "200000000000000002": rec({ kind: "ask", item: "P8", question: "Q2", expires: at + DAY, q: { q: line, options: ["Filed"], used: false } }) } }, at)!;
    expect(w.rows[0]).toEqual({ message: "200000000000000002", text: line, posted: at - 1, item: "P8" });
    expect(w.rows[0].notice).toBeUndefined();
    expect(waitingText(w.rows[0].text, policy)).toMatchObject({ text: "A question waits in Discord", held: true });
    // A question prefix that only looks like a kind, on a record that isn't a notice, is no notice either.
    const x = C.waitingOf({ dm: DM, next: 1, cards: {}, messages: { "200000000000000003": rec({ kind: "ask", item: "P8", question: "retry:abc", expires: at + DAY, q: { q: "Is the packet filed?", options: ["Filed"], used: false } }) } }, at)!;
    expect(x.rows[0].notice).toBeUndefined();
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

describe("rebuild of the Needs you cleanup: the signing entry point reads only the link's own records", () => {
  // Round 3's second serious finding: main() took a records path and owners from its IO, so a caller could feed it a
  // made-up notice record and give an ordinary row a fixed line in a signed snapshot. Now the path and the owner are
  // fixed in main itself; the reader's own checks are tested through linkNotices directly.
  test("main reads LINK_RECORDS as root only, and its IO carries no records path or owner", () => {
    for (const f of [join(import.meta.dir, "..", "rootfs", "opt", "cain", "surface", "export", "index.ts"),
                     join(import.meta.dir, "..", "..", "surface", "export", "index.ts")]) {
      const src = readFileSync(f, "utf8");
      const io = src.slice(src.indexOf("export interface IO {"), src.indexOf("}", src.indexOf("export interface IO {")));
      expect(io).not.toMatch(/link|owner|records/i);
      const calls = [...src.matchAll(/readLinkNotices\(([^)]*)\)/g)].map((m) => m[1]);
      expect(calls).toEqual(["waiting.dm, LINK_RECORDS, ROOT_ONLY"]);
      expect(src).toMatch(/^const ROOT_ONLY: ReadonlySet<number> = new Set\(\[0\]\);$/m);
      expect(src).toContain('linkNotices as readLinkNotices,');
    }
    expect(readFileSync(join(import.meta.dir, "..", "rootfs", "opt", "cain", "surface", "export", "lib.ts"), "utf8"))
      .toContain('export const LINK_RECORDS = "/data/link/state.json";');
  });
});
