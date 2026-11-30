// The uploads, straight through Cloudflare's API (round 2, fix 1): no wrangler, no npm code, in the
// trusted deploy job only (surface/README.md, Deploy). Pages by Direct Upload (an upload token, the
// missing assets, the deployment with its manifest and _headers), the Worker's script with its bindings,
// compatibility date and Durable Object migration, its workers.dev and preview URLs switched off and
// read back, and its one route. Also: the web export checked against two clean builds' digests and the
// committed content rules (held round 3, item 2; the Worker is bundled in the trusted job itself, item
// 1), and the non-sensitive canary, a Pages preview and a Worker of its own, never the live script
// (item 3).
import { createHash, randomBytes } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { blake3Hex } from "./blake3";
import { HEADERS_FILE, treeDigest } from "./build";
import { cloudflare, CfError, type Cf, type Fetch } from "./cloudflare";
// The export checks the build job runs, run again here on the bytes the trusted job holds.
import { cspProblems, inlineScripts } from "../app/scripts/check-dist.mjs";

// --- the web app's files, and their rules ------------------------------------------------------------

// Every file under dir, by its path relative to dir with "/" between parts, sorted. A symbolic link
// (a dangling one too: it is read with lstat, never followed), or anything but a file or a folder, is
// refused: a build is plain files only.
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
export { treeDigest, HEADERS_FILE };

// Pages' control files (review round 1 of pull request 97, item 4): each would run code or change
// routing on Pages (Pages Functions, an advanced-mode Worker, its bundle, routes, redirects), so a build
// holding one anywhere, as a file or a folder, is refused. The app is static files only.
export const PAGES_REFUSED = ["_worker.js", "_worker.bundle", "_routes.json", "_redirects", "functions"] as const;
// The only file types a build may hold (by extension), beside the committed _headers at its top.
export const WEB_EXTENSIONS = ["html", "js", "css", "png", "ico", "svg", "json", "txt", "woff2"] as const;

// What is wrong with a build's list of files: a control file, a file of another type, a hidden or
// odd path. Empty when it is plain static files.
export function webFileProblems(paths: Iterable<string>): string[] {
  const problems: string[] = [];
  for (const p of paths) {
    const parts = p.split("/");
    if (parts.some((x) => (PAGES_REFUSED as readonly string[]).includes(x))) {
      problems.push(`${p} is a Pages control file (${parts.find((x) => (PAGES_REFUSED as readonly string[]).includes(x))}): it would run code or change routing; the app is static only`);
      continue;
    }
    if (p === "_headers") continue;
    if (parts.some((x) => !x || x.startsWith(".") || x === "node_modules" || !/^[A-Za-z0-9._-]+$/.test(x))) {
      problems.push(`${p} is not a plain path of the web build`);
      continue;
    }
    const ext = extname(p).slice(1).toLowerCase();
    if (!(WEB_EXTENSIONS as readonly string[]).includes(ext)) problems.push(`${p} is not a file type the web build may hold (${WEB_EXTENSIONS.join(", ")})`);
  }
  return problems;
}

// What the trusted job checks in the web build before anything leaves it: its files plain static files
// of the allowed types (item 4), its _headers byte for byte the committed one, the committed one's
// content policy strict (script-src 'self' alone, connect-src 'self', frame-ancestors, form-action,
// base-uri and object-src 'none', no unsafe-inline or unsafe-eval for scripts), no inline script in any
// page, no snapshot in it. The problems, empty when it passes.
export function distProblems(files: Map<string, Uint8Array>, committedHeaders: string): string[] {
  const problems: string[] = webFileProblems(files.keys());
  const built = files.get("_headers");
  if (!built) problems.push("the web build has no _headers");
  else if (new TextDecoder().decode(built) !== committedHeaders) problems.push("the web build's _headers is not byte for byte surface/app/public/_headers");
  problems.push(...cspProblems(committedHeaders).map((p: string) => `surface/app/public/_headers: ${p}`));
  for (const [path, bytes] of files) {
    const text = new TextDecoder().decode(bytes);
    if (/\.html?$/i.test(path)) for (const tag of inlineScripts(text)) problems.push(`${path} has an inline script: ${tag}`);
    if (/(^|\/)snapshot\.json$/i.test(path) || text.includes('"purpose":"in-motion-snapshot"')) problems.push(`${path} holds a snapshot; the web build is code and public settings only`);
  }
  if (![...files.keys()].some((p) => /\.html?$/i.test(p))) problems.push("the web build has no page");
  return problems;
}

