// Messages from his site into Cain's session (Cain 0.29.0, talk-on-site-spec.md review round 1, "Into the session"). The
// link posts each one's copy in his DM and drops it in /data/site-talk/in/<tag>.json (link/talk.ts writeDrop, named by talkTag); the
// broker looks there every 2 seconds, with the folder check the probe's ask has (probe/folder.ts: root's, 0700, not a
// link, no folder above it others can write), and hands each file to his session once per connection, oldest first, only
// once the session is ready. A file stays until the link deletes it (it captured a reply to it once this broker's receipt, <name>.handed,
// was there: talk.ts dropHanded) or it is 10 minutes old,
// so a session that restarts before answering gets it again. A file that can't be read is moved aside and logged.
// Fix round 1: accepted at home is not delivered to Cain, so the broker leaves the link a mark by nonce for each: a drop
// it handed a session gets <name>.handed beside it; one it can't read is moved to <name>.unreadable; one that waited 10
// minutes never handed to any session is renamed <name>.expired (one handed is delivered, and simply goes). The link reads
// the last two, says on his site that the message never reached Cain, and clears them (link/talk.ts dropFailures).
import { lstatSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { folderWhy } from "../probe/folder";
import { isIsoTime } from "../surface/shared/canonical";
import { ABOUT_MAX, TEXT_MAX } from "../surface/shared/talk";
import { DROP_KEEP_MS } from "../link/talk";

export const SITE_IN_MS = 2_000;
export const SITE_IN_KEEP_MS = DROP_KEEP_MS;
export const ASIDE_KEEP_MS = 24 * 3600_000;
const NAME = /^[0-9a-f]{32}\.json$/;
const ASIDE = /^[0-9a-f]{32}\.json\.(unreadable|expired)$/;
const HANDED = /^([0-9a-f]{32}\.json)\.handed$/;
const SNOWFLAKE = /^\d{15,22}$/;

export interface SiteDrop { chat_id: string; message_id: string; user: string; user_id: string; ts: string; text: string; about: string | null }
const FIELDS = ["chat_id", "message_id", "user", "user_id", "ts", "text", "about"];

// Why a drop isn't one the link writes, or null.
export function dropProblem(d: unknown): string | null {
  if (!d || typeof d !== "object" || Array.isArray(d)) return "not an object";
  const o = d as Record<string, unknown>;
  const keys = Object.keys(o);
  if (keys.length !== FIELDS.length || !keys.every((k) => FIELDS.includes(k))) return "not exactly a drop's fields";
  if (!SNOWFLAKE.test(String(o.chat_id)) || !SNOWFLAKE.test(String(o.message_id)) || !SNOWFLAKE.test(String(o.user_id))) return "not Discord ids";
  if (typeof o.user !== "string" || !o.user || o.user.length > 100) return "user: not a name";
  if (!isIsoTime(o.ts)) return "ts: not a time";
  if (typeof o.text !== "string" || !o.text.trim() || Array.from(o.text).length > TEXT_MAX) return "text: not a message";
  if (o.about !== null && (typeof o.about !== "string" || !o.about.trim() || Array.from(o.about).length > ABOUT_MAX || /[\r\n]/.test(o.about))) return "about: not an item title";
  return null;
}

export interface Conn { name: string; hand: (d: SiteDrop) => boolean }
export interface InboxDeps {
  dir: string;
  now: () => number;
  log: (line: string) => void;
  why?: (dir: string) => string | null;          // the folder check (probe/folder.ts folderWhy; the tests' own)
}

export class SiteInbox {
  private handed = new Map<string, string>();     // file name -> the connection it was handed to
  private told: string | null = null;              // the folder trouble last logged
  constructor(private d: InboxDeps) {}

  // One look: hands what waits to `conn` (null: no session), ages out what is past SITE_IN_KEEP_MS. How many it handed.
  tick(conn: Conn | null): number {
    const why = (this.d.why ?? folderWhy)(this.d.dir);
    if (why !== this.told) { if (why) this.d.log(`messages from his site wait: their folder isn't the App's alone (${why})`); else if (this.told) this.d.log("the folder of messages from his site is right again"); }
    this.told = why;
    if (why) return 0;
    let names: string[];
    try { names = readdirSync(this.d.dir); } catch { return 0; }   // none yet
    const now = this.d.now();
    const files: { name: string; at: number }[] = [];
    for (const name of names) {
      const path = join(this.d.dir, name);
      let st;
      try { st = lstatSync(path); } catch { continue; }
      if (ASIDE.test(name)) { if (now - st.mtimeMs > ASIDE_KEEP_MS) rmSync(path, { force: true }); continue; }
      const h = HANDED.exec(name);
      if (h) { if (!names.includes(h[1])) rmSync(path, { force: true }); continue; }   // its drop went: so does its mark
      if (!NAME.test(name)) continue;                                // a temp file, or nothing of the link's
      if (!st.isFile()) { this.aside(name, "not a plain file"); continue; }
      if (now - st.mtimeMs > SITE_IN_KEEP_MS) {
        const handed = names.includes(`${name}.handed`) || this.handed.has(name);
        this.handed.delete(name);
        if (handed) {
          rmSync(path, { force: true });
          rmSync(`${path}.handed`, { force: true });
          this.d.log("a message from his site waited 10 minutes with no reply captured; its file was taken away");
        } else {
          try { renameSync(path, `${path}.expired`); } catch { rmSync(path, { force: true }); }
          this.d.log("a message from his site waited 10 minutes and no session took it; the link is told");
        }
        continue;
      }
      files.push({ name, at: st.mtimeMs });
    }
    for (const k of [...this.handed.keys()]) if (!files.some((f) => f.name === k)) this.handed.delete(k);
    if (!conn) return 0;
    files.sort((a, b) => a.at - b.at || (a.name < b.name ? -1 : 1));
    let n = 0;
    for (const f of files) {
      if (this.handed.get(f.name) === conn.name) continue;
      let drop: unknown;
      try { drop = JSON.parse(readFileSync(join(this.d.dir, f.name), "utf8")); }
      catch { this.aside(f.name, "unreadable"); continue; }
      const p = dropProblem(drop);
      if (p) { this.aside(f.name, p); continue; }
      if (!conn.hand(drop as SiteDrop)) break;                        // not ready: the rest wait, in order
      this.handed.set(f.name, conn.name);
      try { writeFileSync(join(this.d.dir, `${f.name}.handed`), "", { mode: 0o600 }); }
      catch (e) { this.d.log(`couldn't mark a message from his site as handed over (${String(e).slice(0, 80)})`); }
      n++;
    }
    return n;
  }
  private aside(name: string, why: string): void {
    try { renameSync(join(this.d.dir, name), join(this.d.dir, `${name}.unreadable`)); }
    catch { try { rmSync(join(this.d.dir, name), { force: true, recursive: true }); } catch { /* left; logged below */ } }
    this.handed.delete(name);
    this.d.log(`a message from his site couldn't be read (${why}); it was moved aside`);
  }
}
