// The Pi's side of the surface's deploy (surface/README.md, Deploy). Every secret the exporter needs is
// made here and stays here: the exporter's private key, the Access service token's client id and secret
// (Cloudflare shows the secret once, to the call that makes it, which runs here), and the publisher
// value (made here from the Pi's own random source). Nothing here prints a secret; each file holding one
// is mode 0600 in a folder of mode 0700 that only root can read.
//
// It runs in Cain's App container as root (the folder is /data/surface, Cain's persistent storage):
//   docker exec -i "$(docker ps --format '{{.Names}}' | grep 0fcc2575_cain)" \
//     bun /data/surface/harness/surface/deploy/pi.ts <command>
//
//   init                 make the folder, the sealed-box key and the exporter's key pair (once; again
//                        prints only the two public values)
//   publisher < box      open the setup job's sealed box (a token for the hour), make the exporter's
//                        service token here, attach it to the Access application by its own policy, make
//                        the publisher value, set the Worker's two publisher secrets, and write the
//                        upload environment (publisher.env)
//   synthetic            the synthetic record as a git checkout with an upstream, its dry run and its
//                        first upload (checklist step 3's end)
//   smoke [--empty-ok]   the service token's own checks (follow-up 12): 403 at GET /snapshot, the digest's
//                        four fields only at GET /snapshot/digest, nothing of a snapshot at /
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, cpSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { join, resolve } from "node:path";
import { open as openBox, makeBoxKey, rawPublic } from "./box";
import { cloudflare, type Cf, type Fetch } from "./cloudflare";
import { EXPORTER_POLICY, ensurePolicy, putSecret, SERVICE_TOKEN, SESSION, hostnameProblem } from "./setup";
import { parseDigest } from "../export/index";
import { createPrivateKey, createPublicKey } from "node:crypto";

export const DEFAULT_DIR = "/data/surface";
export const BOX_KEY = "box.key";
export const KEYS = "keys";
export const PUBLISHER_ENV = "publisher.env";
export const SERVICE_TOKEN_DURATION = "8760h";

function writeSecret(path: string, text: string) {
  const tmp = `${path}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`;
  writeFileSync(tmp, text, { mode: 0o600, flag: "wx" });
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
}
function privateDir(dir: string) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
}

