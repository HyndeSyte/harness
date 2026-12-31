import { beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DIGEST_BODY_MAX, DIGEST_KEYS, lastUploadFile, main as exporter, parseDigest, REDIRECTED } from "../export/index";
import { gitIn, gitRecord, gitRecordFrom, plainLine, primeLastUpload, tempRecord } from "../export/fixtures/temp-record";
import { execFileSync } from "node:child_process";
import { routesFor, wranglerProblems } from "./check-wrangler";
import { renderDeployConfig } from "./deploy-config";
import { buildSnapshot, buildSnapshotV3, makeKeyPair, makePolicy, privateKey, signSnapshot } from "../export/lib";
import { canonical, signedBytes, toBase64, wellFormed } from "../shared/canonical";
import { keyList, snapshotId, verifyVerdict } from "../shared/snapshot";
import { SNAPSHOT_VERSION_4, type SignedV4 } from "../shared/v4";
import { probeBody } from "../../cain/rootfs/opt/cain/feed/side";
import { sign } from "node:crypto";
import {
  CANDIDATE_RETIRED,
  compareAndWrite,
  CACHE_CONTROL,
  createWorker,
  hostRole,
  hostAlarm,
  previousAccepted,
  readRotation,
  RECEIVED_AT_HEADER,
  SNAPSHOT_AT_HEADER,
  writeRotation,
  ROTATION_MAX_MS,
  ROUTES,
  routeRefusal,
  isOwner,
  MAX_AGE_MS,
  noStore,
  MAX_BYTES,
  RESET_HEADER,
  REVISION_REQUIRED,
  NOT_SERVED,
  publisherSecrets,
  audienceOf,
  SAME_REVISION,
  SAME_REVISION_TIME,
  SIGNATURE_REFUSED,
  SnapshotStore,
  teamOf,
  UNREADABLE_ID,
  type Env,
  type Stored,
} from "./src/worker";

const noWait = async () => {};
// The "--approved <signed-bytes file> --approve <digest>" a dry run with --key and --report prints.
const approvalOf = (out: string): string[] => {
  const m = out.match(/add: (--approved \S+ --approve [0-9a-f]{64})/);
  if (!m) throw new Error("no approval line in the dry run's output");
  return m[1].split(" ");
};
// A new report path outside any work tree for each dry run, so one approval's file is never another's.
let reports = 0;
const reportPath = () => join(mkdtempSync(join(tmpdir(), "surface-approval-")), `report-${reports++}.txt`);
// Made-up values only.
const TEAM = "https://example-team.cloudflareaccess.com";
// Each hostname's own Access application audience (round 1 of pull request 109, item 2).
const AUD = "aud-tag-example-0001";
const INGEST_AUD = "aud-tag-example-ingest-0002";
const OWNER = "owner@example.com";
const CLIENT_ID = "client-id-example.access";
const PUBLISHER = "publisher-value-example";
const NOW = Date.parse("2026-11-18T12:00:00Z");

// The Durable Object, in memory: one SnapshotStore per name, its storage a Map, and
// blockConcurrencyWhile a real lock (events wait their turn), as the runtime gives it.
type Storage = { get: (k: string) => Promise<unknown>; put: (k: string, v: unknown) => Promise<void>; delete: (k: string) => Promise<boolean> };
function memoryStore(over: Partial<Storage> = {}, delay = async () => {}) {
  const maps = new Map<string, Map<string, unknown>>();
  const objects = new Map<string, SnapshotStore>();
  const mapOf = (name: string) => (maps.has(name) ? maps.get(name)! : (maps.set(name, new Map()), maps.get(name)!));
  const objectOf = (name: string) => {
    if (!objects.has(name)) {
      const m = mapOf(name);
      let chain: Promise<unknown> = Promise.resolve();
      const storage: Storage = {
        get: async (k) => (await delay(), m.get(k)),
        put: async (k, v) => (await delay(), void m.set(k, structuredClone(v))),
        delete: async (k) => (await delay(), m.delete(k)),
        ...over,
      };
      const state = {
        storage,
        blockConcurrencyWhile<T>(f: () => Promise<T>): Promise<T> {
          const run = chain.then(f, f);
          chain = run.catch(() => {});
          return run;
        },
      };
      objects.set(name, new SnapshotStore(state));
    }
    return objects.get(name)!;
  };
  const ns = { idFromName: (n: string) => n, get: (id: unknown) => ({ fetch: (r: Request) => objectOf(String(id)).fetch(r) }) };
  return { ns, raw: (name = "latest") => mapOf(name), held: (name = "latest") => mapOf(name).get("latest") as Stored | undefined };
}

const keys = makeKeyPair();
const FIX = join(import.meta.dir, "..", "export", "fixtures");
const policy = makePolicy(readFileSync(join(FIX, "private-terms.txt"), "utf8"), JSON.parse(readFileSync(join(FIX, "exporter.json"), "utf8")));
// The synthetic record: since the eighth round the signer refuses an unknown word whatever the flags,
// so the snapshots here are of a record that passes --strict.
// A revision's policy digest (made up; tenth round: every revision carries one).
const POLICY = "7".repeat(64);
const snap = (when: string, k = keys, revision: { seq: number; commit: string; policy?: string } | null = null) =>
  signSnapshot(buildSnapshotV3(join(FIX, "synthetic"), policy, new Date(when), revision ? { policy: POLICY, ...revision } : null).snapshot, privateKey(k.privatePem), policy);
// A response's JSON body, untyped fields read as unknown.
const bodyOf = async (res: Response): Promise<Record<string, unknown>> => (await res.json()) as Record<string, unknown>;
function env(over: Partial<Storage> = {}, delay?: () => Promise<void>): Env & { store: ReturnType<typeof memoryStore> } {
  const store = memoryStore(over, delay);
  return { ...envBase(), STORE: store.ns, store };
}
const envBase = () => ({
  SNAPSHOT_PUBLIC_KEYS: keys.publicEntry,
  ACCESS_TEAM_DOMAIN: TEAM,
  APP_ACCESS_AUD: AUD,
  INGEST_ACCESS_AUD: INGEST_AUD,
  OWNER_EMAIL: OWNER,
  PUBLISHER_CLIENT_ID: CLIENT_ID,
  PUBLISHER_TOKEN: PUBLISHER,
  APP_ORIGIN: "https://surface.example.com",
  INGEST_HOSTNAME: "ingest.example.com",
  EXPORTER_ROTATION: "none",
});

// An Access signing key, and the team's certs URL serving it.
let rsa: CryptoKeyPair;
let jwk: JsonWebKey & { kid: string };
let certFetches = 0;
const deps = {
  now: () => NOW,
  // The loud lines (round 2, item 4) are tested on a worker of their own below.
  log: () => {},
  fetch: async (url: string) => {
    certFetches++;
    if (url !== `${TEAM}/cdn-cgi/access/certs`) return new Response("no", { status: 404 });
    return new Response(JSON.stringify({ keys: [jwk] }));
  },
};
const worker = createWorker(deps);

beforeAll(async () => {
  rsa = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  jwk = { ...((await crypto.subtle.exportKey("jwk", rsa.publicKey)) as JsonWebKey), kid: "kid-1" };
});

const b64u = (b: Uint8Array | string) =>
  Buffer.from(typeof b === "string" ? new TextEncoder().encode(b) : b).toString("base64url");

async function jwt(claims: Record<string, unknown>, opts: { kid?: string; key?: CryptoKey } = {}) {
  const head = b64u(JSON.stringify({ alg: "RS256", kid: opts.kid ?? "kid-1", typ: "JWT" }));
  const body = b64u(JSON.stringify(claims));
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", opts.key ?? rsa.privateKey, new TextEncoder().encode(head + "." + body));
  return `${head}.${body}.${b64u(new Uint8Array(sig))}`;
}
const base = { aud: [AUD], iss: TEAM, exp: NOW / 1000 + 3600, iat: NOW / 1000 };
const ownerJwt = (over: Record<string, unknown> = {}) => jwt({ ...base, email: OWNER, ...over });
const serviceJwt = (over: Record<string, unknown> = {}) => jwt({ ...base, aud: [INGEST_AUD], common_name: CLIENT_ID, sub: "", ...over });

const get = async (headers: Record<string, string> = {}) =>
  new Request("https://surface.example.com/snapshot", { method: "GET", headers: { "cf-access-jwt-assertion": await ownerJwt(), ...headers } });
const digestGet = async (headers: Record<string, string> = {}) =>
  new Request("https://ingest.example.com/snapshot/digest", {
    method: "GET",
    headers: { "cf-access-jwt-assertion": await serviceJwt(), "x-surface-publisher": PUBLISHER, ...headers },
  });
async function put(body: unknown, headers: Record<string, string> = {}) {
  return new Request("https://ingest.example.com/snapshot", {
    method: "PUT",
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { "cf-access-jwt-assertion": await serviceJwt(), "x-surface-publisher": PUBLISHER, ...headers },
  });
}

describe("the feed's rotation probe (cain/rootfs/opt/cain/feed/side.ts)", () => {
  test("a signed version 4: well formed, its signature verifies, refused for its age, nothing stored", async () => {
    const body = JSON.parse(probeBody(keys.privatePem, NOW)) as SignedV4 & { sig: string };
    expect(body.version).toBe(SNAPSHOT_VERSION_4);
    expect(wellFormed(body)).toBe(true);
    expect(await verifyVerdict(body, await keyList(keys.publicEntry))).toBe("ok");
    const e = env();
    const res = await worker.fetch(await put(body), e);
    expect(res.status).toBe(400);
    expect((await bodyOf(res)).error).toMatch(/^made_at is more than 24 hours old/);
    expect((await worker.fetch(await get(), e)).status).toBe(404);
  });
});

describe("the store", () => {
  test("GET before any PUT is 404", async () => {
    expect((await worker.fetch(await get(), env())).status).toBe(404);
  });

  test("PUT a signed snapshot, then GET returns it, never cached", async () => {
    const e = env();
    const s = snap("2026-11-18T12:00:00Z");
    expect((await worker.fetch(await put(s), e)).status).toBe(200);
    const res = await worker.fetch(await get(), e);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(await res.json()).toEqual(s);
  });

  test("a tampered snapshot is refused and nothing is stored", async () => {
    const e = env();
    const s = snap("2026-11-18T12:00:00Z");
    s.threads[0].title = s.threads[0].title + "!";
    expect((await worker.fetch(await put(s), e)).status).toBe(403);
    expect(e.store.held()).toBeUndefined();
  });

  test("tampered counts are refused", async () => {
    const s = { ...snap("2026-11-18T12:00:00Z"), excluded_rows: 5 };
    expect((await worker.fetch(await put(s), env())).status).toBe(403);
  });

  test("a snapshot signed by another key is refused", async () => {
    const other = makeKeyPair();
    const s = snap(new Date(NOW).toISOString(), other);
    expect((await worker.fetch(await put(s), env())).status).toBe(403);
  });

  test("an older snapshot doesn't replace a newer one", async () => {
    const e = env();
    await worker.fetch(await put(snap("2026-11-18T12:00:00Z")), e);
    expect((await worker.fetch(await put(snap("2026-11-18T11:00:00Z")), e)).status).toBe(409);
  });

  test("made_at more than 5 minutes ahead is refused with a clear message", async () => {
    const e = env();
    const res = await worker.fetch(await put(snap("2026-11-18T12:06:00Z")), e);
    expect(res.status).toBe(400);
    expect((await bodyOf(res)).error).toMatch(/5 minutes ahead/);
    expect(e.store.held()).toBeUndefined();
    expect((await worker.fetch(await put(snap("2026-11-18T12:04:00Z")), e)).status).toBe(200);
  });

  test("a field outside the signed ones is refused, and nothing is stored", async () => {
    const e = env();
    const s = { ...snap("2026-11-18T12:00:00Z"), extra: "not signed" };
    expect((await worker.fetch(await put(s), e)).status).toBe(403);
    expect(e.store.held()).toBeUndefined();
  });

  test("the size limit counts bytes, not characters", async () => {
    const s = JSON.stringify(snap("2026-11-18T12:00:00Z"));
    // Under the limit in UTF-16 units, over it in UTF-8 bytes.
    const pad = "😀".repeat(Math.ceil((MAX_BYTES - s.length) / 4) + 10);
    const body = s.slice(0, -1) + `,"pad":"${pad}"}`;
    expect(body.length).toBeLessThan(MAX_BYTES);
    expect(new TextEncoder().encode(body).byteLength).toBeGreaterThan(MAX_BYTES);
    expect((await worker.fetch(await put(body), env())).status).toBe(413);
  });

  test("no public key configured: unhealthy, every route 503 naming it (tenth round, follow-up 5)", async () => {
    const e = { ...env(), SNAPSHOT_PUBLIC_KEYS: "REPLACE_WITH_PUBLIC_KEY_BASE64" };
    for (const r of [await put(snap("2026-11-18T12:00:00Z")), await get(), await digestGet()]) {
      const res = await worker.fetch(r, e);
      expect(res.status).toBe(503);
      expect(String((await bodyOf(res)).error)).toMatch(/^unhealthy: .*malformed/);
    }
  });

  test("not JSON, other paths and methods", async () => {
    const e = env();
    expect((await worker.fetch(await put("{"), e)).status).toBe(400);
    const X = "https://surface.example.com";
    expect((await worker.fetch(new Request(`${X}/other`), e)).status).toBe(404);
    expect((await worker.fetch(new Request(`${X}/snapshot`, { method: "POST" }), e)).status).toBe(405);
    expect((await worker.fetch(new Request(`${X}/snapshot`, { method: "POST" }), e)).headers.get("allow")).toBe("GET, DELETE");
    expect((await worker.fetch(new Request(`${X}/snapshot/digest`, { method: "DELETE" }), e)).status).toBe(405);
    // An unknown host is the plain 404 before the method is looked at.
    expect((await worker.fetch(new Request("https://x/snapshot", { method: "POST" }), e)).status).toBe(404);
  });
});

describe("every answer is private, no-store (Cache-Control)", () => {
  test("data, refusals, a 404 and a 405 all carry it", async () => {
    const e = env();
    const s = snap("2026-11-18T12:00:00Z");
    const answers = [
      await worker.fetch(await put(s), e),
      await worker.fetch(await get(), e),
      await worker.fetch(await digestGet(), e),
      await worker.fetch(new Request("https://surface.example.com/snapshot", { method: "GET" }), e),
      await worker.fetch(await get({ "cf-access-jwt-assertion": await ownerJwt({ aud: ["another-application"] }) }), e),
      await worker.fetch(new Request("https://surface.example.com/elsewhere", { method: "GET" }), e),
      await worker.fetch(new Request("https://surface.example.com/snapshot/digest", { method: "POST" }), e),
    ];
    expect(answers.slice(0, 3).map((r) => r.status)).toEqual([200, 200, 200]);
    // Anonymous and wrong audience: refused, never data.
    for (const r of answers.slice(3, 5)) expect([401, 403]).toContain(r.status);
    expect(answers.slice(5).map((r) => r.status)).toEqual([404, 405]);
    for (const r of answers) expect(r.headers.get("cache-control")).toBe("private, no-store");
  });
});

describe("store faults are 503, never cached", () => {
  const broken = (over: Partial<Storage>) => env(over);
  const fail = async () => {
    throw new Error("kv down");
  };
  test("a failed read", async () => {
    const e = broken({ get: fail });
    for (const r of [await get(), await put(snap("2026-11-18T12:00:00Z"))]) {
      const res = await worker.fetch(r, e);
      expect(res.status).toBe(503);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
    }
  });
  test("a failed write", async () => {
    const res = await worker.fetch(await put(snap("2026-11-18T12:00:00Z")), broken({ put: fail }));
    expect(res.status).toBe(503);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });
  test("a garbled stored value names the recovery", async () => {
    const e = env();
    e.store.raw().set("latest", "{garbled");
    for (const r of [await get(), await put(snap("2026-11-18T12:00:00Z"))]) {
      const res = await worker.fetch(r, e);
      expect(res.status).toBe(503);
      expect((await bodyOf(res)).error).toMatch(/set the Worker variable STORE_NAME to a new name/);
    }
  });
});

