// The review-round cap (Cain 0.16.0). The owner's rule since Nov 17, 2026: a piece of work gets at
// most three outside review rounds; if the third still finds something serious, he gets one decision
// (ship with the risk named, or hold), never a fourth round. Kept here, in the runner (root), where
// Cain can't change it: the cap is the App's option `review_round_cap` (default 3), read by the run
// script from /data/options.json (root's) into the runner's environment only.
//
// Rounds are kept per change in /data/review-rounds.json, written only by the runner (root:cain
// 0640: review.sh reads it for `spend`, the link for the Ship card). A change's key is "pr-<number>"
// for a pull request, or the brief's `change` key; a brief may name `supersedes` (an earlier key or
// pull request), and every key linked that way is one group whose rounds count together, so neither a
// new id nor a replacement pull request starts the count again. A round blocked for privacy sent
// nothing and doesn't count.
//
// When the cap's last round leaves a serious finding, the group gets one decision card (decision:
// owed, then posted), written by the runner through the link; Cain can't post it another way.
//
// Round 2: each round is kept as started (at intake, before it runs), then answered, or lost: ended
// without a result (every seat failed, or a crash recovered at the runner's start, where the round was
// counted but its review never made it to the queue). A lost round still counts (the count stays
// conservative), and a lost round that is the cap's last owes the decision card too, saying the final
// review did not complete.
//
// Cain 0.18.0: the cap for a change is the base cap plus the rounds the owner granted it (grants.ts), on
// his tap only. A round under the raised cap is fix-only like any later round. A granted round that again
// leaves something serious at the raised cap owes a new decision card (one per round number): the newest
// decision is the one that counts, and the earlier ones are kept under `past`.
import { chmodSync, chownSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { changeKeyOf, keyOfRef, type Brief, type RoundKind, type Rules } from "./core.ts";
import { grantsFor, grantedRounds, grantWords, type GrantRec, type Grants } from "./grants.ts";

export const DEFAULT_ROUND_CAP = 3;
// Cain 0.32.0, the two-round rules (off until the App's review_rules option says two-round): the last round's brief
// names what a hold does next, a second version's branch or the reason its item closes, and no hold is kept without
// one of the two. A second version counts its own rounds, once, and its hold can only close.
export const TWO_ROUND_CAP = 2;
export type Next = { successor?: string; close?: string };
export const NO_NEXT = "held after its last round, with no second version named";
export const ROUNDS_FORMAT = 1;

export type RoundState = "started" | "answered" | "lost";
// head (Cain 0.26.0): the pull request head the round reviewed, as its brief named it (the cut check's reviewed head).
export type RoundRec = { id: string; at: string; kind: RoundKind; state?: RoundState; blocked?: boolean; done?: boolean; serious?: number; head?: string; next?: Next };
export type DecisionRec = {
  id: string;                        // the decision's own id: "<key>#<round>", what the link files the tap under
  key: string; round: number; serious: number;
  topic: string; finding: string; item: string | null; pr: string | null;
  state: "owed" | "posted"; at: string; message?: string; tries?: number;
  lost?: boolean;                    // the cap's last round never produced a result (round 2)
  successor?: string; close?: string; taken?: string;   // 0.32.0: what this hold does next; the change that took its second version
};
// cut (Cain 0.26.0): the change's one cut check (cut.ts), reserved before it is queued; there is never a second. Review
// round 1: the reservation holds all the job is built from (the claim, the last round's id, the pull request, the label),
// so a stop before the queue file is written resumes the same check (runner resumeCuts). unchecked: the seat would have
// seen only part of the cut, so it ended "can't check" and the change stays held.
export type CutRec = { id: string; at: string; reviewed: string; head: string; owner: string; repo: string; base: string; seat: string;
  claim?: string; last_id?: string; pr?: string; label?: string;
  state?: "pass" | "fail" | "incomplete" | "unchecked" | "answered" };   // answered (review round 2): he answered its decision before it was queued
export type ChangeRec = { rounds: RoundRec[]; links?: string[]; pr?: string; topic?: string; decision?: DecisionRec; past?: DecisionRec[]; cut?: CutRec };
export type Rounds = { format: number; changes: Record<string, ChangeRec> };

export const emptyRounds = (): Rounds => ({ format: ROUNDS_FORMAT, changes: {} });

// Read whole, or null when the file is there and can't be read or doesn't parse (the caller fails
// closed); a file not there yet is empty.
export function readRounds(path: string): Rounds | null {
  let text: string;
  try { text = readFileSync(path, "utf8"); } catch (e: any) { return e?.code === "ENOENT" ? emptyRounds() : null; }
  try {
    const j = JSON.parse(text);
    if (!j || typeof j !== "object" || j.format !== ROUNDS_FORMAT || !j.changes || typeof j.changes !== "object") return null;
    return j as Rounds;
  } catch { return null; }
}

// Written whole (temp file, rename), keeping the file's owner and mode as the runner's other files do.
export function writeRounds(path: string, r: Rounds): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = join(dirname(path), `.rounds-${process.pid}-${Date.now()}.tmp`);
  writeFileSync(tmp, JSON.stringify(r, null, 1), { mode: 0o640 });
  try { const s = statSync(path); chownSync(tmp, s.uid, s.gid); chmodSync(tmp, s.mode & 0o777); } catch { /* a new file */ }
  renameSync(tmp, path);
}

