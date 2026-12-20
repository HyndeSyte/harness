// Waiting on a third party in the record keeper (docs/design/nothing-stalls.md, section 3, with the
// follow-ups of its last review). Each test names the rule it holds. Fixtures are neutral: Party A at
// example.com.
import { describe, expect, test } from "bun:test";
import { COMMITMENTS_PATH, PENDING_PATH, overdue, parseRequest, plan, type Commitments, type LinkRecords, type Tree } from "../rootfs/opt/cain/record/core.ts";
import { ANSWER, APPROVE, AUTO, DROP, SEEN, SEND_ANYWAY, collapsed, flagLate, fromParty, holding, parseMail, seedParty, sendStep,
  type Dependency, type Mail, type MailLog } from "../rootfs/opt/cain/record/waiting.ts";
import { blobSha } from "../rootfs/opt/cain/record/main.ts";
import { A, PENDING } from "./rig.ts";

const AT = new Date("2026-12-19T15:00:00Z"), T1 = new Date("2026-12-19T15:10:00Z"), T2 = new Date("2026-12-19T15:30:00Z");
const POSTED = Date.parse("2026-12-19T15:05:00Z"), LATER = Date.parse("2026-12-19T15:20:00Z");
const TAP = (n: number) => `13123456789012345${60 + n}`;
type Files = Record<string, string>;
const tree = (files: Files): Tree => ({ read: (p) => files[p] ?? null, sha: (p) => (p in files ? blobSha(files[p]) : null) });
const out = (o: Partial<Mail> = {}): Mail => ({ id: "req", thread: "t1", dir: "out", from: "owner@example.org", to: ["Party A <a@example.com>"],
  at: "2026-12-18T15:00:00Z", logged: "2026-12-18T15:00:05Z", subject: "Quote for the fence repair", approved: "ok", ...o });
const inb = (id: string, o: Partial<Mail> = {}): Mail => ({ id, thread: "t1", dir: "in", from: "a@example.com", at: "2026-12-19T12:00:00Z", logged: "2026-12-19T12:00:05Z", ...o });
const log = (messages: Mail[], at = AT): MailLog => ({ pulled: at.toISOString(), messages: [out(), ...messages], drafts: { d1: "h1" } });
const ask = (question: string, label: string, o: Record<string, unknown> = {}) => ({ kind: "ask", item: "P33", question, outcome: "answered", label, posted: POSTED, ...o });
type Opts = { mail?: MailLog; link?: Record<string, unknown>; at?: Date; from?: string };
function run(ops: any[], f: Files, o: Opts = {}) {
  const p = parseRequest(JSON.stringify({ id: "req-wait-1", from: o.from ?? "cain", kind: "change", summary: "s", ops }));
  if (p.error) return { state: "parse", reason: p.error } as any;
  return plan(p.req!, tree(f), { at: o.at ?? AT, tz: "America/New_York", link: o.link ? ({ messages: o.link } as LinkRecords) : null, mail: o.mail === undefined ? log([]) : o.mail }) as any;
}
function go(ops: any[], f: Files, o: Opts = {}): Files {
  const p = run(ops, f, o);
  if (p.state !== "ok") throw new Error(`${p.state}: ${p.reason}`);
  return { ...f, [COMMITMENTS_PATH]: p.writes.get(COMMITMENTS_PATH) };
}
const S = (f: Files): Commitments => JSON.parse(f[COMMITMENTS_PATH]);
const D = (f: Files): Dependency => S(f).deps![0];
const base: Files = { [PENDING_PATH]: PENDING };
const hand = { op: "hand", item: "P33", party: "Party A", request: "req", chase: "2026-12-26" };
const replies = { op: "replies", item: "P33", dep: "D1" };
const tap = (n: number) => ({ op: "tap", item: "P33", dep: "D1", message: TAP(n) });
const handed = (mail?: MailLog) => go([hand], base, { mail });
// Handed, a nudge asked, and his Approve tap on it: the send commitment is K2.
const asked = (mail: MailLog = log([])) => go([{ op: "nudge", item: "P33", dep: "D1", draft: "d1" }], handed(mail), { mail });
const approved = (mail: MailLog = log([])) => go([tap(1)], asked(mail), { mail, at: T1, link: { [TAP(1)]: ask("D1.1", APPROVE) } });
const io = (mail: () => MailLog, sent: string[] = [], send = true) => ({ pull: mail,
  send: (draft: string, hash: string, still: (m: Mail[]) => boolean) => (send && still(mail()!.messages) ? (sent.push(draft), { id: "sent1", at: T1.toISOString() }) : null) });