// The trusted job's web build, checked (review round 1 of pull request 97, items 5 and 9): built here
// from source and the vendored packages (build.ts buildWeb), its digest equal to the digest each of the
// two build runners reported for the same commit (so three machines that share nothing made the same
// bytes), and its rules above. Nothing is sent anywhere until all of it holds.
//
// Review round 2 of pull request 97, item 7: and equal to the reviewed digest committed in
// surface/app/web.pin.json, so the bytes the browser runs are exactly the ones the owner's Ship tap
// approved (check_pr.py requires "Browser code changed" in the description of a pull request that moves
// the pin, the vendored folder or its manifest).
export function checkedWeb(files: Map<string, Uint8Array>, o: { runnerDigests: string[]; headersText: string; pinned: string }): Map<string, Uint8Array> {
  if (o.runnerDigests.length < 2) throw new Error("the web build needs the digests of the two build runners");
  for (const v of o.runnerDigests) if (!/^[0-9a-f]{64}$/.test(v)) throw new Error("a build runner's web digest is not a sha256");
  if (!/^[0-9a-f]{64}$/.test(o.pinned)) throw new Error("the reviewed web digest (surface/app/web.pin.json) is not a sha256");
  const got = treeDigest(files);
  if (got !== o.pinned)
    throw new Error(`the web build here (${got}) is not the reviewed one pinned in surface/app/web.pin.json (${o.pinned}); nothing uploaded`);
  const differ = o.runnerDigests.filter((d) => d !== got);
  if (differ.length) throw new Error(`the web build here (${got}) differs from a build runner's (${differ.join(", ")}): the bundle is not what this commit and the vendored packages make on every machine; nothing uploaded`);
  const problems = distProblems(files, o.headersText);
  if (problems.length) throw new Error(`the web build fails its checks: ${problems.join("; ")}; nothing uploaded`);
  return files;
}

// --- Pages, by Direct Upload --------------------------------------------------------------------

