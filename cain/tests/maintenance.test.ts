// Maintenance mode (own-user review, point 5): while the switch to his own user stages, scrubs or
// smoke-tests, its root file stands (c1/cutover.sh), and neither his session nor the Discord broker
// that runs the plugin starts until the switch has committed or been undone.
import { describe, expect, test } from "bun:test";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const OPT = join(import.meta.dir, "../rootfs/opt/cain");
const posix = process.platform !== "win32";

describe.skipIf(!posix)("no assistant process starts mid-transaction", () => {
  test("his session refuses while the mark stands: claude never runs, either way", () => {
    const d = mkdtempSync(join(tmpdir(), "maint-"));
    const mark = join(d, "maintenance"), ran = join(d, "claude-ran");
    writeFileSync(mark, "switch 2026-12-29T01:00:00Z\n");
    writeFileSync(join(d, "claude"), `#!/bin/sh\ntouch "${ran}"\n`); chmodSync(join(d, "claude"), 0o755);
    for (const mode of ["own", "old"]) {
      const r = Bun.spawnSync(["bash", join(OPT, "session.sh")],
        { env: { PATH: `${d}:/usr/bin:/bin`, CAIN_MODE: mode, CAIN_MAINTENANCE: mark } });
      expect([r.exitCode, r.stderr.toString()]).toEqual([75, expect.stringContaining("refused: the switch to his own user is under way")]);
      expect(existsSync(ran)).toBe(false);
    }
  });

  test("the broker refuses while the mark stands: no socket, no plugin", () => {
    const d = mkdtempSync(join(tmpdir(), "maint-"));
    const mark = join(d, "maintenance"), sock = join(d, "discord.sock");
    writeFileSync(mark, "switch 2026-12-29T01:00:00Z\n");
    const r = Bun.spawnSync(["bun", join(OPT, "discord/broker-main.ts")], {
      timeout: 15_000,
      env: { ...process.env, CAIN_MAINTENANCE: mark, CAIN_DISCORD_SOCK: sock, CAIN_SENT_SPOOL: join(d, "spool.jsonl"),
        CAIN_DISCORD_OUTBOX: join(d, "outbox"), CAIN_DISCORD_STATE_FILE: join(d, "discord.state"), CAIN_SITE_TALK_IN: join(d, "site-in"),
        PROBE_RUN: join(d, "probe") },
    });
    expect([r.exitCode, r.stdout.toString()]).toEqual([75, expect.stringContaining("refused to start: the switch to his own user is under way")]);
    expect(existsSync(sock)).toBe(false);
  });
});

describe("the switch holds the mark for the whole transaction", () => {
  const sh = readFileSync(join(OPT, "c1/cutover.sh"), "utf8");
  test("set before the journal begins, and before a switch under way is resumed or undone", () => {
    expect(sh.indexOf("  maint_on\n  jadd begin")).toBeGreaterThan(0);
    expect(sh).toMatch(/  switching\)\n    maint_on\n    at="\$\(last\)"/);
  });
  test("cleared only once the state reads cut, or once the switch is undone", () => {
    const offs = [...sh.matchAll(/^\s*maint_off$/gm)].map((m) => m.index!);
    expect(offs.length).toBe(2);
    expect(sh.slice(offs[1] - 120, offs[1])).toContain(`[ "$("$OPT/c1/state.sh")" = cut ] || stop`);
    expect(sh.slice(offs[0] - 200, offs[0])).toContain('rm -f "$J" && sync "$C"');
  });
  test("his session may read the mark by name, so the switch's own checks of what he reads allow it", () => {
    // readableAllowed looks at the file itself (absent here), so the rule is read from the contract.
    expect(readFileSync(join(OPT, "c1/contract.ts"), "utf8")).toContain("/^\\/run\\/cain\\/(discord\\.state|mode|maintenance)$/,");
    expect(sh).toContain("/run/cain/mode /run/cain/discord.state /run/cain/maintenance)");
  });
  test("the smoke test's own broker is the only one that runs during it", () => {
    expect(readFileSync(join(OPT, "c1/smoke.sh"), "utf8")).toContain("CAIN_BROKER_SMOKE=1");
    expect(readFileSync(join(OPT, "discord/broker-main.ts"), "utf8"))
      .toContain('if (import.meta.main && env.CAIN_BROKER_SMOKE !== "1" && existsSync(MAINTENANCE)) {');
  });
});

// PR 508's first outside review, point 6: a switch killed with its mark standing (between maint_on and the
// journal's begin, or between the state, or the undo, and maint_off) leaves no mark that refuses forever.
describe.skipIf(!posix)("the run script's reconcile settles a mark a killed switch left", () => {
  const setup = () => {
    const d = mkdtempSync(join(tmpdir(), "maint-rec-"));
    const opt = join(d, "opt"), run = join(d, "run"), tmp = join(d, "root-tmp");
    for (const p of [join(opt, "c1"), run, tmp]) mkdirSync(p, { recursive: true });
    copyFileSync(join(OPT, "c1/cutover.sh"), join(opt, "c1/cutover.sh"));
    writeFileSync(join(opt, "c1/state.sh"), `#!/bin/bash\ncat "${join(d, "state")}"\n`); chmodSync(join(opt, "c1/state.sh"), 0o755);
    const mark = join(run, "maintenance");
    const reconcile = (state: string) => {
      writeFileSync(join(d, "state"), `${state}\n`);
      return Bun.spawnSync(["bash", join(opt, "c1/cutover.sh"), "reconcile"],
        { env: { PATH: "/usr/bin:/bin", C1_OPT: opt, C1_DATA: join(d, "data"), CAIN_ROOT_TMP: tmp, CAIN_MAINTENANCE: mark } }).exitCode;
    };
    const markIt = () => writeFileSync(mark, "switch 2026-12-29T01:00:00Z\n");   // as maint_on leaves it
    return { mark, reconcile, markIt };
  };
  test("killed before begin, then after the state was written: the same /run is cleared each time", () => {
    const { mark, reconcile, markIt } = setup();
    markIt();                                   // killed at j-begin-0: no journal, the state still fresh
    expect(reconcile("fresh")).toBe(0);
    expect(existsSync(mark)).toBe(false);
    markIt();                                   // killed at state-1: the state reads cut over
    expect(reconcile("cut")).toBe(0);
    expect(existsSync(mark)).toBe(false);
  });
  test("an incomplete or unclear state keeps it", () => {
    const { mark, reconcile, markIt } = setup();
    for (const st of ["switching", "broken"]) {
      markIt();
      expect(reconcile(st)).toBe(0);
      expect(existsSync(mark)).toBe(true);
    }
  });
  test("the run script asks before it reads the state, and the switch takes its own lock first", () => {
    const run = readFileSync(join(OPT, "../../etc/services.d/cain/run"), "utf8");
    expect(run.indexOf('"$OPT/c1/cutover.sh" reconcile || true')).toBeLessThan(run.indexOf('state="$("$OPT/c1/state.sh" || true)"'));
    expect(run.indexOf('"$OPT/c1/cutover.sh" reconcile || true')).toBeGreaterThan(0);
    const sh = readFileSync(join(OPT, "c1/cutover.sh"), "utf8");
    expect(sh.indexOf('flock -w 60 9')).toBeLessThan(sh.indexOf('if [ "${1:-}" = reconcile ]'));
  });
});
