// His sign-in as his session will find it, one line for the App's log at each start of his session
// (Cain 0.25.5). The run script runs it as him (as-cain, the environment his session starts from), so
// "readable" means readable by cain. Claude Code's config folder is $CLAUDE_CONFIG_DIR, or $HOME/.claude
// when that is unset (as it is for his session: as-cain and session.sh set neither), and his sign-in is
// .credentials.json there. The line gives the folder, whether that file is readable, and two times read
// from it: when its access runs out (claudeAiOauth.expiresAt; Claude Code renews it by itself) and, when
// the file has one, when the renewal itself runs out (claudeAiOauth.refreshTokenExpiresAt: past that a
// real sign-in is needed, and from 3 days before it Claude Code shows "Your login expires in N days ·
// run /login to renew" at each start). Nothing else of the file is ever printed: no token, no account.
//   bun signin-facts.ts     prints the line; always exits 0
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

export const SIGNIN_FILE = ".credentials.json";
const MAX_BYTES = 1 << 20;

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

export function signinFacts(env: Record<string, string | undefined>, now = Date.now(),
                            read: (f: string) => Buffer = (f) => readFileSync(f)): string {
  const tz = env.TZ || "America/New_York";
  const { dir, why } = configDir(env);
  const f = join(dir, SIGNIN_FILE);
  const head = `his sign-in at this start: config folder ${dir} (${why})`;
  let raw: Buffer;
  try {
    if (statSync(f).size > MAX_BYTES) return `${head}; the sign-in file there is too big to be a sign-in, not read`;
    raw = read(f);
  } catch (e: any) {
    const code = String(e?.code ?? "unknown").replace(/[^A-Z0-9_]/gi, "").slice(0, 20);
    if (code === "ENOENT") return `${head}; no sign-in file there, so his session will ask for a sign-in`;
    return `${head}; the sign-in file there is not readable as cain (${code}), so his session will ask for a sign-in`;
  }
  let o: any;
  try { o = JSON.parse(raw.toString("utf8"))?.claudeAiOauth; } catch { o = undefined; }
  if (!o || typeof o !== "object") return `${head}; the sign-in file there is readable as cain, but holds no Claude sign-in Claude Code can read`;
  const access = ms(o.expiresAt), renew = ms(o.refreshTokenExpiresAt);
  const parts = [`${head}; sign-in file readable as cain`];
  parts.push(access === null ? "its access expiry isn't given" : `access ${access > now ? "expires" : "expired"} ${when(access, now, tz)}`);
  parts.push(!o.refreshToken ? "no renewal saved, so a real sign-in is needed once access runs out"
    : renew === null ? "its renewal limit isn't given"
    : `renewal ${renew > now ? "runs out" : "ran out"} ${when(renew, now, tz)}${renew > now && renew - now <= 3 * 86400000 ? " (Claude Code shows its \"run /login to renew\" notice at each start now)" : ""}`);
  return parts.join("; ");
}

if (import.meta.main) {
  let line: string;
  try { line = signinFacts(process.env); } catch (e) { line = `his sign-in at this start: couldn't be looked at (${String((e as any)?.code ?? "error").slice(0, 20)})`; }
  console.log(`[cain] ${line}`);
}
