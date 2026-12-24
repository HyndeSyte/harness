// Cain 0.27.2: one message per moment (probe/main.ts moment, notice.sh tells). The restart alarms one probe
// call raises go to his bot as one message; the counts, windows, limits and words that decide them are main's.
import "./own-git.ts";
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkBoots, checkStarts, moment, paths, recordBoot, recordInstall, sessionStart, stopAsked, stopFinish } from "../rootfs/opt/cain/probe/main.ts";

const OPT = join(import.meta.dir, "..", "rootfs", "opt", "cain");
const NOTICE = join(OPT, "notice.sh");
const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "moment-")); dirs.push(d); return d; };

const T = 1_796_000_000;
const id = (n: number) => n.toString(16).padStart(16, "0");
function startsWorld() {
  const dir = tmp();
  const notices: string[][] = [];
  const n = (...a: string[]) => { notices.push(a); return 0; };
  const at = (r: string) => paths({ PROBE_DIR: join(dir, "probe"), PROBE_RUN: join(dir, r) });
  return { dir, notices, n, at, p: at("c0") };
}
// One container's life as the run script records it: the install (when its version is new), the container
// start, his first session start, and later the Supervisor's stop (TERM trap, then s6's finish with 256/15).
function app(w: ReturnType<typeof startsWorld>) {
  let c = 0, start = "";
  return {
    start(t: number, version: string, n: (...a: string[]) => number = w.n) {
      c++; start = id(c);
      const p = w.at(`c${c}`);
      recordInstall(p, version, t);
      recordBoot(p, t, n, start);
      sessionStart(p, t + 5, null, n, "");
    },
    stop(t: number) {
      const p = w.at(`c${c}`);
      stopAsked(p, t, "", start);
      stopFinish(p, t + 1, 256, 15);
    },
    pass(t: number, n: (...a: string[]) => number = w.n) { checkStarts(w.at(`c${c}`), t, n); checkBoots(w.at(`c${c}`), t, n); },
  };
}

describe("a requested restart every 11 minutes all day still alarms exactly as main does", () => {
  function loop(useMoment: boolean) {
    const w = startsWorld();
    const a = app(w);
    const out: { i: number; calls: string[][] }[] = [];
    a.start(T, "0.25.1");
    for (let i = 1; i <= 140; i++) {
      const t = T + i * 660;
      a.stop(t - 30);
      const before = w.notices.length;
      // As on the Pi: the start is one moment, the pass a minute later another.
      if (useMoment) { const m = moment(w.n); a.start(t, "0.25.1", m); m.flush(); const m2 = moment(w.n); a.pass(t + 60, m2); m2.flush(); }
      else { a.start(t, "0.25.1"); a.pass(t + 60); }
      const calls = w.notices.slice(before).filter((x) => x[0] === "tell" || x[0] === "tells");
      if (calls.length) out.push({ i, calls });
    }
    return out;
  }
  test("the same starts trip it, with the same alarms and words as main; with moments each comes as one message", () => {
    const alone = loop(false), joined = loop(true);
    // Main's Cain 0.25.0 run of this same day (measured on it): these starts, these alarms, these words.
    const MAIN = [
      [12, [["start-loop", "13 starts in 24 hours: 12 asked, 1 after the update"], ["update-starts", "Cain 0.25.1, installed 2 hours ago"]]],
      [13, [["asked-loop", "13 in 24 hours"], ["update-asked", "Cain 0.25.1, installed 2 hours ago"]]],
    ];
    expect(alone.map((x) => [x.i, x.calls.map((c) => c.slice(1))])).toEqual(MAIN);
    expect(joined.map((x) => x.i)).toEqual([12, 13]);
    for (let k = 0; k < joined.length; k++) {
      expect(joined[k].calls.length).toBe(1);
      expect(joined[k].calls[0][0]).toBe("tells");
      expect(joined[k].calls[0].slice(1)).toEqual(alone[k].calls.flatMap((c) => c.slice(1, 3)));
    }
  }, 300_000);
});

