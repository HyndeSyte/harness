#!/usr/bin/env bun
// bun run surface/export --record <record checkout> --private-terms <file> --out <file> --key <Ed25519 private key PEM>
//   [--config <exporter config JSON>] [--strict]
// bun run surface/export --record <record checkout> --private-terms <file> --dry-run [--config <file>]
// bun run surface/export --record ... --key <private key PEM> --put <url> [--out <file>] [--strict]
//   (the Access and publisher values come from SURFACE_ACCESS_CLIENT_ID, SURFACE_ACCESS_CLIENT_SECRET
//   and SURFACE_PUBLISHER_TOKEN, never from flags or files; the URL's host must be SURFACE_PUT_HOST,
//   the ingest hostname)
// bun run surface/export --record ... --dry-run [--key <private key PEM>] [--report [<file>]]
//   (the private word list goes to <file>, mode 0600, outside any git work tree; with --key it prints
//   the approval digest --put needs)
// bun run surface/export --record ... --key ... --put <url> --approved <signed-bytes file> --approve <digest>
// bun run surface/export --verify <file> --pub <public key: PEM, raw base64, or a key list>
// bun run surface/export --key-match --key <private key PEM> --pub <file or key list>
// bun run surface/export --keygen <dir>   (writes surface.key, surface.pub, surface.pub.b64, surface.pub.entry)

import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { createPublicKey, randomBytes } from "node:crypto";
import { createHash } from "node:crypto";
import { isIsoTime, isRevision, signedBytes } from "../shared/canonical";
import { keyList, verifyVerdict, type KeyEntry } from "../shared/snapshot";
import { DOWNGRADE, REFUSED_409, REFUSED_DOWNGRADE } from "../shared/v5";
import { ROW_OUT } from "../shared/v4";
import {
  buildSnapshot,
  configProblem,
  diskSource,
  fetchUpstream,
  isAncestor,
  treeSource,
  fold,
  gateForSigning,
  heldBack,
  keyId,
  keyIdOfPrivate,
  leftoverPlace,
  makeKeyPair,
  makePolicy,
  NAME_WORDS,
  parseRowSeen,
  parseWaiting,
  type WaitingInput,
  privateKey,
  rawPublicKey,
  recordRevision,
  revisionStill,
  rowSeenText,
  signGated,
  snapshotIdOf,
  strictProblems,
  withKeyId,
  type BuiltV4,
  type ExporterConfig,
  type LeftoverAt,
} from "./lib";

function arg(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

// The private key (PEM), the public key (PEM), the public key as raw base64, and its key-list entry
// (`<key id>:<raw base64>`, what the Worker's and the app's key lists hold).
const KEY_FILES = ["surface.key", "surface.pub", "surface.pub.b64", "surface.pub.entry"];
// The dry run's report file when --report names none: in the home folder (refused, like any path,
// when that is inside a git work tree). surface/.gitignore lists the name and the temporary files.
export const DEFAULT_REPORT = "surface-dry-run.private.txt";

// The upload's three values, each from the environment only.
export const PUT_ENV = ["SURFACE_ACCESS_CLIENT_ID", "SURFACE_ACCESS_CLIENT_SECRET", "SURFACE_PUBLISHER_TOKEN"] as const;
// The one host --put may send to, from the environment: the ingest hostname (surface/README.md, Access),
// never the app's. A setting, not written in the code.
export const PUT_HOST_ENV = "SURFACE_PUT_HOST";
export const REDIRECTED = "Access redirected: the service token or its Service Auth policy is wrong";
// How much of the Worker's message is printed.
export const MESSAGE_MAX = 200;
// The first line of the dry run's private report file, which holds words from the record.
export const PRIVATE_REPORT =
  "PRIVATE, not for posting or relaying: words from the record (path:row: field: word). Read them on this machine; never paste, send or relay them anywhere, and delete this file when done.";
// The most the Worker takes (worker/src/worker.ts MAX_BYTES): a bigger body is refused before sending.
export const PUT_MAX_BYTES = 512 * 1024;
// How many times a lost response is reconciled by sending the same signed bytes again.
export const RECONCILE_TRIES = 3;
// The uploader's exit codes: its own preflight refused (nothing sent), the server refused, or the
// outcome is unknown (the response was lost and reconciling didn't settle it).
export const EXIT_PREFLIGHT = 2;
export const EXIT_REJECTED = 1;
export const EXIT_UNKNOWN = 3;
// Tenth round (follow-up 8): an outcome the read-back settled as not this snapshot: the store answered,
// and what it holds is another snapshot (or none). Distinct from 3, where even the read-back failed.
export const EXIT_UNRESOLVED = 4;
// Cain 0.27.1: the unattended check's own refusal, these bytes can't be uploaded, and only that: rows the policy
// blocks (a row warning, a word --strict refuses) or the gate's refusal (an oversize line among them). The feed waits for
// the record's next change on this code alone. No approval for any other reason (no signing key, no report, no record
// revision, an input that changed while it was read) is exit 1, and a crash (exit 1 from the handler below), a usage,
// config, key or report error (2) or anything else is the machine, not the record: the feed retries those.
export const EXIT_DRY_REFUSED = 5;

const USAGE = `usage:
  bun run surface/export --record <record checkout> --private-terms <file> --out <file> --key <private key PEM>
      [--config <exporter config JSON>] [--strict] [--made-at <time>]
  bun run surface/export --record <record checkout> --private-terms <file> --key <private key PEM> --put <url>
      --approved <signed-bytes file> --approve <digest> [--first-upload [--replaces <digest>]] [--out <file>]
      [--config <exporter config JSON>]
      (--first-upload only when this machine has no surface.last-upload.json beside the key and the store
      holds nothing, or only the one snapshot --replaces names)
      (with SURFACE_PUT_HOST (the ingest hostname), SURFACE_ACCESS_CLIENT_ID, SURFACE_ACCESS_CLIENT_SECRET and
      SURFACE_PUBLISHER_TOKEN set; --put implies --strict; the file and digest are the dry run's,
      the time is the file's own made_at, and an approval is good for 24 hours)
  bun run surface/export --record <record checkout> --private-terms <file> --dry-run [--config <file>] [--strict]
      [--key <private key PEM> --report [<file>]]   (prints the approval --put needs)
      [--report [<file>]]   (the private word list, mode 0600, outside any git work tree; without a
      file, ~/${DEFAULT_REPORT}; without --report, counts only)
  bun run surface/export ... --unattended (with --dry-run --key --report, or --put --approved --approve)
      [--added-terms <file>] [--history-reset]   (Cain's App's feed: rows with a word off the lists left out; README, Unattended)
      [--keep-row-state --made-at <time> [--policy-trees <export tree>,<shared tree>]]   (with --dry-run: the
      feed's shadow run, which reads the row sightings but never writes them (the next ones go beside the
      report), at a time it pins, its policy digest naming the given code trees; README, Unattended)
  bun run surface/export --unattended --send-approved --put <url> --approved <signed-bytes file> --approve <digest>
      --record <dir> --key <file> --private-terms <file> --config <file> [--added-terms <file>]
      (Cain's App's feed, shadow mode: signs and sends exactly the compared bytes, never building them again)
      [--waiting <file>]   (Cain's App's feed: what waits on his tap in Discord; builds version 5; README, Needs you)
  bun run surface/export --verify <file> --pub <public key: PEM, raw base64 or a key list>
  bun run surface/export --key-match --key <private key PEM> --pub <file or key list>
  bun run surface/export --keygen <dir>`;

export interface IO {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  env: Record<string, string | undefined>;
  // Waits between reconciling tries (tests pass one that doesn't wait).
  sleep?: (ms: number) => Promise<void>;
  // The clock an approval's age is read against (tests pass their own).
  now?: () => number;
  // Called once the revision is resolved, before the record's files are read (a test edits the
  // checkout here, to show what is signed is the resolved commit's tree).
  afterRevision?: () => void;
}

// An approval is good for this long after its made_at (the Worker refuses an older made_at anyway).
export const APPROVAL_MAX_AGE_MS = 24 * 60 * 60_000;
// ... and refused when its made_at is this far ahead of the clock.
export const APPROVAL_MAX_AHEAD_MS = 5 * 60_000;
// The trusted machine's record of the last upload stored: beside the private key.
export const LAST_UPLOAD = "surface.last-upload.json";
export const lastUploadFile = (key: string) => join(dirname(resolve(key)), LAST_UPLOAD);

const defaultIO: IO = { fetch: (url, init) => fetch(url, init), env: process.env, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };

// The --put URL's own checks, before any request: https, no credentials in it, its host is
// exactly SURFACE_PUT_HOST, and its path is exactly /snapshot with no query or fragment. Returns a one-line reason, or null.
export function putUrlProblem(raw: string, env: Record<string, string | undefined>): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return "--put: not a URL";
  }
  if (u.username || u.password) return "--put: credentials in the URL are refused";
  if (u.protocol !== "https:") return "--put: the URL must be https";
  // Exactly /snapshot: no other path, no query string, no fragment (an empty "?" or "#" included).
  if (u.pathname !== "/snapshot") return "--put: the URL's path must be exactly /snapshot";
  if (u.search || u.hash || raw.includes("?") || raw.includes("#")) return "--put: a query string or fragment in the URL is refused";
  const want = (env[PUT_HOST_ENV] ?? "").trim().toLowerCase();
  if (!want) return `--put needs ${PUT_HOST_ENV} in the environment`;
  if (u.host.toLowerCase() !== want) return `--put: the URL's host is not ${PUT_HOST_ENV}`;
  return null;
}

