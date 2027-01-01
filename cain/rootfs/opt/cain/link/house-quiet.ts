// His home's readings have stopped coming: one alarm of its own (kind site-quiet, group sitequiet).
//
// What always holds:
// - It goes by when a post was last taken (house-in.ts) alone. It shares nothing with the page's own alarm (house.ts), so
//   neither hides or ends the other.
// - Only a post that was taken ends it. A look, a restart or a refused post never does.
// - That time is kept on disk, so a restart forgets no silence. The alarm itself is kept by notice.sh, which says one that is
//   raised again after a restart no second time. The first post taken after a start ends one from before it.
// - It takes QUIET_ALARM_MS without a post, and LISTEN_MS of them with the App up: while it was down it could take none.
//   A restart of Home Assistant or its nightly backup, about 25 minutes, is under both.
// - The time it was up is kept with that time in steps of STEP_MS and goes on over restarts, so restarts close together
//   hide no silence. A run says nothing in its first STEP_MS: Home Assistant may be starting with it. So that runs shorter
//   than that hide none either, one that took no post keeps its first minutes singly, and STEP_MS over the hour is enough.
// - No post ever taken: nothing is ever said or kept. With a note that isn't whole, an hour with the App up is what counts. One that can't be
//   read just now is read again at each look, and only a post taken writes over it.
// - Nothing here holds or says a reading, a name or a key.
import { isMoment, momentOf } from "../surface/shared/calendar";
import { NONE } from "./house";
import { REFUSED_GAP_MS, type Stray } from "./house-in";

export const QUIET_ALARM_MS = 60 * 60_000;
export const LISTEN_MS = 30 * 60_000;
export const STEP_MS = 5 * 60_000;
const MOST_MS = QUIET_ALARM_MS + STEP_MS;
const WRONG: Record<Stray["what"], string> = { refused: "what your home sends is refused", path: "they go to a wrong path", address: "they come from a wrong address" };
const SHUT = "Cain's App can't take any";
export const quietLine = (cause: string) => `The App has taken no readings of his home ${cause}. It tells him that itself, and again when they are back. If he asks, that is why his site shows none as now.`;

