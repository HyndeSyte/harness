// The surface feed's other side (Cain 0.21.0). Root starts it, never anyone else:
//   as the uploader (/opt/cain/as-surface, the user `surface`):
//     side.ts export   runs the image's exporter with the arguments on stdin; the three tokens come on
//                      stdin too and go only into the exporter's environment. Prints the exporter's exit
//                      code and stderr (counts and places, never a word or a token) as one JSON line.
//     side.ts probe    one probe with the uploader's own key (the tokens on stdin); prints the answer.
//   as the assistant (/opt/cain/as-cain): side.ts read <path>   the file's bytes, base64, read through one
//                      descriptor opened without following a link, a regular file of at most 64 KB.
import { closeSync, constants, fstatSync, openSync, readFileSync, readSync } from "node:fs";
import { createPrivateKey, createPublicKey, createHash, sign } from "node:crypto";
import { join } from "node:path";
import { APP_ID, PURPOSE_SNAPSHOT, signedBytes, toBase64 } from "../surface/shared/canonical.ts";
import { SNAPSHOT_VERSION_4, THEMES, type SignedV4 } from "../surface/shared/v4.ts";
import { answerOf, PROBE_AGE, PUT_HOST, type Answer } from "./core.ts";

export const EXPORTER = process.env.SURFACE_EXPORTER ?? "/opt/cain/surface/export/index.ts";
export const KEY_DIR = process.env.SURFACE_KEY_DIR ?? "/data/surface-feed/key";
// The uploader's own HOME and TMPDIR (round 2, point 9): a folder root makes and the uploader owns, 0700.
export const UP_HOME = process.env.SURFACE_HOME ?? "/data/surface-feed/uploader";
export interface Tokens { id: string; secret: string; token: string }
// The exporter's whole environment, as the uploader runs it: nothing else of the uploader's own reaches it.
// Root's live-text filter (feed/main.ts liveFilter) makes its policy from this same environment, without the
// tokens (no rule reads them, and root never hands them to a filter). Round 2 of review, point 7: the put host
// is in it with or without tokens, so the dry run, the put and root's filter all run with the same variables
// but the three secrets.
export function exporterEnv(tokens?: Tokens, home = UP_HOME): Record<string, string> {
  const env: Record<string, string> = { PATH: "/usr/local/bin:/usr/bin:/bin", HOME: home, TMPDIR: home, LANG: "C.UTF-8", SURFACE_PUT_HOST: PUT_HOST };
  if (tokens) Object.assign(env, { SURFACE_ACCESS_CLIENT_ID: tokens.id, SURFACE_ACCESS_CLIENT_SECRET: tokens.secret, SURFACE_PUBLISHER_TOKEN: tokens.token });
  return env;
}

// One descriptor, no link followed, its type and size checked on that descriptor (and its owner and
// mode when asked: options.json). Returns the bytes, or a reason.
export function readNoFollow(path: string, max: number, want?: { uid: number; mode: number }): Buffer | string {
  let fd: number;
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch { return "missing or a link"; }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return "not a regular file";
    if (want && (st.uid !== want.uid || (st.mode & 0o7777) !== want.mode)) return `not ${want.uid}:${want.mode.toString(8)}`;
    if (st.size > max) return "too large";
    const b = Buffer.alloc(max + 1);
    const n = readSync(fd, b, 0, max + 1, 0);
    return n > max ? "too large" : b.subarray(0, n);
  } finally { closeSync(fd); }
}

// The key id of a PEM private key: the first 16 hex of the SHA-256 of the raw public key.
export function keyIdOf(pem: string): string {
  const raw = createPublicKey(createPrivateKey(pem)).export({ format: "der", type: "spki" }).subarray(-32);
  return createHash("sha256").update(raw).digest("hex").slice(0, 16);
}
// The probe (design, Phase A and B): a well-formed snapshot with no items (snapshot version 4: every
// theme at zero), dated 30 days back, signed by this key. The Worker checks Access, the client, the
// publisher header and the signature before the time, and refuses a time that old before it asks the
// store: nothing is ever stored.
export function probeBody(pem: string, now = Date.now()): string {
  const s: SignedV4 = { version: SNAPSHOT_VERSION_4, app: APP_ID, purpose: PURPOSE_SNAPSHOT, key_id: keyIdOf(pem),
    made_at: new Date(now - PROBE_AGE).toISOString(), revision: null, items: [], themes: THEMES.map((theme) => ({ theme, count: 0, paused: 0 })),
    excluded_rows: 0, skipped_rows: 0, unwritten_rows: 0 };
  return JSON.stringify({ ...s, sig: toBase64(new Uint8Array(sign(null, signedBytes(s), createPrivateKey(pem)))) });
}
export async function probe(pem: string, t: Tokens, f: typeof fetch = fetch): Promise<Answer> {
  try {
    const r = await f(`https://${PUT_HOST}/snapshot`, { method: "PUT", redirect: "manual", body: probeBody(pem), signal: AbortSignal.timeout(30_000),
      headers: { "content-type": "application/json", "cf-access-client-id": t.id, "cf-access-client-secret": t.secret, "x-surface-publisher": t.token } });
    return answerOf(r.status, (await r.text()).slice(0, 4096));
  } catch { return { from: "unknown", status: 0 }; }
}

if (import.meta.main) {
  const cmd = process.argv[2];
  if (cmd === "read") {
    const b = readNoFollow(process.argv[3] ?? "", 64 * 1024);
    if (typeof b === "string") (console.error(b), process.exit(1));
    process.stdout.write(b.toString("base64"));
  } else if (cmd === "export" || cmd === "probe") {
    const i = JSON.parse(await Bun.stdin.text()) as { args?: string[]; tokens?: Tokens };
    if (cmd === "probe") {
      console.log(JSON.stringify(await probe(readFileSync(join(KEY_DIR, "surface.key"), "utf8"), i.tokens!)));
    } else {
      const env = exporterEnv(i.tokens);
      const p = Bun.spawnSync([process.execPath, EXPORTER, ...(i.args ?? [])], { env, stdout: "ignore", stderr: "pipe", timeout: 5 * 60_000 });
      let err = p.stderr.toString();
      for (const v of i.tokens ? Object.values(i.tokens) : []) if (v) err = err.split(v).join("<token>");
      console.log(JSON.stringify({ code: p.exitCode ?? 99, err: err.slice(-8000) }));
    }
  } else (console.error("usage: side.ts export | probe (input on stdin) | read <path>"), process.exit(2));
}
