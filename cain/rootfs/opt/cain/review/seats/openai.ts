// OpenAI seat: OpenAI's own Codex CLI, signed in with Dane's ChatGPT plan, run
// non-interactively. Read 2026-11-08 (learn.chatgpt.com/docs/non-interactive-mode,
// /docs/cli/reference, /docs/auth): `codex exec` with --ephemeral,
// --skip-git-repo-check, --sandbox read-only, -C <dir>, --output-schema <file>,
// -o <file>, --json (JSONL events; turn.completed carries usage); -c key=value for
// config (web_search = "live" for current facts); auth in $CODEX_HOME/auth.json.
// It runs in an empty folder with nothing of Cain's in its environment: no keys,
// no record, no home.
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ANSWER_SCHEMA, SeatError, prompt, validateAnswer } from "../core.ts";
import { pick } from "../models.ts";
import { type SeatAnswer, type SeatFn } from "./common.ts";

export type Exec = (cmd: string[], o: { env: Record<string, string>; signal: AbortSignal }) =>
  Promise<{ code: number; stdout: string; stderr: string }>;

export const bunExec: Exec = async (cmd, o) => {
  const p = Bun.spawn(cmd, { env: o.env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const kill = () => { try { p.kill("SIGKILL"); } catch { /* gone */ } };
  o.signal.addEventListener("abort", kill, { once: true });
  const [stdout, stderr] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  const code = await p.exited;
  o.signal.removeEventListener("abort", kill);
  return { code, stdout, stderr };
};

const CODEX_DEFAULT = "Codex default model (ChatGPT plan)";
class ModelRefused extends SeatError {}

export type CodexOptions = { bin?: string; home: string; exec?: Exec; scratch?: string };

export function codexSignedIn(home: string): boolean {
  return existsSync(join(home, "auth.json"));
}

// When auth.json was last written (a new sign-in writes it), or null when there is none.
export function codexAuthAt(home: string): number | null {
  try { return statSync(join(home, "auth.json")).mtimeMs; } catch { return null; }
}

// Which auth.json a run used (Cain 0.19.6, round 1): its size, its modification time in
// nanoseconds and a short hash of its bytes. Never the token or the file's contents.
export function codexAuthVersion(home: string): string | null {
  try {
    const p = join(home, "auth.json");
    const st = statSync(p, { bigint: true });
    const hash = createHash("sha256").update(readFileSync(p)).digest("hex").slice(0, 12);
    return `${st.size}:${st.mtimeNs}:${hash}`;
  } catch { return null; }
}

// A usable auth.json (round 2): a tokens object holding a non-empty refresh_token or access_token,
// or a non-empty OPENAI_API_KEY string. A half-written file, {"tokens":null}, tokens:{} or a null
// key is not.
export function codexAuthValid(bytes: Buffer | null): boolean {
  if (!bytes) return false;
  const filled = (v: unknown) => typeof v === "string" && v.length > 0;
  try {
    const j = JSON.parse(bytes.toString("utf8"));
    if (!j || typeof j !== "object" || Array.isArray(j)) return false;
    const t = j.tokens;
    const tokens = !!t && typeof t === "object" && !Array.isArray(t) && (filled(t.refresh_token) || filled(t.access_token));
    return tokens || filled(j.OPENAI_API_KEY);
  } catch { return false; }
}

// Codex saying the credential itself is gone: the refresh token revoked, invalidated or
// expired; signed out; logged in to another account. A bare 401 or "sign in" is not enough.
export function codexCredentialGone(text: string | undefined): boolean {
  const t = (text ?? "").toLowerCase();
  return /refresh[ _-]?token[^.]{0,60}?\b(revoked|invalidated|expired)\b|refresh_token_(revoked|invalidated|expired)|\bsigned out\b|\blogged out\b|(logged|signed) in (to|with|as|into) (a different|another) account/.test(t);
}

// Whether the ChatGPT sign-in works, not only whether its file is there (Cain 0.19.6). auth.json
// stays in place after OpenAI revokes the refresh token, so a file alone read as signed in while
// every review failed. Signed out: no file. Expired: a run on this very auth.json failed with kind
// auth and a credential-gone message from Codex, or Codex's own status check said so for this very
// file. Needs attention (round 2): any other auth failure on this file; two in a row with no
// success between them turn the seat off too, so wording Codex uses that the list doesn't know
// never reads as working. An unconfigured failure never counts (it is the seat being off), and a
// run that started on an earlier file never counts against a new one. A failure recorded before
// 0.19.6 (no version) counts against this file when the file is not newer than the failure. The
// last credential failure and the auth failure streak are kept in their own fields (credential,
// attention), so the seat being off doesn't overwrite the evidence. "unknown" from the status
// check changes nothing.
export type CodexStatus = "ok" | "auth" | "unknown";
export type CredentialFailure = { at: string; kind: string; detail?: string; auth_version?: string };
export type AuthStreak = { at: string; detail?: string; auth_version?: string; count: number };
export type SeatHealthEntry = { ok: boolean; at: string; kind?: string; detail?: string; auth_version?: string;
  credential?: CredentialFailure; attention?: AuthStreak } | undefined;
export type CodexStanding = { signedIn: boolean; expired: boolean; attention: boolean; detail: string };
export const EXPIRED_DETAIL = "the ChatGPT sign-in has expired or was revoked";
export const ATTENTION_DETAIL = "the ChatGPT sign-in failed twice in a row and may need signing in again";

// Whether a recorded failure is about this auth.json version: the same version, or, for one recorded
// before 0.19.6 with none, a file whose modification time (carried in the version) is not newer.
export function failureOnFile(f: { at?: string; auth_version?: string } | undefined, version: string | null | undefined): boolean {
  if (!f || !version) return false;
  if (f.auth_version) return f.auth_version === version;
  const ns = version.split(":")[1], at = Date.parse(f.at ?? "");
  if (!ns || !/^\d+$/.test(ns) || !Number.isFinite(at)) return false;
  return BigInt(ns) <= BigInt(at) * 1_000_000n;
}
export function credentialFailed(f: { at?: string; kind?: string; detail?: string; auth_version?: string } | undefined, version: string | null): boolean {
  return !!f && f.kind === "auth" && failureOnFile(f, version) && codexCredentialGone(f.detail);
}
// How many auth failures in a row, with no success between them, this auth.json has had.
export function authStreak(h: SeatHealthEntry, version: string | null): number {
  if (!h) return 0;
  let n = h.attention && failureOnFile(h.attention, version) ? h.attention.count : 0;
  if (!h.ok && h.kind === "auth" && failureOnFile(h, version)) n = Math.max(n, 1);
  return n;
}
export function codexStanding(o: { present: boolean; version: string | null; health?: SeatHealthEntry; status?: CodexStatus }): CodexStanding {
  if (!o.present) return { signedIn: false, expired: false, attention: false, detail: "Codex isn't signed in to ChatGPT yet" };
  const h = o.health;
  const failed = !!h && (credentialFailed(h.credential, o.version) || (!h.ok && credentialFailed(h, o.version)));
  if (o.status === "auth" || failed) return { signedIn: false, expired: true, attention: false, detail: EXPIRED_DETAIL };
  const streak = authStreak(h, o.version);
  if (streak >= 2) return { signedIn: false, expired: false, attention: true, detail: ATTENTION_DETAIL };
  return { signedIn: true, expired: false, attention: streak === 1, detail: "" };
}

// What went wrong, from Codex's own words.
export function classifyCodex(text: string): "auth" | "quota" | "transient" {
  const t = text.toLowerCase();
  // Round 2: Codex's own codes too (refresh_token_reused, token_expired, invalid_grant), not only its prose.
  if (/not logged in|log ?in again|log ?out|logged out|signed out|please (re-?)?login|unauthori[sz]ed|unauthenticated|\b401\b|refresh[ _-]?token|token[ _-](has )?expired|invalid[ _-]grant|sign(ing)? ?in/.test(t)) return "auth";
  if (/usage limit|rate limit|\b429\b|quota|too many requests|limit reached/.test(t)) return "quota";
  return "transient";
}

// Codex, or the plan, refusing the model itself (one it doesn't have, or that needs a newer Codex): not a busy one,
// and never a sign-in or usage-limit failure.
export function codexModelRefused(text: string): boolean {
  return classifyCodex(text) === "transient"
    && /model[^.]{0,80}?\b(not (supported|found|available)|unsupported|does not exist|doesn't exist|requires a newer version)|model_not_found|(unsupported|unknown|invalid) model/i.test(text.replace(/(\d)\.(\d)/g, "$1-$2"));
}

export function codexSeat(o: CodexOptions): SeatFn {
  const bin = o.bin ?? "codex";
  const exec = o.exec ?? bunExec;
  return async (input) => {
    if (!codexSignedIn(o.home)) throw new SeatError("unconfigured", "Codex isn't signed in to ChatGPT yet");
    const version = codexAuthVersion(o.home) ?? undefined;
    const { model } = pick("openai", input.brief, input.selftest);
    try {
      let a: SeatAnswer;
      try { a = await run(input, model); }
      catch (e) {
        // Cain 0.35.33: a refused model runs once more on Codex's own default, and the result says so.
        if (!(e instanceof ModelRefused)) throw e;
        const note = `Codex default model (${model} was refused)`;
        try { a = await run(input); } catch (x) { if (x instanceof SeatError) x.model = note; throw x; }
        if (a.model === CODEX_DEFAULT) a.model = note; else a.model += ` (${model} was refused)`;
      }
      return { ...a, auth_version: version };
    } catch (e) { if (e instanceof SeatError) e.auth_version = version; throw e; }
  };
  async function run(input: Parameters<SeatFn>[0], asked?: string): Promise<SeatAnswer> {
    const tmp = mkdtempSync(join(o.scratch ?? tmpdir(), "codex-review-"));
    try {
      const work = join(tmp, "work"); mkdirSync(work);
      const home = join(tmp, "home"); mkdirSync(home);
      const schema = join(tmp, "schema.json"), out = join(tmp, "answer.json");
      writeFileSync(schema, JSON.stringify(ANSWER_SCHEMA));
      const p = prompt(input.brief, input.role === "facts" ? "facts" : input.role);
      const cmd = [bin, "exec", "--ephemeral", "--skip-git-repo-check", "--sandbox", "read-only", "-C", work,
        "--output-schema", schema, "-o", out, "--json"];
      if (asked) cmd.push("-m", asked);
      cmd.push("-c", `model_reasoning_effort="${pick("openai", input.brief, input.selftest).effort}"`);
      if (input.brief.needs_facts && !input.selftest) cmd.push("-c", 'web_search="live"');
      cmd.push(`${p.system}\n\n${p.user}`);
      const env = { PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin", CODEX_HOME: o.home, HOME: home, LANG: "C.UTF-8" };
      let r;
      try { r = await exec(cmd, { env, signal: input.signal }); }
      catch (e) { throw new SeatError(input.signal.aborted ? "timeout" : "transient", `Codex didn't run: ${(e as Error).message.slice(0, 120)}`); }
      if (input.signal.aborted) throw new SeatError("timeout", "no answer before the seat's deadline");
      let model = "", usage = { input: 0, output: 0 }, problem = "";
      for (const line of r.stdout.split("\n")) {
        if (!line.trim().startsWith("{")) continue;
        let ev: any; try { ev = JSON.parse(line); } catch { continue; }
        if (typeof ev.model === "string") model = ev.model;
        if (typeof ev?.thread?.model === "string") model = ev.thread.model;
        // Codex names a model only when it moved the run to another one (exec 0.167.0).
        const moved = ev.item?.type === "error" ? /^model rerouted: \S+ -> (\S+)/.exec(String(ev.item.message ?? "")) : null;
        if (moved) model = asked ? `${asked} (answered as ${moved[1]})` : moved[1];
        if (ev.type === "turn.completed" && ev.usage) usage = {
          input: Number(ev.usage.input_tokens ?? 0) + Number(ev.usage.cached_input_tokens ?? 0),
          output: Number(ev.usage.output_tokens ?? 0) + Number(ev.usage.reasoning_output_tokens ?? 0) };
        if (ev.type === "turn.failed" || ev.type === "error") problem += ` ${ev.error?.message ?? ev.message ?? ""}`;
      }
      if (r.code !== 0 || problem.trim()) {
        const words = `${problem} ${r.stderr}`.trim();
        const said = `Codex: ${words.replace(/\s+/g, " ").slice(0, 200) || `exit ${r.code}`}`;
        if (asked && codexModelRefused(words)) throw new ModelRefused("transient", said);
        throw new SeatError(classifyCodex(words), said, 0, model || undefined);
      }
      if (!existsSync(out)) throw new SeatError("bad_output", "Codex finished without a final answer");
      const v = validateAnswer(readFileSync(out, "utf8"));
      if (!v.answer) throw new SeatError("bad_output", v.error!);
      return { ...v.answer, model: model || asked || CODEX_DEFAULT, cost_usd: 0, tokens: usage };
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
}
