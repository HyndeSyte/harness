// The surface feed (Cain 0.21.0; feed/core.ts, feed/side.ts, feed/main.ts): its rules, and the whole loop
// on a local stand-in record, a stand-in exporter that logs each call (a put is the only network) and a
// stand-in Worker. The real exporter's unattended mode is tested in surface/export/unattended.test.ts, and
// the probes against the real Worker in surface/worker/workerd/suite.workerd.ts. Invented values only.
import { describe, expect, test } from "bun:test";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { generateKeyPairSync, verify } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as C from "../rootfs/opt/cain/feed/core.ts";
import { keyIdOf, probe, probeBody, readNoFollow } from "../rootfs/opt/cain/feed/side.ts";
import { makeFeed, readOptions, takeLock, type Env } from "../rootfs/opt/cain/feed/main.ts";
import { signedBytes } from "../rootfs/opt/cain/surface/shared/canonical.ts";

const OPT = join(import.meta.dir, "..", "rootfs", "opt", "cain");
const sh = (cwd: string, ...a: string[]) => {
  const p = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-C", cwd, ...a], { stdout: "pipe", stderr: "pipe" });
  if (p.exitCode !== 0) throw new Error(`git ${a.join(" ")}: ${p.stderr}`);
  return p.stdout.toString().trim();
};
const pem = () => generateKeyPairSync("ed25519").privateKey.export({ format: "pem", type: "pkcs8" }).toString();
const worker = (status: number, error: string) => new Response(JSON.stringify({ error }), { status });

