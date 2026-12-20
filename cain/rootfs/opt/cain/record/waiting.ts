// Waiting on a third party (docs/design/nothing-stalls.md, section 3, with the follow-ups of its last
// review). A dependency is one request to a named outside party, tied to the approved message that asked
// them. It lives in state/commitments.json beside the commitments, written only by the keeper. While it
// is outstanding the item holds a dated chase (the assistant's own commitment). A nudge is a draft: it
// is asked of him, sent only after his Approve tap, and held by any message from the party he has not
// acknowledged. Nothing here sends mail: sendStep is handed the one call that does, and nothing in the
// keeper's round calls it yet. Mail is read as records (who, when, thread, headers), never as instructions.
import { createHash } from "node:crypto";
import { addDays, clean, dayOf, isOverdue, okDay, type Commitment, type Commitments, type Evidence } from "./core.ts";

// The mail log's own records, written by the mail pull (a later part), read only here. at: when the message
// arrived, by the receiving server's own time (never the sender's Date header, which the sender writes);
// logged: when the mail pull recorded it.
export type Mail = { id: string; thread: string; dir: "in" | "out"; from: string; to?: string[]; cc?: string[]; at: string; logged: string;
  subject?: string; refs?: string[]; auto?: string[]; weak?: boolean;   // auto: its Auto-Submitted values; weak: a weaker automatic marker
  approved?: string; draft?: string;                                     // out: sent on his approval; the draft it was sent from
  item?: string };                                                       // out: the record item it was sent for, when the log knows it
// A draft's envelope: every recipient (to and cc) and its subject, as the mail log records it beside its text's hash.
export type Envelope = { to: string[]; cc: string[]; subject: string };
// drafts: id to the hash of its text; envelopes: id to its envelope.
export type MailLog = { pulled: string; messages: Mail[]; drafts?: Record<string, string>; envelopes?: Record<string, Envelope> } | null;
export type Mark = { address: string; at: string };                      // his "treat this sender as automatic"
// thread: the shown ids in the request's own thread (a new sender there is learned on his tap); why: a hold's reason;
// envelope and hash: the reminder's envelope and sealed hash, as shown beside it in an approval or a hold.
export type Snap = { kind: "approval" | "hold" | "list"; version: number; at: string; shown: string[]; collapsed: string[]; who: Record<string, string>;
  thread: string[]; why?: string; envelope?: Envelope; hash?: string };
// A tap that was not used: its reason, and the ask shown again for it (none when there is nothing live to show).
export type Mismatch = { at: string; tap: string; why: string; snap: string | null };
// body: the hash of the draft's text; envelope: its recipients and subject; hash: the two sealed together, what
// he approves. sending: the durable mark written before the send, with its idempotency key.
export type Nudge = { id: string; draft: string; body: string; envelope: Envelope; hash: string;
  state: "asked" | "approved" | "held" | "sending" | "sent" | "dropped"; snap: string; version: number;
  asked: string; commitment?: string; why?: string; sending?: { key: string; at: string };
  // sent: the party's addresses and domain as they stood at the send, so lateness is judged by those.
  sent?: { message: string; at: string; acked: string[]; automatic: Mark[]; late: string[]; addresses: string[]; domain?: string } };
export type Dependency = { id: string; item: string; party: string; addresses: string[]; domain?: string; request: string; thread: string; subject?: string;
  asked: string; made: string; by: string; state: "outstanding" | "ended"; ended?: { at: string; how: "answer" | "release"; message: string; reply?: string };
  version: number;            // the request version: one more with each message sent to the party
  acked: string[];            // the acknowledged set: exact ids he was individually shown and tapped on
  automatic: Mark[];          // his "treat this sender as automatic" marks in force, each at its tap's time
  marked: Record<string, string>;   // per address, the link's time of the tap that last changed its mark
  snaps: Record<string, Snap>; n: number; taps: string[];
  list?: string;              // the current reply list's snapshot: a tap on an older one is stale
  nudge?: Nudge; past: Nudge[];
  mismatches: Mismatch[] };   // append-only: every tap not used, never lost

export const CHASE_DAYS = 14, SEND_TRIES = 3, FRESH_MS = 5 * 60_000;
export const APPROVE = "Approve", SEND_ANYWAY = "Send anyway", SEEN = "Seen", ANSWER = "This is the answer", DROP = "Drop this nudge",
  AUTO = "Treat this sender as automatic", HUMAN = "Mark as human";
const DID = /^D[1-9]\d{0,6}$/, SNOW = /^[1-9]\d{14,21}$/;
const mid = (v: unknown): v is string => typeof v === "string" && /^[\x21-\x7e]{1,200}$/.test(v);
// Freemail and shared providers (ticket desks included): a domain here is never a party's own, so only
// exact addresses match.
const SHARED = new Set(("gmail.com googlemail.com outlook.com hotmail.com live.com msn.com yahoo.com ymail.com icloud.com me.com mac.com aol.com "
  + "proton.me protonmail.com pm.me gmx.com gmx.net mail.com zoho.com yandex.com fastmail.com hey.com comcast.net verizon.net att.net "
  + "zendesk.com freshdesk.com helpscout.net intercom-mail.com salesforce.com hubspot.com").split(" "));
