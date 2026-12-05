// The cut check (Cain 0.26.0), by the owner's review rule (rules/R-013 in the record). After a change's third and
// last outside review round, if a serious finding is left, Cain may cut (remove) the parts the finding is about. Then
// ONE check of the cut, by one outside model that did not write it (OpenAI if healthy, else Gemini; never a Claude
// stand-in), on the cut diff only, asks: does it remove each serious risk, does it add a serious one, does what is
// left pass its tests. Pass: the normal Ship card for exactly the cut head, with the last round's line and the cut
// check's. Fail: held, with no second cut and no second check. The check is not a round.
//
//   review.sh cut-check <brief.json>
//   {"id": "<date>-<slug>", "pr": "<the held change's pull request url>", "reviewed_head": "<the head its last round
//    reviewed>", "cut_head": "<the cut head>", "cut": "<a short statement of what was cut>", "label": "<label>"}
//
// What the brief may say is only a pointer: the owner, repository and target branch, and the reviewed head, come from
// the held change's own round record (the runner's rounds file and queue), never from the brief, and a brief whose
// pull request or reviewed head isn't that record's is refused. The runner fetches both heads itself, over https from
// GitHub with no credentials, into a fresh git folder in a directory only it (root) can write, with no system, global
// or repo-local config honoured, and diffs reviewed head to cut head there. The statement is labelled a claim, and a
// statement with a line that looks like a diff line (starting with +, - or @) is refused, so it can never pose as the
// diff. The privacy check runs over the whole brief that goes out, as for any review; the usage guard too.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ID, LABELS, LIMITS, REVIEW_HEAD, REVIEW_PR, changeKeyOf, safeId, type Label } from "./core.ts";
import { diffBody, readDiff } from "./diff.ts";
import { countedRounds, decisionOf, groupOf, type ChangeRec, type Rounds } from "./rounds.ts";

export const CUT_KIND = "cut-check";
export const CUT_FIELDS = ["kind", "id", "pr", "reviewed_head", "cut_head", "cut", "label"] as const;
export const CUT_MAX = 1_500;
export type CutBrief = { id: string; pr: string; reviewed_head: string; cut_head: string; cut: string; label?: Label };

// A line that looks like a diff line: starting with +, - or @ (after any indent).
export const DIFFISH = /^\s*[+\-@]/m;

export function checkCutBrief(j: any): { brief?: CutBrief; error?: string } {
  if (!j || typeof j !== "object" || Array.isArray(j)) return { error: "not an object" };
  if (Object.keys(j).some((k) => !(CUT_FIELDS as readonly string[]).includes(k)))
    return { error: `a field that isn't allowed; a cut check's brief has only ${CUT_FIELDS.join(", ")}` };
  if (j.kind !== undefined && j.kind !== CUT_KIND) return { error: `kind must be ${CUT_KIND}` };
  if (typeof j.id !== "string" || !ID.test(j.id) || !safeId(j.id)) return { error: "id: 3 to 64 of a-z, 0-9 and -, starting with a letter or digit" };
  if (typeof j.pr !== "string" || !REVIEW_PR.test(j.pr))
    return { error: "pr must be the held change's pull request address: https://github.com/HyndeSyte/harness/pull/<number>" };
  if (typeof j.reviewed_head !== "string" || !REVIEW_HEAD.test(j.reviewed_head)) return { error: "reviewed_head must be the full 40-character head sha the last round reviewed" };
  if (typeof j.cut_head !== "string" || !REVIEW_HEAD.test(j.cut_head)) return { error: "cut_head must be the cut's full 40-character head sha" };
  if (j.reviewed_head.toLowerCase() === j.cut_head.toLowerCase()) return { error: "cut_head is the reviewed head itself: nothing was cut" };
  if (typeof j.cut !== "string" || !j.cut.trim()) return { error: "cut must say, in a line or two, what was cut" };
  if (j.cut.length > CUT_MAX) return { error: `cut is over ${CUT_MAX} characters: say what was cut in a line or two; the runner makes the diff itself` };
  if (DIFFISH.test(j.cut)) return { error: "cut has a line that looks like a diff line (starting with +, - or @): say what was cut in words; the runner makes the diff itself" };
  if (j.label !== undefined && !LABELS.includes(j.label)) return { error: `label must be one of ${LABELS.join(", ")}` };
  const b: CutBrief = { id: j.id, pr: j.pr, reviewed_head: j.reviewed_head.toLowerCase(), cut_head: j.cut_head.toLowerCase(), cut: j.cut.trim() };
  if (j.label !== undefined) b.label = j.label;
  return { brief: b };
}
export function parseCutBrief(raw: string): { brief?: CutBrief; error?: string } {
  let j: any;
  try { j = JSON.parse(raw); } catch { return { error: "not JSON" }; }
  return checkCutBrief(j);
}
// Whether an inbox file is a cut check's brief rather than a review's.
export function isCutBrief(raw: string): boolean {
  try { const j = JSON.parse(raw); return !!j && typeof j === "object" && j.kind === CUT_KIND; } catch { return false; }
}

