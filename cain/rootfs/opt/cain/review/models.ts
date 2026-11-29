// The monthly model check (runner.ts modelCheck): what each seat's API lists now, against the models
// pinned in code and the lists seen at the last check. It only reports, in one line to Cain, who
// turns it into a Build item; it never changes a pinned model by itself.
import { LABEL, type SeatName } from "./core.ts";
import type { ModelInfo } from "./seats/common.ts";

// The seats with a list to read. Codex has none: it runs on the ChatGPT plan's default model.
export const LISTED: SeatName[] = ["claude", "gemini", "perplexity"];
export const CHECK_EVERY_DAYS = 30;

export type SeenSeat = { at: string; models: string[] };
export type ModelsFile = { format: 1; checked_at?: string; seats: Partial<Record<SeatName, SeenSeat>> };

// A model's family: the line it belongs to with the version taken out, so a newer one of the same kind
// is told apart from an unrelated model. claude-opus-5-5 is claude-opus; gemini-3.8-flash and
// gemini-3.9-flash-preview are gemini-flash, gemini-4-argon is gemini-argon (gemini-3.5-flash-lite is
// gemini-flash-lite, another family); perplexity/sonar-pro is perplexity/sonar.
export function familyOf(seat: SeatName, id: string, given?: string): string {
  if (given) return given.toLowerCase();
  const name = id.replace(/^models\//, "").toLowerCase();
  if (seat === "claude") { const m = /^claude-([a-z]+)-/.exec(name); return m ? `claude-${m[1]}` : name; }
  if (seat === "gemini") {
    const parts = name.split("-");
    if (parts[0] !== "gemini") return name;
    const tier = parts.slice(1).filter((p) => !/^\d+(\.\d+)*$/.test(p) && !/^(preview|exp|experimental|latest)$/.test(p));
    return `gemini-${tier.join("-")}`;
  }
  if (seat === "perplexity") { const [owner, rest = ""] = name.split("/"); return `${owner}/${rest.split("-")[0]}`; }
  return name;
}

// What there is to say for one seat: a pinned model no longer listed (that seat is at risk), one listed
// as deprecated, and models new since the last check in a pinned model's family. With no earlier list
// (the first check), only the pinned models are looked at.
export function modelNotes(seat: SeatName, pinned: string[], listed: ModelInfo[], before?: string[]): string[] {
  const ids = new Set(listed.map((m) => m.id));
  const notes: string[] = [];
  for (const p of pinned) {
    if (!ids.has(p)) notes.push(`${LABEL[seat]}'s pinned model ${p} is no longer listed, so that seat is at risk`);
    else {
      const m = listed.find((x) => x.id === p)!;
      if (m.deprecated) notes.push(`${LABEL[seat]}'s pinned model ${p} is listed as deprecated${m.retires_at ? `, retiring ${m.retires_at}` : ""}, so that seat is at risk`);
    }
  }
  if (before) {
    const seen = new Set(before), pins = new Set(pinned);
    const families = new Set(pinned.map((p) => familyOf(seat, p, listed.find((x) => x.id === p)?.family)));
    const fresh = listed.filter((m) => !seen.has(m.id) && !pins.has(m.id) && families.has(familyOf(seat, m.id, m.family))).map((m) => m.id);
    if (fresh.length) notes.push(`new on ${LABEL[seat]} since the last check, in a pinned model's family: ${[...new Set(fresh)].sort().join(", ")}`);
  }
  return notes;
}

export function modelsLine(notes: string[]): string {
  return `Review models check: ${notes.join("; ")}. Nothing was changed: make it a Build item to look at the review seats' pinned models. Nothing to tell him.`;
}
