// The surface's Worker, everything but its entry (src/index.ts, which workerd loads and which may
// export only the handler and the Durable Object class). PUT /snapshot stores a signed snapshot, GET /snapshot returns the latest,
// GET /snapshot/digest returns only the latest's digest, revision and key id, and DELETE /snapshot (the
// owner only, tenth round) empties the store.
// It serves two hostnames, each behind exactly one Cloudflare Access application (surface/README.md,
// Access): the app's own Pages hostname, as a route, for the owner, and a separate ingest hostname for
// the exporter (hostRole), each with its own table of method and path pairs (ROUTES; 404 or 405 outside
// it). It checks Access's own assertion itself: GET only for the owner's identity
// on the app hostname, PUT only for the exporter's service token carrying the publisher header, and a
// valid signature, on the ingest hostname, and the digest for whichever hostname's caller. It holds
// no GitHub token and no record access, and has no way into the home network: it only checks a
// signature and keeps one JSON document in a Durable Object, which compares and writes atomically.

import { fromBase64, isIsoTime, isRevision, type Revision } from "../../shared/canonical";
import { keyList, snapshotId, verifyVerdict, type Snapshot } from "../../shared/snapshot";

// --- the store: one Durable Object --------------------------------------------------------------

// The storage a Durable Object gets (the part used here), and its state.
export interface DOStorage {
  get(key: string): Promise<unknown>;
  put(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<boolean>;
}
export interface DOState {
  storage: DOStorage;
  // Runs the callback with no other event delivered to this object until it settles.
  blockConcurrencyWhile<T>(f: () => Promise<T>): Promise<T>;
}
// The namespace binding the Worker gets (fetch-style stubs, no runtime imports).
export interface DONamespace {
  idFromName(name: string): unknown;
  get(id: unknown): { fetch(request: Request): Promise<Response> };
}

// What the store holds: the signed snapshot, its identity (the SHA-256 of its signed bytes), the
// fields the compare reads (made_at, key_id, revision), and when the Worker received it.
export interface Stored {
  id: string;
  made_at: string;
  received_at: string;
  key_id: string;
  revision: Revision | null;
  snapshot: Record<string, unknown>;
}

// The compare and write: under the object's lock, read what is held, and write the candidate only
// if it may replace it. In order:
// - the same identity again is "same" (nothing written; the uploader reconciling a lost response
//   learns its snapshot is the one held);
// - a held snapshot signed by a key that is no longer active (retired, or no longer listed) is
//   replaced by any valid candidate signed by an active key, whatever its made_at or revision, the same
//   seq and commit included (tenth round, follow-up 1: that is the one way past the same-revision rule):
//   a stolen key's far-future snapshot is cleared by retiring that key. A candidate whose own key isn't
//   active is refused whatever is held (the Worker checked it already; the store checks it again);
// - once the held snapshot carries a revision, a candidate without one is "conflict" (a revision is
//   required): it never falls back to made_at;
// - when both carry a revision, the revision decides: a lower seq is "older", the same seq with
//   another commit is "conflict", a higher seq is written, and the same commit with other bytes is
//   "conflict" too (ninth round: one snapshot per revision; different bytes there mean the export
//   policy changed), except (Cain 0.26.0) at the same policy: a version 5 replaces a version 3 or 4 there
//   and a version 3 or 4 never replaces a version 5 ("conflict", DOWNGRADE); between two version 5
//   snapshots a higher `live` (what waits on his tap changed) is written, a lower one is "older";
// - otherwise (the held snapshot has none) an older made_at is "older", and anything else is written
//   (an equal made_at too).
export type WriteResult =
  | { result: "stored"; id: string; made_at: string; received_at: string; replaced_retired: boolean }
  | { result: "same"; id: string; made_at: string; received_at: string }
  | { result: "older" | "conflict"; id: string; made_at: string; why: string }
  | { result: "refused"; why: string }
  | { result: "unreadable" }
  | { result: "failed" };

export async function compareAndWrite(state: DOState, candidate: Stored, activeKeys: readonly string[]): Promise<WriteResult> {
  return state.blockConcurrencyWhile(async () => {
    let held: unknown;
    try {
      held = await state.storage.get(STORE_KEY);
    } catch {
      return { result: "failed" } as const;
    }
    if (held !== undefined && !isStored(held)) return { result: "unreadable" } as const;
    if (!activeKeys.includes(candidate.key_id)) return { result: "refused", why: CANDIDATE_RETIRED } as const;
    let replacedRetired = false;
    if (held) {
      if (held.id === candidate.id) return { result: "same", id: held.id, made_at: held.made_at, received_at: held.received_at } as const;
      if (!activeKeys.includes(held.key_id)) replacedRetired = true;
      else {
        const verdict = order(held, candidate);
        if (verdict) return { result: verdict.result, id: held.id, made_at: held.made_at, why: verdict.why } as const;
      }
    }
    try {
      await state.storage.put(STORE_KEY, candidate);
    } catch {
      return { result: "failed" } as const;
    }
    return { result: "stored", id: candidate.id, made_at: candidate.made_at, received_at: candidate.received_at, replaced_retired: replacedRetired } as const;
  });
}

// Whether the held snapshot (signed by an active key) keeps its place: a reason, or null to write.
function order(held: Stored, candidate: Stored): { result: "older" | "conflict"; why: string } | null {
  const h = held.revision;
  const c = candidate.revision;
  if (h && !c) return { result: "conflict", why: REVISION_REQUIRED };
  if (h && c) {
    if (c.seq < h.seq) return { result: "older", why: "an older record revision than the stored snapshot" };
    if (c.seq > h.seq) return null;
    if (c.commit !== h.commit) return { result: "conflict", why: "another commit at the stored snapshot's record revision" };
    // Cain 0.26.0 (snapshot version 5): what waits on his tap in Discord changes without a record commit.
    // At the same revision and policy, between two snapshots that both carry `live`, the higher replaces
    // the lower and the lower is older; an equal live with other bytes is a conflict as before. Round 1 of
    // review: a version 5 replaces a version 3 or 4 at the same revision and policy (the upgrade), and a
    // version 3 or 4 never replaces a version 5 there (a rollback is a new revision: --history-reset).
    if (c.policy === h.policy) {
      const hv = versionOf(held), cv = versionOf(candidate);
      if (cv === 5 && (hv === 3 || hv === 4)) return null;
      if (hv === 5 && cv !== 5) return { result: "conflict", why: DOWNGRADE };
      const hl = liveOf(held), cl = liveOf(candidate);
      if (hl !== null && cl !== null && hl !== cl)
        return cl > hl ? null : { result: "older", why: "older live rows at the stored snapshot's record revision" };
    }
    // Ninth round: the same revision is one export. Different bytes under it (the identity already
    // differs: the same identity was "same" above) means something but the record shaped them. Tenth
    // round: the policy digest says which: another policy, or the same policy at another time.
    return { result: "conflict", why: c.policy !== h.policy ? SAME_REVISION : SAME_REVISION_TIME };
  }
  if (Date.parse(held.made_at) > Date.parse(candidate.made_at)) return { result: "older", why: "older than the stored snapshot" };
  return null;
}

// A stored snapshot's version, as signed.
function versionOf(x: Stored): unknown {
  return (x.snapshot as { version?: unknown }).version;
}
// Round 1 of review: an older version at the stored version 5 snapshot's own revision.
export const DOWNGRADE =
  "an older snapshot version at the stored version 5 snapshot's record revision: a rollback uploads under a new revision (commit a record change; after a rewritten history, the exporter's --history-reset)";
// A stored snapshot's `live` (version 5), or null when it carries none.
function liveOf(x: Stored): number | null {
  const v = (x.snapshot as { version?: unknown; live?: unknown }).version === 5 ? (x.snapshot as { live?: unknown }).live : undefined;
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null;
}

const STORE_KEY = "latest";
export const REVISION_REQUIRED = "a revision is required once the store holds one";
// Ninth round: an upload at the held snapshot's own record revision (the same seq and commit) whose
// bytes differ. The record didn't change, so what did is the export policy (the allow list, the names,
// the private terms, the config or the exporter's code) or the approved time: the store keeps one
// snapshot per revision, and a change of policy needs a new record commit to be uploaded.
export const SAME_REVISION =
  "the same record revision as the stored snapshot with another export policy (allow list, names, private terms, config or exporter code); commit a record change and upload under the new revision";
// The same revision and the same policy digest, other bytes: only the approved time (made_at) differs.
export const SAME_REVISION_TIME =
  "the same record revision and export policy as the stored snapshot with different bytes: only the approved time changed; the stored snapshot already shows this revision";
// The store's own check: a candidate signed by a key that isn't active.
export const CANDIDATE_RETIRED = "the snapshot is not signed by an active key";
export function isStored(v: unknown): v is Stored {
  if (!v || typeof v !== "object") return false;
  const s = v as Partial<Stored>;
  return typeof s.id === "string" && /^[0-9a-f]{64}$/.test(s.id) && isIsoTime(s.made_at) && isIsoTime(s.received_at) &&
    typeof s.key_id === "string" && (s.revision === null || isRevision(s.revision)) && !!s.snapshot && typeof s.snapshot === "object";
}

// The owner's reset (tenth round, follow-up 1): under the object's lock, the held snapshot is removed
// only when it is the one the owner named (its identity), so a reset meant for one snapshot never
// clears a newer one that landed meanwhile. The way out of a forged high sequence or a far-ahead
// made_at from a key that is still active, without a deploy.
export type ResetResult =
  | { result: "reset"; id: string }
  | { result: "empty" }
  | { result: "moved"; id: string }
  | { result: "unreadable" }
  | { result: "failed" };
export async function resetIf(state: DOState, expected: string): Promise<ResetResult> {
  return state.blockConcurrencyWhile(async () => {
    let held: unknown;
    try {
      held = await state.storage.get(STORE_KEY);
    } catch {
      return { result: "failed" } as const;
    }
    if (held === undefined) return { result: "empty" } as const;
    // An unreadable value is cleared too when the owner names it by the store's own word for it.
    if (!isStored(held)) {
      if (expected !== UNREADABLE_ID) return { result: "unreadable" } as const;
    } else if (held.id !== expected) return { result: "moved", id: held.id } as const;
    try {
      await state.storage.delete(STORE_KEY);
    } catch {
      return { result: "failed" } as const;
    }
    return { result: "reset", id: expected } as const;
  });
}
// The identity the owner names to clear a stored value that doesn't parse (all zeros).
export const UNREADABLE_ID = "0".repeat(64);

// The Durable Object class (wrangler.toml binds it as STORE). Reached only through the Worker, which
// has already checked Access, the publisher and the signature: GET reads what is held, PUT compares
// and writes.
export class SnapshotStore {
  constructor(private state: DOState) {}
  async fetch(request: Request): Promise<Response> {
    if (request.method === "GET") {
      let held: unknown;
      try {
        held = await this.state.storage.get(STORE_KEY);
      } catch {
        return Response.json({ result: "failed" });
      }
      if (held === undefined) return Response.json({ result: "empty" });
      return Response.json(isStored(held) ? { result: "held", stored: held } : { result: "unreadable" });
    }
    if (request.method === "PUT") {
      let candidate: unknown;
      try {
        candidate = await request.json();
      } catch {
        return Response.json({ result: "failed" });
      }
      const c = candidate as { candidate?: unknown; active_keys?: unknown } | null;
      const active = c?.active_keys;
      if (!c || !isStored(c.candidate) || !Array.isArray(active) || !active.every((k) => typeof k === "string"))
        return Response.json({ result: "failed" });
      return Response.json(await compareAndWrite(this.state, c.candidate, active));
    }
    if (request.method === "DELETE") {
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return Response.json({ result: "failed" });
      }
      const expected = (body as { expected?: unknown } | null)?.expected;
      if (typeof expected !== "string" || !/^[0-9a-f]{64}$/.test(expected)) return Response.json({ result: "failed" });
      return Response.json(await resetIf(this.state, expected));
    }
    return new Response(null, { status: 405 });
  }
}