// The upload environment: the four variables --put reads, one a line.
export const ENV_KEYS = ["SURFACE_PUT_HOST", "SURFACE_ACCESS_CLIENT_ID", "SURFACE_ACCESS_CLIENT_SECRET", "SURFACE_PUBLISHER_TOKEN"] as const;
export function envText(v: Record<(typeof ENV_KEYS)[number], string>): string {
  for (const k of ENV_KEYS) if (!v[k] || /[\s'"\\$`]/.test(v[k])) throw new Error(`${k}: empty or not a plain value`);
  return ENV_KEYS.map((k) => `${k}=${v[k]}`).join("\n") + "\n";
}
export function readEnv(path: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const m = /^([A-Z_]+)=(.*)$/.exec(line.trim());
    if (m) out[m[1]] = m[2];
  }
  return out;
}

export function init(dir: string, log: (l: string) => void): { box: string; entry: string } {
  privateDir(dir);
  const boxFile = join(dir, BOX_KEY);
  if (!existsSync(boxFile)) writeSecret(boxFile, makeBoxKey().privatePem);
  const box = rawPublic(createPublicKey(createPrivateKey(readFileSync(boxFile, "utf8"))));
  const keys = join(dir, KEYS);
  if (!existsSync(join(keys, "surface.key"))) {
    privateDir(keys);
    execFileSync("bun", [join(import.meta.dir, "..", "export", "index.ts"), "--keygen", keys], { stdio: ["ignore", "ignore", "inherit"] });
  }
  chmodSync(join(keys, "surface.key"), 0o600);
  const entry = readFileSync(join(keys, "surface.pub.entry"), "utf8").trim();
  log(`the sealed-box key (the repository variable SURFACE_PI_BOX_KEY): ${box}`);
  log(`the exporter's key-list entry (its own line in surface/public-keys.txt): ${entry}`);
  return { box, entry };
}

interface Payload {
  v: number;
  token: string;
  token_id: string;
  expires: string;
  account_id: string;
  host: string;
  app_id: string;
}
export function openPayload(dir: string, sealed: string, now = Date.now()): Payload {
  const p = JSON.parse(openBox(readFileSync(join(dir, BOX_KEY), "utf8"), JSON.parse(sealed))) as Payload;
  if (p.v !== 1 || !p.token || !/^[0-9a-f]{32}$/.test(p.account_id) || hostnameProblem(p.host) || !p.app_id) throw new Error("the sealed box holds no publisher setup");
  if (Date.parse(p.expires) <= now) throw new Error("the sealed box's token has expired: run the setup workflow again for a fresh one");
  return p;
}

// The exporter's service token, made here so its secret never leaves the Pi: a new one each time this
// runs without a working one (publisher.env missing, or naming a token Cloudflare no longer has), the
// older ones of that name deleted once the new one is attached and set. Then its own Access policy,
// attached to the application second (after the owner's), the publisher value, and the Worker's two
// secrets. publisher.env is written last, whole.
export async function publisher(cf: Cf, dir: string, p: Payload, log: (l: string) => void, rotate = false): Promise<void> {
  const acct = p.account_id;
  const envFile = join(dir, PUBLISHER_ENV);
  const tokens = await cf.list<{ id: string; name: string; client_id: string }>(`/accounts/${acct}/access/service_tokens`);
  const named = tokens.filter((t) => t.name === SERVICE_TOKEN);
  const current = existsSync(envFile) ? readEnv(envFile) : null;
  const working = current && named.find((t) => t.client_id === current.SURFACE_ACCESS_CLIENT_ID);
  if (working && !rotate && current!.SURFACE_PUT_HOST === p.host) {
    log(`the exporter's service token is there and publisher.env names it; nothing to make (pass --rotate for new credentials)`);
    return;
  }
  const made = await cf.post<{ id: string; client_id: string; client_secret: string }>(`/accounts/${acct}/access/service_tokens`, {
    name: SERVICE_TOKEN,
    duration: SERVICE_TOKEN_DURATION,
  });
  if (!made?.id || !made.client_id || !made.client_secret) throw new Error("Cloudflare made no service token");
  log("the exporter's service token: made here (its client id and secret are not shown)");
  const policy = await ensurePolicy(cf, acct, EXPORTER_POLICY, "non_identity", [{ service_token: { token_id: made.id } }], log);
  await attachSecond(cf, acct, p.app_id, policy, log);
  const publisherValue = randomBytes(32).toString("base64url");
  await putSecret(cf, acct, "PUBLISHER_CLIENT_ID", made.client_id);
  await putSecret(cf, acct, "PUBLISHER_TOKEN", publisherValue);
  log("the Worker's PUBLISHER_CLIENT_ID and PUBLISHER_TOKEN: set (not shown)");
  writeSecret(
    envFile,
    envText({ SURFACE_PUT_HOST: p.host, SURFACE_ACCESS_CLIENT_ID: made.client_id, SURFACE_ACCESS_CLIENT_SECRET: made.client_secret, SURFACE_PUBLISHER_TOKEN: publisherValue }),
  );
  log(`publisher.env: written (mode 0600)`);
  for (const old of named) {
    await cf.del(`/accounts/${acct}/access/service_tokens/${old.id}`);
    log("an older exporter service token: deleted");
  }
}

// The application's policies become [its first (the owner's), this one]; nothing else of it changes.
export async function attachSecond(cf: Cf, acct: string, appId: string, policyId: string, log: (l: string) => void): Promise<void> {
  const app = await cf.get<Record<string, unknown> & { policies?: { id: string; precedence?: number }[]; session_duration?: string }>(`/accounts/${acct}/access/apps/${appId}`);
  const sorted = (app.policies ?? []).slice().sort((a, b) => (a.precedence ?? 0) - (b.precedence ?? 0));
  if (!sorted.length) throw new Error("the Access application has no owner policy; run the setup workflow first");
  const want = [{ id: sorted[0].id, precedence: 1 }, { id: policyId, precedence: 2 }];
  if (JSON.stringify(sorted.map((x) => x.id)) === JSON.stringify(want.map((x) => x.id))) return log(`Access policy "${EXPORTER_POLICY}": attached`);
  if (app.session_duration !== SESSION) throw new Error("the Access application isn't the one the setup made; run the setup workflow first");
  const { id: _id, aud: _aud, created_at: _c, updated_at: _u, ...rest } = app as Record<string, unknown>;
  await cf.put(`/accounts/${acct}/access/apps/${appId}`, { ...rest, policies: want });
  log(`Access policy "${EXPORTER_POLICY}": attached second, after the owner's`);
}

// Follow-up 12: the service token, live. GET /snapshot is the Worker's own 403 ("not the owner"), never
// a redirect (that would be Access refusing the token) and never a body; GET /snapshot/digest is 200
// with exactly the digest's four fields (or 404 before anything is stored, with --empty-ok); / gives
// nothing of a snapshot.
export async function tokenSmoke(fetchFn: Fetch, env: Record<string, string>, emptyOk: boolean, log: (l: string) => void): Promise<string[]> {
  const host = env.SURFACE_PUT_HOST;
  const headers = {
    "CF-Access-Client-Id": env.SURFACE_ACCESS_CLIENT_ID,
    "CF-Access-Client-Secret": env.SURFACE_ACCESS_CLIENT_SECRET,
    "x-surface-publisher": env.SURFACE_PUBLISHER_TOKEN,
    "user-agent": "surface-smoke",
  };
  const problems: string[] = [];
  const get = async (path: string) => {
    try {
      const res = await fetchFn(`https://${host}${path}`, { method: "GET", redirect: "manual", headers });
      return { status: res.status, text: await res.text().catch(() => "") };
    } catch {
      return { status: 0, text: "" };
    }
  };
  const full = await get("/snapshot");
  let fullOk = false;
  try {
    fullOk = full.status === 403 && JSON.stringify(JSON.parse(full.text)) === JSON.stringify({ error: "not the owner" });
  } catch {}
  log(`${fullOk ? "ok  " : "FAIL"} the service token at GET /snapshot: ${full.status}`);
  if (!fullOk) problems.push(`the service token at GET /snapshot got ${full.status}, not the Worker's 403 "not the owner"`);
  const digest = await get("/snapshot/digest");
  const parsed = digest.status === 200 ? parseDigest(digest.text) : null;
  const digestOk = !!parsed || (emptyOk && digest.status === 404);
  log(`${digestOk ? "ok  " : "FAIL"} the service token at GET /snapshot/digest: ${digest.status}${parsed ? ", the four fields only" : ""}`);
  if (!digestOk) problems.push(`the service token at GET /snapshot/digest got ${digest.status}${digest.status === 200 ? " with fields outside the digest's four" : ""}`);
  const root = await get("/");
  const leaks = /"threads"|"sig"|"made_at"/.test(root.text);
  log(`${leaks ? "FAIL" : "ok  "} the service token at /: ${root.status}${leaks ? ", with snapshot fields in it" : ", no snapshot in it"}`);
  if (leaks) problems.push("the service token at / got snapshot fields");
  return problems;
}

// The synthetic record (export/fixtures/synthetic, made up whole) as a git checkout with an upstream
// beside it, so a revision is signed; then its dry run (the report outside any work tree), and the
// upload with exactly the approval that dry run printed (--first-upload into the empty store when this
// machine has never uploaded). The fixture config and terms files are committed in this checkout.
export async function synthetic(dir: string, env: Record<string, string>, log: (l: string) => void): Promise<number> {
  const here = resolve(import.meta.dir, "..");
  const work = join(dir, "synthetic");
  const upstream = join(work, "upstream.git");
  const record = join(work, "record");
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-C", cwd, "-c", "user.name=surface", "-c", "user.email=surface@localhost", "-c", "commit.gpgsign=false", ...args], { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" }).trim();
  if (!existsSync(join(record, ".git"))) {
    rmSync(work, { recursive: true, force: true });
    mkdirSync(work, { recursive: true, mode: 0o700 });
    cpSync(join(here, "export", "fixtures", "synthetic"), record, { recursive: true });
    git(record, "init", "-q", "-b", "main");
    git(record, "add", "-A");
    git(record, "commit", "-q", "-m", "the synthetic record");
    mkdirSync(upstream);
    git(upstream, "init", "-q", "--bare", "-b", "main");
    git(record, "remote", "add", "origin", upstream);
    git(record, "push", "-q", "-u", "origin", "main");
    log("the synthetic record: a git checkout with an upstream");
  }
  const { main, lastUploadFile } = await import("../export/index");
  const key = join(dir, KEYS, "surface.key");
  const base = ["--record", record, "--private-terms", join(here, "export", "fixtures", "private-terms.txt"), "--config", join(here, "export", "fixtures", "exporter.json"), "--key", key];
  const reports = join(dir, "reports");
  privateDir(reports);
  const lines: string[] = [];
  const err = console.error;
  console.error = (m: string) => void lines.push(String(m));
  let code: number;
  try {
    code = await main([...base, "--dry-run", "--report", join(reports, "synthetic.private.txt")], { fetch: (u, i) => fetch(u, i), env: process.env });
  } finally {
    console.error = err;
  }
  const m = lines.join("\n").match(/add: (--approved \S+ --approve [0-9a-f]{64})/);
  if (code !== 0 || !m) {
    for (const l of lines) console.error(l);
    log("the synthetic record's dry run gave no approval; nothing uploaded");
    return code || 1;
  }
  // The synthetic upload never leaves its record of the upload beside the real key: the real record's
  // first upload goes with --first-upload --replaces <this snapshot>, into a store holding only it.
  if (existsSync(lastUploadFile(key))) {
    log("this machine has uploaded the real record (surface.last-upload.json is beside the key); the synthetic upload is for the setup only");
    return 2;
  }
  const done = join(work, "uploaded.json");
  const before = existsSync(done) ? (JSON.parse(readFileSync(done, "utf8")) as { id?: string }).id : undefined;
  const replaces = before && /^[0-9a-f]{64}$/.test(before) ? ["--replaces", before] : [];
  const put = await main([...base, "--put", `https://${env.SURFACE_PUT_HOST}/snapshot`, ...m[1].split(" "), "--first-upload", ...replaces], {
    fetch: (u, i) => fetch(u, i),
    env: { ...process.env, ...env },
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  });
  if (put !== 0) return put;
  renameSync(lastUploadFile(key), done);
  const id = (JSON.parse(readFileSync(done, "utf8")) as { id: string }).id;
  log(`the synthetic snapshot ${id} is stored; the real record's first upload replaces it: --first-upload --replaces ${id}`);
  return 0;
}

