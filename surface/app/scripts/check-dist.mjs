// After the web export: Pages needs dist/_headers to apply the content policy, and the policy
// must hold. Fails if dist/_headers is missing, if its Content-Security-Policy, parsed directive
// by directive, doesn't have script-src 'self' alone (no 'unsafe-inline', no 'unsafe-eval'),
// connect-src 'self', frame-ancestors 'none', form-action 'none', base-uri 'none' and object-src 'none', or if any .html file under dist has a <script>
// without a src (the policy allows no inline script). Seventh round: the artifact is synthetic only,
// so it fails too if any file under dist holds a snapshot (a snapshot.json, or a file carrying the
// signed snapshot's purpose): the build ships code and public settings, never record data.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

// The policy's directives: name to its list of sources.
export function parseCsp(value) {
  const out = new Map();
  for (const part of value.split(";")) {
    const [name, ...sources] = part.trim().split(/\s+/).filter(Boolean);
    if (name && !out.has(name.toLowerCase())) out.set(name.toLowerCase(), sources);
  }
  return out;
}

export function cspProblems(headersText) {
  const lines = headersText.split(/\r?\n/).filter((l) => /^\s+Content-Security-Policy:/i.test(l));
  if (!lines.length) return ["dist/_headers has no Content-Security-Policy line"];
  const problems = [];
  for (const line of lines) {
    const csp = parseCsp(line.replace(/^\s+Content-Security-Policy:\s*/i, ""));
    const exactly = (name, want) => {
      const got = csp.get(name);
      if (!got) problems.push(`the content policy has no ${name}`);
      else if (got.length !== 1 || got[0] !== want) problems.push(`${name} must be ${want} alone, not: ${got.join(" ")}`);
    };
    exactly("script-src", "'self'");
    exactly("connect-src", "'self'");
    exactly("frame-ancestors", "'none'");
    // Review round 1 of pull request 97, item 4: no form may post anywhere, no <base> may move the
    // page's relative links, and no plugin object may load.
    exactly("form-action", "'none'");
    exactly("base-uri", "'none'");
    exactly("object-src", "'none'");
    for (const [name, sources] of csp)
      for (const bad of ["'unsafe-inline'", "'unsafe-eval'"])
        if (name.startsWith("script-src") && sources.includes(bad)) problems.push(`${name} allows ${bad}`);
  }
  return problems;
}

export function inlineScripts(html) {
  return (html.match(/<script\b[^>]*>/gi) ?? []).filter((tag) => !/\ssrc\s*=/i.test(tag));
}

// Files under dist that look like a snapshot: named snapshot.json, or holding the purpose string
// with a signature field beside it.
export function snapshotFiles(dir) {
  const all = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? all(join(d, e.name)) : [join(d, e.name)]));
  return all(dir).filter((f) => {
    if (/(^|\/)snapshot\.json$/i.test(f)) return true;
    const text = readFileSync(f, "latin1");
    return text.includes('"purpose":"in-motion-snapshot"') || (text.includes('"in-motion-snapshot"') && /"sig"\s*:/.test(text));
  });
}

function htmlFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? htmlFiles(join(dir, e.name)) : /\.html?$/i.test(e.name) ? [join(dir, e.name)] : [],
  );
}

if (import.meta.main) {
  const dist = join(import.meta.dirname, "..", "dist");
  const problems = [];
  const headers = join(dist, "_headers");
  if (!existsSync(headers)) problems.push("dist/_headers is missing");
  else problems.push(...cspProblems(readFileSync(headers, "utf8")));
  const files = existsSync(dist) ? htmlFiles(dist) : [];
  if (!files.length) problems.push("dist has no .html file");
  for (const file of files)
    for (const tag of inlineScripts(readFileSync(file, "utf8")))
      problems.push(`dist/${relative(dist, file)} has an inline script: ${tag}`);
  if (existsSync(dist))
    for (const file of snapshotFiles(dist)) problems.push(`dist/${relative(dist, file)} holds a snapshot; the build artifact is synthetic only`);
  if (problems.length) {
    for (const p of problems) console.error("dist check: " + p);
    process.exit(1);
  }
  console.log(`dist check: ${files.length} .html file(s) with no inline script; _headers' content policy holds; no snapshot in dist`);
}