// Every value comes from the Worker's variables and secrets (wrangler.toml, `wrangler secret put`).
export interface Env {
  // The Durable Object namespace holding the one store.
  STORE: DONamespace;
  // The store object's name (default "latest"). A new name starts an empty store: the recovery
  // when the held snapshot is unreadable or dated in the future. A variable.
  STORE_NAME?: string;
  // The exporter's Ed25519 public keys, comma-separated, each `<key id>:<raw key, base64>` with
  // `:retired` after one that may no longer sign: a snapshot verifies under the one its signed key_id
  // names, so a new key is added beside the old before the exporter switches, and the old retired
  // after. A setting the operator puts from surface/public-keys.txt.
  SNAPSHOT_PUBLIC_KEYS: string;
  // The Zero Trust team domain, like https://<team>.cloudflareaccess.com (the https:// may be left
  // off; it is normalised to that form). A setting the operator puts.
  ACCESS_TEAM_DOMAIN: string;
  // Each hostname's own Access application audience tag (AUD), round 1 of pull request 109, item 2: an
  // assertion is taken on a hostname only when it was issued for that hostname's application, so the
  // ingest application's token never passes on the app hostname, nor the owner's on the ingest one.
  // Settings the operator puts.
  APP_ACCESS_AUD: string;
  INGEST_ACCESS_AUD: string;
  // The one identity allowed to read. A secret.
  OWNER_EMAIL: string;
  // The exporter's service token Client ID (Access puts it in the assertion's common_name). A secret.
  PUBLISHER_CLIENT_ID: string;
  // The value the exporter sends in X-Surface-Publisher with each PUT (the current exporter secret,
  // always accepted). A secret.
  PUBLISHER_TOKEN: string;
  // The previous exporter secret during a rotation (round 1 of pull request 109, item 4), accepted only
  // until the time EXPORTER_ROTATION records. Optional. A secret.
  PUBLISHER_TOKEN_PREVIOUS?: string;
  // The app's own origin, https://<app hostname> (tenth round): its hostname is the one the owner's
  // routes are taken on, and the one Origin the owner's reset is taken from.
  APP_ORIGIN: string;
  // The exporter's ingest hostname (surface/README.md, Access): the one hostname PUT /snapshot is
  // taken on, behind its own Access application (service token only). Lower case, no scheme.
  INGEST_HOSTNAME: string;
  // The exporter's rotation record (round 1 of pull request 109, item 4): when the previous exporter
  // secret (PUBLISHER_TOKEN_PREVIOUS) stops being accepted, an ISO time in UTC, or "none". The current
  // secret is always accepted; the previous one only before that time. A record that is missing, "none"
  // or unreadable means no previous secret, never a refusal of the current one. A secret.
  EXPORTER_ROTATION?: string;
}

