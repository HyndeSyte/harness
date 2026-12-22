// His sign-in as his session will find it, one line for the App's log at each start of his session
// (Cain 0.27.2). The run script runs it as him (as-cain, the environment his session starts from), so
// "readable" means readable by cain. Claude Code's config folder is $CLAUDE_CONFIG_DIR, or $HOME/.claude
// when that is unset (as it is for his session: as-cain and session.sh set neither), and his sign-in is
// .credentials.json there. The line gives the folder, whether that file is readable, and two times read
// from it: when its access runs out (claudeAiOauth.expiresAt; Claude Code renews it by itself) and, when
// the file has one, when the renewal itself runs out (claudeAiOauth.refreshTokenExpiresAt: past that a
// real sign-in is needed, and from 3 days before it Claude Code shows "Your login expires in N days ·
// run /login to renew" at each start). Nothing else of the file is ever printed: no token, no account.
// The file is opened once, without following a link (his folder is his to change), checked through that
// open descriptor to be a plain file, and read from it at most MAX_BYTES; anything else (a link, a folder,
// a pipe, too big, unreadable) gets a fixed line, and the start goes on.
//   bun signin-facts.ts     prints the line; exits 0, or 3 with its fixed failure line (FAILED), which
//                           the run script logs as its warning
//   bun signin-facts.ts state <config folder>   the sign-in file in the config folder his session uses, named by
//                           the caller (the probe and watch.sh), judged by signinState: one line,
//                           "<ok|out|absent|unread> <its end in epoch seconds, or -> <fixed words>"
import { closeSync, constants as C, fstatSync, openSync, readSync } from "node:fs";
import { join } from "node:path";

export const SIGNIN_FILE = ".credentials.json";
export const MAX_BYTES = 1 << 20;

export function configDir(env: Record<string, string | undefined>): { dir: string; why: string } {
  if (env.CLAUDE_CONFIG_DIR) return { dir: env.CLAUDE_CONFIG_DIR, why: "CLAUDE_CONFIG_DIR set" };
  return { dir: join(env.HOME || "/", ".claude"), why: "HOME/.claude, CLAUDE_CONFIG_DIR unset" };
}

