// His home's readings have stopped coming: one alarm of its own (kind site-quiet, group sitequiet).
//
// What always holds:
// - It goes by when a post was last taken (house-in.ts) alone. It shares nothing with the page's own alarm (house.ts), so
//   neither hides or ends the other.
// - Only a post that was taken ends it. A look, a restart or a refused post never does.
// - That time is kept on disk, so a restart forgets no silence. The alarm itself is kept by notice.sh, which says one that is
//   raised again after a restart no second time. The first post taken after a start ends one from before it.
// - It takes QUIET_ALARM_MS without a post, and LISTEN_MS of them heard by this run: while the App was down it could take none.
//   A restart of Home Assistant or its nightly backup, about 25 minutes, is under both.
// - No post ever taken: nothing is ever said. A note of the time that is there but can't be read counts from this start.
// - Nothing here holds or says a reading, a name or a key.
import { isMoment, momentOf } from "../surface/shared/calendar";
import { NONE } from "./house";
import { REFUSED_GAP_MS } from "./house-in";

export const QUIET_ALARM_MS = 60 * 60_000;
export const LISTEN_MS = 30 * 60_000;
export const quietLine = (cause: string) => `The App has taken no readings of his home ${cause}. It tells him that itself, and again when they are back. If he asks, that is why his site shows none as now.`;

export interface QuietDeps {
  now: () => number;
  steady: () => number;                            // a clock nobody can set
  read: () => Uint8Array | string;                 // when a post was last taken, as kept (house.ts, readHouse)
  keep: (text: string) => void;
  tz: string;
  log: (line: string) => void;
  alarm: (cause: string) => void;
  clearAlarm: () => void;
}
export class HouseQuiet {
  private at: number | null = null;                // when one was last taken; null when that isn't known
  private setUp: boolean;                          // one was, ever
  private fed = false;                             // and in this run
  private on: number;                              // since when this run has waited for the next, by the steady clock
  private told = false;                            // raised in this run
  private ends = false;                            // one was taken, and the alarm's end isn't said yet
  private said = new Set<string>();
  constructor(private d: QuietDeps) {
    this.on = d.steady();
    const b = d.read(), text = typeof b === "string" ? "" : Buffer.from(b).toString("utf8").trim();
    this.setUp = b !== NONE;
    if (isMoment(text)) this.at = Date.parse(text);
  }
  // A post was taken. Never throws, and says nothing yet: Home Assistant waits for its answer.
  heard(): void {
    if (!this.fed || this.told) this.ends = true;
    this.at = this.d.now(); this.on = this.d.steady(); this.fed = this.setUp = true;
    try { this.d.keep(`${momentOf(this.at)}\n`); } catch { this.once("when his home's readings last came can't be kept for a restart. It is tried again with the next"); }
  }
  // Every minute. `ready`: the way in is open and has its secret. `refused`: HouseIn.refusedAt. `strays`: HouseIn.strays. Never throws.
  look(ready: boolean, refused: number | null, strays: number): void {
    try {
      if (this.ends) { this.d.clearAlarm(); this.ends = this.told = false; }
      const now = this.d.now(), t = this.d.steady(), idle = t - this.on;
      if (this.told || !this.setUp || idle < LISTEN_MS) return;
      if (idle < QUIET_ALARM_MS && (this.fed || this.at === null || now - this.at < QUIET_ALARM_MS)) return;
      const is = refused !== null && t - refused <= REFUSED_GAP_MS;
      const why = [...(is ? ["what your home sends is refused"] : ["Home Assistant is off", "its automation is off"]), ...(strays ? ["they go to a wrong address or path"] : [])];
      this.d.alarm(`${this.since(now)}. ${ready ? `Possible causes: ${why.join("; ")}` : "Cain's App can't take any right now"}`);
      this.told = true;
    } catch { this.once("couldn't say that his home's readings stopped, or are back. It is tried again each minute"); }
  }
  private once(line: string): void { if (!this.said.has(line)) { this.said.add(line); this.d.log(line); } }
  // A time still to come is from before the clock was set back, so it says nothing.
  private since(now: number): string {
    if (this.at === null || this.at > now) return "for over an hour";
    const say = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { ...o, timeZone: this.d.tz }).format(this.at ?? now);
    return `since ${say({ month: "short", day: "numeric" })}, ${say({ hour: "numeric", minute: "2-digit" }).replace(/\s/g, " ")}`;
  }
}