// The one file Pages takes as settings, not an asset: sent as a form part of its own.
export const PAGES_SETTINGS = ["_headers"] as const;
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
  const bad = webFileProblems(files.keys());
  if (bad.length) throw new Error(`the build is refused: ${bad.join("; ")}`);
  for (const [path, bytes] of files) {
    if (path === "_headers") {
      headers = bytes;
      continue;
    }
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
  // Review round 2 of pull request 98, item 2: wrangler.toml keeps workers.dev and preview URLs off; the
  // deploy reads it and refuses anything else (the API settings are set off and read back before any
  // upload, and the upload's metadata carries nothing that could turn them on).
  if (c.workers_dev !== false || c.preview_urls !== false) throw new Error("wrangler.toml must say workers_dev = false and preview_urls = false");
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

// The Durable Object migrations (review round 2 of pull request 97, item 1): no ordinary deploy changes
// them, so the owner's one-tap rollback to the kept version in the dashboard always works (Cloudflare refuses a Worker rollback across a
// migration). wrangler.toml holds exactly one migration, the store's initial one. The first deploy on an
// account (no script yet, so no data yet) sends it; every later deploy sends no migrations at all, which
// leaves the live script's tag as it is, and the live tag must be that initial tag. Anything else is
// refused before the upload: changing migrations is out of this pipeline entirely (a later, separate
// owner-approved change).
export function initialMigration(cfg: WorkerConfig): { tag: string; new_sqlite_classes: string[] } {
  if (cfg.migrations.length !== 1)
    throw new Error(
      `wrangler.toml holds ${cfg.migrations.length} migrations (${cfg.migrations.map((m) => m.tag).join(", ") || "none"}); the deploy takes exactly the store's initial one. Changing migrations is a separate owner-approved change, not this pipeline`,
    );
  return cfg.migrations[0];
}

type Binding =
  | { type: "plain_text"; name: string; text: string }
  | { type: "durable_object_namespace"; name: string; class_name: string }
  | { type: "secret_text"; name: string; text: string };
export const METADATA_KEYS = ["main_module", "compatibility_date", "bindings", "keep_bindings", "migrations"] as const;
// The one secret a version upload carries itself (review round 2 of pull request 98, item 1): the owner's
// email, so no secret write after the upload makes and deploys a version nothing checked. The publisher
// secrets are kept as they are (keep_bindings).
export const UPLOAD_SECRETS = ["OWNER_EMAIL"] as const;

// The upload's metadata: the module, the compatibility date, every binding (the store, wrangler.toml's
// variables, the deploy's own, and the owner's email as a secret), the other secrets kept as they are,
// and the initial migration on a first upload only.
export function workerMetadata(cfg: WorkerConfig, plain: Record<string, string>, live: Pick<LiveWorker, "exists" | "tag">, secrets: Record<string, string> = {}) {
  const init = initialMigration(cfg);
  const bindings: Binding[] = [
    ...cfg.durableObjects.map((d) => ({ type: "durable_object_namespace" as const, name: d.name, class_name: d.class_name })),
    ...Object.entries({ ...cfg.vars, ...plain }).map(([name, text]) => ({ type: "plain_text" as const, name, text })),
    ...Object.entries(secrets).map(([name, text]) => ({ type: "secret_text" as const, name, text })),
  ];
  return {
    main_module: "index.js",
    compatibility_date: cfg.compatibilityDate,
    bindings,
    keep_bindings: ["secret_text"],
    ...(live.exists ? {} : { migrations: { new_tag: init.tag, steps: [{ new_sqlite_classes: init.new_sqlite_classes }] } }),
  };
}

// The exact upload metadata, checked before it is sent (item 1): only the known keys; the store's
// bindings exactly wrangler.toml's; no binding of another kind; no class deleted, renamed or transferred;
// a first deploy's migrations exactly the initial one; a later deploy's none at all, with the live tag
// the initial one. The problems, empty when it may go.
export function metadataProblems(meta: Record<string, unknown>, cfg: WorkerConfig, live: Pick<LiveWorker, "exists" | "tag">): string[] {
  const out: string[] = [];
  let init: { tag: string; new_sqlite_classes: string[] };
  try {
    init = initialMigration(cfg);
  } catch (e) {
    return [e instanceof Error ? e.message : String(e)];
  }
  for (const k of Object.keys(meta)) if (!(METADATA_KEYS as readonly string[]).includes(k)) out.push(`the upload's metadata has ${k}, which this deploy never sends`);
  const text = JSON.stringify(meta);
  if (/deleted_classes|renamed_classes|transferred_classes|deleted_sqlite_classes/.test(text)) out.push("the upload's metadata deletes, renames or transfers a Durable Object class");
  const bindings = Array.isArray(meta.bindings) ? (meta.bindings as Record<string, unknown>[]) : null;
  if (!bindings) out.push("the upload's metadata has no bindings list");
  else {
    if (bindings.some((b) => b.type !== "plain_text" && b.type !== "durable_object_namespace" && b.type !== "secret_text")) out.push("the upload's metadata has a binding of a kind this deploy never sends");
    if (bindings.some((b) => b.type === "secret_text" && !(UPLOAD_SECRETS as readonly string[]).includes(String(b.name)))) out.push(`the upload's metadata carries a secret other than ${UPLOAD_SECRETS.join(", ")}`);
    if (/workers_dev|preview_urls|previews_enabled|subdomain/.test(JSON.stringify(Object.keys(meta)))) out.push("the upload's metadata carries a workers.dev or preview setting");
    const dos = bindings.filter((b) => b.type === "durable_object_namespace").map((b) => ({ name: b.name, class_name: b.class_name }));
    if (JSON.stringify(dos) !== JSON.stringify(cfg.durableObjects)) out.push("the upload's Durable Object bindings are not exactly wrangler.toml's");
    if (bindings.some((b) => b.type === "durable_object_namespace" && Object.keys(b).sort().join(",") !== "class_name,name,type")) out.push("a Durable Object binding names a script or namespace of its own");
  }
  if (live.exists) {
    if ("migrations" in meta) out.push(`the live Worker exists (migration tag ${live.tag ?? "none"}), so the upload sends no migrations; this one does`);
    if (live.tag !== init.tag) out.push(`the live Worker's migration tag is ${live.tag ?? "none"}, not the store's initial ${init.tag}; refusing to upload over it (changing migrations is a separate owner-approved change)`);
  } else {
    const want = { new_tag: init.tag, steps: [{ new_sqlite_classes: init.new_sqlite_classes }] };
    if (JSON.stringify(meta.migrations) !== JSON.stringify(want)) out.push(`a first upload sends exactly the store's initial migration (${JSON.stringify(want)}), not ${JSON.stringify(meta.migrations ?? null)}`);
  }
  return out;
}

type ScriptRow = { id: string; migration_tag?: string };

// The classes an ES module exports, by name: "export class X" and the names an "export { ... }" list
// gives (a "y as X" gives X). Bun's bundle exports the Durable Object class one of the two ways.
export function exportedClasses(module: string): string[] {
  const out = new Set<string>();
  for (const m of module.matchAll(/\bexport\s+class\s+([A-Za-z_$][\w$]*)/g)) out.add(m[1]);
  for (const m of module.matchAll(/\bexport\s*\{([^}]*)\}/g))
    for (const part of m[1].split(",")) {
      const name = part.trim().split(/\s+as\s+/).pop()?.trim();
      if (name && name !== "default") out.add(name);
    }
  return [...out].sort();
}

