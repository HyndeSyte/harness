// The privacy pass (Cain 0.28.11): a log scan. Each changed path that writes Cain's App log is driven
// with a fixture full of invented family names and event titles, and every log line written is
// scanned: none may carry one. Also the retention limits on the lasting files that hold such text.
import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, existsSync, utimesSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cycle, pruneOutcomes, OUTCOME_KEEP_DAYS, type Config } from "../rootfs/opt/cain/record/main.ts";
import { pluginLine, shapeOf } from "../rootfs/opt/cain/logsafe.ts";
import { pruneGate, GATE_KEEP_DAYS } from "../rootfs/opt/cain/gate/log.ts";

// Invented, never real.
const NAMES = ["Wrenna Calloway", "Wrenna", "Calloway", "Thaddeus Pell", "Thaddeus", "Ottoline Varga"];
const TITLES = ["Orthodontist for Wrenna", "Thaddeus swim meet", "Pickup at Brindlewood Rink", "Brindlewood"];
const PRIVATE = [...NAMES, ...TITLES];

function scan(lines: string[]): string[] {
  const hits: string[] = [];
  for (const l of lines) for (const p of PRIVATE) if (l.toLowerCase().includes(p.toLowerCase())) hits.push(`${p} in: ${l}`);
  return hits;
}

let logged: string[] = [];
const realLog = console.log, realErr = console.error, realWarn = console.warn;
beforeEach(() => {
  logged = [];
  const take = (...a: unknown[]) => { logged.push(a.map(String).join(" ")); };
  console.log = take; console.error = take; console.warn = take;
});
afterEach(() => { console.log = realLog; console.error = realErr; console.warn = realWarn; });

