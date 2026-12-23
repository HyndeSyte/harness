import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// serve.sh, the supervisor of one long-running part of the App (Cain 0.35.5), run for real: every test starts
// real processes and ends them with real signals. The counting, the alarm and the stop run everywhere. On Windows
// (Git Bash has no flock and no setpriv) stand-ins that always succeed take their place, so the tests marked
// "Linux" (one copy only, kills of the supervisor and of the run script, the leftover process) run only where the
// kernel's own flock and death signal are: on GitHub, and in the image (tests/image/in.sh serve).
const OPT = join(import.meta.dir, "../rootfs/opt/cain");
const RUN = readFileSync(join(import.meta.dir, "../rootfs/etc/services.d/cain/run"), "utf8").replace(/\r\n/g, "\n");
const LINUX = process.platform === "linux";
const BASH = Bun.which("bash");
if (process.env.CI && (!BASH || !LINUX)) throw new Error("serve.test.ts: CI runs these on Linux, with bash");
const posix = (p: string) => p.replace(/\\/g, "/").replace(/^([A-Za-z]):/, (_, d: string) => `/${d.toLowerCase()}`);
const SERVE = posix(join(OPT, "serve.sh"));

type Rig = { d: string; w: string; env: Record<string, string>; lines: (f: string) => string[]; sh: (c: string) => Promise<number> };
function rig(extra: Record<string, string> = {}): Rig {
  const w = mkdtempSync(join(tmpdir(), "serve-"));
  const d = posix(w);                                                  // the same folder, as bash names it
  mkdirSync(join(w, "bin"));
  let path = process.env.PATH ?? "";
  if (!LINUX) {
    writeFileSync(join(w, "bin/flock"), "#!/bin/bash\nexit 0\n", { mode: 0o755 });
    writeFileSync(join(w, "bin/setpriv"), '#!/bin/bash\nshift 2\nexec "$@"\n', { mode: 0o755 });
    path = `${join(w, "bin")};${path}`;
  }
  // The stand-in for notice.sh: notes each call, and answers what the file notice.rc says (0 without one).
  writeFileSync(join(w, "notice"), `#!/bin/bash\nrc="$(cat "${d}/notice.rc" 2>/dev/null || echo 0)"\necho "$*" >> "${d}/told"\nexit "$rc"\n`, { mode: 0o755 });
  // A part: notes its start (and any earlier copy still alive at that moment, "double"; one that has ended but
  // isn't reaped yet doesn't count), then does what $1 says.
  writeFileSync(join(w, "part"), `#!/bin/bash
for p in $(cat "${d}/pids" 2>/dev/null); do kill -0 "$p" 2>/dev/null && ! grep -qs '^State:.*Z' "/proc/$p/status" && echo "$p" >> "${d}/double"; done
echo $$ >> "${d}/pids"; echo start >> "${d}/starts"
case "$1" in
  die) exit 1 ;;
  deaf) trap '' TERM ;;
  stray) sleep 300 & echo $! >> "${d}/pids"; trap 'exit 0' TERM ;;
  *) trap 'echo term >> "${d}/terms"; exit 0' TERM ;;
esac
while true; do sleep 0.2 & wait $!; done
`, { mode: 0o755 });
  const env = { ...process.env, PATH: path, SERVE_DIR: `${d}/locks`, SERVE_NOTICE: `${d}/notice`, SERVE_STOP_S: "1", SERVE_OLD_S: "1", SERVE_SUP_S: "1", ...extra } as Record<string, string>;
  const lines = (f: string) => (existsSync(join(w, f)) ? readFileSync(join(w, f), "utf8").trim().split("\n").filter(Boolean) : []);
  const sh = (c: string) => Bun.spawn([BASH!, "-c", c], { env, stdout: "ignore", stderr: "ignore" }).exited;
  return { d, w, env, lines, sh };
}
// A supervisor, started as its own bash process; its pid is in <d>/<tag>.pid, its words in <d>/<tag>.log.
function supervise(r: Rig, tag: string, delay: string, how: string, env: Record<string, string> = {}) {
  return Bun.spawn([BASH!, "-c", `echo $$ > "${r.d}/${tag}.pid"; exec bash "${SERVE}" part "the test part" ${delay} "${r.d}/part" ${how} > "${r.d}/${tag}.log" 2>&1`], { env: { ...r.env, ...env }, stdout: "ignore", stderr: "ignore" });
}
async function until(what: () => boolean | Promise<boolean>, ms = 15_000): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(50)) if (await what()) return true;
  return false;
}
const pidOf = (r: Rig, f: string) => r.lines(f).at(-1)!;
const alive = async (r: Rig, pid: string) => (await r.sh(`kill -0 ${pid} 2>/dev/null && ! grep -qs '^State:.*Z' /proc/${pid}/status`)) === 0;
// Everything a test started, ended: by pid, with bash's own kill (the supervisors first, so nothing is restarted).
async function cleanup(r: Rig, ...tags: string[]) {
  for (const t of tags) if (existsSync(join(r.w, `${t}.pid`))) await r.sh(`kill -KILL ${pidOf(r, `${t}.pid`)} 2>/dev/null; true`);
  for (const p of r.lines("pids")) await r.sh(`kill -KILL ${p} 2>/dev/null; true`);
  rmSync(r.w, { recursive: true, force: true });
}

