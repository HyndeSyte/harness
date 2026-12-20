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
// thread: the shown ids in the request's own thread (a new sender there is learned on his tap); why: a hold's reason.
export type Snap = { kind: "approval" | "hold" | "list"; version: number; at: string; shown: string[]; collapsed: string[]; who: Record<string, string>;
  thread: string[]; why?: string };
// A tap that was not used: its reason, and the ask shown again for it (none when there is nothing live to show).
export type Mismatch = { at: string; tap: string; why: string; snap: string | null };
export type Nudge = { id: string; draft: string; hash: string; state: "asked" | "approved" | "held" | "sent" | "dropped"; snap: string; version: number;
  asked: string; commitment?: string; why?: string; sent?: { message: string; at: string; acked: string[]; automatic: Mark[]; late: string[] } };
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
function snap(d: Dependency, mail: Mail[], kind: Snap["kind"], iso: string, why?: string): string {
  const pick = kind === "hold" ? holding(mail, d) : mail.filter((m) => fromParty(m, d) && !d.acked.includes(m.id));
  const fold = (m: Mail) => kind === "list" && collapsed(m);
  const id = `${d.id}.${++d.n}`;
  d.snaps[id] = { kind, version: d.version, at: iso, shown: pick.filter((m) => !fold(m)).map((m) => m.id), collapsed: pick.filter(fold).map((m) => m.id),
    who: Object.fromEntries(pick.map((m) => [m.id, addr(m.from)])), thread: pick.filter((m) => m.thread === d.thread).map((m) => m.id), ...(why ? { why } : {}) };
  if (kind === "list") d.list = id;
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
  const text = sn.kind === "approval" ? `Send the reminder to ${d.party}?${n ? ` Approving also marks as seen the ${count(n, "message")} from them shown with it.` : ""}`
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
export type WaitEnv = { s: Commitments; item: string; open: boolean; at: Date; iso: string; tz: string; mail: MailLog; tap: (id: string) => any;
  release?: () => void };
export type Why = { why: string; retry?: boolean };
export type Done = { note?: string };   // applied; note: what the request's status says beyond done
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

export function planWaiting(o: any, e: WaitEnv): Why | Done {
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
    const hash = e.mail.drafts?.[o.draft];
    if (typeof hash !== "string") return { why: `${at}: the mail log has no draft ${clean(o.draft, 60)}` };
    d.nudge = { id: `${d.id}.N${d.past.length + 1}`, draft: o.draft, hash, state: "asked", snap: snap(d, mail, "approval", e.iso), version: d.version, asked: e.iso };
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
    return { note: `applied: tap not used, ${bad}; ${again ? `show ask ${again} again` : "nothing waits on his tap now, so nothing is shown again"}` };
  }
  const ack = (xs: string[]) => { for (const x of xs) if (!d.acked.includes(x)) d.acked.push(x); };
  // A new sender in the request's thread joins the known addresses only on his tap on its message (a
  // sender at the party's own domain already counts); never because it wrote into the thread.
  const know = (xs: string[]) => { for (const x of xs) if (sn.thread.includes(x) && sn.who[x] && !d.addresses.includes(sn.who[x])) d.addresses.push(sn.who[x]); };
  switch (m.label) {
    case APPROVE:     // acknowledges exactly the ids shown; the send is its own commitment, due the next day
      ack(sn.shown);
      know(sn.shown);
      n!.state = "approved";
      if (c) delete c.held;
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
      if (c) delete c.held;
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
  if (!e.mail) return NOMAIL;
  flagLate(e.s, e.mail.messages);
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
