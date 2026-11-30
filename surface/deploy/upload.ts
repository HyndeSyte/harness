// The uploads, straight through Cloudflare's API (round 2, fix 1): no wrangler, no npm code, in the
// trusted deploy job only (surface/README.md, Deploy). Pages by Direct Upload (an upload token, the
// missing assets, the deployment with its manifest and _headers) straight to the project's production
// branch, and the Worker's script deployed at 100% with its full metadata (every binding, its secrets
// kept, its Durable Object namespace), its workers.dev and preview URLs switched off and read back before
// each upload, and its one route. Targets are pinned: only the surface's own script and Pages project;
// any other name is refused before anything is sent. Also: the web export checked against two clean
// builds' digests and the committed content rules (held round 3, item 2; the Worker is bundled in the
// trusted job itself, item 1).
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { blake3Hex } from "./blake3";
import { HEADERS_FILE, treeDigest } from "./build";
import { cloudflare, CfError, type Cf, type Fetch } from "./cloudflare";
import { PROJECT, WORKER } from "./setup";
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

// --- the pinned targets -------------------------------------------------------------------------

// The only things the deploy ever uploads to: the surface's own Worker script and its own Pages project
// (review of pull request 98, the simple deploy, item 1). Any other name is refused by name, nothing sent.
export function pinnedScript(name: string): string {
  if (name !== WORKER) throw new Error(`the deploy uploads only to the Worker ${WORKER}, never to ${JSON.stringify(name)}; nothing sent`);
  return name;
}
export function pinnedProject(project: string): string {
  if (project !== PROJECT) throw new Error(`the deploy uploads only to the Pages project ${PROJECT}, never to ${JSON.stringify(project)}; nothing sent`);
  return project;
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

// One Direct Upload deployment of files straight to production (item 2): the branch sent is the
// project's own production branch as the API reads it, and the answer must say production (a preview
// answer fails the run). The narrow token reads the project's upload token; the assets go with that
// token, only the missing ones, base64 in buckets; then the deployment, with the manifest of path to hash
// and _headers.
export async function pagesDeploy(
  cf: Cf,
  acct: string,
  project: string,
  files: Map<string, Uint8Array>,
  o: { commit: string; message: string },
  fetchFn: Fetch,
): Promise<PagesDeployment> {
  pinnedProject(project);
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
  const proj = await cf.get<{ production_branch?: unknown }>(`/accounts/${acct}/pages/projects/${project}`);
  const branch = proj?.production_branch;
  if (typeof branch !== "string" || !/^[A-Za-z0-9._/-]{1,100}$/.test(branch)) throw new Error(`the Pages project ${project}'s production branch could not be read; nothing uploaded`);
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
  form.append("branch", branch);
  form.append("commit_hash", o.commit);
  form.append("commit_message", o.message);
  form.append("commit_dirty", "false");
  if (headers) form.append("_headers", new File([headers], "_headers"));
  const d = await cf.form<{ id?: string; url?: string; aliases?: string[] | null; environment?: string }>("POST", `/accounts/${acct}/pages/projects/${project}/deployments`, form);
  if (!d?.id || !/^[0-9a-f-]{8,64}$/.test(d.id) || typeof d.url !== "string") throw new Error("Pages made no deployment");
  const out = { id: d.id, url: d.url, aliases: Array.isArray(d.aliases) ? d.aliases.filter((a) => typeof a === "string") : [], environment: String(d.environment ?? "") };
  if (out.environment !== "production") throw new Error(`Pages answered the deployment ${out.id} as ${JSON.stringify(out.environment || null)}, not production (sent to the production branch ${branch}); the run fails`);
  return out;
}

// Review round 1 of pull request 101, item 3: after the upload, wait until the deployment's latest stage
// reports success and the project's canonical production deployment is this one. A stage that reports
// failure (or anything but a stage still on its way) fails at once by name; still waiting after the
// polls, the run fails naming what was last read.
export const STAGE_PENDING = ["idle", "active", "queued", "pending", "initialized", "running"];
export async function pagesLive(cf: Cf, acct: string, project: string, id: string, o: { wait: (ms: number) => Promise<void>; polls?: number; everyMs?: number }): Promise<void> {
  pinnedProject(project);
  const polls = o.polls ?? 60;
  let last = "";
  for (let i = 0; i < polls; i++) {
    if (i) await o.wait(o.everyMs ?? 5_000);
    const d = await cf.get<{ id?: string; environment?: string; latest_stage?: { name?: string; status?: string } | null }>(`/accounts/${acct}/pages/projects/${project}/deployments/${id}`);
    const stage = d?.latest_stage ?? null;
    const status = String(stage?.status ?? "");
    if (d?.environment !== "production") throw new Error(`the Pages deployment ${id} reads back ${JSON.stringify(d?.environment ?? null)}, not production`);
    if (status && status !== "success" && !STAGE_PENDING.includes(status)) throw new Error(`the Pages deployment ${id}'s latest stage ${stage?.name ?? "(unnamed)"} reports ${status}, not success`);
    const canonical = await liveProduction(cf, acct, project);
    last = `its latest stage ${stage?.name ?? "(unnamed)"} reads ${JSON.stringify(status || null)}, the project's canonical production deployment is ${canonical ?? "none"}`;
    if (status === "success" && canonical === id) return;
  }
  throw new Error(`the Pages deployment ${id} did not go live: ${last} (not success and this one)`);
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
// The one secret the upload carries itself: the owner's email, so the script and its secrets go live in
// one upload. Every other secret (the publisher's, set by the attach) is kept as it is (keep_bindings).
export const UPLOAD_SECRETS = ["OWNER_EMAIL"] as const;

// The binding types an upload keeps as they are (review round 1 of pull request 101, item 1): secrets
// always, and every type the live script has, so a secret or binding set outside the pipeline is never
// dropped by an upload that doesn't carry it.
export function keepTypes(live: { type: string }[] = []): string[] {
  return [...new Set(["secret_text", ...live.map((b) => b.type)])].sort();
}

// The upload's metadata: the module, the compatibility date, every binding (the store, wrangler.toml's
// variables, the deploy's own, and the owner's email as a secret), every other binding type the live
// script has kept as it is (keepTypes), and the initial migration on a first upload only.
export function workerMetadata(cfg: WorkerConfig, plain: Record<string, string>, live: Pick<LiveWorker, "exists" | "tag">, secrets: Record<string, string> = {}, liveBindings: { type: string }[] = []) {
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
    keep_bindings: keepTypes(liveBindings),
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

// --- the Worker, deployed at 100% ----------------------------------------------------------------

// A first deploy's placeholder: the script made with the store's class and its initial migration,
// answering 503 to every request and touching no data. It exists so workers.dev and previews can be set
// off and read back, and the route made, before the app's code is uploaded, on a first deploy as on every
// other. It is committed code, the same bytes every time.
export const PLACEHOLDER = [
  "// The surface placeholder (surface/deploy/upload.ts): a first deploy's inert script. No data, no secrets.",
  "export class SnapshotStore {",
  "  async fetch() {",
  '    return new Response(JSON.stringify({ error: "the surface placeholder: nothing is served yet" }), { status: 503, headers: { "content-type": "application/json", "cache-control": "private, no-store" } });',
  "  }",
  "}",
  "export default {",
  "  async fetch() {",
  '    return new Response(JSON.stringify({ error: "the surface placeholder: nothing is served yet" }), { status: 503, headers: { "content-type": "application/json", "cache-control": "private, no-store" } });',
  "  },",
  "};",
  "",
].join("\n");

// One script upload (PUT .../workers/scripts/<name>): deployed at 100% as it lands. The answer must name
// the script itself.
async function putScript(cf: Cf, acct: string, name: string, meta: object, module: Uint8Array | string): Promise<void> {
  pinnedScript(name);
  const form = new FormData();
  form.append("metadata", JSON.stringify(meta));
  form.append("index.js", new File([module], "index.js", { type: "application/javascript+module" }));
  const answer = await cf.form<{ id?: unknown }>("PUT", `/accounts/${acct}/workers/scripts/${name}`, form);
  if (answer?.id !== name) throw new Error(`the upload answered the name ${JSON.stringify(answer?.id ?? null)}, not ${name}`);
}

export async function placeholderDeploy(cf: Cf, acct: string, name: string, cfg: WorkerConfig): Promise<void> {
  pinnedScript(name);
  const missing = classProblems(PLACEHOLDER, cfg);
  if (missing.length) throw new Error(missing.join("; "));
  if ((await cf.rows<ScriptRow>(`/accounts/${acct}/workers/scripts`)).some((r) => r.id === name)) throw new Error(`the Worker ${name} is there already; a placeholder goes only on a first deploy`);
  const meta = workerMetadata(cfg, {}, { exists: false, tag: null });
  const problems = metadataProblems(meta, cfg, { exists: false, tag: null });
  if (problems.length) throw new Error(`the placeholder's upload is refused before it is sent: ${problems.join("; ")}`);
  await putScript(cf, acct, name, meta, PLACEHOLDER);
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// Item 5 of review round 2 of pull request 98: the exact module bytes the uploader sends, their sha256
// compared with the build job's digest for the same bundle first; a mismatch refuses, nothing sent. The
// same buffer goes in the form.
export function moduleBytes(bundle: string, expected: string): Uint8Array {
  if (!/^[0-9a-f]{64}$/.test(expected)) throw new Error("the build job's Worker digest is not a sha256; nothing uploaded");
  const bytes = new TextEncoder().encode(bundle);
  const got = sha256Hex(bytes);
  if (got !== expected) throw new Error(`the Worker module about to be sent (sha256 ${got}) is not the one the build jobs bundled (${expected}); nothing uploaded`);
  return bytes;
}

// Review round 2 of pull request 101, item 2: the binding types this deploy can keep and compare, each
// with the fields that name its target (the Durable Object class and namespace, the KV namespace, the
// bucket, the database, the service, the variable's text). A live binding of any other type is refused
// before the upload: it could be neither compared nor promised kept.
export const BINDING_TARGETS: Record<string, readonly string[]> = {
  secret_text: [],
  plain_text: ["text"],
  json: ["json"],
  durable_object_namespace: ["class_name", "namespace_id", "script_name", "environment"],
  kv_namespace: ["namespace_id"],
  r2_bucket: ["bucket_name", "jurisdiction"],
  d1: ["id", "database_id"],
  service: ["service", "environment", "entrypoint"],
  queue: ["queue_name"],
  analytics_engine: ["dataset"],
};

// The script's bindings as the API reads them now (settings): each one's name, type and target (the
// fields BINDING_TARGETS names for its type, as text; an unknown type keeps none, and is refused by
// bindingProblems).
export type LiveBinding = { name: string; type: string; class_name?: string; namespace_id?: string; target?: Record<string, string> };
export const targetOf = (b: Record<string, unknown>): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const k of BINDING_TARGETS[String(b.type)] ?? []) if (b[k] !== undefined && b[k] !== null) out[k] = typeof b[k] === "string" ? (b[k] as string) : JSON.stringify(b[k]);
  return out;
};
export async function liveBindings(cf: Cf, acct: string, name: string): Promise<LiveBinding[]> {
  const settings = await cf.get<{ bindings?: unknown }>(`/accounts/${acct}/workers/scripts/${name}/settings`);
  if (!Array.isArray(settings?.bindings)) throw new Error(`the Worker ${name}'s bindings could not be read; nothing uploaded`);
  return (settings.bindings as Record<string, unknown>[]).map((b) => {
    if (typeof b?.name !== "string" || typeof b?.type !== "string") throw new Error(`the Worker ${name} has a binding this can't read; nothing uploaded`);
    return {
      name: b.name,
      type: b.type,
      ...(typeof b.class_name === "string" ? { class_name: b.class_name } : {}),
      ...(typeof b.namespace_id === "string" ? { namespace_id: b.namespace_id } : {}),
      target: targetOf(b),
    };
  });
}

// Item 2 of review round 2: what refuses an upload before it is sent, beside a dropped binding: a live
// binding of a type this deploy can't keep and compare, and a name that would collide (two live
// bindings, or two the upload sends, under one name). A name sent with another type than the live one's
// is a collision too (droppedBindings names it). The problems, empty when it may go.
export function bindingProblems(live: LiveBinding[], meta: { bindings?: { type: string; name: string }[] }): string[] {
  const out: string[] = [];
  for (const b of live)
    if (!(b.type in BINDING_TARGETS)) out.push(`the Worker has the ${b.name} binding of type ${b.type}, which this deploy can't keep and compare (it keeps ${Object.keys(BINDING_TARGETS).join(", ")})`);
  const dup = (list: { name: string }[]) => [...new Set(list.map((b) => b.name).filter((n, i, all) => all.indexOf(n) !== i))];
  for (const n of dup(live)) out.push(`the Worker has more than one binding named ${n} (${live.filter((b) => b.name === n).map((b) => b.type).join(", ")}); the upload's names would collide`);
  for (const n of dup(meta.bindings ?? [])) out.push(`the upload would send more than one binding named ${n}`);
  return out;
}

// Item 1: an upload never drops a binding. Each binding the live script has must be in the upload's
// metadata by the same name and type (a Durable Object binding with the same class, so its namespace
// stays), or be kept as it is (keep_bindings names its type). The problems, empty when nothing would be
// lost.
export function droppedBindings(live: LiveBinding[], meta: { bindings?: { type: string; name: string; class_name?: string }[]; keep_bindings?: string[] }): string[] {
  const out: string[] = [];
  const sent = meta.bindings ?? [];
  const kept = new Set(meta.keep_bindings ?? []);
  for (const b of live) {
    const s = sent.find((x) => x.name === b.name);
    if (s) {
      if (s.type !== b.type) out.push(`the upload would turn the ${b.name} binding from ${b.type} into ${s.type}`);
      else if (b.type === "durable_object_namespace" && s.class_name !== b.class_name) out.push(`the upload would point the ${b.name} binding at the class ${s.class_name ?? "none"}, not ${b.class_name ?? "none"} (its namespace holds the store's data)`);
      continue;
    }
    if (kept.has(b.type)) continue;
    out.push(`the upload would drop the ${b.name} binding (${b.type})`);
  }
  return out;
}

// What the settings must read after the upload (item 2 of review round 2): each binding the script had
// and the upload didn't send, by name, type and its target as it was; each one the upload sent, by name,
// type and the target it sent (a Durable Object binding: its class, and the namespace it had, so the
// store's data stays where it is). Secrets by name and type only: their values can't be read back.
export function expectedBindings(before: LiveBinding[], sent: Record<string, unknown>[]): Required<Pick<LiveBinding, "name" | "type" | "target">>[] {
  const out: Required<Pick<LiveBinding, "name" | "type" | "target">>[] = [];
  for (const b of before) if (!sent.some((s) => s.name === b.name)) out.push({ name: b.name, type: b.type, target: b.target ?? {} });
  for (const s of sent) {
    const target = targetOf(s);
    const was = before.find((b) => b.name === s.name && b.type === s.type);
    if (s.type === "durable_object_namespace" && was?.target?.namespace_id) target.namespace_id = was.target.namespace_id;
    out.push({ name: String(s.name), type: String(s.type), target });
  }
  return out;
}
// The differences: a binding missing (no binding of that name and type), or one whose target moved.
export function bindingChanges(expected: Required<Pick<LiveBinding, "name" | "type" | "target">>[], after: LiveBinding[]): { missing: string[]; moved: string[] } {
  const missing = missingBindings(expected, after);
  const moved: string[] = [];
  for (const e of expected) {
    const a = after.find((x) => x.name === e.name && x.type === e.type);
    if (!a) continue;
    for (const [k, v] of Object.entries(e.target)) {
      const now = a.target?.[k];
      if (now !== v) moved.push(`${e.name} (${e.type}) ${k} ${v} to ${now ?? "none"}`);
    }
  }
  return { missing, moved };
}

// The real Worker, uploaded as a script and so deployed at 100% at once (item 1): its bytes checked
// against the build's digest, its metadata checked (no migrations: the live tag must already be the
// store's initial one), and every binding the live script has kept. The full metadata is sent as before:
// every binding, the owner's email as a secret, every other binding type the live script has kept by
// keep_bindings (review round 2 of pull request 101, item 2: the live bindings, with their targets, read
// before the PUT; an unsupported type or a colliding name refused, nothing sent; after it, name, type
// and target compared). The other secrets' values are never re-sent: Cloudflare keeps them from the
// deployed script.
export async function uploadWorker(
  cf: Cf,
  acct: string,
  name: string,
  bytes: Uint8Array,
  expected: string,
  cfg: WorkerConfig,
  plain: Record<string, string>,
  secrets: Record<string, string>,
  live: LiveWorker,
): Promise<void> {
  pinnedScript(name);
  if (sha256Hex(bytes) !== expected) throw new Error(`the Worker module about to be sent is not the one the build jobs bundled (${expected}); nothing uploaded`);
  const missing = classProblems(new TextDecoder().decode(bytes), cfg);
  if (missing.length) throw new Error(missing.join("; "));
  if (!live.exists) throw new Error(`the Worker ${name} is not there; the app's code goes only onto a script that exists (a first deploy makes the placeholder first)`);
  const bad = migrationProblem(cfg, live);
  if (bad) throw new Error(bad);
  const before = await liveBindings(cf, acct, name);
  const meta = workerMetadata(cfg, plain, live, secrets, before);
  const problems = [...metadataProblems(meta, cfg, live), ...bindingProblems(before, meta), ...droppedBindings(before, meta)];
  if (problems.length) throw new Error(`the Worker's upload is refused before it is sent: ${problems.join("; ")}`);
  await putScript(cf, acct, name, meta, bytes);
  // Read back: every secret and binding the script had, and every one the upload sent, must be there by
  // name and type, and each binding's target as it was (or as sent); anything else fails the run by name.
  const after = await liveBindings(cf, acct, name);
  const { missing: lost, moved } = bindingChanges(expectedBindings(before, meta.bindings), after);
  if (lost.length) throw new Error(`after the upload the Worker ${name} is missing ${lost.join(", ")}; a secret or binding set outside the pipeline was dropped`);
  if (moved.length) throw new Error(`after the upload the Worker ${name}'s bindings point elsewhere: ${moved.join("; ")}`);
}

// The expected bindings not in the script's settings after an upload, each named with its type.
export function missingBindings(expected: { name: string; type: string }[], after: { name: string; type: string }[]): string[] {
  const out: string[] = [];
  for (const b of expected) {
    const label = `${b.name} (${b.type})`;
    if (!after.some((x) => x.name === b.name && x.type === b.type) && !out.includes(label)) out.push(label);
  }
  return out;
}

// Every version of a script the API lists, with each one's alias when it has one (an empty list for a
// script that isn't there). Read only: the smoke test probes each one's URL. A list this can't read
// throws.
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

// Item 3: before each upload, every run, the script's workers.dev and preview URLs set off and read back
// off; and no other way in for previews: no Workers custom domain serves the script, and no route on the
// zone names it but its one pattern.
export async function workersDevOff(cf: Cf, acct: string, name: string): Promise<void> {
  pinnedScript(name);
  await cf.post(`/accounts/${acct}/workers/scripts/${name}/subdomain`, { enabled: false, previews_enabled: false });
  const sub = await cf.get<{ enabled?: unknown; previews_enabled?: unknown }>(`/accounts/${acct}/workers/scripts/${name}/subdomain`);
  if (sub?.enabled !== false || sub?.previews_enabled !== false) throw new Error(`the Worker ${name}'s workers.dev or preview URLs did not read back off`);
}
export async function otherWaysIn(cf: Cf, acct: string, zone: string, name: string, pattern: string): Promise<string[]> {
  const out: string[] = [];
  for (const d of await cf.list<{ hostname?: string; service?: string }>(`/accounts/${acct}/workers/domains`))
    if (d.service === name) out.push(`the Workers custom domain ${d.hostname ?? "(unnamed)"} serves ${name} (and its previews); remove it by hand`);
  for (const r of await cf.list<{ pattern: string; script?: string }>(`/zones/${zone}/workers/routes`))
    if (r.script === name && r.pattern !== pattern) out.push(`the route ${r.pattern} also serves ${name} (and its previews); remove it by hand`);
  return out;
}
export async function scriptOff(cf: Cf, acct: string, zone: string, name: string, pattern: string): Promise<void> {
  await workersDevOff(cf, acct, name);
  const on = await entryPreviewsOff(cf, acct, zone, name);
  if (on.length) throw new Error(`nothing uploaded: ${on.join("; ")}`);
  const other = await otherWaysIn(cf, acct, zone, name, pattern);
  if (other.length) throw new Error(`nothing uploaded: ${other.join("; ")}`);
}

// Review round 1 of pull request 101, item 4: previews on every Workers custom-domain and route entry for
// the script, read; any preview setting an entry carries that isn't false is set off on that entry and
// read back. The problems, each naming the entry still reporting previews on, empty when none does.
export const PREVIEW_FIELDS = ["previews_enabled", "preview_urls", "previews"] as const;
export const previewsOn = (entry: Record<string, unknown>): string[] => PREVIEW_FIELDS.filter((k) => k in entry && entry[k] !== false && entry[k] !== null && entry[k] !== undefined);
type DomainEntry = { id?: string; hostname?: string; service?: string; zone_id?: string; environment?: string } & Record<string, unknown>;
type RouteEntry = { id: string; pattern: string; script?: string } & Record<string, unknown>;
export async function entryPreviewsOff(cf: Cf, acct: string, zone: string, name: string): Promise<string[]> {
  pinnedScript(name);
  const domains = async () => (await cf.list<DomainEntry>(`/accounts/${acct}/workers/domains`)).filter((d) => d.service === name);
  const routes = async () => (await cf.list<RouteEntry>(`/zones/${zone}/workers/routes`)).filter((r) => r.script === name);
  for (const d of await domains()) {
    const on = previewsOn(d);
    if (!on.length) continue;
    const off = Object.fromEntries(on.map((k) => [k, false]));
    await cf.put(`/accounts/${acct}/workers/domains`, { hostname: d.hostname, service: name, zone_id: d.zone_id, environment: d.environment ?? "production", ...off });
  }
  for (const r of await routes()) {
    const on = previewsOn(r);
    if (!on.length) continue;
    const off = Object.fromEntries(on.map((k) => [k, false]));
    await cf.put(`/zones/${zone}/workers/routes/${r.id}`, { pattern: r.pattern, script: name, ...off });
  }
  const out: string[] = [];
  for (const d of await domains()) for (const k of previewsOn(d)) out.push(`the Workers custom domain ${d.hostname ?? "(unnamed)"} for ${name} still reports ${k} ${JSON.stringify(d[k])} after it was set off`);
  for (const r of await routes()) for (const k of previewsOn(r)) out.push(`the route ${r.pattern} for ${name} still reports ${k} ${JSON.stringify(r[k])} after it was set off`);
  return out;
}

// The Worker's one route on the zone: made, or there already for this script; the same pattern on
// another script is refused. Read back after. Returns whether it made the route (and its id).
export async function ensureRoute(cf: Cf, zone: string, pattern: string, script: string): Promise<{ made: boolean; id: string; pattern: string; script: string }> {
  pinnedScript(script);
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

// --- what is live -------------------------------------------------------------------------------

// Pages' live production deployment: the project's canonical one (null before the first, or before the
// project is there).
export async function liveProduction(cf: Cf, acct: string, project: string): Promise<string | null> {
  let p: { canonical_deployment?: { id?: unknown } | null };
  try {
    p = await cf.get(`/accounts/${acct}/pages/projects/${project}`);
  } catch (e) {
    if (e instanceof CfError && e.status === 404) return null;
    throw e;
  }
  const id = p?.canonical_deployment?.id;
  if (id === undefined || id === null) return null;
  if (typeof id !== "string" || !/^[0-9a-f-]{8,64}$/.test(id)) throw new Error("the Pages project's live deployment could not be read");
  return id;
}

// What was live before the deploy: the production deployment and the Worker's version. A failed deploy
// names both ids, so the owner can put them back with one tap in Cloudflare's dashboard while Cloudflare
// still keeps them.
export interface Kept {
  pages: string | null;
  worker: LiveWorker;
}

// The tag a run's production deployment carries in its commit message, so it is traced to its run.
export const runTag = (run: string, attempt: string) => `surface-run-${run}-${attempt}`;
