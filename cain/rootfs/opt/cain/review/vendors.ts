// Once a day, by code and with no model used: each vendor's own list of models, for the picker (picker.ts). An id its
// vendor doesn't list isn't used. What changed goes to Cain once, as a note for him. A failed check keeps the last good
// answer. No brief or other text is sent.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readOwned } from "../owned.ts";
import { LABEL, SEATS, type SeatName } from "./core.ts";
import { idOk, onList, readList, type List } from "./picker.ts";
import type { Fetch } from "./seats/common.ts";
import { bunExec, type Exec } from "./seats/openai.ts";

export type Lister = (now: Date) => Promise<string[]>;
type Line = { key: string; line: string };
export type ModelsState = {
  format: 1; told: string[]; owed?: Line[]; notes: { at: string; text: string }[];
  vendors: Partial<Record<SeatName, { ids?: string[]; ok_at?: string; ok_day?: string; tried_at: string; error?: string }>>;
};
const LIST_MS = 30_000, RETRY_MS = 3_600_000, AHEAD_DAYS = 14, OLD_DAYS = 8, MAX_PAGES = 5, LINES = 30;

async function get(fetcher: Fetch, url: string, headers: Record<string, string>): Promise<any> {
  let r: Response;
  try { r = await fetcher(url, { headers, redirect: "error", signal: AbortSignal.timeout(LIST_MS) }); }
  catch { throw new Error("no answer"); }                    // never its words: they could hold the address or a key
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  try { return await r.json(); } catch { throw new Error("not JSON"); }
}
// Every page, or an error: half a list would read as models gone.
async function pages(one: (after: string) => Promise<{ ids: string[]; next?: unknown }>): Promise<string[]> {
  const ids: string[] = [];
  let after = "";
  for (let i = 0; i < MAX_PAGES; i++) {
    const p = await one(after);
    ids.push(...p.ids);
    if (p.next === undefined || p.next === "") return ids;
    if (typeof p.next !== "string") throw new Error("another page, and no way to ask for it");
    after = p.next;
  }
  throw new Error("more pages than expected");
}
// Every row must name its model: one that doesn't is an error too, not a row to skip.
const rows = (v: unknown, key: string): any[] => {
  if (!Array.isArray(v)) throw new Error("not a list of models");
  if (!v.every((m) => typeof m?.[key] === "string" && /^\S+$/.test(m[key]))) throw new Error("a model with no name on the list");
  return v;
};

