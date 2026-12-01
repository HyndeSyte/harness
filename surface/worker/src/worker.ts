// The surface's Worker, everything but its entry (src/index.ts, which workerd loads and which may
// export only the handler and the Durable Object class). Two places (round 2 of pull request 106, item 5):
// - the exporter's, /snapshot and below: PUT /snapshot stores a signed snapshot, and GET /snapshot/digest
//   returns only the latest's digest, revision and key id, for the exporter's read-back. Nothing of the
//   owner's is served here: the surface snapshot Access application covers every method on /snapshot and
//   below and lets the exporter's service token in, so no owner read may sit under it;
// - the owner's, /latest (OWNER_PATH), under the surface application (the owner only): GET returns the
//   latest, DELETE (tenth round) empties the store.
// It sits on the app's own Pages hostname as two routes, behind Cloudflare Access (surface/README.md,
// Deploy), and checks Access's own assertion itself: /latest only for the owner's identity, /snapshot
// only for the exporter's service token carrying the publisher header (a wrong one is the Worker's own
// 401), and a valid signature. It holds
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
//   policy changed);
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
    // Ninth round: the same revision is one export. Different bytes under it (the identity already
    // differs: the same identity was "same" above) means something but the record shaped them. Tenth
    // round: the policy digest says which: another policy, or the same policy at another time.
    return { result: "conflict", why: c.policy !== h.policy ? SAME_REVISION : SAME_REVISION_TIME };
  }
  if (Date.parse(held.made_at) > Date.parse(candidate.made_at)) return { result: "older", why: "older than the stored snapshot" };
  return null;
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
    const path = new URL(request.url).pathname;
    if (request.method === "POST" && ["/attach/open", "/attach/prove", "/attach/consume", "/attach/close"].includes(path)) {
      let b: Record<string, unknown> | null;
      try {
        b = await request.json();
      } catch {
        return Response.json({ result: "failed" });
      }
      if (!b || typeof b !== "object" || typeof b.now !== "number" && path !== "/attach/close") return Response.json({ result: "failed" });
      return Response.json(await attachOp(this.state, path, b));
    }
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

// Every value comes from the Worker's variables and secrets (wrangler.toml, and the secrets the deploy
// job uploads with each version: `wrangler versions upload --secrets-file`).
export interface Env {
  // The Durable Object namespace holding the one store.
  STORE: DONamespace;
  // The store object's name (default "latest"). A new name starts an empty store: the recovery
  // when the held snapshot is unreadable or dated in the future. A variable.
  STORE_NAME?: string;
  // The exporter's Ed25519 public keys, comma-separated, each `<key id>:<raw key, base64>` with
  // `:retired` after one that may no longer sign: a snapshot verifies under the one its signed key_id
  // names, so a new key is added beside the old before the exporter switches, and the old retired
  // after. A setting the deploy job puts from surface/public-keys.txt.
  SNAPSHOT_PUBLIC_KEYS: string;
  // The Zero Trust team domain, like https://<team>.cloudflareaccess.com (the https:// may be left
  // off; it is normalised to that form). A setting the deploy job puts.
  ACCESS_TEAM_DOMAIN: string;
  // The Access application's audience tag (AUD); several may be given, comma-separated. A setting the deploy job puts.
  ACCESS_AUD: string;
  // The one identity allowed to read. A secret.
  OWNER_EMAIL: string;
  // The exporter's service token Client ID (Access puts it in the assertion's common_name). A secret.
  PUBLISHER_CLIENT_ID: string;
  // The value the exporter sends in X-Surface-Publisher with each PUT. A secret.
  PUBLISHER_TOKEN: string;
  // The app's own origin, https://<hostname> (tenth round): the one Origin the owner's reset is taken
  // from. The deploy job puts it from SURFACE_HOSTNAME. Blank: the reset is off.
  APP_ORIGIN?: string;
  // The attach application's audience tag (surface/README.md, Deploy; review round 2 of pull request 97,
  // item 3): the one application in front of POST /snapshot/attach, the attach's consume side. Its
  // assertions are taken there only, and refused on every other route. Not set by the deploy job (no
  // attach application): the route then answers 404.
  ATTACH_AUD?: string;
  // The exporter's previous publisher value, during a rotation (round 1 of pull request 106, fix 2): taken
  // in X-Surface-Publisher only while EXPORTER_ROTATION says its acceptance window is open. Blank or
  // absent outside a rotation. A secret, set by the deploy job when the environment has it.
  PUBLISHER_TOKEN_PREVIOUS?: string;
  // The exporter's rotation record: exactly "idle" (no previous value is accepted), or the ISO time in UTC
  // until which PUBLISHER_TOKEN_PREVIOUS is still accepted (at most ROTATION_MAX_MS ahead). The current
  // PUBLISHER_TOKEN is accepted whatever the record says: a missing or unreadable record only means no
  // previous value is accepted, never a refusal of the current one. A secret, set by the deploy job.
  EXPORTER_ROTATION?: string;
}

