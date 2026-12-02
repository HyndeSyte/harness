// The surface feed's uploader (Cain 0.21.0; round 1 of pull request 130, item 1). It runs as the
// dedicated system user `surface` (through /opt/cain/as-surface), never as Cain:
//   side.ts export   one upload of the pinned record copy root made for this run, or with check set (round 2
//                    of pull request 130, item 2) the dry run: the whole gate, nothing sent. The three keys come
//                    on stdin as JSON ({id, secret, token, afterUnknown, check}), go only into the exporter's
//                    environment (this user's, which Cain can't read), and are never printed. Prints one
//                    JSON line: {"stored": true} or {"stored": false, "cls": "<class>"}.
//   side.ts keygen   the signing key, made once in the uploader's own key folder (mode 0600); prints its
//                    public key-list entry, which is public.
// It reads the filter config (root's, read only to it) and the record copy (root's, read only to it), and
// writes only in its own home: the key folder (the key, the last-upload marker, the push count) and out/
// (the last run's places and the left-out rows' words, which root keeps for itself alone; round 2: never
// copied where Cain can read). Never a word of the record on stdout.
import { mkdirSync, rmSync, writeFileSync, chmodSync, existsSync } from "node:fs";
import { join } from "node:path";
import { parseOutcome, type RunResult } from "./core.ts";
import { CONFIG, keyDir, keyFile, LAST_RUN, layout, outDir, runRecord, TERMS, TOKENS, type Layout } from "./layout.ts";

export const PUT_HOST = "ingest.heycain.com";
export const PUT_URL = `https://${PUT_HOST}/snapshot`;
const EXPORT_TIMEOUT_MS = 5 * 60_000;

export interface Keys { id: string; secret: string; token: string; afterUnknown?: boolean; check?: boolean }
export function readKeys(text: string): Keys | null {
  try {
    const k = JSON.parse(text);
    if (typeof k?.id === "string" && typeof k?.secret === "string" && typeof k?.token === "string" && k.id && k.secret && k.token)
      return { id: k.id, secret: k.secret, token: k.token, afterUnknown: k.afterUnknown === true, check: k.check === true };
  } catch { /* not keys */ }
  return null;
}

// The exporter's arguments: always --put --unattended (and so --strict) with the root-owned terms and
// config, the pinned record copy, the uploader's key, and the refused words to its own out/ folder.
export function exportArgs(l: Layout, afterUnknown = false, check = false): string[] {
  return ["--record", runRecord(l), "--private-terms", join(l.policy, TERMS), "--config", join(l.policy, CONFIG),
    "--key", keyFile(l), "--put", PUT_URL, "--unattended", "--rejected-tokens", join(outDir(l), TOKENS),
    ...(check ? ["--check"] : afterUnknown ? ["--after-unknown"] : [])];
}

function writeFresh(path: string, text: string, mode: number) {
  rmSync(path, { force: true });
  writeFileSync(path, text, { mode, flag: "wx" });
  chmodSync(path, mode);
}

// One upload. Returns the outcome, read only from the exporter's class line.
export async function runExport(l: Layout, keys: Keys, bun = process.execPath): Promise<RunResult> {
  mkdirSync(outDir(l), { recursive: true, mode: 0o700 });
  rmSync(join(outDir(l), TOKENS), { force: true });
  rmSync(join(outDir(l), LAST_RUN), { force: true });
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    HOME: process.env.HOME ?? l.uploader,
    LANG: "C.UTF-8",
    SURFACE_PUT_HOST: PUT_HOST,
    SURFACE_ACCESS_CLIENT_ID: keys.id,
    SURFACE_ACCESS_CLIENT_SECRET: keys.secret,
    SURFACE_PUBLISHER_TOKEN: keys.token,
  };
  const child = Bun.spawn([bun, l.exporter, ...exportArgs(l, keys.afterUnknown, keys.check)], { env, stdin: "ignore", stdout: "ignore", stderr: "pipe" });
  const timer = setTimeout(() => child.kill(), EXPORT_TIMEOUT_MS);
  const stderr = await new Response(child.stderr).text();
  const code = await child.exited;
  clearTimeout(timer);
  // Places and reasons only (the exporter never prints a word); the keys never reach its output.
  let kept = stderr;
  for (const v of [keys.id, keys.secret, keys.token]) if (v.length >= 8) kept = kept.split(v).join("<key>");
  try { writeFresh(join(outDir(l), LAST_RUN), kept, 0o600); } catch { /* the outcome stands without it */ }
  return parseOutcome(stderr, code, keys.check === true);
}

// The key, once: made only when there is none.
export function keygen(l: Layout, bun = process.execPath): string | null {
  if (existsSync(keyFile(l))) return null;
  mkdirSync(keyDir(l), { recursive: true, mode: 0o700 });
  const p = Bun.spawnSync([bun, l.exporter, "--keygen", keyDir(l)], { stdout: "pipe", stderr: "ignore" });
  if (p.exitCode !== 0) throw new Error("the exporter couldn't make the key");
  chmodSync(keyFile(l), 0o600);
  return p.stdout.toString().trim().split("\n").pop() ?? null;
}

if (import.meta.main) {
  const l = layout();
  const cmd = process.argv[2];
  if (cmd === "export") {
    const keys = readKeys(await new Response(Bun.stdin.stream()).text());
    const r: RunResult = keys ? await runExport(l, keys) : { stored: false, cls: "usage" };
    console.log(JSON.stringify(r));
  } else if (cmd === "keygen") {
    const entry = keygen(l);
    console.log(entry ? `made the surface signing key; its key-list entry: ${entry}` : "the surface signing key is already there");
  } else {
    console.error("usage: side.ts export (keys on stdin) | keygen");
    process.exit(2);
  }
}