// The Durable Object rule (held round 3, item 3): once the store's class exists, Cloudflare refuses a
// new version of the script that doesn't export it (10064), and the only way past that, a migration
// deleting or renaming the class, destroys the owner's stored data. So no upload here ever sends a
// deleted_classes or renamed_classes migration (workerMetadata can't make one), and a module that
// doesn't export every class its bindings name is refused before it is sent.
export function classProblems(module: string, cfg: WorkerConfig): string[] {
  const have = exportedClasses(module);
  return cfg.durableObjects.filter((d) => !have.includes(d.class_name)).map((d) => `the Worker bundle doesn't export ${d.class_name}, the class its ${d.name} binding names (Cloudflare refuses it, 10064)`);
}

// --- what is live, kept before the real upload (review round 1 of pull request 97, items 1c and 7) ---

export interface LiveWorker {
  // Whether the script is there at all.
  exists: boolean;
  // Its migration tag as the API lists it (null: none).
  tag: string | null;
  // The version taking all its traffic (null: no script, or no deployment).
  version: string | null;
  // Each Durable Object binding's namespace id, by binding name.
  namespaces: Record<string, string>;
}

export async function liveWorker(cf: Cf, acct: string, name: string): Promise<LiveWorker> {
  const row = (await cf.rows<ScriptRow>(`/accounts/${acct}/workers/scripts`)).find((s) => s.id === name);
  if (!row) return { exists: false, tag: null, version: null, namespaces: {} };
  const deps = await cf.get<{ deployments?: { versions?: { version_id?: string; percentage?: number }[] }[] }>(`/accounts/${acct}/workers/scripts/${name}/deployments`);
  const latest = deps?.deployments?.[0]?.versions ?? [];
  if (latest.length !== 1 || latest[0].percentage !== 100 || typeof latest[0].version_id !== "string") throw new Error(`the Worker ${name}'s live deployment is not one version at 100%; refusing to upload over it`);
  const settings = await cf.get<{ bindings?: { type?: string; name?: string; namespace_id?: string }[] }>(`/accounts/${acct}/workers/scripts/${name}/settings`);
  const namespaces: Record<string, string> = {};
  for (const b of settings?.bindings ?? []) if (b.type === "durable_object_namespace" && b.name && b.namespace_id) namespaces[b.name] = b.namespace_id;
  return { exists: true, tag: row.migration_tag || null, version: latest[0].version_id, namespaces };
}

