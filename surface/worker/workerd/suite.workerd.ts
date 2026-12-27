// The Worker's suite under workerd, the runtime Cloudflare runs it on (surface/README.md, Tests):
// the Worker bundled as it deploys (wrangler deploy --dry-run, the pinned wrangler from this folder's
// lockfile, the same version the deploy job runs), run by Miniflare with a real SQLite-backed Durable
// Object bound as STORE, Access's certs served by an outbound stub.
// Run: cd surface/worker/workerd && bun install --frozen-lockfile && bun test ./suite.workerd.ts
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sign } from "node:crypto";
import { Miniflare } from "miniflare";
import { buildSnapshot, buildSnapshotV3, makeKeyPair, makePolicy, privateKey, signSnapshot } from "../../export/lib";
import { canonical, signedBytes, toBase64 } from "../../shared/canonical";
import { minuteOf, type Moment, type Moments, momentsBytes } from "../../shared/moments";
import { snapshotId } from "../../shared/snapshot";
import { DOWNGRADE_V6, REVISION_REQUIRED, SAME_REVISION, SAME_REVISION_TIME, SIGNATURE_REFUSED } from "../src/worker";
import { keysLine, keysOfFile } from "../../check-keys";
import { verifyVerdict } from "../../shared/snapshot";
import { probeBody } from "../../../cain/rootfs/opt/cain/feed/side";
import { answerOf, verdict } from "../../../cain/rootfs/opt/cain/feed/core";

// Made-up values only.
const TEAM = "https://example-team.cloudflareaccess.com";
const AUD = "aud-tag-example-0001";
const INGEST_AUD = "aud-tag-example-ingest-0002";
const OWNER = "owner@example.com";
const CLIENT_ID = "client-id-example.access";
const PUBLISHER = "publisher-value-example";
const HOST = "https://surface.example.com/snapshot";
const DIGEST = "https://surface.example.com/snapshot/digest";
// The exporter's hostname (INGEST_HOSTNAME): PUT and its digest read-back only.
const INGEST = "https://ingest.example.com/snapshot";
const INGEST_DIGEST = "https://ingest.example.com/snapshot/digest";

const FIX = join(import.meta.dir, "..", "..", "export", "fixtures");
const policy = makePolicy(readFileSync(join(FIX, "private-terms.txt"), "utf8"), JSON.parse(readFileSync(join(FIX, "exporter.json"), "utf8")));
const keys = makeKeyPair();
const thief = makeKeyPair();
type Pair = ReturnType<typeof makeKeyPair>;
// A snapshot of the synthetic record (it passes --strict, so the signer takes it) signed by a key,
// made `ms` from now (workerd reads the real clock).
// A revision's policy digest (made up; tenth round: every revision carries one).
const POLICY = "7".repeat(64);
const snap = (ms: number, k: Pair = keys, revision: { seq: number; commit: string; policy?: string } | null = null) =>
  signSnapshot(buildSnapshotV3(join(FIX, "synthetic"), policy, new Date(Date.now() + ms), revision ? { policy: POLICY, ...revision } : null).snapshot, privateKey(k.privatePem), policy);

