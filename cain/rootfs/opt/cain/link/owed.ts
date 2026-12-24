// A message of his in Discord that gets no answer. Once a minute the link reads his DM from the oldest one still open:
// Discord's own list is the record, so one sent while Cain's session was down is on it too. No words are kept or judged.
//   Closed by: a bot message that is a Discord reply to it; the bot's own reaction on it; keeper.sh answered --message; or
//   the next message of Cain's after it, when that names nothing and is from the session that runs now (since). So one
//   answer closes the several he wrote in a row just before it.
//   Open 10 minutes: Cain gets one line, by id. No answer 15 minutes after that: one alarm (notice.sh, unanswered).
//   Whether something else Cain said after it was its answer can't be told from here (said): Cain gets the line, his phone
//   no alarm, and a day later he gets one quiet line. His phone hears only of a message Cain has been silent since.
// Messages from his site have their own watch (site.ts answerWatch).
import { existsSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { NOTICE } from "../capfiles";

export const NUDGE_MS = 10 * 60_000, AFTER_NUDGE_MS = 15 * 60_000, BLIND_MS = 20 * 60_000;
const DROP_MS = 24 * 3600_000, RETRY_MS = 3600_000, LINE_IDS = 12;   // a line to Cain is cut at 1000 characters (main.ts)
// link: a card or notice the link posted; app: a line of the App's (alert.sh).
export interface Seen { id: string; at: number; who: "his" | "cain" | "link" | "app"; ref?: string; mine?: boolean; drill?: boolean;
  own?: boolean; maybe?: boolean }                     // own: a card Cain asked for, or his line not on record; maybe: a reaction, his or the plugin's
export interface Open { at: number; nudged?: number; again?: boolean; drill?: boolean; told?: boolean; held?: boolean; late?: boolean; said?: boolean }
export interface OwedFile { v: 1; from: string; looked: number; open: Record<string, Open>; ending?: string; blind?: number;
  aged?: number; lost?: number }                       // let go after a day: one the alarm named, one it didn't (the first's time)
// told: an alarm that he can't be reached stands: it waits for its end. The others end at the message's age here, and give
// Cain his 15 minutes anew: the probe starts him fresh quietly; an alarm that he keeps restarting stands (some for a day,
// while he answers); a turn is at work, until the long-turn alarm (probe/core.ts TURN_LONG_S).
const HOLD_MS = { healing: 30 * 60_000, loop: 45 * 60_000, working: 120 * 60_000 };
export type Hold = "" | "told" | keyof typeof HOLD_MS;
// notice.sh's groups that explain a silence. tests/discord-owed.test.ts fails on a group of its that is in no list.
export const TOLD = ["stop", "session", "screen", "deliver", "probe", "login", "turn", "stuck"];
export const LOOP = ["switch", "restarts", "self", "boots", "asked", "all", "update", "unseen", "watchdog", "selfrestart"];
type Up = "" | "due" | "blind";
const older = (a: string, b: string) => BigInt(a) < BigInt(b);
const idAt = (ms: number) => String((BigInt(ms) - 1420070400000n) << 22n);

const least = (a: number | undefined, b: number | undefined) => (a === undefined ? b : b === undefined ? a : Math.min(a, b));

// What Cain said after a message of his that doesn't name it.
function since(id: string, list: Seen[], from: number): "closed" | "said" | "" {
  let said = false, run = true, card = false;
  for (const c of list) {
    if (!older(id, c.id)) continue;
    if (c.who === "his") { if (card) run = false; continue; }                  // a card of Cain's parts two messages of his
    // The link's own cards and notices, and the App's lines (never a reply), say nothing and part nothing.
    if (c.who !== "cain" && !c.own && !(c.who === "app" && c.ref)) continue;
    said = true;
    if (c.who !== "cain" && !c.ref) { card = true; continue; }
    if (run && c.who === "cain" && !c.ref && c.at >= from) return "closed";
    run = false;
  }
  return said ? "said" : "";
}
// The list after one good look: new messages of his added, answered and deleted ones off.
export function settle(f: OwedFile, seen: Seen[], o: { now: number; since: number; closed?: (id: string) => boolean }): OwedFile {
  const list = [...seen].sort((a, b) => (older(a.id, b.id) ? -1 : 1)), open: Record<string, Open> = {};
  let { aged, lost } = f;
  for (const m of list) {
    const r = f.open[m.id] ?? (m.who === "his" && older(f.from, m.id) ? { at: m.at, ...(m.drill ? { drill: true } : {}) } : undefined);
    if (!r || m.mine || o.closed?.(m.id) || list.some((c) => c.who !== "his" && c.id !== m.id && c.ref === m.id)) continue;
    const say = r.drill ? "" : since(m.id, list, o.since);                     // the alarm test ends with a reply to it alone
    if (say === "closed") continue;
    if (r.nudged !== undefined && o.now - r.nudged >= DROP_MS) { if (r.told) aged = least(aged, r.at); else lost = least(lost, r.at); continue; }
    const { said: _, ...rest } = r;
    open[m.id] = say || m.maybe ? { ...rest, said: true } : rest;
  }
  const newest = list.at(-1)?.id ?? f.from;
  return { v: 1, from: older(f.from, newest) ? newest : f.from, looked: o.now, open, ...(aged !== undefined ? { aged } : {}), ...(lost !== undefined ? { lost } : {}), ...(f.ending ? { ending: f.ending } : {}) };
}
// What is due now. Ages count to the last good look, so nothing is told on an old one (stale: the last look failed).
export function judge(f: OwedFile, o: { now: number; start: number; hold: Hold; up: Up; stale?: boolean }): { f: OwedFile; nudge: string[]; due: Open[]; raise?: "due" | "blind"; clear?: boolean } {
  const open = Object.fromEntries(Object.entries(f.open).map(([id, r]) => [id, { ...r }])), rows = Object.values(open);
  const out = { f: { ...f, open }, nudge: [] as string[], due: [] as Open[] };
  // Once that alarm is over the 15 minutes start anew, with one more handover: never a third, however often it comes back.
  if (o.hold === "told") {
    for (const r of rows) if (r.nudged !== undefined) { delete r.late; if (r.again) { r.nudged = o.now; r.held = true; } else { delete r.nudged; r.again = true; } }
    return out;
  }
  out.nudge = Object.keys(open).filter((id) => !o.stale && open[id].nudged === undefined && f.looked - open[id].at >= NUDGE_MS).slice(0, LINE_IDS);
  for (const r of rows) if (o.hold && r.nudged !== undefined && o.now - r.at < HOLD_MS[o.hold]) { r.nudged = o.now; r.held = true; delete r.late; } else delete r.held;
  out.due = rows.filter((r) => !o.stale && !r.said && r.nudged !== undefined && f.looked - r.nudged >= AFTER_NUDGE_MS);
  for (const id of out.nudge) open[id].nudged = o.now;
  if (out.due.length) {
    const told = rows.filter((r) => r.told);
    if (o.up === "due" && (!told.length || told.some((r) => !r.said))) return out;
    // Cain has spoken since the ones the standing alarm is about: this one is news, and they end with a quiet line.
    for (const r of told) if (r.said) delete r.told;
    return { ...out, raise: "due" };
  }
  if (o.now - Math.max(f.looked, Math.min(o.start, f.blind ?? o.start)) >= BLIND_MS) return o.up ? out : { ...out, raise: "blind" };
  return o.up && !rows.some((r) => f.looked - r.at >= NUDGE_MS && (!r.said || r.told)) ? { ...out, clear: true } : out;
}

// reactions: whether a thumbs up would close it (thumbCounts), so it is never asked for in vain.
export function nudgeLine(ids: string[], open: Record<string, Open>, reactions: boolean): string {
  const real = ids.filter((id) => !open[id]?.drill), test = ids.filter((id) => open[id]?.drill);
  return [real.length ? `No answer of yours is on ${real.length > 1 ? "these messages" : "this message"} of his in Discord: ${real.join(", ")}. Read ${real.length > 1 ? "each" : "it"} there, `
    + "and check what you already did and said about it: never do again what it asked for. "
    + (reactions ? "If you answered it, or it needs no words, put your thumbs up on it. Otherwise reply with reply_to set to its id."
      : "Then reply with reply_to set to its id, in a few words if you answered it or it needs none: a thumbs up doesn't count.") : "",
  test.length ? `Message ${test.join(", ")} is the App's own alarm test: no reply and no reaction to it until the laptop asks.` : ""].filter(Boolean).join(" ");
}
const when = (at: number, now: number, tz?: string) =>
  new Date(at).toLocaleString("en-US", { hour: "numeric", minute: "2-digit", timeZone: tz, ...(now - at > 12 * 3600_000 ? { weekday: "long" } : {}) }).replace(/\u202f/g, " ");
export const lostLine = (at: number, now: number, tz?: string) => `Cain's App saw no clear answer to your message from ${when(at, now, tz)}, and has stopped waiting for one.`;
export function dueCause(due: Open[], now: number, tz?: string): string {
  const real = due.filter((r) => !r.drill).map((r) => r.at);
  if (!real.length) return "this is a test of the alarm for a message without an answer, and there is nothing for you to do";
  const at = Math.min(...real);
  return `Cain hasn't answered ${real.length > 1 ? `${real.length} of your messages, the first` : "your message"} from ${when(at, now, tz)}, and handing it to him again didn't help`;
}
const BLIND = "Cain's App can't read your Discord chat, so it can't tell whether Cain has answered you";

const read = (p: string) => { try { return readFileSync(p, "utf8"); } catch { return ""; } };
// The cause of a group's alarm that stands (notice.sh), "" for none.
export const standing = (dir: string, group: string): string => {
  const t = read(join(dir, group));
  return t && !/^clear 1$/m.test(t) ? /^cause (.+)$/m.exec(t)?.[1] ?? "none given" : "";
};
const json = (p: string): any => { try { return JSON.parse(read(p)); } catch { return null; } };
export function holdNow(p: { notices: string; stuck: string; hourly: string }, now: number): Hold {
  const up = (groups: string[]) => groups.some((g) => standing(p.notices, g)), s = json(p.stuck), h = json(p.hourly);
  if (up(TOLD)) return "told";
  if (s?.raised !== undefined && s.told === false) return "healing";
  // The probe's last pass (every 5 minutes) saw a turn at work. Whether one is frozen is the probe's to judge (stopJudge).
  let at = 0;
  try { at = statSync(p.hourly).mtimeMs; } catch { /* no pass yet */ }
  if (h?.busy && Math.abs(now - at) < 11 * 60_000) return "working";
  return up(LOOP) ? "loop" : "";
}
// When the session that runs now connected (discord/broker-main.ts); none runs: nothing counts as having reached it.
export const sinceNow = (state: string): number => { const m = /^connected (\d+)$/.exec(read(state).trim()); return m ? Number(m[1]) * 1000 : Infinity; };
// The reaction the plugin puts on every message by itself (ackReaction), "" for none: any other of the bot's is Cain's.
// null: that can't be read, or isn't a plain emoji.
export function pluginReaction(access: string): string | null {
  const a = json(access), k = a && typeof a === "object" && !Array.isArray(a) ? a.ackReaction ?? "" : null;
  return typeof k === "string" && !/[ -~]/.test(k) ? k.replace(/\ufe0f/g, "") : null;
}
export const thumbCounts = (plugin: string | null) => plugin !== null && plugin !== "👍";

export const noticeExit = async (...args: string[]): Promise<number> =>
  Bun.spawn(["timeout", "-k", "2", "40", NOTICE, ...args], { stdout: "inherit", stderr: "inherit" }).exited;
export interface OwedDeps {
  look: (after: string, plugin: string | null) => Promise<{ seen: Seen[]; cut?: boolean }>;   // his DM after an id (core.ts dmAfter)
  reactions: () => string | null;                      // pluginReaction
  closed: (id: string) => boolean;                     // keeper.sh answered named it
  notice: (...args: string[]) => Promise<number>;      // notice.sh, its exit
  relay: (text: string) => void; save: (body: string) => void; now: () => number; mono?: () => number; log: (line: string) => void; tz?: string;
  paths: { file: string; drill: string; notices: string; stuck: string; hourly: string; session: string };
}
export class Owed {
  private f: OwedFile; private start: number; private failing = false; private tried = ""; private again = 0;
  private clock: number; private kept = ""; private looking?: Promise<void>; private sayAfter = 0;
  constructor(private d: OwedDeps) {
    this.start = d.now(); this.clock = this.start - this.mono();
    const fresh: OwedFile = { v: 1, from: idAt(this.start), looked: this.start, open: {} };
    let f: any = fresh;
    if (existsSync(d.paths.file)) {
      try { f = JSON.parse(read(d.paths.file)); } catch { f = null; }
      if (!/^\d{15,22}$/.test(f?.from) || !Number.isFinite(f.looked) || Object.entries(f.open ?? { x: 0 }).some(([id, r]: any) => !/^\d{15,22}$/.test(id) || !Number.isFinite(r?.at))) {
        f = fresh; d.log("the list of his messages without an answer was damaged: it starts over from now");
      }
    }
    this.f = f;
    if (f.looked > this.start) this.anew();            // the clock went back
    // After a start a wait goes on. One that ran out meanwhile gets Cain's 15 minutes anew, once: many starts never put it off for good.
    else for (const r of Object.values(this.f.open)) if (r.nudged !== undefined) {
      if (!r.late && (r.held || this.start - r.nudged >= AFTER_NUDGE_MS)) { r.late = true; r.nudged = this.start; }
      delete r.held;                                   // its time in the file is old; the next judge sets it again
    }
    this.keep();
  }
  private mono() { return (this.d.mono ?? (() => performance.now()))(); }
  // After a clock that jumped (after a boot, say) no wait counts from before: Cain's 15 minutes and the 20 run anew.
  private anew(): void {
    const now = this.start = this.d.now();
    this.f = { ...this.f, looked: Math.min(this.f.looked, now), ...(this.f.blind ? { blind: now } : {}), open: Object.fromEntries(Object.entries(this.f.open).map(([id, r]) => [id, r.nudged === undefined ? r : { ...r, nudged: now, late: undefined, held: undefined }])) };
  }
  private jumped(): boolean {
    const clock = this.d.now() - this.mono(), jump = Math.abs(clock - this.clock) > 60_000;
    this.clock = clock;
    if (jump) { this.anew(); this.d.log("the clock jumped: the waits for an answer to his messages start anew"); }
    return jump;
  }
  // Written when more than the time of the look changed, or of a wait that is held.
  private keep(): void { try { const k = JSON.stringify(this.f, function (this: any, key, v) { return key === "looked" || (key === "nudged" && this.held) ? 0 : v; }); if (k !== this.kept) this.d.save(JSON.stringify(this.f)); this.kept = k; } catch (e) { this.d.log(`couldn't keep the list of his messages without an answer: ${String(e).slice(0, 80)}`); } }

  // One at a time: the judge waits for the one under way.
  look(): Promise<void> { return (this.looking ??= this.lookNow().finally(() => { this.looking = undefined; })); }
  private async lookNow(): Promise<void> {
    const { d } = this, ids = Object.keys(this.f.open).sort((a, b) => (older(a, b) ? -1 : 1));
    let seen: Seen[], cut: boolean | undefined;
    try { ({ seen, cut } = await d.look(ids.length ? String(BigInt(ids[0]) - 1n) : this.f.from, d.reactions())); }
    catch (e) {
      if (!this.failing) d.log(`can't read his DM for messages without an answer: ${String(e).slice(0, 80)}; tried again each minute`);
      this.failing = true; this.f.blind ??= d.now(); this.keep(); return;
    }
    if (this.failing) d.log("his DM reads again");
    this.failing = false;
    if (this.jumped()) return;
    this.drill(seen);
    const was = this.f;
    this.f = settle(was, seen, { now: d.now(), since: sinceNow(d.paths.session), closed: d.closed });
    for (const m of seen) if (m.who === "his" && !was.open[m.id] && older(was.from, m.id)) d.log(`his message ${m.id} ${this.f.open[m.id] ? "waits for an answer" : "is answered"}`);
    if (cut) {
      d.log("over 1000 messages in his DM since the last look: only the newest 100 were looked at, not the older ones");
      // Let go, not answered.
      for (const id of ids) if (!seen.some((m) => m.id === id)) { const k = was.open[id].told ? "aged" : "lost"; this.f[k] = least(this.f[k], was.open[id].at); }
    }
    for (const id of ids) if (!this.f.open[id]) d.log(`his message ${id} is off the list: answered, deleted or let go`);
    this.keep();
  }
  // The alarm test (DOCS.md): root puts the file there, then the App posts one line, which is taken as his, once.
  private drill(seen: Seen[]): void {
    const { drill } = this.d.paths;
    let armed: number;
    try { armed = statSync(drill).mtimeMs; } catch { return; }
    const m = seen.find((x) => x.who === "app" && x.at >= armed);
    if (!m && this.d.now() - armed < RETRY_MS) return;
    try { unlinkSync(drill); } catch { return; }       // still there: no line is taken, so never a second one
    if (m) { m.who = "his"; m.drill = true; }
  }

  async judge(fresh = false): Promise<void> {
    if (this.jumped()) return;
    const { d } = this, now = d.now(), cause = standing(d.paths.notices, "unanswered");
    const j = judge(this.f, { now, start: this.start, hold: holdNow(d.paths, now), up: !cause ? "" : cause === BLIND ? "blind" : "due", stale: this.failing });
    // Nothing is said of a message on a look a minute old: he may have been answered since.
    if (!fresh && (j.nudge.length || j.raise === "due")) { await this.look(); return this.judge(true); }
    if (j.nudge.length) {
      d.relay(nudgeLine(j.nudge, j.f.open, thumbCounts(d.reactions())));           // a throw leaves them for the next minute (every logs it)
      d.log(`handed to Cain again, no answer after 10 minutes: ${j.nudge.join(", ")}`);
    }
    if (JSON.stringify(j.f) !== JSON.stringify(this.f)) { this.f = j.f; this.keep(); }
    // One the alarm named, with no alarm about a message up to end any more, is told on its own.
    if (this.f.aged !== undefined && (cause === BLIND || (!cause && (!this.f.ending || j.raise)))) { this.f.lost = least(this.f.lost, this.f.aged); delete this.f.aged; }
    // Over only on 0, or 1 with the alarm down (1 is also "not saved"). Else asked again next minute, in the same words, even if
    // its file says over by then: notice.sh keeps what it said, so it is never said twice.
    if (j.clear || (this.f.ending && !cause && !j.raise)) {
      const aged = this.f.aged, end = (!cause && this.f.ending) || (aged !== undefined ? "unansweredold" : "unanswered");
      if (end === "unansweredold") delete this.f.aged;                // before the wait: a look meanwhile may let another go
      const rc = await d.notice("clear", end);
      if (rc <= 1 && !standing(d.paths.notices, "unanswered")) delete this.f.ending;
      else { this.f.ending = end; if (end === "unansweredold") this.f.aged = least(this.f.aged, aged); }
      this.keep();
    }
    // One let go that no alarm named: one quiet line, never his phone's alarm, since Cain may have answered it.
    if (this.f.lost !== undefined && now >= this.sayAfter) {
      const at = this.f.lost;
      delete this.f.lost;
      if (await d.notice("say", lostLine(at, now, d.tz), "quiet")) { this.f.lost = least(this.f.lost, at); this.sayAfter = now + RETRY_MS; }
      this.keep();
    }
    // Which messages the alarm is about, once each, also one that joins while it stands: notice.sh's own line doesn't say.
    const name = (what: string) => {
      for (const [id, r] of Object.entries(this.f.open)) if (j.due.includes(j.f.open[id]) && !r.told) {
        r.told = true;
        d.log(`alarm ${what} at ${new Date(now).toISOString()}: no answer to ${r.drill ? "the alarm test's line" : "his message"} ${id} of ${new Date(r.at).toISOString()}`);
      }
      this.keep();
    };
    if (!j.raise) { if (!this.failing) this.tried = ""; name("still up"); return; }
    if (this.tried === j.raise && now < this.again) return;
    const rc = await d.notice("tell", "unanswered", j.raise === "due" ? dueCause(j.due, now, d.tz) : BLIND);
    // 75, its lock busy: nothing went, again in a minute. Any other failure may have gone out.
    this.tried = j.raise; this.again = now + (rc === 75 ? 0 : RETRY_MS);
    if (rc <= 1) name("raised");
  }
}
