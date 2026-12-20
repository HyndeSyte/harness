// Gates open safely (docs/design/nothing-stalls.md, section 5). No I/O, and no import of core.ts (the
// shared types are in shared.ts): the plan (core.ts) calls these on the record a request leaves.
//
// A gate is an item another open item waits on, through an outstanding gate-closed commitment that
// names it and the outcome it needs (step.needs). A step made before Cain 0.32.0 has no needs, and any
// recorded outcome meets it (the old meaning: the gate closed). A close is recorded in the commitments
// store's gate book (gates.closes) when it carries an outcome (one is required when anyone waits on the
// item), with the closed row and what it did to each dependent (what a later undo needs; the undo
// itself is not built yet). A later close of the same item moves the earlier record to gates.past,
// whole: nothing a close did is ever deleted.
//
// Fail closed: a gate counts as met only when it is in Done, not open, and its recorded outcome meets
// the commitment. A gate in Done with no recorded outcome (one that closed before outcomes existed), a
// gate gone from both tables, or another outcome never makes a dependent ready: it is Blocked, and a
// keeper note on its sheet and a digest entry say which gate and why, once. What was said is kept in the
// book (gates.noted), per dependent, commitment and close, so no blocker is ever left unsaid: one from a
// close made before the wait existed, or before the dependent was open, is said when it is first judged.
import { createHash } from "node:crypto";
import { FIRST_DATE_DAYS, ITEM, KID, OUTCOMES, SNOWFLAKE, addDays, dayOf, isOverdue, rowHash,
  type Close, type Commitment, type Commitments, type DigestEntry, type Effect, type GateBook } from "./shared.ts";

export { OUTCOMES };
export const GRACE_DAYS = 1;   // an unblocked item's next step: one grace day past the usual bound
export type GateNote = { item: string; text: string };

// ---- Reading the book: strictly. Any entry out of shape makes the whole store unreadable (core.ts
// parseCommitments returns null), and the plan's guard on an unreadable store then refuses every
// close before anything is written ("no item closes until it can be read").
const obj = (x: any) => !!x && typeof x === "object" && !Array.isArray(x);
const only = (x: any, keys: string[]) => Object.keys(x).every((k) => keys.includes(k));
const time = (x: any) => typeof x === "string" && !Number.isNaN(Date.parse(x));
const id = (x: any) => typeof x === "string" && ITEM.test(x) && x === x.toUpperCase();
const HEX = /^[0-9a-f]{40}$/;
const okEffect = (e: any) => obj(e) && only(e, ["item", "did", "row", "fp", "kept", "made"]) && id(e.item)
  && ["opened", "blocked", "waiting"].includes(e.did) && typeof e.row === "string" && HEX.test(e.row) && typeof e.fp === "string" && HEX.test(e.fp)
  && (e.kept === undefined || (Array.isArray(e.kept) && e.kept.every((k: any) => typeof k === "string" && KID.test(k))))
  && (e.made === undefined || (typeof e.made === "string" && KID.test(e.made)));
const okClose = (c: any, more: string[] = []) => obj(c) && only(c, ["outcome", "at", "by", "row", "effects", "tap", ...more])
  && OUTCOMES.includes(c.outcome) && time(c.at) && typeof c.by === "string" && c.by.length > 0 && typeof c.row === "string"
  && Array.isArray(c.effects) && c.effects.every(okEffect) && (c.tap === undefined || (typeof c.tap === "string" && SNOWFLAKE.test(c.tap)));
const okDigest = (d: any) => obj(d) && only(d, ["kind", "item", "gate", "outcome", "at"]) && ["opened", "blocked"].includes(d.kind)
  && id(d.item) && id(d.gate) && time(d.at) && (d.outcome === null ? d.kind === "blocked" : OUTCOMES.includes(d.outcome));
export const gateBookOk = (b: any): boolean => obj(b) && only(b, ["closes", "past", "digest", "noted"])
  && obj(b.closes) && Object.entries(b.closes).every(([k, c]) => id(k) && okClose(c))
  && Array.isArray(b.digest) && b.digest.every(okDigest)
  && (b.past === undefined || (Array.isArray(b.past) && b.past.every((c: any) => okClose(c, ["item", "until"]) && id(c.item) && time(c.until))))
  && (b.noted === undefined || (Array.isArray(b.noted) && b.noted.every(okNoted)));
// "<item><<gate><<commitment><<the close it was said for>": that close's time, or why there is none.
const okNoted = (n: any) => {
  const p = typeof n === "string" ? n.split("<") : [];
  return p.length === 4 && id(p[0]) && id(p[1]) && KID.test(p[2]) && (time(p[3]) || ["not-done", "unrecorded"].includes(p[3]));
};

