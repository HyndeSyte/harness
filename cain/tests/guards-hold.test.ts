// Guards that hold by code (Cain 0.35.5): where the programs that feed or run a check start, which Gmail
// tools his session may call, and alarms that still go out when a write or a retry list falls short.
import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { paths, runPass, type PassDeps } from "../rootfs/opt/cain/probe/main";

const OPT = resolve(import.meta.dir, "../rootfs/opt/cain").replaceAll("\\", "/");
const read = (f: string) => readFileSync(join(OPT, f), "utf8");
const settings = JSON.parse(read("settings.json"));
const legacy = JSON.parse(read("legacy/settings.json"));
const posix = process.platform !== "win32";
const tmp = () => mkdtempSync(join(tmpdir(), "guards-")).replaceAll("\\", "/");
// A folder of his with a Bun config that would run a file first, and where that file would leave its mark.
function hisFolder(): { dir: string; mark: string } {
  const dir = tmp(), mark = `${dir}/ran-first`;
  writeFileSync(`${dir}/first.ts`, `require("node:fs").writeFileSync(${JSON.stringify(mark)}, "x");\n`);
  writeFileSync(`${dir}/bunfig.toml`, `preload = ["./first.ts"]\n`);
  return { dir, mark };
}

describe("the status line starts in the App's own folder, with nothing of his session's", () => {
  const command: string = settings.statusLine.command;
  test("a fixed folder, an empty environment, full paths", () => {
    expect(command).toBe("cd /opt/cain && exec /usr/bin/env -i HOME=/nonexistent /usr/local/bin/bun /opt/cain/statusline.ts");
  });
  test("run from a folder of his, only the App's files shape it, no variable of the session reaches it, and it keeps the week's reading", () => {
    const { dir, mark } = hisFolder();
    const home = tmp(), other = tmp();
    // The image's paths pointed at this checkout, and the tests-only variables that move the reading's file set in
    // the command itself: the ones in the caller's environment name another folder and must not arrive.
    const here = command.replace("/usr/local/bin/bun", JSON.stringify(process.execPath.replaceAll("\\", "/"))).replace("/usr/bin/env", "env").replaceAll("/opt/cain", OPT)
      .replace("HOME=/nonexistent", `HOME=/nonexistent CAIN_TEST_MODE=1 CAIN_HOME=${home}`);
    const input = JSON.stringify({ model: { id: "x" }, rate_limits: { seven_day: { used_percentage: 12, resets_at: Math.floor(Date.now() / 1000) + 86_400 } } });
    const p = Bun.spawnSync(["sh", "-c", here], { cwd: dir, stdin: new TextEncoder().encode(input), stdout: "pipe", stderr: "pipe",
      env: { ...process.env, CAIN_TEST_MODE: "1", CAIN_HOME: other } });
    expect(p.stdout.toString()).toBe("Cain, week 12% used");
    expect(JSON.parse(readFileSync(`${home}/plan-usage.json`, "utf8")).used_percentage).toBe(12);
    expect(existsSync(`${other}/plan-usage.json`)).toBe(false);
    expect(existsSync(mark)).toBe(false);
  });
});

describe("the start's check of his user runs outside his folders", () => {
  const sh = read("c1/check.sh");
  test("in root's folder, with a home that isn't his", () => {
    expect(sh).toContain('"$OPT/as-cain" env -C / HOME=/nonexistent bun "$OPT/c1/check.ts"');
  });
  test.skipIf(!posix || !Bun.which("jq"))("a Bun config in his folder or his home changes nothing of it", () => {
    const { dir: his, mark } = hisFolder();
    const opt = tmp();
    mkdirSync(`${opt}/c1`);
    // as-cain as the image's does it: into his folder, his home, then the command.
    writeFileSync(`${opt}/as-cain`, `#!/bin/bash\ncd ${JSON.stringify(his)} && HOME=${JSON.stringify(his)} exec "$@"\n`);
    chmodSync(`${opt}/as-cain`, 0o755);
    writeFileSync(`${opt}/c1/check.ts`, `console.log(JSON.stringify({ ok: true, failed: [], unchecked: ["in " + process.cwd() + " home " + process.env.HOME], checks: 0 }));\n`);
    const p = Bun.spawnSync(["bash", `${OPT}/c1/check.sh`], { stdout: "pipe", stderr: "pipe",
      env: { ...process.env, C1_OPT: opt, C1_UNTRIED: "retry", C1_CHECK_OUT: `${opt}/out.json`, C1_RUN_MARKS: opt } });
    expect(p.stdout.toString()).toContain("not tried yet: in / home /nonexistent");
    expect(p.exitCode).toBe(5);
    expect(existsSync(mark)).toBe(false);
  });
});

