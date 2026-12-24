// The surface feed (Cain 0.21.0; DOCS.md "The surface feed"): root's loop that fills the owner's site
// after each change to his open list, with no approval per upload. Started by the run script; a tick a
// minute. Root keeps its own clone of the record, proves the key rotation against the live Worker before
// the first upload, checks, gates, and only then puts the very bytes it checked, as the uploader. It
// writes nothing under the assistant's tree, and reads there only as the assistant (side.ts read).
import { chmodSync, chownSync, closeSync, constants, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { dlopen, FFIType, read } from "bun:ffi";
import * as C from "./core.ts";
import { exporterEnv, keyIdOf, probe, readNoFollow, type Tokens } from "./side.ts";
// The exporter's own privacy rules for live text, run here as root (liveFilter).
import { answerWhy, configProblem, deviceLabelOk, makePolicy, offerFor, openTable, parseSite, rowIdPrint, SURFACE_FILE, surfaceLines, toOpenRow, waitingText, type ExporterConfig, type Policy } from "../surface/export/lib.ts";
import type { SiteFile } from "../surface/shared/v6.ts";

export interface Env {
  feed: string; policy: string; options: string; surface: string; exporter: string; side: string; askpass: string; remote: string;
  link: string; // the link's own records (Cain 0.27.0): read only, for what waits on his tap
  site?: string; // the link's site file (Cain 0.28.0): read only; beside the records (site.json) when not given
  keeper?: string; // the record keeper's status, for the overdue promises: read only; /data/record-holds.json when not given
  oldKey: { path: string; id: string }; pending: string; probeNew?: (t: Tokens) => Promise<C.Answer>;
  asSurface: string[]; asCain: string[]; notice: string[]; rootUid: number; surfaceIds: [number, number];
  gitExtra: string[]; now: () => number; fetch: typeof fetch;
  // Cain 0.35.7: the link's card route (linkCard; the tests' stand-in). Review round 1, point 5: relay, a line for Cain
  // through the link's own relay (linkRelay), true only once the link took it.
  card?: (body: { id?: string; n?: number[]; retire?: "replaced" | "back" }) => string | null; relay?: (text: string) => boolean;
}
const id = (n: string, f: string) => Number(Bun.spawnSync(["id", f, n]).stdout.toString().trim() || -1);
export const defaults = (): Env => ({
  feed: "/data/surface-feed", policy: "/data/surface-policy", options: "/data/options.json", surface: "/opt/cain/surface",
  exporter: "/opt/cain/surface/export/index.ts", oldKey: { path: C.OLD_KEY_PATH, id: C.OLD_KEY_ID }, pending: "/data/cain/surface/pending-terms.txt",
  side: "/opt/cain/feed/side.ts", askpass: "/opt/cain/feed/askpass", remote: "https://github.com/HyndeSyte/org.git",
  link: "/data/link/state.json", site: "/data/link/site.json",
  asSurface: ["/opt/cain/as-surface"], asCain: ["/opt/cain/as-cain"], notice: ["/opt/cain/notice.sh"], rootUid: 0,
  surfaceIds: [id("surface", "-u"), id("surface", "-g")], gitExtra: [], now: Date.now, fetch,
});

const log = (m: string) => console.log(`[surface] ${m}`);
const sha = (b: string | Buffer) => createHash("sha256").update(b).digest("hex");
const readJson = <T>(p: string, d: T): T => { try { return JSON.parse(readFileSync(p, "utf8")) as T; } catch { return d; } };
const own = (p: string, u: number, g: number) => { if (process.getuid?.() === 0) chownSync(p, u, g); };
function writeAtomic(p: string, text: string, mode = 0o600, g = 0) {
  rmSync(p + ".tmp", { force: true });
  writeFileSync(p + ".tmp", text, { mode, flag: "wx" });
  own(p + ".tmp", 0, g);
  chmodSync(p + ".tmp", mode);
  renameSync(p + ".tmp", p);
}
function dir(p: string, mode: number, u = 0, g = 0) {
  if (existsSync(p) && !lstatSync(p).isDirectory()) throw new Error(`${p} is not a folder`);
  mkdirSync(p, { recursive: true, mode });
  own(p, u, g);
  chmodSync(p, mode);
}
function treeMode(p: string, g: number, dmode: number, fmode: number) {
  const st = lstatSync(p);
  if (st.isSymbolicLink()) throw new Error(`a link in ${p}`);
  own(p, 0, g);
  chmodSync(p, st.isDirectory() ? dmode : fmode);
  if (st.isDirectory()) for (const n of readdirSync(p)) treeMode(join(p, n), g, dmode, fmode);
}

// The kernel lock (design section 8): flock(2) through bun:ffi, let go when its holder dies. Null only when
// another holder has it (EWOULDBLOCK); no flock in any libc named here, or any other failure, throws, and
// the caller stops and alarms (round 1, point 4).
let lib: { flock: (fd: number, op: number) => number; errno: () => number } | null = null;
export const LIBCS = ["libc.so.6", "libc.musl-x86_64.so.1", "libc.musl-aarch64.so.1", "libc.musl-armhf.so.1", "libc.musl-armv7.so.1"];
export function takeLock(path: string, names = LIBCS): number | null {
  if (!lib)
    for (const n of names)
      try {
        const s = dlopen(n, { flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 }, __errno_location: { args: [], returns: FFIType.ptr } }).symbols;
        lib = { flock: s.flock as never, errno: () => read.i32(s.__errno_location() as never, 0) };
        break;
      } catch { /* next */ }
  if (!lib) throw new Error("no flock in this image's C library");
  const fd = openSync(path, constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW, 0o600);
  if (lib.flock(fd, 2 | 4) === 0) return fd;
  const err = lib.errno();
  closeSync(fd);
  if (err === 11) return null;
  throw new Error(`the lock failed (errno ${err})`);
}
export const resetLockLib = () => { lib = null; };

// Every child root starts as another user (round 1, point 2): a fixed minimal environment, never root's (in
// an App that holds the Supervisor's token), and a hard timeout.
export const childEnv = (more: Record<string, string> = {}) => ({ PATH: "/usr/local/bin:/usr/bin:/bin", LANG: "C.UTF-8", ...more });
export function spawnAs(cmd: string[], o: { stdin?: Buffer; env?: Record<string, string>; timeout?: number } = {}) {
  return Bun.spawnSync(cmd, { stdin: o.stdin, stdout: "pipe", stderr: "ignore", env: o.env ?? childEnv(), timeout: o.timeout ?? C.CHILD_MS });
}
// notice.sh is root's own script (round 2, point 1): it gets exactly the variables it and what it calls read
// (its own NOTICE_* and the App's RELAY_QUEUE and CHECKIN_TZ; alert.sh's TOKEN_FILE and ACCESS_FILE it sets
// itself; curl's proxy and CA settings, HOME and TMPDIR for curl, jq and mktemp), and nothing else of root's.
// It reads no Supervisor token: its Home Assistant route is the local webhook.
export const NOTICE_VARS = ["PATH", "HOME", "TMPDIR", "LANG", "LC_ALL", "TZ", "CHECKIN_TZ", "RELAY_QUEUE", "HTTPS_PROXY", "https_proxy",
  "HTTP_PROXY", "http_proxy", "NO_PROXY", "no_proxy", "SSL_CERT_FILE", "SSL_CERT_DIR", "CURL_CA_BUNDLE"];
export function noticeEnv(from: Record<string, string | undefined> = process.env): Record<string, string> {
  const env: Record<string, string> = childEnv();
  for (const [k, v] of Object.entries(from)) if (v !== undefined && (NOTICE_VARS.includes(k) || k.startsWith("NOTICE_"))) env[k] = v;
  return env;
}

// Runs side.ts as another user with JSON on stdin (the tokens never in an argument or environment of root's
// children but the uploader's own exporter). Returns its last stdout line, parsed.
function side<T>(who: string[], cmd: string, input: unknown, e: Env): T | null {
  const p = spawnAs([...who, process.execPath, e.side, cmd], { stdin: Buffer.from(JSON.stringify(input ?? {})), timeout: C.STEP_MS,
    env: childEnv({ SURFACE_KEY_DIR: join(e.feed, "key"), SURFACE_HOME: join(e.feed, "uploader"), SURFACE_EXPORTER: e.exporter }) });
  try { return JSON.parse(p.stdout.toString().trim().split("\n").pop() ?? "") as T; } catch { return null; }
}

// The exporter's code as the image holds it (round 1, point 4): the bytes of every file under export/ and
// shared/, hashed directly (no git: the vendored copy needn't be a repository). Null on a link or a read error.
export function treeHash(root: string, dirs = ["export", "shared"]): string | null {
  const h = createHash("sha256");
  const walk = (rel: string): boolean => {
    const st = lstatSync(join(root, rel));
    if (st.isSymbolicLink()) return false;
    if (st.isDirectory()) return readdirSync(join(root, rel)).sort().every((n) => walk(join(rel, n)));
    if (!st.isFile()) return false;
    const b = readFileSync(join(root, rel));
    h.update(`${rel}\0${b.length}\0`).update(b);
    return true;
  };
  try { return dirs.every((d) => walk(d)) ? h.digest("hex") : null; } catch { return null; }
}

