// The surface feed (Cain 0.21.0; DOCS.md "The surface feed"): root's loop that fills the owner's site
// after each change to his open list, with no approval per upload. Started by the run script; a tick a
// minute. Root keeps its own clone of the record, proves the key rotation against the live Worker before
// the first upload, checks, gates, and only then puts the very bytes it checked, as the uploader. It
// writes nothing under the assistant's tree, and reads there only as the assistant (side.ts read).
import { chmodSync, chownSync, closeSync, constants, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import * as C from "./core.ts";
import { exporterEnv, keyIdOf, probe, readNoFollow, type Tokens } from "./side.ts";
// The exporter's own privacy rules for live text, run here as root (liveFilter).
import { configProblem, makePolicy, waitingText, type ExporterConfig } from "../surface/export/lib.ts";
import * as S from "./switch.ts";

export interface Env {
  feed: string; policy: string; options: string; surface: string; exporter: string; side: string; askpass: string; remote: string;
  link: string; // the link's own records (Cain 0.27.0): read only, for what waits on his tap
  oldKey: { path: string; id: string }; pending: string; probeNew?: (t: Tokens) => Promise<C.Answer>;
  asSurface: string[]; asCain: string[]; notice: string[]; rootUid: number; surfaceIds: [number, number];
  gitExtra: string[]; now: () => number; fetch: typeof fetch;
  toLink?: (path: string, body: unknown) => Promise<{ status: number; body: any } | null>;
}
// Cain 0.27.6: a POST to the link's root socket: its status and JSON, or null when it didn't answer.
export async function linkPost(path: string, body: unknown): Promise<{ status: number; body: any } | null> {
  try {
    const r = await fetch(`http://link${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      unix: "/run/cain/link.sock", signal: AbortSignal.timeout(15_000) } as RequestInit);
    let b: any = null;
    try { b = await r.json(); } catch { /* not JSON */ }
    return { status: r.status, body: b };
  } catch { return null; }
}
const id = (n: string, f: string) => Number(Bun.spawnSync(["id", f, n]).stdout.toString().trim() || -1);
export const defaults = (): Env => ({
  feed: S.FEED_DIR, policy: "/data/surface-policy", options: "/data/options.json", surface: "/opt/cain/surface",
  exporter: "/opt/cain/surface/export/index.ts", oldKey: { path: C.OLD_KEY_PATH, id: C.OLD_KEY_ID }, pending: "/data/cain/surface/pending-terms.txt",
  side: "/opt/cain/feed/side.ts", askpass: "/opt/cain/feed/askpass", remote: "https://github.com/HyndeSyte/org.git",
  link: "/data/link/state.json",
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

export { LIBCS, resetLockLib, takeLock } from "./lock.ts";
import { takeLock } from "./lock.ts";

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

export interface State {
  firstStart: number; keyMade?: boolean; addedMade?: boolean; oldTried?: number; nextLook?: number; fetchedAt?: number; force?: string;
  dryFail?: { key: string; at: number; n: number }; setup?: { why: string; since: number };
  last?: { commit: string; owner: string; added: string; left: number; at: number; up: number; prints?: string[]; waiting?: string };
  // Cain 0.27.0: what waits on his tap, as last read (its key), the live number for it, and his DM's id.
  // Round 2 of review, point 2: gen, the highest saveGen of the link's records used; a copy below it is never used.
  live?: { key: string; n: number; dm?: string; gen?: number };
  // Since when the link's records have been unusable (neither copy usable) once a live list was started.
  linkBad?: { since: number };
  // Cain 0.27.6: gen and exporter, the binding of the request a passing run was last made into.
  wait?: { key: string; at: number; kind?: "change" | "retry"; n?: number }; dry: Record<string, { owner: string; pass: boolean; left: number; vocab?: number; prints?: string[]; at: number; gen?: string; exporter?: string; gone?: true }>;
  raised: Record<string, string>; started?: boolean; ready?: boolean; asked?: number;
  // Review round 1 of 0.27.1: a notice notice.sh didn't take (a refusal, a gate hold, its lock), per kind, tried again
  // on the retry backoff while uploads stay held, apart from the upload wait.
  owed?: Record<string, { cause: string; same: string; at: number; n: number }>;
  // Cain 0.27.6: the newest passing run's request and its card; pending is kept to match it while owed or posted.
  card?: FeedCard;
  endOwed?: { at: number; n: number }; legacyDone?: boolean;
}
export interface FeedCard {
  gen: string; id: string; owner: string; exporter: string; made: number; counts: C.Counts; why?: "again" | "vocab";
  state: "owed" | "posted" | "on" | "declined"; at: number; n: number;
}
const bound = S.bound, open = (k?: FeedCard): k is FeedCard => !!k && (k.state === "owed" || k.state === "posted");

// The lock failure told, per feed folder, kept in memory too (Cain 0.24.0): a lock-told file that can't be
// written doesn't repeat the alarm every tick.
const lockTold = new Map<string, string>();

// Root's filter for live text (Cain 0.27.0): the exporter's own rules (export/lib.ts waitingText) on a policy
// made exactly as the exporter run makes it: the pinned private terms, config and added terms (the bytes the
// run copy carries: --private-terms, --config, --added-terms) and the exporter run's environment (side.ts
// exporterEnv), the config checked the same way (configProblem). A policy that can't be made holds every text
// (the generic line). The exporter runs the same rules again on what it is handed.
export function liveFilter(d: { terms: Buffer; config: Buffer; added: Buffer }, env: Record<string, string | undefined>):
  (text: string | null, title?: "first-line") => { text: string; held: boolean; why?: string } {
  try {
    const config = JSON.parse(d.config.toString("utf8")) as unknown;
    if (configProblem(config, env)) throw new Error("config");
    const policy = makePolicy(d.terms.toString("utf8"), config as ExporterConfig, env, d.added.toString("utf8"));
    return (text, title) => waitingText(text, policy, title);
  } catch { return () => ({ text: "", held: true, why: "the filter couldn't be made from the policy" }); }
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
  type Digests = { terms: Buffer; config: Buffer; added: Buffer; owner: string; addedHash: string; exporter: string };
  function digests(): Digests | { why: string; added?: boolean } {
    const rd = (f: string, max: number) => readNoFollow(join(e.policy, f), max);
    const terms = rd("private-terms.txt", 1 << 20), config = rd("exporter.json", 1 << 20), added = rd("added-terms.txt", C.ADDED_MAX);
    if (typeof added === "string") return { why: `the added terms file is ${added}`, added: true };
    if (typeof terms === "string" || typeof config === "string") return { why: "the owner's filter files aren't there" };
    const code = treeHash(e.surface);
    if (!code) return { why: "the exporter's code can't be read" };
    return { terms, config, added, owner: sha(`${code}\0${sha(terms)}\0${sha(config)}`).slice(0, 16), addedHash: sha(added).slice(0, 16), exporter: code.slice(0, 16) };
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

  // Cain 0.27.0: the pinned rows of what waits on his tap (run/waiting.json), when there are any to send.
  let waitingPinned = false;
  const base = (reset = false) => ["--record", join(run, "record"), "--private-terms", join(run, "policy", "private-terms.txt"),
    "--added-terms", join(run, "policy", "added-terms.txt"), "--config", join(run, "policy", "exporter.json"), "--key", keyFile, "--unattended",
    ...(reset ? ["--history-reset"] : []), ...(waitingPinned ? ["--waiting", join(run, "waiting.json")] : [])];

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
  // own report.
  function waiting(now: number, d: Digests): { key: string; file: string | null; bad?: string; older?: string; held: string[] } {
    const rd = (f: string) => { const b = readNoFollow(f, 8 << 20); return typeof b === "string" ? null : b.toString("utf8"); };
    const r = C.linkRead(rd(e.link), rd(`${e.link}.2`));
    const hold = (why: string) => ({ key: st.live?.key ?? "none", file: null, bad: why, held: [] });
    if (r.state === null) return hold(`${C.LINK_UNREADABLE} (${r.why})`);
    if (st.live?.gen !== undefined && r.gen < st.live.gen) return hold(`${C.LINK_UNREADABLE}: ${C.LINK_BEHIND} (save ${r.gen}, ${st.live.gen} used${r.older ? `; ${r.older}` : ""})`);
    const older = r.older ? `the link's newer copy was set aside (${r.older}), so its other copy (save ${r.gen}) was used` : undefined;
    const w = C.waitingOf(r.state, now, st.live?.dm);
    const key = C.waitingKey(w);
    if (!w) return { key, file: null, held: [], ...(older ? { older } : {}) };
    if (st.live?.key !== key || st.live.dm !== w.dm) st.live = { key, n: C.nextLive(st.live?.n, now), dm: w.dm, gen: st.live?.gen };
    st.live.gen = Math.max(st.live.gen ?? 0, r.gen);
    const check = filterText(d);
    const held: string[] = [];
    const rows = w.rows.map((x) => {
      const t = check(x.text, x.title);
      if (t.held) held.push(`message ${x.message}: ${t.why ?? "held"}: ${x.text === null ? "(no text)" : JSON.stringify(x.text.replace(/\s+/g, " ").trim().slice(0, 600))}`);
      return { message: x.message, text: t.held ? null : t.text, posted: x.posted, item: x.item };
    });
    return { key, file: JSON.stringify({ live: st.live.n, dm: w.dm, rows }), held, ...(older ? { older } : {}) };
  }
  // The exporter's rules for live text, on the policy root pinned for this run and the exporter run's own
  // environment (liveFilter).
  const filterText = (d: Digests) => liveFilter(d, exporterEnv(undefined, join(e.feed, "uploader")));
  // The uploader's input of live rows lasts one tick: removed before the tick and after it, whatever it
  // ended in (an upload, a failure, a skip), so no copy outlives the run that read it.
  const unpinWaiting = () => { waitingPinned = false; rmSync(join(run, "waiting.json"), { force: true }); };
  const pinWaiting = (file: string) => { writeAtomic(join(run, "waiting.json"), file, 0o640, SG); waitingPinned = true; };
  // The check (the dry run): counts, the approval of the exact bytes, and the report root keeps. Point 5:
  // the same reset flag as the put that follows, so the bytes approved are the bytes put.
  function check(reset = false) {
    const report = p("key", "report.txt");
    const r = (beat(), side<{ code: number; err: string }>(e.asSurface, "export", { args: [...base(reset), "--dry-run", "--report", report] }, e));
    const counts = r ? C.countsOf(r.err) : null, approval = r ? C.approvalOf(r.err) : null;
    const text = existsSync(report) ? readFileSync(report) : Buffer.from("");
    rmSync(report, { force: true });
    // The id names the counts too (round 2, point 4): the same report with more rows up only through the
    // vocabulary is another dry run, for the owner to turn on again.
    return { code: r?.code ?? 99, counts, approval, prints: C.printsOf(text.toString("utf8")), id: sha(Buffer.concat([Buffer.from(`${JSON.stringify(counts)}\0`), text])).slice(0, 16), text, err: r?.err ?? "" };
  }
  // `again`: the same filter run again because the approved dry run predates row digests (Cain 0.24.0).
  // Cain 0.27.6: a passing run is a new request (a new generation), kept before the alarm; a failed run ends the one before it.
  // No request unless owner and exporter (now, as at the start) are 16 hex. Review round 2, item 3: the replacement (or the
  // retirement) is one answers-lock step with pending, and the new card is saved only once pending matches it; a request it
  // replaced while unanswered is marked gone, so an answer to it never counts. "busy": the lock wasn't free, nothing changed.
  async function dryLine(c: ReturnType<typeof check>, d: { owner: string; exporter: string }, now: number, again = false, vocab = false): Promise<boolean | "busy"> {
    const owner = d.owner, code = treeHash(e.surface)?.slice(0, 16), fit = S.HEX16.test(owner) && !!code && code === d.exporter;
    const pass = fit && c.code === 0 && !!c.counts && !!c.approval && !!c.prints && c.counts.rowsIn > 0 && c.counts.up > 0;
    const n = c.counts, gen = pass && n ? S.newGen() : undefined;
    const card: FeedCard | undefined = gen && n ? { gen, id: c.id, owner, exporter: code!, made: now, counts: n, ...(again ? { why: "again" as const } : vocab ? { why: "vocab" as const } : {}), state: "owed", at: 0, n: 0 } : undefined;
    const kept = () => { st.dry[c.id] = { owner, pass, left: n ? C.leftOf(n) : 0, vocab: n?.vocab ?? 0, prints: c.prints ?? undefined, at: now, ...(gen ? { gen, exporter: code! } : {}) }; };
    try { if (!(await replaceCard(card, kept))) { said.push("the dry run's request wasn't made: the site's answers were being written; it runs again"); return "busy"; } }
    catch (x) { said.push(`the dry run's request wasn't made: ${(x as Error).message}`); return "busy"; }
    writeAtomic(p("dry-run", `${c.id}.txt`), c.text.toString("utf8"));
    raise("surface-dryrun", pass && n ? `${c.id} ${n.rowsIn} ${n.term} ${n.word + n.other} ${n.up} ${n.vocab} ${n.allow}${again ? " again" : ""}`
      : `failed ${!fit ? "the exporter's code changed or can't be read" : c.code !== 0 ? `exit ${c.code}` : !n ? "no counts" : !c.prints && c.approval ? "no row digests" : "nothing to upload"}`);
    return pass;
  }
  // Under the answers lock: pending made to name `card` (or removed), then the card state set and saved. False: the lock was
  // busy and nothing changed. Throws (a write failed) with the card state as it was.
  async function replaceCard(card: FeedCard | undefined, kept: () => void): Promise<boolean> {
    const fd = await S.answersLock(F);
    if (fd === null) return false;
    try {
      if (card) {
        try { S.writeSynced(p("pending"), S.pendingText({ gen: card.gen, id: card.id, owner: card.owner, exporter: card.exporter, at: card.made, counts: card.counts })); }
        catch (x) { if (!(x instanceof S.Renamed)) throw x; }   // in place; the card step's reconcile writes it again if it was lost
      } else S.removeSynced(p("pending"));
      // The request it replaces: answered already (its answer read here), it moves on as reconcile would; unanswered, it is gone.
      const old = st.card, a = open(old) ? answers(false) : null;
      if (open(old) && a) {
        const moved = a.en.state === "ok" && bound(a.en.rec, old) ? "on" : a.de.state === "ok" && bound(a.de.rec, old) ? "declined" : null;
        if (moved) old.state = moved;
        else if (st.dry[old.id]?.gen === old.gen) st.dry[old.id].gone = true;
      }
      endCard();
      kept();
      st.card = card;
      if (card) st.legacyDone = true;
      save();
    } finally { closeSync(fd); }
    return true;
  }
  function endCard() {
    if (open(st.card)) st.endOwed = { at: 0, n: 0 };
    st.card = undefined;
  }
  // Both answers. Review round 2, item 7: surface-answer is raised or cleared by answerAlarm, never under the answers lock.
  function answers(alarm = true) {
    const en = S.readDecision(F, "enabled"), de = S.readDecision(F, "declined"), bad = en.state === "bad" ? en : de.state === "bad" ? de : null;
    if (alarm) answerAlarm(bad?.why);
    return { en, de, bad: bad?.why };
  }
  const answerAlarm = (bad?: string) => (bad ? raise("surface-answer", bad) : clear("surface-answer"));
  // Under the answers lock, local work only: a bound answer moves the request on; pending is made to match. Throws, writing nothing.
  async function reconcile(): Promise<void> {
    const fd = await S.answersLock(F);
    if (fd === null) throw new Error("the answers' lock is busy");
    let moved: "on" | "declined" | null = null, bad: string | undefined;
    try {
      const a = answers(false);
      bad = a.bad;
      if (bad) throw new Error(`an answer can't be read (${bad})`);
      const { en, de } = a, k = st.card;
      if (open(k)) moved = en.state === "ok" && bound(en.rec, k) ? "on" : de.state === "ok" && bound(de.rec, k) ? "declined" : null;
      if (k && moved) k.state = moved;
      const d = open(k) ? digests() : null;
      if (d && !("why" in d) && (d.owner !== k!.owner || d.exporter !== k!.exporter)) endCard();
      const want = open(st.card) ? st.card : null, pr = S.readPending(F);
      if (want && !(pr.state === "ok" && bound(pr.rec, want))) {
        S.writeSynced(p("pending"), S.pendingText({ gen: want.gen, id: want.id, owner: want.owner, exporter: want.exporter, at: want.made, counts: want.counts }));
      } else if (!want && pr.state !== "none") S.removeSynced(p("pending"));
    } finally { closeSync(fd); answerAlarm(bad); }
    if (moved) log(`the owner's answer to the filter run: ${moved}`);
  }

  // The filter card's step (Cain 0.27.6), the tick lock still held: reconcile, then the card asked for (owed: on the retry backoff,
  // the fifth failure told once; posted: hourly, and the link posts it again only if it was taken down).
  async function cardStep(now: number): Promise<void> {
    await reconcile();
    const post = e.toLink ?? linkPost, x = st.endOwed;
    if (x && (!x.at || now - x.at >= C.retryBackoff(x.n))) {
      beat();
      const r = await post("/feed-dry", { end: true, ...(open(st.card) ? { keep: st.card.gen } : {}) });
      if (r?.status === 200) st.endOwed = undefined;
      else { x.at = now; x.n += 1; said.push("the link didn't retire the ended filter card; it is tried again soon"); }
    }
    const k = st.card;
    if (!open(k)) return clear("surface-card");
    if (k.at && now - k.at < (k.n ? C.retryBackoff(k.n) : C.HOUR)) return;
    beat();
    const r = await post("/feed-dry", { id: k.id, gen: k.gen, owner: k.owner, exporter: k.exporter, ...(k.why ? { why: k.why } : {}) });
    k.at = now;
    if (r?.status === 200 && ["posted", "open"].includes(String(r.body?.status))) { k.state = "posted"; k.n = 0; return clear("surface-card"); }
    k.n += 1;
    said.push(`the link didn't take the filter card (${r ? r.status : "no answer"}); it is tried again soon`);
    if (k.n >= 5) raise("surface-card", `tried ${k.n} times`, k.gen);
  }

  // Point 4: a blocked prerequisite alarms once it has stood its grace, and clears once it is gone. Round 2,
  // point 3: `since` stands from the first blocked tick until a tick passes every prerequisite; only `why`
  // changes, and the alarm goes once for the episode.
  const blocked = (why: string, now: number) => {
    st.setup = { why, since: st.setup?.since ?? now };
    // Cain 0.24.0: raised again when its cause changes (raise sends nothing for the same cause).
    if (now - st.setup.since >= C.SETUP_GRACE) raise("surface-setup", why);
    return why;
  };
  const unblock = () => { if (st.setup) { st.setup = undefined; clear("surface-setup"); } };

  async function tick(): Promise<string> {
    const now = e.now();
    layout();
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
    // Cain 0.27.6: an enabled that can't be read holds, never counts as none.
    const a = answers(), last = st.last, en = a.en.state === "ok" ? a.en.rec : null, enabled = en?.id ?? "";
    if (a.bad) return (said.push(a.bad), "held: the site's answer can't be read");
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
    const flag = st.dry[enabled];
    // Cain 0.27.6: all four of the feed's own record of the run's request, under this exporter; an id alone only for a run with none.
    const genOk = !!flag && !flag.gone && !!en && (en.gen ? bound(en, { ...flag, id: enabled }) && flag.exporter === treeHash(e.surface)?.slice(0, 16) : !flag.gen);
    // Cain 0.24.0: an approval from before row digests (0.21.0: none, or no vocabulary count either) runs the
    // dry run once again, for the owner to turn on.
    const stale = genOk && flag.pass && flag.owner === d2.owner && !flag.prints;
    const enabledOk = genOk && flag.pass && flag.owner === d2.owner && !!flag.prints;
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
    // Only a dry run with row digests holds here (0.27.6: and a generation): an older one is run again below,
    // and counting it would block that rerun for good.
    if (!enabledOk && Object.values(st.dry).some((x) => x.pass && !!x.prints && !!x.gen && x.owner === d2.owner && x.exporter === d2.exporter && x.at > (st.last?.at ?? 0))) return "uploads are off until the owner enables the dry run";
    // Point 4: a failed dry run runs again on the next relevant change, or after its backoff.
    const dk = [tip, d2.owner, d2.addedHash, live.key].join();
    if (!enabledOk && st.dryFail?.key === dk && now - st.dryFail.at < C.dryBackoff(st.dryFail.n)) return "the dry run failed; it runs again later";
    beat();
    try {
      pin(tip, d2);
      unpinWaiting();
      // Nothing to pin leaves no waiting.json behind; what is pinned is filtered rows only.
      if (live.file !== null) pinWaiting(live.file);
    } catch (x) { raise("surface-off", `${(x as Error).message}; ${C.SOON}`, C.RETRYING); retry(); return "the run copy failed"; }
    const c = check(gone);
    // Round 2 of review: the texts root held, with their rule, in root's own report (never the uploader's).
    if (live.held.length) c.text = Buffer.concat([c.text, Buffer.from(`\nlive texts held by the feed (each sent only as the generic line, with its link):\n${live.held.join("\n")}\n`)]);
    if (!enabledOk) {
      const ok = await dryLine(c, d2, now, stale);
      if (ok === true) st.dryFail = undefined;
      else if (ok === false) st.dryFail = { key: dk, at: now, n: st.dryFail?.key === dk ? st.dryFail.n + 1 : 1 };
      if (stale) said.push("the approved dry run predates row digests: it ran again");
      return "dry run sent";
    }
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
    const B = flag.at > (last?.at ?? 0) ? flag.left : last!.left;
    // Cain 0.24.0: rows already seen (the approved dry run's, the last upload's) never count; the reference is
    // the newer of the two, as B is.
    const known = [...flag.prints!, ...(last?.prints ?? [])];
    const ref = (flag.at > (last?.at ?? 0) ? flag.prints! : last?.prints ?? flag.prints!).length;
    const gt = C.gate(c.counts, B, c.prints, known, ref);
    if (gt !== "ok") {
      st.wait = { key: [tip, ...k].join(), at: now, kind: "change" };
      // The hold is always raised with its cause (raise sends nothing for the same cause), so a hold after a good
      // upload cleared the alarm is never silent; at most one dry run ask a day because of the word-list gate.
      raise(gt === "empty" ? "surface-empty" : "surface-dropped", gt === "vocab" ? `${C.newRows(c.prints, known)} new rows up only through a word list, ${ref} before`
        : `${C.leftOf(c.counts)} rows left out, ${c.counts.up} up`);
      // A passing run from before 0.27.6 skips the gap once.
      const legacy = !st.legacyDone && Object.values(st.dry).some((x) => x.pass && !x.gen && x.at > (last?.at ?? 0));
      if (gt === "vocab" && !legacy && now - (st.asked ?? 0) < C.ASK_GAP) return "held: many new rows up only through a word list; asked already today";
      const made = gt !== "empty" ? await dryLine(c, d2, now, false, gt === "vocab") : false;
      if (gt === "vocab" && made !== "busy") st.asked = now;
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
    st.last = { commit: tip, owner: d2.owner, added: d2.addedHash, left: C.leftOf(c.counts), up: c.counts.up, prints: c.prints, at: now, waiting: live.key };
    st.started = true;
    st.wait = undefined;
    endCard();   // Cain 0.27.6: the request is done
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
        try { unpinWaiting(); why = await tick(); } catch (x) { why = `stopped: ${(x as Error).message}`; raise("surface-off", why); }
        finally {
          // Cain 0.27.6: the filter card's step, the tick lock still held.
          try { await cardStep(e.now()); } catch (x) { said.push(`the filter card's step stopped: ${(x as Error).message}`); }
          save();
          try { unpinWaiting(); } catch (x) { said.push(`the live rows' input couldn't be removed: ${(x as Error).message}`); }
          const t = (ms?: number) => (ms ? new Date(ms).toISOString().slice(0, 16).replace("T", " ") : "never");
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

// Cain 0.27.6: the shell fallback, root's only (DOCS, The filter card), through the same commit as his Turn on.
export const CLI = "bun /opt/cain/feed/main.ts";
export async function feedCli(args: string[], dir: string, uid: number): Promise<{ code: number; out: string }> {
  if (uid !== 0) return { code: 1, out: "only root runs this (DOCS, The filter card)" };
  const [cmd, gen, extra] = args;
  if (cmd === "waiting" && gen === undefined) {
    const w = S.readPending(dir);
    if (w.state !== "ok") return { code: 1, out: w.state === "none" ? "no filter run waits" : `the waiting run can't be read (${w.why})` };
    const c = w.rec.counts;
    return { code: 0, out: `a filter run waits: of ${c.rowsIn} rows, ${c.up} would go up and ${c.term + c.word + c.other} stay home ` +
      `(${c.vocab} up only through the large word list, ${c.allow} through your allow list).\nTo turn exactly it on: ${CLI} enable ${w.rec.gen}` };
  }
  if (cmd === "enable" && gen !== undefined && extra === undefined) {
    const w = S.readPending(dir), b = [w, S.readDecision(dir, "enabled"), S.readDecision(dir, "declined")].map((x) => x.state === "ok" && x.rec).find((x) => x && x.gen === gen);
    // Review round 2, item 6: an unreadable pending says why.
    const r: { status: string; why?: string } = S.isBinding(b) ? await S.commit(dir, "enabled", b)
      : w.state === "bad" ? { status: "unreadable", why: `the waiting run can't be read (${w.why})` } : { status: w.state === "ok" ? "other" : "none" };
    const say: Record<string, string> = { done: "turned on: your site uploads within a few minutes", already: "already turned on",
      decided: "nothing changed: this run was kept off", busy: "nothing changed: busy; run this again in a minute",
      none: "nothing changed: no filter run waits", other: `nothing changed: another run waits (${CLI} waiting)`,
      uncertain: "it isn't certain this was kept; run it again: it says what is kept",
      blocked: "nothing changed: an answer file can't be read; its alarm says how to clear it" };
    return { code: r.status === "done" || r.status === "already" ? 0 : r.status === "busy" ? 75 : 1, out: say[r.status] ?? `nothing changed: ${r.why ?? r.status}` };
  }
  return { code: 2, out: `usage: ${CLI} waiting | ${CLI} enable <generation>` };
}

if (import.meta.main && process.argv.length > 2) {
  const r = await feedCli(process.argv.slice(2), S.FEED_DIR, process.getuid?.() ?? -1);
  console.log(r.out);
  process.exit(r.code);
}
if (import.meta.main) {
  const e = defaults();
  if (e.feed !== S.FEED_DIR) throw new Error(`the feed's folder must be ${S.FEED_DIR}`);
  for (;;) {
    const feed = makeFeed(e);
    await feed.tick();
    await Bun.sleep(60_000);
  }
}