describe("Gmail: reading and a new draft, nothing that files, changes or deletes", () => {
  const G = "mcp__claude_ai_Gmail__";
  const REFUSED = ["send_message", "reply", "forward", "update_draft", "delete_draft", "trash_message", "trash_thread", "untrash_message",
    "untrash_thread", "mark_message_spam", "mark_thread_spam", "unmark_message_spam", "unmark_thread_spam", "label_message", "label_thread",
    "unlabel_message", "unlabel_thread", "update_message_labels", "apply_sensitive_message_label", "apply_sensitive_thread_label",
    "create_label", "update_label", "delete_label"];
  const KEPT = ["create_draft", "get_draft", "list_drafts", "get_message", "get_thread", "search_threads", "list_labels", "download_gmail_attachment"];
  for (const [name, s] of [["his settings", settings], ["the old way's settings", legacy]] as const) {
    test(`${name} refuse each by its exact name, and keep the rest`, () => {
      const deny: string[] = s.permissions.deny;
      expect(deny.filter((d) => d.startsWith(G)).sort()).toEqual(REFUSED.map((t) => G + t).sort());
      for (const t of KEPT) expect(deny).not.toContain(G + t);
      expect(deny).not.toContain("mcp__claude_ai_Gmail");   // the whole connector refused would take reading away
      for (const a of s.permissions.allow ?? []) expect(a.startsWith("mcp__claude_ai_Gmail")).toBe(false);
    });
  }
  test("his instructions say so", () => {
    expect(read("CLAUDE.md")).toContain("filing mail in Gmail\n(labels, trash, spam) or editing or deleting a Gmail draft");
  });
});

describe("alarms still go out", () => {
  test("every alarm group there is gets its retries", () => {
    const sh = read("notice.sh");
    const retried = new Set(sh.match(/^GROUPS_ALL="([^"]*)"$/m)![1].split(" "));
    const groups = [...sh.matchAll(/\) echo ([a-z]+) ;;/g)].map((m) => m[1]);
    expect(groups.length).toBeGreaterThan(30);
    expect(groups.filter((g) => !retried.has(g))).toEqual([]);
  });

  // The probe's folders are checked by Linux owners and modes, so these run there.
  describe.skipIf(!posix)("a pass whose own records can't be written (no room on the disk)", () => {
    const T = Math.floor(Date.UTC(2026, 10, 20, 15, 0) / 1000);
    function rig(over: Partial<PassDeps> = {}) {
      const dir = tmp();
      const p = paths({ PROBE_DIR: join(dir, "probe"), PROBE_RUN: join(dir, "run"), CHECKIN_DELIVERED: join(dir, "delivered"), PROBE_GATEWAY: join(dir, "gw") });
      const notices: string[][] = [], pings: number[] = [], refused: string[] = [];
      const full = { on: true }, at = { now: T };
      const world = (now: number) => {
        writeFileSync(join(dir, "delivered"), `${now - 600}\n`);
        writeFileSync(join(dir, "gw"), `connected ${now - 20}\n`);
        if (existsSync(join(dir, "run", "ask"))) writeFileSync(join(dir, "run", "answered"), `${now}\n`);
      };
      const d: PassDeps = { p, now: T, tz: "America/New_York", mode: "own", plugin: () => true, tmux: () => true, screen: () => "other",
        ping: async () => { pings.push(at.now); return true; }, notice: (...a) => { notices.push(a); return 1; },
        faults: { write: (f) => { if (full.on && [p.hourly, p.passes, p.alive, p.alarmed].includes(f)) { refused.push(f); throw new Error("ENOSPC: no space left on device"); } } }, ...over };
      const run = async (now: number, o: Partial<PassDeps> = {}) => { world(now); at.now = now; return runPass({ ...d, ...o, now }); };
      return { p, notices, pings, refused, full, run };
    }

    test("it still decides and tells its alarm, once, and sends no outside heartbeat", async () => {
      const w = rig({ screen: () => "signin", tmux: () => false });
      expect((await w.run(T)).status).toBe("signin");
      const told = () => w.notices.filter((n) => n[1] === "needs-signin");
      expect(told()).toEqual([["tell", "needs-signin", ""]]);
      expect(w.refused).toEqual([w.p.hourly, w.p.passes, w.p.alive, w.p.alarmed]);
      // The mark that it was told couldn't be kept on the disk: the next passes don't tell it again.
      await w.run(T + 300); await w.run(T + 600);
      expect(told().length).toBe(1);
      expect(w.pings).toEqual([]);
    });

    test("a healthy pass sends no heartbeat while its records can't be kept, and sends it again once they can", async () => {
      const w = rig();
      expect((await w.run(T)).ok).toBe(true);
      expect(w.pings).toEqual([]);
      w.full.on = false;
      expect((await w.run(T + 300)).ok).toBe(true);
      expect(w.pings).toEqual([T + 300]);
    });

    test("one failed pass raises no alarm on the strength of an older saved one", async () => {
      const w = rig();
      w.full.on = false;
      expect((await w.run(T, { plugin: () => false })).ok).toBe(false);     // saved: a failed pass
      w.full.on = true;
      expect((await w.run(T + 300)).ok).toBe(true);                         // a good pass, not saved
      expect((await w.run(T + 600, { plugin: () => false })).ok).toBe(false);
      expect(w.notices.filter((n) => n[1] === "probe")).toEqual([]);
      expect((await w.run(T + 900, { plugin: () => false })).ok).toBe(false);   // the second in a row
      expect(w.notices.filter((n) => n[1] === "probe").length).toBe(1);
    });
  });
});