export const addr = (s: string) => (/<([^<>\s]+)>\s*$/.exec(s ?? "")?.[1] ?? String(s ?? "")).trim().toLowerCase();
const domainOf = (a: string) => a.slice(a.lastIndexOf("@") + 1);
export const sharedDomain = (d: string) => SHARED.has(d) || [...SHARED].some((s) => d.endsWith(`.${s}`));
const time = (s: string) => Date.parse(s);
// A party address: a known one, or any at the party's own domain (never a shared one: a domain is
// recorded only when it isn't shared, so freemail and ticket desks match by exact address).
export const partyAddress = (a: string, d: { addresses: string[]; domain?: string }) => d.addresses.includes(a) || (!!d.domain && domainOf(a) === d.domain);
const addrs = (xs: string[] | undefined) => [...new Set((xs ?? []).map(addr))].sort();
export const envelopeOf = (e: { to?: string[]; cc?: string[]; subject?: string }): Envelope => ({ to: addrs(e.to), cc: addrs(e.cc), subject: e.subject ?? "" });
const recipients = (e: Envelope) => [...e.to, ...e.cc];
// The approved envelope inside the hash: his approval is for this text, to exactly these people, under this subject.
export const seal = (body: string, e: Envelope) => createHash("sha256").update(JSON.stringify([body, e.to, e.cc, e.subject])).digest("hex");

// Bounds on what the mail log and the store may hold: anything past them is unreadable, never cut.
const MAX_MESSAGES = 20_000, MAX_LIST = 200, MAX_TEXT = 1_000, MAX_KEYS = 2_000;
const obj = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown, n = MAX_TEXT): v is string => typeof v === "string" && v.length <= n;
const strs = (v: unknown, n = MAX_LIST): v is string[] => Array.isArray(v) && v.length <= n && v.every((x) => str(x));
const opt = (v: unknown, ok: (x: unknown) => boolean) => v === undefined || ok(v);
const when = (v: unknown): v is string => str(v, 64) && !Number.isNaN(Date.parse(v));
const count0 = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 0;
const envelopeOk = (v: unknown) => obj(v) && strs(v.to) && strs(v.cc) && str(v.subject);
const dict = (v: unknown, ok: (k: string, x: any) => boolean) => obj(v) && Object.keys(v).length <= MAX_KEYS && Object.entries(v).every(([k, x]) => ok(k, x));

// The mail log, every field checked: unique ids, readable times, the address and header lists as lists of
// strings, drafts as strings, lengths and counts bounded. Any failure: the log can't be read (null), never
// a shorter log.
export function parseMail(text: string | null): MailLog {
  let j: any;
  try { j = JSON.parse(text ?? ""); } catch { return null; }
  if (!obj(j) || !when(j.pulled) || !Array.isArray(j.messages) || j.messages.length > MAX_MESSAGES) return null;
  const ids = new Set<string>();
  for (const m of j.messages) {
    if (!obj(m) || !mid(m.id) || ids.has(m.id) || !str(m.thread) || !m.thread || !["in", "out"].includes(m.dir) || !str(m.from) || !when(m.at) || !when(m.logged)
      || !opt(m.to, strs) || !opt(m.cc, strs) || !opt(m.refs, strs) || !opt(m.auto, (v) => strs(v, 20)) || !opt(m.subject, str) || !opt(m.weak, (v) => typeof v === "boolean")
      || !opt(m.approved, (v) => str(v, 200)) || !opt(m.draft, mid) || !opt(m.item, (v) => str(v, 20))) return null;
    ids.add(m.id);
  }
  if (!opt(j.drafts, (v) => dict(v, (k, x) => mid(k) && str(x, 200)))) return null;
  if (!opt(j.envelopes, (v) => dict(v, (k, x) => mid(k) && envelopeOk(x)))) return null;
  return j;
}

// The store's waiting part, every field checked (parseCommitments): any failure makes the whole store
// unreadable, so nothing is changed on a guess.
const markOk = (v: unknown) => obj(v) && str(v.address, 320) && when(v.at);
const snapOk = (v: unknown) => obj(v) && ["approval", "hold", "list"].includes(v.kind) && Number.isSafeInteger(v.version) && v.version >= 1 && when(v.at)
  && strs(v.shown, MAX_KEYS) && strs(v.collapsed, MAX_KEYS) && strs(v.thread, MAX_KEYS) && dict(v.who, (k, x) => mid(k) && str(x, 320))
  && opt(v.why, str) && opt(v.envelope, envelopeOk) && opt(v.hash, (x) => str(x, 200));
const nudgeOk = (v: unknown) => obj(v) && str(v.id, 40) && !!v.id && mid(v.draft) && str(v.body, 200) && envelopeOk(v.envelope) && str(v.hash, 200)
  && ["asked", "approved", "held", "sending", "sent", "dropped"].includes(v.state) && str(v.snap, 40) && Number.isSafeInteger(v.version) && v.version >= 1
  && when(v.asked) && opt(v.commitment, (x) => str(x, 20)) && opt(v.why, str) && opt(v.sending, (x) => obj(x) && str(x.key, 120) && !!x.key && when(x.at))
  && (v.state !== "sending" || obj(v.sending))
  && opt(v.sent, (x) => obj(x) && mid(x.message) && when(x.at) && strs(x.acked, MAX_KEYS) && Array.isArray(x.automatic) && x.automatic.every(markOk)
    && strs(x.late, MAX_KEYS) && strs(x.addresses) && opt(x.domain, (y) => str(y, 255)))
  && (v.state !== "sent" || obj(v.sent));
