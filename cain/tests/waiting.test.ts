// Waiting on someone outside, first slice (docs/design/nothing-stalls.md, section 3). All names are invented.
import { describe, expect, test } from "bun:test";
import { COMMITMENTS_PATH, MAX_ADDRESS, MAX_REPLIES, MAX_SENDERS, PENDING_PATH, fromOutside, overdue, parseCommitments, parseRequest, plan,
  type Commitment, type Commitments, type Tree } from "../rootfs/opt/cain/record/core.ts";
import { blobSha, cycle, overdueLines } from "../rootfs/opt/cain/record/main.ts";
import { A, PENDING, rig } from "./rig.ts";

const AT = new Date("2026-12-19T15:00:00Z");
const STEP = { type: "outcome-recorded", text: "a date for the visit" };
const CLINIC = { name: "Example Clinic", since: "2026-12-15", senders: ["desk@clinic.example", "@office.example"], thread: "thread-1" };
const wait = (o: Record<string, unknown> = {}, outside: Record<string, unknown> = {}) =>
  ({ op: "commit", item: "P33", step: STEP, due: "2026-12-29", waits: "assistant", outside: { ...CLINIC, ...outside }, ...o });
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
  test("records who, since when and by when, as the assistant's own", () => {
    const { s } = after(run([wait({}, { senders: ["Desk@Clinic.example", "desk@clinic.example", "@Office.example"] })]));
    expect(s.list[0]).toMatchObject({ id: "K1", due: "2026-12-29", waits: "assistant", class: "assistant", state: "outstanding", outside: CLINIC });
  });

  test("due at most 14 days from the day they were asked, or 7 from today if later", () => {
    for (const [since, last, next, why] of [["2026-12-19", "2027-01-02", "2027-01-03", "2027-01-02 at the latest"], ["2026-12-13", "2026-12-27", "2026-12-28", "2026-12-27 at the latest"],
      ["2026-12-09", "2026-12-26", "2026-12-27", "7 days out (2026-12-26)"]]) {
      expect(run([wait({ due: last }, { since })]).state).toBe("ok");
      expect(run([wait({ due: next }, { since })]).reason).toContain(why);
    }
    expect(run([wait({ outside: undefined })]).reason).toContain("at most 7 days out");
  });

  test("a re-date can't restart the 14 days: same name or sender, also past a step that named nobody", () => {
    const again = (redates: string, o = {}, outside = {}) => wait({ redates, reason: "no word yet", ...o }, outside), late = { since: "2026-12-19" };
    for (const same of [{}, { name: " example clinic", senders: ["new@clinic.example"] }, { name: "The clinic" }])
      expect(run([again("K1", {}, { ...late, ...same })], waiting()).reason).toContain("K1 says they were asked on 2026-12-15");
    expect(run([again("K1")], waiting()).state).toBe("ok");
    expect(run([again("K1", {}, { ...late, name: "County office", senders: ["@county.example"] })], waiting()).state).toBe("ok");
    // A listed address under the other's domain is the same party, either way round; another office's isn't.
    for (const [was, now] of [["@county.example", "permits@county.example"], ["permits@county.example", "@county.example"]])
      expect(run([again("K1", {}, { ...late, name: "County permits", senders: [now] })], waiting(wait({}, { name: "County office", senders: [was] }))).reason).toContain("K1 says");
    const plain = waiting(wait(), again("K1", { outside: undefined, due: "2026-12-22" }));
    expect(run([again("K2", {}, late)], plain).reason).toContain("K1 says");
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
    const at = (senders: string[]) => (from: string) => fromOutside(from, { ...CLINIC, senders });
    expect(at(["desk@gmail.com"])("other@gmail.com")).toBe(false);
    expect(at(["@gmail.com"])("other@gmail.com")).toBe(false);
    expect(at(["@office.example"])("anyone@notoffice.example")).toBe(false);
    expect(at(["@office.example"])("anyone@mail.office.example")).toBe(false);
  });
});

