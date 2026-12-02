// CI: the exporter's public keys come from one file, surface/public-keys.txt, for both the Worker and
// the app (surface/README.md, Key lists), so the two lists can't differ. Checks that the file is a key
// list (every entry well formed, its id matching its key, no id twice), that wrangler.toml sets no
// SNAPSHOT_PUBLIC_KEYS of its own (the operator puts the file's list as the Worker's setting at deploy,
// surface/README.md, Deploy), and that the surface workflow's app build takes it from the file (no
// repository variable).
// Run: bun surface/check-keys.ts                 the checks
//      bun surface/check-keys.ts --line          the list as one comma-separated line (for the builds)
//      bun surface/check-keys.ts --line --require-active   ... and fail while no key is active (the deploy)
//      bun surface/check-keys.ts --rotation <base file> <line>   the key rotation (Cain 0.22.0): this file is
//          the base's with exactly that line added, active, and every key active there retired; nothing else
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { keyList, type KeyEntry } from "./shared/snapshot";
import { keyEntryText } from "./shared/canonical";

export const KEYS_FILE = join(import.meta.dir, "public-keys.txt");
const WRANGLER = join(import.meta.dir, "worker", "wrangler.toml");
const WORKFLOW = join(import.meta.dir, "..", ".github", "workflows", "surface.yml");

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
  return problems;
}

// The rotation's shape (Cain 0.22.0): the one line the feed's status gives, added; the old keys retired.
export function rotationProblem(baseText: string, text: string, line: string): string | null {
  const entries = (t: string) => t.replace(/\r\n/g, "\n").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  const want = [...entries(baseText).map((l) => (l.endsWith(":retired") ? l : `${l}:retired`)), line.trim()];
  if (!/^[0-9a-f]{16}:[A-Za-z0-9+/]{43}=$/.test(line.trim())) return "the line isn't one key-list entry";
  const have = entries(text);
  if (have.length !== want.length || want.some((w) => !have.includes(w)))
    return "the change must add exactly the feed's line and retire every key active before, and nothing else";
  return null;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const rot = args.indexOf("--rotation");
  if (rot >= 0) {
    const why = rotationProblem(readFileSync(args[rot + 1], "utf8"), readFileSync(KEYS_FILE, "utf8"), args[rot + 2] ?? "");
    console[why ? "error" : "log"](`check-keys: ${why ?? "the rotation adds exactly the feed's line and retires the old keys"}`);
    process.exit(why ? 1 : 0);
  }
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
    const problems = await keyWiringProblems(readFileSync(KEYS_FILE, "utf8"), readFileSync(WRANGLER, "utf8"), readFileSync(WORKFLOW, "utf8"));
    if (args.includes("--require-active") && keys && !keys.some((k) => !k.retired)) problems.push("surface/public-keys.txt holds no active key");
    if (problems.length) {
      for (const p of problems) console.error(`check-keys: ${p}`);
      process.exit(1);
    }
    console.log(`check-keys: one key list (${keys!.length} entr${keys!.length === 1 ? "y" : "ies"}), the Worker's and the app's both from surface/public-keys.txt`);
  }
}