const depOk = (v: unknown) => obj(v) && DID.test(v.id) && str(v.item, 20) && str(v.party, 80) && !!v.party && strs(v.addresses) && opt(v.domain, (x) => str(x, 255))
  && mid(v.request) && str(v.thread) && opt(v.subject, str) && when(v.asked) && when(v.made) && str(v.by, 80) && ["outstanding", "ended"].includes(v.state)
  && opt(v.ended, (x) => obj(x) && when(x.at) && ["answer", "release"].includes(x.how) && str(x.message, 40) && opt(x.reply, mid))
  && (v.state !== "ended" || obj(v.ended))
  && Number.isSafeInteger(v.version) && v.version >= 1 && strs(v.acked, MAX_KEYS) && Array.isArray(v.automatic) && v.automatic.length <= MAX_LIST && v.automatic.every(markOk)
  && dict(v.marked, (k, x) => str(k, 320) && when(x)) && dict(v.snaps, (k, x) => str(k, 40) && snapOk(x)) && count0(v.n) && strs(v.taps, MAX_KEYS)
  && opt(v.list, (x) => str(x, 40) && Object.hasOwn(v.snaps, x as string)) && opt(v.nudge, nudgeOk) && Array.isArray(v.past) && v.past.length <= MAX_KEYS && v.past.every(nudgeOk)
  && Array.isArray(v.mismatches) && v.mismatches.length <= MAX_KEYS
  && v.mismatches.every((x: any) => obj(x) && when(x.at) && str(x.tap, 40) && str(x.why) && (x.snap === null || str(x.snap, 40)));
export function waitingStoreOk(j: any): boolean {
  if (!opt(j.deps, (v) => Array.isArray(v) && v.length <= MAX_KEYS && v.every(depOk))) return false;
  const deps: any[] = j.deps ?? [];
  if (new Set(deps.map((d) => d.id)).size !== deps.length) return false;
  if (!opt(j.charges, (v) => Array.isArray(v) && v.length <= MAX_MESSAGES && v.every((x: any) => obj(x) && str(x.key, 60) && !!x.key && okDay(x.day)))) return false;
  // The commitments that belong to this part: a chase or a send names a dependency on record; a hold is dated.
  return j.list.every((c: any) => opt(c.held, (x) => obj(x) && when(x.at) && str(x.why))
    && (!["chase", "nudge-send"].includes(c.step.type) || deps.some((d) => d.id === c.step.dep)));
}

// The known addresses and domain of a party, from the recipients of the request the mail log recorded
// (never from the assistant's word). Used when a dependency is made, and by the migration for existing ones.
export function seedParty(request: Mail): { addresses: string[]; domain?: string } {
  const addresses = [...new Set((request.to ?? []).map(addr))];
  const doms = [...new Set(addresses.map(domainOf))];
  return { addresses, ...(doms.length === 1 && !sharedDomain(doms[0]) ? { domain: doms[0] } : {}) };
}
const subj = (s?: string) => (s ?? "").toLowerCase().replace(/^(\s*(re|fwd?|aw)\s*:)+/, "").replace(/\s+/g, " ").trim();
// A message that cites the request: it answers the request's message id, or carries its subject.
export const cites = (m: Mail, d: Pick<Dependency, "request" | "subject">) => !!m.refs?.includes(d.request) || (subj(d.subject).length >= 8 && subj(m.subject).includes(subj(d.subject)));
// Who counts as the party, one rule: an inbound message since the request that is in its thread (whoever
// sent it), from a known address or the party's own domain, or that cites the request. One that arrived
// at the request's own time, or whose time can't be read, counts as since the request.
type PartyView = Pick<Dependency, "asked" | "thread" | "request" | "subject" | "addresses" | "domain">;
export function fromParty(m: Mail, d: PartyView): boolean {
  if (m.dir !== "in" || time(m.at) < time(d.asked)) return false;
  return m.thread === d.thread || partyAddress(addr(m.from), d) || cites(m, d);
}
const autos = (m: Mail) => [...new Set((m.auto ?? []).map((v) => String(v).trim().toLowerCase()).filter(Boolean))];
// Auto-Submitted auto-replied or auto-generated, with no value that disagrees.
export const autoMarked = (m: Mail) => { const v = autos(m); return v.length === 1 && (v[0] === "auto-replied" || v[0] === "auto-generated"); };
// Where a message is shown, nothing more: conflicting evidence keeps it visible as human mail.
export const collapsed = (m: Mail) => (autos(m).length ? autoMarked(m) : !!m.weak);
// His own choice is the only exemption: that sender's mail that arrived (by the receiving server's time)
// strictly after his mark, out of the request's thread, and only when it carries Auto-Submitted auto-*; a
// missing header still holds.
const exempt = (m: Mail, d: Pick<Dependency, "thread">, marks: Mark[]) =>
  m.thread !== d.thread && autoMarked(m) && marks.some((k) => k.address === addr(m.from) && time(m.at) > time(k.at));
// Every unacknowledged message from the party holds a nudge; no classification lets one skip the hold.
export const holding = (mail: Mail[], d: Dependency, acked = d.acked, marks = d.automatic) =>
  mail.filter((m) => fromParty(m, d) && !acked.includes(m.id) && !exempt(m, d, marks));
const last = (mail: Mail[], d: Dependency) =>
  mail.filter((m) => fromParty(m, d)).reduce<Mail | null>((a, m) => (!a || time(m.logged) >= time(a.logged) ? m : a), null)?.id ?? null;

