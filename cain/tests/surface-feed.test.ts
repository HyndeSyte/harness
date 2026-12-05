// The surface feed (Cain 0.21.0; feed/core.ts, feed/side.ts, feed/main.ts): its rules, and the whole loop
// on a local stand-in record, a stand-in exporter that logs each call (a put is the only network) and a
// stand-in Worker. The real exporter's unattended mode is tested in surface/export/unattended.test.ts, and
// the probes against the real Worker in surface/worker/workerd/suite.workerd.ts. Invented values only.
import { describe, expect, test } from "bun:test";
import { appendFileSync, chmodSync, renameSync, rmSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { generateKeyPairSync, verify } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as C from "../rootfs/opt/cain/feed/core.ts";
import { keyIdOf, probe, probeBody, readNoFollow } from "../rootfs/opt/cain/feed/side.ts";
import { makeFeed, readOptions, resetLockLib, spawnAs, takeLock, treeHash, type Env } from "../rootfs/opt/cain/feed/main.ts";
import { UP_HOME } from "../rootfs/opt/cain/feed/side.ts";
import { signedBytes, wellFormed } from "../rootfs/opt/cain/surface/shared/canonical.ts";
import { EXIT_DRY_REFUSED } from "../rootfs/opt/cain/surface/export/index.ts";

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
    const c = (left: number, up = 10) => ({ rowsIn: left + up, term: left, word: 0, other: 0, up, vocab: 0, allow: 0 });
    expect([C.gate(c(4), 0, [], [], 0), C.gate(c(5), 0, [], [], 0), C.gate(c(11), 6, [], [], 0), C.gate(c(12), 6, [], [], 0)]).toEqual(["ok", "jump", "ok", "jump"]);
    expect(C.gate(c(0, 0), 0, [], [], 0)).toBe("empty");
    expect(C.gate({ rowsIn: 0, term: 0, word: 0, other: 0, up: 0, vocab: 0, allow: 0 }, 0, [], [], 0)).toBe("empty");
    expect(C.countsOf("unattended: 9 in, 1 term, 2 word, 0 other, 5 up, 0 by the vocabulary, 0 by the allow list.")).toBeNull();
    expect(C.countsOf("unattended: 8 in, 1 term, 2 word, 0 other, 5 up, 6 by the vocabulary, 0 by the allow list.")).toBeNull();
    expect(C.countsOf("unattended: 8 in, 1 term, 2 word, 0 other, 5 up, 2 by the vocabulary.")).toBeNull();
    expect(C.countsOf("x\nunattended: 8 in, 1 term, 2 word, 0 other, 5 up, 2 by the vocabulary, 3 by the allow list.\n"))
      .toEqual({ rowsIn: 8, term: 1, word: 2, other: 0, up: 5, vocab: 2, allow: 3 });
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
  test("the probe: a snapshot with no items, 30 days back, signed by the key, the tokens in its headers only", async () => {
    const k = pem();
    let seen: { url: string; init: RequestInit } | null = null;
    const a = await probe(k, { id: "id-x", secret: "s-x", token: "t-x" }, (async (url: string, init: RequestInit) => ((seen = { url, init }), worker(400, C.TOO_OLD))) as never);
    expect(a).toEqual({ from: "worker", status: 400, error: C.TOO_OLD });
    expect(seen!.url).toBe(`https://${C.PUT_HOST}/snapshot`);
    const h = seen!.init.headers as Record<string, string>;
    expect([h["cf-access-client-id"], h["cf-access-client-secret"], h["x-surface-publisher"]]).toEqual(["id-x", "s-x", "t-x"]);
    const body = JSON.parse(String(seen!.init.body));
    expect(wellFormed(body)).toBe(true);
    expect([body.version, body.items, body.themes.map((t: { count: number }) => t.count), body.unwritten_rows]).toEqual([4, [], [0, 0, 0, 0, 0, 0], 0]);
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
      ["shared/snapshot.ts", "shared/snapshot.ts"], ["shared/v4.ts", "shared/v4.ts"], ["public-keys.txt", "public-keys.txt"]];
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
appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ a, tokened: !!process.env.SURFACE_PUBLISHER_TOKEN, home: process.env.HOME, tmp: process.env.TMPDIR }) + "\\n");
if (a.includes("--keygen")) {
  const k = generateKeyPairSync("ed25519"), raw = k.publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  writeFileSync(at("--keygen") + "/surface.key", k.privateKey.export({ format: "pem", type: "pkcs8" }), { mode: 0o600 });
  writeFileSync(at("--keygen") + "/surface.pub.entry", createHash("sha256").update(raw).digest("hex").slice(0, 16) + ":" + raw.toString("base64") + "\\n");
} else if (a.includes("--dry-run")) {
  writeFileSync(at("--report"), "PRIVATE words: " + (c.words ?? "none") + "\\n" + (c.prints === null ? "" : ${JSON.stringify(C.ROW_PRINTS)} + (c.prints ?? []).join(" ") + "\\n"));
  if (c.touch) writeFileSync(c.touch, "Juniper\\nChanged\\n");
  const n = c.counts ?? [10, 1, 1, 0, 8];
  if (!c.noCounts) console.error("unattended: " + n[0] + " in, " + n[1] + " term, " + n[2] + " word, " + n[3] + " other, " + n[4] + " up, " + (n[5] ?? 0) + " by the vocabulary, " + (n[6] ?? 0) + " by the allow list.");
  if (!c.noApproval) console.error("--approved " + at("--report") + ".signed.json --approve " + "a".repeat(64));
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
    // A good upload clears the failure groups every time (round 2, point 8); surface-ready (information) stays.
    expect(r.notices().at(-1)).toBe("clear surface");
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
    expect(readFileSync(join(r.e.feed, "run", "policy", "private-terms.txt"), "utf8")).toBe("Juniper\n");
    expect(readFileSync(join(r.e.feed, "run", "policy", "added-terms.txt"), "utf8")).toBe("Pinecrest\n");
    const put = r.puts().at(-1).a;
    expect(put[put.indexOf("--added-terms") + 1]).toBe(join(r.e.feed, "run", "policy", "added-terms.txt"));
    // The owner's digest changing makes it due too, and asks for a new dry run first.
    writeFileSync(join(r.e.policy, "exporter.json"), '{"names": []}\n');
    expect(await r.tick()).toBe("dry run sent");
    expect(r.puts().length).toBe(2);
  });
  test("a refused check is run again at the next record change, not a day later, and each refused record is told", async () => {
    const r = await enabled();
    r.ctl({ check: C.EXIT_REFUSED });
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P8 |\n");
    expect(await r.tick()).toBe("the check failed");
    // Nothing changed: no new check.
    r.advance(2 * C.MIN);
    expect(await r.tick()).toBe("waiting after a refusal");
    // Still refused after a change: checked again, and a refusal of this new record is told too (review round 2).
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P9 |\n");
    expect(await r.tick()).toBe("the check failed");
    expect(r.notices().filter((n) => n.startsWith("tell surface-off"))).toEqual(Array(2).fill("tell surface-off the check failed (exit 5), 10 rows in, 8 up; it waits for the next change to your list"));
    // The line fixed: the next change uploads at once, well inside the day.
    r.ctl({});
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P10 |\n");
    expect(await r.tick()).toBe("uploaded");
    expect(r.puts().length).toBe(2);
  });
  test("no wait is a day: the backoff tops out at an hour, and a wait saved by an older version never holds", async () => {
    expect([1, 2, 3, 4, 5, 9].map(C.retryBackoff)).toEqual([5, 10, 20, 40, 60, 60].map((m) => m * C.MIN));
    const r = await enabled();
    r.ctl({ put: 3 });
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P11 |\n");
    expect(await r.tick()).toBe("the upload failed");
    // As 0.25.5 and earlier saved it (Dec 5, 11:45): no kind, the key without the tip, meant to hold a day.
    const f = join(r.e.feed, "state.json"), st = JSON.parse(readFileSync(f, "utf8"));
    st.wait = { key: st.wait.key, at: st.wait.at };
    writeFileSync(f, JSON.stringify(st));
    r.ctl({});
    expect(await r.tick()).toBe("uploaded");
  });
  test("a failed upload raises surface-off with counts only and retries in minutes, backing off; a force push is one full upload", async () => {
    const r = await enabled();
    r.ctl({ put: 3, words: "zorblat" });
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P4 |\n");
    expect(await r.tick()).toBe("the upload failed");
    const off = r.notices().find((n) => n.startsWith("tell surface-off"))!;
    expect(off).toBe("tell surface-off the upload failed (exit 3), 10 rows in, 8 up");
    // A new commit doesn't hammer a site that is down: it waits out the backoff (5 minutes, then 10).
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P5 |\n");
    expect(await r.tick()).toBe("the last try failed; it retries soon");
    r.advance(3 * C.MIN);
    expect(await r.tick()).toBe("the upload failed");
    r.advance(4 * C.MIN);
    expect(await r.tick()).toBe("the last try failed; it retries soon");
    expect(r.notices().filter((n) => n.startsWith("tell surface-off")).length).toBe(1);
    r.ctl({});
    r.advance(4 * C.MIN);
    expect(await r.tick()).toBe("uploaded");
    expect(r.notices().at(-1)).toBe("clear surface");
    // A good upload clears the wait, so the next failure's backoff starts again at 5 minutes.
    expect(JSON.parse(readFileSync(join(r.e.feed, "state.json"), "utf8")).wait).toBeUndefined();
    const w = join(r.R, "work");
    sh(w, "reset", "-q", "--hard", "HEAD~1");
    writeFileSync(join(w, "state", "PENDING.md"), "| ID |\n|--|\n| P6 |\n");
    sh(w, "commit", "-qam", "rewritten");
    sh(w, "push", "-q", "-f", "origin", "HEAD:main");
    expect(await r.tick()).toBe("uploaded");
    expect(r.puts().at(-1).a).toContain("--history-reset");
    // Point 5: the check before that put ran with the same flag, so the approved bytes are the bytes put.
    const checks = r.calls().map((l) => JSON.parse(l)).filter((x) => x.a.includes("--dry-run"));
    expect(checks.at(-1).a).toContain("--history-reset");
    expect(checks.at(-2).a).not.toContain("--history-reset");
  });
  // Cain 0.26.1, review round 1.
  const stateOf = (r: { e: Env }) => JSON.parse(readFileSync(join(r.e.feed, "state.json"), "utf8"));
  const setState = (r: { e: Env }, f: (st: Record<string, any>) => void) => { const st = stateOf(r); f(st); writeFileSync(join(r.e.feed, "state.json"), JSON.stringify(st)); };
  test("a check that crashed or timed out retries on the backoff and uploads with no record or policy change", async () => {
    const r = await enabled();
    r.ctl({ check: 99 });
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P12 |\n");
    expect(await r.tick()).toBe("the check failed");
    expect(stateOf(r).wait.kind).toBe("retry");
    expect(await r.tick()).toBe("the last try failed; it retries soon");
    r.advance(4 * C.MIN);
    expect(await r.tick()).toBe("the check failed");
    expect(stateOf(r).wait.n).toBe(2);
    r.ctl({});
    r.advance(9 * C.MIN);
    expect(await r.tick()).toBe("uploaded");
    // Each try ran a fresh check, so the put carries an approval from the check just before it.
    const calls = r.calls().map((l) => JSON.parse(l)), last = calls.at(-1), before = calls.at(-2);
    expect(last.a).toContain("--put");
    expect(before.a).toContain("--dry-run");
    expect(r.notices().filter((n) => n.startsWith("tell surface-off"))).toEqual(["tell surface-off the check failed (exit 99), 10 rows in, 8 up; it retries soon"]);
  });
  test("a refusal still waits more than a day later on the same record, and a new commit checks again", async () => {
    const r = await enabled();
    r.ctl({ check: C.EXIT_REFUSED });
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P13 |\n");
    expect(await r.tick()).toBe("the check failed");
    expect(stateOf(r).wait.kind).toBe("change");
    r.advance(C.DAY + C.HOUR);
    expect(await r.tick()).toBe("waiting after a refusal");
    r.ctl({});
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P14 |\n");
    expect(await r.tick()).toBe("uploaded");
  });
  test("a wait saved by 0.25.4 or 0.25.5 (the tip in its key, no kind) doesn't hold after install", async () => {
    const r = await enabled();
    r.ctl({ check: C.EXIT_REFUSED });
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P15 |\n");
    expect(await r.tick()).toBe("the check failed");
    setState(r, (st) => { st.wait = { key: st.wait.key, at: st.wait.at }; });
    r.ctl({});
    expect(await r.tick()).toBe("uploaded");
  });
  test("one site outage is one surface-off notice, however its row counts drift between hourly tries", async () => {
    const r = await enabled();
    r.ctl({ put: 3 });
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P16 |\n");
    expect(await r.tick()).toBe("the upload failed");
    for (let i = 1; i <= 6; i++) {
      r.ctl({ put: 3, counts: [10 + i, 1, 1, 0, 8 + i] });
      r.commit("state/PENDING.md", `| ID |\n|--|\n| P16 |\n| P${20 + i} |\n`);
      r.advance(C.HOUR);
      expect(await r.tick()).toBe("the upload failed");
    }
    expect(r.notices().filter((n) => n.startsWith("tell surface-off"))).toEqual(["tell surface-off the upload failed (exit 3), 10 rows in, 8 up"]);
    // Another cause is another notice.
    r.ctl({ check: 99 });
    r.advance(C.HOUR);
    expect(await r.tick()).toBe("the check failed");
    expect(r.notices().filter((n) => n.startsWith("tell surface-off")).length).toBe(2);
  });
  // Cain 0.26.1, review round 2.
  const offs = (r: { notices: () => string[] }) => r.notices().filter((n) => n.startsWith("tell surface-off"));
  test("point 2: a refusal is only the exporter's own; exit 1 with nothing, exit 0 with no approval, and a crash after counts retry", async () => {
    expect(C.EXIT_REFUSED).toBe(EXIT_DRY_REFUSED);
    for (const [ctl, code] of [[{ check: 1, noCounts: true, prints: null, words: "" }, 1], [{ noApproval: true }, 0], [{ check: 1 }, 1]] as const) {
      const r = await enabled();
      r.ctl(ctl);
      r.commit("state/PENDING.md", "| ID |\n|--|\n| P30 |\n");
      expect(await r.tick()).toBe("the check failed");
      expect(stateOf(r).wait.kind).toBe("retry");
      expect(offs(r).at(-1)).toEndWith(`; it retries soon`);
      expect(offs(r).at(-1)).toStartWith(`tell surface-off the check failed (exit ${code})`);
      // Fixed with no change to the record: the retry uploads.
      r.ctl({});
      r.advance(5 * C.MIN);
      expect(await r.tick()).toBe("uploaded");
    }
    // The exporter's own refusal waits for the record's next change.
    const r = await enabled();
    r.ctl({ check: C.EXIT_REFUSED });
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P31 |\n");
    expect(await r.tick()).toBe("the check failed");
    expect(stateOf(r).wait.kind).toBe("change");
    r.ctl({});
    r.advance(C.HOUR);
    expect(await r.tick()).toBe("waiting after a refusal");
  });
  test("point 1: the notice's key and text carry the outcome, so a refusal after retries is told, and retries after a refusal", async () => {
    // At the same exit code, retrying and refused are two keys and two texts.
    const a = C.checkNotice(1, null, false, "t1"), b = C.checkNotice(1, null, true, "t1");
    expect(a.same).not.toBe(b.same);
    expect(a.cause).toBe("the check failed (exit 1); it retries soon");
    expect(b.cause).toBe("the check failed (exit 1); it waits for the next change to your list");
    const r = await enabled();
    r.ctl({ check: 1 });
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P32 |\n");
    expect(await r.tick()).toBe("the check failed");
    r.advance(5 * C.MIN);
    r.ctl({ check: C.EXIT_REFUSED });
    expect(await r.tick()).toBe("the check failed");
    r.ctl({ check: 1 });
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P33 |\n");
    expect(await r.tick()).toBe("the check failed");
    expect(offs(r)).toEqual(["tell surface-off the check failed (exit 1), 10 rows in, 8 up; it retries soon",
      "tell surface-off the check failed (exit 5), 10 rows in, 8 up; it waits for the next change to your list",
      "tell surface-off the check failed (exit 1), 10 rows in, 8 up; it retries soon"]);
  });
  test("point 3: a refusal of a new record is told; the same record's refusal and hourly retries stay one notice", async () => {
    const r = await enabled();
    r.ctl({ check: C.EXIT_REFUSED });
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P34 |\n");
    expect(await r.tick()).toBe("the check failed");
    // The same record: the wait holds and nothing more is told, even with the wait gone (checked again, same tip).
    setState(r, (st) => { delete st.wait; });
    expect(await r.tick()).toBe("the check failed");
    expect(offs(r).length).toBe(1);
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P35 |\n");
    expect(await r.tick()).toBe("the check failed");
    expect(offs(r).length).toBe(2);
    // Crash retries, hourly, across new records and drifting counts: one notice.
    r.ctl({ check: 1 });
    for (let i = 0; i < 4; i++) {
      r.ctl({ check: 1, counts: [10 + i, 1, 1, 0, 8 + i] });
      r.commit("state/PENDING.md", `| ID |\n|--|\n| P${40 + i} |\n`);
      r.advance(C.HOUR);
      expect(await r.tick()).toBe("the check failed");
    }
    expect(offs(r).length).toBe(3);
  });
  test("point 3: a surface-off saved by an older version sends no duplicate notice after the upgrade", async () => {
    for (const [saved, ctl, kind] of [["the check failed (exit 1), 10 rows in, 8 up", { check: 1 }, "check"], ["the check failed (exit 1)", { check: 1 }, "check"],
      ["the check failed (exit 1), 9 rows in, 7 up", { check: C.EXIT_REFUSED }, "check"], ["the upload failed (exit 3), 9 rows in, 7 up", { put: 3 }, "upload"]] as const) {
      const r = await enabled();
      setState(r, (st) => { st.raised["surface-off"] = saved; });
      r.ctl(ctl);
      r.commit("state/PENDING.md", "| ID |\n|--|\n| P50 |\n");
      expect(await r.tick()).toBe(`the ${kind} failed`);
      expect(offs(r)).toEqual([]);
      expect(stateOf(r).raised["surface-off"]).not.toContain("legacy");
    }
    // Adopted once: the next change of outcome is told.
    const r = await enabled();
    setState(r, (st) => { st.raised["surface-off"] = "the check failed (exit 1), 10 rows in, 8 up"; });
    r.ctl({ check: 1 });
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P51 |\n");
    expect(await r.tick()).toBe("the check failed");
    r.ctl({ check: C.EXIT_REFUSED });
    r.advance(5 * C.MIN);
    expect(await r.tick()).toBe("the check failed");
    expect(offs(r)).toEqual(["tell surface-off the check failed (exit 5), 10 rows in, 8 up; it waits for the next change to your list"]);
    // Another kind's legacy value is left as it is.
    expect(C.legacyOff("the old key isn't live")).toBeUndefined();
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
  // Version 4 (Cain 0.25.0): the plain lines beside the open list; both rows go up through them, none by a word list.
  r.commit("state/surface.md", readFileSync(join(src, "synthetic", "state", "surface.md"), "utf8"));
  const feed = makeFeed({ ...r.e, now: () => Date.now() });
  await feed.tick();
  const tip = sh(join(r.R, "work"), "rev-parse", "HEAD");
  feed.pin(tip, feed.digests()!);
  const c = feed.check();
  expect(c.code).toBe(0);
  expect(c.counts).toEqual({ rowsIn: 2, term: 0, word: 0, other: 0, up: 2, vocab: 0, allow: 0 });
  // Cain 0.24.0 kept the allow-listed rows' digests; from version 4 no row is up through a list, so the
  // report's digests line is there and empty.
  expect(c.prints).toEqual([]);
  expect(c.approval![1]).toMatch(/^[0-9a-f]{64}$/);
}, 30_000);