export async function cli(args: string[], stdin: () => Promise<string>): Promise<number> {
  const dirAt = args.indexOf("--dir");
  const dir = dirAt >= 0 ? args[dirAt + 1] : DEFAULT_DIR;
  const log = (l: string) => console.log(l);
  const cmd = args[0];
  if (cmd === "init") return (init(dir, log), 0);
  if (cmd === "publisher") {
    const p = openPayload(dir, await stdin());
    await publisher(cloudflare(p.token), dir, p, log, args.includes("--rotate"));
    return 0;
  }
  const envFile = join(dir, PUBLISHER_ENV);
  if (!existsSync(envFile)) return (console.error(`${envFile} is missing: run publisher first`), 2);
  const env = readEnv(envFile);
  if (cmd === "smoke") {
    const problems = await tokenSmoke((u, i) => fetch(u, i), env, args.includes("--empty-ok"), log);
    if (problems.length) return (console.error(`smoke on the Pi: ${problems.length} check(s) failed`), 1);
    log("smoke on the Pi: every check passed");
    return 0;
  }
  if (cmd === "synthetic") return synthetic(dir, env, log);
  console.error("usage: pi.ts init | publisher [--rotate] < sealed box | synthetic | smoke [--empty-ok]   [--dir <folder>]");
  return 2;
}

if (import.meta.main) {
  cli(process.argv.slice(2), () => new Response(Bun.stdin.stream()).text()).then(
    (c) => process.exit(c),
    (e) => {
      console.error(`pi: ${e instanceof Error ? e.message : String(e)}`);
      process.exit(1);
    },
  );
}