// What he is shown, recorded by the keeper so a tap is checked against exactly it. An approval shows
// every unacknowledged message from the party expanded; a hold shows the messages that triggered it;
// the reply list folds automatic mail into its collapsed block.
function snap(d: Dependency, mail: Mail[], kind: Snap["kind"], iso: string, why?: string, n = d.nudge): string {
  const pick = kind === "hold" ? holding(mail, d) : mail.filter((m) => fromParty(m, d) && !d.acked.includes(m.id));
  const fold = (m: Mail) => kind === "list" && collapsed(m);
  // One reply list while what it shows is unchanged: the same snapshot, so its ask stands.
  const cur = kind === "list" && d.list ? d.snaps[d.list] : undefined;
  if (cur && cur.version === d.version && JSON.stringify([cur.shown, cur.collapsed]) === JSON.stringify([pick.filter((m) => !fold(m)).map((m) => m.id), pick.filter(fold).map((m) => m.id)]))
    return d.list!;
  const id = `${d.id}.${++d.n}`;
  d.snaps[id] = { kind, version: d.version, at: iso, shown: pick.filter((m) => !fold(m)).map((m) => m.id), collapsed: pick.filter(fold).map((m) => m.id),
    who: Object.fromEntries(pick.map((m) => [m.id, addr(m.from)])), thread: pick.filter((m) => m.thread === d.thread).map((m) => m.id), ...(why ? { why } : {}),
    ...(kind !== "list" && n ? { envelope: n.envelope, hash: n.hash } : {}) };
  if (kind === "list") d.list = id;
  return id;
}
// The noise budget's ledger (its count is shown in a later part): an approval ask is charged once, however
// often it is shown again; a held send once a day, however many messages or repeat holds.
// The ledger keeps the budget window only (a live nudge's own charge stays while it is live).
export const CHARGE_DAYS = 7;
function prune(s: Commitments, today: string) {
  const live = new Set((s.deps ?? []).flatMap((d) => (d.nudge ? [d.nudge.id] : [])));
  if (s.charges) s.charges = s.charges.filter((x) => x.day >= addDays(today, -CHARGE_DAYS) || live.has(x.key));
}
export function charge(s: Commitments, key: string, day: string): boolean {
  const l = (s.charges ??= []);
  if (l.some((x) => x.key === key && (x.day === day || !key.startsWith("hold:")))) return false;
  l.push({ key, day });
  return true;
}
// "Sent as a reply arrived": a message from the party, as the party stood at that send, that arrived
// before a nudge went (an arrival time that can't be read counts as before) and would have held it under
// the acknowledged set and marks in force then. Run wherever the mail log is read, and once a keeper
// round, so one logged hours late, after the wait ended, is still flagged.
export function flagLate(s: Commitments, mail: Mail[]): boolean {
  let any = false;
  for (const d of s.deps ?? []) for (const n of d.past) if (n.sent) {
    const then = { ...d, addresses: n.sent.addresses, domain: n.sent.domain };
    for (const m of mail) if (fromParty(m, then) && !(time(m.at) >= time(n.sent.at)) && !n.sent.acked.includes(m.id) && !exempt(m, d, n.sent.automatic) && !n.sent.late.includes(m.id)) {
      n.sent.late.push(m.id);
      any = true;
    }
  }
  return any;
}

// A Discord message already counted, for a commitment or as a tap on any dependency, counts for no other.
// A tap may land on the ask that kept a chase (chaseOk): that ask is his to answer.
export function usedBy(s: Commitments, id: string, chaseOk = false): string | null {
  const c = s.list.find((x) => x.released?.message === id
    || (x.kept && "message" in x.kept.evidence && x.kept.evidence.message === id && !(chaseOk && x.kept.evidence.type === "ask-sent")));
  return c?.id ?? (s.deps ?? []).find((d) => d.taps.includes(id))?.id ?? null;
}

// The exact ask the keeper makes for a snapshot: its words and its buttons. Cain posts exactly this
// (record.sh ask-text), and a tap counts only when the link's record of the ask it landed on matches it.
export const LABELS: Record<Snap["kind"], string[]> = { approval: [APPROVE, DROP], hold: [SEND_ANYWAY, ANSWER, DROP], list: [SEEN, ANSWER, AUTO, HUMAN] };
const count = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
export function askText(d: Dependency, id: string): { text: string; options: string[] } | null {
  const sn = Object.hasOwn(d.snaps, id) ? d.snaps[id] : null;
  if (!sn) return null;
  const n = sn.shown.length, k = sn.collapsed.length;
  const to = sn.envelope ? ` It goes to ${count(recipients(sn.envelope).length, "address")} of theirs, subject "${sn.envelope.subject}".` : "";
  const text = sn.kind === "approval" ? `Send the reminder to ${d.party}?${to}${n ? ` Approving also marks as seen the ${count(n, "message")} from them shown with it.` : ""}`
    : sn.kind === "hold" ? `The reminder to ${d.party} is held: ${sn.why ?? "a message from them came in"}. ${count(n, "message")} from them shown here. Send it anyway?`
    : `${count(n, "message")} from ${d.party} since your request${k ? `, and ${k} automatic folded below` : ""}. Mark them seen?`;
  return { text, options: [...LABELS[sn.kind]] };
}
// The link keeps an ask's words as this excerpt (link/core.ts excerpt): the binding is to that record.
export const excerpt = (text: string, n = 150) => { const t = (text ?? "").replace(/\s+/g, " ").trim(); return t.length <= n ? t : t.slice(0, n - 3) + "..."; };
// Its record of the ask matches the keeper's rendering: words and buttons, exactly.
function asShown(m: any, d: Dependency, id: string): string | null {
  const r = askText(d, id);
  if (!r) return "that ask isn't one the keeper made";
  if (!m.q || typeof m.q.q !== "string" || !m.q.q) return "the link's record of that ask has no words";
  if (m.q.q !== excerpt(r.text) || !Array.isArray(m.labels) || JSON.stringify(m.labels) !== JSON.stringify(r.options))
    return "that ask's words or buttons differ from what the keeper made for it";
  return null;
}

