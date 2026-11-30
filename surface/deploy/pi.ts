// The Pi's side of the surface's deploy (surface/README.md, Deploy). Every secret the exporter needs is
// made here or opened here and stays here: the exporter's private key, the Access service token's
// client id and secret (Cloudflare shows the secret once, to the call that makes it, which runs here),
// and the publisher value (made by the attach job and sealed to this Pi's box key, so it never travels
// in the clear). Nothing here prints a secret; each file holding one is mode 0600 in a folder of mode
// 0700 that only root can read, and Cain's backups must leave each out (init refuses otherwise).
//
// It runs in Cain's App container as root (the folder is /data/surface, Cain's persistent storage):
//   docker exec -i "$(docker ps --format '{{.Names}}' | grep 0fcc2575_cain)" \
//     bun /data/surface/harness/surface/deploy/pi.ts <command>
//
//   init                 refuse unless Cain's backup_exclude leaves out the box key, the exporter's
//                        private key and publisher.env, and refuse if the folder already holds any key
//                        material (round 2, fix 9); then make the folder and fresh keys: the sealed-box
//                        key and the exporter's key pair, printing only the two public values
//   new-box              a fresh sealed-box key alone (for a later publisher step, after finish deleted the
//                        last one); refuses while one is there
//   publisher < box      open the mint job's sealed box (a token for 15 minutes, Access service tokens
//                        only), make the exporter's service token here, keep its secret here
//                        (publisher.env.pending), and print only its client id and the Pi token's id, for
//                        the attach run (surface workflow, by hand)
//   prove                while the attach run waits: show, through Access, that this Pi holds the pending
//                        service token's secret; the Worker records a single-use receipt the attach run
//                        then consumes (review round 1 of pull request 97, item 3). Prints nothing to
//                        carry back: the run completes on its own
//   finish < box         open the attach run's sealed box (the publisher value), write publisher.env
//                        whole, and delete the box's private key
//   synthetic            the synthetic record as a git checkout with an upstream, its dry run and its
//                        first upload (checklist step 3's end)
//   smoke [--empty-ok]   the service token's own checks (follow-up 12): 403 at GET /snapshot, the digest's
//                        four fields only at GET /snapshot/digest, nothing of a snapshot at /
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync, cpSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { join, relative, resolve, sep } from "node:path";
import { open as openBox, makeBoxKey, rawPublic } from "./box";
import { cloudflare, type Cf, type Fetch } from "./cloudflare";
import { BOX_KINDS, SERVICE_TOKEN, SERVICE_TOKEN_DURATION, exporterNameFor, hostnameProblem, isExporterTokenName } from "./setup";
import { parseDigest } from "../export/index";
import { ATTACH_PATH } from "../worker/src/worker";
import { createPrivateKey, createPublicKey } from "node:crypto";

export const DEFAULT_DIR = "/data/surface";
export const DATA_ROOT = "/data";
// Cain's App config as installed: this checkout's (the Pi clones main, which is what is installed).
export const CAIN_CONFIG = join(import.meta.dir, "..", "..", "cain", "config.yaml");
export const BOX_KEY = "box.key";
export const KEYS = "keys";
export const PUBLISHER_ENV = "publisher.env";
export const PENDING = "publisher.env.pending";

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

