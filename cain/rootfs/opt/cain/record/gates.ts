// Gates open safely (docs/design/nothing-stalls.md, section 5). No I/O: the plan (core.ts) calls
// these on the record a request leaves.
//
// A gate is an item another open item waits on, through an outstanding gate-closed commitment that
// names it and the outcome value it needs (step.needs, "done" when it names none). A close made with
// an outcome is recorded in the commitments store (gates.closes), with the closed row and what the
// close did to each dependent (what a later undo needs; the undo itself is not built yet).
//
// Fail closed: a gate counts as met only when its recorded outcome equals the value needed. A gate
// that closed with no recorded outcome, or with another value, never makes a dependent ready: the
// dependent is Blocked, and a note on its sheet says which gate and which value.
import { createHash } from "node:crypto";
import { FIRST_DATE_DAYS, addDays, dayOf, isOverdue, rowHash, type Commitment, type Commitments } from "./core.ts";

export const OUTCOMES = ["done", "cancelled", "failed", "decided-yes", "decided-no", "delivered"];
export const GRACE_DAYS = 1;   // an unblocked item's next step: one grace day past the usual bound
// What a close did to one dependent: opened (its gates all met: its gate commitments kept, a next-step
// commitment made), blocked, or still waiting on another gate. row and fp are its row and commitments
// right after the close, so an undo can tell whether it changed since.
export type Effect = { item: string; did: "opened" | "blocked" | "waiting"; row: string; fp: string; kept?: string[]; made?: string };
export type Close = { outcome: string; at: string; by: string; row: string; effects: Effect[] };
// What waits for the next morning digest (section 9 reads and empties it): one line for each kind.
export type DigestEntry = { kind: "opened" | "blocked"; item: string; gate: string; at: string };
export type GateBook = { closes: Record<string, Close>; digest: DigestEntry[] };
export type GateNote = { item: string; text: string };
export type GateEnv = { open: Map<string, string[]>; rowOf: (id: string) => string | null; at: Date; tz: string; by: string };

export const okBook = (b: any): boolean => !!b && typeof b === "object" && Array.isArray(b.digest) && !!b.closes && typeof b.closes === "object" && !Array.isArray(b.closes)
  && Object.values(b.closes).every((c: any) => c && OUTCOMES.includes(c.outcome) && typeof c.row === "string" && !Number.isNaN(Date.parse(c.at)) && Array.isArray(c.effects));

const needs = (c: Commitment) => c.step.needs ?? "done";
const waitsOn = (s: Commitments, item: string) => s.list.filter((c) => c.item === item && c.state === "outstanding" && c.step.type === "gate-closed");
const fp = (s: Commitments, item: string) => createHash("sha1").update(s.list.filter((c) => c.item === item).map((c) => `${c.id}:${c.state}:${c.due}`).join("|")).digest("hex");

// Open items still waiting on this gate.
export const dependents = (s: Commitments, gate: string, open: Map<string, unknown>): string[] =>
  [...new Set(s.list.filter((c) => c.state === "outstanding" && c.step.type === "gate-closed" && c.step.gate === gate && c.item !== gate && open.has(c.item)).map((c) => c.item))];

// Why a closed gate doesn't meet the commitment that waits on it; null when its recorded outcome is the value needed.
export function unmet(s: Commitments, c: Commitment): string | null {
  const g = c.step.gate!, close = s.gates?.closes[g];
  if (!close) return `${g} closed with no recorded outcome, so it can't be read as ${needs(c)} (${c.id}): reopen it and close it with row-close and its outcome`;
  return close.outcome === needs(c) ? null : `${g} closed ${close.outcome}, and ${c.id} needs ${needs(c)}`;
}

// An item's readiness against all of its gates and the record as it stands. Blocked wins: opening one
// gate never clears another blocker.
export type Readiness = { state: "none" | "waiting" | "blocked" | "ready"; blocks: { gate: string; why: string }[] };
export function readiness(s: Commitments, item: string, open: Map<string, unknown>): Readiness {
  const w = waitsOn(s, item);
  if (!w.length) return { state: "none", blocks: [] };
  const closed = w.filter((c) => !open.has(c.step.gate!));
  const blocks = closed.map((c) => ({ gate: c.step.gate!, why: unmet(s, c)! })).filter((b) => b.why);
  return { state: blocks.length ? "blocked" : closed.length < w.length ? "waiting" : "ready", blocks };
}

// row-close closed a gate with this outcome: record it, and recompute only the open dependents still
// waiting on it. Returns the notes for their sheets.
export function closeGate(s: Commitments, gate: string, outcome: string, row: string, env: GateEnv): GateNote[] {
  const book = (s.gates ??= { closes: {}, digest: [] }), iso = env.at.toISOString(), notes: GateNote[] = [];
  const deps = dependents(s, gate, env.open);
  const close: Close = (book.closes[gate] = { outcome, at: iso, by: env.by, row, effects: [] });
  for (const item of deps) {
    const r = readiness(s, item, env.open), e: Effect = { item, did: "waiting", row: "", fp: "" };
    const mine = r.blocks.find((b) => b.gate === gate);
    if (mine) {
      e.did = "blocked";
      notes.push({ item, text: `Blocked, not ready: ${mine.why}. It keeps its commitments and their dates. It moves on only when ${gate} is reopened and closes with that value, or he releases the commitment.` });
      book.digest.push({ kind: "blocked", item, gate, at: iso });
    } else if (r.state === "ready") {
      e.did = "opened";
      e.kept = waitsOn(s, item).map((c) => {
        c.kept = { at: iso, evidence: { type: "gate-closed", gate: c.step.gate!, outcome: book.closes[c.step.gate!].outcome }, late: isOverdue(c, env.at, env.tz) };
        c.state = "kept";
        return c.id;
      });
      const due = addDays(dayOf(env.at, env.tz), FIRST_DATE_DAYS + GRACE_DAYS);
      e.made = `K${s.next++}`;
      s.list.push({ id: e.made, item, step: { type: "next-named", text: `name its next step: its gates are met (${gate} closed ${outcome})` },
        due, waits: "assistant", class: "assistant", made: iso, by: "keeper", state: "outstanding" });
      notes.push({ item, text: `Unblocked: every gate it waited on closed with the value it needed (${gate} closed ${outcome}). Its next step is due by ${due} (${e.made}).` });
      book.digest.push({ kind: "opened", item, gate, at: iso });
    }
    e.row = rowHash(env.rowOf(item) ?? "");
    e.fp = fp(s, item);
    close.effects.push(e);
  }
  return notes;
}

// The morning digest's gate lines, as data (section 9 words them, one line a kind, no alert each).
export function gateDigest(s: Commitments): { opened: string[]; blocked: { item: string; gate: string; outcome?: string }[] } {
  const d = s.gates?.digest ?? [];
  return { opened: [...new Set(d.filter((x) => x.kind === "opened").map((x) => x.item))],
    blocked: d.filter((x) => x.kind === "blocked").map((x) => ({ item: x.item, gate: x.gate, outcome: s.gates?.closes[x.gate]?.outcome })) };
}