describe("the rules", () => {
  test("a probe passes only on the Worker's own answer; Access and anything ambiguous are unknown", () => {
    const fresh = C.answerOf(400, JSON.stringify({ error: "made_at is more than 24 hours old; export again" }));
    expect(C.verdict("fresh", fresh)).toBe("pass");
    expect(C.verdict("refused", C.answerOf(403, JSON.stringify({ error: `${C.SIGNATURE} (or more)` })))).toBe("pass");
    expect(C.verdict("refused", fresh)).toBe("fail");
    const access = C.answerOf(403, "<html>Forbidden</html>");
    expect(access.from).toBe("access");
    expect(C.verdict("fresh", access)).toBe("unknown");
    expect(C.answerOf(302, "").from).toBe("access");
    for (const a of [C.answerOf(403, "[]"), C.answerOf(500, "{}"), C.answerOf(200, "{}")]) expect(C.verdict("fresh", a)).toBe("unknown");
    expect(C.answerOf(200, JSON.stringify({ stored: "t", id: "x" })).stored).toBe(true);
  });
  test("the jump rule at its edges, and an empty list", () => {
    const c = (left: number, up = 10) => ({ rowsIn: left + up, term: left, word: 0, other: 0, up });
    expect([C.gate(c(4), 0), C.gate(c(5), 0), C.gate(c(11), 6), C.gate(c(12), 6)]).toEqual(["ok", "jump", "ok", "jump"]);
    expect(C.gate(c(0, 0), 0)).toBe("empty");
    expect(C.gate({ rowsIn: 0, term: 0, word: 0, other: 0, up: 0 }, 0)).toBe("empty");
    expect(C.countsOf("unattended: 9 in, 1 term, 2 word, 0 other, 5 up.")).toBeNull();
    expect(C.countsOf("x\nunattended: 8 in, 1 term, 2 word, 0 other, 5 up.\n")).toEqual({ rowsIn: 8, term: 1, word: 2, other: 0, up: 5 });
  });
  test("proposed terms: plain words added once; a pattern-like term, a huge file and a NUL byte refused", () => {
    expect(C.proposedTerms("Pinecrest\npinecrest\nre:surprise\\w*\nallow: zorblat\nOld Mill Road\n", new Set(["juniper"]))).toEqual({ add: ["Pinecrest", "Old Mill Road"], bad: [3, 4] });
    expect(C.proposedTerms("Juniper\n", new Set(["juniper"])).add).toEqual([]);
    expect(C.proposedTerms("Pine\0crest\n", new Set()).add).toEqual([]);
    expect(C.proposedTerms("Pinecrest\n".repeat(5000), new Set())).toEqual({ add: [], bad: [0] });
    expect(C.proposedTerms("a".repeat(60), new Set()).bad).toEqual([1]);
  });
  test("the rotation's clocks: Phase B daily, 25 hours to stand, the setup and expiry alarms", () => {
    const b = { at: 0, key: "k", opts: "o", pass: true, b0: {} as C.Probe, b1: {} as C.Probe };
    expect(C.bStands({ b }, "k", "o", 25 * C.HOUR - 1)).toBe(true);
    expect(C.bStands({ b }, "k", "o", 25 * C.HOUR)).toBe(false);
    expect(C.bStands({ b }, "k", "other", 1)).toBe(false);
    expect([C.bDue({ b }, "k", "o", C.DAY - 1), C.bDue({ b }, "k", "o", C.DAY), C.bDue({ b: { ...b, pass: false } }, "k", "o", C.HOUR)]).toEqual([false, true, true]);
    const s = { firstStart: 0, optsOk: false, aPassed: false };
    expect(C.rotationAlarm(s, C.DAY - 1)).toBeNull();
    expect(C.rotationAlarm(s, C.DAY)).toMatch(/options/);
    expect(C.rotationAlarm({ ...s, optsOk: true, expires: "2030-01-01" }, C.DAY)).toMatch(/checked live/);
    const exp = Date.parse("2030-01-31T00:00:00Z");
    expect(C.rotationAlarm({ ...s, optsOk: true, aPassed: true, expires: "2030-01-31" }, exp - 30 * C.DAY - 1)).toBeNull();
    expect(C.rotationAlarm({ ...s, optsOk: true, aPassed: true, expires: "2030-01-31" }, exp - 30 * C.DAY)).toMatch(/expires/);
    expect([C.nextLook(0, true), C.nextLook(0, false)]).toEqual([C.MIN, 5 * C.MIN]);
  });
  test("options.json: one descriptor, no link, root's 0600 only", () => {
    const d = mkdtempSync(join(tmpdir(), "feed-opt-"));
    const f = join(d, "options.json");
    writeFileSync(f, JSON.stringify({ surface_access_client_id: "id-x", surface_access_client_secret: "s-x", surface_publisher_token: "t-x", surface_access_expires: "2030-01-01" }), { mode: 0o644 });
    const e = { options: f, rootUid: process.getuid!() } as Env;
    expect(readOptions(e).why).toMatch(/not /);
    chmodSync(f, 0o600);
    expect(readOptions(e).ok).toBe(true);
    expect(readOptions({ ...e, rootUid: process.getuid!() + 1 }).ok).toBe(false);
    symlinkSync(f, join(d, "link.json"));
    expect(readOptions({ ...e, options: join(d, "link.json") }).why).toMatch(/link/);
    expect(readNoFollow(f, 10)).toBe("too large");
  });
  test("the probe: a snapshot with no threads, 30 days back, signed by the key, the tokens in its headers only", async () => {
    const k = pem();
    let seen: { url: string; init: RequestInit } | null = null;
    const a = await probe(k, { id: "id-x", secret: "s-x", token: "t-x" }, (async (url: string, init: RequestInit) => ((seen = { url, init }), worker(400, C.TOO_OLD))) as never);
    expect(a).toEqual({ from: "worker", status: 400, error: C.TOO_OLD });
    expect(seen!.url).toBe(`https://${C.PUT_HOST}/snapshot`);
    const h = seen!.init.headers as Record<string, string>;
    expect([h["cf-access-client-id"], h["cf-access-client-secret"], h["x-surface-publisher"]]).toEqual(["id-x", "s-x", "t-x"]);
    const body = JSON.parse(String(seen!.init.body));
    expect(body.threads).toEqual([]);
    expect(Date.now() - Date.parse(body.made_at)).toBeGreaterThan(29 * C.DAY);
    expect(body.key_id).toBe(keyIdOf(k));
    const pub = (await import("node:crypto")).createPublicKey(k);
    expect(verify(null, signedBytes(body), pub, Buffer.from(body.sig, "base64"))).toBe(true);
    expect(JSON.parse(probeBody(k, Date.parse("2026-12-31T00:00:00Z"))).made_at).toBe("2026-12-01T00:00:00.000Z");
  });
  test("the image's exporter copy and key list are the repository's, byte for byte", () => {
    const src = join(import.meta.dir, "..", "..", "surface");
    const pairs = [["export/index.ts", "export/index.ts"], ["export/lib.ts", "export/lib.ts"], ["export/vocabulary.txt", "export/vocabulary.txt"],
      ["export/name-words.txt", "export/name-words.txt"], ["export/common-words.txt", "export/common-words.txt"], ["shared/canonical.ts", "shared/canonical.ts"],
      ["shared/snapshot.ts", "shared/snapshot.ts"], ["public-keys.txt", "public-keys.txt"]];
    for (const [a, b] of pairs) expect(readFileSync(join(OPT, "surface", b), "utf8")).toBe(readFileSync(join(src, a), "utf8"));
  });
  test("cain can't start the uploader: as-surface is root's alone", () => {
    const docker = readFileSync(join(import.meta.dir, "..", "Dockerfile"), "utf8");
    expect(docker).toContain("RUN chmod 0700 /opt/cain/as-surface");
    expect(docker).toMatch(/groupadd -g 1002 surface && useradd -u 1002 -g surface -d \S+ -M -s \/usr\/sbin\/nologin surface\n/);
    expect(docker).not.toMatch(/usermod|-G surface|sudo|doas/);
  });
});