// platform.claude.com/docs/en/api/models/list, ai.google.dev/api/models and docs.perplexity.ai/api-reference/models-get,
// read 2026-12-27. Perplexity's page asks for no key, but without one it answered 401 that day.
export const claudeLister = (key: string, fetcher: Fetch = fetch): Lister => () => pages(async (after) => {
  const j = await get(fetcher, `https://api.anthropic.com/v1/models?limit=1000${after ? `&after_id=${encodeURIComponent(after)}` : ""}`,
    { "x-api-key": key, "anthropic-version": "2023-06-01" });
  return { ids: rows(j?.data, "id").map((m) => m.id), next: j.has_more ? j.last_id || null : undefined };
});
export const geminiLister = (key: string, fetcher: Fetch = fetch): Lister => () => pages(async (after) => {
  const j = await get(fetcher, `https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000${after ? `&pageToken=${encodeURIComponent(after)}` : ""}`,
    { "x-goog-api-key": key });
  return { ids: rows(j?.models, "name").filter((m) => m.supportedGenerationMethods?.includes?.("generateContent"))
    .map((m) => m.name.replace(/^models\//, "")), next: j.nextPageToken };
});
export const perplexityLister = (key: string, fetcher: Fetch = fetch): Lister => async () =>
  rows((await get(fetcher, "https://api.perplexity.ai/v1/models", { authorization: `Bearer ${key}` }))?.data, "id").map((m) => m.id);
// Codex 0.167.0: `codex debug models` prints what the ChatGPT plan may use. When it can't reach OpenAI it prints an older
// list and no error, so its cache file must say it was fetched within the day (cli and models-manager at that tag).
export const codexLister = (home: string, exec: Exec = bunExec, bin = "codex"): Lister => async (now) => {
  const tmp = mkdtempSync(join(tmpdir(), "codex-models-"));
  try {
    const env = { PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin", CODEX_HOME: home, HOME: tmp, LANG: "C.UTF-8" };
    const r = await exec([bin, "debug", "models"], { env, signal: AbortSignal.timeout(LIST_MS) });
    if (r.code !== 0) throw new Error(`exit ${r.code}`);
    let j: any, at = 0;
    try { j = JSON.parse(r.stdout); } catch { throw new Error("not JSON"); }
    try { at = Date.parse(JSON.parse(readFileSync(join(home, "models_cache.json"), "utf8")).fetched_at); } catch { /* none */ }
    if (!(now.getTime() - at < 86_400_000)) throw new Error("it gave a list it hadn't fetched today");
    return rows(j?.models, "slug").filter((m) => m.visibility === "list").map((m) => m.slug);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
};

export function readState(file: string): ModelsState {
  try {
    const j = JSON.parse(readFileSync(file, "utf8"));
    if (j?.format === 1 && j.vendors && Array.isArray(j.told) && Array.isArray(j.notes)) return j;
  } catch { /* none yet */ }
  return { format: 1, told: [], notes: [], vendors: {} };
}
// The record keeper's copy, which root owns; a link in its place isn't followed.
export function readModels(file: string): List | null {
  const got = readOwned(file, process.getuid?.() ?? 0, 256 * 1024);
  return got.ok ? readList(got.text) : null;
}
export function modelsNow(listFile: string, stateFile: string) {
  const v = readState(stateFile).vendors;
  return { list: readModels(listFile), live: Object.fromEntries(SEATS.map((s) => [s, v[s]?.ids ?? null])) as Record<SeatName, string[] | null> };
}

export type CheckOptions = { listFile: string; stateFile: string; listers: Partial<Record<SeatName, Lister>>; now: Date; tz: string;
  save: (file: string, text: string) => void; relay: (text: string) => void; log: (m: string) => void };

// Asks each vendor whose list wasn't read today, at most once an hour. Returns whether any was due.
export async function checkLists(o: CheckOptions): Promise<boolean> {
  const st = readState(o.stateFile), at = o.now.toISOString(), today = o.now.toLocaleDateString("en-CA", { timeZone: o.tz });
  const due = SEATS.filter((s) => o.listers[s] && st.vendors[s]?.ok_day !== today
    && !(o.now.getTime() - Date.parse(st.vendors[s]?.tried_at ?? "") < RETRY_MS));
  if (!due.length) return false;
  let owed: Line[] = Array.isArray(st.owed) ? st.owed : [];         // found before, not said yet
  const list = readModels(o.listFile);
  // Said once; when it turns round (a model back on the list) the other may be said again.
  const tell = (key: string, line: string, undo?: string) => {
    if (undo) { st.told = st.told.filter((k) => k !== undo); owed = owed.filter((l) => l.key !== undo); }
    if (!st.told.includes(key) && !owed.some((l) => l.key === key)) owed.push({ key, line });
  };
  await Promise.all(due.map(async (s) => {
    const had = st.vendors[s];
    try {
      const ids = [...new Set((await o.listers[s]!(o.now)).filter((x) => idOk(s, x)))].sort();
      if (!ids.length) throw new Error("no model of its own on the list");
      st.vendors[s] = { ids, ok_at: at, ok_day: today, tried_at: at };
      const mine = (list?.entries ?? []).filter((e) => e.vendor === s && e.id && (e.status === "use" || e.status === "trial")).map((e) => e.id!);
      if (had?.ids) for (const id of ids) if (!had.ids.includes(id)) tell(`new:${id}`, `new at ${LABEL[s]}: ${id}`, `gone:${id}`);
      for (const id of new Set([...(had?.ids ?? []), ...mine])) if (!onList(ids, id))
        tell(`gone:${id}`, `not on ${LABEL[s]}'s own list${mine.includes(id) ? ", so not used" : " any more"}: ${id}`, `new:${id}`);
    } catch (e) {
      st.vendors[s] = { ...had, tried_at: at, error: String((e as Error)?.message ?? e).slice(0, 120) };
      o.log(`${LABEL[s]}'s list of models couldn't be read (${st.vendors[s]!.error}); the last good one stays`);
    }
  }));
  const until = new Date(Date.parse(`${today}T12:00:00Z`) + AHEAD_DAYS * 86_400_000).toISOString().slice(0, 10);
  for (const e of list?.entries ?? []) if (e.status !== "off") for (const p of e.prices) if (p.until && p.until >= today && p.until <= until)
    tell(`price:${e.name}:${p.until}`, `the price of ${e.name} changes after ${p.until}`);
  if (list && Date.parse(today) - Date.parse(list.read_on) > OLD_DAYS * 86_400_000)
    tell(`old:${list.read_on}`, `the list was last read against its sources on ${list.read_on}; it still works`);
  for (const p of list?.problems ?? []) tell(`bad:${p}`, `state/models.json, ${p}, so that was left out`);
  // Kept as owed first. A line counts as told only once the note that holds it has gone: one that didn't go, or didn't fit,
  // goes with the next check. A stop between the two can say a note twice, never lose it.
  const keep = () => o.save(o.stateFile, JSON.stringify({ ...st, told: st.told.slice(-500), owed }, null, 1));
  owed = owed.slice(0, 500);
  keep();
  if (!owed.length) return true;
  const now = owed.slice(0, LINES), more = owed.length - now.length;
  const text = `The daily check of the review models: ${now.map((l) => l.line).join("; ")}${more ? `; and ${more} more with the next check` : ""}. `
    + "A note for you: bring state/models.json up to date where it matters. Nothing to tell him.";
  o.relay(text);
  st.told.push(...now.map((l) => l.key)); owed = owed.slice(LINES);
  st.notes = [...st.notes, { at, text }].slice(-20);
  keep();
  return true;
}
