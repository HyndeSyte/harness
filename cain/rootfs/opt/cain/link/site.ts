// Answering his cards from his site (Cain 0.28.0, org/projects/surface/answer-on-site-spec.md, review round 1): the
// link's side. It polls the Worker's queue of answers and enrollments, checks each one, and applies an answer through
// the same path as his Discord tap (core.ts siteTap). Its files, all root's 0600 in /data/link (0700):
//   site-key      32 random bytes, made once: the key of each offer's rev (an HMAC of the card's digest, so nobody
//                 holding a snapshot can test guesses at hidden text with it).
//   devices.json  the devices he added with his Add it tap in Discord, keys included. Nothing reaching the Pi from
//                 Cloudflare adds one by itself.
//   site.json     what the feed puts on his site (v6.ts SiteFile): the open offers, the last answers settled, the
//                 devices' ids and labels, and the enrollment waiting on his tap (its device id and code, or null).
//                 Never keys, and never in state.json.
//   site-state.json  the queue's cursor, the last seq the Worker took an ack for, the nonces already seen (kept
//                 NONCE_KEEP_MS), the one enrollment waiting, and what is still to be said on his site (says).
// The one rule, for whatever he sends, since any write can fail and the entry then comes again: what is decided is saved
// first, in one write; what is said or posted comes after it; and a retry only finishes it. The steps, in order:
//   a refusal   in one save: the nonce spent and the words for his site kept (end); then they are said (say).
//   an answer   its nonce spent; pressed; how it went kept, and said; the quiet line under the card.
//   a message   that its post begins (posting); posted, and which copy in his DM is his; in the thread; with Cain's
//               session; then the nonce spent and the mark gone, in one save.
//   a box note  the key kept (keeping it twice is the same); its nonce spent.
//   a set-up    its nonce, its code and that it waits, in one save; its card, looked for in his DM before every later try to
//               post it. His Add it: the device saved with that nonce, which is the decision; his No, or its time running
//               out: a refusal. Then that it no longer waits, and the words. Only that nonce on the list says "added".
// What always holds of a message. How a try to post it ended is never noted unless Discord gave its id: every other end is
// "not known", and every later try, and giving up, first looks in his DM (core.ts siteSent).
//   1. Once its post has begun, it is posted again only when that look, just before, says it surely isn't there.
//   2. One whose post began ends only after a look that worked. Found: it goes on to his thread and to Cain's session,
//      whatever became of its device. Surely not there: posted again, or "Couldn't be delivered". A look that fails ends
//      nothing: it waits, looked for again and with the alarm standing, for as long as that takes.
//   3. One copy is one message's: never one that the thread or another posting has.
//   4. A copy that carries this message's own nonce is it, one that carries another's never is, and the words count only
//      where Discord gave no nonce (core.ts findPost).
// What stays uncertain: two messages with the same words, where Discord gave no nonce: each gets one of the copies, not always
// its own; a post still on its way when home looks (the next look is 30 seconds after the try or later, and Discord's nonce
// keeps a second post within minutes the same message), so one later than the last look lands after home said that it couldn't
// be delivered; a copy he deleted himself; a clock here over a minute ahead of Discord's.
// The checks, in order: the envelope's shape; the device is enrolled and not lapsed; its signature (or its passkey's
// assertion, with the sign count stored); the answer's time within CLOCK_SKEW_MS; its nonce unused; then, in the
// link under the card's tap key: the card open, rev, the choice and its label, a strong choice with the passkey, and
// no Stop or Turn back on since the answer was made. Device and signature failures are logged only; every other
// refusal goes on the answers list with a plain why, and a card still up gets one quiet line in Discord.
//
// Talking to Cain on the site (Cain 0.29.0, talk-on-site-spec.md and its review round 1; files in talk.ts): a `message`
// envelope is what he typed, sealed for the Pi's inbox key and signed by his device key; a `box` envelope is a device's
// box key, signed the same way. Both take the same device, signature, clock and nonce checks as an answer; a message must
// also open. Only a refusal goes on the answers list. A message is posted in his DM, silent, as he typed it, dropped for
// the broker to hand Cain's session (discord/site-in.ts), and kept in the thread; Cain's replies to it join the thread
// (captured, from core.ts sent), their words read from Discord itself (bringOwed). site.json's `talk` is the thread sealed
// for each device whose box key the Pi knows: every device he added reads the whole conversation.
// Review round 1: a reply joins only when it names the message by id; the drop goes only on the broker's receipt for
// that message (receipts), which also marks the entry, so his site says whether Cain has it; the device and its key are read again right before a commit; nonces are scoped by device and
// purpose (talk.ts talkKey); what can't be finished waits apart, so the queue goes on (park, retryStuck);
// a thread file that can't be read raises the alarm and is never written over.
// Review round 1 of 0.30.0: a message Cain's session has had ANSWER_WAIT_MS with no answer threaded to it reminds Cain once,
// naming the copy's id to reply to, and his site says so; none ANSWER_WAIT_MS after that raises the alarm once (answerWatch).
// A reply with no reply_to still never joins.
import { chmodSync, closeSync, existsSync, fsyncSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { basename, dirname, join } from "node:path";
import {
  type Answer, BATCH_MAX, bytesOf, CLOCK_SKEW_MS, DEVICE_LAPSE_MS, deviceIdOf, deviceLabel, type Enroll, enrollCode, type Envelope, envelopeProblem,
  NONCE_KEEP_MS, type QueueEntry, verifyAssertion, verifyDeviceSig,
} from "../surface/shared/answer";
import { canonical, fromBase64 } from "../surface/shared/canonical";
import { ANSWERS_MAX, type AnswerResult, type DeviceRow, DEVICES_MAX, isDeviceId, isEnrollCode, type SiteFile, WHY_MAX } from "../surface/shared/v6";
import { isMoment } from "../surface/shared/calendar";
import { type BoxNote, boxBytes, type Message, messageBytes, type Offer, offerOf, newContentKey, openMessage, type Said, type Talk } from "../surface/shared/talk";
import { ACT_SAID, type SignedAct } from "../surface/shared/act";
import { type SignedTap, tapSettled, TAP_WORDS } from "../surface/shared/tap";
import { syncFolder } from "./auth";
import type { CalendarKept } from "./calendar";
import type { Ended, SiteActs } from "./act";
import { deviceTag, ENROLL_LIFE_MS, SITE_PENDING_MS, siteChoices, sitePressed, type SiteVerdict, type State, copyNonce, SITE_COPIES } from "./core";
import { atAfter, type Kept, KEPT_MAX, type Owed, pruneTalk, receiptGone, receiptsIn, sealTalk, TALK_FAST_MS, type TalkFile, talkKey, TalkStore, talkTag, writeDrop } from "./talk";

export const SITE_HOST = "ingest.heycain.com";      // the feed's PUT_HOST: the same Worker, its ingest hostname
export const POLL_OPEN_MS = 5_000;                  // while any offer or enrollment is open
export const POLL_IDLE_MS = 10_000;
export const POLL_BACKOFF_MAX_MS = 5 * 60_000;      // while polls fail, the wait doubles from POLL_OPEN_MS up to this
export const ALARM_AFTER_MS = 10 * 60_000;          // failing this long: one alarm through the App's own path, cleared once it works
// Review round 1 (Cain 0.30.0): a message of his Cain's session has had this long with no answer threaded to it reminds Cain
// once; none after twice this long raises the alarm once (answerWatch).
export const ANSWER_WAIT_MS = 10 * 60_000;
// A site answer's id for the specialist's /press: 2^52 plus the first 13 hex digits of its nonce. Below 2^53, so
// exact in JSON and Python; a Discord id of that size would date from January 2015, before any interaction, and the
// specialist's own replay ids are negative, so none can collide.
export const SITE_ID_MIN = 2 ** 52;
export const SITE_ID_MAX = 2 ** 53;
export const siteIdOf = (nonce: string) => SITE_ID_MIN + parseInt(nonce.slice(0, 13), 16);

export const revOf = (key: Uint8Array, digest: string) => createHmac("sha256", key).update(digest).digest("hex").slice(0, 16);

// Fix-only round 3: a device as Cain lists it: its id, label and the short identifier its removal card shows.
export interface ListedDevice extends DeviceRow { tag: string }
export interface Device {
  id: string; label: string; device_key: string; passkey: { id: string; key: string };
  count: number; added: number; last_used: number;
  box?: string; box_at?: number;   // 0.29.0: its box key (base64 raw P-256) and the signed `at` it came with, replaced only by a later one
  setup?: string;                  // the set-up that added it, by its nonce
}
// code: the six digits the card and his set-up screen show (answer.ts enrollCode), kept so site.json can name it.
interface Pending { id: string; label: string; device_key: string; passkey: { id: string; key: string }; nonce: string; expires: number; code?: string;
  msg?: string }                   // its card, kept by an older version in place of the nonce on that card
// acked: the last seq the Worker took an ack for. Each good poll acks the cursor while it is ahead of that, so an
// ack that didn't go is sent again at the next good poll, never left until the Worker drops the entry.
// codes (review round 3): each set-up code a card showed, with its device and when, kept CODE_KEEP_MS. A new set-up
// whose code one of them showed for another device is refused: an old snapshot served again can't vouch for it.
// posting (0.29.0): a message of his whose copy is being posted in his DM, by its talkKey (device, purpose, nonce), with
// the digest of its signed envelope: that very envelope is taken again without its clock check, and no other is.
// stuck: what couldn't be finished, waiting apart so the queue goes on (SiteAnswers.park).
type MessageEnvelope = { kind: "message"; message: Message; sig: string };
type TalkEnvelope = MessageEnvelope | { kind: "box"; box: BoxNote; sig: string };
// What an entry is kept apart under: an answer's by all its nonces.
const answersOf = (b: Envelope): Answer[] => b.kind === "batch" ? b.batch.answers : b.kind === "answer" || b.kind === "strong" ? [b.answer] : [];
const isTalk = (b: Envelope): b is TalkEnvelope => b.kind === "message" || b.kind === "box";
const entryKey = (b: Envelope): string => b.kind === "message" ? talkKey(b.message.device, b.kind, b.message.nonce) : b.kind === "box" ? talkKey(b.box.device, b.kind, b.box.nonce)
  : b.kind === "enroll" ? `enroll ${b.enroll.nonce}` : `answer ${answersOf(b).map((a) => a.nonce).join(" ")}`;
interface Stuck { seq: number; env: Envelope; tries: number; first: number; next: number; why: string }
// A reply of Cain's that couldn't be noted in the thread, kept and tried again (handOff).
interface Reply { tool: string; ids: string[]; reply_to?: string }
interface Handoff extends Reply { since: number }
interface SiteState { cursor: number; acked?: number; nonces: Record<string, number>; enroll?: Pending; codes?: Record<string, { id: string; at: number }>;
  posting?: Record<string, Posting>; stuck?: Record<string, Stuck>; handoffs?: Handoff[]; says?: AnswerResult[];
  had?: true;                          // the list of his devices was there once (checkDevices)
  gone?: string[];                     // the devices removed: what one sends after is dropped
  pressing?: Record<string, number>;   // the answers being pressed, by nonce: what a stop or an error leaves here ends in leftovers
  warned?: Partial<Record<Lost, number>> }   // what home lost of its own, and when the last went by that was lost with it (warn)
// What the link knows of a message being posted: when its first try began (`at`), and the last (`last`) and how many there
// were (`posts`), all saved before each one and never changed by how it went; and `posted`, its copy, once Discord gave the
// id or home found it in his DM. `reply`: the words that say why his tap wasn't taken, kept before they are posted.
// `tap`: it is his tap on a thing his site shows, as his device signed it, with the key and label it checked out under; here
// only until the calendar App has settled it.
export interface Posted { id: string; chat_id: string; user: string; user_id: string }
interface Posting { at: number; env: string; last?: number; posts?: number; posted?: Posted; reply?: string; tap?: SignedTap & { key: string; label: string } }
const isPosted = (p: any): p is Posted =>
  !!p && typeof p === "object" && ["id", "chat_id", "user", "user_id"].every((k) => typeof p[k] === "string" && p[k].length > 0);
// A tap whose copy his DM has: it waits for the calendar App's word however long that takes (retryStuck, stuckAlarm).
const tapWaits = (p: Posting | undefined): boolean => !!p?.tap && isPosted(p.posted);
// The digest of a signed talk envelope, as the posting marker keeps it.
export const envelopeDigest = (b: Envelope) => createHash("sha256").update(canonical(b)).digest("hex");
// A message that couldn't be delivered is tried again after TALK_RETRY_MS, doubling up to POLL_BACKOFF_MAX_MS, and posted
// TALK_TRIES_MAX times in all before it is settled as not delivered. A wait without a post is no try.
export const TALK_RETRY_MS = 30_000;
export const TALK_TRIES_MAX = 8;
// An answer of Cain's that Discord hasn't given this long is told on his site as one to read there; its words are still
// asked for until OWED_KEEP_MS, and take that line's place once they come.
export const OWED_MAX_MS = 10 * 60_000;
export const OWED_KEEP_MS = 24 * 3600_000;
export const IN_DISCORD = "Cain answered in Discord. His words couldn't be brought here, so read them there.";
const retryWait = (tries: number) => Math.min(TALK_RETRY_MS * 2 ** Math.max(0, tries - 1), POLL_BACKOFF_MAX_MS);
export const CODE_KEEP_MS = 30 * 24 * 3600_000;
// An entry's seq more than this past the Pi's clock is no real one (seq is the Worker's clock in milliseconds).
export const SEQ_AHEAD_MS = 24 * 3600_000;
async function entriesOf(r: Response): Promise<QueueEntry[]> {
  if (r.status !== 200) throw new Error(`status ${r.status}`);
  const j: any = await r.json(), list = Array.isArray(j) ? j : j?.entries;
  if (!Array.isArray(list)) throw new Error("not a list of entries");
  return (list as QueueEntry[]).filter((e) => e && Number.isSafeInteger(e.seq)).sort((x, y) => x.seq - y.seq);
}
export interface Tokens { id: string; secret: string; token: string }

// -- files ---------------------------------------------------------------------------------------------------
const unsynced = new Map<string, () => void>();   // folders not yet sure on disk, each with its next try
export function writeSecret(path: string, text: string | Uint8Array, sync: (dir: string) => void = syncFolder): void {
  const tmp = `${path}.tmp`;
  rmSync(tmp, { force: true });
  const fd = openSync(tmp, "wx", 0o600);
  try { writeFileSync(fd, text); fsyncSync(fd); } finally { closeSync(fd); }   // whole on disk before it takes the name
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
  // It has its name by now, so a throw here would be untrue: a folder that fails is made sure of at a later poll.
  const dir = dirname(path), sure = () => { sync(dir); unsynced.delete(dir); };
  try { sure(); } catch { unsynced.set(dir, sure); }
}
// A file of the link's that is there and can't be read now: nothing is saved over it, and what needs it is tried again.
export class Unread extends Error {}
const GONE_MAX = 50;                            // the removed devices remembered
const LOST = "the list of his devices is lost: each has to be added again";
// What home lost of its own, each under an alarm of its own, and what he hears of it (warn).
export const LOST_HIM = { "site-devices": "the list of your devices was lost. Nothing sent from one you haven't added again goes in: add it from your site, then send again what isn't shown as done",
  "site-kept": "an answer, a message or a new device from your site may not have gone in: home's list of them was damaged. Check Discord, then send again what's missing" };
// While that list is lost nothing is let go.
export const LOST_HELD = "the list of your devices was lost. What you sent waits here, so don't send it again yet: add that device again from your site, and it then shows what went in";
type Lost = keyof typeof LOST_HIM;
const SEEN_MS = 7 * 24 * 3600_000;
const LIST = "a tap on his list can't be taken in";
const LOST_STANDS_MS = 24 * 3600_000;
const HIT = "home hit an error on it";
function bytesAt(path: string): Buffer | null {
  try { return readFileSync(path); }
  catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return null;
    throw new Unread(`${basename(path)} can't be read (${code})`);
  }
}
const parsed = (b: Buffer | null): unknown => { try { return b && JSON.parse(b.toString("utf8")); } catch { return null; } };