// ---- Readiness ----
// "any" for a step made before Cain 0.32.0 (no needs): any recorded outcome meets it.
export const needs = (c: Commitment) => c.step.needs ?? "any";
// The record a dependent is judged against: the final open table, the final Done table, and the
// gate commitments kept by an explicit keep in this request (still judged as waiting on their gate).
export type GateRecord = { open: Map<string, unknown>; done: (id: string) => boolean; kept?: Set<string> };
const waitsOn = (s: Commitments, item: string, kept?: Set<string>) =>
  s.list.filter((c) => c.item === item && c.step.type === "gate-closed" && (c.state === "outstanding" || kept?.has(c.id)));

// Open items waiting on this gate (an outstanding gate-closed commitment, or one kept in this request).
export const dependents = (s: Commitments, gate: string, open: Map<string, unknown>, kept?: Set<string>): string[] =>
  [...new Set(s.list.filter((c) => c.step.type === "gate-closed" && c.step.gate === gate && c.item !== gate && open.has(c.item)
    && (c.state === "outstanding" || kept?.has(c.id))).map((c) => c.item))];

// Why a gate's recorded outcome doesn't meet the commitment that waits on it; null when it does. The
// caller has checked the gate is in Done and not open.
export function unmet(s: Commitments, c: Commitment): string | null {
  const g = c.step.gate!, close = s.gates?.closes[g];
  if (!close) return `${g} closed with no recorded outcome, so it can't be read as ${needs(c) === "any" ? "closed" : needs(c)} (${c.id}): its outcome was never recorded; his tap records it (gate-outcome), or he releases the commitment`;
  return needs(c) === "any" || close.outcome === needs(c) ? null : `${g} closed ${close.outcome}, and ${c.id} needs ${needs(c)}`;
}

// An item's readiness against all of its gates. Blocked wins: one gate opening never clears another blocker.
export type Block = { gate: string; kind: "mismatch" | "unrecorded" | "not-done"; why: string; c: string };
export type Readiness = { state: "none" | "waiting" | "blocked" | "ready"; blocks: Block[] };
export function readiness(s: Commitments, item: string, rec: GateRecord): Readiness {
  const w = waitsOn(s, item, rec.kept);
  if (!w.length) return { state: "none", blocks: [] };
  const blocks: Block[] = [];
  let waiting = false;
  for (const c of w) {
    const g = c.step.gate!;
    if (rec.open.has(g)) { waiting = true; continue; }
    if (blocks.some((b) => b.gate === g)) continue;
    if (!rec.done(g)) blocks.push({ gate: g, kind: "not-done", why: `${g} isn't open and has no row in Done, so it can't be read as closed (${c.id})`, c: c.id });
    else {
      const why = unmet(s, c);
      if (why) blocks.push({ gate: g, kind: s.gates?.closes[g] ? "mismatch" : "unrecorded", why, c: c.id });
    }
  }
  return { state: blocks.length ? "blocked" : waiting ? "waiting" : "ready", blocks };
}

