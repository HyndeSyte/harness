// Messages from his site into Cain's session (Cain 0.30.0). The link posts each one's copy in his DM and leaves the message
// in /data/site-talk/in/<tag>.json (link/talk.ts writeDrop). The broker looks there every 2 seconds, with the folder check
// the probe's ask has (probe/folder.ts), and hands his session the oldest one, once the session is listening (broker.ts siteMessage).
//
// One rule carries all of it: a message waits until his session has it, however long that takes. A look hands one message;
// the next look, the same connection still up, is the receipt: the file is renamed <tag>.got, never handed again, and the
// link tells his site "Cain has it" (link/site.ts receipts). A connection that ended in between had no receipt, so the next
// one gets the message, under the same Discord id. Nothing expires, so there is no failure to report and nothing for him
// to send again; the link raises the alarm when one has waited 10 minutes.
import { lstatSync, readdirSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { folderWhy } from "../probe/folder";
import { isIsoTime } from "../surface/shared/canonical";
import { saidProblem } from "../surface/shared/talk";
import type { Drop } from "../link/talk";

export const SITE_IN_MS = 2_000;
const NAME = /^[0-9a-f]{32}\.json$/;
const SNOWFLAKE = /^\d{15,22}$/;

// The message in a file the link wrote, or null when it isn't one.
export function dropOf(text: string): Drop | null {
  let d: any;
  try { d = JSON.parse(text); } catch { return null; }
  if (!d || typeof d !== "object" || ![d.chat_id, d.message_id, d.user_id].every((x) => typeof x === "string" && SNOWFLAKE.test(x))) return null;
  if (typeof d.user !== "string" || !d.user || !isIsoTime(d.ts) || saidProblem({ about: d.about, text: d.text }) !== null) return null;
  return { chat_id: d.chat_id, message_id: d.message_id, user: d.user, user_id: d.user_id, ts: d.ts, text: d.text, about: d.about };
}

// His session's connection now: `name` is its own, `hand` is false while it isn't ready.
export interface Conn { name: string; hand: (d: Drop) => boolean }

export class SiteInbox {
  private handed: { file: string; conn: string } | null = null;   // handed on an earlier look, its receipt not written yet
  private told = new Map<string, string>();                        // what was logged, so each trouble is said once
  constructor(private d: { dir: string; log: (line: string) => void; why?: (dir: string) => string | null }) {}
  private say(key: string, line: string | null): void {
    if (line === null) { this.told.delete(key); return; }
    if (this.told.get(key) !== line) { this.told.set(key, line); this.d.log(line); }
  }

  look(conn: Conn | null): void {
    const why = (this.d.why ?? folderWhy)(this.d.dir);
    this.say("folder", why ? `messages from his site wait: their folder isn't the App's alone (${why})` : null);
    if (why) return;
    if (this.handed && this.handed.conn !== conn?.name) this.handed = null;   // that connection ended: no receipt
    if (this.handed) {
      const path = join(this.d.dir, this.handed.file);
      try { renameSync(path, path.replace(/json$/, "got")); this.handed = null; this.say("receipt", null); }
      catch (e) { return this.say("receipt", `couldn't note that his session has a message from his site: ${String(e).slice(0, 80)}`); }
    }
    if (!conn) return;
    let files: { name: string; at: number }[];
    try { files = readdirSync(this.d.dir).filter((n) => NAME.test(n)).map((name) => ({ name, at: lstatSync(join(this.d.dir, name)).mtimeMs })); }
    catch { return; }                                                      // no folder yet: no message ever went
    files.sort((a, b) => a.at - b.at || (a.name < b.name ? -1 : 1));
    for (const { name } of files) {
      let drop: Drop | null = null;
      try { drop = dropOf(readFileSync(join(this.d.dir, name), "utf8")); } catch { /* said below */ }
      if (!drop) { this.say(name, `a message from his site can't be read (${name.slice(0, 8)}); it stays where it is`); continue; }
      if (conn.hand(drop)) this.handed = { file: name, conn: conn.name };
      return;
    }
  }
}
