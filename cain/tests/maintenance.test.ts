// Maintenance mode (own-user review, point 5): while the switch to his own user stages, scrubs or
// smoke-tests, its root file stands (c1/cutover.sh), and neither his session nor the Discord broker
// that runs the plugin starts until the switch has committed or been undone.
import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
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
