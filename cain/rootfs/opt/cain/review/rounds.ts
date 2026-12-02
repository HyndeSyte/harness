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
//
// Cain 0.21.0: the cut check. A change held after its last allowed round (finished, at least one serious
// finding left) may have one check of the change cut down: once per change group, kept under `cuts`, never
// among `rounds`, so it never counts toward the cap and the cap code above is unchanged. Exactly one outside
// seat that isn't Claude (the runner picks it). A lost one counts as used; one blocked for privacy sent
// nothing and doesn't.
import { chmodSync, chownSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { changeKeyOf, cutStatementWhy, keyOfRef, type Brief, type RoundKind } from "./core.ts";
import { grantsFor, grantedRounds, grantWords, type GrantRec, type Grants } from "./grants.ts";

export const DEFAULT_ROUND_CAP = 3;
export const ROUNDS_FORMAT = 1;

export type RoundState = "started" | "answered" | "lost";
export type RoundRec = { id: string; at: string; kind: RoundKind; state?: RoundState; blocked?: boolean; done?: boolean; serious?: number };
export type DecisionRec = {
  id: string;                        // the decision's own id: "<key>#<round>", what the link files the tap under
  key: string; round: number; serious: number;
  topic: string; finding: string; item: string | null; pr: string | null;
  state: "owed" | "posted"; at: string; message?: string; tries?: number;
  lost?: boolean;                    // the cap's last round never produced a result (round 2)
};
export type CutState = "started" | "passed" | "failed" | "lost";
// head (round 1): the cut's own head sha, the only head its line may go on a Ship card for. unused: lost before any
// reviewer was sent it, only to a cap or a seat not set up, so it doesn't count (nor does one blocked for privacy).
export type CutRec = { id: string; at: string; of: string; state: CutState; seat?: string; blocked?: boolean; head?: string; unused?: boolean };
export type ChangeRec = { rounds: RoundRec[]; links?: string[]; pr?: string; topic?: string; decision?: DecisionRec; past?: DecisionRec[]; cuts?: CutRec[] };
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

// cutOf (0.21.0, a cut check only): the last round's id and key, whose serious findings it checks.
export type Admit = { ok: true; key: string; round: number; kind: RoundKind; links: string[]; cap: number; granted: GrantRec[]; cutOf?: { id: string; key: string } } | { ok: false; why: string };

// The cut checks a key's group has had that count: every one kept but those blocked for privacy.
export function usedCuts(r: Rounds, key: string): (CutRec & { key: string })[] {
  return groupOf(r, key).flatMap((k) => (r.changes[k]?.cuts ?? []).map((x) => ({ ...x, key: k }))).filter((x) => !x.blocked && !x.unused);
}
// Every id kept as a round or a cut check, under any key.
export function idKept(r: Rounds, id: string): string | null {
  for (const [k, c] of Object.entries(r.changes)) if (c.rounds.some((x) => x.id === id) || (c.cuts ?? []).some((x) => x.id === id)) return k;
  return null;
}

// Whether a brief may be a new round, and which: the rules A and C of the cap, before anything is
// queued. The reason is plain, names the count and the rule, and is what review.sh prints.
// grants (0.18.0): the owner's grants, read by the caller (null when they can't be read: none count).
// headOf (a cut check only): the head a kept round was of, read from its own record (null: unknown).
export function admit(r: Rounds, b: Brief, base: number, grants: Grants | null = null, tz?: string, headOf?: (id: string) => string | null): Admit {
  if (b.round_kind === "cut") return admitCut(r, b, base, grants, headOf);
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
  return { ok: true, key, round: n + 1, kind, links, cap, granted };
}

// Kept once the review is queued.
export function addRound(r: Rounds, b: Brief, a: Extract<Admit, { ok: true }>, at: string): void {
  const c = r.changes[a.key] ??= { rounds: [] };
  if (a.links.length) c.links = [...new Set([...(c.links ?? []), ...a.links])];
  if (b.pr) c.pr = b.pr;
  c.topic = b.topic;
  c.rounds.push({ id: b.id, at, kind: a.kind, state: "started" });
}

export function roundById(r: Rounds, key: string, id: string): RoundRec | null {
  return r.changes[key]?.rounds.find((x) => x.id === id) ?? null;
}

// Whether a brief may be the change group's one cut check (Cain 0.21.0): only after the last allowed round
// (the base cap plus his grants) finished with at least one serious finding left, once per group, and with
// no seat named (the runner picks one outside seat, never Claude). Nothing here changes the round count.
// Round 1: a cut check is of a pull request's own new head, the cut code: it names pr and head, and a head the held
// last round was of is refused (headOf, the runner's reading of that round's record; review.sh's early look has none).
export function admitCut(r: Rounds, b: Brief, base: number, grants: Grants | null = null, headOf?: (id: string) => string | null): Admit {
  const no = (why: string): Admit => ({ ok: false, why: `refused: ${why} Nothing was queued.` });
  const key = changeKeyOf(b);
  if (!key) return { ok: false, why: "a brief names the change it reviews: pr for a pull request, or change (a stable key) for a plan or document. Nothing was queued." };
  if (!b.pr || !b.head) return no("a cut check is of a pull request's cut code: name its pr and the full head sha of the cut.");
  if (b.seats !== undefined) return no("a cut check's seat is the runner's to pick (OpenAI, or Gemini when OpenAI's seat is down), never Claude: leave seats out.");
  // Round 2: the body is only a short statement; the runner builds the diff itself from its own copy.
  const st = cutStatementWhy(b.body);
  if (st) return no(st);
  const links: string[] = [];
  if (b.supersedes !== undefined) {
    const old = keyOfRef(b.supersedes);
    if (!old) return { ok: false, why: "supersedes must be the earlier change key or pull request address. Nothing was queued." };
    if (old !== key) links.push(old);
  }
  const view: Rounds = { format: r.format, changes: { ...r.changes } };
  if (links.length) view.changes[key] = { ...(view.changes[key] ?? { rounds: [] }), links: [...new Set([...(view.changes[key]?.links ?? []), ...links])] };
  if (usedCuts(view, key).length) return no(`${key} has had its one cut check already, under this or a linked key. Its change stays held; tell him in one line, and ask him nothing about rounds, risk or cuts.`);
  const done = countedRounds(view, key);
  const n = done.length;
  const granted = grantsFor(view, grants, key);
  const cap = base + grantedRounds(granted);
  if (n < cap) return no(`a cut check comes only after a change's last allowed round, and ${key} has had ${n} of ${cap}.`);
  const last = done[n - 1];
  if (!last.done || (last.state !== "answered" && last.state !== "lost")) return no(`${key}'s last round hasn't finished yet.`);
  if (last.state !== "answered" || !(last.serious && last.serious > 0)) return no(`${key}'s last round left no serious finding to cut.`);
  if (headOf) {
    const held = headOf(last.id);
    if (!held) return no(`the head ${key}'s last round was of can't be read, so the cut can't be told apart from the held code.`);
    if (held.toLowerCase() === b.head.toLowerCase()) return no(`that head is the one ${key}'s last round held: a cut check is of the cut code, a new head.`);
  }
  return { ok: true, key, round: n, kind: "cut", links, cap, granted, cutOf: { id: last.id, key: last.key } };
}

// Kept once the cut check is queued.
export function addCut(r: Rounds, b: Brief, a: Extract<Admit, { ok: true }>, at: string): void {
  const c = r.changes[a.key] ??= { rounds: [] };
  if (a.links.length) c.links = [...new Set([...(c.links ?? []), ...a.links])];
  if (b.pr) c.pr = b.pr;
  c.topic = b.topic;
  (c.cuts ??= []).push({ id: b.id, at, of: a.cutOf!.id, state: "started", ...(b.head ? { head: b.head } : {}) });
}