// Cain 0.29.1 (Dane, Dec 11: his site approval binds to his filter, not to the exporter's code): the exporter's own
// word lists (every .txt under export/ and shared/, the vocabulary and name lists included) count as filter, never as
// code. Review round 1, point 5: the hash stands only while filterReadsCovered holds (every data file the exporter's
// code reads is one of those lists); otherwise it is null, and no approval carries. Null on a link or a read error.
export function wordListHash(root: string): string | null {
  const h = createHash("sha256");
  const walk = (rel: string): boolean => {
    const st = lstatSync(join(root, rel));
    if (st.isSymbolicLink()) return false;
    if (st.isDirectory()) return readdirSync(join(root, rel)).sort().every((n) => walk(join(rel, n)));
    if (!st.isFile()) return false;
    if (!rel.endsWith(".txt")) return true;
    const b = readFileSync(join(root, rel));
    h.update(`${rel}\0${b.length}\0`).update(b);
    return true;
  };
  try {
    if (filterReadsCovered(root) !== null) return null;
    return walk("export") && (!existsSync(join(root, "shared")) || walk("shared")) ? h.digest("hex") : null;
  } catch { return null; }
}
// Review round 1, point 5: what the export filter reads besides his three policy files (given on its command line) is
// only the word lists beside its code, each read as readFileSync(join(import.meta.dir, "<name>.txt")) from a source
// under export/ or shared/, so wordListHash covers it (and the two folders themselves, lib.ts EXPORTER_DIRS). Any other way to reach a file from the exporter's code (another
// use of import.meta.dir, __dirname, Bun.file, a text or JSON import) makes this name the file and line, and no approval
// carries until the digest is taught it. Null when every read is covered.
export function filterReadsCovered(root: string): string | null {
  const own = /readFileSync\(join\(import\.meta\.dir, "([A-Za-z0-9._-]+\.txt)"\)/g;
  const other = /import\.meta\.(?:dir|dirname|path|url|filename)\b|__dirname|__filename|\bBun\.file\(|\bwith\s*\{\s*type:|\bassert\s*\{\s*type:|from\s+["'][^"']+\.(?:json|txt|toml|ya?ml)["']|\brequire\(/g;
  for (const dir of ["export", "shared"]) {
    if (!existsSync(join(root, dir))) continue;
    const files: string[] = [];
    const walk = (rel: string) => {
      for (const n of readdirSync(join(root, rel)).sort()) {
        const r = join(rel, n), st = lstatSync(join(root, r));
        if (st.isDirectory()) walk(r);
        else if (/\.[cm]?[jt]sx?$/.test(n)) files.push(r);
      }
    };
    walk(dir);
    for (const f of files) {
      const lines = readFileSync(join(root, f), "utf8").split("\n");
      for (let i = 0; i < lines.length; i++) {
        // The exporter's own folders (lib.ts EXPORTER_DIRS, hashed into its revision's policy digest, never filtered
        // against): export/ and shared/ themselves, which wordListHash walks.
        const l = lines[i].replace(own, "").replace(/\[import\.meta\.dir, join\(import\.meta\.dir, "\.\.", "shared"\)\]/, "[]");
        for (const m of lines[i].matchAll(own)) if (!existsSync(join(root, dirname(f), m[1]))) return `${f}:${i + 1} reads ${m[1]}, which isn't there`;
        if (/^\s*\/\//.test(l)) continue;
        if (other.test(l)) { other.lastIndex = 0; return `${f}:${i + 1} reads a file the filter digest doesn't cover`; }
        other.lastIndex = 0;
      }
    }
  }
  return null;
}

// Root's git (design section 3): no system or global config, an empty home, no hooks or fsmonitor, https
// only; the token from the askpass helper's environment, never in a URL, an argument or a file.
function git(e: Env, cwd: string, args: string[], token = "", extra: string[] = []) {
  const p = Bun.spawnSync(["git", "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "protocol.allow=never",
    "-c", "protocol.https.allow=always", ...e.gitExtra, ...extra, "-C", cwd, ...args], { stdout: "pipe", stderr: "pipe", timeout: 120_000,
    env: { PATH: "/usr/bin:/bin:/usr/local/bin", HOME: join(e.feed, "home"), GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: e.askpass, FEED_GIT_TOKEN: token } });
  return p.exitCode === 0 ? p.stdout.toString().trim() : null;
}

export interface Options { tokens: Tokens; expires: string; github: string; ok: boolean; hash: string; why?: string }
// Point 11: options.json read once through one descriptor, no link followed, root's 0600 on that descriptor.
export function readOptions(e: Env): Options {
  const none = { tokens: { id: "", secret: "", token: "" }, expires: "", github: "", ok: false, hash: "" };
  const b = readNoFollow(e.options, 1 << 20, { uid: e.rootUid, mode: 0o600 });
  if (typeof b === "string") return { ...none, why: `options.json is ${b}` };
  let o: Record<string, unknown> = {};
  try { o = JSON.parse(b.toString("utf8")); } catch { return { ...none, why: "options.json doesn't parse" }; }
  const s = (k: string) => (typeof o[k] === "string" ? (o[k] as string).trim() : "");
  const tokens = { id: s("surface_access_client_id"), secret: s("surface_access_client_secret"), token: s("surface_publisher_token") };
  const ok = !!(tokens.id && tokens.secret && tokens.token) && /^\d{4}-\d{2}-\d{2}$/.test(s("surface_access_expires"));
  return { tokens, expires: s("surface_access_expires"), github: s("github_token"), ok, hash: sha(`${tokens.id}\0${tokens.secret}\0${tokens.token}`).slice(0, 16),
    why: ok ? undefined : "the feed's options are not all set" };
}

// A dry run's record: the owner digest it was made under, whether it passed, its counts and row digests, and when.
// carried: the enabled id a carried check rested on (Cain 0.29.1).
// basis (review round 1, point 2): the counting basis of left (C.BASIS); none, a count made before 0.35.7. w (round 2,
// point 5): the words of its held rows, the ones he approves with it. g (round 3, point 1): the token of this one run's
// ask, new at each run, so a card asked for an earlier run of the same report turns nothing on.
export interface Dry { owner: string; pass: boolean; left: number; vocab?: number; prints?: string[]; at: number; carried?: string; n?: number[]; basis?: number; w?: C.Texts; g?: string }
export interface State {
  firstStart: number; keyMade?: boolean; addedMade?: boolean; oldTried?: number; nextLook?: number; fetchedAt?: number; force?: string;
  dryFail?: { key: string; at: number; n: number }; setup?: { why: string; since: number };
  // Cain 0.29.1: filter (the filter digest, C.mayCarry) and enabled (the owner's enabled file) as they stood at the
  // upload; held, the stable digests of the rows it held back; noCarry, set for good once a tick saw the enabled file,
  // the filter or the added terms move since (C.endsCarry).
  // Review round 1: basis, as Dry's (point 2); upRows, the stable digests of its rows up, the rows on his site (point 3).
  last?: { commit: string; owner: string; added: string; left: number; at: number; up: number; prints?: string[]; waiting?: string; filter?: string; enabled?: string; held?: string[]; noCarry?: boolean; basis?: number; upRows?: string[] };
  // Cain 0.29.1: an approval carried to a new exporter (code only moved): the owner's enabled id, the filter and added
  // terms digests it was made under, the new exporter's owner digest, and the dry run id its first check made. Kept
  // only once its upload succeeded; checked on every use (C.carryStands), and any change of those ends it for good.
  // Its check's record (dry) lives here, never in dry, so a carried check can never stand as one he enabled.
  carry?: C.Carry & { dry: Dry };
  // Review round 2: the held rows of the upload that followed his own approval of a dry run (C.baseRefuses); carried
  // uploads never replace it.
  base?: C.Base;
  // Cain 0.35.7: card, the dry run his Turn it on card is up for (the link took it); pause, since when an upload has
  // been due and not sent, and whether Cain was told (C.pauseStep). Review round 1, point 4: cardOff, why the card is
  // to come off (the pending file is gone already), kept until the link takes it.
  card?: string; cardOff?: "replaced" | "back"; pause?: C.Pause; refused?: string;
  // 0.35.8 review round 2, point 2: the pending file couldn't be read (logged once; the card stays).
  pendErr?: boolean;
  // Cain 0.27.0: what waits on his tap, as last read (its key), the live number for it, and his DM's id.
  // Round 2 of review, point 2: gen, the highest saveGen of the link's records used; a copy below it is never used.
  live?: { key: string; n: number; dm?: string; gen?: number };
  // Cain 0.28.0: why the link's site file was last unusable (missing, unreadable or malformed), so it is logged
  // once, not every tick; and the last count of devices left out for their label, logged when it changes.
  siteWhy?: string; devicesHeld?: number;
  // Since when the link's records have been unusable (neither copy usable) once a live list was started.
  linkBad?: { since: number };
  wait?: { key: string; at: number; kind?: "change" | "retry"; n?: number }; dry: Record<string, Dry & { unread?: number }>;
  // Cain 0.35.13: the rows that can't be read (C.unreadOf), each with when he and Cain were last told, when it broke again
  // (back) and whether it can be read now (gone, kept a day); and the last try to tell.
  unread?: Record<string, { name: string; rows?: number; sigs?: string[]; seen?: { told?: C.Seen; cain?: C.Seen }; told?: number; cain?: number; back?: number; gone?: boolean }>;
  // A telling not taken, his or Cain's: when it was last tried, and how often in a row.
  unreadOwed?: { told?: { at: number; n: number }; cain?: { at: number; n: number } };
  // What their count is held against, since the last upload's moves with every one: the dry run he last turned on, or
  // the fewest since. A state from before has none: such a row refused every upload then.
  good?: { unread: number };
  raised: Record<string, string>; started?: boolean; ready?: boolean; asked?: number;
  // Review round 1 of 0.27.1: a notice notice.sh didn't take (a refusal, a gate hold, its lock), per kind, tried again
  // on the retry backoff while uploads stay held, apart from the upload wait.
  owed?: Record<string, { cause: string; same: string; at: number; n: number }>;
}

// The lock failure told, per feed folder, kept in memory too (Cain 0.24.0): a lock-told file that can't be
// written doesn't repeat the alarm every tick.
const lockTold = new Map<string, string>();

// Root's filter for live text (Cain 0.27.0): the exporter's own rules (export/lib.ts waitingText) on a policy
// made exactly as the exporter run makes it: the pinned private terms, config and added terms (the bytes the
// run copy carries: --private-terms, --config, --added-terms) and the exporter run's environment (side.ts
// exporterEnv), the config checked the same way (configProblem). A policy that can't be made holds every text
// (the generic line). The exporter runs the same rules again on what it is handed.
export function livePolicy(d: { terms: Buffer; config: Buffer; added: Buffer }, env: Record<string, string | undefined>): Policy | null {
  try {
    const config = JSON.parse(d.config.toString("utf8")) as unknown;
    if (configProblem(config, env)) throw new Error("config");
    return makePolicy(d.terms.toString("utf8"), config as ExporterConfig, env, d.added.toString("utf8"));
  } catch { return null; }
}
export function liveFilter(d: { terms: Buffer; config: Buffer; added: Buffer }, env: Record<string, string | undefined>):
  (text: string | null, title?: "first-line") => { text: string; held: boolean; why?: string; cut?: true } {
  const policy = livePolicy(d, env);
  if (!policy) return () => ({ text: "", held: true, why: "the filter couldn't be made from the policy" });
  return (text, title) => waitingText(text, policy, title);
}

// Cain 0.28.0: the link's site file (/data/link/site.json, shared/v6.ts SiteFile) as root reads it: through one
// descriptor, no link followed, checked strictly and whole (export/lib.ts parseSite). Missing, unreadable or
// malformed is no site file, with why (the snapshot still goes as version 6, with C.EMPTY_SITE); it never stops
// a tick.
export function readSite(path: string): { site: SiteFile | null; why: string | null } {
  const b = readNoFollow(path, 1 << 20);
  if (typeof b === "string") return { site: null, why: `site.json is ${b}` };
  try { return { site: parseSite(JSON.parse(b.toString("utf8"))), why: null }; }
  catch (x) { return { site: null, why: x instanceof SyntaxError ? "site.json is not JSON" : `site.json: ${(x as Error).message}` }; }
}
// What root hands the uploader of the site file (the waiting file's `site` field), filtered here as the row texts
// are, by the exporter's own rules (which the exporter runs again): an offer only on a row sent whole with every
// choice label passing (offerFor), each settled answer's why kept or WHY_HELD (answerWhy), only the devices
// whose label passes (deviceLabelOk), and the pending enrollment as the link wrote it (a device id and six digits,
// nothing he wrote; parseSite checked its shape). Cain 0.30.0: the talk as the link sealed it, untouched: nothing in it
// reads without his devices' or the Pi's keys, so no word filter applies. `held` names each offer left off and how many
// devices, for root's report.
export function siteInput(site: SiteFile, rows: { message: string; t: { text: string; held: boolean; cut?: true } }[], policy: Policy):
  { site: SiteFile; held: string[]; devicesHeld: number } {
  const offers: SiteFile["offers"] = {}, held: string[] = [];
  for (const r of rows) {
    const o = offerFor(r.t, Object.hasOwn(site.offers, r.message) ? site.offers[r.message] : undefined, policy);
    if (o.offer) offers[r.message] = o.offer;
    else if (o.why) held.push(`message ${r.message}: offer left off: ${o.why}`);
  }
  const devices = site.devices.filter((x) => deviceLabelOk(x.label, policy));
  return {
    site: {
      v: 1, seq: site.seq, offers, answers: site.answers.map((a) => ({ ...a, why: answerWhy(a.why, policy).why })), devices,
      pending: site.pending ? { id: site.pending.id, code: site.pending.code } : null,
      talk: site.talk ?? null,
    },
    held, devicesHeld: site.devices.length - devices.length,
  };
}

// Cain 0.35.7: each row's words as the exporter judges them (the title, status, waits and done of its one line in the
// record's site file), as a digest under the row's stable digest. Root reads them itself from the pinned commit, never
// from the uploader's report. A row with no line or more than one has none, and a file that can't be read gives none.
export function rowTexts(text: string | null): C.Texts {
  const out: C.Texts = {}, twice = new Set<string>();
  try {
    for (const l of (text === null ? null : surfaceLines(text)) ?? []) {
      const k = rowIdPrint({ id: l.id, raw: l.raw });
      if (Object.hasOwn(out, k)) twice.add(k);
      out[k] = sha(JSON.stringify([l.title, l.status, l.waits, l.done])).slice(0, 16);
    }
  } catch { return {}; }
  for (const k of twice) delete out[k];
  return out;
}
// The open rows' stable digests in the record's PENDING.md at the pinned commit (the exporter's own reading), or null
// when its open table can't be read.
export function openPrints(text: string | null): Set<string> | null {
  if (text === null) return null;
  try { return new Set(openTable(text).rows.map(toOpenRow).map(rowIdPrint)); } catch { return null; }
}
// The link's card for a dry run, or with no id the retirement of the open one: root's own socket (link/http.ts
// /feed-dry), which Cain can't open. The link's status, or null when it didn't answer.
export const linkCard = (body: object) => linkPost("/feed-dry", body);
// Review round 1, point 5: a line for Cain goes through the link's own relay (/relay on root's socket), the one way
// the App's services queue lines, never a direct append by root here. True only when the link says it took it.
export const linkRelay = (text: string) => linkPost("/relay", { text }) === "ok";
export function linkPost(path: string, body: object, sock = process.env.CAIN_LINK_SOCK ?? "/run/cain/link.sock"): string | null {
  try {
    const p = Bun.spawnSync(["curl", "-q", "-sS", "-m", "20", "--noproxy", "*", "--unix-socket", sock, "-H", "Content-Type: application/json", "--data-binary", "@-", `http://link${path}`],
      { stdin: Buffer.from(JSON.stringify(body)), stdout: "pipe", stderr: "ignore", env: childEnv() });
    const st = (JSON.parse(p.stdout.toString()) as { status?: unknown }).status;
    return typeof st === "string" ? st : null;
  } catch { return null; }
}

export function makeFeed(e: Env) {
  const F = e.feed, [SU, SG] = e.surfaceIds;
  const p = (...a: string[]) => join(F, ...a);
  const keyFile = p("key", "surface.key"), mirror = p("mirror"), run = p("run");
  // Loaded under the lock, afresh on each tick (round 1, point 7).
  let st: State = { firstStart: e.now(), dry: {}, raised: {} };
  let rot: C.Rotation = {};
  const load = () => {
    st = readJson(p("state.json"), { firstStart: e.now(), dry: {}, raised: {} });
    rot = readJson(p("rotation.json"), {});
  };
  const said: string[] = [];
  const save = () => { writeAtomic(p("state.json"), JSON.stringify(st)); writeAtomic(p("rotation.json"), JSON.stringify(rot)); };
  // The watchdog's heartbeat (round 1, point 9): the status file's time, moved before each long step.
  const beat = () => { try { const t = new Date(); utimesSync(p("status.txt"), t, t); } catch { /* none yet */ } };
  // Each git call in look and pin may take its 2 minutes: the heartbeat moves before each (round 2, point 7).
  const g = (cwd: string, args: string[], token = "", extra: string[] = []) => (beat(), git(e, cwd, args, token, extra));
  // Cain 0.24.0: a heartbeat before every spawn of a tick.
  const notice = (...a: string[]) => (beat(), spawnAs([...e.notice, ...a], { env: noticeEnv() }).exitCode);

  // Alarms through root's notice.sh (design section 4): once per episode. Each kind has its own group
  // there (round 1, point 3), so dedup per kind never hides one another replaced.
  // `same` is what is compared (Cain 0.27.1): a notice whose counts drift while its cause stands (hourly retries
  // through one site outage) passes its cause alone, so one outage is one notice.
  // Review round 1 of 0.27.1: a notice not taken is owed, apart from the upload wait, and tried again on the retry
  // backoff (retryOwed) while uploads stay held; a later notice of the same kind replaces it, and one taken or
  // already told ends it.
  const raise = (kind: string, cause: string, same = cause) => {
    if (st.raised[kind] === same) { if (st.owed) delete st.owed[kind]; return; }
    const r = notice("tell", kind, cause);
    if (r === 0 || r === 1) { st.raised[kind] = same; if (st.owed) delete st.owed[kind]; }
    else { const o = st.owed?.[kind]; st.owed = { ...st.owed, [kind]: { cause, same, at: e.now(), n: o?.same === same ? o.n + 1 : 1 } }; }
    log(`raised ${kind}: ${cause}`);
  };
  const retryOwed = () => {
    for (const [k, o] of Object.entries(st.owed ?? {})) if (e.now() - o.at >= C.retryBackoff(o.n)) raise(k, o.cause, o.same);
  };
  const clear = (kind: string) => {
    if (st.owed) delete st.owed[kind];
    if (kind in st.raised && notice("clear", C.GROUPS[kind]) === 0) delete st.raised[kind];
  };
  // Cain 0.35.13: each row that can't be read is told to him, and to Cain, who keeps the list, by its item's id: once
  // each, and again only once it was readable between (back), a day after the last time at the soonest. The rows with
  // no id are told as one (C.NO_ID), by their lines, when a row stands that the last telling didn't cover (by the
  // rows' digests, so a row that only moves is not told again, and a new one is in the next day's line, never a line
  // of its own that day); with none left, the next one is new. What it says holds while uploads are held too:
  // the site leaves the rows out from its next update. One not taken is
  // tried again after 5 minutes, then further apart, to an hour (C.retryBackoff), and logged once; his and Cain's wait
  // apart. With no rows given, only what is owed.
  const tellUnread = (rows?: C.Unread[]) => {
    const now = e.now(), was = st.unread ?? {};
    if (rows) st.unread = { ...Object.fromEntries(Object.entries(was).filter(([, x]) => now - Math.max(x.told ?? 0, x.cain ?? 0) < C.DAY).map(([k, x]) => [k, { ...x, gone: true }])),
      ...Object.fromEntries(rows.map((r) => [r.key, { ...was[r.key], name: r.name, rows: r.rows, sigs: r.sigs, gone: false, ...(was[r.key]?.gone ? { back: now, seen: {} } : {}) }])) };
    for (const who of ["told", "cain"] as const) {
      const owed = st.unreadOwed?.[who];
      if (owed && now - owed.at < C.retryBackoff(owed.n)) continue;
      st.unreadOwed = { ...st.unreadOwed, [who]: undefined };
      const fresh = Object.values(st.unread ?? {}).filter((x) => !x.gone && (x.sigs ? C.unreadLate(x[who] ?? 0, now) && C.unreadNews(x, x.seen?.[who])
        : now - (x[who] ?? 0) >= C.DAY && (x.back ?? 1) > (x[who] ?? 0)));
      // 20 to a line, which notice.sh cuts at 400 characters.
      while (fresh.length) {
        const some = fresh.splice(0, 20), names = some.map((x) => x.name).join(", ");
        if (who === "told" ? notice("say", `Cain can't read ${names} on your list, so your site leaves ${some.reduce((a, x) => a + (x.rows ?? 1), 0) > 1 ? "them" : "it"} out from its next update until that is fixed.`, "quiet") !== 0
          : !(e.relay ?? linkRelay)(`His site leaves out what can't be read on his list: ${names}. Fix each in the record: its row in state/PENDING.md, its line in state/surface.md or its hold. The App tells him itself.`)) {
          st.unreadOwed[who] = { at: now, n: (owed?.n ?? 0) + 1 };
          if (!owed) log(`${who === "told" ? "he" : "Cain"} couldn't be told which rows can't be read: tried again after 5 minutes, then further apart, up to an hour`);
          break;
        }
        for (const x of some) x[who] = now, x.sigs && (x.seen = { ...x.seen, [who]: C.seenOf(x) });
      }
    }
  };
  // A good upload clears the failure groups, always (round 2, point 8: one raised outside st.raised too, the
  // lock failure's); surface-stale and surface-setup clear on their own evidence.
  const clearAll = () => {
    if (notice("clear", "surface") !== 0) return;
    for (const k of C.FAILURES) { delete st.raised[k]; if (st.owed) delete st.owed[k]; }
    lockTold.delete(F);
    rmSync(p("lock-told"), { force: true });
  };

  function layout() {
    dir(F, 0o711); dir(p("home"), 0o700); dir(p("old"), 0o700); dir(p("dry-run"), 0o700);
    dir(p("key"), 0o700, SU, SG); dir(p("uploader"), 0o700, SU, SG); dir(run, 0o750, 0, SG); dir(e.policy, 0o750, 0, SG);
    for (const f of ["private-terms.txt", "exporter.json", "added-terms.txt"]) {
      const q = join(e.policy, f);
      // Made once: an added terms file gone later is a failure to read, never an empty list (point 1).
      if (f === "added-terms.txt" && !st.addedMade) { if (!existsSync(q)) writeFileSync(q, ""); st.addedMade = true; }
      if (existsSync(q) && lstatSync(q).isFile()) { own(q, 0, SG); chmodSync(q, 0o640); }
    }
  }

  // The fresh key (section 1): made once, by the uploader, in its own folder; missing later is an alarm.
  function key(): string | null {
    if (!existsSync(keyFile)) {
      if (st.keyMade) return (raise("surface-off", "the signing key is missing"), null);
      const r = (beat(), side<{ code: number }>(e.asSurface, "export", { args: ["--keygen", p("key")] }, e));
      if (r?.code !== 0) return (said.push("couldn't make the signing key"), null);
      st.keyMade = true;
      log(`made the fresh signing key; its key-list line: ${readFileSync(p("key", "surface.pub.entry"), "utf8").trim()}`);
    }
    return readFileSync(p("key", "surface.pub.entry"), "utf8").trim();
  }

  // Phase A's capture (section 1 and the fact of this build): the old key file, read as the assistant.
  function oldKey(now: number): string | null {
    if (existsSync(p("old", "surface.key"))) return readFileSync(p("old", "surface.key"), "utf8");
    if (st.oldTried && now - st.oldTried < C.HOUR) return null;
    st.oldTried = now;
    const r = (beat(), spawnAs([...e.asCain, process.execPath, e.side, "read", e.oldKey.path]));
    const pem = r.exitCode === 0 ? Buffer.from(r.stdout.toString(), "base64").toString("utf8") : "";
    try {
      if (keyIdOf(pem) !== e.oldKey.id) throw new Error();
    } catch { return (said.push("the old key wasn't found as the listed one"), null); }
    writeAtomic(p("old", "surface.key"), pem);
    log("captured the old signing key, read as the assistant");
    return pem;
  }

  // Root's clone (section 3, point 15): ls-remote each minute, a fetch only when main moved, 5 minutes after errors.
  function look(o: Options, now: number) {
    if ((st.nextLook ?? 0) > now) return;
    if (!existsSync(join(mirror, "HEAD"))) {
      dir(mirror, 0o700);
      g(mirror, ["init", "-q", "--bare"]);
      g(mirror, ["config", "remote.origin.url", e.remote]);
      g(mirror, ["config", "remote.origin.pushurl", "invalid:no-push"]);
    }
    const remote = g(mirror, ["ls-remote", "origin", "refs/heads/main"], o.github)?.split(/\s/)[0];
    let ok = !!remote && /^[0-9a-f]{40}$/.test(remote);
    if (ok && remote !== g(mirror, ["rev-parse", "--verify", "-q", "refs/heads/main"]))
      ok = g(mirror, ["fetch", "-q", "--no-tags", "origin", "+refs/heads/main:refs/heads/main"], o.github) !== null;
    if (ok) st.fetchedAt = now;
    st.nextLook = C.nextLook(now, ok);
    // Point 8: surface-stale clears only once the local tip is GitHub's, as ls-remote just said.
    if (ok && "surface-stale" in st.raised && g(mirror, ["rev-parse", "--verify", "-q", "refs/heads/main"]) === remote)
      clear("surface-stale");
  }

  // One probe: "new" as the uploader with its own key, "old" here with the captured key.
  const probeWith = async (which: "new" | "old", want: C.Want, t: Tokens, old: string, now: number): Promise<C.Probe> => {
    beat();
    const answer = which === "old" ? await probe(old, t, e.fetch)
      : e.probeNew ? await e.probeNew(t) : (beat(), side<C.Answer>(e.asSurface, "probe", { tokens: t }, e)) ?? { from: "unknown" as const, status: 0 };
    if (answer.status === 200) raise("surface-rotation", "a probe was answered 200");
    return { at: now, answer, verdict: C.verdict(want, answer) };
  };

  // Points 3 to 10: the rotation, proven before any upload. Returns whether uploads may run.
  async function rotation(o: Options, entry: string | null, old: string | null, now: number): Promise<string | null> {
    if (!o.ok) return o.why ?? "options";
    if (!old) return "the old key isn't captured";
    if (!rot.a || rot.a.verdict !== "pass") {
      if (rot.a && now - rot.a.at < C.HOUR) return "the old key isn't checked live yet";
      rot.a = await probeWith("old", "fresh", o.tokens, old, now);
      if (rot.a.verdict !== "pass") return "the old key isn't checked live yet";
      log("Phase A passed: the old key is checked live");
    }
    if (!st.ready) { raise("surface-ready", "old key checked live"); st.ready = true; }
    const list = C.activeKeys(readFileSync(join(e.surface, "public-keys.txt"), "utf8"));
    if (!entry || list.length !== 1 || list[0] !== entry) return "the key list doesn't list the feed's key alone";
    const kid = entry.split(":")[0];
    if (C.bDue(rot, kid, o.hash, now) && now - (rot.bTried ?? 0) >= C.HOUR) {
      rot.bSince ??= now;
      rot.bTried = now;
      const b0 = await probeWith("new", "fresh", o.tokens, old, now), b1 = await probeWith("old", "refused", o.tokens, old, now);
      const pass = b0.verdict === "pass" && b1.verdict === "pass";
      const unknown = !pass && [b0, b1].every((b) => b.verdict !== "fail");
      if (!unknown || !rot.b || rot.b.key !== kid || rot.b.opts !== o.hash) rot.b = { at: now, key: kid, opts: o.hash, b0, b1, pass };
      if (pass) rot.bSince = undefined;
      else if (st.started && !unknown) raise("surface-rotation", "the rotation check failed after uploads started");
      log(`Phase B ${pass ? "passed" : unknown ? "unknown" : "failed"}: B0 ${b0.answer.status} ${b0.answer.from}, B1 ${b1.answer.status} ${b1.answer.from}`);
    }
    return C.bStands(rot, kid, o.hash, now) ? null : "the rotation isn't proven";
  }

  // The owner digest (section 5): his two files and the exporter's code, hashed file by file; the added
  // terms apart (they can only add to the filter: the exporter takes them as plain terms, --added-terms).
  // A reason instead when one can't be read; `added` marks the added terms file (it holds uploads at once).
  type Digests = { terms: Buffer; config: Buffer; added: Buffer; owner: string; addedHash: string; filter: string };
  function digests(): Digests | { why: string; added?: boolean } {
    const rd = (f: string, max: number) => readNoFollow(join(e.policy, f), max);
    const terms = rd("private-terms.txt", 1 << 20), config = rd("exporter.json", 1 << 20), added = rd("added-terms.txt", C.ADDED_MAX);
    if (typeof added === "string") return { why: `the added terms file is ${added}`, added: true };
    if (typeof terms === "string" || typeof config === "string") return { why: "the owner's filter files aren't there" };
    const code = treeHash(e.surface);
    const words = wordListHash(e.surface);
    if (!code || !words) return { why: "the exporter's code can't be read" };
    return { terms, config, added, owner: sha(`${code}\0${sha(terms)}\0${sha(config)}`).slice(0, 16), addedHash: sha(added).slice(0, 16),
      filter: sha(`${words}\0${sha(terms)}\0${sha(config)}`).slice(0, 16) };
  }

  // The assistant's proposals (section 7, point 14): read as him, validated, only ever added. Point 1: the
  // whole file replaced at once, and a merge that would pass the cap refused.
  function mergeTerms(d: Digests) {
    const r = (beat(), spawnAs([...e.asCain, process.execPath, e.side, "read", e.pending]));
    if (r.exitCode !== 0) return;
    const have = new Set(`${d.terms}\n${d.added}`.split("\n").map((t) => t.trim().toLowerCase()));
    const { add, bad } = C.proposedTerms(Buffer.from(r.stdout.toString(), "base64").toString("utf8"), have);
    if (bad.length && st.raised["terms-bad"] !== bad.join()) { log(`ignored proposed terms at lines ${bad.join(", ")}`); st.raised["terms-bad"] = bad.join(); }
    if (!add.length) return;
    const text = d.added.toString("utf8").replace(/\n*$/, d.added.length ? "\n" : "") + add.join("\n") + "\n";
    if (Buffer.byteLength(text) > C.ADDED_MAX) return void said.push("proposed terms refused: the added terms file would pass its cap");
    writeAtomic(join(e.policy, "added-terms.txt"), text, 0o640, SG);
    log(`added ${add.length} proposed term(s)`);
  }

  // Point 1 and 2: the commit and the effective policy bytes pinned in the run folder, read by the uploader.
  function pin(commit: string, d: Digests) {
    const rec = join(run, "record"), pol = join(run, "policy");
    for (const x of [rec, pol]) rmSync(x, { recursive: true, force: true });
    if (g(run, ["clone", "-q", "--no-local", "--no-checkout", "--no-tags", "--template=", "--", mirror, rec], "", ["-c", "protocol.file.allow=always"]) === null)
      throw new Error("the run copy couldn't be made");
    const gr = (a: string[]) => { if (g(rec, a) === null) throw new Error(`git ${a[0]} failed in the run copy`); };
    for (const ref of ["refs/heads/pinned", "refs/heads/main", "refs/remotes/pin/pinned"]) gr(["update-ref", ref, commit]);
    gr(["remote", "remove", "origin"]);
    for (const [k, v] of [["remote.pin.url", rec], ["remote.pin.fetch", "+refs/heads/pinned:refs/remotes/pin/pinned"], ["branch.main.remote", "pin"],
      ["branch.main.merge", "refs/heads/pinned"], ["gc.auto", "0"], ["maintenance.auto", "false"], ["fetch.writeCommitGraph", "false"], ["core.hooksPath", "/dev/null"]]) gr(["config", k, v]);
    gr(["symbolic-ref", "HEAD", "refs/heads/main"]);
    gr(["reset", "-q", "--hard", commit]);
    mkdirSync(pol);
    writeFileSync(join(pol, "private-terms.txt"), d.terms);
    writeFileSync(join(pol, "added-terms.txt"), d.added);
    writeFileSync(join(pol, "exporter.json"), d.config);
    const pg = (a: string[]) => { if (g(pol, a) === null) throw new Error("the policy copy couldn't be committed"); };
    pg(["init", "-q"]); pg(["add", "-A"]); pg(["-c", "user.name=feed", "-c", "user.email=feed@localhost", "commit", "-qm", "policy"]);
    treeMode(rec, SG, 0o750, 0o640); treeMode(pol, SG, 0o750, 0o640);
    writeFileSync(join(rec, ".git", "FETCH_HEAD"), "");
    own(join(rec, ".git", "FETCH_HEAD"), SU, SG); chmodSync(join(rec, ".git", "FETCH_HEAD"), 0o600);
  }

  // Cain 0.27.0: the pinned rows of what waits on his tap (run/waiting.json), when there are any to send; and the
  // overdue promises beside them, in a file of their own (run/overdue.json), once the Worker reads version 8.
  let waitingPinned = false, overduePinned = false;
  const base = (reset = false) => ["--record", join(run, "record"), "--private-terms", join(run, "policy", "private-terms.txt"),
    "--added-terms", join(run, "policy", "added-terms.txt"), "--config", join(run, "policy", "exporter.json"), "--key", keyFile, "--unattended",
    ...(reset ? ["--history-reset"] : []), ...(waitingPinned ? ["--waiting", join(run, "waiting.json")] : []),
    ...(overduePinned ? ["--overdue", join(run, "overdue.json")] : [])];

  // What waits on his tap (Cain 0.27.0): the link's open asks and cards with buttons, from its own records,
  // read only (feed/core.ts waitingOf, each copy checked strictly and whole by linkRead). A usable read with no
  // DM in it (and none seen before) has nothing to send, and the snapshot stays version 4. Round 2 of review,
  // point 1: records that can't be used (neither copy usable) give `bad` whatever was read before, an upgrade
  // or a fresh start included: nothing new goes up, so the site keeps whatever it last showed (its own age bar
  // says how old), and no rows are kept or republished here. Point 2: the highest saveGen used is kept in
  // st.live.gen, and a read whose only usable copy is below it is `bad` too (behind), so an older copy never
  // brings back rows the page already moved past. `older` says the other copy was set aside though it looked
  // newer. The full texts never leave root: each is filtered here (filterText) and only the excerpt that
  // passed, or null for the generic line, goes in the file the uploader reads; `held` lists the rest for root's
  // own report. Cain 0.28.0: the link's site file goes in that file too (its `site` field), filtered here the
  // same way (siteInput); `offersHeld` lists each offer left off, for root's report. Its seq and a digest of its
  // answers, devices and pending enrollment are in the key (C.liveKey), so a settled answer, a new device or a
  // new enrollment makes an upload due. Review round 2: the `site` field always goes, C.EMPTY_SITE when the
  // site file is missing or malformed, so the snapshot is version 6 whenever rows go up and never falls back to
  // a version 5 the Worker would refuse at a stored version 6's revision.
  function waiting(now: number, d: Digests): { key: string; file: string | null; records?: string; overdue?: C.Late[] | null; bad?: string; older?: string; held: string[]; offersHeld?: string[] } {
    const rd = (f: string) => { const b = readNoFollow(f, 8 << 20); return typeof b === "string" ? null : b.toString("utf8"); };
    const r = C.linkRead(rd(e.link), rd(`${e.link}.2`));
    const hold = (why: string) => ({ key: st.live?.key ?? "none", file: null, bad: why, held: [] });
    if (r.state === null) return hold(`${C.LINK_UNREADABLE} (${r.why})`);
    if (st.live?.gen !== undefined && r.gen < st.live.gen) return hold(`${C.LINK_UNREADABLE}: ${C.LINK_BEHIND} (save ${r.gen}, ${st.live.gen} used${r.older ? `; ${r.older}` : ""})`);
    const older = r.older ? `the link's newer copy was set aside (${r.older}), so its other copy (save ${r.gen}) was used` : undefined;
    const w = C.waitingOf(r.state, now, st.live?.dm);
    // Cain 0.28.0: the link's site file, when there is a usable one (readSite); its trouble is logged once.
    const sr = readSite(e.site ?? join(dirname(e.link), "site.json"));
    // Review round 3: version 6 only once the link has seen the Worker take answers (its site-live file). Before
    // that the Worker may be the one before it, which refuses version 6, and nothing of version 6 is stored, so
    // version 5 is safe. From then on, always version 6 (C.EMPTY_SITE when the site file is missing or malformed).
    const siteDir = dirname(e.site ?? join(dirname(e.link), "site.json"));
    const live = existsSync(join(siteDir, "site-live"));
    if (sr.why !== (st.siteWhy ?? null)) { if (sr.why) log(`no answer offers on the site: ${sr.why}`); else log("the link's site file is read again"); }
    st.siteWhy = sr.why ?? undefined;
    // Fix round 2 of 0.27.6: the key holds what the exporter's reader will be given for these records. Fix round 1 of
    // 0.28.2: that is root's own projection of them (C.recordsProjection), so a kind that changes uploads again.
    const liveKey = C.liveKey(w, live ? sr.site ?? C.EMPTY_SITE : null, w ? JSON.stringify(C.recordsProjection(r.state, now)) : undefined);
    // Snapshot version 8 only once the link has seen the Worker read it (its overdue-live file): the overdue promises
    // go beside the rows, null included, and the exporter then adds them and what is put off. They join the key, so a
    // promise that falls due, is kept or grows a day older uploads on the next tick.
    const late = live && existsSync(join(siteDir, "overdue-live")) ? { overdue: C.lateOf(rd(e.keeper ?? "/data/record-holds.json"), now) } : {};
    const key = w && "overdue" in late ? sha(`${liveKey}\0${JSON.stringify(late.overdue)}`) : liveKey;
    if (!w) return { key, file: null, held: [], ...(older ? { older } : {}) };
    if (st.live?.key !== key || st.live.dm !== w.dm) st.live = { key, n: C.nextLive(st.live?.n, now), dm: w.dm, gen: st.live?.gen };
    st.live.gen = Math.max(st.live.gen ?? 0, r.gen);
    const policy = livePolicy(d, filterEnv());
    const check = policy ? (text: string | null, title?: "first-line") => waitingText(text, policy, title) : liveFilter(d, filterEnv());
    const held: string[] = [];
    const checked = w.rows.map((x) => ({ x, t: check(x.text, x.title) }));
    // A notice row goes with no text and no kind: the exporter reads its kind from the link's own records (fix round of 0.27.6).
    const rows = checked.map(({ x, t }) => {
      if (x.notice) return { message: x.message, text: null, posted: x.posted, item: x.item };
      if (t.held) held.push(`message ${x.message}: ${t.why ?? "held"}: ${x.text === null ? "(no text)" : JSON.stringify(x.text.replace(/\s+/g, " ").trim().slice(0, 600))}`);
      return { message: x.message, text: t.held ? null : t.text, posted: x.posted, item: x.item };
    });
    // With no policy every text is held, so nothing of the site file goes either but the pending enrollment
    // and the sealed talk (no words of either can be read there).
    let site: SiteFile = { ...C.EMPTY_SITE, pending: sr.site?.pending ?? null, talk: sr.site?.talk ?? null }, offersHeld: string[] = [];
    if (sr.site && policy) {
      const s = siteInput(sr.site, checked.map(({ x, t }) => ({ message: x.message, t })), policy);
      site = s.site;
      offersHeld = s.held;
      if (s.devicesHeld !== (st.devicesHeld ?? 0)) log(`${s.devicesHeld} enrolled device(s) left off the site for their label`);
      st.devicesHeld = s.devicesHeld;
    }
    // Cain 0.28.2: and root's copy of the link's records, for the exporter's reader (export/link-records.ts), from the
    // very copy these rows came from. Fix round 1: both name one fresh run id, which the reader checks, so a copy left
    // from another run never speaks for these rows.
    const runId = randomBytes(16).toString("hex");
    return { key, file: JSON.stringify({ live: st.live.n, dm: w.dm, run: runId, rows, ...(live ? { site } : {}) }), records: C.recordsCopy(r.state, w.dm, now, runId),
      ...late, held, offersHeld: live ? offersHeld : [], ...(older ? { older } : {}) };
  }
  // The exporter's rules for live text, on the policy root pinned for this run and the exporter run's own
  // environment (liveFilter).
  const filterEnv = () => exporterEnv(undefined, join(e.feed, "uploader"));
  const filterText = (d: Digests) => liveFilter(d, filterEnv());
  // The uploader's input of live rows lasts one tick: removed before the tick and after it, whatever it
  // ended in (an upload, a failure, a skip), so no copy outlives the run that read it.
  // Cain 0.28.2: root's copy of the link's records (C.recordsCopy) goes and comes with it, at the path the exporter's
  // signing path reads (export/link-records.ts LINK_RECORDS: this run folder's link-records.json), 0640 root:surface.
  const unpinWaiting = () => { waitingPinned = overduePinned = false; for (const f of ["waiting.json", "overdue.json"]) rmSync(join(run, f), { force: true }); rmSync(join(run, C.RECORDS_COPY), { force: true }); };
  // Fix round 1: the copy is written in its own try. A failure takes away whatever of it was written, says so in root's
  // report (recordsWhy), and the waiting file still goes: its rows then show the generic line, and the upload goes on.
  let recordsWhy: string | null = null;
  const pinWaiting = (file: string, records?: string, overdue?: C.Late[] | null) => {
    recordsWhy = null;
    if (records !== undefined) {
      try { writeAtomic(join(run, C.RECORDS_COPY), records, 0o640, SG); }
      catch (x) {
        recordsWhy = (x as Error).message;
        for (const p of [join(run, C.RECORDS_COPY), join(run, `${C.RECORDS_COPY}.tmp`)]) { try { rmSync(p, { force: true }); } catch { /* the reader refuses what is left */ } }
        log(`root's copy of the link's records wasn't written (${recordsWhy}): held rows show the generic line this run`);
      }
    }
    // Its own try: the exporter reads a missing file as not known (null), and the snapshot keeps its version.
    if (overdue !== undefined) {
      try { writeAtomic(join(run, "overdue.json"), C.overdueFile(overdue), 0o640, SG); }
      catch (x) { log(`the overdue promises weren't written (${(x as Error).message}): not known this run`); }
    }
    writeAtomic(join(run, "waiting.json"), file, 0o640, SG); waitingPinned = true;
    overduePinned = overdue !== undefined;   // only beside the rows: the exporter takes --overdue with --waiting alone
  };
  // The check (the dry run): counts, the approval of the exact bytes, and the report root keeps. Point 5:
  // the same reset flag as the put that follows, so the bytes approved are the bytes put.
  // Review round 1, point 3: a row that was on his site at the last upload and has lost its line still counts as left
  // out (C.lineRows, C.lostRows).
  // Round 3, point 2: `ref`, the rows up in the dry run he approved, stands in for the rows on his site while those are
  // unknown, so a row up then that has lost its line since still counts.
  function check(reset = false, ref: Set<string> | null = null) {
    const report = p("key", "report.txt");
    const r = (beat(), side<{ code: number; err: string }>(e.asSurface, "export", { args: [...base(reset), "--dry-run", "--report", report] }, e));
    const text = existsSync(report) ? readFileSync(report) : Buffer.from("");
    // Cain 0.35.13: the rows that can't be read come out of the counts, into their own; a report without them counts nothing.
    const list = readNoFollow(join(run, "record", "state", "PENDING.md"), 8 << 20);
    // With the pinned list itself unread no row can be told from another, so the check counts nothing.
    if (typeof list === "string") log(`the run's copy of the list couldn't be read (${list}): nothing is uploaded`);
    const bad = typeof list === "string" ? null : C.unreadOf(text.toString("utf8"), list.toString("utf8"));
    const all = r && bad ? C.readable(C.countsOf(r.err), bad.length) : null;
    if (all) tellUnread(bad!);
    rmSync(report, { force: true });
    const counts = r ? C.lineRows(all, r.err, C.lostRows(onSite() ?? ref, C.rowsOf(text.toString("utf8")))) : null, approval = r ? C.approvalOf(r.err) : null;
    // The id names the counts too (round 2, point 4): the same report with more rows up only through the
    // vocabulary is another dry run, for the owner to turn on again.
    return { code: r?.code ?? 99, counts, approval, prints: C.printsOf(text.toString("utf8")), rows: C.rowsOf(text.toString("utf8")), id: sha(Buffer.concat([Buffer.from(`${JSON.stringify(counts)}\0`), text])).slice(0, 16), text, err: r?.err ?? "" };
  }
  // `again`: the same filter run again because the approved dry run predates row digests (Cain 0.24.0).
  function dryLine(c: ReturnType<typeof check>, owner: string, now: number, again: boolean, texts: C.Texts) {
    const pass = c.code === 0 && !!c.counts && !!c.approval && !!c.prints && c.counts.rowsIn > 0 && c.counts.up > 0;
    // Round 3, point 2: while the rows on his site are unknown, the count saved leaves out every row with no line, so
    // none of them is slack for a row that turns private before his tap.
    const sure = onSite() !== null, nc = c.counts && !sure ? saved(c) : c.counts;
    st.dry[c.id] = { owner, pass, g: gen(), left: nc ? C.leftOf(nc) : 0, vocab: c.counts?.vocab ?? 0, prints: c.prints ?? undefined, at: now, basis: C.BASIS,
      unread: c.counts?.unread,
      w: Object.fromEntries((c.rows?.held ?? []).filter((x) => texts[x]).map((x) => [x, texts[x]])) };
    writeAtomic(p("dry-run", `${c.id}.txt`), c.text.toString("utf8"));
    // 0.35.8 review round 1, point 5: the card takes word alone (the link works other out); the notice keeps its words.
    // Cain 0.35.13: both count the rows that can't be read too, among the other reasons.
    const n = C.readable(c.counts, -(c.counts?.unread ?? 0)), six = pass && n ? [n.rowsIn, n.term, n.word, n.up, n.vocab, n.allow] : undefined;
    st.dry[c.id].n = six;
    // Review round 1, point 4: a newer dry run that failed leaves no older one to turn on.
    if (!six) retireCard("replaced");
    // Cain 0.35.7: his card with its one button is the ask; the plain notice goes only when the link didn't take it.
    if (six && askCard(c.id, six, st.dry[c.id].g!, false)) return pass;
    raise("surface-dryrun", six && n ? `${c.id} ${[n.rowsIn, n.term, n.word + n.other, n.up, n.vocab, n.allow].join(" ")}${again ? " again" : ""}`
      : `failed ${c.code !== 0 ? `exit ${c.code}` : !n ? "no counts" : !c.prints && c.approval ? "no row digests" : "nothing to upload"}`);
    return pass;
  }
  // The run he may turn on is root's pending file, written before the card is asked for: the link turns on nothing else.
  // Round 3, point 1: the file names the run's token and its dry run id; the card carries only the token.
  const gen = () => randomBytes(8).toString("hex");
  // 0.35.8 review round 2, point 4: mixed, numbers read from a notice from before 0.35.8, whose third count is word and
  // other together: the card says so instead of claiming none for words.
  function askCard(id: string, n: number[] | undefined, g: string, mixed: boolean): boolean {
    if (!n) return false;
    try { writeAtomic(p("pending"), `${g} ${id}\n`); } catch { return false; }
    const r = (beat(), (e.card ?? linkCard)({ id: g, n, ...(mixed ? { mixed } : {}) }));
    if (r === "posted" || r === "open") { st.card = g; st.cardOff = undefined; }
    return st.card === g;
  }
  // Review round 1, point 4: only the newest filter run can be turned on. When nothing waits on his tap any more (an
  // upload: "back"), or the run his card is for is no longer the newest (a newer filter, a newer dry run that failed:
  // "replaced"), the pending id goes first, so a tap on it writes nothing; then the card's button comes off, in words
  // that say why, tried each tick until the link takes it.
  function retireCard(why: "replaced" | "back") {
    rmSync(p("pending"), { force: true });
    if (!st.card && !st.cardOff) return;
    st.cardOff = st.cardOff === "replaced" ? "replaced" : why;
    if ((beat(), (e.card ?? linkCard)({ retire: st.cardOff })) !== null) { st.card = undefined; st.cardOff = undefined; }
  }
  // The pending id, when it names the newest dry run since the last upload, under any filter (C.standingDry); otherwise it is retired.
  // 0.35.8 review round 2, point 2: only a pending file confirmed gone, or a stale token read whole, retires the card; a
  // file there that can't be read keeps pending and the card, logged once, and is read again next tick.
  function pendingCheck(owner: string) {
    let gone = false;
    try { lstatSync(p("pending")); } catch (x) { gone = (x as NodeJS.ErrnoException).code === "ENOENT"; }
    const raw = gone ? "" : readNoFollow(p("pending"), 64), m = typeof raw === "string" ? null : /^([0-9a-f]{16}) ([0-9a-f]{16})$/.exec(raw.toString().trim());
    if (gone) { st.pendErr = undefined; if (st.card || st.cardOff) retireCard(st.cardOff ?? "replaced"); return; }
    if (!m) { if (!st.pendErr) log(`the pending file couldn't be read (${typeof raw === "string" ? raw : "not a token and an id"}): the card stays, read again next tick`); st.pendErr = true; return; }
    st.pendErr = undefined;
    const [, g, id] = m;
    if (C.standingDry(st.dry, owner, st.last?.at ?? 0)?.[0] !== id || st.dry[id].g !== g) { log(`the dry run ${id} his card was for is no longer the newest: its card comes off`); retireCard("replaced"); }
  }
  // Point 3: the rows on his site, the last upload's rows up. A last upload from before 0.35.7 kept none: they are read
  // from its report (left-out.txt), when that report is the one the upload sent (its held rows are the upload's).
  function onSite(): Set<string> | null {
    const l = st.last;
    if (!l) return new Set();
    if (l.upRows) return new Set(l.upRows);
    try {
      const r = C.rowsOf(readFileSync(p("left-out.txt"), "utf8"));
      const same = (a: string[], b: string[]) => a.length === b.length && [...a].sort().every((x, i) => x === [...b].sort()[i]);
      return r && l.held && same(r.held, l.held) ? new Set(r.up) : null;
    } catch { return null; }
  }
  // Point 2: the rows left out the stop check counts against, on this version's basis: the dry run's (its report by its
  // id when it was made before), or the last upload's; null when it can't be worked out.
  const dryRows = (id: string | undefined) => { if (!id || !/^[0-9a-f]{16}$/.test(id)) return null; try { return C.rowsOf(readFileSync(p("dry-run", `${id}.txt`), "utf8")); } catch { return null; } };
  const dryHeld = (id: string | undefined) => dryRows(id)?.held ?? null;
  const dryUp = (id: string) => { const u = dryRows(id)?.up; return u ? new Set(u) : null; };
  // 0.35.8 review round 2, point 3: the count of rows left out to keep. An exporter from before 0.35.8 gives no digests of
  // its rows with no line, so none of them can be told never on the site: they are counted in, said in one log line.
  function saved(c: { counts: C.Counts | null; err: string; rows: { noLine?: string[] } | null }): C.Counts | null {
    const all = C.readable(C.countsOf(c.err), c.counts?.unread), out = C.lineRows(all, c.err, 0) ?? c.counts;
    if (c.rows?.noLine || !all || out === all) return out;
    log("the exporter's report gives no digests of its rows with no line (an exporter from before 0.35.8): they are counted as left out");
    return all;
  }
  // 0.35.8 review round 2, point 1: the way back by hand writes the dry run's id alone. Written after the pending file and
  // naming the run it waits on, it is that run's tap: root binds it to the run's token, as the link's tap writes it.
  function byHand() {
    const en = readNoFollow(p("enabled"), 64), pd = readNoFollow(p("pending"), 64);
    if (typeof en === "string" || typeof pd === "string") return;
    const id = en.toString().trim(), [g, pid] = pd.toString().trim().split(" ");
    try {
      if (!/^[0-9a-f]{16}$/.test(id) || id !== pid || lstatSync(p("enabled")).mtimeMs < lstatSync(p("pending")).mtimeMs) return;
      writeAtomic(p("enabled"), `${id} ${g}\n`, 0o644);
      log(`the dry run ${id} was turned on from the command at the Pi`);
    } catch (x) { log(`the enabled file written at the Pi couldn't be bound to its run: ${(x as Error).message}`); }
  }
  const lastLeft = () => (st.last ? C.leftBase(st.last, st.last.held) : null);
  const baseOf = (a: Dry, id: string | undefined) => (a.at > (st.last?.at ?? 0) ? C.leftBase(a, dryHeld(id)) : lastLeft());
  // Point 4: a blocked prerequisite alarms once it has stood its grace, and clears once it is gone. Round 2,
  // point 3: `since` stands from the first blocked tick until a tick passes every prerequisite; only `why`
  // changes, and the alarm goes once for the episode.
  let setupWait = false;
  const blocked = (why: string, now: number) => {
    setupWait = true;
    st.setup = { why, since: st.setup?.since ?? now };
    // Cain 0.24.0: raised again when its cause changes (raise sends nothing for the same cause).
    if (now - st.setup.since >= C.SETUP_GRACE) raise("surface-setup", why);
    return why;
  };
  const unblock = () => { if (st.setup) { st.setup = undefined; clear("surface-setup"); } };

  async function tick(): Promise<string> {
    const now = e.now();
    layout();
    tellUnread();
    const o = readOptions(e);
    const entry = key(), old = oldKey(now);
    if (o.github) look(o, now);
    const stop = await rotation(o, entry, old, now);
    const alarm = C.rotationAlarm({ firstStart: st.firstStart, optsOk: o.ok, expires: o.expires, aPassed: rot.a?.verdict === "pass", bFailedSince: rot.bSince }, now);
    if (alarm) raise("surface-rotation", alarm);
    if (now - (st.fetchedAt ?? st.firstStart) >= C.DAY) raise("surface-stale", "no fetch of the record for a day");
    if (stop === "the key list doesn't list the feed's key alone") return blocked(stop, now);
    if (stop) return stop;
    const tip = g(mirror, ["rev-parse", "--verify", "-q", "refs/heads/main"]);
    if (!tip) return blocked("no record yet", now);
    const d = digests();
    if ("why" in d) {
      if (!d.added) return blocked(d.why, now);
      raise("surface-off", d.why);
      return `held: ${d.why}`;
    }
    unblock();
    mergeTerms(d);
    const d2 = digests();
    if ("why" in d2) return (raise("surface-off", d2.why), `held: ${d2.why}`);
    byHand();
    const en = readNoFollow(p("enabled"), 64), last = st.last, enabled = typeof en === "string" ? "" : en.toString().trim();
    // 0.35.8 review round 2, point 1: enabled is `<dry run id> <its run's token>`, so a later run of the same report (a
    // new token) needs a new tap. An id alone is an approval from before 0.35.8: it stands for a dry run that never had a
    // token (before 0.35.7), or as the one already in force at the last upload, with no run of that report since.
    const [enId = "", enG] = enabled.split(" ");
    pendingCheck(d2.owner);
    // Cain 0.29.1, review round 1: a carry rests on the enabled file, the filter and the added terms as they stood. A
    // tick that sees any of them empty, unreadable or moved ends the carry and the last upload as a carry source, for
    // good (saved with this tick's state): putting the old value back brings neither back.
    const live0 = { enabled, filter: d2.filter, added: d2.addedHash, owner: d2.owner };
    if (st.carry && C.carryStands(st.carry, live0) === "end") { log(`the carried approval ${st.carry.enabled} ended: the enabled file, the filter or the added terms moved`); st.carry = undefined; }
    if (C.endsCarry(last, live0)) last!.noCarry = true;
    const gone = !!last && g(mirror, ["merge-base", "--is-ancestor", last.commit, tip]) === null;
    // Point 6: no rename detection, paths NUL-delimited, and a diff that fails counts as a change.
    const diff = () => {
      const out = g(mirror, ["diff", "--no-renames", "-z", "--name-only", last!.commit, tip]);
      if (out === null) return (log("the diff since the last upload failed: counted as a change"), true);
      return C.touches(out.split("\0"));
    };
    const live = waiting(now, d2);
    // The link's records unusable (or behind one already used): nothing goes up (the site keeps what it last
    // showed), status.txt says so from the first such tick, naming the first failing record and field (round 2
    // of review, point 4), and the alarm comes once it has lasted LINK_GRACE. Point 5: the held tick still
    // beats, and its status is written as every tick's is. A usable read clears that alarm; whatever changed
    // meanwhile is due by the usual rules.
    if (live.bad) {
      beat();
      st.linkBad = { since: st.linkBad?.since ?? now };
      said.push(live.bad);
      if (now - st.linkBad.since >= C.LINK_GRACE) raise("surface-off", live.bad);
      return "held: the link's records can't be read";
    }
    if (live.older) said.push(live.older);
    if (st.linkBad) {
      st.linkBad = undefined;
      if (st.owed?.["surface-off"]?.cause.startsWith(C.LINK_UNREADABLE)) delete st.owed["surface-off"];
      if (st.raised["surface-off"]?.startsWith(C.LINK_UNREADABLE)) clear("surface-off");
    }
    // Cain 0.27.0: an ask posted, answered or expired, or a card's buttons coming off, is a change too.
    const due = !last || gone || last.owner !== d2.owner || last.added !== d2.addedHash || last.waiting !== live.key || (last.commit !== tip && diff());
    if (!due) return "up to date";
    const fl = st.dry[enId], flag = fl && (enG ? fl.g === enG : !fl.g || (enabled === last?.enabled && fl.at <= (last?.at ?? 0))) ? fl : undefined;
    // Cain 0.24.0: an approval from before row digests (0.21.0: none, or no vocabulary count either) runs the
    // dry run once again, for the owner to turn on.
    const stale = !!flag && flag.pass && flag.owner === d2.owner && !flag.prints;
    const enabledOk = !!flag && flag.pass && flag.owner === d2.owner && !!flag.prints;
    // Cain 0.29.1: the approval in force, the owner's own or one carried to this exporter (C.mayCarry), checked against
    // all its inputs on every use (above, C.carryStands).
    const cf = st.carry && C.carryStands(st.carry, live0) === "ok" ? st.carry.dry : undefined;
    if (enabledOk && st.carry) st.carry = undefined;
    let appr: Dry | undefined = enabledOk ? flag : cf && cf.pass && cf.prints ? cf : undefined;
    // Review round 1, point 2: an approval whose count of rows left out can't be set against one made now (made before
    // 0.35.7, with no report to work it out again from) waits on a fresh dry run, as one from before row digests does.
    const apprId = appr === flag ? enId : st.carry?.id;
    const recount = !!appr && baseOf(appr, apprId) === null;
    if (recount) { said.push("the approved count of rows left out was made before 0.35.7: a fresh dry run"); appr = undefined; }
    // Round 2 of review, point 6: a change in the live rows is a change for the waits too, so it retries at once.
    const k = [d2.owner, d2.addedHash, enabled, live.key];
    // Cain 0.27.1: no wait is a day. A refused check waits only for the record to change (the same record is refused
    // the same way); a failed run copy or upload retries after a short doubling backoff. A wait saved by an older
    // version (no kind) never holds, so the first tick after install checks again.
    const w = st.wait;
    // Review round 1 of 0.27.1: a held tick still tries an owed notice again, on its own backoff, uploading nothing.
    if (w?.kind === "change" && w.key === [tip, ...k].join()) return (retryOwed(), "waiting after a refusal");
    if (w?.kind === "retry" && w.key === k.join() && now - w.at < C.retryBackoff(w.n ?? 1)) return (retryOwed(), "the last try failed; it retries soon");
    const retry = () => { st.wait = { key: k.join(), at: now, kind: "retry", n: w?.kind === "retry" && w.key === k.join() ? (w.n ?? 1) + 1 : 1 }; };
    // Only a dry run with row digests holds here: one from before them (0.23.0 and earlier) is run again below,
    // and counting it would block that rerun for good.
    // An approval being recounted is never the run asked for again: a fresh dry run is.
    const waits = appr ? null : C.standingDry(recount ? Object.fromEntries(Object.entries(st.dry).filter(([x]) => x !== apprId)) : st.dry, d2.owner, st.last?.at ?? 0);
    if (waits) {
      // Cain 0.35.7: asked each tick while it waits (the link posts only when none is up, so a card it lost comes
      // again), for a dry run from before this version too.
      askCard(waits[0], waits[1].n ?? C.dryNumbers(st.raised["surface-dryrun"] ?? st.owed?.["surface-dryrun"]?.cause, waits[0]), waits[1].g ??= gen(), !waits[1].n);
      return "uploads are off until the owner enables the dry run";
    }
    // Point 4: a failed dry run runs again on the next relevant change, or after its backoff.
    const dk = [tip, d2.owner, d2.addedHash, live.key].join();
    if (!appr && st.dryFail?.key === dk && now - st.dryFail.at < C.dryBackoff(st.dryFail.n)) return "the dry run failed; it runs again later";
    beat();
    try {
      pin(tip, d2);
      unpinWaiting();
      // Nothing to pin leaves no waiting.json behind; what is pinned is filtered rows only.
      if (live.file !== null) pinWaiting(live.file, live.records, live.overdue);
    } catch (x) { raise("surface-off", `${(x as Error).message}; ${C.SOON}`, C.RETRYING); retry(); return "the run copy failed"; }
    const open = openPrints(g(mirror, ["show", `${tip}:state/PENDING.md`]));
    const seen = appr && appr === flag && appr.at > (last?.at ?? 0) ? dryUp(enId) : null;
    const c = check(gone, seen), texts = rowTexts(g(mirror, ["show", `${tip}:${SURFACE_FILE}`]));
    // Round 2 of review: the texts root held, with their rule, in root's own report (never the uploader's).
    if (live.held.length) c.text = Buffer.concat([c.text, Buffer.from(`\nlive texts held by the feed (each sent only as the generic line, with its link):\n${live.held.join("\n")}\n`)]);
    if (recordsWhy) c.text = Buffer.concat([c.text, Buffer.from(`\nroot's copy of the link's records wasn't written (${recordsWhy}): each held row shows the generic line\n`)]);
    if (live.offersHeld?.length) c.text = Buffer.concat([c.text, Buffer.from(`\nanswer offers left off by the feed (each row shown without its buttons):\n${live.offersHeld.join("\n")}\n`)]);
    // Cain 0.29.1: only the exporter's code moved since the last upload (the same filter, added terms and enabled
    // file): the approval carries when this check passes, the gate holds against the last upload, and rows up grow
    // no faster than rows in (C.carryHolds). Otherwise the dry run ask goes out as before.
    // Review round 1, point 4: the candidate carry stays local to this tick and is kept only in the write that records a
    // successful upload; a failed upload leaves the state as it was, so a retry runs this whole check again against the
    // last successful upload with the inputs as they are then.
    const may = !appr && C.mayCarry(last, live0, gone);
    const ll = may ? lastLeft() : null;
    const held = may ? (c.code === 0 && c.counts && c.approval && c.prints ? (ll === null ? "the last upload's count of rows left out was made before 0.35.7 and can't be worked out again"
      : C.carryHolds(c.counts, c.prints, { ...last!, left: ll }, c.rows)) : "the check failed") : null;
    let cand: C.Carry & { dry: Dry } | undefined;
    if (may && held === null) {
      cand = { enabled, owner: d2.owner, id: c.id, filter: d2.filter, added: d2.addedHash,
        dry: { owner: d2.owner, pass: true, left: C.leftOf(c.counts!), vocab: c.counts!.vocab, prints: c.prints!, at: now, carried: enabled, basis: C.BASIS } };
      appr = cand.dry;
      log(`the approval ${enabled} may carry to the new exporter (filter unchanged): ${c.counts!.rowsIn} rows in, ${C.leftOf(c.counts!)} left out, ${c.counts!.up} up`);
    } else if (may) log(`the approval didn't carry to the new exporter: ${held}`);
    // Review round 2: every upload under a carry, the one that makes it and every later one, is checked against the
    // baseline; a refusal ends the carry and the dry run ask goes out.
    // Cain 0.35.7: by its words (C.baseRefuses), read by root from the pinned commit. Only a carry that uploaded before
    // (no candidate this tick) lets a baseline row up for new words; the words each is held with now are kept.
    const good = !!appr && c.code === 0 && !!c.counts && !!c.approval && !!c.prints;
    const refuse = !enabledOk && good ? C.baseRefuses(st.base, c.rows, texts, !cand) : null;
    // 0.35.8 review round 1, point 7: its cause is kept for the pause line until an upload goes.
    if (refuse) { const w = C.whyRefused(st.base, c.rows, texts, !cand); st.refused = `${refuse}${w.length ? `: ${w.join("; ")}` : ""}`; log(`the carried approval ended: ${st.refused}`); st.carry = undefined; cand = undefined; appr = undefined; }
    else if (good) C.noteHeld(st.base, c.rows, texts, "held", open);
    if (!appr) {
      if (dryLine(c, d2.owner, now, stale || recount, texts)) st.dryFail = undefined;
      else st.dryFail = { key: dk, at: now, n: st.dryFail?.key === dk ? st.dryFail.n + 1 : 1 };
      if (stale) said.push("the approved dry run predates row digests: it ran again");
      return "dry run sent";
    }
    const flagIn = appr;
    if (c.code !== 0 || !c.counts || !c.approval || !c.prints) {
      // Cain 0.27.1: classified before the notice. Only the exporter's own refusal (its dedicated exit
      // code, EXIT_REFUSED) waits for the next change of the record (its tip in the key; Cain 0.25.4): the same record
      // is refused the same way. Anything else (exit 1 from a crash, even after its counts; no result; exit 0 with no
      // approval) is the machine, not the record: it retries on the short backoff, with a fresh check each time.
      const refused = c.code === C.EXIT_REFUSED;
      const n = C.checkNotice(c.code, c.counts, refused);
      raise("surface-off", n.cause, n.same);
      if (refused) st.wait = { key: [tip, ...k].join(), at: now, kind: "change" };
      else retry();
      return "the check failed";
    }
    // Point 2: on this version's basis (resolved above: an approval it can't be worked out for never gets here).
    const B = baseOf(flagIn, flagIn === flag ? enId : cand?.id ?? st.carry?.id) ?? 0;
    // Cain 0.35.13: the rows that can't be read have a count of their own, held against st.good, or the dry run he turned
    // on since the last upload (never a carried one, which he didn't see).
    const newer = enabledOk && flag!.at > (last?.at ?? 0), could = (newer ? flag!.unread : st.good?.unread) ?? 0, unread = c.counts.unread ?? 0;
    // Cain 0.24.0: rows already seen (the approved dry run's, the last upload's) never count; the reference is
    // the newer of the two, as B is.
    const known = [...flagIn.prints!, ...(last?.prints ?? [])];
    const ref = (flagIn.at > (last?.at ?? 0) ? flagIn.prints! : last?.prints ?? flagIn.prints!).length;
    const g1 = C.gate(c.counts, B, c.prints, known, ref), lost = g1 !== "empty" && C.isJump(unread, could), gt = lost ? "jump" : g1, vocab = g1 === "vocab";
    if (gt !== "ok") {
      st.wait = { key: [tip, ...k].join(), at: now, kind: "change" };
      // The hold is always raised with its cause (raise sends nothing for the same cause), so a hold after a good
      // upload cleared the alarm is never silent; at most one dry run ask a day because of the word-list gate.
      // Two reasons at once are both said, the unreadable rows first: notice.sh's words for them alone go only by a cause
      // that ends with them.
      const other = vocab ? `${C.newRows(c.prints, known)} new rows up only through a word list, ${ref} before` : `${C.leftOf(c.counts)} rows left out, ${c.counts.up} up`;
      raise(gt === "empty" ? "surface-empty" : "surface-dropped", !lost ? other : `${unread} rows on your list can't be read${g1 === "ok" ? "" : `; ${other}`}`);
      if (vocab && now - (st.asked ?? 0) < C.ASK_GAP) return "held: many new rows up only through a word list; asked already today";
      if (gt !== "empty") dryLine(c, d2.owner, now, false, texts);
      if (vocab) st.asked = now;
      return gt === "jump" ? "held: rows left out jumped" : gt === "vocab" ? "held: many new rows up only through a word list" : "held: the list is empty";
    }
    // Point 10 and 1: one active key, the feed's own; the policy unchanged since it was pinned.
    const again = digests();
    if ("why" in again || again.owner !== d2.owner || again.addedHash !== d2.addedHash) return "the policy changed while it was prepared";
    if ((await rotation(o, entry, old, e.now())) !== null) return "the rotation isn't proven";
    if (gone) log(`the last uploaded commit ${last!.commit.slice(0, 12)} is gone (a force push): one full upload`);
    writeAtomic(p("left-out.txt"), c.text.toString("utf8"));
    const r = (beat(), side<{ code: number; err?: string }>(e.asSurface, "export", { args: [...base(gone), "--put", `https://${C.PUT_HOST}/snapshot`, "--approved", c.approval[0], "--approve", c.approval[1]], tokens: o.tokens }, e));
    if (r?.code !== 0) {
      // Round 1 of review: a refusal by the Worker (a conflict at the stored revision) is named.
      const refused = C.refusalOf(r?.err ?? "");
      // Review round 1 of 0.27.1: every failed upload shares the machine's key with a failed check or run copy.
      if (refused) raise("surface-off", `${refused} (exit ${r?.code ?? "none"}); ${C.SOON}`);
      else raise("surface-off", `the upload failed (exit ${r?.code ?? "none"}), ${c.counts.rowsIn} rows in, ${c.counts.up} up; ${C.SOON}`, C.RETRYING);
      retry();
      // Round 2 of review, point 8: a failed put may still have reached the Worker, so what the site shows is
      // unknown: the next tick's rows are due whatever they are, the last uploaded set included.
      if (st.last) st.last.waiting = "unknown";
      return "the upload failed";
    }
    // Round 2, point 2: counted against this upload's own rows up, so none with no line was on the site.
    st.last = { commit: tip, owner: d2.owner, added: d2.addedHash, left: C.leftOf(saved(c) ?? c.counts), up: c.counts.up, prints: c.prints, at: now, waiting: live.key, filter: d2.filter, enabled,
      basis: C.BASIS, ...(c.rows ? { held: c.rows.held, upRows: c.rows.up } : {}) };
    st.good = { unread: Math.min(could, unread) };
    // Review round 1, point 1, and round 2, point 5: the words of the dry run he approved are marked so; other words now
    // are only held.
    // 0.35.8 review round 2, point 1: keyed by the whole enabled line, its token too, so each tap's run is a new baseline.
    if (enabledOk && st.base?.id !== enabled) {
      st.base = { id: enabled, held: c.rows?.held, noId: !c.rows || c.rows.noId !== 0 };
      if (flag.w) C.noteHeld(st.base, c.rows, flag.w, "approval", open);
      C.noteHeld(st.base, c.rows, texts, "held", open);
    }
    C.noteUp(st.base, c.rows, texts);
    // Cain 0.35.7: nothing waits on his tap now, so the pending id and any card still up are retired.
    retireCard("back");
    st.refused = undefined;
    if (cand) {
      st.carry = cand;
      st.dryFail = undefined;
      log(`the approval ${enabled} carried to the new exporter`);
    }
    st.started = true;
    st.wait = undefined;
    clearAll();
    log(`uploaded: ${c.counts.rowsIn} rows in, ${C.leftOf(c.counts)} left out, ${c.counts.up} up`);
    return "uploaded";
  }

  return {
    // Point 7: the lock first, then the state loaded afresh, and the lock let go in the outer finally.
    // Point 4: a lock that can't be taken (no flock, an error) is a hard stop: its status and surface-lock, its
    // own group (Cain 0.24.0), so its cause never goes stale behind another alarm.
    tick: async () => {
      let fd: number | null;
      try { dir(F, 0o711); fd = takeLock(join(F, ".lock")); }
      catch (x) {
        const why = `stopped: ${(x as Error).message}`;
        try { writeAtomic(p("status.txt"), `surface feed: ${why}\n`, 0o644); } catch { /* the alarm still goes */ }
        // Round 2, point 8: told once per cause, through a small root file and in memory (Cain 0.24.0); a good
        // upload removes both.
        let told = lockTold.get(F) ?? "";
        if (!told) try { told = readFileSync(p("lock-told"), "utf8"); } catch { /* none yet */ }
        if (told !== why) {
          const r = notice("tell", "surface-lock", why);
          if (r === 0 || r === 1) { lockTold.set(F, why); try { writeAtomic(p("lock-told"), why); } catch { /* kept in memory */ } }
        }
        log(why);
        return why;
      }
      if (fd === null) return "another run holds the lock";
      // Round 2, point 7: a first status write as soon as the lock is held, so the watchdog's clock starts here.
      try { if (existsSync(p("status.txt"))) beat(); else writeAtomic(p("status.txt"), "surface feed: starting\n", 0o644); } catch { /* the tick's own write follows */ }
      let why = "";
      try {
        load();
        said.length = 0;
        setupWait = false;
        try { unpinWaiting(); why = await tick(); } catch (x) { why = `stopped: ${(x as Error).message}`; raise("surface-off", why); }
        finally {
          try { unpinWaiting(); } catch (x) { said.push(`the live rows' input couldn't be removed: ${(x as Error).message}`); }
          const t = (ms?: number) => (ms ? new Date(ms).toISOString().slice(0, 16).replace("T", " ") : "never");
          // Cain 0.35.7: a site that has uploaded before and stays behind is told to Cain once, for his record, and
          // once when it clears (C.pauseStep). Counts and the status words only, never a row's text.
          const ps: ReturnType<typeof C.pauseStep> = st.last ? C.pauseStep(st.pause, C.tickKind(why, setupWait), e.now()) : {};
          const line = ps.say === "paused" ? `His site has not updated since ${t(ps.pause!.since)} UTC: ${why.replace(/[^\x20-\x7e]/g, " ").slice(0, 200)}${st.refused ? ` (the carried approval ended: ${st.refused.replace(/[^\x20-\x7e]/g, " ").slice(0, 300)})` : ""}. The App told him itself${st.card ? ", on a card with a Turn it on button" : ""}. `
            + "Open an item for it in your record, so it is seen at every check-in until it clears; the App tells you when it does. Nothing to tell him now."
            : `His site is updating again (it had not since ${t(st.pause?.since)} UTC). Close the item you opened for it in your record. Nothing to tell him.`;
          // Review round 1, point 5: through the link's own relay; told only once the link took the line.
          let queued = false;
          if (ps.say) { try { queued = (e.relay ?? linkRelay)(line); } catch { queued = false; } if (!queued) log("Cain couldn't be told of the site's pause: the link didn't take the line; tried again at the next tick"); }
          // 0.35.8 review round 1, point 2: a back the link didn't take keeps the told pause, so it is said again next tick.
          st.pause = ps.say === "back" ? (queued ? undefined : st.pause) : queued ? { ...ps.pause!, told: true } : ps.pause;
          const entry = existsSync(p("key", "surface.pub.entry")) ? readFileSync(p("key", "surface.pub.entry"), "utf8").trim() : "none yet";
          writeAtomic(p("status.txt"), `surface feed: ${why}${said.length ? ` (${said.join("; ")})` : ""}; key-list line ${entry}; old material: ${rot.a?.verdict === "pass" ? "checked live" : "not checked"}; ` +
            `rotation: ${rot.b?.pass ? "proven" : "not proven"}; last upload ${t(st.last?.at)}${st.last ? ` (${st.last.up} up, ${st.last.left} left out)` : ""}\n`, 0o644);
          save();
        }
      } finally { closeSync(fd); }
      return why;
    },
    state: () => st, rotation: () => rot, pin, check, digests, pinWaiting, filterText,
  };
}

// Between ticks: a minute, or until the link's site file changes (a message of his taken, Cain having it, his answer, a
// card settled), so his site hears within seconds. `seen` is the file as it was before the tick, so a change during the
// tick starts the next one at once. The link writes it only when something changed, by a rename: a new inode or time.
export const siteMark = (path: string): string => { try { const s = lstatSync(path); return `${s.ino} ${s.mtimeMs}`; } catch { return ""; } };
export async function nextTick(path: string, seen: string, sleep: (ms: number) => Promise<unknown> = Bun.sleep): Promise<void> {
  for (let t = 0; t < 60_000 && siteMark(path) === seen; t += 1_000) await sleep(1_000);
}

if (import.meta.main) {
  const e = defaults();
  for (;;) {
    const seen = siteMark(e.site!);
    const feed = makeFeed(e);
    await feed.tick();
    await nextTick(e.site!, seen);
  }
}