const PULL = /^https:\/\/github\.com\/([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100})\/pull\/([1-9][0-9]*)$/i;
// Every Ship card is for a pull request into main (RELEASING.md): the target branch is never the brief's.
export const CUT_BASE = "main";

export type CutAdmit = { ok: true; key: string; pr: string; owner: string; repo: string; base: string; reviewed: string; last_id: string }
  | { ok: false; why: string };

// Whether a cut check may run for this brief, from the rounds file alone (the runner's own record). reviewedHead: the
// head a round reviewed, from its record or, for a round kept before 0.26.0, its queue file (null: not known).
export function admitCut(r: Rounds, b: CutBrief, cap: number, reviewedHead: (id: string, key: string) => string | null): CutAdmit {
  const key = changeKeyOf({ pr: b.pr });
  const none = " Nothing was queued.";
  if (!key) return { ok: false, why: `refused: the brief doesn't name a held change.${none}` };
  const group = groupOf(r, key);
  const own: ChangeRec | undefined = r.changes[key];
  if (!own || !own.rounds.length) return { ok: false, why: `refused: ${key} has no review rounds on record, so it isn't a held change.${none}` };
  // The pull request comes from the record: the brief must name the record's own.
  if (!own.pr || own.pr.toLowerCase() !== b.pr.toLowerCase()) return { ok: false, why: `refused: the pull request the brief names isn't ${key}'s on record.${none}` };
  const m = PULL.exec(own.pr);
  if (!m) return { ok: false, why: `refused: ${key}'s record doesn't name a pull request it can be fetched from.${none}` };
  // Exactly one cut check per held change, ever: one already kept anywhere in its group refuses, whatever came of it.
  const had = group.map((k) => r.changes[k]?.cut).find(Boolean);
  if (had) return { ok: false, why: `refused: ${key} already had its one cut check (${had.id}). No second cut and no second check: it stays as that check left it.${none}` };
  const done = countedRounds(r, key);
  if (done.length < cap) return { ok: false, why: `refused: ${key} has had ${done.length} of its ${cap} review rounds: a cut check comes only after the last one. Submit its next round as usual.${none}` };
  const d = decisionOf(r, key);
  const last = done[done.length - 1];
  if (!d || d.round < done.length || d.lost || !(d.serious > 0) || last.state !== "answered")
    return { ok: false, why: `refused: ${key}'s last round didn't leave a serious finding${d?.lost ? " (it was lost)" : ""}, so it isn't held by the review rule and there's nothing to cut-check.${none}` };
  const reviewed = (last.head ?? reviewedHead(last.id, last.key))?.toLowerCase() ?? null;
  if (!reviewed || !REVIEW_HEAD.test(reviewed)) return { ok: false, why: `refused: the head ${key}'s last round reviewed isn't on record, so the cut can't be diffed from it.${none}` };
  if (reviewed !== b.reviewed_head) return { ok: false, why: `refused: the reviewed head the brief names isn't the one ${key}'s last round reviewed (${reviewed}).${none}` };
  return { ok: true, key, pr: own.pr, owner: m[1], repo: m[2], base: CUT_BASE, reviewed, last_id: last.id };
}

// The body the seat reads: the statement as a claim, then the runner's own diff. Room is left for the claim.
export function cutBody(cut: string, diffPart: string): string {
  return `<claim>\nThe author's statement of what was cut (a claim, not a fact; judge from the diff below):\n${cut}\n</claim>\n\n${diffPart}`;
}
export const CUT_ROOM = LIMITS.body - CUT_MAX - 400;