test("notice.sh: a feed alarm is sent once, marked only when his bot took it, and a stale status raises surface-stopped", () => {
  const dir = mkdtempSync(join(tmpdir(), "feed-notice-"));
  mkdirSync(join(dir, "opt"));
  writeFileSync(join(dir, "opt", "alert.sh"), `#!/bin/bash\n[ -e "${dir}/down" ] && exit 22\nprintf '%s\\n' "$1" >> "${dir}/sent"\n`, { mode: 0o755 });
  const env = { ...process.env, NOTICE_OPT: join(dir, "opt"), NOTICE_DATA: dir, NOTICE_OPTIONS: join(dir, "none.json"), NOTICE_PROBED: join(dir, "probed"),
    NOTICE_BOOT: String(Math.floor(Date.now() / 1000)) };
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

// Round 1 of the feed's outside review: each point's test.
describe("round 1", () => {
  const n = (dir: string, extra: Record<string, string> = {}) => {
    mkdirSync(join(dir, "opt"), { recursive: true });
    writeFileSync(join(dir, "opt", "alert.sh"), `#!/bin/bash\nprintf '%s\\n' "$1" >> "${dir}/sent"\n`, { mode: 0o755 });
    writeFileSync(join(dir, "probed"), `${Math.floor(Date.now() / 1000)} x\n`);
    const env = { ...process.env, NOTICE_OPT: join(dir, "opt"), NOTICE_DATA: dir, NOTICE_OPTIONS: join(dir, "none.json"), NOTICE_PROBED: join(dir, "probed"), ...extra };
    return (...a: string[]) => Bun.spawnSync(["bash", join(OPT, "notice.sh"), ...a], { env }).exitCode;
  };
  const sent = (dir: string) => (existsSync(join(dir, "sent")) ? readFileSync(join(dir, "sent"), "utf8").trim().split("\n") : []);

  test("1: the added terms stay their own file; one too large, a link or gone holds uploads and alarms; a merge past the cap is refused", async () => {
    const r = await enabled();
    // The owner's file ends in a note: pinned byte for byte, the added terms beside it, never appended.
    const owner = "Juniper\n# notes, last\n# re:";
    writeFileSync(join(r.e.policy, "private-terms.txt"), owner);
    writeFileSync(r.e.pending, "Pinecrest\n");
    expect(await r.tick()).toBe("dry run sent");
    expect(readFileSync(join(r.e.feed, "run", "policy", "private-terms.txt"), "utf8")).toBe(owner);
    expect(readFileSync(join(r.e.feed, "run", "policy", "added-terms.txt"), "utf8")).toBe("Pinecrest\n");
    const added = join(r.e.policy, "added-terms.txt");
    // At the cap: a proposal that would pass it is refused, the file as it was.
    const full = "Pinecrest\n" + "Oak\n".repeat((C.ADDED_MAX - 14) / 4);
    writeFileSync(added, full);
    writeFileSync(r.e.pending, "Birchwood\n");
    await r.tick();
    expect(readFileSync(added, "utf8")).toBe(full);
    expect(readFileSync(join(r.e.feed, "status.txt"), "utf8")).toContain("would pass its cap");
    for (const [make, why] of [[() => writeFileSync(added, "Oak\n".repeat(C.ADDED_MAX / 4 + 1)), "too large"],
      [() => symlinkSync(join(r.e.policy, "exporter.json"), added), "missing or a link"], [() => {}, "missing or a link"]] as const) {
      rmSync(added, { force: true });
      make();
      const puts = r.puts().length;
      expect(await r.tick()).toBe(`held: the added terms file is ${why}`);
      expect(r.notices()).toContain(`tell surface-off the added terms file is ${why}`);
      expect(r.puts().length).toBe(puts);
      expect(existsSync(added) && !statSync(added).isFile()).toBe(false);
    }
  });

  test("2: a child as the assistant or as the uploader gets a minimal environment, never root's", async () => {
    const r = rig();
    const wrap = (name: string) => { const f = join(r.R, name); writeFileSync(f, `#!/bin/sh\nenv > ${f}.env\nexec "$@"\n`, { mode: 0o755 }); return f; };
    r.e.asCain = [wrap("as-cain")];
    r.e.asSurface = [wrap("as-surface")];
    process.env.SUPERVISOR_TOKEN = "sup-x";
    process.env.ROOT_ONLY = "root-x";
    try { await r.tick(); } finally { delete process.env.SUPERVISOR_TOKEN; delete process.env.ROOT_ONLY; }
    for (const f of ["as-cain", "as-surface"]) {
      const env = readFileSync(join(r.R, `${f}.env`), "utf8");
      expect(env).not.toContain("SUPERVISOR_TOKEN");
      expect(env).not.toContain("root-x");
      expect(env).toContain("PATH=/usr/local/bin:/usr/bin:/bin");
      const keys = env.trim().split("\n").map((l) => l.split("=")[0]).filter((k) => !["PWD", "SHLVL", "_", "OLDPWD"].includes(k));
      expect(keys.every((k) => ["PATH", "LANG", "SURFACE_KEY_DIR", "SURFACE_HOME", "SURFACE_EXPORTER"].includes(k))).toBe(true);
    }
    const t0 = Date.now();
    expect(spawnAs(["sleep", "5"], { timeout: 300 }).exitCode).not.toBe(0);
    expect(Date.now() - t0).toBeLessThan(3000);
  });

  test("3: each feed alarm its own group: raise A, then B, then A, and both stand", () => {
    const dir = mkdtempSync(join(tmpdir(), "feed-groups-"));
    const tell = n(dir);
    tell("tell", "surface-off", "a");
    tell("tell", "surface-empty", "b");
    tell("tell", "surface-off", "a");
    expect(sent(dir).length).toBe(2);
    expect(sent(dir)[0]).toContain("(a)");
    expect(sent(dir)[1]).toContain("(b)");
    const state = (g: string) => (existsSync(join(dir, "c1", "notice.d", g)) ? readFileSync(join(dir, "c1", "notice.d", g), "utf8") : "");
    expect(state("surfaceoff")).toContain("kind surface-off");
    expect(state("surfaceempty")).toContain("kind surface-empty");
    tell("tell", "surface-ready", "old key checked live");
    expect(tell("clear", "surface")).toBe(0);
    expect([state("surfaceoff"), state("surfaceempty")]).toEqual(["", ""]);
    expect(state("surfaceready")).toContain("kind surface-ready");
  });

  test("4: the code digest is the files' own bytes, no git", () => {
    const d = mkdtempSync(join(tmpdir(), "feed-tree-"));
    for (const x of ["export", "shared"]) { mkdirSync(join(d, x)); writeFileSync(join(d, x, "a.ts"), x); }
    const h = treeHash(d);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    writeFileSync(join(d, "export", "a.ts"), "changed");
    expect(treeHash(d)).not.toBe(h);
    symlinkSync(join(d, "shared", "a.ts"), join(d, "export", "b.ts"));
    expect(treeHash(d)).toBeNull();
    expect(treeHash(join(d, "none"))).toBeNull();
  });

  test("4: no flock, or a lock that can't be taken, is a hard stop: its status and surface-lock", async () => {
    resetLockLib();
    expect(() => takeLock(join(mkdtempSync(join(tmpdir(), "feed-l-")), "l"), ["libc.none.so"])).toThrow(/no flock/);
    resetLockLib();
    const r = rig();
    mkdirSync(r.e.feed, { recursive: true });
    symlinkSync(join(r.R, "elsewhere"), join(r.e.feed, ".lock"));
    const why = await r.tick();
    expect(why).toMatch(/^stopped: /);
    expect(r.notices()).toContain(`tell surface-lock ${why}`);
    expect(readFileSync(join(r.e.feed, "status.txt"), "utf8")).toContain(why);
  });

  test("4: notice.sh alarms on a status missing past the start's grace, not before", () => {
    const now = Math.floor(Date.now() / 1000);
    const fresh = mkdtempSync(join(tmpdir(), "feed-nostat-"));
    n(fresh, { NOTICE_BOOT: String(now - 60) })("tick");
    expect(sent(fresh)).toEqual([]);
    const old = mkdtempSync(join(tmpdir(), "feed-nostat-"));
    n(old, { NOTICE_BOOT: String(now - C.FEED_STALE_S - 60) })("tick");
    expect(sent(old).at(-1)).toContain("the feed has written no status since the App started");
  });

  test("4: a failed dry run runs again after its backoff, and at once on a relevant change", async () => {
    const r = await rotated();
    r.ctl({ check: 1 });
    expect(await r.tick()).toBe("dry run sent");
    expect(r.notices().at(-1)).toBe("tell surface-dryrun failed exit 1");
    expect(await r.tick()).toBe("the dry run failed; it runs again later");
    r.advance(C.HOUR);
    expect(await r.tick()).toBe("dry run sent");
    r.advance(C.HOUR);
    expect(await r.tick()).toBe("the dry run failed; it runs again later");
    r.ctl({});
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P9 |\n");
    expect(await r.tick()).toBe("dry run sent");
    expect(r.notices().at(-1)).toMatch(/^tell surface-dryrun [0-9a-f]{16} 10 1 1 8 0 0$/);
    expect(C.dryBackoff(1)).toBe(C.HOUR);
    expect(C.dryBackoff(10)).toBe(C.DAY);
  });

  test("4: a blocked prerequisite alarms after its grace and clears once it is met", async () => {
    const r = rig();
    expect(await r.tick()).toBe("the key list doesn't list the feed's key alone");
    r.advance(C.SETUP_GRACE);
    await r.tick();
    expect(r.notices()).toContain("tell surface-setup the key list doesn't list the feed's key alone");
    r.keys(`${r.entry()}\n${r.oldId}:b2xk:retired\n`);
    r.worker.active = new Set([r.entry().split(":")[0]]);
    expect(await r.tick()).toBe("dry run sent");
    expect(r.notices()).toContain("clear surfacesetup");
  });

  test("6: a rename out of the watched paths makes an upload due", async () => {
    const r = await enabled();
    r.commit("state/notes/n1.md", "a note\n");
    expect(await r.tick()).toBe("uploaded");
    const w = join(r.R, "work");
    mkdirSync(join(w, "archive"), { recursive: true });
    sh(w, "mv", "state/notes/n1.md", "archive/n1.md");
    sh(w, "commit", "-qm", "moved");
    sh(w, "push", "-q", "origin", "HEAD:main");
    expect(await r.tick()).toBe("uploaded");
  });

  test("7: the state is loaded afresh under the lock on each tick", async () => {
    const r = await enabled();
    const f = makeFeed(r.e);
    r.advance(2 * C.MIN);
    expect(await f.tick()).toBe("up to date");
    const st = JSON.parse(readFileSync(join(r.e.feed, "state.json"), "utf8"));
    delete st.last;
    writeFileSync(join(r.e.feed, "state.json"), JSON.stringify(st));
    r.advance(2 * C.MIN);
    expect(await f.tick()).toBe("uploaded");
  });

  test("8: surface-stale clears only once the copy's tip is GitHub's", async () => {
    const r = rig();
    await r.tick();
    const mirror = join(r.e.feed, "mirror");
    sh(mirror, "config", "remote.origin.url", join(r.R, "gone.git"));
    r.advance(C.DAY);
    await r.tick();
    expect(r.notices()).toContain("tell surface-stale no fetch of the record for a day");
    r.advance(10 * C.MIN);
    await r.tick();
    expect(r.notices()).not.toContain("clear surfacestale");
    sh(mirror, "config", "remote.origin.url", r.e.remote);
    r.advance(10 * C.MIN);
    await r.tick();
    expect(r.notices()).toContain("clear surfacestale");
  });

  test("9: the watchdog's threshold sits above the longest step and the minute between ticks", () => {
    expect(C.FEED_STALE_S * 1000).toBeGreaterThan(C.STEP_MS + C.MIN + 2 * 120_000);
    expect(readFileSync(join(OPT, "notice.sh"), "utf8")).toContain(`FEED_STALE_S=${C.FEED_STALE_S} `);
  });
});

// Round 2 of the feed's outside review: each point's test.
describe("round 2", () => {
  const home = (dir: string) => {
    mkdirSync(join(dir, "opt"), { recursive: true });
    writeFileSync(join(dir, "opt", "alert.sh"), `#!/bin/bash\nprintf '%s\\n' "$1" >> "${dir}/sent"\n`, { mode: 0o755 });
    writeFileSync(join(dir, "probed"), `${Math.floor(Date.now() / 1000)} x\n`);
    return { NOTICE_OPT: join(dir, "opt"), NOTICE_DATA: dir, NOTICE_OPTIONS: join(dir, "none.json"), NOTICE_PROBED: join(dir, "probed") };
  };
  const sent = (dir: string) => (existsSync(join(dir, "sent")) ? readFileSync(join(dir, "sent"), "utf8").trim().split("\n") : []);
  const state = (dir: string, g: string) => (existsSync(join(dir, "c1", "notice.d", g)) ? readFileSync(join(dir, "c1", "notice.d", g), "utf8") : "");

  test("1: a raised feed alarm is delivered through the real notice.sh, with its own variables and none of root's others", async () => {
    const r = rig();
    const dir = mkdtempSync(join(tmpdir(), "feed-real-notice-"));
    const vars = { ...home(dir), CHECKIN_TZ: "America/Chicago", RELAY_QUEUE: join(dir, "relay.queue"), SUPERVISOR_TOKEN: "sup-x", ROOT_ONLY: "root-x" };
    const wrap = join(r.R, "notice-wrap");
    writeFileSync(wrap, `#!/bin/sh\nenv > ${wrap}.env\nexec "$@"\n`, { mode: 0o755 });
    r.e.notice = [wrap, "bash", join(OPT, "notice.sh")];
    Object.assign(process.env, vars);
    try { await r.tick(); } finally { for (const k of Object.keys(vars)) delete process.env[k]; }
    expect(sent(dir).some((m) => m.includes("checked the site's old signing key live"))).toBe(true);
    expect(state(dir, "surfaceready")).toContain("kind surface-ready");
    expect(JSON.parse(readFileSync(join(r.e.feed, "state.json"), "utf8")).raised["surface-ready"]).toBe("old key checked live");
    const env = readFileSync(`${wrap}.env`, "utf8");
    for (const k of ["NOTICE_DATA", "NOTICE_OPT", "CHECKIN_TZ", "RELAY_QUEUE", "PATH"]) expect(env).toContain(`${k}=`);
    expect(env).not.toContain("SUPERVISOR_TOKEN");
    expect(env).not.toContain("root-x");
  });

  test("2: the watchdog has its own kind and group: it never replaces a feed failure, and clears once the status is fresh", () => {
    const dir = mkdtempSync(join(tmpdir(), "feed-wd-"));
    const env = { ...process.env, ...home(dir) };
    const n = (...a: string[]) => Bun.spawnSync(["bash", join(OPT, "notice.sh"), ...a], { env }).exitCode;
    n("tell", "surface-off", "the upload failed (exit 1)");
    mkdirSync(join(dir, "surface-feed"));
    const fs = join(dir, "surface-feed", "status.txt");
    writeFileSync(fs, "x\n");
    Bun.spawnSync(["touch", "-d", "20 minutes ago", fs]);
    n("tick");
    expect(state(dir, "surfaceoff")).toContain("the upload failed (exit 1)");
    expect(state(dir, "surfacewd")).toContain("kind surface-stopped");
    expect(sent(dir).at(-1)).toContain("the feed stopped writing its status");
    Bun.spawnSync(["touch", fs]);
    n("tick");
    expect(state(dir, "surfacewd")).toBe("");
    expect(sent(dir).at(-1)).toContain("site feed is running again");
    expect(state(dir, "surfaceoff")).toContain("the upload failed (exit 1)");
  });

  test("3: a blocked feed keeps its grace clock through another stop and a new reason; the alarm goes once", async () => {
    const r = rig();
    expect(await r.tick()).toBe("the key list doesn't list the feed's key alone");
    const since = JSON.parse(readFileSync(join(r.e.feed, "state.json"), "utf8")).setup.since;
    const opts = readFileSync(r.e.options, "utf8");
    r.advance(12 * C.HOUR);
    writeFileSync(r.e.options, "{}", { mode: 0o600 });
    expect(await r.tick()).toBe("the feed's options are not all set");
    writeFileSync(r.e.options, opts, { mode: 0o600 });
    r.advance(12 * C.HOUR);
    expect(await r.tick()).toBe("the key list doesn't list the feed's key alone");
    expect(JSON.parse(readFileSync(join(r.e.feed, "state.json"), "utf8")).setup.since).toBe(since);
    expect(r.notices()).toContain("tell surface-setup the key list doesn't list the feed's key alone");
    await r.tick();
    expect(r.notices().filter((x) => x.startsWith("tell surface-setup")).length).toBe(1);
  });

  test("5: the dry run notice says allow-listed words skip the name-like drop, and what each exemption saved", async () => {
    const r = await rotated();
    r.ctl({ counts: [10, 1, 1, 0, 8, 2, 3] });
    expect(await r.tick()).toBe("dry run sent");
    const line = r.notices().at(-1)!;
    expect(line).toMatch(/^tell surface-dryrun [0-9a-f]{16} 10 1 1 8 2 3$/);
    const p = Bun.spawnSync(["bash", join(OPT, "notice.sh"), "text", "surface-dryrun", line.split(" ").slice(2).join(" ")]);
    const text = p.stdout.toString();
    expect(text).toContain("8 rows up, 2 of them only because of the large word list and 3 only because the name-like word in them is on your allow list");
    expect(text).toContain("words on your allow list skip the name-like drop");
  });

  test("7: a first status write as soon as the lock is held; a heartbeat before each git call in pin and look", async () => {
    const r = rig();
    const seen = join(r.R, "seen");
    const wrap = join(r.R, "notice-seen");
    writeFileSync(wrap, `#!/bin/sh\n[ -f ${join(r.e.feed, "status.txt")} ] && echo yes >> ${seen}\nexec "$@"\n`, { mode: 0o755 });
    r.e.notice = [wrap, ...r.e.notice];
    await r.tick();
    expect(readFileSync(seen, "utf8")).toContain("yes");
    const src = readFileSync(join(OPT, "feed", "main.ts"), "utf8");
    for (const f of ["function look(", "function pin("]) {
      const body = src.slice(src.indexOf(f), src.indexOf("\n  }\n", src.indexOf(f)));
      expect(body).not.toContain("git(e,");
      expect(body).toMatch(/\bg\(/);
    }
  });

  test("8: a good upload always clears the surface groups; the lock failure is told once per cause", async () => {
    const r = await enabled();
    rmSync(join(r.e.feed, ".lock"));
    symlinkSync(join(r.R, "elsewhere"), join(r.e.feed, ".lock"));
    const why = await r.tick();
    await r.tick();
    expect(r.notices().filter((x) => x === `tell surface-lock ${why}`).length).toBe(1);
    expect(existsSync(join(r.e.feed, "lock-told"))).toBe(true);
    rmSync(join(r.e.feed, ".lock"));
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P3 |\n");
    expect(await r.tick()).toBe("uploaded");
    expect(r.notices().at(-1)).toBe("clear surface");
    expect(existsSync(join(r.e.feed, "lock-told"))).toBe(false);
  });

  test("9: the uploader's HOME and TMPDIR are a folder root makes and the uploader owns, 0700", async () => {
    const r = rig();
    await r.tick();
    const up = join(r.e.feed, "uploader");
    expect(statSync(up).mode & 0o777).toBe(0o700);
    expect(statSync(up).uid).toBe(r.e.surfaceIds[0]);
    const keygen = r.calls().map((l) => JSON.parse(l)).find((x) => x.a.includes("--keygen"));
    expect([keygen.home, keygen.tmp]).toEqual([up, up]);
    expect(UP_HOME).toBe("/data/surface-feed/uploader");
    expect(readFileSync(join(OPT, "as-surface"), "utf8")).toContain(`HOME=${UP_HOME} TMPDIR=${UP_HOME} `);
  });
});

// Cain 0.24.0, the follow-ups to the feed: each point's test.
describe("0.24.0 follow-ups", () => {
  const P = (n: number, from = 0) => Array.from({ length: n }, (_, i) => (from + i).toString(16).padStart(16, "0"));
  // Enabled with an approved dry run whose rows up only through a word list are `prints`.
  async function enabledWith(prints: string[]) {
    const r = await rotated();
    r.ctl({ counts: [10, 1, 1, 0, 8, prints.length, 0], prints });
    expect(await r.tick()).toBe("dry run sent");
    writeFileSync(join(r.e.feed, "enabled"), r.notices().at(-1)!.split(" ")[2] + "\n");
    expect(await r.tick()).toBe("uploaded");
    return r;
  }
  const rows = (n: number) => "| ID |\n|--|\n" + Array.from({ length: n }, (_, i) => `| P${i + 1} |\n`).join("");

  test("1: a few ordinary new tasks through the word list upload with no tap", async () => {
    const r = await enabledWith(P(2));
    const asks = r.notices().filter((n) => n.startsWith("tell surface-dryrun")).length;
    r.ctl({ counts: [12, 1, 1, 0, 10, 4, 0], prints: P(4) });
    r.commit("state/PENDING.md", rows(4));
    expect(await r.tick()).toBe("uploaded");
    r.ctl({ counts: [13, 1, 1, 0, 11, 5, 0], prints: P(5) });
    r.commit("state/PENDING.md", rows(5));
    expect(await r.tick()).toBe("uploaded");
    expect(r.notices().filter((n) => n.startsWith("tell surface-dryrun")).length).toBe(asks);
    expect(r.notices().some((n) => n.startsWith("tell surface-dropped"))).toBe(false);
    // Digests only: kept in the feed's state, never in its status or a notice.
    expect(JSON.parse(readFileSync(join(r.e.feed, "state.json"), "utf8")).last.prints).toEqual(P(5));
    expect(readFileSync(join(r.e.feed, "status.txt"), "utf8")).not.toContain(P(1)[0]);
  });

  test("1: many new rows at once hold and ask, at most one ask a day; rows swapped one for one count as new", async () => {
    const r = await enabledWith(P(2));
    const puts = r.puts().length;
    r.ctl({ counts: [16, 1, 1, 0, 14, 8, 0], prints: [...P(2), ...P(6, 100)] });
    r.commit("state/PENDING.md", rows(8));
    expect(await r.tick()).toBe("held: many new rows up only through a word list");
    expect(r.notices()).toContain("tell surface-dropped 6 new rows up only through a word list, 2 before");
    expect(r.notices().at(-1)).toMatch(/^tell surface-dryrun [0-9a-f]{16} 16 1 1 14 8 0$/);
    const asks = r.notices().length;
    r.ctl({ counts: [17, 1, 1, 0, 15, 9, 0], prints: [...P(2), ...P(7, 100)] });
    r.commit("state/PENDING.md", rows(9));
    expect(await r.tick()).toBe("held: many new rows up only through a word list; asked already today");
    // The new cause is raised; no second dry run line.
    expect(r.notices().slice(asks)).toEqual(["tell surface-dropped 7 new rows up only through a word list, 2 before"]);
    expect(r.puts().length).toBe(puts);
    r.advance(C.DAY);
    r.commit("state/PENDING.md", rows(10));
    expect(await r.tick()).toBe("held: many new rows up only through a word list");
    writeFileSync(join(r.e.feed, "enabled"), r.notices().at(-1)!.split(" ")[2] + "\n");
    expect(await r.tick()).toBe("uploaded");
    // The same count with every row replaced is not the same rows.
    const s = await enabledWith(P(5));
    s.ctl({ counts: [10, 1, 1, 0, 8, 5, 0], prints: P(5, 200) });
    s.commit("state/PENDING.md", rows(5));
    expect(await s.tick()).toBe("held: many new rows up only through a word list");
  });

  test("1 and 4: an approval from 0.21.0 (no digests, no vocabulary count) runs the dry run once again and says so", async () => {
    const r = await enabled();
    const st = JSON.parse(readFileSync(join(r.e.feed, "state.json"), "utf8"));
    // As 0.21.0 kept it: its report had no digests line, so its id was another.
    const [id, d] = Object.entries(st.dry)[0] as [string, Record<string, unknown>];
    delete d.prints; delete d.vocab; delete st.dry[id]; st.dry["0".repeat(16)] = d;
    delete st.last.prints;
    writeFileSync(join(r.e.feed, "state.json"), JSON.stringify(st));
    writeFileSync(join(r.e.feed, "enabled"), "0".repeat(16) + "\n");
    r.commit("state/PENDING.md", rows(2));
    expect(await r.tick()).toBe("dry run sent");
    expect(r.notices().at(-1)).toMatch(/^tell surface-dryrun [0-9a-f]{16} 10 1 1 8 0 0 again$/);
    expect(readFileSync(join(r.e.feed, "status.txt"), "utf8")).toContain("the approved dry run predates row digests: it ran again");
    const text = Bun.spawnSync(["bash", join(OPT, "notice.sh"), "text", "surface-dryrun", r.notices().at(-1)!.split(" ").slice(2).join(" ")]).stdout.toString();
    expect(text).toContain("made before the App kept row digests");
    const n = r.notices().length;
    r.commit("state/PENDING.md", rows(3));
    expect(await r.tick()).toBe("uploads are off until the owner enables the dry run");
    expect(r.notices().length).toBe(n);
    writeFileSync(join(r.e.feed, "enabled"), r.notices().at(-1)!.split(" ")[2] + "\n");
    expect(await r.tick()).toBe("uploaded");
  });

  // Review fix 1: 0.23.0-shaped state, an approval and a held passing dry run, neither with row digests.
  for (const pick of ["approved", "held"] as const) for (const uploaded of [true, false]) {
    test(`review fix 1: enabling the ${pick} dry run from before row digests${uploaded ? "" : ", with nothing uploaded,"} runs it again`, async () => {
      const r = await enabled();
      const st = JSON.parse(readFileSync(join(r.e.feed, "state.json"), "utf8"));
      const d = Object.values(st.dry)[0] as Record<string, unknown>;
      delete d.prints; delete d.vocab; delete st.last.prints;
      const old = "0".repeat(16), held = "1".repeat(16);
      st.dry = { [old]: { ...d, at: st.last.at - 1 }, [held]: { ...d, at: st.last.at + 1 } };
      if (!uploaded) delete st.last;
      writeFileSync(join(r.e.feed, "state.json"), JSON.stringify(st));
      writeFileSync(join(r.e.feed, "enabled"), (pick === "approved" ? old : held) + "\n");
      const puts = r.puts().length;
      r.commit("state/PENDING.md", rows(2));
      expect(await r.tick()).toBe("dry run sent");
      expect(r.notices().at(-1)).toMatch(/^tell surface-dryrun [0-9a-f]{16} 10 1 1 8 0 0 again$/);
      r.commit("state/PENDING.md", rows(3));
      expect(await r.tick()).toBe("uploads are off until the owner enables the dry run");
      expect(r.puts().length).toBe(puts);
      writeFileSync(join(r.e.feed, "enabled"), r.notices().at(-1)!.split(" ")[2] + "\n");
      expect(await r.tick()).toBe("uploaded");
    });
  }

  test("review fix 2: a word-list hold after a good upload cleared the alarm raises it again, with no second ask that day", async () => {
    const r = await enabledWith(P(2));
    r.ctl({ counts: [16, 1, 1, 0, 14, 8, 0], prints: [...P(2), ...P(6, 100)] });
    r.commit("state/PENDING.md", rows(8));
    expect(await r.tick()).toBe("held: many new rows up only through a word list");
    writeFileSync(join(r.e.feed, "enabled"), r.notices().at(-1)!.split(" ")[2] + "\n");
    expect(await r.tick()).toBe("uploaded");
    expect(r.notices().at(-1)).toBe("clear surface");
    const n = r.notices().length, puts = r.puts().length;
    r.ctl({ counts: [32, 1, 1, 0, 30, 24, 0], prints: [...P(2), ...P(6, 100), ...P(16, 300)] });
    r.commit("state/PENDING.md", rows(24));
    expect(await r.tick()).toBe("held: many new rows up only through a word list; asked already today");
    expect(r.notices().slice(n)).toEqual(["tell surface-dropped 16 new rows up only through a word list, 8 before"]);
    expect(r.puts().length).toBe(puts);
  });

  test("2: the lock failure has its own group, and is told once even when its file can't be written", async () => {
    const r = await enabled();
    rmSync(join(r.e.feed, ".lock"));
    symlinkSync(join(r.R, "elsewhere"), join(r.e.feed, ".lock"));
    mkdirSync(join(r.e.feed, "lock-told"));
    const why = await r.tick();
    await r.tick();
    await r.tick();
    expect(r.notices().filter((x) => x === `tell surface-lock ${why}`).length).toBe(1);
    const dir = mkdtempSync(join(tmpdir(), "feed-lockgroup-"));
    mkdirSync(join(dir, "opt"));
    writeFileSync(join(dir, "opt", "alert.sh"), `#!/bin/bash\nprintf '%s\\n' "$1" >> "${dir}/sent"\n`, { mode: 0o755 });
    const env = { ...process.env, NOTICE_OPT: join(dir, "opt"), NOTICE_DATA: dir, NOTICE_OPTIONS: join(dir, "none.json"), NOTICE_PROBED: join(dir, "probed") };
    const n = (...a: string[]) => Bun.spawnSync(["bash", join(OPT, "notice.sh"), ...a], { env }).exitCode;
    const state = (g: string) => (existsSync(join(dir, "c1", "notice.d", g)) ? readFileSync(join(dir, "c1", "notice.d", g), "utf8") : "");
    expect(n("tell", "surface-off", "the upload failed (exit 1)")).toBe(0);
    expect(n("tell", "surface-lock", "stopped: the lock failed (errno 5)")).toBe(0);
    expect(state("surfaceoff")).toContain("the upload failed");
    expect(state("surfacelock")).toContain("the lock failed");
    expect(n("clear", "surface")).toBe(0);
    expect([state("surfaceoff"), state("surfacelock")]).toEqual(["", ""]);
  });

  test("4: a heartbeat before every spawn of a tick", () => {
    const src = readFileSync(join(OPT, "feed", "main.ts"), "utf8");
    const body = src.slice(src.indexOf("export function makeFeed("), src.indexOf("if (import.meta.main)"));
    const spawns = body.split("\n").filter((l) => /\b(spawnAs|side(<[^>]*>)?|git)\(/.test(l) && !/^\s*\/\//.test(l));
    expect(spawns.length).toBeGreaterThan(5);
    for (const l of spawns) expect(l).toContain("beat()");
  });

  test("4: surface-setup is raised again when its cause changes", async () => {
    const r = rig();
    expect(await r.tick()).toBe("the key list doesn't list the feed's key alone");
    r.advance(C.SETUP_GRACE);
    await r.tick();
    expect(r.notices()).toContain("tell surface-setup the key list doesn't list the feed's key alone");
    r.keys(`${r.entry()}\n${r.oldId}:b2xk:retired\n`);
    r.worker.active = new Set([r.entry().split(":")[0]]);
    rmSync(join(r.e.policy, "exporter.json"));
    expect(await r.tick()).toBe("the owner's filter files aren't there");
    expect(r.notices().at(-1)).toBe("tell surface-setup the owner's filter files aren't there");
    await r.tick();
    expect(r.notices().filter((x) => x.startsWith("tell surface-setup")).length).toBe(2);
  });

  test("4: the notice groups are the same in core, main and notice.sh", () => {
    const sh = readFileSync(join(OPT, "notice.sh"), "utf8"), main = readFileSync(join(OPT, "feed", "main.ts"), "utf8");
    for (const [kind, group] of Object.entries(C.GROUPS)) expect(sh).toContain(`    ${kind}) echo ${group} ;;`);
    expect(sh).toContain(`surface) groups="${C.FAILURES.map((k) => C.GROUPS[k]).join(" ")}" ;;`);
    expect(sh).toMatch(new RegExp(`GROUPS_ALL="[^"]*\\b${Object.values(C.GROUPS).join("\\b[^\"]*\\b")}\\b`));
    expect(main).not.toMatch(/notice\("clear", "surface[a-z]+"/);
    expect(main).not.toMatch(/\bclear\("surface[a-z]+"/);
  });
});