describe("who counts as the party", () => {
  const d = D(handed());
  test("the known addresses and the domain come from the request's recipients in the mail log", () => {
    expect(d).toMatchObject({ party: "Party A", addresses: ["a@example.com"], domain: "example.com", request: "req", thread: "t1", version: 1, state: "outstanding" });
  });
  test("in the thread whoever sent it; a known address or the party's domain, in the thread or not; never mail from before the request", () => {
    expect(fromParty(inb("m1", { from: "desk@tickets.example.net" }), d)).toBe(true);
    expect(fromParty(inb("m2", { thread: "t9", from: "B <b@example.com>" }), d)).toBe(true);
    expect(fromParty(inb("m3", { thread: "t9", from: "x@other.example" }), d)).toBe(false);
    expect(fromParty(inb("m4", { at: "2026-12-17T10:00:00Z" }), d)).toBe(false);
    expect(fromParty(out({ id: "m5", at: "2026-12-19T10:00:00Z" }), d)).toBe(false);
  });
  test("a shared or freemail domain matches by exact address only", () => {
    expect(seedParty(out({ to: ["a@gmail.com"] }))).toEqual({ addresses: ["a@gmail.com"] });
    expect(seedParty(out({ to: ["help@acme.zendesk.com"] })).domain).toBeUndefined();
    const g = D(handed(log([]) && { pulled: AT.toISOString(), messages: [out({ to: ["a@gmail.com"] })] }));
    expect(fromParty(inb("m1", { thread: "t9", from: "a@gmail.com" }), g)).toBe(true);
    expect(fromParty(inb("m2", { thread: "t9", from: "stranger@gmail.com" }), g)).toBe(false);
  });
  test("an off-thread ticket reply that cites the request counts, and holds", () => {
    const byRef = inb("m1", { thread: "t9", from: "desk@tickets.example.net", refs: ["req"] });
    const bySubject = inb("m2", { thread: "t9", from: "desk@tickets.example.net", subject: "RE: [Ticket 4411] Quote for the fence repair" });
    expect(fromParty(byRef, d) && fromParty(bySubject, d)).toBe(true);
    expect(holding([byRef], d).map((m) => m.id)).toEqual(["m1"]);
  });
  test("a mail log that isn't one is unreadable, never empty", () => {
    expect(parseMail("{}")).toBeNull();
    expect(parseMail(JSON.stringify({ pulled: "x", messages: [{ id: "a" }] }))).toBeNull();
    expect(parseMail(JSON.stringify(log([inb("m1")])))?.messages.length).toBe(2);
  });
});

describe("handing an item to a third party", () => {
  test("it needs the mail log's record of the approved message that asked them", () => {
    expect(run([hand], base, { mail: null })).toMatchObject({ state: "conflict" });
    expect(run([{ ...hand, request: "nope" }], base).reason).toContain("sent on his approval");
    expect(run([hand], base, { mail: { pulled: AT.toISOString(), messages: [out({ approved: undefined })] } }).reason).toContain("sent on his approval");
    expect(run([hand], base, { from: A })).toMatchObject({ state: "refused" });
    expect(run([{ ...hand, chase: "2027-01-03" }], base).reason).toContain("14 days");
  });
  test("the chase is the assistant's own commitment, and a missed commitment carries across with its class", () => {
    const missed = { id: "K1", item: "P33", step: { type: "outcome-recorded", text: "x" }, due: "2026-12-10", waits: "owner", class: "owner", made: "2026-12-01T00:00:00Z", by: "cain", state: "outstanding" };
    const s = S(go([hand], { ...base, [COMMITMENTS_PATH]: JSON.stringify({ format: 1, next: 2, list: [missed] }) }));
    expect(s.list[0]).toEqual(missed as any);
    expect(s.list[1]).toMatchObject({ id: "K2", step: { type: "chase", dep: "D1" }, due: "2026-12-26", waits: "assistant", class: "assistant", by: "keeper" });
    expect(overdue(s, AT).list.map((c) => c.id)).toEqual(["K1"]);
  });
  test("a chase is kept by the link's record of the ask to approve a nudge, with the keeper's own check, and names the next", () => {
    const f = asked(), link = { [TAP(2)]: ask("D1.1", "", { outcome: "open" }) };
    const keep = (o = {}) => ({ op: "keep", item: "P33", commitment: "K1", evidence: { type: "ask-sent", message: TAP(2) }, next: "2026-12-30", ...o });
    expect(run([keep({ next: undefined })], f, { link }).reason).toContain("next chase");
    expect(run([keep()], f, { link: { [TAP(2)]: ask("Q1", "") } }).reason).toContain("no ask to approve a nudge");
    expect(run([keep()], f, { link: { [TAP(2)]: ask("D1.1", "", { posted: POSTED - 3_600_000 }) } })).toMatchObject({ state: "rejected" });
    const s = S(go([keep()], f, { link, at: T1 }));
    expect(s.list[0].kept!.evidence).toMatchObject({ type: "ask-sent", check: { at: T1.toISOString(), replies: 0, nudge: "asked" } });
    expect(s.list[1]).toMatchObject({ id: "K2", step: { type: "chase", dep: "D1" }, due: "2026-12-30", state: "outstanding" });
  });
});

