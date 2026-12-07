// Answering his cards from his site (Cain 0.28.0, org/projects/surface/answer-on-site-spec.md, review round 1): the
// link's side. It polls the Worker's queue of answers and enrollments, checks each one, and applies an answer through
// the same path as his Discord tap (core.ts siteTap). Its files, all root's 0600 in /data/link (0700):
//   site-key      32 random bytes, made once: the key of each offer's rev (an HMAC of the card's digest, so nobody
//                 holding a snapshot can test guesses at hidden text with it).
//   devices.json  the devices he added with his Add it tap in Discord, keys included. Nothing reaching the Pi from
//                 Cloudflare adds one by itself.
//   site.json     what the feed puts on his site (v6.ts SiteFile): the open offers, the last answers settled, and the
//                 devices' ids and labels. Never keys, and never in state.json.
//   site-state.json  the queue's cursor, the nonces already seen (kept NONCE_KEEP_MS), and the one enrollment waiting.
// The checks, in order: the envelope's shape; the device is enrolled and not lapsed; its signature (or its passkey's
// assertion, with the sign count stored); the answer's time within CLOCK_SKEW_MS; its nonce unused; then, in the
// link under the card's tap key: the card open, rev, the choice and its label, a strong choice with the passkey, and
// no Stop or Turn back on since the answer was made. Device and signature failures are logged only; every other
// refusal goes on the answers list with a plain why, and a card still up gets one quiet line in Discord.
import { chmodSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createHmac, randomBytes } from "node:crypto";
import { join } from "node:path";
import {
  type Answer, bytesOf, CLOCK_SKEW_MS, DEVICE_LAPSE_MS, deviceIdOf, deviceLabel, type Enroll, enrollCode, envelopeProblem,
  NONCE_KEEP_MS, type QueueEntry, verifyAssertion, verifyDeviceSig,
} from "../surface/shared/answer";
import { canonical, fromBase64 } from "../surface/shared/canonical";
import { ANSWERS_MAX, type AnswerResult, type DeviceRow, DEVICES_MAX, type SiteFile, WHY_MAX } from "../surface/shared/v6";
import { ENROLL_LIFE_MS, siteChoices, type SiteVerdict, type State } from "./core";

export const SITE_HOST = "ingest.heycain.com";      // the feed's PUT_HOST: the same Worker, its ingest hostname
export const POLL_OPEN_MS = 5_000;                  // while any offer or enrollment is open
export const POLL_IDLE_MS = 60_000;
export const ALARM_AFTER_MS = 15 * 60_000;          // failing this long, the link's health says so (and alarm, if wired)
// A site answer's id for the specialist's /press: 2^52 plus the first 13 hex digits of its nonce. Below 2^53, so
// exact in JSON and Python; a Discord id of that size would date from January 2015, before any interaction, and the
// specialist's own replay ids are negative, so none can collide.
export const SITE_ID_MIN = 2 ** 52;
export const SITE_ID_MAX = 2 ** 53;
export const siteIdOf = (nonce: string) => SITE_ID_MIN + parseInt(nonce.slice(0, 13), 16);

export const revOf = (key: Uint8Array, digest: string) => createHmac("sha256", key).update(digest).digest("hex").slice(0, 16);

export interface Device {
  id: string; label: string; device_key: string; passkey: { id: string; key: string };
  count: number; added: number; last_used: number;
}
interface Pending { id: string; label: string; device_key: string; passkey: { id: string; key: string }; nonce: string; msg: string; expires: number }
interface SiteState { cursor: number; nonces: Record<string, number>; enroll?: Pending }
export interface Tokens { id: string; secret: string; token: string }

