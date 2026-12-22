// Waiting on someone outside, first slice (docs/design/nothing-stalls.md, section 3). All names are invented.
import { describe, expect, test } from "bun:test";
import { COMMITMENTS_PATH, MAX_ADDRESS, MAX_REPLIES, MAX_SENDERS, OUTSIDE_DATE_DAYS, PENDING_PATH, addDays, fromOutside, overdue, parseCommitments, parseRequest, plan, sharedHost,
  type Commitment, type Commitments, type Tree } from "../rootfs/opt/cain/record/core.ts";
import { blobSha, cycle, overdueLines } from "../rootfs/opt/cain/record/main.ts";
import { A, PENDING, rig } from "./rig.ts";

const AT = new Date("2026-12-19T15:00:00Z"), TODAY = "2026-12-19";   // 10 AM in his time zone
const STEP = { type: "outcome-recorded", text: "a date for the visit" };
const CLINIC = { name: "Example Clinic", since: "2026-12-15", senders: ["desk@clinic.example", "@office.example"], thread: "thread-1" };
const wait = (o: Record<string, unknown> = {}, outside: Record<string, unknown> = {}) =>
  ({ op: "commit", item: "P33", step: STEP, due: "2026-12-30", waits: "assistant", outside: { ...CLINIC, ...outside }, ...o });
const reply = (o: Record<string, unknown> = {}) => ({ op: "reply", item: "P33", from: "desk@clinic.example", at: "2026-12-18T14:00:00Z", message: "m-1", ...o });
const files = (store?: string) => ({ [PENDING_PATH]: PENDING, ...(store ? { [COMMITMENTS_PATH]: store } : {}) });
const tree = (f: Record<string, string>): Tree => ({ read: (p) => f[p] ?? null, sha: (p) => (p in f ? blobSha(f[p]) : null) });
function run(ops: unknown[], store?: string, o: { from?: string; at?: Date } = {}): any {
  const p = parseRequest(JSON.stringify({ id: "req-wait-1", from: o.from ?? "cain", kind: "change", summary: "s", ops }));
  return p.error ? { state: "parse", reason: p.error } : plan(p.req!, tree(files(store)), { at: o.at ?? AT, tz: "America/New_York", link: null });
}
// The store a change leaves, always read back by the keeper's own reader.
function after(p: any): { text: string; s: Commitments } {
  expect(p.reason).toBeUndefined();
  const text = p.writes.get(COMMITMENTS_PATH), s = parseCommitments(text);
  expect(s).not.toBeNull();
  return { text, s: s! };
}
const waiting = (...ops: unknown[]) => after(run(ops.length ? ops : [wait()])).text;

describe("a commitment that waits on someone outside", () => {
  test("records who, since when and by when, as the assistant's own commitment", () => {
    const { s } = after(run([wait({}, { senders: ["Desk@Clinic.example", "desk@clinic.example", "@Office.example"] })]));
    expect(s.list[0]).toMatchObject({ id: "K1", due: "2026-12-30", waits: "assistant", class: "assistant", state: "outstanding", outside: CLINIC });
    expect(s.format).toBe(1);
  });

  test("due at most 14 days out, where any other step keeps its 7", () => {
    const last = addDays(TODAY, OUTSIDE_DATE_DAYS);
    expect(run([wait({ due: last })]).state).toBe("ok");
    expect(run([wait({ due: addDays(last, 1) })]).reason).toContain("at most 14 days out");
    expect(run([wait({ due: last, outside: undefined })]).reason).toContain("at most 7 days out");
  });

  test("refused: asked on a day to come, his own answer as the step, a field it can't hold, no sender", () => {
    expect(run([wait({}, { since: "2026-12-20" })]).reason).toContain("still to come");
    expect(run([wait({ waits: "owner", step: { type: "owner-answer", text: "x", question: "Q1" } })]).reason).toContain("waits assistant");
    expect(run([wait({}, { sender: "x" })]).reason).toContain("can't hold (sender)");
    for (const bad of [{ senders: [] }, { senders: ["Desk <desk@clinic.example>"] }, { senders: ["@example"] }, { name: " " }, { name: "a|b" }, { since: "2026-02-30" }, { thread: "a b" }])
      expect(run([wait({}, bad)])).toMatchObject({ state: "parse" });
    expect(run([wait({ outside: null })])).toMatchObject({ state: "parse" });
  });

  test("a shared or free mail host counts only by exact address", () => {
    for (const h of ["gmail.com", "yahoo.co.uk", "comcast.net", "clinic.zendesk.com"]) {
      expect(run([wait({}, { senders: [`@${h}`] })]).reason).toContain("exact address");
      expect(run([wait({}, { senders: [`desk@${h}`] })]).state).toBe("ok");
    }
    const at = (senders: string[]) => (from: string) => fromOutside({ from }, { ...CLINIC, senders });
    expect(at(["desk@gmail.com"])("desk@gmail.com")).toBe(true);
    expect(at(["desk@gmail.com"])("other@gmail.com")).toBe(false);
    expect(at(["@gmail.com"])("other@gmail.com")).toBe(false);
    expect(at(["@office.example"])("anyone@office.example")).toBe(true);
    expect(at(["@office.example"])("anyone@notoffice.example")).toBe(false);
    expect(at(["@office.example"])("anyone@mail.office.example")).toBe(false);
    expect(sharedHost("notgmail.com")).toBe(false);
  });
});