// ---- Settling a request's gates ----
// closed: every item this request takes off the open list (its outcome when row-close gave one; the
// plan has already refused one that open items wait on without an outcome). recorded: outcomes his tap
// recorded for items already in Done (gate-outcome). Every outcome is installed (or an earlier close's
// retired) before any dependent is judged, and each affected dependent is then judged once, against
// the final book and record: so two closes in one request see each other, never a stale outcome.
export type GateEnv = GateRecord & { rowOf: (id: string) => string | null; at: Date; tz: string; by: string };
export function settleGates(s: Commitments, closed: { gate: string; outcome?: string; row: string }[],
  recorded: { gate: string; outcome: string; tap: string }[], env: GateEnv): { notes: GateNote[]; changed: boolean } {
  const iso = env.at.toISOString(), notes: GateNote[] = [];
  const book: GateBook = s.gates ?? { closes: {}, digest: [] };
  let changed = false;
  const installed = new Set<string>();
  for (const { gate, outcome, row } of closed) {
    const was = book.closes[gate];
    if (was) {
      (book.past ??= []).push({ ...was, item: gate, until: iso });   // kept whole: an earlier close's effects are never deleted
      delete book.closes[gate];
      changed = true;
    }
    // Recorded only when it carries an outcome: one anyone waits on always does (the plan refuses it otherwise).
    if (outcome) {
      book.closes[gate] = { outcome, at: iso, by: env.by, row, effects: [] };
      installed.add(gate);
      changed = true;
    }
  }
  for (const r of recorded) {
    book.closes[r.gate] = { outcome: r.outcome, at: iso, by: env.by, row: "", effects: [], tap: r.tap };
    installed.add(r.gate);
    changed = true;
  }
  if (changed) s.gates = book;
  // The dependents to judge: those waiting on a gate settled here, and those whose gate commitment an
  // explicit keep in this request kept. Each once, with the settled gates it waited on.
  const affected = new Map<string, Set<string>>();
  for (const c of s.list) {
    if (c.step.type !== "gate-closed" || !env.open.has(c.item) || c.item === c.step.gate) continue;
    const here = env.kept?.has(c.id);
    if (!(c.state === "outstanding" || here)) continue;
    if (!installed.has(c.step.gate!) && !here) continue;
    const set = affected.get(c.item) ?? new Set<string>();
    if (installed.has(c.step.gate!)) set.add(c.step.gate!);
    affected.set(c.item, set);
  }
  const noted = new Set(book.noted ?? []);
  for (const [item, via] of affected) {
    const r = readiness(s, item, env), e: Effect = { item, did: "waiting", row: "", fp: "" };
    if (r.state === "blocked") {
      e.did = "blocked";
      // Said once, and never left unsaid: every blocker not yet said for this dependent, commitment and
      // close is said now, an earlier close's outcome included (it may have closed before this wait
      // existed, or before the dependent was open, so nothing was said then).
      const key = (b: Block) => `${item}<${b.gate}<${b.c}<${b.kind === "mismatch" ? book.closes[b.gate].at : b.kind}`;
      const fresh = r.blocks.filter((b) => !noted.has(key(b)));
      for (const b of fresh) {
        noted.add(key(b));
        book.digest.push({ kind: "blocked", item, gate: b.gate, outcome: book.closes[b.gate]?.outcome ?? null, at: iso });
      }
      if (fresh.length) notes.push({ item, text: `Blocked, not ready: ${fresh.map((b) => b.why).join("; ")}. It keeps its commitments and their dates. It moves on only when each gate it waits on is closed with the outcome it needs, or he releases the commitment.` });
    } else if (r.state === "ready") {
      e.did = "opened";
      const met = waitsOn(s, item, env.kept);
      e.kept = met.filter((c) => c.state === "outstanding").map((c) => {
        c.kept = { at: iso, evidence: { type: "gate-closed", gate: c.step.gate!, outcome: book.closes[c.step.gate!].outcome }, late: isOverdue(c, env.at, env.tz) };
        c.state = "kept";
        return c.id;
      });
      const gates = [...new Set(met.map((c) => c.step.gate!))], said = gates.map((g) => `${g} closed ${book.closes[g].outcome}`).join(", ");
      const due = addDays(dayOf(env.at, env.tz), FIRST_DATE_DAYS + GRACE_DAYS);
      e.made = `K${s.next++}`;
      s.list.push({ id: e.made, item, step: { type: "next-named", text: `name its next step: its gates are met (${said})` },
        due, waits: "assistant", class: "assistant", made: iso, by: "keeper", state: "outstanding" });
      notes.push({ item, text: `Unblocked: every gate it waited on closed with the outcome it needed (${said}). Its next step is due by ${due} (${e.made}).` });
      for (const g of gates) book.digest.push({ kind: "opened", item, gate: g, outcome: book.closes[g].outcome, at: iso });
    }
    if (e.did !== "waiting" || via.size) changed = true;
    e.row = rowHash(env.rowOf(item) ?? "");
    e.fp = createHash("sha1").update(s.list.filter((c) => c.item === item).map((c) => `${c.id}:${c.state}:${c.due}`).join("|")).digest("hex");
    for (const g of via) book.closes[g].effects.push({ ...e, ...(e.kept ? { kept: [...e.kept] } : {}) });
  }
  if (noted.size) book.noted = [...noted];
  if (changed) s.gates = book;
  return { notes, changed };
}

// The morning digest's gate lines, as data (section 9 words them, one line a kind, no alert each).
// The digest reports transitions: each entry is what happened when it was made, with the outcome as it
// was then, so a later close of the same gate adds an entry and never rewrites an earlier one.
export function gateDigest(s: Commitments): { opened: string[]; blocked: { item: string; gate: string; outcome: string | null }[] } {
  const d: DigestEntry[] = s.gates?.digest ?? [];
  return { opened: [...new Set(d.filter((x) => x.kind === "opened").map((x) => x.item))],
    blocked: d.filter((x) => x.kind === "blocked").map((x) => ({ item: x.item, gate: x.gate, outcome: x.outcome })) };
}
export type { Close, DigestEntry, Effect, GateBook };