export interface Deps {
  fetch: (url: string) => Promise<Response>;
  now: () => number;
  // Where the Worker's loud lines go (console.error, so Workers Logs and wrangler tail show them; tests
  // pass their own).
  log?: (line: string) => void;
}

export const MAX_BYTES = 512 * 1024;
export const MAX_AHEAD_MS = 5 * 60_000;
// The oldest made_at a PUT may carry: 24 hours behind the Worker's clock. Long enough for the owner to
// read a dry run and approve its bytes before the first upload, short enough that a captured old
// snapshot can't be replayed into an emptied store days later.
export const MAX_AGE_MS = 24 * 60 * 60_000;
const CERTS_TTL_MS = 10 * 60_000;
// A kid the fetched key set lacked is refused for a minute without fetching again, and the key
// set is fetched at most once a minute for keys it doesn't have.
export const UNKNOWN_KID_TTL_MS = 60_000;
const UNKNOWN_KIDS_MAX = 256;
const SKEW_S = 60;
export const PUBLISHER_HEADER = "x-surface-publisher";
export const SIGNATURE_REFUSED =
  "signature does not verify under an active key (or an unknown version, app, purpose or key id, or a field outside the signed ones)";

// Every answer the Worker gives, data or refusal, is private to the one caller and never stored by a
// browser or any cache on the way. One wrapper sets it (noStore, review round 1 of pull request 101,
// item 7), on every response whatever its status or method; no route sets it itself.
export const CACHE_CONTROL = "private, no-store";
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });

class Unavailable extends Error {}

// --- Cloudflare Access ------------------------------------------------------------------------

const b64url = (s: string) => fromBase64(s.replace(/-/g, "+").replace(/_/g, "/"));
const decodeJson = (s: string): unknown => JSON.parse(new TextDecoder().decode(b64url(s)));

// The team domain in one form, whichever way the variable is given: https://<host>, lower case,
// no trailing slash. "<team>.cloudflareaccess.com" and "http://..." both become the https form.
export function teamOf(env: Pick<Env, "ACCESS_TEAM_DOMAIN">): string {
  const t = (env.ACCESS_TEAM_DOMAIN || "").trim().replace(/\/+$/, "");
  if (!t) return "";
  return ("https://" + t.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "")).toLowerCase();
}

