import { describe, expect, test, beforeEach } from "bun:test";
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, existsSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseRequest, plan, hygiene, frontMatter, type Tree } from "../rootfs/opt/cain/record/core.ts";
import { cycle, nightly, blobSha, proc, CLONE_TIMEOUT_MS, GIT_TIMEOUT_MS, type Config } from "../rootfs/opt/cain/record/main.ts";

const note = (id: string, extra = "") => `---\nid: ${id}\ntitle: Soil profile\nsources: [notion:Knowledge]\n${extra}---\n\nBody\n`;
const fakeTree = (files: Record<string, string>): Tree => ({
  read: (p) => files[p] ?? null,
  sha: (p) => (p in files ? blobSha(files[p]) : null),
});
const at = { at: new Date("2026-11-08T12:00:00Z") };

describe("requests", () => {
  test("parse refuses junk and accepts a change", () => {
    expect(parseRequest("nope").error).toBe("not JSON");
    expect(parseRequest(JSON.stringify({ id: "x", from: "cain", kind: "change", summary: "s", ops: [] })).error).toBe("bad id");
    expect(parseRequest(JSON.stringify({ id: "abc123", from: "cain", kind: "change", summary: "s", ops: [] })).error).toContain("1 to 50");
    const ok = parseRequest(JSON.stringify({ id: "abc123", from: "cain", kind: "change", summary: "s", ops: [{ op: "append", path: "areas/farm/decisions.md", text: "x" }] }));
    expect(ok.req?.id).toBe("abc123");
  });

  test("put needs the sha it read; stale writes are conflicts, not overwrites", () => {
    const t = fakeTree({ "areas/farm/open.md": "old\n" });
    const req = (base: string) => ({ id: "r1abcd", from: "cain", kind: "change" as const, summary: "s", ops: [{ op: "put" as const, path: "areas/farm/open.md", content: "new\n", base }] });
    expect(plan(req(blobSha("old\n")), t, at).state).toBe("ok");
    expect(plan(req("deadbeef"), t, at)).toMatchObject({ state: "conflict" });
    expect(plan(req("new"), t, at)).toMatchObject({ state: "conflict" });
  });

  test("rules: where, decisions append-only, notes need id and sources, size", () => {
    const t = fakeTree({ "areas/farm/decisions.md": "a\n" });
    const r = (ops: any[]) => plan({ id: "r1abcd", from: "cain", kind: "change", summary: "s", ops }, t, at);
    expect(r([{ op: "put", path: ".github/workflows/x.yml", content: "", base: "new" }])).toMatchObject({ state: "rejected" });
    expect(r([{ op: "put", path: "areas/../x", content: "", base: "new" }])).toMatchObject({ state: "rejected" });
    expect(r([{ op: "put", path: "log/requests/x.jsonl", content: "", base: "new" }])).toMatchObject({ state: "rejected" });
    expect(r([{ op: "put", path: "areas/farm/decisions.md", content: "b\n", base: blobSha("a\n") }])).toMatchObject({ state: "rejected" });
    const appended = r([{ op: "append", path: "areas/farm/decisions.md", text: "b" }]);
    expect(appended.state === "ok" && appended.writes.get("areas/farm/decisions.md")).toBe("a\nb\n");
    expect(r([{ op: "put", path: "areas/farm/notes/soil.md", content: "no front matter", base: "new" }])).toMatchObject({ state: "rejected" });
    expect(r([{ op: "put", path: "areas/farm/notes/soil.md", content: note("farm-soil"), base: "new" }]).state).toBe("ok");
    expect(r([{ op: "put", path: "areas/farm/open.md", content: "x".repeat(210_000), base: "new" }])).toMatchObject({ state: "rejected" });
  });

  test("a site line the exporter would skip is refused where it is written; older lines don't block", () => {
    const head = "| Id | Area | Theme | Title | Status | Waits | Done | Move | Asked | Written |\n|--|--|--|--|--|--|--|--|--|--|\n";
    const row = (id: string, status: string) => `| ${id} | dock | checks | Review spend | ${status} | | A weekly check runs. | cain |  | 2026-12-05T16:00:00.000Z |\n`;
    const long = "x ".repeat(90).trim();
    const t = fakeTree({ "state/surface.md": head + row("P1", long) });
    const put = (content: string) => plan({ id: "r1abcd", from: "cain", kind: "change", summary: "s",
      ops: [{ op: "put", path: "state/surface.md", content, base: blobSha(head + row("P1", long)) }] }, t, at);
    // The Dec 5 line: a Status over 160 characters, named with its row and the exporter's own reason.
    const bad = put(head + row("P1", long) + row("P25", long));
    expect(bad).toMatchObject({ state: "rejected" });
    expect(JSON.stringify(bad)).toContain("P25");
    expect(JSON.stringify(bad)).toContain("Status is empty or longer than 160 characters");
    // An older bad line (P1) is left alone; a good new line goes.
    expect(put(head + row("P1", long) + row("P25", "Spend so far is under every cap.")).state).toBe("ok");
    // Fixing the old line goes too.
    expect(put(head + row("P1", "Short now.")).state).toBe("ok");
    // An append is checked the same way.
    const app = plan({ id: "r1abcd", from: "cain", kind: "change", summary: "s", ops: [{ op: "append", path: "state/surface.md", text: row("P26", long).trim() }] }, t, at);
    expect(app).toMatchObject({ state: "rejected" });
  });

  test("a removal is only allowed as the losing side of a recorded merge", () => {
    const loser = note("soil-2");
    const t = fakeTree({ "areas/farm/notes/soil-2.md": loser, "areas/farm/notes/soil.md": note("soil") });
    const rm = { op: "remove" as const, path: "areas/farm/notes/soil-2.md", base: blobSha(loser), merged_into: "areas/farm/notes/soil.md" };
    expect(plan({ id: "r1abcd", from: "cain", kind: "change", summary: "s", ops: [rm] }, t, at)).toMatchObject({ state: "rejected" });
    const survivor = note("soil", "replaces:\n  - areas/farm/notes/soil-2.md\n");
    const ok = plan({ id: "r1abcd", from: "cain", kind: "change", summary: "s", ops: [
      { op: "put", path: "areas/farm/notes/soil.md", content: survivor, base: blobSha(note("soil")) }, rm] }, t, at);
    expect(ok.state).toBe("ok");
  });

  test("front matter lists in both styles", () => {
    expect(frontMatter("---\nid: a\nsources: [x, 'y']\naliases:\n  - b\n---\n")).toMatchObject({ id: "a", sources: ["x", "y"], aliases: ["b"] });
  });
});

