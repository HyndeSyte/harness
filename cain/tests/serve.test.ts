import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// serve.sh, the supervisor of one long-running part of the App (Cain 0.35.5), run for real: real processes, real
// signals. Counting, the alarm and the stop run everywhere; on Windows (no flock, no setpriv in Git Bash) stand-ins
// that always succeed take their place, so the "Linux" tests (one copy only, across kills) run on GitHub only,
// and again in the image (tests/image/in.sh serve).
const OPT = join(import.meta.dir, "../rootfs/opt/cain");
const RUN = readFileSync(join(import.meta.dir, "../rootfs/etc/services.d/cain/run"), "utf8").replace(/\r\n/g, "\n");
const LINUX = process.platform === "linux";
const BASH = Bun.which("bash")!;
if (process.env.CI && (!BASH || !LINUX)) throw new Error("serve.test.ts: CI runs these on Linux, with bash");
const posix = (p: string) => p.replace(/\\/g, "/").replace(/^([A-Za-z]):/, (_, d: string) => `/${d.toLowerCase()}`);
const UP = (p: string) => `kill -0 ${p} 2>/dev/null && ! grep -qs '^State:.*Z' /proc/${p}/status`;   // alive, and not just unreaped

type Rig = { d: string; w: string; env: Record<string, string>; lines: (f: string) => string[]; sh: (c: string) => Promise<number> };
function rig(extra: Record<string, string> = {}): Rig {
  const w = mkdtempSync(join(tmpdir(), "serve-")), d = posix(w);
  let path = process.env.PATH ?? "";
  if (!LINUX) {
    mkdirSync(join(w, "bin"));
    writeFileSync(join(w, "bin/flock"), "#!/bin/bash\nexit 0\n", { mode: 0o755 });
    writeFileSync(join(w, "bin/setpriv"), '#!/bin/bash\nshift 2\nexec "$@"\n', { mode: 0o755 });
    path = `${join(w, "bin")};${path}`;
  }
  // notice.sh's stand-in: notes each call, answers what notice.rc says.
  writeFileSync(join(w, "notice"), `#!/bin/bash\nrc="$(cat "${d}/notice.rc" 2>/dev/null || echo 0)"\necho "$*" >> "${d}/told"\nexit "$rc"\n`, { mode: 0o755 });
  // A part: notes any earlier copy alive at its start ("double"), its pid and its start, then does what $1 says.
  writeFileSync(join(w, "part"), `#!/bin/bash
for p in $(cat "${d}/pids" 2>/dev/null); do ${UP("$p")} && echo "$p" >> "${d}/double"; done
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
  const sh = (c: string) => Bun.spawn([BASH, "-c", c], { env, stdout: "ignore", stderr: "ignore" }).exited;
  return { d, w, env, lines, sh };
}
// A supervisor as its own process: its pid in <tag>.pid, its words in <tag>.log.
const supervise = (r: Rig, tag: string, delay: string, how: string, env: Record<string, string> = {}) =>
  Bun.spawn([BASH, "-c", `echo $$ > "${r.d}/${tag}.pid"; exec bash "${posix(join(OPT, "serve.sh"))}" part "the test part" ${delay} "${r.d}/part" ${how} > "${r.d}/${tag}.log" 2>&1`], { env: { ...r.env, ...env }, stdout: "ignore", stderr: "ignore" });
async function until(what: () => boolean | Promise<boolean>, ms = 15_000): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(50)) if (await what()) return true;
  return false;
}
const last = (r: Rig, f: string) => r.lines(f).at(-1)!;
const alive = async (r: Rig, pid: string) => (await r.sh(UP(pid))) === 0;
const ended = (p: { exited: Promise<number> }) => Promise.race([p.exited, Bun.sleep(8_000).then(() => "late")]);
const kill9 = (pid: string) => process.kill(Number(pid), "SIGKILL");
async function cleanup(r: Rig, ...tags: string[]) {   // the supervisors and run scripts first, so nothing is restarted
  for (const p of [...tags.filter((t) => existsSync(join(r.w, `${t}.pid`))).map((t) => last(r, `${t}.pid`)), ...r.lines("pids")]) await r.sh(`kill -KILL ${p} 2>/dev/null; true`);
  rmSync(r.w, { recursive: true, force: true });
}

describe("serve.sh: one supervisor per part", () => {
  test("dies at once: restarted each time, told once at the third end in a row, the alarm tried again until kept, then a slower pace", async () => {
    const r = rig({ SERVE_SLOW_S: "2" });
    writeFileSync(join(r.w, "notice.rc"), "1\n");   // notice.sh can't keep the alarm yet (a full disk, a busy lock)
    const p = supervise(r, "a", "1", "die");
    try {
      expect(await until(() => r.lines("told").length >= 1)).toBe(true);
      expect(r.lines("starts").length).toBe(3);
      expect(r.lines("told")[0]).toBe("tell service the test part");
      writeFileSync(join(r.w, "notice.rc"), "0\n");
      expect(await until(() => r.lines("starts").length >= 6, 20_000)).toBe(true);
      expect(r.lines("told").length).toBe(2);   // the raise that failed, once more, then never again
      expect(existsSync(join(r.w, "locks/part.bad"))).toBe(true);
      const log = readFileSync(join(r.w, "a.log"), "utf8");
      expect(log).toContain("[cain] the test part: ended (exit 1)");
      expect(log.match(/the alarm couldn't be kept yet/g)!.length).toBe(1);
      expect(log).toMatch(/3 in a row.*started again in 1 seconds/);
      expect(log).toMatch(/4 in a row.*started again in 2 seconds/);
      expect(log).toMatch(/5 in a row.*started again in 2 seconds/);
    } finally { p.kill(); await cleanup(r, "a"); }
  }, 60_000);

  test("ends never in a row (every run counts as long) are told by the window, at the fifth; the alarm taken down, the counts start over", async () => {
    const r = rig({ SERVE_OK_S: "0" });
    const p = supervise(r, "a", "0", "die");
    try {
      expect(await until(() => r.lines("told").length >= 1)).toBe(true);
      const log = () => r.lines("a.log");
      const at = log().findIndex((l) => l.includes("5 in the last 4 hours"));
      expect(at).toBe(4);
      expect(log().slice(0, 5).every((l) => l.includes(", 1 in a row,"))).toBe(true);
      const before = r.lines("told").length;
      rmSync(join(r.w, "locks/part.bad"));   // as notice.sh's tick does
      expect(await until(() => r.lines("told").length > before)).toBe(true);
      const reset = log().findIndex((l, i) => i > at && l.includes(", 1 in the last 4 hours"));
      expect(reset).toBeGreaterThan(at);
      expect(log().slice(reset, reset + 5).map((l) => /(\d+) in the last/.exec(l)![1])).toEqual(["1", "2", "3", "4", "5"]);
      expect(r.lines("told").length).toBe(before + 1);
    } finally { p.kill(); await cleanup(r, "a"); }
  }, 60_000);

  test("a TERM stops the part and nothing starts it again; one that ignores the TERM is killed at the limit; a TERM in the wait before a restart starts nothing", async () => {
    for (const how of ["run", "deaf", "die"]) {
      const r = rig();
      const p = supervise(r, "a", how === "die" ? "30" : "0", how);
      try {
        expect(await until(() => (how === "die" ? r.lines("a.log").length : r.lines("pids").length) === 1)).toBe(true);
        await Bun.sleep(300);
        const part = last(r, "pids"), t0 = Date.now();
        await r.sh(`kill -TERM ${last(r, "a.pid")}`);
        expect(await ended(p)).toBe(0);
        expect(Date.now() - t0).toBeLessThan(6_000);   // the deaf one too: 1 second here, 5 shipped, inside s6's stop time
        expect(await until(async () => !(await alive(r, part)), 3_000)).toBe(true);
        if (how === "run") expect(r.lines("terms")).toEqual(["term"]);
        await Bun.sleep(500);
        expect(r.lines("starts").length).toBe(1);
        expect(r.lines("told")).toEqual([]);
      } finally { p.kill(); await cleanup(r, "a"); }
    }
  }, 90_000);

  test("started by a run script that is already gone, it leaves and starts nothing", async () => {
    const r = rig();
    const p = supervise(r, "a", "0", "run", { SERVE_PARENT: "999999999" });
    try {
      expect(await ended(p)).toBe(0);
      expect(r.lines("starts")).toEqual([]);
    } finally { p.kill(); await cleanup(r, "a"); }
  }, 20_000);

  test.skipIf(!LINUX)("Linux: a second supervisor starts nothing and leaves; the first killed outright, its part gets the kernel's TERM, and the next runs one copy", async () => {
    const r = rig();
    const a = supervise(r, "a", "0", "run");
    try {
      expect(await until(() => r.lines("pids").length === 1)).toBe(true);
      expect(await ended(supervise(r, "b", "0", "run"))).toBe(0);   // waited its second for the lock, then left
      expect(r.lines("starts").length).toBe(1);
      kill9(last(r, "a.pid"));
      expect(await until(async () => !(await alive(r, last(r, "pids"))), 5_000)).toBe(true);   // only the kernel signalled it
      expect(r.lines("terms")).toEqual(["term"]);
      supervise(r, "c", "0", "run");
      expect(await until(() => r.lines("starts").length === 2)).toBe(true);
      expect(r.lines("double")).toEqual([]);
    } finally { a.kill(); await cleanup(r, "a", "b", "c"); }
  }, 60_000);

  test.skipIf(!LINUX)("Linux: a part that outlives its killed supervisor (it ignores the TERM) keeps the lock: no copy starts beside it; the next supervisor ends it, then starts one", async () => {
    const r = rig({ SERVE_OLD_S: "2" });
    const a = supervise(r, "a", "0", "deaf");
    try {
      expect(await until(() => r.lines("pids").length === 1)).toBe(true);
      await Bun.sleep(300);
      const old = last(r, "pids");
      kill9(last(r, "a.pid"));
      supervise(r, "b", "0", "run");
      await Bun.sleep(1_000);
      expect([await alive(r, old), r.lines("starts").length]).toEqual([true, 1]);   // a second into the new one's wait
      expect(await until(() => r.lines("starts").length === 2, 10_000)).toBe(true);
      expect([await alive(r, old), r.lines("double")]).toEqual([false, []]);
      expect(readFileSync(join(r.w, "b.log"), "utf8")).toContain(`ending process ${old}, left by an earlier copy`);
    } finally { a.kill(); await cleanup(r, "a", "b"); }
  }, 60_000);

  test.skipIf(!LINUX)("Linux: a process the part left behind when it died holds the lock too: it is ended before the next copy starts", async () => {
    const r = rig();
    const a = supervise(r, "a", "0", "stray");
    try {
      expect(await until(() => r.lines("pids").length === 2)).toBe(true);
      const [part, stray] = r.lines("pids");
      kill9(part);
      expect(await until(() => r.lines("starts").length === 2, 10_000)).toBe(true);
      expect([await alive(r, stray), r.lines("double")]).toEqual([false, []]);
    } finally { a.kill(); await cleanup(r, "a"); }
  }, 60_000);

  // The run script's own lines (serve, served, serve_roll) under bashio's shell options, as a stand-in run script.
  const fn = (name: string) => { const m = new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}$|^${name}\\(\\) \\{.*\\}$`, "m").exec(RUN); if (!m) throw new Error(`the run script has no ${name}()`); return m[0]; };
  const runScript = (r: Rig, tag: string, loop: string) => {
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
while true; do ${loop}; done
`);
    return Bun.spawn([BASH, join(r.w, `${tag}.sh`)], { env: r.env, stdout: "ignore", stderr: "ignore" });
  };

  test.skipIf(!LINUX)("Linux: the run script killed outright: its supervisor and part end by themselves, and the next run script runs one copy, never two", async () => {
    const r = rig({ SERVE_SUP_S: "10" });
    const one = runScript(r, "one", "sleep 1");
    try {
      expect(await until(() => r.lines("pids").length === 1)).toBe(true);
      await Bun.sleep(300);
      const first = last(r, "pids");
      kill9(last(r, "one.pid"));
      runScript(r, "two", "sleep 1");   // as s6 starts the run script again at once
      expect(await until(() => r.lines("starts").length === 2, 10_000)).toBe(true);
      expect([await alive(r, first), r.lines("double"), r.lines("terms")]).toEqual([false, [], ["term"]]);
      await Bun.sleep(1_500);
      expect(r.lines("starts").length).toBe(2);
    } finally { one.kill(); await cleanup(r, "one", "two"); }
  }, 60_000);

  test.skipIf(!LINUX)("Linux: the run script's roll call starts a killed supervisor again, and leaves a living one alone", async () => {
    const r = rig();
    const one = runScript(r, "one", "sleep 0.5; serve_roll");
    try {
      expect(await until(() => r.lines("pids").length === 1)).toBe(true);
      await Bun.sleep(2_000);   // four roll calls on a living supervisor
      expect([r.lines("starts").length, r.lines("one.log")]).toEqual([1, []]);
      kill9((await Bun.$`ps -o ppid= -p ${last(r, "pids")}`.text()).trim());
      expect(await until(() => r.lines("starts").length === 2, 10_000)).toBe(true);
      expect(r.lines("double")).toEqual([]);
      expect(r.lines("one.log").join("\n")).toContain("its supervisor is started again");
    } finally { one.kill(); await cleanup(r, "one"); }
  }, 60_000);

  test("the run script: each moved part's subshell ends in serve, the roll call runs in its loops, and no loop is left that errexit ends at the first error", () => {
    for (const s of ["record", "feed", "pcjobs", "review", "security", "probe"]) {
      expect(fn(`svc_${s}`)).toMatch(new RegExp(`\\n  serve ${s} "[a-zA-Z' ]+" 10 bun [^\\n]+\\n\\) &\\n\\}$`));
      expect(RUN).toContain(`}\nserved ${s}\n`);
    }
    expect(RUN).toContain(`svc_broker() { ( serve broker "Cain's Discord connection" 2 bun "$OPT/discord/broker-main.ts" ) & }\nif [ "$mode" = own ]; then served broker; fi`);
    expect(RUN.match(/^ *serve_roll$/gm)!.length).toBe(2);   // the main loop's top, and each pass while he runs
    for (const l of ['wait="${C1_HELD_EVERY_S:-600}"; serve_roll', "roll_sleep 600", "roll_sleep 3600", 'upkeep.ts" 2>&1 || true; sleep 60']) expect(RUN).toContain(l);
    expect(RUN).not.toMatch(/while true; do bun [^\n]*2>&1; sleep/);
  });

  test.skipIf(!LINUX)("Linux: notice.sh says the alarm in plain words, once, and its tick takes it down only after an hour with no end and an hour of the App up", () => {
    const d = mkdtempSync(join(tmpdir(), "serve-notice-"));
    mkdirSync(join(d, "opt")); mkdirSync(join(d, "serve"));
    writeFileSync(join(d, "opt/alert.sh"), `#!/bin/bash\nprintf '%s\\n' "\${1//$'\\n'/ }" >> "${d}/sent"\n`, { mode: 0o755 });
    const now = Math.floor(Date.now() / 1000), bad = join(d, "serve/record.bad");
    writeFileSync(join(d, "probed"), `${now} x\n`);
    const n = (boot: number, ...a: string[]) => Bun.spawnSync(["bash", join(OPT, "notice.sh"), ...a], { env: { ...process.env, NOTICE_OPT: join(d, "opt"), NOTICE_DATA: d,
      NOTICE_OPTIONS: join(d, "none.json"), NOTICE_PROBED: join(d, "probed"), NOTICE_SERVE_DIR: join(d, "serve"), NOTICE_BOOT: String(boot) } });
    const state = () => (existsSync(join(d, "c1/notice.d/service")) ? readFileSync(join(d, "c1/notice.d/service"), "utf8") : "");
    const sent = (words: string) => (existsSync(join(d, "sent")) ? readFileSync(join(d, "sent"), "utf8").split("\n").filter((m) => m.includes(words)).length : 0);
    try {
      expect(n(now, "text", "service", "the record keeper").stdout.toString()).toContain("One of the App's own parts has stopped several times (the record keeper). The App starts it again by itself each time");
      expect([n(now, "tell", "service", "the record keeper").exitCode, n(now, "tell", "service", "the record keeper").exitCode]).toEqual([0, 0]);
      expect(sent("has stopped several times")).toBe(1);   // raised twice, said once
      writeFileSync(bad, "");
      n(now - 7200, "tick");
      expect(state()).toContain("kind service");   // an end within the hour: it stands
      Bun.spawnSync(["touch", "-d", "61 minutes ago", bad]);
      n(now - 600, "tick");
      expect([existsSync(bad), state().includes("kind service")]).toEqual([false, true]);   // the old mark goes; the App is up only 10 minutes
      n(now - 7200, "tick");
      expect(state()).not.toContain("kind service");
      expect(sent("No part of Cain's App has stopped for an hour")).toBe(1);
    } finally { rmSync(d, { recursive: true, force: true }); }
  }, 60_000);
});