describe("a reply", () => {
  test("is kept on the wait, with when it arrived and was recorded; the promise stays open", () => {
    const { s } = after(run([reply({ from: "Desk@Clinic.example", at: "2026-12-18T09:00:00-05:00" })], waiting()));
    expect(s.list[0]).toMatchObject({ state: "outstanding", due: "2026-12-29",
      replies: [{ from: "desk@clinic.example", at: "2026-12-18T14:00:00.000Z", logged: AT.toISOString(), message: "m-1" }] });
  });

  test("counts from a listed sender only: the thread proves nothing, his own mail is in it", () => {
    expect(run([reply({ from: "nurse@office.example" })], waiting()).state).toBe("ok");
    expect(run([reply({ from: "owner@home.example" })], waiting()).reason).toContain("isn't a sender");
    expect(run([reply({ thread: "thread-1" })], waiting()).reason).toContain("can't hold (thread)");
  });

  test("refused: before they were asked, still to come, twice, on no wait, not the holder's, a bad time", () => {
    expect(run([reply({ at: "2026-12-14T14:00:00Z" })], waiting()).reason).toContain("before they were asked");
    expect(run([reply({ at: "2026-12-19T15:00:01Z" })], waiting()).reason).toContain("still to come");
    const once = after(run([reply()], waiting())).text;
    for (const same of [{}, { at: "2026-12-18T15:00:00Z" }]) expect(run([reply(same)], once).reason).toContain("already recorded");
    // Another mail of theirs in the same second is another reply.
    expect(after(run([reply({ message: "m-2" })], once)).s.list[0].replies!.map((r) => r.message)).toEqual(["m-1", "m-2"]);
    expect(run([reply()], waiting(wait({ outside: undefined, due: "2026-12-22" }))).reason).toContain("no open wait");
    expect(run([reply()], waiting(), { from: A })).toMatchObject({ state: "refused" });
    for (const bad of [{ at: "yesterday" }, { at: "2026-12-18T14:00:00" }, { at: "2026-02-30T14:00:00Z" }, { at: "2026-12-18T99:00:00Z" }, { at: null }])
      expect(run([reply(bad)], waiting())).toMatchObject({ state: "parse", reason: expect.stringContaining("at must be") });
    for (const bad of [{ from: "clinic" }, { message: undefined }, { messag: "x" }]) expect(run([reply(bad)], waiting())).toMatchObject({ state: "parse" });
  });

  test("answers every open wait it fits, so a re-dated one never reads as silent beside the first", () => {
    const two = waiting(wait(), wait({ redates: "K1", reason: "no word yet" }));
    expect(after(run([reply()], two)).s.list.map((c) => c.replies?.length)).toEqual([1, 1]);
    // One mail on the first, then a re-date, then another mail of the same second: on both, never skipped on the first.
    const next = after(run([wait({ redates: "K1", reason: "no word yet" }), reply({ message: "m-2" })], after(run([reply()], waiting())).text)).s;
    expect(next.list.map((c) => c.replies!.map((r) => r.message))).toEqual([["m-1", "m-2"], ["m-2"]]);
  });
});

