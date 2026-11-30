// The uploads, straight through Cloudflare's API (round 2, fix 1): no wrangler, no npm code, in the
// trusted deploy job only (surface/README.md, Deploy). Pages by Direct Upload (an upload token, the
// missing assets, the deployment with its manifest and _headers), the Worker's script with its bindings,
// compatibility date and Durable Object migration, its workers.dev and preview URLs switched off and
// read back, and its one route. Also: the build's two artifacts and their sha256 digests (the build job
// prints them, the trusted job checks them), and the non-sensitive canary deployed and probed before
// anything real (fix 3).
import { createHash, randomBytes } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { blake3Hex } from "./blake3";
import { cloudflare, type Cf, type Fetch } from "./cloudflare";

// --- the build's artifacts and their digests --------------------------------------------------------

// Every file under dir, by its path relative to dir with "/" between parts, sorted. A symbolic link,
// or anything but a file or a folder, is refused: the artifact is plain files only.
export function readTree(dir: string): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  const walk = (at: string, rel: string) => {
    for (const name of readdirSync(at).sort()) {
      const full = join(at, name);
      const r = rel ? `${rel}/${name}` : name;
      const st = lstatSync(full);
      if (st.isSymbolicLink()) throw new Error(`the build holds a symbolic link (${r}); it must be plain files`);
      if (st.isDirectory()) walk(full, r);
      else if (st.isFile()) out.set(r, new Uint8Array(readFileSync(full)));
      else throw new Error(`the build holds something that is not a file (${r})`);
    }
  };
  if (!existsSync(dir)) throw new Error(`the build's folder ${dir} is missing`);
  walk(dir, "");
  return new Map([...out.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

export const sha256Hex = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");

// A folder's digest: the sha256 of its listing, one line a file, "<sha256 of the file>  <path>\n",
// sorted by path (the shape sha256sum prints). Any file added, removed, renamed or changed moves it.
export function treeDigest(files: Map<string, Uint8Array>): string {
  return sha256Hex([...files.entries()].map(([p, b]) => `${sha256Hex(b)}  ${p}\n`).join(""));
}

// The trusted job's first step: both artifacts, read from disk and checked against the digests the
// build job put in its outputs. Nothing is sent anywhere until both match.
export function checkedArtifacts(o: { distDir: string; bundleFile: string; distSha256: string; workerSha256: string }): { dist: Map<string, Uint8Array>; bundle: string } {
  for (const [name, v] of [["the web build's digest", o.distSha256], ["the Worker bundle's digest", o.workerSha256]] as const)
    if (!/^[0-9a-f]{64}$/.test(v)) throw new Error(`${name} from the build job is not a sha256`);
  const dist = readTree(o.distDir);
  const got = treeDigest(dist);
  if (got !== o.distSha256) throw new Error(`the web build's digest is ${got}, not the build job's ${o.distSha256}: nothing uploaded`);
  if (!existsSync(o.bundleFile)) throw new Error("the Worker bundle is missing");
  const bundle = new Uint8Array(readFileSync(o.bundleFile));
  const w = sha256Hex(bundle);
  if (w !== o.workerSha256) throw new Error(`the Worker bundle's digest is ${w}, not the build job's ${o.workerSha256}: nothing uploaded`);
  return { dist, bundle: new TextDecoder("utf-8", { fatal: true }).decode(bundle) };
}

// --- Pages, by Direct Upload --------------------------------------------------------------------

// Files Pages takes as settings, not assets; the first is sent as a form part of its own. The rest
// would run code or change routing (Pages Functions, a _worker.js, redirects): the app is static, so a
// build holding one is refused.
export const PAGES_SETTINGS = ["_headers"] as const;
export const PAGES_REFUSED = ["_worker.js", "_redirects", "_routes.json"] as const;
const PAGES_MAX_FILE = 25 * 1024 * 1024;

// The asset's name in Pages' store: BLAKE3 over the file's base64 and its extension, its first 32 hex
// digits (wrangler's own naming, so a file it uploaded before is found as there).
export function pagesHash(path: string, bytes: Uint8Array): string {
  return blake3Hex(Buffer.from(bytes).toString("base64") + extname(path).slice(1)).slice(0, 32);
}

const TYPES: Record<string, string> = {
  html: "text/html",
  js: "application/javascript",
  mjs: "application/javascript",
  css: "text/css",
  json: "application/json",
  map: "application/json",
  txt: "text/plain",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  ico: "image/vnd.microsoft.icon",
  ttf: "font/ttf",
  otf: "font/otf",
  woff: "font/woff",
  woff2: "font/woff2",
  webmanifest: "application/manifest+json",
  xml: "application/xml",
  wasm: "application/wasm",
};
export const contentType = (path: string) => TYPES[extname(path).slice(1).toLowerCase()] ?? "application/octet-stream";

export interface PagesDeployment {
  id: string;
  url: string;
  aliases: string[];
  environment: string;
}

// One Direct Upload deployment of files to a branch (the production branch, main, or a preview one).
// The narrow token reads the project's upload token; the assets go with that token, only the missing
// ones, base64 in buckets; then the deployment, with the manifest of path to hash and _headers.
export async function pagesDeploy(
  cf: Cf,
  acct: string,
  project: string,
  files: Map<string, Uint8Array>,
  o: { branch: string; commit: string; message: string },
  fetchFn: Fetch,
): Promise<PagesDeployment> {
  const manifest: Record<string, string> = {};
  const assets = new Map<string, { path: string; bytes: Uint8Array }>();
  let headers: Uint8Array | null = null;
  for (const [path, bytes] of files) {
    const top = path.split("/")[0];
    if ((PAGES_REFUSED as readonly string[]).includes(path) || top === "functions") throw new Error(`the build holds ${path}, which would run code or change routing on Pages; the app is static only`);
    if (path === "_headers") {
      headers = bytes;
      continue;
    }
    if (top === "node_modules" || top === ".git" || path.split("/").includes(".DS_Store")) throw new Error(`the build holds ${path}; it must be the web export only`);
    if (bytes.byteLength > PAGES_MAX_FILE) throw new Error(`${path} is larger than Pages takes (25 MiB)`);
    const hash = pagesHash(path, bytes);
    manifest[`/${path}`] = hash;
    assets.set(hash, { path, bytes });
  }
  if (!Object.keys(manifest).length) throw new Error("the build has no files to deploy");
  const { jwt } = await cf.get<{ jwt: string }>(`/accounts/${acct}/pages/projects/${project}/upload-token`);
  if (typeof jwt !== "string" || !jwt) throw new Error("Pages gave no upload token");
  const store = cloudflare(jwt, fetchFn);
  const hashes = [...assets.keys()];
  const missing = await store.post<string[]>("/pages/assets/check-missing", { hashes });
  if (!Array.isArray(missing) || !missing.every((h) => assets.has(h))) throw new Error("Pages' check of the missing assets gave an answer this can't read");
  // Buckets of at most 50 files and 40 MiB of base64 each.
  let bucket: { key: string; value: string; metadata: { contentType: string }; base64: true }[] = [];
  let size = 0;
  const flush = async () => {
    if (bucket.length) await store.post("/pages/assets/upload", bucket);
    bucket = [];
    size = 0;
  };
  for (const h of missing) {
    const a = assets.get(h)!;
    const value = Buffer.from(a.bytes).toString("base64");
    if (bucket.length >= 50 || size + value.length > 40 * 1024 * 1024) await flush();
    bucket.push({ key: h, value, metadata: { contentType: contentType(a.path) }, base64: true });
    size += value.length;
  }
  await flush();
  await store.post("/pages/assets/upsert-hashes", { hashes });
  const form = new FormData();
  form.append("manifest", JSON.stringify(manifest));
  form.append("branch", o.branch);
  form.append("commit_hash", o.commit);
  form.append("commit_message", o.message);
  form.append("commit_dirty", "false");
  if (headers) form.append("_headers", new File([headers], "_headers"));
  const d = await cf.form<{ id?: string; url?: string; aliases?: string[] | null; environment?: string }>("POST", `/accounts/${acct}/pages/projects/${project}/deployments`, form);
  if (!d?.id || !/^[0-9a-f-]{8,64}$/.test(d.id) || typeof d.url !== "string") throw new Error("Pages made no deployment");
  return { id: d.id, url: d.url, aliases: Array.isArray(d.aliases) ? d.aliases.filter((a) => typeof a === "string") : [], environment: String(d.environment ?? "") };
}

// --- the Worker ---------------------------------------------------------------------------------

export interface WorkerConfig {
  compatibilityDate: string;
  // The migrations, in order (wrangler.toml's [[migrations]]): each its tag and the classes it makes.
  migrations: { tag: string; new_sqlite_classes: string[] }[];
  // The Durable Object bindings (wrangler.toml's [[durable_objects.bindings]]).
  durableObjects: { name: string; class_name: string }[];
  // wrangler.toml's [vars].
  vars: Record<string, string>;
}

// The Worker's settings from wrangler.toml, the one file local development reads too. Anything this
// can't take as it is (another migration kind, a non-text variable) is refused, not dropped.
export function workerConfig(toml: string): WorkerConfig {
  const c = Bun.TOML.parse(toml) as Record<string, unknown>;
  const date = c.compatibility_date;
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("wrangler.toml has no compatibility_date");
  if (c.main !== "src/index.ts") throw new Error("wrangler.toml's main is not src/index.ts, the module the build bundles");
  const migrations = ((c.migrations ?? []) as Record<string, unknown>[]).map((m) => {
    const keys = Object.keys(m).filter((k) => k !== "tag" && k !== "new_sqlite_classes");
    if (typeof m.tag !== "string" || !Array.isArray(m.new_sqlite_classes) || keys.length) throw new Error("wrangler.toml has a migration this deploy can't send (only tag and new_sqlite_classes)");
    return { tag: m.tag, new_sqlite_classes: (m.new_sqlite_classes as unknown[]).map(String) };
  });
  const durableObjects = (((c.durable_objects as { bindings?: unknown } | undefined)?.bindings ?? []) as Record<string, unknown>[]).map((b) => {
    if (typeof b.name !== "string" || typeof b.class_name !== "string" || Object.keys(b).length !== 2) throw new Error("wrangler.toml has a Durable Object binding this deploy can't send");
    return { name: b.name, class_name: b.class_name };
  });
  const vars: Record<string, string> = {};
  for (const [k, v] of Object.entries((c.vars ?? {}) as Record<string, unknown>)) {
    if (typeof v !== "string") throw new Error(`wrangler.toml's variable ${k} is not text`);
    vars[k] = v;
  }
  return { compatibilityDate: date, migrations, durableObjects, vars };
}

// The migrations still to apply after the script's own tag: all of them for a new script, none when it
// is at the last one. A tag this file doesn't know is refused (someone else changed the script).
export function migrationsAfter(all: WorkerConfig["migrations"], current: string | null): { old_tag?: string; new_tag: string; steps: { new_sqlite_classes: string[] }[] } | null {
  if (!all.length) return null;
  const at = current ? all.findIndex((m) => m.tag === current) : -1;
  if (current && at < 0) throw new Error(`the Worker's migration tag ${current} is not one in wrangler.toml; refusing to upload over it`);
  const todo = all.slice(at + 1);
  if (!todo.length) return null;
  return { ...(current ? { old_tag: current } : {}), new_tag: todo[todo.length - 1].tag, steps: todo.map((m) => ({ new_sqlite_classes: m.new_sqlite_classes })) };
}

type Binding = { type: "plain_text"; name: string; text: string } | { type: "durable_object_namespace"; name: string; class_name: string };

// The upload's metadata: the module, the compatibility date, every binding (the store, wrangler.toml's
// variables, and the deploy's own), the migrations still due, and the secrets kept as they are (they
// are set through the secrets API only).
export function workerMetadata(cfg: WorkerConfig, plain: Record<string, string>, current: string | null) {
  const bindings: Binding[] = [
    ...cfg.durableObjects.map((d) => ({ type: "durable_object_namespace" as const, name: d.name, class_name: d.class_name })),
    ...Object.entries({ ...cfg.vars, ...plain }).map(([name, text]) => ({ type: "plain_text" as const, name, text })),
  ];
  const m = migrationsAfter(cfg.migrations, current);
  return {
    main_module: "index.js",
    compatibility_date: cfg.compatibilityDate,
    bindings,
    keep_bindings: ["secret_text"],
    ...(m ? { migrations: m } : {}),
  };
}

type ScriptRow = { id: string; migration_tag?: string };

// The Worker: its script (one ES module), then workers.dev and previews off and read back. A read back
// that isn't a plain off fails.
export async function workerDeploy(cf: Cf, acct: string, name: string, bundle: string, cfg: WorkerConfig, plain: Record<string, string>): Promise<void> {
  const scripts = await cf.rows<ScriptRow>(`/accounts/${acct}/workers/scripts`);
  const current = scripts.find((s) => s.id === name)?.migration_tag || null;
  const form = new FormData();
  form.append("metadata", JSON.stringify(workerMetadata(cfg, plain, current)));
  form.append("index.js", new File([bundle], "index.js", { type: "application/javascript+module" }));
  await cf.form("PUT", `/accounts/${acct}/workers/scripts/${name}`, form);
  await workersDevOff(cf, acct, name);
}

export async function workersDevOff(cf: Cf, acct: string, name: string): Promise<void> {
  await cf.post(`/accounts/${acct}/workers/scripts/${name}/subdomain`, { enabled: false, previews_enabled: false });
  const sub = await cf.get<{ enabled?: unknown; previews_enabled?: unknown }>(`/accounts/${acct}/workers/scripts/${name}/subdomain`);
  if (sub?.enabled !== false || sub?.previews_enabled !== false) throw new Error(`the Worker ${name}'s workers.dev or preview URLs did not read back off`);
}

// The Worker's one route on the zone: made, or there already for this script; the same pattern on
// another script is refused. Read back after.
export async function ensureRoute(cf: Cf, zone: string, pattern: string, script: string): Promise<void> {
  const routes = await cf.list<{ id: string; pattern: string; script?: string }>(`/zones/${zone}/workers/routes`);
  const same = routes.filter((r) => r.pattern === pattern);
  if (same.length > 1 || (same[0] && same[0].script !== script)) throw new Error(`the route ${pattern} is held by another Worker (${same.map((r) => r.script ?? "none").join(", ")}); remove it by hand`);
  if (!same.length) await cf.post(`/zones/${zone}/workers/routes`, { pattern, script });
  const back = (await cf.list<{ pattern: string; script?: string }>(`/zones/${zone}/workers/routes`)).filter((r) => r.pattern === pattern);
  if (back.length !== 1 || back[0].script !== script) throw new Error(`the route ${pattern} did not read back as ${script}`);
}

// --- the canary (fix 3) -------------------------------------------------------------------------

// What the canary serves: one page, and a Worker answering every request with the same line. Its
// marker is random per run, so a probe seeing it knows the canary itself answered without Access. It
// holds nothing of the app or any record. The Worker's class keeps the store's name (the Durable
// Object's storage stays as it is; the class only answers 503 while the canary is up).
export function canary(marker = randomBytes(12).toString("hex")) {
  const line = `surface canary ${marker}`;
  const page = new TextEncoder().encode(`<!doctype html>\n<meta charset="utf-8">\n<title>surface canary</title>\n<p>${line}</p>\n`);
  const worker = [
    "// The surface's canary (surface/deploy/upload.ts): nothing of the app or any record.",
    "export class SnapshotStore {",
    "  async fetch() {",
    '    return new Response(null, { status: 503 });',
    "  }",
    "}",
    "export default {",
    "  async fetch() {",
    `    return new Response(${JSON.stringify(line)}, { status: 200, headers: { "content-type": "text/plain", "cache-control": "no-store" } });`,
    "  },",
    "};",
    "",
  ].join("\n");
  return { marker, line, files: new Map([["index.html", page]]), worker };
}
