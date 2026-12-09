// Cain 0.27.6: Needs you lists only what is current and readable. No notice closes for its age, and none closes because
// a Ship card exists: a drill or retry notice closes only when a newer live notice of the same kind for the same
// install supersedes it (a retry: the same keeper attempt; a drill: the same Cain version). Everything else keeps its own
// expiry, and a drill page, a key rotation and his Stop card stay until done. The link's own notices show a fixed line
// by their recorded kind; a question held only for a name goes with the name replaced by "someone".
import { afterAll, describe, expect, mock, test } from "bun:test";
import { chmodSync, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, posix, resolve } from "node:path";
import { noticeOver, noticeThing, RETIRED_DECISION, RETIRED_GRANT, retiredCard, readCompare, RETRY_INSTALLED, RETRY_LATER, RETRY_PARALLEL, versionAbove } from "../rootfs/opt/cain/link/core";
import * as C from "../rootfs/opt/cain/feed/core.ts";
import { buildSnapshot, buildSnapshotForSigning, gateBuiltForSigning, keyIdOfPrivate, makeKeyPair, makePolicy, parseWaiting, privateKey, signGated, waitingText } from "../rootfs/opt/cain/surface/export/lib.ts";
import * as SEAM from "../rootfs/opt/cain/surface/export/link-records.ts";
import { DAY, HOUR, MIN, rig } from "./link-rig";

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
  const out = join(d, "link-records.json");
  asRoot(["install", "-o", String(owner), "-g", "0", "-m", ((lstatSync(file).mode & 0o7777) | 0o044).toString(8), file, out]);
  return out;
}
const REAL = { LINK_RECORDS: SEAM.LINK_RECORDS };
// Fix round 1 of 0.28.2: the run root wrote the waiting file in, which its records copy names too.
const RUN = "0123456789abcdef0123456789abcdef";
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
      const rows = parseWaiting(JSON.stringify({ live: 1, dm: DM, run: RUN, rows: [{ message: "200000000000000001", text: null, posted: at - 1, item: null }] }));
      // Fix round 1 of 0.28.2: as root's feed writes it for the run: its projection of the link's records.
      const f = join(secureTemp(), "link-records.json");
      writeFileSync(f, C.recordsCopy(state as any, DM, at, RUN));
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
      expect(seam).toContain('export const LINK_RECORDS = "/data/surface-feed/run/link-records.json";');
      expect(seam.match(/^export /gm)!.length).toBe(1);
    }
    expect(SEAM.LINK_RECORDS).toBe("/data/surface-feed/run/link-records.json");
  });

  test("the feed's upload key holds what the reader will be given, so a kind that changes uploads again", () => {
    const DM = "100000000000000001";
    const w = { dm: DM, rows: [{ message: "200000000000000001", text: null, posted: 1, item: null, notice: "drill" as const }] };
    const refused = C.waitingKey(w, "refused: state.json: mode 0666 lets group or others write");
    const repaired = C.waitingKey(w, `read: drill https://discord.com/channels/@me/${DM}/200000000000000001`);
    expect(refused).not.toBe(repaired);
    expect(C.waitingKey(w)).not.toBe(refused);
    expect(C.waitingKey(null, "refused: no copy")).toBe("none");
    // Fix round 1 of 0.28.2: what the reader is given is root's own projection (C.recordsProjection), so the key holds it.
    const feed = readFileSync(join(import.meta.dir, "..", "rootfs", "opt", "cain", "feed", "main.ts"), "utf8");
    expect(feed).toContain("const key = C.liveKey(w, live ? sr.site ?? C.EMPTY_SITE : null, w ? JSON.stringify(C.recordsProjection(r.state, now)) : undefined);");
    const at = Date.now();
    const st = (kind: string, question: string) => ({ dm: DM, cards: {}, messages: { "200000000000000001": { digest: "d", kind, question, buttons: true, posted: 1, until: at + 30 * DAY } } });
    const a = JSON.stringify(C.recordsProjection(st("notice", "drill:x") as any, at)), b = JSON.stringify(C.recordsProjection(st("notice", "retry:x") as any, at));
    expect(a).not.toBe(b);
    expect(C.waitingKey(w, a)).not.toBe(C.waitingKey(w, b));
  });
});

