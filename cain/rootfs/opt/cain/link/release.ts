// Change notes and the stamp (RELEASING.md "Change notes"): the link's copy of the rules, written apart from
// the pr check's (.github/scripts/check_pr.py), both tested against tests/fixtures/stamp-vectors.json.
// Pure: it reads only the trees handed to it. merge.ts (onlyMain) judges a stamped head with it; nothing
// makes a stamp yet (the lane will). Anything it can't do or tell exactly is a StampRefusal, never a guess.
export class StampRefusal extends Error {}
const no = (why: string): never => { throw new StampRefusal(why); };

// A commit's files: each path's "mode type object", and a file's text (read throws when it isn't UTF-8).
export interface Tree { entries: Map<string, string>; read: (path: string) => Promise<string> }
async function text(t: Tree, path: string): Promise<string> {
  if (!t.entries.get(path)?.startsWith("100644 blob ")) no(`${path} is missing or isn't a plain file`);
  return t.read(path);
}

export const NOTES = "changes/";
const NOTE_PATH = /^changes\/([^/]+)\/[a-z0-9][a-z0-9._-]*\.md$/;
const BUMPS = ["patch", "minor", "major"] as const;
export type Kind = typeof BUMPS[number];
const NOTE_MAX = 1500;                                    // code points
const APPS = ["harness", "cain"];                         // and every folder with a config.yaml
const LABEL = "io.hass.version";
// What Python's str.strip takes as white space, so the two copies agree on a note with no text.
const NOT_BLANK = /[^\t-\r\x1c- \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/;

// A note: its first line "bump: patch", "bump: minor" or "bump: major", then the CHANGELOG's text.
export function parseNote(raw: string): { bump: Kind; text: string } {
  if ([...raw].length > NOTE_MAX) no(`is over ${NOTE_MAX} characters`);
  if (raw.includes("\r")) no("has Windows line ends");
  if (raw.includes("\u2014")) no("has an em dash");
  const [top, ...rest] = raw.split("\n");
  const bump = BUMPS.find((b) => top === `bump: ${b}`);
  if (!bump) return no('must start with the line "bump: patch", "bump: minor" or "bump: major"');
  const body = rest.join("\n").replace(/^\n+|\n+$/g, "");
  if (!NOT_BLANK.test(body)) no("has no text after its bump line");
  if (body.split("\n").some((l) => l.startsWith("#"))) no("has a line that starts with #, which the CHANGELOG would read as a heading");
  return { bump, text: body };
}
async function noteAt(t: Tree, path: string): Promise<{ bump: Kind; text: string }> {
  const raw = await text(t, path);
  try { return parseNote(raw); } catch (e) { if (e instanceof StampRefusal) no(`${path} ${e.message}`); throw e; }
}

// A stamp commit's whole message: fixed text and two trailers. Anyone can write one, so it proves nothing.
const SUBJECT = "Stamp versions from change notes";
export const stampMessage = (reviewed: string, main: string): string => `${SUBJECT}\n\nReviewed-head: ${reviewed}\nMain: ${main}\n`;
export function stampTrailers(message: string): { reviewed: string; main: string } | null {
  const m = new RegExp(`^${SUBJECT}\\n\\nReviewed-head: ([0-9a-f]{40})\\nMain: ([0-9a-f]{40})\\n$`).exec(message);
  return m ? { reviewed: m[1], main: m[2] } : null;
}

export function stepUp(v: string, k: Kind): string {
  const [a, b, c] = v.split(".").map(Number);
  return k === "major" ? `${a + 1}.0.0` : k === "minor" ? `${a}.${b + 1}.0` : `${a}.${b}.${c + 1}`;
}

// The stamp of a tree: each path it changes with its new text, or null for a note it deletes. For each App
// with notes: config.yaml's version line goes up once, by the largest bump; CHANGELOG.md gets the new
// section, the notes' texts in file name order, before its first; the notes go. Nothing else.
export async function stamp(t: Tree): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>(), notes = new Map<string, string[]>();
  for (const p of [...t.entries.keys()].filter((x) => x.startsWith(NOTES)).sort()) {
    const app = NOTE_PATH.exec(p)?.[1] ?? no(`${p} isn't a change note (changes/<app>/<name>.md)`);
    notes.set(app, [...(notes.get(app) ?? []), p]);
  }
  for (const [app, paths] of notes) {
    const cfg = `${app}/config.yaml`, log = `${app}/CHANGELOG.md`, dock = `${app}/Dockerfile`;
    if (t.entries.has(dock) && !/^100(644|755) blob /.test(t.entries.get(dock)!)) no(`${dock} isn't a plain file`);   // a link would hide a label
    if (t.entries.has(dock) && (await t.read(dock)).includes(LABEL)) no(`${app}'s Dockerfile carries its own version label: change notes need the build to supply the version first`);
    const read: { bump: Kind; text: string }[] = [];
    for (const p of paths) { read.push(await noteAt(t, p)); out.set(p, null); }
    const { next, config } = stepped(cfg, await text(t, cfg), BUMPS[Math.max(...read.map((n) => BUMPS.indexOf(n.bump)))]);
    out.set(cfg, config);
    const was = await text(t, log);
    const at = was.startsWith("## ") ? 0 : was.indexOf("\n## ") + 1;
    if (at === 0 && !was.startsWith("## ")) no(`${log} has no section to put the new one before`);
    if (sectionVersions(was).has(next)) no(`${log} already has a section for ${next}`);
    out.set(log, `${was.slice(0, at)}## ${next}\n\n${read.map((n) => n.text).join("\n")}\n\n${was.slice(at)}`);
  }
  return out;
}