function sh(cmd: string[], cwd: string) {
  const p = Bun.spawnSync(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
  if (p.exitCode !== 0) throw new Error(`${cmd.join(" ")}: ${p.stderr}`);
  return p.stdout.toString().trim();
}

describe("the record keeper's log", () => {
  test("names no person, event or file of the record, while Cain still hears why", () => {
    const root = mkdtempSync(join(tmpdir(), "privacy-record-"));
    const remote = join(root, "remote.git");
    const g = (cwd: string, ...a: string[]) => sh(["git", "-c", "core.autocrlf=false", "-c", "user.name=t", "-c", "user.email=t@t", ...a], cwd);
    sh(["git", "init", "--quiet", "--bare", "-b", "main", remote], root);
    const seed = join(root, "seed");
    sh(["git", "-c", "core.autocrlf=false", "clone", "--quiet", remote, seed], root);
    mkdirSync(join(seed, "areas/family"), { recursive: true });
    writeFileSync(join(seed, "areas/family/open.md"), "- start\n");
    g(seed, "add", "-A"); g(seed, "commit", "--quiet", "-m", "seed"); g(seed, "push", "--quiet", "origin", "HEAD:main");
    mkdirSync(join(seed, "inbox"), { recursive: true });
    writeFileSync(join(seed, "inbox/a.json"), JSON.stringify({ id: "page-p1", from: "page", kind: "change",
      summary: "Thaddeus swim meet moved", ops: [{ op: "put", path: "people/Ottoline Varga.md", content: "x", base: "new" }] }));
    writeFileSync(join(seed, "inbox/b.json"), JSON.stringify({ id: "lap-p2", from: "laptop", kind: "change",
      summary: "Pickup at Brindlewood Rink", ops: [{ op: "put", path: "people/Thaddeus Pell.md", content: "x", base: "new" }] }));
    g(seed, "add", "-A"); g(seed, "commit", "--quiet", "-m", "inbox"); g(seed, "push", "--quiet", "origin", "HEAD:main");
    const cfg: Config = { remote, dir: join(root, "pi/record"), queue: join(root, "pi/queue"), outcomes: join(root, "pi/outcomes"),
      relay: join(root, "pi/relay.queue"), branch: "main", hygieneAt: "0230", tz: "America/New_York",
      now: () => new Date("2026-11-08T12:00:00Z") } as Config;
    mkdirSync(cfg.queue, { recursive: true });
    const q = (name: string, req: any) => writeFileSync(join(cfg.queue, name), JSON.stringify(req));
    q("1.json", { id: "cain-1", from: "cain", kind: "change", summary: "Orthodontist for Wrenna Calloway", ops: [
      { op: "put", path: "areas/family/open.md", content: "- start\n- Orthodontist for Wrenna\n", base: g(seed, "hash-object", "areas/family/open.md") }] });
    q("2.json", { id: "cain-2", from: "cain", kind: "change", summary: "Thaddeus swim meet", ops: [
      { op: "put", path: "people/Wrenna Calloway.md", content: "x", base: "new" }] });
    q("3.json", { id: "cain-3", from: "cain", kind: "change", summary: "Pickup at Brindlewood Rink", ops: [
      { op: "put", path: "areas/family/open.md", content: "- Brindlewood\n", base: "0".repeat(40) }] });

    expect(cycle(cfg).ok).toBe(true);
    expect(logged.length).toBeGreaterThan(0);
    expect(scan(logged)).toEqual([]);
    // The ids and states are still logged.
    expect(logged.join("\n")).toContain("cain-2 from cain: rejected");
    // Cain still hears the reason, through his relay (not the log).
    expect(readFileSync(cfg.relay, "utf8")).toContain("Wrenna Calloway");
  });

  test("status files are removed after the retention limit, newer ones kept", () => {
    const root = mkdtempSync(join(tmpdir(), "privacy-outcomes-"));
    const cfg = { outcomes: join(root, "o") } as Config;
    mkdirSync(cfg.outcomes);
    const now = Date.now();
    writeFileSync(join(cfg.outcomes, "old.json"), JSON.stringify({ summary: "Orthodontist for Wrenna" }));
    writeFileSync(join(cfg.outcomes, "new.json"), JSON.stringify({ summary: "Thaddeus swim meet" }));
    const old = (now - (OUTCOME_KEEP_DAYS + 1) * 86_400_000) / 1000;
    utimesSync(join(cfg.outcomes, "old.json"), old, old);
    expect(pruneOutcomes(cfg, now)).toBe(1);
    expect(readdirSync(cfg.outcomes)).toEqual(["new.json"]);
  });
});

describe("the Discord plugin's stderr in the broker's log", () => {
  test("only a line's shape is logged, never its text", () => {
    const tail: string[] = [];
    const log = (l: string) => console.log(`[discord] ${l}`);
    pluginLine('Error: failed to deliver "Orthodontist for Wrenna at 3" to Wrenna Calloway ECONNRESET', log, tail);
    pluginLine("message from Thaddeus Pell: Pickup at Brindlewood Rink moved, status 429", log, tail);
    pluginLine("{\"content\":\"Thaddeus swim meet\",\"author\":\"Ottoline Varga\"}", log, tail);
    pluginLine("gateway connected as cain-bot", log, tail);
    pluginLine("   ", log, tail);
    expect(logged.length).toBe(4);
    expect(tail.length).toBe(3);
    // The broker's stop line joins the last ones: scanned too.
    console.log(`[discord] the plugin's server's last lines before it stopped (1): ${tail.join(" | ")}`);
    expect(scan(logged)).toEqual([]);
    const all = logged.join("\n");
    expect(all).toContain("ECONNRESET");
    expect(all).toContain("HTTP 429");
    expect(all).toContain("plugin: gateway connected");
    expect(all).not.toContain("cain-bot");
  });

  test("shapeOf keeps a kind word and codes only", () => {
    expect(shapeOf("TypeError: Wrenna is undefined")).toBe("a line of 30 characters, TypeError (its text isn't logged)");
    expect(scan([shapeOf("Wrenna Calloway: Orthodontist for Wrenna")])).toEqual([]);
  });
});

describe("the gate's report retention", () => {
  test("old hits leave, the sweep logs only counts", async () => {
    const root = mkdtempSync(join(tmpdir(), "privacy-gate-"));
    const path = join(root, "gate-report.jsonl"), replay = join(root, "gate-replay.json");
    const now = Date.now(), day = 86_400_000;
    const hit = (at: number) => JSON.stringify({ at, point: "reply", hits: [{ rule: "dash", excerpt: "Orthodontist for Wrenna" }] });
    writeFileSync(path, [hit(now - 20 * day), hit(now - day)].join("\n") + "\n");
    writeFileSync(`${path}.1`, hit(now - 40 * day) + "\n");
    const t1 = (now - 16 * day) / 1000; utimesSync(`${path}.1`, t1, t1);
    writeFileSync(replay, JSON.stringify({ hits: [{ excerpt: "Thaddeus swim meet" }] }));
    const t2 = (now - (GATE_KEEP_DAYS + 1) * day) / 1000; utimesSync(replay, t2, t2);
    const log = (l: string) => console.log(`[cain] link: ${l}`);
    const r = await pruneGate(now, path, [replay], log);
    expect(r).toEqual({ moved: 1, removed: 2 });
    expect(existsSync(path)).toBe(false);
    expect(readFileSync(`${path}.1`, "utf8")).toContain(String(now - day));
    expect(existsSync(replay)).toBe(false);
    // A fresh log stays where it is.
    writeFileSync(path, hit(now - day) + "\n");
    expect(await pruneGate(now, path, [replay], log)).toEqual({ moved: 0, removed: 0 });
    expect(scan(logged)).toEqual([]);
  });
});
