// Remakes surface/app/vendor and its manifest (surface/README.md, Deploy; review round 1 of pull request
// 97, item 5). Run by hand on a developer's machine, never in CI or the deploy, after
// `bun install --frozen-lockfile --ignore-scripts` in surface/app, and only in a pull request that says
// which packages moved:
//   bun surface/app/scripts/vendor.ts
// It bundles the web app (surface/app/web/entry.tsx) from node_modules with the same settings the
// trusted job uses, reads the build's own list of inputs and of each import's resolution, copies exactly
// those files (and each package's licence) into vendor/, keeps of each package's package.json only its name, version, module type and sideEffects (what bundling reads) and nothing else, and
// writes the manifest: every file's sha256, each package import's file, each package's version. Then it
// bundles again, the trusted way, from vendor/ alone, and fails unless that bundle reads exactly the
// same modules, byte for byte. A change to vendor/ is reviewed like code: the manifest's diff names every file.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, relative, resolve } from "node:path";
import { APP_DIR, bundleWeb, MACROS_OFF, resolveFile, VENDOR_DIR, VENDOR_MANIFEST, WEB_ENTRY, WEB_EXTS, webDefines, type VendorManifest } from "../../deploy/build";

const NM = join(APP_DIR, "node_modules");
// React Native's web implementation stands in for react-native, as Expo's web build does.
const ALIAS: Record<string, string> = { "react-native": "react-native-web" };
const SETTINGS = { keys: "", talkUrl: "" };

// A package nested in another's node_modules keeps its place, under _deps (vendor/ holds no folder
// named node_modules): react-native-web/node_modules/x is vendor/react-native-web/_deps/x.
const NESTED = "/_deps/";
const vendorPath = (nmRel: string) => nmRel.split("/node_modules/").join(NESTED);
const nmPath = (vRel: string) => vRel.split(NESTED).join("/node_modules/");
// The package a vendored file belongs to (its folder, a nested one included).
const pkgOf = (rel: string) => {
  const at = rel.lastIndexOf(NESTED);
  const head = at >= 0 ? rel.slice(0, at + NESTED.length) : "";
  const parts = rel.slice(head.length).split("/");
  return head + (parts[0].startsWith("@") ? `${parts[0]}/${parts[1]}` : parts[0]);
};

async function fromNodeModules() {
  const built = await Bun.build({
    entrypoints: [WEB_ENTRY],
    target: "browser",
    format: "esm",
    minify: true,
    metafile: true,
    define: webDefines(SETTINGS),
    // No macro runs at bundle time (review round 2 of pull request 97, item 7).
    ...MACROS_OFF,
    plugins: [
      {
        name: "vendor-scan",
        setup(b) {
          b.onResolve({ filter: /.*/ }, (a) => {
            if (a.kind === "entry-point-build") return undefined;
            if (a.path.startsWith("./") || a.path.startsWith("../")) {
              const p = resolveFile(resolve(dirname(a.importer), a.path), WEB_EXTS);
              return p ? { path: p } : undefined;
            }
            if (ALIAS[a.path]) return { path: Bun.resolveSync(ALIAS[a.path], dirname(a.importer)) };
            return undefined;
          });
        },
      },
    ],
  });
  if (!built.success) throw new Error(`the bundle from node_modules failed: ${built.logs.map(String).join("; ")}`);
  const meta: { inputs: Record<string, { imports: { path: string; original?: string }[] }> } = Reflect.get(built, "metafile");
  return { text: await built.outputs[0].text(), inputs: meta.inputs };
}

