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
//
// Review round 1 (same version): the claim can't steer the seat (no angle brackets or tag-like text, no verdict words,
// at most 400 characters, placed after the diff and labelled the author's unverified claim); the check never passes on
// a partial view (anything of the cut diff left out, or the last round's serious findings not fitting whole, ends it
// "can't check: too big or partly hidden"); admission counts the cap as ordinary rounds do (grants included), needs the
// decision's round to be the change's counted final round and the reviewed head that round's, and refuses once the
// owner has answered the cap decision; the seat no longer judges tests: a pass stands on a Ship card only once the
// required checks on exactly the cut head have passed, which the link reads from GitHub.
//
// Review round 2 (same version): the author's claim no longer reaches the seat at all: it gets only the runner's cut diff
// and the last round's serious findings, and the claim stays in the runner's record (so it has only a plain length cap
// beyond the diff-line and tag refusals, no verdict-word filter). His answer is checked again after admission: before a
// reserved cut is queued again after a stop (runner resumeCuts), and before a passed cut's Ship card (the link), by
// answeredSince below.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ID, LABELS, LIMITS, REVIEW_HEAD, REVIEW_PR, changeKeyOf, safeId, type Label, type TermsText } from "./core.ts";
import { diffBody, readDiff } from "./diff.ts";
import { countedRounds, decisionOf, groupOf, type ChangeRec, type DecisionRec, type Rounds } from "./rounds.ts";
import { effectiveCap, grantsFor, type Grants } from "./grants.ts";

export const CUT_KIND = "cut-check";
export const CUT_FIELDS = ["kind", "id", "pr", "reviewed_head", "cut_head", "cut", "label"] as const;
export const CUT_MAX = 400;
export type CutBrief = { id: string; pr: string; reviewed_head: string; cut_head: string; cut: string; label?: Label };

