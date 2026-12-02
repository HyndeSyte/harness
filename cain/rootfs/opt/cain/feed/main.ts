// The surface feed (Cain 0.22.0; DOCS.md "The surface feed"): root's loop that fills the owner's site
// after each change to his open list, with no approval per upload. Started by the run script; a tick a
// minute. Root keeps its own clone of the record, proves the key rotation against the live Worker before
// the first upload, checks, gates, and only then puts the very bytes it checked, as the uploader. It
// writes nothing under the assistant's tree, and reads there only as the assistant (side.ts read).
import { chmodSync, chownSync, closeSync, constants, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { dlopen, FFIType } from "bun:ffi";
import * as C from "./core.ts";
import { keyIdOf, probe, readNoFollow, type Tokens } from "./side.ts";

export interface Env {
  feed: string; policy: string; options: string; surface: string; exporter: string; side: string; askpass: string; remote: string;
  oldKey: { path: string; id: string }; pending: string; probeNew?: (t: Tokens) => Promise<C.Answer>;
  asSurface: string[]; asCain: string[]; notice: string[]; rootUid: number; surfaceIds: [number, number];
  gitExtra: string[]; now: () => number; fetch: typeof fetch;
}
const id = (n: string, f: string) => Number(Bun.spawnSync(["id", f, n]).stdout.toString().trim() || -1);
export const defaults = (): Env => ({
  feed: "/data/surface-feed", policy: "/data/surface-policy", options: "/data/options.json", surface: "/opt/cain/surface",
  exporter: "/opt/cain/surface/export/index.ts", oldKey: { path: C.OLD_KEY_PATH, id: C.OLD_KEY_ID }, pending: "/data/cain/surface/pending-terms.txt",
  side: "/opt/cain/feed/side.ts", askpass: "/opt/cain/feed/askpass", remote: "https://github.com/HyndeSyte/org.git",
  asSurface: ["/opt/cain/as-surface"], asCain: ["/opt/cain/as-cain"], notice: ["/opt/cain/notice.sh"], rootUid: 0,
  surfaceIds: [id("surface", "-u"), id("surface", "-g")], gitExtra: [], now: Date.now, fetch,
});

const log = (m: string) => console.log(`[surface] ${m}`);
const sha = (b: string | Buffer) => createHash("sha256").update(b).digest("hex");
const readJson = <T>(p: string, d: T): T => { try { return JSON.parse(readFileSync(p, "utf8")) as T; } catch { return d; } };
function writeAtomic(p: string, text: string, mode = 0o600) {
  writeFileSync(p + ".tmp", text, { mode });
  chmodSync(p + ".tmp", mode);
  renameSync(p + ".tmp", p);
}
const own = (p: string, u: number, g: number) => { if (process.getuid?.() === 0) chownSync(p, u, g); };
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

// The kernel lock (design section 8): flock(2) through bun:ffi, let go when its holder dies.
let flockFn: ((fd: number, op: number) => number) | null = null;
export function takeLock(path: string): number | null {
  if (!flockFn)
    for (const n of ["libc.so.6", "libc.musl-x86_64.so.1", "libc.musl-aarch64.so.1"])
      try { flockFn = dlopen(n, { flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 } }).symbols.flock as never; break; } catch { /* next */ }
  const fd = openSync(path, constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW, 0o600);
  if (flockFn && flockFn(fd, 2 | 4) === 0) return fd;
  closeSync(fd);
  return null;
}

// Runs side.ts as another user with JSON on stdin (the tokens never in an argument or environment of root's
// children but the uploader's own exporter). Returns its last stdout line, parsed.
function side<T>(who: string[], cmd: string, input: unknown, e: Env): T | null {
  const p = Bun.spawnSync([...who, process.execPath, e.side, cmd], { stdin: Buffer.from(JSON.stringify(input ?? {})), stdout: "pipe", stderr: "ignore",
    env: { ...process.env, SURFACE_KEY_DIR: join(e.feed, "key"), SURFACE_EXPORTER: e.exporter }, timeout: 6 * 60_000 });
  try { return JSON.parse(p.stdout.toString().trim().split("\n").pop() ?? "") as T; } catch { return null; }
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
  firstStart: number; keyMade?: boolean; oldTried?: number; nextLook?: number; fetchedAt?: number; force?: string;
  last?: { commit: string; owner: string; added: string; left: number; at: number; up: number };
  wait?: { key: string; at: number }; dry: Record<string, { owner: string; pass: boolean; left: number; at: number }>;
  raised: Record<string, string>; started?: boolean; ready?: boolean;
}