describe("serve.sh: one supervisor per part", () => {
  test("a part that dies at once: started again each time, told once at the third end in a row, the alarm tried again until it is kept, then a slower pace", async () => {
    const r = rig({ SERVE_SLOW_S: "2" });
    writeFileSync(join(r.w, "notice.rc"), "1\n");                       // notice.sh can't keep the alarm yet (a full disk, a busy lock)
    const p = supervise(r, "a", "1", "die");
    try {
      expect(await until(() => r.lines("told").length >= 1)).toBe(true);
      expect(r.lines("starts").length).toBe(3);                          // not at the first or second end
      expect(r.lines("told")[0]).toBe("tell service the test part");
      writeFileSync(join(r.w, "notice.rc"), "0\n");
      expect(await until(() => r.lines("starts").length >= 6, 20_000)).toBe(true);
      expect(r.lines("told").length).toBe(2);                            // the failed raise once more, then never again
      expect(existsSync(join(r.w, "locks/part.bad"))).toBe(true);
      const log = readFileSync(join(r.w, "a.log"), "utf8");
      expect(log).toContain("[cain] the test part: ended (exit 1)");
      expect(log.match(/the alarm couldn't be kept yet/g)!.length).toBe(1);
      expect(log).toMatch(/3 in a row.*started again in 1 seconds/);     // three tries at its own pace
      expect(log).toMatch(/4 in a row.*started again in 2 seconds/);     // then slower, up to the limit
      expect(log).toMatch(/5 in a row.*started again in 2 seconds/);
      expect(r.lines("double")).toEqual([]);
    } finally { p.kill(); await cleanup(r, "a"); }
  }, 60_000);

  test("ends that are never in a row (each run counts as long) are told by the window, at the fifth; once the alarm came down the counts start over", async () => {
    const r = rig({ SERVE_OK_S: "0" });
    const p = supervise(r, "a", "0", "die");
    try {
      expect(await until(() => r.lines("told").length >= 1)).toBe(true);
      const log = () => readFileSync(join(r.w, "a.log"), "utf8").trim().split("\n");
      const at = log().findIndex((l) => l.includes("5 in the last 4 hours"));
      expect(at).toBe(4);                                                // the fifth end, and its row count never passed 1
      expect(log().slice(0, 5).every((l) => l.includes(", 1 in a row,"))).toBe(true);
      // The tick took the alarm down (notice.sh removes the mark): raised again only after five more ends.
      const before = r.lines("told").length;
      rmSync(join(r.w, "locks/part.bad"));
      expect(await until(() => r.lines("told").length > before)).toBe(true);
      const after = log();
      const reset = after.findIndex((l, i) => i > at && l.includes(", 1 in the last 4 hours"));
      expect(reset).toBeGreaterThan(at);
      expect(after.slice(reset, reset + 5).map((l) => /(\d+) in the last/.exec(l)![1])).toEqual(["1", "2", "3", "4", "5"]);
      expect(r.lines("told").length).toBe(before + 1);
    } finally { p.kill(); await cleanup(r, "a"); }
  }, 60_000);

  test("a TERM stops the part and nothing starts it again; a part that ignores the TERM is killed after the limit", async () => {
    for (const how of ["run", "deaf"]) {
      const r = rig();
      const p = supervise(r, "a", "0", how);
      try {
        expect(await until(() => r.lines("pids").length === 1)).toBe(true);
        await Bun.sleep(300);
        const part = pidOf(r, "pids");
        const t0 = Date.now();
        await r.sh(`kill -TERM ${pidOf(r, "a.pid")}`);
        expect(await Promise.race([p.exited, Bun.sleep(8_000).then(() => "late")])).toBe(0);
        expect(Date.now() - t0).toBeLessThan(6_000);                     // inside s6's stop time, even for the deaf one (1 second here, 5 shipped)
        expect(await until(async () => !(await alive(r, part)), 3_000)).toBe(true);
        if (how === "run") expect(r.lines("terms")).toEqual(["term"]);
        await Bun.sleep(500);
        expect(r.lines("starts").length).toBe(1);
        expect(r.lines("told")).toEqual([]);
      } finally { p.kill(); await cleanup(r, "a"); }
    }
  }, 60_000);

  test("a TERM during the wait before a restart ends the supervisor at once, with nothing started", async () => {
    const r = rig();
    const p = supervise(r, "a", "30", "die");
    try {
      expect(await until(() => existsSync(join(r.w, "a.log")) && readFileSync(join(r.w, "a.log"), "utf8").includes("started again in 30"))).toBe(true);
      await r.sh(`kill -TERM ${pidOf(r, "a.pid")}`);
      expect(await Promise.race([p.exited, Bun.sleep(5_000).then(() => "late")])).toBe(0);
      expect(r.lines("starts").length).toBe(1);
    } finally { p.kill(); await cleanup(r, "a"); }
  }, 30_000);

  test("started by a run script that is already gone, it leaves without starting anything", async () => {
    const r = rig();
    const p = supervise(r, "a", "0", "run", { SERVE_PARENT: "999999999" });
    try {
      expect(await Promise.race([p.exited, Bun.sleep(5_000).then(() => "late")])).toBe(0);
      expect(r.lines("starts")).toEqual([]);
    } finally { p.kill(); await cleanup(r, "a"); }
  }, 20_000);

  test.skipIf(!LINUX)("Linux: a second supervisor for the same part starts nothing and leaves; killed outright, the first one's part gets the kernel's TERM and the next supervisor runs one copy", async () => {
    const r = rig();
    const a = supervise(r, "a", "0", "run");
    let c: ReturnType<typeof supervise> | null = null;
    try {
      expect(await until(() => r.lines("pids").length === 1)).toBe(true);
      const b = supervise(r, "b", "0", "run");
      expect(await Promise.race([b.exited, Bun.sleep(6_000).then(() => "late")])).toBe(0);   // waited its second for the lock, then left
      expect(r.lines("starts").length).toBe(1);
      const first = pidOf(r, "pids");
      process.kill(Number(pidOf(r, "a.pid")), "SIGKILL");
      expect(await until(async () => !(await alive(r, first)), 5_000)).toBe(true);           // nobody signalled it but the kernel
      expect(r.lines("terms")).toEqual(["term"]);
      await Bun.sleep(500);
      expect(r.lines("starts").length).toBe(1);                                                // and nothing restarts it by itself
      c = supervise(r, "c", "0", "run");
      expect(await until(() => r.lines("starts").length === 2)).toBe(true);
      expect(r.lines("double")).toEqual([]);
    } finally { a.kill(); c?.kill(); await cleanup(r, "a", "b", "c"); }
  }, 60_000);

  test.skipIf(!LINUX)("Linux: a part that outlives its killed supervisor (it ignores the TERM) keeps the lock, so no second copy starts beside it; the next supervisor ends it, then starts one", async () => {
    const r = rig({ SERVE_OLD_S: "2" });
    const a = supervise(r, "a", "0", "deaf");
    let b: ReturnType<typeof supervise> | null = null;
    try {
      expect(await until(() => r.lines("pids").length === 1)).toBe(true);
      await Bun.sleep(300);
      const old = pidOf(r, "pids");
      process.kill(Number(pidOf(r, "a.pid")), "SIGKILL");
      b = supervise(r, "b", "0", "run");
      await Bun.sleep(1_000);
      expect(await alive(r, old)).toBe(true);                             // still there, a second into the new supervisor's wait
      expect(r.lines("starts").length).toBe(1);                           // and no copy beside it
      expect(await until(() => r.lines("starts").length === 2, 10_000)).toBe(true);
      expect(await alive(r, old)).toBe(false);
      expect(r.lines("double")).toEqual([]);                              // the new copy saw no earlier one alive when it started
      expect(readFileSync(join(r.w, "b.log"), "utf8")).toContain(`ending process ${old}, left by an earlier copy`);
    } finally { a.kill(); b?.kill(); await cleanup(r, "a", "b"); }
  }, 60_000);

  test.skipIf(!LINUX)("Linux: a process the part left behind when it died holds the lock too: the restart waits, ends it, and only then starts the next copy", async () => {
    const r = rig();
    const a = supervise(r, "a", "0", "stray");
    try {
      expect(await until(() => r.lines("pids").length === 2)).toBe(true);
      const [part, stray] = r.lines("pids");
      process.kill(Number(part), "SIGKILL");
      expect(await until(() => r.lines("starts").length === 2, 10_000)).toBe(true);
      expect(r.lines("double")).toEqual([]);
      expect(await alive(r, stray)).toBe(false);
    } finally { a.kill(); await cleanup(r, "a"); }
  }, 60_000);

  // The run script's own lines (serve, served, serve_roll), under bashio's shell options, as a stand-in run script.
  const fn = (name: string) => { const m = new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}$|^${name}\\(\\) \\{.*\\}$`, "m").exec(RUN); if (!m) throw new Error(`the run script has no ${name}()`); return m[0]; };
  const runScript = (r: Rig, tag: string, tail: string) => {
    writeFileSync(join(r.w, `${tag}.sh`), `#!/bin/bash
set -o errexit -o errtrace -o nounset -o pipefail
echo $$ > "${r.d}/${tag}.pid"
OPT="${posix(OPT)}"
bashio::log.warning() { echo "$*" >> "${r.d}/${tag}.log"; }
SERVED=""
${fn("serve")}
${fn("served")}
${fn("serve_roll")}
svc_part() { ( serve part "the test part" 0 "${r.d}/part" run ) & }
served part
${tail}
`);
    return Bun.spawn([BASH!, join(r.w, `${tag}.sh`)], { env: r.env, stdout: "ignore", stderr: "ignore" });
  };

  test.skipIf(!LINUX)("Linux: the run script killed outright: its supervisors and parts end by themselves, and the next run script's start runs one copy, never two", async () => {
    const r = rig({ SERVE_SUP_S: "10" });
    const one = runScript(r, "one", "while true; do sleep 1; done");
    let two: ReturnType<typeof runScript> | null = null;
    try {
      expect(await until(() => r.lines("pids").length === 1)).toBe(true);
      await Bun.sleep(300);
      const first = pidOf(r, "pids");
      process.kill(Number(pidOf(r, "one.pid")), "SIGKILL");
      two = runScript(r, "two", "while true; do sleep 1; done");                               // s6 starts the run script again at once
      expect(await until(() => r.lines("starts").length === 2, 10_000)).toBe(true);
      expect(r.lines("double")).toEqual([]);
      expect(await alive(r, first)).toBe(false);
      expect(r.lines("terms")).toEqual(["term"]);
      await Bun.sleep(1_500);
      expect(r.lines("starts").length).toBe(2);
    } finally { one.kill(); two?.kill(); await cleanup(r, "one", "two"); }
  }, 60_000);

  test.skipIf(!LINUX)("Linux: the run script's roll call starts a killed supervisor again, and leaves a living one alone", async () => {
    const r = rig();
    const one = runScript(r, "one", "while true; do sleep 0.5; serve_roll; done");
    try {
      expect(await until(() => r.lines("pids").length === 1)).toBe(true);
      await Bun.sleep(2_000);                                                                   // four roll calls on a living supervisor
      expect(r.lines("starts").length).toBe(1);
      expect(r.lines("one.log")).toEqual([]);
      const sup = (await Bun.$`ps -o ppid= -p ${pidOf(r, "pids")}`.text()).trim();
      process.kill(Number(sup), "SIGKILL");
      expect(await until(() => r.lines("starts").length === 2, 10_000)).toBe(true);
      expect(r.lines("double")).toEqual([]);
      expect(r.lines("one.log").length).toBe(1);
      expect(r.lines("one.log")[0]).toContain("its supervisor is started again");
    } finally { one.kill(); await cleanup(r, "one"); }
  }, 60_000);

  test("the run script: every moved part ends its own subshell in serve, the roll call runs in each loop, and the timed upkeep no longer dies under errexit", () => {
    for (const s of ["record", "feed", "pcjobs", "review", "security", "probe"]) {
      const body = fn(`svc_${s}`);
      expect(body).toMatch(new RegExp(`\\n  serve ${s} "[a-zA-Z' ]+" 10 bun [^\\n]+\\n\\) &\\n\\}$`));
      expect(RUN).toContain(`}\nserved ${s}\n`);
    }
    expect(RUN).toContain(`svc_broker() { ( serve broker "Cain's Discord connection" 2 bun "$OPT/discord/broker-main.ts" ) & }\nif [ "$mode" = own ]; then served broker; fi`);
    expect(RUN).toContain('serve() { SERVE_PARENT=$$ exec setpriv --pdeathsig TERM "$OPT/serve.sh" "$@"; }');
    expect(RUN.match(/^ *serve_roll$/gm)!.length).toBe(2);                 // the main loop's top, and each pass while he runs
    expect(RUN).toContain('sleep "$wait"; wait="${C1_HELD_EVERY_S:-600}"; serve_roll');
    expect(RUN).toContain("roll_sleep 600");
    expect(RUN).toContain("roll_sleep 3600");
    expect(RUN).not.toMatch(/while true; do bun [^\n]*2>&1; sleep/);        // no loop left that errexit ends at the first error
    expect(RUN).toContain('bun "$OPT/discord/upkeep.ts" 2>&1 || true; sleep 60');
  });

  test.skipIf(!LINUX)("Linux: notice.sh has the alarm in plain words, and its tick takes it down only after an hour with no end and an hour of the App up", () => {
    const d = mkdtempSync(join(tmpdir(), "serve-notice-"));
    mkdirSync(join(d, "opt")); mkdirSync(join(d, "serve"));
    writeFileSync(join(d, "opt/alert.sh"), `#!/bin/bash\nprintf '%s\\n' "\${1//$'\\n'/ }" >> "${d}/sent"\n`, { mode: 0o755 });
    writeFileSync(join(d, "probed"), `${Math.floor(Date.now() / 1000)} x\n`);
    const now = Math.floor(Date.now() / 1000);
    const n = (boot: number, ...a: string[]) => Bun.spawnSync(["bash", join(OPT, "notice.sh"), ...a], { env: { ...process.env, NOTICE_OPT: join(d, "opt"), NOTICE_DATA: d,
      NOTICE_OPTIONS: join(d, "none.json"), NOTICE_PROBED: join(d, "probed"), NOTICE_SERVE_DIR: join(d, "serve"), NOTICE_BOOT: String(boot) } });
    const state = () => (existsSync(join(d, "c1/notice.d/service")) ? readFileSync(join(d, "c1/notice.d/service"), "utf8") : "");
    const sent = () => (existsSync(join(d, "sent")) ? readFileSync(join(d, "sent"), "utf8").trim().split("\n") : []);
    try {
      const text = n(now, "text", "service", "the record keeper").stdout.toString();
      expect(text).toContain("One of the App's own parts has stopped several times (the record keeper). The App starts it again by itself each time");
      expect(n(now, "tell", "service", "the record keeper").exitCode).toBe(0);
      expect(n(now, "tell", "service", "the record keeper").exitCode).toBe(0);
      expect(sent().filter((m) => m.includes("has stopped several times")).length).toBe(1);               // raised twice, said once
      const bad = join(d, "serve/record.bad");
      writeFileSync(bad, "");
      n(now - 7200, "tick");
      expect(state()).toContain("kind service");                                               // a stop within the hour: it stands
      Bun.spawnSync(["touch", "-d", "61 minutes ago", bad]);
      n(now - 600, "tick");
      expect(existsSync(bad)).toBe(false);                                                     // the old mark goes
      expect(state()).toContain("kind service");                                               // but the App is up only 10 minutes: it stands
      n(now - 7200, "tick");
      expect(state()).not.toContain("kind service");
      expect(sent().some((m) => m.includes("No part of Cain's App has stopped for an hour"))).toBe(true);
    } finally { rmSync(d, { recursive: true, force: true }); }
  }, 60_000);
});
