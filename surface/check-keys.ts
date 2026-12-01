// CI: the exporter's public keys come from one file, surface/public-keys.txt, for both the Worker and
// the app (surface/README.md, Key lists), so the two lists can't differ. Checks that the file is a key
// list (every entry well formed, its id matching its key, no id twice), that wrangler.toml sets no
// SNAPSHOT_PUBLIC_KEYS of its own (the secrets workflow puts the file's list as the Worker's setting), and that
// the surface workflows wire both from the file (no repository variable for either): the app's build in
// surface.yml, the Worker's setting in surface-secrets.yml (round 2 of pull request 106, item 2).
// Run: bun surface/check-keys.ts                 the checks
//      bun surface/check-keys.ts --line          the list as one comma-separated line (for the builds)
//      bun surface/check-keys.ts --line --require-active   ... and fail while no key is active (deploys)
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { keyList, type KeyEntry } from "./shared/snapshot";
import { keyEntryText } from "./shared/canonical";

export const KEYS_FILE = join(import.meta.dir, "public-keys.txt");
const WRANGLER = join(import.meta.dir, "worker", "wrangler.toml");
// Both surface workflows, read as one text: the app build's key line is in surface.yml, the Worker's in
// surface-secrets.yml.
export const WORKFLOWS = ["surface.yml", "surface-secrets.yml"].map((f) => join(import.meta.dir, "..", ".github", "workflows", f));
export const workflowsText = () => WORKFLOWS.map((f) => readFileSync(f, "utf8")).join("\n");

// The file's entries: one a line, # lines and blank lines skipped. Null when it isn't a key list.
export async function keysOfFile(text: string): Promise<KeyEntry[] | null> {
  const lines = text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
  if (lines.some((l) => l.includes(","))) return null;
  return keyList(lines.join(","));
}

// The list as the runtimes read it: comma-separated entries.
export const keysLine = (keys: KeyEntry[]) => keys.map(keyEntryText).join(",");

// What is wrong with the key-list wiring: the file, wrangler.toml and the workflow. Empty when right.
export async function keyWiringProblems(keysText: string, wranglerText: string, workflowText: string): Promise<string[]> {
  const problems: string[] = [];
  if (!(await keysOfFile(keysText)))
    problems.push("surface/public-keys.txt is not a key list (each line <key id>:<base64>[:retired], ids matching their keys, none twice)");
  let config: Record<string, unknown> = {};
  try {
    config = Bun.TOML.parse(wranglerText) as Record<string, unknown>;
  } catch {
    problems.push("wrangler.toml does not parse");
  }
  const sets = (vars: unknown) => !!vars && typeof vars === "object" && "SNAPSHOT_PUBLIC_KEYS" in (vars as object);
  if (sets(config.vars)) problems.push("wrangler.toml sets SNAPSHOT_PUBLIC_KEYS; the Worker's keys come only from surface/public-keys.txt");
  for (const [name, v] of Object.entries((config.env ?? {}) as Record<string, Record<string, unknown>>))
    if (v && sets(v.vars)) problems.push(`wrangler.toml env.${name} sets SNAPSHOT_PUBLIC_KEYS; the keys come only from surface/public-keys.txt`);
  if (/vars\.SURFACE_PUBLIC_KEYS/.test(workflowText)) problems.push("surface.yml reads the repository variable SURFACE_PUBLIC_KEYS; the keys come only from surface/public-keys.txt");
  if (!/EXPO_PUBLIC_SURFACE_PUBLIC_KEY=\$\(bun \.\.\/check-keys\.ts --line\)/.test(workflowText))
    problems.push("surface.yml's app build doesn't take EXPO_PUBLIC_SURFACE_PUBLIC_KEY from surface/check-keys.ts --line");
  // The Worker's settings (the secrets workflow): SNAPSHOT_PUBLIC_KEYS written into the version's secrets file
  // from the file's list, refused while it holds no active key, and never passed any other way (no --var).
  if (!/SNAPSHOT_PUBLIC_KEYS="\$\(bun surface\/check-keys\.ts --line --require-active\)"( \|\| \{[^\n]*\})?\n\s*export SNAPSHOT_PUBLIC_KEYS\n/.test(workflowText) || /--var[ =]["']?SNAPSHOT_PUBLIC_KEYS/.test(workflowText))
    problems.push("surface-secrets.yml's Worker settings don't take SNAPSHOT_PUBLIC_KEYS from surface/check-keys.ts --line --require-active alone");
  return problems;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const keys = await keysOfFile(readFileSync(KEYS_FILE, "utf8"));
  if (args.includes("--line")) {
    if (!keys) {
      console.error("check-keys: surface/public-keys.txt is not a key list");
      process.exit(1);
    }
    if (args.includes("--require-active") && !keys.some((k) => !k.retired)) {
      console.error("check-keys: surface/public-keys.txt holds no active key; add the exporter's surface.pub.entry first");
      process.exit(1);
    }
    process.stdout.write(keysLine(keys));
  } else {
    const problems = await keyWiringProblems(readFileSync(KEYS_FILE, "utf8"), readFileSync(WRANGLER, "utf8"), workflowsText());
    if (args.includes("--require-active") && keys && !keys.some((k) => !k.retired)) problems.push("surface/public-keys.txt holds no active key");
    if (problems.length) {
      for (const p of problems) console.error(`check-keys: ${p}`);
      process.exit(1);
    }
    console.log(`check-keys: one key list (${keys!.length} entr${keys!.length === 1 ? "y" : "ies"}), the Worker's and the app's both from surface/public-keys.txt`);
  }
}
