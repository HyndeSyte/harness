// The surface feed (Cain 0.21.0; feed/core.ts, feed/side.ts, feed/main.ts): its rules, and the whole loop
// on a local stand-in record, a stand-in exporter that logs each call (a put is the only network) and a
// stand-in Worker. The real exporter's unattended mode is tested in surface/export/unattended.test.ts, and
// the probes against the real Worker in surface/worker/workerd/suite.workerd.ts. Invented values only.
import { describe, expect, test } from "bun:test";
import { appendFileSync, chmodSync, closeSync, renameSync, rmSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { generateKeyPairSync, verify } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as C from "../rootfs/opt/cain/feed/core.ts";
import { keyIdOf, probe, probeBody, readNoFollow } from "../rootfs/opt/cain/feed/side.ts";
import { feedCli, liveFilter, makeFeed, readOptions, resetLockLib, spawnAs, takeLock, treeHash, type Env } from "../rootfs/opt/cain/feed/main.ts";
import { commit, readDecision, readPending } from "../rootfs/opt/cain/feed/switch.ts";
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
      ["shared/snapshot.ts", "shared/snapshot.ts"], ["shared/v4.ts", "shared/v4.ts"], ["shared/v5.ts", "shared/v5.ts"], ["public-keys.txt", "public-keys.txt"]];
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
  // A config the real exporter takes (it names the owner and carries names), so root's live filter can be made.
  writeFileSync(join(policy, "exporter.json"), '{"owner_names": ["Robin"], "names": []}\n');
  const opts = join(R, "options.json");
  writeFileSync(opts, JSON.stringify({ github_token: "gh-x", surface_access_client_id: "id-x", surface_access_client_secret: "secret-x", surface_publisher_token: "token-x", surface_access_expires: "2099-01-01" }), { mode: 0o600 });
  // The link's records as a fresh link saves them (usable, no DM yet): round 2 of review, point 1, holds every
  // upload while neither copy is usable, so the rig starts with one, as the live link always has.
  mkdirSync(join(R, "link"));
  writeFileSync(join(R, "link", "state.json"), JSON.stringify({ next: 1, cards: {}, messages: {}, saveGen: 1 }));
  const calls = join(R, "calls"), ctl = join(R, "ctl.json"), notices = join(R, "notices");
  // The notice stand-in logs every try; it exits with the code in notice-code when one is set (a refusal, a gate hold).
  const noticeCode = join(R, "notice-code");
  writeFileSync(join(R, "notice"), `#!/bin/sh\necho "$*" >> ${notices}\n[ -f ${noticeCode} ] && exit "$(cat ${noticeCode})"\nexit 0\n`, { mode: 0o755 });
  // The stand-in exporter: keygen like the real one, a check that prints the control's counts and an
  // approval and runs its side effect, a put that only logs itself (it is the network).
  writeFileSync(join(R, "exporter.ts"), `import { appendFileSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { generateKeyPairSync, createHash } from "node:crypto";
const a = process.argv.slice(2), at = (f) => a[a.indexOf(f) + 1];
const c = existsSync(${JSON.stringify(ctl)}) ? JSON.parse(readFileSync(${JSON.stringify(ctl)}, "utf8")) : {};
appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ a, tokened: !!process.env.SURFACE_PUBLISHER_TOKEN, home: process.env.HOME, tmp: process.env.TMPDIR, w: a.includes("--waiting") ? readFileSync(at("--waiting"), "utf8") : null }) + "\\n");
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
} else if (c.put409) {
  // The real exporter's upload against a Worker stand-in answering 409 with the given error (round 2, fix 6).
  const { upload } = await import(${JSON.stringify(join(OPT, "surface", "export", "index.ts"))});
  await upload("https://ingest.example.com/snapshot", "{}", "d".repeat(64), { env: {}, sleep: async () => {},
    fetch: async () => Response.json({ error: c.put409, id: "e".repeat(64) }, { status: 409 }) });
  process.exit(1);
} else { if (c.putErr) console.error(c.putErr); process.exit(c.put ?? 0); }
`);
  let now = Date.parse("2026-12-01T00:00:00Z");
  const worker_ = { active: new Set([oldId]) };
  const answer = (kid: string) => (worker_.active.has(kid) ? worker(400, C.TOO_OLD + "; export again") : worker(403, C.SIGNATURE));
  const e: Env = {
    feed: join(R, "feed"), policy, options: opts, surface, exporter: join(R, "exporter.ts"), side: join(OPT, "feed", "side.ts"), askpass: join(OPT, "feed", "askpass"),
    remote, link: join(R, "link", "state.json"), oldKey: { path: join(cain, "key", "surface.key"), id: oldId }, pending: join(cain, "pending-terms.txt"), asSurface: [], asCain: [],
    notice: [join(R, "notice")], rootUid: process.getuid!(), surfaceIds: [process.getuid!(), process.getgid!()], gitExtra: ["-c", "protocol.file.allow=always"],
    now: () => now, fetch: (async (_u: string, init: RequestInit) => answer(JSON.parse(String(init.body)).key_id)) as never,
    probeNew: async () => { const k = readFileSync(join(R, "feed", "key", "surface.pub.entry"), "utf8").split(":")[0]; return C.answerOf((await answer(k)).status, await answer(k).text()); },
  };
  const lines = (f: string) => (existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").filter(Boolean) : []);
  const tick = async () => { now += 2 * C.MIN; return makeFeed(e).tick(); };
  const puts = () => lines(calls).map((l) => JSON.parse(l)).filter((x) => x.a.includes("--put"));
  return { R, e, commit, keys, oldId, cain, ctl: (o: object) => writeFileSync(ctl, JSON.stringify(o)), tick, puts, calls: () => lines(calls), notices: () => lines(notices),
    noticeExit: (n: number | null) => (n === null ? rmSync(noticeCode, { force: true }) : writeFileSync(noticeCode, String(n))),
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
// His Turn on, as the link commits it (feed/switch.ts commit, Cain 0.27.5): the waiting request's generation, under the lock.
async function approve(r: { e: Env }) {
  const w = readPending(r.e.feed);
  if (w.state !== "ok") throw new Error(`no request waits: ${w.state}`);
  expect((await commit(r.e.feed, "enabled", w.rec.gen)).status).toBe("done");
  return w.rec;
}
async function enabled() {
  const r = await rotated();
  expect(await r.tick()).toBe("dry run sent");
  await approve(r);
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
  test("a refused check is run again at the next record change, not a day later, and one refusal is told once", async () => {
    const r = await enabled();
    r.ctl({ check: C.EXIT_REFUSED });
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P8 |\n");
    expect(await r.tick()).toBe("the check failed");
    // Nothing changed: no new check.
    r.advance(2 * C.MIN);
    expect(await r.tick()).toBe("waiting after a refusal");
    // Still refused after a change: checked again, and the same refusal isn't told twice (review round 1 of 0.27.1).
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P9 |\n");
    expect(await r.tick()).toBe("the check failed");
    expect(r.notices().filter((n) => n.startsWith("tell surface-off"))).toEqual(["tell surface-off the check failed (exit 5), 10 rows in, 8 up; it waits for the next change to your list"]);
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
    expect(off).toBe("tell surface-off the upload failed (exit 3), 10 rows in, 8 up; it retries soon");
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
  // Cain 0.27.1.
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
    expect(r.notices().filter((n) => n.startsWith("tell surface-off"))).toEqual(["tell surface-off the upload failed (exit 3), 10 rows in, 8 up; it retries soon"]);
    // A crashed check is the same outage (one retry key, review round 1 of 0.27.1); a refusal is another notice.
    r.ctl({ check: 99 });
    r.advance(C.HOUR);
    expect(await r.tick()).toBe("the check failed");
    expect(r.notices().filter((n) => n.startsWith("tell surface-off")).length).toBe(1);
    r.ctl({ check: C.EXIT_REFUSED });
    r.advance(C.HOUR);
    expect(await r.tick()).toBe("the check failed");
    expect(r.notices().filter((n) => n.startsWith("tell surface-off")).length).toBe(2);
  });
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
    const a = C.checkNotice(1, null, false), b = C.checkNotice(1, null, true);
    expect([a.same, b.same]).toEqual([C.RETRYING, C.REFUSED]);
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
  test("point 3: one refusal episode is one notice across new records; a change to retrying is told once more", async () => {
    const r = await enabled();
    r.ctl({ check: C.EXIT_REFUSED });
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P34 |\n");
    expect(await r.tick()).toBe("the check failed");
    // The same record checked again, and a new record refused: nothing more is told (review round 1 of 0.27.1).
    setState(r, (st) => { delete st.wait; });
    expect(await r.tick()).toBe("the check failed");
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P35 |\n");
    expect(await r.tick()).toBe("the check failed");
    expect(offs(r).length).toBe(1);
    // Crash retries, hourly, across new records and drifting counts: one notice more.
    for (let i = 0; i < 4; i++) {
      r.ctl({ check: 1, counts: [10 + i, 1, 1, 0, 8 + i] });
      r.commit("state/PENDING.md", `| ID |\n|--|\n| P${40 + i} |\n`);
      r.advance(C.HOUR);
      expect(await r.tick()).toBe("the check failed");
    }
    expect(offs(r).length).toBe(2);
  });
  test("a surface-off key saved by an older version isn't adopted: a refusal after it is told", async () => {
    // As 0.27.0 and earlier saved it: the whole cause, counts and all. It doesn't match this version's key, so the
    // refusal sends its notice (at most one extra notice after the install, accepted).
    const r = await enabled();
    setState(r, (st) => { st.raised["surface-off"] = "the check failed (exit 1), 10 rows in, 8 up"; });
    r.ctl({ check: C.EXIT_REFUSED });
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P50 |\n");
    expect(await r.tick()).toBe("the check failed");
    expect(offs(r)).toEqual(["tell surface-off the check failed (exit 5), 10 rows in, 8 up; it waits for the next change to your list"]);
    expect(stateOf(r).raised["surface-off"]).toBe(C.REFUSED);
  });
  test("a refusal's dedup key is the outcome alone: a filter change refused again checks again but tells nothing more", async () => {
    const r = await enabled();
    r.ctl({ check: C.EXIT_REFUSED });
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P52 |\n");
    expect(await r.tick()).toBe("the check failed");
    const st = stateOf(r);
    expect(st.raised["surface-off"]).toBe(C.REFUSED);
    // The filter changes (a term added: the policy key moves), the record doesn't: checked again, refused again, not told.
    writeFileSync(r.e.pending, "Zorblatt\n");
    expect(await r.tick()).toBe("the check failed");
    const st2 = stateOf(r);
    expect(st2.wait.key).not.toBe(st.wait.key);
    expect(st2.raised["surface-off"]).toBe(C.REFUSED);
    expect(offs(r).length).toBe(1);
    r.advance(C.HOUR);
    expect(await r.tick()).toBe("waiting after a refusal");
    expect(offs(r).length).toBe(1);
  });
  // Review round 1 of 0.27.1, point 1.
  test("a held feed never loses its notice: a refusal's notice not taken is delivered later on the same record, with no upload", async () => {
    const r = await enabled();
    const puts = r.puts().length;
    r.ctl({ check: C.EXIT_REFUSED });
    r.noticeExit(75);
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P60 |\n");
    expect(await r.tick()).toBe("the check failed");
    expect(offs(r).length).toBe(1);
    expect(stateOf(r).raised["surface-off"]).toBeUndefined();
    expect(stateOf(r).owed["surface-off"].same).toBe(C.REFUSED);
    const checks = r.calls().length;
    // Within its backoff nothing is tried; after 5 minutes, tried again (still not taken), then 10 minutes on.
    expect(await r.tick()).toBe("waiting after a refusal");
    expect(offs(r).length).toBe(1);
    r.advance(3 * C.MIN);
    expect(await r.tick()).toBe("waiting after a refusal");
    expect(offs(r).length).toBe(2);
    r.noticeExit(null);
    r.advance(6 * C.MIN);
    expect(await r.tick()).toBe("waiting after a refusal");
    expect(offs(r).length).toBe(2);
    r.advance(4 * C.MIN);
    expect(await r.tick()).toBe("waiting after a refusal");
    expect(offs(r)).toEqual(Array(3).fill("tell surface-off the check failed (exit 5), 10 rows in, 8 up; it waits for the next change to your list"));
    expect(stateOf(r).raised["surface-off"]).toBe(C.REFUSED);
    expect(stateOf(r).owed["surface-off"]).toBeUndefined();
    // Taken: nothing more, and no check or upload ran meanwhile.
    r.advance(C.HOUR);
    expect(await r.tick()).toBe("waiting after a refusal");
    expect(offs(r).length).toBe(3);
    expect(r.calls().length).toBe(checks);
    expect(r.puts().length).toBe(puts);
  });
  test("a gate hold's notice not taken is tried again on the backoff while uploads stay held", async () => {
    const r = await enabled();
    r.ctl({ counts: [20, 10, 2, 0, 8] });
    r.noticeExit(2);
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P61 |\n");
    expect(await r.tick()).toBe("held: rows left out jumped");
    const tells = () => r.notices().filter((n) => n.startsWith("tell surface-dropped"));
    expect(tells().length).toBe(1);
    r.noticeExit(null);
    r.advance(5 * C.MIN);
    expect(await r.tick()).toBe("waiting after a refusal");
    expect(tells().length).toBe(2);
    expect(stateOf(r).raised["surface-dropped"]).toBeDefined();
    r.advance(C.HOUR);
    expect(await r.tick()).toBe("waiting after a refusal");
    expect(tells().length).toBe(2);
  });
  // Review round 1 of 0.27.1, point 3.
  test("one retry key: alternating exit codes and stages through one outage send one notice", async () => {
    const r = await enabled();
    const steps: [object, string][] = [[{ check: 1 }, "the check failed"], [{ put: 3 }, "the upload failed"], [{ check: 99 }, "the check failed"],
      [{ noApproval: true }, "the check failed"], [{ put: 7 }, "the upload failed"], [{ check: 1, noCounts: true }, "the check failed"]];
    let i = 0;
    for (const [ctl, why] of steps) {
      r.ctl(ctl);
      r.commit("state/PENDING.md", `| ID |\n|--|\n| P${70 + i++} |\n`);
      r.advance(C.HOUR);
      expect(await r.tick()).toBe(why);
      expect(stateOf(r).raised["surface-off"]).toBe(C.RETRYING);
    }
    expect(offs(r)).toEqual(["tell surface-off the check failed (exit 1), 10 rows in, 8 up; it retries soon"]);
    // A refusal is a change of outcome, told; back to retrying, told again; a good upload clears it.
    r.ctl({ check: C.EXIT_REFUSED });
    r.advance(C.HOUR);
    expect(await r.tick()).toBe("the check failed");
    r.ctl({ put: 3 });
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P79 |\n");
    expect(await r.tick()).toBe("the upload failed");
    expect(offs(r).length).toBe(3);
    r.ctl({});
    r.advance(C.HOUR);
    expect(await r.tick()).toBe("uploaded");
    expect(stateOf(r).raised["surface-off"]).toBeUndefined();
  });
  // Review round 1 of 0.27.1, point 4: the real exporter answers 1, not 5, with no key to sign with, after its counts.
  test("signing restored uploads after the backoff, with no record or filter change", async () => {
    const r = await enabled();
    r.ctl({ check: 1, noApproval: true });
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P80 |\n");
    expect(await r.tick()).toBe("the check failed");
    expect(stateOf(r).wait.kind).toBe("retry");
    expect(offs(r).at(-1)).toBe("tell surface-off the check failed (exit 1), 10 rows in, 8 up; it retries soon");
    r.ctl({});
    expect(await r.tick()).toBe("the last try failed; it retries soon");
    r.advance(5 * C.MIN);
    expect(await r.tick()).toBe("uploaded");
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

test("root's live filter and the real exporter hold the same texts for the pinned policy, files, environment and flags", async () => {
  const r = rig();
  r.e.surface = join(OPT, "surface");
  r.e.exporter = join(OPT, "surface", "export", "index.ts");
  const src = join(import.meta.dir, "..", "..", "surface", "export", "fixtures");
  writeFileSync(join(r.e.policy, "private-terms.txt"), readFileSync(join(src, "private-terms.txt")));
  writeFileSync(join(r.e.policy, "exporter.json"), readFileSync(join(src, "exporter.json")));
  writeFileSync(join(r.e.policy, "added-terms.txt"), "Pemberton\n");
  r.commit("state/PENDING.md", readFileSync(join(src, "synthetic", "state", "PENDING.md"), "utf8"));
  r.commit("state/surface.md", readFileSync(join(src, "synthetic", "state", "surface.md"), "utf8"));
  const feed = makeFeed({ ...r.e, now: () => Date.now() });
  await feed.tick();
  const tip = sh(join(r.R, "work"), "rev-parse", "HEAD");
  const d = feed.digests()!;
  feed.pin(tip, d);
  const texts: [string | null, "first-line" | undefined][] = [
    ["Is the packet filed?", undefined], ["Tidy the shed this weekend?", undefined], ["Is the packet filed for Juniper?", undefined],
    ["Call Morgan Vale about the shed?", undefined], ["Pay $40 for the shed?", undefined], ["Ask Zebulon about the shed?", undefined],
    ["Ask the lawyer about the shed?", undefined], ["Is the packet with Pemberton?", undefined], ["Robin, is the packet filed?", undefined],
    ["Tidy the shed this weekend?\nFrom your message.", "first-line"], ["Tidy the shed?\nJuniper asked.", "first-line"], [null, undefined],
  ];
  const DM = "100000000000000001", msg = (n: number) => String(200000000000000000n + BigInt(n));
  const at = Date.parse("2026-12-01T00:00:00Z");
  // Root's verdicts, from the policy it pinned and the exporter run's own environment.
  const root = feed.filterText(d);
  const rootHeld = texts.map(([t, title], i) => (root(t, title).held ? msg(i + 1) : null)).filter(Boolean).sort();
  // The exporter's, run as the feed runs it (side.ts, its environment, the same flags), handed the raw texts.
  feed.pinWaiting(JSON.stringify({ live: 1, dm: DM, rows: texts.map(([t, title], i) => ({ message: msg(i + 1), text: t, posted: at + i, item: null, ...(title ? { title } : {}) })) }));
  const c = feed.check();
  const report = c.text.toString("utf8");
  const exporterHeld = report.split("\n").map((l) => /^message (\d+): /.exec(l)?.[1]).filter(Boolean).sort();
  expect(report).toContain("live texts held");
  expect(exporterHeld).toEqual(rootHeld);
  // Both hold every text but the three clean ones, and pass those.
  expect(rootHeld.length).toBe(texts.length - 3);
  for (const i of [0, 1, 9]) expect(rootHeld).not.toContain(msg(i + 1));
  // The environment is part of the policy: a stem given only there is held by a filter made with it.
  const withEnv = liveFilter(d, { SURFACE_EXCLUDE_STEMS: "shed" }), plain = liveFilter(d, {});
  expect([withEnv("Tidy the shed this weekend?").held, plain("Tidy the shed this weekend?").held]).toEqual([true, false]);
  expect(withEnv("Is the packet filed?").held).toBe(false);
  // A config the exporter would refuse holds every text.
  expect(liveFilter({ ...d, config: Buffer.from("{}") }, {})("Is the packet filed?").held).toBe(true);
}, 30_000);

test("notice.sh: a feed alarm is sent once, marked only when his bot took it, and a stale status raises surface-stopped", () => {
  const dir = mkdtempSync(join(tmpdir(), "feed-notice-"));
  mkdirSync(join(dir, "opt"));
  writeFileSync(join(dir, "opt", "alert.sh"), `#!/bin/bash\n[ -e "${dir}/down" ] && exit 22\nprintf '%s\\n' "\${1//$'\\n'/ }" >> "${dir}/sent"\n`, { mode: 0o755 });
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
    writeFileSync(join(dir, "opt", "alert.sh"), `#!/bin/bash\nprintf '%s\\n' "\${1//$'\\n'/ }" >> "${dir}/sent"\n`, { mode: 0o755 });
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
    writeFileSync(join(dir, "opt", "alert.sh"), `#!/bin/bash\nprintf '%s\\n' "\${1//$'\\n'/ }" >> "${dir}/sent"\n`, { mode: 0o755 });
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
    // Cain 0.27.2, the format: plain counts, no command (DOCS has it).
    expect(text).toContain("of 10 rows, 8 would go up and 2 stay home (1 for a private term, 1 for an unknown or name-like word)");
    expect(text).toContain("Of those going up, 2 pass only because of the large word list and 3 only through your allow list.");
    expect(text).not.toContain("docker");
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
    await approve(r);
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
    await approve(r);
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
    delete d.prints; delete d.vocab; delete d.gen; delete d.exporter; delete st.dry[id]; st.dry["0".repeat(16)] = d;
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
    await approve(r);
    expect(await r.tick()).toBe("uploaded");
  });

  // Review fix 1: 0.23.0-shaped state, an approval and a held passing dry run, neither with row digests.
  for (const pick of ["approved", "held"] as const) for (const uploaded of [true, false]) {
    test(`review fix 1: enabling the ${pick} dry run from before row digests${uploaded ? "" : ", with nothing uploaded,"} runs it again`, async () => {
      const r = await enabled();
      const st = JSON.parse(readFileSync(join(r.e.feed, "state.json"), "utf8"));
      const d = Object.values(st.dry)[0] as Record<string, unknown>;
      delete d.prints; delete d.vocab; delete d.gen; delete d.exporter; delete st.last.prints;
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
      await approve(r);
      expect(await r.tick()).toBe("uploaded");
    });
  }

  test("review fix 2: a word-list hold after a good upload cleared the alarm raises it again, with no second ask that day", async () => {
    const r = await enabledWith(P(2));
    r.ctl({ counts: [16, 1, 1, 0, 14, 8, 0], prints: [...P(2), ...P(6, 100)] });
    r.commit("state/PENDING.md", rows(8));
    expect(await r.tick()).toBe("held: many new rows up only through a word list");
    await approve(r);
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
    writeFileSync(join(dir, "opt", "alert.sh"), `#!/bin/bash\nprintf '%s\\n' "\${1//$'\\n'/ }" >> "${dir}/sent"\n`, { mode: 0o755 });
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

// Cain 0.27.0: the site's Needs you from what waits on his tap in Discord, read from the link's own records.
describe("0.27.0: what waits on his tap", () => {
  const DM = "100000000000000001";
  const id = (n: number) => String(200000000000000000n + BigInt(n));
  const NOW = Date.parse("2026-12-01T12:00:00Z");
  const state = (messages: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ dm: DM, next: 1, cards: { "4": { text: "Move the dentist to Friday?\nFrom your message." } }, messages, ...extra });
  // A message record as the link writes one (link/core.ts Shown): digest and until always, then its own fields.
  const rec = (o: Record<string, unknown>) => ({ digest: "d", until: NOW + C.DAY, ...o });
  const ask = (o: Record<string, unknown> = {}) => ({ digest: "d", until: NOW + C.DAY, kind: "ask", buttons: true, posted: NOW - C.HOUR, expires: NOW + C.HOUR, item: "P8", question: "Q2", q: { q: "Is the packet filed?", options: ["Filed"], used: false }, ...o });

  test("an open ask is a row with its question, its item and its time; answered, expired, replaced, gone or button-less ones are not", () => {
    const w = C.waitingOf(state({
      [id(1)]: ask(),
      [id(2)]: ask({ outcome: "answered" }),
      [id(3)]: ask({ expires: NOW - 1 }),
      [id(4)]: ask({ outcome: "replaced" }),
      [id(5)]: ask({ gone: true }),
      [id(6)]: ask({ buttons: false, off: NOW - 5 }),
      [id(7)]: ask({ kind: "ship", item: "none", q: { q: "Ship Cain 0.27.0? Needs you shows what waits." } , posted: NOW - 2 * C.HOUR }),
    }), NOW);
    expect(w).toEqual({ dm: DM, rows: [
      { message: id(1), text: "Is the packet filed?", posted: NOW - C.HOUR, item: "P8" },
      { message: id(7), text: "Ship Cain 0.27.0? Needs you shows what waits.", posted: NOW - 2 * C.HOUR, item: null },
    ] });
  });

  test("a specialist's card shows its first line; the link's own tap cards show no text; Stop, the morning message and plain replies are never rows", () => {
    const w = C.waitingOf(state({
      [id(1)]: rec({ kind: "card", card: 4, buttons: true, expires: null, item: "none", question: "", posted: NOW - 3 }),
      [id(2)]: rec({ kind: "notice", item: "none", question: "rotation:abc", buttons: true, expires: null, posted: NOW - 2 }),
      [id(3)]: rec({ kind: "card", item: "none", question: "stop", buttons: true, toggle: "STOP", posted: NOW - 9, expires: null }),
      [id(4)]: rec({ kind: "notice", item: "none", question: "notice", buttons: true, labels: ["Stop"], posted: NOW - 9, expires: null }),
      [id(5)]: rec({ kind: "morning", question: "morning", buttons: true }),
      [id(6)]: rec({ kind: "plain", question: "plain", buttons: true }),
      [id(7)]: rec({ kind: "notice", question: "connector", buttons: false }),
    }), NOW)!;
    // Round 1 of review: the card's whole text goes to the exporter, its title (the first line) taken there
    // only after the privacy rules ran on all of it.
    expect(w.rows).toEqual([
      { message: id(2), text: null, posted: NOW - 2, item: null },
      { message: id(1), text: "Move the dentist to Friday?\nFrom your message.", posted: NOW - 3, item: null, title: "first-line" },
    ]);
  });

  test("0.27.5: a specialist's card is a row unless it is a receipt or notice with only Undo or the toggle row, or answered", () => {
    const card = (n: number, labels: unknown, role?: string) => rec({ kind: "card", card: 4, buttons: true, expires: null, item: "none", question: "", posted: NOW - n,
      ...(labels === undefined ? {} : { labels }), ...(role === undefined ? {} : { role }) });
    const w = C.waitingOf(state({
      [id(1)]: card(1, ["Approve", "Decline", "Stop"], "approval"),
      [id(2)]: card(2, ["Undo", "Stop"], "receipt"),
      [id(3)]: card(3, ["Undo these", "Stop"], "receipt"),
      [id(4)]: card(4, ["Undo", "Undo", "Stop"], "question"),      // a real question that reuses Undo: still a row
      [id(5)]: card(5, ["Stop"], "notice"),
      [id(6)]: card(6, ["Turn back on"]),
      [id(7)]: card(7, ["Stored: Both runs every school day", "Stop"], "answered"),
      [id(8)]: card(8, undefined),               // a record from before labels were kept: still counts
      [id(9)]: card(9, "Undo"),                  // labels unreadable: still counts
      [id(10)]: card(10, ["Use new", "Keep old", "Stop"]),
      [id(11)]: card(11, ["Stored: Both runs every school day", "Stop"]),   // no role: the prefix alone never drops it
      [id(12)]: card(12, ["Not mine", "Wrong time", "Not this time", "Stop"]),   // no role, labels not proven receipt-only
      [id(13)]: card(13, ["Undo all 3", "Stop"]),                          // no role, a proven receipt label
      [id(14)]: card(14, ["Undo", "Try again", "Stop"], "receipt"),      // a receipt with a choice on it: a row
      [id(15)]: card(15, ["  UNDO ", "stop"], "weird"),                    // a role it can't read: the label rule, folded
    }), NOW)!;
    // Round 2 of review: no "Undo all <n>" and no case-folding in the fallback for a record with no role (13, 15).
    expect(w.rows.map((r) => r.message)).toEqual([id(1), id(4), id(8), id(9), id(10), id(11), id(12), id(13), id(14), id(15)]);
    expect(C.asksChoice(["Undo both"])).toBe(false);
    expect(C.asksChoice([" undo BOTH "])).toBe(true);
    expect(C.asksChoice(["Undo all 3", "Stop"], "receipt")).toBe(false);
    expect(C.asksChoice(["Undo all 3", "Stop"])).toBe(true);
    // A record the new link wrote (roled) with no readable role counts, even on receipt labels.
    expect(C.asksChoice(["Undo", "Stop"], undefined, true)).toBe(true);
    expect(C.asksChoice(["Undo", "Stop"], "receipt", true)).toBe(false);
    // Answered needs its used-up "Stored:" button.
    expect(C.asksChoice(["Use new", "Stop"], "answered")).toBe(true);
    expect(C.asksChoice(["Stop"], "answered")).toBe(true);
    expect(C.asksChoice(["Stored: None", "Undo"], "answered")).toBe(true);
    expect(C.asksChoice([])).toBe(true);
    expect(C.asksChoice(["Yes", "No", "Stop"])).toBe(true);
    expect(C.asksChoice(["Undo"], "question")).toBe(true);
    expect(C.asksChoice(["Stored: None"])).toBe(true);
    expect(C.asksChoice(["Stored: None"], "answered")).toBe(false);
  });

  test("0.27.5: an ask or Ship card stays a row whatever its buttons say", () => {
    const w = C.waitingOf(state({ [id(1)]: ask({ labels: ["Stop"] }), [id(2)]: ask({ kind: "ship", labels: ["Undo"], posted: NOW - 2 * C.HOUR }) }), NOW)!;
    expect(w.rows.map((r) => r.message)).toEqual([id(1), id(2)]);
  });

  test("round 1 (fix 1): the full text goes out, and an edit outside what the site shows still makes an upload due", () => {
    const long = "Is the packet filed? " + "More words here. ".repeat(20) + "Then a private word at the end.";
    const w = C.waitingOf(state({ [id(1)]: ask({ q: { q: long } }) }), NOW)!;
    expect(w.rows[0].text).toBe(long);
    const w2 = C.waitingOf(state({ [id(1)]: ask({ q: { q: long.replace("at the end", "at the very end") } }) }), NOW)!;
    expect(C.waitingKey(w2)).not.toBe(C.waitingKey(w));
    // Too long to check whole: null, which the exporter sends as the generic line.
    expect(C.waitingOf(state({ [id(1)]: ask({ q: { q: "x ".repeat(C.TEXT_MAX) } }) }), NOW)!.rows[0].text).toBeNull();
  });

  test("round 1 (fix 4): each copy is validated whole before the generations are compared; none usable is null, never no rows", () => {
    expect(C.waitingOf(state({}, { dm: undefined }), NOW)).toBeNull();
    expect(C.waitingOf(state({ [id(1)]: ask() }, { dm: undefined }), NOW, DM)!.rows.length).toBe(1);
    expect(C.waitingOf(null, NOW)).toBeNull();
    const a = JSON.stringify(state({ [id(1)]: ask() }, { saveGen: 3 })), b = JSON.stringify(state({}, { saveGen: 4 }));
    expect((C.waitingOf(C.linkState(a, b), NOW) as C.Waiting).rows).toEqual([]);
    expect((C.waitingOf(C.linkState(a, "{"), NOW) as C.Waiting).rows.length).toBe(1);
    // A newer copy of the wrong shape (no messages, a messages list, a bad dm or saveGen) never wins.
    for (const bad of [{ messages: undefined }, { messages: [] }, { dm: "nope" }, { saveGen: "9" }])
      expect((C.waitingOf(C.linkState(a, JSON.stringify(state({}, { saveGen: 9, ...bad }))), NOW) as C.Waiting).rows.length).toBe(1);
    expect(C.linkState(null, null)).toBeNull();
    expect(C.linkState("{", "not json")).toBeNull();
    expect(C.linkState(JSON.stringify(state({}, { messages: undefined })), JSON.stringify({ dm: DM }))).toBeNull();
    expect(C.nextLive(undefined, NOW)).toBe(NOW / 1000);
    expect(C.nextLive(NOW / 1000, NOW)).toBe(NOW / 1000 + 1);
  });

  test("strict record check: a record counts only with every field that decides whether it is open, present and of the link's own shape", () => {
    const good = state({ [id(1)]: ask() }, { saveGen: 3 });
    expect(C.usableLink(good)).toBe(true);
    const drop = (k: string) => { const a: Record<string, unknown> = ask(); delete a[k]; return a; };
    const bads: [string, unknown][] = [
      ["an empty record", {}],
      ...["digest", "until", "kind", "buttons", "item", "question", "posted", "expires", "q"].map((k): [string, unknown] => [`no ${k}`, drop(k)]),
      ["buttons not true or false", ask({ buttons: "yes" })], ["an outcome the link never writes", ask({ outcome: "done" })],
      ["a null outcome", ask({ outcome: null })], ["a null gone", ask({ gone: null })], ["gone not true or false", ask({ gone: "no" })],
      ["expires a word", ask({ expires: "soon" })], ["posted a word", ask({ posted: "now" })], ["posted zero", ask({ posted: 0 })],
      ["a kind the link never writes", ask({ kind: "poll" })], ["a numeric kind", ask({ kind: 2 })], ["q a string", ask({ q: "text" })],
      ["q.q a number", ask({ q: { q: 7 } })], ["q.q missing", ask({ q: {} })], ["item a number", ask({ item: 8 })],
      ["a card with no card number", rec({ kind: "card", buttons: true, item: "none", question: "", posted: NOW, expires: null })],
      ["a card number as a string", rec({ kind: "card", card: "4", buttons: true, item: "none", question: "", posted: NOW, expires: null })],
      ["a notice with buttons up and no posted", rec({ kind: "notice", question: "retry:x", item: "none", buttons: true, expires: null })],
      ["a morning message with no buttons field", rec({ kind: "morning", question: "morning" })],
    ];
    for (const [why, bad] of bads) {
      const newer = JSON.stringify(state({ [id(1)]: ask(), [id(2)]: bad }, { saveGen: 9 }));
      expect([why, C.usableLink(JSON.parse(newer))]).toEqual([why, false]);
      // A newer copy with one such record loses to an older valid one, whichever copy it is in.
      expect((C.waitingOf(C.linkState(newer, JSON.stringify(good)), NOW) as C.Waiting).rows.map((r) => r.message)).toEqual([id(1)]);
      expect((C.waitingOf(C.linkState(JSON.stringify(good), newer), NOW) as C.Waiting).rows.map((r) => r.message)).toEqual([id(1)]);
      // With no usable copy there is no list at all, never an empty one.
      expect(C.linkState(newer, newer)).toBeNull();
      expect(C.linkState(newer, null)).toBeNull();
    }
    // A record already closed needs nothing more: an answered or button-less ask, a gone one, the link's legacy records.
    for (const closed of [{ ...drop("q"), outcome: "answered" }, { ...drop("posted"), buttons: false }, { ...drop("expires"), gone: true },
      rec({ kind: "legacy", item: "none", buttons: true, outcome: "expired" })])
      expect(C.usableLink(state({ [id(1)]: ask(), [id(2)]: closed }))).toBe(true);
    // A message keyed by something that isn't a Discord id, or a record that isn't an object.
    expect(C.usableLink(state({ nope: ask() }))).toBe(false);
    expect(C.usableLink(state({ [id(1)]: [] }))).toBe(false);
    // The link's own copy shapes: no cards is no cards, a null dm is no dm.
    expect(C.usableLink({ messages: {} })).toBe(true);
    expect(C.usableLink({ messages: {}, cards: null, dm: null })).toBe(true);
    // A card whose card text the link no longer keeps is still open: it shows the generic line.
    expect(C.waitingOf({ messages: { [id(1)]: rec({ kind: "card", card: 9, buttons: true, item: "none", question: "", posted: NOW - 1, expires: null }) } }, NOW, DM)!.rows).toEqual([
      { message: id(1), text: null, posted: NOW - 1, item: null, title: "first-line" }]);
  });

  test("round 2 (fix 2): the link's own freshly made and reset records, from its own code, pass the check", async () => {
    const { stateFile } = await import("../rootfs/opt/cain/link/publish.ts");
    const { rig: linkRig } = await import("./link-rig.ts");
    const d = mkdtempSync(join(tmpdir(), "feed-linkstate-"));
    // Fresh: no copies yet, so the link starts from its empty state and saves it in both copies.
    const store = stateFile(join(d, "state.json"));
    store.save(store.load());
    for (const f of ["state.json", "state.json.2"]) expect(C.usableLink(JSON.parse(readFileSync(join(d, f), "utf8")))).toBe(true);
    const fresh = C.linkState(readFileSync(join(d, "state.json"), "utf8"), readFileSync(join(d, "state.json.2"), "utf8"));
    expect(C.waitingOf(fresh, NOW)).toBeNull();                       // no DM known yet: nothing to send
    expect(C.waitingOf(fresh, NOW, DM)).toEqual({ dm: DM, rows: [] });  // a usable copy with no open rows
    // Reset: an ask posted by the link, then its identity forgotten (a new bot token), saved as the link saves.
    const r = linkRig();
    await r.link.ask({ text: "Is the packet filed?", options: ["Filed", "Not filed"], item: "none", question: "Q1" });
    r.link.forget();
    const after = r.state();
    expect(after.dm).toBeUndefined();
    store.save(after);
    const reset = C.linkState(readFileSync(join(d, "state.json"), "utf8"), readFileSync(join(d, "state.json.2"), "utf8"));
    expect(reset).not.toBeNull();
    const w = C.waitingOf(reset, r.t.now, DM)!;
    expect(w.rows.map((x) => x.text)).toEqual(["Is the packet filed?"]);
  });

  // What the uploader was handed on the last put (the stand-in exporter logs the --waiting file it read).
  const handed = (r: Awaited<ReturnType<typeof enabled>>) => { const w = r.puts().at(-1).w; return w === null ? null : JSON.parse(w); };
  const pinFile = (r: Awaited<ReturnType<typeof enabled>>) => join(r.e.feed, "run", "waiting.json");

  test("an ask posted, answered or expired uploads with no record commit, the rows handed to the exporter for that run only", async () => {
    const r = await enabled();
    const link = r.e.link;
    mkdirSync(join(link, ".."), { recursive: true });
    const write = (s: unknown) => writeFileSync(link, JSON.stringify(s));
    const t0 = Date.parse("2026-12-01T00:00:00Z");
    write(state({ [id(1)]: ask({ posted: t0, expires: t0 + 30 * C.DAY }) }));
    expect(await r.tick()).toBe("uploaded");
    const put = r.puts().at(-1).a;
    expect(put[put.indexOf("--waiting") + 1]).toBe(pinFile(r));
    const pinned = handed(r);
    expect(pinned.dm).toBe(DM);
    expect(pinned.rows).toEqual([{ message: id(1), text: "Is the packet filed?", posted: t0, item: "P8" }]);
    // Round 2 (fix 1): the input lasts the run that read it.
    expect(existsSync(pinFile(r))).toBe(false);
    const live = pinned.live;
    expect(await r.tick()).toBe("up to date");
    // Answered: its row leaves at the next upload, under a higher live number.
    write(state({ [id(1)]: ask({ posted: t0, expires: t0 + 30 * C.DAY, outcome: "answered" }) }));
    expect(await r.tick()).toBe("uploaded");
    expect(handed(r).rows).toEqual([]);
    expect(handed(r).live).toBeGreaterThan(live);
    // Expired by its own time: due again with nothing else changed.
    write(state({ [id(2)]: ask({ posted: t0, expires: Date.parse("2026-12-01T00:30:00Z") }) }));
    expect(await r.tick()).toBe("uploaded");
    r.advance(C.HOUR);
    expect(await r.tick()).toBe("uploaded");
    expect(handed(r).rows).toEqual([]);
    expect(await r.tick()).toBe("up to date");
  });

  test("round 2 (fix 1): the full text stays with root: the uploader gets only an excerpt that passed, or no text; root's report names what it held", async () => {
    const r = await enabled();
    mkdirSync(join(r.e.link, ".."), { recursive: true });
    const t0 = Date.parse("2026-12-01T00:00:00Z");
    const tail = "Then Juniper at the very end.";
    const long = "Is the packet filed? " + "Is the packet filed? ".repeat(30) + tail;
    writeFileSync(r.e.link, JSON.stringify(state({
      [id(1)]: ask({ posted: t0 + 3, expires: t0 + 30 * C.DAY, q: { q: "Is the packet filed for Juniper?" } }),
      [id(2)]: ask({ posted: t0 + 2, expires: t0 + 30 * C.DAY, q: { q: long } }),
      [id(3)]: ask({ posted: t0 + 1, expires: t0 + 30 * C.DAY, q: { q: "Is the packet filed?" } }),
    })));
    expect(await r.tick()).toBe("uploaded");
    const w = r.puts().at(-1).w as string;
    // A private term anywhere in the text: no text at all; a long text: never a word past what the site shows.
    expect(w).not.toContain("Juniper");
    expect(w).not.toContain("very end");
    expect(JSON.parse(w).rows.map((x: { text: string | null }) => x.text)).toEqual([null, null, "Is the packet filed?"]);
    // Root's own report (0600, root's) says which it held and why.
    const report = readFileSync(join(r.e.feed, "left-out.txt"), "utf8");
    expect(report).toContain(`message ${id(1)}: a number, an amount, an account shape, a stem or a private term: "Is the packet filed for Juniper?"`);
    expect(report).toContain(`message ${id(2)}:`);
    expect(statSync(join(r.e.feed, "left-out.txt")).mode & 0o777).toBe(0o600);
    // A clean long text goes as its cut excerpt, with nothing past it.
    const clean = "Is the packet filed? ".repeat(40).trim();
    writeFileSync(r.e.link, JSON.stringify(state({ [id(4)]: ask({ posted: t0, expires: t0 + 30 * C.DAY, q: { q: clean } }) })));
    expect(await r.tick()).toBe("uploaded");
    const ex = handed(r).rows[0].text as string;
    expect(ex.endsWith("...")).toBe(true);
    expect(clean.startsWith(ex.slice(0, -3))).toBe(true);
    expect(ex.length).toBeLessThan(clean.length);
    expect(existsSync(pinFile(r))).toBe(false);
  });

  test("round 2 (fix 1): an older raw pin is removed at the next tick, and none is left after a skipped or failed tick", async () => {
    const r = await enabled();
    mkdirSync(join(r.e.link, ".."), { recursive: true });
    const t0 = Date.parse("2026-12-01T00:00:00Z");
    writeFileSync(r.e.link, JSON.stringify(state({ [id(1)]: ask({ posted: t0, expires: t0 + 30 * C.DAY }) })));
    expect(await r.tick()).toBe("uploaded");
    // As an earlier build left it: the raw text, readable by the uploader.
    writeFileSync(pinFile(r), JSON.stringify({ live: 1, dm: DM, rows: [{ message: id(1), text: "Juniper's raw words", posted: t0, item: null }] }));
    expect(await r.tick()).toBe("up to date");
    expect(existsSync(pinFile(r))).toBe(false);
    // A held tick: the link's records gone.
    writeFileSync(pinFile(r), "{}");
    rmSync(r.e.link);
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P7 |\n");
    expect(await r.tick()).toBe("held: the link's records can't be read");
    expect(existsSync(pinFile(r))).toBe(false);
    // A failed upload.
    writeFileSync(r.e.link, JSON.stringify(state({ [id(2)]: ask({ posted: t0, expires: t0 + 30 * C.DAY }) })));
    r.ctl({ put: 3 });
    expect(await r.tick()).toBe("the upload failed");
    expect(handed(r).rows.length).toBe(1);
    expect(existsSync(pinFile(r))).toBe(false);
  });

  test("no outage fallback: records that can't be used upload nothing, keep no rows, say so in status at once and alarm after 10 minutes", async () => {
    const r = await enabled();
    const link = r.e.link;
    mkdirSync(join(link, ".."), { recursive: true });
    const t0 = Date.parse("2026-12-01T00:00:00Z");
    const good = JSON.stringify(state({ [id(1)]: ask({ posted: t0, expires: t0 + 30 * C.DAY }) }));
    writeFileSync(link, good);
    expect(await r.tick()).toBe("uploaded");
    // Round 2 of review, point 4: the alarm names why after the fixed words; one per episode and cause.
    const told = () => r.notices().filter((n) => n.startsWith(`tell surface-off ${C.LINK_UNREADABLE}`)).length;
    const status = () => readFileSync(join(r.e.feed, "status.txt"), "utf8");
    const feedFiles = () => readdirSync(r.e.feed).sort();
    const before = feedFiles();
    const cases: [string, () => void][] = [
      ["both copies missing", () => { rmSync(link, { force: true }); rmSync(`${link}.2`, { force: true }); }],
      ["both unparsable", () => { writeFileSync(link, "{"); writeFileSync(`${link}.2`, "not json"); }],
      ["messages absent", () => { writeFileSync(link, JSON.stringify(state({}, { messages: undefined }))); rmSync(`${link}.2`, { force: true }); }],
      ["an empty record", () => { writeFileSync(link, JSON.stringify(state({ [id(1)]: ask({ posted: t0, expires: t0 + 30 * C.DAY }), [id(2)]: {} }))); rmSync(`${link}.2`, { force: true }); }],
      ["an incomplete record", () => { writeFileSync(link, JSON.stringify(state({ [id(1)]: { kind: "ask", buttons: true } }))); rmSync(`${link}.2`, { force: true }); }],
    ];
    for (const [why, make] of cases) {
      const puts = r.puts().length;
      make();
      // Held at once, said in status at once, the alarm not yet.
      expect([why, await r.tick()]).toEqual([why, "held: the link's records can't be read"]);
      expect(status()).toContain(C.LINK_UNREADABLE);
      expect(told()).toBe(0);
      // A record change doesn't go up either: nothing new for the live list, and no cached rows republished.
      r.commit("state/PENDING.md", `| ID |\n|--|\n| P${Math.random()} |\n`);
      expect(await r.tick()).toBe("held: the link's records can't be read");
      expect(r.puts().length).toBe(puts);
      expect(existsSync(pinFile(r))).toBe(false);
      r.advance(C.LINK_GRACE);
      expect(await r.tick()).toBe("held: the link's records can't be read");
      expect(told()).toBe(1);
      expect(await r.tick()).toBe("held: the link's records can't be read");
      expect(told()).toBe(1);
      expect(r.puts().length).toBe(puts);
      // Reads recover: the alarm clears and the record change held meanwhile goes up, by the usual rules.
      writeFileSync(link, good);
      expect(await r.tick()).toBe("uploaded");
      expect(r.notices()).toContain("clear surfaceoff");
      expect(status()).not.toContain(C.LINK_UNREADABLE);
      expect(JSON.parse(readFileSync(join(r.e.feed, "state.json"), "utf8")).linkBad).toBeUndefined();
      expect(handed(r).rows.map((x: { message: string }) => x.message)).toEqual([id(1)]);
      writeFileSync(join(r.R, "notices"), "");
    }
    // Recovery with nothing changed meanwhile: the alarm clears, and nothing is due.
    rmSync(link);
    expect(await r.tick()).toBe("held: the link's records can't be read");
    r.advance(C.LINK_GRACE);
    expect(await r.tick()).toBe("held: the link's records can't be read");
    expect(told()).toBe(1);
    writeFileSync(link, good);
    expect(await r.tick()).toBe("up to date");
    expect(r.notices().at(-1)).toBe("clear surfaceoff");
    // The feed keeps no copy of the rows anywhere of its own: no last-rows file, nothing new beside its state.
    expect(feedFiles()).toEqual(before);
    expect(existsSync(join(r.e.feed, "waiting-last.json"))).toBe(false);
    // A usable copy with no open rows is the only way to an empty list.
    writeFileSync(link, JSON.stringify(state({})));
    expect(await r.tick()).toBe("uploaded");
    expect(handed(r).rows).toEqual([]);
  });

  test("round 2 (fix 6): the Worker's 409 DOWNGRADE reaches the alarm by name, through the real exporter's stderr and side.ts", async () => {
    const r = await enabled();
    r.ctl({ put409: (await import("../rootfs/opt/cain/surface/shared/v5.ts")).DOWNGRADE });
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P2 |\n");
    expect(await r.tick()).toBe("the upload failed");
    expect(r.notices().at(-1)).toBe(`tell surface-off ${C.REFUSED_NAMED} (exit 1); it retries soon`);
    r.ctl({ put409: "another commit at the stored snapshot's record revision" });
    r.advance(C.DAY);
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P3 |\n");
    expect(await r.tick()).toBe("the upload failed");
    expect(r.notices().at(-1)).toBe("tell surface-off the Worker refused it as a conflict: another commit at the stored snapshot's record revision (exit 1); it retries soon");
    expect(C.refusalOf("PUT x: push failed: status 409\nPUT x: 409 something")).toBeNull();
    expect(C.refusalOf("PUT x: push failed: no answer")).toBeNull();
  });

  test("before the link's records name his DM nothing is pinned and the snapshot stays version 4; no waiting.json is left behind (fix 6)", async () => {
    const r = await enabled();
    expect(r.puts().at(-1).a).not.toContain("--waiting");
    expect(existsSync(join(r.e.feed, "run", "waiting.json"))).toBe(false);
    // One left from before (pinned earlier) is removed at the next pin with nothing to send.
    writeFileSync(join(r.e.feed, "run", "waiting.json"), "{}");
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P3 |\n");
    expect(await r.tick()).toBe("uploaded");
    expect(existsSync(join(r.e.feed, "run", "waiting.json"))).toBe(false);
  });

  test("an edit to the hand-kept lines (state/surface.md) uploads too", async () => {
    const r = await enabled();
    r.commit("state/surface.md", "| Id |\n|--|\n| P1 |\n");
    expect(await r.tick()).toBe("uploaded");
    expect(C.touches(["state/surface.md"])).toBe(true);
  });
  // --- Round 2 of review (the round 1 verdicts on pull request 177) ------------------------------------------------
  const T0 = Date.parse("2026-12-01T00:00:00Z");
  const open1 = (o: Record<string, unknown> = {}) => ask({ posted: T0, expires: T0 + 30 * C.DAY, ...o });
  const statusOf = (r: Awaited<ReturnType<typeof enabled>>) => readFileSync(join(r.e.feed, "status.txt"), "utf8");
  const feedState = (r: Awaited<ReturnType<typeof enabled>>) => JSON.parse(readFileSync(join(r.e.feed, "state.json"), "utf8"));
  const toldOff = (r: Awaited<ReturnType<typeof enabled>>) => r.notices().filter((n) => n.startsWith(`tell surface-off ${C.LINK_UNREADABLE}`));
  const copies = (r: Awaited<ReturnType<typeof enabled>>, a: unknown, b: unknown) => {
    for (const [f, v] of [[r.e.link, a], [`${r.e.link}.2`, b]] as const) {
      if (v === null) rmSync(f, { force: true });
      else writeFileSync(f, typeof v === "string" ? v : JSON.stringify(v));
    }
  };

  test("point 1: the first tick after upgrading, neither link copy usable and an upload due, uploads nothing, says so and alarms after 10 minutes", async () => {
    const r = await enabled();
    // As 0.26.0 left the feed's state: no live list, no live key on the last upload.
    const s = feedState(r);
    delete s.live; delete s.last.waiting;
    writeFileSync(join(r.e.feed, "state.json"), JSON.stringify(s));
    copies(r, "{", null);
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P4 |\n");
    const calls = r.calls().length;
    expect(await r.tick()).toBe("held: the link's records can't be read");
    // Nothing ran at all: no dry run, no put, no version 4 in its place.
    expect(r.calls().length).toBe(calls);
    expect(statusOf(r)).toContain(`${C.LINK_UNREADABLE} (state.json: not JSON; state.json.2: missing or unreadable)`);
    expect(toldOff(r)).toEqual([]);
    r.advance(C.LINK_GRACE);
    expect(await r.tick()).toBe("held: the link's records can't be read");
    expect(toldOff(r).length).toBe(1);
    expect(r.calls().length).toBe(calls);
    // Only a usable read that shows no DM lets the version 4 go.
    copies(r, { next: 1, cards: {}, messages: {}, saveGen: 2 }, null);
    expect(await r.tick()).toBe("uploaded");
    expect(r.puts().at(-1).a).not.toContain("--waiting");
    expect(r.notices().at(-1)).toBe("clear surface");
  });

  test("point 2: an older copy never brings back rows the page moved past; the older copy used is said in status", async () => {
    const r = await enabled();
    copies(r, state({ [id(1)]: open1() }, { saveGen: 6 }), state({ [id(1)]: open1() }, { saveGen: 6 }));
    expect(await r.tick()).toBe("uploaded");
    const n1 = handed(r).live;
    // He answers: the link saves 7 in both copies.
    const answered = state({ [id(1)]: open1({ outcome: "answered" }) }, { saveGen: 7 });
    copies(r, answered, answered);
    expect(await r.tick()).toBe("uploaded");
    expect(handed(r).rows).toEqual([]);
    expect(feedState(r).live.gen).toBe(7);
    const n2 = handed(r).live;
    expect(n2).toBeGreaterThan(n1);
    // The newer copy (8) fails the check and the only usable one is from before his answer (6): held, never the
    // question again under a higher live number.
    const puts = r.puts().length;
    copies(r, state({ [id(1)]: open1() }, { saveGen: 6 }), state({ [id(1)]: open1(), [id(2)]: {} }, { saveGen: 8 }));
    expect(await r.tick()).toBe("held: the link's records can't be read");
    expect(statusOf(r)).toContain(`${C.LINK_UNREADABLE}: ${C.LINK_BEHIND} (save 6, 7 used; state.json.2: message ${id(2)}: digest)`);
    expect(r.puts().length).toBe(puts);
    expect(existsSync(pinFile(r))).toBe(false);
    r.advance(C.LINK_GRACE);
    expect(await r.tick()).toBe("held: the link's records can't be read");
    expect(toldOff(r).length).toBe(1);
    expect(toldOff(r)[0]).toContain(C.LINK_BEHIND);
    expect(feedState(r).live.n).toBe(n2);
    // The other copy catches up to the mark (7): used, and status says the newer one was set aside.
    copies(r, answered, state({ [id(1)]: open1(), [id(2)]: {} }, { saveGen: 8 }));
    expect(await r.tick()).toBe("up to date");
    expect(statusOf(r)).toContain(`the link's newer copy was set aside (state.json.2: message ${id(2)}: digest), so its other copy (save 7) was used`);
    expect(r.notices().at(-1)).toBe("clear surfaceoff");
    // Both copies past the mark: nothing said.
    const later = state({ [id(1)]: open1({ outcome: "answered" }) }, { saveGen: 9 });
    copies(r, later, later);
    expect(await r.tick()).toBe("up to date");
    expect(statusOf(r)).not.toContain("set aside");
    expect(feedState(r).live.gen).toBe(9);
    // The rule, pure: the chosen copy's generation and why the other was set aside.
    expect(C.linkRead(JSON.stringify(answered), "{")).toMatchObject({ gen: 7, older: "state.json.2: not JSON" });
    expect(C.linkRead(JSON.stringify(later), JSON.stringify(answered))).toMatchObject({ gen: 9, older: null });
    expect(C.linkRead(JSON.stringify(answered), null)).toMatchObject({ gen: 7, older: null });
    expect(C.linkRead(JSON.stringify(later), JSON.stringify(state({ [id(2)]: {} }, { saveGen: 3 })))).toMatchObject({ gen: 9, older: null });
  });

  test("point 3: posted must be a time the snapshot can write; a newer copy with a bad date loses to an older valid one, under the mark rule", async () => {
    for (const bad of [8.64e15 + 1, 253402300800000, 9e15]) {
      expect(C.messageProblem(id(1), ask({ posted: bad }))).toBe("posted");
      expect(C.messageOk(id(1), ask({ posted: bad }))).toBe(false);
    }
    expect(C.messageOk(id(1), ask({ posted: 253402300799999 }))).toBe(true);
    expect(C.messageOk(id(1), ask({ posted: NOW }))).toBe(true);
    const hi = state({ [id(1)]: open1({ posted: 9e15 }) }, { saveGen: 7 }), lo = state({ [id(1)]: open1() }, { saveGen: 6 });
    expect(C.linkRead(JSON.stringify(lo), JSON.stringify(hi))).toMatchObject({ gen: 6, older: `state.json.2: message ${id(1)}: posted` });
    const r = await enabled();
    // The mark at 6: the older valid copy is used, its row goes up with a real time, and status says so.
    copies(r, lo, lo);
    expect(await r.tick()).toBe("uploaded");
    copies(r, lo, hi);
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P5 |\n");
    expect(await r.tick()).toBe("uploaded");
    expect(handed(r).rows.map((x: { posted: number }) => new Date(x.posted).toISOString())).toEqual([new Date(T0).toISOString()]);
    expect(statusOf(r)).toContain("so its other copy (save 6) was used");
    // The mark at 7: the same pair is held.
    const seven = state({ [id(1)]: open1() }, { saveGen: 7 });
    copies(r, seven, seven);
    expect(await r.tick()).toBe("up to date");
    expect(feedState(r).live.gen).toBe(7);
    copies(r, lo, hi);
    expect(await r.tick()).toBe("held: the link's records can't be read");
    expect(statusOf(r)).toContain(`${C.LINK_BEHIND} (save 6, 7 used; state.json.2: message ${id(1)}: posted)`);
  });

  test("point 4: one bad record names itself, its id and field, in status and in the alarm", async () => {
    expect(C.messageProblem(id(1), ask({ q: { q: 7 } }))).toBe("q.q");
    expect(C.messageProblem(id(1), {})).toBe("digest");
    expect(C.messageProblem("nope", ask())).toBe("its id");
    expect(C.linkProblem(state({ [id(1)]: ask(), [id(2)]: ask({ expires: "soon" }) }))).toBe(`message ${id(2)}: expires`);
    expect(C.linkProblem(state({ nope: ask() }))).toBe('message "nope": its id');
    expect(C.linkProblem(state({}, { messages: undefined }))).toBe("no messages");
    expect(C.linkProblem(state({}, { dm: "x" }))).toBe("dm");
    const r = await enabled();
    copies(r, state({ [id(1)]: open1(), [id(3)]: open1({ item: 8 }) }), null);
    expect(await r.tick()).toBe("held: the link's records can't be read");
    const why = `${C.LINK_UNREADABLE} (state.json: message ${id(3)}: item; state.json.2: missing or unreadable)`;
    expect(statusOf(r)).toContain(why);
    r.advance(C.LINK_GRACE);
    await r.tick();
    expect(toldOff(r)).toEqual([`tell surface-off ${why}`]);
  });

  test("point 4: every kind of record the link writes, made by the link's own code, passes the check", async () => {
    const { rig: linkRig, BOT } = await import("./link-rig.ts");
    const { STOP, ROTATION_PREFIX } = await import("../rootfs/opt/cain/link/core.ts");
    const r = linkRig();
    (r.link as any).d.armDrill = () => ({ ok: true });
    await r.link.ask({ text: "Is the packet filed?", options: ["Filed", "Not filed"], item: "none", question: "Q1" });
    await r.link.morning("## Sat\nNothing needs you today.");
    expect((await r.link.rotationCard("a1b2c3d4e5f6")).status).toBe("posted");
    expect((await r.link.drillCard("verdict-fail", "0.19.1")).status).toBe("posted");
    expect((await r.link.drillPage("refused", "refused:0123456789abcdef", { armed: "0.19.1" })).status).toBe("posted");
    expect((await r.link.drillPage("damaged", "damaged:0123456789abcdef")).status).toBe("posted");
    expect((await r.link.retryCard("ship-46-cain-01234567", "claim")).status).toBe("posted");
    // A tap on a message the link has no record of: its legacy record.
    const stray = r.snowflake(r.t.now - C.HOUR);
    r.posted[stray] = { id: stray, content: "an old card", author: { id: BOT }, components: [{ type: 1, components: [{ type: 2, style: 1, label: "Done", custom_id: `${ROTATION_PREFIX}a1b2c3d4e5f6` }] }] };
    await r.tap(structuredClone(r.msg(stray)), `${ROTATION_PREFIX}a1b2c3d4e5f6`);
    // Cain's plain reply carries the moving Stop; his tap on it posts the link's Stop card (Turn back on).
    const reply = r.snowflake();
    r.posted[reply] = { id: reply, content: "Moved swim to 4:30.", author: { id: BOT }, components: [] };
    await r.link.sent({ tool: "reply", ids: [reply], question: false });
    const plainSeen = r.state().messages[reply]?.kind;
    // The calendar specialist doesn't take the tap, so the link posts its own Stop card.
    r.harnessDown.down = true;
    await r.tap(structuredClone(r.msg(reply)), STOP);
    await r.link.whenStopPlaced();
    const s = r.state();
    const kinds = new Set(Object.values(s.messages).map((m) => `${m.kind}:${(m.question ?? "").split(":")[0]}`));
    expect(plainSeen).toBe("plain");
    for (const k of ["ask:Q1", "morning:morning", "notice:rotation", "notice:drill", "notice:drill-page", "notice:retry", "legacy:", "card:stop"])
      expect([k, kinds.has(k)]).toEqual([k, true]);
    for (const [mid, m] of Object.entries(s.messages)) expect([mid, m.kind, C.messageProblem(mid, m)]).toEqual([mid, m.kind, null]);
    // The whole copy as the link keeps it, with a DM id of Discord's own shape.
    expect(C.linkProblem({ ...s, dm: DM })).toBeNull();
    // What is open among them: the ask, the rotation, drill, drill page with Clear and retry cards, never the
    // morning message, plain replies, the legacy record or the Stop card.
    const w = C.waitingOf({ ...s, dm: DM }, r.t.now)!;
    const q = (m: string) => s.messages[m].question;
    expect(w.rows.map((x) => q(x.message)!.split(":")[0]).sort()).toEqual(["Q1", "drill", "drill-page", "retry", "rotation"]);
  });

  test("point 5: a held tick still beats and writes its status", async () => {
    const r = await enabled();
    copies(r, null, null);
    const st = join(r.e.feed, "status.txt");
    const { utimesSync } = await import("node:fs");
    utimesSync(st, new Date(1000), new Date(1000));
    writeFileSync(st, "surface feed: old\n");
    utimesSync(st, new Date(1000), new Date(1000));
    const before = Date.now() - 1000;
    expect(await r.tick()).toBe("held: the link's records can't be read");
    expect(statSync(st).mtimeMs).toBeGreaterThan(before);
    expect(statusOf(r)).toStartWith("surface feed: held: the link's records can't be read");
    // The hold beats itself too, not only the status write after it.
    expect(readFileSync(join(OPT, "feed", "main.ts"), "utf8")).toMatch(/if \(live\.bad\) \{\n\s+beat\(\);/);
  });

  // Review round 1 of 0.27.1, point 2: one notice per refusal episode, whatever moves under it.
  test("several commits and live-row changes under one standing refusal send one notice; a later retry outcome sends one more", async () => {
    const r = await enabled();
    const offs = () => r.notices().filter((n) => n.startsWith("tell surface-off"));
    r.ctl({ check: C.EXIT_REFUSED });
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P90 |\n");
    expect(await r.tick()).toBe("the check failed");
    for (let i = 0; i < 3; i++) {
      r.commit("state/PENDING.md", `| ID |\n|--|\n| P${91 + i} |\n`);
      expect(await r.tick()).toBe("the check failed");
      copies(r, state({ [id(10 + i)]: open1() }), null);
      expect(await r.tick()).toBe("the check failed");
    }
    expect(feedState(r).wait.kind).toBe("change");
    expect(offs()).toEqual(["tell surface-off the check failed (exit 5), 10 rows in, 8 up; it waits for the next change to your list"]);
    r.ctl({ check: 1 });
    copies(r, state({ [id(20)]: open1() }), null);
    expect(await r.tick()).toBe("the check failed");
    expect(offs().length).toBe(2);
    expect(offs().at(-1)).toEndWith("; it retries soon");
  });

  test("point 6: a change in the live rows retries at once, after a failed dry run and after a failed upload", async () => {
    const r = rig();
    expect(await r.tick()).toBe("the key list doesn't list the feed's key alone");
    r.keys(`${r.entry()}\n${r.oldId}:b2xk:retired\n`);
    r.worker.active = new Set([r.entry().split(":")[0]]);
    r.ctl({ check: 1 });
    expect(await r.tick()).toBe("dry run sent");
    expect(await r.tick()).toBe("the dry run failed; it runs again later");
    copies(r as never, state({ [id(1)]: open1() }), null);
    expect(await r.tick()).toBe("dry run sent");
    r.ctl({});
    const e = await enabled();
    copies(e, state({ [id(1)]: open1() }), null);
    e.ctl({ put: 3 });
    expect(await e.tick()).toBe("the upload failed");
    e.ctl({});
    expect(await e.tick()).toBe("the last try failed; it retries soon");
    copies(e, state({ [id(1)]: open1({ outcome: "answered" }) }), null);
    expect(await e.tick()).toBe("uploaded");
    expect(handed(e).rows).toEqual([]);
  });

  test("point 7: root's filter and the exporter run with the same environment, the put host included, and hold the same texts", async () => {
    const { exporterEnv } = await import("../rootfs/opt/cain/feed/side.ts");
    const PUT_HOST = C.PUT_HOST;
    const tokens = { id: "id-x", secret: "secret-x", token: "token-x" };
    const plain = exporterEnv(undefined, "/h"), put = exporterEnv(tokens, "/h");
    expect(plain.SURFACE_PUT_HOST).toBe(PUT_HOST);
    const { SURFACE_ACCESS_CLIENT_ID, SURFACE_ACCESS_CLIENT_SECRET, SURFACE_PUBLISHER_TOKEN, ...rest } = put;
    expect([SURFACE_ACCESS_CLIENT_ID, SURFACE_ACCESS_CLIENT_SECRET, SURFACE_PUBLISHER_TOKEN]).toEqual(["id-x", "secret-x", "token-x"]);
    expect(rest).toEqual(plain);
    // Each run with its own real environment: root's filter (feed/main.ts filterText) and the real exporter run
    // through side.ts with the tokens, as the put runs it.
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
    const d = feed.digests()!;
    feed.pin(tip, d);
    const texts = ["Is the packet filed?", "Is the packet filed for Juniper?", "Pay $40 for the shed?", "Robin, is the packet filed?", "Tidy the shed this weekend?"];
    const msg = (n: number) => String(200000000000000000n + BigInt(n));
    const root = feed.filterText(d);
    const rootHeld = texts.map((t, i) => (root(t).held ? msg(i + 1) : null)).filter(Boolean).sort();
    feed.pinWaiting(JSON.stringify({ live: 1, dm: DM, rows: texts.map((t, i) => ({ message: msg(i + 1), text: t, posted: T0 + i, item: null })) }));
    const run = join(r.e.feed, "run"), report = join(r.e.feed, "key", "tokened-report.txt");
    const p = Bun.spawnSync([process.execPath, join(OPT, "feed", "side.ts"), "export"], {
      stdin: Buffer.from(JSON.stringify({ tokens, args: ["--record", join(run, "record"), "--private-terms", join(run, "policy", "private-terms.txt"),
        "--added-terms", join(run, "policy", "added-terms.txt"), "--config", join(run, "policy", "exporter.json"), "--key", join(r.e.feed, "key", "surface.key"),
        "--unattended", "--waiting", join(run, "waiting.json"), "--dry-run", "--report", report] })),
      env: { ...process.env, SURFACE_KEY_DIR: join(r.e.feed, "key"), SURFACE_HOME: join(r.e.feed, "uploader"), SURFACE_EXPORTER: r.e.exporter }, stdout: "pipe", stderr: "pipe" });
    expect(JSON.parse(p.stdout.toString().trim().split("\n").pop()!).code).toBe(0);
    const exporterHeld = readFileSync(report, "utf8").split("\n").map((l) => /^message (\d+): /.exec(l)?.[1]).filter(Boolean).sort();
    expect(exporterHeld).toEqual(rootHeld);
    expect(rootHeld).toEqual([msg(2), msg(3), msg(4)]);
  }, 30_000);

  test("point 8: an upload fails and the rows return to an earlier set: a higher live number, version 5, no waiting.json", async () => {
    const r = await enabled();
    copies(r, state({ [id(1)]: open1() }), null);
    expect(await r.tick()).toBe("uploaded");
    const n1 = handed(r).live;
    copies(r, state({ [id(1)]: open1(), [id(2)]: open1({ posted: T0 + 1 }) }), null);
    r.ctl({ put: 3 });
    expect(await r.tick()).toBe("the upload failed");
    const n2 = handed(r).live;
    expect(n2).toBeGreaterThan(n1);
    expect(existsSync(pinFile(r))).toBe(false);
    r.ctl({});
    // Back to the first set: retried at once (point 6), under a number above both, never n1 again.
    copies(r, state({ [id(1)]: open1() }), null);
    expect(await r.tick()).toBe("uploaded");
    expect(r.puts().at(-1).a).toContain("--waiting");
    expect(handed(r).live).toBeGreaterThan(n2);
    expect(handed(r).rows.map((x: { message: string }) => x.message)).toEqual([id(1)]);
    expect(feedState(r).live.n).toBe(handed(r).live);
    expect(existsSync(pinFile(r))).toBe(false);
  });

  test("point 8: the link's copy loses its dm after a live list started: still version 5 under the DM seen, same live number", async () => {
    const r = await enabled();
    copies(r, state({ [id(1)]: open1() }), null);
    expect(await r.tick()).toBe("uploaded");
    const n1 = handed(r).live;
    copies(r, state({ [id(1)]: open1() }, { dm: undefined }), null);
    expect(await r.tick()).toBe("up to date");
    expect(feedState(r).live).toMatchObject({ n: n1, dm: DM });
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P6 |\n");
    expect(await r.tick()).toBe("uploaded");
    expect(r.puts().at(-1).a).toContain("--waiting");
    expect(handed(r)).toMatchObject({ live: n1, dm: DM });
    expect(existsSync(pinFile(r))).toBe(false);
  });

  test("point 8: tick() throws after the rows were pinned: no waiting.json, and the next upload carries the same live number as version 5", async () => {
    const r = await enabled();
    copies(r, state({ [id(1)]: open1() }), null);
    // left-out.txt as a folder with something in it: its write, after the pin and the check, throws.
    rmSync(join(r.e.feed, "left-out.txt"), { force: true });
    mkdirSync(join(r.e.feed, "left-out.txt"));
    writeFileSync(join(r.e.feed, "left-out.txt", "x"), "");
    const puts = r.puts().length;
    expect(await r.tick()).toStartWith("stopped: ");
    expect(r.puts().length).toBe(puts);
    const check = r.calls().map((l) => JSON.parse(l)).filter((x) => x.a.includes("--dry-run")).at(-1);
    expect(check.a).toContain("--waiting");
    const n = JSON.parse(check.w).live;
    expect(feedState(r).live.n).toBe(n);
    expect(existsSync(pinFile(r))).toBe(false);
    rmSync(join(r.e.feed, "left-out.txt"), { recursive: true });
    expect(await r.tick()).toBe("uploaded");
    expect(r.puts().at(-1).a).toContain("--waiting");
    expect(handed(r).live).toBe(n);
    expect(existsSync(pinFile(r))).toBe(false);
  });
});


// Cain 0.27.5: the site filter's card. The link's root socket is a stand-in that, like the link, posts a card only for the request
// pending names and records it in its own records (a feedDry message with the generation), so the feed sees it there; a retirement
// takes off every open card but the one pending names.
describe("0.27.5: the filter card", () => {
  const stOf = (r: { e: Env }) => JSON.parse(readFileSync(join(r.e.feed, "state.json"), "utf8"));
  function withLink(r: { e: Env }) {
    const calls: [string, any][] = [];
    const s = { up: true, seq: 1 };
    const linkFile = r.e.link;
    const records = () => (existsSync(linkFile) ? JSON.parse(readFileSync(linkFile, "utf8")) : { next: 1, cards: {}, messages: {}, saveGen: 1 });
    const keep = (st: any) => { st.saveGen = (st.saveGen ?? 0) + 1; writeFileSync(linkFile, JSON.stringify(st)); };
    r.e.toLink = async (path, body: any) => {
      calls.push([path, JSON.parse(JSON.stringify(body))]);
      if (!s.up) return null;
      const w = readPending(r.e.feed);
      const waits = w.state === "ok" ? w.rec.gen : null;
      const st = records();
      if (body.retire) {
        for (const m of Object.values(st.messages) as any[]) if (m.feedDry && !m.outcome && m.feedDry.gen !== waits) m.outcome = "expired";
        keep(st);
        return { status: 200, body: { status: "done" } };
      }
      if (waits !== body.gen) return { status: 400, body: { error: waits ? "another filter run waits" : "no filter run waits" } };
      if ((Object.values(st.messages) as any[]).some((m) => m.feedDry?.gen === body.gen && !m.outcome)) return { status: 200, body: { status: "open" } };
      st.messages[String(1300000000000000000 + s.seq++)] = { digest: "d", until: Date.parse("2027-01-01T00:00:00Z"), kind: "notice", buttons: true, item: "none",
        question: `feed-dry:${body.gen}`, posted: Date.parse("2026-12-01T00:00:00Z"), expires: null, feedDry: { id: body.id, gen: body.gen } };
      keep(st);
      return { status: 200, body: { status: "posted" } };
    };
    const posts = () => calls.filter(([, b]) => b.counts);
    const retires = () => calls.filter(([, b]) => b.retire);
    return { calls, s, posts, retires, records, keep };
  }
  const waiting = (r: { e: Env }) => { const w = readPending(r.e.feed); if (w.state !== "ok") throw new Error(w.state); return w.rec; };
  const COUNTS10 = { rowsIn: 10, term: 1, word: 1, other: 0, up: 8, vocab: 0, allow: 0 };

  test("a dry run is one request: one generation in pending (root's 0600, with the run, the filter digest and the exporter), one card", async () => {
    const r = await rotated();
    const l = withLink(r);
    expect(await r.tick()).toBe("dry run sent");
    const id = r.notices().find((n) => n.startsWith("tell surface-dryrun"))!.split(" ")[2];
    const w = waiting(r);
    expect(w).toMatchObject({ id, gen: expect.stringMatching(/^[0-9a-f]{16}$/), owner: expect.stringMatching(/^[0-9a-f]{16}$/), exporter: expect.stringMatching(/^[0-9a-f]{16}$/) });
    expect(statSync(join(r.e.feed, "pending")).mode & 0o777).toBe(0o600);
    expect(l.posts()).toEqual([["/feed-dry", { id, gen: w.gen, counts: COUNTS10 }]]);
    expect(stOf(r).card).toMatchObject({ id, gen: w.gen, state: "posted" });
    expect(stOf(r).dry[id]).toMatchObject({ gen: w.gen, exporter: w.exporter });
    for (let i = 0; i < 3; i++) expect(await r.tick()).toBe("uploads are off until the owner enables the dry run");
    expect(l.posts().length).toBe(1);
    expect(r.notices().filter((n) => n.startsWith("tell surface-dryrun")).length).toBe(1);
    // His tap commits the generation; the next tick uploads, and pending is consumed for good.
    await approve(r);
    expect(readDecision(r.e.feed, "enabled")).toEqual({ id, gen: w.gen, owner: w.owner, exporter: w.exporter });
    expect(await r.tick()).toBe("uploaded");
    expect(existsSync(join(r.e.feed, "pending"))).toBe(false);
  });

  test("review round 1, point 1: a run id that recurs is a new request: the old approval of the same id never turns it on", async () => {
    const r = await rotated();
    const l = withLink(r);
    expect(await r.tick()).toBe("dry run sent");
    const first = await approve(r);
    expect(await r.tick()).toBe("uploaded");
    const puts = r.puts().length;
    // The filter changes, and the new run's report and counts are the same, so its id is too.
    appendFileSync(join(r.e.policy, "private-terms.txt"), "Changed\n");
    expect(await r.tick()).toBe("dry run sent");
    const second = waiting(r);
    expect(second.id).toBe(first.id);
    expect(second.gen).not.toBe(first.gen);
    expect(readDecision(r.e.feed, "enabled")).toMatchObject({ id: first.id, gen: first.gen });
    for (let i = 0; i < 2; i++) expect(await r.tick()).toBe("uploads are off until the owner enables the dry run");
    expect(r.puts().length).toBe(puts);
    expect(l.posts().map(([, b]) => b.gen)).toEqual([first.gen, second.gen]);
    // Only the new generation turns it on: the old one is already spent, and writes nothing new.
    expect((await commit(r.e.feed, "enabled", first.gen)).status).toBe("already");
    expect((await commit(r.e.feed, "declined", first.gen)).status).toBe("decided");
    expect(waiting(r).gen).toBe(second.gen);
    await approve(r);
    expect(await r.tick()).toBe("uploaded");
  });

  test("Turn on after the filter changed uploads nothing: a new dry run and a new card follow", async () => {
    const r = await rotated();
    const l = withLink(r);
    expect(await r.tick()).toBe("dry run sent");
    const a = await approve(r);
    appendFileSync(join(r.e.policy, "private-terms.txt"), "Changed\n");
    r.ctl({ words: "after the change" });
    expect(await r.tick()).toBe("dry run sent");
    expect(r.puts().length).toBe(0);
    const b = waiting(r);
    expect(b.id).not.toBe(a.id);
    expect(l.posts().map(([, x]) => x.gen)).toEqual([a.gen, b.gen]);
    expect(await r.tick()).toBe("uploads are off until the owner enables the dry run");
    expect(r.puts().length).toBe(0);
  });

  test("review round 1, point 2: a tap while the feed holds its lock is busy and writes nothing; the shell command takes the same lock", async () => {
    const r = await rotated();
    withLink(r);
    expect(await r.tick()).toBe("dry run sent");
    const w = waiting(r);
    const fd = takeLock(join(r.e.feed, ".lock"))!;
    try {
      expect((await commit(r.e.feed, "enabled", w.gen)).status).toBe("busy");
      expect(await feedCli(["enable", w.gen], r.e.feed, 0)).toMatchObject({ code: 75 });
      expect(await makeFeed(r.e).tick()).toBe("another run holds the lock");
    } finally { closeSync(fd); }
    expect(existsSync(join(r.e.feed, "enabled"))).toBe(false);
    expect(waiting(r).gen).toBe(w.gen);
    expect((await commit(r.e.feed, "enabled", w.gen)).status).toBe("done");
  });

  test("review round 1, point 2: a failed run ends the waiting request: pending is consumed and its open card retired", async () => {
    const r = await rotated();
    const l = withLink(r);
    expect(await r.tick()).toBe("dry run sent");
    const w = waiting(r);
    appendFileSync(join(r.e.policy, "private-terms.txt"), "Changed\n");
    r.ctl({ check: 1 });
    expect(await r.tick()).toBe("dry run sent");
    expect(existsSync(join(r.e.feed, "pending"))).toBe(false);
    expect(stOf(r).card).toBeUndefined();
    expect(l.retires()).toEqual([["/feed-dry", { retire: true }]]);
    expect((Object.values(l.records().messages) as any[]).find((m) => m.feedDry?.gen === w.gen).outcome).toBe("expired");
    expect((await commit(r.e.feed, "enabled", w.gen)).status).toBe("none");
  });

  test("review round 1, point 3: a pending that couldn't be written is written again from the kept request, and the card follows", async () => {
    const r = await rotated();
    const l = withLink(r);
    // pending can't be written: a folder stands in its place.
    mkdirSync(join(r.e.feed, "pending", "x"), { recursive: true });
    expect(await r.tick()).toBe("dry run sent");
    expect(stOf(r).card).toMatchObject({ state: "owed" });               // the request is kept even so
    expect(readFileSync(join(r.e.feed, "status.txt"), "utf8")).toContain("the waiting run couldn't be written");
    expect(l.posts().length).toBe(1);                                    // refused: no request waits
    rmSync(join(r.e.feed, "pending"), { recursive: true });
    r.advance(5 * C.MIN);
    expect(await r.tick()).toBe("uploads are off until the owner enables the dry run");
    expect(waiting(r).gen).toBe(stOf(r).card.gen);
    expect(stOf(r).card.state).toBe("posted");
    // pending removed by hand: written again at the next tick
    rmSync(join(r.e.feed, "pending"));
    await r.tick();
    expect(waiting(r).gen).toBe(stOf(r).card.gen);
  });

  test("review round 1, point 3: a card the link hasn't taken after the 40-minute step is told through notice.sh, once; it clears once taken", async () => {
    const r = await rotated();
    const l = withLink(r);
    l.s.up = false;
    expect(await r.tick()).toBe("dry run sent");
    expect(r.notices().filter((n) => n.startsWith("tell surface-dryrun")).length).toBe(1);
    expect(stOf(r).card).toMatchObject({ state: "owed", n: 1 });
    expect(readFileSync(join(r.e.feed, "status.txt"), "utf8")).toContain("the link didn't take the filter card (no answer)");
    await r.tick();                                          // 2 minutes later: within the 5 minute backoff
    expect(l.calls.length).toBe(1);
    for (const wait of [5, 10, 20, 40]) {
      expect(r.notices().some((n) => n.startsWith("tell surface-card"))).toBe(false);
      r.advance(wait * C.MIN);
      await r.tick();
    }
    expect(l.calls.length).toBe(5);
    expect(r.notices().filter((n) => n.startsWith("tell surface-card"))).toEqual(["tell surface-card tried 5 times"]);
    r.advance(60 * C.MIN);
    await r.tick();
    expect(r.notices().filter((n) => n.startsWith("tell surface-card")).length).toBe(1);
    l.s.up = true;
    r.advance(60 * C.MIN);
    await r.tick();
    expect(stOf(r).card.state).toBe("posted");
    expect(r.notices().at(-1)).toBe("clear surfacecard");
    // Its text names the way round in DOCS, with no command
    const t = Bun.spawnSync(["bash", join(OPT, "notice.sh"), "text", "surface-card", "tried 5 times"]).stdout.toString();
    expect(t).toContain("couldn't post the card");
    expect(t).toContain("under The surface feed, The filter card");
    expect(t).not.toMatch(/docker|sudo|\/data\/|bun /);
  });

  test("review round 1, point 4: a posted card the link no longer holds live (expired, replaced, or no records) is owed again; unreadable records are not", async () => {
    const r = await rotated();
    const l = withLink(r);
    expect(await r.tick()).toBe("dry run sent");
    const gen = waiting(r).gen;
    // expired in the link's records
    const st = l.records();
    for (const m of Object.values(st.messages) as any[]) if (m.feedDry) m.outcome = "expired";
    l.keep(st);
    await r.tick();
    expect(l.posts().length).toBe(2);
    // no records at all: owed again, and posted
    rmSync(r.e.link);
    await r.tick();
    expect(l.posts().length).toBe(3);
    await r.tick();
    expect(l.posts().length).toBe(3);
    // unreadable: the card stays posted and is checked again next minute
    const before = l.posts().length;
    writeFileSync(r.e.link, "{not json");
    await r.tick();
    expect(l.posts().length).toBe(before);
    expect(stOf(r).card.state).toBe("posted");
    expect(stOf(r).card.gen).toBe(gen);
  });

  test("after the upload the feed asks the link to retire the card, once, naming the generation he turned on", async () => {
    const r = await rotated();
    const l = withLink(r);
    expect(await r.tick()).toBe("dry run sent");
    const w = await approve(r);
    expect(await r.tick()).toBe("uploaded");
    expect(l.retires()).toEqual([["/feed-dry", { retire: true, gen: w.gen, uploaded: expect.any(Number) }]]);
    expect(stOf(r).retire).toBeUndefined();
    expect(r.notices()).toContain("clear surfacedry");
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P2 |\n");
    expect(await r.tick()).toBe("uploaded");
    expect(l.retires().length).toBe(1);
  });

  test("review round 1, point 9: a retirement owed while the link is down survives a newer run; both go once it is back, the retirement first", async () => {
    const r = await rotated();
    const l = withLink(r);
    expect(await r.tick()).toBe("dry run sent");
    const a = await approve(r);
    l.s.up = false;
    expect(await r.tick()).toBe("uploaded");
    expect(stOf(r).retire).toMatchObject({ gen: a.gen, uploaded: expect.any(Number) });
    // A newer run arrives (the policy changed) while the link is still down.
    appendFileSync(join(r.e.policy, "private-terms.txt"), "Changed\n");
    r.ctl({ words: "after the change" });
    expect(await r.tick()).toBe("dry run sent");
    const b = waiting(r);
    expect(stOf(r).retire).toMatchObject({ gen: a.gen, uploaded: expect.any(Number) });
    expect(stOf(r).card).toMatchObject({ gen: b.gen, state: "owed" });
    l.s.up = true;
    r.advance(C.HOUR);
    await r.tick();
    const sent = l.calls.slice(-2).map(([, x]) => (x.retire ? "retire" : x.gen));
    expect(sent).toEqual(["retire", b.gen]);
    expect(stOf(r).retire).toBeUndefined();
    expect(stOf(r).card.state).toBe("posted");
    expect((Object.values(l.records().messages) as any[]).find((m) => m.feedDry?.gen === b.gen).outcome).toBeUndefined();
  });

  test("his Keep off (declined) takes the dry run's alarm down and keeps it quiet; nothing goes up", async () => {
    const r = await rotated();
    withLink(r);
    expect(await r.tick()).toBe("dry run sent");
    expect((await commit(r.e.feed, "declined", waiting(r).gen)).status).toBe("done");
    expect(await r.tick()).toBe("uploads are off until the owner enables the dry run");
    expect(r.notices()).toContain("clear surfacedry");
    expect(stOf(r).card.state).toBe("declined");
    const n = r.notices().length;
    for (let i = 0; i < 3; i++) expect(await r.tick()).toBe("uploads are off until the owner enables the dry run");
    expect(r.notices().length).toBe(n);
    expect(r.puts().length).toBe(0);
  });

  test("review round 1, point 8: Keep off isn't sticky: a new request clears it and gets its own card, which can be turned on", async () => {
    const r = await rotated();
    const l = withLink(r);
    expect(await r.tick()).toBe("dry run sent");
    const a = waiting(r);
    expect((await commit(r.e.feed, "declined", a.gen)).status).toBe("done");
    await r.tick();
    appendFileSync(join(r.e.policy, "private-terms.txt"), "Changed\n");
    expect(await r.tick()).toBe("dry run sent");
    const b = waiting(r);
    expect(b.id).toBe(a.id);                                  // the same run id, a new request
    expect(b.gen).not.toBe(a.gen);
    expect(existsSync(join(r.e.feed, "declined"))).toBe(false);
    expect(l.posts().map(([, x]) => x.gen)).toEqual([a.gen, b.gen]);
    expect(r.notices().filter((n) => n.startsWith("tell surface-dryrun")).length).toBe(2);
    await approve(r);
    expect(await r.tick()).toBe("uploaded");
  });

  test("review round 1, point 5: the shell command at the Pi takes the exact generation: root only, the same compare-and-commit as the tap", async () => {
    const r = await rotated();
    withLink(r);
    expect(await r.tick()).toBe("dry run sent");
    const w = waiting(r);
    expect(await feedCli(["waiting"], r.e.feed, 1000)).toMatchObject({ code: 1, out: expect.stringContaining("only root") });
    expect((await feedCli(["enable", w.gen], r.e.feed, 1000)).code).toBe(1);
    // Review round 2, point 6: with no generation it shows the waiting run's counts and generation and asks for it as the argument.
    for (const args of [["waiting"], ["enable"]]) {
      const shown = await feedCli(args, r.e.feed, 0);
      expect(shown.code).toBe(2);
      expect(shown.out).toContain("of 10 rows checked, 8 would go up and 2 would stay home (1 for a private term, 1 for an unknown or name-like word)");
      expect(shown.out).toContain(`its generation is ${w.gen}`);
      expect(shown.out).toContain(`give it as the argument: bun /opt/cain/feed/main.ts enable ${w.gen}`);
    }
    expect(await feedCli(["enable", "f".repeat(16)], r.e.feed, 0)).toMatchObject({ code: 1, out: expect.stringContaining("another filter run") });
    expect((await feedCli(["enable", "nope"], r.e.feed, 0)).code).toBe(1);
    expect(existsSync(join(r.e.feed, "enabled"))).toBe(false);
    expect(await feedCli(["enable", w.gen], r.e.feed, 0)).toMatchObject({ code: 0, out: expect.stringContaining("turned on") });
    expect(readFileSync(join(r.e.feed, "enabled"), "utf8")).toBe(`${w.id} ${w.gen} ${w.owner} ${w.exporter}\n`);
    expect(existsSync(join(r.e.feed, "pending"))).toBe(false);
    expect(await feedCli(["enable", w.gen], r.e.feed, 0)).toMatchObject({ code: 0, out: expect.stringContaining("already") });
    expect(await r.tick()).toBe("uploaded");
    // DOCS gives this command, never a copy of pending into enabled.
    const docs = readFileSync(join(import.meta.dir, "..", "DOCS.md"), "utf8");
    expect(docs).toContain("bun /opt/cain/feed/main.ts enable <generation>");
    expect(docs).not.toContain("cat /data/surface-feed/pending > /data/surface-feed/enabled");
  });

  test("a dry run waiting from before 0.27.5 gets a request and its card after installing, from its line, with no new dry run", async () => {
    const r = await rotated();
    expect(await r.tick()).toBe("dry run sent");             // no link reached: as an older version left it, then
    const st = stOf(r);
    const id = st.raised["surface-dryrun"].split(" ")[0];
    delete st.card; delete st.dry[id].gen; delete st.dry[id].exporter;
    writeFileSync(join(r.e.feed, "state.json"), JSON.stringify(st));
    rmSync(join(r.e.feed, "pending"));
    const checks = r.calls().filter((c) => JSON.parse(c).a.includes("--dry-run")).length;
    const l = withLink(r);
    expect(await r.tick()).toBe("uploads are off until the owner enables the dry run");
    const w = waiting(r);
    expect(w.id).toBe(id);
    expect(l.posts()).toEqual([["/feed-dry", { id, gen: w.gen, counts: COUNTS10 }]]);
    expect(r.calls().filter((c) => JSON.parse(c).a.includes("--dry-run")).length).toBe(checks);
    await approve(r);
    expect(await r.tick()).toBe("uploaded");
  });

  test("review round 2, point 3: an enabled whose filter digest or exporter isn't the feed's own record of that generation uploads nothing", async () => {
    for (const field of ["owner", "exporter"] as const) {
      const r = await rotated();
      withLink(r);
      expect(await r.tick()).toBe("dry run sent");
      const w = await approve(r);
      // pending is gone (consumed by the commit): the check reads the feed's own record, st.dry
      expect(existsSync(join(r.e.feed, "pending"))).toBe(false);
      expect(stOf(r).dry[w.id]).toMatchObject({ gen: w.gen, owner: w.owner, exporter: w.exporter });
      const bad = { ...w, [field]: "9".repeat(16) };
      writeFileSync(join(r.e.feed, "enabled"), `${bad.id} ${bad.gen} ${bad.owner} ${bad.exporter}\n`);
      expect(await r.tick()).not.toBe("uploaded");
      expect(r.puts().length).toBe(0);
    }
  });

  test("review round 2, point 3: an id-only enabled (before generations) never matches a later run with the same id", async () => {
    const r = await rotated();
    const l = withLink(r);
    expect(await r.tick()).toBe("dry run sent");
    // As 0.27.4 left it: the run approved by hand by its id alone, made before generations.
    const st = stOf(r);
    const id = st.card.id;
    delete st.card; delete st.dry[id].gen; delete st.dry[id].exporter;
    writeFileSync(join(r.e.feed, "state.json"), JSON.stringify(st));
    rmSync(join(r.e.feed, "pending"));
    writeFileSync(join(r.e.feed, "enabled"), `${id}\n`);
    expect(await r.tick()).toBe("uploaded");
    const puts = r.puts().length;
    // A later run with the same id is a new request with its own generation: the id alone no longer turns it on.
    appendFileSync(join(r.e.policy, "private-terms.txt"), "Changed\n");
    expect(await r.tick()).toBe("dry run sent");
    const w = waiting(r);
    expect(w.id).toBe(id);
    expect(stOf(r).dry[id].gen).toBe(w.gen);
    for (let i = 0; i < 2; i++) expect(await r.tick()).toBe("uploads are off until the owner enables the dry run");
    expect(r.puts().length).toBe(puts);
    expect(l.posts().at(-1)![1].gen).toBe(w.gen);
    await approve(r);
    expect(await r.tick()).toBe("uploaded");
  });

  test("review round 2, point 5: the feed lets go of its lock around its call to the link, and reads the answer again after it", async () => {
    const r = await rotated();
    const l = withLink(r);
    const call = r.e.toLink!;
    const free: boolean[] = [];
    r.e.toLink = async (path, body: any) => {
      const fd = takeLock(join(r.e.feed, ".lock"));
      free.push(fd !== null);
      if (fd !== null) closeSync(fd);
      const res = await call(path, body);
      // His tap lands while the card is being posted: committed under the lock the feed let go.
      if (body.counts) expect((await commit(r.e.feed, "enabled", body.gen, { tries: 1 })).status).toBe("done");
      return res;
    };
    expect(await r.tick()).toBe("dry run sent");
    expect(free).toEqual([true]);
    // Read again after the call: the request is on in the same tick, pending consumed.
    expect(stOf(r).card.state).toBe("on");
    expect(existsSync(join(r.e.feed, "pending"))).toBe(false);
    expect(l.posts().length).toBe(1);
    expect(await r.tick()).toBe("uploaded");
  });

  test("a failed dry run brings no card and no pending", async () => {
    const r = await rotated();
    const l = withLink(r);
    r.ctl({ check: 1 });
    expect(await r.tick()).toBe("dry run sent");
    expect(r.notices().at(-1)).toBe("tell surface-dryrun failed exit 1");
    expect(l.calls).toEqual([]);
    expect(existsSync(join(r.e.feed, "pending"))).toBe(false);
  });

  test("the alarm's text carries no command and no id", () => {
    const line = "0123456789abcdef 10 1 1 8 2 3";
    for (const a of [line, `${line} again`, "failed exit 1"]) {
      const t = Bun.spawnSync(["bash", join(OPT, "notice.sh"), "text", "surface-dryrun", a]).stdout.toString();
      expect(t).not.toMatch(/docker|sudo|echo |\/data\/|0123456789abcdef/);
    }
  });
});