// -- files ---------------------------------------------------------------------------------------------------
function writeSecret(path: string, text: string | Uint8Array): void {
  const tmp = `${path}.tmp`;
  rmSync(tmp, { force: true });
  writeFileSync(tmp, text, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
}
const readJson = <T>(path: string, d: T): T => { try { return JSON.parse(readFileSync(path, "utf8")) as T; } catch { return d; } };

export class SiteStore {
  constructor(readonly dir: string) {}
  get keyPath() { return join(this.dir, "site-key"); }
  get devicesPath() { return join(this.dir, "devices.json"); }
  get sitePath() { return join(this.dir, "site.json"); }
  get statePath() { return join(this.dir, "site-state.json"); }
  private keyCache: Uint8Array | null = null;
  // The Pi-only key of every rev, made once. Null when it can't be read or made (then no card offers anything).
  key(): Uint8Array | null {
    if (this.keyCache) return this.keyCache;
    try {
      if (!existsSync(this.keyPath)) writeSecret(this.keyPath, randomBytes(32));
      const k = new Uint8Array(readFileSync(this.keyPath));
      if (k.length !== 32) return null;
      return (this.keyCache = k);
    } catch { return null; }
  }
  devices(): Device[] { const d = readJson<unknown>(this.devicesPath, []); return Array.isArray(d) ? d as Device[] : []; }
  saveDevices(d: Device[]): void { writeSecret(this.devicesPath, JSON.stringify(d)); }
  site(): SiteFile {
    const f = readJson<SiteFile | null>(this.sitePath, null);
    return f && f.v === 1 && typeof f.seq === "number" ? f : { v: 1, seq: 0, offers: {}, answers: [], devices: [] };
  }
  saveSite(f: SiteFile): void { writeSecret(this.sitePath, JSON.stringify(f)); }
  state(): SiteState {
    const s = readJson<SiteState | null>(this.statePath, null);
    return s && typeof s.cursor === "number" && s.nonces && typeof s.nonces === "object" ? s : { cursor: 0, nonces: {} };
  }
  saveState(s: SiteState): void { writeSecret(this.statePath, JSON.stringify(s)); }
}

// The open offers of the link's records, keyed by message id (siteChoices decides which cards offer, and what).
export function offersOf(s: State, key: Uint8Array | null, now: number): SiteFile["offers"] {
  const out: SiteFile["offers"] = {};
  if (!key) return out;
  for (const id of Object.keys(s.messages).sort()) {
    const o = siteChoices(s, id, now);
    if (o) out[id] = { rev: revOf(key, s.messages[id].digest), choices: o.choices.map((c) => ({ label: c.label, strong: c.strong })) };
  }
  return out;
}

// The why his site shows: one of a few fixed phrases that pass his privacy filter as they are (a why the filter
// holds would show as "Not applied" anyway, and "card" is one of its money words). The link's own fuller reason
// goes only in its log and in the quiet line under a card still up in Discord.
export const SITE_WHYS = { late: "Too late", discord: "Answered in Discord first", changed: "The question changed", no: "Not applied" } as const;
export function siteWhy(state: AnswerResult["state"], detail: string | null): string | null {
  if (state === "applied") return null;
  if (detail === "it was already answered") return SITE_WHYS.discord;
  if (detail === "the card changed after your site showed it" || detail === "that button isn't on the card") return SITE_WHYS.changed;
  return (state === "expired" ? SITE_WHYS.late : SITE_WHYS.no).slice(0, WHY_MAX);
}

// -- the loop ------------------------------------------------------------------------------------------------
export interface LinkSide {
  siteTap: (a: { card: string; rev: string; revOf: (digest: string) => string; choice: number; label: string; strong: boolean;
    nonce: string; id: number; at: number }) => Promise<SiteVerdict>;
  siteNote: (card: string, text: string) => Promise<boolean>;
  enrollCard: (e: { id: string; label: string; code: string; nonce: string }) => Promise<string>;
}
export interface SiteDeps {
  link: LinkSide;
  load: () => State;                                 // the link's records, for the offers
  store: SiteStore;
  now: () => number;
  fetch: typeof fetch;
  tokens: () => Tokens | null;                       // the Access service token and publisher header; null: not set up
  log: (line: string) => void;
  alarm?: (cause: string) => void;                   // the poll failing ALARM_AFTER_MS; cleared on the next good poll
  clearAlarm?: () => void;
}

export class SiteAnswers {
  private failingSince: number | null = null;
  private lastOk: number | null = null;
  private alarmed = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private soonTimer: ReturnType<typeof setTimeout> | null = null;
  private running: Promise<void> | null = null;
  constructor(private d: SiteDeps) {}
  private log(line: string) { this.d.log(`[cain] link: site answers: ${line}`); }

  // -- site.json ---------------------------------------------------------------
  // site.json again when its offers, answers or devices changed; seq grows on every write.
  private write(change: Partial<Pick<SiteFile, "answers" | "devices">> = {}): void {
    const old = this.d.store.site();
    const next: SiteFile = { v: 1, seq: old.seq, offers: offersOf(this.d.load(), this.d.store.key(), this.d.now()),
      answers: change.answers ?? old.answers, devices: change.devices ?? this.rows() };
    if (canonical({ ...next, seq: 0 }) === canonical({ ...old, seq: 0 })) return;
    next.seq = old.seq + 1;
    try { this.d.store.saveSite(next); } catch (e) { this.log(`couldn't write site.json: ${String(e).slice(0, 80)}`); }
  }
  refresh(): void { this.write(); }
  // After a save of the link's records: one write half a second later (several saves, one write).
  soon(): void {
    if (this.soonTimer) return;
    this.soonTimer = setTimeout(() => { this.soonTimer = null; try { this.refresh(); } catch { /* the next save tries again */ } }, 500);
  }
  private rows(): DeviceRow[] { return this.d.store.devices().slice(0, DEVICES_MAX).map((x) => ({ id: x.id, label: x.label })); }
  private record(r: AnswerResult): void {
    // The fuller reason stays here, in the log; his site gets the fixed phrase.
    this.log(`an answer was ${r.state}${r.why ? ` (${r.why})` : ""}`);
    const old = this.d.store.site().answers.filter((a) => a.nonce !== r.nonce);
    this.write({ answers: [{ nonce: r.nonce, state: r.state, why: siteWhy(r.state, r.why) }, ...old].slice(0, ANSWERS_MAX) });
  }
  private listed(nonce: string): boolean { return this.d.store.site().answers.some((a) => a.nonce === nonce); }

  // -- devices -----------------------------------------------------------------
  // "Forget my iPad": the device goes, with its keys; its next answer is dropped and its next set-up asks again.
  remove(id: string): boolean {
    const all = this.d.store.devices();
    const left = all.filter((x) => x.id !== id);
    if (left.length === all.length) return false;
    this.d.store.saveDevices(left);
    this.write({ devices: left.slice(0, DEVICES_MAX).map((x) => ({ id: x.id, label: x.label })) });
    this.log("a device was removed");
    return true;
  }
  // His Add it or No on the enrollment card (core.ts enrollTap, through Deps.siteEnroll). Only Add it pins a device.
  enrollAnswer(id: string, yes: boolean): { ok: boolean; label?: string; why?: string } {
    const st = this.d.store.state();
    const p = st.enroll;
    if (!p || p.id !== id || p.expires <= this.d.now()) return { ok: false, why: "it is no longer waiting" };
    delete st.enroll;
    if (yes) {
      const now = this.d.now();
      const devices = this.d.store.devices().filter((x) => x.id !== id);
      if (devices.length >= DEVICES_MAX) { this.d.store.saveState(st); this.record({ nonce: p.nonce, state: "refused", why: `${DEVICES_MAX} devices are already added` }); return { ok: false, why: `${DEVICES_MAX} devices are already added` }; }
      devices.push({ id, label: p.label, device_key: p.device_key, passkey: p.passkey, count: 0, added: now, last_used: now });
      this.d.store.saveDevices(devices);
      this.d.store.saveState(st);
      this.write({ devices: devices.map((x) => ({ id: x.id, label: x.label })) });
      this.record({ nonce: p.nonce, state: "applied", why: null });
      this.log("a device was added on his tap");
      return { ok: true, label: p.label };
    }
    this.d.store.saveState(st);
    this.record({ nonce: p.nonce, state: "refused", why: "you said No in Discord" });
    return { ok: true, label: p.label };
  }

  // -- one entry ---------------------------------------------------------------
  // "done": settled (or dropped), ack it; "retry": Discord or the link couldn't be reached, try again later.
  async settle(entry: QueueEntry): Promise<"done" | "retry"> {
    const b = entry?.body as any;
    const problem = envelopeProblem(b);
    if (problem) { this.log(`entry ${entry?.seq} isn't a well-formed answer (${problem}); dropped`); return "done"; }
    if (b.kind === "enroll") return this.settleEnroll(b.enroll as Enroll, b.sig);
    const deviceId: string = b.kind === "batch" ? b.batch.device : b.answer.device;
    const now = this.d.now();
    const devices = this.d.store.devices();
    const dev = devices.find((x) => x.id === deviceId);
    if (!dev) { this.log(`entry ${entry.seq} came from a device that isn't added; dropped`); return "done"; }
    if (now - dev.last_used > DEVICE_LAPSE_MS) {
      this.remove(dev.id);
      this.log(`entry ${entry.seq} came from a device unused for 120 days; it lapsed and was removed`);
      return "done";
    }
    let count: number | null = null;
    const raw = fromBase64(dev.device_key);
    if (b.kind === "answer") {
      if (!(await verifyDeviceSig(raw, bytesOf(b.answer), b.sig))) { this.log(`entry ${entry.seq}: its signature doesn't verify; dropped`); return "done"; }
    } else if (b.kind === "batch") {
      if (!(await verifyDeviceSig(raw, bytesOf(b.batch), b.sig))) { this.log(`entry ${entry.seq}: its signature doesn't verify; dropped`); return "done"; }
    } else {
      const v = await verifyAssertion(dev.passkey, b.answer, b.assertion, dev.count);
      if (!v.ok) { this.log(`entry ${entry.seq}: its passkey assertion was refused (${v.why}); dropped`); return "done"; }
      count = v.count;
    }
    const answers: Answer[] = b.kind === "batch" ? b.batch.answers : [b.answer];
    let used = false;
    for (const a of answers) {
      const r = await this.one(a, b.kind === "strong");
      if (r === "retry") return used ? this.touch(dev.id, count, "retry") : "retry";
      used = true;
    }
    return this.touch(dev.id, count, "done");
  }
  // The device was used now; a passkey's sign count is kept once its answer was taken.
  private touch<T>(id: string, count: number | null, out: T): T {
    const devices = this.d.store.devices();
    const dev = devices.find((x) => x.id === id);
    if (dev) { dev.last_used = this.d.now(); if (count !== null) dev.count = count; this.d.store.saveDevices(devices); }
    return out;
  }

  private async one(a: Answer, strong: boolean): Promise<"done" | "retry"> {
    const now = this.d.now();
    const at = Date.parse(a.at);
    const listed = this.listed(a.nonce);
    const st = this.d.store.state();
    this.prune(st, now);
    if (st.nonces[a.nonce] !== undefined) {
      if (!listed) this.record({ nonce: a.nonce, state: "refused", why: "it was already sent once" });
      return "done";
    }
    if (!Number.isFinite(at) || Math.abs(now - at) > CLOCK_SKEW_MS) {
      st.nonces[a.nonce] = now;
      this.d.store.saveState(st);
      const past = Number.isFinite(at) && at < now;
      const why = past ? "it took more than 10 minutes to reach home" : "this device's clock is more than 10 minutes off";
      this.record({ nonce: a.nonce, state: past ? "expired" : "refused", why });
      await this.note(a, why);
      return "done";
    }
    // Spent before it is applied, so a crash can never apply it twice; a retry gives it back.
    st.nonces[a.nonce] = now;
    this.d.store.saveState(st);
    const key = this.d.store.key();
    let v: SiteVerdict;
    if (!key) v = { state: "refused", why: "home can't check its cards right now" };
    else {
      try {
        v = await this.d.link.siteTap({ card: a.card, rev: a.rev, revOf: (d) => revOf(key, d), choice: a.choice, label: a.label, strong,
          nonce: a.nonce, id: siteIdOf(a.nonce), at });
      } catch (e) { this.log(`the link hit an error on an answer: ${String(e).slice(0, 80)}`); v = { state: "refused", why: "home hit an error on it" }; }
    }
    if (v.retry) {
      const s2 = this.d.store.state();
      delete s2.nonces[a.nonce];
      this.d.store.saveState(s2);
      return "retry";
    }
    this.record({ nonce: a.nonce, state: v.state, why: v.why });
    if (v.state !== "applied" && v.open) await this.note(a, v.why ?? "home refused it");
    return "done";
  }
  // One quiet line under a card still up, saying his site's answer wasn't used, and why.
  private async note(a: Answer, why: string): Promise<void> {
    const s = this.d.load().messages[a.card];
    if (!s || !s.buttons || s.outcome || s.gone) return;
    await this.d.link.siteNote(a.card, `Your answer from your site, "${a.label}", wasn't used: ${why}. The card is still up.`);
  }
  private prune(st: SiteState, now: number): void {
    for (const [n, t] of Object.entries(st.nonces)) if (now - t > NONCE_KEEP_MS) delete st.nonces[n];
  }

  private async settleEnroll(e: Enroll, sig: string): Promise<"done" | "retry"> {
    const raw = fromBase64(e.device_key);
    if (!(await verifyDeviceSig(raw, bytesOf(e), sig))) { this.log("an enrollment's signature doesn't verify; dropped"); return "done"; }
    const now = this.d.now();
    const st = this.d.store.state();
    this.prune(st, now);
    if (st.nonces[e.nonce] !== undefined) return "done";
    const at = Date.parse(e.at);
    const id = await deviceIdOf(raw);
    const refuse = (state: "refused" | "expired", why: string): "done" => {
      st.nonces[e.nonce] = now;
      this.d.store.saveState(st);
      this.record({ nonce: e.nonce, state, why });
      return "done";
    };
    if (!Number.isFinite(at) || Math.abs(now - at) > CLOCK_SKEW_MS)
      return refuse(at < now ? "expired" : "refused", at < now ? "it took more than 10 minutes to reach home" : "this device's clock is more than 10 minutes off");
    if (st.enroll && st.enroll.expires > now) {
      if (st.enroll.id === id) return "done";                  // the same device asking again: its card is up
      return refuse("refused", "another device is waiting to be added: answer that card in Discord first");
    }
    if (this.d.store.devices().filter((x) => x.id !== id).length >= DEVICES_MAX) return refuse("refused", `${DEVICES_MAX} devices are already added`);
    const label = deviceLabel(e.browser, e.system);
    const code = await enrollCode(e);
    let msg: string;
    try { msg = await this.d.link.enrollCard({ id, label, code, nonce: e.nonce }); }
    catch (err) { this.log(`couldn't post the card to add a device: ${String(err).slice(0, 80)}`); return "retry"; }
    st.nonces[e.nonce] = now;
    st.enroll = { id, label, device_key: e.device_key, passkey: { id: e.passkey.id, key: e.passkey.key }, nonce: e.nonce, msg, expires: now + ENROLL_LIFE_MS };
    this.d.store.saveState(st);
    this.log("an enrollment is waiting on his tap");
    return "done";
  }

  // -- the poll ----------------------------------------------------------------
  private headers(t: Tokens): Record<string, string> {
    return { "CF-Access-Client-Id": t.id, "CF-Access-Client-Secret": t.secret, "x-surface-publisher": t.token };
  }
  private async ack(t: Tokens, through: number): Promise<boolean> {
    try {
      const r = await this.d.fetch(`https://${SITE_HOST}/answers/ack`, { method: "POST", redirect: "manual", signal: AbortSignal.timeout(15_000),
        headers: { ...this.headers(t), "content-type": "application/json" }, body: JSON.stringify({ through }) });
      return r.status >= 200 && r.status < 300;
    } catch { return false; }
  }
  // One poll: the entries after the cursor, each settled and acked in order. Returns how many were settled.
  async tick(): Promise<number> {
    const t = this.d.tokens();
    if (!t) return 0;                                // not set up: the feed's own setup alarm covers it
    let entries: QueueEntry[];
    const st0 = this.d.store.state();
    try {
      const r = await this.d.fetch(`https://${SITE_HOST}/answers?after=${st0.cursor}`, { method: "GET", redirect: "manual",
        signal: AbortSignal.timeout(15_000), headers: this.headers(t) });
      if (r.status !== 200) throw new Error(`status ${r.status}`);
      const j: any = await r.json();
      const list = Array.isArray(j) ? j : j?.entries;
      if (!Array.isArray(list)) throw new Error("not a list of entries");
      entries = (list as QueueEntry[]).filter((e) => e && Number.isSafeInteger(e.seq)).sort((x, y) => x.seq - y.seq);
    } catch (e) { this.failed(String(e)); return 0; }
    let n = 0, stale = false;
    for (const entry of entries) {
      const cursor = this.d.store.state().cursor;
      if (entry.seq <= cursor) { stale = true; continue; }
      let r: "done" | "retry";
      try { r = await this.settle(entry); }
      catch (e) { this.log(`entry ${entry.seq} hit an error (${String(e).slice(0, 80)}); dropped`); r = "done"; }
      if (r === "retry") break;
      const st = this.d.store.state();
      st.cursor = entry.seq;
      this.d.store.saveState(st);
      n++;
      if (!(await this.ack(t, entry.seq))) { this.failed("the ack wasn't taken"); return n; }
    }
    // Entries already settled, still queued (an ack that didn't go): acked again.
    if (stale && n === 0 && !(await this.ack(t, this.d.store.state().cursor))) { this.failed("the ack wasn't taken"); return n; }
    this.ok();
    this.expireEnroll();
    return n;
  }
  private expireEnroll(): void {
    const st = this.d.store.state();
    if (st.enroll && st.enroll.expires <= this.d.now()) {
      const p = st.enroll;
      delete st.enroll;
      this.d.store.saveState(st);
      this.record({ nonce: p.nonce, state: "expired", why: "the card in Discord wasn't answered in time" });
    }
  }
  private failed(why: string): void {
    const now = this.d.now();
    if (this.failingSince === null) { this.failingSince = now; this.log(`the poll failed (${why.slice(0, 80)})`); }
    if (!this.alarmed && now - this.failingSince >= ALARM_AFTER_MS) {
      this.alarmed = true;
      this.log("the poll has failed for 15 minutes");
      this.d.alarm?.("the link couldn't fetch answers from your site for 15 minutes, so an answer you send there waits");
    }
  }
  private ok(): void {
    if (this.failingSince !== null) this.log("the poll works again");
    if (this.alarmed) this.d.clearAlarm?.();
    this.failingSince = null; this.alarmed = false; this.lastOk = this.d.now();
  }
  // For the link's /health: whether the poll works, since when it fails, and its last good poll.
  health(): { ok: boolean; failing_since: number | null; last_ok: number | null } {
    return { ok: this.failingSince === null, failing_since: this.failingSince, last_ok: this.lastOk };
  }
  // Every 5 seconds while any offer or enrollment is open, every 60 otherwise.
  interval(): number {
    const open = Object.keys(this.d.store.site().offers).length > 0 || !!this.d.store.state().enroll;
    return open ? POLL_OPEN_MS : POLL_IDLE_MS;
  }
  start(): void {
    const loop = async () => {
      this.running = this.tick().then(() => {}, (e) => this.log(`a poll hit an error: ${String(e).slice(0, 80)}`));
      await this.running;
      try { this.refresh(); } catch { /* next */ }
      this.timer = setTimeout(loop, this.interval());
    };
    this.timer = setTimeout(loop, 1_000);
  }
  stop(): void { if (this.timer) clearTimeout(this.timer); this.timer = null; }
}