const { inputs } = await fromNodeModules();
const files = new Set<string>();
const map: Record<string, string> = {};
const toVendor = (p: string) => {
  const abs = resolve(process.cwd(), p);
  const rel = relative(NM, abs);
  if (rel.startsWith("..")) return null;
  return vendorPath(rel.split("\\").join("/"));
};
for (const [input, info] of Object.entries(inputs)) {
  const v = toVendor(input);
  if (v) files.add(v);
  for (const imp of info.imports) {
    const target = toVendor(imp.path);
    if (target) files.add(target);
    const spec = imp.original ?? "";
    if (!spec || spec.startsWith(".") || spec.startsWith("/")) continue;
    if (!target) throw new Error(`${spec} resolved outside node_modules (${imp.path})`);
    // The package's own entry file, as its resolution gives it (react/index.js, not the production
    // file Bun's build skips to): the vendored bundle then wraps each module exactly as this one did.
    let entry = target;
    try {
      const real = toVendor(Bun.resolveSync(ALIAS[spec] ?? spec, dirname(resolve(process.cwd(), input))));
      // Only an entry that itself loads the file the build chose (react/index.js requires
      // ./cjs/react.production.js): never another variant (a commonjs one for a browser module).
      if (real && real !== target && pkgOf(real) === pkgOf(target)) {
        const rel = "./" + relative(dirname(real), target);
        if (readFileSync(join(NM, ...nmPath(real).split("/")), "utf8").includes(`'${rel}'`) || readFileSync(join(NM, ...nmPath(real).split("/")), "utf8").includes(`"${rel}"`)) entry = real;
      }
    } catch {}
    if (entry !== target) files.add(entry);
    imp.path = entry;
    if (map[spec] && map[spec] !== entry) throw new Error(`${spec} resolves to two files (${map[spec]}, ${entry}); vendoring needs one`);
    map[spec] = entry;
  }
}
const packages: Record<string, string> = {};
for (const f of files) {
  const name = pkgOf(f);
  if (!packages[name]) {
    packages[name] = String(JSON.parse(readFileSync(join(NM, ...nmPath(name).split("/"), "package.json"), "utf8")).version);
    // The package.json too: Bun reads its sideEffects to drop unused modules, as it did from node_modules.
    files.add(`${name}/package.json`);
    for (const lic of readdirSync(join(NM, ...nmPath(name).split("/"))).filter((n) => /^(licen[cs]e|copying)/i.test(n))) files.add(`${name}/${lic}`);
  }
}
rmSync(VENDOR_DIR, { recursive: true, force: true });
const pinned: Record<string, string> = {};
for (const f of [...files].sort()) {
  const to = join(VENDOR_DIR, ...f.split("/"));
  mkdirSync(dirname(to), { recursive: true });
  const from = join(NM, ...nmPath(f).split("/"));
  if (f.endsWith("/package.json") && f === `${pkgOf(f)}/package.json`) {
    // Only what bundling reads from it: its name and version (for the record), its module type and its
    // sideEffects. No scripts, no dependencies, no exports map (imports resolve through the manifest).
    const pj = JSON.parse(readFileSync(from, "utf8")) as Record<string, unknown>;
    const keep: Record<string, unknown> = { name: pj.name, version: pj.version };
    for (const k of ["type", "sideEffects"]) if (k in pj) keep[k] = pj[k];
    writeFileSync(to, JSON.stringify(keep, null, 1) + "\n");
  } else cpSync(from, to, { dereference: true });
  pinned[f] = createHash("sha256").update(readFileSync(to)).digest("hex");
}
const manifest: VendorManifest = {
  packages: Object.fromEntries(Object.entries(packages).sort()),
  resolve: Object.fromEntries(Object.entries(map).sort()),
  files: pinned,
};
writeFileSync(VENDOR_MANIFEST, JSON.stringify(manifest, null, 1) + "\n");
// The bundle again, the trusted way, from vendor/ alone: it must read exactly the same modules, byte for
// byte (Bun wraps a module in node_modules a little differently, so the two scripts' bytes may differ;
// the modules may not), beside only the package entry files the manifest maps to.
const again = await bundleWeb(SETTINGS);
const hashOf = (p: string) => createHash("sha256").update(readFileSync(p)).digest("hex");
const want = new Map(Object.keys(inputs).filter((i) => toVendor(i)).map((i) => [toVendor(i)!, hashOf(resolve(process.cwd(), i))]));
const got = new Map(again.inputs.filter((i) => i.startsWith(VENDOR_DIR)).map((i) => [relative(VENDOR_DIR, i).split("\\").join("/"), hashOf(i)]));
const entries = new Set(Object.values(map));
const wrong = [...want].filter(([f, h]) => got.get(f) !== h).map(([f]) => `${f} (missing or other bytes)`);
wrong.push(...[...got.keys()].filter((f) => !want.has(f) && !entries.has(f)).map((f) => `${f} (read only from vendor/)`));
if (wrong.length) {
  console.error(`vendor: the bundle from vendor/ doesn't read the same modules as the one from node_modules: ${wrong.join(", ")}`);
  process.exit(1);
}
console.log(`vendor: ${Object.keys(packages).length} packages, ${files.size} files, ${Object.keys(map).length} package imports; the bundle from vendor/ reads the same ${want.size} modules, byte for byte`);