// The Worker's x-surface-reads header (surface/worker/src/worker.ts READS_HEADER): the snapshot versions it reads.
export const READS_HEADER = "x-surface-reads";
export const readsVersion = (h: string | null, n: number): boolean => typeof h === "string" && h.split(",").some((v) => v.trim() === String(n));
const times = (v: unknown): boolean => !!v && typeof v === "object" && !Array.isArray(v) && Object.values(v).every(Number.isFinite);
export const readsSeven = (h: string | null): boolean => readsVersion(h, 7);

export class SiteStore {
  constructor(readonly dir: string, private log: (line: string) => void = (line) => console.log(line)) {}
  // What a file holds, or null when there is none. One that reads but isn't what it should be is set aside as .bad, under
  // a name of its own each time, so nothing is lost; one that can't be read, or set aside, throws.
  private kept<T>(path: string, ok: (v: any) => boolean): T | null {
    const b = bytesAt(path), v = parsed(b);
    if (!b || ok(v)) return v as T | null;
    let to = `${path}.bad`;
    for (let n = 2; existsSync(to); n++) to = `${path}.bad${n}`;
    try { renameSync(path, to); } catch { throw new Unread(`${basename(path)} is damaged and can't be set aside`); }
    this.log(`[cain] link: ${basename(path)} is damaged: set aside as ${basename(to)}, and begun again`);
    return null;
  }
  get keyPath() { return join(this.dir, "site-key"); }
  get devicesPath() { return join(this.dir, "devices.json"); }
  get sitePath() { return join(this.dir, "site.json"); }
  get statePath() { return join(this.dir, "site-state.json"); }
  private talkStore: TalkStore | null = null;
  get talk(): TalkStore { return (this.talkStore ??= new TalkStore(this.dir)); }   // 0.29.0: the inbox key and the thread (talk.ts)
  // Review round 3: written once the Worker first answers the queue (it takes answers, so it takes snapshot version
  // 6 too); the feed reads it (SITE_LIVE_FILE) and sends version 6 only from then on. Never removed: once a version 6
  // is stored, a version 5 at its revision is refused.
  get livePath() { return join(this.dir, "site-live"); }
  live(): boolean { return existsSync(this.livePath); }
  markLive(at: number): void { writeSecret(this.livePath, new Date(at).toISOString()); }
  // Cain 0.29.0: written once the Worker's queue answer says it reads snapshot version 7 (its x-surface-reads header).
  // Only then is the inbox key made, so `talk` (and with it version 7) goes up only to a Worker that takes it; an App
  // installed ahead of the site's deploy keeps uploading version 6. Never removed, like site-live.
  get talkLivePath() { return join(this.dir, "talk-live"); }
  talkLive(): boolean { return existsSync(this.talkLivePath); }
  markTalkLive(at: number): void { writeSecret(this.talkLivePath, new Date(at).toISOString()); }
  // The same for snapshot version 8 (the overdue promises and what is put off), but only for as long as each queue answer
  // names it: once one doesn't (an older site put back), the file goes and the feed sends version 7 again.
  get overdueLivePath() { return join(this.dir, "overdue-live"); }
  overdueLive(): boolean { return existsSync(this.overdueLivePath); }
  markOverdueLive(on: boolean, at: number): void { if (on) writeSecret(this.overdueLivePath, new Date(at).toISOString()); else rmSync(this.overdueLivePath, { force: true }); }
  private keyCache: Uint8Array | null = null;
  // The Pi-only key of every rev, made once. Null when it can't be read or made (then no card offers anything).
  key(): Uint8Array | null {
    if (this.keyCache) return this.keyCache;
    try {
      if (!bytesAt(this.keyPath)) writeSecret(this.keyPath, randomBytes(32));
      const k = new Uint8Array(readFileSync(this.keyPath));
      if (k.length !== 32) return null;
      return (this.keyCache = k);
    } catch { return null; }
  }
  readable(): void { this.state(); this.site(); this.kept(this.devicesPath, Array.isArray); }
  devices(): Device[] { return (this.kept<Device[]>(this.devicesPath, Array.isArray) ?? []).filter((x) => isDeviceId(x?.id)); }
  // Damaged and set aside, with no device added since: who his devices are isn't known, so none is "not his".
  devicesLost(): boolean { return !existsSync(this.devicesPath) && this.devicesDamaged(); }
  // It was once, so what comes from a device that isn't in it may be from one he hasn't added again yet.
  devicesDamaged(): boolean { return existsSync(this.dir) && readdirSync(this.dir).some((n) => n.startsWith(`${basename(this.devicesPath)}.bad`)); }
  // Once he has added one the file is always there, empty when he removed them all. So where it was there (`had`) and is
  // gone, the list is lost, and is marked as a damaged one is.
  checkDevices(): void {
    if (!existsSync(this.devicesPath) && this.state().had && !this.devicesDamaged()) writeSecret(`${this.devicesPath}.bad`, "");
  }
  // What the list shows, kept: it was there once, and none on it is one he removed.
  markDevices(): void {
    if (!existsSync(this.devicesPath)) return;
    const st = this.state(), on = this.devices().map((x) => x.id), gone = st.gone?.filter((x) => !on.includes(x));
    if (!st.had || gone?.length !== st.gone?.length) this.saveState({ ...st, had: true, gone });
  }
  // `known` is false when that list can't be trusted: no file yet, a damaged one, or one with a device in it, or all of
  // it, that isn't whole. What names no device costs only itself.
  devicesRead(): { list: Device[]; known: boolean } {
    let d: Device[] | null = null;
    try { d = this.kept<Device[]>(this.devicesPath, Array.isArray); } catch { /* not known */ }
    const list = (d ?? []).filter((x) => isDeviceId(x?.id));
    return { list, known: Array.isArray(d) && (!d.length || list.length > 0) && list.every((x) => Number.isFinite(x.last_used)) };
  }
  // What the site's calendar parcel is (calendar.ts CalendarKept); null when that can't be read.
  get calendarForPath() { return join(this.dir, "calendar-for.json"); }
  calendarFor(): CalendarKept | null { return this.parcelFor(this.calendarForPath); }
  // The same of his open things (life.ts).
  get lifeForPath() { return join(this.dir, "life-for.json"); }
  lifeFor(): CalendarKept | null { return this.parcelFor(this.lifeForPath); }
  saveLifeFor(k: CalendarKept): void { writeSecret(this.lifeForPath, JSON.stringify(k)); }
  // The same of his home's readings (house.ts).
  get houseForPath() { return join(this.dir, "house-for.json"); }
  houseFor(): CalendarKept | null { return this.parcelFor(this.houseForPath); }
  saveHouseFor(k: CalendarKept): void { writeSecret(this.houseForPath, JSON.stringify(k)); }
  private parcelFor(path: string): CalendarKept | null {
    let b: Buffer | null;
    try { b = bytesAt(path); } catch { return null; }
    if (!b) return { for: [], n: 0, at: "" };
    const f = parsed(b) as any;
    return Array.isArray(f?.for) && f.for.every(isDeviceId) && Number.isSafeInteger(f.n) && f.n >= 0 && (f.at === "" || isMoment(f.at)) ? { for: f.for, n: f.n, at: f.at, ...(f.maybe === true ? { maybe: true } : {}), ...(Array.isArray(f.had) && f.had.length === 2 && f.had.every(Number.isSafeInteger) ? { had: f.had } : {}) } : null;
  }
  saveCalendarFor(k: CalendarKept): void { writeSecret(this.calendarForPath, JSON.stringify(k)); }
  saveDevices(d: Device[]): void { writeSecret(this.devicesPath, JSON.stringify(d)); }
  // A file missing a part (an older link's, or a damaged one) gives the parts it has and empty ones for the rest,
  // so nothing reading it can throw.
  site(): SiteFile {
    const obj = (v: unknown): v is Record<string, any> => !!v && typeof v === "object" && !Array.isArray(v);
    const f = this.kept<Record<string, any>>(this.sitePath, (v) => obj(v) && v.v === 1 && Number.isSafeInteger(v.seq));
    if (!f) return { v: 1, seq: 0, offers: {}, answers: [], devices: [], pending: null, talk: null };
    const p = f.pending, t = f.talk;
    return { v: 1, seq: f.seq, offers: obj(f.offers) ? f.offers : {}, answers: Array.isArray(f.answers) ? f.answers : [],
      devices: Array.isArray(f.devices) ? f.devices : [], pending: obj(p) && isDeviceId(p.id) && isEnrollCode(p.code) ? { id: p.id, code: p.code } : null,
      talk: obj(t) && typeof t.inbox === "string" && Array.isArray(t.thread) ? { inbox: t.inbox, thread: t.thread } : null };
  }
  saveSite(f: SiteFile): void { writeSecret(this.sitePath, JSON.stringify(f)); }
  state(): SiteState { return this.kept<SiteState>(this.statePath, (s) => typeof s?.cursor === "number" && times(s.nonces) && (s.pressing === undefined || times(s.pressing)))
    ?? { cursor: 0, nonces: {}, ...(existsSync(`${this.statePath}.bad`) ? { warned: { "site-kept": 0 } } : {}) }; }   // 0: not said yet (standing)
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
export const SITE_WHYS = { late: "Too late", discord: "Answered in Discord first", changed: "The question changed", no: "Not applied",
  unread: "Couldn't be read at home", undelivered: "Couldn't be delivered",
  unasked: "Its question may not have reached Discord. Start set-up again.",
  waiting: "Another set-up is still waiting. Answer it in Discord first.",
  unsure: "Home can't tell if it went in. Check Discord before you answer again.", full: `${DEVICES_MAX} devices are already added` } as const;
// His message as it stands in his DM.
const copyText = (s: Said): string => s.tap ? `Tapped on your site: ${s.text}` : s.about ? `From your site, about ${s.about}: ${s.text}` : `From your site: ${s.text}`;
export const UNREAD = "it couldn't be read at home";   // 0.29.0: a message that doesn't open with the Pi's inbox key
export const UNDELIVERED = "it couldn't be delivered to Cain";   // review round 1: a message past its last try
export function siteWhy(state: AnswerResult["state"], detail: string | null): string | null {
  if (state === "applied") return null;
  if (detail === UNREAD) return SITE_WHYS.unread;
  if (detail === UNDELIVERED) return SITE_WHYS.undelivered;
  if ((Object.values(SITE_WHYS) as (string | null)[]).includes(detail)) return detail;
  if (Object.values<string | null>(ACT_SAID).includes(detail)) return detail;   // the only words of a tap on his list the host sees
  if (detail === "it was already answered") return SITE_WHYS.discord;
  if (detail === "the card changed after your site showed it" || detail === "that button isn't on the card") return SITE_WHYS.changed;
  return (state === "expired" ? SITE_WHYS.late : SITE_WHYS.no).slice(0, WHY_MAX);
}

// -- the loop ------------------------------------------------------------------------------------------------
export interface LinkSide {
  siteTap: (a: { card: string; rev: string; revOf: (digest: string) => string; choice: number; label: string; strong: boolean;
    nonce: string; id: number; at: number }) => Promise<SiteVerdict>;
  siteNote: (card: string, text: string) => Promise<boolean>;
  enrollCard: (e: { id: string; label: string; code: string; nonce: string; expires: number; since?: number }) => Promise<string>;
  // 0.29.0: a message from his site, posted in his DM as given, silent, under a nonce from his message's (core.ts siteTalk).
  siteTalk: (text: string, nonce: string) => Promise<{ id: string; chat_id: string; user: string; user_id: string }>;
  // That message's copy in his DM, posted since `since`, whose post ended home doesn't know how (core.ts siteSent): null when
  // it surely isn't there; throws when that can't be told.
  siteSent: (text: string, nonce: string, since: number, taken: (id: string) => boolean) => Promise<Posted | null>;
  // A message of Cain's as Discord shows it now (core.ts siteWords); null once it is deleted there. Throws when Discord
  // doesn't say.
  siteWords?: (id: string) => Promise<string | null>;
  // The calendar App's words to him, as a reply to his tap's copy, so they join his talk (core.ts siteReply).
  siteReply?: (text: string, replyTo: string, nonce: string) => Promise<void>;
  // The cards he may answer on his site with a signed tap (core.ts siteOffers).
  siteOffers?: () => { message: string; offer: Offer }[];
}
// A tap the calendar App says nothing of this long is asked about no more: he is told that it isn't known.
export const TAP_KEEP_MS = 24 * 3600_000;
export const TAP_NOT_SENDER = "that tap was signed for another device than the one that sent it";
export const TAP_UNKNOWN = "Your calendar App never said whether that tap went through. Your calendar shows how it is now.";
export interface SiteDeps {
  link: LinkSide;
  load: () => State;                                 // the link's records, for the offers
  lost?: () => boolean;                              // those were damaged and begun again in the last days (publish.ts)
  store: SiteStore;
  now: () => number;
  fetch: typeof fetch;
  tokens: () => Tokens | null;                       // the Access service token and publisher header; null: not set up
  log: (line: string) => void;
  // The poll failing ALARM_AFTER_MS: one alarm through the App's own path (main.ts: notice.sh, kind site-answers),
  // cleared once a poll works again. A poll that can't run for want of its tokens counts as failing.
  alarm?: (cause: string, kind?: Lost) => void;
  clearAlarm?: (kind?: Lost) => void;
  // 0.29.0: where his messages wait for the broker (talk.ts SITE_TALK_IN; absent: none are dropped), and the folder check
  // (probe/folder.ts checkFolder; the tests' own).
  talkIn?: string;
  folder?: (dir: string) => void;
  // Review round 1: a line for Cain's session, relayed by the add-on as the link's other lines are (core.ts relayLine).
  relay?: (text: string) => void;
  // His calendar (calendar.ts): told the devices he has added, each with its box key, at the start, at every write and,
  // through refresh(), after every poll.
  // Null when that list can't be read: nothing new is sealed then, so nobody is shut out but one gone from the ids in it.
  calendar?: { devices: (boxes: Record<string, string> | null, ids?: string[]) => void };
  life?: SiteDeps["calendar"];                     // his open things (life.ts), told the same
  house?: SiteDeps["calendar"];                    // his home's readings (house.ts), told the same
  acts?: SiteActs;                                 // his taps on them (act.ts)
  // His tap, by its copy's id, to the calendar App; its answer, or null when none came (main.ts).
  handTap?: (id: string, user: string) => Promise<{ status: string; him: string } | null>;
}

export class SiteAnswers {
  private failingSince: number | null = null;
  private failures = 0;
  private lastOk: number | null = null;
  private alarmed = false;
  private stopped = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private soonTimer: ReturnType<typeof setTimeout> | null = null;
  private running: Promise<void> | null = null;
  private notYet = false;
  constructor(private d: SiteDeps) { this.unreadAt = this.began = d.now(); }
  get takesActs(): boolean { return !!this.d.acts; }   // what his list says of taps on it (life.ts)
  private log(line: string) { this.d.log(`[cain] link: site answers: ${line}`); }