describe("Access on GET", () => {
  const status = async (token: string | null) => {
    const e = env();
    await worker.fetch(await put(snap("2026-11-18T12:00:00Z")), e);
    const headers: Record<string, string> = token === null ? {} : { "cf-access-jwt-assertion": token };
    return (await worker.fetch(new Request("https://surface.example.com/snapshot", { headers }), e)).status;
  };
  test("the owner reads", async () => {
    expect(await status(await ownerJwt())).toBe(200);
    expect(await status(await ownerJwt({ email: "OWNER@Example.com", aud: AUD }))).toBe(200);
  });
  test("no assertion, or garbage, is 403", async () => {
    expect(await status(null)).toBe(403);
    expect(await status("not.a.jwt")).toBe(403);
  });
  test("another identity, audience, issuer, an expired one, a forged one: 403", async () => {
    expect(await status(await ownerJwt({ email: "someone@example.com" }))).toBe(403);
    expect(await status(await ownerJwt({ aud: ["another-aud"] }))).toBe(403);
    expect(await status(await ownerJwt({ iss: "https://other.cloudflareaccess.com" }))).toBe(403);
    expect(await status(await ownerJwt({ exp: NOW / 1000 - 61 }))).toBe(403);
    expect(await status(await serviceJwt())).toBe(403); // the exporter can't read
    const forger = (await crypto.subtle.generateKey(
      { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair;
    expect(await status(await jwt({ ...base, email: OWNER }, { key: forger.privateKey }))).toBe(403);
    expect(await status(await jwt({ ...base, email: OWNER }, { kid: "unknown" }))).toBe(403);
  });
  test("the signing keys are cached", async () => {
    const before = certFetches;
    await status(await ownerJwt());
    await status(await ownerJwt());
    expect(certFetches - before).toBe(0);
  });
  test("unreadable signing keys are 503", async () => {
    const w = createWorker({ now: () => NOW + 3_600_000, fetch: async () => new Response("down", { status: 502 }) });
    const res = await w.fetch(await get(), env());
    expect(res.status).toBe(503);
  });
  test("blank Access settings are 503, naming the setting", async () => {
    for (const name of ["ACCESS_TEAM_DOMAIN", "APP_ACCESS_AUD", "INGEST_ACCESS_AUD", "OWNER_EMAIL", "PUBLISHER_CLIENT_ID", "PUBLISHER_TOKEN"]) {
      for (const r of [await get(), await put(snap("2026-11-18T12:00:00Z"))]) {
        const res = await worker.fetch(r, { ...env(), [name]: " " });
        expect(res.status).toBe(503);
        expect(res.headers.get("cache-control")).toBe("private, no-store");
        expect((await bodyOf(res)).error).toContain(name);
      }
    }
    const res = await worker.fetch(await get(), { ...env(), OWNER_EMAIL: "", APP_ACCESS_AUD: "" });
    expect((await bodyOf(res)).error).toMatch(/APP_ACCESS_AUD, OWNER_EMAIL are blank/);
  });
  test("a payload that is null, or not an object, is 403, not 503", async () => {
    const forged = async (payload: string) => {
      const head = b64u(JSON.stringify({ alg: "RS256", kid: "kid-1", typ: "JWT" }));
      const body = b64u(payload);
      const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", rsa.privateKey, new TextEncoder().encode(head + "." + body));
      return `${head}.${body}.${b64u(new Uint8Array(sig))}`;
    };
    for (const payload of ["null", "42", '"text"', "[1,2]", "true"]) expect(await status(await forged(payload))).toBe(403);
    const nullHead = `${b64u("null")}.${b64u(JSON.stringify({ ...base, email: OWNER }))}.${b64u("sig")}`;
    expect(await status(nullHead)).toBe(403);
  });
  test("exp has the same 60 seconds of leeway as nbf", async () => {
    expect(await status(await ownerJwt({ exp: NOW / 1000 - 59 }))).toBe(200);
    expect(await status(await ownerJwt({ exp: NOW / 1000 - 60 }))).toBe(403);
    expect(await status(await ownerJwt({ exp: NOW / 1000 - 3600 }))).toBe(403);
    expect(await status(await ownerJwt({ nbf: NOW / 1000 + 59 }))).toBe(200);
    expect(await status(await ownerJwt({ nbf: NOW / 1000 + 61 }))).toBe(403);
  });
});

describe("the team domain, in one form", () => {
  test("with or without https://, or with http://, the keys come from the https form", () => {
    for (const v of [TEAM, "example-team.cloudflareaccess.com", "http://example-team.cloudflareaccess.com/", " HTTPS://Example-Team.cloudflareaccess.com/ "])
      expect(teamOf({ ACCESS_TEAM_DOMAIN: v })).toBe(TEAM);
  });
  test("given without https://, the owner still reads, and the issuer must be the https form", async () => {
    const e = { ...env(), ACCESS_TEAM_DOMAIN: "example-team.cloudflareaccess.com" };
    const read = async (token: string) =>
      (await worker.fetch(new Request("https://surface.example.com/snapshot", { headers: { "cf-access-jwt-assertion": token } }), e)).status;
    expect(await read(await ownerJwt())).toBe(404); // through Access's check: no snapshot yet
    expect(await read(await ownerJwt({ iss: "example-team.cloudflareaccess.com" }))).toBe(403);
    expect(await read(await ownerJwt({ iss: "http://example-team.cloudflareaccess.com" }))).toBe(403);
  });
});

describe("an unknown key id", () => {
  // A team of its own, so the caches start empty.
  const team = "https://kid-team.cloudflareaccess.com";
  let t = NOW;
  let fetches = 0;
  const w = createWorker({
    now: () => t,
    fetch: async () => (fetches++, new Response(JSON.stringify({ keys: [jwk] }))),
  });
  const e = () => ({ ...env(), ACCESS_TEAM_DOMAIN: team });
  const read = async (kid: string) => {
    const token = await jwt({ ...base, iss: team, exp: t / 1000 + 3600, email: OWNER }, { kid });
    return (await w.fetch(new Request("https://surface.example.com/snapshot", { headers: { "cf-access-jwt-assertion": token } }), e())).status;
  };
  test("is remembered for a minute: 403 without fetching the key set again", async () => {
    expect(await read("kid-1")).toBe(404);
    expect(fetches).toBe(1);
    expect(await read("unknown-a")).toBe(403);
    expect(await read("unknown-a")).toBe(403);
    expect(await read("unknown-b")).toBe(403); // a new kid under a minute after a fetch: no fetch either
    expect(fetches).toBe(1);
    t += 61_000;
    expect(await read("unknown-a")).toBe(403);
    expect(fetches).toBe(2);
    expect(await read("unknown-a")).toBe(403);
    expect(await read("unknown-c")).toBe(403);
    expect(fetches).toBe(2);
    expect(await read("kid-1")).toBe(404); // the known key still reads, from the cache
    expect(fetches).toBe(2);
  });
});

describe("the entry module", () => {
  test("exports only the fetch handler and the Durable Object class, as workerd requires", async () => {
    const entry = await import("./src/index");
    expect(Object.keys(entry).sort()).toEqual(["SnapshotStore", "default"]);
    expect(typeof entry.default.fetch).toBe("function");
  });
});

describe("wrangler.toml", () => {
  test("has workers_dev and preview_urls false", () => {
    expect(wranglerProblems(readFileSync(join(import.meta.dir, "wrangler.toml"), "utf8"))).toEqual([]);
  });
  const R = 'routes = ["app-hostname.invalid/snapshot", "app-hostname.invalid/snapshot/digest", "app-hostname.invalid/answers", "app-hostname.invalid/devices", "app-hostname.invalid/outages", "app-hostname.invalid/alerts", "app-hostname.invalid/alerts/shown", "app-hostname.invalid/calendar", "app-hostname.invalid/mail", "app-hostname.invalid/life", "app-hostname.invalid/readings", "ingest-hostname.invalid/*"]\n';
  const V = '[vars]\nAPP_ORIGIN = "https://app-hostname.invalid"\nINGEST_HOSTNAME = "ingest-hostname.invalid"\n';
  const DO = '[[durable_objects.bindings]]\nname = "STORE"\nclass_name = "SnapshotStore"\n[[migrations]]\ntag = "v1"\nnew_sqlite_classes = ["SnapshotStore"]\n' + V;
  test("the check fails if either is missing or true", () => {
    expect(wranglerProblems('name = "x"\nworkers_dev = false\n' + R + DO)).toEqual(["preview_urls is missing (it must be false)"]);
    expect(wranglerProblems('workers_dev = true\npreview_urls = false\n' + R + DO)).toEqual(["workers_dev is true (it must be false)"]);
    expect(wranglerProblems('workers_dev = false\npreview_urls = false\n' + R + DO + '[env.dev]\nworkers_dev = true\n')).toEqual([
      "env.dev.workers_dev is true (it must be false)",
    ]);
  });
  test("the check fails without the Durable Object, or with a KV namespace", () => {
    const flags = "workers_dev = false\npreview_urls = false\n" + R;
    expect(wranglerProblems(flags + V)).toEqual([
      "the Durable Object binding STORE to SnapshotStore is missing",
      "no migration creates the SnapshotStore class",
    ]);
    expect(wranglerProblems(flags + '[[kv_namespaces]]\nbinding = "SNAPSHOTS"\nid = "x"\n' + DO)).toEqual([
      "a KV namespace is configured; the store is the Durable Object",
    ]);
  });

  // Round 2 of pull request 109, item 2: the Worker is bound only to the two data paths on the app
  // hostname and to the ingest hostname.
  const flags = "workers_dev = false\npreview_urls = false\n";
  test("the template's routes are exactly the data paths and the two answer posts on the app hostname and the whole ingest hostname", () => {
    const config = Bun.TOML.parse(readFileSync(join(import.meta.dir, "wrangler.toml"), "utf8")) as Record<string, unknown>;
    expect(config.routes).toEqual(["app-hostname.invalid/snapshot", "app-hostname.invalid/snapshot/digest", "app-hostname.invalid/answers", "app-hostname.invalid/devices", "app-hostname.invalid/outages", "app-hostname.invalid/alerts", "app-hostname.invalid/alerts/shown", "app-hostname.invalid/calendar", "app-hostname.invalid/mail", "app-hostname.invalid/life", "app-hostname.invalid/readings", "ingest-hostname.invalid/*"]);
    expect(routesFor("a.example.com", "i.example.com")).toEqual(["a.example.com/snapshot", "a.example.com/snapshot/digest", "a.example.com/answers", "a.example.com/devices", "a.example.com/outages", "a.example.com/alerts", "a.example.com/alerts/shown", "a.example.com/calendar", "a.example.com/mail", "a.example.com/life", "a.example.com/readings", "i.example.com/*"]);
  });
  test("the check fails on a broader, missing or extra route, a route in an environment, or a hostname setting that disagrees", () => {
    for (const routes of [
      '["app-hostname.invalid/*", "ingest-hostname.invalid/*"]',
      '["app-hostname.invalid/snapshot*", "app-hostname.invalid/snapshot/digest", "ingest-hostname.invalid/*"]',
      '["app-hostname.invalid/snapshot", "ingest-hostname.invalid/*"]',
      '["app-hostname.invalid/snapshot", "app-hostname.invalid/snapshot/digest", "ingest-hostname.invalid/*", "app-hostname.invalid/"]',
      '[{ pattern = "app-hostname.invalid/snapshot", custom_domain = true }]',
    ])
      expect([routes, wranglerProblems(flags + `routes = ${routes}\n` + DO).length]).toEqual([routes, 1]);
    expect(wranglerProblems(flags + DO)).toEqual([expect.stringContaining("routes must be the plain list")]);
    expect(wranglerProblems(flags + R + 'route = "app-hostname.invalid/*"\n' + DO)).toEqual([expect.stringContaining("a single route is set")]);
    expect(wranglerProblems(flags + R + DO + '[env.dev]\nroutes = ["x.example.com/*"]\n')).toEqual(["env.dev.routes is set; routes and hostnames come from the top level only"]);
    expect(wranglerProblems(flags + R + DO.replace('INGEST_HOSTNAME = "ingest-hostname.invalid"', 'INGEST_HOSTNAME = ""'))).toEqual([expect.stringContaining("vars.INGEST_HOSTNAME")]);
    expect(wranglerProblems(flags + R + DO.replace("https://app-hostname.invalid", "https://other.example.com"))).toEqual([expect.stringContaining("vars.APP_ORIGIN")]);
  });
  test("the deploy file: the operator's two hostnames in the routes and the settings, refused when blank, the same or not plain", () => {
    const template = readFileSync(join(import.meta.dir, "wrangler.toml"), "utf8");
    const r = renderDeployConfig(template, " App.Example.com ", "ingest.example.com");
    if (!("text" in r)) throw new Error(r.problems.join("; "));
    const config = Bun.TOML.parse(r.text) as Record<string, Record<string, unknown>>;
    expect(config.routes).toEqual(["app.example.com/snapshot", "app.example.com/snapshot/digest", "app.example.com/answers", "app.example.com/devices", "app.example.com/outages", "app.example.com/alerts", "app.example.com/alerts/shown", "app.example.com/calendar", "app.example.com/mail", "app.example.com/life", "app.example.com/readings", "ingest.example.com/*"]);
    expect([config.vars.APP_ORIGIN, config.vars.INGEST_HOSTNAME]).toEqual(["https://app.example.com", "ingest.example.com"]);
    expect(r.text).not.toContain("hostname.invalid");
    expect(wranglerProblems(r.text, { app: "app.example.com", ingest: "ingest.example.com" })).toEqual([]);
    for (const [app, ingest, why] of [
      ["", "ingest.example.com", "SURFACE_APP_HOST is blank"],
      ["app.example.com", " ", "SURFACE_INGEST_HOST is blank"],
      ["app.example.com", "app.example.com", "the same hostname"],
      ["https://app.example.com", "ingest.example.com", "SURFACE_APP_HOST is not a plain hostname"],
      ["app.example.com/x", "ingest.example.com", "SURFACE_APP_HOST is not a plain hostname"],
      ["app.example.com", "app-hostname.invalid", "SURFACE_INGEST_HOST is not a plain hostname"],
    ] as const) {
      const bad = renderDeployConfig(template, app, ingest);
      expect([app, ingest, "problems" in bad && bad.problems.some((p) => p.includes(why))]).toEqual([app, ingest, true]);
    }
  });
});

describe("Access on PUT", () => {
  const s = () => snap("2026-11-18T12:00:00Z");
  test("the owner's own assertion can't upload", async () => {
    expect((await worker.fetch(await put(s(), { "cf-access-jwt-assertion": await ownerJwt() }), env())).status).toBe(403);
  });
  test("the client id in common_name uploads; in sub alone (review round 1 of pull request 101, item 2), or neither a string, is refused", async () => {
    const withSub = await put(s(), { "cf-access-jwt-assertion": await serviceJwt({ common_name: undefined, sub: CLIENT_ID }) });
    expect((await worker.fetch(withSub, env())).status).toBe(403);
    const withName = await put(s(), { "cf-access-jwt-assertion": await serviceJwt({ common_name: CLIENT_ID, sub: "" }) });
    expect((await worker.fetch(withName, env())).status).toBe(200);
    const wrongSub = await put(s(), { "cf-access-jwt-assertion": await serviceJwt({ common_name: undefined, sub: "other.access" }) });
    expect((await worker.fetch(wrongSub, env())).status).toBe(403);
    for (const odd of [{ common_name: undefined, sub: undefined }, { common_name: 7, sub: ["x"] }, { common_name: null, sub: {} }]) {
      const e = env();
      const r = await put(s(), { "cf-access-jwt-assertion": await serviceJwt(odd) });
      expect((await worker.fetch(r, e)).status).toBe(403);
      expect(e.store.held()).toBeUndefined();
    }
    // The publisher header is still required with the id in sub.
    const r = await put(s(), { "cf-access-jwt-assertion": await serviceJwt({ common_name: undefined, sub: CLIENT_ID }), "x-surface-publisher": "wrong" });
    expect((await worker.fetch(r, env())).status).toBe(403);
  });
  test("another service token can't upload", async () => {
    const r = await put(s(), { "cf-access-jwt-assertion": await serviceJwt({ common_name: "other.access" }) });
    expect((await worker.fetch(r, env())).status).toBe(403);
  });
  test("the publisher header is required and must match", async () => {
    const e = env();
    const r = new Request("https://ingest.example.com/snapshot", {
      method: "PUT",
      body: JSON.stringify(s()),
      headers: { "cf-access-jwt-assertion": await serviceJwt() },
    });
    expect((await worker.fetch(r, e)).status).toBe(403);
    expect((await worker.fetch(await put(s(), { "x-surface-publisher": "wrong" }), e)).status).toBe(403);
    expect(e.store.held()).toBeUndefined();
  });
  test("no assertion at all can't upload", async () => {
    const r = new Request("https://ingest.example.com/snapshot", {
      method: "PUT",
      body: JSON.stringify(s()),
      headers: { "x-surface-publisher": PUBLISHER },
    });
    expect((await worker.fetch(r, env())).status).toBe(403);
  });
});

describe("the exporter's --put, against this Worker in-process", () => {
  // Made-up values only. Access is played by the fetch below: it lets the request through only
  // with the service token's two headers, drops them, and adds its assertion, as Access does.
  const ID = "service-token-id-example";
  const SECRET = "service-token-secret-example";
  const putEnv = {
    SURFACE_PUT_HOST: "ingest.example.com",
    SURFACE_ACCESS_CLIENT_ID: ID,
    SURFACE_ACCESS_CLIENT_SECRET: SECRET,
    SURFACE_PUBLISHER_TOKEN: PUBLISHER,
  };
  const dir = mkdtempSync(join(tmpdir(), "surface-put-"));
  const keyFile = join(dir, "surface.key");
  // --put implies --strict, so it uploads a clean record: no malformed row, and a plain line for each.
  // A git checkout at its upstream's tip, so a revision is signed (--put refuses without one).
  const record = gitRecord(tempRecord([
    "| P1 | Tidy the garage shelves. | Cain | Sort the bins. | | Shelves sorted. | 2026-11-01 |",
    "| P2 | Pick the reminder time. | Robin | Choose a time. | Robin's pick | The reminder fires. | 2026-11-02 |",
  ], [plainLine("P1", { title: "Tidy the garage shelves" }), plainLine("P2", { title: "Pick the reminder time", move: "you" })]));
  const run = ["--record", record, "--private-terms", join(FIX, "private-terms.txt"), "--config", join(FIX, "exporter.json")];
  const URL_ = "https://ingest.example.com/snapshot";
  // The exporter dates its snapshot now, so this Worker reads the real clock.
  const live = createWorker({ now: () => Date.now(), fetch: deps.fetch });

  function harness(e: Env) {
    const calls: { url: string; headers: Headers }[] = [];
    const fetchVia = async (url: string, init: RequestInit) => {
      const h = new Headers(init.headers);
      calls.push({ url, headers: h });
      if (h.get("cf-access-client-id") !== ID || h.get("cf-access-client-secret") !== SECRET)
        return new Response("Forbidden", { status: 403 });
      h.delete("cf-access-client-id");
      h.delete("cf-access-client-secret");
      h.set("cf-access-jwt-assertion", await serviceJwt({ exp: Date.now() / 1000 + 3600 }));
      return live.fetch(new Request(url, { method: init.method, body: init.body, headers: h }), e);
    };
    return { calls, fetch: fetchVia };
  }
  const capture = async (f: () => Promise<number>) => {
    const lines: string[] = [];
    const err = console.error, log = console.log;
    console.error = console.log = (m: string) => void lines.push(String(m));
    try {
      return { code: await f(), out: lines.join("\n") };
    } finally {
      console.error = err;
      console.log = log;
    }
  };

  beforeAll(async () => {
    await capture(() => exporter(["--keygen", dir]));
  });
  const workerEnv = () => ({ ...env(), SNAPSHOT_PUBLIC_KEYS: readFileSync(join(dir, "surface.pub.entry"), "utf8").trim() });
  // The approval flags a dry run with the key prints for exactly these bytes (seventh round).
  const approval = async (r = run, extra: string[] = []) => {
    primeLastUpload(keyFile, r[r.indexOf("--record") + 1]);
    return approvalOf((await capture(() => exporter([...r, "--dry-run", "--key", keyFile, "--report", reportPath(), ...extra]))).out);
  };

  test("a signed snapshot is stored: 200, exit 0, the status and the Worker's message printed", async () => {
    const e = workerEnv();
    const h = harness(e);
    const { code, out } = await capture(async () => exporter([...run, "--key", keyFile, "--put", URL_, ...(await approval())], { fetch: h.fetch, env: putEnv }));
    expect(code).toBe(0);
    expect(out).toMatch(/PUT https:\/\/ingest\.example\.com\/snapshot: 200 stored /);
    expect(h.calls.length).toBe(1);
    expect(h.calls[0].headers.get("x-surface-publisher")).toBe(PUBLISHER);
    const stored = e.store.held()!.snapshot;
    expect((stored.items as unknown[]).length).toBeGreaterThan(0);
    expect(out).not.toContain(SECRET);
    expect(out).not.toContain(PUBLISHER);
  });

  test("a refusal is exit 1 with the Worker's message", async () => {
    const e = workerEnv();
    const h = harness(e);
    const env2 = { ...putEnv, SURFACE_PUBLISHER_TOKEN: "wrong" };
    const { code, out } = await capture(async () => exporter([...run, "--key", keyFile, "--put", URL_, ...(await approval())], { fetch: h.fetch, env: env2 }));
    expect(code).toBe(1);
    expect(out).toContain("403 the publisher header is missing or wrong");
    expect(e.store.held()).toBeUndefined();
  });

  test("Access refusing the token is exit 1", async () => {
    const h = harness(workerEnv());
    const env2 = { ...putEnv, SURFACE_ACCESS_CLIENT_SECRET: "wrong" };
    const { code, out } = await capture(async () => exporter([...run, "--key", keyFile, "--put", URL_, ...(await approval())], { fetch: h.fetch, env: env2 }));
    expect(code).toBe(1);
    expect(out).toContain(": 403");
    // Only the Worker's JSON message is ever printed, never another body.
    expect(out).not.toContain("Forbidden");
  });

  test("the fixture record, with its malformed rows and leftovers, is refused under --put before any request", async () => {
    const h = harness(workerEnv());
    const fixtureRun = ["--record", gitRecordFrom(join(FIX, "record")), ...run.slice(2)];
    // Another record's line: the last-upload file from the tests above would refuse it first (exit 2).
    rmSync(lastUploadFile(keyFile), { force: true });
    const flags = await approval();
    primeLastUpload(keyFile, fixtureRun[1]);
    const { code } = await capture(async () => exporter([...fixtureRun, "--key", keyFile, "--put", URL_, ...flags], { fetch: h.fetch, env: putEnv }));
    expect(code).toBe(1);
    expect(h.calls.length).toBe(0);
  });

  test("a failed upload leaves an existing --out file as it was", async () => {
    const out = join(dir, "kept.json");
    writeFileSync(out, "the earlier file\n");
    for (const f of [
      async () => new Response(JSON.stringify({ error: "no" }), { status: 400 }),
      async () => new Response(JSON.stringify({ error: "no" }), { status: 500 }),
      async () => {
        throw new Error("connection refused");
      },
    ]) {
      const r = await capture(async () => exporter([...run, "--key", keyFile, "--out", out, "--put", URL_, ...(await approval())], { fetch: f, env: putEnv, sleep: noWait }));
      expect(r.code).not.toBe(0);
      expect(readFileSync(out, "utf8")).toBe("the earlier file\n");
    }
    // A stored upload writes it.
    const h = harness(workerEnv());
    expect((await capture(async () => exporter([...run, "--key", keyFile, "--out", out, "--put", URL_, ...(await approval())], { fetch: h.fetch, env: putEnv }))).code).toBe(0);
    expect(JSON.parse(readFileSync(out, "utf8")).sig).toBeString();
  });

  test("an older snapshot is 409, exit 1", async () => {
    const e = workerEnv();
    const kid = readFileSync(join(dir, "surface.pub.entry"), "utf8").split(":")[0];
    e.store.raw().set("latest", { id: "f".repeat(64), made_at: "2999-01-01T00:00:00.000Z", received_at: "2026-11-18T12:00:00.000Z", key_id: kid, revision: null, snapshot: {} });
    const h = harness(e);
    const { code, out } = await capture(async () => exporter([...run, "--key", keyFile, "--put", URL_, ...(await approval())], { fetch: h.fetch, env: putEnv }));
    expect(code).toBe(1);
    expect(out).toContain("409 older than the stored snapshot");
  });

  test("a missing variable is exit 2 before any request", async () => {
    for (const name of Object.keys(putEnv)) {
      const h = harness(workerEnv());
      const env2: Record<string, string | undefined> = { ...putEnv, [name]: undefined };
      const { code, out } = await capture(async () => exporter([...run, "--key", keyFile, "--put", URL_, ...(await approval())], { fetch: h.fetch, env: env2 }));
      expect(code).toBe(2);
      expect(out).toContain(name);
      expect(h.calls.length).toBe(0);
    }
  });

  test("no answer at all is an unknown remote outcome: exit 3, after reconciling (and a read-back that fails too)", async () => {
    let tries = 0;
    let reads = 0;
    const { code, out } = await capture(async () =>
      exporter([...run, "--key", keyFile, "--put", URL_, ...(await approval())], {
        fetch: async (_url, init) => {
          if (init.method === "GET") reads++;
          else tries++;
          throw new Error("connection refused");
        },
        env: putEnv,
        sleep: noWait,
      }),
    );
    expect(code).toBe(3);
    expect(tries).toBe(3);
    expect(reads).toBe(1);
    expect(out).toContain("the read-back failed");
    expect(out).toContain("no answer");
    expect(out).toContain("upload: unknown remote outcome");
  });

  test("the URL must be https, on SURFACE_PUT_HOST, exactly /snapshot, with no credentials, query or fragment: else exit 2 before any request", async () => {
    const cases: [string, Record<string, string | undefined>, RegExp][] = [
      ["http://surface.example.com/snapshot", putEnv, /must be https/],
      ["https://elsewhere.example.com/snapshot", putEnv, /host is not SURFACE_PUT_HOST/],
      ["https://user:pw@surface.example.com/snapshot", putEnv, /credentials/],
      [URL_, { ...putEnv, SURFACE_PUT_HOST: undefined }, /SURFACE_PUT_HOST/],
      ["not a url", putEnv, /not a URL/],
      ["https://surface.example.com/other", putEnv, /path must be exactly \/snapshot/],
      ["https://surface.example.com/snapshot/", putEnv, /path must be exactly \/snapshot/],
      ["https://surface.example.com/", putEnv, /path must be exactly \/snapshot/],
      ["https://surface.example.com/snapshot?x=1", putEnv, /query string or fragment/],
      ["https://surface.example.com/snapshot?", putEnv, /query string or fragment/],
      ["https://surface.example.com/snapshot#a", putEnv, /query string or fragment/],
      ["https://surface.example.com/snapshot#", putEnv, /query string or fragment/],
    ];
    for (const [url, env2, why] of cases) {
      const h = harness(workerEnv());
      const out = join(dir, "never.json");
      const r = await capture(() => exporter([...run, "--key", keyFile, "--out", out, "--put", url], { fetch: h.fetch, env: env2 }));
      expect([url, r.code]).toEqual([url, 2]);
      expect(r.out).toMatch(why);
      expect(r.out).not.toContain("pw@");
      expect(h.calls.length).toBe(0);
      expect(existsSync(out)).toBe(false);
    }
  });

  // A fetch that follows redirects unless told not to, as fetch does, recording every request.
  function redirecting(location: string) {
    const calls: { url: string; headers: Headers }[] = [];
    const f = async (url: string, init: RequestInit): Promise<Response> => {
      calls.push({ url, headers: new Headers(init.headers) });
      if (url === URL_) {
        const res = new Response(null, { status: 307, headers: { location } });
        return init.redirect === "manual" ? res : f(location, init);
      }
      return new Response(JSON.stringify({ stored: "x" }));
    };
    return { calls, fetch: f };
  }

  test("a 307 to another host is refused: the other host gets no request and no header", async () => {
    const r = redirecting("https://elsewhere.example.net/collect");
    const { code, out } = await capture(async () => exporter([...run, "--key", keyFile, "--put", URL_, ...(await approval())], { fetch: r.fetch, env: putEnv }));
    expect(code).toBe(1);
    expect(out).toContain(REDIRECTED);
    expect(r.calls.length).toBe(1);
    expect(r.calls.some((c) => c.url.includes("elsewhere"))).toBe(false);
    for (const v of [ID, SECRET, PUBLISHER]) expect(out).not.toContain(v);
  });

  test("a redirect from the first host to itself (an Access login) is refused likewise", async () => {
    const r = redirecting("https://surface.example.com/cdn-cgi/access/login?x=1");
    const { code, out } = await capture(async () => exporter([...run, "--key", keyFile, "--put", URL_, ...(await approval())], { fetch: r.fetch, env: putEnv }));
    expect(code).toBe(1);
    expect(out).toContain("Access redirected: the service token or its Service Auth policy is wrong");
    expect(r.calls.length).toBe(1);
    expect(r.calls[0].url).toBe(URL_);
  });

  test("the printed message is the Worker's JSON message only, at most 200 characters", async () => {
    const long = "x".repeat(500);
    const f = async () => new Response(JSON.stringify({ error: long, extra: "not printed" }), { status: 400 });
    // (a 4xx: a server rejection, no reconciling)
    const r1 = await capture(async () => exporter([...run, "--key", keyFile, "--put", URL_, ...(await approval())], { fetch: f, env: putEnv }));
    expect(r1.code).toBe(1);
    expect(r1.out).toContain("x".repeat(200));
    expect(r1.out).not.toContain("x".repeat(201));
    expect(r1.out).not.toContain("not printed");
    const html = async () => new Response("<html>secret-ish page</html>", { status: 502 });
    const r2 = await capture(async () => exporter([...run, "--key", keyFile, "--put", URL_, ...(await approval())], { fetch: html, env: putEnv, sleep: noWait }));
    expect(r2.code).toBe(3);
    expect(r2.out).not.toContain("secret-ish");
  });

  test("--put with no url, or with --dry-run, is exit 2", async () => {
    const h = harness(workerEnv());
    expect((await capture(() => exporter([...run, "--key", keyFile, "--put"], { fetch: h.fetch, env: putEnv }))).code).toBe(2);
    expect((await capture(async () => exporter([...run, "--dry-run", "--put", URL_, ...(await approval())], { fetch: h.fetch, env: putEnv }))).code).toBe(2);
    expect(h.calls.length).toBe(0);
  });
});

describe("sixth round: the Durable Object compares and writes atomically", () => {
  test("concurrent PUTs, newer and older, interleaved at every storage step: the newer is held, the older gets 409", async () => {
    // Each storage call yields several times, so without the lock the older's read could pass
    // before the newer's write lands.
    const yieldMany = async () => {
      for (let i = 0; i < 5; i++) await Promise.resolve();
    };
    for (const order of [0, 1]) {
      const e = env({}, yieldMany);
      const newer = snap("2026-11-18T12:00:00Z");
      const older = snap("2026-11-18T11:00:00Z");
      const reqs = order ? [put(older), put(newer)] : [put(newer), put(older)];
      const res = await Promise.all((await Promise.all(reqs)).map((r) => worker.fetch(r, e)));
      expect(e.store.held()!.made_at).toBe(newer.made_at);
      const [newerRes, olderRes] = order ? [res[1], res[0]] : [res[0], res[1]];
      // The older lands first and is replaced, or comes second and is refused: never held. Which one
      // reaches the store first depends on the signature checks' timing, so either is allowed.
      expect(newerRes.status).toBe(200);
      expect([200, 409]).toContain(olderRes.status);
    }
  });
  test("the same snapshot again is 200 naming the same identity, and nothing is rewritten", async () => {
    const e = env();
    const s = snap("2026-11-18T12:00:00Z");
    const first = await bodyOf(await worker.fetch(await put(s), e));
    const real = e.store.raw();
    const before = real.get("latest");
    const second = await bodyOf(await worker.fetch(await put(s), e));
    expect(second.id).toBe(first.id);
    expect(second.already).toBe(true);
    expect(real.get("latest")).toBe(before);
    expect(first.id).toMatch(/^[0-9a-f]{64}$/);
    expect(first.id).toBe(await snapshotId(s));
  });
  test("a 409 names the identity held", async () => {
    const e = env();
    const a = await bodyOf(await worker.fetch(await put(snap("2026-11-18T12:00:00Z")), e));
    const res = await worker.fetch(await put(snap("2026-11-18T11:00:00Z")), e);
    expect(res.status).toBe(409);
    expect((await bodyOf(res)).id).toBe(a.id);
  });
  test("STORE_NAME starts an empty store: the recovery for a wedged one", async () => {
    const e = env();
    e.store.raw().set("latest", "{garbled");
    expect((await worker.fetch(await get(), e)).status).toBe(503);
    const fresh = { ...e, STORE_NAME: "latest-2" };
    expect((await worker.fetch(await get(), fresh)).status).toBe(404);
    expect((await worker.fetch(await put(snap("2026-11-18T12:00:00Z")), fresh)).status).toBe(200);
    expect((await worker.fetch(await get(), fresh)).status).toBe(200);
  });
});

describe("sixth round: key match and rotation", () => {
  const next = makeKeyPair();
  const snapWith = (k: typeof next, when: string) => snap(when, k);
  test("a snapshot verifies under the listed key its key_id names, in any order", async () => {
    for (const list of [`${keys.publicEntry},${next.publicEntry}`, `${next.publicEntry}, ${keys.publicEntry}`]) {
      const e = { ...env(), SNAPSHOT_PUBLIC_KEYS: list };
      expect((await worker.fetch(await put(snapWith(keys, "2026-11-18T11:00:00Z")), e)).status).toBe(200);
      expect((await worker.fetch(await put(snapWith(next, "2026-11-18T12:00:00Z")), e)).status).toBe(200);
    }
  });
  test("the rotation: add the new key, switch the exporter, retire the old; the old key is then refused", async () => {
    const e = env();
    // 1. Only the old key.
    expect((await worker.fetch(await put(snapWith(keys, "2026-11-18T10:00:00Z")), e)).status).toBe(200);
    expect((await worker.fetch(await put(snapWith(next, "2026-11-18T10:30:00Z")), e)).status).toBe(403);
    // 2. Both listed: the exporter switches to the new key.
    const both = { ...e, SNAPSHOT_PUBLIC_KEYS: `${keys.publicEntry},${next.publicEntry}` };
    expect((await worker.fetch(await put(snapWith(next, "2026-11-18T11:00:00Z")), both)).status).toBe(200);
    // 3. The old one retired (or removed): an upload signed by it is refused.
    for (const list of [`${keys.publicEntry}:retired,${next.publicEntry}`, next.publicEntry]) {
      const after = { ...e, SNAPSHOT_PUBLIC_KEYS: list };
      const res = await worker.fetch(await put(snapWith(keys, "2026-11-18T12:00:00Z")), after);
      expect(res.status).toBe(403);
      // One message for a retired key and a bad signature (eighth round).
      expect((await bodyOf(res)).error).toBe(SIGNATURE_REFUSED);
    }
    expect((await worker.fetch(await put(snapWith(next, "2026-11-18T12:00:00Z")), { ...e, SNAPSHOT_PUBLIC_KEYS: next.publicEntry })).status).toBe(200);
  });
  test("a list with a mistake in it is no list: a bare key, an id that isn't its key's, a duplicate, garbage", async () => {
    const [id, raw] = keys.publicEntry.split(":");
    for (const list of ["nonsense, ,REPLACE_WITH_PUBLIC_KEY_BASE64", keys.publicRaw, `${"0".repeat(16)}:${raw}`, `${keys.publicEntry},${keys.publicEntry}`, `${keys.publicEntry},x`, `${id}:${raw}:old`, ""]) {
      const res = await worker.fetch(await put(snap("2026-11-18T12:00:00Z")), { ...env(), SNAPSHOT_PUBLIC_KEYS: list });
      expect([list, res.status]).toEqual([list, 503]);
    }
    // Every key retired: no active key, and the Worker says it is unhealthy on every route.
    for (const r of [await put(snap("2026-11-18T12:00:00Z")), await get()]) {
      const res = await worker.fetch(r, { ...env(), SNAPSHOT_PUBLIC_KEYS: `${keys.publicEntry}:retired` });
      expect(res.status).toBe(503);
      expect((await bodyOf(res)).error).toBe("unhealthy: the Worker has no active public key configured");
    }
  });
  test("an unknown version, app or purpose is refused even with a good key", async () => {
    for (const over of [{ version: 1 }, { version: 4 }, { app: "x" }, { purpose: "command" }]) {
      const res = await worker.fetch(await put({ ...snap("2026-11-18T12:00:00Z"), ...over }), env());
      expect([over, res.status]).toEqual([over, 403]);
    }
  });
});

describe("seventh round: the store's ordering", () => {
  const thief = makeKeyPair();
  const kidOf = (k: typeof thief) => k.publicEntry.split(":")[0];
  const commit = (c: string) => c.repeat(40);
  // A value the store holds, as the Worker writes it.
  const heldAs = (over: Partial<Stored>): Stored => ({
    id: "e".repeat(64),
    made_at: "2026-11-18T11:00:00.000Z",
    received_at: "2026-11-18T11:00:01.000Z",
    key_id: kidOf(keys),
    revision: null,
    snapshot: { held: true },
    ...over,
  });
  test("a retired key wrote a far-future snapshot; a valid key then succeeds", async () => {
    const e = { ...env(), SNAPSHOT_PUBLIC_KEYS: `${thief.publicEntry},${keys.publicEntry}` };
    // While the stolen key is still active, its snapshot dated far ahead (from before the bound, or a
    // skewed Worker clock) and with a far-ahead revision holds the store: a valid key's newer one is 409.
    e.store.raw().set("latest", heldAs({ key_id: kidOf(thief), made_at: "2999-01-01T00:00:00.000Z", revision: { seq: 999_999_999, commit: commit("a"), policy: POLICY } }));
    expect((await worker.fetch(await put(snap("2026-11-18T12:00:00Z")), e)).status).toBe(409);
    // Its key retired: any valid snapshot replaces it, whatever its made_at or revision.
    const retired = { ...e, SNAPSHOT_PUBLIC_KEYS: `${thief.publicEntry}:retired,${keys.publicEntry}` };
    const res = await worker.fetch(await put(snap("2026-11-18T11:30:00Z")), retired);
    expect(res.status).toBe(200);
    expect((await bodyOf(res)).replaced_retired).toBe(true);
    expect(e.store.held()!.made_at).toBe("2026-11-18T11:30:00.000Z");
    // And the stolen key's own uploads are refused.
    expect((await worker.fetch(await put(snap("2026-11-18T12:01:00Z", thief)), retired)).status).toBe(403);
  });
  test("a held snapshot signed by a key no longer listed at all is replaced the same way", async () => {
    const e = env();
    e.store.raw().set("latest", heldAs({ key_id: kidOf(thief), made_at: "2999-01-01T00:00:00.000Z" }));
    expect((await worker.fetch(await put(snap("2026-11-18T11:00:00Z")), e)).status).toBe(200);
  });
  test("a skewed-future made_at is refused, and so is one older than the maximum age", async () => {
    const e = env();
    for (const when of ["2026-11-18T12:05:01Z", "2027-01-01T00:00:00Z"]) {
      const res = await worker.fetch(await put(snap(when)), e);
      expect([when, res.status]).toEqual([when, 400]);
    }
    const old = new Date(NOW - MAX_AGE_MS - 60_000).toISOString();
    const res = await worker.fetch(await put(snap(old)), e);
    expect(res.status).toBe(400);
    expect((await bodyOf(res)).error).toMatch(/more than 24 hours old/);
    expect(e.store.held()).toBeUndefined();
    expect((await worker.fetch(await put(snap(new Date(NOW - MAX_AGE_MS + 60_000).toISOString())), e)).status).toBe(200);
  });
  test("the server's receipt time is stored beside the snapshot", async () => {
    const e = env();
    const res = await worker.fetch(await put(snap("2026-11-18T11:59:00Z")), e);
    expect((await bodyOf(res)).received_at).toBe(new Date(NOW).toISOString());
    expect(e.store.held()!.received_at).toBe(new Date(NOW).toISOString());
    expect(e.store.held()!.key_id).toBe(kidOf(keys));
    // GET returns the signed snapshot only, not the receipt.
    expect(Object.keys(await bodyOf(await worker.fetch(await get(), e)))).not.toContain("received_at");
  });
  test("the record revision is the precondition: newest revision wins, whatever made_at says", async () => {
    const e = env();
    expect((await worker.fetch(await put(snap("2026-11-18T11:00:00Z", keys, { seq: 5, commit: commit("b") })), e)).status).toBe(200);
    // A lower revision, though newer by made_at: 409.
    const lower = await worker.fetch(await put(snap("2026-11-18T11:30:00Z", keys, { seq: 4, commit: commit("c") })), e);
    expect(lower.status).toBe(409);
    expect((await bodyOf(lower)).error).toMatch(/older record revision/);
    // Another commit at the same revision: 409.
    const other = await worker.fetch(await put(snap("2026-11-18T11:30:00Z", keys, { seq: 5, commit: commit("d") })), e);
    expect(other.status).toBe(409);
    expect((await bodyOf(other)).error).toMatch(/another commit/);
    // A higher revision, though older by made_at: stored.
    expect((await worker.fetch(await put(snap("2026-11-18T10:00:00Z", keys, { seq: 6, commit: commit("e") })), e)).status).toBe(200);
    // The same commit again with other bytes, older or newer by made_at: 409 (ninth round: one snapshot
    // per revision; tenth round: the same policy digest, so the message names the time).
    for (const when of ["2026-11-18T09:00:00Z", "2026-11-18T11:45:00Z"]) {
      const same = await worker.fetch(await put(snap(when, keys, { seq: 6, commit: commit("e") })), e);
      expect(same.status).toBe(409);
      expect((await bodyOf(same)).error).toBe(SAME_REVISION_TIME);
    }
    // Without a revision on either side, made_at decides.
    expect((await worker.fetch(await put(snap("2026-11-18T11:40:00Z")), e)).status).toBe(409);
  });
  test("version 1 is refused: a version 1 blob, validly signed in its own form, replayed", async () => {
    // Version 1's signed bytes: {version, made_at, threads, excluded_rows, skipped_rows}, no app,
    // purpose or key id inside them.
    const v2 = snap("2026-11-18T12:00:00Z");
    const v1Signed = { version: 1, made_at: v2.made_at, threads: v2.threads, excluded_rows: v2.excluded_rows, skipped_rows: v2.skipped_rows };
    const sig = toBase64(new Uint8Array(sign(null, new TextEncoder().encode(canonical(v1Signed)), privateKey(keys.privatePem))));
    const v1 = { ...v1Signed, sig, key_id: v2.key_id };
    const e = env();
    const res = await worker.fetch(await put(v1), e);
    expect(res.status).toBe(403);
    expect(e.store.held()).toBeUndefined();
    // The same blob dressed as version 2 doesn't verify either: the signed bytes differ.
    const dressed = { ...v1, version: 2, app: v2.app, purpose: v2.purpose, revision: null };
    expect((await worker.fetch(await put(dressed), e)).status).toBe(403);
    expect(signedBytes(v2).length).toBeGreaterThan(0);
  });
  test("the Roadmap: a version 3 snapshot, each thread with its phase, is stored and served as signed", async () => {
    const e = env();
    const v3 = snap("2026-11-18T12:00:00Z");
    expect(v3.version).toBe(3);
    expect((await worker.fetch(await put(v3), e)).status).toBe(200);
    const served = (await bodyOf(await worker.fetch(await get(), e))) as { threads: { phase: string }[] };
    expect(served.threads.map((t) => t.phase)).toEqual(v3.threads.map((t) => t.phase));
    // A phase taken out, or one put on that the signature never covered, is refused.
    const noPhase = { ...v3, threads: v3.threads.map(({ phase: _p, ...t }) => t) };
    expect((await worker.fetch(await put(noPhase), env())).status).toBe(403);
    const changed = { ...v3, threads: v3.threads.map((t) => ({ ...t, phase: t.phase === "later" ? "next" : "later" })) };
    expect((await worker.fetch(await put(changed), env())).status).toBe(403);
  });
  test("version 2 (no phase) is no longer read: validly signed in its own form, it is refused (snapshot version 4)", async () => {
    const e = env();
    const v3 = snap("2026-11-18T12:00:00Z");
    const v2Signed = { ...v3, version: 2, threads: v3.threads.map(({ phase: _p, ...t }) => t) };
    const { sig: _s, ...unsigned } = v2Signed;
    const sig = toBase64(new Uint8Array(sign(null, new TextEncoder().encode(canonical(unsigned)), privateKey(keys.privatePem))));
    expect((await worker.fetch(await put({ ...v2Signed, sig }), e)).status).toBe(403);
    expect(e.store.held()).toBeUndefined();
    expect((await worker.fetch(await put({ ...v3, version: 2 }), env())).status).toBe(403);
  });
  test("an older version 2 blob replayed is 409 naming the identity held", async () => {
    const e = env();
    const older = snap("2026-11-18T11:00:00Z");
    const newer = snap("2026-11-18T11:30:00Z");
    expect((await worker.fetch(await put(older), e)).status).toBe(200);
    expect((await worker.fetch(await put(newer), e)).status).toBe(200);
    const res = await worker.fetch(await put(older), e);
    expect(res.status).toBe(409);
    expect((await bodyOf(res)).id).toBe(await snapshotId(newer));
    expect(e.store.held()!.id).toBe(await snapshotId(newer));
  });
});

describe("snapshot version 4: the plain lines", () => {
  // The synthetic record's plain lines (export/fixtures/synthetic/state/surface.md), signed by the exporter.
  const snap4 = (when: string, revision: { seq: number; commit: string } | null = null) =>
    signSnapshot(buildSnapshot(join(FIX, "synthetic"), policy, new Date(when), revision ? { policy: POLICY, ...revision } : null).snapshot, privateKey(keys.privatePem), policy);
  // Signed as given, past the exporter's gate: what a broken or hostile signer could send.
  const signRaw = (v: Record<string, unknown>) => {
    const { sig: _s, ...rest } = v;
    return { ...rest, sig: toBase64(new Uint8Array(sign(null, signedBytes(rest), privateKey(keys.privatePem)))) };
  };

  test("a version 4 snapshot is stored and served unchanged", async () => {
    const e = env();
    const v4 = snap4("2026-11-18T12:00:00Z");
    expect(v4.version).toBe(4);
    const res = await worker.fetch(await put(v4), e);
    expect(res.status).toBe(200);
    expect((await bodyOf(res)).id).toBe(await snapshotId(v4));
    const served = await worker.fetch(await get(), e);
    expect(await served.json()).toEqual(v4);
    expect(served.headers.get(SNAPSHOT_AT_HEADER)).toBe(v4.made_at);
  });

  test("version 3 is still taken; a version 4 then replaces it in the store's order", async () => {
    const e = env();
    expect((await worker.fetch(await put(snap("2026-11-18T11:00:00Z")), e)).status).toBe(200);
    expect((await worker.fetch(await put(snap4("2026-11-18T11:30:00Z")), e)).status).toBe(200);
    expect(((await bodyOf(await worker.fetch(await get(), e))) as { version: number }).version).toBe(4);
    // By revision too: the first version 4 upload goes over the live version 3 one at a higher seq.
    const r = env();
    const commit = (c: string) => c.repeat(40);
    const v3 = signSnapshot(buildSnapshotV3(join(FIX, "synthetic"), policy, new Date("2026-11-18T11:00:00Z"), { seq: 5, commit: commit("a"), policy: POLICY }).snapshot, privateKey(keys.privatePem), policy);
    expect((await worker.fetch(await put(v3), r)).status).toBe(200);
    expect((await worker.fetch(await put(snap4("2026-11-18T11:30:00Z", { seq: 6, commit: commit("b") })), r)).status).toBe(200);
    expect(r.store.held()!.snapshot.version).toBe(4);
  });

  test("a malformed version 4, validly signed in that shape, is refused and nothing is stored", async () => {
    type Loose = Record<string, unknown> & { items: Record<string, unknown>[]; themes: Record<string, unknown>[] };
    const good: Loose = JSON.parse(JSON.stringify(snap4("2026-11-18T12:00:00Z")));
    const bad: [string, (s: Loose) => void][] = [
      ["a title over 60 characters", (s) => void (s.items[0].title = "x".repeat(61))],
      ["a move off the list", (s) => void (s.items[0].move = "soon")],
      ["fresh as a string", (s) => void (s.items[0].fresh = "yes")],
      ["themes out of order", (s) => void s.themes.reverse()],
      ["paused over count", (s) => void (s.themes[0].paused = 1)],
      ["no unwritten_rows", (s) => void delete s.unwritten_rows],
      ["threads beside items", (s) => void (s.threads = [])],
      ["an item field outside the schema", (s) => void (s.items[0].note = "x")],
    ];
    for (const [what, f] of bad) {
      const s = JSON.parse(JSON.stringify(good));
      f(s);
      const e = env();
      const res = await worker.fetch(await put(signRaw(s)), e);
      expect([what, res.status, (await bodyOf(res)).error]).toEqual([what, 403, SIGNATURE_REFUSED]);
      expect(e.store.held()).toBeUndefined();
    }
    // Version 4's fields under version 3, and version 3's under version 4, are refused too.
    expect((await worker.fetch(await put(signRaw({ ...good, version: 3 })), env())).status).toBe(403);
    expect((await worker.fetch(await put(signRaw({ ...snap("2026-11-18T12:00:00Z"), version: 4 })), env())).status).toBe(403);
  });

  test("the made_at window and the key list hold for version 4", async () => {
    expect((await worker.fetch(await put(snap4("2026-11-18T12:06:00Z")), env())).status).toBe(400);
    expect((await worker.fetch(await put(snap4("2026-11-17T11:00:00Z")), env())).status).toBe(400);
    const other = makeKeyPair();
    const foreign = signSnapshot(buildSnapshot(join(FIX, "synthetic"), policy, new Date(NOW)).snapshot, privateKey(other.privatePem), policy);
    expect((await worker.fetch(await put(foreign), env())).status).toBe(403);
  });
});

describe("sixth round: the synthetic deployment, a lost response reconciled", () => {
  // The synthetic record (export/fixtures/synthetic), uploaded through Access to this Worker in-process,
  // with the response lost on the way back after the Worker stored it.
  const ID = "service-token-id-example";
  const SECRET = "service-token-secret-example";
  const putEnv = {
    SURFACE_PUT_HOST: "ingest.example.com",
    SURFACE_ACCESS_CLIENT_ID: ID,
    SURFACE_ACCESS_CLIENT_SECRET: SECRET,
    SURFACE_PUBLISHER_TOKEN: PUBLISHER,
  };
  const URL_ = "https://ingest.example.com/snapshot";
  const dir = mkdtempSync(join(tmpdir(), "surface-lost-"));
  const run = [
    "--record", gitRecordFrom(join(FIX, "synthetic")), "--private-terms", join(FIX, "private-terms.txt"), "--config", join(FIX, "exporter.json"),
    "--key", join(dir, "surface.key"), "--put", URL_,
  ];
  const live = createWorker({ now: () => Date.now(), fetch: deps.fetch });
  const quiet = async (f: () => Promise<number>) => {
    const lines: string[] = [];
    const err = console.error, log = console.log;
    console.error = console.log = (m: string) => void lines.push(String(m));
    try {
      return { code: await f(), out: lines.join("\n") };
    } finally {
      console.error = err;
      console.log = log;
    }
  };
  // Access in front of the Worker; `lose` says which tries lose their response after the Worker answered.
  function via(e: Env, lose: (n: number) => boolean) {
    let n = 0;
    const statuses: number[] = [];
    const f = async (url: string, init: RequestInit) => {
      const i = n++;
      const h = new Headers(init.headers);
      if (h.get("cf-access-client-id") !== ID || h.get("cf-access-client-secret") !== SECRET) return new Response("Forbidden", { status: 403 });
      h.delete("cf-access-client-id");
      h.delete("cf-access-client-secret");
      h.set("cf-access-jwt-assertion", await serviceJwt({ exp: Date.now() / 1000 + 3600 }));
      const res = await live.fetch(new Request(url, { method: init.method, body: init.body, headers: h }), e);
      statuses.push(res.status);
      if (lose(i)) throw new Error("the connection reset after the request was sent");
      return res;
    };
    return { fetch: f, statuses, tries: () => n };
  }
  beforeAll(async () => {
    await quiet(() => exporter(["--keygen", dir]));
  });
  const workerEnv = () => ({ ...env(), SNAPSHOT_PUBLIC_KEYS: readFileSync(join(dir, "surface.pub.entry"), "utf8").trim() });
  // The dry run's approval flags for the synthetic record, then the --put run with them.
  const dryRun = run.slice(0, run.indexOf("--key"));
  const approved = async (extra: string[] = [], dry = dryRun, keyDir = dir) => (primeLastUpload(join(keyDir, "surface.key"), dry[dry.indexOf("--record") + 1]), [
    ...dry,
    "--key", join(keyDir, "surface.key"), "--put", URL_,
    ...approvalOf((await quiet(() => exporter([...dry, "--dry-run", "--key", join(keyDir, "surface.key"), "--report", reportPath(), ...extra]))).out),
  ]);

  test("the first response is lost; the second try finds the same identity held: stored, exit 0", async () => {
    const e = workerEnv();
    const v = via(e, (i) => i === 0);
    const r = await quiet(async () => exporter(await approved(), { fetch: v.fetch, env: putEnv, sleep: noWait }));
    expect(r.code).toBe(0);
    expect(v.tries()).toBe(2);
    expect(v.statuses).toEqual([200, 200]);
    expect(r.out).toContain("reconciling");
    const held = e.store.held()!;
    expect(r.out).toContain(`(snapshot ${held.id})`);
    expect((held.snapshot.items as { id: string }[]).map((t) => t.id)).toEqual(["S2", "S1"]);
  });
  test("every response lost: an unknown remote outcome, exit 3, though the Worker holds it", async () => {
    const e = workerEnv();
    const v = via(e, () => true);
    const out = join(dir, "never.json");
    const r = await quiet(async () => exporter([...(await approved()), "--out", out], { fetch: v.fetch, env: putEnv, sleep: noWait }));
    expect(r.code).toBe(3);
    expect(r.out).toContain("upload: unknown remote outcome");
    expect(existsSync(out)).toBe(false);
    expect(e.store.held()).toBeDefined();
  });
  test("a server rejection is exit 1 with no reconciling; a preflight rejection is exit 2 with nothing sent", async () => {
    const e = workerEnv();
    const v = via(e, () => false);
    const r = await quiet(async () => exporter(await approved(), { fetch: v.fetch, env: { ...putEnv, SURFACE_PUBLISHER_TOKEN: "wrong" }, sleep: noWait }));
    expect(r.code).toBe(1);
    expect(v.tries()).toBe(1);
    expect(r.out).toContain("upload: server rejection");
    const p = await quiet(async () => exporter(await approved(), { fetch: v.fetch, env: { ...putEnv, SURFACE_PUT_HOST: "other.example.com" }, sleep: noWait }));
    expect(p.code).toBe(2);
    expect(p.out).toContain("upload: preflight rejection, nothing sent");
    expect(v.tries()).toBe(1);
  });
  test("a 2xx that names another snapshot is not taken as stored", async () => {
    const f = async () => new Response(JSON.stringify({ stored: "x", id: "0".repeat(32) }), { status: 200 });
    const r = await quiet(async () => exporter(await approved(), { fetch: f, env: putEnv, sleep: noWait }));
    expect(r.code).toBe(3);
  });
  test("seventh round: a lost response, then a newer write: the reconciling try is refused; ninth round: the read-back finds another snapshot held, so it stays unresolved (tenth round: exit 4)", async () => {
    // The first run's first try is stored with its response lost; then a newer snapshot lands (another
    // checkout of the same record pushed a newer commit and uploaded it); the retry of the first run's
    // same bytes gets 409 naming the newer identity. The read-back finds the newer one held, not this
    // one: the outcome is unknown, exit 3, never "nothing stored". Its own record and key, so the
    // pushed commit and the last-upload file touch no other test.
    const keyDir = mkdtempSync(join(tmpdir(), "surface-lost-newer-"));
    await quiet(() => exporter(["--keygen", keyDir]));
    const e = { ...env(), SNAPSHOT_PUBLIC_KEYS: readFileSync(join(keyDir, "surface.pub.entry"), "utf8").trim() };
    const rec = gitRecordFrom(join(FIX, "synthetic"));
    const dry = ["--record", rec, ...dryRun.slice(2)];
    const first = await approved([], dry, keyDir);
    let landed = false;
    let n = 0;
    const v = via(e, () => false);
    const f = async (url: string, init: RequestInit) => {
      const res = await v.fetch(url, init);
      if (n++ === 0) {
        // Lost on the way back; meanwhile the other checkout (a clone of the same upstream) commits,
        // pushes, and its run stores the newer snapshot.
        const upstream = execFileSync("git", ["-C", rec, "remote", "get-url", "origin"], { encoding: "utf8" }).trim();
        const other = mkdtempSync(join(tmpdir(), "surface-other-checkout-"));
        execFileSync("git", ["clone", "-q", upstream, other]);
        const p = join(other, "state", "PENDING.md");
        writeFileSync(p, readFileSync(p, "utf8").replace("Read it in the app.", "Read it in the app again."));
        gitIn(other, "commit", "-qam", "a newer record");
        gitIn(other, "push", "-q");
        const later = await approved([], ["--record", other, ...dryRun.slice(2)], keyDir);
        const l = await quiet(() => exporter(later, { fetch: via(e, () => false).fetch, env: putEnv, sleep: noWait }));
        landed = l.code === 0;
        throw new Error("the connection reset after the request was sent");
      }
      return res;
    };
    const gets: string[] = [];
    const g = async (url: string, init: RequestInit) => {
      if (init.method === "GET") gets.push(url);
      return f(url, init);
    };
    const r = await quiet(() => exporter(first, { fetch: g, env: putEnv, sleep: noWait }));
    expect(gets).toEqual(["https://ingest.example.com/snapshot/digest"]);
    expect(landed).toBe(true);
    expect(r.code).toBe(4);
    expect(r.out).toContain("409 an older record revision than the stored snapshot");
    expect(r.out).toContain("the stored snapshot read back is another one");
    expect(r.out).toContain("the first attempt's outcome is unresolved");
    expect(r.out).not.toContain("upload: server rejection");
  });
  test("ninth round: a lost response, then a refusal, and the read-back finds this snapshot held: already stored, exit 0", async () => {
    // The first try is stored with its response lost; the retry is refused for a reason that names no
    // identity (here the Worker's own 400); the read-back through the authenticated read path finds
    // this snapshot's digest held.
    const e = workerEnv();
    const flags = await approved();
    let n = 0;
    const v = via(e, () => false);
    const reads: { url: string; status: number; body: string }[] = [];
    const f = async (url: string, init: RequestInit) => {
      const i = n++;
      if (i === 0) {
        await v.fetch(url, init);
        throw new Error("the connection reset after the request was sent");
      }
      if (init.method === "PUT") return new Response(JSON.stringify({ error: "made_at is more than 24 hours old; export again" }), { status: 400 });
      const res = await v.fetch(url, init);
      const body = await res.clone().text();
      reads.push({ url, status: res.status, body });
      return res;
    };
    const r = await quiet(() => exporter(flags, { fetch: f, env: putEnv, sleep: noWait }));
    expect(r.code).toBe(0);
    // Review round 1: the read-back is the digest route, and it carries the digest alone, no text.
    expect(reads.map((x) => [x.url, x.status])).toEqual([["https://ingest.example.com/snapshot/digest", 200]]);
    expect(Object.keys(JSON.parse(reads[0].body)).sort()).toEqual(["commit", "digest", "key_id", "seq"]);
    const titles = (e.store.held()!.snapshot.items as { title: string }[]).map((t) => t.title);
    expect(titles.length).toBeGreaterThan(0);
    for (const t of titles) expect(reads[0].body).not.toContain(t);
    // The same credentials on the full body: refused.
    const full = await v.fetch(URL_, { method: "GET", headers: { "CF-Access-Client-Id": ID, "CF-Access-Client-Secret": SECRET, "x-surface-publisher": PUBLISHER } });
    expect(full.status).toBe(405);
    expect(r.out).toContain("already stored");
    expect(r.out).toContain(`(snapshot ${flags[flags.length - 1]})`);
    expect(e.store.held()!.id).toBe(flags[flags.length - 1]);
    // A read-back that fails leaves it unresolved: exit 3.
    let m = 0;
    const g = async (url: string, init: RequestInit) => {
      if (m++ === 0) throw new Error("the connection reset after the request was sent");
      if (init.method === "PUT") return new Response(JSON.stringify({ error: "no" }), { status: 400 });
      expect(url).toBe("https://ingest.example.com/snapshot/digest");
      return new Response("bad gateway", { status: 502 });
    };
    const r2 = await quiet(() => exporter(flags, { fetch: g, env: putEnv, sleep: noWait }));
    expect(r2.code).toBe(3);
    expect(r2.out).toContain("the read-back failed");
  });
  test("eighth round: a lost response, then a 409 naming this snapshot's own identity as held: stored, exit 0", async () => {
    const flags = await approved();
    const id = flags[flags.length - 1];
    let n = 0;
    const f = async () => {
      if (n++ === 0) throw new Error("the connection reset after the request was sent");
      return new Response(JSON.stringify({ error: "older than the stored snapshot", id }), { status: 409 });
    };
    const r = await quiet(() => exporter(flags, { fetch: f, env: putEnv, sleep: noWait }));
    expect(r.code).toBe(0);
    expect(r.out).toContain(`(snapshot ${id})`);
  });
  test("eighth round: the uploaded body's identity is the approved digest, and every try sends the identical body", async () => {
    const flags = await approved();
    const approve = flags[flags.length - 1];
    const bodies: string[] = [];
    const f = async (_url: string, init: RequestInit) => {
      if (init.method === "PUT") bodies.push(String(init.body));
      throw new Error("the connection reset after the request was sent");
    };
    const r = await quiet(() => exporter(flags, { fetch: f, env: putEnv, sleep: noWait }));
    expect(r.code).toBe(3);
    expect(bodies.length).toBe(3);
    expect(new Set(bodies).size).toBe(1);
    expect(await snapshotId(JSON.parse(bodies[0]))).toBe(approve);
  });
  test("seventh round: --put needs the dry run's approval (ninth round: its signed-bytes file and digest): missing, malformed or for other bytes is exit 2 with nothing sent", async () => {
    const e = workerEnv();
    const v = via(e, () => false);
    const bare = run;
    const a = await quiet(() => exporter(bare, { fetch: v.fetch, env: putEnv, sleep: noWait }));
    expect(a.code).toBe(2);
    expect(a.out).toMatch(/--put needs --approved <signed-bytes file> and --approve <digest>/);
    const flags = approvalOf((await quiet(() => exporter([...dryRun, "--dry-run", "--key", join(dir, "surface.key"), "--report", reportPath()]))).out);
    const wrong = [...run, flags[0], flags[1], "--approve", "0".repeat(64)];
    const b = await quiet(() => exporter(wrong, { fetch: v.fetch, env: putEnv, sleep: noWait }));
    expect(b.code).toBe(2);
    expect(b.out).toMatch(/the approved file's SHA-256 is not the --approve digest/);
    // --made-at with --put: refused, the time is the file's.
    const c = await quiet(() => exporter([...run, ...flags, "--made-at", new Date().toISOString()], { fetch: v.fetch, env: putEnv, sleep: noWait }));
    expect(c.code).toBe(2);
    expect(c.out).toMatch(/takes made_at from the approved file/);
    expect(v.tries()).toBe(0);
    // The digest is the snapshot's identity: the one the Worker then holds.
    const ok = await quiet(() => exporter([...run, ...flags], { fetch: v.fetch, env: putEnv, sleep: noWait }));
    expect(ok.code).toBe(0);
    expect(e.store.held()!.id).toBe(flags[3]);
  });
});

describe("eighth round: mixed revisions never fall back to made_at once the store holds one", () => {
  const commit = (c: string) => c.repeat(40);
  test("held with a revision, candidate without: 409, a revision is required, however new its made_at", async () => {
    const e = env();
    expect((await worker.fetch(await put(snap("2026-11-18T11:00:00Z", keys, { seq: 5, commit: commit("a") })), e)).status).toBe(200);
    const res = await worker.fetch(await put(snap("2026-11-18T11:59:00Z")), e);
    expect(res.status).toBe(409);
    expect((await bodyOf(res)).error).toBe(REVISION_REQUIRED);
    expect(e.store.held()!.revision).toEqual({ seq: 5, commit: commit("a"), policy: POLICY });
  });
  test("held without a revision, candidate with: made_at decides (newer stored, older 409), and from then a revision is required", async () => {
    const e = env();
    expect((await worker.fetch(await put(snap("2026-11-18T11:00:00Z")), e)).status).toBe(200);
    const older = await worker.fetch(await put(snap("2026-11-18T10:00:00Z", keys, { seq: 5, commit: commit("b") })), e);
    expect(older.status).toBe(409);
    expect((await bodyOf(older)).error).toMatch(/older than the stored snapshot/);
    expect((await worker.fetch(await put(snap("2026-11-18T11:30:00Z", keys, { seq: 5, commit: commit("b") })), e)).status).toBe(200);
    const after = await worker.fetch(await put(snap("2026-11-18T11:45:00Z")), e);
    expect(after.status).toBe(409);
    expect((await bodyOf(after)).error).toBe(REVISION_REQUIRED);
  });
  test("a held snapshot from a key no longer active is still replaced by a valid one without a revision", async () => {
    const thief = makeKeyPair();
    const e = { ...env(), SNAPSHOT_PUBLIC_KEYS: `${thief.publicEntry},${keys.publicEntry}` };
    expect((await worker.fetch(await put(snap("2026-11-18T11:00:00Z", thief, { seq: 9, commit: commit("c") })), e)).status).toBe(200);
    const retired = { ...e, SNAPSHOT_PUBLIC_KEYS: `${thief.publicEntry}:retired,${keys.publicEntry}` };
    const res = await worker.fetch(await put(snap("2026-11-18T11:30:00Z")), retired);
    expect(res.status).toBe(200);
    expect((await bodyOf(res)).replaced_retired).toBe(true);
  });
});

describe("eighth round: one 403 for a retired key and a bad signature; the Access key's type is checked", () => {
  test("a retired key's snapshot and a tampered one get the same message", async () => {
    const old = makeKeyPair();
    const e = { ...env(), SNAPSHOT_PUBLIC_KEYS: `${old.publicEntry}:retired,${keys.publicEntry}` };
    const retired = await worker.fetch(await put(snap("2026-11-18T12:00:00Z", old)), e);
    const s = snap("2026-11-18T12:00:00Z");
    s.threads[0].title += "!";
    const tampered = await worker.fetch(await put(s), e);
    expect([retired.status, tampered.status]).toEqual([403, 403]);
    expect((await bodyOf(retired)).error).toBe(SIGNATURE_REFUSED);
    expect((await bodyOf(tampered)).error).toBe(SIGNATURE_REFUSED);
  });
  test("a JWK whose kty isn't RSA or whose alg isn't RS256 is never imported: 403", async () => {
    for (const [i, over] of [{ kty: "EC" }, { alg: "RS512" }, { alg: undefined }].entries()) {
      const team = `https://jwk-team-${i}.cloudflareaccess.com`;
      const w = createWorker({ now: () => NOW, fetch: async () => new Response(JSON.stringify({ keys: [{ ...jwk, ...over }] })) });
      const token = await jwt({ ...base, iss: team, email: OWNER });
      const res = await w.fetch(new Request("https://surface.example.com/snapshot", { headers: { "cf-access-jwt-assertion": token } }), { ...env(), ACCESS_TEAM_DOMAIN: team });
      expect([over, res.status]).toEqual([over, 403]);
    }
    // The real key reads.
    const ok = await worker.fetch(await get(), env());
    expect(ok.status).toBe(404);
  });
});

describe("ninth round: the Access assertion, refused by name on GET and PUT", () => {
  // Each bad assertion: a wrong audience, a wrong issuer, an expired token, and a key id the team's key
  // set doesn't have. Each is 403 with its own reason, on GET (the owner's) and on PUT (the exporter's),
  // and a refused PUT stores nothing.
  const cases: [string, Record<string, unknown>, { kid?: string }, RegExp][] = [
    ["a wrong aud", { aud: ["aud-of-another-application"] }, {}, /another application/],
    ["a wrong aud (a string)", { aud: "aud-of-another-application" }, {}, /another application/],
    ["a wrong iss", { iss: "https://another-team.cloudflareaccess.com" }, {}, /another team/],
    ["an expired token", { exp: NOW / 1000 - 3600 }, {}, /expired/],
    ["an unknown kid", {}, { kid: "kid-nobody-has" }, /unknown key/],
  ];
  for (const [name, over, opts, reason] of cases) {
    test(`GET with ${name}: 403, the reason named`, async () => {
      const e = env();
      expect((await worker.fetch(await put(snap("2026-11-18T12:00:00Z")), e)).status).toBe(200);
      const token = await jwt({ ...base, email: OWNER, ...over }, opts);
      const res = await worker.fetch(new Request("https://surface.example.com/snapshot", { headers: { "cf-access-jwt-assertion": token } }), e);
      expect(res.status).toBe(403);
      expect(String((await bodyOf(res)).error)).toMatch(reason);
    });
    test(`PUT with ${name}: 403, the reason named, nothing stored`, async () => {
      const e = env();
      const token = await jwt({ ...base, aud: [INGEST_AUD], common_name: CLIENT_ID, sub: "", ...over }, opts);
      const res = await worker.fetch(await put(snap("2026-11-18T12:00:00Z"), { "cf-access-jwt-assertion": token }), e);
      expect(res.status).toBe(403);
      expect(String((await bodyOf(res)).error)).toMatch(reason);
      expect(e.store.held()).toBeUndefined();
    });
  }
  test("the same claims with the right aud, iss, a live exp and a known kid pass, so each case above fails on its one claim", async () => {
    const e = env();
    expect((await worker.fetch(await put(snap("2026-11-18T12:00:00Z")), e)).status).toBe(200);
    expect((await worker.fetch(await get(), e)).status).toBe(200);
  });
});

describe("ninth round, review round 1: the full body is the owner's; the exporter reads only the digest", () => {
  const SNAP = "https://surface.example.com/snapshot";
  const DIGEST = "https://surface.example.com/snapshot/digest";
  // The exporter's digest read-back is on the ingest hostname; the owner's on the app hostname.
  const INGEST_DIGEST = "https://ingest.example.com/snapshot/digest";
  const digestFor = (headers: Record<string, string>) => ("x-surface-publisher" in headers ? INGEST_DIGEST : DIGEST);
  const ask = async (e: ReturnType<typeof env>, url: string, headers: Record<string, string>, method = "GET") =>
    worker.fetch(new Request(url, { method, headers }), e);
  // The publisher's credentials, with the audience of the hostname asked (so the identity rule is what decides).
  const asPublisher = async (aud = INGEST_AUD) => ({ "cf-access-jwt-assertion": await serviceJwt({ aud: [aud] }), "x-surface-publisher": PUBLISHER });
  const asOwner = async () => ({ "cf-access-jwt-assertion": await ownerJwt() });
  // Every free-text string in the fixture snapshot: none may come back from the digest route.
  const texts = (v: unknown, out: string[] = []): string[] => {
    if (typeof v === "string" && /\s/.test(v)) out.push(v);
    else if (Array.isArray(v)) v.forEach((x) => texts(x, out));
    else if (v && typeof v === "object") Object.values(v).forEach((x) => texts(x, out));
    return out;
  };

  test("GET /snapshot with the publisher's credentials is 403 with nothing of the snapshot returned", async () => {
    const e = env();
    const s = snap("2026-11-18T12:00:00Z", keys, { seq: 4, commit: "e".repeat(40) });
    expect((await worker.fetch(await put(s), e)).status).toBe(200);
    const res = await ask(e, SNAP, await asPublisher(AUD));
    expect(res.status).toBe(403);
    const body = await res.text();
    expect(JSON.parse(body)).toEqual({ error: "not the owner" });
    for (const t of texts(s)) expect(body).not.toContain(t);
    expect(body).not.toContain(await snapshotId(s));
    // Without the header, a wrong one, or another service token: 403 too.
    expect((await ask(e, SNAP, { "cf-access-jwt-assertion": await serviceJwt() })).status).toBe(403);
    expect((await ask(e, SNAP, { "cf-access-jwt-assertion": await serviceJwt(), "x-surface-publisher": "wrong" })).status).toBe(403);
  });

  test("the owner still reads the full body", async () => {
    const e = env();
    const s = snap("2026-11-18T12:00:00Z");
    expect((await worker.fetch(await put(s), e)).status).toBe(200);
    const res = await ask(e, SNAP, await asOwner());
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(await res.json()).toEqual(s);
  });

  test("GET /snapshot/digest returns only the digest, seq, commit and key_id, for the publisher and the owner", async () => {
    const e = env();
    const rev = { seq: 7, commit: "f".repeat(40) };
    const s = snap("2026-11-18T12:00:00Z", keys, rev);
    expect(texts(s).length).toBeGreaterThan(0);
    expect((await worker.fetch(await put(s), e)).status).toBe(200);
    const want = { digest: await snapshotId(s), seq: 7, commit: rev.commit, key_id: s.key_id };
    for (const headers of [await asPublisher(), await asOwner()]) {
      const res = await ask(e, digestFor(headers), headers);
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      const text = await res.text();
      const got = JSON.parse(text) as Record<string, unknown>;
      expect(Object.keys(got).sort()).toEqual(["commit", "digest", "key_id", "seq"]);
      expect(got).toEqual(want);
      for (const t of texts(s)) expect(text).not.toContain(t);
      expect(text).not.toContain(s.made_at);
      expect(text).not.toContain(s.sig);
    }
  });

  // Round 1 of the tenth round's review, fix 8: the route is host/snapshot* (a query string reaches the
  // Worker), and the Worker enforces the exact paths: /snapshot and /snapshot/digest, with or without a
  // query string, answer as themselves; any other path the pattern matches is 404.
  test("fix 8: /snapshot and /snapshot/digest, with and without a query string; other paths under the route 404", async () => {
    const e = env();
    const s = snap("2026-11-18T12:00:00Z", keys, { seq: 2, commit: "a".repeat(40) });
    expect((await worker.fetch(await put(s), e)).status).toBe(200);
    const want = { digest: await snapshotId(s), seq: 2, commit: "a".repeat(40), key_id: s.key_id };
    for (const q of ["", "?", "?x=1", "?cache=bust&y"]) {
      const full = await ask(e, SNAP + q, await asOwner());
      expect([q, full.status]).toEqual([q, 200]);
      expect(await full.json()).toEqual(s);
      expect((await ask(e, SNAP + q, await asPublisher())).status).toBe(403);
      for (const headers of [await asPublisher(), await asOwner()]) {
        const d = await ask(e, digestFor(headers) + q, headers);
        expect([q, d.status]).toEqual([q, 200]);
        expect(await d.json()).toEqual(want);
      }
      expect((await ask(e, DIGEST + q, await asOwner(), "PUT")).status).toBe(405);
    }
    // A PUT with a query string is the same PUT.
    const later = snap("2026-11-18T12:01:00Z", keys, { seq: 3, commit: "b".repeat(40) });
    const r = await put(later);
    const withQuery = new Request("https://ingest.example.com/snapshot?x=1", { method: "PUT", headers: r.headers, body: await r.arrayBuffer() });
    expect((await worker.fetch(withQuery, e)).status).toBe(200);
    for (const other of ["/snapshotx", "/snapshot/", "/snapshot/digest/", "/snapshot/digestx", "/snapshot/other", "/snapshots?x=1", "/snapshot/digest/x?y=1"]) {
      const res = await ask(e, "https://surface.example.com" + other, await asOwner());
      expect([other, res.status]).toEqual([other, 404]);
      expect(JSON.stringify(await res.json())).not.toContain(s.sig);
    }
  });

  test("the digest of a snapshot without a revision: seq and commit null, still only the four fields", async () => {
    const e = env();
    const s = snap("2026-11-18T12:00:00Z");
    expect((await worker.fetch(await put(s), e)).status).toBe(200);
    const got = (await (await ask(e, INGEST_DIGEST, await asPublisher())).json()) as Record<string, unknown>;
    expect(got).toEqual({ digest: await snapshotId(s), seq: null, commit: null, key_id: s.key_id });
  });

  test("the digest route: 404 when nothing is stored; 403 without the header, with a wrong one or for another service token; GET only", async () => {
    const e = env();
    const none = await ask(e, INGEST_DIGEST, await asPublisher());
    expect(none.status).toBe(404);
    expect(await none.json()).toEqual({ error: "no snapshot yet" });
    expect((await worker.fetch(await put(snap("2026-11-18T12:00:00Z")), e)).status).toBe(200);
    expect((await ask(e, INGEST_DIGEST, { "cf-access-jwt-assertion": await serviceJwt() })).status).toBe(403);
    expect((await ask(e, INGEST_DIGEST, { "cf-access-jwt-assertion": await serviceJwt(), "x-surface-publisher": "wrong" })).status).toBe(403);
    expect((await ask(e, INGEST_DIGEST, { "cf-access-jwt-assertion": await serviceJwt({ common_name: "another-client.access" }), "x-surface-publisher": PUBLISHER })).status).toBe(403);
    expect((await ask(e, DIGEST, { "cf-access-jwt-assertion": await ownerJwt({ email: "someone-else@example.com" }) })).status).toBe(403);
    const p = await ask(e, INGEST_DIGEST, await asPublisher(), "PUT");
    expect(p.status).toBe(405);
    expect(p.headers.get("allow")).toBe("GET");
  });

  test("a forged CF-Access-Client-Id header with no valid assertion is refused on both routes", async () => {
    const e = env();
    expect((await worker.fetch(await put(snap("2026-11-18T12:00:00Z")), e)).status).toBe(200);
    const forged = { "cf-access-client-id": CLIENT_ID, "x-surface-publisher": PUBLISHER };
    for (const url of [SNAP, DIGEST]) {
      for (const headers of [
        forged,
        { ...forged, "cf-access-jwt-assertion": "not.a.token" },
        // A valid assertion that names no client id: the header is never read in its place.
        { ...forged, "cf-access-jwt-assertion": await jwt({ ...base }) },
      ]) {
        const res = await ask(e, url, headers);
        expect([url, res.status]).toEqual([url, 403]);
        expect(Object.keys((await res.json()) as object)).toEqual(["error"]);
      }
    }
  });
});

describe("ninth round: one snapshot per record revision", () => {
  const commit = (c: string) => c.repeat(40);
  test("the same seq and commit with different bytes is 409 naming the policy change; the same bytes again are 200 already", async () => {
    const e = env();
    const first = snap("2026-11-18T11:00:00Z", keys, { seq: 9, commit: commit("a") });
    expect((await worker.fetch(await put(first), e)).status).toBe(200);
    expect((await bodyOf(await worker.fetch(await put(first), e))).already).toBe(true);
    // Another policy at the same revision (surface taken off the config's areas, so S1's area is
    // other): other bytes, the same time.
    const wider = makePolicy(readFileSync(join(FIX, "private-terms.txt"), "utf8"), {
      ...JSON.parse(readFileSync(join(FIX, "exporter.json"), "utf8")),
      areas: ["harness", "garden"],
    });
    const other = signSnapshot(
      buildSnapshotV3(join(FIX, "synthetic"), wider, new Date("2026-11-18T11:00:00Z"), { seq: 9, commit: commit("a"), policy: "8".repeat(64) }).snapshot,
      privateKey(keys.privatePem),
      wider,
    );
    // Tenth round: the policy digest tells the two apart: another policy is named as one, the same
    // policy at another time as that.
    for (const [s, why] of [
      [other, SAME_REVISION],
      [snap("2026-11-18T11:30:00Z", keys, { seq: 9, commit: commit("a") }), SAME_REVISION_TIME],
    ] as const) {
      const res = await worker.fetch(await put(s), e);
      expect(res.status).toBe(409);
      const b = await bodyOf(res);
      expect(b.error).toBe(why);
      expect(String(b.error)).toMatch(/export policy/);
      expect(b.id).toBe(await snapshotId(first));
    }
    expect(e.store.held()!.id).toBe(await snapshotId(first));
  });
});

// Tenth round: the follow-ups from pull request 84 (surface/README.md, Tests).
describe("tenth round: the store's way out, the digest's exact shape, and nothing of the body for the publisher", () => {
  const SNAP = "https://surface.example.com/snapshot";
  const ORIGIN = "https://surface.example.com";
  const commit = (c: string) => c.repeat(40);
  const asPublisher = async () => ({ "cf-access-jwt-assertion": await serviceJwt(), "x-surface-publisher": PUBLISHER });
  const asOwner = async () => ({ "cf-access-jwt-assertion": await ownerJwt() });
  const del = async (e: ReturnType<typeof env>, headers: Record<string, string>) =>
    worker.fetch(new Request(SNAP, { method: "DELETE", headers }), e);
  const texts = (v: unknown, out: string[] = []): string[] => {
    if (typeof v === "string" && /\s/.test(v)) out.push(v);
    else if (Array.isArray(v)) v.forEach((x) => texts(x, out));
    else if (v && typeof v === "object") Object.values(v).forEach((x) => texts(x, out));
    return out;
  };

  test("follow-up 1: the same seq and commit replaces the held snapshot only when its key is retired and the new one is active", async () => {
    const thief = makeKeyPair();
    const both = `${keys.publicEntry},${thief.publicEntry}`;
    const e = { ...env(), SNAPSHOT_PUBLIC_KEYS: both };
    const forged = snap("2026-11-18T11:00:00Z", thief, { seq: 9, commit: commit("a") });
    expect((await worker.fetch(await put(forged), e)).status).toBe(200);
    // Both keys active: the same revision with other bytes is 409.
    const mine = snap("2026-11-18T11:30:00Z", keys, { seq: 9, commit: commit("a") });
    expect((await worker.fetch(await put(mine), e)).status).toBe(409);
    // The thief's key retired: the same revision from the active key replaces it.
    const retired = { ...e, SNAPSHOT_PUBLIC_KEYS: `${keys.publicEntry},${thief.publicEntry}:retired` };
    const res = await worker.fetch(await put(mine), retired);
    expect(res.status).toBe(200);
    expect((await bodyOf(res)).replaced_retired).toBe(true);
    expect(e.store.held()!.id).toBe(await snapshotId(mine));
  });

  test("follow-up 1: the store itself refuses a candidate whose key is not active, whatever it holds", async () => {
    const m = new Map<string, unknown>();
    const state = {
      storage: { get: async (k: string) => m.get(k), put: async (k: string, v: unknown) => void m.set(k, v), delete: async (k: string) => m.delete(k) },
      blockConcurrencyWhile: <T,>(f: () => Promise<T>) => f(),
    };
    const s = snap("2026-11-18T12:00:00Z", keys, { seq: 3, commit: commit("b") });
    const candidate: Stored = { id: await snapshotId(s), made_at: s.made_at, received_at: s.made_at, key_id: s.key_id, revision: s.revision, snapshot: { ...s } };
    expect(await compareAndWrite(state, candidate, ["0".repeat(16)])).toEqual({ result: "refused", why: CANDIDATE_RETIRED });
    expect(m.size).toBe(0);
    expect((await compareAndWrite(state, candidate, [s.key_id])).result).toBe("stored");
  });

  test("follow-up 1: the owner resets a forged high sequence from an active key; the next upload at a real sequence is stored", async () => {
    const e = env();
    const forged = snap("2026-11-18T11:00:00Z", keys, { seq: 999_999_999, commit: commit("f") });
    expect((await worker.fetch(await put(forged), e)).status).toBe(200);
    const real = snap("2026-11-18T11:30:00Z", keys, { seq: 12, commit: commit("c") });
    expect((await worker.fetch(await put(real), e)).status).toBe(409);
    const id = await snapshotId(forged);
    // Refused: the publisher, no Origin, another Origin, no header, a header naming another snapshot.
    expect((await del(e, { ...(await asPublisher()), origin: ORIGIN, [RESET_HEADER]: id })).status).toBe(403);
    expect((await del(e, { ...(await asOwner()), [RESET_HEADER]: id })).status).toBe(403);
    expect((await del(e, { ...(await asOwner()), origin: "https://evil.example.com", [RESET_HEADER]: id })).status).toBe(403);
    expect((await del(e, { ...(await asOwner()), origin: ORIGIN })).status).toBe(400);
    const moved = await del(e, { ...(await asOwner()), origin: ORIGIN, [RESET_HEADER]: "a".repeat(64) });
    expect(moved.status).toBe(409);
    expect((await bodyOf(moved)).id).toBe(id);
    expect(e.store.held()!.id).toBe(id);
    // The owner, with the exact Origin and the held identity: reset.
    const ok = await del(e, { ...(await asOwner()), origin: ORIGIN, [RESET_HEADER]: id });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ reset: true, id });
    expect(e.store.held()).toBeUndefined();
    expect((await del(e, { ...(await asOwner()), origin: ORIGIN, [RESET_HEADER]: id })).status).toBe(404);
    expect((await worker.fetch(await put(real), e)).status).toBe(200);
  });

  test("without APP_ORIGIN or INGEST_HOSTNAME: that hostname is not served (plain 404), the other is 503 naming the blank setting", async () => {
    const id = await snapshotId(snap("2026-11-18T12:00:00Z"));
    // Round 1 of pull request 109, item 1: the allowlist comes first, so the blank one's hostname is a 404.
    const noApp = { ...env(), APP_ORIGIN: "" };
    for (const r of [await get(), new Request("https://surface.example.com/snapshot/digest", { headers: { "cf-access-jwt-assertion": await ownerJwt() } })]) expect((await worker.fetch(r, noApp)).status).toBe(404);
    expect((await del(noApp, { ...(await asOwner()), origin: ORIGIN, [RESET_HEADER]: id })).status).toBe(404);
    for (const r of [await put(snap("2026-11-18T12:00:00Z")), await digestGet()]) {
      const res = await worker.fetch(r, noApp);
      expect(res.status).toBe(503);
      expect(JSON.stringify(await res.json())).toContain("APP_ORIGIN");
    }
    const noIngest = { ...env(), INGEST_HOSTNAME: "" };
    for (const r of [await put(snap("2026-11-18T12:00:00Z")), await digestGet()]) expect((await worker.fetch(r, noIngest)).status).toBe(404);
    for (const r of [await get()]) {
      const res = await worker.fetch(r, noIngest);
      expect(res.status).toBe(503);
      expect(JSON.stringify(await res.json())).toContain("INGEST_HOSTNAME");
    }
    expect((await del(noIngest, { ...(await asOwner()), origin: ORIGIN, [RESET_HEADER]: id })).status).toBe(503);
    expect(noApp.store.held()).toBeUndefined();
    expect(noIngest.store.held()).toBeUndefined();
  });

  test("follow-up 1: an unreadable stored value is cleared by naming it as all zeros", async () => {
    const e = env();
    e.store.raw().set("latest", "{garbled");
    expect((await del(e, { ...(await asOwner()), origin: ORIGIN, [RESET_HEADER]: "b".repeat(64) })).status).toBe(503);
    expect((await del(e, { ...(await asOwner()), origin: ORIGIN, [RESET_HEADER]: UNREADABLE_ID })).status).toBe(200);
    expect(e.store.raw().has("latest")).toBe(false);
  });

  test("follow-up 9: the digest route's keys are exactly digest, seq, commit and key_id, in a bounded body", async () => {
    for (const rev of [{ seq: 1, commit: commit("1") }, { seq: Number.MAX_SAFE_INTEGER, commit: "e".repeat(64) }, null]) {
      const e = env();
      const s = snap("2026-11-18T12:00:00Z", keys, rev);
      expect((await worker.fetch(await put(s), e)).status).toBe(200);
      const res = await worker.fetch(await digestGet(), e);
      const text = await res.text();
      expect(Object.keys(JSON.parse(text)).sort()).toEqual([...DIGEST_KEYS]);
      expect(new TextEncoder().encode(text).byteLength).toBeLessThanOrEqual(DIGEST_BODY_MAX);
      expect(parseDigest(text)).toEqual({ digest: await snapshotId(s), seq: rev?.seq ?? null, commit: rev?.commit ?? null, key_id: s.key_id });
    }
  });

  test("follow-up 10: no route the publisher reaches returns any of the snapshot's body", async () => {
    const e = env();
    const held = snap("2026-11-18T11:00:00Z", keys, { seq: 5, commit: commit("a") });
    expect((await worker.fetch(await put(held), e)).status).toBe(200);
    const forbidden = [...texts(held), held.sig, JSON.stringify("threads"), JSON.stringify("sig")];
    const signedOther = snap("2026-11-18T11:30:00Z", keys, { seq: 4, commit: commit("b") });
    const tampered = { ...held, excluded_rows: held.excluded_rows + 1 };
    const pub = await asPublisher();
    const cases: [string, string, string, string | undefined][] = [
      ["PUT stored again (already)", "PUT", SNAP, JSON.stringify(held)],
      ["PUT an older revision (409)", "PUT", SNAP, JSON.stringify(signedOther)],
      ["PUT not JSON (400)", "PUT", SNAP, "{"],
      ["PUT a bad signature (403)", "PUT", SNAP, JSON.stringify(tampered)],
      ["PUT too large (413)", "PUT", SNAP, "x".repeat(MAX_BYTES + 1)],
      ["GET the body (403)", "GET", SNAP, undefined],
      ["HEAD /snapshot", "HEAD", SNAP, undefined],
      ["HEAD the digest", "HEAD", `${SNAP}/digest`, undefined],
      ["DELETE (not the owner)", "DELETE", SNAP, undefined],
      ["OPTIONS", "OPTIONS", SNAP, undefined],
      ["POST", "POST", SNAP, "{}"],
      ["a trailing slash", "GET", `${SNAP}/`, undefined],
      ["another case", "GET", "https://surface.example.com/Snapshot", undefined],
      ["the digest with a trailing slash", "GET", `${SNAP}/digest/`, undefined],
      ["a double slash", "GET", "https://surface.example.com//snapshot", undefined],
      ["an encoded slash", "GET", "https://surface.example.com/snapshot%2Fdigest", undefined],
      ["a dot segment", "GET", "https://surface.example.com/snapshot/digest/..", undefined],
      ["a longer path", "GET", `${SNAP}/digest/x`, undefined],
      ["a suffix", "GET", "https://surface.example.com/snapshot.json", undefined],
      ["a query", "GET", `${SNAP}?full=1`, undefined],
    ];
    for (const [name, method, url, body] of cases) {
      const res = await worker.fetch(new Request(url, { method, headers: pub, body }), e);
      const text = await res.text();
      for (const f of forbidden) expect([name, text.includes(f)]).toEqual([name, false]);
    }
  });
});

describe("the surface deploy's round 2: the Worker's identity rules (fix 7) and exact paths (fix 8)", () => {
  const SNAP = "https://surface.example.com/snapshot";
  const DIG = "https://surface.example.com/snapshot/digest";
  const ORIGIN = "https://surface.example.com";
  const commit = (c: string) => c.repeat(40);
  // A Worker whose every outbound fetch is counted: only the team's certs may be fetched, never the origin.
  const counted = () => {
    const urls: string[] = [];
    const w = createWorker({ now: () => NOW, fetch: async (u: string) => (urls.push(u), deps.fetch(u)) });
    return { w, urls };
  };
  const stored = async () => {
    const e = env();
    const s = snap("2026-11-18T11:00:00Z", keys, { seq: 4, commit: commit("c") });
    expect((await worker.fetch(await put(s), e)).status).toBe(200);
    return { e, id: await snapshotId(s) };
  };
  const noCors = (res: Response) => [...res.headers.keys()].filter((k) => k.toLowerCase().startsWith("access-control-"));

  test("the assertion is verified against the team's certs: signature, aud equal to this application's, iss and exp", async () => {
    const { e } = await stored();
    const other = (await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign"])) as CryptoKeyPair;
    const cases: [string, string, string][] = [
      ["signed by another key", await ownerJwt().then(async () => jwt({ ...base, email: OWNER }, { key: other.privateKey })), "does not verify"],
      ["another application's aud", await ownerJwt({ aud: ["aud-of-another-application"] }), "another application"],
      ["no aud", await ownerJwt({ aud: undefined }), "another application"],
      ["another team's iss", await ownerJwt({ iss: "https://other-team.cloudflareaccess.com" }), "another team"],
      ["expired", await ownerJwt({ exp: NOW / 1000 - 3600 }), "expired"],
      ["no exp", await ownerJwt({ exp: undefined }), "expired"],
    ];
    for (const [name, token, why] of cases) {
      const res = await worker.fetch(new Request(SNAP, { headers: { "cf-access-jwt-assertion": token } }), e);
      expect([name, res.status, String((await bodyOf(res)).error)]).toEqual([name, 403, expect.stringContaining(why)]);
    }
    expect((await worker.fetch(await get(), e)).status).toBe(200);
  });

  test("a forged email header is never an identity: Cf-Access-Authenticated-User-Email alone, or beside another's assertion, is refused", async () => {
    const { e } = await stored();
    const forged = { "cf-access-authenticated-user-email": OWNER };
    expect((await worker.fetch(new Request(SNAP, { headers: forged }), e)).status).toBe(403);
    const other = await jwt({ ...base, email: "someone-else@example.com" });
    const res = await worker.fetch(new Request(SNAP, { headers: { ...forged, "cf-access-jwt-assertion": other } }), e);
    expect(res.status).toBe(403);
    expect(await bodyOf(res)).toEqual({ error: "not the owner" });
    const reset = await worker.fetch(new Request(SNAP, { method: "DELETE", headers: { ...forged, "cf-access-jwt-assertion": other, origin: ORIGIN, [RESET_HEADER]: "a".repeat(64) } }), e);
    expect(reset.status).toBe(403);
  });

  test("a service token's assertion is refused on GET and on DELETE, even one also carrying the owner's email", async () => {
    const { e, id } = await stored();
    // Each carries the app hostname's audience, so the identity rule is what refuses it.
    for (const token of [await serviceJwt({ aud: [AUD] }), await serviceJwt({ aud: [AUD], email: OWNER }), await jwt({ ...base, email: OWNER, common_name: "another-client.access" })]) {
      const g = await worker.fetch(new Request(SNAP, { headers: { "cf-access-jwt-assertion": token, "x-surface-publisher": PUBLISHER } }), e);
      expect(g.status).toBe(403);
      expect(await bodyOf(g)).toEqual({ error: "not the owner" });
      const d = await worker.fetch(new Request(SNAP, { method: "DELETE", headers: { "cf-access-jwt-assertion": token, "x-surface-publisher": PUBLISHER, origin: ORIGIN, [RESET_HEADER]: id } }), e);
      expect(d.status).toBe(403);
      expect(e.store.held()!.id).toBe(id);
    }
  });

  test("the publisher may only PUT /snapshot and GET /snapshot/digest", async () => {
    const { e } = await stored();
    const as = async () => ({ "cf-access-jwt-assertion": await serviceJwt(), "x-surface-publisher": PUBLISHER });
    expect((await worker.fetch(new Request("https://ingest.example.com/snapshot/digest", { headers: await as() }), e)).status).toBe(200);
    // On the app hostname the digest is the owner's only.
    expect((await worker.fetch(new Request(DIG, { headers: await as() }), e)).status).toBe(403);
    expect((await worker.fetch(new Request(SNAP, { headers: await as() }), e)).status).toBe(403);
    expect((await worker.fetch(new Request(SNAP, { method: "DELETE", headers: { ...(await as()), origin: ORIGIN, [RESET_HEADER]: "a".repeat(64) } }), e)).status).toBe(403);
    for (const method of ["PUT", "POST", "DELETE", "PATCH", "OPTIONS"]) expect([method, (await worker.fetch(new Request(DIG, { method, headers: await as() }), e)).status]).toEqual([method, 405]);
    for (const method of ["POST", "PATCH", "OPTIONS", "HEAD"]) expect([method, (await worker.fetch(new Request(SNAP, { method, headers: await as() }), e)).status]).toEqual([method, 405]);
  });

  test("the reset needs the exact Origin and its header; a cross-site simple request gets nothing, and no answer carries Access-Control-Allow-*", async () => {
    const { e, id } = await stored();
    const owner = async () => ({ "cf-access-jwt-assertion": await ownerJwt() });
    // A cross-site page's simple request (a form POST, text/plain) and its preflight: 405, no CORS.
    const simple = await worker.fetch(new Request(SNAP, { method: "POST", body: "x", headers: { ...(await owner()), origin: "https://evil.example.com", "content-type": "text/plain" } }), e);
    expect(simple.status).toBe(405);
    const pre = await worker.fetch(new Request(SNAP, { method: "OPTIONS", headers: { origin: "https://evil.example.com", "access-control-request-method": "DELETE", "access-control-request-headers": RESET_HEADER } }), e);
    expect(pre.status).toBe(405);
    // A cross-site GET (the browser would send the owner's cookies): the answer names no origin it may be read from.
    const xget = await worker.fetch(new Request(SNAP, { headers: { ...(await owner()), origin: "https://evil.example.com" } }), e);
    for (const res of [simple, pre, xget]) expect(noCors(res)).toEqual([]);
    // The reset: another Origin, no Origin, "null", a near miss, or no header: refused; held as it was.
    for (const origin of ["https://evil.example.com", "null", `${ORIGIN}/`, `${ORIGIN}.evil.example`, "http://surface.example.com"]) {
      const r = await worker.fetch(new Request(SNAP, { method: "DELETE", headers: { ...(await owner()), origin, [RESET_HEADER]: id } }), e);
      expect([origin, r.status, noCors(r)]).toEqual([origin, 403, []]);
    }
    expect((await worker.fetch(new Request(SNAP, { method: "DELETE", headers: { ...(await owner()), [RESET_HEADER]: id } }), e)).status).toBe(403);
    expect((await worker.fetch(new Request(SNAP, { method: "DELETE", headers: { ...(await owner()), origin: ORIGIN } }), e)).status).toBe(400);
    expect(e.store.held()!.id).toBe(id);
    const ok = await worker.fetch(new Request(SNAP, { method: "DELETE", headers: { ...(await owner()), origin: ORIGIN, [RESET_HEADER]: id } }), e);
    expect(ok.status).toBe(200);
    expect(noCors(ok)).toEqual([]);
  });

  test("fix 8: every path but exactly /snapshot and /snapshot/digest is the Worker's own 404, fetching nothing", async () => {
    const { e } = await stored();
    const paths = [
      "/snapshots",
      "/snapshot.json",
      "/snapshot/digest/x",
      "/snapshot/digest/",
      "/snapshot/",
      "/snapshotx",
      "/snapshot/other",
      "//snapshot",
      "/Snapshot",
      "/SNAPSHOT/DIGEST",
      "/%73napshot",
      "/snapshot%2Fdigest",
      "/snapshot%2fdigest",
      "/snapshot/%64igest",
      "/snapshot%00",
      "/snapshot%20",
      "/snapshot/digest%2F",
      "/snapshot/digest%00",
      "/snapshot;x",
      "/snapshot/digest;x",
      "/./snapshot/x",
      "/",
      "/index.html",
    ];
    for (const p of paths) {
      const { w, urls } = counted();
      for (const method of ["GET", "PUT", "DELETE"]) {
        const headers = method === "PUT" ? { "cf-access-jwt-assertion": await serviceJwt(), "x-surface-publisher": PUBLISHER } : { "cf-access-jwt-assertion": await ownerJwt(), origin: ORIGIN };
        const res = await w.fetch(new Request(`https://surface.example.com${p}`, { method, headers, ...(method === "PUT" ? { body: "{}" } : {}) }), e);
        const pathname = new URL(`https://surface.example.com${p}`).pathname;
        expect([p, pathname, method, res.status, await res.json()]).toEqual([p, pathname, method, 404, { error: "not found" }]);
      }
      expect([p, urls]).toEqual([p, []]);
    }
    // The two exact paths, with a query string, still reach the Worker's own checks.
    for (const q of ["", "?", "?x", "?x=1"]) {
      expect([q, (await worker.fetch(await get().then((r) => new Request(SNAP + q, r)), e)).status]).toEqual([q, 200]);
      expect([q, (await worker.fetch(await digestGet().then((r) => new Request("https://ingest.example.com/snapshot/digest" + q, r)), e)).status]).toEqual([q, 200]);
    }
  });
});

describe("round 1 of pull request 101, item 2: data routes take only the owner, the publish route only the exporter's token", () => {
  const SNAP = "https://surface.example.com/snapshot";
  const DIGEST = "https://surface.example.com/snapshot/digest";
  const ORIGIN = "https://surface.example.com";
  const ask = (e: ReturnType<typeof env>, url: string, headers: Record<string, string>, method = "GET") => worker.fetch(new Request(url, { method, headers }), e);
  test("a valid service-token assertion on a data route is refused: the exporter's own (with its publisher header), another, and one with its id in sub", async () => {
    const e = env();
    expect((await worker.fetch(await put(snap("2026-11-18T12:00:00Z")), e)).status).toBe(200);
    const id = snapshotId(signedBytes(e.store.held()!.snapshot as never));
    const tokens = [
      await serviceJwt(),
      await serviceJwt({ common_name: "another-client.access" }),
      await serviceJwt({ common_name: undefined, sub: CLIENT_ID }),
      await serviceJwt({ common_name: "", sub: "" }),
    ];
    for (const t of tokens) {
      const h = { "cf-access-jwt-assertion": t, "x-surface-publisher": PUBLISHER };
      expect((await ask(e, SNAP, h)).status).toBe(403);
      expect((await ask(e, SNAP, { ...h, origin: ORIGIN, [RESET_HEADER]: id }, "DELETE")).status).toBe(403);
    }
    expect(e.store.held()).toBeDefined();
    // The owner reads it.
    expect((await ask(e, SNAP, { "cf-access-jwt-assertion": await ownerJwt() })).status).toBe(200);
  });
  test("the owner's email is required: none, an empty one, another's, or the owner's with a service token's common_name are refused", async () => {
    const e = env();
    expect((await worker.fetch(await put(snap("2026-11-18T12:00:00Z")), e)).status).toBe(200);
    for (const over of [{ email: undefined }, { email: "" }, { email: "  " }, { email: "someone-else@example.com" }, { email: OWNER, common_name: CLIENT_ID }])
      expect([over, (await ask(e, SNAP, { "cf-access-jwt-assertion": await ownerJwt(over) })).status]).toEqual([over, 403]);
    expect((await ask(e, SNAP, { "cf-access-jwt-assertion": await ownerJwt({ email: OWNER.toUpperCase() }) })).status).toBe(200);
    expect(isOwner({ email: OWNER }, { OWNER_EMAIL: OWNER })).toBe(true);
    expect(isOwner({}, { OWNER_EMAIL: OWNER })).toBe(false);
    expect(isOwner({ email: "", common_name: "" }, { OWNER_EMAIL: "" })).toBe(false);
  });
  test("the publish route takes only the exporter's token by common_name: the owner, an id in sub, and the exporter's id beside an email are refused", async () => {
    const s = snap("2026-11-18T12:00:00Z");
    for (const t of [await ownerJwt(), await serviceJwt({ common_name: undefined, sub: CLIENT_ID }), await serviceJwt({ email: OWNER })]) {
      const e = env();
      expect((await worker.fetch(await put(s, { "cf-access-jwt-assertion": t }), e)).status).toBe(403);
      expect(e.store.held()).toBeUndefined();
    }
    // Its read-back (the digest) the same way: by common_name, never by sub.
    const e = env();
    expect((await worker.fetch(await put(s), e)).status).toBe(200);
    expect((await ask(e, "https://ingest.example.com/snapshot/digest", { "cf-access-jwt-assertion": await serviceJwt(), "x-surface-publisher": PUBLISHER })).status).toBe(200);
    expect((await ask(e, "https://ingest.example.com/snapshot/digest", { "cf-access-jwt-assertion": await serviceJwt({ common_name: undefined, sub: CLIENT_ID }), "x-surface-publisher": PUBLISHER })).status).toBe(403);
    expect((await ask(e, "https://ingest.example.com/snapshot/digest", { "cf-access-jwt-assertion": await serviceJwt({ common_name: "another-client.access" }), "x-surface-publisher": PUBLISHER })).status).toBe(403);
  });
});

describe("round 1 of pull request 101, item 7: Cache-Control private, no-store on every data-route response, in one wrapper", () => {
  const SNAP = "https://surface.example.com/snapshot";
  test("200, 403 and HEAD from the Worker itself", async () => {
    const e = env();
    expect((await worker.fetch(await put(snap("2026-11-18T12:00:00Z")), e)).status).toBe(200);
    const ok = await worker.fetch(await get(), e);
    const refused = await worker.fetch(await get({ "cf-access-jwt-assertion": await serviceJwt() }), e);
    const head = await worker.fetch(new Request(SNAP, { method: "HEAD", headers: { "cf-access-jwt-assertion": await ownerJwt() } }), e);
    const headDigest = await worker.fetch(new Request(`${SNAP}/digest`, { method: "HEAD" }), e);
    expect([ok.status, refused.status, head.status, headDigest.status]).toEqual([200, 403, 405, 405]);
    for (const r of [ok, refused, head, headDigest]) expect(r.headers.get("cache-control")).toBe(CACHE_CONTROL);
    expect(await head.text()).toBe("");
  });
  test("the wrapper sets it whatever the handler answers: 200, 304, 401, 403, a HEAD, another Cache-Control replaced, and a throw", async () => {
    const answers: [string, Response | null, string][] = [
      ["200", new Response("x", { status: 200, headers: { "cache-control": "public, max-age=600" } }), "GET"],
      ["304", new Response(null, { status: 304, headers: { etag: '"a"', "cache-control": "max-age=60" } }), "GET"],
      ["401", new Response("no", { status: 401, headers: { "www-authenticate": "Bearer" } }), "GET"],
      ["403", new Response("no", { status: 403 }), "PUT"],
      ["HEAD", new Response("body", { status: 200 }), "HEAD"],
      ["a throw", null, "GET"],
    ];
    for (const [name, res, method] of answers) {
      const h = noStore<null>(async () => {
        if (!res) throw new Error("boom");
        return res;
      });
      const out = await h(new Request(SNAP, { method }), null);
      expect([name, out.headers.get("cache-control")]).toEqual([name, CACHE_CONTROL]);
      if (res) expect(out.status).toBe(res.status);
      else expect(out.status).toBe(503);
      if (name === "HEAD" || name === "304") expect(out.body).toBeNull();
    }
  });
  test("no route sets it itself: it is set in the one wrapper only", () => {
    const src = readFileSync(join(import.meta.dir, "src", "worker.ts"), "utf8");
    expect(src.match(/"cache-control"/g)?.length).toBe(1);
    expect(src.match(/CACHE_CONTROL/g)?.length).toBe(2);
  });
});

describe("review round 2 of pull request 101, item 4: no shared cache on data routes", () => {
  const SNAP = "https://surface.example.com/snapshot";
  // Any call of the Cache API (caches.default, caches.open, a Cache's match or put) or a subrequest with
  // cache options (cf.cacheEverything, cacheTtl, cacheKey, cacheTags, a fetch cache mode) would let an
  // answer of a data route be kept where another viewer could be served it.
  const CACHE_SOURCE = /\bcaches\b|cacheEverything|cacheTtl|cacheKey|cacheTags|cacheTtlByStatus|\bcf\s*:|\bcache\s*:/;
  test("the Worker's source never names the Cache API or a cache-enabled subrequest", () => {
    for (const file of readdirSync(join(import.meta.dir, "src"))) {
      const src = readFileSync(join(import.meta.dir, "src", file), "utf8").replace(/^\s*\/\/.*$/gm, "");
      expect([file, CACHE_SOURCE.exec(src)?.[0] ?? null]).toEqual([file, null]);
    }
    // The Worker's subrequests, the team's certs and the outage count's reads, go through deps.fetch, whose
    // options (the count's only) are written in the files above, so no cache option can ride on one unseen.
    expect(readFileSync(join(import.meta.dir, "src", "index.ts"), "utf8")).toContain("createWorker({ fetch: (u, init) => fetch(u, init), now: () => Date.now() })");
    // The check itself catches what it is for.
    for (const bad of ["await caches.default.put(req, res)", "fetch(u, { cf: { cacheEverything: true } })", "fetch(u, { cache: 'force-cache' })"]) expect(CACHE_SOURCE.test(bad)).toBe(true);
  });
  test("every data route, with and without credentials, touches no cache and fetches nothing but the team's certs", async () => {
    const touched: string[] = [];
    const spy = new Proxy({}, { get: (_t, k) => (touched.push(`caches.${String(k)}`), () => Promise.reject(new Error("no cache"))) });
    const was = (globalThis as { caches?: unknown }).caches;
    const wasFetch = globalThis.fetch;
    (globalThis as { caches?: unknown }).caches = spy;
    globalThis.fetch = (async (u: unknown) => (touched.push(`global fetch ${String(u)}`), new Response("no", { status: 599 }))) as typeof fetch;
    try {
      const urls: string[] = [];
      const w = createWorker({ now: () => NOW, fetch: async (u: string) => (urls.push(u), deps.fetch(u)) });
      const e = env();
      const s = snap("2026-11-18T12:00:00Z");
      const owner = { "cf-access-jwt-assertion": await ownerJwt() };
      const answers = [
        await w.fetch(await put(s), e),
        await w.fetch(await get(), e),
        await w.fetch(new Request(SNAP, { method: "GET" }), e),
        await w.fetch(await digestGet(), e),
        await w.fetch(new Request(`${SNAP}/digest`, { method: "GET", headers: owner }), e),
        await w.fetch(new Request(SNAP, { method: "PUT", body: "{}" }), e),
        await w.fetch(new Request(SNAP, { method: "DELETE", headers: owner }), e),
        await w.fetch(new Request(SNAP, { method: "DELETE" }), e),
      ];
      expect(answers[0].status).toBe(200);
      expect(answers[1].status).toBe(200);
      for (const r of answers) expect(r.headers.get("cache-control")).toBe(CACHE_CONTROL);
      expect(touched).toEqual([]);
      // The certs may already be in the Worker's own key cache (in memory, never the Cache API).
      expect(urls.filter((u) => u !== `${TEAM}/cdn-cgi/access/certs`)).toEqual([]);
    } finally {
      (globalThis as { caches?: unknown }).caches = was;
      globalThis.fetch = wasFetch;
    }
  });
});

describe("round 1 of pull request 109, item 4: rotation without an outage (the current exporter secret always, the previous one until its recorded end)", () => {
  // A rotation record (rotation.ts's form) ending ms from NOW, written an hour before the earlier of NOW
  // and its end.
  const at = (ms: number) => `${new Date(NOW + Math.min(0, ms) - 3_600_000).toISOString()}/${new Date(NOW + ms).toISOString()}`;
  const OLD = "publisher-value-previous-example";
  // A PUT sending the given publisher value, with the given rotation record and previous secret.
  const putWith = async (sent: string, record: string | undefined, previous: string | undefined = OLD) => {
    const e = env();
    if (record === undefined) delete (e as Partial<Env>).EXPORTER_ROTATION;
    else e.EXPORTER_ROTATION = record;
    if (previous !== undefined) e.PUBLISHER_TOKEN_PREVIOUS = previous;
    const res = await worker.fetch(await put(snap(new Date(NOW - 60_000).toISOString()), { "x-surface-publisher": sent }), e);
    return { status: res.status, held: e.store.held() ?? null };
  };

  test("idle (record none, no previous secret): the current secret publishes, any other value is 403", async () => {
    expect((await putWith(PUBLISHER, "none", undefined)).status).toBe(200);
    expect((await putWith(PUBLISHER, "none")).status).toBe(200);
    const r = await putWith(OLD, "none");
    expect([r.status, r.held]).toEqual([403, null]);
    expect(publisherSecrets({ PUBLISHER_TOKEN: PUBLISHER, EXPORTER_ROTATION: "none" }, NOW)).toEqual([PUBLISHER]);
  });

  test("overlap (the record's end still ahead): the current and the previous secret both publish", async () => {
    for (const until of [at(1), at(60_000), at(30 * 24 * 3_600_000)]) {
      expect([until, (await putWith(PUBLISHER, until)).status]).toEqual([until, 200]);
      expect([until, (await putWith(OLD, until)).status]).toEqual([until, 200]);
      expect([until, (await putWith("a third value", until)).status]).toEqual([until, 403]);
    }
    // The digest read-back takes the previous secret during the overlap too.
    const e = { ...env(), PUBLISHER_TOKEN_PREVIOUS: OLD, EXPORTER_ROTATION: at(60_000) };
    expect((await worker.fetch(await put(snap(new Date(NOW - 60_000).toISOString())), e)).status).toBe(200);
    expect((await worker.fetch(await digestGet({ "x-surface-publisher": OLD }), e)).status).toBe(200);
  });

  test("after the window (the end reached or passed): only the current secret publishes", async () => {
    for (const until of [at(0), at(-1), at(-24 * 3_600_000)]) {
      expect([until, (await putWith(PUBLISHER, until)).status]).toEqual([until, 200]);
      const r = await putWith(OLD, until);
      expect([until, r.status, r.held]).toEqual([until, 403, null]);
    }
  });

  test("a missing or unreadable record means no previous secret, never a refusal of the current one", async () => {
    for (const record of [undefined, "", "  ", "None", "no", "0", "2026-13-40T00:00:00Z", "2026-11-18 12:00:00", "2026-11-18T12:00:00+01:00", "1763467200", "null", "none,2027-01-01T00:00:00Z", new Date(NOW + 60_000).toISOString(), "2026-11-18T11:00:00Z/", "/2026-11-18T13:00:00Z", "2026-11-18T11:00:00Z/2026-11-18T13:00:00Z/2026-11-18T14:00:00Z", "2026-11-18T11:00:00Z / 2026-11-18T13:00:00Z"]) {
      expect([record, (await putWith(PUBLISHER, record)).status]).toEqual([record, 200]);
      expect([record, (await putWith(OLD, record)).status]).toEqual([record, 403]);
    }
  });

  test("a blank previous secret is never accepted, whatever the record", async () => {
    expect((await putWith("", at(60_000), "")).status).toBe(403);
    expect((await putWith("", at(60_000), "  ")).status).toBe(403);
    expect(publisherSecrets({ PUBLISHER_TOKEN: PUBLISHER, PUBLISHER_TOKEN_PREVIOUS: " ", EXPORTER_ROTATION: at(60_000) }, NOW)).toEqual([PUBLISHER]);
  });
});

describe("round 1 of pull request 109, item 1: default deny on hostnames", () => {
  const APP = "https://surface.example.com";
  const INGEST = "https://ingest.example.com";
  const OTHERS = [
    "https://unknown.example.com",
    "https://surface-snapshot.example.workers.dev",
    "https://surface-snapshot.someone.workers.dev",
    "https://abc123.surface-snapshot.example.workers.dev",
    "https://surface.pages.dev",
    "https://abc123.surface.pages.dev",
    "https://main.surface.pages.dev",
    "https://surface.example.com.evil.example",
    "https://ingest.example.com:8443",
  ];
  const METHODS = ["GET", "HEAD", "PUT", "DELETE", "POST", "PATCH", "OPTIONS"] as const;
  const asOwner = async () => ({ "cf-access-jwt-assertion": await ownerJwt() });

  test("every method on every path of an unknown host, workers.dev and preview or alias hosts is a plain 404", async () => {
    const e = env();
    expect((await worker.fetch(await put(snap("2026-11-18T12:00:00Z")), e)).status).toBe(200);
    for (const host of OTHERS)
      for (const method of METHODS)
        for (const path of ["/snapshot", "/snapshot/digest", "/", "/anything"]) {
          const res = await worker.fetch(new Request(`${host}${path}`, { method, headers: await asOwner(), ...(method === "PUT" || method === "POST" || method === "PATCH" ? { body: "{}" } : {}) }), e);
          expect([host, method, path, res.status]).toEqual([host, method, path, 404]);
          expect(res.headers.get("content-type")).toMatch(/^text\/plain/);
          expect(res.headers.get("cache-control")).toBe(CACHE_CONTROL);
          if (method !== "HEAD") expect(await res.text()).toBe("not found\n");
          expect(res.headers.get("allow")).toBeNull();
        }
    // Nothing reached the store or Access: the held snapshot is untouched.
    expect(e.store.held()).toBeDefined();
  });

  test("blank hostname settings serve no host at all: every host is the plain 404", async () => {
    for (const over of [{ APP_ORIGIN: "", INGEST_HOSTNAME: "" }, { APP_ORIGIN: "not a url", INGEST_HOSTNAME: "" }])
      for (const host of [APP, INGEST, ...OTHERS]) {
        const res = await worker.fetch(new Request(`${host}/snapshot`, { headers: await asOwner() }), { ...env(), ...over });
        expect([host, res.status, await res.text()]).toEqual([host, 404, "not found\n"]);
      }
  });

  test("each method on each configured host: the app hostname takes the owner's reads and reset, the ingest hostname the exporter's write and read-back", async () => {
    const e = env();
    const s = snap("2026-11-18T12:00:00Z", keys, { seq: 1, commit: "c".repeat(40) });
    const id = await snapshotId(s);
    const publisher = { "cf-access-jwt-assertion": await serviceJwt(), "x-surface-publisher": PUBLISHER };
    const owner = await asOwner();
    const cases: [string, string, string, Record<string, string>, number][] = [
      [INGEST, "PUT", "/snapshot", publisher, 200],
      [INGEST, "GET", "/snapshot", publisher, 405],
      [INGEST, "GET", "/snapshot/digest", publisher, 200],
      [INGEST, "DELETE", "/snapshot", { ...owner, origin: APP, [RESET_HEADER]: id }, 405],
      [INGEST, "HEAD", "/snapshot", publisher, 405],
      [INGEST, "POST", "/snapshot", publisher, 405],
      [INGEST, "PUT", "/snapshot/digest", publisher, 405],
      [INGEST, "GET", "/other", publisher, 404],
      [APP, "PUT", "/snapshot", publisher, 405],
      [APP, "GET", "/snapshot", owner, 200],
      [APP, "GET", "/snapshot/digest", owner, 200],
      [APP, "HEAD", "/snapshot", owner, 405],
      [APP, "POST", "/snapshot", owner, 405],
      [APP, "OPTIONS", "/snapshot", owner, 405],
      [APP, "GET", "/other", owner, 404],
      [APP, "DELETE", "/snapshot", { ...owner, origin: APP, [RESET_HEADER]: id }, 200],
    ];
    for (const [host, method, path, headers, want] of cases) {
      const body = method === "PUT" || method === "POST" ? JSON.stringify(s) : undefined;
      const res = await worker.fetch(new Request(`${host}${path}`, { method, headers, body }), e);
      expect([host, method, path, res.status]).toEqual([host, method, path, want]);
      if (want === 404) expect(res.headers.get("content-type")).toMatch(/^application\/json/);
    }
    expect(e.store.held()).toBeUndefined();
  });

  test("the plain 404 helper", async () => {
    const r = NOT_SERVED();
    expect([r.status, await r.text()]).toEqual([404, "not found\n"]);
  });
});

describe("round 1 of pull request 109, item 2: each hostname takes only its own Access application's assertion", () => {
  const APP = "https://surface.example.com";
  const INGEST = "https://ingest.example.com";

  test("audienceOf: the app hostname's tag, the ingest hostname's tag, nothing for any other host", () => {
    const e = envBase();
    expect(audienceOf("app", e)).toBe(AUD);
    expect(audienceOf("ingest", e)).toBe(INGEST_AUD);
    expect(audienceOf(null, e)).toBe("");
  });

  test("ingest hostname: the exporter's service-token assertion with the ingest audience is taken; a wrong audience or no assertion is 403", async () => {
    const e = env();
    const body = () => JSON.stringify(snap(new Date(NOW - 60_000).toISOString()));
    const send = async (token: string | null, method = "PUT", path = "/snapshot") => {
      const headers: Record<string, string> = { "x-surface-publisher": PUBLISHER };
      if (token !== null) headers["cf-access-jwt-assertion"] = token;
      const res = await worker.fetch(new Request(`${INGEST}${path}`, { method, headers, body: method === "PUT" ? body() : undefined }), e);
      return { status: res.status, error: (await bodyOf(res)).error };
    };
    // Missing.
    expect(await send(null)).toEqual({ status: 403, error: "no Access assertion" });
    expect(await send(null, "GET", "/snapshot/digest")).toEqual({ status: 403, error: "no Access assertion" });
    // Wrong audience: the app application's, another one's, or both tags at once is still the ingest one's.
    for (const aud of [[AUD], AUD, ["aud-of-another-application"], []]) {
      expect([aud, await send(await serviceJwt({ aud }))]).toEqual([aud, { status: 403, error: "an Access assertion for another application" }]);
      expect([aud, (await send(await serviceJwt({ aud }), "GET", "/snapshot/digest")).status]).toEqual([aud, 403]);
    }
    expect(e.store.held()).toBeUndefined();
    // Valid.
    expect((await send(await serviceJwt())).status).toBe(200);
    expect((await send(await serviceJwt({ aud: INGEST_AUD }), "GET", "/snapshot/digest")).status).toBe(200);
  });

  test("app hostname: the owner's assertion with the app audience is taken; a wrong audience or no assertion is 403", async () => {
    const e = env();
    expect((await worker.fetch(await put(snap(new Date(NOW - 60_000).toISOString())), e)).status).toBe(200);
    const id = e.store.held()!.id;
    const send = async (token: string | null, method = "GET", path = "/snapshot") => {
      const headers: Record<string, string> = token === null ? {} : { "cf-access-jwt-assertion": token };
      if (method === "DELETE") Object.assign(headers, { origin: APP, [RESET_HEADER]: id });
      const res = await worker.fetch(new Request(`${APP}${path}`, { method, headers }), e);
      return { status: res.status, error: (await bodyOf(res)).error };
    };
    for (const [method, path] of [["GET", "/snapshot"], ["GET", "/snapshot/digest"], ["DELETE", "/snapshot"]] as const) {
      expect([method, path, await send(null, method, path)]).toEqual([method, path, { status: 403, error: "no Access assertion" }]);
      for (const aud of [[INGEST_AUD], INGEST_AUD, ["aud-of-another-application"]])
        expect([method, path, aud, await send(await ownerJwt({ aud }), method, path)]).toEqual([method, path, aud, { status: 403, error: "an Access assertion for another application" }]);
    }
    expect(e.store.held()?.id).toBe(id);
    expect((await send(await ownerJwt())).status).toBe(200);
    expect((await send(await ownerJwt(), "GET", "/snapshot/digest")).status).toBe(200);
    expect((await send(await ownerJwt(), "DELETE")).status).toBe(200);
  });

  test("an assertion carrying both audiences passes on either hostname only for that hostname's identity rules", async () => {
    const e = env();
    const both = [AUD, INGEST_AUD];
    expect((await worker.fetch(await put(snap(new Date(NOW - 60_000).toISOString()), { "cf-access-jwt-assertion": await serviceJwt({ aud: both }) }), e)).status).toBe(200);
    // The exporter's token still isn't the owner on the app hostname.
    expect((await worker.fetch(new Request(`${APP}/snapshot`, { headers: { "cf-access-jwt-assertion": await serviceJwt({ aud: both }) } }), e)).status).toBe(403);
  });
});

describe("two hostnames, one Access application each: the app hostname refuses writes, the ingest hostname refuses reads", () => {
  const APP = "https://surface.example.com";
  const INGEST = "https://ingest.example.com";
  const asPublisher = async () => ({ "cf-access-jwt-assertion": await serviceJwt(), "x-surface-publisher": PUBLISHER });
  const asOwner = async () => ({ "cf-access-jwt-assertion": await ownerJwt() });

  test("hostRole: the app hostname from APP_ORIGIN, the ingest hostname from INGEST_HOSTNAME, case-insensitive; anything else, or one hostname set as both, is neither", () => {
    const e = envBase();
    expect(hostRole(new URL(`${APP}/snapshot`), e)).toBe("app");
    expect(hostRole(new URL("https://SURFACE.example.com/snapshot"), e)).toBe("app");
    expect(hostRole(new URL(`${INGEST}/snapshot`), e)).toBe("ingest");
    expect(hostRole(new URL("https://surface-snapshot.example.workers.dev/snapshot"), e)).toBeNull();
    expect(hostRole(new URL("https://surface.example.com:8443/snapshot"), e)).toBeNull();
    expect(hostRole(new URL(`${APP}/snapshot`), { ...e, INGEST_HOSTNAME: "surface.example.com" })).toBeNull();
    expect(hostRole(new URL(`${APP}/snapshot`), { ...e, APP_ORIGIN: "not a url" })).toBeNull();
  });

  test("a write on the app hostname is outside its table: the exporter's own valid PUT is 405 there and nothing is stored", async () => {
    const e = env();
    const s = snap("2026-11-18T12:00:00Z");
    const r = await put(s);
    const res = await worker.fetch(new Request(`${APP}/snapshot`, { method: "PUT", headers: r.headers, body: await r.arrayBuffer() }), e);
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("GET, DELETE");
    expect(res.headers.get("cache-control")).toBe(CACHE_CONTROL);
    expect(e.store.held()).toBeUndefined();
    // The owner's assertion doesn't make it a write the app hostname takes either.
    const owned = await worker.fetch(new Request(`${APP}/snapshot`, { method: "PUT", headers: { ...(await asOwner()), "x-surface-publisher": PUBLISHER }, body: JSON.stringify(s) }), e);
    expect(owned.status).toBe(405);
    expect(e.store.held()).toBeUndefined();
    // The same PUT on the ingest hostname is stored.
    expect((await worker.fetch(await put(s), e)).status).toBe(200);
  });

  test("a read on the ingest hostname is outside its table: the owner's GET /snapshot is 405 with nothing of the snapshot, and so is the reset", async () => {
    const e = env();
    const s = snap("2026-11-18T12:00:00Z", keys, { seq: 1, commit: "c".repeat(40) });
    expect((await worker.fetch(await put(s), e)).status).toBe(200);
    for (const headers of [await asOwner(), await asPublisher(), {}]) {
      for (const q of ["", "?x=1"]) {
        const res = await worker.fetch(new Request(`${INGEST}/snapshot${q}`, { headers }), e);
        expect([q, res.status]).toEqual([q, 405]);
        expect(res.headers.get("allow")).toBe("PUT");
        const text = await res.text();
        expect(text).toBe("");
        expect(res.headers.get("cache-control")).toBe(CACHE_CONTROL);
      }
    }
    const id = await snapshotId(s);
    const reset = await worker.fetch(new Request(`${INGEST}/snapshot`, { method: "DELETE", headers: { ...(await asOwner()), origin: APP, [RESET_HEADER]: id } }), e);
    expect(reset.status).toBe(405);
    expect(e.store.held()?.id).toBe(id);
    // The owner's digest isn't taken on the ingest hostname either: only the exporter's read-back is.
    expect((await worker.fetch(new Request(`${INGEST}/snapshot/digest`, { headers: await asOwner() }), e)).status).toBe(403);
    expect((await worker.fetch(new Request(`${INGEST}/snapshot/digest`, { headers: await asPublisher() }), e)).status).toBe(200);
    // The same GET on the app hostname reads it.
    expect((await worker.fetch(new Request(`${APP}/snapshot`, { headers: await asOwner() }), e)).status).toBe(200);
  });

  test("any other hostname (a workers.dev host) is the Worker's own 404 on every route", async () => {
    const e = env();
    expect((await worker.fetch(await put(snap("2026-11-18T12:00:00Z")), e)).status).toBe(200);
    for (const [method, path, headers] of [
      ["GET", "/snapshot", await asOwner()],
      ["GET", "/snapshot/digest", await asPublisher()],
      ["PUT", "/snapshot", await asPublisher()],
      ["DELETE", "/snapshot", await asOwner()],
    ] as const) {
      const res = await worker.fetch(new Request(`https://surface-snapshot.example.workers.dev${path}`, { method, headers, ...(method === "PUT" ? { body: "{}" } : {}) }), e);
      expect([method, path, res.status]).toEqual([method, path, 404]);
    }
  });
});

describe("round 2 of pull request 109, item 2: each hostname's table of method and path pairs", () => {
  const APP = "https://surface.example.com";
  const INGEST = "https://ingest.example.com";

  test("the table is exactly the owner's routes on the app hostname and the exporter's on the ingest hostname, each sealed page (ROADS) on both", () => {
    expect(ROUTES).toEqual({
      app: { "/snapshot": ["GET", "DELETE"], "/snapshot/digest": ["GET"], "/answers": ["POST"], "/devices": ["POST"], "/outages": ["GET"], "/alerts": ["GET", "POST"], "/alerts/shown": ["POST"], "/calendar": ["GET"], "/mail": ["GET"], "/life": ["GET"], "/readings": ["GET"] },
      ingest: { "/snapshot": ["PUT"], "/snapshot/digest": ["GET"], "/answers": ["GET"], "/answers/ack": ["POST"], "/calendar": ["PUT"], "/calendar/moments": ["PUT"], "/alerts/shown": ["GET"], "/mail": ["PUT"], "/life": ["PUT"], "/readings": ["PUT"] },
    });
  });

  test("routeRefusal: null inside the table, 405 with Allow for another method, 404 for another path", async () => {
    const METHODS = ["GET", "HEAD", "PUT", "POST", "DELETE", "PATCH", "OPTIONS"];
    const PATHS = ["/snapshot", "/snapshot/digest", "/", "/latest", "/snapshot/", "/snapshot/other", "/Snapshot", "/%73napshot", "/constructor", "/__proto__", "/index.html"];
    for (const role of ["app", "ingest"] as const)
      for (const path of PATHS)
        for (const method of METHODS) {
          const r = routeRefusal(role, method, path);
          const methods = Object.hasOwn(ROUTES[role], path) ? ROUTES[role][path] : null;
          if (!methods) {
            expect([role, method, path, r?.status]).toEqual([role, method, path, 404]);
            expect(await r!.json()).toEqual({ error: "not found" });
          } else if (!methods.includes(method)) {
            expect([role, method, path, r?.status, r?.headers.get("allow")]).toEqual([role, method, path, 405, methods.join(", ")]);
          } else expect([role, method, path, r]).toEqual([role, method, path, null]);
        }
  });

  test("outside the table nothing reaches Access or the store: no key set fetched, nothing stored", async () => {
    const e = env();
    const before = certFetches;
    for (const [host, method, path] of [
      [APP, "PUT", "/snapshot"],
      [APP, "GET", "/latest"],
      [INGEST, "GET", "/snapshot"],
      [INGEST, "DELETE", "/snapshot"],
      [INGEST, "GET", "/"],
    ] as const) {
      const res = await worker.fetch(new Request(`${host}${path}`, { method, ...(method === "PUT" ? { body: "{}" } : {}) }), e);
      expect([host, method, path, res.status]).toEqual([host, method, path, path === "/snapshot" ? 405 : 404]);
      expect(res.headers.get("cache-control")).toBe(CACHE_CONTROL);
    }
    expect(certFetches).toBe(before);
    expect(e.store.held()).toBeUndefined();
  });
});

describe("round 2 of pull request 109, item 4: no silent ingest stop in the Worker", () => {
  const logged: string[] = [];
  const loud = createWorker({ ...deps, log: (l: string) => void logged.push(l) });

  test("a blank or unreadable hostname setting is one loud line naming it, and the request is the plain 404", async () => {
    for (const [over, names] of [
      [{ INGEST_HOSTNAME: "" }, "INGEST_HOSTNAME is"],
      [{ INGEST_HOSTNAME: "  " }, "INGEST_HOSTNAME is"],
      [{ APP_ORIGIN: "" }, "APP_ORIGIN is"],
      [{ APP_ORIGIN: "not a url" }, "APP_ORIGIN is"],
      [{ APP_ORIGIN: "", INGEST_HOSTNAME: "" }, "APP_ORIGIN and INGEST_HOSTNAME are"],
    ] as const) {
      logged.length = 0;
      const e = { ...env(), ...over };
      const host = "APP_ORIGIN" in over ? "https://surface.example.com" : "https://ingest.example.com";
      const res = await loud.fetch(new Request(`${host}/snapshot`, { method: "APP_ORIGIN" in over ? "GET" : "PUT", ...("APP_ORIGIN" in over ? {} : { body: "{}" }) }), e);
      expect([JSON.stringify(over), res.status, await res.text()]).toEqual([JSON.stringify(over), 404, "not found\n"]);
      expect(logged.length).toBe(1);
      expect(logged[0]).toStartWith("SURFACE ALARM: ");
      expect(logged[0]).toContain(`${names} blank or unreadable`);
    }
  });

  test("a host matching neither setting is one loud line naming the host; a served host logs nothing", async () => {
    logged.length = 0;
    const res = await loud.fetch(new Request("https://ingest.example.org/snapshot", { method: "PUT", body: "{}" }), env());
    expect(res.status).toBe(404);
    expect(logged).toEqual([expect.stringContaining('host "ingest.example.org" matches neither APP_ORIGIN nor INGEST_HOSTNAME')]);
    logged.length = 0;
    await loud.fetch(new Request("https://surface.example.com/snapshot"), env());
    await loud.fetch(new Request("https://ingest.example.com/snapshot/digest"), env());
    expect(logged).toEqual([]);
    expect(hostAlarm(new URL("https://surface.example.com/snapshot"), envBase())).toBeNull();
  });
});

describe("pull request 109's follow-up, item 1: the rotation end time is set once, against the record's own write time", () => {
  const DAY = 24 * 3_600_000;
  const iso = (ms: number) => new Date(NOW + ms).toISOString();
  const OLD = "publisher-value-previous-example";
  // A PUT at NOW with the given record and the previous secret set. "Later by ms" is tested by moving the
  // record ms into the past (the Access assertion is dated at NOW): the same as the clock moving on.
  const putWith = async (sent: string, record: string) => {
    const e = { ...env(), PUBLISHER_TOKEN_PREVIOUS: OLD, EXPORTER_ROTATION: record };
    const res = await worker.fetch(await put(snap(iso(-60_000)), { "x-surface-publisher": sent }), e);
    return res.status;
  };
  // A record written at NOW - ms, ending untilMs after that.
  const shifted = (untilMs: number, ms: number) => `${iso(-ms)}/${iso(untilMs - ms)}`;

  test("the cap is 31 days", () => expect(ROTATION_MAX_MS).toBe(31 * DAY));

  test("the writer stores its own time with the end: <written at>/<end>", () => {
    expect(writeRotation(iso(7 * DAY), NOW)).toEqual({ record: `${iso(0)}/${iso(7 * DAY)}` });
    expect(writeRotation(` ${iso(31 * DAY)}\n`, NOW)).toEqual({ record: `${iso(0)}/${iso(31 * DAY)}` });
    const r = writeRotation(iso(DAY), NOW);
    expect("record" in r && readRotation({ EXPORTER_ROTATION: r.record })).toEqual({ writtenAt: NOW, until: NOW + DAY });
  });

  test("the writer refuses an end more than 31 days from the moment it writes, in the past, now, or malformed", () => {
    for (const until of [iso(31 * DAY + 1), iso(40 * DAY), "9999-12-31T23:59:59Z", iso(0), iso(-1), "soon", "2026-12-01", "", iso(DAY) + "/x"])
      expect([until, "error" in writeRotation(until, NOW)]).toEqual([until, true]);
  });

  test("an end 40 days out is refused at write and stays refused later, whenever the request comes", async () => {
    expect("error" in writeRotation(iso(40 * DAY), NOW)).toBe(true);
    // The same end in a hand-made record with the true write time: never readable, never accepted.
    const record = `${iso(0)}/${iso(40 * DAY)}`;
    expect(readRotation({ EXPORTER_ROTATION: record })).toBeNull();
    for (const ms of [0, DAY, 9 * DAY, 10 * DAY, 20 * DAY, 39 * DAY, 40 * DAY - 1]) {
      expect([ms, previousAccepted({ EXPORTER_ROTATION: record }, NOW + ms)]).toEqual([ms, false]);
      expect([ms, publisherSecrets({ PUBLISHER_TOKEN: PUBLISHER, PUBLISHER_TOKEN_PREVIOUS: OLD, EXPORTER_ROTATION: record }, NOW + ms)]).toEqual([ms, [PUBLISHER]]);
      const later = shifted(40 * DAY, ms);
      expect([ms, await putWith(OLD, later)]).toEqual([ms, 403]);
      expect([ms, await putWith(PUBLISHER, later)]).toEqual([ms, 200]);
    }
  });

  test("a record with an in-range end accepts the previous secret until then and not after; the current one always", async () => {
    const w = writeRotation(iso(10 * DAY), NOW);
    if (!("record" in w)) throw new Error("the writer refused an in-range end");
    for (const ms of [0, 1, DAY, 10 * DAY - 60_000, 10 * DAY - 1]) {
      expect([ms, previousAccepted({ EXPORTER_ROTATION: w.record }, NOW + ms)]).toEqual([ms, true]);
      expect([ms, await putWith(OLD, shifted(10 * DAY, ms))]).toEqual([ms, 200]);
    }
    for (const ms of [10 * DAY, 10 * DAY + 1, 11 * DAY, 60 * DAY]) {
      expect([ms, previousAccepted({ EXPORTER_ROTATION: w.record }, NOW + ms)]).toEqual([ms, false]);
      expect([ms, await putWith(OLD, shifted(10 * DAY, ms))]).toEqual([ms, 403]);
    }
    for (const ms of [0, 10 * DAY, 60 * DAY]) expect([ms, await putWith(PUBLISHER, shifted(10 * DAY, ms))]).toEqual([ms, 200]);
  });

  test("exactly 31 days from the write is in range; a millisecond more is out for good", () => {
    expect(previousAccepted({ EXPORTER_ROTATION: `${iso(0)}/${iso(31 * DAY)}` }, NOW + 30 * DAY)).toBe(true);
    for (const ms of [0, 30 * DAY, 31 * DAY - 1])
      expect([ms, previousAccepted({ EXPORTER_ROTATION: `${iso(0)}/${iso(31 * DAY + 1)}` }, NOW + ms)]).toEqual([ms, false]);
  });

  test("a record dated ahead of the Worker's clock, an end not after its write time, or a bare end time is unreadable", () => {
    // Written more than 5 minutes ahead: refused (a forged write time can't stretch the window).
    expect(previousAccepted({ EXPORTER_ROTATION: `${iso(DAY)}/${iso(2 * DAY)}` }, NOW)).toBe(false);
    expect(previousAccepted({ EXPORTER_ROTATION: `${iso(5 * 60_000 + 1)}/${iso(DAY)}` }, NOW)).toBe(false);
    // Within the 5-minute clock allowance: taken.
    expect(previousAccepted({ EXPORTER_ROTATION: `${iso(60_000)}/${iso(DAY)}` }, NOW)).toBe(true);
    for (const record of [`${iso(0)}/${iso(0)}`, `${iso(DAY)}/${iso(0)}`, iso(DAY), "none", "", "2026-13-40T00:00:00Z/2026-13-41T00:00:00Z"])
      expect([record, readRotation({ EXPORTER_ROTATION: record })]).toEqual([record, null]);
    expect(previousAccepted({}, NOW)).toBe(false);
  });
});

describe("pull request 109's follow-up, item 2: the Worker's status for the app carries the snapshot's time", () => {
  test("GET /snapshot names the held snapshot's made_at and when the Worker received it, the body unchanged", async () => {
    const e = env();
    const s = snap("2026-11-18T11:30:00Z");
    expect((await worker.fetch(await put(s), e)).status).toBe(200);
    const res = await worker.fetch(await get(), e);
    expect(res.status).toBe(200);
    expect(res.headers.get(SNAPSHOT_AT_HEADER)).toBe(s.made_at);
    expect(res.headers.get(RECEIVED_AT_HEADER)).toBe(new Date(NOW).toISOString());
    expect(res.headers.get("cache-control")).toBe(CACHE_CONTROL);
    expect(await res.json()).toEqual(s);
  });

  test("no status header on a refusal or before any snapshot", async () => {
    const e = env();
    const none = await worker.fetch(await get(), e);
    expect([none.status, none.headers.get(SNAPSHOT_AT_HEADER)]).toEqual([404, null]);
    expect((await worker.fetch(await put(snap("2026-11-18T11:30:00Z")), e)).status).toBe(200);
    const stranger = await worker.fetch(await get({ "cf-access-jwt-assertion": await jwt({ ...base, email: "someone@example.com" }) }), e);
    expect([stranger.status, stranger.headers.get(SNAPSHOT_AT_HEADER), stranger.headers.get(RECEIVED_AT_HEADER)]).toEqual([403, null, null]);
    // The exporter's digest read-back is unchanged: exactly its four keys, no status header.
    const digest = await worker.fetch(await digestGet(), e);
    expect(digest.headers.get(SNAPSHOT_AT_HEADER)).toBeNull();
  });
});