describe("Cain 0.28.2: every Needs you row reads as a current question", () => {
  const DM = "100000000000000001";
  const at = Date.now();
  const rec = (o: Record<string, unknown>) => ({ digest: "d", until: at + 30 * DAY, item: "none", buttons: true, expires: null, posted: at - 1, ...o });
  const link = (id: string) => `https://discord.com/channels/@me/${DM}/${id}`;

  test("the signing path reads root's copy in the feed's run folder, the one place the uploader's user can open", async () => {
    // Dec 8: the uploader runs as its own user, and the link's folder is root's 0700, so its file there was refused
    // (EACCES) and every notice row stayed generic. The tests ran as root and never saw it.
    const { defaults } = await import("../rootfs/opt/cain/feed/main.ts");
    expect(REAL.LINK_RECORDS).toBe(posix.join(defaults().feed, "run", C.RECORDS_COPY));
    expect(REAL.LINK_RECORDS.startsWith(posix.dirname(defaults().link) + "/")).toBe(false);
    // The feed pins it 0640, group surface, beside the waiting file, and takes it away with it.
    const main = readFileSync(join(import.meta.dir, "..", "rootfs", "opt", "cain", "feed", "main.ts"), "utf8");
    expect(main).toContain("writeAtomic(join(run, C.RECORDS_COPY), records, 0o640, SG)");
    expect(main).toContain('rmSync(join(run, C.RECORDS_COPY), { force: true })');
    expect(main).toContain("pinWaiting(live.file, live.records)");
  });

  test("fix round 1: root's copy is a closed projection: per open record its id, a kind from the fixed list and open, never a word", () => {
    // Sentinel words in every free-form place a record has: a notice's question suffix, every button label, the ask's
    // question, the card's text and filing, items, reasons and the Ship card's addresses.
    const S = (n: number) => `ZQSENTINEL${n}`;
    const state = { dm: DM, next: 1, saveGen: 7, cards: { "3": { text: `Add Swim at 4:30 with ${S(1)}?` } }, messages: {
      "200000000000000001": rec({ kind: "ask", item: "P8", question: `Q2${S(2)}`, q: { q: `Is the ${S(3)} filed?`, options: [S(4)], used: false }, labels: [S(5)], values: [S(6)] }),
      "200000000000000002": rec({ kind: "card", card: 3, question: `Q1${S(7)}`, labels: [`Approve ${S(8)}`, S(9)], role: "approval", item: S(10) }),
      "200000000000000003": rec({ kind: "card", question: "stop", labels: [S(11)] }),
      "200000000000000004": rec({ kind: "notice", question: `retry:${S(12)}`, retry: { attempt: S(13), what: "claim" }, labels: [S(14)] }),
      "200000000000000005": rec({ kind: "ship", question: `ship:${S(15)}`, ship: { pr: `https://github.com/x/${S(16)}`, head: "c".repeat(40) }, own: S(17), labels: [S(18)] }),
      "200000000000000006": rec({ kind: "ask", outcome: "answered", buttons: false, q: { q: S(19) } }),
      "200000000000000007": rec({ kind: "ask", expires: at - 1, q: { q: S(20) } }),
      "200000000000000008": rec({ kind: "notice", question: `${S(21)}:x`, labels: [S(22)] }),
      "200000000000000009": rec({ kind: "card", question: "Q4", labels: [S(23)], why: S(24) }),
    } };
    const text = C.recordsCopy(state as any, DM, at, RUN);
    expect(JSON.parse(text)).toEqual({ format: 1, run: RUN, dm: DM, messages: {
      "200000000000000001": { kind: "ask", open: true },
      "200000000000000002": { kind: "calendar", open: true },
      "200000000000000004": { kind: "retry", open: true },
      "200000000000000005": { kind: "ship", open: true },
    } });
    // None of the sentinels, nor anything else of his, is in the serialized file.
    expect(text).not.toContain("ZQSENTINEL");
    for (const w of ["Swim", "Approve", "P8", "github", "question", "labels", "buttons", "expires", "until"]) expect(text).not.toContain(w);
    // The Stop card, a card the specialist didn't post (no card number) and a notice of no known kind give no record.
    expect(C.recordsKind({ kind: "card", question: "stop", card: 3 })).toBeNull();
    expect(C.recordsKind({ kind: "card", question: "Q4" })).toBeNull();
    expect(C.recordsKind({ kind: "notice", question: "connector" })).toBeNull();
    // What the reader uses the records for: whether a row is listed, its kind's line. Both are answered here, in root.
    const lib = readFileSync(join(import.meta.dir, "..", "rootfs", "opt", "cain", "surface", "export", "lib.ts"), "utf8");
    const reader = lib.slice(lib.indexOf("export function linkNotices("), lib.indexOf("export function linkNoticesKey("));
    expect(reader).not.toMatch(/listedInNeedsYou|question|buttons|labels/);
  });

  test("a held row shows its card kind's plain line; a row whose words pass keeps them; Stop is no row", () => {
    const record = join(FIX, "plain");
    const state = { dm: DM, next: 1, saveGen: 1, cards: {}, messages: {
      "200000000000000011": rec({ kind: "card", card: 3, question: "Q1" }),
      "200000000000000012": rec({ kind: "ask", question: "Q2" }),
      "200000000000000013": rec({ kind: "ship", question: "ship:41" }),
      "200000000000000014": rec({ kind: "ask", question: "Q3" }),
      "200000000000000015": rec({ kind: "notice", question: "retry:ship-41-harness-12345678" }),
      "200000000000000016": rec({ kind: "card", question: "stop" }),
      "200000000000000018": rec({ kind: "card", question: "Q5" }),
    } };
    const f = join(secureTemp(), "link-records.json");
    writeFileSync(f, C.recordsCopy(state as any, DM, at, RUN));
    chmodSync(f, 0o640);
    // As feed/main.ts hands them over: held texts as null; a passing one with its words.
    const rows = parseWaiting(JSON.stringify({ live: 1, dm: DM, run: RUN, rows: [
      { message: "200000000000000011", text: null, posted: at - 1, item: null },
      { message: "200000000000000012", text: null, posted: at - 2, item: null },
      { message: "200000000000000013", text: null, posted: at - 3, item: null },
      { message: "200000000000000014", text: "Is the packet filed?", posted: at - 4, item: null },
      { message: "200000000000000015", text: null, posted: at - 5, item: null },
      { message: "200000000000000016", text: null, posted: at - 6, item: null },
      { message: "200000000000000017", text: null, posted: at - 7, item: null },
      { message: "200000000000000018", text: null, posted: at - 8, item: null },
    ] }));
    const b = atRecords(f, () => buildSnapshotForSigning(record, policy, new Date(at), null, undefined, null, rows));
    expect(b.snapshot.version).toBe(5);
    // Fix round 2: the run id binds the copy to its waiting file only; it never reaches the signed snapshot.
    expect(JSON.stringify(b.snapshot)).not.toContain(RUN);
    const texts = Object.fromEntries((b.snapshot as any).waiting.map((w: { link: string; text: string }) => [w.link, w.text]));
    expect(texts[link("200000000000000011")]).toBe("A calendar card waits for your tap");
    expect(texts[link("200000000000000012")]).toBe("Cain asks you something: answer in Discord");
    expect(texts[link("200000000000000013")]).toBe("A change is ready: its Ship card waits for your tap");
    expect(texts[link("200000000000000014")]).toBe("Is the packet filed?");
    expect(texts[link("200000000000000015")]).toBe(C.NOTICE_LINES.get("retry")!);
    // The Stop card's record gives no line, and a row the records don't list stays generic.
    expect(texts[link("200000000000000016")]).toBe("A question waits in Discord");
    expect(texts[link("200000000000000017")]).toBe("A question waits in Discord");
    // Fix round 1, point 6: a card the records don't mark as the calendar specialist's keeps the generic line.
    expect(texts[link("200000000000000018")]).toBe("A question waits in Discord");
    // Point 5: held is the true count of rows the filter held; the generic ones are counted apart.
    expect([b.waitingHeld, b.waitingGeneric]).toEqual([6, 3]);
    expect(b.waitingHeldRows!.map((h) => h.message).sort()).toEqual(["200000000000000011", "200000000000000012", "200000000000000013", "200000000000000016", "200000000000000017", "200000000000000018"]);
    // The exported builder takes no records: the same rows are generic there.
    const plain = buildSnapshot(record, policy, new Date(at), null, undefined, null, rows);
    expect((plain.snapshot as any).waiting.filter((w: { text: string }) => w.text === "A question waits in Discord").length).toBe(7);
  });

  test("fix round 1, point 7: at signing a passing ask keeps its words, a held ask with an offer signs without it, and a forged held line is refused", () => {
    const record = join(FIX, "plain");
    const kp = makeKeyPair(), pk = privateKey(kp.privatePem), kid = keyIdOfPrivate(pk);
    const state = { dm: DM, next: 1, cards: {}, messages: {
      "200000000000000021": rec({ kind: "ask", question: "Q1" }),
      "200000000000000022": rec({ kind: "ask", question: "Q2" }),
    } };
    const f = join(secureTemp(), "link-records.json");
    writeFileSync(f, C.recordsCopy(state as any, DM, at, RUN));
    chmodSync(f, 0o640);
    const choices = [{ label: "Filed", strong: true }, { label: "Not filed", strong: false }];
    const site = { v: 1, seq: 3, answers: [], devices: [], pending: null, offers: {
      "200000000000000021": { rev: "0123456789abcdef", choices }, "200000000000000022": { rev: "0123456789abcdef", choices } } };
    const rows = parseWaiting(JSON.stringify({ live: 1, dm: DM, run: RUN, site, rows: [
      { message: "200000000000000021", text: null, posted: at - 1, item: null },
      { message: "200000000000000022", text: "Is the packet filed?", posted: at - 2, item: null },
      { message: "200000000000000023", text: null, posted: at - 3, item: null },
    ] }));
    const built = () => atRecords(f, () => buildSnapshotForSigning(record, policy, new Date(at), null, undefined, null, rows));
    const b = built();
    const s = b.snapshot as any;
    expect(s.version).toBe(6);
    const byLink = (x: any) => Object.fromEntries(x.waiting.map((w: any) => [w.link, w]));
    // The held ask: its kind's line, and no offer (no answer buttons on a row whose own words didn't pass).
    expect(byLink(s)[link("200000000000000021")]).toMatchObject({ text: "Cain asks you something: answer in Discord", offer: null });
    expect(b.site!.offersHeld.map((h) => h.message)).toContain("200000000000000021");
    // The passing ask: its own words, with its offer.
    expect(byLink(s)[link("200000000000000022")]).toMatchObject({ text: "Is the packet filed?", offer: { card: "200000000000000022" } });
    expect(byLink(s)[link("200000000000000023")].text).toBe("A question waits in Discord");
    // It signs as built.
    const signed = signGated(gateBuiltForSigning(s, kid, policy), pk, policy) as any;
    expect(byLink(signed)[link("200000000000000021")].text).toBe("Cain asks you something: answer in Discord");
    // A forged held line on the row with no record of it is refused at signing; so is the line with an offer put back.
    const forged = built().snapshot as any;
    forged.waiting.find((w: any) => w.link === link("200000000000000023")).text = "Cain asks you something: answer in Discord";
    expect(() => gateBuiltForSigning(forged, kid, policy)).toThrow(/a reserved notice line without the link's record/);
    const offered = built().snapshot as any;
    offered.waiting.find((w: any) => w.link === link("200000000000000021")).offer = { card: "200000000000000021", rev: "0123456789abcdef", choices };
    expect(() => gateBuiltForSigning(offered, kid, policy)).toThrow(/an offer on a held row/);
    // Another kind's line on the recorded row passes nothing either.
    const swapped = built().snapshot as any;
    swapped.waiting.find((w: any) => w.link === link("200000000000000021")).text = "A calendar card waits for your tap";
    expect(() => gateBuiltForSigning(swapped, kid, policy)).toThrow(/a reserved notice line without the link's record/);
  });

  test("a row whose own words read as a card line gets no bypass", () => {
    for (const line of ["A calendar card waits for your tap", "Cain asks you something: answer in Discord", "A change is ready: its Ship card waits for your tap"])
      expect(waitingText(line, policy)).toMatchObject({ text: "A question waits in Discord", held: true });
  });

  test("a retired ship-or-hold or grant card still up leaves Needs you at the next sweep, saying it's retired; nothing else does", async () => {
    const r = rig();
    const s = r.state();
    const id = (n: number) => String(400000000000000000n + BigInt(n));
    const base = { digest: "d", until: r.t.now + 30 * DAY, buttons: true } as const;
    // The two retired shapes, exactly as their posters wrote them (link/core.ts decisionCard and reviewGrant, before 0.19.1).
    s.messages[id(1)] = { ...base, item: "P100", kind: "ask", question: "", posted: r.t.now - 15 * DAY, expires: null,
      labels: ["Hold it", "Ship it with that risk"], q: { q: "a change", options: ["Hold it", "Ship it with that risk"], used: false },
      decision: { id: "pr-49#3", key: "pr-49", pr: "https://github.com/HyndeSyte/harness/pull/49" } } as any;
    s.messages[id(2)] = { ...base, item: "P101", kind: "ask", question: "grant:pr-46", posted: r.t.now - 11 * DAY, expires: r.t.now + DAY,
      labels: ["Grant 1 more round", "No"], q: { q: "Grant pr-46 1 more review round?", options: ["Grant 1 more round", "No"], used: false },
      grant: { key: "pr-46", rounds: 1, pr: null, reason: "x", used: 3, cap: 3, head: null, decision: null } } as any;
    // Current cards that stay: an ask, a Ship card and a calendar card, and records whose decision or grant field is
    // truthy but not a retired card's shape (a Ship card, a calendar card, an ask filed under its own question).
    s.messages[id(3)] = { ...base, item: "P8", kind: "ask", question: "Q2", posted: r.t.now - 1, expires: r.t.now + DAY,
      labels: ["Filed"], q: { q: "Is the packet filed?", options: ["Filed"], used: false } } as any;
    s.messages[id(4)] = { ...base, item: "P9", kind: "ship", question: "ship:41", posted: r.t.now - 2, expires: r.t.now + DAY,
      labels: ["Ship", "Not now"], ship: { pr: "https://github.com/HyndeSyte/harness/pull/41", head: "c".repeat(40) } } as any;
    s.messages[id(5)] = { ...base, item: "none", kind: "card", card: 7, question: "Q1", posted: r.t.now - 3, expires: null,
      labels: ["Approve", "Decline"], role: "approval", roled: true } as any;
    s.messages[id(6)] = { ...base, item: "P9", kind: "ship", question: "ship:42", posted: r.t.now - 4, expires: r.t.now + DAY,
      labels: ["Ship", "Not now"], ship: { pr: "https://github.com/HyndeSyte/harness/pull/42", head: "d".repeat(40) }, decision: { id: "pr-42#1", key: "pr-42" } } as any;
    s.messages[id(7)] = { ...base, item: "none", kind: "card", card: 8, question: "Q1", posted: r.t.now - 5, expires: null,
      labels: ["Approve"], role: "approval", roled: true, grant: { key: "x", rounds: 1 } } as any;
    s.messages[id(8)] = { ...base, item: "P10", kind: "ask", question: "Q3", posted: r.t.now - 6, expires: r.t.now + DAY,
      labels: ["Yes"], q: { q: "Is it filed?", options: ["Yes"], used: false }, grant: { key: "pr-50", rounds: 1 } } as any;
    r.setState(s);
    await r.link.sweep();
    const m = r.state().messages;
    expect(m[id(1)]).toMatchObject({ outcome: "expired", why: "This choice is retired: a change with something serious left after its last review is held, and nothing was recorded." });
    expect(m[id(2)]).toMatchObject({ outcome: "expired", why: "Extra review rounds are retired, so nothing was granted." });
    for (const k of [3, 4, 5, 6, 7, 8]) expect([k, m[id(k)].outcome]).toEqual([k, undefined]);
    expect(Object.entries(r.state().messages).filter(([, x]) => C.listedInNeedsYou(x, r.t.now)).map(([k]) => k).sort()).toEqual([3, 4, 5, 6, 7, 8].map(id));
    // The predicate itself, and its place: after the pulls and item-closed checks, so those keep their own reasons.
    expect([retiredCard(s.messages[id(1)]), retiredCard(s.messages[id(2)])]).toEqual(["decision", "grant"]);
    for (const k of [3, 4, 5, 6, 7, 8]) expect(retiredCard(s.messages[id(k)])).toBeNull();
    const core = readFileSync(join(import.meta.dir, "..", "rootfs", "opt", "cain", "link", "core.ts"), "utf8");
    const sweep = core.slice(core.indexOf('else if (pulls.has(id)) why = pulls.get(id)!;'));
    expect(sweep.indexOf('else if (item && closed.has(item.toUpperCase())) why = "item closed";')).toBeLessThan(sweep.indexOf("else if (retiredCard(m))"));
    expect(core).not.toContain("else if (m.decision || m.grant) why");
  });

});

// Cain 0.28.2: an install-retry card closes when the change it offers is really installed, by Keeper's own records of installs
// (GET /attempt/<id>). Fix round 2: its own attempt passed, or a passed install of the same App (Keeper's app field) whose target
// version is the same or higher. Never by when anything was posted, never by its age; nothing Keeper can't say closes it; no line
// to Cain for either close. The reads are bounded and run in parallel, apart from the sweep.
describe("Cain 0.28.2: a retry card closes once its change is installed", () => {
  const ATTEMPT = "ship-41-harness-12345678";
  const A_HEAD = "12345678" + "0".repeat(32);
  const APP = "0fcc2575_harness";
  type Rec = { status: string; app: string; to: string; head?: string } | null | "hang" | "throw";
  type Cmp = string | null | "hang" | "throw";
  // Keeper's records by attempt id, GitHub's compare answers by "base...head"; every read is counted, with the most in flight.
  const keeperRig = (opts: { delay?: number; noCompare?: boolean } = {}) => {
    const keeper: Record<string, Rec> = {};
    const github: Record<string, Cmp> = {};
    const asked: string[] = [];
    const compared: string[] = [];
    const flight = { now: 0, most: 0 };
    const track = async <T>(f: () => T | Promise<T>): Promise<T> => {
      flight.now++; flight.most = Math.max(flight.most, flight.now);
      try { if (opts.delay) await new Promise((ok) => setTimeout(ok, opts.delay)); return await f(); } finally { flight.now--; }
    };
    const answer = <T>(k: T | "hang" | "throw" | undefined): Promise<any> => {
      if (k === "hang") return new Promise(() => {});
      if (k === "throw") return Promise.reject(new Error("down"));
      return Promise.resolve(k ?? null);
    };
    const r = rig({ extra: {
      attemptRecord: (a: string) => { asked.push(a); return track(() => answer(keeper[a])); },
      ...(opts.noCompare ? {} : { compare: (base: string, head: string) => { compared.push(`${base}...${head}`); return track(() => answer(github[`${base}...${head}`])); } }),
    } });
    return { r, keeper, github, asked, compared, flight };
  };
  const rec = (status: string, to: string, app = APP) => ({ status, app, to });
  const shipRec = (r: ReturnType<typeof rig>, n: number, pr: number, head: string, repo = "HyndeSyte/harness") => {
    const s = r.state();
    s.messages[String(300000000000000000n + BigInt(n))] = { digest: "d", until: r.t.now + 30 * DAY, item: "P50", kind: "ship",
      question: "ship:50", posted: r.t.now, expires: null, buttons: false, outcome: "answered", why: "answered",
      ship: { pr: `https://github.com/${repo}/pull/${pr}`, head } } as any;
    r.setState(s);
  };
  // A's own Ship record (so its full head is known) and a later Ship install B of PR 50 at `to`, whose head contains A's (`said`).
  const withLater = (k: ReturnType<typeof keeperRig>, to: string, said: Cmp, own: Rec = rec("aborted", "0.20.1"), bHead = "d".repeat(40)) => {
    shipRec(k.r, 900, 41, A_HEAD);
    shipRec(k.r, 1, 50, bHead);
    k.keeper[ATTEMPT] = own;
    k.keeper[`ship-50-harness-${bHead.slice(0, 8)}`] = rec("passed", to);
    k.github[`${A_HEAD}...${bHead}`] = said;
  };
  // One sweep starts the check against Keeper; once it is done, the next sweep takes the button off with the closed line.
  const settle = async (r: ReturnType<typeof rig>) => { await r.link.sweep(); await r.link.retrySettled(); await r.link.sweep(); };
  const INSTALLED = "Installed since, so there is nothing to try again.";
  const NEWER = "A newer version of this App, which includes this change, was installed since, so there is nothing to try again.";

  test("the Nov 27 record: an old retry card whose own attempt passed closes with its own line on the card, and nothing to Cain", async () => {
    const { r, keeper } = keeperRig();
    const id = (await r.link.retryCard(ATTEMPT, "claim")).message!;
    const s = r.state();
    s.messages[id].expires = null;
    delete s.messages[id].posted;
    r.setState(s);
    keeper[ATTEMPT] = rec("passed", "0.20.1");
    r.later(11 * DAY);
    const before = r.relayed.length;
    await settle(r);
    expect(r.state().messages[id]).toMatchObject({ outcome: "expired", why: INSTALLED });
    expect(r.buttons(id)).toEqual([]);
    expect(r.msg(id).content).toContain(INSTALLED);
    expect(r.msg(id).content).not.toContain("Replaced");
    expect(C.listedInNeedsYou(r.state().messages[id], r.t.now)).toBe(false);
    r.later(DAY);
    await settle(r);
    expect(r.relayed.slice(before)).toEqual([]);
  });

  test("fix round 3: a strictly higher version whose head contains A's head closes, by GitHub's compare of the full heads", async () => {
    for (const [newer, said] of [["0.20.2", "ahead"], ["0.21.0", "ahead"], ["1.0.0", "identical"]] as const) {
      const k = keeperRig();
      const id = (await k.r.link.retryCard(ATTEMPT, "claim")).message!;
      withLater(k, newer, said);
      const before = k.r.relayed.length;
      k.r.later(HOUR);
      await settle(k.r);
      expect([newer, k.r.state().messages[id].outcome, k.r.state().messages[id].why]).toEqual([newer, "expired", NEWER]);
      expect(k.r.msg(id).content).toContain(NEWER);
      expect(k.compared).toEqual([`${A_HEAD}...${"d".repeat(40)}`]);
      expect(k.r.relayed.slice(before)).toEqual([]);
    }
  });

  test("fix round 3: two pull requests targeting the same version, one passed: the other's card stays open", async () => {
    const k = keeperRig();
    const id = (await k.r.link.retryCard(ATTEMPT, "claim")).message!;
    withLater(k, "0.20.1", "ahead");                   // even with GitHub saying it contains it: equal is never enough
    for (let i = 0; i < 3; i++) { k.r.later(HOUR); await settle(k.r); }
    expect(k.r.state().messages[id].outcome).toBeUndefined();
    expect(k.r.buttons(id)).toEqual(["Try again"]);
    expect(k.compared).toEqual([]);
  });

  test("fix round 3: a higher version whose head does not contain A's head stays open (diverged, behind, anything else)", async () => {
    for (const said of ["diverged", "behind", "", "Ahead"]) {
      const k = keeperRig();
      const id = (await k.r.link.retryCard(ATTEMPT, "claim")).message!;
      withLater(k, "0.21.0", said);
      k.r.later(HOUR);
      await settle(k.r);
      expect([said, k.r.state().messages[id].outcome]).toEqual([said, undefined]);
      expect(k.compared.length).toBe(1);
    }
  });

  test("fix round 3: a GitHub compare that fails, throws, hangs, is rate limited or can't be made keeps it open", async () => {
    for (const said of [null, "throw", "hang"] as Cmp[]) {
      const k = keeperRig();
      const id = (await k.r.link.retryCard(ATTEMPT, "claim")).message!;
      withLater(k, "0.21.0", said);
      k.r.later(HOUR);
      const t0 = Date.now();
      await settle(k.r);
      expect(Date.now() - t0).toBeLessThan(6_000);       // a hung compare is bounded like a Keeper read
      expect([said, k.r.state().messages[id].outcome]).toEqual([said, undefined]);
    }
    // GitHub's answers as main reads them: only a 200 about that very base gives a status; a 403 or 429 (rate limited) gives none.
    const ok = { status: "ahead", base_commit: { sha: A_HEAD } };
    expect(readCompare(200, ok, A_HEAD)).toBe("ahead");
    expect(readCompare(403, ok, A_HEAD)).toBeNull();
    expect(readCompare(429, ok, A_HEAD)).toBeNull();
    expect(readCompare(404, ok, A_HEAD)).toBeNull();
    expect(readCompare(200, { ...ok, base_commit: { sha: "e".repeat(40) } }, A_HEAD)).toBeNull();
    expect(readCompare(200, { base_commit: { sha: A_HEAD } }, A_HEAD)).toBeNull();
    expect(readCompare(200, null, A_HEAD)).toBeNull();
    // No GitHub access at all: never closes for a later version.
    const k = keeperRig({ noCompare: true });
    const id = (await k.r.link.retryCard(ATTEMPT, "claim")).message!;
    withLater(k, "0.21.0", "ahead");
    k.r.later(HOUR);
    await settle(k.r);
    expect(k.r.state().messages[id].outcome).toBeUndefined();
  }, 30_000);

  test("fix round 3: A's full head that can't be recovered keeps it open: no Ship record, two behind one prefix, another repository, Keeper naming another", async () => {
    for (const how of ["none", "two", "repo", "keeper"] as const) {
      const k = keeperRig();
      const id = (await k.r.link.retryCard(ATTEMPT, "claim")).message!;
      shipRec(k.r, 1, 50, "d".repeat(40));
      k.keeper[ATTEMPT] = rec("aborted", "0.20.1");
      k.keeper["ship-50-harness-dddddddd"] = rec("passed", "0.21.0");
      for (const h of [A_HEAD, "12345678" + "f".repeat(32)]) k.github[`${h}...${"d".repeat(40)}`] = "ahead";
      if (how === "two") { shipRec(k.r, 900, 41, A_HEAD); shipRec(k.r, 901, 41, "12345678" + "f".repeat(32)); }
      if (how === "repo") shipRec(k.r, 900, 41, A_HEAD, "someone/else");
      if (how === "keeper") { shipRec(k.r, 900, 41, A_HEAD); k.keeper[ATTEMPT] = { ...rec("aborted", "0.20.1"), head: "12345678" + "f".repeat(32) }; }
      k.r.later(HOUR);
      await settle(k.r);
      expect([how, k.r.state().messages[id].outcome]).toEqual([how, undefined]);
      expect(k.compared).toEqual([]);
    }
    // B's head unrecoverable the same way (two Ship records of PR 50 behind one prefix): open.
    const k = keeperRig();
    const id = (await k.r.link.retryCard(ATTEMPT, "claim")).message!;
    withLater(k, "0.21.0", "ahead");
    shipRec(k.r, 2, 50, "dddddddd" + "e".repeat(32));
    k.r.later(HOUR);
    await settle(k.r);
    expect(k.r.state().messages[id].outcome).toBeUndefined();
    expect(k.compared).toEqual([]);
  });

  test("fix round 3: Keeper status \"unknown\" (or any status but passed) with a valid App and version keeps it open", async () => {
    for (const status of ["unknown", "", "Passed", "pending", "claimed", "watching", "rolled back"]) {
      const own = keeperRig();
      const a = (await own.r.link.retryCard(ATTEMPT, "claim")).message!;
      own.keeper[ATTEMPT] = rec(status, "0.20.1");
      own.r.later(HOUR);
      await settle(own.r);
      expect([status, own.r.state().messages[a].outcome]).toEqual([status, undefined]);
      // The later install B with that status: open too.
      const later = keeperRig();
      const b = (await later.r.link.retryCard(ATTEMPT, "claim")).message!;
      withLater(later, "0.21.0", "ahead");
      later.keeper["ship-50-harness-dddddddd"] = rec(status, "0.21.0");
      later.r.later(HOUR);
      await settle(later.r);
      expect([status, later.r.state().messages[b].outcome]).toEqual([status, undefined]);
    }
  });

  test("fix round 3: a passed record for another App never closes it, its own or a later one", async () => {
    for (const app of ["0fcc2575_cain", "harness", "0fcc2575_harness2", ""]) {
      const own = keeperRig();
      const a = (await own.r.link.retryCard(ATTEMPT, "claim")).message!;
      own.keeper[ATTEMPT] = rec("passed", "0.20.1", app);
      own.r.later(HOUR);
      await settle(own.r);
      expect([app, own.r.state().messages[a].outcome]).toEqual([app, undefined]);
      const later = keeperRig();
      const b = (await later.r.link.retryCard(ATTEMPT, "claim")).message!;
      withLater(later, "0.21.0", "ahead");
      later.keeper["ship-50-harness-dddddddd"] = rec("passed", "0.21.0", app);
      later.r.later(HOUR);
      await settle(later.r);
      expect([app, later.r.state().messages[b].outcome]).toEqual([app, undefined]);
    }
    // A's own record naming another App, with B passing for harness: still open (the evidence is bound to A's own App).
    const k = keeperRig();
    const id = (await k.r.link.retryCard(ATTEMPT, "claim")).message!;
    withLater(k, "0.21.0", "ahead", rec("aborted", "0.20.1", "0fcc2575_cain"));
    k.r.later(HOUR);
    await settle(k.r);
    expect(k.r.state().messages[id].outcome).toBeUndefined();
  });

  test("fix round 3: a drill card isn't closed by a Ship install, and a drill pass doesn't close a Ship card", async () => {
    const DRILL = "drill-41-harness-12345678";
    const k = keeperRig();
    const id = (await k.r.link.retryCard(DRILL, "claim")).message!;
    withLater(k, "0.21.0", "ahead");
    k.keeper[DRILL] = rec("aborted", "0.20.1");
    k.r.later(HOUR);
    await settle(k.r);
    expect(k.r.state().messages[id].outcome).toBeUndefined();
    expect(k.asked).toEqual([DRILL]);                   // no version rule for a drill: nothing else asked
    // Its own pass does close it.
    k.keeper[DRILL] = rec("passed", "0.20.1");
    k.r.later(HOUR);
    await settle(k.r);
    expect(k.r.state().messages[id].why).toBe(INSTALLED);
    // A Ship card beside a passed drill of a higher version, even with a Ship record of that head: open, and the drill never asked.
    const s = keeperRig();
    const ship = (await s.r.link.retryCard(ATTEMPT, "claim")).message!;
    shipRec(s.r, 900, 41, A_HEAD);
    shipRec(s.r, 1, 50, "d".repeat(40));
    s.keeper[ATTEMPT] = rec("aborted", "0.20.1");
    s.keeper["drill-50-harness-dddddddd"] = rec("passed", "0.21.0");
    s.keeper["ship-50-harness-dddddddd"] = null;
    s.github[`${A_HEAD}...${"d".repeat(40)}`] = "ahead";
    const drillCard = (await s.r.link.retryCard("drill-50-harness-dddddddd", "claim")).message!;
    s.r.later(HOUR);
    await settle(s.r);
    expect(s.r.state().messages[drillCard].why).toBe(INSTALLED);   // that drill card itself closes on its own pass
    expect(s.r.state().messages[ship].outcome).toBeUndefined();
    expect(s.compared).toEqual([]);
  });

  test("a later-posted Ship card for an OLDER version that passed doesn't close it; nor another App's, nor a failed one", async () => {
    const { r, keeper, github } = keeperRig();
    const id = (await r.link.retryCard(ATTEMPT, "claim")).message!;
    keeper[ATTEMPT] = rec("aborted", "0.20.1");
    shipRec(r, 900, 41, A_HEAD);
    r.later(HOUR);
    for (const [n, pr, c] of [[1, 50, "d"], [2, 51, "e"], [3, 52, "f"], [4, 53, "a"]] as const) {
      shipRec(r, n, pr, c.repeat(40));
      github[`${A_HEAD}...${c.repeat(40)}`] = "ahead";
    }
    keeper["ship-50-harness-dddddddd"] = rec("passed", "0.20.0");       // older: the change may not be in it
    keeper["ship-51-harness-eeeeeeee"] = rec("passed", "0.9.99");       // by number, not by text
    keeper["ship-51-cain-eeeeeeee"] = rec("passed", "0.30.0", "0fcc2575_cain");
    keeper["ship-52-harness-ffffffff"] = rec("rolled back", "0.21.0");
    keeper["ship-53-harness-aaaaaaaa"] = rec("passed", "0.22.0", "0fcc2575_cain");   // Keeper says another App
    for (let i = 0; i < 4; i++) { r.later(3 * DAY); await settle(r); }
    expect(r.state().messages[id].outcome).toBeUndefined();
    expect(r.buttons(id)).toEqual(["Try again"]);
  });

  test("Keeper unreachable, slow, 404 or without a version keeps it open, and a slow Keeper delays no other close", async () => {
    for (const own of [null, "hang", "throw", { status: "aborted", app: APP, to: "" }, { status: "aborted", app: APP, to: "v0.20.1" },
      { status: "aborted", app: "", to: "0.20.1" }] as Rec[]) {
      const k = keeperRig();
      const id = (await k.r.link.retryCard(ATTEMPT, "claim")).message!;
      withLater(k, "9.0.0", "ahead", own);
      k.r.later(HOUR);
      await settle(k.r);
      expect([own, k.r.state().messages[id].outcome]).toEqual([own, undefined]);
    }
    // The newer install itself unknown, hung or without a version: open.
    for (const other of [null, "hang", { status: "passed", app: APP, to: "" }] as Rec[]) {
      const k = keeperRig();
      const id = (await k.r.link.retryCard(ATTEMPT, "claim")).message!;
      withLater(k, "9.0.0", "ahead");
      k.keeper["ship-50-harness-dddddddd"] = other;
      k.r.later(HOUR);
      await settle(k.r);
      expect([other, k.r.state().messages[id].outcome]).toEqual([other, undefined]);
    }
    // No keeper token: nothing closes by this rule.
    const bare = rig();
    const b = (await bare.link.retryCard(ATTEMPT, "claim")).message!;
    bare.later(12 * DAY);
    await bare.link.sweep();
    expect(bare.state().messages[b].outcome).toBeUndefined();
    // A Keeper that never answers: the sweep itself doesn't wait for it, so another card's close goes up at once.
    const { r, keeper } = keeperRig();
    const id = (await r.link.retryCard(ATTEMPT, "claim")).message!;
    keeper[ATTEMPT] = "hang";
    const s = r.state();
    const other = "400000000000000077";
    s.messages[other] = { digest: "d", until: r.t.now + 30 * DAY, buttons: true, item: "P8", kind: "ask", question: "Q2", posted: r.t.now,
      expires: r.t.now + MIN, labels: ["Filed"], q: { q: "Is the packet filed?", options: ["Filed"], used: false } } as any;
    r.setState(s);
    r.later(HOUR);
    const t0 = Date.now();
    await r.link.sweep();
    expect(Date.now() - t0).toBeLessThan(1_000);
    expect(r.state().messages[other].outcome).toBe("expired");
    const t1 = Date.now();
    await r.link.retrySettled();                        // bounded: done within RETRY_LOOKUP_MS
    expect(Date.now() - t1).toBeLessThan(6_000);
    expect(r.state().messages[id].outcome).toBeUndefined();
  }, 60_000);

  test("fix round 3: the concurrency cap holds with many Ship records, each card's own attempt is asked first, and passed answers are remembered", async () => {
    const k = keeperRig({ delay: 15 });
    const id = (await k.r.link.retryCard(ATTEMPT, "claim")).message!;
    const other = (await k.r.link.retryCard("ship-42-harness-87654321", "claim")).message!;
    shipRec(k.r, 900, 41, A_HEAD);
    shipRec(k.r, 901, 42, "87654321" + "0".repeat(32));
    k.keeper[ATTEMPT] = rec("aborted", "0.20.1");
    k.keeper["ship-42-harness-87654321"] = rec("aborted", "0.20.1");
    for (let n = 1; n <= 16; n++) {
      const h = n.toString(16).padStart(8, "0") + "c".repeat(32);
      shipRec(k.r, n, 60 + n, h);
      k.keeper[`ship-${60 + n}-harness-${h.slice(0, 8)}`] = rec("passed", "0.21.0");
      k.github[`${A_HEAD}...${h}`] = "diverged";
      k.github[`${"87654321" + "0".repeat(32)}...${h}`] = "behind";
    }
    k.r.later(HOUR);
    await settle(k.r);
    expect(k.flight.most).toBeLessThanOrEqual(RETRY_PARALLEL);
    expect(k.flight.most).toBe(4);
    expect(new Set(k.asked.slice(0, 2))).toEqual(new Set([ATTEMPT, "ship-42-harness-87654321"]));
    expect(k.asked.length).toBe(2 + 16);                 // each later install asked once, for both cards
    expect(k.compared.length).toBe(32);
    expect([k.r.state().messages[id].outcome, k.r.state().messages[other].outcome]).toEqual([undefined, undefined]);
    // The next check asks Keeper again only about the attempts not yet passed; the passed ones are remembered.
    k.r.later(HOUR);
    await settle(k.r);
    expect(k.asked.length).toBe(2 + 16 + 2);
    // A proven containment is remembered too: once one is proven the card closes, and a new card for the same attempt closes
    // without GitHub being asked again.
    const h1 = (1).toString(16).padStart(8, "0") + "c".repeat(32);
    k.github[`${A_HEAD}...${h1}`] = "ahead";
    k.r.later(HOUR);
    await settle(k.r);
    expect(k.r.state().messages[id].why).toBe(NEWER);
    const asked = k.compared.filter((c) => c === `${A_HEAD}...${h1}`).length;
    const again = (await k.r.link.retryCard(ATTEMPT, "cancel")).message!;
    expect(again).not.toBe(id);
    k.r.later(HOUR);
    await settle(k.r);
    expect(k.r.state().messages[again].why).toBe(NEWER);
    expect(k.compared.filter((c) => c === `${A_HEAD}...${h1}`).length).toBe(asked);
    expect(k.flight.most).toBeLessThanOrEqual(RETRY_PARALLEL);
  }, 30_000);

  test("hung lookups are each bounded: many finish within a few bounds under the cap", async () => {
    const k = keeperRig();
    await k.r.link.retryCard(ATTEMPT, "claim");
    shipRec(k.r, 900, 41, A_HEAD);
    k.keeper[ATTEMPT] = rec("aborted", "0.20.1");
    for (let n = 1; n <= 6; n++) { const h = String(n).repeat(40); shipRec(k.r, n, 60 + n, h); k.keeper[`ship-${60 + n}-harness-${h.slice(0, 8)}`] = "hang"; }
    k.r.later(HOUR);
    await k.r.link.sweep();
    const t1 = Date.now();
    await k.r.link.retrySettled();
    expect(Date.now() - t1).toBeLessThan(2 * 4_000 + 2_000);   // own first, then six hung reads four at a time
    expect(k.asked.length).toBe(7);
  }, 20_000);

  test("fresh state: a close applies only to a record still open, with its button, for the attempt that was checked", async () => {
    for (const change of ["answered", "buttons", "attempt"] as const) {
      let release!: () => void;
      const gate = new Promise<void>((ok) => { release = ok; });
      const keeper: Record<string, Rec> = {};
      const r = rig({ extra: { attemptRecord: async (a: string) => { await gate; return keeper[a] as any ?? null; } } });
      const id = (await r.link.retryCard(ATTEMPT, "claim")).message!;
      keeper[ATTEMPT] = rec("passed", "0.20.1");
      r.later(HOUR);
      await r.link.sweep();                             // the check is now waiting on Keeper
      const s = r.state();
      if (change === "answered") { s.messages[id].outcome = "answered"; s.messages[id].why = "answered"; }
      if (change === "buttons") s.messages[id].buttons = false;
      if (change === "attempt") s.messages[id].retry = { attempt: "ship-42-harness-87654321", what: "claim" };
      r.setState(s);
      release();
      await r.link.retrySettled();
      await r.link.sweep();
      const m = r.state().messages[id];
      expect([change, m.why ?? null]).toEqual([change, change === "answered" ? "answered" : null]);
    }
  });

  test("fix round 3: a background close isn't lost when a sweep saves an older copy; the check itself saves nothing", async () => {
    let release!: () => void;
    const gate = new Promise<void>((ok) => { release = ok; });
    const keeper: Record<string, Rec> = {};
    const r = rig({ extra: { attemptRecord: async (a: string) => { await gate; return keeper[a] as any ?? null; } } });
    const id = (await r.link.retryCard(ATTEMPT, "claim")).message!;
    keeper[ATTEMPT] = rec("passed", "0.20.1");
    r.later(HOUR);
    await r.link.sweep();                               // the check starts and waits on Keeper
    const older = r.state();                            // what a sweep loaded before the answer came
    release();
    await r.link.retrySettled();
    expect(r.state()).toEqual(older);                   // the check wrote nothing
    r.setState(older);                                  // that sweep saves its older copy over everything
    await r.link.sweep();
    expect(r.state().messages[id]).toMatchObject({ outcome: "expired", why: INSTALLED });
    expect(r.buttons(id)).toEqual([]);
    const core = readFileSync(join(import.meta.dir, "..", "rootfs", "opt", "cain", "link", "core.ts"), "utf8");
    const fn = core.slice(core.indexOf("private async retryInstalls"), core.indexOf("// Which live cards stopped mattering"));
    expect(fn).not.toContain("save(");
  });

  test("fix round 3: a failed Discord edit leaves the close recorded, and the next sweep takes the button off", async () => {
    const { r, keeper } = keeperRig();
    const id = (await r.link.retryCard(ATTEMPT, "claim")).message!;
    keeper[ATTEMPT] = rec("passed", "0.20.1");
    r.later(HOUR);
    await r.link.sweep();
    await r.link.retrySettled();
    r.failing.add("PATCH");
    await r.link.sweep();
    expect(r.state().messages[id]).toMatchObject({ outcome: "expired", why: INSTALLED, buttons: true });
    expect(r.buttons(id)).toEqual(["Try again"]);
    r.failing.delete("PATCH");
    r.later(MIN);
    await r.link.sweep();
    expect(r.state().messages[id].buttons).toBe(false);
    expect(r.buttons(id)).toEqual([]);
    expect(r.msg(id).content).toContain(INSTALLED);
  });

  test("an attempt id that doesn't parse never closes by this rule, and Keeper isn't asked about it", async () => {
    const { r, keeper, asked } = keeperRig();
    const id = (await r.link.retryCard(ATTEMPT, "claim")).message!;
    const bad = "ship-41-harness-1234567z";
    const s = r.state();
    s.messages[id].retry = { attempt: bad, what: "claim" };
    s.messages[id].question = `retry:${bad}`;
    r.setState(s);
    keeper[bad] = rec("passed", "0.20.1");
    r.later(MIN);
    shipRec(r, 1, 50, "d".repeat(40));
    keeper["ship-50-harness-dddddddd"] = rec("passed", "9.0.0");
    r.later(12 * DAY);
    await settle(r);
    expect(r.state().messages[id].outcome).toBeUndefined();
    expect(asked).toEqual([]);
  });

  test("no note to Cain and no bookkeeping for it: the relay line and retryNoted are gone", () => {
    const core = readFileSync(join(import.meta.dir, "..", "rootfs", "opt", "cain", "link", "core.ts"), "utf8");
    expect(core).not.toContain("retryNoted");
    expect(core).not.toContain("offering to try the install");
    const fn = core.slice(core.indexOf("private async retryInstalls"), core.indexOf("// Which live cards stopped mattering"));
    expect(fn).not.toContain("posted");
    expect(fn).not.toContain("until");
    expect(fn).not.toContain("REMEMBER_MS");
    expect(fn).not.toContain("relay");
  });

  test("versionAbove compares by number, strictly, and refuses anything but X.Y.Z", () => {
    expect(versionAbove("0.10.0", "0.9.9")).toBe(true);
    expect(versionAbove("0.9.9", "0.10.0")).toBe(false);
    expect(versionAbove("1.2.3", "1.2.3")).toBe(false);
    expect(versionAbove("1.2.4", "1.2.3")).toBe(true);
    expect(versionAbove("1.2", "1.2.0")).toBeNull();
    expect(versionAbove("01.2.3", "1.2.3")).toBeNull();
    expect(versionAbove("1.2.3-rc1", "1.2.3")).toBeNull();
  });
});

// Fix round 2 of 0.28.2: each new close reason shows its own closed line on the card, never "Replaced" or a default.
describe("fix round 2 of 0.28.2: each new close shows its own line", () => {
  test("installed, newer installed, retired decision and retired grant each render their own line", async () => {
    const r = rig();
    const s = r.state();
    const lines: Record<string, string> = {};
    const mk = async (why: string, extra: Record<string, unknown>) => {
      const id = (await r.link.retryCard(`ship-${40 + Object.keys(lines).length}-harness-12345678`, "claim")).message!;
      const st = r.state();
      Object.assign(st.messages[id], extra, { outcome: "expired", why });
      r.setState(st);
      lines[id] = why;
    };
    void s;
    await mk(RETRY_INSTALLED, {});
    await mk(RETRY_LATER, {});
    await mk(RETIRED_DECISION, { kind: "ask", retry: undefined, question: "", item: "P100", q: { q: "a change", options: ["Hold it"], used: false },
      decision: { id: "pr-49#3", key: "pr-49" } });
    await mk(RETIRED_GRANT, { kind: "ask", retry: undefined, question: "grant:pr-46", item: "P101", q: { q: "Grant?", options: ["No"], used: false },
      grant: { key: "pr-46", rounds: 1 } });
    await r.link.sweep();
    for (const [id, why] of Object.entries(lines)) {
      expect(r.buttons(id)).toEqual([]);
      expect(r.msg(id).content).toContain(why);
      expect(r.msg(id).content).not.toContain("Replaced");
    }
    expect(new Set(Object.values(lines)).size).toBe(4);
  });
});