describe("a nudge goes only on his tap", () => {
  test("one live nudge per request, asked once and charged once", () => {
    const f = asked();
    expect(D(f).nudge).toMatchObject({ id: "D1.N1", draft: "d1", hash: "h1", state: "asked", snap: "D1.1" });
    expect(run([{ op: "nudge", item: "P33", dep: "D1", draft: "d1" }], f).reason).toContain("already has a live nudge");
    expect(run([{ op: "nudge", item: "P33", dep: "D1", draft: "d9" }], handed()).reason).toContain("no draft");
    expect(S(f).charges).toEqual([{ key: "D1.N1", day: "2026-12-19" }]);
    expect(sendStep(S(f), "D1", io(() => log([])), T1).state).toBe("refused");       // not approved: never sent
  });
  test("his Approve tap acknowledges exactly the messages shown and makes the send its own commitment, due the next day", () => {
    const mail = log([inb("m1"), inb("m2", { auto: ["auto-replied"] })]);
    expect(D(asked(mail)).snaps["D1.1"]).toMatchObject({ kind: "approval", shown: ["m1", "m2"], collapsed: [] });   // automatic mail shown expanded
    const f = approved(mail);
    expect(D(f)).toMatchObject({ acked: ["m1", "m2"], nudge: { state: "approved", commitment: "K2" } });
    expect(S(f).list[1]).toMatchObject({ step: { type: "nudge-send", dep: "D1" }, due: "2026-12-20", class: "assistant" });
    expect(run([tap(1)], f, { mail, at: T1, link: { [TAP(1)]: ask("D1.1", APPROVE) } }).reason).toContain("already counted");
  });
  test("a tap is the link's record of his tap on the keeper's own ask: not words, not another item's, not an older ask", () => {
    const f = asked(), t = (m: unknown) => run([tap(1)], f, { at: T1, link: m ? { [TAP(1)]: m } : {} });
    expect(run([tap(1)], f, { at: T1 })).toMatchObject({ state: "conflict" });
    expect(t(null).reason).toContain("no ask");
    expect(t(ask("D1.1", APPROVE, { item: "P11" })).reason).toContain("no ask");
    expect(t(ask("D1.7", APPROVE)).reason).toContain("isn't one the keeper made");
    expect(t(ask("D1.1", APPROVE, { words: true })).reason).toContain("no tap");
    expect(t(ask("D1.1", APPROVE, { posted: Date.parse("2026-12-19T14:00:00Z") })).reason).toContain("before");
    expect(t(ask("D1.1", "Yes")).reason).toContain("no waiting request offers");
  });
  test("a mismatched tap is never applied: it is recorded, shown again as the same ask, and charged once", () => {
    const mail = log([inb("m1")]);
    const f = go([tap(1)], asked(mail), { mail, at: T1, link: { [TAP(1)]: ask("D1.1", SEND_ANYWAY) } });
    expect(D(f)).toMatchObject({ acked: [], mismatch: { tap: TAP(1) }, nudge: { state: "asked", snap: "D1.2" } });
    expect(S(f).list.length).toBe(1);
    expect(S(f).charges!.length).toBe(1);
    // The old ask no longer approves; a new tap on the ask shown again does.
    const stale = go([tap(2)], f, { mail, at: T1, link: { [TAP(2)]: ask("D1.1", APPROVE) } });
    expect(D(stale).nudge).toMatchObject({ state: "asked", snap: "D1.3" });
    expect(D(go([tap(3)], stale, { mail, at: T2, link: { [TAP(3)]: ask("D1.3", APPROVE, { posted: LATER }) } })).nudge!.state).toBe("approved");
  });
  test("drop this nudge: his tap releases the send, the request and its chase stay, and a new nudge can be asked", () => {
    const s = S(go([tap(2)], approved(), { at: T1, link: { [TAP(2)]: ask("D1.1", DROP) } }));
    expect(s.list.map((c) => c.state)).toEqual(["outstanding", "released"]);
    expect(s.deps![0]).toMatchObject({ state: "outstanding", past: [{ state: "dropped" }] });
    expect(s.deps![0].nudge).toBeUndefined();
  });
});

