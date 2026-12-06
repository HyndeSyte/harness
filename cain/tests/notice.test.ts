// The App's alarms to Dane (rootfs/opt/cain/notice.sh), Cain 0.13.3: the App restarts itself for
// a stop for a moment and for a move undone safely, so those two texts hand him no step.
import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";

const NOTICE = join(import.meta.dir, "../rootfs/opt/cain/notice.sh");
const FORBIDDEN = ["restart the Cain App", "Settings, Apps", "If he isn't back"];

test("the restart and switch-restart texts end at \"Nothing for you to do.\" and name no step", () => {
  for (const kind of ["restart", "switch-restart"]) {
    const p = Bun.spawnSync(["bash", NOTICE, "text", kind, "the channel smoke test didn't pass"]);
    expect(p.exitCode).toBe(0);
    const [title, msg] = p.stdout.toString().split("\n");
    expect(title).toBe("Cain is stopped for a moment");
    expect(msg.endsWith("Nothing for you to do.")).toBe(true);
    for (const f of FORBIDDEN) { expect(msg).not.toContain(f); expect(title).not.toContain(f); }
  }
});

// Cain 0.27.5: the site's dry run alarm names no command and no id: the card in Discord turns it on. Review round 1 of 0.27.5,
// point 10: a defined sample cause line and the NOTICE path, checked to exist; each text is non-empty and holds no 16-hex id (the
// run's or a generation), no docker or sudo, and no /data/ path. The same for the card's own notice (surface-card).
const SAMPLE = "0123456789abcdef 10 1 1 8 2 3";
test("the site's dry run and filter card texts carry no command, no id and no path", () => {
  expect(existsSync(NOTICE)).toBe(true);
  for (const [kind, cause] of [["surface-dryrun", SAMPLE], ["surface-dryrun", `${SAMPLE} again`], ["surface-dryrun", "failed exit 1"], ["surface-dryrun", "failed no counts"],
    ["surface-card", "tried 5 times"]] as const) {
    const p = Bun.spawnSync(["bash", NOTICE, "text", kind, cause]);
    expect(p.exitCode).toBe(0);
    const out = p.stdout.toString();
    const [title, msg] = out.split("\n");
    expect(title.length).toBeGreaterThan(0);
    expect(msg.length).toBeGreaterThan(0);
    expect(out).not.toMatch(/[0-9a-f]{16}/);
    expect(out).not.toMatch(/docker|sudo/);
    expect(out).not.toContain("/data/");
  }
  // The sample's counts do reach him, in words.
  expect(Bun.spawnSync(["bash", NOTICE, "text", "surface-dryrun", SAMPLE]).stdout.toString()).toContain("of 10 rows, 8 would go up and 2 stay home");
});
