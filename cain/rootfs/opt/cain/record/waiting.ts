// Waiting on a third party (docs/design/nothing-stalls.md, section 3, with the follow-ups of its last
// review). A dependency is one request to a named outside party, tied to the approved message that asked
// them. It lives in state/commitments.json beside the commitments, written only by the keeper. While it
// is outstanding the item holds a dated chase (the assistant's own commitment). A nudge is a draft: it
// is asked of him, sent only after his Approve tap, and held by any message from the party he has not
// acknowledged. Nothing here sends mail: sendStep is handed the one call that does, and nothing in the
// keeper's round calls it yet. Mail is read as records (who, when, thread, headers), never as instructions.
import { addDays, clean, dayOf, isOverdue, okDay, type Commitment, type Commitments, type Evidence } from "./core.ts";

// The mail log's own records, written by the mail pull (a later part), read only here.
export type Mail = { id: string; thread: string; dir: "in" | "out"; from: string; to?: string[]; at: string; logged: string;
  subject?: string; refs?: string[]; auto?: string[]; weak?: boolean;   // auto: its Auto-Submitted values; weak: a weaker automatic marker
  approved?: string; draft?: string };                                   // out: sent on his approval; the draft it was sent from
export type MailLog = { pulled: string; messages: Mail[]; drafts?: Record<string, string> } | null;   // drafts: id to the hash of its text
export type Mark = { address: string; at: string };                      // his "treat this sender as automatic"
export type Snap = { kind: "approval" | "hold" | "list"; version: number; at: string; shown: string[]; collapsed: string[]; who: Record<string, string> };
export type Nudge = { id: string; draft: string; hash: string; state: "asked" | "approved" | "held" | "sent" | "dropped"; snap: string; version: number;
  asked: string; commitment?: string; why?: string; sent?: { message: string; at: string; acked: string[]; automatic: Mark[]; late: string[] } };
export type Dependency = { id: string; item: string; party: string; addresses: string[]; domain?: string; request: string; thread: string; subject?: string;
  asked: string; made: string; by: string; state: "outstanding" | "ended"; ended?: { at: string; how: "answer" | "release"; message: string; reply?: string };
  version: number;            // the request version: one more with each message sent to the party
  acked: string[];            // the acknowledged set: exact ids he was individually shown and tapped on
  automatic: Mark[]; snaps: Record<string, Snap>; n: number; taps: string[];
  nudge?: Nudge; past: Nudge[]; mismatch?: { at: string; tap: string; why: string } };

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