// Printable, one line, bounded: nothing from the response but the Worker's own JSON message.
const oneLine = (s: string) => s.replace(/[\p{C}]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, MESSAGE_MAX);

// What came of one upload. preflight: refused here, nothing sent. rejected: the server answered
// and refused it (a 4xx, or a redirect from Access). stored: the server answered 2xx with this
// snapshot's identity. unknown: no answer, a 5xx, an answer that can't be read, or a 2xx naming
// another identity; the snapshot may or may not be stored. unresolved (tenth round): an unknown
// outcome the read-back answered, finding another snapshot (or none) held.
export type UploadOutcome =
  | { kind: "preflight"; reason: string }
  | { kind: "rejected"; status: number; message: string; held?: string }
  | { kind: "stored"; status: number; message: string; id: string }
  | { kind: "unknown"; why: string; status?: number }
  | { kind: "unresolved"; why: string };

// The uploader's own checks on the body, before anything is sent: its size, and that it verifies
// under its own key with its own identity. Returns a reason, or null.
export async function uploadPreflight(body: string, pub: KeyEntry): Promise<string | null> {
  if (new TextEncoder().encode(body).byteLength > PUT_MAX_BYTES) return `the snapshot is over ${PUT_MAX_BYTES} bytes`;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return "the snapshot is not JSON";
  }
  if ((await verifyVerdict(parsed, [pub])) !== "ok") return "the snapshot does not verify under its own key";
  return null;
}

// Sends a signed snapshot once: the Access service token's two headers (checked by Access) and the
// publisher header (checked by the Worker). Never follows a redirect, never prints a header.
async function putOnce(url: string, body: string, id: string, io: IO): Promise<UploadOutcome> {
  let res: Response;
  try {
    res = await io.fetch(url, {
      method: "PUT",
      body,
      redirect: "manual",
      headers: {
        "content-type": "application/json",
        "CF-Access-Client-Id": io.env.SURFACE_ACCESS_CLIENT_ID!,
        "CF-Access-Client-Secret": io.env.SURFACE_ACCESS_CLIENT_SECRET!,
        "x-surface-publisher": io.env.SURFACE_PUBLISHER_TOKEN!,
      },
    });
  } catch (e) {
    return { kind: "unknown", why: `no answer (${oneLine(e instanceof Error ? e.message : String(e))})` };
  }
  if (res.type === "opaqueredirect" || res.redirected || res.status === 0 || (res.status >= 300 && res.status < 400))
    return { kind: "rejected", status: res.status, message: REDIRECTED };
  let text: string;
  try {
    text = await res.text();
  } catch {
    return { kind: "unknown", why: `${res.status}, and the answer was cut off`, status: res.status };
  }
  let message = "";
  let gotId: string | undefined;
  try {
    const j = JSON.parse(text);
    if (j && typeof j === "object") {
      message = typeof j.error === "string" ? j.error : typeof j.stored === "string" ? `stored ${j.stored}` : "";
      if (typeof j.id === "string") gotId = j.id;
    }
  } catch {}
  message = oneLine(message);
  if (res.status >= 500) return { kind: "unknown", why: `${res.status}${message ? " " + message : ""}`, status: res.status };
  if (res.status >= 200 && res.status < 300) {
    if (gotId === id) return { kind: "stored", status: res.status, message, id };
    return { kind: "unknown", why: `${res.status}, but the answer names another snapshot` };
  }
  return { kind: "rejected", status: res.status, message, ...(gotId ? { held: gotId } : {}) };
}

// The digest route beside the upload URL: its path with /digest after it (/snapshot/digest).
export function digestUrl(url: string): string {
  const u = new URL(url);
  u.pathname = u.pathname.replace(/\/+$/, "") + "/digest";
  return u.toString();
}

// The digest route's answer, parsed against its exact schema (tenth round, follow-up 8): exactly the
// keys digest, seq, commit and key_id; digest 64 lower-case hex digits; seq and commit both null, or a
// whole number from 1 and a full commit hash; key_id 16 hex digits; at most DIGEST_BODY_MAX bytes.
// Anything else is null (the read failed).
export const DIGEST_KEYS = ["commit", "digest", "key_id", "seq"] as const;
export const DIGEST_BODY_MAX = 512;
export interface HeldDigest {
  digest: string;
  seq: number | null;
  commit: string | null;
  key_id: string;
}
export function parseDigest(text: string): HeldDigest | null {
  if (new TextEncoder().encode(text).byteLength > DIGEST_BODY_MAX) return null;
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  if (!v || typeof v !== "object" || Array.isArray(v) || Object.getPrototypeOf(v) !== Object.prototype) return null;
  const keys = Object.keys(v).sort();
  if (keys.length !== DIGEST_KEYS.length || keys.some((k, i) => k !== DIGEST_KEYS[i])) return null;
  const d = v as Record<string, unknown>;
  if (typeof d.digest !== "string" || !/^[0-9a-f]{64}$/.test(d.digest)) return null;
  if (typeof d.key_id !== "string" || !/^[0-9a-f]{16}$/.test(d.key_id)) return null;
  const bothNull = d.seq === null && d.commit === null;
  const bothSet =
    typeof d.seq === "number" && Number.isSafeInteger(d.seq) && d.seq >= 1 &&
    typeof d.commit === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(d.commit);
  if (!bothNull && !bothSet) return null;
  return { digest: d.digest, seq: d.seq as number | null, commit: d.commit as string | null, key_id: d.key_id };
}

// What the store holds, read through the Worker's digest route (GET /snapshot/digest, with the same
// Access service token and publisher header a PUT sends; the full body stays the owner's): nothing
// (404), a digest (200 with the exact schema), or failed (anything else: no answer, a redirect, another
// status, an answer outside the schema).
export type Held = { kind: "empty" } | { kind: "held"; held: HeldDigest } | { kind: "failed"; why: string };
export async function readHeld(url: string, io: IO): Promise<Held> {
  let res: Response;
  try {
    res = await io.fetch(digestUrl(url), {
      method: "GET",
      redirect: "manual",
      headers: {
        "CF-Access-Client-Id": io.env.SURFACE_ACCESS_CLIENT_ID!,
        "CF-Access-Client-Secret": io.env.SURFACE_ACCESS_CLIENT_SECRET!,
        "x-surface-publisher": io.env.SURFACE_PUBLISHER_TOKEN!,
      },
    });
  } catch {
    return { kind: "failed", why: "no answer" };
  }
  if (res.redirected || res.type === "opaqueredirect" || (res.status >= 300 && res.status < 400)) return { kind: "failed", why: "Access redirected" };
  if (res.status === 404) return { kind: "empty" };
  if (res.status !== 200) return { kind: "failed", why: `status ${res.status}` };
  let text: string;
  try {
    text = await res.text();
  } catch {
    return { kind: "failed", why: "the answer was cut off" };
  }
  const held = parseDigest(text);
  return held ? { kind: "held", held } : { kind: "failed", why: "an answer outside the digest route's schema" };
}

// Ninth round, review round 1: the stored snapshot's digest read back, compared with this snapshot's.
// True when it is this snapshot, false when it is another (or none is held), null when the read fails
// or its answer is outside the schema.
export async function readBack(url: string, id: string, io: IO): Promise<boolean | null> {
  const h = await readHeld(url, io);
  if (h.kind === "empty") return false;
  if (h.kind === "failed") return null;
  return h.held.digest === id;
}