describe("a reply", () => {
  test("is kept on the wait with when it arrived and when it was recorded; the promise stays open", () => {
    const { s } = after(run([reply({ from: "Desk@Clinic.example", at: "2026-12-18T09:00:00-05:00" })], waiting()));
    expect(s.list[0]).toMatchObject({ state: "outstanding", due: "2026-12-30",
      replies: [{ from: "desk@clinic.example", at: "2026-12-18T14:00:00.000Z", logged: AT.toISOString(), message: "m-1" }] });
  });

  test("counts from a listed sender, or from anyone in the request's thread; nobody else", () => {
    expect(run([reply({ from: "nurse@office.example" })], waiting()).state).toBe("ok");
    expect(run([reply({ from: "ticket@desk.example", thread: "thread-1" })], waiting()).state).toBe("ok");
    expect(run([reply({ from: "ticket@desk.example", thread: "thread-2" })], waiting()).reason).toContain("isn't a sender");
  });

  test("refused: before they were asked, still to come, twice, on no wait, by someone who doesn't hold the item", () => {
    expect(run([reply({ at: "2026-12-14T14:00:00Z" })], waiting()).reason).toContain("before they were asked");
    expect(run([reply({ at: "2026-12-19T15:00:01Z" })], waiting()).reason).toContain("still to come");
    const once = after(run([reply()], waiting())).text;
    expect(run([reply()], once).reason).toContain("already recorded");
    expect(run([reply({ message: undefined })], once).reason).toContain("already recorded");
    expect(run([reply()], waiting(wait({ outside: undefined, due: "2026-12-22" }))).reason).toContain("no open wait");
    expect(run([reply()], waiting(), { from: A })).toMatchObject({ state: "refused" });
    for (const bad of [{ at: "yesterday" }, { at: "2026-12-18T14:00:00" }, { at: "2026-02-30T14:00:00Z" }, { from: "clinic" }, { messag: "x" }])
      expect(run([reply(bad)], waiting())).toMatchObject({ state: "parse" });
  });

  test("answers every open wait it fits, so a re-dated one never reads as silent beside the first", () => {
    const two = waiting(wait(), wait({ redates: "K1", reason: "no word yet" }));
    expect(after(run([reply()], two)).s.list.map((c) => c.replies?.length)).toEqual([1, 1]);
  });
});