type Certs = { at: number; keys: Map<string, JsonWebKey> };
const certCache = new Map<string, Certs>();
const unknownKids = new Map<string, number>();

function rememberUnknown(team: string, kid: string, at: number) {
  if (unknownKids.size >= UNKNOWN_KIDS_MAX) {
    for (const [k, t] of unknownKids) if (at - t >= UNKNOWN_KID_TTL_MS) unknownKids.delete(k);
    if (unknownKids.size >= UNKNOWN_KIDS_MAX) unknownKids.clear();
  }
  unknownKids.set(`${team} ${kid}`, at);
}

async function signingKey(team: string, kid: string, deps: Deps): Promise<JsonWebKey | undefined> {
  const now = deps.now();
  const cached = certCache.get(team);
  if (cached && now - cached.at < CERTS_TTL_MS && cached.keys.has(kid)) return cached.keys.get(kid);
  const missedAt = unknownKids.get(`${team} ${kid}`);
  if (missedAt !== undefined && now - missedAt < UNKNOWN_KID_TTL_MS) return undefined;
  // Fetched under a minute ago and this kid wasn't in it: refuse without fetching again.
  if (cached && now - cached.at < UNKNOWN_KID_TTL_MS) {
    rememberUnknown(team, kid, now);
    return undefined;
  }
  let body: { keys?: unknown } | null;
  try {
    const res = await deps.fetch(`${team}/cdn-cgi/access/certs`);
    if (!res.ok) throw new Error(String(res.status));
    body = await res.json();
  } catch {
    throw new Unavailable("the Access signing keys could not be read");
  }
  const keys = new Map<string, JsonWebKey>();
  const listed: unknown[] = Array.isArray(body?.keys) ? body.keys : [];
  for (const k of listed) if (k && typeof k === "object" && typeof (k as { kid?: unknown }).kid === "string") keys.set((k as { kid: string }).kid, k as JsonWebKey);
  certCache.set(team, { at: now, keys });
  if (!keys.has(kid)) rememberUnknown(team, kid, now);
  return keys.get(kid);
}

// The one audience tag an assertion must carry on a hostname: its own Access application's.
export function audienceOf(role: HostRole | null, env: Pick<Env, "APP_ACCESS_AUD" | "INGEST_ACCESS_AUD">): string {
  if (role === "app") return (env.APP_ACCESS_AUD ?? "").trim();
  if (role === "ingest") return (env.INGEST_ACCESS_AUD ?? "").trim();
  return "";
}

export type Identity = { email?: unknown; common_name?: unknown; sub?: unknown; iat?: unknown; aud?: unknown };

// Checks Access's assertion: signed by one of the team's keys (RS256), for our audience, from our
// team, not expired. Returns its claims, or a reason it is refused.
export async function accessClaims(request: Request, env: Env, deps: Deps): Promise<Identity | string> {
  const token = request.headers.get("cf-access-jwt-assertion");
  if (!token) return "no Access assertion";
  const parts = token.split(".");
  if (parts.length !== 3) return "a malformed Access assertion";
  let header: unknown, payload: unknown;
  try {
    header = decodeJson(parts[0]);
    payload = decodeJson(parts[1]);
  } catch {
    return "a malformed Access assertion";
  }
  const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
  if (!isObject(header) || !isObject(payload)) return "a malformed Access assertion";
  const claims = payload;
  if (header.alg !== "RS256" || typeof header.kid !== "string") return "an unexpected Access assertion";
  const team = teamOf(env);
  const jwk = await signingKey(team, header.kid, deps);
  if (!jwk) return "an Access assertion signed by an unknown key";
  // Only an RSA key for RS256 is imported: a key of another type or algorithm under this kid is refused.
  if (jwk.kty !== "RSA" || jwk.alg !== "RS256") return "an Access assertion signed by an unknown key";
  let ok = false;
  try {
    const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    ok = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      key,
      b64url(parts[2]),
      new TextEncoder().encode(parts[0] + "." + parts[1]),
    );
  } catch {
    ok = false;
  }
  if (!ok) return "an Access assertion that does not verify";
  // The audience of this hostname's own application only (round 1 of pull request 109, item 2).
  const aud = audienceOf(hostRole(new URL(request.url), env), env);
  const got = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud || !got.some((a: unknown) => a === aud)) return "an Access assertion for another application";
  // The issuer must be the team's full https form.
  if (typeof claims.iss !== "string" || claims.iss.replace(/\/+$/, "").toLowerCase() !== team) return "an Access assertion from another team";
  const nowS = deps.now() / 1000;
  // Both times allow the same minute of clock skew.
  if (typeof claims.exp !== "number" || claims.exp + SKEW_S <= nowS) return "an expired Access assertion";
  if (typeof claims.nbf === "number" && claims.nbf > nowS + SKEW_S) return "an Access assertion not valid yet";
  return { email: claims.email, common_name: claims.common_name, sub: claims.sub, iat: claims.iat, aud: claims.aud };
}

// The exporter's service token, by its common_name only (review round 1 of pull request 101, item 2):
// Access puts a service token's client id there. An id in sub alone, or an assertion that also carries
// an email (a person's login), is not the exporter.
export function publisherClient(who: Identity): string | null {
  if (typeof who.email === "string" && who.email !== "") return null;
  if (typeof who.common_name === "string" && who.common_name) return who.common_name;
  return null;
}