export function makeFeed(e: Env) {
  const F = e.feed, [SU, SG] = e.surfaceIds;
  const p = (...a: string[]) => join(F, ...a);
  const keyFile = p("key", "surface.key"), mirror = p("mirror"), run = p("run");
  let st: State = readJson(p("state.json"), { firstStart: e.now(), dry: {}, raised: {} });
  let rot: C.Rotation = readJson(p("rotation.json"), {});
  const said: string[] = [];
  const save = () => { writeAtomic(p("state.json"), JSON.stringify(st)); writeAtomic(p("rotation.json"), JSON.stringify(rot)); };

  // Alarms through root's notice.sh (design section 4): once per episode; a good upload clears the group.
  const raise = (kind: string, cause: string) => {
    if (st.raised[kind] === cause) return;
    const r = Bun.spawnSync([...e.notice, "tell", kind, cause], { stdout: "ignore", stderr: "ignore" });
    if (r.exitCode === 0 || r.exitCode === 1) st.raised[kind] = cause;
    log(`raised ${kind}: ${cause}`);
  };
  const clearAll = () => {
    const ks = Object.keys(st.raised).filter((k) => k.startsWith("surface-") && k !== "surface-dryrun");
    if (ks.length && Bun.spawnSync([...e.notice, "clear", "surface"]).exitCode === 0) for (const k of ks) delete st.raised[k];
  };

  function layout() {
    dir(F, 0o711); dir(p("home"), 0o700); dir(p("old"), 0o700); dir(p("dry-run"), 0o700);
    dir(p("key"), 0o700, SU, SG); dir(run, 0o750, 0, SG); dir(e.policy, 0o750, 0, SG);
    for (const f of ["private-terms.txt", "exporter.json", "added-terms.txt"]) {
      const q = join(e.policy, f);
      if (!existsSync(q) && f === "added-terms.txt") writeFileSync(q, "");
      if (existsSync(q) && lstatSync(q).isFile()) { own(q, 0, SG); chmodSync(q, 0o640); }
    }
  }

  // The fresh key (section 1): made once, by the uploader, in its own folder; missing later is an alarm.
  function key(): string | null {
    if (!existsSync(keyFile)) {
      if (st.keyMade) return (raise("surface-off", "the signing key is missing"), null);
      const r = side<{ code: number }>(e.asSurface, "export", { args: ["--keygen", p("key")] }, e);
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
    const r = Bun.spawnSync([...e.asCain, process.execPath, e.side, "read", e.oldKey.path], { stdout: "pipe", stderr: "ignore" });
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
      git(e, mirror, ["init", "-q", "--bare"]);
      git(e, mirror, ["config", "remote.origin.url", e.remote]);
      git(e, mirror, ["config", "remote.origin.pushurl", "invalid:no-push"]);
    }
    const remote = git(e, mirror, ["ls-remote", "origin", "refs/heads/main"], o.github)?.split(/\s/)[0];
    let ok = !!remote && /^[0-9a-f]{40}$/.test(remote);
    if (ok && remote !== git(e, mirror, ["rev-parse", "--verify", "-q", "refs/heads/main"]))
      ok = git(e, mirror, ["fetch", "-q", "--no-tags", "origin", "+refs/heads/main:refs/heads/main"], o.github) !== null;
    if (ok) st.fetchedAt = now;
    st.nextLook = C.nextLook(now, ok);
  }

  // One probe: "new" as the uploader with its own key, "old" here with the captured key.
  const probeWith = async (which: "new" | "old", want: C.Want, t: Tokens, old: string, now: number): Promise<C.Probe> => {
    const answer = which === "old" ? await probe(old, t, e.fetch)
      : e.probeNew ? await e.probeNew(t) : side<C.Answer>(e.asSurface, "probe", { tokens: t }, e) ?? { from: "unknown" as const, status: 0 };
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

  // The owner digest (section 5): his two files and the exporter's code trees; the added terms apart.
  function digests() {
    const rd = (f: string) => { const b = readNoFollow(join(e.policy, f), 1 << 20); return typeof b === "string" ? null : b; };
    const terms = rd("private-terms.txt"), config = rd("exporter.json"), added = rd("added-terms.txt") ?? Buffer.from("");
    const code = Bun.spawnSync(["git", "-C", e.surface, "rev-parse", "HEAD:./export", "HEAD:./shared"]).stdout.toString().trim();
    if (!terms || !config || !code) return null;
    return { terms, config, added, owner: sha(`${code}\0${sha(terms)}\0${sha(config)}`).slice(0, 16), addedHash: sha(added).slice(0, 16) };
  }

  // The assistant's proposals (section 7, point 14): read as him, validated, only ever appended.
  function mergeTerms(d: { terms: Buffer; added: Buffer }) {
    const r = Bun.spawnSync([...e.asCain, process.execPath, e.side, "read", e.pending], { stdout: "pipe", stderr: "ignore" });
    if (r.exitCode !== 0) return;
    const have = new Set(`${d.terms}\n${d.added}`.split("\n").map((t) => t.trim().toLowerCase()));
    const { add, bad } = C.proposedTerms(Buffer.from(r.stdout.toString(), "base64").toString("utf8"), have);
    if (bad.length && st.raised["terms-bad"] !== bad.join()) { log(`ignored proposed terms at lines ${bad.join(", ")}`); st.raised["terms-bad"] = bad.join(); }
    if (add.length) { writeFileSync(join(e.policy, "added-terms.txt"), add.join("\n") + "\n", { flag: "a" }); log(`added ${add.length} proposed term(s)`); }
  }

  // Point 1 and 2: the commit and the effective policy bytes pinned in the run folder, read by the uploader.
  function pin(commit: string, d: NonNullable<ReturnType<typeof digests>>) {
    const rec = join(run, "record"), pol = join(run, "policy");
    for (const x of [rec, pol]) rmSync(x, { recursive: true, force: true });
    if (git(e, run, ["clone", "-q", "--no-local", "--no-checkout", "--no-tags", "--template=", "--", mirror, rec], "", ["-c", "protocol.file.allow=always"]) === null)
      throw new Error("the run copy couldn't be made");
    const g = (a: string[]) => { if (git(e, rec, a) === null) throw new Error(`git ${a[0]} failed in the run copy`); };
    for (const ref of ["refs/heads/pinned", "refs/heads/main", "refs/remotes/pin/pinned"]) g(["update-ref", ref, commit]);
    g(["remote", "remove", "origin"]);
    for (const [k, v] of [["remote.pin.url", rec], ["remote.pin.fetch", "+refs/heads/pinned:refs/remotes/pin/pinned"], ["branch.main.remote", "pin"],
      ["branch.main.merge", "refs/heads/pinned"], ["gc.auto", "0"], ["maintenance.auto", "false"], ["fetch.writeCommitGraph", "false"], ["core.hooksPath", "/dev/null"]]) g(["config", k, v]);
    g(["symbolic-ref", "HEAD", "refs/heads/main"]);
    g(["reset", "-q", "--hard", commit]);
    mkdirSync(pol);
    writeFileSync(join(pol, "private-terms.txt"), Buffer.concat([d.terms, Buffer.from("\n"), d.added]));
    writeFileSync(join(pol, "exporter.json"), d.config);
    const pg = (a: string[]) => { if (git(e, pol, a) === null) throw new Error("the policy copy couldn't be committed"); };
    pg(["init", "-q"]); pg(["add", "-A"]); pg(["-c", "user.name=feed", "-c", "user.email=feed@localhost", "commit", "-qm", "policy"]);
    treeMode(rec, SG, 0o750, 0o640); treeMode(pol, SG, 0o750, 0o640);
    writeFileSync(join(rec, ".git", "FETCH_HEAD"), "");
    own(join(rec, ".git", "FETCH_HEAD"), SU, SG); chmodSync(join(rec, ".git", "FETCH_HEAD"), 0o600);
  }

  const base = (reset = false) => ["--record", join(run, "record"), "--private-terms", join(run, "policy", "private-terms.txt"),
    "--config", join(run, "policy", "exporter.json"), "--key", keyFile, "--unattended", ...(reset ? ["--history-reset"] : [])];
  // The check (the dry run): counts, the approval of the exact bytes, and the report root keeps.
  function check() {
    const report = p("key", "report.txt");
    const r = side<{ code: number; err: string }>(e.asSurface, "export", { args: [...base(), "--dry-run", "--report", report] }, e);
    const counts = r ? C.countsOf(r.err) : null, approval = r ? C.approvalOf(r.err) : null;
    const text = existsSync(report) ? readFileSync(report) : Buffer.from("");
    rmSync(report, { force: true });
    return { code: r?.code ?? 99, counts, approval, id: sha(text).slice(0, 16), text, err: r?.err ?? "" };
  }
  function dryLine(c: ReturnType<typeof check>, owner: string, now: number) {
    const pass = c.code === 0 && !!c.counts && !!c.approval && c.counts.rowsIn > 0 && c.counts.up > 0;
    st.dry[c.id] = { owner, pass, left: c.counts ? C.leftOf(c.counts) : 0, at: now };
    writeAtomic(p("dry-run", `${c.id}.txt`), c.text.toString("utf8"));
    const n = c.counts;
    raise("surface-dryrun", pass && n ? `${c.id} ${n.rowsIn} ${n.term} ${n.word + n.other} ${n.up}` : `failed ${c.code !== 0 ? `exit ${c.code}` : n ? "nothing to upload" : "no counts"}`);
  }

  async function tick(): Promise<string> {
    const now = e.now();
    said.length = 0;
    layout();
    const o = readOptions(e);
    const entry = key(), old = oldKey(now);
    if (o.github) look(o, now);
    const stop = await rotation(o, entry, old, now);
    const alarm = C.rotationAlarm({ firstStart: st.firstStart, optsOk: o.ok, expires: o.expires, aPassed: rot.a?.verdict === "pass", bFailedSince: rot.bSince }, now);
    if (alarm) raise("surface-rotation", alarm);
    if (now - (st.fetchedAt ?? st.firstStart) >= C.DAY) raise("surface-stale", "no fetch of the record for a day");
    if (stop) return stop;
    const tip = git(e, mirror, ["rev-parse", "--verify", "-q", "refs/heads/main"]);
    const d = digests();
    if (!tip || !d) return !tip ? "no record yet" : "the owner's filter files aren't there";
    mergeTerms(d);
    const d2 = digests()!;
    const en = readNoFollow(p("enabled"), 64), last = st.last, enabled = typeof en === "string" ? "" : en.toString().trim();
    const gone = !!last && git(e, mirror, ["merge-base", "--is-ancestor", last.commit, tip]) === null;
    const due = !last || gone || last.owner !== d2.owner || last.added !== d2.addedHash ||
      (last.commit !== tip && C.touches((git(e, mirror, ["diff", "--name-only", last.commit, tip]) ?? "").split("\n")));
    if (!due) return "up to date";
    const flag = st.dry[enabled];
    const enabledOk = !!flag && flag.pass && flag.owner === d2.owner;
    const k = [d2.owner, d2.addedHash, enabled];
    if (st.wait && now - st.wait.at < C.DAY && (st.wait.key === k.join() || st.wait.key === [tip, ...k].join())) return "waiting after a refusal";
    if (!enabledOk && Object.values(st.dry).some((x) => x.owner === d2.owner && x.at > (st.last?.at ?? 0))) return "uploads are off until the owner enables the dry run";
    try { pin(tip, d2); } catch (x) { raise("surface-off", (x as Error).message); st.wait = { key: k.join(), at: now }; return "the run copy failed"; }
    const c = check();
    if (!enabledOk) { dryLine(c, d2.owner, now); return "dry run sent"; }
    if (c.code !== 0 || !c.counts || !c.approval) {
      raise("surface-off", `the check failed (exit ${c.code})${c.counts ? `, ${c.counts.rowsIn} rows in, ${c.counts.up} up` : ""}`);
      st.wait = { key: k.join(), at: now };
      return "the check failed";
    }
    const B = flag.at > (last?.at ?? 0) ? flag.left : last!.left;
    const g = C.gate(c.counts, B);
    if (g !== "ok") {
      raise(g === "jump" ? "surface-dropped" : "surface-empty", `${C.leftOf(c.counts)} rows left out, ${c.counts.up} up`);
      if (g === "jump") dryLine(c, d2.owner, now);
      st.wait = { key: [tip, ...k].join(), at: now };
      return g === "jump" ? "held: rows left out jumped" : "held: the list is empty";
    }
    // Point 10 and 1: one active key, the feed's own; the policy unchanged since it was pinned.
    const again = digests();
    if (!again || again.owner !== d2.owner || again.addedHash !== d2.addedHash) return "the policy changed while it was prepared";
    if ((await rotation(o, entry, old, e.now())) !== null) return "the rotation isn't proven";
    if (gone) log(`the last uploaded commit ${last!.commit.slice(0, 12)} is gone (a force push): one full upload`);
    writeAtomic(p("left-out.txt"), c.text.toString("utf8"));
    const r = side<{ code: number }>(e.asSurface, "export", { args: [...base(gone), "--put", `https://${C.PUT_HOST}/snapshot`, "--approved", c.approval[0], "--approve", c.approval[1]], tokens: o.tokens }, e);
    if (r?.code !== 0) {
      raise("surface-off", `the upload failed (exit ${r?.code ?? "none"}), ${c.counts.rowsIn} rows in, ${c.counts.up} up`);
      st.wait = { key: k.join(), at: now };
      return "the upload failed";
    }
    st.last = { commit: tip, owner: d2.owner, added: d2.addedHash, left: C.leftOf(c.counts), up: c.counts.up, at: now };
    st.started = true;
    st.wait = undefined;
    clearAll();
    log(`uploaded: ${c.counts.rowsIn} rows in, ${C.leftOf(c.counts)} left out, ${c.counts.up} up`);
    return "uploaded";
  }

  return {
    tick: async () => {
      dir(F, 0o711);
      const fd = takeLock(join(F, ".lock"));
      if (fd === null) return "another run holds the lock";
      let why = "";
      try { why = await tick(); } catch (x) { why = `stopped: ${(x as Error).message}`; raise("surface-off", why); }
      finally {
        const t = (ms?: number) => (ms ? new Date(ms).toISOString().slice(0, 16).replace("T", " ") : "never");
        const entry = existsSync(p("key", "surface.pub.entry")) ? readFileSync(p("key", "surface.pub.entry"), "utf8").trim() : "none yet";
        writeAtomic(p("status.txt"), `surface feed: ${why}${said.length ? ` (${said.join("; ")})` : ""}; key-list line ${entry}; old material: ${rot.a?.verdict === "pass" ? "checked live" : "not checked"}; ` +
          `rotation: ${rot.b?.pass ? "proven" : "not proven"}; last upload ${t(st.last?.at)}${st.last ? ` (${st.last.up} up, ${st.last.left} left out)` : ""}\n`, 0o644);
        save();
        closeSync(fd);
      }
      return why;
    },
    state: () => st, rotation: () => rot, pin, check, digests,
  };
}

if (import.meta.main) {
  const e = defaults();
  for (;;) {
    const feed = makeFeed(e);
    await feed.tick();
    await Bun.sleep(60_000);
  }
}
