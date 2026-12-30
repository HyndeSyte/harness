// The managed settings' hash (own-user review, point 4): made from the shipped file when the image is
// built, checked at every start before anything of Cain's runs. A mismatch stops the start and he
// hears it through the root channel (notice.sh: Home Assistant and his bot), never silently.
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const OPT = join(import.meta.dir, "../rootfs/opt/cain");
const LOCK = join(OPT, "c1/lock.sh");
const posix = process.platform !== "win32";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

function opt(settings: string, recorded: string | null): string {
  const d = mkdtempSync(join(tmpdir(), "settings-hash-"));
  writeFileSync(join(d, "settings.json"), settings);
  if (recorded !== null) writeFileSync(join(d, "settings.sha256"), recorded);
  return d;
}
const check = (d: string, cmd = "settings-hash") =>
  Bun.spawnSync(["bash", LOCK, cmd], { env: { ...process.env, C1_OPT: d, C1_DATA: join(d, "data") } });

describe.skipIf(!posix)("lock.sh settings-hash", () => {
  test("the file as built passes", () => {
    const body = '{"permissions": {}}\n';
    expect(check(opt(body, `${sha(body)}\n`)).exitCode).toBe(0);
  });
  test("a changed file, a missing hash or a short one stops it, saying why", () => {
    const body = '{"permissions": {}}\n';
    const changed = check(opt('{"permissions": {"allow": ["Bash"]}}\n', `${sha(body)}\n`));
    expect([changed.exitCode, changed.stderr.toString()]).toEqual([1, "[c1] lock: the managed settings aren't the ones the image was built with\n"]);
    const none = check(opt(body, null));
    expect([none.exitCode, none.stderr.toString()]).toEqual([1, "[c1] lock: no hash of the managed settings was recorded when the image was built\n"]);
    expect(check(opt(body, sha(body).slice(0, 40))).exitCode).toBe(1);
  });
  test("managed refuses a mismatch before it installs anything", () => {
    const d = opt('{"a": 1}\n', `${sha("{}")}\n`);
    mkdirSync(join(d, "data"));
    const r = check(d, "managed");
    expect([r.exitCode, r.stderr.toString()]).toEqual([1, "[c1] lock: the managed settings aren't the ones the image was built with\n"]);
  });
});

describe("the start stops on a mismatch and tells him", () => {
  test("the image's build makes the hash from the shipped file", () => {
    const docker = readFileSync(join(import.meta.dir, "../Dockerfile"), "utf8");
    expect(docker).toContain("RUN sha256sum /opt/cain/settings.json | cut -d' ' -f1 > /opt/cain/settings.sha256");
    expect(docker.indexOf("COPY rootfs /")).toBeLessThan(docker.indexOf("sha256sum /opt/cain/settings.json"));
  });
  test("the run script checks it first, stops with its own alarm, and tells him at once", () => {
    const run = readFileSync(join(import.meta.dir, "../rootfs/etc/services.d/cain/run"), "utf8");
    const at = run.indexOf('own) if ! "$OPT/c1/lock.sh" settings-hash; then');
    expect(at).toBeGreaterThan(0);
    expect(run.slice(at, at + 300)).toContain("mode=none; held=\"\"; stop_kind=settings;");
    expect(run).toContain('if [ "$mode" = none ]; then "$OPT/notice.sh" tell "${stop_kind:-setup}" "$stop_cause" || true; fi');
  });
  test("the alarm is a stop, in plain words", () => {
    const p = Bun.spawnSync(["bash", join(OPT, "notice.sh"), "text", "settings", "x"]);
    expect(p.exitCode).toBe(0);
    const [title, msg] = p.stdout.toString().split("\n");
    expect(title).toBe("Cain is stopped");
    expect(msg).toStartWith("Cain is stopped: his managed settings in this update aren't the ones it was built with");
    expect(msg).not.toContain("\u2014");
  });
});
