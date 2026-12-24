// A message of his in Discord that gets no answer. Once a minute the link reads his DM from the oldest one still open:
// Discord's own list is the record, so one sent while Cain's session was down is on it too. No words are kept or judged.
//   Closed by: a bot message that is a Discord reply to it; the bot's own reaction on it; keeper.sh answered --message; or
//   a later reply of Cain's that names nothing, but only when it came in to the session that runs now (since).
//   Open 10 minutes: Cain gets one line, by id. No answer 15 minutes after that: one alarm (notice.sh, unanswered).
// Messages from his site have their own watch (site.ts answerWatch).
import { existsSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { NOTICE } from "../capfiles";

export const NUDGE_MS = 10 * 60_000, AFTER_NUDGE_MS = 15 * 60_000, BLIND_MS = 20 * 60_000, HOLD_CAP_MS = 45 * 60_000;
const DROP_MS = 24 * 3600_000, RETRY_MS = 3600_000, LINE_IDS = 12;   // a line to Cain is cut at 1000 characters (main.ts)
// link: a card or notice the link posted; app: a line of the App's (alert.sh).
export interface Seen { id: string; at: number; who: "his" | "cain" | "link" | "app"; ref?: string; mine?: boolean; drill?: boolean }
export interface Open { at: number; nudged?: number; drill?: boolean }
export interface OwedFile { v: 1; from: string; looked: number; open: Record<string, Open>; aged?: boolean }
export type Hold = "" | "told" | "healing";    // an alarm that explains the silence stands; the probe starts him fresh quietly
type Up = "" | "due" | "blind";
const older = (a: string, b: string) => BigInt(a) < BigInt(b);
const idAt = (ms: number) => String((BigInt(ms) - 1420070400000n) << 22n);

// The list after one good look: new messages of his added, answered and deleted ones off.
export function settle(f: OwedFile, seen: Seen[], o: { now: number; since: number; closed?: (id: string) => boolean }): OwedFile {
  const list = [...seen].sort((a, b) => (older(a.id, b.id) ? -1 : 1)), open: Record<string, Open> = {};
  let aged = f.aged;
  for (const m of list) {
    const r = f.open[m.id] ?? (m.who === "his" && older(f.from, m.id) ? { at: m.at, ...(m.drill ? { drill: true } : {}) } : undefined);
    if (!r || m.mine || o.closed?.(m.id) || list.some((x) => x.who !== "his" && x.id !== m.id
      && (x.ref === m.id || (x.who === "cain" && !x.ref && older(m.id, x.id) && m.at >= o.since)))) continue;
    if (r.nudged !== undefined && o.now - r.nudged >= DROP_MS) aged = true;
    else open[m.id] = r;
  }
  const newest = list.at(-1)?.id ?? f.from;
  return { v: 1, from: older(f.from, newest) ? newest : f.from, looked: o.now, open, ...(aged ? { aged } : {}) };
}
// What is due now. Ages count to the last good look, so nothing is told on an old one.
export function judge(f: OwedFile, o: { now: number; start: number; hold: Hold; up: Up }): { f: OwedFile; nudge: string[]; due: Open[]; raise?: "due" | "blind"; clear?: boolean } {
  const open = Object.fromEntries(Object.entries(f.open).map(([id, r]) => [id, { ...r }])), rows = Object.values(open);
  const out = { f: { ...f, open }, nudge: [] as string[], due: [] as Open[] };
  // Handed to him anew, with its 15 minutes, once that alarm is over.
  if (o.hold === "told") { for (const r of rows) delete r.nudged; return out; }
  out.nudge = Object.keys(open).filter((id) => open[id].nudged === undefined && f.looked - open[id].at >= NUDGE_MS).slice(0, LINE_IDS);
  out.due = rows.filter((r) => r.nudged !== undefined && f.looked - r.nudged >= AFTER_NUDGE_MS && (!o.hold || f.looked - r.at >= HOLD_CAP_MS));
  for (const id of out.nudge) open[id].nudged = o.now;
  if (out.due.length) return o.up === "due" ? out : { ...out, raise: "due" };
  if (o.now - Math.max(f.looked, o.start) >= BLIND_MS) return o.up ? out : { ...out, raise: "blind" };
  return o.up && !rows.some((r) => f.looked - r.at >= NUDGE_MS) ? { ...out, clear: true } : out;
}

export function nudgeLine(ids: string[], open: Record<string, Open>): string {
  const real = ids.filter((id) => !open[id]?.drill), test = ids.filter((id) => open[id]?.drill);
  return [real.length ? `No answer of yours is on ${real.length > 1 ? "these messages" : "this message"} of his in Discord: ${real.join(", ")}. Read ${real.length > 1 ? "each" : "it"} there, `
    + "and check what you already did and said about it: never do again what it asked for. If you answered it, or it needs no words, put your "
    + "thumbs up on it. Otherwise reply with reply_to set to its id." : "",
  test.length ? `Message ${test.join(", ")} is the App's own alarm test: no reply and no reaction to it until the laptop asks.` : ""].filter(Boolean).join(" ");
}
export function dueCause(due: Open[], now: number, tz?: string): string {
  const real = due.filter((r) => !r.drill).map((r) => r.at);
  if (!real.length) return "this is a test of the alarm for a message without an answer, and there is nothing for you to do";
  const at = Math.min(...real);
  const when = new Date(at).toLocaleString("en-US", { hour: "numeric", minute: "2-digit", timeZone: tz, ...(now - at > 12 * 3600_000 ? { weekday: "long" } : {}) }).replace(/\u202f/g, " ");
  return `Cain hasn't answered ${real.length > 1 ? `${real.length} of your messages, the first` : "your message"} from ${when}, and handing it to him again didn't help`;
}
const BLIND = "Cain's App can't read your Discord chat, so it can't tell whether Cain has answered you";

const read = (p: string) => { try { return readFileSync(p, "utf8"); } catch { return ""; } };
// The cause of a group's alarm that stands (notice.sh), "" for none.
export const standing = (dir: string, group: string): string => {
  const t = read(join(dir, group));
  return t && !/^clear 1$/m.test(t) ? /^cause (.+)$/m.exec(t)?.[1] ?? "none given" : "";
};
export function holdNow(notices: string, stuck: string): Hold {
  if (["stop", "session", "probe", "login", "stuck", "deliver"].some((g) => standing(notices, g))) return "told";
  try { const s = JSON.parse(read(stuck)); return s?.raised !== undefined && s.told === false ? "healing" : ""; } catch { return ""; }
}
// When the session that runs now connected (discord/broker-main.ts); none runs: nothing counts as having reached it.
export const sinceNow = (state: string): number => { const m = /^connected (\d+)$/.exec(read(state).trim()); return m ? Number(m[1]) * 1000 : Infinity; };
// Whether a reaction by the bot is Cain's: not when the plugin puts one on every message (ackReaction), or that can't be read.
export function reactionsCount(access: string): boolean {
  try { const a = JSON.parse(read(access)); return !!a && typeof a === "object" && !Array.isArray(a) && !a.ackReaction; } catch { return false; }
}

export const noticeExit = async (...args: string[]): Promise<number> =>
  Bun.spawn(["timeout", "-k", "2", "40", NOTICE, ...args], { stdout: "inherit", stderr: "inherit" }).exited;
export interface OwedDeps {
  look: (after: string) => Promise<Seen[]>;            // his DM after an id (core.ts dmAfter)
  closed: (id: string) => boolean;                     // keeper.sh answered named it
  notice: (...args: string[]) => Promise<number>;      // notice.sh, its exit
  relay: (text: string) => void; save: (body: string) => void; now: () => number; log: (line: string) => void; tz?: string;
  paths: { file: string; drill: string; notices: string; stuck: string; session: string };
}
export class Owed {
  private f: OwedFile; private start: number; private failing = false; private tried = ""; private again = 0;
  constructor(private d: OwedDeps) {
    this.start = d.now();
    const fresh: OwedFile = { v: 1, from: idAt(this.start), looked: this.start, open: {} };
    let f: any = fresh;
    if (existsSync(d.paths.file)) {
      try { f = JSON.parse(read(d.paths.file)); } catch { f = null; }
      if (!/^\d{15,22}$/.test(f?.from) || !Number.isFinite(f.looked) || Object.entries(f.open ?? { x: 0 }).some(([id, r]: any) => !/^\d{15,22}$/.test(id) || !Number.isFinite(r?.at))) {
        f = fresh; d.log("the list of his messages without an answer was damaged: it starts over from now");
      }
    }
    this.f = f; this.keep();
  }
  private keep(): void { try { this.d.save(JSON.stringify(this.f)); } catch (e) { this.d.log(`couldn't keep the list of his messages without an answer: ${String(e).slice(0, 80)}`); } }

  async look(): Promise<void> {
    const { d } = this, ids = Object.keys(this.f.open).sort((a, b) => (older(a, b) ? -1 : 1));
    let seen: Seen[];
    try { seen = await d.look(ids.length ? String(BigInt(ids[0]) - 1n) : this.f.from); }
    catch (e) {
      if (!this.failing) d.log(`can't read his DM for messages without an answer: ${String(e).slice(0, 80)}; tried again each minute`);
      this.failing = true; return;
    }
    if (this.failing) d.log("his DM reads again");
    this.failing = false;
    this.drill(seen);
    const was = this.f;
    this.f = settle(was, seen, { now: d.now(), since: sinceNow(d.paths.session), closed: d.closed });
    for (const m of seen) if (m.who === "his" && !was.open[m.id] && older(was.from, m.id)) d.log(`his message ${m.id} ${this.f.open[m.id] ? "waits for an answer" : "is answered"}`);
    for (const id of ids) if (!this.f.open[id]) d.log(`his message ${id} is off the list: answered, deleted or a day old`);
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

  async judge(): Promise<void> {
    const { d } = this, now = d.now(), cause = standing(d.paths.notices, "unanswered");
    const j = judge(this.f, { now, start: this.start, hold: holdNow(d.paths.notices, d.paths.stuck), up: !cause ? "" : cause === BLIND ? "blind" : "due" });
    if (j.nudge.length) {
      d.relay(nudgeLine(j.nudge, j.f.open));           // a throw leaves them for the next minute (every logs it)
      d.log(`handed to Cain again, no answer after 10 minutes: ${j.nudge.join(", ")}`);
    }
    if (JSON.stringify(j.f) !== JSON.stringify(this.f)) { this.f = j.f; this.keep(); }
    if (j.clear) {
      if (await d.notice("clear", this.f.aged ? "unansweredold" : "unanswered") !== 75) { delete this.f.aged; this.keep(); }
    }
    if (!j.raise) { this.tried = ""; return; }
    if (this.tried === j.raise && now < this.again) return;
    if (j.raise === "due") delete this.f.aged;
    const rc = await d.notice("tell", "unanswered", j.raise === "due" ? dueCause(j.due, now, d.tz) : BLIND);
    // Its lock busy (75), nothing went: tried again in a minute. Any other failure may have gone out.
    this.tried = j.raise; this.again = now + (rc === 75 ? 0 : RETRY_MS);
  }
}