// Every key linked to this one by supersedes, either way, itself included.
export function groupOf(r: Rounds, key: string): string[] {
  const seen = new Set<string>([key]);
  const todo = [key];
  while (todo.length) {
    const k = todo.pop()!;
    const near = new Set<string>(r.changes[k]?.links ?? []);
    for (const [other, c] of Object.entries(r.changes)) if ((c.links ?? []).includes(k)) near.add(other);
    for (const n of near) if (!seen.has(n)) { seen.add(n); todo.push(n); }
  }
  return [...seen].sort();
}

// The rounds that count for a key's group: every one kept but those blocked for privacy.
export function countedRounds(r: Rounds, key: string): (RoundRec & { key: string })[] {
  return groupOf(r, key).flatMap((k) => (r.changes[k]?.rounds ?? []).map((x) => ({ ...x, key: k })))
    .filter((x) => !x.blocked).sort((a, b) => a.at.localeCompare(b.at));
}
// The group's newest decision (the highest round): since 0.18.0 a granted round can owe another.
export function decisionOf(r: Rounds, key: string): DecisionRec | null {
  let best: DecisionRec | null = null;
  for (const k of groupOf(r, key)) { const d = r.changes[k]?.decision; if (d && (!best || d.round > best.round)) best = d; }
  return best;
}

export type Admit = { ok: true; key: string; round: number; kind: RoundKind; links: string[]; cap: number; granted: GrantRec[]; next?: Next; second_of?: string } | { ok: false; why: string };