// wrangler deploy --dry-run writes the bundle it would upload, and nothing else: no account, no token.
function bundleWithWrangler(): string {
  const out = mkdtempSync(join(tmpdir(), "surface-worker-bundle-"));
  try {
    const r = Bun.spawnSync(
      [join(import.meta.dir, "node_modules", ".bin", "wrangler"), "deploy", "--dry-run", "--outdir", out, "--config", join(import.meta.dir, "..", "wrangler.toml")],
      { cwd: import.meta.dir, env: { ...process.env, WRANGLER_SEND_METRICS: "false", CLOUDFLARE_API_TOKEN: "", CLOUDFLARE_ACCOUNT_ID: "" }, stdout: "pipe", stderr: "pipe" },
    );
    if (r.exitCode !== 0) throw new Error(`wrangler could not bundle the Worker: ${r.stderr.toString().slice(-2000)}`);
    return readFileSync(join(out, "index.js"), "utf8");
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

let rsa: CryptoKeyPair;
let jwk: JsonWebKey & { kid: string };
const b64u = (b: Uint8Array | string) => Buffer.from(typeof b === "string" ? new TextEncoder().encode(b) : b).toString("base64url");
async function jwt(claims: Record<string, unknown>, kid = "kid-1") {
  const head = b64u(JSON.stringify({ alg: "RS256", kid, typ: "JWT" }));
  const body = b64u(JSON.stringify({ aud: ["common_name" in claims ? INGEST_AUD : AUD], iss: TEAM, exp: Date.now() / 1000 + 3600, iat: Date.now() / 1000, ...claims }));
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", rsa.privateKey, new TextEncoder().encode(head + "." + body));
  return `${head}.${body}.${b64u(new Uint8Array(sig))}`;
}

const persist = mkdtempSync(join(tmpdir(), "surface-workerd-"));
let script = "";
let mf: Miniflare;
// The Worker's settings as wrangler.toml and its secrets give them.
const bindings = (publicKeys: string) => ({
  SNAPSHOT_PUBLIC_KEYS: publicKeys,
  STORE_NAME: "latest",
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
const options = (publicKeys: string) => ({
  modules: [{ type: "ESModule" as const, path: "index.js", contents: script }],
  compatibilityDate: "2026-07-01",
  bindings: bindings(publicKeys),
  // The real binding: the SnapshotStore class, SQLite-backed, kept on disk across option changes.
  durableObjects: { STORE: { className: "SnapshotStore", useSQLite: true } },
  durableObjectsPersist: persist,
  // Access's signing keys; any other outbound request fails the test.
  outboundService: (req: Request) => {
    if (req.url === `${TEAM}/cdn-cgi/access/certs`) return Response.json({ keys: [jwk] });
    return new Response("no outbound requests in this suite", { status: 599 });
  },
});

beforeAll(async () => {
  rsa = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  jwk = { ...((await crypto.subtle.exportKey("jwk", rsa.publicKey)) as JsonWebKey), kid: "kid-1" };
  // The Worker bundled as one ES module by wrangler itself, as `wrangler deploy` bundles it.
  script = bundleWithWrangler();
  mf = new Miniflare(options(`${thief.publicEntry},${keys.publicEntry}`));
  await mf.ready;
}, 60_000);

// Under Bun, Miniflare's dispatchFetch reaches the Worker at its loopback address unless the request
// names its original URL itself; the Worker tells its two hostnames apart by that URL's host, as
// Cloudflare gives it, so each request here carries it.
type Init = { method?: string; body?: string | ArrayBuffer; headers?: Record<string, string> };
const dispatch = (url: string, init: Init = {}) => mf.dispatchFetch(url, { ...init, headers: { ...(init.headers ?? {}), "MF-Original-URL": url } });

afterAll(async () => {
  await mf?.dispose();
  rmSync(persist, { recursive: true, force: true });
});

const put = async (body: unknown) =>
  dispatch(INGEST, {
    method: "PUT",
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { "cf-access-jwt-assertion": await jwt({ common_name: CLIENT_ID }), "x-surface-publisher": PUBLISHER },
  });
const get = async () => dispatch(HOST, { headers: { "cf-access-jwt-assertion": await jwt({ email: OWNER }) } });
const bodyOf = async (res: { json(): Promise<unknown> }) => (await res.json()) as Record<string, unknown>;
// A new runtime with these keys over the same persisted storage (STORE_NAME picks the object).
const fresh = async (storeName: string, publicKeys: string) => {
  await mf.dispose();
  mf = new Miniflare({ ...options(publicKeys), bindings: { ...bindings(publicKeys), STORE_NAME: storeName } });
  await mf.ready;
};

describe("the Worker under workerd, with a real Durable Object", () => {
  test("PUT a signed snapshot, then GET returns it, never cached", async () => {
    await fresh("basic", keys.publicEntry);
    expect((await get()).status).toBe(404);
    const s = snap(-60_000);
    const res = await put(s);
    expect(res.status).toBe(200);
    expect((await bodyOf(res)).id).toBe(await snapshotId(s));
    const g = await get();
    expect(g.headers.get("cache-control")).toBe("private, no-store");
    // The Worker's status for the app (pull request 109's follow-up, item 2): the snapshot's time.
    expect(g.headers.get("x-surface-snapshot-at")).toBe(s.made_at);
    expect(Number.isNaN(Date.parse(g.headers.get("x-surface-received-at") ?? ""))).toBe(false);
    expect(await g.json()).toEqual(s);
  });

  test("a concurrent upload race: twenty PUTs at once, the newest is held, every older one stored first or refused", async () => {
    await fresh("race", keys.publicEntry);
    const snaps = Array.from({ length: 20 }, (_, i) => snap(-20 * 60_000 + i * 30_000));
    // Shuffled, then all sent together.
    const order = snaps.map((s, i) => ({ s, k: (i * 7) % 20 })).sort((a, b) => a.k - b.k).map((x) => x.s);
    const results = await Promise.all(order.map(async (s) => ({ s, status: (await put(s)).status })));
    const newest = snaps[snaps.length - 1];
    expect(results.find((r) => r.s === newest)!.status).toBe(200);
    for (const r of results) expect([200, 409]).toContain(r.status);
    expect(await (await get()).json()).toEqual(newest);
    // Again, the newest and an older one together, in both orders.
    for (const flip of [false, true]) {
      await fresh(`race-pair-${flip}`, keys.publicEntry);
      const older = snap(-120_000);
      const newer = snap(-60_000);
      await Promise.all((flip ? [older, newer] : [newer, older]).map(put));
      expect(await (await get()).json()).toEqual(newer);
    }
  }, 60_000);

  test("a skewed-future made_at is refused, and so is one older than 24 hours", async () => {
    await fresh("clock", keys.publicEntry);
    expect((await put(snap(6 * 60_000))).status).toBe(400);
    expect((await put(snap(-25 * 60 * 60_000))).status).toBe(400);
    expect((await get()).status).toBe(404);
  });

  test("a retired key wrote a far-ahead snapshot; a valid key then succeeds", async () => {
    // The stolen key, still listed, writes a snapshot with a far-ahead record revision: the valid
    // key's newer one is refused.
    await fresh("retired", `${thief.publicEntry},${keys.publicEntry}`);
    const far = { seq: 999_999_999, commit: "a".repeat(40) };
    expect((await put(snap(4 * 60_000, thief, far))).status).toBe(200);
    expect((await put(snap(0, keys, { seq: 10, commit: "b".repeat(40) }))).status).toBe(409);
    // Its key retired: the next valid upload replaces it whatever its made_at or revision, and the
    // stolen key's own uploads are refused.
    await fresh("retired", `${thief.publicEntry}:retired,${keys.publicEntry}`);
    const res = await put(snap(-60_000, keys, { seq: 10, commit: "b".repeat(40) }));
    expect(res.status).toBe(200);
    expect((await bodyOf(res)).replaced_retired).toBe(true);
    const t = await put(snap(4 * 60_000 + 30_000, thief, { seq: 999_999_999 + 1, commit: "c".repeat(40) }));
    expect(t.status).toBe(403);
    // One message for a retired key and a bad signature (eighth round).
    expect((await bodyOf(t)).error).toBe(SIGNATURE_REFUSED);
  });

  test("the same bytes again (a lost response reconciled) is 200 already; an older replay is 409 naming the held identity", async () => {
    await fresh("replay", keys.publicEntry);
    const older = snap(-120_000);
    const newer = snap(-60_000);
    expect((await put(older)).status).toBe(200);
    const again = await bodyOf(await put(older));
    expect(again.already).toBe(true);
    expect((await put(newer)).status).toBe(200);
    const replay = await put(older);
    expect(replay.status).toBe(409);
    expect((await bodyOf(replay)).id).toBe(await snapshotId(newer));
  });

  test("version 1 is refused", async () => {
    await fresh("v1", keys.publicEntry);
    const v2 = snap(-60_000);
    const v1Signed = { version: 1, made_at: v2.made_at, threads: v2.threads, excluded_rows: v2.excluded_rows, skipped_rows: v2.skipped_rows };
    const sig = toBase64(new Uint8Array(sign(null, new TextEncoder().encode(canonical(v1Signed)), privateKey(keys.privatePem))));
    expect((await put({ ...v1Signed, sig, key_id: v2.key_id })).status).toBe(403);
    expect((await get()).status).toBe(404);
  });

  test("the Roadmap: version 3 with its phases is stored and served; version 2 is no longer read", async () => {
    await fresh("v3", keys.publicEntry);
    const v3 = snap(-120_000);
    expect(v3.version).toBe(3);
    expect((await put(v3)).status).toBe(200);
    const served = (await bodyOf(await get())) as { threads: { phase: string }[] };
    expect(served.threads.map((t) => t.phase)).toEqual(v3.threads.map((t) => t.phase));
    await fresh("v2", keys.publicEntry);
    const { sig: _s, ...unsigned } = { ...v3, version: 2, threads: v3.threads.map(({ phase: _p, ...t }) => t) };
    const sig = toBase64(new Uint8Array(sign(null, new TextEncoder().encode(canonical(unsigned)), privateKey(keys.privatePem))));
    expect((await put({ ...unsigned, sig })).status).toBe(403);
    expect((await get()).status).toBe(404);
    expect((await put({ ...v3, version: 2 })).status).toBe(403);
  });

  test("snapshot version 4: stored and served unchanged; a malformed one, validly signed, is refused", async () => {
    await fresh("v4", keys.publicEntry);
    const v4 = signSnapshot(buildSnapshot(join(FIX, "synthetic"), policy, new Date(Date.now() - 60_000)).snapshot, privateKey(keys.privatePem), policy);
    expect(v4.version).toBe(4);
    expect((await put(v4)).status).toBe(200);
    expect(await bodyOf(await get())).toEqual(v4);
    await fresh("v4-bad", keys.publicEntry);
    const { sig: _s, ...unsigned } = JSON.parse(JSON.stringify(v4));
    unsigned.themes.reverse();
    const sig = toBase64(new Uint8Array(sign(null, signedBytes(unsigned), privateKey(keys.privatePem))));
    expect((await put({ ...unsigned, sig })).status).toBe(403);
    expect((await get()).status).toBe(404);
  });

  test("Access is checked in the Worker: the owner's assertion can't upload, the publisher's can't read", async () => {
    await fresh("access", keys.publicEntry);
    const asOwner = await dispatch(INGEST, {
      method: "PUT",
      body: JSON.stringify(snap(-60_000)),
      headers: { "cf-access-jwt-assertion": await jwt({ email: OWNER }), "x-surface-publisher": PUBLISHER },
    });
    expect(asOwner.status).toBe(403);
    const asPublisher = await dispatch(HOST, { headers: { "cf-access-jwt-assertion": await jwt({ common_name: CLIENT_ID }) } });
    expect(asPublisher.status).toBe(403);
    expect((await dispatch(HOST)).status).toBe(403);
  });

  // Eighth round: races with revisions, each pair sent in both arrival orders, one after the other
  // (a set order) and then both at once (the runtime picks the order).
  const commit = (c: string) => c.repeat(40);
  const statusOf = async (s: unknown) => {
    const res = await put(s);
    return { status: res.status, body: await bodyOf(res) };
  };
  test("equal seq, different commits: the first stored is held, the other is 409 conflict", async () => {
    const a = snap(-120_000, keys, { seq: 7, commit: commit("a") });
    const b = snap(-60_000, keys, { seq: 7, commit: commit("b") });
    for (const [first, second] of [[a, b], [b, a]]) {
      await fresh(`eq-seq-${first === a}`, keys.publicEntry);
      expect((await statusOf(first)).status).toBe(200);
      const r = await statusOf(second);
      expect(r.status).toBe(409);
      expect(r.body.error).toMatch(/another commit at the stored snapshot's record revision/);
      expect(await (await get()).json()).toEqual(first);
    }
    for (const flip of [false, true]) {
      await fresh(`eq-seq-race-${flip}`, keys.publicEntry);
      const results = await Promise.all((flip ? [b, a] : [a, b]).map(async (s) => ({ s, ...(await statusOf(s)) })));
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(await (await get()).json()).toEqual(results.find((r) => r.status === 200)!.s);
    }
  }, 60_000);
  test("a higher seq with an older made_at wins, in either order", async () => {
    const high = snap(-120_000, keys, { seq: 8, commit: commit("c") });
    const low = snap(-60_000, keys, { seq: 6, commit: commit("d") });
    for (const [first, second] of [[high, low], [low, high]]) {
      await fresh(`hi-seq-${first === high}`, keys.publicEntry);
      await statusOf(first);
      const r = await statusOf(second);
      expect(r.status).toBe(second === high ? 200 : 409);
      expect(await (await get()).json()).toEqual(high);
    }
    for (const flip of [false, true]) {
      await fresh(`hi-seq-race-${flip}`, keys.publicEntry);
      await Promise.all((flip ? [low, high] : [high, low]).map(statusOf));
      expect(await (await get()).json()).toEqual(high);
    }
  }, 60_000);
  test("mixed revisions: held with one, a candidate without is 409 (a revision is required); held without, made_at decides", async () => {
    const withRev = snap(-120_000, keys, { seq: 5, commit: commit("e") });
    const without = snap(-60_000);
    // Held with a revision, then the newer candidate without one: refused.
    await fresh("mixed-rev-first", keys.publicEntry);
    expect((await statusOf(withRev)).status).toBe(200);
    const r1 = await statusOf(without);
    expect(r1.status).toBe(409);
    expect(r1.body.error).toBe(REVISION_REQUIRED);
    expect(await (await get()).json()).toEqual(withRev);
    // Held without, then the older candidate with one: made_at decides, 409 older.
    await fresh("mixed-null-first", keys.publicEntry);
    expect((await statusOf(without)).status).toBe(200);
    const r2 = await statusOf(withRev);
    expect(r2.status).toBe(409);
    expect(r2.body.error).toMatch(/older than the stored snapshot/);
    // Held without, a newer candidate with one: stored; from then a revision is required.
    const newerRev = snap(-30_000, keys, { seq: 5, commit: commit("e") });
    expect((await statusOf(newerRev)).status).toBe(200);
    expect((await statusOf(snap(-10_000))).body.error).toBe(REVISION_REQUIRED);
    // Both at once, in both orders: exactly one is stored and held.
    for (const flip of [false, true]) {
      await fresh(`mixed-race-${flip}`, keys.publicEntry);
      const results = await Promise.all((flip ? [without, withRev] : [withRev, without]).map(async (s) => ({ s, ...(await statusOf(s)) })));
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(await (await get()).json()).toEqual(results.find((r) => r.status === 200)!.s);
    }
  }, 60_000);

  // Ninth round: the runbooks (surface/README.md, Runbook) rehearsed against this runtime, each step as
  // the runbook gives it. The key lists are built the way the deploys build them: one public-keys.txt
  // text, its line passed to the Worker (SNAPSHOT_PUBLIC_KEYS) and to the app's check (verifyVerdict).
  const listOf = async (...lines: string[]) => keysLine((await keysOfFile(["# the key list", ...lines].join("\n")))!);
  test("runbook, key compromise: new pair, the old retired in the one list, redeploy, a replacement published", async () => {
    const stolen = makeKeyPair();
    // Before: the stolen key is listed and active, and its holder stores a snapshot numbered far ahead.
    const before = await listOf(stolen.publicEntry);
    await fresh("compromise", before);
    const far = snap(4 * 60_000, stolen, { seq: 999_999_999, commit: "f".repeat(40) });
    expect((await put(far)).status).toBe(200);
    // Step 1: a new key pair. Step 2: the old entry retired and the new added, in the one list.
    const fresh2 = makeKeyPair();
    const after = await listOf(`${stolen.publicEntry}:retired`, fresh2.publicEntry);
    // Step 3: redeploy (the same store, the new list): the Worker refuses the old key's uploads, and the
    // app (the same list) refuses its snapshot.
    await fresh("compromise", after);
    const again = await put(snap(4 * 60_000 + 10_000, stolen, { seq: 1_000_000_000, commit: "e".repeat(40) }));
    expect(again.status).toBe(403);
    expect((await bodyOf(again)).error).toBe(SIGNATURE_REFUSED);
    const parsedAfter = await keysOfFile(after.split(",").join("\n"));
    expect(await verifyVerdict(await (await get()).json(), parsedAfter)).toBe("retired");
    // Step 4: a replacement with the new key, at an ordinary revision, replaces whatever the old wrote.
    const replacement = snap(-60_000, fresh2, { seq: 12, commit: "a".repeat(40) });
    const res = await put(replacement);
    expect(res.status).toBe(200);
    expect((await bodyOf(res)).replaced_retired).toBe(true);
    const held = await (await get()).json();
    expect(held).toEqual(replacement);
    expect(await verifyVerdict(held, parsedAfter)).toBe("ok");
  }, 60_000);
  test("runbook, replay into an emptied store: no credentials, 403; a day-old capture, 400; a fresh upload, then an older replay, 409", async () => {
    // A snapshot the owner's GET returned, captured.
    await fresh("replay-old", keys.publicEntry);
    const captured = snap(-60_000, keys, { seq: 20, commit: "c".repeat(40) });
    expect((await put(captured)).status).toBe(200);
    const copy = await (await get()).json();
    // The store emptied (a new STORE_NAME).
    await fresh("replay-new", keys.publicEntry);
    expect((await get()).status).toBe(404);
    // Without both upload credentials: refused before the store sees it.
    const noCreds = await dispatch(INGEST, { method: "PUT", body: JSON.stringify(copy) });
    expect(noCreds.status).toBe(403);
    const ownerOnly = await dispatch(INGEST, {
      method: "PUT",
      body: JSON.stringify(copy),
      headers: { "cf-access-jwt-assertion": await jwt({ email: OWNER }), "x-surface-publisher": PUBLISHER },
    });
    expect(ownerOnly.status).toBe(403);
    const noHeader = await dispatch(INGEST, { method: "PUT", body: JSON.stringify(copy), headers: { "cf-access-jwt-assertion": await jwt({ common_name: CLIENT_ID }) } });
    expect(noHeader.status).toBe(403);
    expect((await get()).status).toBe(404);
    // With the credentials, a capture more than a day old: 400.
    expect((await put(snap(-25 * 60 * 60_000, keys, { seq: 19, commit: "b".repeat(40) }))).status).toBe(400);
    expect((await get()).status).toBe(404);
    // The runbook's last step: a fresh snapshot at once; then the captured one (an older revision) is 409.
    const fresher = snap(-10_000, keys, { seq: 21, commit: "d".repeat(40) });
    expect((await put(fresher)).status).toBe(200);
    const replay = await put(copy);
    expect(replay.status).toBe(409);
    expect((await bodyOf(replay)).id).toBe(await snapshotId(fresher));
    expect(await (await get()).json()).toEqual(fresher);
  }, 60_000);

  test("ninth round: a wrong aud, a wrong iss, an expired token and an unknown kid are refused on GET and PUT", async () => {
    await fresh("access-claims", keys.publicEntry);
    const s = snap(-60_000);
    expect((await put(s)).status).toBe(200);
    const cases: [Record<string, unknown>, string][] = [
      [{ aud: ["aud-of-another-application"] }, "kid-1"],
      [{ iss: "https://another-team.cloudflareaccess.com" }, "kid-1"],
      [{ exp: Date.now() / 1000 - 3600 }, "kid-1"],
      [{}, "kid-nobody-has"],
    ];
    for (const [over, kid] of cases) {
      const g = await dispatch(HOST, { headers: { "cf-access-jwt-assertion": await jwt({ email: OWNER, ...over }, kid) } });
      expect([over, kid, g.status]).toEqual([over, kid, 403]);
      const p = await dispatch(INGEST, {
        method: "PUT",
        body: JSON.stringify(snap(-30_000)),
        headers: { "cf-access-jwt-assertion": await jwt({ common_name: CLIENT_ID, ...over }, kid), "x-surface-publisher": PUBLISHER },
      });
      expect([over, kid, p.status]).toEqual([over, kid, 403]);
    }
    expect(await (await get()).json()).toEqual(s);
  });

  test("ninth round: one snapshot per revision, and the exporter's read-back", async () => {
    await fresh("per-revision", keys.publicEntry);
    const rev = { seq: 30, commit: "9".repeat(40) };
    const first = snap(-120_000, keys, rev);
    expect((await put(first)).status).toBe(200);
    const other = await put(snap(-60_000, keys, rev));
    expect(other.status).toBe(409);
    // Tenth round: the same policy digest at the same revision, other bytes: the message names the time.
    expect((await bodyOf(other)).error).toBe(SAME_REVISION_TIME);
    // Review round 1: the publisher's credentials can't read the full body; the read-back is the
    // digest route, which returns the four fields and nothing else.
    const asPublisher = { "cf-access-jwt-assertion": await jwt({ common_name: CLIENT_ID }), "x-surface-publisher": PUBLISHER };
    // With the app hostname's audience, so the identity rule is what refuses it there.
    const full = await dispatch(HOST, { headers: { ...asPublisher, "cf-access-jwt-assertion": await jwt({ common_name: CLIENT_ID, aud: [AUD] }) } });
    expect(full.status).toBe(403);
    expect(await full.json()).toEqual({ error: "not the owner" });
    const want = { digest: await snapshotId(first), seq: 30, commit: rev.commit, key_id: first.key_id };
    for (const headers of [asPublisher, { "cf-access-jwt-assertion": await jwt({ email: OWNER }) }]) {
      const back = await dispatch(headers === asPublisher ? INGEST_DIGEST : DIGEST, { headers });
      expect(back.status).toBe(200);
      const text = await back.text();
      expect(JSON.parse(text)).toEqual(want);
      for (const t of first.threads) expect(text).not.toContain(t.title);
    }
    // The owner still reads the full body.
    expect(await (await get()).json()).toEqual(first);
    // A forged CF-Access-Client-Id with no valid assertion: refused on both routes.
    for (const url of [HOST, DIGEST]) {
      const forged = await dispatch(url, { headers: { "cf-access-client-id": CLIENT_ID, "x-surface-publisher": PUBLISHER } });
      expect([url, forged.status]).toEqual([url, 403]);
    }
  });

  test("review round 1: the digest route is 404 on an empty store", async () => {
    await fresh("digest-empty", keys.publicEntry);
    const none = await dispatch(INGEST_DIGEST, { headers: { "cf-access-jwt-assertion": await jwt({ common_name: CLIENT_ID }), "x-surface-publisher": PUBLISHER } });
    expect(none.status).toBe(404);
  });

  test("tenth round, follow-up 1: the runbook for a forged high sequence from a key still active: the owner's reset, then a real upload", async () => {
    await fresh("reset", keys.publicEntry);
    const forged = snap(-120_000, keys, { seq: 999_999_999, commit: "f".repeat(40) });
    expect((await put(forged)).status).toBe(200);
    const real = snap(-60_000, keys, { seq: 40, commit: "4".repeat(40) });
    expect((await put(real)).status).toBe(409);
    const id = await snapshotId(forged);
    const reset = async (headers: Record<string, string>) => dispatch(HOST, { method: "DELETE", headers });
    const origin = new URL(HOST).origin;
    // The publisher can't, nor the owner without the exact Origin, nor naming another snapshot.
    expect((await reset({ "cf-access-jwt-assertion": await jwt({ common_name: CLIENT_ID }), "x-surface-publisher": PUBLISHER, origin, "x-surface-reset": id })).status).toBe(403);
    expect((await reset({ "cf-access-jwt-assertion": await jwt({ email: OWNER }), origin: "https://evil.example.com", "x-surface-reset": id })).status).toBe(403);
    expect((await reset({ "cf-access-jwt-assertion": await jwt({ email: OWNER }), origin, "x-surface-reset": "a".repeat(64) })).status).toBe(409);
    expect(await (await get()).json()).toEqual(forged);
    const ok = await reset({ "cf-access-jwt-assertion": await jwt({ email: OWNER }), origin, "x-surface-reset": id });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ reset: true, id });
    expect((await get()).status).toBe(404);
    expect((await put(real)).status).toBe(200);
    expect(await (await get()).json()).toEqual(real);
  });

  test("tenth round, follow-up 1: the same seq and commit replaces the held snapshot only once its key is retired, from an active key", async () => {
    await fresh("same-rev-retired", `${thief.publicEntry},${keys.publicEntry}`);
    const rev = { seq: 50, commit: "5".repeat(40) };
    expect((await put(snap(-120_000, thief, rev))).status).toBe(200);
    const mine = snap(-60_000, keys, rev);
    expect((await put(mine)).status).toBe(409);
    await fresh("same-rev-retired", `${thief.publicEntry}:retired,${keys.publicEntry}`);
    const res = await put(mine);
    expect(res.status).toBe(200);
    expect((await bodyOf(res)).replaced_retired).toBe(true);
  });

  test("tenth round, follow-up 9: the digest route's keys are exactly digest, seq, commit and key_id, in a bounded body", async () => {
    await fresh("digest-keys", keys.publicEntry);
    const s = snap(-60_000, keys, { seq: 60, commit: "6".repeat(40) });
    expect((await put(s)).status).toBe(200);
    const back = await dispatch(INGEST_DIGEST, { headers: { "cf-access-jwt-assertion": await jwt({ common_name: CLIENT_ID }), "x-surface-publisher": PUBLISHER } });
    const text = await back.text();
    expect(Object.keys(JSON.parse(text)).sort()).toEqual(["commit", "digest", "key_id", "seq"]);
    expect(new TextEncoder().encode(text).byteLength).toBeLessThanOrEqual(512);
  });

  test("tenth round, follow-up 5: a Worker with no active key is unhealthy on every route", async () => {
    await fresh("unhealthy", `${keys.publicEntry}:retired`);
    for (const res of [await get(), await put(snap(-60_000)), await dispatch(DIGEST, { headers: { "cf-access-jwt-assertion": await jwt({ email: OWNER }) } })]) {
      expect(res.status).toBe(503);
      expect(String((await bodyOf(res)).error)).toMatch(/^unhealthy: /);
    }
  });

  test("review round 1 of pull request 101, items 2 and 7: a service token on a data route is refused, the exporter only by common_name, and every answer is private, no-store", async () => {
    await fresh("round1", keys.publicEntry);
    expect((await put(snap(-60_000))).status).toBe(200);
    const ok = await get();
    const service = await dispatch(HOST, { headers: { "cf-access-jwt-assertion": await jwt({ common_name: CLIENT_ID }), "x-surface-publisher": PUBLISHER } });
    const bySub = await dispatch(INGEST, { method: "PUT", body: JSON.stringify(snap(-30_000)), headers: { "cf-access-jwt-assertion": await jwt({ sub: CLIENT_ID }), "x-surface-publisher": PUBLISHER } });
    const head = await dispatch(HOST, { method: "HEAD", headers: { "cf-access-jwt-assertion": await jwt({ email: OWNER }) } });
    expect([ok.status, service.status, bySub.status, head.status]).toEqual([200, 403, 403, 405]);
    for (const r of [ok, service, bySub, head]) {
      expect(r.headers.get("cache-control")).toBe("private, no-store");
      await r.arrayBuffer();
    }
  });
  test("round 1 of pull request 109, item 4: the current exporter secret always publishes; the previous one only until its recorded end", async () => {
    const OLD = "publisher-value-previous-example";
    const withRecord = async (name: string, record: string | null) => {
      await mf.dispose();
      const b: Record<string, string> = { ...bindings(keys.publicEntry), STORE_NAME: name, PUBLISHER_TOKEN_PREVIOUS: OLD };
      if (record === null) delete b.EXPORTER_ROTATION;
      else b.EXPORTER_ROTATION = record;
      mf = new Miniflare({ ...options(keys.publicEntry), bindings: b });
      await mf.ready;
    };
    const putAs = async (sent: string, ms: number) =>
      dispatch(INGEST, { method: "PUT", body: JSON.stringify(snap(ms)), headers: { "cf-access-jwt-assertion": await jwt({ common_name: CLIENT_ID }), "x-surface-publisher": sent } });
    // [record, the previous secret accepted?]: idle, overlap, after the window, missing, unreadable.
    // A record is "<written at>/<end>" (rotation.ts; pull request 109's follow-up, item 1).
    const t = (ms: number) => new Date(Date.now() + ms).toISOString();
    const DAY = 24 * 3_600_000;
    for (const [record, previous] of [
      ["none", false],
      [`${t(-60_000)}/${t(3_600_000)}`, true],
      [`${t(-3_600_000)}/${t(-1_000)}`, false],
      [null, false],
      ["soon", false],
      // A bare end time (the earlier form) is unreadable.
      [t(3_600_000), false],
      // The end set once: more than 31 days after its own write time is refused, even once it is near
      // (written 20 days ago, ending in 20 days: 40 days after the write).
      [`${t(-20 * DAY)}/${t(20 * DAY)}`, false],
      [`${t(0)}/${t(40 * DAY)}`, false],
      // An in-range record written 20 days ago, ending in 10: still accepted.
      [`${t(-20 * DAY)}/${t(10 * DAY)}`, true],
      // Written ahead of the Worker's clock: unreadable.
      [`${t(DAY)}/${t(2 * DAY)}`, false],
    ] as const) {
      await withRecord(`rotation-${String(record)}`, record);
      const current = await putAs(PUBLISHER, -60_000);
      expect([record, current.status]).toEqual([record, 200]);
      await current.arrayBuffer();
      const old = await putAs(OLD, -30_000);
      expect([record, old.status]).toEqual([record, previous ? 200 : 403]);
      await old.arrayBuffer();
    }
  }, 60_000);
  test("two hostnames: a write on the app hostname and a read on the ingest hostname are refused, and any other hostname is 404", async () => {
    await fresh("hosts", keys.publicEntry);
    const s = snap(-60_000);
    const publisher = { "cf-access-jwt-assertion": await jwt({ common_name: CLIENT_ID }), "x-surface-publisher": PUBLISHER };
    const owner = { "cf-access-jwt-assertion": await jwt({ email: OWNER }) };
    const appPut = await dispatch(HOST, { method: "PUT", body: JSON.stringify(s), headers: publisher });
    // Round 2 of pull request 109, item 2: outside the app hostname's table.
    expect(appPut.status).toBe(405);
    expect(appPut.headers.get("allow")).toBe("GET, DELETE");
    expect((await get()).status).toBe(404);
    expect((await put(s)).status).toBe(200);
    const ingestGet = await dispatch(INGEST, { headers: owner });
    expect(ingestGet.status).toBe(405);
    expect(ingestGet.headers.get("cache-control")).toBe("private, no-store");
    expect(ingestGet.headers.get("allow")).toBe("PUT");
    expect((await dispatch(INGEST_DIGEST, { headers: owner })).status).toBe(403);
    expect((await dispatch(INGEST_DIGEST, { headers: publisher })).status).toBe(200);
    // Round 1 of pull request 109, item 1: any other host is a plain 404, every method.
    for (const host of ["https://surface-snapshot.example.workers.dev", "https://unknown.example.com", "https://abc123.surface.pages.dev"])
      for (const method of ["GET", "PUT", "DELETE", "POST"]) {
        const dev = await dispatch(`${host}/snapshot`, { method, headers: owner, ...(method === "PUT" || method === "POST" ? { body: "{}" } : {}) });
        expect([host, method, dev.status]).toEqual([host, method, 404]);
        expect(await dev.text()).toBe("not found\n");
      }
    expect((await get()).status).toBe(200);
  });
  test("round 1 of pull request 109, item 2: each hostname takes only its own Access application's audience", async () => {
    await fresh("audiences", keys.publicEntry);
    const s = snap(-60_000);
    const send = async (url: string, method: string, token: string | null, extra: Record<string, string> = {}) => {
      const headers: Record<string, string> = { ...extra };
      if (token !== null) headers["cf-access-jwt-assertion"] = token;
      const r = await dispatch(url, { method, headers, ...(method === "PUT" ? { body: JSON.stringify(s) } : {}) });
      return { status: r.status, error: (await bodyOf(r)).error };
    };
    const pub = { "x-surface-publisher": PUBLISHER };
    // Ingest: missing, wrong audience (the app's), valid.
    expect(await send(INGEST, "PUT", null, pub)).toEqual({ status: 403, error: "no Access assertion" });
    expect(await send(INGEST, "PUT", await jwt({ common_name: CLIENT_ID, aud: [AUD] }), pub)).toEqual({ status: 403, error: "an Access assertion for another application" });
    expect((await get()).status).toBe(404);
    expect((await send(INGEST, "PUT", await jwt({ common_name: CLIENT_ID }), pub)).status).toBe(200);
    // App: missing, wrong audience (the ingest one's), valid.
    expect(await send(HOST, "GET", null)).toEqual({ status: 403, error: "no Access assertion" });
    expect(await send(HOST, "GET", await jwt({ email: OWNER, aud: [INGEST_AUD] }))).toEqual({ status: 403, error: "an Access assertion for another application" });
    expect((await send(HOST, "GET", await jwt({ email: OWNER }))).status).toBe(200);
  });

  // Site answers (org/projects/surface/answer-on-site-spec.md): the site's posts on the app hostname, the
  // Pi's read and ack on the ingest hostname, the queue in the real Durable Object, kept across a restart.
  test("the outage count: the owner only, and off without its key", async () => {
    const OUTAGES = "https://surface.example.com/outages";
    expect((await dispatch(OUTAGES)).status).toBe(403);
    const res = await dispatch(OUTAGES, { headers: { "cf-access-jwt-assertion": await jwt({ email: OWNER }) } });
    expect([res.status, res.headers.get("cache-control"), await bodyOf(res)]).toEqual([200, "private, no-store", { v: 1, state: "off" }]);
  });

  test("reminders: the link's list on the ingest hostname, once, and none from before it; a device has one push, whatever its service answers", async () => {
    const MOMENTS = "https://ingest.example.com/calendar/moments";
    const link = async () => ({ "cf-access-jwt-assertion": await jwt({ common_name: CLIENT_ID }), "x-surface-publisher": PUBLISHER });
    const m = minuteOf(Date.now());
    let n = Date.now(), store = "";
    const signed = (state: Moments["state"], moments: Moment[]) => {
      const list: Moments = { v: 1, store, n: ++n, state, moments };
      const key_id = keys.publicEntry.split(":")[0];
      return JSON.stringify({ list, key_id, sig: toBase64(new Uint8Array(sign(null, momentsBytes(list, key_id), privateKey(keys.privatePem)))) });
    };
    const up = async (body: string, url = MOMENTS) => dispatch(url, { method: "PUT", body, headers: await link() });
    const first = await up(signed("on", []));
    store = String((await bodyOf(first)).store);
    expect([first.status, store.length]).toEqual([409, 36]);
    const taken = await up(signed("on", [[m + 5, m + 35]]));
    expect([taken.status, await bodyOf(taken)]).toEqual([200, { store, n, state: "on", now: expect.any(Number), holds: false, fired: [] }]);
    // One due now: no device has alerts on here, so none is pushed to, and nothing goes out.
    const now = signed("on", [[m, m + 30]]);
    expect((await bodyOf(await up(now))).fired).toEqual([[m, m + 30]]);
    const again = await up(now);
    expect([again.status, (await bodyOf(again)).error]).toEqual([409, "n: not after the last one taken"]);
    expect((await up(signed("on", [[m + 5, m + 35]]), "https://surface.example.com/calendar/moments")).status).toBe(404);
    expect((await up(signed("on", [[m + 5, m + 35]]).replace(String(m + 35), String(m + 36)))).status).toBe(403);
    const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"])) as CryptoKeyPair;
    const ALERTS = "https://surface.example.com/alerts", PHONE = "https://web.push.apple.com/made-up", pushes: string[] = [], plain = options(keys.publicEntry);
    let status = 201;
    const outboundService = (req: Request) => (req.url === PHONE ? (pushes.push(req.headers.get("topic")!), new Response(null, { status })) : plain.outboundService(req));
    await mf.dispose();
    mf = new Miniflare({ ...plain, outboundService, bindings: { ...plain.bindings, STORE_NAME: "reminded", PUSH_KEY: JSON.stringify(await crypto.subtle.exportKey("jwk", pair.privateKey)) } });
    await mf.ready;
    const headers = { "cf-access-jwt-assertion": await jwt({ email: OWNER }), origin: "https://surface.example.com", "x-surface-reset": "alerts", "content-type": "application/json" };
    expect((await bodyOf(await dispatch(ALERTS, { method: "POST", headers, body: JSON.stringify({ url: PHONE, on: true, name: "Safari on iPhone" }) }))).on).toBe(true);
    store = String((await bodyOf(await up(signed("on", [])))).store);
    // Taken; refused; gone; and then no device is on. The object's own alarm sends each time.
    for (const [i, [answer, pushed, unsent, devices]] of ([[201, 1, 0, 1], [500, 2, 1, 1], [410, 3, 1, 0], [201, 3, 1, 0]] as const).entries()) {
      status = answer; const from = Date.now();
      expect((await up(signed("on", [[m - 4 + i, m + 30]]))).status).toBe(200);
      let s: { devices?: number; unsent?: { n: number; at: string } } = {};
      for (let k = 0; k < 40 && !(unsent ? Date.parse(s.unsent?.at ?? "") >= from : pushes.length); k++) { await Bun.sleep(100); s = await bodyOf(await dispatch(ALERTS, { headers })); }
      await Bun.sleep(300);
      expect([answer, pushes.length, s.unsent?.n ?? 0, s.devices]).toEqual([answer, pushed, unsent, devices]);
      if (i) continue;
      const read = async () => bodyOf(await dispatch("https://ingest.example.com/alerts/shown", { headers: await link() })), before = await read();
      const word = await dispatch(`${ALERTS}/shown`, { method: "POST", headers: { ...headers, "x-surface-reset": "alerts/shown" }, body: JSON.stringify({ url: PHONE, pairs: [[m - 4, m + 30]] }) });
      expect([before.open, word.status, (await read()).open]).toEqual([[{ at: m - 4, end: m + 30, from: expect.any(Number) }], 200, []]);
    }
    expect([...new Set(pushes)]).toEqual(["reminder"]);
  }, 60_000);

  test("site answers: queued from the app hostname, read and acked from the ingest hostname, kept across a restart", async () => {
    await fresh("answers", keys.publicEntry);
    const APP_ANSWERS = "https://surface.example.com/answers";
    const APP_DEVICES = "https://surface.example.com/devices";
    const origin = new URL(HOST).origin;
    const site = async (route: "answers" | "devices", over: Record<string, string> = {}) => ({
      "cf-access-jwt-assertion": await jwt({ email: OWNER }),
      origin,
      "x-surface-reset": route,
      "content-type": "application/json",
      ...over,
    });
    const pi = async () => ({ "cf-access-jwt-assertion": await jwt({ common_name: CLIENT_ID }), "x-surface-publisher": PUBLISHER });
    let n = 0;
    const answer = () => ({
      kind: "answer",
      answer: { v: 1, purpose: "heycain-answer", card: "123456789012345678", rev: "fedcba9876543210", choice: 0, label: "Yes", at: new Date().toISOString(), nonce: (++n).toString(16).padStart(32, "0"), device: "0123456789abcdef" },
      sig: "AAAA",
    });
    const enroll = () => ({
      kind: "enroll",
      enroll: {
        v: 1,
        purpose: "heycain-enroll",
        device_key: toBase64(new Uint8Array(65).fill(4)),
        passkey: { id: "cred-id_1", key: "AAAA", alg: -7 },
        browser: "Safari",
        system: "iPhone",
        at: new Date().toISOString(),
        nonce: (++n).toString(16).padStart(32, "0"),
      },
      sig: "AAAA",
    });
    const send = async (url: string, headers: Record<string, string>, body: unknown) =>
      dispatch(url, { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) });
    const list = async (after = 0) => dispatch(`https://ingest.example.com/answers?after=${after}`, { headers: await pi() });

    const a = answer();
    const queued = await send(APP_ANSWERS, await site("answers"), a);
    expect(queued.status).toBe(202);
    expect(queued.headers.get("cache-control")).toBe("private, no-store");
    const first = (await bodyOf(queued)).seq as number;
    const e = enroll();
    expect((await send(APP_DEVICES, await site("devices"), e)).status).toBe(202);
    expect((await send(APP_DEVICES, await site("devices"), enroll())).status).toBe(409);
    // Refused: another Origin, the wrong header value, not JSON, too big, the exporter's token on the app hostname.
    expect((await send(APP_ANSWERS, await site("answers", { origin: "https://evil.example.com" }), answer())).status).toBe(403);
    expect((await send(APP_ANSWERS, await site("answers", { "x-surface-reset": "devices" }), answer())).status).toBe(403);
    expect((await send(APP_ANSWERS, await site("answers", { "content-type": "text/plain" }), answer())).status).toBe(415);
    expect((await send(APP_ANSWERS, await site("answers"), JSON.stringify(answer()) + " ".repeat(16 * 1024))).status).toBe(413);
    expect((await send(APP_ANSWERS, { ...(await pi()), origin, "x-surface-reset": "answers", "content-type": "application/json" }, answer())).status).toBe(403);
    expect((await send("https://ingest.example.com/answers", await site("answers"), answer())).status).toBe(405);

    // A restart over the same storage: the queue and its seq are kept.
    await fresh("answers", keys.publicEntry);
    const read = await list();
    expect(read.status).toBe(200);
    const entries = (await read.json()) as { seq: number; received: string; body: unknown }[];
    expect(entries.map((x) => x.body)).toEqual([a, e]);
    expect(entries[0].seq).toBe(first);
    expect(entries[1].seq).toBeGreaterThan(first);
    const acked = await dispatch("https://ingest.example.com/answers/ack", { method: "POST", headers: await pi(), body: JSON.stringify({ through: first }) });
    expect(await acked.json()).toEqual({ acked: first, left: 1 });
    expect(((await (await list()).json()) as unknown[]).length).toBe(1);
    // The owner can't read the queue; the Pi can't post to it.
    expect((await dispatch("https://surface.example.com/answers", { headers: { "cf-access-jwt-assertion": await jwt({ email: OWNER }) } })).status).toBe(405);
    const next = await send(APP_ANSWERS, await site("answers"), answer());
    expect((await bodyOf(next)).seq as number).toBeGreaterThan(entries[1].seq);
  });

  test("site answers: the rate limit answers 429 past 30 answers a minute", async () => {
    await fresh("answers-rate", keys.publicEntry);
    const headers = async () => ({ "cf-access-jwt-assertion": await jwt({ email: OWNER }), origin: new URL(HOST).origin, "x-surface-reset": "answers", "content-type": "application/json" });
    const statuses: number[] = [];
    for (let i = 0; i < 31; i++) {
      const body = {
        kind: "answer",
        answer: { v: 1, purpose: "heycain-answer", card: "123456789012345678", rev: "fedcba9876543210", choice: 0, label: "Yes", at: new Date().toISOString(), nonce: (1000 + i).toString(16).padStart(32, "0"), device: "0123456789abcdef" },
        sig: "AAAA",
      };
      statuses.push((await dispatch("https://surface.example.com/answers", { method: "POST", headers: await headers(), body: JSON.stringify(body) })).status);
    }
    expect(statuses.slice(0, 30).every((s) => s === 202)).toBe(true);
    expect(statuses[30]).toBe(429);
  });

  test("snapshot version 6: replaces a version 5 at the same revision and policy, and a version 5 is then refused", async () => {
    await fresh("v6-order", keys.publicEntry);
    const rev = { seq: 60, commit: "6".repeat(40), policy: POLICY };
    const v4: Record<string, unknown> = { ...signSnapshot(buildSnapshot(join(FIX, "synthetic"), policy, new Date(Date.now() - 60_000), rev).snapshot, privateKey(keys.privatePem), policy) };
    const signRaw = (v: Record<string, unknown>) => {
      const { sig: _s, ...rest } = v;
      return { ...rest, sig: toBase64(new Uint8Array(sign(null, signedBytes(rest), privateKey(keys.privatePem)))) };
    };
    const v5 = signRaw({ ...v4, version: 5, waiting: [], waiting_more: 0, live: 4 });
    const v6 = signRaw({ ...v4, version: 6, waiting: [], waiting_more: 0, live: 1, answers: [], devices: [], pending: null });
    expect((await put(v5)).status).toBe(200);
    expect((await put(v6)).status).toBe(200);
    const back = await put(v5);
    expect([back.status, (await bodyOf(back)).error]).toEqual([409, DOWNGRADE_V6]);
    expect(await (await get()).json()).toEqual(v6);
  });
});

// The site feed's probes (Cain 0.21.0, cain feed/side.ts): the real Worker answers each as the feed expects,
// before and after the rotation, and the store is untouched by every answer.
describe("the feed's rotation probes", () => {
  test("Phase A and B against the real Worker: the expected answers, and the store unchanged", async () => {
    const oldK = makeKeyPair(), newK = makeKeyPair();
    const digest = async () => (await dispatch(INGEST_DIGEST, { headers: { "cf-access-jwt-assertion": await jwt({ common_name: CLIENT_ID }), "x-surface-publisher": PUBLISHER } })).text();
    const cases = [
      { list: oldK.publicEntry, signer: oldK, fresh: oldK, refused: newK },
      { list: `${newK.publicEntry},${oldK.publicEntry}:retired`, signer: newK, fresh: newK, refused: oldK },
    ];
    for (const [i, c] of cases.entries()) {
      await fresh(`probes-${i}`, c.list);
      for (const held of [false, true]) {
        if (held) expect((await put(snap(-60_000, c.signer))).status).toBe(200);
        const before = await digest();
        for (const [k, want] of [[c.fresh, "fresh"], [c.refused, "refused"]] as const) {
          const res = await put(probeBody(k.privatePem));
          expect(verdict(want, answerOf(res.status, await res.text()))).toBe("pass");
          expect(await digest()).toBe(before);
        }
      }
    }
  });
});