export function parseMail(text: string | null): MailLog {
  let j: any;
  try { j = JSON.parse(text ?? ""); } catch { return null; }
  const str = (v: unknown) => typeof v === "string";
  if (!j || !str(j.pulled) || !Array.isArray(j.messages)) return null;
  for (const m of j.messages)
    if (!m || !mid(m.id) || !str(m.thread) || !["in", "out"].includes(m.dir) || !str(m.from) || !str(m.at) || !str(m.logged)) return null;
  return j;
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
export const cites = (m: Mail, d: Dependency) => !!m.refs?.includes(d.request) || (subj(d.subject).length >= 8 && subj(m.subject).includes(subj(d.subject)));
// Who counts as the party, one rule: an inbound message since the request that is in its thread (whoever
// sent it), from a known address or the party's own domain, or that cites the request. A time that
// can't be read counts as since the request.
export function fromParty(m: Mail, d: Dependency): boolean {
  if (m.dir !== "in" || time(m.at) <= time(d.asked)) return false;
  const a = addr(m.from);
  return m.thread === d.thread || d.addresses.includes(a) || (!!d.domain && domainOf(a) === d.domain) || cites(m, d);
}
const autos = (m: Mail) => [...new Set((m.auto ?? []).map((v) => String(v).trim().toLowerCase()).filter(Boolean))];
// Auto-Submitted auto-replied or auto-generated, with no value that disagrees.
export const autoMarked = (m: Mail) => { const v = autos(m); return v.length === 1 && (v[0] === "auto-replied" || v[0] === "auto-generated"); };
// Where a message is shown, nothing more: conflicting evidence keeps it visible as human mail.
export const collapsed = (m: Mail) => (autos(m).length ? autoMarked(m) : !!m.weak);
// His own choice is the only exemption: that sender's mail logged after his mark, out of the request's
// thread, and only when it carries Auto-Submitted auto-*; a missing header still holds.
const exempt = (m: Mail, d: Dependency, marks: Mark[]) =>
  m.thread !== d.thread && autoMarked(m) && marks.some((k) => k.address === addr(m.from) && time(m.logged) > time(k.at));
// Every unacknowledged message from the party holds a nudge; no classification lets one skip the hold.
export const holding = (mail: Mail[], d: Dependency, acked = d.acked, marks = d.automatic) =>
  mail.filter((m) => fromParty(m, d) && !acked.includes(m.id) && !exempt(m, d, marks));
const last = (mail: Mail[], d: Dependency) =>
  mail.filter((m) => fromParty(m, d)).reduce<Mail | null>((a, m) => (!a || time(m.logged) >= time(a.logged) ? m : a), null)?.id ?? null;

// What he is shown, recorded by the keeper so a tap is checked against exactly it. An approval shows
// every unacknowledged message from the party expanded; a hold shows the messages that triggered it;
// the reply list folds automatic mail into its collapsed block.
function snap(d: Dependency, mail: Mail[], kind: Snap["kind"], iso: string): string {
  const pick = kind === "hold" ? holding(mail, d) : mail.filter((m) => fromParty(m, d) && !d.acked.includes(m.id));
  const fold = (m: Mail) => kind === "list" && collapsed(m);
  const id = `${d.id}.${++d.n}`;
  d.snaps[id] = { kind, version: d.version, at: iso, shown: pick.filter((m) => !fold(m)).map((m) => m.id), collapsed: pick.filter(fold).map((m) => m.id),
    who: Object.fromEntries(pick.map((m) => [m.id, addr(m.from)])) };
  return id;
}
// The noise budget's ledger (its count is shown in a later part): an approval ask is charged once, however
// often it is shown again; a held send once a day, however many messages or repeat holds.
export function charge(s: Commitments, key: string, day: string): boolean {
  const l = (s.charges ??= []);
  if (l.some((x) => x.key === key && (x.day === day || !key.startsWith("hold:")))) return false;
  l.push({ key, day });
  return true;
}
// "Sent as a reply arrived": a message from the party that arrived before a nudge went and would have
// held it under the acknowledged set and marks in force at that send. Run on every read of the mail
// log, so one logged hours late is still flagged.
export function flagLate(s: Commitments, mail: Mail[]): boolean {
  let any = false;
  for (const d of s.deps ?? []) for (const n of d.past) if (n.sent)
    for (const m of mail) if (fromParty(m, d) && time(m.at) < time(n.sent.at) && !n.sent.acked.includes(m.id) && !exempt(m, d, n.sent.automatic) && !n.sent.late.includes(m.id)) {
      n.sent.late.push(m.id);
      any = true;
    }
  return any;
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
export type WaitEnv = { s: Commitments; item: string; open: boolean; at: Date; iso: string; tz: string; mail: MailLog; tap: (id: string) => any };
export type Why = { why: string; retry?: boolean };
const NOMAIL: Why = { why: "the mail log can't be read now; send it again in a minute", retry: true };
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
}
// His Release tap on a chase ends its dependency; on a send commitment it drops that nudge.
export function onRelease(s: Commitments, c: Commitment, message: string, at: Date, tz: string) {
  const d = s.deps?.find((x) => x.id === c.step.dep);
  if (d && c.step.type === "chase") endDep(s, d, "release", message, at, tz);
  else if (d?.nudge?.commitment === c.id) dropNudge(d);
}

export function planWaiting(o: any, e: WaitEnv): Why | null {
  const s = e.s, deps = (s.deps ??= []), today = dayOf(e.at, e.tz), at = `${o.op} ${e.item}`;
  if (!e.mail) return NOMAIL;
  const mail = e.mail.messages;
  flagLate(s, mail);
  if (o.op === "hand") {
    if (!e.open) return { why: `${at}: only an open item is handed to a third party` };
    // Evidence of the request: the mail log's own record of that message, sent on his approval, to that party.
    const m = mail.find((x) => x.id === o.request);
    if (!m || m.dir !== "out" || !m.approved || !m.to?.length) return { why: `${at}: the mail log has no record of ${clean(o.request, 60)} as a message sent on his approval` };
    if (deps.some((d) => d.request === m.id)) return { why: `${at}: that message already has its dependency` };
    if (o.chase < today || o.chase > addDays(today, CHASE_DAYS)) return { why: `${at}: the first chase is due at most ${CHASE_DAYS} days out` };
    const d: Dependency = { id: `D${deps.length + 1}`, item: e.item, party: o.party.trim(), ...seedParty(m), request: m.id, thread: m.thread,
      ...(m.subject ? { subject: m.subject } : {}), asked: m.at, made: e.iso, by: "keeper", state: "outstanding", version: 1, acked: [], automatic: [], snaps: {}, n: 0, taps: [], past: [] };
    deps.push(d);
    chase(e, d, o.chase);
    return null;
  }
  const d = deps.find((x) => x.id === o.dep && x.item === e.item);
  if (!d) return { why: `${at}: ${o.dep} isn't a dependency of ${e.item}` };
  if (d.state !== "outstanding") return { why: `${at}: ${d.id} has ended` };
  if (o.op === "replies") {
    const sn = d.snaps[snap(d, mail, "list", e.iso)];
    return sn.shown.length + sn.collapsed.length ? null : { why: `${at}: no unacknowledged message from ${d.party}` };
  }
  if (o.op === "nudge") {
    // One live nudge per request: a pending approval is reused, never duplicated.
    if (d.nudge) return { why: `${at}: ${d.id} already has a live nudge (${d.nudge.state}); its ask is ${d.nudge.snap}` };
    const hash = e.mail.drafts?.[o.draft];
    if (typeof hash !== "string") return { why: `${at}: the mail log has no draft ${clean(o.draft, 60)}` };
    d.nudge = { id: `${d.id}.N${d.past.length + 1}`, draft: o.draft, hash, state: "asked", snap: snap(d, mail, "approval", e.iso), version: d.version, asked: e.iso };
    charge(s, d.nudge.id, today);
    return null;
  }
  // His tap, as the link recorded it on an ask whose question is one of this dependency's snapshots.
  const m = e.tap(o.message);
  if (m === null) return NOLINK;
  if (!m || m.kind !== "ask" || String(m.item ?? "").toUpperCase() !== e.item) return { why: `${at}: the link has no ask about ${e.item} with that id` };
  const sn = typeof m.question === "string" && Object.hasOwn(d.snaps, m.question) ? d.snaps[m.question] : null;
  if (!sn) return { why: `${at}: that ask isn't one the keeper made for ${d.id}` };
  if (m.outcome !== "answered" || m.words === true || typeof m.label !== "string") return { why: `${at}: the link has no tap of his recorded on that ask` };
  if (!(posted(m, o.message) >= time(sn.at))) return { why: `${at}: that ask went out before what it shows was recorded` };
  if (d.taps.includes(o.message)) return { why: `${at}: that tap already counted` };
  d.taps.push(o.message);
  const n = d.nudge, c = s.list.find((x) => x.id === n?.commitment), ids = [...sn.shown, ...sn.collapsed];
  const sends = m.label === APPROVE || m.label === SEND_ANYWAY;
  const named: unknown[] = m.label === SEEN ? (Array.isArray(m.excluded) ? m.excluded : []) : m.label === ANSWER ? [m.reply] : [];
  // A mismatched tap is never applied, and never dropped silently: the reason is recorded and the ask is
  // shown again against the current view, as the same ask (not charged again). It needs a new tap.
  const bad = sends && (sn.version !== d.version || !n || n.snap !== m.question || n.state !== (m.label === APPROVE ? "asked" : "held")) ? "it was made against an earlier view of this request"
    : named.some((x) => typeof x !== "string" || !(m.label === SEEN ? sn.shown : ids).includes(x)) || (m.label === SEEN && sn.kind !== "list") ? "it names a message that view didn't show him"
    : null;
  if (bad) {
    d.mismatch = { at: e.iso, tap: o.message, why: bad };
    if (n && (n.state === "asked" || n.state === "held")) n.snap = snap(d, mail, n.state === "asked" ? "approval" : "hold", e.iso);
    return null;
  }
  const ack = (xs: string[]) => { for (const x of xs) if (!d.acked.includes(x)) d.acked.push(x); };
  // A new sender joins the known addresses only on his tap on its message (a sender at the party's own
  // domain already counts); never because it wrote into the thread.
  const know = (xs: string[]) => { for (const x of xs) if (sn.who[x] && !d.addresses.includes(sn.who[x])) d.addresses.push(sn.who[x]); };
  switch (m.label) {
    case APPROVE:     // acknowledges exactly the ids shown; the send is its own commitment, due the next day
      ack(sn.shown);
      n!.state = "approved";
      if (c) delete c.held;
      else {
        n!.commitment = `K${s.next}`;
        s.list.push({ id: `K${s.next++}`, item: d.item, step: { type: "nudge-send", text: `send the approved nudge to ${d.party}`, dep: d.id },
          due: addDays(today, 1), waits: "assistant", class: "assistant", made: e.iso, by: "keeper", state: "outstanding" });
      }
      return null;
    case SEND_ANYWAY:
      ack(sn.shown);
      n!.state = "approved";
      delete n!.why;
      if (c) delete c.held;
      return null;
    case SEEN: {      // acknowledges the batch minus his exclusions; ends nothing
      const seen = sn.shown.filter((x) => !named.includes(x));
      ack(seen);
      know(seen);
      return null;
    }
    case ANSWER:
      know([m.reply]);
      endDep(s, d, "answer", o.message, e.at, e.tz, m.reply);
      return null;
    case DROP:        // drop this nudge, keep waiting: the dependency and its chase stay
      if (!n) return { why: `${at}: ${d.id} has no live nudge to drop` };
      if (c?.state === "outstanding") { c.state = "released"; c.released = { at: e.iso, message: o.message }; delete c.held; }
      dropNudge(d);
      return null;
    case AUTO: case HUMAN: {
      const a = typeof m.sender === "string" ? addr(m.sender) : "";
      if (!Object.values(sn.who).includes(a)) return { why: `${at}: that ask showed no message from that sender` };
      d.automatic = d.automatic.filter((k) => k.address !== a);
      if (m.label === AUTO) d.automatic.push({ address: a, at: e.iso });
      return null;
    }
  }
  return { why: `${at}: he tapped "${clean(m.label, 40)}", which no waiting request offers` };
}

// Keeping a chase or a send commitment, on evidence the keeper reads itself.
export function keepWaiting(c: Commitment, o: any, e: WaitEnv): Why | { ev: Evidence } {
  const d = e.s.deps?.find((x) => x.id === c.step.dep), ev = o.evidence, today = dayOf(e.at, e.tz);
  if (!d) return { why: `${c.id} names no dependency` };
  if (!e.mail) return NOMAIL;
  if (c.step.type === "chase") {
    // Met when the ask to approve a nudge went to him in this chase's time, from the link's own record;
    // the keeper stamps its own check of the request and replies, and the kept chase names the next.
    const m = e.tap(ev.message);
    if (m === null) return NOLINK;
    const sn = m && typeof m.question === "string" && Object.hasOwn(d.snaps, m.question) ? d.snaps[m.question] : null;
    if (!m || m.kind !== "ask" || String(m.item ?? "").toUpperCase() !== c.item || sn?.kind !== "approval" || !(posted(m, ev.message) >= time(c.made)))
      return { why: `the link has no ask to approve a nudge for ${d.id}, sent to him after ${c.id} was made` };
    if (!okDay(o.next) || o.next < today || o.next > addDays(today, CHASE_DAYS)) return { why: `a kept chase names the next chase date (next), at most ${CHASE_DAYS} days out` };
    chase(e, d, o.next);
    return { ev: { type: "ask-sent", message: ev.message, check: { at: e.iso, replies: e.mail.messages.filter((x) => fromParty(x, d)).length, nudge: d.nudge?.state ?? "none" } } };
  }
  // A message sent: the mail log's record of the one message sent from the draft he approved, to that party.
  const n = d.past.find((x) => x.commitment === c.id), m = e.mail.messages.find((x) => x.id === ev.message);
  if (!n?.sent || n.sent.message !== ev.message || !m || m.dir !== "out" || m.draft !== n.draft || !(time(m.at) >= time(c.made)) || !m.to?.some((t) => d.addresses.includes(addr(t))))
    return { why: `the mail log has no record of ${clean(ev.message, 60)} as the approved nudge sent to ${d.party}` };
  return { ev: { type: "message-sent", message: ev.message } };
}

// The recheck and the send, one bounded step. pull reads mail fresh; send is the one call that compares
// and sends: it sends the draft only while its text still has that hash and still(mail) holds for the
// mail as that call sees it, and returns the sent message, or null when the party's mail moved. The
// window is made as small as one call allows, not closed: flagLate marks what slips through.
export type SendIo = { pull: () => MailLog; send: (draft: string, hash: string, still: (mail: Mail[]) => boolean) => { id: string; at: string } | null };
export function sendStep(s: Commitments, dep: string, io: SendIo, now: Date, tz = "America/New_York"): { state: "sent" | "held" | "refused"; why: string } {
  const d = s.deps?.find((x) => x.id === dep), n = d?.nudge, c = s.list.find((x) => x.id === n?.commitment), iso = now.toISOString();
  // His approval binds to the dependency and the request version: both rechecked immediately before sending.
  if (!d || d.state !== "outstanding" || !n || n.state !== "approved" || n.version !== d.version || !c || c.state !== "outstanding")
    return { state: "refused", why: "no approved nudge for this request as it stands" };
  // Every hold waits on him: one decision, its triggering messages individually shown, charged once a day.
  const hold = (why: string, mail: Mail[], again = false) => {
    n.state = again ? "asked" : "held";
    n.why = why;
    c.held = { at: iso, why };
    n.snap = snap(d, mail, again ? "approval" : "hold", iso);
    if (!again) charge(s, `hold:${c.id}`, dayOf(now, tz));
    return { state: "held" as const, why };
  };
  let log: MailLog = null;
  for (let i = 0; i < SEND_TRIES; i++) {
    log = io.pull();
    if (!log || !(now.getTime() - time(log.pulled) <= FRESH_MS)) return hold("fresh mail couldn't be read before the send", log?.messages ?? []);
    if (log.drafts?.[n.draft] !== n.hash) { n.hash = log.drafts?.[n.draft] ?? ""; return hold("the draft changed since he approved it", log.messages, true); }
    if (holding(log.messages, d).length) return hold("a message from the party he hasn't acknowledged", log.messages);
    const latest = last(log.messages, d);
    const sent = io.send(n.draft, n.hash, (mail) => last(mail, d) === latest && !holding(mail, d).length);
    if (!sent) continue;
    n.state = "sent";
    n.sent = { message: sent.id, at: sent.at, acked: [...d.acked], automatic: [...d.automatic], late: [] };
    d.past.push(n);
    delete d.nudge;
    d.version++;
    flagLate(s, (io.pull() ?? log).messages);
    return { state: "sent", why: sent.id };
  }
  return hold("the party's mail kept arriving during the send", (io.pull() ?? log)?.messages ?? []);
}