describe("the store always reads back", () => {
  test("every limit at its edge writes a store that reads; one past it is refused", () => {
    const long = `${"a".repeat(64)}@${"b".repeat(60)}.${"c".repeat(60)}.${"d".repeat(59)}.example`;
    expect(long).toHaveLength(MAX_ADDRESS);
    const edge = wait({}, { name: "n".repeat(120), thread: "t".repeat(200), senders: [long, ...Array.from({ length: MAX_SENDERS - 1 }, (_, i) => `d${i}@clinic.example`)] });
    expect(after(run([reply({ from: long, message: "m".repeat(200) })], waiting(edge))).s.list[0].replies).toHaveLength(1);
    expect(run([wait({}, { name: "n".repeat(121) })])).toMatchObject({ state: "parse" });
    expect(run([wait({}, { senders: Array.from({ length: MAX_SENDERS + 1 }, (_, i) => `d${i}@clinic.example`) })])).toMatchObject({ state: "parse" });
    const over = `a@${Array.from({ length: 6 }, () => "b".repeat(50)).join(".")}.${"c".repeat(13)}`;   // the held build's case
    expect(over).toHaveLength(321);
    expect(run([reply({ from: over })], waiting())).toMatchObject({ state: "parse" });
    expect(run([reply({ message: "m".repeat(201) })], waiting())).toMatchObject({ state: "parse" });
  });

  test("replies stop at their limit: the next is refused whole, also beside a wait with room", () => {
    let text = waiting();
    for (let i = 0; i < MAX_REPLIES; i++) text = after(run([reply({ message: `m-${i}`, at: `2026-12-18T14:00:${String(i).padStart(2, "0")}Z` })], text)).text;
    expect(run([wait({ redates: "K1", reason: "x" }), reply({ message: "m-more", at: "2026-12-18T15:00:00Z" })], text).reason).toContain("K1 already holds 20 replies, so it is recorded on none");
  });

  test("a write whose result the reader would refuse is refused", () => {   // its next id is past what the reader knows
    const full = JSON.stringify({ format: 1, next: 10_000_000, list: [] });
    expect(parseCommitments(full)).not.toBeNull();
    for (const op of [wait(), wait({ outside: undefined, due: "2026-12-22" })]) expect(run([op], full).reason).toContain("unreadable");
  });

  test("an older store reads and works on; unknown fields are left alone; a broken wait is not read", () => {
    const old = { id: "K1", item: "P33", step: STEP, due: "2026-12-22", waits: "assistant", class: "assistant", made: "2026-12-15T14:00:00.000Z", by: "cain", state: "outstanding" };
    const text = (c: object) => JSON.stringify({ format: 1, next: 2, list: [{ ...old, ...c }] });
    const { s } = after(run([wait()], text({})));
    expect(s.list[0]).toEqual(old as Commitment);
    expect(s.list[1]).toMatchObject({ id: "K2", outside: CLINIC });
    expect(parseCommitments(text({ outside: { ...CLINIC, later: 1 } }))).not.toBeNull();
    const r = { from: "desk@clinic.example", at: "2026-12-18T14:00:00.000Z", logged: AT.toISOString(), message: "m-1" };
    expect(parseCommitments(text({ outside: CLINIC, replies: [r] }))).not.toBeNull();
    for (const c of [{ outside: null }, { outside: { ...CLINIC, senders: [] } }, { replies: [r] }, { outside: CLINIC, replies: {} }, { outside: CLINIC, replies: [null] },
      { outside: CLINIC, replies: [{ ...r, logged: "x" }] }, { outside: CLINIC, replies: [{ ...r, message: undefined }] }, { outside: CLINIC, replies: Array(MAX_REPLIES + 1).fill(r) }]) expect(parseCommitments(text(c))).toBeNull();
  });
});

describe("late is counted the way overdue is", () => {
  test("silent past its date, then answered late: still one overdue promise", () => {
    const s = (t: string) => parseCommitments(t)!, later = new Date("2026-12-31T15:00:00Z");
    expect(overdue(s(waiting()), later)).toMatchObject({ count: 1, freeze: true, list: [{ id: "K1", outside: { name: "Example Clinic", since: "2026-12-15" } }] });
    const inTime = after(run([reply()], waiting())).text;
    expect(overdue(s(inTime), later).list[0].outside).toMatchObject({ replied: "2026-12-18", late: false });
    const late = after(run([reply({ at: "2026-12-31T14:00:00Z" })], waiting(), { at: later })).text;
    expect(overdue(s(late), later)).toMatchObject({ count: 1, list: [{ outside: { replied: "2026-12-31", late: true } }] });
  });

  test("whole keeper rounds: asked, silent past the date, then a late reply", () => {
    const r = rig(), day = (d: number) => new Date(`2026-12-${d}T15:00:00Z`);
    const lines = () => overdueLines(r.cfg.holds!, r.cfg.dir, "origin/main", new Date("2030-01-01T00:00:00Z"), "America/New_York").text;
    r.at(day(15));
    r.cain({ id: "wait-asked", ops: [wait({ due: "2026-12-18" })] });
    expect(cycle(r.cfg).ok).toBe(true);
    r.running(day(19));
    expect(cycle(r.cfg).ok).toBe(true);
    expect(lines()).toBe("overdue: 1\nK1 P33 due 2026-12-18, 1 day over (assistant): a date for the visit [waits on Example Clinic since 2026-12-15: no reply recorded on this promise]");
    r.running(day(20));
    r.cain({ id: "wait-reply", ops: [reply({ at: "2026-12-20T14:00:00Z" })] });
    expect(cycle(r.cfg).ok).toBe(true);
    expect(r.kept().overdue.at).toBe(day(20).toISOString());
    expect(lines()).toBe("overdue: 1\nK1 P33 due 2026-12-18, 2 days over (assistant): a date for the visit [Example Clinic replied 2026-12-20, late: act on it]");
    expect(parseCommitments(r.upstream(COMMITMENTS_PATH))!.list[0]).toMatchObject({ state: "outstanding", replies: [{ logged: day(20).toISOString() }] });
  }, 120_000);
});