  // -- site.json ---------------------------------------------------------------
  // site.json again when its offers, answers, devices or waiting enrollment changed; seq grows on every write.
  private write(change: Partial<Pick<SiteFile, "answers" | "devices">> = {}): void {
    // First, so nothing below keeps a removed device's parcel up; and whatever it hits, site.json is written.
    this.tellCalendar();
    try { this.put(change); }
    catch (e) { if (!(e instanceof Unread)) throw e; this.log(`site.json stays as it is: ${e.message}`); }
  }
  private put(change: Partial<Pick<SiteFile, "answers" | "devices">>): void {
    const old = this.d.store.site();
    // The words of his taps on his list are made from their own files (act.ts), never from this one. Those the site hasn't
    // taken go first, and leave the cards' answers half the room; what is left over goes to taps it has the word of.
    const taps = this.d.acts?.words(), cards = (change.answers ?? old.answers).filter((a) => !taps?.mine.has(a.nonce));
    const answers = [...(taps?.due.slice(0, ANSWERS_MAX - Math.min(cards.length, ANSWERS_MAX / 2)) ?? []), ...cards, ...(taps?.had ?? [])].slice(0, ANSWERS_MAX);
    const next: SiteFile = { v: 1, seq: old.seq, offers: offersOf(this.d.load(), this.d.store.key(), this.d.now()),
      answers, devices: change.devices ?? this.rows(), pending: this.pendingRow(),
      talk: this.sealed === undefined ? old.talk : this.sealed };
    if (canonical({ ...next, seq: 0 }) === canonical({ ...old, seq: 0 })) return;
    next.seq = old.seq + 1;
    try { this.d.store.saveSite(next); } catch (e) { this.log(`couldn't write site.json: ${String(e).slice(0, 80)}`); }
  }
  // A card he can answer there came, or was answered or closed: his talk too, at once.
  refresh(): void { if (this.offered !== undefined && canonical([...this.openOffers()]) !== this.offered) void this.talkRefresh().catch(() => {}); else this.write(); }
  // After a save of the link's records: one write half a second later (several saves, one write).
  soon(): void {
    if (this.soonTimer) return;
    this.soonTimer = setTimeout(() => { this.soonTimer = null; try { this.refresh(); } catch { /* the next save tries again */ } }, 500);
  }
  // A device unused for 120 days isn't listed (review round 3): his site then shows it set-up again, not buttons.
  private rows(): DeviceRow[] { return this.listedDevices().map((x) => ({ id: x.id, label: x.label })); }
  private listedDevices(): Device[] {
    const now = this.d.now();
    return this.d.store.devices().filter((x) => now - x.last_used <= DEVICE_LAPSE_MS).slice(0, DEVICES_MAX);
  }
  // His calendar and his open things: each told by itself, so a fault in one never keeps a removed device in the other.
  private tellCalendar(): void {
    // Read once, and what it names chosen as boxes() chooses: only a device with no readable last use stays, when it isn't known.
    let boxes: Record<string, string> | null, ids: string[];
    try {
      const { list, known } = this.d.store.devicesRead(), now = this.d.now();
      const on = list.filter((x) => !(now - x.last_used > DEVICE_LAPSE_MS)).slice(0, DEVICES_MAX).filter((x) => typeof x.box === "string");
      boxes = known ? Object.fromEntries(on.map((x) => [x.id, x.box as string])) : null; ids = on.map((x) => x.id);
    } catch { this.log("his calendar, his open things and his home's readings couldn't be told his devices"); return; }
    for (const [name, page] of [["his calendar", this.d.calendar], ["his open things", this.d.life], ["his home's readings", this.d.house]] as const) {
      const fault = () => this.log(`${name} couldn't be told his devices`);
      try { const later: unknown = page?.devices(boxes, ids); if (later instanceof Promise) later.catch(fault); } catch { fault(); }
    }
  }
  private boxes(): Record<string, string> {
    const boxes: Record<string, string> = {};
    for (const x of this.listedDevices()) if (typeof x.box === "string") boxes[x.id] = x.box;
    return boxes;
  }
  // The enrollment waiting on his Add it tap, as his site may show it: its device id and the code the card shows. Null
  // once it is answered, has run out, or (a record from before the code was kept) has no code to show.
  private pendingRow(): SiteFile["pending"] {
    const e = this.d.store.state().enroll;
    return e && e.expires > this.d.now() && !this.added(e) && isDeviceId(e.id) && isEnrollCode(e.code) ? { id: e.id, code: e.code } : null;
  }
  // How an answer went, for his site. What it did stands: what can't be kept or said now is tried at every poll (say).
  private untold: AnswerResult[] = [];            // those not in site-state.json yet
  private record(r: AnswerResult): void { this.untold.push(this.word(r)); this.tell(); }
  private word(r: AnswerResult): AnswerResult {
    this.log(`an answer was ${r.state}${r.why ? ` (${r.why})` : ""}`);
    return { nonce: r.nonce, state: r.state, why: siteWhy(r.state, r.why) };
  }
  private tell(): void { try { this.say(); } catch (e) { this.log(`couldn't say on his site how it went (${String(e).slice(0, 80)}); tried again at every poll`); } }
  // What is still to be said, kept, and then put on his site. Throws while either fails.
  private say(): void {
    const st = this.d.store.state(), says = [...(st.says ?? []), ...this.untold].filter((r, i, all) => !this.listed(r) && !all.slice(i + 1).some((x) => x.nonce === r.nonce)).slice(-ANSWERS_MAX);
    if (this.untold.length) {
      for (const r of this.untold) delete st.pressing?.[r.nonce];
      this.d.store.saveState({ ...st, says });
    }
    this.untold = [];
    if (!says.length) return;
    this.write({ answers: [...says.toReversed(), ...this.d.store.site().answers.filter((a) => !says.some((r) => r.nonce === a.nonce))] });
    if (!says.every((r) => this.listed(r))) throw new Error("site.json couldn't be written");
  }
  // The one way an entry ends, in one save: its keys spent, whatever was kept of it gone, and its words for his site. Throws
  // when that can't be saved: nothing has ended then, and nothing was said.
  private end(keys: string[], says: AnswerResult[], st: SiteState = this.d.store.state()): void {
    for (const k of keys) { st.nonces[k] = this.d.now(); delete st.posting?.[k]; delete st.stuck?.[k]; delete st.pressing?.[k]; }
    st.says = [...(st.says ?? []).filter((r) => !this.listed(r)), ...says.map((r) => this.word(r))].slice(-ANSWERS_MAX);
    this.d.store.saveState(st);
    this.tell();
  }
  // His site has this word, or a surer one: one that says it can't be told gives way to one that says how it went.
  private listed(r: Pick<AnswerResult, "nonce" | "why">): boolean {
    try { return this.d.store.site().answers.some((a) => a.nonce === r.nonce && (a.why !== SITE_WHYS.unsure || r.why === SITE_WHYS.unsure)); } catch { return false; }
  }
  // His site says how it ended: it is never judged again, whatever was lost here since.
  private ended(nonce: string): boolean { return this.listed({ nonce, why: null }); }
  // An answer went in, or it did not, or it can't be told. What a stop or an error left without a word gets the one the link's
  // record has for it. A record that is whole and has no press of it says that it never got there. Else the last, once the
  // link no longer waits for the calendar App; its later word takes that one's place (settled).
  // A press of the last day that `pressing` doesn't have is looked at too. Its word may have left his site's list since, as one
  // of the oldest: with the list full, only one pressed after the last on it was is, so each goes up again at most a few times.
  private leftovers(): void {
    const st = this.d.store.state(), presses = sitePressed(this.d.load()), on = this.d.store.site().answers;
    const open = new Set(Object.keys(st.pressing ?? {}));
    const last = on.length < ANSWERS_MAX ? -Infinity : st.nonces[on.at(-1)!.nonce] ?? Infinity, recent = (at: number) => this.d.now() - at < LOST_STANDS_MS;
    for (const { nonce, at } of presses) if (recent(at) && (st.nonces[nonce] === undefined || at > last) && ![...on, ...(st.says ?? [])].some((r) => r.nonce === nonce)) open.add(nonce);
    const says: AnswerResult[] = [];
    for (const nonce of new Set([...open, ...on.filter((a) => a.why === SITE_WHYS.unsure && !st.says?.some((r) => r.nonce === a.nonce && r.why !== SITE_WHYS.unsure)).map((a) => a.nonce)])) {
      const p = presses.find((x) => x.nonce === nonce);
      if (p?.said) says.push({ nonce, ...p.said });
      else if (!p && recent(st.pressing?.[nonce] ?? -Infinity) && this.d.lost?.() === false) says.push({ nonce, state: "refused", why: HIT });
      else if (open.has(nonce) && !(p && Math.abs(this.d.now() - p.at) < SITE_PENDING_MS)) says.push({ nonce, state: "expired", why: SITE_WHYS.unsure });
    }
    if (says.length) this.end(says.map((r) => r.nonce), says, st);
  }

  // An answer pressed on a specialist's card whose outcome came later than the press's reply (core.ts siteSettle):
  // the specialist's own word on it, carried by its site:<id> note. Recorded as it went; a definite refusal on a card
  // still up gets the one quiet line under it, as a refusal at the press does.
  async settled(x: { nonce: string; card: string; label: string; state: AnswerResult["state"]; why: string | null; open?: boolean }): Promise<void> {
    let says: AnswerResult[] = [];
    try { says = this.d.store.state().says ?? []; } catch { /* can't be read now: his word is kept (untold) till it can */ }
    if (this.listed(x) || [...says, ...this.untold].some((r) => r.nonce === x.nonce && r.why !== SITE_WHYS.unsure)) return;
    this.record({ nonce: x.nonce, state: x.state, why: x.why });
    if (x.state !== "applied" && x.open) await this.note(x, x.why ?? "home refused it");
  }

  // The tap his device signed behind the copy `id` in his DM, for the calendar App to check itself, or null: with the key
  // it checked out under, and whether that device, with that key, is added this moment (asked again before a write).
  proof(id: string): { tap: SignedTap["t"]; sig: string; key: string; label: string; added: boolean } | null {
    const x = Object.values(this.d.store.state().posting ?? {}).find((p) => p.posted?.id === id)?.tap;
    return x ? { tap: x.t, sig: x.sig, key: x.key, label: x.label, added: this.listedDevices().some((d) => d.id === x.t.device && d.device_key === x.key) } : null;
  }