export interface QuietDeps {
  now: () => number;
  steady: () => number;                            // a clock nobody can set
  read: () => Uint8Array | string;                 // the note as kept: when a post was last taken, and the minutes the App was up since (house.ts, readHouse)
  keep: (text: string) => void;
  tz: string;
  log: (line: string) => void;
  raised: () => number | null;                     // when what stands of this alarm was last written, null when nothing does
  alarm: (cause: string) => void;
  clearAlarm: () => void;
}
export class HouseQuiet {
  private at: number | null = null;                // when one was last taken; null when that isn't known
  private setUp = false;                           // one was, ever
  private unread = false;                          // there is a note, and it couldn't be read yet
  private fed = false;                             // and in this run
  private on: number;                              // since when this run has waited for the next, by the steady clock
  private before = 0;                              // how long earlier runs had waited for it
  private kept: number | null = null;              // how much of both the note has; null: the note is still to be written
  private told = false;                            // raised in this run
  private sure = false;                            // and with an established cause: one raised with a guess is told once more when there is one (notice.sh sends no push then)
  private ends = false;                            // one was taken, and the alarm's end isn't said yet
  private said = new Set<string>();
  constructor(private d: QuietDeps) {
    this.on = d.steady();
    this.load();
  }
  private load(): void {
    let b: Uint8Array | string = "";
    try { b = this.d.read(); } catch { /* unread */ }
    const text = typeof b === "string" ? "" : Buffer.from(b).toString("utf8").trim();
    this.setUp = b !== NONE; this.unread = this.setUp && typeof b === "string";
    const [, at, up] = text.match(/^(\S+)(?: (\d{1,2}))?$/) ?? [];
    if (at && isMoment(at)) this.at = Date.parse(at);
    this.before = this.kept = Math.min(Number(up ?? 0) * 60_000, MOST_MS);
    // Written as one was taken, and after the alarm: the run before ended before it said so. An older one is only behind, as when writes fail.
    try { const raised = this.d.raised(); if (this.at !== null && up === "0" && !this.told && raised !== null && this.at > raised) this.ends = true; } catch { /* the next one taken ends it */ }
  }
  // A post was taken. Never throws, and says nothing yet: Home Assistant waits for its answer.
  heard(): void {
    if (!this.fed || this.told) this.ends = true;
    this.at = this.d.now(); this.on = this.d.steady(); this.fed = this.setUp = true; this.unread = false;
    this.before = 0; this.kept = null; this.keep();
  }
  private waited(): number { return this.before + this.d.steady() - this.on; }
  // The App is stopping: what isn't written yet is, a post whose note failed above all. Never throws.
  stop(): void { this.keep(60_000); }
  // Written at each post taken and then once a step, up to the hour; one that fails is tried again at each look.
  private keep(step = STEP_MS): void {
    if (this.unread) this.load();
    const short = !this.fed && this.d.steady() - this.on < STEP_MS, up = Math.floor(Math.min(this.waited(), short ? MOST_MS : QUIET_ALARM_MS) / 60_000) * 60_000;
    if (!this.setUp || this.unread || (this.kept !== null && (this.told || up - this.kept < (short ? 60_000 : step)))) return;
    try { this.d.keep(`${this.at === null ? "unknown" : momentOf(this.at)} ${up / 60_000}\n`); this.kept = up; }
    catch { this.kept = null; this.once("when his home's readings last came can't be kept for a restart. It is tried again each minute"); }
  }
  // Every minute. `ready`: the way in is open and has its secret. `strays`: HouseIn.strays. Never throws.
  look(ready: boolean, strays: readonly Stray[]): void {
    this.keep();
    try {
      if (this.ends) { this.d.clearAlarm(); this.ends = this.told = this.sure = false; }
      const now = this.d.now(), t = this.d.steady(), up = this.waited();
      if (this.sure || !this.setUp || (t - this.on < STEP_MS && up < MOST_MS) || up < LISTEN_MS) return;
      if (up < QUIET_ALARM_MS && (this.fed || this.at === null || now - this.at < QUIET_ALARM_MS)) return;
      // Established is only what Home Assistant itself sends steadily and isn't taken, with the way in open. It can end while the silence goes on,
      // and is said once, so it says as of when. All else is a guess, a way in that is shut too: what was seen, two at most (notice.sh
      // cuts at 160), and what sends nothing.
      // notice.sh tells the two apart by their first words, and lets an established cause take a guess's place once.
      const words = (l: readonly Stray[]) => l.map((s) => WRONG[s.what]);
      const sure = words(strays.filter((s) => ready && s.what !== "address" && s.steady !== null && t - s.steady <= REFUSED_GAP_MS));
      if (this.told && !sure.length) return;
      const seen = [...(ready ? [] : [SHUT]), ...words(strays)].slice(0, 2), first = seen.filter((w) => w === SHUT || w === WRONG.refused);
      this.d.alarm(`${this.since(now)}. ${sure.length ? `The cause as of ${this.say(now)}: ${sure.join("; ")}` : `Possible causes: ${[...first, "Home Assistant is off", "its automation is off", ...seen.filter((w) => !first.includes(w))].join("; ")}`}`);
      this.told = true; this.sure = sure.length > 0;
      if (up > QUIET_ALARM_MS) { this.before -= up - QUIET_ALARM_MS; this.kept = null; this.keep(); }   // the next run has its own first minutes again
    } catch { this.once("couldn't say that his home's readings stopped, or are back. It is tried again each minute"); }
  }
  private once(line: string): void { if (!this.said.has(line)) { this.said.add(line); this.d.log(line); } }
  // A time still to come is from before the clock was set back, so it says nothing.
  private since(now: number): string {
    if (this.at === null || this.at > now) return "for over an hour";
    return `since ${this.say(this.at)}`;
  }
  private say(at: number): string {
    const say = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { ...o, timeZone: this.d.tz }).format(at);
    return `${say({ month: "short", day: "numeric" })}, ${say({ hour: "numeric", minute: "2-digit" }).replace(/\s/g, " ")}`;
  }
}