// A time as people say it, in his time zone, with how far off it is.
export function when(ms: number, now: number, tz: string): string {
  let t: string;
  try {
    t = new Intl.DateTimeFormat("en-US", { timeZone: tz, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(ms));
  } catch {
    t = new Date(ms).toISOString().slice(0, 16).replace("T", " ") + " UTC";
  }
  const d = ms - now, a = Math.abs(d), m = Math.round(a / 60000);
  const span = m < 60 ? `${m}m` : m < 2880 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h`;
  return `${t} (${d >= 0 ? `in ${span}` : `${span} ago`})`;
}

// A time field of the sign-in, only when it is a plain number of milliseconds.
const ms = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);

// The open's flags, checked at load: each must be a number above 0, or the open would quietly follow a
// link or wait on a pipe. Where the runtime doesn't give one, Linux's own value for the App's two machines:
// O_NONBLOCK 0o4000 and O_NOCTTY 0o400 on both, O_NOFOLLOW 0o400000 on amd64 and 0o100000 on arm64 (the Pi).
const LINUX = { O_NOFOLLOW: process.arch === "arm64" ? 0o100000 : 0o400000, O_NONBLOCK: 0o4000, O_NOCTTY: 0o400 } as const;
const flag = (k: keyof typeof LINUX): number => {
  const v = (C as Record<string, unknown>)[k];
  return typeof v === "number" && Number.isInteger(v) && v > 0 ? v : LINUX[k];
};
export const OPEN_FLAGS = { O_NOFOLLOW: flag("O_NOFOLLOW"), O_NONBLOCK: flag("O_NONBLOCK"), O_NOCTTY: flag("O_NOCTTY") };
for (const [k, v] of Object.entries(OPEN_FLAGS)) if (!(typeof v === "number" && v > 0)) throw new Error(`signin-facts: ${k} isn't a flag`);

// The sign-in file, read safely: one open with O_NOFOLLOW (and O_NONBLOCK, so a pipe can't hold the start),
// the open descriptor checked to be a plain file, and the read capped at `max` bytes as it goes.
export type Got = { ok: true; raw: Buffer } | { ok: false; why: "missing" | "denied" | "link" | "not a plain file" | "too big" | "unreadable" };
export function readSignin(f: string, max = MAX_BYTES): Got {
  let fd: number;
  try { fd = openSync(f, C.O_RDONLY | OPEN_FLAGS.O_NOFOLLOW | OPEN_FLAGS.O_NONBLOCK | OPEN_FLAGS.O_NOCTTY); }
  catch (e: any) {
    const code = e?.code;
    return { ok: false, why: code === "ENOENT" ? "missing" : code === "ELOOP" ? "link" : code === "EACCES" || code === "EPERM" ? "denied" : "unreadable" };
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return { ok: false, why: "not a plain file" };
    if (st.size > max) return { ok: false, why: "too big" };
    const buf = Buffer.alloc(max + 1);
    let n = 0;
    while (n < buf.length) { const r = readSync(fd, buf, n, buf.length - n, null); if (r <= 0) break; n += r; }
    if (n > max) return { ok: false, why: "too big" };
    return { ok: true, raw: buf.subarray(0, n) };
  } catch { return { ok: false, why: "unreadable" }; }
  finally { try { closeSync(fd); } catch { /* closed */ } }
}

// The fixed line for each sign-in file that can't be read as one: never anything of the file in it.
export const NOT_READ: Record<Exclude<Got, { ok: true }>["why"], string> = {
  missing: "no sign-in file there, so his session will ask for a sign-in",
  denied: "the sign-in file there is not readable as cain, so his session will ask for a sign-in",
  link: "the sign-in file there is a link, not read",
  "not a plain file": "the sign-in file there is not a plain file, not read",
  "too big": "the sign-in file there is too big to be a sign-in, not read",
  unreadable: "the sign-in file there couldn't be read",
};

export function signinFacts(env: Record<string, string | undefined>, now = Date.now(),
                            read: (f: string) => Got = (f) => readSignin(f)): string {
  const tz = env.TZ || "America/New_York";
  const { dir, why } = configDir(env);
  const f = join(dir, SIGNIN_FILE);
  const head = `his sign-in at this start: config folder ${dir} (${why})`;
  const got = read(f);
  if (!got.ok) return `${head}; ${NOT_READ[got.why] ?? NOT_READ.unreadable}`;
  let o: any;
  try { o = JSON.parse(got.raw.toString("utf8"))?.claudeAiOauth; } catch { o = undefined; }
  if (!o || typeof o !== "object") return `${head}; the sign-in file there is readable as cain, but holds no Claude sign-in Claude Code can read`;
  const access = ms(o.expiresAt), renew = ms(o.refreshTokenExpiresAt);
  const parts = [`${head}; sign-in file readable as cain`];
  parts.push(access === null ? "its access expiry isn't given" : `access ${access > now ? "expires" : "expired"} ${when(access, now, tz)}`);
  parts.push(!o.refreshToken ? "no renewal saved, so a real sign-in is needed once access runs out"
    : renew === null ? "its renewal limit isn't given"
    : `renewal ${renew > now ? "runs out" : "ran out"} ${when(renew, now, tz)}${renew > now && renew - now <= 3 * 86400000 ? " (Claude Code shows its \"run /login to renew\" notice at each start now)" : ""}`);
  return parts.join("; ");
}

// Whether the sign-in still works as the file has it, and when it ends (probe/core.ts, watch.sh):
//   ok      a sign-in is there: `end` is when it stops working without him, or null when the file gives none;
//   out     signed out: no sign-in in it, the tokens emptied (Claude Code does that when a renewal is refused,
//           and leaves the old end date standing), or every time in it past;
//   absent  no file, or none his user can read: signed out only if his screen or transcript agrees (probe/core.ts
//           signinSeen), since a wrong folder or a passing permission fault looks the same;
//   unread  the file couldn't be looked at, or isn't whole, so nothing is known.
// The end is the renewal's while it is ahead: access refreshed on its last day may outlast it, and that is no new
// sign-in. A renewal at or before now gives the access's end if that is ahead, else none: never a past end.
// A file with a renewal token and no renewal limit (the shape a Claude Code 2.1 sign-in is commonly seen with)
// gives no end: it renews itself.
export interface SigninState { state: "ok" | "out" | "absent" | "unread"; end: number | null; why: string }
export function signinState(env: Record<string, string | undefined>, now = Date.now(),
                            read: (f: string) => Got = (f) => readSignin(f)): SigninState {
  const got = read(join(configDir(env).dir, SIGNIN_FILE));
  const out = (why: string): SigninState => ({ state: "out", end: null, why });
  if (!got.ok) {
    if (got.why === "missing") return { state: "absent", end: null, why: "there is no sign-in file" };
    if (got.why === "denied") return { state: "absent", end: null, why: "his user can't read the sign-in file" };
    return { state: "unread", end: null, why: got.why === "unreadable" ? "the sign-in file couldn't be read" : `the sign-in file is ${got.why === "link" ? "a link" : got.why}` };
  }
  let o: any;
  // Not whole JSON: perhaps only caught half written, so nothing is known.
  try { o = JSON.parse(got.raw.toString("utf8"))?.claudeAiOauth; } catch { return { state: "unread", end: null, why: "the sign-in file isn't whole" }; }
  if (!o || typeof o !== "object" || !(o.accessToken || o.refreshToken)) return out("the sign-in file holds no sign-in");
  const access = o.accessToken ? ms(o.expiresAt) : null, renew = o.refreshToken ? ms(o.refreshTokenExpiresAt) : null;
  const last = Math.max(access ?? 0, renew ?? 0);
  if (!last || (o.refreshToken && renew === null)) return { state: "ok", end: null, why: "the sign-in file gives no end date" };
  if (last <= now) return out("the sign-in ended");
  const end = renew !== null && renew > now ? renew : access !== null && access > now ? access : null;
  return { state: "ok", end: end === null ? null : Math.floor(end / 1000), why: "signed in" };
}

// The line for anything that went wrong outside those (a fixed line: no error text, which could carry the file).
export const FAILED = "his sign-in at this start: couldn't be looked at";

// The step as the run script runs it: its one line printed, and its exit code (3 with the fixed line).
export function factsMain(env: Record<string, string | undefined>, print: (l: string) => void = console.log): number {
  let line: string, rc = 0;
  try { line = signinFacts(env); } catch { line = FAILED; rc = 3; }
  print(`[cain] ${line}`);
  return rc;
}

// The folder is the caller's to name, always: the probe and watch.sh pass his session's own, so they judge the very
// file his session reads, whatever this process's HOME or CLAUDE_CONFIG_DIR.
export function stateLine(dir: string | undefined, now = Date.now()): string {
  let s: SigninState;
  if (!dir || !dir.startsWith("/")) s = { state: "unread", end: null, why: "no config folder was named" };
  else try { s = signinState({ CLAUDE_CONFIG_DIR: dir }, now); } catch { s = { state: "unread", end: null, why: "the sign-in file couldn't be looked at" }; }
  return `${s.state} ${s.end ?? "-"} ${s.why}`;
}
if (import.meta.main && process.argv[2] === "state") {
  console.log(stateLine(process.argv[3]));
  process.exit(0);
}
if (import.meta.main) process.exit(factsMain(process.env));