describe("one message per moment: the probe's side", () => {
  const asked = (w: ReturnType<typeof startsWorld>, k: number) => {
    mkdirSync(w.p.dir, { recursive: true, mode: 0o700 });
    writeFileSync(w.p.boots, Array.from({ length: k }, (_, i) => `${T + i * 300} asked`).join("\n") + "\n");
  };
  test("a moment's alarms are told once, together, and their flags are kept only once notice.sh took them", () => {
    for (const rc of [0, 1, 75]) {
      const w = startsWorld();
      const calls: string[][] = [];
      const n = (...a: string[]) => { calls.push(a); return a[0] === "tells" ? rc : 0; };
      asked(w, 7);
      const m = moment(n);
      checkStarts(w.p, T + 2100, m); checkBoots(w.p, T + 2100, m);           // checkAll runs twice in a pass: told once
      expect(calls).toEqual([]);                                              // nothing goes before the flush
      m.flush();
      expect(calls.length).toBe(1);
      expect(calls[0][0]).toBe("tells");
      expect(calls[0].filter((_, i) => i % 2 === 1)).toEqual(["asked-loop"]);
      expect(existsSync(`${w.p.alarmed}-asked`)).toBe(rc <= 1);
      const again = moment(n);
      checkBoots(w.p, T + 2400, again); again.flush();
      expect(calls.length).toBe(rc <= 1 ? 1 : 2);                            // 75: raised again next pass
    }
  });
  test("without a moment each alarm is told alone, as before", () => {
    const w = startsWorld();
    asked(w, 7);
    checkBoots(w.p, T + 2100, w.n);
    expect(w.notices).toEqual([["tell", "asked-loop", "7 in 60 minutes"]]);
  });
  test("flush writes the flag only for the alarms notice.sh says it took", () => {
    const w = startsWorld();
    asked(w, 9);
    recordInstall(w.p, "0.25.1", T);
    const sent: string[][] = [];
    const m = moment(w.n, (pairs) => { sent.push(pairs); return { rc: 1, took: ["start-loop"] }; });
    checkStarts(w.p, T + 2500, m); checkBoots(w.p, T + 2500, m); m.flush();
    expect(sent.length).toBe(1);
    const kinds = sent[0].filter((_, i) => i % 2 === 0);
    expect(kinds).toContain("asked-loop");
    expect(kinds).toContain("start-loop");
    expect(kinds.filter((k) => k.startsWith("update-")).length).toBe(1);   // the update line held once
    expect(existsSync(`${w.p.alarmed}-all`)).toBe(true);
    expect(existsSync(`${w.p.alarmed}-asked`)).toBe(false);              // not taken: raised again next pass
    expect(existsSync(`${w.p.alarmed}-update`)).toBe(false);
  });
  test("the probe's start, session start and pass each use one moment", () => {
    const main = readFileSync(join(OPT, "probe", "main.ts"), "utf8");
    expect(main).toMatch(/const m = moment\(noticeCall\(p\), tellsCall\(p\)\); try \{ checkStarts\(p, now\(\), m\); checkBoots\(p, now\(\), m\); \} finally \{ m\.flush\(\); \}/);
    expect(main.match(/const m = moment\(noticeCall\(p\), tellsCall\(p\)\);/g)?.length).toBe(3);
    // The boot and session-start commands catch and log a failed flush.
    expect(main).toMatch(/try \{ k = recordBoot\(p, now\(\), m, idArg\(arg\)\); \} finally \{ flushed\(m\); \}/);
    expect(main).toMatch(/try \{ r = sessionStart\(p, now\(\), raw === "" \? null : Number\(raw\), m, idArg\(process\.argv\[4\]\)\); \} finally \{ flushed\(m\); \}/);
    expect(main).toMatch(/function flushed\(m: Moment\): void \{\n  try \{ m\.flush\(\); \} catch \(e\) \{ log\(/);
  });
});

describe("one message per moment: notice.sh tells", () => {
  const OK = (dir: string) => `#!/bin/bash\nprintf '%s\\n\\x1e\\n' "$1" >> "${dir}/bot"\n`;
  // His bot as a stand-in (alert.sh): takes every message, or refuses a joined one (two alarms in one) and any
  // text holding `bad`, or refuses everything.
  function rig(bot: "ok" | "joined" | "none" = "ok", bad = "@@never@@") {
    const dir = tmp();
    mkdirSync(join(dir, "opt"));
    const script = bot === "ok" ? OK(dir) : bot === "none" ? "#!/bin/bash\nexit 1\n"
      : `#!/bin/bash\ncase "$1" in *$'\\n\\n'*) exit 1 ;; *"${bad}"*) exit 1 ;; esac\nprintf '%s\\n\\x1e\\n' "$1" >> "${dir}/bot"\n`;
    writeFileSync(join(dir, "opt", "alert.sh"), script, { mode: 0o755 });
    const path = [process.env.PATH ?? ""];
    if (!Bun.which("flock")) {                                             // Windows test runs only: no flock there
      mkdirSync(join(dir, "bin"));
      writeFileSync(join(dir, "bin", "flock"), "#!/bin/bash\nexit 0\n", { mode: 0o755 });
      path.unshift(join(dir, "bin"));
    }
    const env = { ...process.env, PATH: path.join(process.platform === "win32" ? ";" : ":"), NOTICE_OPT: join(dir, "opt"), NOTICE_DATA: dir,
      NOTICE_OPTIONS: join(dir, "none.json"), NOTICE_PROBED: join(dir, "probed"), NOTICE_BOOT: String(Math.floor(Date.now() / 1000)) };
    const run = (...a: string[]) => Bun.spawnSync(["bash", NOTICE, ...a], { env });
    const sent = () => (existsSync(join(dir, "bot")) ? readFileSync(join(dir, "bot"), "utf8").split("\n\x1e\n").filter(Boolean) : []);
    // What his bot says for an alarm (Cain 0.27.2, the format): notice.sh dm, without its last line (quiet or push).
    const text = (kind: string, cause: string) => Bun.spawnSync(["bash", NOTICE, "dm", kind, cause]).stdout.toString().replace(/\n$/, "").split("\n").slice(0, -1).join("\n");
    const state = (g: string) => readFileSync(join(dir, "c1", "notice.d", g), "utf8");
    const fix = () => writeFileSync(join(dir, "opt", "alert.sh"), OK(dir), { mode: 0o755 });
    return { dir, run, sent, text, state, fix };
  }
  const took = (r: ReturnType<ReturnType<typeof rig>["run"]>) => r.stdout.toString().split("\n").filter((l) => l.startsWith("took "));
  // Each cause padded long (within the 160 a cause keeps), so a moment of them passes Discord's 2000.
  const LONG = (pairs: string[]) => pairs.map((p, i) => (i % 2 ? `${p}, ${"x".repeat(120)}` : p));
  const FOUR = ["asked-loop", "13 in 24 hours", "update-asked", "Cain 0.24.3, installed 3 minutes ago",
    "start-loop", "13 starts in 24 hours: 13 asked", "update-starts", "Cain 0.24.3, installed 3 minutes ago"];
  test("four alarms at one moment make one message, each alarm's own text in it, in order, plainly joined", () => {
    const r = rig();
    const out = r.run("tells", ...FOUR);
    expect(out.exitCode).toBe(0);
    expect(took(out)).toEqual(["took asked-loop", "took update-asked", "took start-loop", "took update-starts"]);
    expect(r.sent().length).toBe(1);
    const want = [0, 2, 4, 6].map((i) => r.text(FOUR[i], FOUR[i + 1]));   // both alarms of the update group reach his bot
    expect(r.sent()[0]).toBe(want.join("\n\n"));
    for (const g of ["asked", "all", "update"]) expect(r.state(g)).toMatch(/^discord 1$/m);
    expect(r.state("asked")).toMatch(/^kind asked-loop$/m);
    // Told again while they stand: nothing more to his bot.
    expect(r.run("tells", ...FOUR.slice(0, 2), ...FOUR.slice(4))).toMatchObject({ exitCode: 0 });
    expect(r.sent().length).toBe(1);
  });
  test("a moment longer than Discord takes goes in as few messages as fit, never splitting an alarm", () => {
    const r = rig();
    // (0.27.2) A restart count's message is short now, so the causes are long enough to pass Discord's 2000.
    const all = LONG(["restarts", "4 in 30 minutes", "self-loop", "5 in 60 minutes", "unseen-loop", "4 in 30 minutes", "boots", "4 in 30 minutes",
      "asked-loop", "7 in 60 minutes", "start-loop", "9 starts in an hour: 7 asked, 2 plain", "update-exits", "Cain 0.25.1, installed 1 hour ago",
      "update-unseen", "Cain 0.25.1, installed 1 hour ago", "update-boots", "Cain 0.25.1, installed 1 hour ago", "update-asked", "Cain 0.25.1, installed 1 hour ago",
      "update-starts", "Cain 0.25.1, installed 1 hour ago"]);
    expect(r.run("tells", ...all).exitCode).toBe(0);
    const texts = all.filter((_, i) => i % 2 === 0).map((k, j) => r.text(k, all[2 * j + 1]));
    expect(r.sent().length).toBeGreaterThan(1);
    expect(r.sent().length).toBeLessThan(texts.length);
    for (const m of r.sent()) expect(m.length).toBeLessThanOrEqual(2000);
    expect(r.sent().join("\n\n")).toBe(texts.join("\n\n"));                // every text, whole, once, in order
  }, 60_000);
  test("a failed joined send: each alarm is tried alone at once, and each that went through is marked sent", () => {
    const r = rig("joined");
    const out = r.run("tells", ...FOUR);
    expect(out.exitCode).toBe(0);
    expect(took(out).length).toBe(4);
    expect(r.sent()).toEqual([0, 2, 4, 6].map((i) => r.text(FOUR[i], FOUR[i + 1])));
    for (const g of ["asked", "all", "update"]) expect(r.state(g)).toMatch(/^discord 1$/m);
  });
  test("one still failing alone keeps its own alarm and payload, and the next tick sends that one alone", () => {
    const r = rig("joined", "13 starts");
    const pairs = ["asked-loop", "13 in 24 hours", "start-loop", "13 starts in 24 hours: 13 asked"];
    const out = r.run("tells", ...pairs);
    expect(took(out)).toEqual(["took asked-loop", "took start-loop"]);       // still reported as took: its flag is kept, the tick retries
    expect(r.sent()).toEqual([r.text(pairs[0], pairs[1])]);
    expect(r.state("asked")).toMatch(/^discord 1$/m);
    expect(r.state("all")).toMatch(/^discord 0$/m);
    expect(r.state("all")).toMatch(/^kind start-loop$/m);
    r.fix();
    r.run("tick");
    expect(r.sent()).toEqual([r.text(pairs[0], pairs[1]), r.text(pairs[2], pairs[3])]);
  });
  test("two alarms of one group: the group is marked sent only once both its texts went through", () => {
    const r = rig("joined", "installed 9 minutes");
    const pairs = ["update-asked", "Cain 0.25.1, installed 3 minutes ago", "update-starts", "Cain 0.25.1, installed 9 minutes ago"];
    const out = r.run("tells", ...pairs);
    expect(took(out)).toEqual(["took update-asked", "took update-starts"]);
    expect(r.sent()).toEqual([r.text(pairs[0], pairs[1])]);
    expect(r.state("update")).toMatch(/^discord 0$/m);
  });
  test("each send's success is saved as soon as it returns, before the next send", () => {
    // His bot checks, at each send, what the group files say: the earlier pack's group is already saved as sent.
    const r = rig();
    const states = join(r.dir, "states");
    writeFileSync(join(r.dir, "opt", "alert.sh"), `#!/bin/bash\ngrep -l '^discord 1$' "${r.dir}"/c1/notice.d/* 2>/dev/null | xargs -r -n1 basename | tr '\\n' ' ' >> "${states}"; echo >> "${states}"\nprintf '%s\\n\\x1e\\n' "$1" >> "${r.dir}/bot"\n`, { mode: 0o755 });
    const big = LONG(["restarts", "4 in 30 minutes", "self-loop", "5 in 60 minutes", "unseen-loop", "4 in 30 minutes", "boots", "4 in 30 minutes",
      "asked-loop", "7 in 60 minutes", "start-loop", "9 starts in an hour: 7 asked, 2 plain", "update-exits", "Cain 0.25.1, installed 1 hour ago",
      "update-asked", "Cain 0.25.1, installed 1 hour ago", "update-starts", "Cain 0.25.1, installed 1 hour ago"]);
    expect(r.run("tells", ...big).exitCode).toBe(0);
    const seen = readFileSync(states, "utf8").split("\n").filter((_, i, a) => i < a.length - 1);
    expect(seen.length).toBe(r.sent().length);
    expect(seen.length).toBeGreaterThan(1);
    expect(seen[0].trim()).toBe("");
    expect(seen[1].trim()).not.toBe("");                                      // the first pack's groups, saved before the second send
  }, 60_000);
  test("packing splits at Discord's 2000 characters: a moment of exactly 2000 goes as one message, 2001 as two", () => {
    const r = rig();
    // Alarms of different groups, the last one's cause tuned so the joined moment is exactly the length wanted. (0.27.2) A
    // restart count's message is its title and its cause, so the fillers' causes are padded, the last filler's to fit.
    const texts = (pairs: string[]) => pairs.filter((_, i) => i % 2 === 0).map((k, j) => r.text(k, pairs[2 * j + 1]));
    const joined = (pairs: string[]) => texts(pairs).join("\n\n").length;
    const one = r.text("asked-loop", "x").length;                             // the last alarm with a cause of one letter
    const rest = (pairs: string[]) => 2000 - joined(pairs) - 2 - (one - 1);   // its cause's length for exactly 2000
    const fill: [string, string][] = [["restarts", "4 in 30 minutes"], ["self-loop", "5 in 60 minutes"], ["unseen-loop", "4 in 30 minutes"],
      ["boots", "4 in 30 minutes"], ["start-loop", "9 starts in an hour: 7 asked, 2 plain"], ["update-exits", "Cain 0.25.1, installed 1 hour ago"],
      ["update-unseen", "Cain 0.25.1, installed 1 hour ago"], ["update-boots", "Cain 0.25.1, installed 1 hour ago"],
      ["update-starts", "Cain 0.25.1, installed 1 hour ago"]];
    let used: string[] = [];
    for (const [k, c] of fill) {
      const after = rest([...used, k, `${c}, ${"x".repeat(120)}`]);
      if (after >= 80) { used = [...used, k, `${c}, ${"x".repeat(120)}`]; continue; }
      used = [...used, k, `${c}, ${"x".repeat(120 - (80 - after))}`];
      break;
    }
    for (const total of [2000, 2001]) {
      const k = rest(used) + (total - 2000);
      expect(k).toBeGreaterThan(0);
      expect(k).toBeLessThanOrEqual(160);
      const pairs = [...used, "asked-loop", "x".repeat(k)];
      expect(joined(pairs)).toBe(total);
      const r2 = rig();
      expect(r2.run("tells", ...pairs).exitCode).toBe(0);
      expect(r2.sent().length).toBe(total === 2000 ? 1 : 2);
      for (const m of r2.sent()) expect(m.length).toBeLessThanOrEqual(2000);
      expect(r2.sent().join("\n\n")).toBe(texts(pairs).join("\n\n"));
    }
    expect(readFileSync(NOTICE, "utf8")).toMatch(/^MOMENT_MAX=2000$/m);
  }, 120_000);
  test("his bot down for the whole moment: every alarm kept, each sent alone by the next tick", () => {
    const r = rig("none");
    expect(r.run("tells", ...FOUR).exitCode).toBe(0);
    expect(r.state("asked")).toMatch(/^discord 0$/m);
    r.fix();
    r.run("tick");
    expect(r.sent().sort()).toEqual([r.text("asked-loop", FOUR[1]), r.text("start-loop", FOUR[5]), r.text("update-starts", FOUR[7])].sort());
  });
  test("tells takes the restart alarms only, in pairs; anything else changes nothing", () => {
    const r = rig();
    expect(r.run("tells", "probe", "x").exitCode).toBe(2);
    expect(r.run("tells", "asked-loop").exitCode).toBe(2);
    expect(r.run("tells", "asked-loop", "7 in 60 minutes", "frozen", "x").exitCode).toBe(2);
    expect(r.sent()).toEqual([]);
    expect(existsSync(join(r.dir, "c1", "notice.d", "asked"))).toBe(false);
  });
});