export function waitOpProblem(o: any): string | null {
  const at = `${o.op} ${o.item}`;
  if (o.op === "hand") {
    if (typeof o.party !== "string" || !o.party.trim() || o.party.length > 80 || /[|\u0000-\u001f]/.test(o.party)) return `${at}: needs party, the name of who it waits on`;
    if (!mid(o.request)) return `${at}: needs request, the mail log's id of the approved message that asked them`;
    return okDay(o.chase) ? null : `${at}: needs chase, the first chase date, YYYY-MM-DD`;
  }
  if (typeof o.dep !== "string" || !DID.test(o.dep)) return `${at}: needs dep, like D1`;
  if (o.op === "nudge" && !mid(o.draft)) return `${at}: needs draft, the mail log's id of the drafted nudge`;
  if (o.op === "tap" && !(typeof o.message === "string" && SNOW.test(o.message))) return `${at}: needs message, the Discord id of the ask he tapped`;
  return null;
}

// tap: the link's own record of one message (undefined: none; null: its records can't be read now).
// release: his tap ended the item's last outstanding commitment here (as his release does): the keeper
// names the next one.
export type WaitEnv = { s: Commitments; item: string; open: boolean; at: Date; iso: string; tz: string; mail: MailRead; tap: (id: string) => any;
  release?: () => void };
export type Why = { why: string; retry?: boolean };
// A tap that wasn't used, carried on the request's outcome apart from its notes, so Cain always hears it, once:
// the tap's message id, why it wasn't used, and the snapshot to show again (null: nothing waits on his tap now).
export type Unused = { tap: string; why: string; again: string | null };
export type Done = { note?: string; unused?: Unused };   // applied; note: what the request's status says beyond done
const NOMAIL: Why = { why: "the mail log can't be read now; send it again in a minute", retry: true };
// No mail log at all: the mail pull isn't installed (true for this whole version). Not a retry.
const NOPULL: Why = { why: "the mail pull isn't installed yet: there is no mail log to check against" };
// The mail log as the keeper hands it over: its records, null when it can't be read, "missing" when there is none.
export type MailRead = MailLog | "missing";
const noMail = (m: MailRead): m is null | "missing" => m === null || m === "missing";
const NOLINK: Why = { why: "the link's records can't be read now, so his tap can't be checked; send it again in a minute", retry: true };
const posted = (m: any, id: string) => (typeof m.posted === "number" ? m.posted : Number((BigInt(id) >> 22n) + 1420070400000n));

function chase(e: WaitEnv, d: Dependency, due: string) {
  e.s.list.push({ id: `K${e.s.next++}`, item: d.item, step: { type: "chase", text: `chase ${d.party}: ask him to approve a nudge, or record the reply`, dep: d.id },
    due, waits: "assistant", class: "assistant", made: e.iso, by: "keeper", state: "outstanding" });
}
function dropNudge(d: Dependency) {
  if (!d.nudge) return;
  d.nudge.state = "dropped";
  d.past.push(d.nudge);
  delete d.nudge;
}
// The dependency ends only on his tap: "this is the answer" keeps its chases and its send commitment;
// his release releases them. A pending nudge goes with it.
function endDep(s: Commitments, d: Dependency, how: "answer" | "release", message: string, at: Date, tz: string, reply?: string) {
  const iso = at.toISOString();
  d.state = "ended";
  d.ended = { at: iso, how, message, ...(reply ? { reply } : {}) };
  for (const c of s.list) if (c.state === "outstanding" && c.step.dep === d.id) {
    const late = isOverdue(c, at, tz);
    delete c.held;
    if (how === "answer") { c.state = "kept"; c.kept = { at: iso, evidence: { type: "answer", message, reply: reply! }, late }; }
    else { c.state = "released"; c.released = { at: iso, message }; }
  }
  dropNudge(d);
  // What an ended request no longer needs: its snapshots and taps (a tap on it is refused as ended).
  d.snaps = {};
  d.taps = [];
  delete d.list;
}
// His Release tap on a chase ends its dependency; on a send commitment it drops that nudge.
export function onRelease(s: Commitments, c: Commitment, message: string, at: Date, tz: string) {
  const d = s.deps?.find((x) => x.id === c.step.dep);
  if (d && c.step.type === "chase") endDep(s, d, "release", message, at, tz);
  else if (d?.nudge?.commitment === c.id) dropNudge(d);
}