function sameSecret(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

// Tenth round (follow-up 5): the key list's health. A list that doesn't parse, or holds no active key,
// makes the Worker unhealthy: every route answers 503 naming it, GET and the digest included, so a
// deploy that lost its keys is seen at once. Null
// when healthy.
export async function keysProblem(env: Pick<Env, "SNAPSHOT_PUBLIC_KEYS">): Promise<string | null> {
  const keys = await keyList(env.SNAPSHOT_PUBLIC_KEYS || "");
  if (!keys) return "unhealthy: the Worker's SNAPSHOT_PUBLIC_KEYS is malformed (each entry <key id>:<base64>[:retired], ids matching their keys)";
  if (!keys.some((k) => !k.retired)) return "unhealthy: the Worker has no active public key configured";
  return null;
}

// The Access settings the Worker can't run without, by name, so a blank one is named.
export const ACCESS_SETTINGS = ["ACCESS_TEAM_DOMAIN", "APP_ACCESS_AUD", "INGEST_ACCESS_AUD", "OWNER_EMAIL", "PUBLISHER_CLIENT_ID", "PUBLISHER_TOKEN", "APP_ORIGIN", "INGEST_HOSTNAME"] as const;
const missingSettings = (env: Env) =>
  ACCESS_SETTINGS.filter((k) => typeof env[k] !== "string" || !env[k].trim().replace(/\/+$/, ""));

// The rotation record (EXPORTER_ROTATION; round 1 of pull request 109, item 4): the exporter secrets
// the Worker accepts now. The current one (PUBLISHER_TOKEN) always; the previous one
// (PUBLISHER_TOKEN_PREVIOUS) only until the record's end time. A record that is missing, "none" or
// unreadable means no previous secret: never a refusal of the current one.
// The end time is set once (pull request 109's follow-up, item 1). The record is written by
// surface/worker/rotation.ts, which refuses an end more than ROTATION_MAX_MS (31 days) after the moment
// it writes, and stores that moment with it: "<written at>/<end>", two UTC times (an ISO 8601 interval).
// At request time the end is judged against the record's own write time, never against now, so an end
// that was ever out of range stays refused for good (it can't become valid later as the clock catches
// up, and a retired secret can't come back). A record is unreadable, so no previous secret, when:
// either time is malformed, the end is not after the write time or more than 31 days after it, or the
// write time is more than MAX_AHEAD_MS ahead of the Worker's clock (a record dated ahead can't stretch
// the window). A bare end time (the earlier form) is unreadable too.
export const ROTATION_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/;
export const ROTATION_MAX_MS = 31 * 24 * 60 * 60_000;
export interface RotationRecord {
  writtenAt: number;
  until: number;
}
const rotationTime = (s: string): number => (ROTATION_TIME.test(s) ? Date.parse(s) : NaN);
// The record's two times, when its end is in range relative to its own write time; else null.
export function readRotation(env: Pick<Env, "EXPORTER_ROTATION">): RotationRecord | null {
  const record = typeof env.EXPORTER_ROTATION === "string" ? env.EXPORTER_ROTATION.trim() : "";
  const parts = record.split("/");
  if (parts.length !== 2) return null;
  const writtenAt = rotationTime(parts[0]);
  const until = rotationTime(parts[1]);
  if (!Number.isFinite(writtenAt) || !Number.isFinite(until)) return null;
  if (until <= writtenAt || until - writtenAt > ROTATION_MAX_MS) return null;
  return { writtenAt, until };
}
// The record's end time, or null when there is no readable record.
export function previousUntil(env: Pick<Env, "EXPORTER_ROTATION">): number | null {
  return readRotation(env)?.until ?? null;
}
// Whether the previous secret is accepted at nowMs: a readable record, written no later than the
// Worker's clock allows, whose end is still ahead.
export function previousAccepted(env: Pick<Env, "EXPORTER_ROTATION">, nowMs: number): boolean {
  const r = readRotation(env);
  return r !== null && r.writtenAt <= nowMs + MAX_AHEAD_MS && nowMs < r.until;
}
// The writer's rule (rotation.ts): the record for an end time, written at nowMs, or why not. The end
// must be a UTC time after nowMs and no more than 31 days after it.
export function writeRotation(untilText: string, nowMs: number): { record: string } | { error: string } {
  const text = untilText.trim();
  const until = rotationTime(text);
  if (!Number.isFinite(until)) return { error: "the end time must be a UTC time like 2026-12-08T12:00:00Z" };
  if (until <= nowMs) return { error: "the end time is not in the future" };
  if (until - nowMs > ROTATION_MAX_MS) return { error: "the end time is more than 31 days from now" };
  return { record: `${new Date(nowMs).toISOString()}/${new Date(until).toISOString()}` };
}
export function publisherSecrets(env: Pick<Env, "PUBLISHER_TOKEN" | "PUBLISHER_TOKEN_PREVIOUS" | "EXPORTER_ROTATION">, nowMs: number): string[] {
  const out: string[] = [];
  const current = (env.PUBLISHER_TOKEN ?? "").trim();
  if (current) out.push(current);
  const previous = (env.PUBLISHER_TOKEN_PREVIOUS ?? "").trim();
  if (previous && previousAccepted(env, nowMs)) out.push(previous);
  return out;
}

// The two hostnames (surface/README.md, Access), each behind exactly one Access application of its
// own, so no Access path rule overlaps another, and each with its own table of the method and path pairs
// it takes (ROUTES, round 2 of pull request 109, item 2):
// - the app hostname (APP_ORIGIN's host; Access: the owner's email only) takes the owner's routes,
//   GET /snapshot, GET /snapshot/digest and the reset (DELETE /snapshot);
// - the ingest hostname (INGEST_HOSTNAME; Access: the exporter's service token only) takes the exporter's
//   routes, PUT /snapshot and its digest-only read-back GET /snapshot/digest;
// - a path outside a hostname's table is 404, a method outside it 405 (with Allow), before Access or the
//   store is looked at;
// - any other hostname (a workers.dev host, a preview or alias host) is a plain 404, checked first of all.
export type HostRole = "app" | "ingest";
export const ROUTES: Readonly<Record<HostRole, Readonly<Record<string, readonly string[]>>>> = {
  app: { "/snapshot": ["GET", "DELETE"], "/snapshot/digest": ["GET"] },
  ingest: { "/snapshot": ["PUT"], "/snapshot/digest": ["GET"] },
};
// The table's answer for one request on a served hostname: null when the pair is in the table, else the
// 404 or 405.
export function routeRefusal(role: HostRole, method: string, path: string): Response | null {
  const table = ROUTES[role];
  const methods = Object.hasOwn(table, path) ? table[path] : undefined;
  if (!methods) return json(404, { error: "not found" });
  if (!methods.includes(method)) return new Response(null, { status: 405, headers: { allow: methods.join(", ") } });
  return null;
}
const appHostOf = (env: Pick<Env, "APP_ORIGIN">): string => {
  try {
    return new URL((env.APP_ORIGIN ?? "").trim()).host.toLowerCase();
  } catch {
    return "";
  }
};
export function hostRole(url: URL, env: Pick<Env, "APP_ORIGIN" | "INGEST_HOSTNAME">): HostRole | null {
  const host = url.host.toLowerCase();
  const app = appHostOf(env);
  const ingest = (env.INGEST_HOSTNAME ?? "").trim().toLowerCase();
  if (app && host === app && host !== ingest) return "app";
  if (ingest && host === ingest && host !== app) return "ingest";
  return null;
}
// Round 2 of pull request 109, item 4: no silent ingest stop. The loud line the Worker logs (Workers
// Logs, wrangler tail) when a request is not served because a hostname setting is blank or unreadable, or
// because its host matches neither setting. Its routes bind only the two hostnames, so either means the
// settings and the routes disagree. Null when the request's host is served.
export function hostAlarm(url: URL, env: Pick<Env, "APP_ORIGIN" | "INGEST_HOSTNAME">): string | null {
  if (hostRole(url, env)) return null;
  const blank: string[] = [];
  if (!appHostOf(env)) blank.push("APP_ORIGIN");
  if (!(env.INGEST_HOSTNAME ?? "").trim()) blank.push("INGEST_HOSTNAME");
  if (blank.length) return `SURFACE ALARM: ${blank.join(" and ")} ${blank.length > 1 ? "are" : "is"} blank or unreadable, so the Worker serves nothing there (the exporter's uploads stop): set ${blank.length > 1 ? "them" : "it"} (surface/README.md, The Worker's settings)`;
  return `SURFACE ALARM: a request for host ${JSON.stringify(url.host.slice(0, 100))} matches neither APP_ORIGIN nor INGEST_HOSTNAME, so it is not served (404): the Worker's settings and its routes disagree (surface/README.md, Deploy)`;
}
// The plain 404 every hostname outside the allowlist gets.
export const NOT_SERVED = () => new Response("not found\n", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });

