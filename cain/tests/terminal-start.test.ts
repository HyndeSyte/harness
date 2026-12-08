import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// terminal/run's nginx step as shipped, from its first line to the end of its alarm, run under bash
// with a stand-in nginx that does what the real one does: nginx -t checks and exits, and nginx starts
// a master that keeps the error log (/dev/stderr) open after the command itself has returned. Dec 8:
// the step captured nginx's own words with $( ), so it waited on that pipe for ever, ttyd never
// started, and the panel's terminal answered 502 from Nov 27 on. These tests time the step.
const RUN = readFileSync(join(import.meta.dir, "../rootfs/etc/services.d/terminal/run"), "utf8").replace(/\r\n/g, "\n");
const BASH = Bun.which("bash");
if (process.env.CI && !BASH) throw new Error("terminal-start.test.ts: CI needs bash for these tests");
const posix = (p: string) => p.replace(/\\/g, "/").replace(/^([A-Za-z]):/, (_, d: string) => `/${d.toLowerCase()}`);

function step(): string {
  const from = RUN.indexOf('nginx_why=""');
  const to = RUN.indexOf("unset nginx_out nginx_why try", from);
  if (from < 0 || to < 0) throw new Error("terminal/run no longer has its nginx step: update this test");
  return RUN.slice(from, to);
}

// The stand-in: NGINX_TEST says how -t goes (ok or bad), NGINX_START how the start goes (ok or fail).
// A start that works leaves a child holding stdout and stderr open, as nginx's master does.
const NGINX = `#!/bin/bash
if [ "\${1-}" = -t ]; then
  if [ "$NGINX_TEST" = bad ]; then
    echo 'nginx: [emerg] unknown directive "lisen" in /etc/nginx/nginx.conf:12' >&2
    echo 'nginx: configuration file /etc/nginx/nginx.conf test failed' >&2; exit 1
  fi
  echo 'nginx: the configuration file /etc/nginx/nginx.conf syntax is ok' >&2
  echo 'nginx: configuration file /etc/nginx/nginx.conf test is successful' >&2; exit 0
fi
if [ "$NGINX_START" = fail ]; then echo 'nginx: [emerg] bind() to 0.0.0.0:8099 failed (98: Address in use)' >&2; exit 1; fi
( sleep 20 ) &
exit 0
`;

describe.skipIf(!BASH)("terminal/run's nginx step", () => {
  let dir = "";
  let n = 0;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "term-start-"));
    writeFileSync(join(dir, "nginx"), NGINX);
    chmodSync(join(dir, "nginx"), 0o755);
    writeFileSync(join(dir, "notice.sh"), '#!/bin/bash\necho "NOTICE $*"\n');
    chmodSync(join(dir, "notice.sh"), 0o755);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  async function run(env: Record<string, string>) {
    const script = [
      'bashio::log.error() { echo "ERROR $*"; }',
      "sleep() { :; }",                                    // the 5 seconds between tries, skipped here
      step().replaceAll("/opt/cain/notice.sh", posix(join(dir, "notice.sh"))),
      'echo "REACHED"',
    ].join("\n");
    const started = Date.now();
    // Its output goes to a file, not a pipe read to its end: the stand-in's master holds it open.
    const outFile = join(dir, `out-${++n}.txt`);
    const p = Bun.spawn([BASH!, "-c", script], {
      env: { ...process.env, PATH: `${posix(dir)}:${process.env.PATH}`, NGINX_TEST: "ok", NGINX_START: "ok", ...env },
      stdout: Bun.file(outFile), stderr: "ignore",
    });
    const timer = setTimeout(() => p.kill("SIGKILL"), 8000);
    await p.exited;
    clearTimeout(timer);
    const out = readFileSync(outFile, "utf8");
    return { lines: out.trim().split("\n").filter(Boolean), ms: Date.now() - started };
  }

  test("a start that works goes on to ttyd at once, though nginx's master keeps its output open", async () => {
    const r = await run({});
    expect(r.lines).toEqual(["REACHED"]);                // no error; notice.sh clear panel's words go to /dev/null
    expect(r.ms).toBeLessThan(5000);
  }, 15000);

  test("a config nginx refuses is told with nginx's own words, three times, then alarmed, and still goes on", async () => {
    const r = await run({ NGINX_TEST: "bad" });
    const why = 'nginx: [emerg] unknown directive "lisen" in /etc/nginx/nginx.conf:12';
    expect(r.lines).toEqual([
      `ERROR nginx did not start (try 1 of 3): ${why}`,
      `ERROR nginx did not start (try 2 of 3): ${why}`,
      `ERROR nginx did not start (try 3 of 3): ${why}`,
      `ERROR nginx did not start, so the panel and the Supervisor's health check are down: ${why}`,
      `NOTICE tell nginx ${why}`,
      "REACHED",
    ]);
    expect(r.ms).toBeLessThan(5000);
  }, 15000);

  test("a start that fails after a good check says so and points at nginx's words in the log", async () => {
    const r = await run({ NGINX_START: "fail" });
    expect(r.lines.at(-2)).toBe("NOTICE tell nginx nginx exited without starting (its own words are just above, in this log)");
    expect(r.lines.at(-1)).toBe("REACHED");
  }, 15000);

  test("nginx itself is never run inside a capture", () => {
    expect(step()).not.toMatch(/\$\(\s*nginx(?!\s+-t)/);
  });
});