describe("nightly check", () => {
  test("finds incomplete notes, shared ids, broken links, likely duplicates", () => {
    const f = new Map(Object.entries({
      "areas/farm/notes/soil-profile.md": note("soil") + "[see](missing.md)",
      "areas/farm/notes/soil-profile-2026.md": note("soil"),
      "areas/farm/notes/bad.md": "no front matter",
      "areas/farm/open.md": "[ok](notes/bad.md)",
    }));
    const kinds = hygiene(f).map((x) => x.kind).sort();
    expect(kinds).toEqual(["broken link", "incomplete note", "possible duplicate", "same id"]);
  });
});

// End to end against a real git repo standing in for GitHub.
function sh(cmd: string[], cwd: string) {
  const p = Bun.spawnSync(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
  if (p.exitCode !== 0) throw new Error(`${cmd.join(" ")}: ${p.stderr}`);
  return p.stdout.toString().trim();
}

describe("record keeper, end to end", () => {
  let root: string, cfg: Config, seed: string;
  const g = (cwd: string, ...a: string[]) => sh(["git", "-c", "core.autocrlf=false", "-c", "user.name=t", "-c", "user.email=t@t", ...a], cwd);
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "record-"));
    const remote = join(root, "remote.git");
    sh(["git", "init", "--quiet", "--bare", "-b", "main", remote], root);
    seed = join(root, "seed");
    sh(["git", "-c", "core.autocrlf=false", "clone", "--quiet", "-c", "core.autocrlf=false", remote, seed], root);
    mkdirSync(join(seed, "areas/farm"), { recursive: true });
    writeFileSync(join(seed, "areas/farm/open.md"), "- fence\n");
    g(seed, "add", "-A"); g(seed, "commit", "--quiet", "-m", "seed"); g(seed, "push", "--quiet", "origin", "HEAD:main");
    cfg = { remote, dir: join(root, "pi/record"), queue: join(root, "pi/queue"), outcomes: join(root, "pi/outcomes"),
      relay: join(root, "pi/relay.queue"), branch: "main", hygieneAt: "0230", tz: "America/New_York",
      now: () => new Date("2026-11-08T12:00:00Z") };
    mkdirSync(cfg.queue, { recursive: true });
  });
  const queue = (name: string, req: any) => writeFileSync(join(cfg.queue, name), JSON.stringify(req));
  const upstream = (p: string) => { g(seed, "pull", "--quiet", "origin", "main"); return existsSync(join(seed, p)) ? readFileSync(join(seed, p), "utf8") : null; };

  test("applies, commits and pushes in order; stale and bad requests come back to Cain", () => {
    queue("1.json", { id: "req-001", from: "cain", kind: "change", summary: "Add gate repair", ops: [
      { op: "put", path: "areas/farm/open.md", content: "- fence\n- gate\n", base: blobSha("- fence\n") }] });
    queue("2.json", { id: "req-002", from: "cain", kind: "change", summary: "Stale edit", ops: [
      { op: "put", path: "areas/farm/open.md", content: "- other\n", base: blobSha("- fence\n") }] });
    queue("3.json", { id: "req-003", from: "cain", kind: "change", summary: "Bad place", ops: [
      { op: "put", path: "CLAUDE.md", content: "x", base: "new" }] });
    const r = cycle(cfg);
    expect(r).toEqual({ applied: 3, ok: true });
    expect(upstream("areas/farm/open.md")).toBe("- fence\n- gate\n");
    expect(readdirSync(cfg.queue)).toEqual([]);
    const outcomes = readFileSync(join(seed, "log/requests/2026-11.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l).state);
    expect(outcomes).toEqual(["done", "conflict", "rejected"]);
    const relayed = readFileSync(cfg.relay, "utf8");
    expect(relayed).toContain("req-002");
    expect(relayed).toContain("req-003");
    expect(sh(["git", "log", "--format=%s", "-1", "--skip=2"], seed)).toContain("Add gate repair (request req-001, from cain)");
  });

  test("nothing in inbox/ sent as the page, and no note, is taken or relayed: each is refused, logged, and leaves the inbox", () => {
    mkdirSync(join(seed, "inbox"), { recursive: true });
    const words = "Gate is done";
    writeFileSync(join(seed, "inbox/20261108-n1.json"), JSON.stringify({ id: "page-n1", from: "page", kind: "note", summary: "Note on fencing", note: { text: words, about: "areas/farm/open.md" } }));
    writeFileSync(join(seed, "inbox/20261108-n2.json"), JSON.stringify({ id: "page-c1", from: "page", kind: "change", summary: words,
      ops: [{ op: "put", path: "areas/farm/open.md", content: "- other\n", base: "0".repeat(40) }] }));
    writeFileSync(join(seed, "inbox/20261108-n3.json"), JSON.stringify({ id: "page-c2", from: "page", kind: "change", summary: words,
      ops: [{ op: "append", path: "areas/farm/open.md", text: "- gate" }] }));
    g(seed, "add", "-A"); g(seed, "commit", "--quiet", "-m", "note"); g(seed, "push", "--quiet", "origin", "HEAD:main");
    cycle(cfg);
    for (const n of [1, 2, 3]) expect(upstream(`inbox/20261108-n${n}.json`)).toBeNull();
    expect(existsSync(cfg.relay) ? readFileSync(cfg.relay, "utf8") : "").toBe("");
    expect(upstream("areas/farm/open.md")).toBe("- fence\n");
    const logged = upstream("log/requests/2026-11.jsonl")!.trim().split("\n").map((l) => JSON.parse(l));
    expect(logged.map((o) => o.state)).toEqual(["rejected", "rejected", "rejected"]);
    for (const o of logged) expect(o.reason).toContain("takes nothing sent as the page");
  });

  test("a git call that gives no answer is ended at its limit, and the round stops with nothing let go", () => {
    expect(GIT_TIMEOUT_MS).toBe(120_000);
    expect(CLONE_TIMEOUT_MS).toBe(20 * 60_000);
    queue("1.json", { id: "req-001", from: "cain", kind: "change", summary: "Add gate repair", ops: [{ op: "append", path: "areas/farm/open.md", text: "- gate" }] });
    const round = (c: Config) => {
      const said: string[] = [], was = console.log;
      console.log = (m: string) => { said.push(String(m)); };
      try { return { r: cycle(c), said: said.join("\n") }; } finally { console.log = was; }
    };
    // The first download has its own limit: ended there, it leaves no copy, half or whole.
    const first = round({ ...cfg, cloneTimeoutMs: 1 });
    expect(first.r).toEqual({ applied: 0, ok: false });
    expect(first.said).toMatch(/git clone: no answer in 0 seconds, so it was ended/);
    expect(existsSync(cfg.dir)).toBe(false);
    // The short limit of every other call doesn't cut the download: it finishes, and the next call is the one ended.
    const second = round({ ...cfg, gitTimeoutMs: 1 });
    expect(second.r).toEqual({ applied: 0, ok: false });
    expect(second.said).toMatch(/git fetch: no answer in 0 seconds, so it was ended/);
    expect(existsSync(join(cfg.dir, ".git"))).toBe(true);
    expect(readdirSync(cfg.queue)).toEqual(["1.json"]);
    // Whatever an ended download left beside the copy's place is cleared, and the round goes through.
    rmSync(cfg.dir, { recursive: true, force: true });
    mkdirSync(join(`${cfg.dir}.part`, ".git"), { recursive: true });
    expect(round(cfg).r).toEqual({ applied: 1, ok: true });
    expect(existsSync(`${cfg.dir}.part`)).toBe(false);
  }, 60_000);

  test.skipIf(!existsSync("/proc/self/stat"))("an ended git call's lock files are cleared once it and its children have ended, and the next round goes through", () => {
    queue("1.json", { id: "req-001", from: "cain", kind: "change", summary: "Add gate repair", ops: [{ op: "append", path: "areas/farm/open.md", text: "- gate" }] });
    expect(cycle(cfg).ok).toBe(true);
    const dot = join(cfg.dir, ".git");
    // A ref update cut off midway: git's locks left behind, as a killed fetch or reset leaves them.
    const locks = ["refs/remotes/origin/main.lock", "HEAD.lock", "index.lock", "packed-refs.lock"];
    for (const l of locks) writeFileSync(join(dot, l), "");
    queue("2.json", { id: "req-002", from: "cain", kind: "change", summary: "Add fence", ops: [{ op: "append", path: "areas/farm/open.md", text: "- fence two" }] });
    // With them there, a round can't move the copy on.
    rmSync(join(dot, "index.lock"));
    expect(cycle(cfg).ok).toBe(false);
    writeFileSync(join(dot, "index.lock"), "");
    // The next fetch hangs in a grandchild of git's (under the transport), and is ended at its limit.
    const pidFile = join(root, "upload-pack.pid");
    g(cfg.dir, "config", "remote.origin.uploadpack", `sleep 60 & echo $! > ${JSON.stringify(pidFile)}; wait; :`);
    expect(cycle({ ...cfg, gitTimeoutMs: 2_000 }).ok).toBe(false);
    const child = readFileSync(pidFile, "utf8").trim();
    const alive = existsSync(`/proc/${child}/stat`) && !/\) Z /.test(readFileSync(`/proc/${child}/stat`, "utf8"));
    expect(alive).toBe(false);
    for (const l of locks) expect(existsSync(join(dot, l))).toBe(false);
    // A good retry.
    g(cfg.dir, "config", "--unset", "remote.origin.uploadpack");
    expect(cycle(cfg)).toEqual({ applied: 1, ok: true });
    expect(upstream("areas/farm/open.md")).toContain("- fence two");
  }, 60_000);

  // A process that is there and hasn't ended (a zombie has).
  const running = (pid: string) => existsSync(`/proc/${pid}/stat`) && !/\) Z /.test(readFileSync(`/proc/${pid}/stat`, "utf8"));
  const heard = <T>(f: () => T) => {
    const said: string[] = [], was = console.log;
    console.log = (m: string) => { said.push(String(m)); };
    try { return { r: f(), said: said.join("\n") }; } finally { console.log = was; }
  };
  // Once the leftover process is gone, the copy's rounds go through again, its locks cleared.
  const settles = (pid: string) => {
    process.kill(Number(pid), "SIGKILL");
    g(cfg.dir, "config", "--unset", "remote.origin.uploadpack");
    queue("2.json", { id: "req-002", from: "cain", kind: "change", summary: "Add fence", ops: [{ op: "append", path: "areas/farm/open.md", text: "- fence two" }] });
    let r = { applied: 0, ok: false };
    for (let i = 0; i < 40 && !r.ok; i++) { Bun.sleepSync(250); r = heard(() => cycle(cfg)).r; }
    expect(r).toEqual({ applied: 1, ok: true });
    expect(upstream("areas/farm/open.md")).toContain("- fence two");
  };

  test.skipIf(!existsSync("/proc/self/stat"))("while an ended call's process still runs, no git call runs in that copy, so a second timeout can't clear the first one's live locks", () => {
    queue("1.json", { id: "req-001", from: "cain", kind: "change", summary: "Add gate repair", ops: [{ op: "append", path: "areas/farm/open.md", text: "- gate" }] });
    expect(cycle(cfg).ok).toBe(true);
    const dot = join(cfg.dir, ".git"), lock = join(dot, "refs/remotes/origin/main.lock");
    const pidFile = join(root, "survivor.pid"), first = join(root, "first"), second = join(root, "second");
    // The first fetch's transport leaves a child that ignores TERM, holding a ref lock; a later one would hang
    // and end with its own group.
    g(cfg.dir, "config", "remote.origin.uploadpack", `exec 2>/dev/null; if [ -e ${JSON.stringify(first)} ]; then touch ${JSON.stringify(second)}; sleep 60; `
      + `else touch ${JSON.stringify(first)}; trap '' TERM; echo $$ > ${JSON.stringify(pidFile)}; exec sleep 60; fi; :`);
    writeFileSync(lock, "");
    const one = heard(() => cycle({ ...cfg, gitTimeoutMs: 2_000 }));
    expect(one.r.ok).toBe(false);
    expect(one.said).toMatch(/git fetch: no answer in 2 seconds, so it was ended/);
    const child = readFileSync(pidFile, "utf8").trim();
    expect(running(child)).toBe(true);
    expect(existsSync(lock)).toBe(true);
    // The next round is skipped whole, and says so: no fetch starts, so no second call is ended in its place.
    const two = heard(() => cycle({ ...cfg, gitTimeoutMs: 2_000 }));
    expect(running(child)).toBe(true);
    expect(existsSync(lock)).toBe(true);
    expect(existsSync(second)).toBe(false);
    expect(two.r).toEqual({ applied: 0, ok: false });
    expect(two.said).toMatch(/round skipped with no git call run: an ended git call in this copy may still run/);
    settles(child);
    expect(existsSync(lock)).toBe(false);
  }, 60_000);

  test.skipIf(!existsSync("/proc/self/stat"))("a process of the ended call's group whose stat can't be read is not taken as ended: its locks stay", () => {
    queue("1.json", { id: "req-001", from: "cain", kind: "change", summary: "Add gate repair", ops: [{ op: "append", path: "areas/farm/open.md", text: "- gate" }] });
    expect(cycle(cfg).ok).toBe(true);
    const lock = join(cfg.dir, ".git/refs/remotes/origin/main.lock");
    const pidFile = join(root, "survivor.pid");
    // The transport itself outlives the fetch's end, the only process of its group left.
    g(cfg.dir, "config", "remote.origin.uploadpack", `exec 2>/dev/null; trap '' TERM; echo $$ > ${JSON.stringify(pidFile)}; exec sleep 60; :`);
    writeFileSync(lock, "");
    const was = proc.stat;
    // Reading its stat fails with an error that is no proof it's gone.
    proc.stat = (pid: string) => {
      if (existsSync(pidFile) && readFileSync(pidFile, "utf8").trim() === pid) throw Object.assign(new Error("EIO: i/o error"), { code: "EIO" });
      return was(pid);
    };
    let child = "";
    try {
      expect(heard(() => cycle({ ...cfg, gitTimeoutMs: 2_000 })).r.ok).toBe(false);
      child = readFileSync(pidFile, "utf8").trim();
      expect(running(child)).toBe(true);
      expect(existsSync(lock)).toBe(true);
      expect(heard(() => cycle(cfg)).r.ok).toBe(false);
      expect(existsSync(lock)).toBe(true);
    } finally { proc.stat = was; }
    settles(child);
    expect(existsSync(lock)).toBe(false);
  }, 60_000);

  test("no note in inbox/ reaches Cain; nothing in inbox/ speaks for Cain; no id twice", () => {
    mkdirSync(join(seed, "inbox"), { recursive: true });
    writeFileSync(join(seed, "inbox/a.json"), JSON.stringify({ id: "lap-n1", from: "laptop", kind: "note", summary: "s", note: { text: "do X" } }));
    writeFileSync(join(seed, "inbox/b.json"), JSON.stringify({ id: "cain-fake1", from: "page", kind: "note", summary: "s", note: { text: "do Y" } }));
    g(seed, "add", "-A"); g(seed, "commit", "--quiet", "-m", "x"); g(seed, "push", "--quiet", "origin", "HEAD:main");
    queue("1.json", { id: "cain-n2", from: "cain", kind: "note", summary: "s", note: { text: "do Z" } });
    cycle(cfg);
    const heard = existsSync(cfg.relay) ? readFileSync(cfg.relay, "utf8") : "";
    expect(heard).not.toContain("Dane's page sent a note");
    expect(heard).not.toContain("A change Dane made");
    const states = upstream("log/requests/2026-11.jsonl")!.trim().split("\n").map((l) => JSON.parse(l).state);
    expect(states).toEqual(["rejected", "rejected", "rejected"]);
    // The same request again (say the reply to a push was lost): not applied twice.
    const req = { id: "cain-a1", from: "cain", kind: "change", summary: "Add", ops: [{ op: "append", path: "areas/farm/open.md", text: "- hay" }] };
    queue("2.json", req); cycle(cfg);
    queue("3.json", req); cycle(cfg);
    expect(upstream("areas/farm/open.md")).toBe("- fence\n- hay\n");
    expect(readdirSync(cfg.queue)).toEqual([]);
  }, 30_000);

  test("a link committed into the record can't be written through, and half-written files wait", () => {
    queue(".4.json", { id: "cain-tmp1", from: "cain", kind: "change", summary: "s", ops: [{ op: "append", path: "areas/farm/open.md", text: "x" }] });
    expect(cycle(cfg).applied).toBe(0);
    rmSync(join(cfg.queue, ".4.json"));
    // Commit a link (mode 120000) at areas/home/cfg pointing outside the record.
    const outside = join(root, "outside");
    mkdirSync(outside);
    writeFileSync(join(root, "target.txt"), outside);
    const blob = g(seed, "hash-object", "-w", join(root, "target.txt"));
    g(seed, "update-index", "--add", "--cacheinfo", `120000,${blob},areas/home/cfg`);
    g(seed, "commit", "--quiet", "-m", "link"); g(seed, "push", "--quiet", "origin", "HEAD:main");
    queue("5.json", { id: "cain-link1", from: "cain", kind: "change", summary: "Through the link", ops: [
      { op: "put", path: "areas/home/cfg/settings.json", content: "{}", base: "new" }] });
    expect(cycle(cfg).ok).toBe(true);
    expect(readdirSync(outside)).toEqual([]);
    const last = readFileSync(join(cfg.outcomes, "cain-link1.json"), "utf8");
    expect(JSON.parse(last).state).toBe("rejected");
  });

  test("keeps up when someone else pushed first", () => {
    cycle(cfg);   // makes the Pi's copy
    writeFileSync(join(seed, "areas/farm/decisions.md"), "- 2026-11-08 keep the ram\n");
    g(seed, "add", "-A"); g(seed, "commit", "--quiet", "-m", "laptop"); g(seed, "push", "--quiet", "origin", "HEAD:main");
    queue("1.json", { id: "req-010", from: "cain", kind: "change", summary: "Decision", ops: [
      { op: "append", path: "areas/farm/decisions.md", text: "- 2026-11-08 order hay" }] });
    expect(cycle(cfg).ok).toBe(true);
    expect(upstream("areas/farm/decisions.md")).toBe("- 2026-11-08 keep the ram\n- 2026-11-08 order hay\n");
  });

  test("nightly check writes its report once and tells Cain", () => {
    mkdirSync(join(seed, "areas/farm/notes"), { recursive: true });
    writeFileSync(join(seed, "areas/farm/notes/x.md"), "no front matter\n");
    g(seed, "add", "-A"); g(seed, "commit", "--quiet", "-m", "x"); g(seed, "push", "--quiet", "origin", "HEAD:main");
    expect(nightly(cfg)).toBe(true);
    expect(upstream("state/record-check.md")).toContain("incomplete note");
    const commits = sh(["git", "rev-list", "--count", "HEAD"], seed);
    nightly(cfg);
    g(seed, "pull", "--quiet", "origin", "main");
    expect(sh(["git", "rev-list", "--count", "HEAD"], seed)).toBe(commits);   // unchanged report: no new commit
  });
});