describe("the recheck and the send", () => {
  test("it pulls mail fresh, sends the approved draft, and the send is kept only by the mail log's record of it", () => {
    const f = approved(), s = S(f), sent: string[] = [];
    expect(sendStep(s, "D1", io(() => log([], T1), sent), T1)).toEqual({ state: "sent", why: "sent1" });
    expect(sent).toEqual(["d1"]);
    expect(s.deps![0]).toMatchObject({ version: 2, past: [{ state: "sent", sent: { message: "sent1", acked: [] } }] });
    const after = { ...f, [COMMITMENTS_PATH]: JSON.stringify(s) }, done = out({ id: "sent1", draft: "d1", at: T1.toISOString(), approved: undefined });
    const keep = (message: string) => ({ op: "keep", item: "P33", commitment: "K2", evidence: { type: "message-sent", message } });
    expect(run([keep("req")], after, { mail: log([done]), at: T1 }).reason).toContain("no record");
    expect(run([keep("sent1")], after, { mail: log([{ ...done, draft: "d2" }]), at: T1 }).reason).toContain("no record");
    expect(S(go([keep("sent1")], after, { mail: log([done]), at: T1 })).list[1]).toMatchObject({ state: "kept", kept: { evidence: { type: "message-sent", message: "sent1" } } });
  });
  test("a failed or stale pull holds; a changed draft goes back to him for a new approval", () => {
    for (const pull of [() => null, () => log([], AT)]) {
      const s = S(approved()), sent: string[] = [];
      expect(sendStep(s, "D1", io(pull as () => MailLog, sent), new Date("2026-12-19T16:00:00Z"))).toMatchObject({ state: "held", why: expect.stringContaining("fresh mail") });
      expect(sent).toEqual([]);
    }
    const s = S(approved());
    expect(sendStep(s, "D1", io(() => ({ ...log([], T1)!, drafts: { d1: "h2" } })), T1).state).toBe("held");
    expect(s.deps![0].nudge).toMatchObject({ state: "asked", hash: "h2", snap: "D1.2" });
    expect(s.charges!.length).toBe(1);
  });
  test("every unacknowledged message from the party holds it, automatic or not; the hold waits on him and is charged once a day", () => {
    const s = S(approved()), sent: string[] = [], late = [inb("m1", { thread: "t9", auto: ["auto-replied"], weak: true })];
    expect(collapsed(late[0])).toBe(true);
    expect(sendStep(s, "D1", io(() => log(late, T1), sent), T1).state).toBe("held");
    expect(sent).toEqual([]);
    expect(s.deps![0]).toMatchObject({ nudge: { state: "held", snap: "D1.2" }, snaps: { "D1.2": { kind: "hold", shown: ["m1"] } } });
    expect(s.list[1].held).toBeDefined();
    expect(overdue(s, new Date("2026-12-25T15:00:00Z")).list.map((c) => c.id)).toEqual([]);      // held: out of the overdue count
    // Send anyway acknowledges the ids shown; a new message holds again, the same day: not charged again.
    const f = go([tap(2)], { ...base, [COMMITMENTS_PATH]: JSON.stringify(s) }, { mail: log(late, T1), at: T2, link: { [TAP(2)]: ask("D1.2", SEND_ANYWAY, { posted: LATER }) } });
    const s2 = S(f);
    expect(s2.deps![0]).toMatchObject({ acked: ["m1"], nudge: { state: "approved" } });
    expect(s2.list[1].held).toBeUndefined();
    expect(sendStep(s2, "D1", io(() => log([...late, inb("m2")], T1), sent), T1).state).toBe("held");
    expect(s2.charges!.filter((c) => c.key === "hold:K2")).toEqual([{ key: "hold:K2", day: "2026-12-19" }]);
    expect(sendStep(S(f), "D1", io(() => log(late, T1), sent), T1).state).toBe("sent");
  });
  test("mail that keeps arriving during the send holds it after three tries", () => {
    const s = S(approved());
    expect(sendStep(s, "D1", io(() => log([], T1), [], false), T1)).toMatchObject({ state: "held", why: expect.stringContaining("kept arriving") });
    expect(s.deps![0].version).toBe(1);
  });
  test("his marked sender stops holding only off the thread, logged after the mark, with Auto-Submitted auto-*", () => {
    const from = "noreply@example.com", after = { thread: "t9", from, logged: "2026-12-19T15:20:00Z" };
    const mail = log([inb("m0", { thread: "t9", from })]);
    const f = go([tap(2)], go([replies], handed(mail), { mail }), { mail, at: T1, link: { [TAP(2)]: ask("D1.1", AUTO, { sender: from }) } });
    const d = D(f);
    expect(d.automatic).toEqual([{ address: from, at: T1.toISOString() }]);
    expect(holding([inb("m1", { ...after, auto: ["auto-generated"] })], d)).toEqual([]);
    for (const m of [inb("m2", after), inb("m3", { ...after, auto: ["no"] }), inb("m4", { ...after, auto: ["auto-replied", "no"] }),
      inb("m5", { ...after, auto: ["auto-replied"], thread: "t1" }), inb("m6", { ...after, auto: ["auto-replied"], logged: "2026-12-19T15:05:00Z" })])
      expect(holding([m], d).length).toBe(1);
  });
  test("a reply logged late, with an arrival before the send, flags the nudge; mail exempt at that send does not", () => {
    const s = S(approved());
    sendStep(s, "D1", io(() => log([], T1)), T1);
    expect(flagLate(s, log([inb("m1", { at: "2026-12-19T15:09:00Z", logged: "2026-12-19T19:00:00Z" }), inb("m2", { at: "2026-12-19T15:30:00Z" })])!.messages)).toBe(true);
    expect(s.deps![0].past[0].sent!.late).toEqual(["m1"]);
    expect(flagLate(s, log([inb("m1", { at: "2026-12-19T15:09:00Z" })])!.messages)).toBe(false);
  });
});