// Uploads, and on an unknown outcome (a lost response) reconciles by the signed identity: the same
// body, byte for byte, is sent again, and the Worker answers with the identity it holds (the same
// snapshot already stored is a 200 naming it). A refusal after an earlier try ended unknown doesn't
// settle that earlier try (it may have been stored, then replaced): the outcome stays unknown, unless
// the refusal is a 409 naming this snapshot's own identity as held, which is stored. Ninth round: an
// outcome left unresolved (a refusal after an unknown try, or every try unknown) is settled by reading
// the stored snapshot's digest back (readBack, the digest route): equal to this one is "already stored", exit 0; only
// another digest, or a read that fails, leaves it unresolved. Prints one line per try and a last line
// naming the outcome.
export async function upload(url: string, body: string, id: string, io: IO, failures: PushFailures = memoryFailures()): Promise<UploadOutcome> {
  const u = new URL(url);
  const where = `PUT ${u.origin}${u.pathname}`;
  const sleep = io.sleep ?? defaultIO.sleep!;
  let out: UploadOutcome = { kind: "unknown", why: "not sent" };
  let unresolved = false;
  let alerted = false;
  // Round 2 of pull request 109, item 4: every push that isn't a 2xx is logged with its status, and the
  // count of failed pushes in a row (kept beside the key, across runs) gives one clear line at 3.
  const failed = (o: UploadOutcome) => {
    const status = o.kind === "rejected" ? o.status : o.kind === "unknown" ? o.status : undefined;
    console.error(`${where}: push failed: ${status === undefined ? "no answer" : `status ${status}`}`);
    const n = failures.add();
    if (n >= PUSH_FAILURES_ALERT && !alerted) {
      alerted = true;
      console.error(
        `upload: ${n} pushes in a row have failed (the last: ${status === undefined ? "no answer" : `status ${status}`}): nothing is reaching the surface. Check the ingest hostname (SURFACE_PUT_HOST), the service token and the publisher secret, and the Worker's settings with the live check (surface/README.md, After a deploy).`,
      );
    }
  };
  for (let i = 0; i < RECONCILE_TRIES; i++) {
    if (i > 0) {
      console.error(`${where}: the outcome is unknown; reconciling by sending the same signed snapshot again (${i + 1} of ${RECONCILE_TRIES})`);
      await sleep(1000 * 2 ** (i - 1));
    }
    out = await putOnce(url, body, id, io);
    if (out.kind === "rejected" && out.status === 409 && out.held === id) {
      failures.reset();
      console.log(`${where}: 409, naming this snapshot as the one held (snapshot ${id})`);
      return { kind: "stored", status: 409, message: out.message, id };
    }
    if (out.kind === "stored") {
      failures.reset();
      console.log(`${where}: ${out.status}${out.message ? " " + out.message : ""} (snapshot ${id})`);
      return out;
    }
    // A 2xx naming another snapshot is not a failed push (it answered); anything else is.
    if (!(out.kind === "unknown" && out.status !== undefined && out.status >= 200 && out.status < 300)) failed(out);
    if (out.kind === "rejected") {
      console.error(`${where}: ${out.status}${out.message ? " " + out.message : ""}`);
      // Round 2 of review: a 409 in a fixed form the Cain App's feed reads (shared/v5.ts): the Worker's
      // DOWNGRADE by name, any other with the Worker's own words (one line, cut at MESSAGE_MAX).
      if (out.status === 409) console.error(out.message === oneLine(DOWNGRADE) ? REFUSED_DOWNGRADE : `${REFUSED_409}${out.message || "(no reason given)"}`);
      if (unresolved) return settle(url, id, io, `the first attempt's outcome is unresolved, a later try was refused (${out.status})`);
      console.error(`upload: server rejection; nothing stored.`);
      return out;
    }
    unresolved = true;
    console.error(`${where}: ${out.kind === "unknown" ? out.why : "no outcome"}`);
  }
  return settle(url, id, io, "every try's outcome was unknown");
}

// The count of failed pushes in a row (round 2 of pull request 109, item 4). On the exporter's machine it
// is kept in a file beside the key (surface.push-failures.json, mode 0600), so it carries across runs; a
// stored push sets it back to 0. A file that can't be read counts from 0; one that can't be written
// leaves this run's count in memory.
export const PUSH_FAILURES = "surface.push-failures.json";
export const PUSH_FAILURES_ALERT = 3;
// The open rows' Who and Waits for as last seen (lib.ts seeRow; Dec 4, round 2): the exporter's own
// state, beside the key with the two files above (mode 0600), read and rewritten by every run with
// --key. Digests and times only, never a cell's text. A file that can't be read is lost state: every
// row is a first sighting, which makes nothing stale; one that can't be written is noted, nothing more.
export const ROW_SEEN = "surface.row-seen.json";
export const rowSeenFile = (key: string) => join(dirname(resolve(key)), ROW_SEEN);
export interface PushFailures {
  add(): number;
  reset(): void;
}
export function memoryFailures(start = 0): PushFailures {
  let n = start;
  return { add: () => ++n, reset: () => void (n = 0) };
}
export function fileFailures(file: string): PushFailures {
  let n = 0;
  try {
    const v = JSON.parse(readFileSync(file, "utf8")).count;
    if (Number.isSafeInteger(v) && v > 0) n = v;
  } catch {}
  const save = () => {
    try {
      renameOver(writeTemp(file, JSON.stringify({ count: n, at: new Date().toISOString() }) + "\n", 0o600), file);
    } catch {}
  };
  return {
    add: () => (n++, save(), n),
    reset: () => {
      if (n === 0 && !existsSync(file)) return;
      n = 0;
      save();
    },
  };
}

// The read-back after an unresolved outcome (tenth round, follow-up 8: three distinct ends, each
// logged): "already stored" (exit 0) when the held snapshot is this one; unresolved (exit 4) when the
// store answered with another snapshot, or none; unknown (exit 3) when the read-back failed too.
async function settle(url: string, id: string, io: IO, why: string): Promise<UploadOutcome> {
  const u = new URL(digestUrl(url));
  const h = await readHeld(url, io);
  if (h.kind === "held" && h.held.digest === id) {
    console.log(`GET ${u.origin}${u.pathname}: the stored snapshot read back is this one: already stored (snapshot ${id})`);
    return { kind: "stored", status: 200, message: "already stored", id };
  }
  if (h.kind === "failed") {
    console.error(`GET ${u.origin}${u.pathname}: the read-back failed (${h.why})`);
    console.error(
      `upload: unknown remote outcome (exit ${EXIT_UNKNOWN}): ${why}, and the read-back failed; snapshot ${id} may or may not be stored. Run the same export again later; it reconciles by this identity.`,
    );
    return { kind: "unknown", why: `${why}; the read-back failed` };
  }
  const found = h.kind === "empty" ? "nothing is stored" : "the stored snapshot read back is another one";
  console.error(`GET ${u.origin}${u.pathname}: ${found}`);
  console.error(
    `upload: unresolved after the read-back (exit ${EXIT_UNRESOLVED}): ${why}, and ${found}; snapshot ${id} is not the one held. Run the dry run again and read it before another upload.`,
  );
  return { kind: "unresolved", why: `${why}; ${found}` };
}

// A flag's value, or undefined when the flag is missing; "" when it is there with no value.
function flagValue(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const v = args[i + 1];
  return v === undefined || v.startsWith("--") ? "" : v;
}