// config.yaml with its version one step up. The file is parsed as well, so its one version line is the version
// Home Assistant reads: before, after, and none without it.
function stepped(path: string, was: string, k: Kind): { next: string; config: string } {
  const lines = was.split("\n");
  const at = lines.flatMap((l, i) => (l.includes("version") ? [i] : []));
  const n = "(?:0|[1-9]\\d{0,8})";
  const old = at.length === 1 ? new RegExp(`^version: "(${n}\\.${n}\\.${n})"$`).exec(lines[at[0]])?.[1] : undefined;
  if (!old) return no(`${path} must mention version on one line only, exactly version: "X.Y.Z"`);
  const next = stepUp(old, k), put = (l: string[]) => [...lines.slice(0, at[0]), ...l, ...lines.slice(at[0] + 1)].join("\n");
  const config = put([`version: "${next}"`]);
  if (yamlVersion(path, was) !== old || yamlVersion(path, config) !== next || yamlVersion(path, put([])) !== undefined)
    no(`${path}'s version line isn't the version Home Assistant reads`);
  return { next, config };
}
function yamlVersion(path: string, raw: string): unknown {
  let doc: any;
  try { doc = Bun.YAML.parse(raw); } catch { no(`${path} doesn't parse`); }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) no(`${path} isn't a mapping`);
  return doc.version;
}
// The version of every "## " heading.
function sectionVersions(log: string): Set<string> {
  return new Set(log.split("\n").filter((l) => l.startsWith("## "))
    .flatMap((l) => { const m = /^v?(\d+)\.(\d+)\.(\d+)(?![\d.])/i.exec(l.slice(3).trim()); return m ? [m.slice(1).map(Number).join(".")] : []; }));
}

// The paths two trees differ at (a move counts at both ends, a mode change too).
export const changedPaths = (a: Tree, b: Tree): string[] =>
  [...new Set([...a.entries.keys(), ...b.entries.keys()])].filter((p) => a.entries.get(p) !== b.entries.get(p)).sort();

// The note rule, on a change (before, after): each App whose shipped files changed (all but its tests/ and
// tools/) has exactly one new note that parses, under a name main doesn't have; no version line or CHANGELOG
// changes; a change to repository.yaml has a note. A note alone is fine.
export async function noteRule(before: Tree, after: Tree, main: Tree): Promise<void> {
  const changed = changedPaths(before, after), noted = new Map<string, number>();
  const apps = new Set(APPS);
  for (const t of [before, after]) for (const p of t.entries.keys()) if (/^[^/]+\/config\.yaml$/.test(p)) apps.add(p.split("/")[0]);
  for (const p of changed.filter((x) => x.startsWith(NOTES))) {
    const app = NOTE_PATH.exec(p)?.[1];
    if (!app || !apps.has(app)) return no(`${p} isn't a change note for an App here`);
    if (before.entries.has(p) || main.entries.has(p) || !after.entries.has(p)) no(`${p} is on main: a change only adds its own note, under a name main doesn't have`);
    await noteAt(after, p);
    noted.set(app, (noted.get(app) ?? 0) + 1);
  }
  for (const app of apps) {
    const n = noted.get(app) ?? 0;
    if (n > 1) no(`${app} has ${n} new change notes, not one`);
    if (!n && changed.some((p) => p.startsWith(`${app}/`) && !/^(tests|tools)\//.test(p.slice(app.length + 1)))) no(`${app} changed with no change note`);
    if (changed.includes(`${app}/CHANGELOG.md`)) no(`${app}/CHANGELOG.md changed: its section is stamped from the change note`);
    const cfg = `${app}/config.yaml`;
    if (changed.includes(cfg) && (await versionLines(before, cfg)) !== (await versionLines(after, cfg))) no(`${cfg}'s version changed: it is stamped from the change note`);
  }
  if (changed.includes("repository.yaml") && !noted.size) no("repository.yaml changed with no change note");
}
// What of a config.yaml the stamp owns: its lines that mention version, and its version as parsed.
async function versionLines(t: Tree, path: string): Promise<string | null> {
  if (!t.entries.has(path)) return null;
  const raw = await text(t, path);
  let read: unknown;
  try { read = yamlVersion(path, raw); } catch (e) { if (!(e instanceof StampRefusal)) throw e; read = { unread: e.message }; }
  return JSON.stringify([raw.split("\n").filter((l) => l.includes("version")), read ?? null]);
}

// A drill release (RELEASING.md) in the note form: a Cain patch that is its note alone, the probe untouched.
export const DRILL_PROBE = "cain/rootfs/opt/cain/probe/keeper.ts";
export async function drillRule(before: Tree, after: Tree, main: Tree): Promise<void> {
  const changed = changedPaths(before, after);
  if (changed.includes(DRILL_PROBE)) no("it changes the probe, so it isn't a drill release");
  if (changed.length !== 1 || !changed[0].startsWith("changes/cain/")) no("a drill release is one change note for Cain and nothing else");
  await noteRule(before, after, main);
  if ((await noteAt(after, changed[0])).bump !== "patch") no("a drill release is a patch");
}
