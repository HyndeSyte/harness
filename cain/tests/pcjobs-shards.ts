// The shard check for the pcjobs-windows job (Dec 7, review round 1): the shards' tests together must be
// exactly the unsharded set, with no test in two shards. pcjobs.test.ts writes each registered test's full
// name to PCJOBS_NAMES (one JSON array a line); PCJOBS_LIST_ONLY=1 only lists.
//   bun cain/tests/pcjobs-shards.ts <n>                       lists the whole file and each of n shards, and compares
//   bun cain/tests/pcjobs-shards.ts <n> <names 1> ... <names n>  compares the names the real shard runs wrote
// It prints each shard's count and the total, and exits 1 with what differs. A test's key is its name array
// as JSON (review round 2), so two paths whose " > "-joined names collide stay apart; the join is for messages.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const FILE = resolve(import.meta.dir, "pcjobs.test.ts");

export function readNames(file: string): string[] {
  return readFileSync(file, "utf8").split("\n").filter((l) => l.trim()).map((l) => {
    const v = JSON.parse(l);
    if (!Array.isArray(v) || !v.length || !v.every((x) => typeof x === "string")) throw new Error(`not a test name: ${l}`);
    return JSON.stringify(v);
  });
}

// The file's tests as one run registers them: listed only, unsharded with shard null.
export function listNames(shard: string | null): string[] {
  const dir = mkdtempSync(join(tmpdir(), "pcjobs-names-"));
  try {
    const out = join(dir, "names.txt");
    const env: Record<string, string> = { ...process.env as Record<string, string>, PCJOBS_LIST_ONLY: "1", PCJOBS_NAMES: out };
    delete env.PCJOBS_SHARD;
    if (shard) env.PCJOBS_SHARD = shard;
    const r = spawnSync(process.execPath, ["test", FILE], { env, encoding: "utf8", timeout: 120_000 });
    if (r.status !== 0) throw new Error(`listing ${shard ?? "the whole file"} failed (exit ${r.status}): ${(r.stderr ?? "").slice(-2000)}`);
    try { return readNames(out); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return []; throw e; }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

// A key (a JSON name array) as messages show it; anything else as it is.
export function shown(key: string): string {
  try { const v = JSON.parse(key); if (Array.isArray(v)) return v.join(" > "); } catch {}
  return key;
}

const count = (xs: string[]) => { const m = new Map<string, number>(); for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1); return m; };

// What differs between the whole set and the shards: a name in two shards, a name the shards ran more or
// fewer times than the whole file has it, a name no shard ran, or an empty shard or set. Empty: they agree.
export function compareShards(full: string[], shards: string[][]): string[] {
  const problems: string[] = [];
  if (!full.length) problems.push("the unsharded set has no tests");
  shards.forEach((s, i) => { if (!s.length) problems.push(`shard ${i + 1} of ${shards.length} has no tests`); });
  const want = count(full), per = shards.map(count), got = count(shards.flat());
  for (const name of new Set([...want.keys(), ...got.keys()])) {
    const owners = per.map((m, i) => (m.has(name) ? i + 1 : 0)).filter(Boolean);
    const s = shown(name);
    if (owners.length > 1) problems.push(`in shards ${owners.join(" and ")}: ${s}`);
    const w = want.get(name) ?? 0, g = got.get(name) ?? 0;
    if (g !== w) problems.push(w === 0 ? `in a shard, not in the unsharded set: ${s}` : g === 0 ? `in no shard: ${s}` : `${g} times in the shards, ${w} unsharded: ${s}`);
  }
  return problems;
}

if (import.meta.main) {
  const [nArg, ...files] = process.argv.slice(2);
  const n = Number(nArg);
  if (!Number.isInteger(n) || n < 1 || (files.length && files.length !== n)) {
    console.error("usage: bun cain/tests/pcjobs-shards.ts <n> [<names file of shard 1> ... <shard n>]");
    process.exit(2);
  }
  const full = listNames(null);
  const shards = files.length ? files.map(readNames) : Array.from({ length: n }, (_, i) => listNames(`${i + 1}/${n}`));
  shards.forEach((s, i) => console.log(`shard ${i + 1} of ${n}: ${s.length} tests`));
  console.log(`shards together: ${shards.reduce((a, s) => a + s.length, 0)} tests; unsharded: ${full.length}`);
  const problems = compareShards(full, shards);
  if (problems.length) {
    for (const p of problems.slice(0, 40)) console.log(`::error::${p}`);
    if (problems.length > 40) console.log(`::error::and ${problems.length - 40} more`);
    process.exit(1);
  }
  console.log(`the ${n} shards together are exactly the unsharded set, no test in two`);
}