export async function main(args: string[], io: IO = defaultIO): Promise<number> {
  const keygen = arg(args, "--keygen");
  if (keygen) {
    const k = makeKeyPair();
    mkdirSync(keygen, { recursive: true });
    const [privFile, pemFile, rawFile, entryFile] = KEY_FILES.map((f) => join(keygen, f));
    writeFileSync(privFile, k.privatePem, { mode: 0o600 });
    chmodSync(privFile, 0o600);
    writeFileSync(pemFile, k.publicPem);
    writeFileSync(rawFile, k.publicRaw + "\n");
    writeFileSync(entryFile, k.publicEntry + "\n");
    console.log(`Wrote a key pair in ${keygen}. Its key-list entry (key id and raw public key), for the app and the Worker:`);
    console.log(k.publicEntry);
    return 0;
  }
  const verify = arg(args, "--verify");
  if (verify) {
    const pub = arg(args, "--pub");
    if (!pub) return (console.error(USAGE), 2);
    const keys = await keysFrom(existsSync(pub) ? readFileSync(pub, "utf8") : pub);
    if (!keys) return (console.error(`${pub}: not a public key or a key list`), 2);
    const verdict = await verifyVerdict(JSON.parse(readFileSync(verify, "utf8")), keys);
    console.log(verdict === "ok" ? "verified" : verdict === "retired" ? "NOT verified: signed by a retired key" : "NOT verified");
    return verdict === "ok" ? 0 : 1;
  }
  if (args.includes("--key-match")) return keyMatch(args);
  if (args.includes("--send-approved")) return sendApproved(args, io);
  const record = arg(args, "--record");
  const out = arg(args, "--out");
  const key = arg(args, "--key");
  const termsFile = arg(args, "--private-terms");
  // The assistant's added terms (Cain 0.21.0): their own file, plain terms only (lib.ts parseAddedTerms).
  const addedFile = flagValue(args, "--added-terms");
  const configFile = arg(args, "--config");
  // Cain 0.27.0: the link's open asks and cards, as the feed hands them in (lib.ts parseWaiting): read once,
  // refused whole when malformed; with it the snapshot is version 5.
  const waitingFile = flagValue(args, "--waiting");
  const putUrl = arg(args, "--put");
  const dryRun = args.includes("--dry-run");
  const reportFlag = flagValue(args, "--report");
  const madeAtFlag = flagValue(args, "--made-at");
  const approve = flagValue(args, "--approve");
  const approvedFile = flagValue(args, "--approved");
  const firstUpload = args.includes("--first-upload");
  // Unattended (Cain 0.21.0, the owner's decision of Dec 1: no approval per upload): his App's feed. With
  // --dry-run it is the check: a row holding a word off the lists is left out instead of the snapshot
  // refused, one counts line goes to stderr, the report holds only the left-out rows' words, and it fails
  // unless the bytes can be uploaded. With --put it signs and sends exactly the bytes a check approved
  // (--approved and --approve, as attended); with no last upload recorded here only into an empty store,
  // and --history-reset (the feed saw the last uploaded commit gone) skips the ancestry check once.
  const unattended = args.includes("--unattended");
  // --keep-row-state (Cain 0.27.4): the feed's replay, an unattended dry run that reads the row sightings beside
  // the key but never writes them; only it takes --made-at unattended, so the two exporters the feed compares run
  // at one time.
  const keepRowState = args.includes("--keep-row-state");
  if (keepRowState && !(unattended && dryRun))
    return (console.error("--keep-row-state goes only with --unattended --dry-run; nothing written."), 2);
  // --policy-trees (Cain 0.27.4, shadow mode): the tree ids of the code the revision's policy digest names, for the
  // export and shared folders in that order (lib.ts policyDigest), only with --keep-row-state.
  const treesFlag = flagValue(args, "--policy-trees");
  const codeTrees = treesFlag === undefined ? undefined : treesFlag.split(",");
  if (codeTrees && (!keepRowState || codeTrees.length !== 2 || !codeTrees.every((t) => /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(t))))
    return (console.error("--policy-trees <export tree>,<shared tree> goes only with --keep-row-state; nothing written."), 2);
  if (unattended && (!configFile || !termsFile || firstUpload || (args.includes("--made-at") && !keepRowState) || (!dryRun && !args.includes("--put"))))
    return (console.error("--unattended goes with --dry-run or --put, needs --config and --private-terms, and takes no --first-upload, nor --made-at but with --keep-row-state; nothing sent."), 2);
  const fresh = firstUpload || (unattended && !!key && !existsSync(lastUploadFile(key)));
  if (firstUpload && !args.includes("--put")) return (console.error("--first-upload goes only with --put; nothing written.\n" + USAGE), 2);
  // With --first-upload, the one snapshot the store may hold instead of nothing, named by its identity
  // (the synthetic snapshot the setup uploaded; surface/README.md, Deploy).
  const replaces = flagValue(args, "--replaces");
  if (replaces !== undefined && (!firstUpload || !/^[0-9a-f]{64}$/.test(replaces)))
    return (console.error("--replaces <digest> goes only with --first-upload, and names one snapshot's identity; nothing written.\n" + USAGE), 2);
  if (reportFlag !== undefined && !dryRun) return (console.error("--report goes only with --dry-run; nothing written.\n" + USAGE), 2);
  // --put implies --strict: nothing leaves with a malformed row, a capitalised word or an unknown word left.
  const strict = args.includes("--strict") || args.includes("--put");
  // A dry run writes and sends nothing, so --put and --out don't go with it.
  if (dryRun && args.includes("--put")) return (console.error("--put and --dry-run don't go together; nothing sent.\n" + USAGE), 2);
  if (dryRun && args.includes("--out")) return (console.error("--out and --dry-run don't go together; nothing written.\n" + USAGE), 2);
  if (dryRun && (approve !== undefined || approvedFile !== undefined))
    return (console.error("--approve and --approved go only with --put; nothing written.\n" + USAGE), 2);
  if (args.includes("--put") && (!putUrl || putUrl.startsWith("--"))) return (console.error(USAGE), 2);
  if (!record || (!dryRun && (!key || (!out && !putUrl)))) return (console.error(USAGE), 2);
  if (madeAtFlag !== undefined && !isIsoTime(madeAtFlag))
    return (console.error("--made-at: not a time as the dry run prints it (like 2026-11-19T10:00:00.000Z); nothing written."), 2);
  // With --put, the approved file's exact text and its made_at.
  let approvedText: string | undefined;
  let madeAt: string | undefined = madeAtFlag;
  if (putUrl) {
    // Every value the upload needs is checked before anything is read or sent.
    const bad = putUrlProblem(putUrl, io.env);
    if (bad) return (console.error(`${bad}; upload: preflight rejection, nothing sent.`), EXIT_PREFLIGHT);
    const missing = PUT_ENV.filter((k) => !(io.env[k] ?? "").trim());
    if (missing.length) {
      console.error(`--put needs ${missing.join(", ")} in the environment; upload: preflight rejection, nothing sent.`);
      return EXIT_PREFLIGHT;
    }
    // The owner approves the exact bytes the dry run showed him: the signed-bytes file it wrote and
    // that file's digest. The time is the file's own made_at, never the clock's or a flag's.
    if (!approve || !/^[0-9a-f]{64}$/.test(approve) || !approvedFile) {
      console.error(
        "--put needs --approved <signed-bytes file> and --approve <digest>, both printed by a dry run with --key and --report (the digest is the SHA-256 of that file, the exact signed bytes); upload: preflight rejection, nothing sent.",
      );
      return EXIT_PREFLIGHT;
    }
    if (madeAtFlag !== undefined) {
      console.error("--put takes made_at from the approved file, not --made-at; upload: preflight rejection, nothing sent.");
      return EXIT_PREFLIGHT;
    }
    const a = approvedBytes(approvedFile, approve, (io.now ?? Date.now)());
    if (typeof a === "string") return (console.error(`--put: ${a}; upload: preflight rejection, nothing sent.`), EXIT_PREFLIGHT);
    approvedText = a.text;
    madeAt = a.madeAt;
  }
  // The dry run's report path, checked before anything is read: never inside a git work tree.
  let report: string | undefined;
  if (reportFlag !== undefined) {
    report = resolve(reportFlag || join(process.env.HOME || homedir(), DEFAULT_REPORT));
    if (insideGitWorkTree(report)) {
      console.error(`${report}: inside a git work tree; the private report goes outside any repository. Nothing written.`);
      return 2;
    }
  }
  // Every check below runs the same in a dry run. Fail closed: no private terms file, or one with
  // no terms, and nothing is written or printed.
  if (!termsFile) return (console.error("--private-terms <file> is required; nothing written.\n" + USAGE), 2);
  if (!existsSync(termsFile)) return (console.error(`${termsFile}: no such private terms file; nothing written.`), 2);
  if (addedFile !== undefined && (!addedFile || !existsSync(addedFile)))
    return (console.error(`${addedFile || "--added-terms"}: no such added terms file; nothing written.`), 2);
  // The config fails closed too: it must parse, name the owner and carry `names`.
  let config: unknown = {};
  let configText: string | undefined;
  if (configFile) {
    if (!existsSync(configFile)) return (console.error(`${configFile}: no such config file; nothing written.`), 2);
    try {
      configText = readFileSync(configFile, "utf8");
      config = JSON.parse(configText);
    } catch {
      return (console.error(`${configFile}: not valid JSON; nothing written.`), 2);
    }
  }
  const problem = configProblem(config, io.env);
  if (problem) return (console.error(`${problem}; nothing written.`), 2);
  let policy;
  // Each input is read once: the policy is made from these texts, and the revision's policy digest is
  // of these same bytes (follow-up 6).
  const termsText = readFileSync(termsFile, "utf8");
  let addedText: string | undefined;
  try {
    addedText = addedFile ? readFileSync(addedFile, "utf8") : undefined;
    policy = makePolicy(termsText, config as ExporterConfig, io.env, addedText);
  } catch (e) {
    console.error(`${e instanceof Error ? e.message : String(e)}; nothing written.`);
    return 2;
  }
  let waiting: WaitingInput | null = null;
  if (waitingFile !== undefined) {
    try {
      if (!waitingFile) throw new Error("--waiting needs a file");
      waiting = parseWaiting(readFileSync(waitingFile, "utf8"));
    } catch (e) {
      return (console.error(`${e instanceof Error && /waiting/.test(e.message) ? e.message : "the waiting file could not be read"}; nothing written.`), 2);
    }
  }
  let signingKey;
  if (key) {
    try {
      signingKey = privateKey(readFileSync(key, "utf8"));
    } catch {
      return (console.error(`${key}: not a readable Ed25519 private key; nothing written.`), 2);
    }
  }
  // Ninth round: the record's upstream is fetched first (a failed fetch fails --put closed), so a
  // checkout behind it is not at its tip; then the revision, when git can say it for certain that every
  // input is committed (it then orders uploads in the Worker).
  let fetched: string | null = null;
  if (putUrl || dryRun) fetched = fetchUpstream(record);
  if (fetched && putUrl) return (console.error(`--put: ${fetched}; upload: preflight rejection, nothing sent.`), EXIT_PREFLIGHT);
  const inputs = { config: configFile, terms: termsFile, configText, termsText, added: addedFile, addedText, env: io.env, codeTrees };
  const rev = fetched ? { revision: null, why: fetched } : recordRevision(record, inputs);
  io.afterRevision?.();
  if (!rev.revision && putUrl) {
    // The Worker refuses a snapshot without a revision once it holds one, and orders by revision: an
    // upload goes only with one.
    console.error(`--put: no record revision can be signed (${rev.why}); upload: preflight rejection, nothing sent.`);
    return EXIT_PREFLIGHT;
  }
  if (!rev.revision) console.error(`note: no record revision in the snapshot (${rev.why}); --put would refuse it.`);
  // Ninth round: the trusted machine keeps the last stored upload's commit; this one must descend
  // from it (a rewritten history, or a checkout on another line, is refused before anything is sent).
  if (putUrl && rev.revision) {
    const last = unattended && args.includes("--history-reset") ? null : lastUploadProblem(lastUploadFile(key!), record, rev.revision.commit, fresh);
    if (last) return (console.error(`--put: ${last}; upload: preflight rejection, nothing sent.`), EXIT_PREFLIGHT);
  }
  // The whole pipeline runs before anything is printed, written or sent. A signed revision's files
  // are read from that commit's tree, never the checkout.
  let built;
  try {
    const source = rev.revision ? treeSource(record, rev.revision.commit) : diskSource(record);
    // Version 4: the plain lines (state/surface.md). Unattended changes nothing here any more: the plain
    // lines skip the word lists, so no row is left out for a word.
    let seenText: string | undefined;
    try {
      seenText = key ? readFileSync(rowSeenFile(key), "utf8") : undefined;
    } catch {}
    built = buildSnapshot(record, policy, madeAt ? new Date(madeAt) : new Date(), rev.revision, source, key ? parseRowSeen(seenText) : null, waiting);
  } catch (e) {
    // Never the record's text: only our own message about its shape, or that it couldn't be read.
    const msg = e instanceof Error ? e.message : String(e);
    const own = /^(?:PENDING\.md has no open table|state\/surface\.md has no table)/.test(msg)
      ? msg
      : "the record could not be read (state/PENDING.md, state/surface.md, state/holds.json or a note)";
    console.error(`${own}; nothing written.`);
    return 1;
  }
  // --keep-row-state (Cain 0.27.4): the feed's replay reads the sightings but never writes them, so the next
  // run sees each row's Who and Waits for as before.
  if (key && built.seen && !keepRowState) {
    try {
      renameOver(writeTemp(rowSeenFile(key), rowSeenText(built.seen), 0o600), rowSeenFile(key));
    } catch {
      console.error(`note: ${rowSeenFile(key)} could not be written; a later edit to a row's Who or Waits for may not make its line stale.`);
    }
  }
  // Follow-up 6: everything is read; the revision is checked again (the same commit, sequence and policy
  // digest), so an input that changed while it was read means no upload and no approval.
  const still = rev.revision ? revisionStill(record, rev.revision, inputs) : null;
  if (still && putUrl) return (console.error(`--put: ${still}; upload: preflight rejection, nothing sent.`), EXIT_PREFLIGHT);
  if (still) console.error(`note: ${still}; there is no approval for these bytes.`);
  const s = built.snapshot;
  const problems = strictProblems(built);
  if (strict && (problems.warnings.length || problems.leftovers.length || problems.unknown.length)) {
    for (const w of problems.warnings) console.error("warning: " + w);
    // The field and the row number only, never the word.
    for (const l of problems.leftovers) console.error("capitalised word not on the allow list: " + leftoverPlace(l));
    for (const l of problems.unknown) console.error("unknown word: " + leftoverPlace(l));
    console.error(
      `--strict: ${problems.warnings.length} row warning(s), ${problems.leftovers.length} capitalised word(s) not on the allow list, ` +
        `${problems.unknown.length} unknown word(s); nothing written.` +
        (problems.leftovers.length || problems.unknown.length ? " A dry run with --report lists the words privately." : ""),
    );
    return 1;
  }
  for (const w of built.warnings) console.error("warning: " + w);
  // The run-time gate, without signing: the plain copy with the key id (a placeholder without --key),
  // checked as signing checks it. Its refusal names the path only.
  const kid = signingKey ? keyIdOfPrivate(signingKey) : "0".repeat(16);
  let gated: ReturnType<typeof gateForSigning> | null = null;
  let gateRefusal: string | null = null;
  try {
    gated = gateForSigning(s, kid, policy);
  } catch (e) {
    gateRefusal = e instanceof Error ? e.message : String(e);
  }
  if (dryRun) {
    // For the owner to read before the first upload: exactly what would be signed.
    console.log(JSON.stringify(signingKey ? withKeyId(s, kid) : s, null, 2));
    console.error(
      `Dry run: ${s.items.length} items (${built.stale} stale), ${built.themed} counted by theme, ${s.excluded_rows} rows left out, ${s.skipped_rows} skipped, ${s.unwritten_rows} with no line in state/surface.md yet. Nothing written.`,
    );
    console.error(`Dry run, items per area: ${areaLine(built)}.`);
    if (s.version === 5) console.error(`Dry run: ${s.waiting.length} waiting on his tap in Discord, ${built.waitingHeld ?? 0} shown only as "a question waits", ${s.waiting_more} more counted only.`);
    if (gateRefusal) console.error(`Dry run: the gate would refuse to sign: ${gateRefusal}.`);
    // The approval: the signed-bytes file and the SHA-256 of exactly those canonical signed bytes, only
    // when they can be uploaded (a key, a record revision, the gate passes, nothing fails --strict,
    // which --put implies) and there is a report to write the file beside.
    const uploadable =
      !!signingKey && !!gated && !!rev.revision && !still && !problems.warnings.length && !problems.leftovers.length && !problems.unknown.length;
    const signedText = uploadable && gated && report ? new TextDecoder().decode(signedBytes(gated)) : null;
    const approval = signedText && gated && report ? approvalLine(signedBytesFile(resolvedTarget(report)), snapshotIdOf(gated)) : null;
    // The words themselves never go to stderr or stdout: only to a private file, on request; beside
    // it, the exact signed bytes the approval digest is of.
    if (report) {
      const bytesFile = signedBytesFile(report);
      try {
        const words = unattended ? { ...built, leftovers: built.dropped.leftovers, unknowns: built.dropped.unknowns, nameLike: built.dropped.nameLike } : built;
        writePrivate(report, reportText(words, approval, signedText ? bytesFile : null, unattended ? built.prints : null, unattended ? heldBack(built, gated && "items" in gated ? gated : s) : null));
        if (signedText) writePrivate(bytesFile, signedText);
        // Shadow mode (Cain 0.27.4): the row sightings this run would leave, beside the report, never over the
        // live ones; Cain's feed writes them to the live key folder itself, only after the compared bytes went up.
        if (keepRowState && key && built.seen) writePrivate(rowSeenNextFile(report), rowSeenText(built.seen));
      } catch {
        console.error(`${report}: the private report could not be written; nothing written.`);
        return 2;
      }
      console.error(`Dry run: the private word list is in ${report} (mode 0600). Never relay it; delete it when done.`);
      if (signedText)
        console.error(`Dry run: the exact signed bytes the approval digest is the SHA-256 of are in ${bytesFile} (mode 0600).`);
    } else if (built.leftovers.length || built.unknowns.length) {
      console.error("Dry run: pass --report [<file>] to write the words to a private file (mode 0600).");
    }
    if (approval) console.error(`Dry run: to upload exactly these bytes once you have read them (within 24 hours), add: ${approval}`);
    else if (!signingKey) console.error("Dry run: no approval digest without --key (the signed bytes hold the key id).");
    else if (!rev.revision || still) console.error("Dry run: no approval digest: there is no record revision, so --put would refuse these bytes.");
    else if (!uploadable) console.error("Dry run: no approval digest: these bytes can't be uploaded (the gate or --strict refuses them).");
    else console.error("Dry run: no approval digest without --report: the approval is of the signed-bytes file written beside the report.");
    if (unattended) {
      const { term, word } = built.leftOut;
      // Version 4: up is every row on the surface, an item or a theme count; other is the rest left out
      // (the private marker, a skipped row, a row with no line yet). No row is left out for a word, and
      // none passes by the vocabulary or the allow list: those counts are 0.
      const up = s.items.length + built.themed;
      const left = s.excluded_rows + s.skipped_rows + s.unwritten_rows;
      console.error(`unattended: ${up + left} in, ${term} term, ${word} word, ${left - term - word} other, ${up} up, ${built.vocabOnly} by the vocabulary, ${built.allowSaved} by the allow list.`);
      // Review round 1 of 0.27.1: 5 only when these bytes themselves are refused and nothing of the machine stands in
      // the way of an approval; with a key, a report and a revision missing, fixing them is what lets it through.
      const bytesRefused = !gated || !!problems.warnings.length || !!problems.leftovers.length || !!problems.unknown.length;
      const machineOk = !!signingKey && !!report && !!rev.revision && !still;
      return approval ? 0 : bytesRefused && machineOk ? EXIT_DRY_REFUSED : 1;
    }
    return 0;
  }
  if (built.leftovers.length)
    console.error(`${built.leftovers.length} capitalised word(s) replaced by "someone"; a dry run with --report lists them privately.`);
  if (!gated) {
    // The run-time gate names the path only.
    console.error(`the gate refused to sign: ${gateRefusal}; nothing written.`);
    return 1;
  }
  // Built once: the identity of exactly this object is compared with the approval, and this same
  // object is signed and uploaded as one serialization, sent byte for byte on every try.
  const identity = snapshotIdOf(gated);
  // The approved file's bytes and these signed bytes, compared byte for byte (and so their digests).
  const same =
    approvedText !== undefined && Buffer.from(approvedText, "utf8").equals(Buffer.from(signedBytes(gated)));
  if (putUrl && (identity !== approve || !same)) {
    console.error(
      "--put: these signed bytes are not the ones approved (the record, the config, the key or the time changed since the dry run); run the dry run again and read it. Upload: preflight rejection, nothing sent.",
    );
    return EXIT_PREFLIGHT;
  }
  let snapshot;
  try {
    snapshot = signGated(gated, signingKey!, policy);
  } catch (e) {
    console.error(`the gate refused to sign: ${e instanceof Error ? e.message : String(e)}; nothing written.`);
    return 1;
  }
  const body = JSON.stringify(snapshot, null, 2) + "\n";
  // With --put the file is written only once the upload is stored, so a failed run leaves it as it was.
  if (putUrl) {
    const own: KeyEntry = { id: keyIdOfPrivate(signingKey!), raw: rawPublicKey(publicPem(signingKey!)), retired: false };
    const pre = await uploadPreflight(body, own);
    if (pre) {
      console.error(`--put: ${pre}; upload: preflight rejection, nothing sent.`);
      return EXIT_PREFLIGHT;
    }
    // Follow-up 4: a first upload from this machine goes only into an empty store, read first through
    // the digest route; anything held, or a read that fails, stops it with nothing sent.
    if (fresh) {
      const h = await readHeld(putUrl, io);
      if (h.kind !== "empty" && !(h.kind === "held" && replaces && h.held.digest === replaces)) {
        console.error(
          `--put --first-upload: ${h.kind === "held" ? `the store already holds a snapshot${replaces ? " other than the one --replaces names" : ""}` : `the store could not be read (${h.why})`}; a first upload goes only into an empty store, or over the one snapshot --replaces names (surface/README.md, the publish runbook). Upload: preflight rejection, nothing sent.`,
        );
        return EXIT_PREFLIGHT;
      }
    }
    const result = await upload(putUrl, body, identity, io, fileFailures(join(dirname(resolve(key!)), PUSH_FAILURES)));
    if (result.kind === "rejected") return EXIT_REJECTED;
    if (result.kind === "unresolved") return EXIT_UNRESOLVED;
    if (result.kind !== "stored") return EXIT_UNKNOWN;
    // Kept on this (the trusted) machine: the next upload must descend from this commit.
    if (rev.revision) {
      try {
        // Written on every stored outcome, the read-back's "already stored" included.
        writeLastUpload(lastUploadFile(key!), { commit: rev.revision.commit, seq: rev.revision.seq, id: identity });
      } catch {
        console.error(`note: ${lastUploadFile(key!)} could not be written; the next --put will refuse until it can be.`);
      }
    }
  }
  if (out) {
    writeWhole(out, body);
    console.log(`Wrote ${s.items.length} items to ${out} (${s.excluded_rows} left out, ${s.skipped_rows} skipped, ${s.unwritten_rows} with no line yet).`);
  }
  return 0;
}