export interface Deps {
  fetch: (url: string) => Promise<Response>;
  now: () => number;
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
export const PUBLISHER_REFUSED = "the publisher header is missing or wrong";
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

export type Identity = { email?: unknown; common_name?: unknown; sub?: unknown; iat?: unknown; aud?: unknown };

// Checks Access's assertion: signed by one of the team's keys (RS256), for our audience, from our
// team, not expired. Returns its claims, or a reason it is refused.
export async function accessClaims(request: Request, env: Env, deps: Deps, audiences?: string[]): Promise<Identity | string> {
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
  const auds = audiences ?? (env.ACCESS_AUD || "").split(",").map((a) => a.trim()).filter(Boolean);
  const got = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!got.some((a: unknown) => typeof a === "string" && auds.includes(a))) return "an Access assertion for another application";
  // The attach application's assertions are for its consume side alone (review round 2 of pull
  // request 97, item 3): refused on every other route, whatever ACCESS_AUD says.
  const attachAud = (env.ATTACH_AUD ?? "").trim();
  if (!audiences && attachAud && got.includes(attachAud)) return "an assertion of the attach application, taken on its consume side only";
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
// deploy that lost its keys is seen at once (the smoke test and the post-deploy check read it). Null
// when healthy.
export async function keysProblem(env: Pick<Env, "SNAPSHOT_PUBLIC_KEYS">): Promise<string | null> {
  const keys = await keyList(env.SNAPSHOT_PUBLIC_KEYS || "");
  if (!keys) return "unhealthy: the Worker's SNAPSHOT_PUBLIC_KEYS is malformed (each entry <key id>:<base64>[:retired], ids matching their keys)";
  if (!keys.some((k) => !k.retired)) return "unhealthy: the Worker has no active public key configured";
  return null;
}

// The Access settings the Worker can't run without, by name, so a blank one is named.
export const ACCESS_SETTINGS = ["ACCESS_TEAM_DOMAIN", "ACCESS_AUD", "OWNER_EMAIL", "PUBLISHER_CLIENT_ID", "PUBLISHER_TOKEN"] as const;
const missingSettings = (env: Env) =>
  ACCESS_SETTINGS.filter((k) => typeof env[k] !== "string" || !env[k].trim().replace(/\/+$/, ""));

// The rotation record, read (EXPORTER_ROTATION; round 1 of pull request 106, fix 2): whether the
// exporter's previous publisher value is still accepted at nowMs. "idle" closes the window; a time opens
// it until then. A record that is missing, unreadable, or more than ROTATION_MAX_MS ahead (a typo that
// would keep an old value alive) counts as closed: the previous value is refused, the current one never.
export const ROTATION_IDLE = "idle";
export const ROTATION_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?Z$/;
export const ROTATION_MAX_MS = 31 * 24 * 60 * 60_000;
export type RotationState = { state: "idle" } | { state: "overlap"; until: number } | { state: "ended"; until: number } | { state: "unreadable" };
export function rotationState(env: Pick<Env, "EXPORTER_ROTATION">, nowMs: number): RotationState {
  const record = typeof env.EXPORTER_ROTATION === "string" ? env.EXPORTER_ROTATION.trim() : "";
  if (record === ROTATION_IDLE) return { state: "idle" };
  const until = ROTATION_TIME.test(record) ? Date.parse(record) : NaN;
  if (!Number.isFinite(until) || until > nowMs + ROTATION_MAX_MS) return { state: "unreadable" };
  return nowMs < until ? { state: "overlap", until } : { state: "ended", until };
}
// The publisher values accepted at nowMs: the current one always, the previous one only in the window.
export function acceptedPublisherValues(env: Pick<Env, "PUBLISHER_TOKEN" | "PUBLISHER_TOKEN_PREVIOUS" | "EXPORTER_ROTATION">, nowMs: number): string[] {
  const current = (env.PUBLISHER_TOKEN ?? "").trim();
  const previous = (env.PUBLISHER_TOKEN_PREVIOUS ?? "").trim();
  const values = current ? [current] : [];
  if (previous && rotationState(env, nowMs).state === "overlap") values.push(previous);
  return values;
}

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
  // The exporter's own token with a wrong publisher value: the Worker's own 401 (the smoke test's positive
  // check of the exporter's path sends exactly this, round 2 of pull request 106, item 4).
  if (!routeAllows("PUT /snapshot", request, who, env, deps.now())) return json(401, { error: PUBLISHER_REFUSED });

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
// - the owner's routes, GET and DELETE /latest, take only the owner: the assertion's email equals the
//   owner's address, and an assertion with no email (a service token's, whatever its common_name) is
//   refused;
// - the exporter's routes, PUT /snapshot and its read-back GET /snapshot/digest, take only the exporter's
//   service token by its common_name (no email), with the publisher header; never the owner (round 2 of
//   pull request 106, item 5: nothing of the owner's sits under /snapshot);
// - the reset also needs the exact Origin and its own header, and no Access-Control-Allow-* header is
//   ever sent (OPTIONS answers 405), so no other site's page can make or read one.
// The attach's consume side (/snapshot/attach) holds no records and has its own rule
// (attachIdentityProblem).
export const isServiceToken = (who: Identity) => typeof who.common_name === "string" && who.common_name !== "";
export const isOwner = (who: Identity, env: Pick<Env, "OWNER_EMAIL">) =>
  !isServiceToken(who) && typeof who.email === "string" && who.email.trim() !== "" && who.email.trim().toLowerCase() === env.OWNER_EMAIL.trim().toLowerCase();

// The exporter: its service token's client id in the verified assertion's common_name (publisherClient,
// never a request header or sub) and a publisher header equal to an accepted value (the current one, or
// the previous one while the rotation window is open), the same two checks a PUT needs.
const isPublisher = (request: Request, who: Identity, env: Env, nowMs: number) => {
  const client = publisherClient(who);
  if (client === null || !sameSecret(client, env.PUBLISHER_CLIENT_ID.trim())) return false;
  const sent = request.headers.get(PUBLISHER_HEADER) ?? "";
  let ok = false;
  for (const value of acceptedPublisherValues(env, nowMs)) ok = sameSecret(sent, value) || ok;
  return ok;
};

// Who each data route takes, in one table.
export type DataRoute = "GET /latest" | "DELETE /latest" | "PUT /snapshot" | "GET /snapshot/digest";
export function routeAllows(route: DataRoute, request: Request, who: Identity, env: Env, nowMs: number): boolean {
  if (route === "PUT /snapshot" || route === "GET /snapshot/digest") return isPublisher(request, who, env, nowMs);
  return isOwner(who, env);
}

async function get(request: Request, env: Env, deps: Deps): Promise<Response> {
  const who = await accessClaims(request, env, deps);
  if (typeof who === "string") return json(403, { error: who });
  if (!routeAllows("GET /latest", request, who, env, deps.now())) return json(403, { error: "not the owner" });
  const current = await readStored(env);
  if (!current) return json(404, { error: "no snapshot yet" });
  return json(200, current.snapshot);
}

// The fields GET /snapshot/digest returns, and only these: what the exporter's read-back needs to
// tell whether the stored snapshot is the one it sent, and nothing of its text.
export const DIGEST_FIELDS = ["digest", "seq", "commit", "key_id"] as const;

// GET /snapshot/digest: the stored snapshot's SHA-256 (its identity), its revision's seq and commit
// (null without one) and its key id. For the exporter only (the PUT's two checks).
async function getDigest(request: Request, env: Env, deps: Deps): Promise<Response> {
  const who = await accessClaims(request, env, deps);
  if (typeof who === "string") return json(403, { error: who });
  if (!routeAllows("GET /snapshot/digest", request, who, env, deps.now())) {
    const client = publisherClient(who);
    if (client !== null && sameSecret(client, env.PUBLISHER_CLIENT_ID.trim())) return json(401, { error: PUBLISHER_REFUSED });
    return json(403, { error: "not the exporter" });
  }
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
// The exporter's publish route.
export const SNAPSHOT_PATH = "/snapshot";
// The owner's place: GET reads the latest, DELETE resets. Never under /snapshot (round 2 of pull request
// 106, item 5): the surface snapshot Access application covers /snapshot and everything below it.
export const OWNER_PATH = "/latest";
// The owner's reset: DELETE /latest with this header naming the held snapshot's identity, and an
// Origin header that is exactly the app's own origin, APP_ORIGIN (a write route: a custom header plus an exact
// Origin check, beside Access; surface/README.md, Piece two's writes).
export const RESET_HEADER = "x-surface-reset";

// DELETE /latest: the owner only (Access's assertion naming the owner's email; the exporter's
// credentials are refused), the custom header naming the identity to clear, and an exact Origin.
async function reset(request: Request, env: Env, deps: Deps): Promise<Response> {
  const who = await accessClaims(request, env, deps);
  if (typeof who === "string") return json(403, { error: who });
  if (!routeAllows("DELETE /latest", request, who, env, deps.now())) return json(403, { error: "not the owner" });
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

// The attach's possession check (review round 1 of pull request 97, item 3; review round 2, item 3;
// review round 1 of pull request 98, item 3). The attach run holds the owner's setup token, so it is
// inside the trust boundary: nothing here guards against it. What the check guards against is attaching a
// stale, rotated or wrong candidate, not a leaked one (whoever holds the candidate's current secret can
// prove with it): only Access checks the candidate service token's secret, which never leaves the Pi. So
// the check is a fresh, single-use receipt that only a request Access let through as the candidate can
// make, everything on the attach application (ATTACH_AUD), the one way to reach POST /snapshot/attach:
// - the run makes a random 256-bit nonce and a random challenge id, keeps the nonce in the run, and
//   opens the challenge in the Durable Object (op "open": the challenge id, the nonce's sha256, the
//   candidate's client id, the creation time and the expiry) as its own throwaway service token. No
//   Worker secret or variable changes, so the live Worker version stays the same throughout;
// - the Pi's prove (pi.ts prove: op "prove" with the candidate's service token) is taken only when the
//   assertion verifies, its aud is exactly the attach application's audience, its common_name equals the
//   candidate's client id the challenge names (and it carries no email), and it was issued in or after the
//   second the challenge was created in (review round 2 of pull request 98, item 4: the challenge is single
//   use, so the same second is safe) and within the last ATTACH_IAT_MAX_S seconds; the Durable
//   Object records a receipt once. The answer names the current challenge id, so the Pi's operator can
//   see it is the run's;
// - the run completes only by consuming that receipt, atomically, for its own nonce and challenge id
//   (op "consume"), again as its throwaway token, and closes the challenge (op "close") whatever happened.
export const ATTACH_PATH = "/snapshot/attach";
// How old an assertion may be at the attach: issued no more than this many seconds before now.
export const ATTACH_IAT_MAX_S = 300;
// How long a challenge may stay open, and how far its stated creation time may be from the Worker's clock.
export const ATTACH_TTL_MS = 30 * 60_000;
export const ATTACH_SKEW_MS = 60_000;

export type Challenge = { id: string; hash: string; client: string; created: number; expires: number; consumer: string };
export async function sha256Hex(text: string): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");
}
const CLIENT_ID = /^[0-9a-f]{32}\.access$/;

// The assertion checks the attach shares: exactly the one audience given, a service token's client id
// (and no email), issued within ATTACH_IAT_MAX_S of now (a minute of skew ahead). A reason, or null.
function attachIdentityProblem(who: Identity, aud: string, nowMs: number): string | null {
  const got = Array.isArray(who.aud) ? who.aud : [who.aud];
  if (!aud || got.length !== 1 || got[0] !== aud) return "an assertion for another application";
  if (typeof who.email === "string" && who.email !== "") return "an assertion with an email";
  if (typeof who.common_name !== "string" || !CLIENT_ID.test(who.common_name)) return "not a service token";
  const nowS = nowMs / 1000;
  if (typeof who.iat !== "number" || who.iat < nowS - ATTACH_IAT_MAX_S || who.iat > nowS + SKEW_S) return "an assertion not issued in the last few minutes";
  return null;
}

async function askAttach(env: Env, req: Request): Promise<Record<string, unknown> | null> {
  try {
    return (await (await storeOf(env).fetch(req)).json()) as Record<string, unknown>;
  } catch {
    return null;
  }
}

// POST /snapshot/attach, through the attach application only: op "prove" as the candidate's service
// token (the Pi), op "open", "consume" or "close" as the run's throwaway service token.
async function attachConsumeSide(request: Request, env: Env, deps: Deps): Promise<Response> {
  const aud = (env.ATTACH_AUD ?? "").trim();
  if (!teamOf(env) || !aud) return json(404, { error: "no attach application is configured" });
  const now = deps.now();
  const who = await accessClaims(request, env, deps, [aud]);
  if (typeof who === "string") return json(403, { error: who });
  const why = attachIdentityProblem(who, aud, now);
  if (why) return json(403, { error: why });
  const consumer = String(who.common_name);
  if (sameSecret(consumer, (env.PUBLISHER_CLIENT_ID ?? "").trim())) return json(403, { error: "the exporter's own token can't prove, open or consume an attach" });
  let b: Record<string, unknown> | null;
  try {
    b = await request.json();
  } catch {
    return json(400, { error: "not JSON" });
  }
  if (b && typeof b === "object" && b.op === "prove") {
    // The candidate's common_name is compared with the challenge's client id in the Durable Object, under
    // its lock, with the assertion's iat against the challenge's creation second.
    const r = await askAttach(env, new Request("https://store/attach/prove", { method: "POST", body: JSON.stringify({ client_id: consumer, iat: who.iat, now }) }));
    if (r?.result === "recorded") return json(200, { recorded: true, challenge: r.id });
    if (r?.result === "none") return json(404, { error: "no attach is waiting" });
    if (r?.result === "expired") return json(410, { error: "the attach's challenge has expired" });
    if (r?.result === "early") return json(403, { error: "an assertion issued before the challenge was created" });
    if (r?.result === "other") return json(403, { error: "not the service token the attach is waiting for" });
    if (r?.result === "already") return json(409, { error: "this challenge was answered already" });
    throw new Unavailable("the store could not record the attach");
  }
  if (!b || typeof b !== "object" || typeof b.op !== "string" || typeof b.id !== "string" || !/^[0-9a-f]{32}$/.test(b.id)) return json(400, { error: "op and a challenge id are needed" });
  if (b.op === "open") {
    const { hash, client_id: client, created, expires } = b;
    if (typeof hash !== "string" || !/^[0-9a-f]{64}$/.test(hash) || typeof client !== "string" || !CLIENT_ID.test(client)) return json(400, { error: "the challenge needs a nonce hash and the candidate's client id" });
    if (client === consumer) return json(400, { error: "the candidate can't be the consumer" });
    if (typeof created !== "number" || typeof expires !== "number" || Math.abs(created - now) > ATTACH_SKEW_MS || expires <= now || expires - created > ATTACH_TTL_MS)
      return json(400, { error: "the challenge's creation time or expiry is not now and within 30 minutes" });
    const r = await askAttach(env, new Request("https://store/attach/open", { method: "POST", body: JSON.stringify({ id: b.id, hash, client_id: client, created, expires, consumer, now }) }));
    if (r?.result === "opened") return json(200, { opened: true, challenge: b.id });
    if (r?.result === "busy") return json(409, { error: "another attach's challenge is open" });
    throw new Unavailable("the store could not open the attach");
  }
  if (b.op === "consume") {
    const nonce = typeof b.nonce === "string" ? b.nonce : "";
    if (!/^[0-9a-f]{64}$/.test(nonce)) return json(400, { error: "the nonce is not one" });
    const r = await askAttach(env, new Request("https://store/attach/consume", { method: "POST", body: JSON.stringify({ id: b.id, hash: await sha256Hex(nonce), consumer, now }) }));
    if (r?.result === "consumed") return json(200, { consumed: true, challenge: r.id, client_id: r.client_id, iat: r.iat });
    if (r?.result === "waiting") return json(404, { error: "no receipt: the Pi hasn't proved yet" });
    if (r?.result === "expired") return json(410, { error: "the attach's challenge has expired" });
    if (r?.result === "used") return json(409, { error: "the receipt was consumed already" });
    if (r?.result === "none" || r?.result === "other") return json(403, { error: "not this attach's challenge, nonce or consumer" });
    throw new Unavailable("the store could not consume the attach");
  }
  if (b.op === "close") {
    const r = await askAttach(env, new Request("https://store/attach/close", { method: "POST", body: JSON.stringify({ id: b.id, consumer }) }));
    if (r?.result === "closed" || r?.result === "none") return json(200, { closed: true });
    if (r?.result === "other") return json(403, { error: "not this attach's challenge or consumer" });
    throw new Unavailable("the store could not close the attach");
  }
  return json(400, { error: "op must be prove, open, consume or close" });
}

// The current challenge and its receipt, in the Durable Object under one key, changed only under the
// object's lock: one open challenge at a time; a receipt recorded once, consumed once.
export type AttachState = Challenge & { receipt: { client_id: string; iat: number } | null; consumed: boolean; closed: boolean };
const ATTACH_KEY = "attach:current";
type Op = Record<string, unknown>;
export async function attachOp(state: DOState, path: string, b: Op): Promise<Op> {
  return state.blockConcurrencyWhile(async () => {
    try {
      const cur = (await state.storage.get(ATTACH_KEY)) as AttachState | undefined;
      const now = Number(b.now);
      const live = !!cur && !cur.closed && !cur.consumed && now < cur.expires;
      if (path === "/attach/open") {
        if (live) return { result: "busy" };
        const next: AttachState = {
          id: String(b.id),
          hash: String(b.hash),
          client: String(b.client_id),
          created: Number(b.created),
          expires: Number(b.expires),
          consumer: String(b.consumer),
          receipt: null,
          consumed: false,
          closed: false,
        };
        await state.storage.put(ATTACH_KEY, next);
        return { result: "opened" };
      }
      if (path === "/attach/prove") {
        if (!cur || cur.closed || cur.consumed) return { result: "none" };
        if (now >= cur.expires) return { result: "expired" };
        if (b.client_id !== cur.client) return { result: "other" };
        // Review round 3 of pull request 97, item 4: issued strictly after the second the challenge was
        // created in (an assertion from that same second could predate the challenge).
        if (typeof b.iat !== "number" || !Number.isInteger(b.iat) || b.iat < Math.floor(cur.created / 1000)) return { result: "early" };
        if (cur.receipt) return { result: "already" };
        await state.storage.put(ATTACH_KEY, { ...cur, receipt: { client_id: cur.client, iat: b.iat } });
        return { result: "recorded", id: cur.id };
      }
      if (path === "/attach/consume") {
        if (!cur || cur.id !== b.id || cur.consumer !== b.consumer || cur.hash !== b.hash) return { result: cur && cur.id === b.id ? "other" : "none" };
        if (cur.consumed) return { result: "used" };
        if (cur.closed) return { result: "none" };
        if (now >= cur.expires) return { result: "expired" };
        if (!cur.receipt) return { result: "waiting" };
        await state.storage.put(ATTACH_KEY, { ...cur, consumed: true });
        return { result: "consumed", id: cur.id, client_id: cur.receipt.client_id, iat: cur.receipt.iat };
      }
      if (path === "/attach/close") {
        if (!cur || cur.id !== b.id) return { result: "none" };
        if (cur.consumer !== b.consumer) return { result: "other" };
        await state.storage.put(ATTACH_KEY, { ...cur, closed: true });
        return { result: "closed" };
      }
      return { result: "failed" };
    } catch {
      return { result: "failed" };
    }
  });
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
      // Exactly the owner's /latest, the exporter's /snapshot and /snapshot/digest, and the attach's
      // consume side /snapshot/attach (fix 8; review round 2 of pull request 97, item 3; round 2 of pull
      // request 106, item 5): every other path, an encoded one, one with a suffix or a trailing slash
      // included, is this Worker's own 404, with nothing fetched from the origin (the Worker never
      // forwards a request). /snapshot takes PUT only: the owner's read is on /latest.
      const digest = url.pathname === DIGEST_PATH;
      const attach = url.pathname === ATTACH_PATH;
      const snapshot = url.pathname === SNAPSHOT_PATH;
      const owner = url.pathname === OWNER_PATH;
      if (!snapshot && !owner && !digest && !attach) return json(404, { error: "not found" });
      const methods = digest ? ["GET"] : attach ? ["POST"] : snapshot ? ["PUT"] : ["GET", "DELETE"];
      if (!methods.includes(request.method))
        return new Response(null, { status: 405, headers: { allow: methods.join(", ") } });
      // The attach comes before the settings check: on a first attach the publisher secrets are still
      // blank (it is what sets them).
      if (attach) {
        try {
          return await attachConsumeSide(request, env, deps);
        } catch (e) {
          return json(503, { error: e instanceof Unavailable ? e.message : "unavailable" });
        }
      }
      const missing = missingSettings(env);
      if (missing.length)
        return json(503, { error: `the Worker's Access settings are not configured: ${missing.join(", ")} ${missing.length > 1 ? "are" : "is"} blank` });
      const unhealthy = await keysProblem(env);
      if (unhealthy) return json(503, { error: unhealthy });
      try {
        if (digest) return await getDigest(request, env, deps);
        if (snapshot) return await put(request, env, deps);
        return request.method === "DELETE" ? await reset(request, env, deps) : await get(request, env, deps);
      } catch (e) {
        if (e instanceof Unavailable) return json(503, { error: e.message });
        return json(503, { error: "unavailable" });
      }
    },
  };
}

