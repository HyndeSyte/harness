// ChatGPT sign-in for the Codex seat, from Dane's phone: a page on the add-on's
// Ingress (<Cain page>/codex) starts `codex login --device-auth` and shows the
// link and the one-time code, so he signs in with no terminal typing.
// Read 2026-11-08 (learn.chatgpt.com/docs/auth): device code sign-in is in beta and
// must first be turned on in ChatGPT's security settings; without it Codex falls
// back to a browser login that can't finish on a headless box. Codes last 15 minutes.
import { spawnSync } from "node:child_process";
import { closeSync, constants, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { classifyCodex, codexAuthValid, codexAuthVersion, codexStanding, type CodexStanding, type CodexStatus, type SeatHealthEntry } from "./seats/openai.ts";

export type LoginPhase = "idle" | "starting" | "waiting" | "signed_in" | "expired" | "attention" | "failed" | "needs_setting";
export type LoginState = { phase: LoginPhase; url?: string; code?: string; until?: string; message?: string };

export type Proc = { output: (cb: (chunk: string) => void) => void; exited: Promise<number>; kill: () => void };
export type Spawn = (cmd: string[], env: Record<string, string>) => Proc;

const ANSI = /\x1b\[[0-9;?]*[ -\/]*[@-~]|\x1b\][^\x07]*\x07/g;

export function parseDeviceOutput(raw: string): { url?: string; code?: string; fallback: boolean } {
  const text = raw.replace(ANSI, "");
  const url = text.match(/https:\/\/(?:auth\.openai\.com|chatgpt\.com|auth\.chatgpt\.com)\/[^\s"'<>]*/)?.[0];
  const code = text.match(/\b([A-Z0-9]{4,5}-[A-Z0-9]{4,6})\b/)?.[1];
  // The browser flow (a localhost callback or an authorize link) means device code is off.
  const fallback = !code && /localhost:\d+|127\.0\.0\.1:\d+|oauth\/authorize/i.test(text);
  return { url: code ? url : undefined, code, fallback };
}

export const bunSpawn: Spawn = (cmd, env) => {
  const p = Bun.spawn(cmd, { env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const listeners: ((c: string) => void)[] = [];
  const pump = async (s: ReadableStream<Uint8Array>) => {
    const dec = new TextDecoder();
    for await (const chunk of s as any) { const t = dec.decode(chunk, { stream: true }); for (const l of listeners) l(t); }
  };
  pump(p.stdout); pump(p.stderr);
  return { output: (cb) => listeners.push(cb), exited: p.exited, kill: () => { try { p.kill(); } catch { /* gone */ } } };
};

export type StatusCheck = { at: number; version: string | null; result: CodexStatus };
const CHECK_EVERY_MS = 60_000;

export class CodexLogin {
  private st: LoginState = { phase: "idle" };
  private proc?: Proc;
  private timer?: ReturnType<typeof setTimeout>;
  private check?: StatusCheck;
  private checking = false;
  constructor(private o: { bin?: string; home: string; spawn?: Spawn; now?: () => Date; limitMs?: number; signedIn?: () => boolean;
    health?: () => SeatHealthEntry; statusTimeoutMs?: number }) {
    this.recover();
  }

  private auth() { return join(this.o.home, "auth.json"); }
  private backup() { return join(this.o.home, "auth.json.before-signin"); }
  private ms() { return (this.o.now ?? (() => new Date()))().getTime(); }
  private env() { return { PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin", CODEX_HOME: this.o.home, HOME: this.o.home, LANG: "C.UTF-8", NO_COLOR: "1" }; }

  // The file is there (the raw fact; signedIn is its test hook).
  signedIn(): boolean { return this.o.signedIn?.() ?? existsSync(this.auth()); }

  // Whether the sign-in works: the file, the seat's latest health and Codex's own status check.
  // refresh starts a status check in the background, at most one a minute; without it only a
  // check already made counts (the runner's availability check never spawns one).
  standing(refresh = false): CodexStanding {
    const present = this.signedIn();
    if (refresh && present) this.refresh();
    const version = codexAuthVersion(this.o.home);
    const status = this.check && this.check.version === version ? this.check.result : "unknown";
    let health: SeatHealthEntry;
    try { health = this.o.health?.(); } catch { health = undefined; }
    return codexStanding({ present, version, health, status });
  }

  private refresh() {
    const now = this.ms();
    if (this.checking || this.proc || (this.check && now - this.check.at < CHECK_EVERY_MS)) return;
    this.checking = true;
    const version = codexAuthVersion(this.o.home);
    let out = "", finished = false;
    const done = (result: CodexStatus) => {
      if (finished) return;
      finished = true; clearTimeout(t); this.checking = false;
      this.check = { at: now, version, result };
    };
    let p: Proc;
    try { p = (this.o.spawn ?? bunSpawn)([this.o.bin ?? "codex", "login", "status"], this.env()); }
    catch { this.checking = false; this.check = { at: now, version, result: "unknown" }; return; }
    const t = setTimeout(() => { done("unknown"); p.kill(); }, this.o.statusTimeoutMs ?? 5_000);
    p.output((c) => { out = (out + c).slice(-4_000); });
    p.exited.then((code) => {
      const text = out.replace(ANSI, "");
      if (code === 0 && !/not logged in/i.test(text)) done("ok");
      else done(classifyCodex(text) === "auth" ? "auth" : "unknown");
    }, () => done("unknown"));
  }

  state(): LoginState {
    if (this.st.phase === "idle" || this.st.phase === "signed_in") {
      const s = this.standing(true);
      if (s.expired) return { phase: "expired", message: "Your ChatGPT sign-in has expired. Get a new code." };
      // Round 2: an auth failure Codex worded otherwise never reads as working.
      if (s.attention) return { phase: "attention", message: "Your ChatGPT sign-in may need attention. Get a new code." };
      if (s.signedIn) return this.st.message ? { phase: "signed_in", message: this.st.message } : { phase: "signed_in" };
      return { phase: "idle" };
    }
    return { ...this.st };
  }

  // A copy of the working auth.json is kept until the new sign-in ends, with the original's own
  // times (to the nanosecond), so putting it back is a single rename and its standing is what it
  // was. When the sign-in ends, however it ends (Cain 0.19.6, round 1): a valid auth.json that
  // differs from the copy is kept and the copy dropped, whatever the exit code (Codex can write a
  // good file and still exit non-zero, and a review can refresh the token meanwhile, which
  // rotates it, so the copy may hold a used one). The copy goes back only when auth.json is
  // missing, not valid, or byte-equal to it.
  private keep() {
    try {
      if (!existsSync(this.auth())) { rmSync(this.backup(), { force: true }); return; }
      const st = statSync(this.auth(), { bigint: true });
      const bytes = readFileSync(this.auth());
      // Created exclusively with mode 0600 (round 2): never a moment with wider rights.
      rmSync(this.backup(), { force: true });
      const fd = openSync(this.backup(), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
      try { let off = 0; while (off < bytes.length) off += writeSync(fd, bytes, off, bytes.length - off); fsyncSync(fd); }
      finally { closeSync(fd); }
      setTimes(this.backup(), st);
    } catch { /* none to keep */ }
  }
  // "kept": auth.json is a valid new file (the copy, if any, is gone). "restored": the copy is back
  // in place. "none": no copy, and auth.json isn't a valid new file.
  private settle(): "kept" | "restored" | "none" {
    const b = this.backup();
    const cur = readOrNull(this.auth()), old = readOrNull(b);
    try {
      if (codexAuthValid(cur) && (old === null || !cur!.equals(old))) { rmSync(b, { force: true }); return "kept"; }
      if (old === null) return "none";
      // The copy already carries the original's times, so this one rename is the whole restore.
      renameSync(b, this.auth());
      return "restored";
    } catch { return "none"; }
  }
  // After a restart in the middle of a sign-in: the copy is dropped only when auth.json is valid;
  // otherwise (missing or half-written) the copy goes back.
  private recover() {
    try {
      if (!existsSync(this.backup())) return;
      if (codexAuthValid(readOrNull(this.auth()))) rmSync(this.backup(), { force: true });
      else renameSync(this.backup(), this.auth());
    } catch { /* leave it */ }
  }

  start(): LoginState {
    if (this.proc && (this.st.phase === "starting" || this.st.phase === "waiting")) return this.state();
    mkdirSync(this.o.home, { recursive: true, mode: 0o700 });
    // Credentials in a file under /data (Home Assistant's backups keep it), never a keyring.
    writeFileSync(join(this.o.home, "config.toml"), 'cli_auth_credentials_store = "file"\n', { mode: 0o600 });
    this.keep();
    const now = new Date(this.ms());
    const limit = this.o.limitMs ?? 15 * 60_000;
    this.st = { phase: "starting", until: new Date(now.getTime() + limit).toISOString() };
    let seen = "";
    const p = (this.o.spawn ?? bunSpawn)([this.o.bin ?? "codex", "login", "--device-auth"], this.env());
    this.proc = p;
    const kept = " Nothing was changed: your earlier sign-in, if any, is as it was.";
    p.output((chunk) => {
      seen = (seen + chunk).slice(-8_000);
      const d = parseDeviceOutput(seen);
      if (d.code && d.url && this.st.phase === "starting") this.st = { ...this.st, phase: "waiting", url: d.url, code: d.code };
      else if (d.fallback && this.st.phase === "starting") {
        this.st = { phase: "needs_setting", message: "Device code sign-in is off for this ChatGPT account. In ChatGPT, open Settings, Security, turn on device code sign-in for Codex, then tap Start again." };
        p.kill();
      }
    });
    this.timer = setTimeout(() => {
      if (this.proc !== p) return;
      p.kill();
      const r = this.settle();
      this.st = { phase: "failed", message: "The code ran out after 15 minutes. Tap Start for a new one." + (r === "kept" ? " Your sign-in on file works and was kept." : kept) };
    }, limit);
    p.exited.then(() => {
      clearTimeout(this.timer);
      if (this.proc !== p) return;
      this.proc = undefined;
      const r = this.settle();
      if (r === "kept") this.check = undefined;
      if (this.st.phase === "needs_setting" || this.st.phase === "failed") return;
      // Kept means a valid auth.json new since the start: signed in, whatever the exit code.
      if (r === "kept") {
        this.st = { phase: "signed_in", message: "Signed in. Cain's OpenAI reviews use your ChatGPT plan now." };
        return;
      }
      this.st = { phase: "failed", message: "The sign-in didn't finish. Tap Start for a new code." + kept };
    });
    return this.state();
  }
}

// The openai seat's availability for the runner: off, with the sign-in fix, while the sign-in is
// missing, expired, or failed on its sign-in twice in a row (round 2). It never starts a status check
// of its own. The fix line is the same sign-in fix in each case.
export function openaiUnavailable(login: CodexLogin): { kind: "unconfigured"; detail: string } | null {
  const s = login.standing(false);
  if (s.signedIn) return null;
  if (s.expired) return { kind: "unconfigured", detail: "Codex's ChatGPT sign-in has expired or was revoked: it needs signing in again" };
  if (s.attention) return { kind: "unconfigured", detail: "Codex's ChatGPT sign-in failed twice in a row: it may need signing in again" };
  return { kind: "unconfigured", detail: s.detail };
}

function readOrNull(path: string): Buffer | null { try { return readFileSync(path); } catch { return null; } }

// The original's times (read before the copy) onto the copy, the modification time to the
// nanosecond (GNU touch), so a rename back is exact; to the microsecond when touch fails.
function setTimes(path: string, st: { atimeNs: bigint; mtimeNs: bigint }) {
  const secs = (ns: bigint) => `${ns / 1_000_000_000n}.${String(ns % 1_000_000_000n).padStart(9, "0")}`;
  utimesSync(path, Number(st.atimeNs) / 1e9, Number(st.mtimeNs) / 1e9);
  spawnSync("touch", ["-m", "-d", `@${secs(st.mtimeNs)}`, path], { stdio: "ignore" });
}

export const PAGE = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>ChatGPT sign-in for Cain</title>
<style>
  body { margin: 0; padding: 18px; background: #111; color: #eee; font: 16px system-ui, sans-serif; max-width: 34em; }
  h1 { font-size: 1.25em; } .code { font: 700 2em ui-monospace, monospace; letter-spacing: .08em; margin: .4em 0; }
  a.btn, button { display: inline-block; padding: 12px 18px; border: 0; border-radius: 8px; background: #10a37f; color: #fff; font-weight: 600; font-size: 1em; text-decoration: none; }
  .muted { color: #aaa; } button.small { padding: 8px 14px; font-size: .9em; font-weight: 500; background: #333; }
</style></head>
<body>
<h1>ChatGPT sign-in for Cain's reviews</h1>
<p class="muted">Cain's OpenAI reviewer runs on your ChatGPT plan. Sign in once; it stays signed in until ChatGPT ends it.</p>
<div id="box"><p>Checking…</p></div>
<script>
  const box = document.getElementById("box");
  const esc = (s) => String(s || "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  async function start() { await fetch("codex/start", { method: "POST" }); show(); }
  async function show() {
    let s = {};
    try { s = await (await fetch("codex/state", { cache: "no-store" })).json(); } catch (e) {}
    if (s.phase === "waiting" && /^https:\\/\\//.test(s.url || "")) {
      box.innerHTML = '<p>1. Copy this code:</p><div class="code">' + esc(s.code) + '</div>'
        + '<p>2. <a class="btn" target="_blank" rel="noopener" href="' + esc(s.url) + '">Open ChatGPT sign-in</a></p>'
        + '<p class="muted">Sign in, enter the code, and come back. This page updates by itself.</p>';
    } else if (s.phase === "signed_in") {
      box.innerHTML = '<p>Signed in. Nothing else to do.</p>'
        + '<p class="muted">Reviews say you are signed out, or you want a fresh code?</p><button class="small" id="again">Sign in again</button>';
      document.getElementById("again").onclick = start;
    } else if (s.phase === "starting") {
      box.innerHTML = '<p>Getting a code…</p>';
    } else {
      box.innerHTML = (s.message ? '<p>' + esc(s.message) + '</p>' : '<p>Not signed in.</p>') + '<button id="go">' + (s.phase === "expired" || s.phase === "attention" ? "Get a new code" : "Start sign-in") + '</button>';
      document.getElementById("go").onclick = start;
    }
  }
  show(); setInterval(show, 3000);
</script>
</body></html>
`;

// Routes, behind nginx, which admits only Home Assistant's Ingress proxy.
export async function handle(req: Request, login: CodexLogin): Promise<Response> {
  const path = new URL(req.url).pathname;
  const headers = { "cache-control": "no-store" };
  if (req.method === "GET" && path === "/codex") return new Response(PAGE, { headers: { ...headers, "content-type": "text/html; charset=utf-8" } });
  if (req.method === "GET" && path === "/codex/state") return Response.json(login.state(), { headers });
  if (req.method === "POST" && path === "/codex/start") return Response.json(login.start(), { headers });
  return new Response("not found", { status: 404 });
}