// Shadow mode (Cain 0.27.4; README, Unattended): Cain's feed compared the payload the approved exporter and this
// one built on the same pinned inputs, byte for byte, and sends exactly that payload. Nothing is built again:
// the approved file is checked (its digest, its age), passed through the run-time gate on the pinned policy, which
// must give back exactly its bytes, and only then signed and sent, with the same preflight, ancestry check and
// read-back as --put. Never a first upload from this machine. The row sightings are the feed's to write.
async function sendApproved(args: string[], io: IO): Promise<number> {
  const putUrl = arg(args, "--put"), key = arg(args, "--key"), record = arg(args, "--record");
  const approve = flagValue(args, "--approve"), approvedFile = flagValue(args, "--approved");
  const termsFile = arg(args, "--private-terms"), configFile = arg(args, "--config"), addedFile = flagValue(args, "--added-terms");
  const allowed = new Set(["--send-approved", "--unattended", "--put", "--key", "--record", "--approve", "--approved", "--private-terms", "--config", "--added-terms"]);
  const stray = args.filter((a) => a.startsWith("--") && !allowed.has(a));
  if (!args.includes("--unattended") || !putUrl || putUrl.startsWith("--") || !key || !record || !termsFile || !configFile || stray.length)
    return (console.error(`--send-approved goes with --unattended --put --approved --approve --record --key --private-terms --config [--added-terms] and nothing else${stray.length ? ` (not ${stray.join(" ")})` : ""}; upload: preflight rejection, nothing sent.`), EXIT_PREFLIGHT);
  const bad = putUrlProblem(putUrl, io.env);
  if (bad) return (console.error(`${bad}; upload: preflight rejection, nothing sent.`), EXIT_PREFLIGHT);
  const missing = PUT_ENV.filter((k) => !(io.env[k] ?? "").trim());
  if (missing.length) return (console.error(`--put needs ${missing.join(", ")} in the environment; upload: preflight rejection, nothing sent.`), EXIT_PREFLIGHT);
  if (!approve || !/^[0-9a-f]{64}$/.test(approve) || !approvedFile)
    return (console.error("--send-approved needs --approved <signed-bytes file> and --approve <its SHA-256>; upload: preflight rejection, nothing sent."), EXIT_PREFLIGHT);
  const a = approvedBytes(approvedFile, approve, (io.now ?? Date.now)());
  if (typeof a === "string") return (console.error(`--send-approved: ${a}; upload: preflight rejection, nothing sent.`), EXIT_PREFLIGHT);
  let signingKey;
  try {
    signingKey = privateKey(readFileSync(key, "utf8"));
  } catch {
    return (console.error(`${key}: not a readable Ed25519 private key; upload: preflight rejection, nothing sent.`), EXIT_PREFLIGHT);
  }
  let policy;
  try {
    const config = JSON.parse(readFileSync(configFile, "utf8"));
    const problem = configProblem(config, io.env);
    if (problem) throw new Error(problem);
    policy = makePolicy(readFileSync(termsFile, "utf8"), config as ExporterConfig, io.env, addedFile ? readFileSync(addedFile, "utf8") : undefined);
  } catch (e) {
    return (console.error(`--send-approved: the policy could not be made (${e instanceof Error ? e.message : String(e)}); upload: preflight rejection, nothing sent.`), EXIT_PREFLIGHT);
  }
  // The gate on the parsed payload (its key id apart) must give back exactly the approved bytes: the payload is
  // signed as it is, never rebuilt.
  const kid = keyIdOfPrivate(signingKey);
  let gated: ReturnType<typeof gateForSigning>;
  try {
    const parsed = JSON.parse(a.text) as Record<string, unknown>;
    if (parsed.key_id !== kid) throw new Error("the payload names another key");
    const { key_id: _, ...rest } = parsed;
    gated = gateForSigning(rest, kid, policy);
    if (new TextDecoder().decode(signedBytes(gated)) !== a.text) throw new Error("the payload is not in canonical form");
  } catch (e) {
    return (console.error(`--send-approved: the gate refused the payload (${e instanceof Error ? e.message : String(e)}); upload: preflight rejection, nothing sent.`), EXIT_PREFLIGHT);
  }
  const revision = gated.revision;
  if (!revision) return (console.error("--send-approved: the payload carries no record revision; upload: preflight rejection, nothing sent."), EXIT_PREFLIGHT);
  const last = lastUploadProblem(lastUploadFile(key), record, revision.commit, false);
  if (last) return (console.error(`--send-approved: ${last}; upload: preflight rejection, nothing sent.`), EXIT_PREFLIGHT);
  const identity = snapshotIdOf(gated);
  if (identity !== approve) return (console.error("--send-approved: the payload's identity is not the --approve digest; upload: preflight rejection, nothing sent."), EXIT_PREFLIGHT);
  let snapshot;
  try {
    snapshot = signGated(gated, signingKey, policy);
  } catch (e) {
    return (console.error(`the gate refused to sign: ${e instanceof Error ? e.message : String(e)}; nothing sent.`), 1);
  }
  const body = JSON.stringify(snapshot, null, 2) + "\n";
  const own: KeyEntry = { id: kid, raw: rawPublicKey(publicPem(signingKey)), retired: false };
  const pre = await uploadPreflight(body, own);
  if (pre) return (console.error(`--send-approved: ${pre}; upload: preflight rejection, nothing sent.`), EXIT_PREFLIGHT);
  const result = await upload(putUrl, body, identity, io, fileFailures(join(dirname(resolve(key)), PUSH_FAILURES)));
  if (result.kind === "rejected") return EXIT_REJECTED;
  if (result.kind === "unresolved") return EXIT_UNRESOLVED;
  if (result.kind !== "stored") return EXIT_UNKNOWN;
  try {
    writeLastUpload(lastUploadFile(key), { commit: revision.commit, seq: revision.seq, id: identity });
  } catch {
    console.error(`note: ${lastUploadFile(key)} could not be written; the next --put will refuse until it can be.`);
  }
  return 0;
}

