// Cain's sort of a review round (Cain 0.19.5). The owner's review rule changed on Nov 28, 2026 (R-013 in
// the record): a change is held only for serious problems the change itself causes; older risks a review
// turns up become their own items and never hold it. The seats mark findings serious or follow-up; only
// Cain can tell which serious ones the change causes. So after each round he records his sort: for one
// review id, how many of its serious findings the change itself causes, with one line of reason per
// serious finding.
//
// Kept in /data/review-sorts.jsonl (root:cain 0660, made by c1/lock.sh), one sort a line, appended by
// `review.sh sort` as Cain's user. The newest valid line for a review counts. It never changes the seats'
// results: the queue and the rounds file stay the runner's alone, and the round's own serious count stays
// as the seats left it. The link reads the sort for the round that made the hold at the cap (link/cap.ts
// capStateFor): sorted to zero caused, the hold clears like a round that left nothing serious; sorted to
// one or more, or not sorted, the seats' count holds it as before. A file that can't be read counts as no
// sort (the seats' count stands).
import { appendFileSync, readFileSync } from "node:fs";

export const SORT_REASON_MAX = 200;
export type SortRec = {
  id: string;            // the review id (one round)
  change: string;        // the round's change key, as the runner kept it
  round: number;         // which round of that change
  serious: number;       // the seats' serious count for that round, as the runner kept it
  caused: number;        // how many of them the change itself causes
  reasons: string[];     // one line per serious finding, in the order the review lists them
  at: string;
  by: "cain";
};

const clean = (s: string) => {
  let t = String(s ?? "").replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ").replace(/\s+/g, " ").trim();
  if (t.length > SORT_REASON_MAX) t = t.slice(0, SORT_REASON_MAX - 1).trimEnd() + "…";
  return t;
};

const valid = (j: any): j is SortRec => !!j && typeof j === "object" && typeof j.id === "string" && typeof j.change === "string"
  && Number.isInteger(j.round) && j.round >= 1 && Number.isInteger(j.serious) && j.serious >= 1
  && Number.isInteger(j.caused) && j.caused >= 0 && j.caused <= j.serious
  && Array.isArray(j.reasons) && j.reasons.length === j.serious && j.reasons.every((r: any) => typeof r === "string" && r.trim() !== "")
  && j.by === "cain";

// Every valid sort line, oldest first; [] when there's no file yet; null when it can't be read.
export function readSorts(path: string): SortRec[] | null {
  let text: string;
  try { text = readFileSync(path, "utf8"); } catch (e: any) { return e?.code === "ENOENT" ? [] : null; }
  const out: SortRec[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try { const j = JSON.parse(line); if (valid(j)) out.push(j); } catch { /* a bad line is no sort */ }
  }
  return out;
}

// The caused count Cain recorded for this very round (its review id, change key and the seats' serious
// count as the runner kept it), or null when none is recorded: then the seats' count stands.
export function causedFor(sorts: SortRec[] | null, round: { id: string; key: string; serious?: number }): number | null {
  if (!sorts) return null;
  for (let i = sorts.length - 1; i >= 0; i--) {
    const s = sorts[i];
    if (s.id === round.id && s.change === round.key && s.serious === (round.serious ?? 0)) return s.caused;
  }
  return null;
}

// The sort review.sh records, checked against the review as the runner kept it (its change, round and
// serious findings). Returns the record, or why it can't be kept.
export function makeSort(r: { id: string; change?: string; round?: number; round_kind?: string; status: string },
    serious: number, caused: unknown, reasons: string[], at: string): { rec: SortRec } | { why: string } {
  if (!r.change || !r.round) return { why: `review ${r.id} names no change round, so there's nothing to sort` };
  if (r.status !== "done" && r.status !== "incomplete") return { why: `review ${r.id} is ${r.status}; sort it once it has a result` };
  if (serious < 1) return { why: `review ${r.id} left nothing serious, so there's nothing to sort` };
  const n = Number(caused);
  if (typeof caused !== "string" && typeof caused !== "number" || String(caused).trim() === "" || !Number.isInteger(n) || n < 0 || n > serious)
    return { why: `caused must be a whole number from 0 to ${serious} (its serious findings)` };
  const lines = reasons.map(clean).filter(Boolean);
  if (lines.length !== serious)
    return { why: `give one line of reason per serious finding: review ${r.id} has ${serious}, and ${lines.length} ${lines.length === 1 ? "was" : "were"} given` };
  return { rec: { id: r.id, change: r.change, round: r.round, serious, caused: n, reasons: lines, at, by: "cain" } };
}

export function appendSort(path: string, rec: SortRec): void {
  appendFileSync(path, JSON.stringify(rec) + "\n");
}