// Whether a brief may be a new round, and which: the rules A and C of the cap, before anything is
// queued. The reason is plain, names the count and the rule, and is what review.sh prints.
// grants (0.18.0): the owner's grants, read by the caller (null when they can't be read: none count).
export function admit(r: Rounds, b: Brief, base: number, grants: Grants | null = null, tz?: string, rules?: Rules): Admit {
  const key = changeKeyOf(b);
  if (!key) return { ok: false, why: "a brief names the change it reviews: pr for a pull request, or change (a stable key) for a plan or document. Nothing was queued." };
  const links: string[] = [];
  if (b.supersedes !== undefined) {
    const old = keyOfRef(b.supersedes);
    if (!old) return { ok: false, why: "supersedes must be the earlier change key or pull request address. Nothing was queued." };
    if (old !== key) links.push(old);
  }
  // The group as it will be with this brief's link.
  const view: Rounds = { format: r.format, changes: { ...r.changes } };
  if (links.length) view.changes[key] = { ...(view.changes[key] ?? { rounds: [] }), links: [...new Set([...(view.changes[key]?.links ?? []), ...links])] };
  const done = countedRounds(view, key);
  const n = done.length;
  const granted = grantsFor(view, grants, key);
  const cap = base + grantedRounds(granted);
  if (n >= cap) {
    const d = decisionOf(view, key);
    const g = grantWords(granted, tz);
    return { ok: false, why: `refused: ${key} has had ${n} outside review round${n === 1 ? "" : "s"}, and the owner's rule allows at most ${base}${g ? `, plus ${g}, so ${cap}` : ""}. No more rounds for it, under any id or a replacement pull request.${d ? " It's held at the cap." : " If the last one left something serious, it's held by his review rule."} Tell him in one line if it's held, and ask him nothing about rounds, risk or cuts. Nothing was queued.` };
  }
  const kind: RoundKind = b.round_kind ?? (n === 0 ? "full" : "fixes");
  if (kind === "full" && n > 0)
    return { ok: false, why: `refused: ${key} has had ${n} round${n === 1 ? "" : "s"} already, so this one is a fix-only round: leave round_kind out or set it to fixes, and list only the fixes. Nothing was queued.` };
  if (kind === "fixes" && n === 0)
    return { ok: false, why: `refused: ${key} has had no round yet, so there's nothing to check fixes against: its first round is full. Nothing was queued.` };
  if (rules !== "two-round") return { ok: true, key, round: n + 1, kind, links, cap, granted };
  // A second version: a hold has this group as its taker, or this brief names a hold whose second version is untaken.
  const group = groupOf(view, key);
  let second = Object.values(view.changes).some((c) => c.decision?.taken && group.includes(c.decision.taken)), of: string | undefined;
  if (b.second_of !== undefined && !second) {
    const held = keyOfRef(b.second_of), d = held ? decisionOf(view, held) : null;
    if (!held || !d?.successor || groupOf(view, held).includes(key))
      return { ok: false, why: `refused: second_of names a change whose hold named a second version, and ${held ?? "that"} is not one. Nothing was queued.` };
    if (d.taken) return { ok: false, why: `refused: ${held} already has its second version, and it gets one, once. Nothing was queued.` };
    second = true; of = held;
  }
  let next: Next | undefined;
  if (n + 1 >= cap) {
    if (!b.close === !b.successor || (second && !b.close))
      return { ok: false, why: `refused: this is the last round for ${key} (${n + 1} of ${cap}), and its brief says what a hold does next: ${second
        ? "close, the one-line reason its item closes, and no successor, since it is a second version."
        : "exactly one of successor (a second version's branch, claude/<slug>) or close (the one-line reason its item closes)."} Nothing was queued.` };
    next = b.successor ? { successor: b.successor } : { close: b.close! };
  }
  return { ok: true, key, round: n + 1, kind, links, cap, granted, ...(next ? { next } : {}), ...(of ? { second_of: of } : {}) };
}
// A new hold under the two-round rules keeps what it does next: what the newest round's brief named, or else a closure.
// Returns what Cain hears with it.
export function holdNext(r: Rounds, key: string): string {
  const d = decisionOf(r, key);
  if (!d) return "";
  Object.assign(d, countedRounds(r, key).reverse().find((x) => x.next)?.next ?? { close: NO_NEXT });
  if (d.successor) return ` Its second version starts now, in this same step: a Build on ${d.successor}, a different design, its briefs naming "second_of": "${key}".`;
  const group = groupOf(r, key), second = Object.values(r.changes).some((c) => c.decision?.taken && group.includes(c.decision.taken));
  return ` Its item closes now, in this same step, with its last brief's reason.${second ? " Tell him in one line what he can't have and the nearest thing he can." : ""}`;
}

// Kept once the review is queued.
export function addRound(r: Rounds, b: Brief, a: Extract<Admit, { ok: true }>, at: string): void {
  const c = r.changes[a.key] ??= { rounds: [] };
  if (a.links.length) c.links = [...new Set([...(c.links ?? []), ...a.links])];
  if (b.pr) c.pr = b.pr;
  c.topic = b.topic;
  if (a.second_of) decisionOf(r, a.second_of)!.taken = a.key;
  c.rounds.push({ id: b.id, at, kind: a.kind, state: "started", ...(b.head ? { head: b.head } : {}), ...(a.next ? { next: a.next } : {}) });
}

export function roundById(r: Rounds, key: string, id: string): RoundRec | null {
  return r.changes[key]?.rounds.find((x) => x.id === id) ?? null;
}