  // -- devices -----------------------------------------------------------------
  // "Forget my iPad": the device goes, with its keys; its next answer is dropped and its next set-up asks again.
  // The set-up that added it is over first, or it would look open again without its device and could add it once more.
  remove(id: string): boolean {
    const all = this.d.store.devices();
    const left = all.filter((x) => x.id !== id);
    if (left.length === all.length) return false;
    this.endEnroll();
    const st = this.d.store.state();
    this.d.store.saveState({ ...st, gone: [...(st.gone ?? []).filter((x) => x !== id), id].slice(-GONE_MAX) });
    this.d.store.saveDevices(left);
    this.log("a device was removed");
    try { this.write({ devices: this.rows() }); } catch (e) { this.log(`couldn't write his site's devices (${String(e).slice(0, 80)}); a later poll does`); }
    void this.talkRefresh();                        // its keys leave the thread at once
    return true;
  }
  // The devices that may answer from his site, as Cain may read them (keeper.sh site-devices): ids and labels only.
  // Fix-only round 3: each with the short identifier (tag) the card asking to remove it shows, so he can match them.
  list(): ListedDevice[] { return this.tagged(this.rows()); }
  private tagged(rows: DeviceRow[]): ListedDevice[] {
    const ids = this.d.store.devices().map((x) => x.id);
    return rows.map((x) => ({ id: x.id, label: x.label, tag: deviceTag(x.id, ids) }));
  }
  // "Forget my iPad", from Cain (keeper.sh site-forget, the link's /site-forget): by its id, or by its label when only
  // one device has it ("Safari on iPad", any case). Never a guess: none or more than one by that label is refused,
  // with the devices named. Review round 4: this only finds the device; the route posts him the card naming it, and
  // only his Remove it tap there removes it (forgetAnswer).
  // Fix-only round 3: or by the short identifier (tag) the list shows.
  find(whoIn: unknown): { status: "found" | "refused"; said: string; device?: ListedDevice; devices?: ListedDevice[] } {
    const who = String(whoIn ?? "").trim();
    const all = this.list();
    if (!who) return { status: "refused", said: "name the device by its id, its tag or its label", devices: all };
    const low = who.toLowerCase();
    const hit = /^[0-9a-f]{16}$/.test(low) ? all.filter((x) => x.id === low)
      : /^[0-9a-f]{8}$/.test(low) ? all.filter((x) => x.tag === low)
      : all.filter((x) => x.label.toLowerCase() === low);
    if (hit.length === 0) return { status: "refused", said: all.length ? "no device by that id, tag or label: these are the ones added" : "no device is added", devices: all };
    if (hit.length > 1) return { status: "refused", said: "more than one device has that label: forget it by its tag or id", devices: hit };
    return { status: "found", said: "", device: hit[0] };
  }
  // Review round 4: his Remove it tap on the card forgetCard posted, for that card's device id (core.ts forgetTap).
  forgetAnswer(id: string): { ok: boolean; label?: string; why?: string } {
    const dev = this.d.store.devices().find((x) => x.id === id);
    if (!dev) return { ok: false, why: "that device isn't added any more" };
    return this.remove(id) ? { ok: true, label: dev.label } : { ok: false, why: "that device isn't added any more" };
  }
  // His Add it or No on a set-up's card (core.ts enrollTap). A card answers for its own set-up alone, by that one's nonce
  // (or, where it has none, by its message): its device on the list is what says "Added", whichever button he tapped now.
  enrollAnswer(id: string, yes: boolean, nonce: string | undefined, msg: string): { ok: boolean; label?: string; why?: string; say?: string } {
    const st = this.d.store.state(), now = this.d.now();
    const p = st.enroll?.id === id && (nonce ? st.enroll.nonce === nonce : st.enroll.msg === msg) ? st.enroll : null;
    const own = p?.nonce ?? nonce, dev = this.d.store.devices().find((x) => x.id === id);
    if (dev && own && dev.setup === own) return { ok: true, label: dev.label };
    if (!p || p.expires <= now)
      return { ok: false, why: "it is no longer waiting", say: dev && !own ? "This card is over. That device is on the list of your devices." : undefined };
    delete st.enroll;
    if (!yes) { this.end([p.nonce], [{ nonce: p.nonce, state: "refused", why: "you said No in Discord" }], st); return { ok: true }; }   // pending goes back to null
    const devices = this.d.store.devices().filter((x) => x.id !== id);
    if (devices.length >= DEVICES_MAX) { this.end([p.nonce], [{ nonce: p.nonce, state: "refused", why: SITE_WHYS.full }], st); return { ok: false, why: SITE_WHYS.full }; }
    devices.push({ id, label: p.label, device_key: p.device_key, passkey: p.passkey, count: 0, added: now, last_used: now, setup: p.nonce });
    this.d.store.saveDevices(devices);             // added, whatever fails after (endEnroll)
    this.log("a device was added on his tap");
    try { this.endEnroll(); } catch (e) { this.log(`couldn't save that a set-up is over: ${String(e).slice(0, 80)}`); }
    return { ok: true, label: p.label };
  }
  // This set-up put its device on the list: his Add it was taken.
  private added(p: Pick<Pending, "id" | "nonce">): boolean {
    return this.d.store.devices().some((x) => x.id === p.id && x.setup === p.nonce);
  }
  // A set-up that is over, and not noted so yet: added, or its card wasn't answered in time.
  private endEnroll(): void {
    const st = this.d.store.state(), p = st.enroll;
    if (!p) return;
    const on = this.added(p);
    if (!on && p.expires > this.d.now()) return;
    delete st.enroll;
    if (on) { st.had = true; st.gone = st.gone?.filter((x) => x !== p.id); }
    this.end([p.nonce], [{ nonce: p.nonce, state: on ? "applied" : "expired", why: on ? null : p.msg || this.cardKnown(p.nonce) ? "the card in Discord wasn't answered in time" : SITE_WHYS.unasked }], st);
  }

  // -- one entry ---------------------------------------------------------------
  // It throws only while home can't read or save its own files: then the queue stays as it is.
  async settle(entry: QueueEntry): Promise<"done"> {
    const problem = envelopeProblem(entry?.body);
    if (problem) { this.log(`entry ${entry?.seq} isn't a well-formed answer (${problem}); dropped`); return "done"; }
    const b = entry.body as Envelope;
    if (this.d.store.state().stuck?.[entryKey(b)]) { this.log(`entry ${entry.seq} comes again while it waits apart; dropped`); return "done"; }
    if ((await this.attempt(entry.seq, b)) === "retry") this.park(entry.seq, b);
    return "done";
  }
  // One try of it. "retry": it isn't finished. Before its signature was good a failed read or write leaves it in the queue,
  // anything else drops it. After that a failed read or write is tried again, a message whatever went wrong; any other error
  // would come back every time, so it ends it, in words.
  private async attempt(seq: number, b: Envelope): Promise<"done" | "retry"> {
    this.signed = !!this.d.store.state().stuck?.[entryKey(b)];
    this.failWhy = "home or Discord couldn't be reached";
    try { return await (isTalk(b) ? this.settleTalk(seq, b) : b.kind === "enroll" ? this.settleEnroll(b.enroll, b.sig) : this.settleAnswers(seq, b)); }
    catch (e) {
      const io = /^E[A-Z0-9]+$/.test(String((e as { code?: unknown })?.code));
      if (e instanceof Unread || (io && !this.signed)) throw e;
      this.failWhy = `an error (${String(e).slice(0, 80)})`;
      if (this.signed && (io || isTalk(b))) return "retry";
      if (this.signed) this.endNew(b.kind === "enroll" ? [b.enroll.nonce] : answersOf(b).map((a) => a.nonce), "refused", HIT);
      this.log(`entry ${seq} hit an error (${String(e).slice(0, 80)}); dropped`);
      return "done";
    }
  }
  // When an entry reached home, by home's own clock: its age is judged by that, so waiting here makes nothing too old, up to
  // SEEN_MS. It holds for that very envelope, set apart or shown at every poll since; polls failing for ALARM_AFTER_MS end it.
  private seen = new Map<string, number>();
  private missed: number | null = null;           // the first of the looks failing now
  private since(b: Envelope): number {
    const now = this.d.now(), at = this.d.store.state().stuck?.[entryKey(b)]?.first ?? this.seen.get(envelopeDigest(b)) ?? now;
    return now - at > SEEN_MS ? now : at;
  }
  private see(entries: QueueEntry[]): void {
    const now = this.d.now();
    if (now - (this.missed ?? now) > ALARM_AFTER_MS) this.seen.clear();
    this.missed = null;
    this.seen = new Map(entries.filter((e) => e.seq <= now + SEQ_AHEAD_MS && !envelopeProblem(e.body)).map((e) => envelopeDigest(e.body as Envelope)).map((k) => [k, this.seen.get(k) ?? now]));
  }
  private async settleAnswers(seq: number, b: Extract<Envelope, { kind: "answer" | "strong" | "batch" }>): Promise<"done" | "retry"> {
    const since = this.since(b), stuck = this.d.store.state().stuck ?? {}, key = entryKey(b);
    const deviceId: string = b.kind === "batch" ? b.batch.device : b.answer.device;
    const devices = this.d.store.devices();
    const dev = devices.find((x) => x.id === deviceId);
    const answers = answersOf(b);
    // One set apart had a good signature: it gets a word.
    const gone = (): "done" => {
      if (this.d.store.devicesLost()) throw new Unread(LOST);
      if (key in stuck) this.endNew(answers.map((a) => a.nonce), "refused", "its device isn't on the list any more");
      this.log(`entry ${seq}: its device was removed or its key changed; dropped`);
      return "done";
    };
    if (!dev && key in stuck) return gone();
    if (!dev) return this.stranger(seq, "an answer", deviceId, answers.map((a) => a.nonce));
    let count: number | null = null;
    const raw = fromBase64(dev.device_key);
    if (b.kind === "answer") {
      if (!(await verifyDeviceSig(raw, bytesOf(b.answer), b.sig))) { this.log(`entry ${seq}: its signature doesn't verify; dropped`); return "done"; }
    } else if (b.kind === "batch") {
      if (!(await verifyDeviceSig(raw, bytesOf(b.batch), b.sig))) { this.log(`entry ${seq}: its signature doesn't verify; dropped`); return "done"; }
    } else {
      const v = await verifyAssertion(dev.passkey, b.answer, b.assertion, key in stuck ? 0 : dev.count);   // set apart, it may come after a later one
      if (!v.ok) { this.log(`entry ${seq}: its passkey assertion was refused (${v.why}); dropped`); return "done"; }
      count = v.count;
    }
    this.signed = true;
    // Review round 2: whether it lapsed is read from the device as it is now, after the checks above waited, never from
    // the row read before them: a device used or set up again meanwhile is not removed.
    const signer = { device_key: dev.device_key, passkey: b.kind === "strong" ? dev.passkey.key : undefined };
    const now2 = this.recheck(dev.id, signer);
    if (now2 === "gone") return gone();
    if (now2 === "lapsed") {
      // Review round 3: signed by it, so said back on his site (it would otherwise wait there for good): too late,
      // and the device goes; its next set-up asks him again in Discord.
      this.endNew(answers.map((a) => a.nonce), "expired", "this device wasn't used for 120 days: set it up again");
      if (this.removeLapsed(dev.id, signer)) this.log(`entry ${seq} came from a device unused for 120 days; it lapsed and was removed`);
      return "done";
    }
    // His answers on one card go in as he gave them: one behind one that waits, waits too, with all he sent with it.
    const { stuck: apart = {}, nonces } = this.d.store.state();
    const before = Object.entries(apart).filter(([k, s]) => k !== key && s.seq < seq).flatMap(([, s]) => answersOf(s.env)).filter((a) => nonces[a.nonce] === undefined);
    if (answers.some((a) => before.some((x) => x.card === a.card))) { this.failWhy = "an earlier answer on that card waits"; return "retry"; }
    let used = false;
    for (const a of answers) {
      const r = await this.one(a, b.kind === "strong", since);
      if (r === "retry") return used ? this.touch(dev.id, count, "retry") : "retry";
      used = true;
    }
    return this.touch(dev.id, count, "done");
  }
  // Answers never decided end alike; one already spent keeps its end, and one the link has as pressed gets its own (leftovers).
  private endNew(nonces: string[], state: "refused" | "expired", why: string): void {
    const st = this.d.store.state(), presses = sitePressed(this.d.load()).filter((p) => nonces.includes(p.nonce) && st.nonces[p.nonce] === undefined && !this.ended(p.nonce));
    const left = nonces.filter((n) => st.nonces[n] === undefined && !this.ended(n) && !presses.some((p) => p.nonce === n));
    if (presses.length) this.d.store.saveState(Object.assign(st, { pressing: { ...st.pressing, ...Object.fromEntries(presses.map((p) => [p.nonce, p.at])) } }));
    if (left.length) this.end(left, left.map((nonce) => ({ nonce, state, why })), st);
  }
  // From a device that isn't added. Where the list of his devices was once lost it may be one of his, unless he removed it.
  // Nobody can check who sent it, so it gets no word of its own on his site and spends no nonce: one warning for all of them
  // says that nothing they sent went in, kept before this one is let go.
  private stranger(seq: number, what: string, device: string, nonces: string[]): "done" {
    if (this.d.store.devicesLost()) throw new Unread(LOST);   // lost in this poll: held like the rest
    const st = this.d.store.state();
    if (nonces.some((n) => st.nonces[n] === undefined) && !st.gone?.includes(device) && this.d.store.devicesDamaged()) this.warn("site-devices");
    this.log(`entry ${seq} (${what}) came from a device that isn't added; dropped`);
    return "done";
  }
  // What home lost of its own, and something went by with it: said at once, and kept, so a restart says it too and it stands
  // a day after the last. Throws when that can't be kept.
  private said = new Map<Lost, string>();          // told last in this run
  private warnedNow = false;                       // in this poll
  private warn(kind: Lost): void {
    this.warnedNow = true;
    this.sayLost(kind, LOST_HIM[kind]);
    const st = this.d.store.state();
    this.d.store.saveState({ ...st, warned: { ...st.warned, [kind]: this.d.now() } });
  }
  private sayLost(kind: Lost, words: string): void {
    if (this.said.get(kind) === words) return;
    try { this.d.alarm?.(words, kind); this.said.set(kind, words); } catch (e) { this.log(`couldn't raise the alarm: ${String(e).slice(0, 80)}`); }
  }
  private stands(at: number): boolean { return Math.abs(this.d.now() - at) < LOST_STANDS_MS; }
  // Lost now: what comes is held (failed).
  private lostNow(kind: Lost): boolean { return kind === "site-devices" && this.d.store.devicesLost(); }
  // Only raised here, at the start of a poll: what is over is known once all that waits was looked at (over).
  private standing(): void {
    for (const kind of Object.keys(LOST_HIM) as Lost[]) {
      if (this.lostNow(kind)) continue;
      const at = this.d.store.state().warned?.[kind];
      if (at === 0 || (at === undefined && this.said.get(kind) === LOST_HIM[kind])) this.warn(kind);   // 0: still to be said. Else not kept, or lost since
      else if (at !== undefined && this.stands(at)) this.sayLost(kind, LOST_HIM[kind]);
    }
  }
  // After a whole fetch, all of it handled and nothing warned of. One raised before this run and not kept goes too, once a run.
  private looked = new Set<Lost>();
  private over(): void {
    if (this.warnedNow) return;
    for (const kind of Object.keys(LOST_HIM) as Lost[]) {
      const st = this.d.store.state(), at = st.warned?.[kind];
      if (at === 0 || this.lostNow(kind) || (at !== undefined ? this.stands(at) : this.looked.has(kind) && !this.said.has(kind))) continue;
      this.looked.add(kind);
      this.said.delete(kind);                          // first: with its save failed, the next one says it anew
      this.d.clearAlarm?.(kind);
      if (at === undefined) continue;
      delete st.warned![kind];
      this.d.store.saveState(st);
    }
  }
  // A passkey's sign count is kept once its answer was taken. What the entry did stands without it.
  private touch<T>(id: string, count: number | null, out: T): T {
    try {
      const devices = this.d.store.devices(), dev = devices.find((x) => x.id === id);
      if (dev) { dev.last_used = this.d.now(); if (count !== null) dev.count = Math.max(dev.count, count); this.d.store.saveDevices(devices); }
    } catch (e) { this.log(`couldn't keep that a device was used (${String(e).slice(0, 80)})`); }
    return out;
  }