// The flags that make --put sign exactly the bytes the dry run showed: the file it wrote them to, and
// their digest.
export const approvalLine = (file: string, digest: string) => `--approved ${file} --approve ${digest}`;

// The approved file, checked before anything is read: it is the canonical signed bytes a dry run wrote,
// its SHA-256 is the approval digest, and its made_at is under 24 hours old (and not ahead of the
// clock). Returns its text and made_at, or the reason it is refused.
export function approvedBytes(file: string, approve: string, now: number): { text: string; madeAt: string } | string {
  let raw: Buffer;
  try {
    raw = readFileSync(file);
  } catch {
    return "the approved file can't be read";
  }
  if (raw.byteLength > PUT_MAX_BYTES) return "the approved file is too large to be a snapshot";
  if (createHash("sha256").update(raw).digest("hex") !== approve) return "the approved file's SHA-256 is not the --approve digest";
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.toString("utf8"));
  } catch {
    return "the approved file is not the signed bytes a dry run writes";
  }
  const madeAt = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as { made_at?: unknown }).made_at : undefined;
  if (!isIsoTime(madeAt)) return "the approved file holds no made_at";
  const at = Date.parse(madeAt);
  if (now - at > APPROVAL_MAX_AGE_MS) return "the approval has expired (its made_at is more than 24 hours old); run the dry run again and read it";
  if (at - now > APPROVAL_MAX_AHEAD_MS) return "the approved file's made_at is ahead of this machine's clock";
  return { text: raw.toString("utf8"), madeAt };
}