describe("no reply ends anything by itself", () => {
  const outsider = inb("m1", { from: "cc@other.example" }), plain = inb("m2", { thread: "t9" }), auto = inb("m3", { thread: "t9", weak: true });
  const mail = log([outsider, plain, auto]);
  const shown = go([replies], handed(mail), { mail });
  const listed = (label: string, o = {}) => go([tap(2)], shown, { mail, at: T1, link: { [TAP(2)]: ask("D1.1", label, o) } });
  test("the reply list folds automatic mail; Seen acknowledges the batch minus his exclusions and ends nothing", () => {
    const d = D(listed(SEEN, { excluded: ["m2"] }));
    expect(d.snaps["D1.1"]).toMatchObject({ kind: "list", shown: ["m1", "m2"], collapsed: ["m3"] });
    expect(d).toMatchObject({ state: "outstanding", acked: ["m1"] });
    expect(holding(mail!.messages, d).map((m) => m.id)).toEqual(["m2", "m3"]);
    expect(D(listed(SEEN, { excluded: ["m9"] }))).toMatchObject({ acked: [], mismatch: { tap: TAP(2) } });
  });
  test("an outsider in the thread joins the known addresses only on his tap on its message", () => {
    expect(D(handed(mail)).addresses).toEqual(["a@example.com"]);
    expect(D(listed(SEEN)).addresses).toEqual(["a@example.com", "cc@other.example"]);
  });
  test("this is the answer ends the dependency and keeps its chase, in an edit that names the next commitment", () => {
    const o = { mail, at: T1, link: { [TAP(2)]: ask("D1.1", ANSWER, { reply: "m1" }) } };
    expect(run([tap(2)], shown, o).reason).toContain("no outstanding commitment");
    const s = S(go([tap(2), { op: "commit", item: "P33", step: { type: "outcome-recorded", text: "book the repair" }, due: "2026-12-22", waits: "assistant" }], shown, o));
    expect(s.deps![0]).toMatchObject({ state: "ended", ended: { how: "answer", reply: "m1" } });
    expect(s.list[0]).toMatchObject({ state: "kept", kept: { evidence: { type: "answer", message: TAP(2), reply: "m1" } } });
    expect(run([tap(3)], { ...base, [COMMITMENTS_PATH]: JSON.stringify(s) }, { mail, at: T1, link: { [TAP(3)]: ask("D1.1", SEEN) } }).reason).toContain("has ended");
  });
  test("his Release tap on the chase ends the dependency and drops a pending nudge; the keeper asks for the next step", () => {
    const s = S(go([{ op: "commit-release", item: "P33", commitment: "K1", tap: TAP(4) }], approved(), { at: T1, link: { [TAP(4)]: ask("K1", "Release it") } }));
    expect(s.deps![0]).toMatchObject({ state: "ended", ended: { how: "release" }, past: [{ state: "dropped" }] });
    expect(s.list.map((c) => [c.step.type, c.state])).toEqual([["chase", "released"], ["nudge-send", "released"], ["next-named", "outstanding"]]);
  });
});
