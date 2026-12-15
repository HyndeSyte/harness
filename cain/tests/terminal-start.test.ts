import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// terminal/run's nginx step as shipped, from its first line to the end of its alarm, run under bash
// with bashio's own shell options (errexit, errtrace, nounset, pipefail: /usr/lib/bashio/bashio.sh)
// and a stand-in nginx that does what the real one does: nginx -t checks and exits, and nginx starts
// a master that keeps the error log (/dev/stderr) open after the command itself has returned. Dec 8:
// the step captured nginx's own words with $( ), so it waited on that pipe for ever, ttyd never
// started, and the panel's terminal answered 502 from Nov 27 on. These tests time the step.
const RUN = readFileSync(join(import.meta.dir, "../rootfs/etc/services.d/terminal/run"), "utf8").replace(/\r\n/g, "\n");
const BASH = Bun.which("bash");
if (process.env.CI && !BASH) throw new Error("terminal-start.test.ts: CI needs bash for these tests");
const posix = (p: string) => p.replace(/\\/g, "/").replace(/^([A-Za-z]):/, (_, d: string) => `/${d.toLowerCase()}`);
const BASHIO_OPTIONS = "set -o errexit -o errtrace -o nounset -o pipefail";

function step(): string {
  const from = RUN.indexOf('nginx_why=""');
  const to = RUN.indexOf("unset nginx_out nginx_why nginx_up try", from);
  if (from < 0 || to < 0) throw new Error("terminal/run no longer has its nginx step: update this test");
  return RUN.slice(from, to);
}

// The stand-in. NGINX_TEST says how -t goes: ok; bad (an error, then nginx's "test failed" summary);
// silent (fails with no words); summary (fails with only its "test failed" summary); inwords (an error
// line that has the words "test failed" inside it, then the summary). NGINX_START says how the start
// goes: ok, fail, or once (the first start fails, the next works). A start that works leaves a child
// holding stdout and stderr open, as nginx's master does; its pid goes to NGINX_PIDS for afterAll.
const NGINX = `#!/bin/bash
if [ "\${1-}" = -t ]; then
  case "$NGINX_TEST" in
    bad) echo 'nginx: [emerg] unknown directive "lisen" in /etc/nginx/nginx.conf:12' >&2
         echo 'nginx: configuration file /etc/nginx/nginx.conf test failed' >&2; exit 1 ;;
    silent) exit 1 ;;
    summary) echo 'nginx: configuration file /etc/nginx/nginx.conf test failed' >&2; exit 1 ;;
    inwords) echo 'nginx: [emerg] ssl_certificate test failed in /etc/nginx/nginx.conf:30' >&2
             echo 'nginx: configuration file /etc/nginx/nginx.conf test failed' >&2; exit 1 ;;
  esac
  echo 'nginx: the configuration file /etc/nginx/nginx.conf syntax is ok' >&2
  echo 'nginx: configuration file /etc/nginx/nginx.conf test is successful' >&2; exit 0
fi
if [ "$NGINX_START" = fail ] || { [ "$NGINX_START" = once ] && [ ! -e "$NGINX_STARTED" ]; }; then
  [ "$NGINX_START" = once ] && : > "$NGINX_STARTED"
  echo 'nginx: [emerg] bind() to 0.0.0.0:8099 failed (98: Address in use)' >&2; exit 1
fi
sleep 20 &
echo $! >> "$NGINX_PIDS"
exit 0
`;

const START_FAILED = "nginx exited without starting (its own words are just above, in this log)";
const NO_WORDS = "nginx's configuration check failed, with no words";
const failedThrice = (why: string) => [
  `ERROR nginx did not start (try 1 of 3): ${why}`,
  `ERROR nginx did not start (try 2 of 3): ${why}`,
  `ERROR nginx did not start (try 3 of 3): ${why}`,
  `ERROR nginx did not start, so the panel and the Supervisor's health check are down: ${why}`,
  `NOTICE tell nginx ${why}`,
  "REACHED",
];

