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
// them, so a rollback to the kept version always works (Cloudflare refuses a Worker rollback across a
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

type Binding = { type: "plain_text"; name: string; text: string } | { type: "durable_object_namespace"; name: string; class_name: string };
export const METADATA_KEYS = ["main_module", "compatibility_date", "bindings", "keep_bindings", "migrations"] as const;

// The upload's metadata: the module, the compatibility date, every binding (the store, wrangler.toml's
// variables, and the deploy's own), the secrets kept as they are (they are set through the secrets API
// only), and the initial migration on a first deploy only.
export function workerMetadata(cfg: WorkerConfig, plain: Record<string, string>, live: Pick<LiveWorker, "exists" | "tag">) {
  const init = initialMigration(cfg);
  const bindings: Binding[] = [
    ...cfg.durableObjects.map((d) => ({ type: "durable_object_namespace" as const, name: d.name, class_name: d.class_name })),
    ...Object.entries({ ...cfg.vars, ...plain }).map(([name, text]) => ({ type: "plain_text" as const, name, text })),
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
    if (bindings.some((b) => b.type !== "plain_text" && b.type !== "durable_object_namespace")) out.push("the upload's metadata has a binding of a kind this deploy never sends");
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

// The Worker: its script (one ES module), then workers.dev and previews off and read back. A read back
// that isn't a plain off fails. Returns the script's name as the upload's answer gives it (the
// workers.dev gate builds its host from that, never from config).
export async function workerDeploy(cf: Cf, acct: string, name: string, bundle: string, cfg: WorkerConfig, plain: Record<string, string>, live?: LiveWorker): Promise<string> {
  const missing = classProblems(bundle, cfg);
  if (missing.length) throw new Error(missing.join("; "));
  const now = live ?? (await liveWorker(cf, acct, name));
  const bad = migrationProblem(cfg, now);
  if (bad) throw new Error(bad);
  const meta = workerMetadata(cfg, plain, now);
  const problems = metadataProblems(meta, cfg, now);
  if (problems.length) throw new Error(`the Worker's upload is refused before it is sent: ${problems.join("; ")}`);
  const form = new FormData();
  form.append("metadata", JSON.stringify(meta));
  form.append("index.js", new File([bundle], "index.js", { type: "application/javascript+module" }));
  const answer = await cf.form<{ id?: unknown }>("PUT", `/accounts/${acct}/workers/scripts/${name}`, form);
  await workersDevOff(cf, acct, name);
  return typeof answer?.id === "string" ? answer.id : "";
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

// --- containment: putting back what was live, or closing (review round 1 of pull request 97, item 1c;
// review round 2, item 2) -----------------------------------------------------------------------------

// Pages' live production deployment: the project's canonical one (null before the first).
export async function liveProduction(cf: Cf, acct: string, project: string): Promise<string | null> {
  const p = await cf.get<{ canonical_deployment?: { id?: unknown } | null }>(`/accounts/${acct}/pages/projects/${project}`);
  const id = p?.canonical_deployment?.id;
  if (id === undefined || id === null) return null;
  if (typeof id !== "string" || !/^[0-9a-f-]{8,64}$/.test(id)) throw new Error("the Pages project's live deployment could not be read");
  return id;
}

// A Pages deployment deleted by its exact id (force: its aliases with it); gone already is fine. Never
// the live production deployment: production must have moved off it first (Pages refuses that delete
// anyway, and the containment reads production back before it deletes).
export async function deletePagesDeployment(cf: Cf, acct: string, project: string, id: string): Promise<boolean> {
  try {
    await cf.del(`/accounts/${acct}/pages/projects/${project}/deployments/${id}?force=true`);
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

// What traffic is closed with: the committed closed page (surface/deploy/closed/index.html, no script,
// nothing of the app or any record, served with the app's committed _headers) and the committed closed
// Worker (surface/deploy/closed/worker.js: 503 on every route, the store's class exported, no
// migration). Each is pinned by its own digest in surface/deploy/closed/closed.pin.json (review round 3
// of pull request 97, item 5), checked here, by the uploader, before the closing sends it: other bytes
// are refused and the closing fails as incomplete containment.
export const CLOSED_DIR = join(import.meta.dir, "closed");
export const CLOSED_FILE = join(CLOSED_DIR, "index.html");
export const CLOSED_WORKER_FILE = join(CLOSED_DIR, "worker.js");
export const CLOSED_PIN_FILE = join(CLOSED_DIR, "closed.pin.json");
export const CLOSED_NAMES = ["index.html", "worker.js"] as const;
export type ClosedName = (typeof CLOSED_NAMES)[number];
export function closedPin(text = readFileSync(CLOSED_PIN_FILE, "utf8")): Record<ClosedName, string> {
  let v: { sha256?: Record<string, unknown> };
  try {
    v = JSON.parse(text);
  } catch {
    throw new Error("surface/deploy/closed/closed.pin.json is not JSON");
  }
  const out = {} as Record<ClosedName, string>;
  for (const n of CLOSED_NAMES) {
    const d = v?.sha256?.[n];
    if (typeof d !== "string" || !/^[0-9a-f]{64}$/.test(d)) throw new Error(`surface/deploy/closed/closed.pin.json has no sha256 for ${n}`);
    out[n] = d;
  }
  if (Object.keys(v.sha256 ?? {}).length !== CLOSED_NAMES.length) throw new Error("surface/deploy/closed/closed.pin.json pins a file the closing doesn't send");
  return out;
}
// A closed file's bytes, only when they are the pinned ones.
export function closedBytes(name: ClosedName, o: { dir?: string; pinText?: string } = {}): Uint8Array {
  const bytes = new Uint8Array(readFileSync(join(o.dir ?? CLOSED_DIR, name)));
  const want = closedPin(o.pinText)[name];
  const got = sha256Hex(bytes);
  if (got !== want) throw new Error(`the closed ${name} (${got}) is not the one pinned in surface/deploy/closed/closed.pin.json (${want}); not sent`);
  return bytes;
}
export const CLOSED_PAGE = new Uint8Array(readFileSync(CLOSED_FILE));
export function closedFiles(o: { dir?: string; pinText?: string } = {}): Map<string, Uint8Array> {
  return new Map([
    ["_headers", new Uint8Array(readFileSync(HEADERS_FILE))],
    ["index.html", closedBytes("index.html", o)],
  ]);
}

export interface Kept {
  pages: string | null;
  worker: LiveWorker;
}

// What the closed Worker is uploaded with: the compatibility date and the Durable Object bindings of the
// script it replaces (wrangler.toml's for the real Worker, the self-test's for its throwaway).
export interface ClosedWorkerSettings {
  compatibilityDate: string;
  durableObjects: { name: string; class_name: string }[];
}

// What one containment works on: the Pages project, the Worker and its route patterns on the zone (the
// real ones, or the self-test's throwaways), and how the closed Worker is uploaded.
export interface ContainTarget {
  project: string;
  worker: string;
  zone: string;
  routePatterns: string[];
  commit: string;
  fetchFn: Fetch;
  closedWorker: ClosedWorkerSettings;
  // The closed files' folder and pin (the tests change one byte; the job uses the committed ones).
  closedDir?: string;
  closedPinText?: string;
}

// A route as this run wrote it: its id, pattern and script.
export type MadeRoute = { made: boolean; id: string; pattern?: string; script?: string };

// Before this run removes a route it made (review round 3 of pull request 97, item 3): the route read by
// its id and compared with what this run wrote. Gone already is fine (false); a route that differs is
// left as it is and the containment fails as incomplete, by name.
export async function removeOwnRoute(cf: Cf, zone: string, r: MadeRoute): Promise<boolean> {
  const now = (await cf.list<{ id: string; pattern: string; script?: string }>(`/zones/${zone}/workers/routes`)).find((x) => x.id === r.id);
  if (!now) return false;
  if (now.pattern !== r.pattern || now.script !== r.script)
    throw new Error(`INCOMPLETE CONTAINMENT: the route ${r.id} reads ${now.pattern} to ${now.script ?? "no script"}, not ${r.pattern} to ${r.script} as this run wrote it; left as it is`);
  await cf.del(`/zones/${zone}/workers/routes/${r.id}`);
  if ((await cf.list<{ id: string }>(`/zones/${zone}/workers/routes`)).some((x) => x.id === r.id)) throw new Error(`the route ${r.pattern} this run made did not read back removed`);
  return true;
}

// The committed closed Worker made the script's live version at 100% (review round 3 of pull request 97,
// item 2): no migrations, the same Durable Object bindings and class names, the secrets kept as they are
// (so a later fixed deploy keeps the attach); read back as a new version taking all traffic.
export async function closedWorkerDeploy(cf: Cf, acct: string, name: string, s: ClosedWorkerSettings, o: { dir?: string; pinText?: string } = {}): Promise<string> {
  const module = new TextDecoder().decode(closedBytes("worker.js", o));
  const have = exportedClasses(module);
  const missing = s.durableObjects.filter((d) => !have.includes(d.class_name));
  if (missing.length) throw new Error(`the closed Worker doesn't export ${missing.map((d) => d.class_name).join(", ")}, the class its bindings name; not sent`);
  const before = await liveWorker(cf, acct, name);
  const meta = {
    main_module: "index.js",
    compatibility_date: s.compatibilityDate,
    bindings: s.durableObjects.map((d) => ({ type: "durable_object_namespace", name: d.name, class_name: d.class_name })),
    keep_bindings: ["secret_text"],
  };
  const form = new FormData();
  form.append("metadata", JSON.stringify(meta));
  form.append("index.js", new File([module], "index.js", { type: "application/javascript+module" }));
  await cf.form("PUT", `/accounts/${acct}/workers/scripts/${name}`, form);
  const after = await liveWorker(cf, acct, name);
  if (!after.version || after.version === before.version) throw new Error(`the Worker ${name} did not read back at a new version after the closed Worker's upload`);
  return after.version;
}

// Closing (review round 2 of pull request 97, item 2; review round 3, items 2, 3 and 5): the committed
// closed page made production on Pages, read back as the canonical deployment; then the Worker itself
// closed, not only its route: first its workers.dev and preview URLs set off and both read back, then the
// committed closed Worker deployed at 100% and read back; only then the route this run made removed, read
// against what this run wrote first and read back gone. A route that was there before the run stays: the
// closed Worker answers 503 on it. The Durable Object and its data are untouched. Throws, naming the step,
// when any of it can't be shown done: the caller names that "incomplete containment".
// A project that isn't there serves nothing (closed is ""); a script that isn't there serves nothing.
export async function closeTraffic(cf: Cf, acct: string, t: ContainTarget & { route?: MadeRoute | null }): Promise<{ closed: string; worker: string | null; routes: string[] }> {
  const pin = { dir: t.closedDir, pinText: t.closedPinText };
  let closed = { id: "" };
  if (await cf.exists(`/accounts/${acct}/pages/projects/${t.project}`)) {
    closed = await pagesDeploy(cf, acct, t.project, closedFiles(pin), { branch: "main", commit: t.commit, message: "surface closed" }, t.fetchFn);
    if ((await liveProduction(cf, acct, t.project)) !== closed.id) throw new Error(`Pages did not read back serving the closed page ${closed.id} as production`);
  }
  let worker: string | null = null;
  if ((await cf.rows<{ id: string }>(`/accounts/${acct}/workers/scripts`)).some((s) => s.id === t.worker)) {
    await workersDevOff(cf, acct, t.worker);
    worker = await closedWorkerDeploy(cf, acct, t.worker, t.closedWorker, pin);
  }
  const routes: string[] = [];
  if (t.route?.made) {
    if (!t.routePatterns.includes(String(t.route.pattern))) throw new Error(`the route ${t.route.pattern} this run made is not one of the closing's patterns`);
    if (await removeOwnRoute(cf, t.zone, t.route)) routes.push(t.route.id);
  }
  return { closed: closed.id, worker, routes };
}

// The rollback, strictly (review round 3 of pull request 97, item 1): Pages back to the kept production
// deployment, read back; the Worker back to the kept version at 100%, read back; a route this run made
// removed, read against what this run wrote and read back. The failed deployment is never deleted here:
// Pages refuses to delete the latest deployment on a branch, and after a rollback the failed one still is.
// It stays as named residue (Access covers *.<project>.pages.dev, so its own host and aliases are
// challenged). Throws on the first step that fails or has nothing to go back to (a first deploy): the
// caller closes instead.
export async function rollBack(
  cf: Cf,
  acct: string,
  o: ContainTarget & { kept: Kept; failed: { pages: string | null; worker: boolean; route: MadeRoute | null } },
): Promise<{ done: string[]; residue: string[] }> {
  const done: string[] = [];
  const residue: string[] = [];
  if (o.failed.pages) {
    if (!o.kept.pages) throw new Error("Pages had no earlier production deployment to go back to");
    await cf.post(`/accounts/${acct}/pages/projects/${o.project}/deployments/${o.kept.pages}/rollback`, {});
    if ((await liveProduction(cf, acct, o.project)) !== o.kept.pages) throw new Error(`Pages did not read back at the kept deployment ${o.kept.pages} after the rollback`);
    done.push(`Pages rolled back to ${o.kept.pages}`);
  }
  if (o.failed.worker) {
    if (!o.kept.worker.version) throw new Error("the Worker had no earlier version to go back to");
    await cf.post(`/accounts/${acct}/workers/scripts/${o.worker}/deployments`, { strategy: "percentage", versions: [{ version_id: o.kept.worker.version, percentage: 100 }] });
    const back = await liveWorker(cf, acct, o.worker);
    if (back.version !== o.kept.worker.version) throw new Error(`the Worker did not read back at the kept version ${o.kept.worker.version} after the rollback`);
    done.push(`the Worker rolled back to version ${o.kept.worker.version}`);
  }
  if (o.failed.route?.made && (await removeOwnRoute(cf, o.zone, o.failed.route))) done.push("the route this run made: removed");
  if (o.failed.pages) {
    residue.push(`pages deployment ${o.failed.pages}`);
    done.push(`the failed deployment ${o.failed.pages}: left as named residue (the latest on its branch, which Pages won't delete; Access covers its hosts)`);
  }
  return { done, residue };
}

export type Containment = { how: "rolled back" | "closed"; lines: string[]; residue: string[]; closed: string | null; failedVersion: string | null; closedWorker: string | null };

// One closing fallback for every failure (item 2). First what may have changed is read again (an upload
// that stopped may still have changed production or the Worker: an ambiguous answer counts as changed),
// and the failed Worker version kept, so its own preview URL is probed after. Then the strict rollback,
// with the narrow token; if any step of it fails, or there is nothing to go back to, the closing
// (closeTraffic) with the owner's token, and only after it, the failed deployment force-deleted (it is no
// longer the latest on its branch: the closed page is). A deployment that can't be deleted after that is
// residue, named by id (Access still covers its hosts). A refused delete never turns a good rollback into
// the closing: the rollback deletes nothing. Throws "incomplete containment" when the closing itself
// can't be shown done.
export async function contain(
  narrow: Cf,
  owner: Cf,
  acct: string,
  o: ContainTarget & { kept: Kept; made: { pages: string | null; route: MadeRoute | null } },
  log: (l: string) => void,
): Promise<Containment> {
  const lines: string[] = [];
  const residue: string[] = [];
  let pages = o.made.pages;
  let worker = true;
  let failedVersion: string | null = null;
  let unreadable: string | null = null;
  try {
    const live = await liveProduction(owner, acct, o.project);
    if (!pages && live !== o.kept.pages) pages = live;
    const v = (await liveWorker(owner, acct, o.worker)).version;
    worker = v !== o.kept.worker.version;
    if (worker) failedVersion = v;
  } catch (e) {
    unreadable = `what is live could not be read again (${e instanceof Error ? e.message : String(e)})`;
  }
  try {
    if (unreadable) throw new Error(unreadable);
    const back = await rollBack(narrow, acct, { ...o, failed: { pages, worker, route: o.made.route } });
    for (const l of back.done) log(`rollback: ${l}`);
    return { how: "rolled back", lines: back.done, residue: back.residue, closed: null, failedVersion, closedWorker: null };
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    if (why.startsWith("INCOMPLETE CONTAINMENT")) log(`the rollback stopped (${why}): closing`);
    else log(`the rollback can't be shown done (${why}): closing`);
    lines.push(`the rollback: ${why}`);
  }
  let closed: { closed: string; worker: string | null; routes: string[] };
  try {
    closed = await closeTraffic(owner, acct, { ...o, route: o.made.route });
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    throw new Error(`INCOMPLETE CONTAINMENT: the closing fallback failed (${why.replace(/^INCOMPLETE CONTAINMENT: /, "")}) after ${lines.join("; ")}`);
  }
  lines.push(
    `closed: production serves the committed closed page (${closed.closed}); the Worker's workers.dev and previews off and the committed closed Worker live (${closed.worker ?? "no Worker"}); the route this run made removed (${closed.routes.length}); the Durable Object untouched`,
  );
  log(`closed: production serves the committed closed page ${closed.closed}, the Worker serves the closed Worker ${closed.worker ?? "(no Worker)"}`);
  if (pages && pages !== closed.closed) {
    try {
      await deletePagesDeployment(owner, acct, o.project, pages);
      if (!(await deploymentGone(owner, acct, o.project, pages))) throw new Error("it is still listed");
      lines.push(`the failed deployment ${pages}: force-deleted, after production moved to the closed page`);
    } catch (e) {
      residue.push(`pages deployment ${pages}`);
      lines.push(`the failed deployment ${pages} could not be deleted (${e instanceof Error ? e.message : String(e)}): residue, Access still covers its hosts`);
    }
  }
  return { how: "closed", lines, residue, closed: closed.closed, failedVersion, closedWorker: closed.worker };
}

// --- the canary (held round 3, item 3; review round 1 of pull request 97, items 1d and 7) -----------

// Each run's canary Worker has a name of its own, surface-canary-<run id>-<run attempt> (review round 2
// of pull request 97, item 4), recorded before its upload: never the live script, never another run's
// and never another attempt's. A script of that name already there is not this attempt's: it is residue,
// named and left alone. Its finally, and the cleanup, delete only the exact recorded name, and only a
// script of that pattern with no bindings, routes or custom domains; anything else is refused by name.
export const CANARY_PREFIX = "surface-canary-";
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