// --- the store, from the Worker's side -------------------------------------------------------

const storeOf = (env: Env) => env.STORE.get(env.STORE.idFromName((env.STORE_NAME || "").trim() || STORE_KEY));
const RECOVER = 'set the Worker variable STORE_NAME to a new name to start an empty store (surface/README.md, Recovering a wedged store)';

type StoreAnswer = { result?: unknown; stored?: unknown } & Partial<Record<string, unknown>>;
async function askStore(env: Env, request: Request): Promise<StoreAnswer | null> {
  try {
    const res = await storeOf(env).fetch(request);
    return await res.json();
  } catch {
    throw new Unavailable("the store could not be reached");
  }
}

async function readStored(env: Env): Promise<Stored | null> {
  const r = await askStore(env, new Request("https://store/latest", { method: "GET" }));
  if (r?.result === "empty") return null;
  if (r?.result === "held" && isStored(r.stored)) return r.stored;
  if (r?.result === "unreadable") throw new Unavailable(`the stored snapshot is unreadable; ${RECOVER}`);
  throw new Unavailable("the store could not be read");
}

// --- the routes -------------------------------------------------------------------------------

async function put(request: Request, env: Env, deps: Deps): Promise<Response> {
  const who = await accessClaims(request, env, deps);
  if (typeof who === "string") return json(403, { error: who });
  // The exporter's publish route: only its service token, by common_name (routeAllows).
  const client = publisherClient(who);
  if (client === null || !sameSecret(client, env.PUBLISHER_CLIENT_ID.trim()))
    return json(403, { error: "only the exporter's service token may upload" });
  if (!routeAllows("PUT /snapshot", request, who, env, deps.now())) return json(403, { error: "the publisher header is missing or wrong" });

  const length = Number(request.headers.get("content-length") || "0");
  if (length > MAX_BYTES) return json(413, { error: "too large" });
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.byteLength > MAX_BYTES) return json(413, { error: "too large" });
  let body: Snapshot;
  try {
    body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return json(400, { error: "not JSON" });
  }
  const keys = await keyList(env.SNAPSHOT_PUBLIC_KEYS || "");
  if (!keys) return json(500, { error: "the Worker's SNAPSHOT_PUBLIC_KEYS is malformed (each entry <key id>:<base64>[:retired], ids matching their keys)" });
  const active = keys.filter((k) => !k.retired).map((k) => k.id);
  if (!active.length) return json(500, { error: "the Worker has no active public key configured" });
  const verdict = await verifyVerdict(body, keys);
  // One message for a retired key and a bad signature: the answer doesn't say which keys still count.
  if (verdict !== "ok") return json(403, { error: SIGNATURE_REFUSED });
  const madeAt = Date.parse(body.made_at);
  const now = deps.now();
  if (madeAt > now + MAX_AHEAD_MS)
    return json(400, { error: "made_at is more than 5 minutes ahead of the Worker's clock; check the exporter's clock" });
  if (madeAt < now - MAX_AGE_MS) return json(400, { error: "made_at is more than 24 hours old; export again" });
  // Store only the signed fields and the signature, as received (wellFormed allowed no other field).
  const snapshot: Record<string, unknown> = { ...body };
  const id = await snapshotId(snapshot);
  const candidate: Stored = {
    id,
    made_at: body.made_at,
    received_at: new Date(now).toISOString(),
    key_id: body.key_id,
    revision: body.revision,
    snapshot,
  };
  const r = (await askStore(
    env,
    new Request("https://store/latest", { method: "PUT", body: JSON.stringify({ candidate, active_keys: active }) }),
  )) as WriteResult | null;
  // Every answer names the identity the store holds, so a lost response can be reconciled.
  if (r?.result === "stored") return json(200, { stored: body.made_at, id, received_at: r.received_at, ...(r.replaced_retired ? { replaced_retired: true } : {}) });
  if (r?.result === "same") return json(200, { stored: r.made_at, id: r.id, received_at: r.received_at, already: true });
  if (r?.result === "older" || r?.result === "conflict") return json(409, { error: r.why, id: r.id, made_at: r.made_at });
  if (r?.result === "refused") return json(403, { error: SIGNATURE_REFUSED });
  if (r?.result === "unreadable") throw new Unavailable(`the stored snapshot is unreadable; ${RECOVER}`);
  throw new Unavailable("the store could not be written");
}