describe("the store always reads back", () => {
  test("every limit at its edge writes a store that reads, and one past it is refused before any write", () => {
    const long = `${"a".repeat(64)}@${"b".repeat(60)}.${"c".repeat(60)}.${"d".repeat(59)}.example`;
    expect(long).toHaveLength(MAX_ADDRESS);
    const edge = wait({}, { name: "n".repeat(120), thread: "t".repeat(200), senders: [long, ...Array.from({ length: MAX_SENDERS - 1 }, (_, i) => `d${i}@clinic.example`)] });
    const text = waiting(edge);
    expect(after(run([reply({ from: long, message: "m".repeat(200) })], text)).s.list[0].replies).toHaveLength(1);
    expect(run([wait({}, { name: "n".repeat(121) })])).toMatchObject({ state: "parse" });
    expect(run([wait({}, { senders: Array.from({ length: MAX_SENDERS + 1 }, (_, i) => `d${i}@clinic.example`) })])).toMatchObject({ state: "parse" });
    // The held build's case: a 321-character sender, taken by one check and refused by the next.
    const over = `a@${Array.from({ length: 6 }, () => "b".repeat(50)).join(".")}.${"c".repeat(13)}`;
    expect(over).toHaveLength(321);
    expect(run([reply({ from: over, thread: "thread-1" })], waiting())).toMatchObject({ state: "parse" });
    expect(run([wait({}, { senders: [over] })])).toMatchObject({ state: "parse" });
    expect(run([reply({ message: "m".repeat(201) })], waiting())).toMatchObject({ state: "parse" });
  });

  test("replies stop at their limit: the last one fits and reads, the next is refused", () => {
    let text = waiting();
    for (let i = 0; i < MAX_REPLIES; i++) text = after(run([reply({ message: `m-${i}`, at: `2026-12-18T14:00:${String(i).padStart(2, "0")}Z` })], text)).text;
    expect(run([reply({ message: "m-more", at: "2026-12-18T15:00:00Z" })], text).reason).toContain(`already holds ${MAX_REPLIES} replies`);
  });

  test("a write whose result the reader would refuse is refused, whatever made it so", () => {
    // Its next id is past the ids the reader knows; the op itself is fine.
    const full = JSON.stringify({ format: 1, next: 10_000_000, list: [] });
    expect(parseCommitments(full)).not.toBeNull();
    for (const op of [wait(), wait({ outside: undefined, due: "2026-12-22" })]) expect(run([op], full).reason).toContain("unreadable");
  });

  test("a store the older version wrote reads, and works on; unknown fields are left alone; a broken wait is not read", () => {
    const old = { id: "K1", item: "P33", step: STEP, due: "2026-12-22", waits: "assistant", class: "assistant", made: "2026-12-15T14:00:00.000Z", by: "cain", state: "outstanding" };
    const text = (c: object) => JSON.stringify({ format: 1, next: 2, list: [{ ...old, ...c }] });
    const { s } = after(run([wait()], text({})));
    expect(s.list[0]).toEqual(old as Commitment);
    expect(s.list[1]).toMatchObject({ id: "K2", outside: CLINIC });
    expect(parseCommitments(text({ outside: { ...CLINIC, later: 1 } }))).not.toBeNull();
    const r = { from: "desk@clinic.example", at: "2026-12-18T14:00:00.000Z", logged: AT.toISOString() };
    expect(parseCommitments(text({ outside: CLINIC, replies: [r] }))).not.toBeNull();
    for (const c of [{ outside: null }, { outside: { ...CLINIC, senders: [] } }, { replies: [r] }, { outside: CLINIC, replies: {} }, { outside: CLINIC, replies: [null] },
      { outside: CLINIC, replies: [{ ...r, logged: "x" }] }, { outside: CLINIC, replies: Array(MAX_REPLIES + 1).fill(r) }]) expect(parseCommitments(text(c))).toBeNull();
  });
});

describe("late is counted the way overdue is", () => {
  test("silent past its date, then answered late: still one overdue promise, said differently", () => {
    const s = (t: string) => parseCommitments(t)!, later = new Date("2026-12-31T15:00:00Z");
    expect(overdue(s(waiting()), AT)).toMatchObject({ count: 0 });
    expect(overdue(s(waiting()), later)).toMatchObject({ count: 1, freeze: true, list: [{ id: "K1", outside: { name: "Example Clinic", since: "2026-12-15" } }] });
    const inTime = after(run([reply()], waiting())).text;
    expect(overdue(s(inTime), later).list[0].outside).toMatchObject({ replied: "2026-12-18", late: false });
    const late = after(run([reply({ at: "2026-12-31T14:00:00Z" })], waiting(), { at: later })).text;
    expect(overdue(s(late), later)).toMatchObject({ count: 1, list: [{ outside: { replied: "2026-12-31", late: true } }] });
  });

  // The held build's round stopped on an undefined clock once a late reply had to be flagged.
  test("whole keeper rounds: asked, silent past the date, then a late reply", () => {
    const r = rig(), day = (d: number) => new Date(`2026-12-${d}T15:00:00Z`);
    const lines = () => overdueLines(r.cfg.holds!, r.cfg.dir, "origin/main", new Date("2030-01-01T00:00:00Z"), "America/New_York").text;
    r.at(day(15));
    r.cain({ id: "wait-asked", ops: [wait({ due: "2026-12-18" })] });
    expect(cycle(r.cfg).ok).toBe(true);
    expect(r.kept().overdue).toMatchObject({ count: 0, at: day(15).toISOString() });
    r.running(day(19));
    expect(cycle(r.cfg).ok).toBe(true);
    expect(lines()).toBe("overdue: 1\nK1 P33 due 2026-12-18, 1 day over (assistant): a date for the visit [waits on Example Clinic since 2026-12-15: no reply recorded]");
    r.running(day(20));
    r.cain({ id: "wait-reply", ops: [reply({ at: "2026-12-20T14:00:00Z" })] });
    expect(cycle(r.cfg).ok).toBe(true);
    expect(r.outcome("wait-reply")).toMatchObject({ state: "done" });
    expect(r.kept().overdue).toMatchObject({ count: 1, at: day(20).toISOString() });
    expect(lines()).toBe("overdue: 1\nK1 P33 due 2026-12-18, 2 days over (assistant): a date for the visit [Example Clinic replied 2026-12-20, late: act on it]");
    expect(parseCommitments(r.upstream(COMMITMENTS_PATH))!.list[0]).toMatchObject({ state: "outstanding", replies: [{ logged: day(20).toISOString() }] });
  }, 120_000);
});