// The last stored upload, kept on the trusted machine: {commit, seq, id, at}.
export interface LastUpload {
  commit: string;
  seq: number;
  id: string;
  at: string;
}
// Refuses when the last stored upload's commit is not an ancestor of (or the same as) this one, or its
// record can't be read. Tenth round (follow-up 4): no file is refused too, unless the run says
// --first-upload (and then the store must be empty, checked before sending); --first-upload with a
// file there is refused.
export function lastUploadProblem(file: string, record: string, commit: string, firstUpload = false): string | null {
  if (!existsSync(file))
    return firstUpload
      ? null
      : `${file}, the last upload's record, is missing: a first upload from this machine needs --first-upload, and goes only into an empty store`;
  if (firstUpload) return `--first-upload, but ${file} records an earlier upload from this machine`;
  let last: Partial<LastUpload>;
  try {
    last = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return `${file}, the last upload's record, can't be read (fix or remove it by hand once you know why)`;
  }
  if (!last || !isRevision({ seq: last.seq, commit: last.commit, policy: "0".repeat(64) }))
    return `${file}, the last upload's record, doesn't hold a commit (fix or remove it by hand once you know why)`;
  if (!isAncestor(record, last.commit!, commit))
    return `the last uploaded record commit (${last.commit!.slice(0, 12)}) is not an ancestor of this one (${commit.slice(0, 12)}): the record's history was rewritten, or this checkout is on another line or behind; see the publish runbook`;
  return null;
}
export function writeLastUpload(file: string, r: { commit: string; seq: number; id: string }) {
  const tmp = writeTemp(file, JSON.stringify({ ...r, at: new Date().toISOString() }) + "\n", 0o600);
  renameOver(tmp, file);
}

const publicPem = (k: ReturnType<typeof privateKey>) => createPublicKey(k).export({ format: "pem", type: "spki" }).toString();

