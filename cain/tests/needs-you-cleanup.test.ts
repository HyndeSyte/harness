// Cain 0.27.6: Needs you lists only what is current and readable. No notice closes for its age, and none closes because
// a Ship card exists: a drill or retry notice closes only when a newer live notice of the same kind for the same
// install supersedes it (a retry: the same keeper attempt; a drill: the same Cain version). Everything else keeps its own
// expiry, and a drill page, a key rotation and his Stop card stay until done. The link's own notices show a fixed line
// by their recorded kind; a question held only for a name goes with the name replaced by "someone".
import { afterAll, describe, expect, mock, test } from "bun:test";
import { chmodSync, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { noticeOver, noticeThing } from "../rootfs/opt/cain/link/core";
import * as C from "../rootfs/opt/cain/feed/core.ts";
import { buildSnapshot, buildSnapshotForSigning, linkNotices, linkNoticesKey, makePolicy, parseWaiting, waitingText } from "../rootfs/opt/cain/surface/export/lib.ts";
import * as SEAM from "../rootfs/opt/cain/surface/export/link-records.ts";
import { DAY, MIN, rig } from "./link-rig";

const FIX = join(import.meta.dir, "..", "..", "surface", "export", "fixtures");
const policy = makePolicy(readFileSync(join(FIX, "private-terms.txt"), "utf8"), JSON.parse(readFileSync(join(FIX, "exporter.json"), "utf8")));

// Fix round 2 of 0.27.6: the exporter's reader wants every folder above the records owned by root or this user and
// writable by no one else, so test copies go in this user's home, never the shared /tmp; and the signing path's fixed
// path is pointed at one only through the test-only seam (bun:test mock.module on link-records.ts), put back after.
const OWNERS: ReadonlySet<number> = new Set([0, process.getuid?.() ?? 0]);
const secureBase = (() => {
  for (const cand of [homedir(), join(import.meta.dir, "..", "..", "..")]) {
    let ok = true;
    for (let d = resolve(cand); ; d = dirname(d)) {
      const st = lstatSync(d);
      if (st.isSymbolicLink() || !OWNERS.has(st.uid) || st.mode & 0o022) { ok = false; break; }
      if (dirname(d) === d) break;
    }
    if (ok) return resolve(cand);
  }
  throw new Error("no folder here whose parents only this user or root can write");
})();
const made: string[] = [];
afterAll(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
const secureTemp = () => {
  const d = mkdtempSync(join(secureBase, ".link-records-test-"));
  chmodSync(d, 0o700);
  made.push(d);
  return d;
};
const SEAM_PATH = "../rootfs/opt/cain/surface/export/link-records.ts";
// Fix round 3 of 0.27.6: the signing path accepts the link's records only when root owns them and every folder above
// them, so the seam's copy is made root's: directly when this runs as root, otherwise through passwordless sudo (the CI
// runner has it; without it these tests fail, never skip). The copy keeps the file's mode, plus read for all, so this
// test's own user can read it; its folder is a fresh one in a system folder only root can write, root's and writable by no one else.
const asRoot = (args: string[]) => {
  const r = Bun.spawnSync(process.getuid?.() === 0 ? args : ["sudo", "-n", ...args]);
  if (r.exitCode !== 0) throw new Error(`as root: ${args.join(" ")}: ${r.stderr.toString().trim()}`);
  return r.stdout.toString().trim();
};
let rootBase: string | null = null;
let copies = 0;
afterAll(() => { if (rootBase) asRoot(["rm", "-rf", rootBase]); });
function rootCopy(file: string, owner = 0): string {
  if (!rootBase) {
    // The first system folder that root alone owns and can write, every folder above it too (a CI runner's /opt is 0777).
    const rootOnly = (dir: string): boolean => {
      const st = lstatSync(dir);
      return !st.isSymbolicLink() && st.uid === 0 && !(st.mode & 0o022) && (dirname(dir) === dir || rootOnly(dirname(dir)));
    };
    const base = ["/var/lib", "/usr/local", "/opt", "/srv"].find((d) => { try { return rootOnly(d); } catch { return false; } });
    if (!base) throw new Error("no system folder only root can write");
    rootBase = asRoot(["mktemp", "-d", `${base}/link-records-test-XXXXXX`]);
    asRoot(["chmod", "755", rootBase]);
  }
  const d = join(rootBase, String(++copies));
  asRoot(["mkdir", "-m", "755", d]);
  const out = join(d, "state.json");
  asRoot(["install", "-o", String(owner), "-g", "0", "-m", ((lstatSync(file).mode & 0o7777) | 0o044).toString(8), file, out]);
  return out;
}
const REAL = { LINK_RECORDS: SEAM.LINK_RECORDS };
function atRecords<T>(file: string, f: () => T): T {
  const copy = rootCopy(file);
  mock.module(SEAM_PATH, () => ({ LINK_RECORDS: copy }));
  try {
    return f();
  } finally {
    mock.module(SEAM_PATH, () => REAL);
  }
}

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

describe("fix round 2 of 0.27.6: the sweep over chains, ties and short-lived replacers", () => {
  const ATTEMPT = "ship-41-harness-12345678";
  // The messages in the opposite insertion order: the sweep must come out the same either way.
  const reversed = (r: R) => {
    const s = r.state();
    s.messages = Object.fromEntries(Object.entries(s.messages).reverse());
    r.setState(s);
  };
  // Three live retry notices for the same attempt (the link posts one per attempt and step, so the later two are its
  // record copied under later message ids), each a minute newer, or all posted at the same moment.
  const three = async (order: "as written" | "reversed", tie = false) => {
    const r = rig();
    const first = (await r.link.retryCard(ATTEMPT, "claim")).message!;
    const st = r.state();
    const base = st.messages[first];
    const ids = [first, String(BigInt(first) + 1000n), String(BigInt(first) + 2000n)];
    ids.forEach((id, i) => { st.messages[id] = { ...base, posted: base.posted + (tie ? 0 : i * MIN) }; });
    r.setState(st);
    if (order === "reversed") reversed(r);
    expect(Object.keys(r.state().messages)[0]).toBe(order === "reversed" ? ids[2] : ids[0]);
    r.later(DAY);
    await r.link.sweep();
    return { r, ids, s: r.state().messages };
  };

  test("a chain of three: only the newest stands, in either insertion order", async () => {
    for (const order of ["as written", "reversed"] as const) {
      const { r, ids, s } = await three(order);
      expect([order, s[ids[0]].outcome, s[ids[1]].outcome, s[ids[2]].outcome]).toEqual([order, "replaced", "replaced", undefined]);
      expect(s[ids[0]].why).toBe("replaced by a newer retry card");
      expect(s[ids[1]].why).toBe("replaced by a newer retry card");
      expect(C.waitingOf({ ...r.state(), dm: "100000000000000001" }, r.t.now)!.rows.map((x) => x.message)).toEqual([ids[2]]);
    }
  });

  test("equal posted times: the later message id stands, in either insertion order", async () => {
    for (const order of ["as written", "reversed"] as const) {
      const { ids, s } = await three(order, true);
      expect(s[ids[0]].posted).toBe(s[ids[2]].posted);
      expect([order, s[ids[0]].outcome, s[ids[1]].outcome, s[ids[2]].outcome]).toEqual([order, "replaced", "replaced", undefined]);
    }
  });

  test("a replacer whose until is shorter than its expiry is judged by its until: the older notice stays while it would outlast it", async () => {
    for (const order of ["as written", "reversed"] as const) {
      for (const [days, closes] of [[3, false], [40, true]] as const) {
        const r = rig();
        const first = (await r.link.retryCard(ATTEMPT, "claim")).message!;
        r.later(MIN);
        const second = (await r.link.retryCard(ATTEMPT, "cancel")).message!;
        const st = r.state();
        const older = st.messages[first];
        // The newer one expires a long way off, but the link forgets it (its until) sooner than the older one's.
        st.messages[second].expires = r.t.now + 60 * DAY;
        st.messages[second].until = r.t.now + days * DAY;
        r.setState(st);
        if (order === "reversed") reversed(r);
        // The older one is listed until the day before its own until, well past three days and short of forty.
        expect(older.expires).toBeNull();
        expect(older.until - DAY).toBeGreaterThan(r.t.now + 2 * DAY);
        expect(older.until - DAY).toBeLessThanOrEqual(r.t.now + 39 * DAY);
        await r.link.sweep();
        const s = r.state().messages;
        expect([order, days, s[first].outcome ?? null]).toEqual([order, days, closes ? "replaced" : null]);
        expect(s[second].outcome).toBeUndefined();
        expect(C.listedInNeedsYou(s[second], r.t.now)).toBe(true);
        if (!closes) expect(C.listedInNeedsYou(s[first], r.t.now)).toBe(true);
      }
    }
  });

  test("the sweep's buttons check is listedInNeedsYou's: buttons === true, nothing merely truthy", async () => {
    for (const buttons of [1, "true", {}] as const) {
      // A newer notice whose buttons are only truthy is not listed, so it replaces nothing.
      const r = rig();
      const first = (await r.link.retryCard(ATTEMPT, "claim")).message!;
      r.later(MIN);
      const second = (await r.link.retryCard(ATTEMPT, "cancel")).message!;
      const st = r.state();
      (st.messages[second] as any).buttons = buttons;
      r.setState(st);
      expect(C.listedInNeedsYou(r.state().messages[second], r.t.now)).toBe(false);
      await r.link.sweep();
      expect(r.state().messages[first].outcome).toBeUndefined();
      // And an older one whose buttons are only truthy is not the sweep's to close either: it isn't listed.
      const r2 = rig();
      const a = (await r2.link.retryCard(ATTEMPT, "claim")).message!;
      r2.later(MIN);
      await r2.link.retryCard(ATTEMPT, "cancel");
      const st2 = r2.state();
      (st2.messages[a] as any).buttons = buttons;
      r2.setState(st2);
      await r2.link.sweep();
      expect(r2.state().messages[a].outcome).toBeUndefined();
      expect(C.listedInNeedsYou(r2.state().messages[a], r2.t.now)).toBe(false);
    }
  });

  test("fix round 3: a record whose buttons are truthy but not true still closes when it expires", async () => {
    for (const buttons of [1, "true", {}] as const) {
      const r = rig();
      const id = (await r.link.retryCard(ATTEMPT, "claim")).message!;
      const st = r.state();
      (st.messages[id] as any).buttons = buttons;
      st.messages[id].expires = r.t.now + MIN;
      r.setState(st);
      r.later(2 * MIN);
      await r.link.sweep();
      expect(r.state().messages[id]).toMatchObject({ outcome: "expired", why: "expired" });
    }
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
      // As feed/main.ts hands them over: the row without its kind. The exporter's signing path reads the kind from the
      // link's own records (fix round 2 of 0.27.6: at their fixed path, here pointed by the test-only seam at a copy
      // written as the link writes it, owned by this test's user in a folder only it can write).
      const rows = parseWaiting(JSON.stringify({ live: 1, dm: DM, rows: [{ message: "200000000000000001", text: null, posted: at - 1, item: null }] }));
      const f = join(secureTemp(), "state.json");
      writeFileSync(f, JSON.stringify(state));
      chmodSync(f, 0o600);
      const b = atRecords(f, () => buildSnapshotForSigning(record, policy, new Date(at), null, undefined, null, rows));
      expect(b.linkRecords).toBe(`read: ${kind} https://discord.com/channels/@me/${DM}/200000000000000001`);
      // The exported builder takes none: the same row is generic there.
      const plain = buildSnapshot(record, policy, new Date(at), null, undefined, null, rows);
      expect(String(plain.snapshot.version === 5 && plain.snapshot.waiting[0].text)).toBe("A question waits in Discord");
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

describe("fix round 2 of 0.27.6: provenance is made and read only inside the signing path", () => {
  // Round 1's serious finding: buildSnapshot took the kinds from its caller. Now the exported builder takes none, and the
  // signing path's builder reads them itself at the fixed path (link-records.ts) with the fixed owner.
  test("main builds with buildSnapshotForSigning, which alone reads the fixed path; no IO field, flag or argument names it", () => {
    for (const root of [join(import.meta.dir, "..", "rootfs", "opt", "cain", "surface"), join(import.meta.dir, "..", "..", "surface")]) {
      const src = readFileSync(join(root, "export", "index.ts"), "utf8");
      const io = src.slice(src.indexOf("export interface IO {"), src.indexOf("}", src.indexOf("export interface IO {")));
      expect(io).not.toMatch(/link|owner|records/i);
      expect(src).not.toMatch(/linkNotices|LINK_RECORDS|LINK_OWNERS|\bbuildSnapshot\(/);
      expect(src.match(/buildSnapshotForSigning\(/g)!.length).toBe(1);
      expect(src).toContain("rev.revision, source, key ? parseRowSeen(seenText) : null, waiting);");
      const lib = readFileSync(join(root, "export", "lib.ts"), "utf8");
      expect(lib).toContain('import { LINK_RECORDS } from "./link-records";');
      // Fix round 3: the signing path's owner rule is lib.ts's own, uid 0, never exported.
      expect(lib.match(/LINK_RECORDS, ROOT_ONLY/g)!.length).toBe(1);
      expect(lib).toContain("const ROOT_ONLY: Owners = Object.freeze({ has: (uid: number) => uid === 0 });");
      expect(lib).not.toMatch(/LINK_OWNERS|export[^\n]*ROOT_ONLY/);
      const seam = readFileSync(join(root, "export", "link-records.ts"), "utf8");
      expect(seam).toContain('export const LINK_RECORDS = "/data/link/state.json";');
      expect(seam.match(/^export /gm)!.length).toBe(1);
    }
    expect(SEAM.LINK_RECORDS).toBe("/data/link/state.json");
  });

  test("the feed's upload key holds what the reader gives, so a repaired copy uploads again", () => {
    const DM = "100000000000000001";
    const w = { dm: DM, rows: [{ message: "200000000000000001", text: null, posted: 1, item: null, notice: "drill" as const }] };
    const refused = C.waitingKey(w, "refused: state.json: mode 0666 lets group or others write");
    const repaired = C.waitingKey(w, `read: drill https://discord.com/channels/@me/${DM}/200000000000000001`);
    expect(refused).not.toBe(repaired);
    expect(C.waitingKey(w, "refused: no copy")).not.toBe(refused);
    // Without it, the key is the one earlier versions made.
    expect(C.waitingKey(w)).not.toBe(refused);
    expect(C.waitingKey(null, "refused: no copy")).toBe("none");
    // The feed reads the records the way the exporter does, as root, at the link's path.
    const feed = readFileSync(join(import.meta.dir, "..", "rootfs", "opt", "cain", "feed", "main.ts"), "utf8");
    expect(feed).toContain("const key = C.liveKey(w, live ? sr.site ?? C.EMPTY_SITE : null, w ? linkNoticesKey(linkNotices(w.dm, e.link, new Set([e.rootUid]), now)) : undefined);");
    // A copy repaired after a refusal reads differently, so the key moves.
    const f = join(secureTemp(), "state.json");
    writeFileSync(f, JSON.stringify({ dm: DM, saveGen: 1, cards: {}, messages: { "200000000000000001": { kind: "notice", question: "drill:x", buttons: true, posted: 1, until: 9e15 } } }));
    chmodSync(f, 0o666);
    const owners = new Set([0, process.getuid?.() ?? 0]);
    const before = linkNoticesKey(linkNotices(DM, f, owners, Date.now()));
    chmodSync(f, 0o600);
    const after = linkNoticesKey(linkNotices(DM, f, owners, Date.now()));
    expect(before).toBe("refused: state.json: mode 0666 lets group or others write");
    expect(after).toBe(`read: drill https://discord.com/channels/@me/${DM}/200000000000000001`);
    expect(C.waitingKey(w, before)).not.toBe(C.waitingKey(w, after));
  });
});
