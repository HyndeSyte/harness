// Waiting on a third party in the record keeper (docs/design/nothing-stalls.md, section 3, with the
// follow-ups of its last review). Each test names the rule it holds. Fixtures are neutral: Party A at
// example.com.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { COMMITMENTS_PATH, PENDING_PATH, overdue, parseCommitments, parseRequest, plan, type Commitments, type LinkRecords, type Tree } from "../rootfs/opt/cain/record/core.ts";
import { ANSWER, APPROVE, AUTO, DROP, HUMAN, SEEN, SEND_ANYWAY, askText, collapsed, envelopeOf, excerpt, flagLate, fromParty, holding, parseMail, seal, seedParty, sendStep,
  type Dependency, type Envelope, type Mail, type MailLog, type SendIo } from "../rootfs/opt/cain/record/waiting.ts";
import { askTextLine, blobSha, cycle, mailRecords } from "../rootfs/opt/cain/record/main.ts";
import { A, PENDING, rig, sh } from "./rig.ts";

const AT = new Date("2026-12-19T15:00:00Z"), T1 = new Date("2026-12-19T15:10:00Z"), T2 = new Date("2026-12-19T15:30:00Z");
const POSTED = Date.parse("2026-12-19T15:05:00Z"), LATER = Date.parse("2026-12-19T15:20:00Z");
const TAP = (n: number) => `13123456789012345${60 + n}`;
type Files = Record<string, string>;
const tree = (files: Files): Tree => ({ read: (p) => files[p] ?? null, sha: (p) => (p in files ? blobSha(files[p]) : null) });
const out = (o: Partial<Mail> = {}): Mail => ({ id: "req", thread: "t1", dir: "out", from: "owner@example.org", to: ["Party A <a@example.com>"],
  at: "2026-12-18T15:00:00Z", logged: "2026-12-18T15:00:05Z", subject: "Quote for the fence repair", approved: "ok", ...o });
const inb = (id: string, o: Partial<Mail> = {}): Mail => ({ id, thread: "t1", dir: "in", from: "a@example.com", at: "2026-12-19T12:00:00Z", logged: "2026-12-19T12:00:05Z", ...o });
const ENV: Envelope = { to: ["a@example.com"], cc: [], subject: "Re: Quote for the fence repair" };
const log = (messages: Mail[], at = AT, env: Envelope = ENV): MailLog => ({ pulled: at.toISOString(), messages: [out(), ...messages], drafts: { d1: "h1" }, envelopes: { d1: env } });
// The link's record of his tap on an ask: its words and buttons are filled in by run() from the keeper's own
// rendering of that snapshot, unless the test gives them (q).
const ask = (question: string, label: string, o: Record<string, unknown> = {}) => ({ kind: "ask", item: "P33", question, outcome: "answered", label,
  posted: POSTED, off: (typeof o.posted === "number" ? o.posted : POSTED) + 60_000, ...(label === SEEN ? { excluded: [] } : {}), ...o });
// What the link records of an ask posted with exactly the keeper's words and buttons for that snapshot.
const rendered = (f: Files, question: string) => {
  const d = f[COMMITMENTS_PATH] ? S(f).deps?.find((x) => Object.hasOwn(x.snaps, question)) : undefined, r = d && askText(d, question);
  return r ? { q: { q: excerpt(r.text), options: r.options, used: true }, labels: r.options } : {};
};
type Opts = { mail?: MailLog | "missing"; link?: Record<string, unknown>; at?: Date; from?: string };
function run(ops: any[], f: Files, o: Opts = {}) {
  const p = parseRequest(JSON.stringify({ id: "req-wait-1", from: o.from ?? "cain", kind: "change", summary: "s", ops }));
  if (p.error) return { state: "parse", reason: p.error } as any;
  const link = o.link && Object.fromEntries(Object.entries(o.link).map(([k, v]: [string, any]) =>
    [k, v && v.kind === "ask" && !("q" in v) ? { ...rendered(f, v.question), ...v } : v]));
  return plan(p.req!, tree(f), { at: o.at ?? AT, tz: "America/New_York", link: link ? ({ messages: link } as LinkRecords) : null, mail: o.mail === undefined ? log([]) : o.mail }) as any;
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
// The send's I/O: a mail side that sends at most once per idempotency key, and keeps what it sent by key.
const io = (mail: () => MailLog, sent: string[] = [], send = true, o: Partial<SendIo> = {}, keys = new Map<string, { id: string; at: string }>()): SendIo => ({
  pull: mail, save: () => true, lookup: (k) => keys.get(k) ?? null,
  send: (r, still) => {
    if (keys.has(r.key)) return keys.get(r.key)!;
    if (!(send && still(mail()!.messages))) return null;
    sent.push(r.draft);
    keys.set(r.key, { id: "sent1", at: T1.toISOString() });
    return keys.get(r.key)!;
  }, ...o });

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
    expect(run([keep()], f, { link: { [TAP(2)]: ask("Q1", "") } }).reason).toContain("live nudge");
    expect(run([keep()], f, { link: { [TAP(2)]: ask("D1.1", "", { posted: POSTED - 3_600_000 }) } })).toMatchObject({ state: "rejected" });
    const s = S(go([keep()], f, { link, at: T1 }));
    expect(s.list[0].kept!.evidence).toMatchObject({ type: "ask-sent", check: { at: T1.toISOString(), replies: 0, nudge: "asked" } });
    expect(s.list[1]).toMatchObject({ id: "K2", step: { type: "chase", dep: "D1" }, due: "2026-12-30", state: "outstanding" });
  });
  // Fix 5: a chase is kept only by an ask about the live nudge.
  const chaseKeep = (k: string, msg = TAP(2)) => ({ op: "keep", item: "P33", commitment: k, evidence: { type: "ask-sent", message: msg }, next: "2026-12-30" });
  test("a chase is not kept by an ask posted before the snapshot it shows", () => {
    const link = { [TAP(2)]: ask("D1.1", "", { outcome: "open", posted: Date.parse("2026-12-19T14:59:00Z") }) };
    expect(run([chaseKeep("K1")], asked(), { link, at: T1 }).reason).toContain("live nudge");
  });
  test("a chase is not kept by an ask about an obsolete snapshot of the nudge", () => {
    // A mismatched tap shows the reminder's ask again: the nudge's ask is now D1.2, and the D1.1 ask keeps nothing.
    const f = go([tap(1)], asked(), { at: T1, link: { [TAP(1)]: ask("D1.1", APPROVE, { q: { q: "Something else", options: [APPROVE, DROP], used: true } }) } });
    expect(D(f).nudge!.snap).toBe("D1.2");
    expect(run([chaseKeep("K1")], f, { at: T2, link: { [TAP(2)]: ask("D1.1", "", { outcome: "open", posted: LATER }) } }).reason).toContain("live nudge");
    expect(S(go([chaseKeep("K1")], f, { at: T2, link: { [TAP(2)]: ask("D1.2", "", { outcome: "open", posted: LATER }) } })).list[0].state).toBe("kept");
  });
  test("a chase is not kept by an ask about a nudge that no longer waits on him", () => {
    expect(run([chaseKeep("K1")], approved(), { at: T2, link: { [TAP(2)]: ask("D1.1", "", { outcome: "open" }) } }).reason).toContain("live nudge");
  });
  test("one ask keeps at most one chase: a reused ask is refused", () => {
    // Kept once, then the chase it names offered the same ask in the same request.
    const r = run([chaseKeep("K1"), chaseKeep("K2")], asked(), { at: AT, link: { [TAP(2)]: ask("D1.1", "", { outcome: "open" }) } });
    expect(r).toMatchObject({ state: "rejected", reason: expect.stringContaining("already counted (K1)") });
  });
  test("a chase is not kept by an ask whose words differ from the keeper's", () => {
    const link = { [TAP(2)]: ask("D1.1", "", { outcome: "open", q: { q: "Send it?", options: [APPROVE, DROP], used: false }, labels: [APPROVE, DROP] }) };
    expect(run([chaseKeep("K1")], asked(), { link, at: T1 }).reason).toContain("live nudge");
  });
});