  private async one(a: Answer, strong: boolean, since: number): Promise<"done" | "retry"> {
    const now = this.d.now();
    const at = Date.parse(a.at);
    const st = this.d.store.state();
    this.prune(st, now);
    // Spent already: settled, or (not listed) this link's own entry seen again after a retry, its first answer
    // pressed and waiting on the specialist's word (review round 3). The site makes a new nonce for every tap, so
    // nothing is recorded: a refusal here would overwrite the specialist's later word with "Not applied".
    if (st.nonces[a.nonce] !== undefined || this.ended(a.nonce)) return "done";
    // Pressed, and home's list of what is spent was lost since: the link still has the press, and leftovers says how it went.
    const p = sitePressed(this.d.load()).find((x) => x.nonce === a.nonce);
    if (p) { this.d.store.saveState({ ...st, pressing: { ...st.pressing, [a.nonce]: p.at } }); return "done"; }
    if (!Number.isFinite(at) || Math.abs(since - at) > CLOCK_SKEW_MS) {
      const past = Number.isFinite(at) && at < since;
      const why = past ? "it took more than 10 minutes to reach home" : "this device's clock is more than 10 minutes off";
      this.end([a.nonce], [{ nonce: a.nonce, state: past ? "expired" : "refused", why }], st);
      await this.note(a, why);
      return "done";
    }
    // Spent before it is applied, so a crash can never apply it twice; a retry gives it back.
    st.nonces[a.nonce] = now;
    st.pressing = { ...st.pressing, [a.nonce]: now };
    this.d.store.saveState(st);
    const key = this.d.store.key();
    let v: SiteVerdict;
    if (!key) v = { state: "refused", why: "home can't check its cards right now" };
    else {
      try {
        // Its time for the Stop comparison and a Ship's hold is never later than when it reached home: a device clock
        // ahead can't make an answer look newer than a Stop tapped after it arrived.
        v = await this.d.link.siteTap({ card: a.card, rev: a.rev, revOf: (d) => revOf(key, d), choice: a.choice, label: a.label, strong,
          nonce: a.nonce, id: siteIdOf(a.nonce), at: Math.min(at, since) });
      } catch (e) { this.log(`the link hit an error on an answer: ${String(e).slice(0, 80)}`); v = { state: "refused", why: HIT }; }
    }
    if (v.retry) {
      try {
        const s2 = this.d.store.state();
        delete s2.nonces[a.nonce];
        delete s2.pressing?.[a.nonce];
        this.d.store.saveState(s2);
        return "retry";
      } catch {
        if (this.d.store.state().nonces[a.nonce] === undefined) return "retry";   // it was given back all the same
        v = { state: "refused", why: HIT };            // it stays spent, so it is over, and said so
      }
    }
    // Pressed, and the specialist hasn't said yet how it went (busy, or its reply didn't come): it may still apply,
    // so nothing is recorded now and nothing is said under the card. Its note settles it later (settled), or leftovers does.
    if (v.pending) { this.log("an answer was pressed and waits on the calendar specialist's word"); return "done"; }
    this.record({ nonce: a.nonce, state: v.state, why: v.why });
    if (v.state !== "applied" && v.open) await this.note(a, v.why ?? "home refused it");
    return "done";
  }
  private noted = new Set<string>();             // whose line went, for while what is saved can't be read
  // One quiet line under a card still up, saying his site's answer wasn't used, and why.
  private async note(a: Pick<Answer, "nonce" | "card" | "label">, why: string): Promise<void> {
    const s = this.d.load().messages[a.card];
    if (!s || !s.buttons || s.outcome || s.gone || this.noted.has(a.nonce)) return;
    this.noted.add(a.nonce);
    await this.d.link.siteNote(a.card, `Your answer from your site, "${a.label}", wasn't used: ${why}. The card is still up.`);
  }
  private prune(st: SiteState, now: number): void {
    // What waits keeps its own (entryKey): it may be part done.
    const kept = new Set(Object.keys(st.stuck ?? {}).flatMap((k) => [k, ...k.split(" ")]));
    for (const [n, t] of Object.entries(st.nonces)) if (now - t > NONCE_KEEP_MS && !kept.has(n)) delete st.nonces[n];
  }

  private async settleEnroll(e: Enroll, sig: string): Promise<"done" | "retry"> {
    const raw = fromBase64(e.device_key);
    if (!(await verifyDeviceSig(raw, bytesOf(e), sig))) { this.log("an enrollment's signature doesn't verify; dropped"); return "done"; }
    const at = Date.parse(e.at), id = await deviceIdOf(raw), label = deviceLabel(e.browser, e.system), code = await enrollCode(e);
    const since = this.since({ kind: "enroll", enroll: e, sig });
    this.signed = true;
    this.endEnroll();                                // an earlier one that is over ends first; nothing waits from here to the save
    const now = this.d.now();
    const st = this.d.store.state();
    this.prune(st, now);
    // Decided already. Only a card the link doesn't know is still owed, while the set-up waits.
    if (st.nonces[e.nonce] !== undefined) return st.enroll?.nonce === e.nonce && !this.cardKnown(e.nonce) ? this.enrollCard(st.enroll, true) : "done";
    const refuse = (state: "refused" | "expired", why: string): "done" => { this.end([e.nonce], [{ nonce: e.nonce, state, why }], st); return "done"; };
    // Not in the file, yet it had a card or its device is listed: the file was damaged since, and those two say how it went.
    const card = Object.values(this.d.load().messages).find((m) => m.enroll?.nonce === e.nonce), ends = card && !card.outcome ? card.expires ?? 0 : 0;
    if (this.added({ id, nonce: e.nonce })) { this.end([e.nonce], [{ nonce: e.nonce, state: "applied", why: null }], st); return "done"; }
    if (card && ends <= now) return refuse("refused", "it isn't on your list of devices: start set-up again on that device");   // his No too
    if (!card && (!Number.isFinite(at) || Math.abs(since - at) > CLOCK_SKEW_MS))
      return refuse(at < since ? "expired" : "refused", at < since ? "it took more than 10 minutes to reach home" : "this device's clock is more than 10 minutes off");
    if (st.enroll && st.enroll.expires > now) return refuse("refused", SITE_WHYS.waiting);   // this device's own earlier one too
    if (this.d.store.devices().filter((x) => x.id !== id).length >= DEVICES_MAX) return refuse("refused", SITE_WHYS.full);
    const codes = Object.fromEntries(Object.entries(st.codes ?? {}).filter(([, c]) => now - c.at < CODE_KEEP_MS));
    if (codes[code] && codes[code].id !== id) {
      st.codes = codes;
      return refuse("refused", "its code matches an earlier set-up's: start set-up again on that device");
    }
    st.nonces[e.nonce] = now;
    st.codes = { ...codes, [code]: { id, at: now } };
    st.enroll = { id, label, device_key: e.device_key, passkey: { id: e.passkey.id, key: e.passkey.key }, nonce: e.nonce, expires: ends || now + ENROLL_LIFE_MS, code };
    this.d.store.saveState(st);
    if (card) { this.write(); return "done"; }      // its card is up
    return this.enrollCard(st.enroll);
  }
  // The card of the set-up that waits. `again`: a try before this may have put it up, so it is looked for first. While that
  // can't be told nothing is posted, and the set-up runs out with words of its own.
  private async enrollCard(p: Pending, again = false): Promise<"done" | "retry"> {
    this.write();                                    // site.json names it (pending), so his site can show its code
    try { await this.d.link.enrollCard({ id: p.id, label: p.label, code: p.code ?? "", nonce: p.nonce, expires: p.expires, since: again ? p.expires - ENROLL_LIFE_MS : undefined }); }
    catch (err) { this.log(`couldn't tell that the card to add a device is up: ${String(err).slice(0, 80)}`); return "retry"; }
    this.log("an enrollment is waiting on his tap");
    return "done";
  }
  private cardKnown(nonce: string): boolean { return Object.values(this.d.load().messages).some((m) => m.enroll?.nonce === nonce); }

  // -- talking to Cain (0.29.0) -------------------------------------------------
  private sealed: Talk | null | undefined = undefined;   // site.json's talk as last sealed; undefined: not yet this run
  private talkAt = -Infinity;                           // the thread's last activity (a message in, an answer captured)
  private talkChain: Promise<unknown> = Promise.resolve();
  private talkSerial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.talkChain.then(fn, fn);
    this.talkChain = run.catch(() => {});
    return run;
  }
  private drops(): string | null { return this.d.talkIn ?? null; }
  private failWhy = "";                                 // why the last try of an entry didn't finish it
  private damaged = false;                              // the thread file couldn't be read: the alarm went, once
  private unreadAt: number;                             // when it last couldn't be, or this run began (stuckAlarm)
  private stuckAlarmed = "";                            // what is stuck now, a message or an answer, whose alarm went (stuckAlarm)

  // The thread as kept. Review round 1: a file that can't be read, or isn't a thread, raises the alarm through the App's
  // own path (once, until it reads again) and throws, before anything is written: the file stays as it is.
  private thread(): TalkFile {
    try {
      const f = this.d.store.talk.read();
      if (this.damaged) {
        this.damaged = false;
        this.log("the thread for his site reads again");
        if (!this.alarmed && !this.stuckAlarmed && !this.lateStands()) { try { this.d.clearAlarm?.(); } catch (e) { this.log(`couldn't clear the alarm: ${String(e).slice(0, 80)}`); } }
      }
      return f;
    } catch (e) {
      this.unreadAt = this.d.now();
      if (!this.damaged) {
        this.damaged = true;
        this.log(`the thread for his site can't be read; it is left as it is, and nothing joins it: ${String(e).slice(0, 120)}`);
        try { this.d.alarm?.("the conversation kept for your site can't be read; it is left as it is until it is looked at"); }
        catch (x) { this.log(`couldn't raise the alarm: ${String(x).slice(0, 80)}`); }
      }
      throw e;
    }
  }

  // Review round 1: the device as it is now, read again right before a commit, after the signature check and the
  // opening: still added, with the key that signed, and not lapsed by the clock now. The check and the commit after it
  // run with no wait between them, so a removal or a new key (remove, enrollAnswer, keepBox: all synchronous) falls
  // wholly before the check or wholly after the commit.
  // Review round 2: `signer` is the device key that signed, or, for a strong answer, that and the passkey that asserted.
  private recheck(id: string, signer: string | { device_key: string; passkey?: string }): "ok" | "gone" | "lapsed" {
    const k = typeof signer === "string" ? { device_key: signer } : signer;
    const dev = this.d.store.devices().find((x) => x.id === id);
    if (!dev && this.d.store.devicesLost()) throw new Unread(LOST);
    if (!dev || dev.device_key !== k.device_key || (k.passkey !== undefined && dev.passkey?.key !== k.passkey)) return "gone";
    return this.d.now() - dev.last_used > DEVICE_LAPSE_MS ? "lapsed" : "ok";
  }
  // Review round 2: a device removed for lapse only as its row is at that moment: the key that signed still on it, and
  // still lapsed by the clock now. The check and the removal run with no wait between them, so a refresh (touch) or a
  // new set-up (enrollAnswer) falls wholly before the check, and the device stays, or wholly after the removal.
  private removeLapsed(id: string, signer: string | { device_key: string; passkey?: string }): boolean {
    if (this.recheck(id, signer) !== "lapsed") { this.log("a device read as lapsed was used or set up again meanwhile; it stays"); return false; }
    return this.remove(id);
  }

  // -- his taps on his list ----------------------------------------------------
  // A tap is in its own file (act.ts) before the queue moves past it. One that can't be, home being well, waits apart like
  // anything else, and with it only the later taps on the same thing, an undo of it and copies of it: a
  // copy then finds the file of the first, and so has the first one's time. Null: it is no tap of his, and is refused below.
  private async takeTap(acts: SiteActs, seq: number, b: MessageEnvelope): Promise<"done" | "retry" | null> {
    const act = async (x: MessageEnvelope) => (await this.opened(x).catch((e) => { if (e instanceof Unread) throw e; return null; }))?.act;
    const { message: m, sig } = b, a = await act(b);
    if (!a) return null;
    const { t } = a, row = this.d.store.devices().find((x) => x.id === m.device)?.device_key;
    // The act is signed by the device itself, apart from the message it came in.
    const own = async (by: string | undefined) => !!by && t.device === m.device && (await verifyDeviceSig(fromBase64(by), messageBytes(m), sig))
      && (await verifyDeviceSig(fromBase64(by), new TextEncoder().encode(canonical(t)), a.sig));
    const waits = (why: string) => { this.failWhy = `${LIST}: ${why}`; return "retry" as const; };
    // One that home has already is its own device's for good, added still or not: it may have gone in. It is looked up before
    // its clock or its device is judged. Nothing waits apart whose signature wasn't good.
    let by = row, bad: unknown;
    try { by = acts.signer(t.nonce) ?? row; } catch (e) { bad = e; }
    if (!(await own(by))) return null;
    for (const s of Object.values(this.d.store.state().stuck ?? {})) if (s.seq < seq && s.env.kind === "message") {
      const o = (await act(s.env))?.t;
      if (o && (o.k === t.k || o.nonce === t.undoes || o.nonce === t.nonce)) return waits("an earlier one waits");
    }
    try {
      if (bad) throw bad;
      if (acts.again(t, m.nonce)) return "done";
      if (this.recheck(m.device, by!) !== "ok") return null;
      const now = this.since(b), at = Date.parse(m.at), ahead = !(at - now <= CLOCK_SKEW_MS), late = !(now - at <= CLOCK_SKEW_MS && Math.abs(now - Date.parse(t.at)) <= CLOCK_SKEW_MS);
      if (!ahead && !late) this.keepBox(m.device, m.box, at);
      acts.take(t, m.nonce, by!, seq, ahead ? "clock" : late ? "late" : "");
      return "done";
    } catch (e) { if (e instanceof Unread) throw e; return waits(String(e).slice(0, 80)); }
  }
  // After every poll, a failed one too: each tap with no end yet goes on, and what became of them goes on his site.
  private async taps(): Promise<void> {
    const ended = async (list: Ended[]): Promise<void> => {
      for (const { end, device, by } of list) if (device && by) {
        if (end === "lapsed") this.removeLapsed(device, by);
        if (end === "applied" && this.recheck(device, by) === "ok") this.touch(device, null, null);
      }
      if (list.some((x) => x.end === "applied")) await this.talkRefresh(); else this.write();
    };
    for (const step of [async () => { await this.d.acts?.round((device, by) => this.recheck(device, by), ended); }, async () => this.write(), async () => this.stuckAlarm()])
      try { await step(); } catch (e) { this.log(`his taps on his list wait for the next round: ${String(e).slice(0, 80)}`); }
  }