// A key list, or one key (PEM or raw base64) as a one-entry list. A key-list file's # lines are notes
// (surface/public-keys.txt).
async function keysFrom(text: string): Promise<KeyEntry[] | null> {
  const t = text.includes("BEGIN") ? text.trim() : text.replace(/^\s*#.*$/gm, "").trim();
  if (t.includes("BEGIN") || /^[A-Za-z0-9+/]+={0,2}$/.test(t)) {
    try {
      const raw = rawPublicKey(t);
      return [{ id: keyId(raw), raw, retired: false }];
    } catch {
      return null;
    }
  }
  return keyList(t.replace(/\s+/g, ","));
}

// The path as it really is: its first existing ancestor resolved with realpath (links followed), and
// the parts below it that don't exist yet joined on. The work-tree check and the write both use it, so
// they see the same directory.
export function resolvedTarget(path: string): string {
  const abs = resolve(path);
  const rest = [basename(abs)];
  let dir = dirname(abs);
  while (!existsSync(dir) && dirname(dir) !== dir) {
    rest.unshift(basename(dir));
    dir = dirname(dir);
  }
  try {
    dir = realpathSync(dir);
  } catch {}
  return join(dir, ...rest);
}

// Whether a path is inside a git work tree: a .git (folder or file) in its folder or any above it, or
// git itself saying so. The folder is taken as it really is (resolvedTarget: links resolved).
export function insideGitWorkTree(path: string): boolean {
  const target = resolvedTarget(path);
  let dir = dirname(target);
  for (let d = dir; ; d = dirname(d)) {
    if (existsSync(join(d, ".git"))) return true;
    if (dirname(d) === d) break;
  }
  while (!existsSync(dir) && dirname(dir) !== dir) dir = dirname(dir);
  try {
    return execFileSync("git", ["-C", dir, "rev-parse", "--is-inside-work-tree"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() === "true";
  } catch {
    return false;
  }
}

// The file beside the dry run's private report that holds the exact canonical signed bytes (as text)
// whose SHA-256 is the approval digest.
export const signedBytesFile = (report: string) => `${report}.signed.json`;
// Shadow mode (Cain 0.27.4): where a --keep-row-state run writes the row sightings it would leave.
export const rowSeenNextFile = (report: string) => `${report}.row-seen.json`;

// "dock 5, farm 2, home 1": the exported items per area, by name.
export function areaLine(b: Pick<BuiltV4, "areas">): string {
  const parts = Object.entries(b.areas)
    .sort(([a], [b2]) => (a === "other" ? 1 : b2 === "other" ? -1 : a.localeCompare(b2)))
    .map(([a, n]) => `${a} ${n}`);
  return parts.length ? parts.join(", ") : "none";
}

// A suggested line for a word that fails --strict: for a capitalised word that is a bundled name word,
// a line for name-words.txt's [common] section (only if it is an ordinary word too; else it belongs in
// the config's names); for any other word, a line for the config's allow_words. Never applied by itself.
export function suggestion(l: LeftoverAt, capitalised: boolean): string {
  const w = l.word.replace(/['\u2019]s$/i, "").replace(/['\u2019]$/, "");
  if (capitalised && NAME_WORDS.has(fold(w)))
    return `name-words.txt [common]: ${fold(w)}   (only if it is an ordinary word; a person's name goes in the config's names)`;
  return `allow_words: ${JSON.stringify(w)}`;
}

// The dry run's private report: the warning line, the approval flags, then every strict failure with
// its place, field and word and a suggested line, then the name-like words.
export const ROW_PRINTS = "row digests (rows up only through the large word list or the allow list): ";
// Unattended (Cain 0.27.4): the open rows not up, by id (shared/v4.ts ROW_OUT and OUT_ID, the pattern the feed parses).
export { ROW_OUT };
export function reportText(b: Pick<BuiltV4, "areas" | "warnings" | "leftovers" | "unknowns" | "nameLike" | "waitingHeldRows">, approval: string | null = null, bytesFile: string | null = null, prints: string[] | null = null, out: string[] | null = null): string {
  const lines = [PRIVATE_REPORT, ""];
  lines.push(
    approval
      ? `to upload exactly the bytes this dry run printed: ${approval}`
      : "no approval digest (no --key, or the gate or --strict refuses these bytes)",
  );
  if (bytesFile) lines.push(`the exact signed bytes (the approval digest is their SHA-256): ${bytesFile}`);
  lines.push("", `items per area: ${areaLine(b)}`, "");
  const total = b.warnings.length + b.leftovers.length + b.unknowns.length;
  lines.push(`strict failures: ${total} (each fails --strict and --put; an unknown word also stops the signer)`, "");
  lines.push("row warnings (fix the row in the record):");
  for (const w of b.warnings) lines.push(w);
  lines.push("", "capitalised words the gate replaced (each with a suggested line on the next):");
  for (const l of b.leftovers) lines.push(`${l.where}: ${l.field}: ${l.word}`, `  suggest: ${suggestion(l, true)}`);
  lines.push("", "lower-case or uncased words not in the word list (each with a suggested line on the next):");
  for (const l of b.unknowns) lines.push(`${l.where}: ${l.field}: ${l.word}`, `  suggest: ${suggestion(l, false)}`);
  lines.push("", "lower-case words that are also names (name-words.txt [common]; not a failure):");
  for (const l of b.nameLike) lines.push(`${l.where}: ${l.field}: ${l.word}`);
  // Version 5 (round 1 of review): each live text the filter held, as left-out rows are listed here: its
  // Discord message, the rule, and the text on one line (sent only as "A question waits in Discord").
  if (b.waitingHeldRows?.length) {
    lines.push("", "live texts held (each shown on the site only as the generic line, with its link):");
    for (const h of b.waitingHeldRows)
      lines.push(`message ${h.message}: ${h.why}: ${h.text === null ? "(no text)" : JSON.stringify(h.text.replace(/\s+/g, " ").trim().slice(0, 600))}`);
  }
  // Unattended (Cain 0.24.0): the digests of the rows up only through the large word list or the allow list.
  if (prints) lines.push("", `${ROW_PRINTS}${prints.join(" ")}`);
  // Unattended (Cain 0.27.4): the open rows not up, by id, from the final result (heldBack), which Cain's feed
  // compares between the approved exporter and a new one before it carries an approval.
  if (out) lines.push(`${ROW_OUT}${out.join(" ")}`);
  return lines.join("\n") + "\n";
}

// The temporary files this run made and hasn't renamed yet: removed on any failure, an exception, an
// exit or a signal (SIGINT, SIGTERM, SIGHUP).
const pendingTemps = new Set<string>();
const removeTemps = () => {
  for (const t of pendingTemps) rmSync(t, { force: true });
  pendingTemps.clear();
};
let cleanupInstalled = false;
function installCleanup() {
  if (cleanupInstalled) return;
  cleanupInstalled = true;
  process.on("exit", removeTemps);
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
    process.on(sig, () => {
      removeTemps();
      process.exit(130);
    });
}
// A new temporary name beside the path: `<path>.tmp-<pid>-<random>` (surface/.gitignore lists the
// pattern), created exclusively with the given mode, so nothing is written through a link or over
// another run's file. Only a file this run created is ever removed.
function writeTemp(path: string, text: string, mode: number): string {
  installCleanup();
  const tmp = `${path}.tmp-${process.pid}-${randomBytes(6).toString("hex")}`;
  const fd = openSync(tmp, "wx", mode);
  pendingTemps.add(tmp);
  try {
    writeSync(fd, text);
  } finally {
    closeSync(fd);
  }
  chmodSync(tmp, mode);
  return tmp;
}
function renameOver(tmp: string, path: string) {
  try {
    renameSync(tmp, path);
  } finally {
    if (existsSync(tmp)) rmSync(tmp, { force: true });
    pendingTemps.delete(tmp);
  }
}

// Written with mode 0600 from the moment it exists: the destination's directory resolved as it really
// is (resolvedTarget), refused inside any git work tree, then a new temporary file in that resolved
// directory, renamed over the path there. On any failure the temporary file is removed.
export function writePrivate(path: string, text: string) {
  const target = resolvedTarget(path);
  if (insideGitWorkTree(target)) throw new Error(`${target}: inside a git work tree; a private file goes outside any repository`);
  let tmp: string | undefined;
  try {
    tmp = writeTemp(target, text, 0o600);
    renameOver(tmp, target);
  } catch (e) {
    if (tmp) {
      rmSync(tmp, { force: true });
      pendingTemps.delete(tmp);
    }
    throw e;
  }
}

// Prints the private key's key id and the key list's entries, and whether the key is listed and not
// retired (the Worker's SNAPSHOT_PUBLIC_KEYS and the app's EXPO_PUBLIC_SURFACE_PUBLIC_KEY): exit 0 if
// it is listed and active, 1 if not (retired, or not listed), 2 for a list that doesn't parse.
async function keyMatch(args: string[]): Promise<number> {
  const key = arg(args, "--key");
  const pub = arg(args, "--pub");
  if (!key || !pub) return (console.error(USAGE), 2);
  let mine: string;
  try {
    mine = keyIdOfPrivate(privateKey(readFileSync(key, "utf8")));
  } catch {
    return (console.error(`${key}: not a readable Ed25519 private key`), 2);
  }
  const listed = await keysFrom(existsSync(pub) ? readFileSync(pub, "utf8") : pub);
  if (!listed) {
    console.error("key match: the key list doesn't parse (each entry <key id>:<base64>[:retired], ids matching their keys)");
    return 2;
  }
  console.log(`exporter key ${mine}; listed: ${listed.map((e) => e.id + (e.retired ? " (retired)" : "")).join(", ") || "none"}`);
  const hit = listed.find((e) => e.id === mine);
  if (hit && !hit.retired) return (console.log("key match: the exporter's key is listed and active"), 0);
  console.error(hit ? "key match: the exporter's key is listed as RETIRED" : "key match: the exporter's key is NOT listed");
  return 1;
}

// Written whole or not at all: a temporary file beside it, then a rename.
function writeWhole(path: string, text: string) {
  let tmp: string | undefined;
  try {
    tmp = writeTemp(path, text, 0o644);
    renameOver(tmp, path);
  } catch (e) {
    if (tmp) {
      rmSync(tmp, { force: true });
      pendingTemps.delete(tmp);
    }
    throw e;
  }
}

if (import.meta.main) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      console.error(String(e?.message ?? e));
      process.exit(1);
    },
  );
}