describe("a nudge goes only on his tap", () => {
  test("one live nudge per request, asked once and charged once", () => {
    const f = asked();
    expect(D(f).nudge).toMatchObject({ id: "D1.N1", draft: "d1", body: "h1", envelope: ENV, hash: seal("h1", ENV), state: "asked", snap: "D1.1" });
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
  // Fix 1: every tap is bound to what he was shown, the ask's words and buttons as the link recorded them.
  test("a tap with the right question id but different words is not used", () => {
    const mail = log([inb("m1")]), f = asked(mail);
    expect(askText(D(f), "D1.1")).toEqual({ text: "Send the reminder to Party A? It goes to 1 address of theirs, subject \"Re: Quote for the fence repair\". Approving also marks as seen the 1 message from them shown with it.", options: [APPROVE, DROP] });
    const p = run([tap(1)], f, { mail, at: T1, link: { [TAP(1)]: ask("D1.1", APPROVE, { q: { q: "Send the reminder to Party A? Approving also marks as seen the 1 message from them shown with it.", options: [APPROVE, DROP], used: true }, labels: [APPROVE, DROP] }) } });
    expect(p).toMatchObject({ state: "ok", note: "applied: tap not used, that ask's words or buttons differ from what the keeper made for it; show ask D1.2 again" });
    expect(JSON.parse(p.writes.get(COMMITMENTS_PATH)).deps[0]).toMatchObject({ acked: [], nudge: { state: "asked", snap: "D1.2" } });
  });
  test("a tap on an ask with the right words but other buttons, or with no words recorded, is not used", () => {
    const f = asked(), t = (o: Record<string, unknown>) => run([tap(1)], f, { at: T1, link: { [TAP(1)]: ask("D1.1", APPROVE, o) } });
    expect(t({ labels: [APPROVE, "Not now"] }).note).toContain("words or buttons differ");
    expect(t({ q: undefined }).note).toContain("has no words");
    expect(t({ q: { q: "", options: [], used: true } }).note).toContain("has no words");
  });
  // Fix 3: mismatches are never silent and never lost.
  test("a mismatched tap is never applied: it is recorded, shown again as the same ask, and charged once", () => {
    const mail = log([inb("m1")]);
    const f = go([tap(1)], asked(mail), { mail, at: T1, link: { [TAP(1)]: ask("D1.1", APPROVE, { labels: [APPROVE] }) } });
    expect(D(f)).toMatchObject({ acked: [], mismatches: [{ tap: TAP(1), snap: "D1.2" }], nudge: { state: "asked", snap: "D1.2" } });
    expect(D(f).snaps["D1.2"].kind).toBe("approval");
    expect(S(f).list.length).toBe(1);
    expect(S(f).charges!.length).toBe(1);
    // The old ask no longer approves; a new tap on the ask shown again does. The mismatches are kept, in order.
    const stale = go([tap(2)], f, { mail, at: T1, link: { [TAP(2)]: ask("D1.1", APPROVE) } });
    expect(D(stale).nudge).toMatchObject({ state: "asked", snap: "D1.3" });
    expect(D(stale).mismatches.map((x) => [x.tap, x.snap, x.why])).toEqual([[TAP(1), "D1.2", "that ask's words or buttons differ from what the keeper made for it"],
      [TAP(2), "D1.3", "that ask is no longer the reminder's current one"]]);
    expect(D(go([tap(3)], stale, { mail, at: T2, link: { [TAP(3)]: ask("D1.3", APPROVE, { posted: LATER }) } })).nudge!.state).toBe("approved");
  });
  test("drop this nudge: his tap on the current ask cancels the reminder, the request and its chase stay, and a new nudge can be asked", () => {
    const s = S(go([tap(2)], asked(), { at: T1, link: { [TAP(2)]: ask("D1.1", DROP) } }));
    expect(s.list.map((c) => c.state)).toEqual(["outstanding"]);
    expect(s.deps![0]).toMatchObject({ state: "outstanding", past: [{ state: "dropped" }] });
    expect(s.deps![0].nudge).toBeUndefined();
    expect(D(go([{ op: "nudge", item: "P33", dep: "D1", draft: "d1" }], { ...base, [COMMITMENTS_PATH]: JSON.stringify(s) }, { at: T2 })).nudge!.id).toBe("D1.N2");
  });
  // Fix 4: every tap is checked against the snapshot's version and where the request stands now.
  test("drop is not used on an approved nudge: only on the current ask while it waits on him", () => {
    const p = run([tap(2)], approved(), { at: T1, link: { [TAP(2)]: ask("D1.1", DROP) } });
    expect(p.note).toBe("applied: tap not used, that ask is no longer the reminder's current one; nothing waits on his tap now, so nothing is shown again");
    expect(JSON.parse(p.writes.get(COMMITMENTS_PATH)).deps[0].nudge.state).toBe("approved");
  });
  test("stale drop across two nudges: a drop on the first nudge's ask doesn't drop the second", () => {
    const first = go([tap(2)], asked(), { at: T1, link: { [TAP(2)]: ask("D1.1", DROP) } });
    const second = go([{ op: "nudge", item: "P33", dep: "D1", draft: "d1" }], first, { at: T1 });
    expect(D(second).nudge).toMatchObject({ id: "D1.N2", snap: "D1.2" });
    const p = run([tap(3)], second, { at: T2, link: { [TAP(3)]: ask("D1.1", DROP, { posted: LATER }) } });
    expect(JSON.parse(p.writes.get(COMMITMENTS_PATH)).deps[0].nudge).toMatchObject({ id: "D1.N2", state: "asked", snap: "D1.3" });
    expect(p.note).toContain("show ask D1.3 again");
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
    expect(s.deps![0].nudge).toMatchObject({ state: "asked", body: "h2", hash: seal("h2", ENV), snap: "D1.2" });
    expect(s.charges).toEqual([{ key: "D1.N1", day: "2026-12-19" }, { key: "hold:K2", day: "2026-12-19" }]);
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
  test("his marked sender stops holding only off the thread, arrived after the mark, with Auto-Submitted auto-*", () => {
    const from = "noreply@example.com", after = { thread: "t9", from, at: "2026-12-19T15:20:00Z", logged: "2026-12-19T15:20:05Z" };
    const mail = log([inb("m0", { thread: "t9", from })]);
    const f = go([tap(2)], go([replies], handed(mail), { mail }), { mail, at: T1, link: { [TAP(2)]: ask("D1.1", AUTO, { sender: from }) } });
    const d = D(f);
    expect(d.automatic).toEqual([{ address: from, at: "2026-12-19T15:06:00.000Z" }]);   // at his tap's time, as the link recorded it
    expect(holding([inb("m1", { ...after, auto: ["auto-generated"] })], d)).toEqual([]);
    for (const m of [inb("m2", after), inb("m3", { ...after, auto: ["no"] }), inb("m4", { ...after, auto: ["auto-replied", "no"] }),
      inb("m5", { ...after, auto: ["auto-replied"], thread: "t1" }), inb("m6", { ...after, auto: ["auto-replied"], at: "2026-12-19T15:05:00Z" })])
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
    expect(D(listed(SEEN, { excluded: ["m9"] }))).toMatchObject({ acked: [], mismatches: [{ tap: TAP(2), snap: "D1.1" }], list: "D1.1" });   // unchanged: the same list, shown again
  });
  test("an outsider in the thread joins the known addresses only on his tap on its message", () => {
    expect(D(handed(mail)).addresses).toEqual(["a@example.com"]);
    expect(D(listed(SEEN)).addresses).toEqual(["a@example.com", "cc@other.example"]);
  });
  // Fix 6: his answer tap is never refused for leaving the item with nothing outstanding.
  test("a lone answer tap ends the dependency, keeps its chase, and the keeper names the next commitment, as after his release", () => {
    const s = S(go([tap(2)], shown, { mail, at: T1, link: { [TAP(2)]: ask("D1.1", ANSWER, { reply: "m1" }) } }));
    expect(s.deps![0]).toMatchObject({ state: "ended", ended: { how: "answer", reply: "m1" } });
    expect(s.list.map((c) => [c.step.type, c.state, c.due])).toEqual([["chase", "kept", "2026-12-26"], ["next-named", "outstanding", "2026-12-20"]]);
  });
  test("this is the answer ends the dependency and keeps its chase, in an edit that names the next commitment", () => {
    const o = { mail, at: T1, link: { [TAP(2)]: ask("D1.1", ANSWER, { reply: "m1" }) } };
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

describe("a tap that isn't used is never silent", () => {
  const plain = inb("m2", { thread: "t9" }), from = "noreply@example.com", robot = inb("m4", { thread: "t9", from });
  const mail = log([plain, robot]);
  const shown = go([replies], handed(mail), { mail });
  test("a Seen tap with a malformed list of messages left out is a mismatch, never an empty list", () => {
    for (const excluded of [undefined, "m2", [7], null]) {
      const p = run([tap(2)], shown, { mail, at: T1, link: { [TAP(2)]: ask("D1.1", SEEN, { excluded }) } });
      expect(p.note).toContain("tap not used, its list of messages left out");
      expect(JSON.parse(p.writes.get(COMMITMENTS_PATH)).deps[0]).toMatchObject({ acked: [], list: "D1.1", mismatches: [{ tap: TAP(2), snap: "D1.1" }] });
    }
  });
  test("an invalid sender-mark tap is recorded as a mismatch, not only refused", () => {
    for (const o of [{ sender: "stranger@example.org" }, { sender: 42 }, {}]) {
      const d = D(go([tap(2)], shown, { mail, at: T1, link: { [TAP(2)]: ask("D1.1", AUTO, o) } }));
      expect(d).toMatchObject({ automatic: [], mismatches: [{ tap: TAP(2), why: "it names a sender that view didn't show him" }] });
    }
    const d = D(go([tap(2)], shown, { mail, at: T1, link: { [TAP(2)]: ask("D1.1", AUTO, { sender: from, off: undefined }) } }));
    expect(d.mismatches[0].why).toBe("the link has no time for that tap");
  });
  test("an answer tap naming a message the ask didn't show is a mismatch", () => {
    const d = D(go([tap(2)], shown, { mail, at: T1, link: { [TAP(2)]: ask("D1.1", ANSWER, { reply: "m9" }) } }));
    expect(d).toMatchObject({ state: "outstanding", mismatches: [{ why: "it names a message that view didn't show him" }] });
  });
  test("stale Seen: a tap on an older reply list after a newer one is a mismatch, shown again as a reply list", () => {
    const more = log([plain, robot, inb("m6", { thread: "t9", at: "2026-12-19T15:08:00Z" })], T1);
    const newer = go([replies], shown, { mail: more, at: T1 });
    expect(D(newer).list).toBe("D1.2");
    const p = run([tap(2)], newer, { mail: more, at: T2, link: { [TAP(2)]: ask("D1.1", SEEN) } });
    expect(p.note).toBe("applied: tap not used, a newer reply list replaced that one; show ask D1.2 again");
    expect(JSON.parse(p.writes.get(COMMITMENTS_PATH)).deps[0].mismatches).toMatchObject([{ snap: "D1.2" }]);
  });
  test("stale Seen across two nudges: a reply list from before a nudge went is a mismatch", () => {
    // The list D1.1 at request version 1; a nudge is approved and sent, so the request is at version 2.
    const s = S(go([tap(1)], go([{ op: "nudge", item: "P33", dep: "D1", draft: "d1" }], shown, { mail }), { mail, at: T1, link: { [TAP(1)]: ask("D1.2", APPROVE) } }));
    expect(sendStep(s, "D1", io(() => log([plain, robot], T1)), T1).state).toBe("sent");
    const d = D(go([tap(2)], { ...base, [COMMITMENTS_PATH]: JSON.stringify(s) }, { mail, at: T2, link: { [TAP(2)]: ask("D1.1", SEEN) } }));
    expect(d).toMatchObject({ version: 2, mismatches: [{ why: "it was made against an earlier view of this request" }] });
  });
  test("stale answer across two nudges: an answer on the first nudge's hold doesn't end the request once that hold is past", () => {
    const s = S(approved());
    expect(sendStep(s, "D1", io(() => log([plain], T1)), T1).state).toBe("held");            // the hold's ask: D1.2
    const anyway = go([tap(2)], { ...base, [COMMITMENTS_PATH]: JSON.stringify(s) }, { mail: log([plain], T1), at: T2, link: { [TAP(2)]: ask("D1.2", SEND_ANYWAY, { posted: LATER }) } });
    const s2 = S(anyway);
    expect(sendStep(s2, "D1", io(() => log([plain, inb("m5", { thread: "t9" })], T1)), T1).state).toBe("held");   // a new hold: D1.3
    const d = D(go([tap(3)], { ...base, [COMMITMENTS_PATH]: JSON.stringify(s2) }, { mail, at: T2, link: { [TAP(3)]: ask("D1.2", ANSWER, { reply: "m2", posted: LATER + 60_000 }) } }));
    expect(d).toMatchObject({ state: "outstanding", nudge: { state: "held", snap: "D1.4" }, mismatches: [{ why: "that ask is no longer the reminder's current one", snap: "D1.4" }] });
  });
  test("stale marks: a mark applies only when his tap is newer than the last mark change for that sender", () => {
    const at = (n: number) => Date.parse("2026-12-19T15:00:00Z") + n * 60_000;
    const auto = go([tap(2)], shown, { mail, at: T1, link: { [TAP(2)]: ask("D1.1", AUTO, { sender: from, off: at(9) }) } });
    expect(D(auto).marked).toEqual({ [from]: "2026-12-19T15:09:00.000Z" });
    // An older tap on the same list (Mark as human, tapped at 15:07) arrives later: it is not used.
    const older = D(go([tap(3)], auto, { mail, at: T2, link: { [TAP(3)]: ask("D1.1", HUMAN, { sender: from, off: at(7) }) } }));
    expect(older).toMatchObject({ automatic: [{ address: from, at: "2026-12-19T15:09:00.000Z" }], mismatches: [{ why: "his later choice for that sender already stands" }] });
    // A newer one applies, stored at its own time.
    const newer = D(go([tap(3)], auto, { mail, at: T2, link: { [TAP(3)]: ask("D1.1", HUMAN, { sender: from, off: at(12) }) } }));
    expect(newer).toMatchObject({ automatic: [], marked: { [from]: "2026-12-19T15:12:00.000Z" }, mismatches: [] });
  });
  test("stale marks across two nudges: a mark on a reply list from before a nudge went is a mismatch", () => {
    const s = S(go([tap(1)], go([{ op: "nudge", item: "P33", dep: "D1", draft: "d1" }], shown, { mail }), { mail, at: T1, link: { [TAP(1)]: ask("D1.2", APPROVE) } }));
    sendStep(s, "D1", io(() => log([plain, robot], T1)), T1);
    const d = D(go([tap(2)], { ...base, [COMMITMENTS_PATH]: JSON.stringify(s) }, { mail, at: T2, link: { [TAP(2)]: ask("D1.1", AUTO, { sender: from }) } }));
    expect(d).toMatchObject({ automatic: [], mismatches: [{ why: "it was made against an earlier view of this request" }] });
  });
});

describe("senders he acknowledges are learned", () => {
  // Fix 7: Approve and Send anyway learn a new sender in the request's thread, the way Seen does.
  test("an acknowledged new participant in the thread joins the known addresses: an off-thread reply from them then holds", () => {
    const newcomer = inb("m1", { from: "Pat <pat@other.example>" }), mail = log([newcomer]);
    const d = D(approved(mail));
    expect(d.addresses).toEqual(["a@example.com", "pat@other.example"]);
    expect(holding([inb("m7", { thread: "t9", from: "pat@other.example", at: "2026-12-19T15:20:00Z" })], d).map((m) => m.id)).toEqual(["m7"]);
    // Off the thread, a sender he acknowledged by approving is not learned: only the request's own thread teaches.
    const elsewhere = D(approved(log([inb("m1", { thread: "t9", from: "desk@tickets.example.net", refs: ["req"] })])));
    expect(elsewhere.addresses).toEqual(["a@example.com"]);
  });
  test("Send anyway learns the thread's new sender too", () => {
    const s = S(approved()), newcomer = inb("m1", { from: "pat@other.example" });
    sendStep(s, "D1", io(() => log([newcomer], T1)), T1);
    const d = D(go([tap(2)], { ...base, [COMMITMENTS_PATH]: JSON.stringify(s) }, { mail: log([newcomer], T1), at: T2, link: { [TAP(2)]: ask("D1.2", SEND_ANYWAY, { posted: LATER }) } }));
    expect(d.addresses).toContain("pat@other.example");
  });
});

describe("the approved envelope", () => {
  // Fix 2: the recipients (to and cc) and the subject are inside what he approves.
  const nudge = { op: "nudge", item: "P33", dep: "D1", draft: "d1" };
  test("a nudge is refused when any recipient isn't a known address of the party", () => {
    expect(run([nudge], handed(), { mail: log([], AT, { ...ENV, cc: ["friend@other.example"] }) }).reason).toContain("also goes to friend@other.example");
    expect(run([nudge], handed(), { mail: log([], AT, { ...ENV, to: [] }) }).reason).toContain("no recipient");
    // Their own domain counts; a shared domain only by exact address.
    expect(D(go([nudge], handed(), { mail: log([], AT, { ...ENV, cc: ["Billing <billing@example.com>"] }) })).nudge!.envelope.cc).toEqual(["billing@example.com"]);
    const gmail = { pulled: AT.toISOString(), messages: [out({ to: ["a@gmail.com"] })], drafts: { d1: "h1" }, envelopes: { d1: { ...ENV, to: ["a@gmail.com"] } } };
    const g = go([hand], base, { mail: gmail });
    expect(D(go([nudge], g, { mail: gmail })).nudge!.state).toBe("asked");
    expect(run([nudge], g, { mail: { ...gmail, envelopes: { d1: { ...ENV, to: ["a@gmail.com", "b@gmail.com"] } } } }).reason).toContain("b@gmail.com");
  });
  test("the snapshot and the nudge record the envelope inside the hash", () => {
    const d = D(asked());
    expect(d.snaps["D1.1"]).toMatchObject({ envelope: ENV, hash: seal("h1", ENV) });
    expect(seal("h1", ENV)).not.toBe(seal("h1", { ...ENV, subject: "Other" }));
    expect(seal("h1", ENV)).not.toBe(seal("h1", { ...ENV, cc: ["a@example.com"] }));
  });
  test("the send holds on any change of the envelope since his approval, the text unchanged", () => {
    for (const env of [{ ...ENV, cc: ["b@example.com"] }, { ...ENV, subject: "Something else" }, { ...ENV, to: ["b@example.com"] }]) {
      const s = S(approved()), sent: string[] = [];
      expect(sendStep(s, "D1", io(() => log([], T1, env), sent), T1)).toMatchObject({ state: "held", why: "the draft changed since he approved it" });
      expect(sent).toEqual([]);
      expect(s.deps![0].nudge).toMatchObject({ state: "asked", envelope: envelopeOf(env), hash: seal("h1", envelopeOf(env)) });
    }
    // A draft whose envelope the log no longer has holds too.
    const s = S(approved());
    expect(sendStep(s, "D1", io(() => ({ ...log([], T1)!, envelopes: {} })), T1).state).toBe("held");
  });
  test("a tap on an approval made for an earlier envelope is not used", () => {
    const s = S(approved());
    sendStep(s, "D1", io(() => log([], T1, { ...ENV, subject: "Changed" })), T1);              // asked again: D1.2
    const f = { ...base, [COMMITMENTS_PATH]: JSON.stringify(s) };
    expect(run([tap(2)], f, { at: T2, link: { [TAP(2)]: ask("D1.1", APPROVE, { posted: LATER }) } }).note).toContain("tap not used");
    expect(D(go([tap(2)], f, { at: T2, link: { [TAP(2)]: ask("D1.2", APPROVE, { posted: LATER }) } })).nudge!.state).toBe("approved");
  });
  test("the send is kept only when every recipient of the sent message is a party address and the envelope is the approved one", () => {
    const s = S(approved());
    sendStep(s, "D1", io(() => log([], T1)), T1);
    const after = { ...base, [COMMITMENTS_PATH]: JSON.stringify(s) };
    const keep = { op: "keep", item: "P33", commitment: "K2", evidence: { type: "message-sent", message: "sent1" } };
    const done = (o: Partial<Mail>) => log([out({ id: "sent1", draft: "d1", at: T1.toISOString(), approved: undefined, to: ["a@example.com"], ...o })], T1);
    expect(run([keep], after, { mail: done({ cc: ["friend@other.example"] }), at: T1 }).reason).toContain("no record");
    expect(run([keep], after, { mail: done({ to: ["a@example.com", "b@example.com"] }), at: T1 }).reason).toContain("no record");
    expect(S(go([keep], after, { mail: done({}), at: T1 })).list[1].state).toBe("kept");
  });
});

describe("a held send waits on him", () => {
  // Fix 11: time waiting on him never counts as the assistant's overdue.
  test("Send anyway on a held send moves its due date to the next day", () => {
    const s = S(approved()), plain = inb("m1", { thread: "t9" });
    expect(s.list[1].due).toBe("2026-12-20");
    sendStep(s, "D1", io(() => log([plain], T1)), T1);
    const later = new Date("2026-12-23T15:00:00Z");
    const s2 = S(go([tap(2)], { ...base, [COMMITMENTS_PATH]: JSON.stringify(s) }, { mail: log([plain], later), at: later, link: { [TAP(2)]: ask("D1.2", SEND_ANYWAY, { posted: later.getTime() - 60_000 }) } }));
    expect(s2.list[1]).toMatchObject({ due: "2026-12-24" });
    expect(s2.list[1].held).toBeUndefined();
    expect(overdue(s2, later).count).toBe(0);
  });
  test("Approve on a send held for a changed draft moves its due date to the next day", () => {
    const s = S(approved());
    sendStep(s, "D1", io(() => ({ ...log([], T1)!, drafts: { d1: "h2" } })), T1);
    const later = new Date("2026-12-23T15:00:00Z");
    const s2 = S(go([tap(2)], { ...base, [COMMITMENTS_PATH]: JSON.stringify(s) }, { at: later, link: { [TAP(2)]: ask("D1.2", APPROVE, { posted: later.getTime() - 60_000 }) } }));
    expect(s2.list[1]).toMatchObject({ due: "2026-12-24" });
    expect(s2.deps![0].nudge!.state).toBe("approved");
  });
  test("a changed-draft hold is charged once a day like any hold", () => {
    const s = S(approved()), changed = (h: string, at: Date) => () => ({ ...log([], at)!, drafts: { d1: h } });
    sendStep(s, "D1", io(changed("h2", T1)), T1);
    s.deps![0].nudge!.state = "approved";      // approved again (the tap itself is tested above)
    sendStep(s, "D1", io(changed("h3", T2)), T2);
    expect(s.charges!.filter((c) => c.key === "hold:K2")).toEqual([{ key: "hold:K2", day: "2026-12-19" }]);
    s.deps![0].nudge!.state = "approved";
    const next = new Date("2026-12-20T15:00:00Z");
    sendStep(s, "D1", io(changed("h4", next)), next);
    expect(s.charges!.filter((c) => c.key === "hold:K2").map((c) => c.day)).toEqual(["2026-12-19", "2026-12-20"]);
  });
});

describe("the send, before it is ever wired", () => {
  // Fix 13: a durable mark with an idempotency key before the send, and every I/O boundary's contract.
  test("the sending mark is saved before the send: a failed save sends nothing", () => {
    for (const save of [() => false, () => { throw new Error("disk full"); }]) {
      const s = S(approved()), sent: string[] = [];
      expect(sendStep(s, "D1", io(() => log([], T1), sent, true, { save }), T1)).toEqual({ state: "refused", why: "the sending mark couldn't be saved, so nothing was sent" });
      expect(sent).toEqual([]);
      expect(s.deps![0].nudge).toMatchObject({ state: "approved" });
      expect(s.deps![0].nudge!.sending).toBeUndefined();
    }
  });
  test("what is saved before the send carries the mark and its key", () => {
    const s = S(approved());
    let saved = "";
    sendStep(s, "D1", io(() => log([], T1), [], true, { save: (x) => { saved = JSON.stringify(x); } }), T1);
    expect(JSON.parse(saved).deps[0].nudge).toMatchObject({ state: "sending", sending: { key: "D1.N1.v1", at: T1.toISOString() } });
  });
  test("a step cut off after the send, its result unsaved, never sends twice: the key is looked up first", () => {
    const keys = new Map<string, { id: string; at: string }>(), sent: string[] = [];
    let saved = "";
    const s = S(approved());
    expect(sendStep(s, "D1", io(() => log([], T1), sent, true, { save: (x) => { saved = JSON.stringify(x); } }, keys), T1).state).toBe("sent");
    // The keeper stopped before it saved "sent": the store on disk is the one with the mark.
    const again = JSON.parse(saved);
    expect(sendStep(again, "D1", io(() => log([inb("m9")], T2), sent, true, {}, keys), T2)).toEqual({ state: "sent", why: "sent1" });
    expect(sent).toEqual(["d1"]);
    expect(again.deps[0]).toMatchObject({ version: 2, past: [{ state: "sent", sent: { message: "sent1" } }] });
  });
  test("a send whose outcome is unknown keeps the mark; a lookup that fails sends nothing", () => {
    const s = S(approved()), sent: string[] = [];
    expect(sendStep(s, "D1", io(() => log([], T1), sent, true, { send: () => { throw new Error("timeout"); } }), T1).state).toBe("unknown");
    expect(s.deps![0].nudge).toMatchObject({ state: "sending", sending: { key: "D1.N1.v1" } });
    expect(sendStep(s, "D1", io(() => log([], T1), sent, true, { lookup: () => { throw new Error("no answer"); } }), T1).state).toBe("unknown");
    expect(sent).toEqual([]);
    // The key isn't known to the mail side: nothing was sent, so the step goes on, under the same key.
    expect(sendStep(s, "D1", io(() => log([], T1), sent), T1).state).toBe("sent");
    expect(sent).toEqual(["d1"]);
  });
  test("a failed final pull after a successful send can't discard the send", () => {
    for (const late of [() => null, () => { throw new Error("pull failed"); }]) {
      const s = S(approved());
      let n = 0;
      const pull = () => (n++ === 0 ? log([], T1) : (late as () => MailLog)());
      expect(sendStep(s, "D1", io(pull, [], true, { send: () => ({ id: "sent1", at: T1.toISOString() }) }), T1)).toEqual({ state: "sent", why: "sent1" });
      expect(s.deps![0]).toMatchObject({ version: 2, past: [{ state: "sent" }] });
    }
  });
  test("a pull that throws holds the send, nothing sent", () => {
    const s = S(approved()), sent: string[] = [];
    expect(sendStep(s, "D1", io(() => { throw new Error("no mail"); }, sent), T1)).toMatchObject({ state: "held", why: expect.stringContaining("fresh mail") });
    expect(sent).toEqual([]);
  });
});

describe("times", () => {
  // Fix 8: arrival times (the receiving server's), compared strictly, and freshness bounded both ways.
  const from = "noreply@example.com", mark = "2026-12-19T15:06:00Z";
  const marked = { ...D(handed()), automatic: [{ address: from, at: mark }] } as Dependency;
  const robot = (at: string, logged: string) => inb("r", { thread: "t9", from, auto: ["auto-generated"], at, logged });
  test("the automatic-sender exemption compares arrival time with the mark, strictly later", () => {
    expect(holding([robot("2026-12-19T15:07:00Z", "2026-12-19T15:07:05Z")], marked)).toEqual([]);
    expect(holding([robot("2026-12-19T15:05:00Z", "2026-12-19T15:30:00Z")], marked).length).toBe(1);   // logged after, arrived before: holds
    expect(holding([robot(mark, "2026-12-19T15:30:00Z")], marked).length).toBe(1);                      // at the mark itself: holds
  });
  test("a reply timestamped exactly at the request's send counts as since the request; one before it doesn't", () => {
    const d = D(handed());
    expect(fromParty(inb("m1", { at: out().at }), d)).toBe(true);
    expect(fromParty(inb("m2", { at: "2026-12-18T14:59:59Z" }), d)).toBe(false);
  });
  test("in flagLate an unreadable arrival counts as before the send", () => {
    const s = S(approved());
    sendStep(s, "D1", io(() => log([], T1)), T1);
    expect(flagLate(s, [inb("m1", { at: "not a time" })])).toBe(true);
    expect(s.deps![0].past[0].sent!.late).toEqual(["m1"]);
  });
  test("lateness is judged by the party's addresses and domain as they stood at the send", () => {
    const s = S(approved());
    sendStep(s, "D1", io(() => log([], T1)), T1);
    expect(s.deps![0].past[0].sent).toMatchObject({ addresses: ["a@example.com"], domain: "example.com" });
    s.deps![0].addresses.push("pat@other.example");                     // learned after the send
    expect(flagLate(s, [inb("m1", { thread: "t9", from: "pat@other.example", at: "2026-12-19T15:09:00Z" })])).toBe(false);
    expect(flagLate(s, [inb("m2", { thread: "t9", from: "b@example.com", at: "2026-12-19T15:09:00Z" })])).toBe(true);
  });
  test("a pull timestamped in the future is not fresh", () => {
    const s = S(approved()), sent: string[] = [];
    expect(sendStep(s, "D1", io(() => log([], new Date(T1.getTime() + 60_000)), sent), T1)).toMatchObject({ state: "held", why: expect.stringContaining("fresh mail") });
    expect(sent).toEqual([]);
  });
});

describe("flagLate wherever the mail log is read", () => {
  // Fix 9: in keepWaiting, and once a keeper round.
  test("a late reply after the wait ended, with no later wait op, gets flagged by the keeper's round", () => {
    const s = S(approved());
    sendStep(s, "D1", io(() => log([], T1)), T1);
    // His release ends the wait; no waiting op comes after.
    const ended = go([{ op: "commit-release", item: "P33", commitment: "K1", tap: TAP(4) }], { ...base, [COMMITMENTS_PATH]: JSON.stringify(s) },
      { at: T2, link: { [TAP(4)]: ask("K1", "Release it", { posted: LATER }) } });
    expect(D(ended).state).toBe("ended");
    const r = rig({ [PENDING_PATH]: PENDING, [COMMITMENTS_PATH]: ended[COMMITMENTS_PATH] });
    r.at(new Date("2026-12-19T20:00:00Z"));
    const mailFile = join(r.root, "pi/mail-log.json");
    mkdirSync(join(r.root, "pi"), { recursive: true });
    writeFileSync(mailFile, JSON.stringify(log([inb("m1", { at: "2026-12-19T15:09:00Z", logged: "2026-12-19T19:59:00Z" })], new Date("2026-12-19T20:00:00Z"))));
    r.cfg.mail = mailFile;
    expect(cycle(r.cfg).ok).toBe(true);
    expect(JSON.parse(r.upstream(COMMITMENTS_PATH)!).deps[0].past[0].sent.late).toEqual(["m1"]);
    // Nothing new to flag: the next round writes nothing.
    const head = () => sh(["git", "--git-dir", r.remote, "rev-parse", "main"], r.root).trim();
    const before = head();
    expect(cycle(r.cfg).ok).toBe(true);
    expect(head()).toBe(before);
  }, 30_000);
  test("keeping the send commitment flags a late reply too", () => {
    const s = S(approved());
    sendStep(s, "D1", io(() => log([], T1)), T1);
    const done = out({ id: "sent1", draft: "d1", at: T1.toISOString(), approved: undefined });
    const keep = { op: "keep", item: "P33", commitment: "K2", evidence: { type: "message-sent", message: "sent1" } };
    const f = go([keep], { ...base, [COMMITMENTS_PATH]: JSON.stringify(s) }, { mail: log([done, inb("m1", { at: "2026-12-19T15:09:00Z" })], T1), at: T1 });
    expect(D(f).past[0].sent!.late).toEqual(["m1"]);
  });
});

describe("the request belongs to the item", () => {
  // Fix 14: hand checks the approved message belongs to this item, when the mail log records one.
  test("hand is refused when the mail log records the approved message for another item", () => {
    const m = (item?: string) => ({ pulled: AT.toISOString(), messages: [out(item === undefined ? {} : { item })] });
    expect(run([hand], base, { mail: m("P11") }).reason).toContain("sent for another item");
    expect(D(go([hand], base, { mail: m("p33") })).request).toBe("req");
    expect(D(go([hand], base, { mail: m() })).request).toBe("req");
  });
});

describe("record.sh ask-text", () => {
  // Fix 1: the keeper renders the exact ask for a snapshot, the words and buttons Cain posts.
  test("it prints the exact words and buttons of a snapshot's ask, and refuses one it didn't make", () => {
    const dir = mkdtempSync(join(tmpdir(), "ask-text-"));
    mkdirSync(join(dir, "state"), { recursive: true });
    writeFileSync(join(dir, COMMITMENTS_PATH), asked(log([inb("m1")]))[COMMITMENTS_PATH]);
    const want = askText(D(asked(log([inb("m1")]))), "D1.1")!;
    expect(JSON.parse(askTextLine(dir, "P33", "D1", "D1.1").text)).toEqual(want);
    expect(askTextLine(dir, "P33", "D1", "D1.9")).toMatchObject({ code: 1, text: expect.stringContaining("isn't a snapshot") });
    expect(askTextLine(dir, "P11", "D1", "D1.1")).toMatchObject({ code: 1, text: expect.stringContaining("isn't a dependency of P11") });
    const sh = Bun.spawnSync(["bash", resolve(import.meta.dir, "../rootfs/opt/cain/record.sh"), "ask-text", "p33", "D1", "D1.1"], {
      env: { ...process.env, RECORD_DIR: dir, RECORD_HOLDS: join(dir, "none.json"), CAIN_RECORD_MAIN: resolve(import.meta.dir, "../rootfs/opt/cain/record/main.ts"),
        PATH: `${process.execPath.replace(/\/[^/]+$/, "")}:${process.env.PATH}` }, stdout: "pipe", stderr: "pipe" });
    expect(sh.exitCode).toBe(0);
    expect(JSON.parse(sh.stdout.toString())).toEqual(want);
  });
});

describe("validation", () => {
  // Fix 10: every field of the mail log and of the store's waiting part is checked; any failure is unreadable.
  const good = () => JSON.parse(JSON.stringify(log([inb("m1", { to: ["owner@example.org"], cc: [], refs: ["req"], auto: ["auto-replied"], subject: "Re: x", weak: false }),
    out({ id: "o2", draft: "d1", item: "P33" })])));
  // Every way to break one field: wrong types, unreadable times, over-long text and lists.
  const bad: unknown[] = [undefined, null, 7, true, "", {}, [], "x".repeat(5_000), ["x".repeat(5_000)], [7], "not a time"];
  test("a good mail log reads", () => {
    expect(parseMail(JSON.stringify(good()))?.messages.length).toBe(3);
  });
  test("a malformed mail record makes the whole log unreadable", () => {
    const fields: Record<string, (v: unknown) => boolean> = {
      id: (v) => v !== "m1", thread: (v) => typeof v !== "string" || v === "" || v.length > 1000, dir: () => true, from: (v) => typeof v !== "string" || v.length > 1000,
      at: (v) => typeof v !== "string" || Number.isNaN(Date.parse(v)), logged: (v) => typeof v !== "string" || Number.isNaN(Date.parse(v)),
      to: (v) => v !== undefined && !(Array.isArray(v) && v.every((x) => typeof x === "string" && x.length <= 1000)),
      cc: (v) => v !== undefined && !(Array.isArray(v) && v.every((x) => typeof x === "string" && x.length <= 1000)),
      refs: (v) => v !== undefined && !(Array.isArray(v) && v.every((x) => typeof x === "string" && x.length <= 1000)),
      auto: (v) => v !== undefined && !(Array.isArray(v) && v.every((x) => typeof x === "string" && x.length <= 1000)),
      subject: (v) => v !== undefined && !(typeof v === "string" && v.length <= 1000), weak: (v) => v !== undefined && typeof v !== "boolean",
    };
    for (const [k, isBad] of Object.entries(fields)) for (const v of bad) {
      const j = good();
      j.messages[1][k] = v;
      if (v === undefined) delete j.messages[1][k];
      if (isBad(v)) expect([k, parseMail(JSON.stringify(j))]).toEqual([k, null]);
    }
    for (const [k, v] of [["draft", 7], ["draft", "has space"], ["approved", 7], ["item", ["P33"]]] as [string, unknown][]) {
      const j = good();
      j.messages[2][k] = v;
      expect([k, parseMail(JSON.stringify(j))]).toEqual([k, null]);
    }
    for (const top of [{ pulled: "soon" }, { pulled: 7 }, { messages: {} }, { drafts: { d1: 7 } }, { drafts: [] }, { envelopes: { d1: { to: "a@example.com", cc: [], subject: "" } } },
      { envelopes: { d1: { to: [], cc: [7], subject: "" } } }, { envelopes: { d1: { to: [], cc: [] } } }]) {
      expect([top, parseMail(JSON.stringify({ ...good(), ...top }))]).toEqual([top, null]);
    }
    expect(parseMail(JSON.stringify({ ...good(), messages: Array.from({ length: 20_001 }, (_, i) => inb(`m${i}`)) }))).toBeNull();
  });
  test("duplicate mail ids make the log unreadable", () => {
    const j = good();
    j.messages.push({ ...j.messages[1] });
    expect(parseMail(JSON.stringify(j))).toBeNull();
  });
  // A store with every part of the waiting code in it: a sent nudge, a live one, a reply list, a mismatch, marks, charges.
  const full = (): any => {
    const mail = log([inb("m1"), inb("m2", { thread: "t9", from: "noreply@example.com" })]);
    const s = S(approved(mail));
    sendStep(s, "D1", io(() => log([inb("m1"), inb("m2", { thread: "t9", from: "noreply@example.com" })], T1)), T1);
    const mail2 = log([inb("m1"), inb("m2", { thread: "t9", from: "noreply@example.com" }), inb("m3", { thread: "t9", from: "noreply@example.com", at: "2026-12-19T15:12:00Z", weak: true })], T1);
    const f1 = go([replies], { ...base, [COMMITMENTS_PATH]: JSON.stringify(s) }, { mail: mail2, at: T1 });
    const f2 = go([tap(3)], f1, { mail: mail2, at: T2, link: { [TAP(3)]: ask(D(f1).list!, AUTO, { sender: "noreply@example.com", posted: LATER }) } });
    const f3 = go([tap(4)], f2, { mail: mail2, at: T2, link: { [TAP(4)]: ask(D(f2).list!, SEEN, { excluded: "m2", posted: LATER }) } });
    return go([{ op: "nudge", item: "P33", dep: "D1", draft: "d1" }], f3, { mail: mail2, at: T2 });
  };
  test("a good store with every waiting part in it reads", () => {
    const f = full(), s = S(f);
    expect(s.deps![0]).toMatchObject({ past: [{ state: "sent" }], nudge: { state: "asked" }, automatic: [{ address: "noreply@example.com" }] });
    expect(s.deps![0].mismatches.length).toBe(1);
    expect(parseCommitments(f[COMMITMENTS_PATH])).not.toBeNull();
  });
  test("a malformed dependency, nudge, snapshot, tap or charge field makes the store unreadable", () => {
    const paths: [string, unknown][] = [
      ["deps.0.id", "X1"], ["deps.0.party", ""], ["deps.0.addresses", "a@example.com"], ["deps.0.request", "has space"], ["deps.0.asked", "never"],
      ["deps.0.state", "open"], ["deps.0.version", 0], ["deps.0.acked", [7]], ["deps.0.automatic.0.at", "later"], ["deps.0.marked", []], ["deps.0.n", -1],
      ["deps.0.taps", "x"], ["deps.0.list", "D1.99"], ["deps.0.mismatches", {}], ["deps.0.mismatches.0.snap", 7], ["deps.0.ended", "yes"],
      ["deps.0.snaps.D1.1.kind", "other"], ["deps.0.snaps.D1.1.shown", "m1"], ["deps.0.snaps.D1.1.who", []], ["deps.0.snaps.D1.1.thread", undefined], ["deps.0.snaps.D1.1.at", ""],
      ["deps.0.nudge.state", "pending"], ["deps.0.nudge.envelope", { to: [], cc: [] }], ["deps.0.nudge.body", 7], ["deps.0.nudge.asked", "x"], ["deps.0.nudge.sending", { key: "", at: "x" }],
      ["deps.0.past.0.sent", undefined], ["deps.0.past.0.sent.late", "m1"], ["deps.0.past.0.sent.addresses", undefined], ["deps.0.past.0.sent.at", "x"],
      ["charges.0.day", "2026-13-01"], ["charges.0.key", ""], ["charges", {}], ["deps", {}], ["list.1.held", { at: "x", why: "y" }], ["list.0.step.dep", "D9"],
    ];
    for (const [path, v] of paths) {
      const j = JSON.parse(full()[COMMITMENTS_PATH]);
      const keys = path.replace("D1.1", "D1\u00001").split(".").map((k) => k.replace("\u0000", "."));
      let o = j;
      for (const k of keys.slice(0, -1)) o = o[k];
      if (v === undefined) delete o[keys[keys.length - 1]]; else o[keys[keys.length - 1]] = v;
      expect([path, parseCommitments(JSON.stringify(j))]).toEqual([path, null]);
    }
  });
  test("duplicate dependency ids make the store unreadable", () => {
    const j = JSON.parse(full()[COMMITMENTS_PATH]);
    j.deps.push({ ...j.deps[0] });
    expect(parseCommitments(JSON.stringify(j))).toBeNull();
  });
  test("an unreadable store refuses every waiting op, never starts over", () => {
    const j = JSON.parse(full()[COMMITMENTS_PATH]);
    j.deps[0].snaps["D1.1"].who = [];
    expect(run([replies], { ...base, [COMMITMENTS_PATH]: JSON.stringify(j) })).toMatchObject({ state: "rejected", reason: expect.stringContaining("can't be read") });
  });
  test("the commit-evidence error lists the new evidence types", () => {
    const p = parseRequest(JSON.stringify({ id: "req-wait-2", from: "cain", kind: "change", summary: "s", ops: [{ op: "keep", item: "P33", commitment: "K1", evidence: { type: "sent" } }] }));
    expect(p.error).toContain("ask-sent (a chase) or message-sent (a sent reminder)");
  });
});

describe("a missing mail log, and what the store keeps", () => {
  // Fix 12.
  test("a missing mail log is a rejection: the mail pull isn't installed yet; an unreadable one is sent again", () => {
    for (const ops of [[hand], [{ op: "nudge", item: "P33", dep: "D1", draft: "d1" }], [replies], [tap(1)]]) {
      const f = ops[0] === hand ? base : asked();
      expect(run(ops, f, { mail: "missing" as any, link: { [TAP(1)]: ask("D1.1", APPROVE) } })).toMatchObject({ state: "rejected", reason: expect.stringContaining("the mail pull isn't installed yet") });
      expect(run(ops, f, { mail: null, link: { [TAP(1)]: ask("D1.1", APPROVE) } })).toMatchObject({ state: "conflict" });
    }
    const keep = { op: "keep", item: "P33", commitment: "K1", evidence: { type: "ask-sent", message: TAP(2) }, next: "2026-12-30" };
    expect(run([keep], asked(), { mail: "missing" as any }).reason).toContain("the mail pull isn't installed yet");
  });
  test("the keeper reads no mail log file as missing, and an unreadable one as unreadable", () => {
    const dir = mkdtempSync(join(tmpdir(), "mail-log-")), f = join(dir, "log.json");
    const cfg = { mail: f } as any;
    expect(mailRecords(cfg)).toBe("missing");
    writeFileSync(f, "{");
    expect(mailRecords(cfg)).toBeNull();
    writeFileSync(f, JSON.stringify(log([])));
    expect((mailRecords(cfg) as any).messages.length).toBe(1);
  });
  test("charges older than the budget window are pruned; a live nudge's own charge stays", () => {
    const old = { key: "D1.N0", day: "2026-12-01" }, recent = { key: "hold:K9", day: "2026-12-15" };
    const f = asked(), s = S(f);
    s.charges = [old, recent, ...s.charges!];
    const s2 = S(go([replies], { ...base, [COMMITMENTS_PATH]: JSON.stringify(s) }, { mail: log([inb("m1")]) }));
    expect(s2.charges).toEqual([recent, { key: "D1.N1", day: "2026-12-19" }]);
    s.charges = [{ key: "D1.N1", day: "2026-12-01" }];
    expect(S(go([replies], { ...base, [COMMITMENTS_PATH]: JSON.stringify(s) }, { mail: log([inb("m1")]) })).charges).toEqual([{ key: "D1.N1", day: "2026-12-01" }]);
  });
  test("an ended dependency keeps no snapshots or taps", () => {
    const mail = log([inb("m1")]), shown = go([replies], handed(mail), { mail });
    const d = D(go([tap(2)], shown, { mail, at: T1, link: { [TAP(2)]: ask("D1.1", ANSWER, { reply: "m1" }) } }));
    expect(d).toMatchObject({ state: "ended", snaps: {}, taps: [] });
    expect(d.list).toBeUndefined();
    // His answer tap still counts once: it is the kept chase's evidence.
    const s = S(go([tap(2)], shown, { mail, at: T1, link: { [TAP(2)]: ask("D1.1", ANSWER, { reply: "m1" }) } }));
    expect(s.list[0].kept!.evidence).toMatchObject({ type: "answer", message: TAP(2) });
  });
  test("one reply-list snapshot while the shown set is unchanged; a new one when it changes", () => {
    const mail = log([inb("m1")]), shown = go([replies], handed(mail), { mail });
    const again = run([replies], shown, { mail, at: T1 });
    expect(again).toMatchObject({ state: "ok", note: "show ask D1.1" });
    expect(Object.keys(JSON.parse(again.writes.get(COMMITMENTS_PATH)).deps[0].snaps)).toEqual(["D1.1"]);
    expect(run([replies], shown, { mail: log([inb("m1"), inb("m2")]), at: T1 }).note).toBe("show ask D1.2");
  });
});

// Second outside review of 0.32.0: a tap that wasn't used is carried on the outcome apart from its notes, and Cain
// hears each one once, whatever the op order, the notes' length or the way the request came.
describe("an unused tap is always heard", () => {
  const mail = log([inb("m1")], T1);
  // A reply list shown (D1.1), and his Seen tap on an ask whose words differ from it: never used.
  const listed = () => go([replies], handed(mail), { mail });
  const wrong = (q: string, n: number, posted = POSTED) => ({ [TAP(n)]: ask(q, SEEN, { posted, buttons: false, digest: "d", until: 0,
    q: { q: "Other words", options: [SEEN], used: true }, labels: [SEEN] }) });
  const WHY = "that ask's words or buttons differ from what the keeper made for it";
  const keeper = (f: Files, link: Record<string, unknown>) => {
    const r = rig({ [PENDING_PATH]: PENDING, [COMMITMENTS_PATH]: f[COMMITMENTS_PATH] });
    r.at(T1);
    mkdirSync(join(r.root, "pi"), { recursive: true });
    writeFileSync(join(r.root, "pi/link-state.json"), JSON.stringify({ messages: link }));
    writeFileSync(join(r.root, "pi/mail-log.json"), JSON.stringify(mail));
    r.cfg.link = join(r.root, "pi/link-state.json");
    r.cfg.mail = join(r.root, "pi/mail-log.json");
    return r;
  };
  const heard = (r: ReturnType<typeof rig>, n: number) => r.relayed().split(" / ").filter((l) => l.includes(`message ${TAP(n)} was not used`));

  test("the plan carries each unused tap as its own record, in op order, whatever the notes before it", () => {
    const p = run([{ op: "nudge", item: "P33", dep: "D1", draft: "d1" }, tap(1)], listed(), { mail, at: T1, link: wrong("D1.1", 1) });
    expect(p.state).toBe("ok");
    expect(p.note.startsWith("show ask D1.2")).toBe(true);
    expect(p.unused).toEqual([{ tap: TAP(1), why: WHY, again: "D1.1" }]);   // an unchanged reply list keeps its snapshot
    expect(run([replies], listed(), { mail, at: T1 }).unused).toBeUndefined();
  });

  test("a nudge or replies op before a mismatched tap: Cain still hears the tap, with the ask to show again", () => {
    for (const first of [{ op: "nudge", item: "P33", dep: "D1", draft: "d1" }, replies]) {
      const r = keeper(listed(), wrong("D1.1", 1));
      r.cain({ id: "cain-first-then-tap", ops: [first, tap(1)] });
      expect(cycle(r.cfg).ok).toBe(true);
      expect(r.states("cain-first-then-tap")).toEqual(["done"]);
      expect(r.reason("cain-first-then-tap")!.startsWith("show ask")).toBe(true);
      const again = "D1.1";
      expect(heard(r, 1)).toEqual([`Record change cain-first-then-tap ("s", from cain) was applied, but his tap on message ${TAP(1)} was not used: ${WHY}; show ask ${again} again.`]);
      // Persisted with the outcome: in Cain's status file and in the record's log.
      expect(r.outcome("cain-first-then-tap")!.unused).toEqual([{ tap: TAP(1), why: WHY, again }]);
      expect(r.log().find((o) => o.id === "cain-first-then-tap")!.unused).toEqual([{ tap: TAP(1), why: WHY, again }]);
    }
  }, 60_000);

  test("notes over 300 characters: the cut drops nothing Cain needs to hear", () => {
    const r = keeper(listed(), wrong("D1.1", 1));
    r.cain({ id: "cain-long-notes", ops: [...Array.from({ length: 30 }, () => replies), tap(1)] });
    expect(cycle(r.cfg).ok).toBe(true);
    expect(r.reason("cain-long-notes")!.length).toBeLessThanOrEqual(300);
    expect(r.reason("cain-long-notes")).not.toContain("tap not used");
    expect(heard(r, 1)).toEqual([expect.stringContaining(`${WHY}; show ask D1.1 again.`)]);
    expect(r.outcome("cain-long-notes")!.unused).toEqual([{ tap: TAP(1), why: WHY, again: "D1.1" }]);
  }, 30_000);

  test("the non-local path: a laptop's request through the inbox is heard too", () => {
    const r = keeper(listed(), wrong("D1.1", 1));
    r.inbox(["1.json", { id: "lap-take-p33", from: A, ops: [{ op: "take", item: "P33", for: "dane: chase the fence quote" }] }]);
    expect(cycle(r.cfg).ok).toBe(true);
    expect(r.states("lap-take-p33")).toEqual(["done"]);
    r.inbox(["2.json", { id: "lap-tap-1", from: A, ops: [tap(1)] }]);
    expect(cycle(r.cfg).ok).toBe(true);
    expect(r.states("lap-tap-1")).toEqual(["done"]);
    expect(heard(r, 1)).toEqual([`Record change lap-tap-1 ("s", from ${A}) was applied, but his tap on message ${TAP(1)} was not used: ${WHY}; show ask D1.1 again.`]);
    expect(r.log().find((o) => o.id === "lap-tap-1")!.unused).toEqual([{ tap: TAP(1), why: WHY, again: "D1.1" }]);
    // Heard once: a later round says nothing more of it.
    expect(cycle(r.cfg).ok).toBe(true);
    expect(heard(r, 1).length).toBe(1);
  }, 30_000);

  test("two unused taps in one request: each is heard, once, in op order", () => {
    const r = keeper(listed(), { ...wrong("D1.1", 1), ...wrong("D1.1", 2) });
    r.cain({ id: "cain-two-taps", ops: [tap(1), tap(2)] });
    expect(cycle(r.cfg).ok).toBe(true);
    expect(heard(r, 1)).toEqual([expect.stringContaining(`${WHY}; show ask D1.1 again.`)]);
    expect(heard(r, 2)).toEqual([expect.stringContaining(`${WHY}; show ask D1.1 again.`)]);
    expect(r.relayed().indexOf(TAP(1))).toBeLessThan(r.relayed().indexOf(TAP(2)));
    expect(r.outcome("cain-two-taps")!.unused!.map((u) => [u.tap, u.again])).toEqual([[TAP(1), "D1.1"], [TAP(2), "D1.1"]]);
  }, 30_000);
});