// The identity rules (round 2 of the surface deploy, fix 7; review round 1 of pull request 101, item 2),
// every one from the verified assertion (accessClaims: the team's signature, aud equal to this
// application's, iss, exp), never from a request header such as Cf-Access-Authenticated-User-Email:
// - a data route takes only the owner: the assertion's email equals the owner's address, and an
//   assertion with no email (a service token's, whatever its common_name) is refused;
// - except the exporter's publish route, PUT /snapshot, which takes only the exporter's service token by
//   its common_name (no email), with the publisher header; its read-back, GET /snapshot/digest, takes
//   the owner or the exporter the same way;
// - the reset also needs the exact Origin and its own header, and no Access-Control-Allow-* header is
//   ever sent (OPTIONS answers 405), so no other site's page can make or read one.
export const isServiceToken = (who: Identity) => typeof who.common_name === "string" && who.common_name !== "";
export const isOwner = (who: Identity, env: Pick<Env, "OWNER_EMAIL">) =>
  !isServiceToken(who) && typeof who.email === "string" && who.email.trim() !== "" && who.email.trim().toLowerCase() === env.OWNER_EMAIL.trim().toLowerCase();

// The exporter: its service token's client id in the verified assertion's common_name (publisherClient,
// never a request header or sub) and the right publisher header, the same two checks a PUT needs.
// The header is compared with each accepted secret (publisherSecrets), every one in constant time.
const isPublisher = (request: Request, who: Identity, env: Env, nowMs: number) => {
  const client = publisherClient(who);
  if (client === null || !sameSecret(client, env.PUBLISHER_CLIENT_ID.trim())) return false;
  const sent = request.headers.get(PUBLISHER_HEADER) ?? "";
  let ok = false;
  for (const secret of publisherSecrets(env, nowMs)) ok = sameSecret(sent, secret) || ok;
  return ok;
};

// Who each data route takes, in one table.
export type DataRoute = "GET /snapshot" | "DELETE /snapshot" | "PUT /snapshot" | "GET /snapshot/digest";
export function routeAllows(route: DataRoute, request: Request, who: Identity, env: Env, nowMs: number): boolean {
  if (route === "PUT /snapshot") return isPublisher(request, who, env, nowMs);
  // The digest: the owner on the app hostname, the exporter on the ingest hostname.
  if (route === "GET /snapshot/digest")
    return hostRole(new URL(request.url), env) === "ingest" ? isPublisher(request, who, env, nowMs) : isOwner(who, env);
  return isOwner(who, env);
}

async function get(request: Request, env: Env, deps: Deps): Promise<Response> {
  const who = await accessClaims(request, env, deps);
  if (typeof who === "string") return json(403, { error: who });
  if (!routeAllows("GET /snapshot", request, who, env, deps.now())) return json(403, { error: "not the owner" });
  const current = await readStored(env);
  if (!current) return json(404, { error: "no snapshot yet" });
  // The Worker's status for the app (pull request 109's follow-up, item 2): the held snapshot's time and
  // when the Worker received it, in headers beside the signed body (which may carry no other field), so
  // the app can tell its age and say when it is stale from the Worker's answer alone, whatever became of
  // the exporter.
  const res = json(200, current.snapshot);
  res.headers.set(SNAPSHOT_AT_HEADER, current.made_at);
  res.headers.set(RECEIVED_AT_HEADER, current.received_at);
  return res;
}
// The two status headers on GET /snapshot (the app reads them; surface/app/src/snapshot.ts).
export const SNAPSHOT_AT_HEADER = "x-surface-snapshot-at";
export const RECEIVED_AT_HEADER = "x-surface-received-at";

// The fields GET /snapshot/digest returns, and only these: what the exporter's read-back needs to
// tell whether the stored snapshot is the one it sent, and nothing of its text.
export const DIGEST_FIELDS = ["digest", "seq", "commit", "key_id"] as const;

