// What the record keeper's plan (core.ts) and its gates (gates.ts) both use: the commitment and gate
// book types, ids and a few date helpers. No I/O, and it imports neither of them, so the two never
// import each other (core.ts re-exports all of it, for the callers that read it from there).
import { createHash } from "node:crypto";

export const ITEM = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;
export const KID = /^K[1-9]\d{0,6}$/;
export const SNOWFLAKE = /^[1-9]\d{14,21}$/;

// A row's hash, for row edits: sha1 of the row's line as read, without its line ending.
export function rowHash(line: string): string {
  return createHash("sha1").update(line.replace(/\r$/, ""), "utf8").digest("hex");
}

// ---- Commitments (docs/design/nothing-stalls.md, part 1; core.ts has the rules) ----
export type Party = "owner" | "assistant";
export type StepType = "gate-closed" | "owner-answer" | "outcome-recorded" | "next-named";
// needs: the outcome a gate-closed step needs of its gate. Every gate-closed step made since Cain 0.32.0
// carries it ("done" when Cain names none); one made before has none, and any recorded outcome meets it.
export type StepIn = { type: StepType; text: string; gate?: string; question?: string; needs?: string };
export type EvidenceIn = { type: "gate-closed" } | { type: "owner-answer"; message: string } | { type: "owner-tap"; message: string };
export type Evidence =
  | { type: "gate-closed"; gate: string; outcome?: string }                 // the gate's row is in Done, with the outcome it closed with
  | { type: "owner-answer"; message: string; via: "tap" | "words"; label?: string }
  | { type: "owner-tap"; message: string; label: string };
export type Commitment = {
  id: string; item: string; step: StepIn; due: string;     // due: YYYY-MM-DD, the end of that day in his time zone
  waits: Party; class: Party;                               // class: fixed when made, never changed
  made: string; by: string;                                 // the keeper's time, and who asked for it
  state: "outstanding" | "kept" | "released";               // missed is outstanding past its date (commitmentState)
  redates?: string; reason?: string;                        // a re-date: the commitment it follows, and why
  kept?: { at: string; evidence: Evidence; late: boolean };
  released?: { at: string; message: string };
};
export type Commitments = { format: 1; next: number; enforced?: boolean; list: Commitment[]; gates?: GateBook };
// What the keeper last saw of the store, kept in its own /data state: once the store has existed, a
// missing or shrunken one is unreadable, never a fresh empty store.
export type StoreSeen = { next: number; count: number };

export const FIRST_DATE_DAYS = 7;          // section 1: assistant work, and a question waiting on the owner

// His date, in his time zone: "2026-12-19".
export function dayOf(at: Date, tz = "America/New_York"): string {
  return new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: tz }).format(at);
}
export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
// Missed: outstanding once its day has ended in his time zone (weekends count). Only the keeper computes it.
export const isOverdue = (c: Commitment, now: Date, tz = "America/New_York") => c.state === "outstanding" && dayOf(now, tz) > c.due;

// ---- The gate book (section 5; gates.ts has the rules) ----
export const OUTCOMES = ["done", "cancelled", "failed", "decided-yes", "decided-no", "delivered"];
// The button labels his tap records an outcome with (gate-outcome), one per value.
export const OUTCOME_LABELS: Record<string, string> = { done: "Done", cancelled: "Cancelled", failed: "Failed", "decided-yes": "Decided yes", "decided-no": "Decided no", delivered: "Delivered" };
// What a close did to one dependent: opened (its gates all met: its gate commitments kept, a next-step
// commitment made), blocked, or still waiting on another gate. row and fp are its row and commitments
// right after, so an undo can tell whether it changed since.
export type Effect = { item: string; did: "opened" | "blocked" | "waiting"; row: string; fp: string; kept?: string[]; made?: string };
// A gate's recorded outcome. row is the row as it closed ("" for one recorded on his tap after the close,
// which carries tap, the Discord id of the ask he tapped).
export type Close = { outcome: string; at: string; by: string; row: string; effects: Effect[]; tap?: string };
// An earlier close of an item that closed again since: kept whole, effects and all, never deleted.
export type PastClose = Close & { item: string; until: string };
// One transition, as it happened, for the morning digest (section 9 reads and empties it): an item
// opened, or blocked by a gate. outcome is the gate's outcome when the entry was made, never looked up
// later; null when its outcome was never recorded (or the gate isn't in Done).
export type DigestEntry = { kind: "opened" | "blocked"; item: string; gate: string; outcome: string | null; at: string };
// noted: "<item><<gate><<commitment><<close>" for each block already said on the item's sheet and in the digest,
// the close being its time (a recorded outcome that doesn't meet the commitment), or "unrecorded" or "not-done".
export type GateBook = { closes: Record<string, Close>; past?: PastClose[]; digest: DigestEntry[]; noted?: string[] };