  private signed = false;                         // whether the signature of the entry being tried was good
  // A message from his site or a device's box note: the device added and not lapsed, its signature, its time, its
  // nonce (scoped by device and purpose, talkKey); a message must open too. "retry" when it couldn't be delivered now
  // (settle parks it apart, so the queue goes on). Posted TALK_TRIES_MAX times, it is only looked for.
  private async settleTalk(seq: number, b: TalkEnvelope): Promise<"done" | "retry"> {
    const body: Message | BoxNote = b.kind === "message" ? b.message : b.box;
    const what = b.kind === "message" ? "a message" : "a box note";
    const key = talkKey(body.device, b.kind, body.nonce), digest = envelopeDigest(b), at = Date.parse(body.at);
    const refuse = (state: "refused" | "expired", why: string): "done" => {
      if (b.kind === "box") this.log(`a box note was ${state} (${why})`);          // a box note is settled quietly
      this.end([key], b.kind === "box" ? [] : [{ nonce: body.nonce, state, why }]);
      return "done";
    };
    const st = this.d.store.state(), mark = st.posting?.[key], begun = mark?.env === digest;
    if (!begun && (st.nonces[key] !== undefined || (b.kind === "message" && this.ended(body.nonce)))) return "done";
    if (mark && !begun) { this.log(`entry ${seq} (${what}) reuses the nonce of a message being posted; dropped`); return "done"; }
    if (begun) this.signed = true;
    if (b.kind === "message" && !begun && this.d.acts) { const r = await this.takeTap(this.d.acts, seq, b); if (r) return r; }
    // Its post began, and it was checked before that: what became of it comes first, whatever became of its device since.
    let p: Posted | null = begun && isPosted(mark!.posted) ? mark!.posted : null, said: Said | null = null;
    if (begun) {
      try {
        said = await this.opened(b);
        if (!said) throw new Error("it can't be read now");
        // Not there yet may be still on its way: only a look begun a while after the last try says that it isn't.
        const soon = Math.abs(this.d.now() - Math.max(mark!.at, mark!.last ?? this.began)) < TALK_RETRY_MS;
        if (!p && (p = await this.d.link.siteSent(copyText(said), key, mark!.at, this.taken(key)))) this.posted(key, p);
        if (!p && soon) { this.failWhy = "its post may still be on its way"; return "retry"; }
      } catch (e) {
        this.failWhy = `whether his DM has it isn't known (${String(e).slice(0, 80)})`;
        this.log(`couldn't tell whether his DM has a message from his site (${String(e).slice(0, 80)}); looked for again later`);
        return "retry";
      }
    }
    if (!p && begun && (mark!.posts ?? 0) >= TALK_TRIES_MAX) { this.log(`entry ${seq} (a message from his site) isn't in his DM after ${mark!.posts} tries`); return refuse("refused", UNDELIVERED); }
    if (!p) {
      const dev = this.d.store.devices().find((x) => x.id === body.device);
      if (!dev && this.d.store.devicesLost()) throw new Unread(LOST);
      const gone = (how: string): "done" => { this.log(`entry ${seq} (${what}) ${how}; dropped`); return this.signed ? refuse("refused", UNDELIVERED) : "done"; };
      if (!dev) return this.signed ? refuse("refused", UNDELIVERED) : this.stranger(seq, what, body.device, b.kind === "message" ? [body.nonce] : []);
      const signer = dev.device_key;
      const bytes = b.kind === "message" ? messageBytes(b.message) : boxBytes(b.box);
      if (!(await verifyDeviceSig(fromBase64(signer), bytes, b.sig))) return gone("is one whose signature doesn't verify");
      this.signed = true;
      // The device as it is now, after every wait, not the row read before it: null while it is still his. Nothing waits
      // between a recheck and what it allows; removeLapsed checks the row once more.
      const off = (): "done" | null => {
        const r = this.recheck(dev.id, signer);
        if (r === "gone") return gone("had its device removed or its key changed while it was checked");
        if (r === "ok") return null;
        refuse("expired", "this device wasn't used for 120 days: set it up again");
        if (this.removeLapsed(dev.id, signer)) this.log(`entry ${seq} came from a device unused for 120 days; it lapsed and was removed`);
        return "done";
      };
      const r0 = off();
      if (r0) return r0;
      const now = this.d.now(), since = this.since(b);
      // Home's list of what it posted was damaged: one his DM has goes on from there, no second post and not late.
      if (!begun && b.kind === "message" && st.warned?.["site-kept"] !== undefined && (said = await this.opened(b)) && !said.act && !(said.tap && said.tap.t.device !== dev.id)) {
        let found: Posted | null;
        try {
          const own = this.thread().entries.find((e) => e.nonce === body.nonce)?.id, taken = this.taken(key);
          found = await this.d.link.siteSent(copyText(said), key, Math.min(at, now) - CLOCK_SKEW_MS, (id) => id !== own && taken(id));
        } catch (e) { this.failWhy = `whether his DM has it isn't known (${String(e).slice(0, 80)})`; return "retry"; }
        if (found) {
          const s1 = this.d.store.state();
          s1.posting = { ...s1.posting, [key]: { at: now, env: digest, posted: found, ...(said.tap ? { tap: { ...said.tap, key: signer, label: dev.label } } : {}) } };
          this.d.store.saveState(s1);
          return this.settleTalk(seq, b);
        }
      }
      if (!begun && (!Number.isFinite(at) || Math.abs(since - at) > CLOCK_SKEW_MS)) {
        const past = Number.isFinite(at) && at < since;
        return refuse(past ? "expired" : "refused", past ? "it took more than 10 minutes to reach home" : "this device's clock is more than 10 minutes off");
      }
      if (b.kind === "box") {
        this.keepBox(dev.id, b.box.key, at);
        this.end([key], []);
        this.touch(dev.id, null, null);
        this.log("a device's box key was noted");
        await this.talkRefresh();
        return "done";
      }
      said ??= await this.opened(b);
      if (!said) { this.log(`entry ${seq}: a message didn't open with the inbox key`); return refuse("refused", UNREAD); }
      // A tap on his list gets here only when it isn't taken in (takeTap).
      if (said.act) {
        const { t, sig }: SignedAct = said.act;
        if (!this.d.acts) return refuse("refused", ACT_SAID.home);
        if (t.device !== dev.id || !(await verifyDeviceSig(fromBase64(signer), new TextEncoder().encode(canonical(t)), sig))) {
          this.log(`entry ${seq}: a tap on his list that its sender didn't sign; refused`);
          return refuse("refused", TAP_NOT_SENDER);
        }
        const r = off(), by = r ? undefined : this.d.acts.signer(t.nonce);
        if (r) return r;
        if (by && by !== signer) return refuse("refused", ACT_SAID.not);   // its nonce is another device's tap
        this.failWhy = `${LIST}: it couldn't be judged yet`;               // nothing is wrong with it: judged again
        return "retry";
      }
      // A tap is the sender's own: one that names another device is no tap of this message, whoever signed it.
      if (said.tap && said.tap.t.device !== dev.id) { this.log(`entry ${seq}: a tap that names another device than its sender; refused`); return refuse("refused", TAP_NOT_SENDER); }
      // The thread must read before the post: a message is never posted without room for its entry.
      let taken: (id: string) => boolean;
      try { taken = this.taken(key); } catch { this.failWhy = "the thread for his site can't be read"; return "retry"; }
      const r1 = off();
      if (r1) return r1;
      this.keepBox(dev.id, b.message.box, at);
      // That its post begins, kept before each try, with the envelope's digest. The post is the commit: a device removed
      // after this point was removed after his message went.
      const s1 = this.d.store.state(), t1 = this.d.now();
      this.prune(s1, t1);
      const m1: Posting = s1.posting?.[key] ?? { at: t1, env: digest, ...(said.tap ? { tap: { ...said.tap, key: signer, label: dev.label } } : {}) };
      s1.posting = { ...(s1.posting ?? {}), [key]: { ...m1, last: t1, posts: (m1.posts ?? 0) + 1 } };
      this.d.store.saveState(s1);
      try {
        // Discord gives a nonce it knows its first copy. When that one was taken for a message with the same words, this one
        // still needs its own.
        for (let n = 0; !p || taken(p.id); n++) {
          if (n >= SITE_COPIES) throw new Error("every copy is another message's");
          p = await this.d.link.siteTalk(copyText(said), copyNonce(key, n));
        }
        this.posted(key, p);
      } catch (e) {
        this.failWhy = `his DM didn't take it, or home couldn't note that it did (${String(e).slice(0, 80)})`;
        this.log(`couldn't post a message from his site in his DM (${String(e).slice(0, 80)}); tried again later`);
        return "retry";
      }
    }
    // Its copy is in his DM: from here it is only finished, each step safe to do again.
    const m = body as Message;
    const tag = talkTag(body.device, "message", m.nonce);
    // His entry first, so a reply of Cain's that comes fast finds it in the thread. `got`: all but its end was done before.
    let got = false;
    try {
      await this.talkSerial(async () => {
        const t = this.d.now();
        const f = this.thread();
        got = !!f.entries.find((x) => x.id === p.id)?.got;
        if (f.said[p.id] !== undefined) return;
        pruneTalk(f, t);
        f.entries.push({ id: p.id, from: "you", at: atAfter(f, Math.min(at, t)), about: said.about, text: said.text, nonce: m.nonce,
          key: newContentKey(), posted: t, answered: false, ...(said.tap ? {} : { drop: tag }) });
        f.said[p.id] = t;
        pruneTalk(f, t);
        this.d.store.talk.save(f);
      });
    } catch (e) { this.failWhy = "its entry couldn't be kept in the thread"; this.log(`couldn't keep a message from his site in the thread (${String(e).slice(0, 80)}); tried again later`); return "retry"; }
    if (said.tap && !got) {
      if (!(await this.handTap(p, key, mark?.at ?? at))) return "retry";
      try {
        await this.talkSerial(async () => {
          const f = this.thread(), e = f.entries.find((x) => x.id === p.id);
          if (e && !e.got) { e.got = true; this.d.store.talk.save(f); }
        });
      } catch (e) { this.failWhy = "that it went couldn't be noted"; this.log(`couldn't note that his tap is done (${String(e).slice(0, 80)}); tried again later`); return "retry"; }
    }
    const dir = said.tap ? null : this.drops();
    // One his session has already (its receipt is in, or its entry says so) is never handed again, whatever was noted.
    if (dir && !this.handed.has(tag) && !receiptsIn(dir).includes(tag) && !this.thread().entries.some((e) => e.drop === tag && e.got)) {
      try {
        writeDrop(dir, tag, { chat_id: p.chat_id, message_id: p.id, user: p.user, user_id: p.user_id, ts: new Date(at).toISOString(),
          text: said.text, about: said.about }, this.d.folder);
      } catch (e) {
        this.failWhy = "it couldn't be handed to Cain's session";
        this.log(`couldn't hand a message from his site to Cain's session (${String(e).slice(0, 120)}); tried again later`);
        return "retry";
      }
    }
    try { this.end([key], []); }
    catch (e) {
      // Once writeDrop returns, the message is the broker's: an end that can't be saved is never a reason to hand it again.
      if (dir && !this.handed.has(tag)) {
        this.handed.add(tag);
        this.log(`a message from his site was handed to Cain's session, but that couldn't be noted (${String(e).slice(0, 80)}); it is not handed again`);
        try { this.d.alarm?.("a message you sent from your site reached Cain, but the App couldn't note that it did"); }
        catch (x) { this.log(`couldn't raise the alarm: ${String(x).slice(0, 80)}`); }
      }
      throw e;
    }
    this.handed.delete(tag);
    // It has ended as posted, so nothing after that may have it tried again.
    try { this.touch(m.device, null, null); } catch (e) { this.log(`couldn't note that a device was used (${String(e).slice(0, 80)})`); }
    this.talkAt = this.d.now();
    this.log(said.tap ? "his tap on his site was settled by the calendar App" : "a message from his site was posted in his DM and waits for Cain's session");
    await this.talkRefresh();
    return "done";
  }
  private began: number;                                // when this run did: a try an older version noted no time of may be as late as that
  private handed = new Set<string>();                   // the drops written whose end couldn't be saved yet
  private async opened(b: TalkEnvelope): Promise<Said | null> {
    const k = b.kind === "message" ? await this.d.store.talk.key(false) : null;
    return k && b.kind === "message" ? openMessage(k.priv, b.message) : null;
  }
  // The copies in his DM that are another message's. Throws when the thread can't be read.
  private taken(key: string): (id: string) => boolean {
    const said = this.thread().said, others = Object.entries(this.d.store.state().posting ?? {}).flatMap(([k, x]) => (k !== key && x.posted ? [x.posted.id] : []));
    return (id) => said[id] !== undefined || others.includes(id);
  }
  private posted(key: string, p: Posted): void {
    const s = this.d.store.state(), mark = s.posting?.[key];
    if (!mark) return;
    mark.posted = { id: p.id, chat_id: p.chat_id, user: p.user, user_id: p.user_id };
    this.d.store.saveState(s);
  }

  // His tap goes to the calendar App and nowhere else. One it took needs no words here: the page shows how it goes. Anything
  // else comes back into his talk in the App's words, so a tap never just disappears. false: the App hasn't said yet, and may
  // have acted; it says the same of a tap it knows, so asking again never acts twice. The words are in his DM once (core.ts siteReply).
  private async handTap(p: Posted, key: string, since: number): Promise<boolean> {
    this.failWhy = "the calendar App hasn't said what became of it";
    // The card is answered on every device from here: its offer leaves his talk, and is back only if the tap isn't taken.
    const mark = this.d.store.state().posting?.[key], t = mark?.tap?.t, card = t ? `${t.kind}:${t.id}` : "";
    this.answered.add(card);
    let words = mark?.reply;
    if (words === undefined) {
      // An asking that throws is one that got no word: the entry waits and is asked again, never dropped as an error.
      let r: { status: string; him: string } | null = null;
      try { r = (await this.d.handTap?.(p.id, p.user_id)) ?? null; }
      catch (e) { this.log(`the calendar App couldn't be asked about his tap (${String(e).slice(0, 80)}); asked again later`); }
      const said = !!r && tapSettled(r.status, r.him);
      if (!said && this.d.now() - since < TAP_KEEP_MS) return false;
      if (said && (TAP_WORDS.took as readonly string[]).includes(r!.status)) return true;
      words = said ? r!.him : TAP_UNKNOWN;
    }
    this.failWhy = "why it wasn't taken couldn't be posted";
    try {
      // Kept before they are posted: a later try posts and looks for these, whatever the App would say by then.
      const s = this.d.store.state(), m = s.posting?.[key];
      if (m && m.reply === undefined) { m.reply = words; this.d.store.saveState(s); }
      await this.d.link.siteReply!(words, p.id, key);
    } catch (e) { this.log(`couldn't say what became of his tap (${String(e).slice(0, 80)}); tried again later`); return false; }
    this.answered.delete(card);
    return true;
  }