// The cut diff, fetched and made by the runner itself (root): a fresh bare git folder under dir (made 0700, so only
// root can write it), its repo-local config emptied, no system or global config read, no credential helper and no
// terminal prompt; both heads fetched from GitHub over https by sha, checked to be those very commits; then the diff
// from the reviewed head to the cut head (two dots: exactly what changed between them). The folder is removed after.
// remote: where the fetch goes (GitHub's https address; a test's own repository).
export type CutDiff = { ok: true; diff: string } | { ok: false; why: string };
export function fetchCutDiff(o: { dir: string; owner: string; repo: string; reviewed: string; head: string;
  remote?: (owner: string, repo: string) => string; timeoutMs?: number }): CutDiff {
  const url = o.remote ? o.remote(o.owner, o.repo) : `https://github.com/${o.owner}/${o.repo}.git`;
  let work = "";
  try {
    mkdirSync(o.dir, { recursive: true, mode: 0o700 });
    chmodSync(o.dir, 0o700);
    work = mkdtempSync(join(o.dir, "cut-"));
    chmodSync(work, 0o700);
    const env: Record<string, string> = { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: work, GIT_TERMINAL_PROMPT: "0",
      GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_ATTR_NOSYSTEM: "1", GIT_ASKPASS: "/bin/false", SSH_ASKPASS: "/bin/false" };
    for (const k of ["HTTPS_PROXY", "https_proxy", "NO_PROXY", "no_proxy", "GIT_SSL_CAINFO", "SSL_CERT_FILE"]) { const v = process.env[k]; if (v) env[k] = v; }
    const git = (args: string[]) => spawnSync("git", ["-c", "credential.helper=", "-c", "core.hooksPath=/dev/null", "-c", "protocol.allow=never",
      "-c", "protocol.https.allow=always", "-c", "protocol.file.allow=" + (o.remote ? "always" : "never"), "-c", "fetch.fsckObjects=true",
      "--git-dir", join(work, "repo.git"), ...args], { encoding: "utf8", env, timeout: o.timeoutMs ?? 120_000, maxBuffer: 64 * 1024 * 1024 });
    const init = git(["init", "--quiet", "--bare", join(work, "repo.git")]);
    if (init.status !== 0) return { ok: false, why: "the runner couldn't make its git folder for the cut" };
    // Nothing of a repo-local config is honoured: the one git init wrote is emptied before anything is read.
    writeFileSync(join(work, "repo.git", "config"), "", { mode: 0o600 });
    const f = git(["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", url, `+${o.reviewed}:refs/cut/reviewed`, `+${o.head}:refs/cut/head`]);
    if (f.status !== 0) {
      const err = String(f.stderr ?? "");
      if (/not our ref|unadvertised object|couldn't find remote ref|no such remote ref|upload-pack: not our ref/i.test(err))
        return { ok: false, why: "GitHub doesn't have one of the two heads (push the cut head first)" };
      return { ok: false, why: `the runner couldn't fetch the two heads from GitHub (${err.split(/\r?\n/).map((l) => l.trim()).find(Boolean)?.slice(0, 120) || `git exit ${f.status}`})` };
    }
    for (const [ref, sha] of [["refs/cut/reviewed", o.reviewed], ["refs/cut/head", o.head]] as const) {
      const v = git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
      if (v.status !== 0 || String(v.stdout).trim().toLowerCase() !== sha) return { ok: false, why: "GitHub sent something other than the two heads" };
    }
    return readDiff(join(work, "repo.git"), "refs/cut/reviewed", "refs/cut/head", { twoDot: true });
  } catch (e) {
    return { ok: false, why: `the runner couldn't make the cut diff (${String((e as Error)?.message ?? e).slice(0, 120)})` };
  } finally {
    if (work) try { rmSync(work, { recursive: true, force: true }); } catch { /* left for the next start */ }
  }
}

// The part of the body that is the diff, with what was left out named (diff.ts), headed for this range.
export function cutDiffPart(diff: string, termsText: string | null): string {
  return diffBody(diff, termsText, CUT_ROOM, "git diff reviewed head..cut head");
}