// A line that looks like a diff line: starting with +, - or @ (after any indent).
export const DIFFISH = /^\s*[+\-@]/m;
// Tag-like text: any angle bracket (full-width and small forms too), or one spelled as an HTML entity.
export const TAGLIKE = /[<>\uFF1C\uFF1E\uFE64\uFE65\u2039\u203A\u2329\u232A\u3008\u3009]|&(?:lt|gt|#0*(?:60|62)|#x0*(?:3c|3e));?/i;

export function checkCutBrief(j: any): { brief?: CutBrief; error?: string } {
  try { return checkCutBriefOf(j); } catch { return { error: "not a cut check's brief in the allowed shape" }; }
}
function checkCutBriefOf(j: any): { brief?: CutBrief; error?: string } {
  if (!j || typeof j !== "object" || Array.isArray(j)) return { error: "not an object" };
  if (Object.keys(j).some((k) => !(CUT_FIELDS as readonly string[]).includes(k)))
    return { error: `a field that isn't allowed; a cut check's brief has only ${CUT_FIELDS.join(", ")}` };
  if (j.kind !== undefined && j.kind !== CUT_KIND) return { error: `kind must be ${CUT_KIND}` };
  if (typeof j.id !== "string" || !ID.test(j.id) || !safeId(j.id)) return { error: "id: 3 to 64 of a-z, 0-9 and -, starting with a letter or digit" };
  if (typeof j.pr !== "string") return { error: "pr must be given, as a string: the held change's pull request address" };
  if (!REVIEW_PR.test(j.pr)) return { error: "pr must be the held change's pull request address: https://github.com/HyndeSyte/harness/pull/<number>" };
  if (typeof j.reviewed_head !== "string" || !REVIEW_HEAD.test(j.reviewed_head)) return { error: "reviewed_head must be the full 40-character head sha the last round reviewed" };
  if (typeof j.cut_head !== "string" || !REVIEW_HEAD.test(j.cut_head)) return { error: "cut_head must be the cut's full 40-character head sha" };
  if (j.reviewed_head.toLowerCase() === j.cut_head.toLowerCase()) return { error: "cut_head is the reviewed head itself: nothing was cut" };
  if (typeof j.cut !== "string" || !j.cut.trim()) return { error: "cut must say, in a line or two, what was cut" };
  if (j.cut.length > CUT_MAX) return { error: `cut is over ${CUT_MAX} characters: say what was cut in a line or two; the runner makes the diff itself` };
  if (DIFFISH.test(j.cut)) return { error: "cut has a line that looks like a diff line (starting with +, - or @): say what was cut in words; the runner makes the diff itself" };
  if (TAGLIKE.test(j.cut)) return { error: "cut has an angle bracket or tag-like text: say what was cut in plain words, with no tags" };
  if (j.label !== undefined && (typeof j.label !== "string" || !LABELS.includes(j.label))) return { error: `label must be one of ${LABELS.join(", ")}` };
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

// The owner's taps at the review cap (link/cap.ts, /data/link/review-decisions.json): by decision id, and a grant
// card's under "grant:<key>:<message>". Read by the runner only (root's file).
export type Answers = Record<string, { choice?: unknown; at?: unknown }>;

// Whether a cut check may run for this brief, from the runner's own record. base: the round cap before grants; grants:
// the owner's grants (null: they can't be read, so nothing is admitted; undefined: not read here, as in review.sh, where
// Cain's user may not read them: the cap isn't counted here, and the runner counts it); answers: his taps at the cap (null: they
// can't be read, so nothing is admitted; undefined: not read here, as in review.sh, where the runner checks them).
// reviewedHead: the head a round reviewed, from its record or, for a round kept before 0.26.0, its queue file.
export function admitCut(r: Rounds, b: CutBrief, base: number, grants: Grants | null | undefined, answers: Answers | null | undefined,
    reviewedHead: (id: string, key: string) => string | null): CutAdmit {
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
  // The cap as ordinary rounds count it (rounds.ts admit): the base plus his grants for the group.
  if (grants === null) return { ok: false, why: `refused: the owner's grants of review rounds can't be read, so ${key}'s cap can't be counted. It's logged for a Build item.${none}` };
  const cap = grants === undefined ? null : effectiveCap(base, r, grants, key);
  const done = countedRounds(r, key);
  if (cap !== null && done.length < cap) return { ok: false, why: `refused: ${key} has had ${done.length} of its ${cap} review rounds: a cut check comes only after the last one. Submit its next round as usual.${none}` };
  const d = decisionOf(r, key);
  const last = done[done.length - 1];
  if (!d || d.lost || !(d.serious > 0) || last.state !== "answered")
    return { ok: false, why: `refused: ${key}'s last round didn't leave a serious finding${d?.lost ? " (it was lost)" : ""}, so it isn't held by the review rule and there's nothing to cut-check.${none}` };
  // The decision is the one of the change's counted final round, never an earlier one.
  if (d.round !== done.length)
    return { ok: false, why: `refused: ${key}'s held decision is of round ${d.round}, not its counted final round (${done.length}${cap !== null ? ` of ${cap}` : ""}), so it isn't the one a cut check answers.${none}` };
  // Once he has answered the cap decision (a tap on its card, or a grant or a no on a grant card since it), it is his.
  if (answers !== undefined) {
    if (answers === null || grants === undefined) return { ok: false, why: `refused: the owner's answers at the review cap can't be read, so whether he answered ${key}'s can't be told. It's logged for a Build item.${none}` };
    if (answeredSince(r, key, d, grants!, answers!, Date.parse(d.at))) return { ok: false, why: `refused: the owner already answered ${key}'s decision at the review cap, so it is his, not a cut check's. Nothing to ask him.${none}` };
  }
  const reviewed = (last.head ?? reviewedHead(last.id, last.key))?.toLowerCase() ?? null;
  if (!reviewed || !REVIEW_HEAD.test(reviewed)) return { ok: false, why: `refused: the head ${key}'s last round reviewed isn't on record, so the cut can't be diffed from it.${none}` };
  if (reviewed !== b.reviewed_head) return { ok: false, why: `refused: the reviewed head the brief names isn't the one ${key}'s last round reviewed (${reviewed}).${none}` };
  return { ok: true, key, pr: own.pr, owner: m[1], repo: m[2], base: CUT_BASE, reviewed, last_id: last.id };
}

// Whether the owner has answered the cap decision d of key's group: a tap on its card (at any time), or a grant, or a
// tap on a grant card, for the group, dated at or after since (ms). Admission passes the decision's own time; a resumed
// cut passes it too; the link, before a passed cut's Ship card, the cut's reservation. Review round 2.
export function answeredSince(r: Rounds, key: string, d: Pick<DecisionRec, "id">, grants: Grants, answers: Answers, since: number): boolean {
  const group = groupOf(r, key);
  return Object.hasOwn(answers, d.id)
    || Object.entries(answers).some(([id, a]) => group.some((k) => id.startsWith(`grant:${k}:`)) && !(Number(a?.at) < since))
    || grantsFor(r, grants, key).some((g) => !(Date.parse(g.at) < since));
}

// The body the seat reads (review round 2): the runner's own diff, nothing else. The author's statement of what was
// cut stays in the runner's record and never goes out.
export function cutBody(diffPart: string): string { return diffPart; }
// The last round's serious findings go to the seat whole, never shortened: at most this much in all (with the body,
// within what a fix-only round already sends).
export const CUT_EARLIER_MAX = 20_000;
export const CUT_ROOM = LIMITS.body - CUT_MAX - 400;
// How a cut check ends when its seat could see only part of the cut: never a pass.
export const CANT_CHECK = "can't check: too big or partly hidden";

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
// whole: anything left out throws PartialDiff (diff.ts), so the seat never judges a partial view.
export function cutDiffPart(diff: string, termsText: TermsText): string {
  return diffBody(diff, termsText, CUT_ROOM, "git diff reviewed head..cut head", { whole: true });
}