  // What couldn't be finished while home is well waits apart (site-state.json stuck).
  // Where it can't be saved nothing moves (settle). A message is tried again after TALK_RETRY_MS, doubling;
  // posted TALK_TRIES_MAX times, and surely not in his DM, it ends. An answer and a set-up are tried
  // every TALK_RETRY_MS until they go in or what they are for is over. ALARM_AFTER_MS raises the alarm.
  private park(seq: number, b: Envelope): void {
    const st = this.d.store.state();
    st.stuck = { ...st.stuck, [entryKey(b)]: { seq, env: b, tries: 1, first: this.since(b), next: this.again(b, 1), why: this.failWhy.slice(0, 200) } };
    this.d.store.saveState(st);
    this.log(`entry ${seq} (${b.kind === "message" ? "a message from his site" : b.kind === "box" ? "a box note" : b.kind === "enroll" ? "a set-up" : "an answer"}) couldn't be finished (${this.failWhy.slice(0, 80)}); it waits apart and the queue goes on`);
  }
  private again(b: Envelope, tries: number): number { return this.d.now() + retryWait(isTalk(b) ? tries : 1); }
  private async retryStuck(): Promise<void> {
    for (const [key, s] of Object.entries(this.d.store.state().stuck ?? {}).sort(([, x], [, y]) => x.seq - y.seq)) try {
      if (s.next > this.d.now()) continue;
      const r = await this.attempt(s.seq, s.env);
      const st = this.d.store.state();
      const stuck = { ...(st.stuck ?? {}) };
      delete stuck[key];
      if (r === "done") { if (st.stuck?.[key]) { st.stuck = stuck; this.d.store.saveState(st); } continue; }
      // One whose copy is in his DM is never given up on: it only still has to reach Cain's session, or the calendar App,
      // which may have acted on it (his site says it waits, and the alarm stands).
      const tries = s.tries + 1;
      st.stuck = { ...stuck, [key]: { ...s, tries, next: this.again(s.env, tries), why: this.failWhy.slice(0, 200) } };
      this.d.store.saveState(st);
    } catch (e) { this.log(`couldn't try what waits, or save how it went (${String(e).slice(0, 80)}); tried again at the next poll`); }
  }
  private stuckAlarm(): void {
    const now = this.d.now();
    let long = false;
    // One his session hasn't taken: posted and dropped, but with no receipt from the broker.
    try { long = this.thread().entries.some((e) => !!e.drop && !e.got && now - (e.posted ?? now) >= ALARM_AFTER_MS); } catch { /* thread() raised its own */ }
    // A tap in his DM waits only for the calendar App's word, and may have been acted on: never said as not delivered.
    const since = this.d.acts?.since, list = since != null && now - since >= ALARM_AFTER_MS;   // a tap on his list, which waits for the record keeper
    let tap = list, press = false;
    const st = this.d.store.state();
    for (const [k, s] of Object.entries(st.stuck ?? {})) if (now - s.first >= ALARM_AFTER_MS) { if (!isTalk(s.env) || s.why.startsWith(LIST)) press = true; else if (tapWaits(st.posting?.[k])) tap = true; else long = true; }
    // His messages and Cain's answers apart: the alarm goes once as each gets stuck, saying all that is stuck then, never
    // again because one of them recovered, and clears once none is. All together fit notice.sh's 160 characters.
    // An answer's wait counts only while the thread reads: until then nobody can tell that it is for his site, and
    // thread()'s own alarm stands.
    const answer = this.handoffs().some((h) => now - Math.max(h.since, this.unreadAt) >= ALARM_AFTER_MS);
    const due = [long && "message", tap && "tap", press && "press", answer && "answer"].filter((c): c is string => !!c);
    const why = [press || (long && tap) ? "something you sent from your site isn't confirmed after 10 minutes; it is tried again"
      : long ? "a message you sent from your site hasn't reached Cain for 10 minutes; it is tried again"
      : list ? "a tap on your site isn't confirmed yet; it is looked at again"
      : tap && "a tap on your site isn't confirmed yet; your calendar shows it once it's done",
      answer && "an answer from Cain couldn't be put on your site; look in Discord"].filter(Boolean).join("; ");
    const was = this.stuckAlarmed;
    this.stuckAlarmed = due.join(" ");
    if (due.some((c) => !was.includes(c))) {
      this.log(`alarm raised: ${why}`);
      try { this.d.alarm?.(why); }
      catch (e) { this.log(`couldn't raise the alarm: ${String(e).slice(0, 80)}`); }
    } else if (was && !why) {
      if (!this.alarmed && !this.damaged && !this.lateStands()) {
        try { this.d.clearAlarm?.(); } catch (e) { this.log(`couldn't clear the alarm: ${String(e).slice(0, 80)}`); }
      }
    }
  }

  // A device's box key, kept on its row; replaced only by one whose signed time is later than the one kept.
  private keepBox(id: string, key: string, at: number): void {
    const devices = this.d.store.devices();
    const dev = devices.find((x) => x.id === id);
    if (!dev || (dev.box_at !== undefined && !(at > dev.box_at))) return;
    if (dev.box === key) { dev.box_at = at; this.d.store.saveDevices(devices); return; }
    dev.box = key; dev.box_at = at;
    this.d.store.saveDevices(devices);
  }

  // A reply of Cain's that went out (core.ts sent). Review round 1: it joins the thread only when it names a message in
  // it by id: its reply_to is his site message's Discord copy, or one of Cain's entries answering it. A reply with no
  // reply_to, or naming anything else, never does, whatever is waiting. Only its ids are noted here, as owed: its words
  // are then read from Discord (bringOwed), so his site shows exactly what went out, one entry per Discord message, and
  // nothing is cut or put together again. An edit of an entry of Cain's owes its words again.
  async captured(n: Reply): Promise<boolean> {
    if (this.behind(n, this.handoffs())) { this.hold(n); return false; }
    try { return await this.join(n); }
    catch (e) {
      if (n.tool !== "edit" && !n.reply_to) return false;   // it could never join
      this.log(`couldn't note a reply of Cain's for his site (${String(e).slice(0, 80)}); tried again at every poll`);
      this.hold(n);
      return false;
    }
  }
  // The replies still to be noted: in site-state.json for a restart, and here for when that can't be saved either. Noting
  // one twice changes nothing. One that can't be for ALARM_AFTER_MS raises the alarm (stuckAlarm). None is dropped to make
  // room or given up on: each is a few ids, its words are in Discord, and the alarm says so. One that fails keeps its
  // place, and only its own conversation waits behind it (`behind`): the replies to the same message, and the replies to
  // it or edits of it, which would come out of order or find nothing to join. All the others go on. While talk.json can't
  // be read, any reply of Cain's may be one, so only the first KEPT_MAX wait: nothing new of his is posted meanwhile, so
  // the answers to his messages come first, and one left out is asked for again once the file reads (answerWatch).
  private held: Handoff[] | null = null;
  private early: Handoff[] = [];                  // those that came before site-state.json could be read: after the ones in it
  private unsaved = false;                        // `early`, or `held` as it is now, is only here: each look tries to save it
  private handoffs(): Handoff[] {
    if (!this.held) {
      try { this.held = [...(this.d.store.state().handoffs ?? []), ...this.early]; } catch { return this.early; }
    }
    if (this.unsaved) this.keepHandoffs(this.held);
    return this.held;
  }
  private keepHandoffs(list: Handoff[]): void {
    const was = this.unsaved;
    this.unsaved = true;
    if (!this.held) this.early = list;
    else {
      this.held = list;
      try { this.d.store.saveState({ ...this.d.store.state(), handoffs: list }); this.unsaved = false; this.early = []; } catch { /* said below */ }
    }
    if (this.unsaved && !was) this.log("the replies still to be noted couldn't be saved: a stop now would lose them");
  }
  private hold(n: Reply): void {
    if (this.damaged && this.handoffs().length >= KEPT_MAX) return;
    this.keepHandoffs([...this.handoffs(), { ...n, since: this.d.now() }]);
  }
  private behind(n: Reply, held: Reply[]): boolean {
    return held.some((h) => [n.reply_to, ...n.ids].some((x) => !!x && (x === h.reply_to || h.ids.includes(x))));
  }
  private async handOff(): Promise<void> {
    if (!this.handoffs().length) return;
    this.thread();                                       // a file that can't be read takes none of them
    const failed: Reply[] = [];
    for (const h of this.handoffs()) {
      let done = !this.behind(h, failed);
      if (done) try { await this.join(h); } catch { done = false; }
      if (done) this.keepHandoffs(this.handoffs().filter((x) => x !== h));
      else failed.push(h);
    }
  }
  private async join(n: Reply): Promise<boolean> {
    const ids = n.ids.map(String);
    const joined = await this.talkSerial(async () => {
      const now = this.d.now();
      const f = this.thread();
      const cain = (id: string) => f.entries.find((e) => e.from === "cain" && e.id === id)?.answers ?? f.owed?.find((o) => o.id === id)?.his;
      const his = n.tool === "edit" ? cain(ids[0] ?? "")
        : n.reply_to ? (Object.hasOwn(f.said, n.reply_to) ? n.reply_to : cain(n.reply_to)) : undefined;   // said outlives his entry
      if (!his) return false;
      // A note sent again is told already; an edit always owes its words anew, even while the first ones are being read.
      const fresh = n.tool === "edit" ? ids.slice(0, 1) : ids.filter((id) => !f.owed?.some((o) => o.id === id) && !f.entries.some((e) => e.id === id));
      if (!fresh.length) return false;
      f.owed = [...(f.owed ?? []).filter((o) => !fresh.includes(o.id)), ...fresh.map((id) => ({ id, his, since: now }))];
      const mine = f.entries.find((e) => e.from === "you" && e.id === his);
      if (mine?.late) delete mine.late;                      // an answer joined: his site no longer says there is none
      if (mine && !mine.got) { mine.got = true; mine.gotAt = now; }   // and Cain has it, its receipt read or not
      this.d.store.talk.save(f);
      this.talkAt = now;
      return true;
    });
    if (joined) void this.bringOwed();
    return joined;
  }
  // The words of each owed answer, read from Discord and put in the thread, oldest first. One Discord doesn't give now is
  // tried again at every poll, the later ones waiting for it; after OWED_MAX_MS its entry says the answer is in Discord,
  // so it never goes missing without a word, and its words still take that place once they can be read. One deleted in
  // Discord is owed no more.
  private bringing: Promise<void> | null = null;
  bringOwed(): Promise<void> {
    return (this.bringing ??= this.bring().catch((e) => this.log(`couldn't bring Cain's answer to his site: ${String(e).slice(0, 80)}`))
      .finally(() => { this.bringing = null; }));
  }
  private async bring(): Promise<void> {
    let moved = false;
    const tried = new Set<string>();                         // read as far as they can be in this pass
    for (let o: Owed | undefined; (o = this.thread().owed?.find((x) => !tried.has(`${x.id} ${x.since}`)));) {
      tried.add(`${o.id} ${o.since}`);
      let text: string | null, keep = false;
      try { text = await this.d.link.siteWords!(o.id); }
      catch (e) {
        const age = this.d.now() - o.since;
        if (age < OWED_MAX_MS) { this.log(`Cain's answer couldn't be read from Discord (${String(e).slice(0, 80)}); tried again at the next poll`); break; }
        text = IN_DISCORD;
        keep = age < OWED_KEEP_MS;
        if (keep && this.thread().entries.some((x) => x.id === o!.id && x.text === IN_DISCORD)) continue;   // said already
      }
      moved = true;
      const { id, his, since } = o;
      await this.talkSerial(async () => {
        const now = this.d.now();
        const f = this.thread();
        if (!keep) f.owed = f.owed?.filter((x) => x.id !== id || x.since !== since);
        const old = f.entries.find((e) => e.id === id), mine = f.entries.find((e) => e.id === his);
        if (text !== null && old) old.text = text;
        else if (text !== null) f.entries.push({ id, from: "cain", at: atAfter(f, now), about: mine?.about ?? null, text, nonce: null, key: newContentKey(), answers: his });
        if (text !== null && mine) { mine.answered = true; delete mine.late; }
        pruneTalk(f, now);
        this.d.store.talk.save(f);
      });
    }
    if (moved) { this.log("an answer of Cain's joined the thread on his site"); await this.talkRefresh(); }
  }
  // The broker's receipts (talk.ts): each message his session has is marked so, then its file goes. The mark is saved
  // first, so a stop in between only reads the receipt again.
  private async receipts(): Promise<void> {
    const dir = this.drops();
    const tags = dir ? receiptsIn(dir) : [];
    if (!dir || !tags.length) return;
    await this.talkSerial(async () => {
      const f = this.thread();
      const now = this.d.now();
      for (const e of f.entries) if (e.drop && tags.includes(e.drop) && !e.got) { e.got = true; e.gotAt = now; }
      this.d.store.talk.save(f);
    });
    for (const t of tags) receiptGone(dir, t);
    this.talkAt = this.d.now();
  }
  // Review round 1: a message of his Cain's session has (got) with no answer joined (one noted owed for it, or an entry of
  // Cain's answering it). ANSWER_WAIT_MS after its receipt, Cain is told once, by a relayed line naming the copy's id to
  // reply to, and his site says no answer is here yet (late); twice ANSWER_WAIT_MS after it with still none, the App's alarm
  // goes once. Each mark is saved in talk.json before its line or alarm goes, so a restart neither repeats one nor loses one; a
  // reminder whose line couldn't go is unmarked and tried again. An answer that joins clears late; the alarm clears once no
  // late one stands. A receipt from before this watch (no gotAt) is left alone.
  private lateWas = false;
  private async answerWatch(): Promise<void> {
    if (!this.d.relay) return;
    const remind: Kept[] = [], alarm: Kept[] = [];
    await this.talkSerial(async () => {
      const now = this.d.now();
      const f = this.thread();
      let changed = false;
      for (const e of f.entries) {
        if (e.from !== "you" || !e.got || e.gotAt === undefined) continue;
        const joined = joinedTo(f, e);
        const late = !joined && e.reminded !== undefined;
        if (!!e.late !== late) { if (late) e.late = true; else delete e.late; changed = true; }
        if (joined && e.lateAlarm) { delete e.lateAlarm; this.lateWas = changed = true; }   // its alarm clears below
        // Nothing to ask Cain while his answer waits to be noted (handOff). The alarm doesn't wait for a reminder that can't go.
        if (joined || this.handoffs().some((h) => h.reply_to === e.id)) continue;
        if (e.reminded === undefined && now - e.gotAt >= ANSWER_WAIT_MS) {
          e.reminded = now; e.late = true; changed = true; remind.push({ ...e });
        }
        if (!e.lateAlarm && now - e.gotAt >= 2 * ANSWER_WAIT_MS) {
          e.lateAlarm = true; changed = true; alarm.push({ ...e });
        }
      }
      if (changed) this.d.store.talk.save(f);
    });
    for (const e of remind) {
      try { this.d.relay(remindLine(e)); this.log("a message from his site has no answer threaded to it after 10 minutes: Cain reminded"); }
      catch (x) {
        this.log(`couldn't remind Cain of a message from his site with no answer (${String(x).slice(0, 80)}); tried again`);
        await this.talkSerial(async () => {
          const f = this.thread();
          const m = f.entries.find((y) => y.id === e.id && y.from === "you");
          if (m && m.reminded === e.reminded) { delete m.reminded; delete m.late; this.d.store.talk.save(f); }
        });
      }
    }
    for (const _ of alarm) {
      this.log("a message from his site still has no answer 20 minutes after Cain had it: alarm raised");
      try { this.d.alarm?.("a message you sent from your site has no answer from Cain after 20 minutes; look in Discord"); }
      catch (x) { this.log(`couldn't raise the alarm: ${String(x).slice(0, 80)}`); }
    }
    const stands = this.lateStands();
    if (this.lateWas && !stands && !this.alarmed && !this.stuckAlarmed && !this.damaged) {
      try { this.d.clearAlarm?.(); } catch (x) { this.log(`couldn't clear the alarm: ${String(x).slice(0, 80)}`); }
    }
    this.lateWas = stands;
  }
  // Whether a message whose alarm went for want of an answer still has none (the alarm stands for it, across a restart).
  private lateStands(): boolean {
    try { const f = this.d.store.talk.read(); return f.entries.some((e) => e.from === "you" && e.lateAlarm === true && !joinedTo(f, e)); }
    catch { return false; }
  }