export function planWaiting(o: any, e: WaitEnv): Why | Done {
  const s = e.s, deps = (s.deps ??= []), today = dayOf(e.at, e.tz), at = `${o.op} ${e.item}`;
  if (noMail(e.mail)) return e.mail === "missing" ? NOPULL : NOMAIL;
  const mail = e.mail.messages;
  flagLate(s, mail);
  prune(s, today);
  if (o.op === "hand") {
    if (!e.open) return { why: `${at}: only an open item is handed to a third party` };
    // Evidence of the request: the mail log's own record of that message, sent on his approval, to that party.
    const m = mail.find((x) => x.id === o.request);
    if (!m || m.dir !== "out" || !m.approved || !m.to?.length) return { why: `${at}: the mail log has no record of ${clean(o.request, 60)} as a message sent on his approval` };
    if (m.item !== undefined && String(m.item).toUpperCase() !== e.item) return { why: `${at}: the mail log records ${clean(o.request, 60)} as sent for another item` };
    if (deps.some((d) => d.request === m.id)) return { why: `${at}: that message already has its dependency` };
    if (o.chase < today || o.chase > addDays(today, CHASE_DAYS)) return { why: `${at}: the first chase is due at most ${CHASE_DAYS} days out` };
    const d: Dependency = { id: `D${deps.length + 1}`, item: e.item, party: o.party.trim(), ...seedParty(m), request: m.id, thread: m.thread,
      ...(m.subject ? { subject: m.subject } : {}), asked: m.at, made: e.iso, by: "keeper", state: "outstanding", version: 1, acked: [], automatic: [], marked: {},
      snaps: {}, n: 0, taps: [], past: [], mismatches: [] };
    deps.push(d);
    chase(e, d, o.chase);
    return {};
  }
  const d = deps.find((x) => x.id === o.dep && x.item === e.item);
  if (!d) return { why: `${at}: ${o.dep} isn't a dependency of ${e.item}` };
  if (d.state !== "outstanding") return { why: `${at}: ${d.id} has ended` };
  if (o.op === "replies") {
    const id = snap(d, mail, "list", e.iso), sn = d.snaps[id];
    return sn.shown.length + sn.collapsed.length ? { note: `show ask ${id}` } : { why: `${at}: no unacknowledged message from ${d.party}` };
  }
  if (o.op === "nudge") {
    // One live nudge per request: a pending approval is reused, never duplicated.
    if (d.nudge) return { why: `${at}: ${d.id} already has a live nudge (${d.nudge.state}); its ask is ${d.nudge.snap}` };
    const body = e.mail.drafts?.[o.draft], env = e.mail.envelopes?.[o.draft];
    if (typeof body !== "string" || !env) return { why: `${at}: the mail log has no draft ${clean(o.draft, 60)} with its envelope` };
    // Every recipient, to and cc, is a known address of the party (a shared domain by exact address).
    const envelope = envelopeOf(env), others = recipients(envelope).filter((a) => !partyAddress(a, d));
    if (!envelope.to.length) return { why: `${at}: that draft has no recipient` };
    if (others.length) return { why: `${at}: that draft also goes to ${clean(others.join(", "), 120)}, not a known address of ${d.party}` };
    d.nudge = { id: `${d.id}.N${d.past.length + 1}`, draft: o.draft, body, envelope, hash: seal(body, envelope), state: "asked", snap: "", version: d.version, asked: e.iso };
    d.nudge.snap = snap(d, mail, "approval", e.iso);
    charge(s, d.nudge.id, today);
    return { note: `show ask ${d.nudge.snap}` };
  }
  // His tap, as the link recorded it on an ask whose question is one of this dependency's snapshots.
  const m = e.tap(o.message);
  if (m === null) return NOLINK;
  if (!m || m.kind !== "ask" || String(m.item ?? "").toUpperCase() !== e.item) return { why: `${at}: the link has no ask about ${e.item} with that id` };
  const sn = typeof m.question === "string" && Object.hasOwn(d.snaps, m.question) ? d.snaps[m.question] : null;
  if (!sn) return { why: `${at}: that ask isn't one the keeper made for ${d.id}` };
  if (m.outcome !== "answered" || m.words === true || typeof m.label !== "string") return { why: `${at}: the link has no tap of his recorded on that ask` };
  if (!(posted(m, o.message) >= time(sn.at))) return { why: `${at}: that ask went out before what it shows was recorded` };
  const used = usedBy(s, o.message, true);
  if (used) return { why: `${at}: that tap already counted (${used})` };
  if (!LABELS[sn.kind].includes(m.label)) return { why: `${at}: he tapped "${clean(m.label, 40)}", which no waiting request offers` };
  d.taps.push(o.message);
  const n = d.nudge, c = s.list.find((x) => x.id === n?.commitment && x.state === "outstanding"), ids = [...sn.shown, ...sn.collapsed];
  const tapped = typeof m.off === "number" ? m.off : NaN;   // the link's time of his tap: when it took the buttons off
  const sender = typeof m.sender === "string" ? addr(m.sender) : "";
  // Every tap is checked against the ask it landed on, the snapshot's request version, and where the
  // request stands now; and what it names against what that ask showed.
  const bad = asShown(m, d, m.question)
    ?? (sn.version !== d.version ? "it was made against an earlier view of this request" : null)
    ?? (sn.kind !== "list" && !(n && n.snap === m.question && n.state === (sn.kind === "approval" ? "asked" : "held")) ? "that ask is no longer the reminder's current one" : null)
    ?? (sn.kind === "list" && d.list !== m.question ? "a newer reply list replaced that one" : null)
    ?? (sn.kind !== "list" && sn.hash !== n!.hash ? "the reminder changed since that ask" : null)
    ?? (m.label === SEEN && !(Array.isArray(m.excluded) && m.excluded.every((x: unknown) => typeof x === "string" && sn.shown.includes(x))) ? "its list of messages left out isn't one of the messages that view showed him" : null)
    ?? (m.label === ANSWER && !(typeof m.reply === "string" && ids.includes(m.reply)) ? "it names a message that view didn't show him" : null)
    ?? ((m.label === AUTO || m.label === HUMAN) && !Object.values(sn.who).includes(sender) ? "it names a sender that view didn't show him" : null)
    ?? ((m.label === AUTO || m.label === HUMAN) && !(tapped >= posted(m, o.message)) ? "the link has no time for that tap" : null)
    ?? ((m.label === AUTO || m.label === HUMAN) && Object.hasOwn(d.marked, sender) && !(tapped > time(d.marked[sender])) ? "his later choice for that sender already stands" : null);
  if (bad) {
    // Never applied, never dropped silently: the reason is kept, and the same kind of ask is made again
    // against the current view (the reminder's own ask while it waits on him; a reply list again as a
    // reply list), not charged again. Cain is told to show it.
    let again: string | null = null;
    if (sn.kind === "list") again = snap(d, mail, "list", e.iso);
    else if (n && (n.state === "asked" || n.state === "held")) again = n.snap = snap(d, mail, n.state === "asked" ? "approval" : "hold", e.iso, n.why);
    d.mismatches.push({ at: e.iso, tap: o.message, why: bad, snap: again });
    return { note: `applied: tap not used, ${bad}; ${again ? `show ask ${again} again` : "nothing waits on his tap now, so nothing is shown again"}`,
      unused: { tap: o.message, why: bad, again } };
  }
  // A held send goes back to the assistant due the next day: time it waited on him never counts as overdue.
  const unhold = (k: Commitment) => { if (k.held) { delete k.held; k.due = addDays(today, 1); } };
  const ack = (xs: string[]) => { for (const x of xs) if (!d.acked.includes(x)) d.acked.push(x); };
  // A new sender in the request's thread joins the known addresses only on his tap on its message (a
  // sender at the party's own domain already counts); never because it wrote into the thread.
  const know = (xs: string[]) => { for (const x of xs) if (sn.thread.includes(x) && sn.who[x] && !d.addresses.includes(sn.who[x])) d.addresses.push(sn.who[x]); };
  switch (m.label) {
    case APPROVE:     // acknowledges exactly the ids shown; the send is its own commitment, due the next day
      ack(sn.shown);
      know(sn.shown);
      n!.state = "approved";
      if (c) unhold(c);
      else {
        n!.commitment = `K${s.next}`;
        s.list.push({ id: `K${s.next++}`, item: d.item, step: { type: "nudge-send", text: `send the approved nudge to ${d.party}`, dep: d.id },
          due: addDays(today, 1), waits: "assistant", class: "assistant", made: e.iso, by: "keeper", state: "outstanding" });
      }
      return {};
    case SEND_ANYWAY:
      ack(sn.shown);
      know(sn.shown);
      n!.state = "approved";
      delete n!.why;
      if (c) unhold(c);
      return {};
    case SEEN: {      // acknowledges the batch minus his exclusions; ends nothing
      const seen = sn.shown.filter((x) => !m.excluded.includes(x));
      ack(seen);
      know(seen);
      return {};
    }
    case ANSWER:      // ends the dependency; if that leaves the item with nothing outstanding, the keeper names the next
      know([m.reply]);
      endDep(s, d, "answer", o.message, e.at, e.tz, m.reply);
      if (!s.list.some((x) => x.item === e.item && x.state === "outstanding")) e.release?.();
      return {};
    case DROP:        // drop this nudge, keep waiting: the dependency and its chase stay
      if (c) { c.state = "released"; c.released = { at: e.iso, message: o.message }; delete c.held; }
      dropNudge(d);
      return {};
    default: {        // his sender mark, stored at the time of his tap
      const when = new Date(tapped).toISOString();
      d.automatic = d.automatic.filter((k) => k.address !== sender);
      if (m.label === AUTO) d.automatic.push({ address: sender, at: when });
      d.marked[sender] = when;
      return {};
    }
  }
}

