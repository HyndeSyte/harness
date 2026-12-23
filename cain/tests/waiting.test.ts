// Waiting on someone outside, first slice (docs/design/nothing-stalls.md, section 3). All names are invented.
import { describe, expect, test } from "bun:test";
import { COMMITMENTS_PATH, MAX_ADDRESS, MAX_REPLIES, MAX_SENDERS, PENDING_PATH, READ_REPLIES, READ_SENDERS, READ_TEXT, SHARED_HOSTS, fromOutside, overdue,
  parseCommitments, parseRequest, plan,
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

  test("a re-date never moves the asked day, whoever it names, also past a step that named nobody", () => {
    const again = (redates: string, o = {}, outside = {}) => wait({ redates, reason: "no word yet", ...o }, outside);
    for (const moved of [{ since: "2026-12-19" }, { since: "2026-12-14" }, { name: "County office", senders: ["@county.example"], since: "2026-12-18" }]) {
      const why = run([again("K1", { due: "2026-12-27" }, moved)], waiting()).reason;
      expect(why).toContain("K1 says they were asked on 2026-12-15");
      expect(why).toContain("fresh commitment");
    }
    // The same day is kept, whatever name or senders the re-date gives.
    for (const same of [{}, { name: "County office", senders: ["@county.example"] }]) expect(run([again("K1", {}, same)], waiting()).state).toBe("ok");
    const plain = waiting(wait(), again("K1", { outside: undefined, due: "2026-12-22" }));
    for (const since of ["2026-12-19", "2026-12-14"]) expect(run([again("K2", { due: "2026-12-27" }, { since })], plain).reason).toContain("K1 says");
    expect(run([again("K2")], plain).state).toBe("ok");
    // A genuinely new party is a fresh commit, beside the first.
    expect(run([wait({}, { name: "County office", senders: ["@county.example"], since: "2026-12-19" })], waiting()).state).toBe("ok");
  });

  test("refused: asked on a day to come, his own answer as the step, a field it can't hold, no sender", () => {
    expect(run([wait({}, { since: "2026-12-20" })]).reason).toContain("still to come");
    expect(run([wait({ waits: "owner", step: { type: "owner-answer", text: "x", question: "Q1" } })]).reason).toContain("waits assistant");
    expect(run([wait({}, { sender: "x" })]).reason).toContain("can't hold (sender)");
    for (const bad of [{ senders: [] }, { senders: ["Desk <desk@clinic.example>"] }, { senders: ["@example"] }, { name: " " }, { name: "a|b" }, { since: "2026-02-30" }, { thread: "a b" }])
      expect(run([wait({}, bad)])).toMatchObject({ state: "parse" });
    expect(run([wait({ outside: null })])).toMatchObject({ state: "parse" });
  });

  test("the shared host list has no empty entry: an ordinary domain isn't shared, one from each line is", () => {
    expect(SHARED_HOSTS).not.toContain("");
    expect(run([wait({}, { senders: ["@office.example"] })]).state).toBe("ok");
    expect(fromOutside("anyone@office.example", { ...CLINIC, senders: ["@office.example"] })).toBe(true);
    for (const h of ["gmail.com", "att.net", "centurylink.net", "groups.io"]) {
      expect(SHARED_HOSTS).toContain(h);
      expect(run([wait({}, { senders: [`@${h}`] })]).reason).toContain("exact address");
      expect(fromOutside(`x@${h}`, { ...CLINIC, senders: [`@${h}`] })).toBe(false);
    }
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

  test("answers its own wait and that wait's re-dates; a re-date carries the replies it replaces", () => {
    const two = waiting(wait(), wait({ redates: "K1", reason: "no word yet" }));
    expect(after(run([reply()], two)).s.list.map((c) => c.replies?.length)).toEqual([1, 1]);
    // One mail on the first, then a re-date that carries it, then another mail: on both.
    const next = after(run([wait({ redates: "K1", reason: "no word yet" }), reply({ message: "m-2" })], after(run([reply()], waiting())).text)).s;
    expect(next.list.map((c) => c.replies!.map((r) => r.message))).toEqual([["m-1", "m-2"], ["m-1", "m-2"]]);
  });

  test("a mail is recorded once in the whole store: a replay after a re-date, another sender, the other id form", () => {
    const k1 = after(run([reply()], waiting())).text;
    const k2 = after(run([wait({ redates: "K1", reason: "no word yet" })], k1)).text;
    expect(parseCommitments(k2)!.list[1].replies!.map((r) => r.message)).toEqual(["m-1"]);
    expect(run([reply({ commitment: "K2" })], k2).reason).toContain("already recorded");
    // The same id from another sender on another wait (another item's) is refused.
    const other = after(run([{ ...wait({}, { name: "County office", senders: ["@county.example"] }), item: "P11" }], k1)).text;
    expect(run([reply({ item: "P11", from: "clerk@county.example" })], other).reason).toContain("from another sender or time");
    expect(run([reply({ item: "P11", from: "clerk@county.example", message: "m-9" })], other).state).toBe("ok");
    // Both id forms are one mail, stored bare.
    const bracketed = after(run([reply({ message: " <abc@mail.example> " })], waiting())).text;
    expect(parseCommitments(bracketed)!.list[0].replies![0].message).toBe("abc@mail.example");
    expect(run([reply({ message: "abc@mail.example" })], bracketed).reason).toContain("already recorded");
    const bare = after(run([reply({ message: "abc@mail.example" })], waiting())).text;
    expect(run([reply({ message: "<abc@mail.example>" })], bare).reason).toContain("already recorded");
  });

  test("where two waits could match, it names the one it answers and marks only that one", () => {
    const two = waiting(wait(), wait({ step: { ...STEP, text: "the lab result" } }, { name: "Example Lab", senders: ["@office.example"] }));
    expect(run([reply({ from: "nurse@office.example" })], two).reason).toMatch(/name the commitment it answers \(P33 K1, P33 K2\)/);
    const s = after(run([reply({ from: "nurse@office.example", commitment: "K2" })], two)).s;
    expect(s.list.map((c) => c.replies?.length ?? 0)).toEqual([0, 1]);
    // One that only one wait lists may stay implicit.
    expect(after(run([reply()], two)).s.list.map((c) => c.replies?.length ?? 0)).toEqual([1, 0]);
    expect(run([reply({ commitment: "K9" })], two).reason).toContain("K9 isn't an open wait");
    expect(run([reply({ commitment: "k1" })], two)).toMatchObject({ state: "parse" });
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
      { outside: CLINIC, replies: [{ ...r, logged: "x" }] }, { outside: CLINIC, replies: [{ ...r, message: undefined }] }, { outside: CLINIC, replies: Array(READ_REPLIES + 1).fill(r) }]) expect(parseCommitments(text(c))).toBeNull();
  });

  test("the reader's limits stand apart from the op's: what the op refuses now still reads", () => {
    const old = { id: "K1", item: "P33", step: STEP, due: "2026-12-22", waits: "assistant", class: "assistant", made: "2026-12-15T14:00:00.000Z", by: "cain", state: "outstanding" };
    const text = (outside: object, replies?: object[]) => JSON.stringify({ format: 1, next: 2, list: [{ ...old, outside: { ...CLINIC, ...outside }, ...(replies ? { replies } : {}) }] });
    const r = { from: "Someone <x@y>", at: "2026-12-18T09:00:00-05:00", logged: "2026-12-19", message: "a b c" };
    const loose = { name: "n".repeat(READ_TEXT), senders: [...Array.from({ length: READ_SENDERS - 1 }, (_, i) => `d${i}@clinic.example`), "@gmail.com"], thread: "t t" };
    expect(READ_TEXT).toBeGreaterThan(MAX_ADDRESS);
    expect(READ_SENDERS).toBeGreaterThan(MAX_SENDERS);
    expect(READ_REPLIES).toBeGreaterThan(MAX_REPLIES);
    expect(parseCommitments(text(loose, Array(MAX_REPLIES + 1).fill(r)))).not.toBeNull();
    expect(run([wait({}, loose)])).toMatchObject({ state: "parse" });
    for (const past of [{ name: "n".repeat(READ_TEXT + 1) }, { senders: Array(READ_SENDERS + 1).fill("a@b.example") }, { thread: 1 }])
      expect(parseCommitments(text(past))).toBeNull();
  });

  test("a malformed reply of each kind is set aside, not the store: the rest still count", () => {
    const old = { id: "K1", item: "P33", step: STEP, due: "2026-12-18", waits: "assistant", class: "assistant", made: "2026-12-15T14:00:00.000Z", by: "cain", state: "outstanding" };
    const r = (o: object) => ({ from: "desk@clinic.example", at: "2026-12-17T14:00:00.000Z", logged: "2026-12-17T15:00:00.000Z", message: "m-good", ...o });
    const bad = [r({ message: "m-twice" }), r({ message: "<m-twice>", at: "2026-12-17T16:00:00.000Z" }), r({ message: "m-stranger", from: "x@other.example" }),
      r({ message: "m-early", at: "2026-12-10T14:00:00.000Z" })];
    const store = (replies: object[]) => parseCommitments(JSON.stringify({ format: 1, next: 2, list: [{ ...old, outside: CLINIC, replies }] }));
    const later = new Date("2026-12-31T15:00:00Z");
    expect(overdue(store(bad)!, later).list[0].outside).toEqual({ name: "Example Clinic", since: "2026-12-15", setAside: 4 });
    expect(overdue(store([...bad, r({})])!, later).list[0].outside).toEqual({ name: "Example Clinic", since: "2026-12-15", replied: "2026-12-17", logged: "2026-12-17", late: false, setAside: 4 });
    // Each alone, beside a good one.
    for (const b of bad.slice(2)) expect(overdue(store([b, r({})])!, later).list[0].outside).toMatchObject({ replied: "2026-12-17", setAside: 1 });
  });
});

describe("late is counted the way overdue is", () => {
  test("late by the later of arrival and record; the record's day is shown", () => {
    const s = (t: string) => parseCommitments(t)!, later = new Date("2026-12-31T15:00:00Z");
    // It arrived in time but was only recorded after the date: late.
    const slow = after(run([reply({ at: "2026-12-28T14:00:00Z" })], waiting(), { at: later })).text;
    expect(overdue(s(slow), later).list[0].outside).toMatchObject({ replied: "2026-12-28", logged: "2026-12-31", late: true });
  });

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
    expect(lines()).toBe("overdue: 1\nK1 P33 due 2026-12-18, 2 days over (assistant): a date for the visit [Example Clinic replied 2026-12-20 (logged 2026-12-20), late: act on it]");
    expect(parseCommitments(r.upstream(COMMITMENTS_PATH))!.list[0]).toMatchObject({ state: "outstanding", replies: [{ logged: day(20).toISOString() }] });
  }, 120_000);
});