  // Whether a Discord id is the copy of a message of his from the site (core.ts siteSaid).
  // Each open card he may answer here is an entry of Cain's with its offer; once it is answered or closed, only words.
  private offers(f: TalkFile): void {
    const open = this.openOffers();
    this.offered = canonical([...open]);
    for (const e of f.entries) if (e.offer && !open.has(e.id)) delete e.offer;
    for (const [id, offer] of open) {
      const e = f.entries.find((x) => x.id === id);
      if (e?.from === "cain") e.offer = offer;
      else if (!e) f.entries.push({ id, from: "cain", at: atAfter(f, this.d.now()), about: null, text: offer.strings[0], nonce: null, key: newContentKey(), offer });
    }
  }
  private offered: string | undefined;
  private answered = new Set<string>();   // cards with a tap at the calendar App, or taken (handTap)
  private openOffers(): Map<string, Offer> {
    const open = new Map<string, Offer>(), up = new Set<string>();
    for (const o of this.d.link.siteOffers?.() ?? []) {
      const offer = offerOf(o.offer);
      if (!offer) { this.log("a card's offer for his site isn't one; left out"); continue; }
      up.add(`${offer.kind}:${offer.id}`);
      if (!this.answered.has(`${offer.kind}:${offer.id}`)) open.set(o.message, offer);
    }
    for (const k of this.answered) if (!up.has(k)) this.answered.delete(k);
    return open;
  }
  saidOnSite(id: string): boolean { return Object.hasOwn(this.thread().said, id); }

  // site.json's talk again: the thread sealed for each listed device whose box key is known. Null until the link has its
  // inbox key, made once the Worker says it reads snapshot version 7 (SiteStore.talkLive).
  async talkRefresh(): Promise<void> {
    await this.talkSerial(async () => {
      try {
        const k = await this.d.store.talk.key(this.d.store.talkLive());
        if (!k) { this.sealed = null; return; }
        const f = this.thread();
        const n = f.entries.length;
        this.offers(f);
        pruneTalk(f, this.d.now());
        const r = await sealTalk(k.priv, k.inbox, f, this.boxes());
        if (r.changed || f.entries.length !== n) this.d.store.talk.save(f);
        this.sealed = r.talk;
      } catch (e) { this.log(`couldn't seal the thread for his site: ${String(e).slice(0, 80)}`); }
    });
    this.write();
  }

  // After every poll, whether or not the Worker answered it: the broker's receipts, the answers still owed, the watch on
  // answers, the alarm for a message Cain's session hasn't taken, then the thread sealed again.
  async talkTick(): Promise<void> {
    for (const step of [() => this.receipts(), () => this.handOff(), () => this.bringOwed(), () => this.answerWatch(), async () => this.stuckAlarm(), () => this.talkRefresh()])
      try { await step(); } catch (e) { this.log(`the conversation on his site hit an error: ${String(e).slice(0, 80)}`); }
  }

  // -- the poll ----------------------------------------------------------------
  private headers(t: Tokens): Record<string, string> {
    return { "CF-Access-Client-Id": t.id, "CF-Access-Client-Secret": t.secret, "x-surface-publisher": t.token };
  }
  private ask(t: Tokens, after: number): Promise<Response> {
    return this.d.fetch(`https://${SITE_HOST}/answers?after=${after}`, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(15_000), headers: this.headers(t) });
  }
  private async ack(t: Tokens, through: number): Promise<boolean> {
    try {
      const r = await this.d.fetch(`https://${SITE_HOST}/answers/ack`, { method: "POST", redirect: "manual", signal: AbortSignal.timeout(15_000),
        headers: { ...this.headers(t), "content-type": "application/json" }, body: JSON.stringify({ through }) });
      return r.status >= 200 && r.status < 300;
    } catch { return false; }
  }
  // One poll: the entries after the cursor, each settled in order, then one ack of the cursor whenever it is ahead of
  // the last ack the Worker took (site-state.json acked), so an ack that failed once is sent again at the next good
  // poll. Returns how many were settled. No tokens counts as a failing poll: answers sent from his site wait.
  // Whatever throws out of a poll (a full disk, mostly) makes it one that failed, so that the alarm follows.
  async tick(): Promise<number> { try { return await this.poll(); } catch (e) { this.failed(String(e)); return 0; } finally { await this.taps(); } }
  private async poll(): Promise<number> {
    const t = this.d.tokens();
    if (!t) { this.missed ??= this.d.now(); this.failed("the site's tokens aren't set up in the App's options"); return 0; }
    let entries: QueueEntry[], st0: SiteState;
    // Any of its three files unreadable: nothing is asked for, the queue keeps it all, and the alarm follows.
    try { this.d.store.readable(); this.d.store.checkDevices(); st0 = this.d.store.state(); } catch (e) {
      // What waits at the Worker is still noted as come (since); none of it is taken.
      try { this.see(await entriesOf(await this.ask(t, 0))); } catch { this.missed ??= this.d.now(); }
      this.failed(String(e)); return 0;
    }
    // What was decided and isn't finished comes first. It holds up nothing else, one not the other, but the poll counts as failed.
    let owed = "";
    const owe = (f: () => void) => { try { f(); } catch (e) { owed ||= `what is decided can't be saved or said (${String(e)})`; } };
    this.warnedNow = false;
    owe(() => this.standing());
    owe(() => { this.endEnroll(); this.say(); this.leftovers(); });
    owe(() => this.d.store.markDevices());
    owe(() => unsynced.get(this.d.store.dir)?.());
    try {
      const r = await this.ask(t, st0.cursor);
      // Review round 3: a 404 before the Worker ever answered is a Worker not deployed yet (an install of this
      // App ahead of it): answers can't come yet, so it is quiet, no alarm. Once it has answered, a 404 is a fault.
      if (r.status === 404 && !this.d.store.live()) {
        if (!this.notYet) this.log("the site's Worker doesn't take answers yet (not deployed); answering from his site waits for it");
        this.notYet = true;
        this.ok();
        return 0;
      }
      if (r.status !== 200) throw new Error(`status ${r.status}`);
      this.see(entries = await entriesOf(r));
      if (!this.d.store.live()) { this.d.store.markLive(this.d.now()); this.notYet = false; this.log("the site's Worker takes answers; the snapshot goes as version 6 from now"); }
      if (!this.d.store.talkLive() && readsSeven(r.headers.get(READS_HEADER))) {
        this.d.store.markTalkLive(this.d.now());
        this.log("the site's Worker reads the conversation; talking from his site is on");
        void this.talkRefresh();
      }
      // Review of 0.35.8: only an answer whose body passed its checks moves overdue-live; a malformed one changes nothing.
      const eight = readsVersion(r.headers.get(READS_HEADER), 8);
      if (eight !== this.d.store.overdueLive()) {
        this.d.store.markOverdueLive(eight, this.d.now());
        this.log(`his site ${eight ? "reads" : "no longer reads"} the overdue promises and what is put off: they ${eight ? "go up from now" : "stay home until it does"}`);
      }
    } catch (e) { this.missed ??= this.d.now(); this.failed(String(e)); return 0; }
    let n = 0;
    const far = this.d.now() + SEQ_AHEAD_MS;
    // While the list of his devices is lost, every entry stays in the queue and the poll counts as failed. Only a set-up is
    // taken, out of turn (its nonce keeps it from being taken twice): it is what ends this.
    const lost = () => this.d.store.devicesLost();
    let held = lost();
    for (const entry of entries) {
      const cursor = this.d.store.state().cursor;
      if (entry.seq <= cursor) continue;           // settled already; the ack below covers it
      // Review round 3: a seq far past the clock would carry the cursor past every real entry for good. It is
      // skipped, never settled, and the cursor never moves to it (it leaves the queue when its 7 days run out).
      if (entry.seq > far) { this.log(`entry ${entry.seq} is numbered far past the clock; skipped`); continue; }
      if (held && (entry.body as { kind?: unknown } | null)?.kind !== "enroll") continue;
      // No more is taken than his site can be told of at once (ANSWERS_MAX), so what waits to be said there is never cut.
      const st1 = this.d.store.state(), owing = [...(st1.says ?? []), ...this.untold].filter((x) => !this.listed(x)).length;
      if (owing + Object.keys(st1.pressing ?? {}).length > ANSWERS_MAX - BATCH_MAX) { this.failed("his site can't be told how his answers went"); return n; }
      // A throw is home's own trouble: the entry stays, and the rest behind it.
      try { await this.settle(entry); } catch (e) { this.failed(String(e), e instanceof Unread && lost() ? "site-devices" : undefined); return n; }
      if ((held ||= lost())) continue;
      const st = this.d.store.state();
      st.cursor = entry.seq;
      this.d.store.saveState(st);
      n++;
    }
    // What waits apart: also while the list is lost, for a set-up ends that.
    try { await this.retryStuck(); } catch (e) { this.log(`couldn't try what waits again: ${String(e).slice(0, 80)}`); }
    if (held) { this.failed(LOST, "site-devices"); return n; }
    const st = this.d.store.state();
    if (st.cursor > (st.acked ?? 0)) {
      if (!(await this.ack(t, st.cursor))) { this.failed("the ack wasn't taken"); return n; }
      const st2 = this.d.store.state();
      st2.acked = Math.max(st2.acked ?? 0, st.cursor);
      this.d.store.saveState(st2);
    }
    owe(() => this.over());
    if (owed) this.failed(owed); else this.ok();
    return n;
  }
  private failed(why: string, lost?: Lost): void {
    const now = this.d.now();
    this.failures++;
    if (this.failingSince === null) { this.failingSince = now; this.log(`the poll failed (${why.slice(0, 80)})`); }
    if (now - this.failingSince < ALARM_AFTER_MS) return;
    if (lost) this.sayLost(lost, LOST_HELD);
    else if (!this.alarmed) {
      this.alarmed = true;
      this.log("the poll has failed for 10 minutes: alarm raised");
      try { this.d.alarm?.("for 10 minutes now"); }
      catch (e) { this.log(`couldn't raise the alarm: ${String(e).slice(0, 80)}`); }
    }
  }
  private cleared = false;                       // the alarm cleared once this run, in case one stands from before a restart
  private ok(): void {
    if (this.failingSince !== null) this.log("the poll works again");
    if (this.alarmed || !this.cleared) {
      // Review round 1: the alarm is one for the whole of talking and answering from his site: it stays while a message
      // waits past its alarm, one went unanswered past its reminder, or the thread can't be read (each clears it itself once
      // all is well).
      if (!this.stuckAlarmed && !this.damaged && !this.lateStands()) {
        try { this.d.clearAlarm?.(); } catch (e) { this.log(`couldn't clear the alarm: ${String(e).slice(0, 80)}`); }
      }
      this.cleared = true;
    }
    this.failingSince = null; this.failures = 0; this.alarmed = false; this.lastOk = this.d.now();
  }
  // For the link's /health: whether the poll works, since when it fails, and its last good poll.
  health(): { ok: boolean; failing_since: number | null; last_ok: number | null } {
    return { ok: this.failingSince === null, failing_since: this.failingSince, last_ok: this.lastOk };
  }
  // Every 5 seconds while any offer or enrollment is open, every 10 otherwise; while polls fail, from 5 seconds
  // doubling up to POLL_BACKOFF_MAX_MS. Never throws: a site.json or site-state.json it can't make sense of counts as
  // nothing open.
  interval(): number {
    if (this.failures > 0) return Math.min(POLL_OPEN_MS * 2 ** Math.min(this.failures, 16), POLL_BACKOFF_MAX_MS);
    let open = false;
    try { open = Object.keys(this.d.store.site().offers ?? {}).length > 0 || !!this.d.store.state().enroll; }
    catch { open = false; }
    if (this.d.now() - this.talkAt < TALK_FAST_MS) open = true;   // 0.29.0: a conversation going on
    return open ? POLL_OPEN_MS : POLL_IDLE_MS;
  }
  // The loop: a poll, then site.json, then the next poll armed, whatever any step threw; stop() ends it for good.
  start(): void {
    this.stopped = false;
    this.tellCalendar();
    const loop = async () => {
      this.timer = null;
      if (this.stopped) return;
      try {
        this.running = this.tick().then(() => {}, (e) => { this.failed(String(e)); this.log(`a poll hit an error: ${String(e).slice(0, 80)}`); });
        await this.running;
      } catch (e) { this.log(`a poll hit an error: ${String(e).slice(0, 80)}`); }
      await this.talkTick();
      try { this.refresh(); } catch { /* the next poll writes it */ }
      let wait = POLL_IDLE_MS;
      try { wait = this.interval(); } catch { /* the idle wait */ }
      if (!this.stopped) this.timer = setTimeout(loop, wait);
    };
    this.timer = setTimeout(loop, 1_000);
  }
  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.soonTimer) clearTimeout(this.soonTimer);
    this.soonTimer = null;
  }
  // For the tests: whether a next poll is armed.
  armed(): boolean { return this.timer !== null; }
}

// Review round 1: whether an answer has joined a message of his: one of Cain's noted for it (owed), its words read
// (answered), or an entry of Cain's answering it.
export function joinedTo(f: TalkFile, e: Kept): boolean {
  return e.answered === true || !!f.owed?.some((o) => o.his === e.id) || f.entries.some((x) => x.from === "cain" && x.answers === e.id);
}
// The line that reminds Cain: when it was sent, its first words, and the copy's id to reply to.
export function remindLine(e: Kept): string {
  const when = new Date(e.posted ?? Date.parse(e.at)).toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" });
  const all = e.text.replace(/[\s«»]+/g, " ").trim();
  const words = all.split(" ").slice(0, 8).join(" ");
  const first = words.length > 60 ? `${words.slice(0, 60)}...` : words.length < all.length ? `${words}...` : words;
  return `A message from his site, sent ${when}, has no answer on his site yet. It starts: «${first}». Only the answer is missing: `
    + `never do again what it asked for. First check what you already did and said about it (its copy in his DM is ${e.id}). Then answer `
    + `briefly with your reply tool, reply_to set to ${e.id}: what you did or said, or your answer if you never got to it. `
    + `If you can't tell whether something was done, say so instead of doing it.`;
}