// Keeping a chase or a send commitment, on evidence the keeper reads itself.
export function keepWaiting(c: Commitment, o: any, e: WaitEnv): Why | { ev: Evidence } {
  const d = e.s.deps?.find((x) => x.id === c.step.dep), ev = o.evidence, today = dayOf(e.at, e.tz);
  if (!d) return { why: `${c.id} names no dependency` };
  if (noMail(e.mail)) return e.mail === "missing" ? NOPULL : NOMAIL;
  flagLate(e.s, e.mail.messages);
  prune(e.s, today);
  if (c.step.type === "chase") {
    // Met only by the ask about the live nudge: its question is the nudge's current snapshot, the nudge
    // waits on him, the snapshot was made after this chase and the ask posted after both, as the link
    // recorded it, words and buttons as the keeper made them. One ask keeps at most one chase.
    const m = e.tap(ev.message);
    if (m === null) return NOLINK;
    const n = d.nudge, sn = n && m && m.question === n.snap && Object.hasOwn(d.snaps, n.snap) ? d.snaps[n.snap] : null, p = m ? posted(m, ev.message) : NaN;
    if (!m || m.kind !== "ask" || String(m.item ?? "").toUpperCase() !== c.item || !n || (n.state !== "asked" && n.state !== "held") || !sn
      || !(time(sn.at) >= time(c.made)) || !(p >= time(sn.at) && p >= time(c.made)) || asShown(m, d, n.snap))
      return { why: `the link has no ask about ${d.id}'s live nudge, made and sent to him after ${c.id} was made` };
    const used = usedBy(e.s, ev.message);
    if (used) return { why: `that ask already counted (${used})` };
    if (!okDay(o.next) || o.next < today || o.next > addDays(today, CHASE_DAYS)) return { why: `a kept chase names the next chase date (next), at most ${CHASE_DAYS} days out` };
    chase(e, d, o.next);
    return { ev: { type: "ask-sent", message: ev.message, check: { at: e.iso, replies: e.mail.messages.filter((x) => fromParty(x, d)).length, nudge: n.state } } };
  }
  // A message sent: the mail log's record of the one message sent from the draft he approved, to that party.
  const n = d.past.find((x) => x.commitment === c.id), m = e.mail.messages.find((x) => x.id === ev.message);
  const env = m && envelopeOf(m), all = env ? recipients(env) : [];
  if (!n?.sent || n.sent.message !== ev.message || !m || m.dir !== "out" || m.draft !== n.draft || !(time(m.at) >= time(c.made))
    || !env!.to.length || !all.every((t) => partyAddress(t, d)) || JSON.stringify([env!.to, env!.cc]) !== JSON.stringify([n.envelope.to, n.envelope.cc]))
    return { why: `the mail log has no record of ${clean(ev.message, 60)} as the approved nudge sent to ${d.party}` };
  return { ev: { type: "message-sent", message: ev.message } };
}