// The migrations an upload may send (item 7; review round 2 of pull request 97, item 1): a live script
// must carry exactly the store's initial tag (a missing or other tag means someone else changed it, or a
// migration this deploy never sends); and wrangler.toml must hold exactly that one migration.
export function migrationProblem(cfg: WorkerConfig, live: LiveWorker): string | null {
  let init: { tag: string };
  try {
    init = initialMigration(cfg);
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
  if (!live.exists) return null;
  if (!live.tag) return `the live Worker has no migration tag, but the store's initial migration is ${init.tag}; refusing to upload over it`;
  if (live.tag !== init.tag) return `the live Worker's migration tag ${live.tag} is not the store's initial ${init.tag} (wrangler.toml's one migration); refusing to upload over it`;
  return null;
}

// After the upload (item 7): the tag is the sequence's last, and each Durable Object binding's namespace
// is the one it was (a new one would be an empty store, the owner's data left behind).
export function afterUploadProblems(cfg: WorkerConfig, before: LiveWorker, after: LiveWorker): string[] {
  const out: string[] = [];
  const last = cfg.migrations[0]?.tag ?? null;
  if (after.tag !== last) out.push(`the Worker's migration tag reads ${after.tag ?? "none"} after the upload, not ${last ?? "none"}`);
  if (before.exists && before.tag !== after.tag) out.push(`the Worker's migration tag moved in the upload (${before.tag ?? "none"} to ${after.tag ?? "none"})`);
  for (const d of cfg.durableObjects) {
    const now = after.namespaces[d.name];
    if (!now) out.push(`the Worker's ${d.name} binding has no Durable Object namespace after the upload`);
    else if (before.exists && before.namespaces[d.name] && before.namespaces[d.name] !== now) out.push(`the Worker's ${d.name} binding moved to another Durable Object namespace (${before.namespaces[d.name]} to ${now}): the store's data is in the old one`);
  }
  return out;
}

// --- the Worker by versions (review round 2 of pull request 98, items 1, 2 and 5) --------------------

// A first deploy's placeholder: the script made with the store's class and its initial migration (a
// migration goes only with a script upload, never with a version), answering 503 to every request and
// touching no data. It exists so workers.dev and previews can be set off and read back, and the route
// made, before any version of the app is uploaded; the app's first version is then checked at 0% like
// any other. It is committed code, the same bytes every time.
export const PLACEHOLDER = [
  "// The surface placeholder (surface/deploy/upload.ts): a first deploy's inert script. No data, no secrets.",
  "export class SnapshotStore {",
  "  async fetch() {",
  '    return new Response(JSON.stringify({ error: "the surface placeholder: nothing is served yet" }), { status: 503, headers: { "content-type": "application/json", "cache-control": "no-store" } });',
  "  }",
  "}",
  "export default {",
  "  async fetch() {",
  '    return new Response(JSON.stringify({ error: "the surface placeholder: nothing is served yet" }), { status: 503, headers: { "content-type": "application/json", "cache-control": "no-store" } });',
  "  },",
  "};",
  "",
].join("\n");
// The placeholder's upload must answer with the script's own name.
export async function placeholderDeploy(cf: Cf, acct: string, name: string, cfg: WorkerConfig): Promise<void> {
  const missing = classProblems(PLACEHOLDER, cfg);
  if (missing.length) throw new Error(missing.join("; "));
  if ((await cf.rows<ScriptRow>(`/accounts/${acct}/workers/scripts`)).some((r) => r.id === name)) throw new Error(`the Worker ${name} is there already; a placeholder goes only on a first deploy`);
  const meta = workerMetadata(cfg, {}, { exists: false, tag: null });
  const problems = metadataProblems(meta, cfg, { exists: false, tag: null });
  if (problems.length) throw new Error(`the placeholder's upload is refused before it is sent: ${problems.join("; ")}`);
  const form = new FormData();
  form.append("metadata", JSON.stringify(meta));
  form.append("index.js", new File([PLACEHOLDER], "index.js", { type: "application/javascript+module" }));
  const answer = await cf.form<{ id?: unknown }>("PUT", `/accounts/${acct}/workers/scripts/${name}`, form);
  if (answer?.id !== name) throw new Error(`the placeholder's upload answered the name ${JSON.stringify(answer?.id ?? null)}, not ${name}`);
  await workersDevOff(cf, acct, name);
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// Item 5: the exact module bytes the uploader sends, their sha256 compared with the build job's digest
// for the same bundle first; a mismatch refuses, nothing sent. The same buffer goes in the form.
export function moduleBytes(bundle: string, expected: string): Uint8Array {
  if (!/^[0-9a-f]{64}$/.test(expected)) throw new Error("the build job's Worker digest is not a sha256; nothing uploaded");
  const bytes = new TextEncoder().encode(bundle);
  const got = sha256Hex(bytes);
  if (got !== expected) throw new Error(`the Worker module about to be sent (sha256 ${got}) is not the one the build jobs bundled (${expected}); nothing uploaded`);
  return bytes;
}

// Item 1: the new Worker uploaded as a version, not deployed: its bytes checked against the build's
// digest, its metadata checked (no migrations: the live tag must already be the store's initial one),
// and the version id read from the answer. Nothing takes traffic.
export async function uploadVersion(
  cf: Cf,
  acct: string,
  name: string,
  bytes: Uint8Array,
  expected: string,
  cfg: WorkerConfig,
  plain: Record<string, string>,
  secrets: Record<string, string>,
  live: LiveWorker,
): Promise<string> {
  if (sha256Hex(bytes) !== expected) throw new Error(`the Worker module about to be sent is not the one the build jobs bundled (${expected}); nothing uploaded`);
  const missing = classProblems(new TextDecoder().decode(bytes), cfg);
  if (missing.length) throw new Error(missing.join("; "));
  if (!live.exists) throw new Error(`the Worker ${name} is not there; a version goes only onto a script that exists`);
  const bad = migrationProblem(cfg, live);
  if (bad) throw new Error(bad);
  const meta = workerMetadata(cfg, plain, live, secrets);
  const problems = metadataProblems(meta, cfg, live);
  if (problems.length) throw new Error(`the Worker's upload is refused before it is sent: ${problems.join("; ")}`);
  const form = new FormData();
  form.append("metadata", JSON.stringify(meta));
  form.append("index.js", new File([bytes], "index.js", { type: "application/javascript+module" }));
  const answer = await cf.form<{ id?: unknown }>("POST", `/accounts/${acct}/workers/scripts/${name}/versions`, form);
  const id = typeof answer?.id === "string" ? answer.id : "";
  if (!UUID.test(id)) throw new Error("Cloudflare's answer to the version upload names no version id");
  return id;
}

// Every version of a script the API lists, with each one's alias when it has one (an empty list for a
// script that isn't there). A list this can't read throws.
export async function listVersions(cf: Cf, acct: string, name: string): Promise<{ id: string; alias: string | null }[]> {
  let r: unknown;
  try {
    r = await cf.get(`/accounts/${acct}/workers/scripts/${name}/versions`);
  } catch (e) {
    if (e instanceof CfError && e.status === 404) return [];
    throw e;
  }
  const items = Array.isArray(r) ? r : Array.isArray((r as { items?: unknown })?.items) ? (r as { items: unknown[] }).items : null;
  if (!items) throw new Error(`the versions of ${name} could not be read`);
  return items.map((v) => {
    const x = v as { id?: unknown; annotations?: Record<string, unknown>; metadata?: { annotations?: Record<string, unknown> } };
    if (typeof x?.id !== "string" || !UUID.test(x.id)) throw new Error(`a version of ${name} has no id this can read`);
    const alias = x.annotations?.["workers/alias"] ?? x.metadata?.annotations?.["workers/alias"];
    return { id: x.id, alias: typeof alias === "string" && /^[a-z0-9-]{1,63}$/.test(alias) ? alias : null };
  });
}

// A deployment of the script: the given versions at the given percentages, read back as exactly that.
export async function deployVersions(cf: Cf, acct: string, name: string, versions: { version_id: string; percentage: number }[]): Promise<void> {
  await cf.post(`/accounts/${acct}/workers/scripts/${name}/deployments`, { strategy: "percentage", versions });
  const deps = await cf.get<{ deployments?: { versions?: { version_id?: string; percentage?: number }[] }[] }>(`/accounts/${acct}/workers/scripts/${name}/deployments`);
  const got = (deps?.deployments?.[0]?.versions ?? []).map((v) => `${v.version_id}@${v.percentage}`).sort();
  const want = versions.map((v) => `${v.version_id}@${v.percentage}`).sort();
  if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`the Worker ${name}'s deployment did not read back as ${want.join(", ")} (it reads ${got.join(", ") || "nothing"})`);
}

// Whether a version is still there to deploy (item 7: a one-tap rollback needs it).
export async function versionExists(cf: Cf, acct: string, name: string, id: string): Promise<boolean> {
  if (!UUID.test(id)) return false;
  return cf.exists(`/accounts/${acct}/workers/scripts/${name}/versions/${id}`);
}

export async function workersDevOff(cf: Cf, acct: string, name: string): Promise<void> {
  await cf.post(`/accounts/${acct}/workers/scripts/${name}/subdomain`, { enabled: false, previews_enabled: false });
  const sub = await cf.get<{ enabled?: unknown; previews_enabled?: unknown }>(`/accounts/${acct}/workers/scripts/${name}/subdomain`);
  if (sub?.enabled !== false || sub?.previews_enabled !== false) throw new Error(`the Worker ${name}'s workers.dev or preview URLs did not read back off`);
}

// The Worker's one route on the zone: made, or there already for this script; the same pattern on
// another script is refused. Read back after. Returns whether it made the route (and its id).
export async function ensureRoute(cf: Cf, zone: string, pattern: string, script: string): Promise<{ made: boolean; id: string; pattern: string; script: string }> {
  const routes = await cf.list<{ id: string; pattern: string; script?: string }>(`/zones/${zone}/workers/routes`);
  const same = routes.filter((r) => r.pattern === pattern);
  if (same.length > 1 || (same[0] && same[0].script !== script)) throw new Error(`the route ${pattern} is held by another Worker (${same.map((r) => r.script ?? "none").join(", ")}); remove it by hand`);
  let made = false;
  if (!same.length) {
    await cf.post(`/zones/${zone}/workers/routes`, { pattern, script });
    made = true;
  }
  const back = (await cf.list<{ id: string; pattern: string; script?: string }>(`/zones/${zone}/workers/routes`)).filter((r) => r.pattern === pattern);
  if (back.length !== 1 || back[0].script !== script) throw new Error(`the route ${pattern} did not read back as ${script}`);
  return { made, id: back[0].id, pattern, script };
}

// --- what is live, and deleting a preview deployment ----------------------------------------------

// Pages' live production deployment: the project's canonical one (null before the first).
export async function liveProduction(cf: Cf, acct: string, project: string): Promise<string | null> {
  const p = await cf.get<{ canonical_deployment?: { id?: unknown } | null }>(`/accounts/${acct}/pages/projects/${project}`);
  const id = p?.canonical_deployment?.id;
  if (id === undefined || id === null) return null;
  if (typeof id !== "string" || !/^[0-9a-f-]{8,64}$/.test(id)) throw new Error("the Pages project's live deployment could not be read");
  return id;
}

// A preview deployment deleted by its exact id (force: its aliases with it); gone already is fine
// (false). Review round 1 of pull request 98, item 5: a delete with force=true is never sent for a
// deployment on the production branch, nor for one that is production. The deployment is read first,
// and one that is production, on the project's production branch, or whose branch or environment can't
// be read is refused by name and nothing is sent: a failed production deployment stays as named residue,
// under Access (*.<project>.pages.dev).
export async function deletePreviewDeployment(cf: Cf, acct: string, project: string, id: string): Promise<boolean> {
  if (!/^[0-9a-f-]{8,64}$/.test(id)) throw new Error(`${id} is not a Pages deployment id`);
  const P = `/accounts/${acct}/pages/projects/${project}`;
  let dep: { environment?: unknown; deployment_trigger?: { metadata?: { branch?: unknown } } } | null;
  try {
    dep = await cf.get(`${P}/deployments/${id}`);
  } catch (e) {
    if (e instanceof CfError && e.status === 404) return false;
    throw e;
  }
  const proj = await cf.get<{ production_branch?: unknown }>(P);
  const branch = dep?.deployment_trigger?.metadata?.branch;
  const production = proj?.production_branch;
  if (typeof branch !== "string" || !branch || typeof production !== "string" || !production || typeof dep?.environment !== "string")
    throw new Error(`the Pages deployment ${id}'s branch or environment could not be read; not deleted`);
  if (dep.environment === "production" || branch === production) throw new Error(`the Pages deployment ${id} is on the production branch (${production}); never deleted, left as named residue under Access`);
  try {
    await cf.del(`${P}/deployments/${id}?force=true`);
    return true;
  } catch (e) {
    if (e instanceof CfError && e.status === 404) return false;
    throw e;
  }
}

// The deleted deployment, read back gone: its GET is a 404.
export async function deploymentGone(cf: Cf, acct: string, project: string, id: string): Promise<boolean> {
  return !(await cf.exists(`/accounts/${acct}/pages/projects/${project}/deployments/${id}`));
}

// What was live before the real upload: the production deployment and the Worker's version. A failed
// deploy names both ids, so the owner puts them back with one tap in Cloudflare's dashboard.
export interface Kept {
  pages: string | null;
  worker: LiveWorker;
}

// --- the canary (held round 3, item 3; review round 1 of pull request 97, items 1d and 7) -----------

// Each run's canary Worker has a name of its own, surface-canary-<run id>-<run attempt> (review round 2
// of pull request 97, item 4), recorded before its upload: never the live script, never another run's
// and never another attempt's. A script of that name already there is not this attempt's: it is residue,
// named and left alone. Its finally, and the cleanup, delete only the exact recorded name, and only a
// script of that pattern with no bindings, routes or custom domains; anything else is refused by name.
export const CANARY_PREFIX = "surface-canary-";
// The canary's preview branch (never the production one): its alias is canary.<project>.pages.dev.
export const CANARY_BRANCH_NAME = "canary";
export const CANARY_PATTERN = /^surface-canary-\d+-\d+$/;
export function canaryName(run: string, attempt: string): string {
  if (!/^\d+$/.test(run) || !/^\d+$/.test(attempt)) throw new Error("the run id and attempt must be numbers");
  return `${CANARY_PREFIX}${run}-${attempt}`;
}
// The tag every object a run makes carries where Cloudflare's API takes one (a Worker script's tags, a
// Pages deployment's commit message), so a leftover is traced to its run by the object itself.
export const runTag = (run: string, attempt: string) => `surface-run-${run}-${attempt}`;

// What the canary serves: one page (a Pages preview deployment, never the production branch), and the
// canary Worker answering every request with the same line. Its marker is random per run, so a probe
// seeing it knows the canary itself answered. It holds nothing of the app or any record.
export function canary(marker = randomBytes(12).toString("hex")) {
  const line = `surface canary ${marker}`;
  const page = new TextEncoder().encode(`<!doctype html>\n<meta charset="utf-8">\n<title>surface canary</title>\n<p>${line}</p>\n`);
  const worker = [
    "// The surface's canary Worker (surface/deploy/upload.ts): nothing of the app or any record, no bindings.",
    "export default {",
    "  async fetch() {",
    `    return new Response(${JSON.stringify(line)}, { status: 200, headers: { "content-type": "text/plain", "cache-control": "no-store" } });`,
    "  },",
    "};",
    "",
  ].join("\n");
  return { marker, line, files: new Map([["index.html", page]]), worker };
}

// The canary Worker's upload: its module and compatibility date only, then workers.dev and previews off
// and read back, exactly as the real Worker's. Returns its name as the upload answered.
// Before the canary Worker is made: no script of its name may be there (one that is was not made by this
// attempt: residue, left alone).
export async function canaryNameFree(cf: Cf, acct: string, name: string): Promise<void> {
  if (!CANARY_PATTERN.test(name)) throw new Error(`${name} is not a canary name (${CANARY_PREFIX}<run id>-<attempt>)`);
  if ((await cf.rows<{ id: string }>(`/accounts/${acct}/workers/scripts`)).some((s) => s.id === name))
    throw new Error(`a Worker named ${name} is already there before this attempt made it: residue, left alone (not this attempt's to delete)`);
}
export async function canaryWorkerDeploy(cf: Cf, acct: string, name: string, module: string, compatibilityDate: string, tag: string): Promise<string> {
  if (!CANARY_PATTERN.test(name)) throw new Error(`${name} is not a canary name (${CANARY_PREFIX}<run id>-<attempt>)`);
  const form = new FormData();
  form.append("metadata", JSON.stringify({ main_module: "index.js", compatibility_date: compatibilityDate, bindings: [], tags: [tag] }));
  form.append("index.js", new File([module], "index.js", { type: "application/javascript+module" }));
  const answer = await cf.form<{ id?: unknown }>("PUT", `/accounts/${acct}/workers/scripts/${name}`, form);
  await workersDevOff(cf, acct, name);
  return typeof answer?.id === "string" ? answer.id : "";
}

// Why a canary script may not be deleted, or null: its name must be a canary's, and it must have no
// bindings, no route on the zone and no custom domain (so it can't be anything that matters).
export async function canaryDeleteProblem(cf: Cf, acct: string, zone: string | null, name: string): Promise<string | null> {
  if (!CANARY_PATTERN.test(name)) return `${name} is not a canary script's name (${CANARY_PREFIX}<run id>-<attempt>); not deleted`;
  const settings = await cf.get<{ bindings?: unknown[] }>(`/accounts/${acct}/workers/scripts/${name}/settings`);
  if ((settings?.bindings ?? []).length) return `the script ${name} has bindings; it is not a canary, not deleted`;
  if (zone && (await cf.list<{ script?: string }>(`/zones/${zone}/workers/routes`)).some((r) => r.script === name)) return `the script ${name} has a route; it is not a canary, not deleted`;
  if ((await cf.list<{ service?: string }>(`/accounts/${acct}/workers/domains`)).some((d) => d.service === name)) return `the script ${name} has a custom domain; it is not a canary, not deleted`;
  return null;
}

// The canary Worker, deleted when it is safe to (above); gone already is fine. Refused otherwise, by name.
export async function deleteCanaryWorker(cf: Cf, acct: string, zone: string | null, name: string): Promise<boolean> {
  if (!(await cf.rows<{ id: string }>(`/accounts/${acct}/workers/scripts`)).some((s) => s.id === name)) return false;
  const why = await canaryDeleteProblem(cf, acct, zone, name);
  if (why) throw new Error(why);
  try {
    await cf.del(`/accounts/${acct}/workers/scripts/${name}`);
    return true;
  } catch (e) {
    if (e instanceof CfError && e.status === 404) return false;
    throw e;
  }
}
