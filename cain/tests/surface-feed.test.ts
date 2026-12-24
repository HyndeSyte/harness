// The surface feed (Cain 0.21.0; feed/core.ts, feed/side.ts, feed/main.ts): its rules, and the whole loop
// on a local stand-in record, a stand-in exporter that logs each call (a put is the only network) and a
// stand-in Worker. The real exporter's unattended mode is tested in surface/export/unattended.test.ts, and
// the probes against the real Worker in surface/worker/workerd/suite.workerd.ts. Invented values only.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
// Room for a busy CI runner: these tests run real processes, and the image test builds beside them, so one that
// takes 3 to 4.6 s alone can pass bun's 5 s default (one took 5.2 s). 30 seconds is room, not a wait.
setDefaultTimeout(30_000);
import { appendFileSync, chmodSync, cpSync, renameSync, rmSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { generateKeyPairSync, verify } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as C from "../rootfs/opt/cain/feed/core.ts";
import { keyIdOf, probe, probeBody, readNoFollow } from "../rootfs/opt/cain/feed/side.ts";
import { liveFilter, makeFeed, readOptions, resetLockLib, rowTexts, spawnAs, takeLock, treeHash, wordListHash, type Env } from "../rootfs/opt/cain/feed/main.ts";
import * as Main from "../rootfs/opt/cain/feed/main.ts";
import * as X from "../rootfs/opt/cain/surface/export/index.ts";
import { UP_HOME } from "../rootfs/opt/cain/feed/side.ts";
import { signedBytes, wellFormed } from "../rootfs/opt/cain/surface/shared/canonical.ts";
import { EXIT_DRY_REFUSED } from "../rootfs/opt/cain/surface/export/index.ts";
import { buildSnapshot, buildSnapshotV3, makePolicy, rowIdPrint } from "../rootfs/opt/cain/surface/export/lib.ts";
import { feedEnable } from "../rootfs/opt/cain/link/feedtap.ts";
import { FEED_STALE } from "../rootfs/opt/cain/link/core.ts";
import { rig as linkRig } from "./link-rig";

const OPT = join(import.meta.dir, "..", "rootfs", "opt", "cain");
// The tests' own user: the App writes the enabled file as root's (link/feedtap.ts).
const ME = { uid: process.getuid!(), gid: process.getgid!() };
// Round 3, point 1: root's pending file, `<the run's token> <dry run id>`; the card carries the token.
const pendOf = (feed: string) => readFileSync(join(feed, "pending"), "utf8").trim().split(" ");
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
    // Cain 0.35.13: the rows that can't be read, from the report's own part only, by the item's id or its line, never text.
    const list = "| Id | Item |\n|--|--|\n| p8 | Fence |\n| Juniper | Fence |\n| P9 | Fence |\n";
    const row = (n: number, why = "row skipped, no valid Since time") => `/r/state/PENDING.md:${n}: ${why}\n`;
    const got = C.unreadOf(`a\n${C.ROW_WARNINGS}\n${row(3)}${row(4)}${row(5, "row left out, a cell longer than 4000 characters")}\nmore:\n${row(5)}`, list)!;
    // The rows with no id are one thing, named by their lines, with the rows' digests; nothing of a row's text.
    const sig = /^[0-9a-f]{16}$/;
    expect(got).toEqual([{ key: "P8", name: "P8" }, { key: "P9", name: "P9" }, { key: C.NO_ID, name: "line 4", rows: 1, sigs: [expect.stringMatching(sig)] }]);
    expect(JSON.stringify(got)).not.toMatch(/Juniper|Fence/);
    const many = C.unreadOf(`a\n${C.ROW_WARNINGS}\n${Array.from({ length: 12 }, (_, i) => row(40 + i)).join("")}`, list)!;
    expect(many).toEqual([{ key: C.NO_ID, name: `${Array.from({ length: 10 }, (_, i) => `line ${40 + i}`).join(", ")} and 2 more`, rows: 12, sigs: expect.any(Array) }]);
    // The digests: of the row itself, so the same wherever it stands; sorted; 20 at most, the rest a count.
    const bad = (n: number) => Array.from({ length: n }, (_, i) => `| Gate ${i} |\n`).join(""), warned = (from: number, n: number) => `a\n${C.ROW_WARNINGS}\n${Array.from({ length: n }, (_, i) => row(from + i)).join("")}`;
    const at = (n: number, above = "") => C.unreadOf(warned(1 + above.split("\n").length - 1, n), above + bad(n))!.at(-1)!;
    expect(at(3, "| P1 |\n| P2 |\n").sigs).toEqual(at(3).sigs);
    expect(at(3).sigs).toEqual([...at(3).sigs!].sort());
    expect([at(25).sigs!.length, C.seenOf(at(25)).more, C.seenOf(at(3)).more]).toEqual([C.SIGS, 5, 0]);
    // News: a row the last telling didn't cover. A row gone, or the same rows, is none; one more alike is; one more
    // past the 20 is; and a state saved before the digests was told nothing.
    const seen = C.seenOf(at(3));
    expect([C.unreadNews(at(3), seen), C.unreadNews(at(2), seen), C.unreadNews(at(4), seen), C.unreadNews(at(3), undefined), C.unreadNews(at(3), {} as never)]).toEqual([false, false, true, true, true]);
    const alike = (n: number) => C.unreadOf(warned(1, n), "| Fence |\n".repeat(n))!.at(-1)!;
    expect([C.unreadNews(alike(2), C.seenOf(alike(1))), C.unreadNews(alike(2), C.seenOf(alike(2)))]).toEqual([true, false]);
    expect([C.unreadNews(at(26), C.seenOf(at(25))), C.unreadNews({ sigs: at(25).sigs, rows: 26 }, C.seenOf(at(25))), C.unreadNews({ sigs: at(25).sigs, rows: 24 }, C.seenOf(at(25)))]).toEqual([true, true, false]);
    // Once a day, and no wait when the last time is ahead of the clock.
    expect([C.unreadLate(100, 100 + C.DAY - 1), C.unreadLate(100, 100 + C.DAY), C.unreadLate(100, 99), C.unreadLate(0, 0)]).toEqual([false, true, true, false]);
    expect([C.unreadOf(`a\n${C.ROW_WARNINGS}\n\nmore:\n${row(5)}`, list), C.unreadOf(row(3), list)]).toEqual([[], null]);
    // A line of any other shape counts nothing at all, wherever it stands: never passed over.
    for (const odd of ["/r/state/surface.md:4: row skipped, two lines for one item", "/r/state/PENDING.md:3: row dropped, new words", "  - and 3 more"])
      for (const part of [`${row(3)}${odd}\n`, `${odd}\n${row(3)}`]) expect([odd, C.unreadOf(`a\n${C.ROW_WARNINGS}\n${part}\nmore:\n`, list)]).toEqual([odd, null]);
    // Taken out and put back is the count as it was; more than the other rows is no count.
    const all = { rowsIn: 9, term: 1, word: 0, other: 3, up: 5, vocab: 0, allow: 0 }, out = C.readable(all, 2);
    expect([out, C.readable(out, -2), C.readable(all, 4), C.readable(null, 1)]).toEqual([{ ...all, rowsIn: 7, other: 1, unread: 2 }, { ...all, unread: -2 }, null, null]);
    expect(X.reportText({ areas: {}, warnings: [], leftovers: [], unknowns: [], nameLike: [] })).toContain(`\n${C.ROW_WARNINGS}\n\n`);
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
    const pairs = [["export/index.ts", "export/index.ts"], ["export/lib.ts", "export/lib.ts"], ["export/link-records.ts", "export/link-records.ts"], ["export/vocabulary.txt", "export/vocabulary.txt"],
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
appendFileSync(${JSON.stringify(calls)}, JSON.stringify({ a, tokened: !!process.env.SURFACE_PUBLISHER_TOKEN, home: process.env.HOME, tmp: process.env.TMPDIR, w: a.includes("--waiting") ? readFileSync(at("--waiting"), "utf8") : null, o: a.includes("--overdue") ? readFileSync(at("--overdue"), "utf8") : undefined, rc: a.includes("--waiting") && existsSync(at("--waiting").replace(/waiting\\.json$/, "link-records.json")) ? readFileSync(at("--waiting").replace(/waiting\\.json$/, "link-records.json"), "utf8") : null }) + "\\n");
if (a.includes("--keygen")) {
  const k = generateKeyPairSync("ed25519"), raw = k.publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  writeFileSync(at("--keygen") + "/surface.key", k.privateKey.export({ format: "pem", type: "pkcs8" }), { mode: 0o600 });
  writeFileSync(at("--keygen") + "/surface.pub.entry", createHash("sha256").update(raw).digest("hex").slice(0, 16) + ":" + raw.toString("base64") + "\\n");
} else if (a.includes("--dry-run")) {
  writeFileSync(at("--report"), "PRIVATE words: " + (c.words ?? "none") + "\\n" + (c.unread === null ? "" : ${JSON.stringify(C.ROW_WARNINGS)} + "\\n"
    + (c.unread ?? []).map((n) => "/r/state/PENDING.md:" + n + ": row skipped, no valid Since time\\n").join("") + "\\n") + (c.prints === null ? "" : ${JSON.stringify(C.ROW_PRINTS)} + (c.prints ?? []).join(" ") + "\\n")
    + (c.held === null ? "" : ${JSON.stringify(C.HELD_PRINTS)} + (c.held ?? ["a1".repeat(8), "a2".repeat(8)]).join(" ") + "\\n" + ${JSON.stringify(C.UP_PRINTS)} + (c.up ?? ["b1".repeat(8)]).join(" ") + "\\n"
      + (c.noId === null ? "" : ${JSON.stringify(C.HELD_NO_ID)} + (c.noId ?? 0) + "\\n")
      + (c.noLine === null ? "" : ${JSON.stringify(C.NOLINE_PRINTS)} + (c.noLine ?? []).join(" ") + "\\n")));
  if (c.touch) writeFileSync(c.touch, "Juniper\\nChanged\\n");
  const n = c.counts ?? [10, 1, 1, 0, 8];
  if (c.unwritten) console.error("Dry run: 0 items (0 stale), 0 counted by theme, 0 rows left out, 0 skipped, " + c.unwritten + " with no line in state/surface.md yet. Nothing written.");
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
  // Cain 0.35.7: the link's card route as the feed calls it (what it was asked, and its answer; null: the link is down).
  const card = { answer: null as string | null, asked: [] as object[] };
  // Review round 1, point 5: the link's relay as the feed calls it: each line it was handed, and whether it took it
  // (refuse: how many more lines it refuses).
  const relay = { lines: [] as string[], took: [] as string[], refuse: 0 };
  const e: Env = {
    relay: (t) => { relay.lines.push(t); if (relay.refuse > 0) { relay.refuse--; return false; } relay.took.push(t); return true; },
    card: (b) => (card.asked.push(b), card.answer),
    feed: join(R, "feed"), policy, options: opts, surface, exporter: join(R, "exporter.ts"), side: join(OPT, "feed", "side.ts"), askpass: join(OPT, "feed", "askpass"),
    remote, link: join(R, "link", "state.json"), oldKey: { path: join(cain, "key", "surface.key"), id: oldId }, pending: join(cain, "pending-terms.txt"), asSurface: [], asCain: [],
    notice: [join(R, "notice")], rootUid: process.getuid!(), surfaceIds: [process.getuid!(), process.getgid!()], gitExtra: ["-c", "protocol.file.allow=always"],
    now: () => now, fetch: (async (_u: string, init: RequestInit) => answer(JSON.parse(String(init.body)).key_id)) as never,
    probeNew: async () => { const k = readFileSync(join(R, "feed", "key", "surface.pub.entry"), "utf8").split(":")[0]; return C.answerOf((await answer(k)).status, await answer(k).text()); },
  };
  const lines = (f: string) => (existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").filter(Boolean) : []);
  const tick = async () => { now += 2 * C.MIN; return makeFeed(e).tick(); };
  const puts = () => lines(calls).map((l) => JSON.parse(l)).filter((x) => x.a.includes("--put"));
  return { R, e, commit, keys, oldId, cain, card, relay, ctl: (o: object) => writeFileSync(ctl, JSON.stringify(o)), tick, puts, calls: () => lines(calls), notices: () => lines(notices),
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
  test("a pause that comes back in the same words is told again: a good upload clears it, and nothing does while it stands", async () => {
    const r = await enabled();
    const pauses = () => r.notices().filter((n) => n.startsWith("tell surface-dryrun"));
    const raised = () => JSON.parse(readFileSync(join(r.e.feed, "state.json"), "utf8")).raised["surface-dryrun"];
    const before = pauses().length;
    let row = 2;
    const next = async (ctl: object, why: string) => {
      r.ctl(ctl);
      r.commit("state/PENDING.md", `| ID |\n|--|\n| P${row++} |\n`);
      expect(await r.tick()).toBe(why);
    };
    await next({ counts: [20, 10, 2, 0, 8] }, "held: rows left out jumped");
    const told = pauses().slice(before);
    expect(told).toHaveLength(1);
    // While it stands: the same hold again tells nothing more and clears nothing.
    const mark = r.notices().length;
    r.advance(C.DAY);
    await next({ counts: [20, 10, 2, 0, 8] }, "held: rows left out jumped");
    expect([r.notices().slice(mark).filter((n) => n.startsWith("clear") || n.startsWith("tell surface-dryrun")), typeof raised()]).toEqual([[], "string"]);
    // An upload goes through: cleared with the failures.
    await next({}, "uploaded");
    expect([r.notices().at(-1), raised()]).toEqual(["clear surface", undefined]);
    // The same pause, in the same words, is told again.
    await next({ counts: [20, 10, 2, 0, 8] }, "held: rows left out jumped");
    expect(pauses().slice(before)).toEqual([told[0], told[0]]);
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
  expect(c.counts).toEqual({ rowsIn: 2, term: 0, word: 0, other: 0, up: 2, vocab: 0, allow: 0, unread: 0 });
  // Cain 0.24.0 kept the allow-listed rows' digests; from version 4 no row is up through a list, so the
  // report's digests line is there and empty.
  expect(c.prints).toEqual([]);
  // Cain 0.29.1, review round 1: the stable digests of the rows held back (none) and up (both rows).
  expect(c.rows?.held).toEqual([]);
  expect(c.rows?.up.length).toBe(2);
  // Review round 2: and how many held rows have no stable id.
  expect(c.rows?.noId).toBe(0);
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
    ["Ask Morgan about the fence?", undefined],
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
  // Both hold every text but the three clean ones and the one held only for a name on his lists (Cain 0.27.6: it goes
  // up as "Ask someone about the fence?"), and pass those. "Call Morgan Vale" stays held: "Call" is a name word too,
  // and "Robin, is the packet filed?" stays held because a stand-in would open the line (round 2 of review) and
  // "Robin" is a common word too (review of 0.27.6).
  expect(rootHeld.length).toBe(texts.length - 4);
  for (const i of [0, 1, 9, 12]) expect(rootHeld).not.toContain(msg(i + 1));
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
    NOTICE_HOUR: "12", NOTICE_BOOT: "0", NOTICE_FEED_STATUS: join(dir, "opt", "alert.sh") };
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
  env.NOTICE_FEED_STATUS = join(dir, "surface-feed", "status.txt");
  n("tick");
  expect(sent().at(-1)).toContain("the feed stopped writing its status");
  expect(n("clear", "surface")).toBe(0);
});

test("notice.sh: the pause for a new filter comes down with the failures, and only with them", () => {
  const dir = mkdtempSync(join(tmpdir(), "feed-pause-"));
  mkdirSync(join(dir, "opt"));
  writeFileSync(join(dir, "opt", "alert.sh"), `#!/bin/bash\nprintf '%s\\n' "\${1//$'\\n'/ }" >> "${dir}/sent"\n`, { mode: 0o755 });
  const env = { ...process.env, NOTICE_OPT: join(dir, "opt"), NOTICE_DATA: dir, NOTICE_OPTIONS: join(dir, "none.json"), NOTICE_PROBED: join(dir, "probed") };
  const n = (...a: string[]) => Bun.spawnSync(["bash", join(OPT, "notice.sh"), ...a], { env }).exitCode;
  const state = () => (existsSync(join(dir, "c1", "notice.d", "surfacedry")) ? readFileSync(join(dir, "c1", "notice.d", "surfacedry"), "utf8") : "");
  const words = "8de57a24930ed48a 189 8 12 169 0 0";
  expect(n("tell", "surface-dryrun", words)).toBe(0);
  expect(state()).toContain("8de57a24930ed48a");
  // Another group's clear leaves it standing.
  expect(n("clear", "surfacestale")).toBe(0);
  expect(state()).toContain("8de57a24930ed48a");
  expect(n("clear", "surface")).toBe(0);
  expect(state()).toBe("");
  // Its end names no cause: it was up for a filter, a jump or rows that can't be read, or is an old one no upload cleared.
  const said = readFileSync(join(dir, "sent"), "utf8").trim().split("\n").at(-1)!;
  expect(said).toContain("an earlier notice that it was paused is out of date");
  expect(said).not.toMatch(/filter|is over|no longer/);
  expect(n("tell", "surface-dryrun", words)).toBe(0);
  expect(state()).toContain("8de57a24930ed48a");
});

// Round 1 of the feed's outside review: each point's test.
describe("round 1", () => {
  const n = (dir: string, extra: Record<string, string> = {}) => {
    mkdirSync(join(dir, "opt"), { recursive: true });
    writeFileSync(join(dir, "opt", "alert.sh"), `#!/bin/bash\nprintf '%s\\n' "\${1//$'\\n'/ }" >> "${dir}/sent"\n`, { mode: 0o755 });
    writeFileSync(join(dir, "probed"), `${Math.floor(Date.now() / 1000)} x\n`);
    const env = { ...process.env, NOTICE_OPT: join(dir, "opt"), NOTICE_DATA: dir, NOTICE_OPTIONS: join(dir, "none.json"), NOTICE_PROBED: join(dir, "probed"), NOTICE_HOUR: "12", ...extra };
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

  test("a restore without mirror and run (config.yaml backup_exclude): the kept approval and state upload the next change, nothing asked again", async () => {
    const r = await enabled(), asked = () => r.notices().filter((n) => n.startsWith("tell")).length, before = asked();
    for (const d of ["mirror", "run"]) rmSync(join(r.e.feed, d), { recursive: true });
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P2 |\n");
    expect(await r.tick()).toBe("uploaded");
    expect(asked()).toBe(before);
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
    return { NOTICE_OPT: join(dir, "opt"), NOTICE_DATA: dir, NOTICE_OPTIONS: join(dir, "none.json"), NOTICE_PROBED: join(dir, "probed"), NOTICE_BOOT: "0", NOTICE_HOUR: "12" };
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

  test("2: the watchdog has its own kind and group: it never replaces a feed failure, and clears once the site is up to date", () => {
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
    // Running again, with no word yet of the site (the first tick after an install): the alarm stands, nothing is said.
    const before = sent(dir).length;
    writeFileSync(fs, "surface feed: held: rows left out jumped; last upload 2026-11-20 15:00 (3 up, 1 left out)\n");
    n("tick"); n("tick");
    expect([sent(dir).length, state(dir, "surfacewd").includes("kind surface-stopped")]).toEqual([before, true]);
    writeFileSync(fs, "surface feed: up to date\n");
    n("tick");
    expect(state(dir, "surfacewd")).toBe("");
    expect(sent(dir).at(-1)).toContain("Your site is up to date again");
    expect(state(dir, "surfaceoff")).toContain("the upload failed (exit 1)");
  });

  test("a feed that runs but leaves the site behind is told once, by day, after 2 hours, or a day when it waits on his OK; over once it is up to date", () => {
    const dir = mkdtempSync(join(tmpdir(), "feed-behind-"));
    const env: Record<string, string | undefined> = { ...process.env, ...home(dir) };
    const n = (...a: string[]) => Bun.spawnSync(["bash", join(OPT, "notice.sh"), ...a], { env }).exitCode;
    mkdirSync(join(dir, "surface-feed"));
    const fs = join(dir, "surface-feed", "status.txt"), cur = join(dir, "surface-feed", "current"), UP = "last upload 2026-11-20 15:00 (3 up, 1 left out)";
    const says = (why: string, last = UP) => writeFileSync(fs, `surface feed: ${why}; key-list line x; ${last}\n`);
    const seen = (ago: string) => { writeFileSync(cur, ""); Bun.spawnSync(["touch", "-d", `${ago} ago`, cur]); };
    says("up to date"); seen("5 hours"); n("tick");                     // seen up to date now, so the clock starts here
    says("held: rows left out jumped"); n("tick");
    seen("110 minutes"); n("tick");
    expect(sent(dir)).toEqual([]);
    // Waiting on his OK, which he was asked for: a day.
    says("uploads are off until the owner enables the dry run"); seen("20 hours"); n("tick");
    expect(sent(dir)).toEqual([]);
    seen("42 hours");
    env.NOTICE_BOOT = String(Math.floor(Date.now() / 1000) - 600); n("tick");   // the App was off meanwhile: the feed gets its time
    env.NOTICE_BOOT = "0"; env.NOTICE_HOUR = "3"; n("tick");
    expect(sent(dir)).toEqual([]);
    env.NOTICE_HOUR = "9"; n("tick"); n("tick");
    expect(sent(dir).length).toBe(1);
    expect(sent(dir)[0]).toMatch(/^\*\*Your site isn't being updated\*\* .*\(behind your list since \w+day at \d+:\d\d [AP]M\)/);
    // The feed then stops too, and runs again with the site still behind: the same outage.
    Bun.spawnSync(["touch", "-d", "20 minutes ago", fs]); n("tick");
    says("held: rows left out jumped"); n("tick");
    expect(sent(dir).length).toBe(1);
    says("uploaded"); n("tick"); n("tick");
    expect([sent(dir).length, state(dir, "surfacewd"), sent(dir)[1]]).toEqual([2, "", "Your site is up to date again."]);
    // While the feed's own stop, lock or setup alarm stands, he knows.
    says("the last try failed; it retries soon"); seen("5 hours");
    for (const [i, k] of ["surface-off", "surface-lock", "surface-setup"].entries()) {
      n("tell", k, "x"); n("tick");
      expect([k, sent(dir).length, state(dir, "surfacewd")]).toEqual([k, 3 + i, ""]);
      Bun.spawnSync(["rm", "-r", join(dir, "c1", "notice.d")]);
    }
  }, 120_000);

  test("a site that never uploaded and stays behind starts its clock, and is told after 2 hours like any other", () => {
    const dir = mkdtempSync(join(tmpdir(), "feed-never-"));
    const env = { ...process.env, ...home(dir) };
    const n = (...a: string[]) => Bun.spawnSync(["bash", join(OPT, "notice.sh"), ...a], { env }).exitCode;
    mkdirSync(join(dir, "surface-feed"));
    const fs = join(dir, "surface-feed", "status.txt"), cur = join(dir, "surface-feed", "current");
    writeFileSync(fs, "surface feed: the key list doesn't list the feed's key alone; key-list line x; last upload never\n");
    n("tick"); n("tick");
    expect([existsSync(cur), sent(dir)]).toEqual([true, []]);
    Bun.spawnSync(["touch", "-d", "3 hours ago", cur]);
    n("tick"); n("tick");
    expect(sent(dir).length).toBe(1);
    expect(sent(dir)[0]).toContain("behind your list since");
  });

  test("on a retry a lag alarm stays back once the feed's own stop, lock or setup alarm stands; a stopped feed's still goes", () => {
    for (const lag of [true, false]) {
      const dir = mkdtempSync(join(tmpdir(), "feed-retry-"));
      const env = { ...process.env, ...home(dir) };
      writeFileSync(join(dir, "opt", "alert.sh"), `#!/bin/bash\n[ ! -e "${dir}/down" ] || exit 1\nprintf '%s\\n' "\${1//$'\\n'/ }" >> "${dir}/sent"\n`, { mode: 0o755 });
      const n = (...a: string[]) => Bun.spawnSync(["bash", join(OPT, "notice.sh"), ...a], { env }).exitCode;
      mkdirSync(join(dir, "surface-feed"));
      const fs = join(dir, "surface-feed", "status.txt"), cur = join(dir, "surface-feed", "current");
      writeFileSync(fs, "surface feed: held: rows left out jumped; last upload 2026-11-20 15:00 (3 up, 1 left out)\n");
      writeFileSync(cur, "");
      Bun.spawnSync(["touch", "-d", lag ? "3 hours ago" : "20 minutes ago", lag ? cur : fs]);
      writeFileSync(join(dir, "down"), "");
      n("tick");                                                         // raised, not through
      expect(state(dir, "surfacewd")).toContain(lag ? "cause behind your list since" : "cause the feed stopped writing its status");
      n("tell", "surface-off", "the upload failed (exit 1)");
      rmSync(join(dir, "down"));
      n("tick"); n("tick");
      expect([lag, sent(dir).length, sent(dir).some((l) => l.includes("isn't being updated"))]).toEqual([lag, lag ? 1 : 2, !lag]);
    }
  });

  test("a lag alarm not yet through gives way to the stop alarm once the feed stops, while another feed alarm stands", () => {
    const dir = mkdtempSync(join(tmpdir(), "feed-lagstop-"));
    const env = { ...process.env, ...home(dir) };
    writeFileSync(join(dir, "opt", "alert.sh"), `#!/bin/bash\n[ ! -e "${dir}/down" ] || exit 1\nprintf '%s\\n' "\${1//$'\\n'/ }" >> "${dir}/sent"\n`, { mode: 0o755 });
    const n = (...a: string[]) => Bun.spawnSync(["bash", join(OPT, "notice.sh"), ...a], { env }).exitCode;
    mkdirSync(join(dir, "surface-feed"));
    const fs = join(dir, "surface-feed", "status.txt"), cur = join(dir, "surface-feed", "current");
    writeFileSync(fs, "surface feed: held: rows left out jumped; last upload 2026-11-20 15:00 (3 up, 1 left out)\n");
    writeFileSync(cur, "");
    Bun.spawnSync(["touch", "-d", "3 hours ago", cur]);
    writeFileSync(join(dir, "down"), "");
    n("tick");
    expect(state(dir, "surfacewd")).toContain("cause behind your list since");
    n("tell", "surface-off", "the upload failed (exit 1)");
    rmSync(join(dir, "down"));
    n("tick");
    Bun.spawnSync(["touch", "-d", "20 minutes ago", fs]);
    n("tick"); n("tick");
    const wd = sent(dir).filter((l) => l.includes("isn't being updated"));
    expect([state(dir, "surfacewd").includes("cause the feed stopped writing its status"), wd.length, wd[0]]).toEqual([true, 1, expect.stringContaining("the feed stopped writing its status")]);
  });

  test("a damaged or partial state file of the feed's other alarms doesn't count as standing", () => {
    for (const body of ["", "cause x\nsent 0\n", "kind \nclear 0\n", "kind nonsense\n"]) {
      const dir = mkdtempSync(join(tmpdir(), "feed-torn-"));
      const env = { ...process.env, ...home(dir) };
      const n = (...a: string[]) => Bun.spawnSync(["bash", join(OPT, "notice.sh"), ...a], { env }).exitCode;
      mkdirSync(join(dir, "surface-feed"));
      mkdirSync(join(dir, "c1", "notice.d"), { recursive: true });
      writeFileSync(join(dir, "c1", "notice.d", "surfaceoff"), body);
      writeFileSync(join(dir, "surface-feed", "status.txt"), "surface feed: held: rows left out jumped; last upload never\n");
      writeFileSync(join(dir, "surface-feed", "current"), "");
      Bun.spawnSync(["touch", "-d", "3 hours ago", join(dir, "surface-feed", "current")]);
      n("tick");
      expect([body, sent(dir).length, sent(dir)[0]]).toEqual([body, 1, expect.stringContaining("behind your list since")]);
    }
  });

  test("a status or clock file that goes between its check and its read is taken as missing: the tick goes on", () => {
    for (const gone of ["status.txt", "current"]) {
      const dir = mkdtempSync(join(tmpdir(), "feed-race-"));
      const real = Bun.which("stat")!;
      writeFileSync(join(dir, "opt", "..", "stat"), `#!/bin/bash\ncase "\${@: -1}" in *${gone}) exit 1 ;; esac\nexec ${real} "$@"\n`, { mode: 0o755 });
      const env = { ...process.env, ...home(dir), PATH: `${dir}:${process.env.PATH}` };
      const n = (...a: string[]) => Bun.spawnSync(["bash", join(OPT, "notice.sh"), ...a], { env }).exitCode;
      mkdirSync(join(dir, "surface-feed"));
      const fs = join(dir, "surface-feed", "status.txt"), cur = join(dir, "surface-feed", "current");
      writeFileSync(fs, "surface feed: held: rows left out jumped; last upload 2026-11-20 15:00 (3 up, 1 left out)\n");
      writeFileSync(cur, "");
      Bun.spawnSync(["touch", "-d", "3 hours ago", cur]);
      n("tell", "surface-lock", "x");
      const rc = n("tick");
      expect([gone, rc, sent(dir).length, Date.now() / 1000 - statSync(cur).mtimeMs / 1000 < 60]).toEqual([gone, 0, gone === "current" ? 1 : 2, gone === "current"]);
    }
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
    delete d.prints; delete d.vocab; delete d.g; delete st.dry[id]; st.dry["0".repeat(16)] = d;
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
      delete d.prints; delete d.vocab; delete d.g; delete st.last.prints;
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
  const rec = (o: Record<string, unknown>) => ({ digest: "d", until: NOW + 2 * C.DAY, ...o });
  const ask = (o: Record<string, unknown> = {}) => ({ digest: "d", until: NOW + 2 * C.DAY, kind: "ask", buttons: true, posted: NOW - C.HOUR, expires: NOW + C.HOUR, item: "P8", question: "Q2", q: { q: "Is the packet filed?", options: ["Filed"], used: false }, ...o });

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

  test("a specialist's card shows its first line; the link's own tap cards show no text, only their notice kind (0.27.6); Stop, the morning message and plain replies are never rows", () => {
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
      { message: id(2), text: null, posted: NOW - 2, item: null, notice: "rotation" },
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

  test("fix round of 0.27.6: a notice row goes with no text and no kind, and no notices file: the exporter reads the link's records itself", async () => {
    const r = await enabled();
    mkdirSync(join(r.e.link, ".."), { recursive: true });
    const t0 = Date.parse("2026-12-01T00:00:00Z");
    writeFileSync(r.e.link, JSON.stringify(state({
      [id(1)]: ask({ posted: t0 + 2, expires: t0 + 30 * C.DAY }),
      [id(2)]: rec({ kind: "notice", item: "none", question: "rotation:abc", buttons: true, expires: null, posted: t0 + 1 }),
    })));
    expect(await r.tick()).toBe("uploaded");
    const put = r.puts().at(-1);
    expect(put.a).not.toContain("--link-notices");
    expect(JSON.parse(put.w).rows).toEqual([
      { message: id(1), text: "Is the packet filed?", posted: t0 + 2, item: "P8" },
      { message: id(2), text: null, posted: t0 + 1, item: null },
    ]);
    expect(existsSync(join(r.e.feed, "run", "link-notices.json"))).toBe(false);
  });

  test("fix round 1 of 0.28.2: root's records copy goes with the waiting file, bound to it by one run id, closed, and only for that run", async () => {
    const r = await enabled();
    mkdirSync(join(r.e.link, ".."), { recursive: true });
    const t0 = Date.parse("2026-12-01T00:00:00Z");
    writeFileSync(r.e.link, JSON.stringify(state({
      [id(1)]: ask({ posted: t0 + 2, expires: t0 + 30 * C.DAY, q: { q: "Is the ZQSENTINEL packet filed?" }, labels: ["ZQSENTINEL label"] }),
      [id(2)]: rec({ kind: "notice", item: "none", question: "rotation:ZQSENTINEL", buttons: true, expires: null, posted: t0 + 1 }),
    })));
    expect(await r.tick()).toBe("uploaded");
    const put = r.puts().at(-1);
    const w = JSON.parse(put.w), rc = JSON.parse(put.rc);
    expect(w.run).toMatch(/^[0-9a-f]{32}$/);
    expect(rc).toEqual({ format: 1, run: w.run, dm: DM, messages: { [id(1)]: { kind: "ask", open: true }, [id(2)]: { kind: "rotation", open: true } } });
    expect(put.rc).not.toContain("ZQSENTINEL");
    // Taken away with the waiting file after the run; the next run has a new id.
    expect(existsSync(join(r.e.feed, "run", C.RECORDS_COPY))).toBe(false);
    writeFileSync(r.e.link, JSON.stringify(state({ [id(1)]: ask({ posted: t0 + 2, expires: t0 + 30 * C.DAY }) })));
    expect(await r.tick()).toBe("uploaded");
    const next = r.puts().at(-1);
    expect(JSON.parse(next.w).run).not.toBe(w.run);
    expect(JSON.parse(next.rc).run).toBe(JSON.parse(next.w).run);
  });

  test("fix round 2 of 0.28.2: two ticks over unchanged records upload once: each run's fresh run id makes no new upload", async () => {
    const r = await enabled();
    mkdirSync(join(r.e.link, ".."), { recursive: true });
    const t0 = Date.parse("2026-12-01T00:00:00Z");
    writeFileSync(r.e.link, JSON.stringify(state({
      [id(1)]: ask({ posted: t0 + 2, expires: t0 + 30 * C.DAY }),
      [id(2)]: rec({ kind: "notice", item: "none", question: "rotation:x", buttons: true, expires: null, posted: t0 + 1 }),
    })));
    expect(await r.tick()).toBe("uploaded");
    const n = r.puts().length;
    expect(await r.tick()).toBe("up to date");
    expect(await r.tick()).toBe("up to date");
    expect(r.puts().length).toBe(n);
  });

  test("fix round 1 of 0.28.2: a records copy that can't be written is reported and left out; the waiting file and the upload still go", async () => {
    const r = await enabled();
    mkdirSync(join(r.e.link, ".."), { recursive: true });
    const t0 = Date.parse("2026-12-01T00:00:00Z");
    writeFileSync(r.e.link, JSON.stringify(state({ [id(1)]: ask({ posted: t0 + 2, expires: t0 + 30 * C.DAY }) })));
    // A folder where the copy's temporary file goes: its write fails.
    mkdirSync(join(r.e.feed, "run", `${C.RECORDS_COPY}.tmp`), { recursive: true });
    expect(await r.tick()).toBe("uploaded");
    const put = r.puts().at(-1);
    expect(put.rc).toBeNull();
    expect(JSON.parse(put.w).rows).toEqual([{ message: id(1), text: "Is the packet filed?", posted: t0 + 2, item: "P8" }]);
    expect(readFileSync(join(r.e.feed, "left-out.txt"), "utf8")).toContain("root's copy of the link's records wasn't written (");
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
  test("state/later.md only makes an upload due: the exporter is handed the same files, and its copy is the whole commit whatever is watched", async () => {
    const r = await enabled();
    const before = r.puts().at(-1);
    r.commit("notes.md", "Juniper\n");
    expect(await r.tick()).toBe("up to date");
    r.commit("state/later.md", "Juniper\n");
    expect(await r.tick()).toBe("uploaded");
    const { a, w, o } = r.puts().at(-1);
    expect([a, w, o]).toEqual([before.a, before.w, before.o]);
    expect(sh(join(r.e.feed, "run", "record"), "ls-tree", "-r", "--name-only", "HEAD").split("\n").sort()).toEqual(["notes.md", "state/PENDING.md", "state/later.md"]);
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

  test("point 8: an upload fails and the rows return to an earlier set: a higher live number, the rows handed in, no waiting.json", async () => {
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

  test("point 8: the link's copy loses its dm after a live list started: still the rows under the DM seen, same live number", async () => {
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

  test("point 8: tick() throws after the rows were pinned: no waiting.json, and the next upload carries the same live number", async () => {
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

// Cain 0.28.0: the link's site file (/data/link/site.json, beside its records) handed to the exporter as the
// waiting file's `site` field, filtered by root; its seq, answers, devices and pending enrollment make an upload
// due. Review round 2: with no usable site file the field still goes, empty, so the snapshot never falls back to
// version 5. Its pure parts are in surface-feed-site.test.ts.
describe("0.28.0: answering from the site", () => {
  const DM = "100000000000000001";
  const id = (n: number) => String(200000000000000000n + BigInt(n));
  const t0 = Date.parse("2026-12-01T00:00:00Z");
  const REV = "0123456789abcdef";
  const NONCE = (n: number) => n.toString(16).padStart(32, "0");
  const DEV1 = { id: "00000000000000a1", label: "Safari on iPhone" }, DEV2 = { id: "00000000000000a2", label: "Chrome on Windows" };
  const ask = (q: string, posted: number) => ({ digest: "d", until: t0 + 35 * C.DAY, kind: "ask", buttons: true, posted, expires: t0 + 30 * C.DAY, item: "P8", question: "Q2", q: { q, options: ["Filed"], used: false } });
  type R = Awaited<ReturnType<typeof enabled>>;
  // live: the link has seen the Worker take answers (its site-live file), so version 6 goes (review round 3).
  const links = (r: R, live = true) => {
    mkdirSync(join(r.e.link, ".."), { recursive: true });
    if (live) writeFileSync(join(r.e.link, "..", "site-live"), "2026-12-01T00:00:00.000Z");
    writeFileSync(r.e.link, JSON.stringify({ dm: DM, next: 1, cards: {}, saveGen: 2, messages: { [id(1)]: ask("Is the packet filed?", t0 + 2), [id(2)]: ask("Is the packet filed for Juniper?", t0 + 1) } }));
  };
  const siteFile = (r: R) => join(r.e.link, "..", "site.json");
  const writeSite = (r: R, o: Record<string, unknown> = {}) => writeFileSync(siteFile(r), JSON.stringify({
    v: 1, seq: 1, answers: [], devices: [DEV1], pending: null,
    offers: { [id(1)]: { rev: REV, choices: [{ label: "Filed", strong: false }] }, [id(2)]: { rev: REV, choices: [{ label: "Filed", strong: false }] } }, ...o,
  }));
  const handed = (r: R) => JSON.parse(r.puts().at(-1).w);
  const logged = async (f: () => Promise<unknown>) => {
    const out: string[] = [], l = console.log;
    console.log = (m: string) => void out.push(String(m));
    try { await f(); } finally { console.log = l; }
    return out;
  };

  test("the site file goes with the rows, filtered by root; a settled answer, a new device, an enrollment waiting or a new seq uploads at the next tick", async () => {
    const r = await enabled();
    links(r);
    writeSite(r);
    expect(await r.tick()).toBe("uploaded");
    const first = handed(r);
    // The held row's offer stays with root; root's report says so.
    expect(first.site).toEqual({ v: 1, seq: 1, offers: { [id(1)]: { rev: REV, choices: [{ label: "Filed", strong: false }] } }, answers: [], devices: [DEV1], pending: null, talk: null });
    expect(JSON.stringify(first)).not.toContain("Juniper");
    expect(readFileSync(join(r.e.feed, "left-out.txt"), "utf8")).toContain(`message ${id(2)}: offer left off: the row's text is held`);
    expect(existsSync(join(r.e.feed, "run", "waiting.json"))).toBe(false);
    expect(await r.tick()).toBe("up to date");
    // A settled answer: due at once, under a higher live number.
    const settled = [{ nonce: NONCE(1), state: "applied", why: null }];
    writeSite(r, { seq: 2, answers: settled });
    expect(await r.tick()).toBe("uploaded");
    expect(handed(r).site.answers).toEqual(settled);
    expect(handed(r).live).toBeGreaterThan(first.live);
    expect(await r.tick()).toBe("up to date");
    // A new device.
    writeSite(r, { seq: 3, answers: settled, devices: [DEV1, DEV2] });
    expect(await r.tick()).toBe("uploaded");
    expect(handed(r).site.devices).toEqual([DEV1, DEV2]);
    // The seq alone moving makes it due too.
    writeSite(r, { seq: 4, answers: settled, devices: [DEV1, DEV2] });
    expect(await r.tick()).toBe("uploaded");
    expect(await r.tick()).toBe("up to date");
    // Review round 2: an enrollment waiting on his tap goes as the link wrote it, due even under the same seq.
    const waiting = { id: "00000000000000a3", code: "123 456" };
    writeSite(r, { seq: 4, answers: settled, devices: [DEV1, DEV2], pending: waiting });
    expect(await r.tick()).toBe("uploaded");
    expect(handed(r).site.pending).toEqual(waiting);
    expect(await r.tick()).toBe("up to date");
  });

  test("the overdue promises go up only once the link has seen the server read version 8; a change uploads at the next tick, and no words of one leave", async () => {
    const r = await enabled();
    links(r);
    writeSite(r);
    r.e.keeper = join(r.e.link, "..", "record-holds.json");
    const keeper = (list: { item: string; days: number }[], o = {}) => writeFileSync(r.e.keeper!, JSON.stringify({ holds: {}, waiting: [], commitments: { next: 9, count: 8 },
      overdue: { count: list.length, at: new Date(r.e.now()).toISOString(), freeze: true, list: list.map((c, n) => ({ id: `K${n}`, due: "2026-11-20", class: "owner", text: "Call about Juniper", area: "home", ...c })), ...o } }));
    keeper([{ item: "P8", days: 3 }]);
    expect(await r.tick()).toBe("uploaded");
    expect(r.puts().at(-1)).not.toHaveProperty("o");
    expect(r.puts().at(-1).a).toContain("--waiting");
    expect(r.calls().join()).not.toContain("--overdue");   // no check and no upload names one: version 7 (surface/export/v8.test.ts)
    writeFileSync(join(r.e.link, "..", "overdue-live"), "2026-12-01T00:00:00.000Z");
    expect(await r.tick()).toBe("uploaded");
    const first = handed(r);
    expect(JSON.parse(r.puts().at(-1).o)).toEqual({ count: 1, list: [{ item: "P8", days: 3 }] });
    expect(r.puts().at(-1).w + r.puts().at(-1).o).not.toContain("Juniper");
    expect(first).not.toHaveProperty("overdue");
    expect(existsSync(join(r.e.feed, "run", "overdue.json"))).toBe(false);
    // The keeper works it out again every round: the same promises are nothing new, another day late is.
    keeper([{ item: "P8", days: 3 }]);
    expect(await r.tick()).toBe("up to date");
    keeper([{ item: "P8", days: 4 }]);
    expect(await r.tick()).toBe("uploaded");
    expect(handed(r).live).toBeGreaterThan(first.live);
    keeper([{ item: "P8", days: 4 }], { stale: { since: "2026-12-01T00:00:00.000Z", why: "the keeper's round stopped" } });
    expect(await r.tick()).toBe("uploaded");
    expect(r.puts().at(-1).o).toBe("null");
  });

  test("overdue promises go up with no rows waiting on him, and so does a count of none", async () => {
    const r = await enabled();
    links(r);
    writeSite(r, { offers: {} });
    writeFileSync(r.e.link, JSON.stringify({ dm: DM, next: 1, cards: {}, saveGen: 3, messages: {} }));
    writeFileSync(join(r.e.link, "..", "overdue-live"), "2026-12-01T00:00:00.000Z");
    r.e.keeper = join(r.e.link, "..", "record-holds.json");
    for (const list of [[{ item: "P8", days: 3 }], []]) {
      writeFileSync(r.e.keeper, JSON.stringify({ commitments: { next: 2, count: 1 }, overdue: { count: list.length, at: new Date(r.e.now()).toISOString(), list } }));
      expect(await r.tick()).toBe("uploaded");
      expect([handed(r).rows, JSON.parse(r.puts().at(-1).o)]).toEqual([[], { count: list.length, list }]);
      expect(await r.tick()).toBe("up to date");
    }
  });

  test("overdue promises that can't be written go up as not known, with the rows and the upload", async () => {
    const r = await enabled();
    links(r);
    writeSite(r);
    writeFileSync(join(r.e.link, "..", "overdue-live"), "2026-12-01T00:00:00.000Z");
    mkdirSync(join(r.e.feed, "run", "overdue.json.tmp"), { recursive: true });
    // The stand-in exporter reads the file it is handed; the real one takes a missing file as null (surface/export/v8.test.ts).
    writeFileSync(r.e.exporter, readFileSync(r.e.exporter, "utf8").replace('readFileSync(at("--overdue"), "utf8")', 'existsSync(at("--overdue"))'));
    expect(await r.tick()).toBe("uploaded");
    expect([r.puts().at(-1).o, handed(r).rows.length]).toEqual([false, 2]);
  });

  test("a missing or malformed site file is no site file: the rows go as version 6 with an empty site field (never version 5), never a crash, and its trouble is logged once", async () => {
    let r: R | undefined;
    // No site file from the first tick that reads the link (the dry run before enabling): logged then, once.
    let lines = await logged(async () => {
      r = await enabled();
      links(r);
      expect(await r.tick()).toBe("uploaded");
    });
    if (!r) throw new Error("no rig");
    expect(handed(r).site).toEqual(C.EMPTY_SITE);
    expect(handed(r).rows.length).toBe(2);
    expect(lines.filter((l) => l.includes("no answer offers on the site: site.json is missing or a link")).length).toBe(1);
    lines = await logged(async () => expect(await r.tick()).toBe("up to date"));
    expect(lines.filter((l) => l.includes("no answer offers on the site"))).toEqual([]);
    // Malformed: logged once with why; the rows' key is unchanged, so nothing is due.
    writeFileSync(siteFile(r), JSON.stringify({ v: 1, seq: 1 }));
    lines = await logged(async () => expect(await r.tick()).toBe("up to date"));
    expect(lines.filter((l) => l.includes("no answer offers on the site: site.json: not exactly v, seq, offers, answers, devices, pending and talk")).length).toBe(1);
    writeFileSync(siteFile(r), "{");
    lines = await logged(async () => expect(await r.tick()).toBe("up to date"));
    expect(lines.filter((l) => l.includes("site.json is not JSON")).length).toBe(1);
    // Usable again: logged, and due (the site file joins the key).
    writeSite(r);
    lines = await logged(async () => expect(await r.tick()).toBe("uploaded"));
    expect(lines.some((l) => l.includes("the link's site file is read again"))).toBe(true);
    expect(handed(r).site.seq).toBe(1);
    // Gone again after a version 6 went up: the next upload is version 6 again, empty, never a version 5 the
    // Worker would refuse at the stored version 6's revision (DOWNGRADE_V6).
    rmSync(siteFile(r));
    lines = await logged(async () => expect(await r.tick()).toBe("uploaded"));
    expect(handed(r).site).toEqual(C.EMPTY_SITE);
  });

  test("review round 3: until the link has seen the Worker take answers, version 5 goes (no site field); then version 6 at once", async () => {
    const r = await enabled();
    links(r, false);
    writeSite(r);
    expect(await r.tick()).toBe("uploaded");
    expect(handed(r).site).toBeUndefined();
    expect(handed(r).rows.length).toBe(2);
    expect(await r.tick()).toBe("up to date");
    // The Worker answered the link's poll: the next tick is due, as version 6.
    writeFileSync(join(r.e.link, "..", "site-live"), "2026-12-01T00:00:00.000Z");
    expect(await r.tick()).toBe("uploaded");
    expect(handed(r).site.seq).toBe(1);
    expect(await r.tick()).toBe("up to date");
  });
});

test("0.28.0: the real exporter takes the site field the feed pins: version 6 checked, an offer on a held row left off by its own rules", async () => {
  const r = rig();
  r.e.surface = join(OPT, "surface");
  r.e.exporter = join(OPT, "surface", "export", "index.ts");
  const src = join(import.meta.dir, "..", "..", "surface", "export", "fixtures");
  writeFileSync(join(r.e.policy, "private-terms.txt"), readFileSync(join(src, "private-terms.txt")));
  writeFileSync(join(r.e.policy, "exporter.json"), readFileSync(join(src, "exporter.json")));
  r.commit("state/PENDING.md", readFileSync(join(src, "synthetic", "state", "PENDING.md"), "utf8"));
  r.commit("state/surface.md", readFileSync(join(src, "synthetic", "state", "surface.md"), "utf8"));
  const feed = makeFeed({ ...r.e, now: () => Date.now() });
  await feed.tick();
  const tip = sh(join(r.R, "work"), "rev-parse", "HEAD");
  feed.pin(tip, feed.digests()!);
  const DM = "100000000000000001", msg = (n: number) => String(200000000000000000n + BigInt(n)), at = Date.parse("2026-12-01T00:00:00Z");
  const offer = { rev: "0123456789abcdef", choices: [{ label: "Filed", strong: false }] };
  // Handed unfiltered (root would have left the second offer off already): the exporter's own rules do it again.
  feed.pinWaiting(JSON.stringify({ live: 1, dm: DM, rows: [{ message: msg(1), text: "Is the packet filed?", posted: at + 2, item: null }, { message: msg(2), text: "Is the packet filed for Juniper?", posted: at + 1, item: null }],
    site: { v: 1, seq: 1, offers: { [msg(1)]: offer, [msg(2)]: offer }, answers: [], devices: [{ id: "00000000000000a1", label: "Safari on iPhone" }], pending: { id: "00000000000000a2", code: "123 456" } } }));
  const c = feed.check();
  expect(c.code).toBe(0);
  expect(c.err).toContain("Dry run: 1 answerable from the site, 1 offers left off; 0 settled answers (0 with the reason held); 1 devices (0 left out for their label). One enrollment waiting on his tap.");
  expect(c.text.toString("utf8")).toContain(`message ${msg(2)}: the row's text is held`);
}, 30_000);

// Cain 0.29.1 (Dane, Dec 11, "Yes, keep it"): his site approval binds to his filter, not to the exporter's code.
describe("0.29.1: the approval rests on his filter, not the exporter's code", () => {
  const H1 = "a1".repeat(8), H2 = "a2".repeat(8), H3 = "a3".repeat(8), U1 = "b1".repeat(8);
  const last = { owner: "o1", added: "a1", left: 2, up: 8, prints: ["0123456789abcdef"], filter: "f1", enabled: "e1", held: [H1, H2] };
  const rows = { held: [H1, H2], up: [U1] };
  const now = { enabled: "e1", filter: "f1", added: "a1", owner: "o2" };
  const n = (rowsIn: number, term: number, word: number, other: number, up: number, vocab = 0): C.Counts => ({ rowsIn, term, word, other, up, vocab, allow: 0 });
  test("a carry needs only the code moved: the same filter, added terms and enabled file, the last commit there, its row digests at hand", () => {
    expect(C.mayCarry(last, now, false)).toBe(true);
    expect(C.mayCarry(last, { ...now, filter: "f2" }, false)).toBe(false);
    expect(C.mayCarry(last, { ...now, added: "a2" }, false)).toBe(false);
    expect(C.mayCarry(last, { ...now, enabled: "e2" }, false)).toBe(false);
    expect(C.mayCarry(last, { ...now, enabled: "" }, false)).toBe(false);
    expect(C.mayCarry(last, { ...now, owner: "o1" }, false)).toBe(false);
    expect(C.mayCarry(last, now, true)).toBe(false);
    expect(C.mayCarry(undefined, now, false)).toBe(false);
    expect(C.mayCarry({ ...last, prints: undefined }, now, false)).toBe(false);
    // An upload from before 0.29.1 kept no filter: no carry, the ask as before.
    expect(C.mayCarry({ ...last, filter: undefined }, now, false)).toBe(false);
  });
  test("a carried check holds the gate against the last upload, and rows up grow no faster than rows in", () => {
    expect(C.carryHolds(n(10, 1, 1, 0, 8), ["0123456789abcdef"], last, rows)).toBeNull();
    // Two new rows, both up: the list grew by two.
    expect(C.carryHolds(n(12, 1, 1, 0, 10), ["0123456789abcdef"], last, rows)).toBeNull();
    // A row the last upload held back now goes up with nothing new in the list: not carried.
    expect(C.carryHolds(n(10, 1, 0, 0, 9), ["0123456789abcdef"], last, rows)).toBe("9 up against 8, with 10 rows in against 10");
    // Rows closed: none may newly go up.
    expect(C.carryHolds(n(8, 0, 0, 0, 8), ["0123456789abcdef"], last, rows)).toBeNull();
    expect(C.carryHolds(n(8, 0, 0, 0, 9), ["0123456789abcdef"], last, rows)).not.toBeNull();
    expect(C.carryHolds(n(20, 10, 2, 0, 8), ["0123456789abcdef"], last, rows)).toBe("rows left out jumped: 12 against 2");
    expect(C.carryHolds(n(3, 3, 0, 0, 0), [], last, rows)).toBe("the list is empty");
    const many = ["1", "2", "3", "4", "5", "6"].map((d) => d.repeat(16));
    expect(C.carryHolds(n(16, 1, 1, 0, 14, 6), many, last, rows)).toBe("many new rows up only through a word list");
  });
  // Review round 1, point 1: identity, not only counts.
  test("a one-for-one swap (a held row let up, a new row held) passes the counts but never carries; nor without held digests", () => {
    // The counts alone: one row more in, one more up, rows left out flat.
    const swap = n(11, 1, 1, 0, 9);
    expect(C.carryHolds(swap, ["0123456789abcdef"], last, { held: [H2, H3], up: [U1, "c1".repeat(8)] })).toBeNull();
    expect(C.carryHolds(swap, ["0123456789abcdef"], last, { held: [H2, H3], up: [U1, H1] })).toBe("1 row the last upload held back would go up");
    // A held row closed (gone from both lists) is fine.
    expect(C.carryHolds(n(9, 1, 0, 0, 8), ["0123456789abcdef"], last, { held: [H2], up: [U1] })).toBeNull();
    expect(C.carryHolds(n(10, 1, 1, 0, 8), ["0123456789abcdef"], { ...last, held: undefined }, rows)).toBe("the last upload kept no held row digests");
    expect(C.carryHolds(n(10, 1, 1, 0, 8), ["0123456789abcdef"], last, null)).toBe("the new check gave no held row digests");
    // The feed reads them from the exporter's own report lines.
    expect([C.HELD_PRINTS, C.UP_PRINTS]).toEqual([X.HELD_PRINTS, X.UP_PRINTS]);
    expect(C.rowsOf(`${C.HELD_PRINTS}${H1}\n${C.UP_PRINTS}\n`)).toEqual({ held: [H1], up: [] });
    expect(C.rowsOf(`${C.HELD_PRINTS}${H1}\n`)).toBeNull();
  });
  test("a one-for-one swap at an exporter update goes to the dry run ask, uploading nothing", async () => {
    const r = await enabled();
    const before = asks(r);
    r.ctl({ words: "swap", counts: [11, 1, 1, 0, 9], held: [H2, H3], up: [U1, H1] });
    code(r, "export, updated");
    expect(await r.tick()).toBe("dry run sent");
    expect(asks(r)).toBe(before + 1);
    expect(r.puts().length).toBe(1);
    // The same swap with a new row let up instead carries.
    const r2 = await enabled();
    r2.ctl({ counts: [11, 1, 1, 0, 9], held: [H1, H2], up: [U1, H3] });
    code(r2, "export, updated");
    expect(await r2.tick()).toBe("uploaded");
  });
  test("an upload keeps the held row digests of its check; one whose check gave none can't be carried from", async () => {
    const r = await enabled();
    expect(JSON.parse(readFileSync(join(r.e.feed, "state.json"), "utf8")).last.held).toEqual([H1, H2]);
    const r2 = rig();
    expect(await r2.tick()).toBe("the key list doesn't list the feed's key alone");
    r2.keys(`${r2.entry()}\n${r2.oldId}:b2xk:retired\n`);
    r2.worker.active = new Set([r2.entry().split(":")[0]]);
    r2.ctl({ held: null });
    expect(await r2.tick()).toBe("dry run sent");
    const line = r2.notices().find((x) => x.startsWith("tell surface-dryrun"))!;
    writeFileSync(join(r2.e.feed, "enabled"), line.split(" ")[2] + "\n");
    expect(await r2.tick()).toBe("uploaded");
    expect(JSON.parse(readFileSync(join(r2.e.feed, "state.json"), "utf8")).last.held).toBeUndefined();
    r2.ctl({ words: "new" });
    code(r2, "export, updated");
    expect(await r2.tick()).toBe("dry run sent");
    expect(r2.puts().length).toBe(1);
  });
  // Review round 1, point 2.
  test("a carry is checked on every use: added terms changed with a carry in force upload nothing, and the ask goes out", async () => {
    const r = await enabled();
    code(r, "export, updated");
    expect(await r.tick()).toBe("uploaded");
    const st = JSON.parse(readFileSync(join(r.e.feed, "state.json"), "utf8"));
    expect([st.carry.filter, st.carry.added, st.carry.enabled]).toEqual([st.last.filter, st.last.added, st.last.enabled]);
    const before = asks(r);
    r.ctl({ words: "added" });
    writeFileSync(join(r.e.policy, "added-terms.txt"), "Pemberton\n");
    expect(await r.tick()).toBe("dry run sent");
    expect(asks(r)).toBe(before + 1);
    expect(r.puts().length).toBe(2);
    const st2 = JSON.parse(readFileSync(join(r.e.feed, "state.json"), "utf8"));
    expect(st2.carry).toBeUndefined();
    expect(st2.last.noCarry).toBe(true);
  });
  test("a carry checks its filter digest and enabled value on every use too, and ends for good", () => {
    const cr = { enabled: "e1", owner: "o2", id: "i", filter: "f1", added: "a1" };
    const live = { enabled: "e1", filter: "f1", added: "a1", owner: "o2" };
    expect(C.carryStands(cr, live)).toBe("ok");
    expect(C.carryStands(cr, { ...live, owner: "o3" })).toBe("other");
    for (const k of ["enabled", "filter", "added"] as const) expect(C.carryStands(cr, { ...live, [k]: "x" })).toBe("end");
    expect(C.carryStands(cr, { ...live, enabled: "" })).toBe("end");
  });
  // Review round 1, point 3.
  for (const how of ["cleared", "replaced"] as const)
    test(`an enabled file ${how} and then restored ends carry for good: a later exporter update asks`, async () => {
      for (const carried of [false, true]) {
        const r = await enabled();
        const id = readFileSync(join(r.e.feed, "enabled"), "utf8");
        if (carried) { code(r, "export, updated"); expect(await r.tick()).toBe("uploaded"); }
        writeFileSync(join(r.e.feed, "enabled"), how === "cleared" ? "" : "0123456789abcdef\n");
        await r.tick();
        const st = JSON.parse(readFileSync(join(r.e.feed, "state.json"), "utf8"));
        expect(st.carry).toBeUndefined();
        expect(st.last.noCarry).toBe(true);
        writeFileSync(join(r.e.feed, "enabled"), id);
        await r.tick();
        const before = asks(r), puts = r.puts().length;
        r.ctl({ words: `restored ${carried}` });
        code(r, "export, updated again");
        expect(await r.tick()).toBe("dry run sent");
        expect(asks(r)).toBe(before + 1);
        expect(r.puts().length).toBe(puts);
        expect(JSON.parse(readFileSync(join(r.e.feed, "state.json"), "utf8")).carry).toBeUndefined();
      }
    });
  // Review round 1, point 4.
  test("a carry is kept only after its upload succeeds: a failed upload keeps nothing, and the retry checks again", async () => {
    const r = await enabled();
    const st0 = JSON.parse(readFileSync(join(r.e.feed, "state.json"), "utf8"));
    r.ctl({ put: 3 });
    code(r, "export, updated");
    expect(await r.tick()).toBe("the upload failed");
    const st = JSON.parse(readFileSync(join(r.e.feed, "state.json"), "utf8"));
    expect(st.carry).toBeUndefined();
    expect(st.dry).toEqual(st0.dry);
    expect(st.last.at).toBe(st0.last.at);
    // The inputs change before the retry: a row held back by the last good upload would now go up.
    const before = asks(r);
    r.ctl({ words: "retry", counts: [11, 1, 1, 0, 9], held: [H2, H3], up: [U1, H1] });
    r.advance(C.retryBackoff(1));
    expect(await r.tick()).toBe("dry run sent");
    expect(asks(r)).toBe(before + 1);
    expect(r.puts().length).toBe(2);
    expect(JSON.parse(readFileSync(join(r.e.feed, "state.json"), "utf8")).carry).toBeUndefined();
  });
  // Review round 1, point 5.
  test("the filter digest covers every file the exporter's filter reads, and refuses to stand when it can't tell", () => {
    expect(Main.filterReadsCovered(join(OPT, "surface"))).toBeNull();
    expect(Main.wordListHash(join(OPT, "surface"))).toMatch(/^[0-9a-f]{64}$/);
    const R = mkdtempSync(join(tmpdir(), "reads-"));
    mkdirSync(join(R, "export"), { recursive: true });
    mkdirSync(join(R, "shared"), { recursive: true });
    writeFileSync(join(R, "export", "lib.ts"), 'const W = readFileSync(join(import.meta.dir, "vocabulary.txt"), "utf8");\n');
    writeFileSync(join(R, "export", "vocabulary.txt"), "apple\n");
    writeFileSync(join(R, "shared", "words.ts"), 'const S = readFileSync(join(import.meta.dir, "extra.txt"), "utf8");\n');
    writeFileSync(join(R, "shared", "extra.txt"), "one\n");
    expect(Main.filterReadsCovered(R)).toBeNull();
    const h0 = Main.wordListHash(R);
    expect(h0).toMatch(/^[0-9a-f]{64}$/);
    // A word list under shared/ is filter too.
    writeFileSync(join(R, "shared", "extra.txt"), "one\ntwo\n");
    expect(Main.wordListHash(R)).not.toBe(h0);
    // A read the digest can't cover (another path, another kind of file, another way to read): no filter digest.
    for (const src of ['const J = readFileSync(join(import.meta.dir, "..", "x.txt"), "utf8");', 'import cfg from "./cfg.json";', "const f = Bun.file(path);",
      'const t = readFileSync(join(import.meta.dir, "list.json"), "utf8");', 'const t = readFileSync(join(import.meta.dir, "gone.txt"), "utf8");']) {
      writeFileSync(join(R, "shared", "more.ts"), src + "\n");
      expect(Main.filterReadsCovered(R)).not.toBeNull();
      expect(Main.wordListHash(R)).toBeNull();
    }
  });
  test("the exporter's word lists are filter, its code is not", () => {
    const R = mkdtempSync(join(tmpdir(), "words-"));
    mkdirSync(join(R, "export", "names"), { recursive: true });
    writeFileSync(join(R, "export", "index.ts"), "code 1");
    writeFileSync(join(R, "export", "vocabulary.txt"), "apple\n");
    writeFileSync(join(R, "export", "names", "given-names.txt"), "Robin\n");
    const h0 = wordListHash(R);
    writeFileSync(join(R, "export", "index.ts"), "code 2");
    expect(wordListHash(R)).toBe(h0);
    writeFileSync(join(R, "export", "vocabulary.txt"), "apple\npear\n");
    const h1 = wordListHash(R);
    expect(h1).not.toBe(h0);
    writeFileSync(join(R, "export", "names", "given-names.txt"), "Robin\nSam\n");
    expect(wordListHash(R)).not.toBe(h1);
    symlinkSync(join(R, "export", "index.ts"), join(R, "export", "link.txt"));
    expect(wordListHash(R)).toBeNull();
  });
  const code = (r: Awaited<ReturnType<typeof enabled>>, text: string) => writeFileSync(join(r.e.surface, "export", "x.ts"), text);
  const asks = (r: Awaited<ReturnType<typeof enabled>>) => r.notices().filter((x) => x.startsWith("tell surface-dryrun")).length;
  test("an exporter update alone uploads with no new ask, again after a second update, and on later record changes", async () => {
    const r = await enabled();
    const before = asks(r);
    code(r, "export, updated");
    expect(await r.tick()).toBe("uploaded");
    expect(asks(r)).toBe(before);
    expect(r.puts().length).toBe(2);
    const st = JSON.parse(readFileSync(join(r.e.feed, "state.json"), "utf8"));
    expect(st.carry.enabled).toBe(readFileSync(join(r.e.feed, "enabled"), "utf8").trim());
    expect(st.carry.dry.carried).toBe(st.carry.enabled);
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P20 |\n");
    expect(await r.tick()).toBe("uploaded");
    code(r, "export, updated twice");
    expect(await r.tick()).toBe("uploaded");
    expect(asks(r)).toBe(before);
    expect(r.puts().length).toBe(4);
  });
  test("an update that also changes a word list, or lets a held row up, asks as before and uploads nothing", async () => {
    const r = await enabled();
    const before = asks(r);
    // A report that differs from the enabled one, so its line is a new one (the same line is never sent twice).
    r.ctl({ words: "pear" });
    code(r, "export, updated");
    writeFileSync(join(r.e.surface, "export", "vocabulary.txt"), "pear\n");
    expect(await r.tick()).toBe("dry run sent");
    expect(asks(r)).toBe(before + 1);
    expect(r.puts().length).toBe(1);
    const r2 = await enabled();
    r2.ctl({ counts: [10, 1, 0, 0, 9] });
    code(r2, "export, updated");
    expect(await r2.tick()).toBe("dry run sent");
    expect(r2.puts().length).toBe(1);
    expect(await r2.tick()).toBe("uploads are off until the owner enables the dry run");
  });
  test("a carry ends when he writes another id or empties his enabled file", async () => {
    const r = await enabled();
    code(r, "export, updated");
    expect(await r.tick()).toBe("uploaded");
    writeFileSync(join(r.e.feed, "enabled"), "");
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P21 |\n");
    expect(await r.tick()).toBe("dry run sent");
    expect(r.puts().length).toBe(2);
  });
  test("his own approval of a new dry run ends the carry; the carried check is never one he can name", async () => {
    const r = await enabled();
    r.ctl({ words: "carried" });
    code(r, "export, updated");
    expect(await r.tick()).toBe("uploaded");
    const st = JSON.parse(readFileSync(join(r.e.feed, "state.json"), "utf8"));
    expect(st.dry[st.carry.id]).toBeUndefined();
    writeFileSync(join(r.e.feed, "enabled"), `${st.carry.id}\n`);
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P22 |\n");
    expect(await r.tick()).toBe("dry run sent");
    expect(JSON.parse(readFileSync(join(r.e.feed, "state.json"), "utf8")).carry).toBeUndefined();
    const line = r.notices().filter((x) => x.startsWith("tell surface-dryrun")).pop()!;
    writeFileSync(join(r.e.feed, "enabled"), line.split(" ")[2] + "\n");
    expect(await r.tick()).toBe("uploaded");
    expect(r.puts().length).toBe(3);
  });
  // Review round 2, point 1: the baseline, the rows the upload after his own approval held back, checked on every
  // carried upload, never replaced by one.
  const st_ = (r: Awaited<ReturnType<typeof enabled>>) => JSON.parse(readFileSync(join(r.e.feed, "state.json"), "utf8"));
  test("round 2: a baseline-held row still held on the first carried tick and up on the next is refused, and the ask goes out", async () => {
    const r = await enabled();
    expect(st_(r).base.held).toEqual([H1, H2]);
    code(r, "export, updated");
    expect(await r.tick()).toBe("uploaded");
    expect(st_(r).carry).toBeDefined();
    const before = asks(r);
    r.ctl({ words: "baseline", counts: [11, 1, 1, 0, 9], held: [H2, H3], up: [U1, H1] });
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P30 |\n");
    expect(await r.tick()).toBe("dry run sent");
    expect(asks(r)).toBe(before + 1);
    expect(r.puts().length).toBe(2);
    expect(st_(r).carry).toBeUndefined();
    expect(st_(r).base.held).toEqual([H1, H2]);
  });
  test("round 2: a baseline-held row that vanishes for one upload and comes back after a further code update is refused", async () => {
    const r = await enabled();
    r.ctl({ words: "gone", counts: [9, 1, 0, 0, 8], held: [H2], up: [U1] });
    code(r, "export, updated");
    expect(await r.tick()).toBe("uploaded");
    expect(st_(r).last.held).toEqual([H2]);
    expect(st_(r).base.held).toEqual([H1, H2]);
    r.ctl({ words: "back", counts: [10, 1, 0, 0, 9], held: [H2], up: [U1, H1] });
    code(r, "export, updated again");
    expect(await r.tick()).toBe("dry run sent");
    expect(r.puts().length).toBe(2);
    expect(st_(r).carry).toBeUndefined();
  });
  // Cain 0.35.7: the baseline is a row's words. P7 is held at his approval and under the carry that follows.
  const P7 = rowIdPrint({ id: "P7", raw: "" });
  const site = (title: string, area = "home") => `| id | area | theme | title | status | waits | done | move | asked | written |\n|--|--|--|--|--|--|--|--|--|--|\n| P7 | ${area} | | ${title} | open | | when it is booked | you | | |\n`;
  const LET_UP = { words: "let up", counts: [10, 0, 1, 0, 9], held: [H2], up: [U1, P7] };
  async function approved(carry: boolean) {
    const r = await rotated();
    r.commit("state/surface.md", site("Juniper visit"));
    r.ctl({ held: [P7, H2] });
    expect(await r.tick()).toBe("dry run sent");
    writeFileSync(join(r.e.feed, "enabled"), r.notices().find((x) => x.startsWith("tell surface-dryrun"))!.split(" ")[2] + "\n");
    expect(await r.tick()).toBe("uploaded");
    expect(st_(r).base.texts[P7]).toHaveLength(1);
    if (carry) { code(r, "export, updated"); expect(await r.tick()).toBe("uploaded"); expect(st_(r).carry).toBeDefined(); }
    return r;
  }
  test("0.35.7: under a proven carry a baseline row reworded in the record goes up with no ask; its old words put back are refused", async () => {
    const r = await approved(true);
    const before = asks(r), puts = r.puts().length;
    r.ctl(LET_UP);
    r.commit("state/surface.md", site("A visit"));
    expect(await r.tick()).toBe("uploaded");
    expect([asks(r), r.puts().length, !!st_(r).carry]).toEqual([before, puts + 1, true]);
    // A second exporter update keeps it up: it is on his site with these very words. With others, it asks.
    expect(st_(r).base.out).toEqual({ [P7]: expect.any(String) });
    code(r, "export, updated again");
    expect(await r.tick()).toBe("uploaded");
    // The first words come back and the exporter still lets the row up: the code, not the record.
    r.commit("state/surface.md", site("Juniper visit"));
    expect(await r.tick()).toBe("dry run sent");
    expect([asks(r), r.puts().length, st_(r).carry]).toEqual([before + 1, puts + 2, undefined]);
  });
  test("0.35.7: a baseline row let up with its words unchanged is refused, whatever else of the record moved", async () => {
    const r = await approved(true);
    const before = asks(r), puts = r.puts().length;
    r.ctl(LET_UP);
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P7 |\n| P31 |\n");
    r.commit("state/surface.md", site("Juniper visit", "work"));
    expect(await r.tick()).toBe("dry run sent");
    expect([asks(r), r.puts().length, st_(r).carry]).toEqual([before + 1, puts, undefined]);
  });
  test("0.35.7: words a carried check still held are refused later; and a new exporter's first upload lets no held row up, reworded or not", async () => {
    const r = await approved(true);
    r.ctl({ held: [P7, H2] });
    r.commit("state/surface.md", site("Juniper again"));
    expect(await r.tick()).toBe("uploaded");
    expect(st_(r).base.texts[P7]).toHaveLength(2);
    r.ctl(LET_UP);
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P32 |\n");
    expect(await r.tick()).toBe("dry run sent");
    const r2 = await approved(false);
    r2.ctl(LET_UP);
    r2.commit("state/surface.md", site("A visit"));
    code(r2, "export, updated");
    expect(await r2.tick()).toBe("dry run sent");
    expect(r2.puts().length).toBe(1);
  });
  test("0.35.8 round 1, point 7: the 33rd rewording under a carry is refused, and the pause told to Cain names why", async () => {
    const r = await approved(true);
    r.ctl({ held: [P7, H2] });
    for (let i = 1; i <= 32; i++) { r.commit("state/surface.md", site(`Juniper visit ${i}`)); expect(await r.tick()).toBe("uploaded"); }
    expect(st_(r).base.cut).toEqual([P7]);
    r.ctl(LET_UP);
    r.commit("state/surface.md", site("A plain visit"));
    expect(await r.tick()).toBe("dry run sent");
    expect(st_(r).refused).toContain("reworded more than 32 times");
    r.advance(C.PAUSE_TELL);
    await r.tick();
    expect(r.relay.took.at(-1)).toMatch(/^His site has not updated since .*\(the carried approval ended: 1 row the last approved upload held back would go up: a row held back at his approval was reworded more than 32 times/);
    expect(r.relay.took.at(-1)).not.toContain("Juniper");
  });
  test("review round 1, point 1: originally held A, reworded to B and still held, then a carry: A stays held (a baseline that kept no words at his approval)", async () => {
    const r = await approved(true);
    // As on every install from before 0.35.7: the baseline kept no words at his approval.
    const f = join(r.e.feed, "state.json"), s0 = st_(r);
    delete s0.base.texts;
    writeFileSync(f, JSON.stringify(s0));
    r.ctl({ held: [P7, H2] });
    r.commit("state/surface.md", site("Juniper again"));
    expect(await r.tick()).toBe("uploaded");
    expect(st_(r).base.texts[P7]).toEqual([{ d: expect.stringMatching(/^[0-9a-f]{16}$/), how: "held" }]);
    const before = asks(r), puts = r.puts().length;
    r.ctl(LET_UP);
    r.commit("state/surface.md", site("Juniper visit"));
    expect(await r.tick()).toBe("dry run sent");
    expect([asks(r), r.puts().length, st_(r).carry]).toEqual([before + 1, puts, undefined]);
  });
  test("0.35.7 round 2, point 5: a held row reworded between the approved dry run and the upload keeps the dry run's words as approved, the new ones only held", async () => {
    const r = await rotated();
    r.commit("state/surface.md", site("Juniper visit"));
    r.ctl({ held: [P7, H2] });
    expect(await r.tick()).toBe("dry run sent");
    writeFileSync(join(r.e.feed, "enabled"), r.notices().find((x) => x.startsWith("tell surface-dryrun"))!.split(" ")[2] + "\n");
    r.commit("state/surface.md", site("A visit"));
    expect(await r.tick()).toBe("uploaded");
    expect(st_(r).base.texts[P7]).toEqual([{ d: rowTexts(site("Juniper visit"))[P7], how: "approval" }, { d: rowTexts(site("A visit"))[P7], how: "held" }]);
  });
  // Review round 2, point 3.
  test("round 2: a held row with no stable id blocks carry: once its id is repaired it does not go up under a carry", async () => {
    const R1 = "c3".repeat(8), I1 = "c4".repeat(8);
    const r = await rotated();
    r.ctl({ held: [R1, H2], noId: 1 });
    expect(await r.tick()).toBe("dry run sent");
    const line = r.notices().find((x) => x.startsWith("tell surface-dryrun"))!;
    writeFileSync(join(r.e.feed, "enabled"), line.split(" ")[2] + "\n");
    expect(await r.tick()).toBe("uploaded");
    expect(st_(r).base.noId).toBe(true);
    r.ctl({ words: "repaired", counts: [11, 1, 1, 0, 9], held: [H2, H3], up: [U1, I1], noId: 0 });
    code(r, "export, updated");
    expect(await r.tick()).toBe("dry run sent");
    expect(r.puts().length).toBe(1);
    expect(st_(r).carry).toBeUndefined();
    // A report that doesn't say counts as rows without a stable id; the feed reads the exporter's own line.
    expect(C.HELD_NO_ID).toBe(X.HELD_NO_ID);
    expect(C.rowsOf(`${C.HELD_PRINTS}${H1}\n${C.UP_PRINTS}\n${C.HELD_NO_ID}2\n`)).toEqual({ held: [H1], up: [], noId: 2 });
    expect(C.baseRefuses({ id: "e", held: [H1], noId: false }, { held: [], up: [H1] })).toBe("1 row the last approved upload held back would go up");
    expect(C.baseRefuses({ id: "e", held: [H1], noId: false }, null)).toBe("the new check gave no row digests");
    expect(C.baseRefuses(undefined, { held: [], up: [] })).not.toBeNull();
  });
});

// Cain 0.35.13: rows the exporter couldn't read.
describe("rows that can't be read", () => {
  type R = Awaited<ReturnType<typeof enabled>>;
  let n = 200;
  // A commit whose list has these rows, then a tick whose check can't read any of them, beside `hidden` others left out.
  const go = (r: R, rows: number[], hidden = 2) => {
    r.ctl({ counts: [20 + hidden + rows.length, 1, 0, hidden - 1 + rows.length, 20], unread: rows.map((_, i) => 3 + i) });
    r.commit("state/PENDING.md", `| ID |\n|--|\n${rows.map((i) => `| P${100 + i} |\n`).join("")}| P${++n} |\n`);
    return r.tick();
  };
  const upTo = (k: number) => Array.from({ length: k }, (_, i) => i);
  const told = (r: R) => r.notices().filter((x) => x.startsWith("say ")).map((x) => /^say Cain can't read (.*) on your list, so your site leaves (?:it|them) out from its next update until that is fixed\. quiet$/.exec(x)?.[1]);
  // What Cain was told of, through the link's relay.
  const cain = (r: R) => r.relay.took.map((x) => /^His site leaves out what can't be read on his list: (.*?)\. Fix each in the record: /.exec(x)?.[1]).filter(Boolean);
  const approve = (r: R) => writeFileSync(join(r.e.feed, "enabled"), r.notices().filter((x) => x.startsWith("tell surface-dryrun")).at(-1)!.split(" ")[2] + "\n");
  const HELD = "held: rows left out jumped";

  test("a slow drain: each row is told once by its item, and the fifth stops the uploads however slowly they came", async () => {
    const r = await enabled();
    for (const k of [1, 2, 3, 4]) expect(await go(r, upTo(k))).toBe("uploaded");
    // The count of rows left out that the next check is held against keeps none of the 4 (0.35.7's saved count too).
    expect(JSON.parse(readFileSync(join(r.e.feed, "state.json"), "utf8")).last.left).toBe(2);
    expect(await go(r, upTo(5))).toBe(HELD);
    expect(told(r)).toEqual(["P100", "P101", "P102", "P103", "P104"]);
    expect(cain(r)).toEqual(told(r));
    // The card that follows counts them among the rows that stay home for another reason (rows in less up, term, word).
    expect(r.card.asked.at(-1)).toMatchObject({ n: [27, 1, 0, 20, 0, 0] });
    expect(r.notices()).toContain("tell surface-dropped 5 rows on your list can't be read");
    // One repaired: uploads go on by themselves. Turning on the dry run accepts the count instead.
    expect(await go(r, upTo(4))).toBe("uploaded");
    expect(await go(r, upTo(8))).toBe(HELD);
    approve(r);
    expect(await r.tick()).toBe("uploaded");
    expect(await go(r, upTo(12))).toBe("uploaded");
    expect(await go(r, upTo(15))).toBe("uploaded");
    expect(await go(r, upTo(16))).toBe(HELD);
    // Repaired past what he accepted, it is held against the fewest since.
    expect(await go(r, [])).toBe("uploaded");
    expect(await go(r, upTo(5))).toBe(HELD);
  });

  test("rows with no line growing by up to 11 a day for three weeks never stop an upload, and never make room for unreadable ones", async () => {
    const r = await enabled();
    // The first day's come in a few at a time: many at once against few before still hold, as they always did.
    let hidden = 2;
    for (const more of [4, 4, 3, ...Array(20).fill(11)]) {
      expect(await go(r, [], (hidden += more))).toBe("uploaded");
      if (hidden >= 13) r.advance(C.DAY);
    }
    expect(await go(r, upTo(5), hidden)).toBe(HELD);
    expect(told(r)).toEqual([upTo(5).map((i) => `P${100 + i}`).join(", ")]);
  }, 180_000);

  test("the pause line says so when unreadable rows are the reason, and what happens next", () => {
    const text = (cause: string) => Bun.spawnSync(["bash", join(OPT, "notice.sh"), "text", "surface-dropped", cause]).stdout.toString();
    const t = text("5 rows on your list can't be read");
    for (const x of ["5 rows on your list can't be read, too many", "Cain's to keep, not yours to fix", "updates again by itself once enough of those rows can be read"]) expect(t).toContain(x);
    expect(t).not.toContain("word list");
    expect(text("12 rows left out, 8 up")).toContain("Many more rows than before would be left off your site");
  });

  test("rows newly held for a private term still stop the upload when rows that can't be read were left out before", async () => {
    // Both ways the count is saved: by an upload, and by the dry run he turns on.
    const r = await enabled(), left = "tell surface-dropped 7 rows left out, 20 up";
    expect(await go(r, upTo(3), 2)).toBe("uploaded");
    expect(await go(r, upTo(3), 7)).toBe(HELD);
    expect(r.notices()).toContain(left);
    expect(await go(r, upTo(8), 2)).toBe(HELD);
    approve(r);
    expect(await r.tick()).toBe("uploaded");
    expect(await go(r, upTo(8), 7)).toBe(HELD);
    expect(r.notices().filter((x) => x === left)).toHaveLength(2);
  });

  test("20 rows left out already and 19 unreadable at once: held", async () => {
    const r = await enabled();
    for (const k of [6, 10, 16, 20]) expect(await go(r, [], k)).toBe("uploaded");
    expect(await go(r, upTo(19), 20)).toBe(HELD);
  });

  test("with nothing left to send, unreadable rows or not, it is the empty list that holds", async () => {
    const r = await enabled();
    r.ctl({ counts: [7, 1, 0, 6, 0], unread: [3, 4, 5, 6, 7] });
    r.commit("state/PENDING.md", `| ID |\n|--|\n${upTo(5).map((i) => `| P${100 + i} |\n`).join("")}`);
    expect(await r.tick()).toBe("held: the list is empty");
    expect(r.notices().some((x) => x.startsWith("tell surface-empty"))).toBe(true);
  });

  test("under a carried approval the unreadable count is still held against what he last approved himself", async () => {
    const r = await enabled(), f = join(r.e.feed, "state.json");
    for (const words of ["export, updated", "export, updated twice"]) {
      writeFileSync(join(r.e.surface, "export", "x.ts"), words);
      // The dry run he named is gone from the state; the carry stands on the last upload.
      const st = JSON.parse(readFileSync(f, "utf8"));
      st.dry = {};
      writeFileSync(f, JSON.stringify(st));
      expect(await go(r, words.endsWith("twice") ? upTo(5) : upTo(4))).toBe(words.endsWith("twice") ? HELD : "uploaded");
    }
  });

  test("one odd row that stays for days is told once and stops nothing; broken again and again, at most once a day", async () => {
    const r = await enabled();
    for (let day = 0; day < 4; day++) {
      expect(await go(r, [0])).toBe("uploaded");
      r.advance(C.DAY);
    }
    expect(told(r)).toEqual(["P100"]);
    for (const rows of [[], [0], [0, 1], [1], [0, 1], [1], [0, 1]]) expect(await go(r, rows)).toBe("uploaded");
    expect(told(r)).toEqual(["P100", "P100", "P101"]);
    // Still broken a day after he was told: said once more, with nothing new on the list, and then not again.
    for (let day = 0; day < 3; day++) {
      r.advance(C.DAY);
      await r.tick();
    }
    expect(told(r)).toEqual(["P100", "P100", "P101", "P100"]);
    expect(cain(r)).toEqual(told(r));
  });

  // The list with rows that have no id at these lines (3 is the first row), the rest readable; each such row says
  // "Fence" unless given other words.
  const noId = (r: R, at: number[], words: Record<number, string> = {}) => {
    const last = Math.max(2, ...at);
    r.ctl({ counts: [10, 1, 0, 2, 7], unread: at });
    r.commit("state/PENDING.md", `| ID |\n|--|\n${Array.from({ length: last - 2 }, (_, i) => (at.includes(i + 3) ? `| ${words[i + 3] ?? "Fence"} |\n` : `| P${++n} |\n`)).join("")}| P${++n} |\n`);
    return r.tick();
  };
  test("rows with no id are one thing: a row that only shifts, all day and over three days, is told once", async () => {
    const r = await enabled();
    for (const line of [3, 4, 5, 6, 7]) {
      expect(await noId(r, [line])).toBe("uploaded");
      r.advance(C.MIN);
    }
    expect(told(r)).toEqual(["line 3"]);
    for (const line of [8, 9, 10]) {
      r.advance(C.DAY);
      expect(await noId(r, [line])).toBe("uploaded");
      await r.tick();
    }
    expect(told(r)).toEqual(["line 3"]);
    expect(cain(r)).toEqual(told(r));
    // No text of the row in what is saved, only its digest.
    const saved = readFileSync(join(r.e.feed, "state.json"), "utf8");
    expect(saved).not.toContain("Fence");
    expect(JSON.parse(saved).unread[C.NO_ID].sigs).toEqual([expect.stringMatching(/^[0-9a-f]{16}$/)]);
  });
  test("a second row with no id on the same day waits for the next day's line; none left, then a new one, is told again", async () => {
    const r = await enabled();
    expect(await noId(r, [3])).toBe("uploaded");
    r.advance(C.MIN);
    expect(await noId(r, [3, 5])).toBe("uploaded");
    expect(told(r)).toEqual(["line 3"]);
    r.advance(C.DAY);
    await r.tick();
    expect(told(r)).toEqual(["line 3", "line 3, line 5"]);
    expect(r.notices().filter((x) => x.startsWith("say ")).at(-1)).toContain("leaves them out");
    // None left: nothing more is said, and the next one is new.
    expect(await noId(r, [])).toBe("uploaded");
    r.advance(C.DAY);
    await r.tick();
    expect(told(r)).toHaveLength(2);
    expect(await noId(r, [4])).toBe("uploaded");
    expect(told(r)).toEqual(["line 3", "line 3, line 5", "line 4"]);
  });
  test("another row at the same line is new, though the line he reads is the same: told the next day, once", async () => {
    const r = await enabled();
    expect(await noId(r, [3])).toBe("uploaded");
    r.advance(C.MIN);
    expect(await noId(r, [3], { 3: "Gate" })).toBe("uploaded");
    expect(told(r)).toEqual(["line 3"]);
    for (let day = 0; day < 3; day++) {
      r.advance(C.DAY);
      await r.tick();
    }
    expect(told(r)).toEqual(["line 3", "line 3"]);
    expect(cain(r)).toEqual(told(r));
  });
  test("an eleventh row with no id is told the next day, though only ten lines are named", async () => {
    const r = await enabled(), ten = Array.from({ length: 10 }, (_, i) => 3 + i), named = ten.map((i) => `line ${i}`).join(", ");
    expect(await noId(r, ten)).toBe("uploaded");
    r.advance(C.DAY);
    expect(await noId(r, [...ten, 13])).toBe("uploaded");
    expect(told(r)).toEqual([named, `${named} and 1 more`]);
    // A twelfth, which leaves ten lines and "more" in the line: still new.
    r.advance(C.DAY);
    expect(await noId(r, [...ten, 13, 14], { 14: "Gate" })).toBe("uploaded");
    expect(told(r)).toEqual([named, `${named} and 1 more`, `${named} and 2 more`]);
  });
  test("the clock set back a day: a new row with no id is still told, and the ones told are not said again", async () => {
    const r = await enabled(), f = join(r.e.feed, "state.json");
    expect(await noId(r, [3])).toBe("uploaded");
    // As the state reads once the clock is a day behind: the last line is a day ahead of now.
    const st = JSON.parse(readFileSync(f, "utf8")), x = st.unread[C.NO_ID];
    Object.assign(x, { told: x.told + C.DAY, cain: x.cain + C.DAY });
    writeFileSync(f, JSON.stringify(st));
    r.advance(C.MIN);
    expect(await noId(r, [3])).toBe("uploaded");
    await r.tick();
    expect(told(r)).toEqual(["line 3"]);
    r.advance(C.MIN);
    expect(await noId(r, [3, 5], { 5: "Gate" })).toBe("uploaded");
    expect(told(r)).toEqual(["line 3", "line 3, line 5"]);
    expect(cain(r)).toEqual(told(r));
  });
  test("a state saved before the digests: the rows with no id count as not told yet, a day after the last line at the soonest", async () => {
    const r = await enabled(), f = join(r.e.feed, "state.json");
    expect(await noId(r, [3])).toBe("uploaded");
    const st = JSON.parse(readFileSync(f, "utf8")), { told: at, cain: by } = st.unread[C.NO_ID];
    st.unread[C.NO_ID] = { name: "line 3", rows: 1, told: at, cain: by, gone: false };
    writeFileSync(f, JSON.stringify(st));
    r.advance(C.MIN);
    expect(await noId(r, [3])).toBe("uploaded");
    expect(told(r)).toEqual(["line 3"]);
    r.advance(C.DAY);
    await r.tick();
    expect(told(r)).toEqual(["line 3", "line 3"]);
    for (let day = 0; day < 2; day++) {
      r.advance(C.DAY);
      await r.tick();
    }
    expect(told(r)).toEqual(["line 3", "line 3"]);
    expect(cain(r)).toEqual(told(r));
  });

  test("a line his bot didn't take is tried again with nothing new to upload; many rows go in lines of 20", async () => {
    const r = await enabled();
    r.noticeExit(1);
    expect(await go(r, [0])).toBe("uploaded");
    expect(await r.tick()).toBe("up to date");
    expect(told(r)).toEqual(["P100"]);
    r.noticeExit(null);
    r.advance(5 * C.MIN);
    expect(await r.tick()).toBe("up to date");
    r.advance(C.DAY);
    expect(await r.tick()).toBe("up to date");
    expect(told(r)).toEqual(["P100", "P100"]);
    expect(await go(r, upTo(45))).toBe(HELD);
    expect(told(r).slice(2).map((x) => x!.split(", ").length)).toEqual([20, 20, 4]);
  });

  test("a line the link didn't take for Cain is tried again by itself: he isn't told twice, nor Cain", async () => {
    const r = await enabled();
    r.relay.refuse = 1;
    expect(await go(r, [0])).toBe("uploaded");
    expect([told(r), cain(r)]).toEqual([["P100"], []]);
    r.advance(5 * C.MIN);
    for (let i = 0; i < 3; i++) expect(await r.tick()).toBe("up to date");
    expect([told(r), cain(r)]).toEqual([["P100"], ["P100"]]);
  });

  test("a telling that keeps failing is tried further and further apart, up to an hour, and logged once; his goes on without Cain's", async () => {
    const r = await enabled();
    r.relay.refuse = 99;
    const lines: string[] = [], was = console.log, tries = () => r.relay.lines.filter((x) => x.startsWith("His site leaves out")).length;
    console.log = (...x: unknown[]) => void lines.push(x.join(" "));
    try {
      expect(await go(r, [0])).toBe("uploaded");
      for (const [i, wait] of [5, 10, 20, 40, 60, 60].entries()) {
        // A tick 2 minutes before it is due tries nothing; the next one does.
        r.advance((wait - 4) * C.MIN);
        await r.tick();
        expect([wait, tries()]).toEqual([wait, i + 1]);
        await r.tick();
        expect([wait, tries()]).toEqual([wait, i + 2]);
      }
    } finally { console.log = was; }
    expect(lines.filter((x) => x.includes("couldn't be told which rows can't be read"))).toHaveLength(1);
    expect(await go(r, [0, 1])).toBe("uploaded");
    expect(told(r)).toEqual(["P100", "P101"]);
    r.relay.refuse = 0;
    r.advance(C.HOUR);
    await r.tick();
    expect(cain(r)).toEqual(["P100, P101"]);
  });

  test("two reasons at once are both told, and new rows by a word list still ask once a day at most", async () => {
    const r = await enabled(), prints = Array.from({ length: 5 }, (_, i) => `${i}`.repeat(16));
    const both = async (o: object, k: number) => {
      r.ctl({ unread: upTo(k).map((i) => 3 + i), ...o });
      r.commit("state/PENDING.md", `| ID |\n|--|\n${upTo(k).map((i) => `| P${100 + i} |\n`).join("")}| P${++n} |\n`);
      return r.tick();
    };
    expect(await both({ counts: [37, 1, 0, 16, 20] }, 5)).toBe(HELD);
    expect(r.notices()).toContain("tell surface-dropped 5 rows on your list can't be read; 12 rows left out, 20 up");
    const asks = () => r.card.asked.filter((x) => "n" in x).length + r.notices().filter((x) => x.startsWith("tell surface-dryrun")).length;
    expect(await both({ counts: [27, 1, 0, 6, 20, 5], prints }, 5)).toBe(HELD);
    expect(r.notices()).toContain("tell surface-dropped 5 rows on your list can't be read; 5 new rows up only through a word list, 0 before");
    const n1 = asks();
    expect(await both({ counts: [28, 1, 0, 7, 20, 5], prints }, 6)).toBe("held: many new rows up only through a word list; asked already today");
    expect(asks()).toBe(n1);
    const t = Bun.spawnSync(["bash", join(OPT, "notice.sh"), "text", "surface-dropped", "5 rows on your list can't be read; 12 rows left out, 20 up"]).stdout.toString();
    for (const x of ["Many more rows than before would be left off your site", "5 rows on your list can't be read; 12 rows left out, 20 up"]) expect(t).toContain(x);
  });

  test("with the run's copy of the list gone the check counts nothing; with the live rows not pinned, no overdue file is named", async () => {
    const r = await enabled();
    r.ctl({ counts: [10, 1, 0, 3, 6], unread: [3, 4] });
    const feed = makeFeed({ ...r.e }), pin = () => feed.pin(sh(join(r.R, "work"), "rev-parse", "HEAD"), feed.digests()!);
    pin();
    expect(feed.check().counts).toMatchObject({ unread: 2 });
    rmSync(join(r.e.feed, "run", "record", "state", "PENDING.md"));
    expect(feed.check().counts).toBeNull();
    pin();
    mkdirSync(join(r.e.feed, "run", "waiting.json.tmp"), { recursive: true });
    expect(() => feed.pinWaiting("{}", undefined, [])).toThrow();
    feed.check();
    expect(JSON.parse(r.calls().at(-1)!).a).not.toContain("--overdue");
  });

  test("a report that doesn't say which rows couldn't be read, or names more than were left out, uploads nothing", async () => {
    const r = await enabled();
    for (const unread of [null, [3]]) {
      r.ctl({ unread });
      r.commit("state/PENDING.md", `| ID |\n|--|\n| P${++n} |\n`);
      r.advance(C.HOUR);
      expect(await r.tick()).toBe("the check failed");
    }
  });
});

describe("0.35.7: his card for a dry run, and the pause told to Cain", () => {
  const st = (r: ReturnType<typeof rig>) => JSON.parse(readFileSync(join(r.e.feed, "state.json"), "utf8"));
  const WAITS = "uploads are off until the owner enables the dry run";
  test("a passing dry run asks the link for the card and names its id in root's pending file; no plain notice; his tap uploads and retires it", async () => {
    const r = await rotated();
    r.card.answer = "posted";
    expect(await r.tick()).toBe("dry run sent");
    const [id, dry] = pendOf(r.e.feed);
    expect(st(r).dry[dry].g).toBe(id);
    expect(r.card.asked).toEqual([{ id, n: [10, 1, 1, 8, 0, 0] }]);
    expect(r.notices().some((x) => x.startsWith("tell surface-dryrun"))).toBe(false);
    expect(st(r).card).toBe(id);
    // Asked again each tick it waits (the link posts only when none is up), so a card the link lost comes again.
    r.card.answer = "open";
    expect(await r.tick()).toBe(WAITS);
    expect(r.card.asked).toEqual([{ id, n: [10, 1, 1, 8, 0, 0] }, { id, n: [10, 1, 1, 8, 0, 0] }]);
    expect(r.notices().some((x) => x.startsWith("tell surface-dryrun"))).toBe(false);
    // His tap, as the link keeps it (link/feedtap.ts): another id writes nothing, his own uploads.
    expect(feedEnable(r.e.feed, "0".repeat(16), ME).ok).toBe(false);
    expect(await r.tick()).toBe(WAITS);
    expect(feedEnable(r.e.feed, id, ME)).toEqual({ ok: true, why: "" });
    expect(await r.tick()).toBe("uploaded");
    expect(existsSync(join(r.e.feed, "pending"))).toBe(false);
    expect(r.card.asked.at(-1)).toEqual({ retire: "back" });
    expect(st(r).card).toBeUndefined();
    expect(feedEnable(r.e.feed, id, ME).ok).toBe(false);
  });
  test("the link down or stopped: the notice goes as before, and the card is asked for each tick, for a dry run from before 0.35.7 too", async () => {
    const r = await rotated();
    expect(await r.tick()).toBe("dry run sent");
    const id = r.notices().find((x) => x.startsWith("tell surface-dryrun"))!.split(" ")[2];
    const f = join(r.e.feed, "state.json"), s0 = st(r);
    delete s0.dry[id].n;
    writeFileSync(f, JSON.stringify(s0));
    rmSync(join(r.e.feed, "pending"));
    r.card.answer = "stopped";
    expect(await r.tick()).toBe(WAITS);
    expect(st(r).card).toBeUndefined();
    r.card.answer = "posted";
    expect(await r.tick()).toBe(WAITS);
    const g = st(r).dry[id].g;
    // 0.35.8 round 1, point 5: the notice gives word and other together, so they go in as other.
    // 0.35.8 round 2, point 4: and the card is told they are mixed, so it never claims 0 for words.
    expect(r.card.asked.at(-1)).toEqual({ id: g, n: [10, 1, 0, 8, 0, 0], mixed: true });
    expect(readFileSync(join(r.e.feed, "pending"), "utf8")).toBe(`${g} ${id}\n`);
    expect(st(r).card).toBe(g);
    expect(r.notices().filter((x) => x.startsWith("tell surface-dryrun")).length).toBe(1);
  });
  test("a tap for a dry run whose filter has since changed uploads nothing: a new dry run and a new card follow", async () => {
    const r = await rotated();
    r.card.answer = "posted";
    expect(await r.tick()).toBe("dry run sent");
    const id = st(r).card;
    writeFileSync(join(r.e.policy, "exporter.json"), '{"names": []}\n');
    r.ctl({ words: "another filter" });
    expect(feedEnable(r.e.feed, id, ME).ok).toBe(true);
    expect(await r.tick()).toBe("dry run sent");
    expect(r.puts().length).toBe(0);
    expect(st(r).card).not.toBe(id);
    expect(pendOf(r.e.feed)[0]).toBe(st(r).card);
  });
  test("0.35.7: rows with no line yet never count as a jump, under his fresh approval; rows newly held for a private term do", async () => {
    const r = await rotated();
    r.ctl({ counts: [161, 8, 0, 0, 153] });
    expect(await r.tick()).toBe("dry run sent");
    writeFileSync(join(r.e.feed, "enabled"), r.notices().find((x) => x.startsWith("tell surface-dryrun"))!.split(" ")[2] + "\n");
    expect(await r.tick()).toBe("uploaded");
    r.ctl({ counts: [174, 8, 0, 19, 147], unwritten: 19 });
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P60 |\n");
    expect(await r.tick()).toBe("uploaded");
    expect([st(r).last.left, st(r).last.up]).toEqual([8, 147]);
    r.ctl({ counts: [174, 27, 0, 0, 147] });
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P61 |\n");
    expect(await r.tick()).toBe("held: rows left out jumped");
    expect(r.puts().length).toBe(2);
  });
  test("a site behind for half an hour is told to Cain once, with no row text, and once more when it updates again", async () => {
    const r = await enabled();
    const told = () => r.relay.took;
    r.ctl({ put: 3, words: "zorblat" });
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P50 |\n");
    expect(await r.tick()).toBe("the upload failed");
    expect(told()).toEqual([]);
    r.advance(C.PAUSE_TELL);
    await r.tick();
    expect(told().length).toBe(1);
    expect(told()[0]).toMatch(/^His site has not updated since \d{4}-\d\d-\d\d \d\d:\d\d UTC: .*Open an item for it in your record/);
    expect(told()[0]).not.toContain("zorblat");
    r.advance(C.DAY);
    await r.tick();
    expect(told().length).toBe(1);
    r.ctl({});
    r.advance(2 * C.HOUR);
    expect(await r.tick()).toBe("uploaded");
    expect(told().length).toBe(2);
    expect(told()[1]).toMatch(/^His site is updating again .*Close the item/);
    expect(st(r).pause).toBeUndefined();
    expect(await r.tick()).toBe("up to date");
    expect(told().length).toBe(2);
  });
});

describe("0.35.7 review round 1: the stop check, only the newest filter run, the relay, and his tap", () => {
  const st = (r: ReturnType<typeof rig>) => JSON.parse(readFileSync(join(r.e.feed, "state.json"), "utf8"));
  const put = (r: ReturnType<typeof rig>, f: (s: any) => void) => { const s = st(r); f(s); writeFileSync(join(r.e.feed, "state.json"), JSON.stringify(s)); };
  // Open rows P1 to Pn in a real open table, and their stable digests as the exporter prints them.
  const pendingOf = (ids: number[], note = "") => "| ID | Item | Who | Next step | Waits for | Done when | Since |\n|--|--|--|--|--|--|--|\n"
    + ids.map((i) => `| P${i} | thing${note} | Cain | next | | done | 2026-12-01 |\n`).join("");
  const span = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
  const pending = (n: number, note = "") => pendingOf(span(1, n), note);
  const pr = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => rowIdPrint({ id: `P${from + i}`, raw: "" }));
  async function approvedWith(o: object, n: number) {
    const r = await rotated();
    r.ctl(o);
    r.commit("state/PENDING.md", pending(n));
    expect(await r.tick()).toBe("dry run sent");
    writeFileSync(join(r.e.feed, "enabled"), r.notices().find((x) => x.startsWith("tell surface-dryrun"))!.split(" ")[2] + "\n");
    expect(await r.tick()).toBe("uploaded");
    return r;
  }
  test("point 2: 30 old missing lines can't hide 30 new private hold-backs; a count that can't be worked out again asks for a fresh dry run", async () => {
    for (const how of ["recount", "none"]) {
      const r = await approvedWith({ counts: [80, 5, 0, 30, 45], held: pr(1, 5), up: pr(6, 50), unwritten: 30 }, 80);
      // As an install from before 0.35.7 saved it: every row with no line counted as left out, and no basis or rows up.
      put(r, (s) => {
        s.last.left = 35; delete s.last.basis; delete s.last.upRows;
        for (const d of Object.values(s.dry) as any[]) { d.left = 35; delete d.basis; }
        if (how === "none") delete s.last.held;
      });
      const puts = r.puts().length;
      r.ctl({ counts: [80, 35, 0, 30, 15], held: pr(1, 35), up: pr(36, 50), unwritten: 30 });
      r.commit("state/PENDING.md", pending(80, " again"));
      expect(await r.tick()).toBe(how === "recount" ? "held: rows left out jumped" : "dry run sent");
      expect(r.puts().length).toBe(puts);
    }
  });
  test("point 3: rows never on his site leave the count; when half the lines vanish, the upload stops", async () => {
    const r = await approvedWith({ counts: [50, 5, 0, 0, 45], held: pr(1, 5), up: pr(6, 50) }, 50);
    expect(st(r).last.upRows).toEqual(pr(6, 50));
    // 20 new rows with no line yet: never on his site, no jump.
    r.ctl({ counts: [70, 5, 0, 20, 45], held: pr(1, 5), up: pr(6, 50), unwritten: 20, noLine: pr(51, 70) });
    r.commit("state/PENDING.md", pending(70));
    expect(await r.tick()).toBe("uploaded");
    expect([st(r).last.left, st(r).last.basis]).toEqual([5, C.BASIS]);
    // A truncated state/surface.md: 22 rows on his site lost their line, still open. They count.
    r.ctl({ counts: [70, 5, 0, 42, 23], held: pr(1, 5), up: pr(6, 28), unwritten: 42, noLine: pr(29, 70) });
    r.commit("state/surface.md", "half of it\n");
    expect(await r.tick()).toBe("held: rows left out jumped");
    expect(r.puts().length).toBe(2);
    // Closed instead of losing their line: they are no longer open, so nothing is left out.
    r.ctl({ counts: [48, 5, 0, 20, 23], held: pr(1, 5), up: pr(6, 28), unwritten: 20, noLine: pr(51, 70) });
    r.commit("state/PENDING.md", pendingOf([...span(1, 28), ...span(51, 70)]));
    expect(await r.tick()).toBe("uploaded");
  });
  test("point 4: a filter superseded before any new run: the pending id goes, the card comes off as replaced, and a tap on it writes nothing", async () => {
    const r = await rotated();
    r.card.answer = "posted";
    expect(await r.tick()).toBe("dry run sent");
    const a = st(r).card;
    expect(pendOf(r.e.feed)[0]).toBe(a);
    // A new filter, and nothing can run yet (the link's records unreadable).
    writeFileSync(join(r.e.policy, "exporter.json"), '{"names": []}\n');
    writeFileSync(r.e.link, "not json");
    r.card.answer = "retired";
    expect(await r.tick()).toBe("held: the link's records can't be read");
    expect(existsSync(join(r.e.feed, "pending"))).toBe(false);
    expect(r.card.asked.at(-1)).toEqual({ retire: "replaced" });
    expect([st(r).card, st(r).cardOff]).toEqual([undefined, undefined]);
    expect(feedEnable(r.e.feed, a, ME)).toEqual({ ok: false, why: FEED_STALE });
    expect(existsSync(join(r.e.feed, "enabled"))).toBe(false);
  });
  test("point 4: a newer dry run that fails takes the older one off; the card's retirement is tried until the link takes it", async () => {
    const r = await rotated();
    r.card.answer = "posted";
    expect(await r.tick()).toBe("dry run sent");
    const a = st(r).card;
    writeFileSync(join(r.e.policy, "exporter.json"), '{"names": []}\n');
    r.ctl({ check: 1 });
    r.card.answer = null;
    expect(await r.tick()).toBe("dry run sent");
    expect(existsSync(join(r.e.feed, "pending"))).toBe(false);
    expect(r.card.asked.at(-1)).toEqual({ retire: "replaced" });
    expect([st(r).card, st(r).cardOff]).toEqual([a, "replaced"]);
    expect(feedEnable(r.e.feed, a, ME).ok).toBe(false);
    r.card.answer = "retired";
    await r.tick();
    expect(r.card.asked.at(-1)).toEqual({ retire: "replaced" });
    expect([st(r).card, st(r).cardOff]).toEqual([undefined, undefined]);
    expect(existsSync(join(r.e.feed, "enabled"))).toBe(false);
  });
  test("point 5: the pause line goes through the link's relay; refused once, it is not told, and goes at the next tick", async () => {
    const r = await enabled();
    r.ctl({ put: 3 });
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P50 |\n");
    expect(await r.tick()).toBe("the upload failed");
    r.advance(C.PAUSE_TELL);
    r.relay.refuse = 1;
    await r.tick();
    expect([r.relay.lines.length, r.relay.took.length, !!st(r).pause.told]).toEqual([1, 0, false]);
    expect(existsSync(join(r.R, "relay.queue"))).toBe(false);
    await r.tick();
    expect([r.relay.lines.length, r.relay.took.length, st(r).pause.told]).toEqual([2, 1, true]);
    expect(r.relay.took[0]).toMatch(/^His site has not updated since/);
  });
  test("point 6, as 0.35.8 round 1 point 1 has it: one setup wait starts no pause; setup that never finishes is told once", async () => {
    const r = await enabled();
    r.keys("nothing listed\n");
    expect(await r.tick()).toBe("the key list doesn't list the feed's key alone");
    expect([r.relay.lines, st(r).pause.soft]).toEqual([[], true]);
    r.advance(C.DAY);
    expect(await r.tick()).toBe("the key list doesn't list the feed's key alone");
    r.advance(C.HOUR);
    await r.tick();
    expect(r.relay.took.length).toBe(1);
    expect(r.relay.took[0]).toMatch(/^His site has not updated since/);
  });
  test("0.35.8 round 1, point 1: a dry run failing for over half an hour is told once", async () => {
    const r = await enabled();
    writeFileSync(join(r.e.policy, "exporter.json"), '{"names": []}\n');
    r.ctl({ check: 1 });
    expect(await r.tick()).toBe("dry run sent");
    for (let i = 0; i < 7; i++) { r.advance(5 * C.MIN); expect(await r.tick()).toBe("the dry run failed; it runs again later"); }
    expect(r.relay.took.length).toBe(1);
    expect(r.relay.took[0]).toMatch(/^His site has not updated since .*the dry run failed/);
  });
  test("0.35.8 round 1, point 2: consecutive ok ticks after a told pause give one back; one the link refused goes at the next", async () => {
    const r = await enabled();
    r.ctl({ put: 3 });
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P50 |\n");
    expect(await r.tick()).toBe("the upload failed");
    r.advance(C.PAUSE_TELL);
    await r.tick();
    expect(r.relay.took.length).toBe(1);
    r.ctl({});
    r.advance(2 * C.HOUR);
    r.relay.refuse = 1;
    expect(await r.tick()).toBe("uploaded");
    expect([r.relay.took.length, st(r).pause.told]).toEqual([1, true]);
    for (let i = 0; i < 3; i++) expect(await r.tick()).toBe("up to date");
    expect(r.relay.took.length).toBe(2);
    expect(r.relay.took[1]).toMatch(/^His site is updating again/);
    expect(st(r).pause).toBeUndefined();
  });
  test("point 7: from his tap to the feed: the enabled file is the owner's 0644, as the way back by hand leaves it, and the feed uploads on it", async () => {
    const r = await rotated();
    r.card.answer = "posted";
    expect(await r.tick()).toBe("dry run sent");
    const asked = r.card.asked.at(-1) as { id: string; n: number[] };
    const L = linkRig({ extra: { enableFeed: (id: string) => feedEnable(r.e.feed, id, ME) } });
    const out = await L.link.feedCard(asked.id, asked.n), dry = pendOf(r.e.feed)[1];
    expect(await L.tap(L.msg(out.message!), `k:feed-on:${asked.id}`)).toBe("feed on");
    const f = statSync(join(r.e.feed, "enabled"));
    expect([f.mode & 0o7777, f.uid, f.gid, readFileSync(join(r.e.feed, "enabled"), "utf8")]).toEqual([0o644, ME.uid, ME.gid, `${dry} ${asked.id}\n`]);
    expect(await r.tick()).toBe("uploaded");
  });
  test("0.35.8 round 1, point 3: a pending file that can't be read is no stale tap: the card stays live, he is told, and his next tap works", async () => {
    const r = await rotated();
    r.card.answer = "posted";
    expect(await r.tick()).toBe("dry run sent");
    const asked = r.card.asked.at(-1) as { id: string; n: number[] }, pf = join(r.e.feed, "pending"), good = readFileSync(pf);
    const L = linkRig({ extra: { enableFeed: (id: string) => feedEnable(r.e.feed, id, ME) } });
    const out = await L.link.feedCard(asked.id, asked.n);
    for (const bad of ["dir", "garbled"]) {
      rmSync(pf, { force: true, recursive: true });
      if (bad === "dir") mkdirSync(pf); else writeFileSync(pf, "not a token\n");
      const w = feedEnable(r.e.feed, asked.id, ME);
      expect([w.ok, w.why === FEED_STALE, w.why]).toEqual([false, false, expect.stringMatching(/^the feed's pending file couldn't be read/)]);
      expect(await L.tap(L.msg(out.message!), `k:feed-on:${asked.id}`)).toBe("refused");
      expect([L.state().messages[out.message!].outcome, L.buttons(out.message!)]).toEqual([undefined, ["Turn it on"]]);
    }
    rmSync(pf, { force: true, recursive: true });
    expect(feedEnable(r.e.feed, asked.id, ME)).toEqual({ ok: false, why: FEED_STALE });
    writeFileSync(pf, good);
    expect(await L.tap(L.msg(out.message!), `k:feed-on:${asked.id}`)).toBe("feed on");
    expect(existsSync(join(r.e.feed, "enabled"))).toBe(true);
  });
  test("round 2, point 1, and round 3, point 1: filter A passes, B fails, back to A: a fresh dry run with a token of its own; A's old card is refused, the new one's tap uploads", async () => {
    const r = await rotated();
    r.card.answer = "posted";
    expect(await r.tick()).toBe("dry run sent");
    const [g1, a] = pendOf(r.e.feed), f = join(r.e.policy, "exporter.json"), A = readFileSync(f);
    // The old card stays open at the link: the link is down when the failed run retires it.
    const L = linkRig({ extra: { enableFeed: (id: string) => feedEnable(r.e.feed, id, ME) } });
    const old = await L.link.feedCard(g1, (r.card.asked.at(-1) as { n: number[] }).n);
    writeFileSync(f, '{"names": []}\n');
    r.ctl({ check: 1, words: "filter B" });
    r.card.answer = null;
    expect(await r.tick()).toBe("dry run sent");
    expect(Object.keys(st(r).dry).length).toBe(2);
    const failed = Math.max(...Object.values(st(r).dry).map((x: any) => x.at));
    writeFileSync(f, A);
    r.ctl({});
    r.card.answer = "posted";
    expect(await r.tick()).toBe("dry run sent");
    const [g2, a2] = pendOf(r.e.feed);
    expect([a2, st(r).card, st(r).dry[a].g]).toEqual([a, g2, g2]);
    expect(g2).not.toBe(g1);
    expect(st(r).dry[a].at).toBeGreaterThan(failed);
    // The same report, so the same dry run id: the old card's token is refused all the same, and writes nothing.
    expect(await L.tap(L.msg(old.message!), `k:feed-on:${g1}`)).toBe(`dead: ${FEED_STALE}`);
    expect(feedEnable(r.e.feed, g1, ME)).toEqual({ ok: false, why: FEED_STALE });
    expect(existsSync(join(r.e.feed, "enabled"))).toBe(false);
    expect(await r.tick()).toBe("uploads are off until the owner enables the dry run");
    expect(r.puts().length).toBe(0);
    const fresh = await L.link.feedCard(g2, (r.card.asked.at(-1) as { n: number[] }).n);
    expect(await L.tap(L.msg(fresh.message!), `k:feed-on:${g2}`)).toBe("feed on");
    expect(readFileSync(join(r.e.feed, "enabled"), "utf8")).toBe(`${a} ${g2}\n`);
    expect(await r.tick()).toBe("uploaded");
  });
  test("round 2, point 2: a count saved while the rows on his site were unknown can't hide newly private rows once they are known", async () => {
    const r = await approvedWith({ counts: [50, 5, 0, 0, 45], held: pr(1, 5), up: pr(6, 50) }, 50);
    // As an upload from before 0.35.7 left it: no rows up kept, and its report gone.
    put(r, (s) => { delete s.last.upRows; });
    rmSync(join(r.e.feed, "left-out.txt"));
    r.ctl({ counts: [80, 5, 0, 30, 45], held: pr(1, 5), up: pr(6, 50), unwritten: 30 });
    r.commit("state/PENDING.md", pending(80));
    expect(await r.tick()).toBe("held: rows left out jumped");
    writeFileSync(join(r.e.feed, "enabled"), r.notices().filter((x) => x.startsWith("tell surface-dryrun")).at(-1)!.split(" ")[2] + "\n");
    expect(await r.tick()).toBe("uploaded");
    expect(st(r).last.left).toBe(5);
    // Known now: the 30 rows get their lines, held for a private term. They count.
    r.ctl({ counts: [80, 35, 0, 0, 45], held: [...pr(1, 5), ...pr(51, 80)], up: pr(6, 50) });
    r.commit("state/PENDING.md", pending(80, " again"));
    expect(await r.tick()).toBe("held: rows left out jumped");
    expect(r.puts().length).toBe(2);
  });
  test("round 3, point 2: a dry run made while the rows on his site are unknown saves no row with no line as slack: rows that turn private before his tap stop the first upload", async () => {
    const r = await approvedWith({ counts: [50, 5, 0, 0, 45], held: pr(1, 5), up: pr(6, 50) }, 50);
    put(r, (s) => { delete s.last.upRows; });
    rmSync(join(r.e.feed, "left-out.txt"));
    r.ctl({ counts: [80, 5, 0, 30, 45], held: pr(1, 5), up: pr(6, 50), unwritten: 30 });
    r.commit("state/PENDING.md", pending(80));
    expect(await r.tick()).toBe("held: rows left out jumped");
    const id = r.notices().filter((x) => x.startsWith("tell surface-dryrun")).at(-1)!.split(" ")[2];
    expect(st(r).dry[id].left).toBe(5);
    writeFileSync(join(r.e.feed, "enabled"), `${id}\n`);
    // Before his tap is used: 30 rows that were up turn private, and the 30 with no line get theirs and go up.
    r.ctl({ counts: [80, 35, 0, 0, 45], held: pr(1, 35), up: pr(36, 80) });
    r.commit("state/PENDING.md", pending(80, " again"));
    expect(await r.tick()).toBe("held: rows left out jumped");
    expect(r.puts().length).toBe(1);
    // Up in his approved dry run, then left with no line: still counted, so they can't hide there either.
    const r2 = await approvedWith({ counts: [50, 5, 0, 0, 45], held: pr(1, 5), up: pr(6, 50) }, 50);
    put(r2, (s) => { delete s.last.upRows; });
    rmSync(join(r2.e.feed, "left-out.txt"));
    r2.ctl({ counts: [80, 5, 0, 30, 45], held: pr(1, 5), up: pr(6, 50), unwritten: 30 });
    r2.commit("state/PENDING.md", pending(80));
    expect(await r2.tick()).toBe("held: rows left out jumped");
    writeFileSync(join(r2.e.feed, "enabled"), r2.notices().filter((x) => x.startsWith("tell surface-dryrun")).at(-1)!.split(" ")[2] + "\n");
    r2.ctl({ counts: [80, 5, 0, 60, 15], held: pr(1, 5), up: pr(36, 50), unwritten: 60, noLine: [...pr(6, 35), ...pr(51, 80)] });
    r2.commit("state/PENDING.md", pending(80, " again"));
    expect(await r2.tick()).toBe("held: rows left out jumped");
    expect(r2.puts().length).toBe(1);
  });
  test("round 2, point 3, as 0.35.8 round 1 point 4 has it: only rows on the site that now have no line are lost; new rows with no line never are", async () => {
    const r = await approvedWith({ counts: [50, 5, 0, 0, 45], held: pr(1, 5), up: pr(6, 50) }, 50);
    // 22 rows up at the last upload now have no line, beside 20 new rows with no line: the 22 count.
    r.ctl({ counts: [70, 5, 0, 42, 23], held: pr(1, 5), up: pr(6, 28), unwritten: 42, noLine: pr(29, 70) });
    r.commit("state/PENDING.md", pending(70));
    r.commit("state/surface.md", "half of it\n");
    expect(await r.tick()).toBe("held: rows left out jumped");
    expect(r.puts().length).toBe(1);
    // The same 42 rows with no line, but all of them new: none was on the site, none counts.
    const r2 = await approvedWith({ counts: [50, 5, 0, 0, 45], held: pr(1, 5), up: pr(6, 50) }, 50);
    r2.ctl({ counts: [92, 5, 0, 42, 45], held: pr(1, 5), up: pr(6, 50), unwritten: 42, noLine: pr(51, 92) });
    r2.commit("state/PENDING.md", pending(92));
    expect(await r2.tick()).toBe("uploaded");
    expect(st(r2).last.left).toBe(5);
  });
  test("0.35.8 round 1, point 4: up and no line digests are stable row ids, not word digests: a reworded row keeps its digest", async () => {
    // lib.ts rowIdPrint: the digest of the row's id alone, so the last upload's up rows and the no line rows meet.
    const a = pendingOf([7]), a2 = a.replace("thing", "a reworded thing");
    expect([...Main.openPrints(a)!]).toEqual([...Main.openPrints(a2)!]);
    expect([...Main.openPrints(a)!]).toEqual(pr(7, 7));
    expect([C.HELD_PRINTS, C.UP_PRINTS, C.NOLINE_PRINTS]).toEqual([X.HELD_PRINTS, X.UP_PRINTS, X.NOLINE_PRINTS]);
    expect(C.rowsOf(`${X.HELD_PRINTS}\n${X.UP_PRINTS}${pr(1, 1)[0]}\n${X.NOLINE_PRINTS}${pr(7, 7)[0]}\n`)).toEqual({ held: [], up: pr(1, 1), noLine: pr(7, 7) });
    // The real exporter: a row whose line is cut is in its no line digests, by its id, and in neither held nor up.
    const FIX = join(import.meta.dir, "..", "..", "surface", "export", "fixtures"), rec = mkdtempSync(join(tmpdir(), "noline-"));
    cpSync(join(FIX, "plain"), rec, { recursive: true });
    const sf = join(rec, "state", "surface.md"), pol = makePolicy(readFileSync(join(FIX, "private-terms.txt"), "utf8"), JSON.parse(readFileSync(join(FIX, "exporter.json"), "utf8")));
    const before = buildSnapshot(rec, pol);
    writeFileSync(sf, readFileSync(sf, "utf8").split("\n").filter((l) => !l.startsWith("| P204 ")).join("\n"));
    const b = buildSnapshot(rec, pol), p204 = rowIdPrint({ id: "P204", raw: "" });
    expect([before.upPrints!.includes(p204), b.noLinePrints!.filter((x) => !before.noLinePrints!.includes(x)), b.upPrints!.includes(p204), b.heldPrints!.includes(p204)]).toEqual([true, [p204], false, false]);
    expect(C.rowsOf(X.reportText(b, null, null, []))!.noLine).toEqual(b.noLinePrints!);
  });
  test("0.35.8 round 2, point 1: a fresh run of a report already turned on needs a new tap, and its upload takes a new baseline", async () => {
    const r = await rotated();
    r.card.answer = "posted";
    r.ctl({ counts: [20, 8, 0, 0, 12] });
    expect(await r.tick()).toBe("dry run sent");
    const [g1, a] = pendOf(r.e.feed);
    expect(feedEnable(r.e.feed, g1, ME).ok).toBe(true);
    expect(readFileSync(join(r.e.feed, "enabled"), "utf8")).toBe(`${a} ${g1}\n`);
    expect(await r.tick()).toBe("uploaded");
    expect(st(r).base.id).toBe(`${a} ${g1}`);
    r.ctl({ counts: [20, 0, 0, 0, 20] });
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P2 |\n");
    expect(await r.tick()).toBe("uploaded");
    // The first report again jumps against the last upload: a fresh dry run, the same id with a new token.
    r.ctl({ counts: [20, 8, 0, 0, 12] });
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P3 |\n");
    expect(await r.tick()).toBe("held: rows left out jumped");
    const [g2, a2] = pendOf(r.e.feed);
    expect([a2, st(r).dry[a].g, g2 === g1]).toEqual([a, g2, false]);
    // The enabled file from the first tap turns nothing on.
    r.commit("state/PENDING.md", "| ID |\n|--|\n| P4 |\n");
    expect(await r.tick()).toBe("uploads are off until the owner enables the dry run");
    expect(r.puts().length).toBe(2);
    expect(feedEnable(r.e.feed, g2, ME).ok).toBe(true);
    expect(await r.tick()).toBe("uploaded");
    expect(st(r).base.id).toBe(`${a} ${g2}`);
  });
  test("0.35.8 round 2, point 1: the way back by hand (the id alone) is bound to the run it was written for, so it can't turn on a later run", async () => {
    const r = await approvedWith({}, 3);
    const [id, g] = readFileSync(join(r.e.feed, "enabled"), "utf8").trim().split(" ");
    expect(st(r).dry[id].g).toBe(g);
    // An id alone from before 0.35.8, for the approval in force: it still stands.
    writeFileSync(join(r.e.feed, "enabled"), `${id}\n`);
    put(r, (s) => { s.last.enabled = id; });
    r.commit("state/PENDING.md", pending(4));
    expect(await r.tick()).toBe("uploaded");
    // A fresh run of that report: the id alone, written before it, turns it on no longer.
    put(r, (s) => { s.dry[id].at = s.last.at + 1; s.dry[id].g = "f".repeat(16); });
    r.commit("state/PENDING.md", pending(5));
    expect(await r.tick()).toBe("uploads are off until the owner enables the dry run");
  });
  test("0.35.8 round 2, point 2: a pending file there but unreadable keeps pending and the card, logged once; one gone retires the card", async () => {
    const r = await rotated();
    r.card.answer = "posted";
    expect(await r.tick()).toBe("dry run sent");
    const g = st(r).card, pf = join(r.e.feed, "pending"), logs: string[] = [], was = console.log;
    r.card.answer = "open";
    console.log = (m: unknown) => { logs.push(String(m)); };
    try {
      rmSync(pf);
      mkdirSync(pf);
      for (let i = 0; i < 2; i++) expect(await r.tick()).toBe("uploads are off until the owner enables the dry run");
    } finally { console.log = was; }
    expect([st(r).card, existsSync(pf), r.card.asked.some((x: any) => x.retire)]).toEqual([g, true, false]);
    expect(logs.filter((l) => l.includes("the pending file couldn't be read")).length).toBe(1);
    rmSync(pf, { recursive: true });
    expect(await r.tick()).toBe("uploads are off until the owner enables the dry run");
    expect(r.card.asked.some((x: any) => x.retire === "replaced")).toBe(true);
  });
  test("0.35.8 round 2, point 3: a report with no no-line digests (an older exporter) counts its rows with no line in, so new work doesn't pause the site", async () => {
    const r = await approvedWith({ counts: [80, 5, 0, 30, 45], held: pr(1, 5), up: pr(6, 50), unwritten: 30, noLine: null }, 80);
    expect(st(r).last.left).toBe(35);
    r.ctl({ counts: [85, 5, 0, 35, 45], held: pr(1, 5), up: pr(6, 50), unwritten: 35, noLine: null });
    r.commit("state/PENDING.md", pending(85));
    expect(await r.tick()).toBe("uploaded");
    expect(st(r).last.left).toBe(40);
  });
  test("0.35.8 round 2, point 5: the exporter counts a row once, for a private term or for a word, never both", () => {
    const FIX = join(import.meta.dir, "..", "..", "surface", "export", "fixtures"), rec = mkdtempSync(join(tmpdir(), "once-"));
    cpSync(join(FIX, "plain"), rec, { recursive: true });
    const pol = makePolicy(readFileSync(join(FIX, "private-terms.txt"), "utf8"), JSON.parse(readFileSync(join(FIX, "exporter.json"), "utf8")));
    const sf = join(rec, "state", "surface.md"), pf = join(rec, "state", "PENDING.md");
    // A row with a private term and an unknown word, in its line (version 4) and its cells (version 3).
    writeFileSync(sf, readFileSync(sf, "utf8").replace("| Tidy the shed |", "| Tidy the shed for Juniper zorblatqux |"));
    writeFileSync(pf, readFileSync(pf, "utf8").replace("| Gate latch, projects/home.", "| Gate latch, projects/home. Juniper zorblatqux."));
    const b = buildSnapshot(rec, pol), v3 = buildSnapshotV3(rec, pol, new Date(), null, undefined, { dropWords: true });
    expect([b.leftOut.term >= 1, b.leftOut.term + b.leftOut.word <= b.snapshot.excluded_rows]).toEqual([true, true]);
    expect([v3.leftOut.term >= 1, v3.leftOut.term + v3.leftOut.word <= v3.snapshot.excluded_rows]).toEqual([true, true]);
  });
});