// GET /snapshot/digest: the stored snapshot's SHA-256 (its identity), its revision's seq and commit
// (null without one) and its key id. For the exporter (the PUT's two checks) and the owner.
async function getDigest(request: Request, env: Env, deps: Deps): Promise<Response> {
  const who = await accessClaims(request, env, deps);
  if (typeof who === "string") return json(403, { error: who });
  if (!routeAllows("GET /snapshot/digest", request, who, env, deps.now())) return json(403, { error: "not the owner or the exporter" });
  const current = await readStored(env);
  if (!current) return json(404, { error: "no snapshot yet" });
  return json(200, {
    digest: current.id,
    seq: current.revision ? current.revision.seq : null,
    commit: current.revision ? current.revision.commit : null,
    key_id: current.key_id,
  });
}

export const DIGEST_PATH = "/snapshot/digest";
// The owner's reset: DELETE /snapshot with this header naming the held snapshot's identity, and an
// Origin header that is exactly the app's own origin, APP_ORIGIN (a write route: a custom header plus an exact
// Origin check, beside Access; surface/README.md, Piece two's writes).
export const RESET_HEADER = "x-surface-reset";

// DELETE /snapshot: the owner only (Access's assertion naming the owner's email; the exporter's
// credentials are refused), the custom header naming the identity to clear, and an exact Origin.
async function reset(request: Request, env: Env, deps: Deps): Promise<Response> {
  const who = await accessClaims(request, env, deps);
  if (typeof who === "string") return json(403, { error: who });
  if (!routeAllows("DELETE /snapshot", request, who, env, deps.now())) return json(403, { error: "not the owner" });
  const appOrigin = (env.APP_ORIGIN ?? "").trim();
  if (!/^https:\/\/[a-z0-9.-]+$/.test(appOrigin)) return json(503, { error: "the Worker's APP_ORIGIN is not set, so the reset is off" });
  if (request.headers.get("origin") !== appOrigin) return json(403, { error: "the Origin header is missing or not this host" });
  const expected = (request.headers.get(RESET_HEADER) ?? "").trim();
  if (!/^[0-9a-f]{64}$/.test(expected)) return json(400, { error: `the ${RESET_HEADER} header must name the held snapshot's identity` });
  let r: ResetResult | null;
  try {
    const res = await storeOf(env).fetch(new Request("https://store/latest", { method: "DELETE", body: JSON.stringify({ expected }) }));
    r = await res.json();
  } catch {
    throw new Unavailable("the store could not be reached");
  }
  if (r?.result === "reset") return json(200, { reset: true, id: r.id });
  if (r?.result === "empty") return json(404, { error: "no snapshot yet" });
  if (r?.result === "moved") return json(409, { error: "the held snapshot is not the one named", id: r.id });
  if (r?.result === "unreadable") throw new Unavailable(`the stored snapshot is unreadable; name it as ${UNREADABLE_ID} to clear it`);
  throw new Unavailable("the store could not be reset");
}

// The one Cache-Control wrapper: whatever the handler answers (any status, 304 and 401 included, any
// method, HEAD included) or throws, the response leaves with Cache-Control: private, no-store, any
// other value it carried replaced. A handler that throws answers 503.
export function noStore<E>(handler: (request: Request, env: E) => Promise<Response>): (request: Request, env: E) => Promise<Response> {
  return async (request, env) => {
    let res: Response;
    try {
      res = await handler(request, env);
    } catch {
      res = json(503, { error: "unavailable" });
    }
    const headers = new Headers(res.headers);
    headers.set("cache-control", CACHE_CONTROL);
    // A null-body status (204, 304) keeps a null body.
    const body = request.method === "HEAD" || [101, 204, 205, 304].includes(res.status) ? null : res.body;
    return new Response(body, { status: res.status, statusText: res.statusText, headers });
  };
}

export function createWorker(deps: Deps) {
  const inner = innerWorker(deps);
  return { fetch: noStore<Env>((request, env) => inner.fetch(request, env)) };
}

function innerWorker(deps: Deps) {
  return {
    async fetch(request: Request, env: Env): Promise<Response> {
      const url = new URL(request.url);
      // Default deny on hostnames (round 1 of pull request 109, item 1): only the two configured hostnames
      // (APP_ORIGIN's and INGEST_HOSTNAME) are served. Any other Host, a workers.dev host, a preview or
      // alias host, or any host at all while those settings are blank, is a plain 404 before anything else
      // is looked at, whatever the method or path.
      const role = hostRole(url, env);
      if (!role) {
        (deps.log ?? console.error)(hostAlarm(url, env)!);
        return NOT_SERVED();
      }
      // Each hostname's own table of method and path pairs (round 2 of pull request 109, item 2): exactly
      // /snapshot and /snapshot/digest, with that hostname's methods. Every other path, an encoded one, one
      // with a suffix or a trailing slash included, is this Worker's own 404, and a method outside the table
      // 405, with nothing fetched from the origin (the Worker never forwards a request).
      const outside = routeRefusal(role, request.method, url.pathname);
      if (outside) return outside;
      const digest = url.pathname === DIGEST_PATH;
      const missing = missingSettings(env);
      if (missing.length)
        return json(503, { error: `the Worker's Access settings are not configured: ${missing.join(", ")} ${missing.length > 1 ? "are" : "is"} blank` });
      const unhealthy = await keysProblem(env);
      if (unhealthy) return json(503, { error: unhealthy });
      try {
        if (digest) return await getDigest(request, env, deps);
        if (request.method === "DELETE") return await reset(request, env, deps);
        return request.method === "PUT" ? await put(request, env, deps) : await get(request, env, deps);
      } catch (e) {
        if (e instanceof Unavailable) return json(503, { error: e.message });
        return json(503, { error: "unavailable" });
      }
    },
  };
}