// Cain's backup_exclude list, from his App's config.yaml (the block list under backup_exclude:).
export function backupExcludes(yaml: string): string[] {
  const lines = yaml.replace(/\r\n/g, "\n").split("\n");
  const at = lines.findIndex((l) => /^backup_exclude:\s*(#.*)?$/.test(l));
  if (at < 0) return [];
  const out: string[] = [];
  for (const l of lines.slice(at + 1)) {
    const m = /^\s+-\s+(?:"([^"]*)"|'([^']*)'|(\S+))\s*(#.*)?$/.exec(l);
    if (m) out.push(m[1] ?? m[2] ?? m[3]);
    else if (/^\s*(#.*)?$/.test(l)) continue;
    else break;
  }
  return out;
}
const globRe = (g: string) =>
  new RegExp("^" + g.split(/(\*\*|\*|\?)/).map((t) => (t === "**" ? ".*" : t === "*" ? "[^/]*" : t === "?" ? "[^/]" : t.replace(/[.+^${}()|[\]\\]/g, "\\$&"))).join("") + "$");
// What must be left out of every backup of Cain's data (fix 5), relative to his data folder: the box's
// private key, the exporter's private key, and publisher.env, each with whatever follows its name (the
// temporary files writeSecret makes, the pending file).
export const MUST_EXCLUDE = ["box.key*", "keys/surface.key*", "publisher.env*"] as const;
// The patterns not covered: a pattern covers one when it is the same text, or a glob matching the name
// alone and with anything after it.
export function uncovered(excludes: string[], prefix: string): string[] {
  const norm = (p: string) => p.trim().replace(/^\/+/, "").replace(/^data\//, "");
  const ex = excludes.map(norm);
  return MUST_EXCLUDE.map((p) => `${prefix}${p}`).filter((want) => {
    if (ex.includes(want)) return false;
    const base = want.slice(0, -1);
    const probes = [base, `${base}.tmp-1-abcd`, `${base}x`, `${base}.pending`];
    return !ex.some((g) => probes.every((n) => globRe(g).test(n)));
  });
}
export function backupProblem(dir: string, cainConfig: string, dataRoot = DATA_ROOT): string | null {
  const rel = relative(resolve(dataRoot), resolve(dir));
  if (!rel || rel.startsWith("..") || rel.startsWith(sep)) return `the folder ${dir} is not inside Cain's data folder ${dataRoot}, so his backup_exclude can't cover it`;
  let yaml: string;
  try {
    yaml = readFileSync(cainConfig, "utf8");
  } catch {
    return `Cain's App config (${cainConfig}) can't be read, so whether his backups leave the surface's secrets out is unknown`;
  }
  const missing = uncovered(backupExcludes(yaml), rel.split(sep).join("/") + "/");
  if (missing.length) return `Cain's backup_exclude doesn't leave out ${missing.join(", ")}: a backup would hold the surface's secrets. Cain's App needs those lines first (a Cain change)`;
  return null;
}

// Key material already in the folder (fix 9): the box key, anything under keys/, publisher.env or its
// pending file, or a temporary file of any of them. Init never reuses or overwrites one.
export function existingKeys(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name.startsWith(BOX_KEY) || name.startsWith(PUBLISHER_ENV)) out.push(name);
    if (name === KEYS) for (const k of readdirSync(join(dir, KEYS))) out.push(`${KEYS}/${k}`);
  }
  return out.sort();
}

export function init(dir: string, log: (l: string) => void, o: { cainConfig?: string; dataRoot?: string } = {}): { box: string; entry: string } {
  const bad = backupProblem(dir, o.cainConfig ?? CAIN_CONFIG, o.dataRoot ?? DATA_ROOT);
  if (bad) throw new Error(`init refused: ${bad}`);
  const there = existingKeys(dir);
  if (there.length)
    throw new Error(`init refused: ${dir} already holds key material (${there.join(", ")}); init makes fresh keys only. Move the folder aside (or use new-box for a new box key alone), then run init again`);
  privateDir(dir);
  const boxFile = join(dir, BOX_KEY);
  writeSecret(boxFile, makeBoxKey().privatePem);
  const box = rawPublic(createPublicKey(createPrivateKey(readFileSync(boxFile, "utf8"))));
  const keys = join(dir, KEYS);
  privateDir(keys);
  execFileSync("bun", [join(import.meta.dir, "..", "export", "index.ts"), "--keygen", keys], { stdio: ["ignore", "ignore", "inherit"] });
  chmodSync(join(keys, "surface.key"), 0o600);
  const entry = readFileSync(join(keys, "surface.pub.entry"), "utf8").trim();
  log(`the sealed-box key (the surface-cloudflare environment's variable SURFACE_PI_BOX_KEY): ${box}`);
  log(`the exporter's key-list entry (its own line in surface/public-keys.txt): ${entry}`);
  return { box, entry };
}

// A fresh box key alone, for a publisher step after finish deleted the last one. Refuses while one is
// there (or a temporary one), so a key is never reused or overwritten.
export function newBox(dir: string, log: (l: string) => void): string {
  if (!existsSync(dir)) throw new Error(`${dir} is missing: run pi.ts init first`);
  const there = existingKeys(dir).filter((n) => n.startsWith(BOX_KEY));
  if (there.length) throw new Error(`new-box refused: ${there.join(", ")} is there already`);
  const boxFile = join(dir, BOX_KEY);
  writeSecret(boxFile, makeBoxKey().privatePem);
  const box = rawPublic(createPublicKey(createPrivateKey(readFileSync(boxFile, "utf8"))));
  log(`the sealed-box key (the surface-cloudflare environment's variable SURFACE_PI_BOX_KEY): ${box}`);
  return box;
}

interface Payload {
  v: number;
  kind: string;
  token: string;
  token_id: string;
  token_name: string;
  expires: string;
  account_id: string;
  host: string;
}
const openJson = (dir: string, sealed: string) => {
  let box: unknown;
  try {
    box = JSON.parse(sealed);
  } catch {
    throw new Error("the sealed box is not JSON");
  }
  if (!existsSync(join(dir, BOX_KEY))) throw new Error("this Pi has no box key (used and deleted once finish ran): run pi.ts new-box for a new one and set SURFACE_PI_BOX_KEY");
  return JSON.parse(openBox(readFileSync(join(dir, BOX_KEY), "utf8"), box)) as Record<string, unknown>;
};
export function openPayload(dir: string, sealed: string, now = Date.now()): Payload {
  const o = openJson(dir, sealed);
  const str = (k: string) => (typeof o[k] === "string" ? (o[k] as string) : "");
  const p: Payload = { v: Number(o.v), kind: str("kind"), token: str("token"), token_id: str("token_id"), token_name: str("token_name"), expires: str("expires"), account_id: str("account_id"), host: str("host") };
  let named = true;
  try {
    exporterNameFor(p.token_name);
  } catch {
    named = false;
  }
  if (p.v !== 3 || p.kind !== BOX_KINDS.pi || !p.token || !named || !/^[0-9a-f]{32}$/.test(p.token_id) || !/^[0-9a-f]{32}$/.test(p.account_id) || hostnameProblem(p.host))
    throw new Error("the sealed box holds no token for the publisher step");
  if (!(Date.parse(p.expires) > now)) throw new Error("the sealed box's token has expired: run the surface workflow with pi_box again for a fresh one");
  return p;
}

// The exporter's service token, made here so its secret never leaves the Pi (the Pi's token may do
// nothing else, fix 4). Its client id and secret wait in publisher.env.pending until finish; a second
// run while that token still exists makes nothing and prints the same ids. --rotate makes a new one
// even while publisher.env works; the attach run deletes the older ones once the new one is attached.
export async function publisher(cf: Cf, dir: string, p: Payload, log: (l: string) => void, rotate = false): Promise<{ clientId: string; piTokenId: string }> {
  const acct = p.account_id;
  const envFile = join(dir, PUBLISHER_ENV);
  const pendingFile = join(dir, PENDING);
  const tokens = await cf.list<{ id: string; name: string; client_id: string }>(`/accounts/${acct}/access/service_tokens`);
  const named = tokens.filter((t) => t.name === SERVICE_TOKEN || isExporterTokenName(t.name));
  const say = (clientId: string) => {
    log(`the exporter's client id (for the attach run's exporter_client_id): ${clientId}`);
    log(`the Pi's token id (for the attach run's pi_token_id): ${p.token_id}`);
    return { clientId, piTokenId: p.token_id };
  };
  const pending = existsSync(pendingFile) ? readEnv(pendingFile) : null;
  if (pending && pending.SURFACE_PUT_HOST === p.host && named.some((t) => t.client_id === pending.SURFACE_ACCESS_CLIENT_ID)) {
    log("the exporter's service token is made and waiting for the attach run; nothing to make");
    return say(pending.SURFACE_ACCESS_CLIENT_ID);
  }
  const current = existsSync(envFile) ? readEnv(envFile) : null;
  if (!rotate && current && current.SURFACE_PUT_HOST === p.host && named.some((t) => t.client_id === current.SURFACE_ACCESS_CLIENT_ID)) {
    log("the exporter's service token is there and publisher.env names it; nothing to make (pass --rotate for new credentials)");
    return say(current.SURFACE_ACCESS_CLIENT_ID);
  }
  const made = await cf.post<{ id: string; client_id: string; client_secret: string }>(`/accounts/${acct}/access/service_tokens`, {
    // Named for the run whose token made it (fix 5): the attach run checks this name.
    name: exporterNameFor(p.token_name),
    duration: SERVICE_TOKEN_DURATION,
  });
  if (!made?.id || !/^[0-9a-f]{32}\.access$/.test(String(made.client_id)) || !made.client_secret) throw new Error("Cloudflare made no service token");
  writeSecret(pendingFile, pendingText({ SURFACE_PUT_HOST: p.host, SURFACE_ACCESS_CLIENT_ID: made.client_id, SURFACE_ACCESS_CLIENT_SECRET: made.client_secret }));
  log("the exporter's service token: made here (its secret is not shown; it waits in publisher.env.pending, mode 0600)");
  return say(made.client_id);
}
const PENDING_KEYS = ["SURFACE_PUT_HOST", "SURFACE_ACCESS_CLIENT_ID", "SURFACE_ACCESS_CLIENT_SECRET"] as const;
function pendingText(v: Record<(typeof PENDING_KEYS)[number], string>): string {
  for (const k of PENDING_KEYS) if (!v[k] || /[\s'"\\$`]/.test(v[k])) throw new Error(`${k}: empty or not a plain value`);
  return PENDING_KEYS.map((k) => `${k}=${v[k]}`).join("\n") + "\n";
}

// The attach's possession check (review round 1 of pull request 97, item 3; review round 1 of pull request
// 98, item 3), while the attach run waits: POST /snapshot/attach, op "prove", with the pending service
// token. Access lets it through the attach application only with the token's secret, which never leaves
// this Pi, and only while the attach run's own policy names it; the Worker, seeing a fresh verified
// assertion for the attach application naming exactly the candidate, records a single-use receipt, which
// only the attach run's own nonce consumes. Its answer holds no value: nothing is printed for anyone to
// carry back.
export async function prove(fetchFn: Fetch, dir: string, log: (l: string) => void): Promise<void> {
  const pendingFile = join(dir, PENDING);
  if (!existsSync(pendingFile)) throw new Error("no publisher.env.pending: run pi.ts publisher first");
  const p = readEnv(pendingFile);
  if (hostnameProblem(p.SURFACE_PUT_HOST) || !p.SURFACE_ACCESS_CLIENT_ID || !p.SURFACE_ACCESS_CLIENT_SECRET) throw new Error("publisher.env.pending is not whole: run pi.ts publisher again");
  let res: Response;
  try {
    // Review round 2 of pull request 98, item 4: the prover sends no cookies (no CF_Authorization or any
    // other): only the service token's two headers decide what Access lets through.
    res = await fetchFn(`https://${p.SURFACE_PUT_HOST}${ATTACH_PATH}`, {
      method: "POST",
      redirect: "manual",
      credentials: "omit",
      headers: {
        "CF-Access-Client-Id": p.SURFACE_ACCESS_CLIENT_ID,
        "CF-Access-Client-Secret": p.SURFACE_ACCESS_CLIENT_SECRET,
        "content-type": "application/json",
        "user-agent": "surface-prove",
      },
      body: JSON.stringify({ op: "prove" }),
    });
  } catch {
    throw new Error(`no answer from ${p.SURFACE_PUT_HOST}: check the Pi's network, then run prove again`);
  }
  const body = (await res.json().catch(() => null)) as { recorded?: unknown; challenge?: unknown; error?: unknown } | null;
  if (res.status === 200 && body?.recorded === true) {
    // Review round 2 of pull request 97, item 3: the Worker names the challenge the receipt answers; it
    // must be the one the attach run's log shows.
    if (typeof body.challenge !== "string" || !/^[0-9a-f]{32}$/.test(body.challenge)) throw new Error("the Worker recorded a receipt but named no challenge id; compare nothing, and run the attach again");
    log(`the receipt is recorded for challenge ${body.challenge}: check that the attach run's log names the same challenge id; the run completes on its own`);
    return;
  }
  if (res.status === 302 || (res.status === 403 && !body)) throw new Error(`Access refused the service token (${res.status}): is the attach run waiting for this Pi's client id?`);
  if (res.status === 404) throw new Error("no attach is waiting: start the attach run with this Pi's client id first, then prove while it waits");
  throw new Error(`the Worker recorded no receipt (${res.status}${typeof body?.error === "string" ? `: ${body.error}` : ""})`);
}

// The attach run's box: the publisher value for exactly the pending client id and host. publisher.env
// is written whole, the pending file removed, and the box's private key deleted (fix 5): nothing sealed
// to it again opens, and a new publisher step starts with init.
export function finish(dir: string, sealed: string, log: (l: string) => void, now = Date.now()): void {
  const pendingFile = join(dir, PENDING);
  if (!existsSync(pendingFile)) throw new Error("no publisher.env.pending: run pi.ts publisher first");
  const pending = readEnv(pendingFile);
  const p = openJson(dir, sealed);
  if (p.v !== 2 || p.kind !== BOX_KINDS.publisher || typeof p.publisher !== "string" || p.publisher.length < 43) throw new Error("the sealed box holds no publisher value");
  if (p.client_id !== pending.SURFACE_ACCESS_CLIENT_ID || p.host !== pending.SURFACE_PUT_HOST)
    throw new Error("the sealed box is for another service token or host than the one waiting here; run the attach again with this Pi's client id");
  if (!(Date.parse(String(p.expires)) > now)) throw new Error("the sealed publisher box has expired: run the attach again");
  writeSecret(
    join(dir, PUBLISHER_ENV),
    envText({ SURFACE_PUT_HOST: pending.SURFACE_PUT_HOST, SURFACE_ACCESS_CLIENT_ID: pending.SURFACE_ACCESS_CLIENT_ID, SURFACE_ACCESS_CLIENT_SECRET: pending.SURFACE_ACCESS_CLIENT_SECRET, SURFACE_PUBLISHER_TOKEN: p.publisher }),
  );
  rmSync(pendingFile, { force: true });
  log("publisher.env: written (mode 0600)");
  rmSync(join(dir, BOX_KEY), { force: true });
  log("the box's private key: deleted (run pi.ts new-box for a new one before the next publisher step)");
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
  if (cmd === "new-box") return (newBox(dir, log), 0);
  if (cmd === "publisher") {
    const p = openPayload(dir, await stdin());
    await publisher(cloudflare(p.token), dir, p, log, args.includes("--rotate"));
    return 0;
  }
  if (cmd === "prove") return (await prove((u, i) => fetch(u, i), dir, log), 0);
  if (cmd === "finish") return (finish(dir, await stdin(), log), 0);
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
  console.error("usage: pi.ts init | new-box | publisher [--rotate] < sealed box | prove | finish < sealed box | synthetic | smoke [--empty-ok]   [--dir <folder>]");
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
