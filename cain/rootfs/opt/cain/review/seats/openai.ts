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

export type CodexOptions = { bin?: string; home: string; model?: string; exec?: Exec; scratch?: string };

export function codexSignedIn(home: string): boolean {
  return existsSync(join(home, "auth.json"));
}

// When auth.json was last written (a new sign-in writes it), or null when there is none.
export function codexAuthAt(home: string): number | null {
  try { return statSync(join(home, "auth.json")).mtimeMs; } catch { return null; }
}

// Which auth.json a run used (Cain 0.19.5, round 1): its size, its modification time in
// nanoseconds and a short hash of its bytes. Never the token or the file's contents.
export function codexAuthVersion(home: string): string | null {
  try {
    const p = join(home, "auth.json");
    const st = statSync(p, { bigint: true });
    const hash = createHash("sha256").update(readFileSync(p)).digest("hex").slice(0, 12);
    return `${st.size}:${st.mtimeNs}:${hash}`;
  } catch { return null; }
}

// A usable auth.json: JSON with a tokens or API key field. A half-written file is not.
export function codexAuthValid(bytes: Buffer | null): boolean {
  if (!bytes) return false;
  try {
    const j = JSON.parse(bytes.toString("utf8"));
    if (!j || typeof j !== "object" || Array.isArray(j)) return false;
    return (j.tokens != null && j.tokens !== "" && j.tokens !== false) || (typeof j.OPENAI_API_KEY === "string" && j.OPENAI_API_KEY.length > 0);
  } catch { return false; }
}

// Codex saying the credential itself is gone: the refresh token revoked, invalidated or
// expired; signed out; logged in to another account. A bare 401 or "sign in" is not enough.
export function codexCredentialGone(text: string | undefined): boolean {
  const t = (text ?? "").toLowerCase();
  return /refresh[ _-]?token[^.]{0,60}?\b(revoked|invalidated|expired)\b|refresh_token_(revoked|invalidated|expired)|\bsigned out\b|\blogged out\b|(logged|signed) in (to|with|as|into) (a different|another) account/.test(t);
}

// Whether the ChatGPT sign-in works, not only whether its file is there (Cain 0.19.5). auth.json
// stays in place after OpenAI revokes the refresh token, so a file alone read as signed in while
// every review failed. Signed out: no file. Expired (round 1): a run that started on this very
// auth.json (same version) failed with kind auth and a credential-gone message from Codex, or
// Codex's own status check said so for this very file. An unconfigured failure never counts (it
// is the seat being off), and a run that started on an earlier file never counts against a new
// one. The last credential failure is kept in its own field (credential), so the seat being off
// for it doesn't overwrite the evidence. "unknown" from the status check changes nothing.
export type CodexStatus = "ok" | "auth" | "unknown";
export type CredentialFailure = { at: string; kind: string; detail?: string; auth_version: string };
export type SeatHealthEntry = { ok: boolean; at: string; kind?: string; detail?: string; auth_version?: string; credential?: CredentialFailure } | undefined;
export type CodexStanding = { signedIn: boolean; expired: boolean; detail: string };
export const EXPIRED_DETAIL = "the ChatGPT sign-in has expired or was revoked";
export function credentialFailed(f: { kind?: string; detail?: string; auth_version?: string } | undefined, version: string | null): boolean {
  return !!f && !!version && f.kind === "auth" && f.auth_version === version && codexCredentialGone(f.detail);
}
export function codexStanding(o: { present: boolean; version: string | null; health?: SeatHealthEntry; status?: CodexStatus }): CodexStanding {
  if (!o.present) return { signedIn: false, expired: false, detail: "Codex isn't signed in to ChatGPT yet" };
  const h = o.health;
  const failed = !!h && (credentialFailed(h.credential, o.version) || (!h.ok && credentialFailed(h, o.version)));
  if (o.status === "auth" || failed) return { signedIn: false, expired: true, detail: EXPIRED_DETAIL };
  return { signedIn: true, expired: false, detail: "" };
}

// What went wrong, from Codex's own words.
export function classifyCodex(text: string): "auth" | "quota" | "transient" {
  const t = text.toLowerCase();
  if (/not logged in|log ?in again|please (re-?)?login|unauthori[sz]ed|\b401\b|refresh token|token (has )?expired|sign in/.test(t)) return "auth";
  if (/usage limit|rate limit|\b429\b|quota|too many requests|limit reached/.test(t)) return "quota";
  return "transient";
}

export function codexSeat(o: CodexOptions): SeatFn {
  const bin = o.bin ?? "codex";
  const exec = o.exec ?? bunExec;
  return async (input) => {
    if (!codexSignedIn(o.home)) throw new SeatError("unconfigured", "Codex isn't signed in to ChatGPT yet");
    const version = codexAuthVersion(o.home) ?? undefined;
    try { return { ...(await run(input)), auth_version: version }; }
    catch (e) { if (e instanceof SeatError) e.auth_version = version; throw e; }
  };
  async function run(input: Parameters<SeatFn>[0]): Promise<SeatAnswer> {
    const tmp = mkdtempSync(join(o.scratch ?? tmpdir(), "codex-review-"));
    try {
      const work = join(tmp, "work"); mkdirSync(work);
      const home = join(tmp, "home"); mkdirSync(home);
      const schema = join(tmp, "schema.json"), out = join(tmp, "answer.json");
      writeFileSync(schema, JSON.stringify(ANSWER_SCHEMA));
      const p = prompt(input.brief, input.role === "facts" ? "facts" : input.role);
      const cmd = [bin, "exec", "--ephemeral", "--skip-git-repo-check", "--sandbox", "read-only", "-C", work,
        "--output-schema", schema, "-o", out, "--json"];
      if (o.model) cmd.push("-m", o.model);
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
        if (ev.type === "turn.completed" && ev.usage) usage = {
          input: Number(ev.usage.input_tokens ?? 0) + Number(ev.usage.cached_input_tokens ?? 0),
          output: Number(ev.usage.output_tokens ?? 0) + Number(ev.usage.reasoning_output_tokens ?? 0) };
        if (ev.type === "turn.failed" || ev.type === "error") problem += ` ${ev.error?.message ?? ev.message ?? ""}`;
      }
      if (r.code !== 0 || problem.trim()) {
        const words = `${problem} ${r.stderr}`.trim();
        throw new SeatError(classifyCodex(words), `Codex: ${words.replace(/\s+/g, " ").slice(0, 200) || `exit ${r.code}`}`);
      }
      if (!existsSync(out)) throw new SeatError("bad_output", "Codex finished without a final answer");
      const v = validateAnswer(readFileSync(out, "utf8"));
      if (!v.answer) throw new SeatError("bad_output", v.error!);
      return { ...v.answer, model: model || o.model || "Codex default model (ChatGPT plan)", cost_usd: 0, tokens: usage };
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
}