// The rig: a record on a local bare remote, the vendored-copy stand-in (a git repo with the key list), the
// owner's files, the old key in a stand-in of the assistant's folder, the stand-in exporter and Worker.
function rig() {
  const R = mkdtempSync(join(tmpdir(), "feed-rig-"));
  const remote = join(R, "org.git"), work = join(R, "work"), surface = join(R, "surface"), cain = join(R, "cain");
  sh(R, "init", "-q", "--bare", "-b", "main", remote);
  sh(R, "clone", "-q", remote, work);
  const commit = (f: string, text: string) => { mkdirSync(join(work, f, ".."), { recursive: true }); writeFileSync(join(work, f), text); sh(work, "add", "-A"); sh(work, "commit", "-qm", f); sh(work, "push", "-q", "origin", "HEAD:main"); };
  commit("state/PENDING.md", "| ID |\n|--|\n| P1 |\n");
  for (const d of ["export", "shared"]) { mkdirSync(join(surface, d), { recursive: true }); writeFileSync(join(surface, d, "x.ts"), d); }
  const old = pem(), oldId = keyIdOf(old);
  const keys = (text: string) => { writeFileSync(join(surface, "public-keys.txt"), text); sh(surface, "add", "-A"); sh(surface, "commit", "-qm", "k"); };
  sh(R, "init", "-q", surface);
  keys(`${oldId}:b2xk\n`);
  mkdirSync(join(cain, "key"), { recursive: true });
  writeFileSync(join(cain, "key", "surface.key"), old);
  const policy = join(R, "policy");
  mkdirSync(policy);
  writeFileSync(join(policy, "private-terms.txt"), "Juniper\n");
  writeFileSync(join(policy, "exporter.json"), "{}\n");
  const opts = join(R, "options.json");
  writeFileSync(opts, JSON.stringify({ github_token: "gh-x", surface_access_client_id: "id-x", surface_access_client_secret: "secret-x", surface_publisher_token: "token-x", surface_access_expires: "2099-01-01" }), { mode: 0o600 });
  const calls = join(R, "calls"), ctl = join(R, "ctl.json"), notices = join(R, "notices");
  writeFileSync(join(R, "notice"), `#!/bin/sh\necho "$*" >> ${notices}\n`, { mode: 0o755 });
  // The stand-in exporter: keygen like the real one, a check that prints the control's counts and an
  // approval and runs its side effect, a put that only logs itself (it is the network).
  writeFileSync(join(R, "exporter.ts"), `import { appendFileSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { generateKeyPairSync, createHash } from "node:crypto";
const a = process.argv.slice(2), at = (f) => a[a.indexOf(f) + 1];
const c = existsSync(${JSON.stringify(ctl)}) ? JSON.parse(readFileSync(${JSON.stringify(ctl)}, "utf8")) : {};
appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ a, tokened: !!process.env.SURFACE_PUBLISHER_TOKEN }) + "\\n");
if (a.includes("--keygen")) {
  const k = generateKeyPairSync("ed25519"), raw = k.publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  writeFileSync(at("--keygen") + "/surface.key", k.privateKey.export({ format: "pem", type: "pkcs8" }), { mode: 0o600 });
  writeFileSync(at("--keygen") + "/surface.pub.entry", createHash("sha256").update(raw).digest("hex").slice(0, 16) + ":" + raw.toString("base64") + "\\n");
} else if (a.includes("--dry-run")) {
  writeFileSync(at("--report"), "PRIVATE words: " + (c.words ?? "none") + "\\n");
  if (c.touch) writeFileSync(c.touch, "Juniper\\nChanged\\n");
  const n = c.counts ?? [10, 1, 1, 0, 8];
  console.error("unattended: " + n[0] + " in, " + n[1] + " term, " + n[2] + " word, " + n[3] + " other, " + n[4] + " up.");
  console.error("--approved " + at("--report") + ".signed.json --approve " + "a".repeat(64));
  process.exit(c.check ?? 0);
} else process.exit(c.put ?? 0);
`);
  let now = Date.parse("2026-12-01T00:00:00Z");
  const worker_ = { active: new Set([oldId]) };
  const answer = (kid: string) => (worker_.active.has(kid) ? worker(400, C.TOO_OLD + "; export again") : worker(403, C.SIGNATURE));
  const e: Env = {
    feed: join(R, "feed"), policy, options: opts, surface, exporter: join(R, "exporter.ts"), side: join(OPT, "feed", "side.ts"), askpass: join(OPT, "feed", "askpass"),
    remote, oldKey: { path: join(cain, "key", "surface.key"), id: oldId }, pending: join(cain, "pending-terms.txt"), asSurface: [], asCain: [],
    notice: [join(R, "notice")], rootUid: process.getuid!(), surfaceIds: [process.getuid!(), process.getgid!()], gitExtra: ["-c", "protocol.file.allow=always"],
    now: () => now, fetch: (async (_u: string, init: RequestInit) => answer(JSON.parse(String(init.body)).key_id)) as never,
    probeNew: async () => { const k = readFileSync(join(R, "feed", "key", "surface.pub.entry"), "utf8").split(":")[0]; return C.answerOf((await answer(k)).status, await answer(k).text()); },
  };
  const lines = (f: string) => (existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").filter(Boolean) : []);
  const tick = async () => { now += 2 * C.MIN; return makeFeed(e).tick(); };
  const puts = () => lines(calls).map((l) => JSON.parse(l)).filter((x) => x.a.includes("--put"));
  return { R, e, commit, keys, oldId, cain, ctl: (o: object) => writeFileSync(ctl, JSON.stringify(o)), tick, puts, calls: () => lines(calls), notices: () => lines(notices),
    worker: worker_, advance: (ms: number) => (now += ms), entry: () => readFileSync(join(R, "feed", "key", "surface.pub.entry"), "utf8").trim() };
}
// Rotated as the owner and the key-list change do it: the feed's key alone active, the old one retired.
async function rotated() {
  const r = rig();
  expect(await r.tick()).toBe("the key list doesn't list the feed's key alone");
  r.keys(`${r.entry()}\n${r.oldId}:b2xk:retired\n`);
  r.worker.active = new Set([r.entry().split(":")[0]]);
  return r;
}
async function enabled() {
  const r = await rotated();
  expect(await r.tick()).toBe("dry run sent");
  const line = r.notices().find((n) => n.startsWith("tell surface-dryrun"))!;
  writeFileSync(join(r.e.feed, "enabled"), line.split(" ")[2] + "\n");
  expect(await r.tick()).toBe("uploaded");
  return r;
}

describe("the feed's loop", () => {
  test("first start: the key made once, the old key read and checked live, surface-ready; no probe passes before the key list", async () => {
    const r = rig();
    expect(await r.tick()).toBe("the key list doesn't list the feed's key alone");
    expect(existsSync(join(r.e.feed, "key", "surface.key"))).toBe(true);
    expect(statSync(join(r.e.feed)).mode & 0o777).toBe(0o711);
    expect(r.notices()).toContain("tell surface-ready old key checked live");
    const rot = JSON.parse(readFileSync(join(r.e.feed, "rotation.json"), "utf8"));
    expect(rot.a.answer).toEqual({ from: "worker", status: 400, error: C.TOO_OLD + "; export again" });
    expect(readFileSync(join(r.e.feed, "status.txt"), "utf8")).toContain(`key-list line ${r.entry()}; old material: checked live`);
    const made = r.calls().length;
    await r.tick();
    expect(r.calls().length).toBe(made);
    expect(r.puts().length).toBe(0);
  });
  test("rotated: a dry run line first, uploads only once the owner names it, then the very bytes checked; nothing more while nothing changed", async () => {
    const r = await enabled();
    const [put] = r.puts();
    expect(put.tokened).toBe(true);
    expect(put.a.slice(put.a.indexOf("--approved"))).toEqual(["--approved", join(r.e.feed, "key", "report.txt.signed.json"), "--approve", "a".repeat(64)]);
    expect(r.calls().filter((c) => !JSON.parse(c).a.includes("--keygen")).every((c) => !JSON.parse(c).tokened || JSON.parse(c).a.includes("--put"))).toBe(true);
    expect(readFileSync(join(r.e.feed, "left-out.txt"), "utf8")).toContain("PRIVATE");
    expect(r.notices()).toContain("clear surface");
    expect(await r.tick()).toBe("up to date");
    r.commit("README.md", "not read by the exporter");
    r.advance(2 * C.MIN);
    expect(await r.tick()).toBe("up to date");
    expect(r.puts().length).toBe(1);
  });
  test("a jump, an empty list, or a policy change while it is prepared sends nothing", async () => {
    for (const [ctl, why] of [[{ counts: [20, 10, 2, 0, 8] }, "held: rows left out jumped"], [{ counts: [3, 3, 0, 0, 0] }, "held: the list is empty"]] as const) {
      const r = await enabled();
      r.ctl(ctl);
      r.commit("state/PENDING.md", "| ID |\n|--|\n| P2 |\n");
      expect(await r.tick()).toBe(why);
      expect(r.puts().length).toBe(1);
      expect(r.notices().some((n) => n.startsWith(`tell ${why.includes("jump") ? "surface-dropped" : "surface-empty"}`))).toBe(true);
    }
    const r = await enabled();
    r.ctl({ touch: join(r.e.policy, "private-terms.txt") });
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P3 |\n");
    expect(await r.tick()).toBe("the policy changed while it was prepared");
    expect(r.puts().length).toBe(1);
  });
  test("added terms make an upload due with no record commit; bad lines are ignored and never appended", async () => {
    const r = await enabled();
    writeFileSync(r.e.pending, "Pinecrest\nre:secret.*\n");
    expect(await r.tick()).toBe("uploaded");
    expect(readFileSync(join(r.e.policy, "added-terms.txt"), "utf8")).toBe("Pinecrest\n");
    expect(readFileSync(join(r.e.feed, "run", "policy", "private-terms.txt"), "utf8")).toBe("Juniper\n\nPinecrest\n");
    // The owner's digest changing makes it due too, and asks for a new dry run first.
    writeFileSync(join(r.e.policy, "exporter.json"), '{"names": []}\n');
    expect(await r.tick()).toBe("dry run sent");
    expect(r.puts().length).toBe(2);
  });
  test("a failed upload raises surface-off with counts only and waits a day; a force push is one full upload", async () => {
    const r = await enabled();
    r.ctl({ put: 3, words: "zorblat" });
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P4 |\n");
    expect(await r.tick()).toBe("the upload failed");
    const off = r.notices().find((n) => n.startsWith("tell surface-off"))!;
    expect(off).toBe("tell surface-off the upload failed (exit 3), 10 rows in, 8 up");
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P5 |\n");
    expect(await r.tick()).toBe("waiting after a refusal");
    r.ctl({});
    r.advance(C.DAY);
    expect(await r.tick()).toBe("uploaded");
    const w = join(r.R, "work");
    sh(w, "reset", "-q", "--hard", "HEAD~1");
    writeFileSync(join(w, "state", "PENDING.md"), "| ID |\n|--|\n| P6 |\n");
    sh(w, "commit", "-qam", "rewritten");
    sh(w, "push", "-q", "-f", "origin", "HEAD:main");
    expect(await r.tick()).toBe("uploaded");
    expect(r.puts().at(-1).a).toContain("--history-reset");
  });
  test("Phase B again each day; a failure after uploads started stops them at once; a 200 to a probe alarms", async () => {
    const r = await enabled();
    r.worker.active = new Set([r.oldId, r.entry().split(":")[0]]);
    r.advance(C.DAY);
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P7 |\n");
    expect(await r.tick()).toBe("the rotation isn't proven");
    expect(r.notices()).toContain("tell surface-rotation the rotation check failed after uploads started");
    expect(r.puts().length).toBe(1);
    const s = rig();
    s.e.fetch = (async () => new Response(JSON.stringify({ stored: "t", id: "x" }), { status: 200 })) as never;
    await s.tick();
    expect(s.notices()).toContain("tell surface-rotation a probe was answered 200");
  });
  test("setup stalls and a day without a fetch alarm from root", async () => {
    const r = rig();
    writeFileSync(r.e.options, "{}", { mode: 0o600 });
    expect(await r.tick()).toBe("the feed's options are not all set");
    r.advance(C.DAY);
    await r.tick();
    expect(r.notices()).toContain("tell surface-rotation the feed's options are not set");
    expect(r.notices()).toContain("tell surface-stale no fetch of the record for a day");
  });
  test("the lock: a holder killed with SIGKILL frees it", async () => {
    const d = mkdtempSync(join(tmpdir(), "feed-lock-"));
    const child = Bun.spawn([process.execPath, "-e", `const { takeLock } = await import(${JSON.stringify(join(OPT, "feed", "main.ts"))}); takeLock(${JSON.stringify(join(d, "l"))}); console.log("held"); await Bun.sleep(60000);`], { stdout: "pipe" });
    for await (const _ of child.stdout) break;
    expect(takeLock(join(d, "l"))).toBeNull();
    child.kill(9);
    await child.exited;
    expect(takeLock(join(d, "l"))).not.toBeNull();
  });
  test("root writes nothing under the assistant's tree", async () => {
    const r = rig();
    writeFileSync(r.e.pending, "Pinecrest\n");
    const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((x) => (x.isDirectory() ? walk(join(d, x.name)) : [`${join(d, x.name)} ${statSync(join(d, x.name)).mtimeMs}`]));
    const before = walk(r.cain);
    await r.tick();
    expect(walk(r.cain)).toEqual(before);
  });
});

test("the real exporter accepts the run copy and the policy the feed pins (a check, nothing sent)", async () => {
  const r = rig();
  r.e.surface = join(OPT, "surface");
  r.e.exporter = join(OPT, "surface", "export", "index.ts");
  const src = join(import.meta.dir, "..", "..", "surface", "export", "fixtures");
  writeFileSync(join(r.e.policy, "private-terms.txt"), readFileSync(join(src, "private-terms.txt")));
  writeFileSync(join(r.e.policy, "exporter.json"), readFileSync(join(src, "exporter.json")));
  r.commit("state/PENDING.md", readFileSync(join(src, "synthetic", "state", "PENDING.md"), "utf8"));
  const feed = makeFeed({ ...r.e, now: () => Date.now() });
  await feed.tick();
  const tip = sh(join(r.R, "work"), "rev-parse", "HEAD");
  feed.pin(tip, feed.digests()!);
  const c = feed.check();
  expect(c.code).toBe(0);
  expect(c.counts).toEqual({ rowsIn: 2, term: 0, word: 0, other: 0, up: 2 });
  expect(c.approval![1]).toMatch(/^[0-9a-f]{64}$/);
}, 30_000);

test("notice.sh: a feed alarm is sent once, marked only when his bot took it, and a stale status raises surface-off", () => {
  const dir = mkdtempSync(join(tmpdir(), "feed-notice-"));
  mkdirSync(join(dir, "opt"));
  writeFileSync(join(dir, "opt", "alert.sh"), `#!/bin/bash\n[ -e "${dir}/down" ] && exit 22\nprintf '%s\\n' "$1" >> "${dir}/sent"\n`, { mode: 0o755 });
  const env = { ...process.env, NOTICE_OPT: join(dir, "opt"), NOTICE_DATA: dir, NOTICE_OPTIONS: join(dir, "none.json"), NOTICE_PROBED: join(dir, "probed") };
  writeFileSync(join(dir, "probed"), `${Math.floor(Date.now() / 1000)} x\n`);
  const n = (...a: string[]) => Bun.spawnSync(["bash", join(OPT, "notice.sh"), ...a], { env }).exitCode;
  const sent = () => (existsSync(join(dir, "sent")) ? readFileSync(join(dir, "sent"), "utf8").trim().split("\n") : []);
  writeFileSync(join(dir, "down"), "");
  n("tell", "surface-off", "the check failed (exit 1)");
  expect(sent()).toEqual([]);
  Bun.spawnSync(["rm", join(dir, "down")]);
  n("tick");
  n("tell", "surface-off", "the check failed (exit 1)");
  expect(sent().length).toBe(1);
  expect(sent()[0]).toContain("(the check failed (exit 1))");
  mkdirSync(join(dir, "surface-feed"));
  writeFileSync(join(dir, "surface-feed", "status.txt"), "x\n");
  Bun.spawnSync(["touch", "-d", "20 minutes ago", join(dir, "surface-feed", "status.txt")]);
  n("tick");
  expect(sent().at(-1)).toContain("the feed stopped writing its status");
  expect(n("clear", "surface")).toBe(0);
});