describe.skipIf(!BASH)("terminal/run's nginx step", () => {
  let dir = "";
  let n = 0;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "term-start-"));
    writeFileSync(join(dir, "nginx"), NGINX);
    chmodSync(join(dir, "nginx"), 0o755);
    // Each call goes to NOTICE_LOG; a tell is also echoed, as the step leaves its output alone.
    writeFileSync(join(dir, "notice.sh"), '#!/bin/bash\nprintf "%s\\n" "$*" >> "$NOTICE_LOG"\n[ "$1" = tell ] && echo "NOTICE $*"\nexit 0\n');
    chmodSync(join(dir, "notice.sh"), 0o755);
  });
  afterAll(() => {
    const pids = join(dir, "pids");
    if (existsSync(pids)) {
      for (const pid of readFileSync(pids, "utf8").split("\n").filter(Boolean)) {
        try { process.kill(Number(pid), "SIGKILL"); } catch {}
      }
    }
    rmSync(dir, { recursive: true, force: true });
  });

  async function runScript(body: string, env: Record<string, string>, killAfterMs = 8000) {
    const script = [
      BASHIO_OPTIONS,
      'bashio::log.error() { echo "ERROR $*"; }',
      "sleep() { :; }",                                    // the 5 seconds between tries, skipped here
      body.replaceAll("/opt/cain/notice.sh", posix(join(dir, "notice.sh"))),
      'echo "REACHED"',
    ].join("\n");
    const started = Date.now();
    const k = ++n;
    // Its output goes to a file, not a pipe read to its end: the stand-in's master holds it open.
    const outFile = join(dir, `out-${k}.txt`);
    const noticeLog = join(dir, `notice-${k}.txt`);
    const p = Bun.spawn([BASH!, "-c", script], {
      env: {
        ...process.env, PATH: `${posix(dir)}:${process.env.PATH}`, NGINX_TEST: "ok", NGINX_START: "ok",
        NGINX_PIDS: posix(join(dir, "pids")), NGINX_STARTED: posix(join(dir, `started-${k}`)),
        NOTICE_LOG: posix(noticeLog), ...env,
      },
      stdout: Bun.file(outFile), stderr: "ignore",
    });
    const timer = setTimeout(() => p.kill("SIGKILL"), killAfterMs);
    const code = await p.exited;
    clearTimeout(timer);
    const out = readFileSync(outFile, "utf8");
    const notices = existsSync(noticeLog) ? readFileSync(noticeLog, "utf8").split("\n").filter(Boolean) : [];
    return { lines: out.trim().split("\n").filter(Boolean), notices, code, ms: Date.now() - started };
  }
  const run = (env: Record<string, string>) => runScript(step(), env);

  test("a start that works goes on to ttyd at once, though nginx's master keeps its output open", async () => {
    const r = await run({});
    expect(r.lines).toEqual(["REACHED"]);
    expect(r.notices).toEqual(["clear panel"]);
    expect(r.ms).toBeLessThan(5000);
  }, 15000);

  test("a config nginx refuses is told with nginx's own words, three times, then alarmed, and still goes on", async () => {
    const r = await run({ NGINX_TEST: "bad" });
    const why = 'nginx: [emerg] unknown directive "lisen" in /etc/nginx/nginx.conf:12';
    expect(r.lines).toEqual(failedThrice(why));
    expect(r.notices).toEqual([`tell nginx ${why}`]);
    expect(r.ms).toBeLessThan(5000);
  }, 15000);

  test("a check that fails with no words still has a reason, and the script goes on under bashio's options", async () => {
    const r = await run({ NGINX_TEST: "silent" });
    expect(r.lines).toEqual(failedThrice(NO_WORDS));
    expect(r.notices).toEqual([`tell nginx ${NO_WORDS}`]);
    expect(r.code).toBe(0);
  }, 15000);

  test("a check that fails with only nginx's own \"test failed\" summary still has a reason", async () => {
    const r = await run({ NGINX_TEST: "summary" });
    expect(r.lines).toEqual(failedThrice(NO_WORDS));
    expect(r.notices).toEqual([`tell nginx ${NO_WORDS}`]);
  }, 15000);

  test("an error line with the words \"test failed\" inside it is kept as the reason", async () => {
    const r = await run({ NGINX_TEST: "inwords" });
    const why = "nginx: [emerg] ssl_certificate test failed in /etc/nginx/nginx.conf:30";
    expect(r.lines).toEqual(failedThrice(why));
    expect(r.notices).toEqual([`tell nginx ${why}`]);
  }, 15000);

  test("a start that fails after a good check says so and points at nginx's words in the log", async () => {
    const r = await run({ NGINX_START: "fail" });
    expect(r.lines).toEqual(failedThrice(START_FAILED));
    expect(r.notices).toEqual([`tell nginx ${START_FAILED}`]);
  }, 15000);

  test("a start that fails once and then works reaches ttyd, raises no alarm, and clears the panel's once", async () => {
    const r = await run({ NGINX_START: "once" });
    expect(r.lines).toEqual([`ERROR nginx did not start (try 1 of 3): ${START_FAILED}`, "REACHED"]);
    expect(r.notices).toEqual(["clear panel"]);
    expect(r.ms).toBeLessThan(5000);
  }, 15000);

  test("the stand-in shows the old bug: the old capture of nginx's start never gets to ttyd", async () => {
    const r = await runScript('nginx_out="$(nginx 2>&1)"', {}, 3000);
    expect(r.lines).not.toContain("REACHED");
    expect(r.ms).toBeGreaterThanOrEqual(2900);
  }, 15000);

  test("nginx itself is never run inside a capture", () => {
    expect(step()).not.toMatch(/\$\(\s*nginx(?!\s+-t)/);
  });
});