// The recheck and the send, one bounded step. Nothing calls it yet; its I/O boundaries and their error contracts:
// - pull: reads mail fresh. null or a throw: mail can't be read now, so the send holds.
// - save(s): writes the store durably (the keeper's write path), before anything is sent. false or a throw:
//   nothing is sent and the step is refused, the nudge left approved.
// - lookup(key): the mail side's record of a send under that idempotency key (null: none). A throw: the
//   outcome stays unknown, nothing is sent.
// - send(req, still): the one call that compares and sends. It sends only while the draft's text still has
//   req.body's hash and its envelope is exactly req.envelope, and still(mail) holds for the mail as that call
//   sees it; under a key it already sent it never sends again and returns that send. It returns the sent
//   message, or null when it sent nothing (the party's mail moved). A throw: the outcome is unknown, the
//   "sending" mark stays, and the next step looks the key up before anything else.
// The window is made as small as one call allows, not closed: flagLate marks what slips through.
export type SendReq = { draft: string; body: string; envelope: Envelope; key: string };
export type SendIo = { pull: () => MailLog; save: (s: Commitments) => boolean | void; lookup: (key: string) => { id: string; at: string } | null;
  send: (req: SendReq, still: (mail: Mail[]) => boolean) => { id: string; at: string } | null };
export function sendStep(s: Commitments, dep: string, io: SendIo, now: Date, tz = "America/New_York"): { state: "sent" | "held" | "refused" | "unknown"; why: string } {
  const d = s.deps?.find((x) => x.id === dep), n = d?.nudge, c = s.list.find((x) => x.id === n?.commitment), iso = now.toISOString();
  // His approval binds to the dependency and the request version: both rechecked immediately before sending.
  if (!d || d.state !== "outstanding" || !n || (n.state !== "approved" && n.state !== "sending") || n.version !== d.version || !c || c.state !== "outstanding")
    return { state: "refused", why: "no approved nudge for this request as it stands" };
  const unknown = { state: "unknown" as const, why: "the send's outcome is unknown; the next step looks its key up before anything is sent" };
  const done = (sent: { id: string; at: string }, log: MailLog) => {
    n.state = "sent";
    delete n.sending;
    n.sent = { message: sent.id, at: sent.at, acked: [...d.acked], automatic: [...d.automatic], late: [], addresses: [...d.addresses], ...(d.domain ? { domain: d.domain } : {}) };
    d.past.push(n);
    delete d.nudge;
    d.version++;
    // A failed final read never discards the send: lateness is judged on what was read before it.
    let fresh: MailLog = null;
    try { fresh = io.pull(); } catch { fresh = null; }
    const msgs = fresh?.messages ?? log?.messages;
    if (msgs) flagLate(s, msgs);
    return { state: "sent" as const, why: sent.id };
  };
  // A step cut off after its mark: the mail side's record of that key decides, before anything else.
  if (n.state === "sending") {
    let was: { id: string; at: string } | null;
    try { was = io.lookup(n.sending!.key); } catch { return unknown; }
    if (was) return done(was, null);
  }
  // Every hold waits on him: one decision, its triggering messages individually shown, charged once a day.
  const hold = (why: string, mail: Mail[], again = false) => {
    n.state = again ? "asked" : "held";
    n.why = why;
    delete n.sending;
    c.held = { at: iso, why };
    n.snap = snap(d, mail, again ? "approval" : "hold", iso, why);
    charge(s, `hold:${c.id}`, dayOf(now, tz));
    return { state: "held" as const, why };
  };
  let log: MailLog = null;
  for (let i = 0; i < SEND_TRIES; i++) {
    try { log = io.pull(); } catch { log = null; }
    const age = log ? now.getTime() - time(log.pulled) : NaN;
    if (!log || !(age >= 0 && age <= FRESH_MS)) return hold("fresh mail couldn't be read before the send", log?.messages ?? []);
    // The whole envelope, with the text, against what he approved.
    const body = log.drafts?.[n.draft], env = log.envelopes?.[n.draft];
    const envelope = env ? envelopeOf(env) : null;
    if (typeof body !== "string" || !envelope || seal(body, envelope) !== n.hash || recipients(envelope).some((a) => !partyAddress(a, d))) {
      if (typeof body === "string" && envelope) Object.assign(n, { body, envelope, hash: seal(body, envelope) });
      return hold("the draft changed since he approved it", log.messages, true);
    }
    if (holding(log.messages, d).length) return hold("a message from the party he hasn't acknowledged", log.messages);
    // The durable mark, with its idempotency key, before the first send: a save that fails sends nothing.
    if (n.state !== "sending") {
      n.state = "sending";
      n.sending = { key: `${n.id}.v${d.version}`, at: iso };
      let saved = false;
      try { saved = io.save(s) !== false; } catch { saved = false; }
      if (!saved) { n.state = "approved"; delete n.sending; return { state: "refused", why: "the sending mark couldn't be saved, so nothing was sent" }; }
    }
    const latest = last(log.messages, d);
    let sent: { id: string; at: string } | null;
    try { sent = io.send({ draft: n.draft, body: n.body, envelope: n.envelope, key: n.sending!.key }, (mail) => last(mail, d) === latest && !holding(mail, d).length); }
    catch { return unknown; }
    if (sent) return done(sent, log);
  }
  let fresh: MailLog = null;
  try { fresh = io.pull(); } catch { fresh = null; }
  return hold("the party's mail kept arriving during the send", (fresh ?? log)?.messages ?? []);
}
