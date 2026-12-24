import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// serve.sh (Cain 0.35.5) run for real: real processes, real signals. Git Bash has no flock, setpriv or prlimit: stand-ins
// that always succeed take their place there, and the "Linux" tests (one copy, across kills) run on GitHub only.
const OPT = join(import.meta.dir, "../rootfs/opt/cain");
const RUN = readFileSync(join(import.meta.dir, "../rootfs/etc/services.d/cain/run"), "utf8").replace(/\r\n/g, "\n");
const LINUX = process.platform === "linux";
const BASH = Bun.which("bash")!;
if (process.env.CI && (!BASH || !LINUX)) throw new Error("serve.test.ts: CI runs these on Linux, with bash");
const posix = (p: string) => p.replace(/\\/g, "/").replace(/^([A-Za-z]):/, (_, d: string) => `/${d.toLowerCase()}`);
const UP = (p: string) => `kill -0 ${p} 2>/dev/null && ! grep -qs '^State:.*Z' /proc/${p}/status`;   // alive, and not just unreaped

type Rig = ReturnType<typeof rig>;
function rig(extra: Record<string, string> = {}) {
  const w = mkdtempSync(join(tmpdir(), "serve-")), d = posix(w);
  let path = process.env.PATH ?? "";
  if (!LINUX) {
    mkdirSync(join(w, "bin"));
    writeFileSync(join(w, "bin/flock"), "#!/bin/bash\nexit 0\n", { mode: 0o755 });
    writeFileSync(join(w, "bin/setpriv"), '#!/bin/bash\nshift 2\nexec "$@"\n', { mode: 0o755 });
    writeFileSync(join(w, "bin/prlimit"), '#!/bin/bash\nshift\nexec "$@"\n', { mode: 0o755 });
    path = `${join(w, "bin")};${path}`;
  }
  writeFileSync(join(w, "notice"), `#!/bin/bash\nrc="$(cat "${d}/notice.rc" 2>/dev/null || echo 0)"\necho "$*" >> "${d}/told"\necho "\${PART_KEY:-no key} \${HOME:-no home}" >> "${d}/seen"\n[ ! -e "${d}/notice.slow" ] || sleep 2\n[ ! -e "${d}/notice.hang" ] || { echo $$ >> "${d}/notice.pids"; exec sleep 30; }\nexit "$rc"\n`, { mode: 0o755 });
  // A part: notes any earlier copy alive at its start ("double"), its pid and its start, then does what $1 says.
  writeFileSync(join(w, "part"), `#!/bin/bash
for p in $(cat "${d}/pids" 2>/dev/null); do ${UP("$p")} && echo "$p" >> "${d}/double"; done
echo $$ >> "${d}/pids"; echo start >> "${d}/starts"
case "$1" in
  die) exit 1 ;;
  day) u="$(cut -d ' ' -f 1 "${d}/uptime")"; echo "$(( \${u%%.*} + 82800 )).00 0" > "${d}/uptime"; exit 1 ;;   # 23 hours, by the uptime it reads
  deaf) trap '' TERM ;;
  family) trap '' TERM; setsid bash -c 'echo $$ >> "${d}/pids"; while :; do sleep 0.2; done' & ;;
  *) trap 'echo term >> "${d}/terms"; exit 0' TERM ;;
esac
while true; do sleep 0.2 & wait $!; done
`, { mode: 0o755 });
  const env = { ...process.env, PATH: path, SERVE_DIR: `${d}/locks`, SERVE_NOTICE: `${d}/notice`, PART_KEY: "a key", HOME: d, SERVE_STOP_S: "1", SERVE_SUP_S: "1", ...extra } as Record<string, string>;
  const lines = (f: string) => (existsSync(join(w, f)) ? readFileSync(join(w, f), "utf8").trim().split("\n").filter(Boolean) : []);
  const sh = (c: string) => Bun.spawn([BASH, "-c", c], { env, stdout: "ignore", stderr: "ignore" }).exited;
  return { d, w, env, lines, sh };
}
// A supervisor: its pid in <tag>.pid, its words in <tag>.log.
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
async function cleanup(r: Rig, ...tags: string[]) {
  for (const p of [...tags.filter((t) => existsSync(join(r.w, `${t}.pid`))).map((t) => last(r, `${t}.pid`)), ...r.lines("pids"), ...r.lines("notice.pids")]) await r.sh(`kill -KILL ${p} 2>/dev/null; true`);
  rmSync(r.w, { recursive: true, force: true });
}

describe("serve.sh", () => {
  test("dies at once: told once at the third end in a row, the alarm tried again until kept, then a slower pace", async () => {
    const r = rig({ SERVE_SLOW_S: "2" });
    writeFileSync(join(r.w, "notice.rc"), "1\n");   // notice.sh can't keep the alarm yet
    const p = supervise(r, "a", "1", "die");
    try {
      expect(await until(() => r.lines("told").length >= 1)).toBe(true);
      expect(r.lines("starts").length).toBe(3);
      expect(r.lines("told")[0]).toBe("tell service the test part");
      expect(await until(() => r.lines("seen").length >= 1)).toBe(true);
      expect(r.lines("seen")[0]).toBe(`no key ${r.d}`);   // none of the part's keys, and what it needs
      writeFileSync(join(r.w, "notice.rc"), "0\n");
      expect(await until(() => r.lines("starts").length >= 6, 20_000)).toBe(true);
      expect(r.lines("told").length).toBe(2);
      expect(existsSync(join(r.w, "locks/part.bad"))).toBe(true);
      const log = readFileSync(join(r.w, "a.log"), "utf8");
      expect(log.match(/the alarm couldn't be kept yet/g)!.length).toBe(1);
      expect(log).toMatch(/3 in a row.*started again in 1 seconds/);
    } finally { p.kill(); await cleanup(r, "a"); }
  }, 60_000);

  test("long runs that keep ending are told by the window, at the fifth; the alarm taken down, the counts start over", async () => {
    const r = rig({ SERVE_OK_S: "0", SERVE_DAY_S: "0" });
    writeFileSync(join(r.w, "notice.slow"), "");   // still sending when the alarm is taken down: its answer is the old alarm's
    const p = supervise(r, "a", "1", "die");   // a second's wait: the mark is taken down while the supervisor waits
    try {
      expect(await until(() => r.lines("told").length >= 1)).toBe(true);
      const log = () => r.lines("a.log");
      const at = log().findIndex((l) => l.includes("5 in the last 4 hours"));
      expect(at).toBe(4);
      expect(log().slice(0, 5).every((l) => l.includes(", 1 in a row,"))).toBe(true);
      const before = r.lines("told").length;
      rmSync(join(r.w, "locks/part.bad"));
      expect(await until(() => r.lines("told").length > before)).toBe(true);
      const reset = log().findIndex((l, i) => i > at && l.includes(", 1 in the last 4 hours"));
      expect(log().slice(reset, reset + 5).map((l) => /(\d+) in the last/.exec(l)![1])).toEqual(["1", "2", "3", "4", "5"]);
      expect(r.lines("told").length).toBe(before + 1);
    } finally { p.kill(); await cleanup(r, "a"); }
  }, 60_000);

  test("a part that ends once a day after a long run: told once at the third, though never in a row nor in the window", async () => {
    const r = rig();
    writeFileSync(join(r.w, "uptime"), "1000.00 0\n");
    const p = supervise(r, "a", "0", "day", { SERVE_UPTIME: `${r.d}/uptime` });
    try {
      expect(await until(() => r.lines("starts").length >= 6)).toBe(true);
      const log = r.lines("a.log");
      expect(log[0]).toMatch(/after 82800 seconds, 1 in a row, 1 in the last 4 hours, 1 with no run of a day between;/);
      expect(log[2]).toMatch(/, 1 in a row, 1 in the last 4 hours, 3 with no run of a day between;/);
      expect(await until(() => r.lines("told").length >= 1)).toBe(true);
      await Bun.sleep(500);
      expect(r.lines("told")).toEqual(["tell service the test part"]);
      expect(existsSync(join(r.w, "locks/part.bad"))).toBe(true);
    } finally { p.kill(); await cleanup(r, "a"); }
  }, 60_000);

  test("an alarm send that hangs doesn't hold the restarts, and isn't sent twice while in flight", async () => {
    const r = rig({ SERVE_SLOW_S: "1" });
    writeFileSync(join(r.w, "notice.hang"), "");
    const p = supervise(r, "a", "1", "die");
    try {
      expect(await until(() => r.lines("notice.pids").length >= 1)).toBe(true);
      expect(await until(() => r.lines("starts").length >= 6, 10_000)).toBe(true);
      expect(r.lines("told").length).toBe(1);
    } finally { p.kill(); await cleanup(r, "a"); }
  }, 60_000);

  test("a TERM while an alarm send hangs stops at once, and leaves the send (not the part's) to finish", async () => {
    const r = rig({ SERVE_SLOW_S: "3" });
    writeFileSync(join(r.w, "notice.hang"), "");
    const p = supervise(r, "a", "3", "die");
    try {
      expect(await until(() => r.lines("notice.pids").length >= 1)).toBe(true);
      const t0 = Date.now();
      await r.sh(`kill -TERM ${last(r, "a.pid")}`);
      expect(await ended(p)).toBe(0);
      expect(Date.now() - t0).toBeLessThan(2_500);
      expect(await alive(r, last(r, "notice.pids"))).toBe(true);
      expect(r.lines("starts").length).toBe(3);
    } finally { p.kill(); await cleanup(r, "a"); }
  }, 60_000);

  test("a TERM stops the part for good, even one that ignores it or a restart wait; a supervisor whose run script is gone leaves", async () => {
    for (const how of ["run", "deaf", "die"]) {
      const r = rig();
      const p = supervise(r, "a", how === "die" ? "30" : "0", how);
      try {
        expect(await until(() => (how === "die" ? r.lines("a.log").length : r.lines("pids").length) === 1)).toBe(true);
        await Bun.sleep(300);
        const part = last(r, "pids"), t0 = Date.now();
        await r.sh(`kill -TERM ${last(r, "a.pid")}`);
        expect(await ended(p)).toBe(0);
        expect(Date.now() - t0).toBeLessThan(6_000);
        expect(await until(async () => !(await alive(r, part)), 3_000)).toBe(true);
        if (how === "run") expect(r.lines("terms")).toEqual(["term"]);
        await Bun.sleep(500);
        expect(r.lines("starts").length).toBe(1);
        expect(r.lines("told")).toEqual([]);
      } finally { p.kill(); await cleanup(r, "a"); }
    }
    const r = rig(), p = supervise(r, "a", "0", "run", { SERVE_PARENT: "999999999" });
    try { expect([await ended(p), r.lines("starts")]).toEqual([0, []]); } finally { p.kill(); await cleanup(r, "a"); }
  }, 90_000);

  test.skipIf(!LINUX)("Linux: a second supervisor leaves; the first killed, its part gets the kernel's TERM and the next runs one copy", async () => {
    const r = rig();
    const a = supervise(r, "a", "0", "run");
    try {
      expect(await until(() => r.lines("pids").length === 1)).toBe(true);
      expect(await ended(supervise(r, "b", "0", "run"))).toBe(0);
      expect(readFileSync(join(r.w, "b.log"), "utf8")).toContain("another supervisor of it holds its lock: this one leaves");
      expect(r.lines("starts").length).toBe(1);
      kill9(last(r, "a.pid"));
      expect(await until(async () => !(await alive(r, last(r, "pids"))), 5_000)).toBe(true);
      expect(r.lines("terms")).toEqual(["term"]);
      supervise(r, "c", "0", "run");
      expect(await until(() => r.lines("starts").length === 2)).toBe(true);
      expect(r.lines("double")).toEqual([]);
    } finally { a.kill(); await cleanup(r, "a", "b", "c"); }
  }, 60_000);

  test.skipIf(!LINUX)("Linux: a TERM to a second supervisor still waiting for the lock ends it at once, and the first one's part runs on", async () => {
    const r = rig({ SERVE_SUP_S: "10" });
    const a = supervise(r, "a", "0", "run");
    try {
      expect(await until(() => r.lines("pids").length === 1)).toBe(true);
      const b = supervise(r, "b", "0", "run");
      expect(await until(() => existsSync(join(r.w, "b.pid")))).toBe(true);
      await Bun.sleep(700);
      const t0 = Date.now();
      await r.sh(`kill -TERM ${last(r, "b.pid")}`);
      expect(await ended(b)).toBe(0);
      expect(Date.now() - t0).toBeLessThan(2_000);
      await Bun.sleep(1_500);
      expect([await alive(r, last(r, "pids")), r.lines("terms"), r.lines("starts").length]).toEqual([true, [], 1]);
    } finally { a.kill(); await cleanup(r, "a", "b"); }
  }, 60_000);

  test.skipIf(!LINUX)("Linux: a lock that can't be taken (not another's) is said, exit 1, and nothing starts", async () => {
    const r = rig();
    mkdirSync(join(r.w, "bin"));
    writeFileSync(join(r.w, "bin/flock"), "#!/bin/bash\nexit 66\n", { mode: 0o755 });
    const p = supervise(r, "a", "0", "run", { PATH: `${r.d}/bin:${r.env.PATH}` });
    try {
      expect(await ended(p)).toBe(1);
      expect(readFileSync(join(r.w, "a.log"), "utf8")).toContain("its lock in " + r.d + "/locks couldn't be taken (flock exit 66), so it isn't started");
      expect(r.lines("starts")).toEqual([]);
    } finally { p.kill(); await cleanup(r, "a"); }
  }, 30_000);

  test.skipIf(!LINUX)("Linux: a start cut off before the part has its mark and death signal never runs the part", async () => {
    const r = rig();
    mkdirSync(join(r.w, "bin"));
    const real = Bun.which("prlimit")!;
    writeFileSync(join(r.w, "bin/prlimit"), `#!/bin/bash\necho $$ > "${r.d}/launching"\nsleep 1\nexec "${real}" "$@"\n`, { mode: 0o755 });
    supervise(r, "a", "0", "run", { PATH: `${r.d}/bin:${r.env.PATH}` });
    try {
      expect(await until(() => existsSync(join(r.w, "launching")))).toBe(true);
      kill9(last(r, "a.pid"));
      await Bun.sleep(2_500);
      expect(r.lines("starts")).toEqual([]);
    } finally { await cleanup(r, "a"); }
  }, 30_000);

  test.skipIf(!LINUX)("Linux: a part and its child in a session of its own, both deaf to TERM: ended before the next copy, after a crash and by the next supervisor", async () => {
    const r = rig({ SERVE_STOP_S: "3" });
    const a = supervise(r, "a", "0", "family");
    const up = async (p: string[]) => (await Promise.all(p.map((x) => alive(r, x)))).filter(Boolean).length;
    try {
      expect(await until(() => r.lines("pids").length === 2)).toBe(true);
      await Bun.sleep(300);
      kill9(r.lines("pids")[0]);   // the part itself: it notes its pid before it starts its child
      expect(await until(() => r.lines("pids").length === 4, 10_000)).toBe(true);
      expect([await up(r.lines("pids").slice(0, 2)), r.lines("double")]).toEqual([0, []]);
      kill9(last(r, "a.pid"));
      supervise(r, "b", "0", "run");
      await Bun.sleep(1_000);
      expect([await up(r.lines("pids").slice(2, 4)), r.lines("starts").length]).toEqual([2, 2]);
      expect(await until(() => r.lines("starts").length === 3, 10_000)).toBe(true);
      expect([await up(r.lines("pids").slice(0, 4)), r.lines("double")]).toEqual([0, []]);
      expect(readFileSync(join(r.w, "b.log"), "utf8")).toContain("ending what an earlier copy left running");
    } finally { a.kill(); await cleanup(r, "a", "b"); }
  }, 60_000);

  // A stand-in run script: the real serve, served and serve_roll, under bashio's shell options.
  const fn = (name: string) => { const m = new RegExp(`^${name}\\(\\) \\{.*\\}$|^${name}\\(\\) \\{[\\s\\S]*?^\\}$`, "m").exec(RUN); if (!m) throw new Error(`the run script has no ${name}()`); return m[0]; };
  const runScript = (r: Rig, tag: string, loop: string) => {
    writeFileSync(join(r.w, `${tag}.sh`), `#!/bin/bash
set -o errexit -o errtrace -o nounset -o pipefail
echo $$ > "${r.d}/${tag}.pid"
OPT="${posix(OPT)}"
bashio::log.warning() { echo "$*" >> "${r.d}/${tag}.log"; }
${/^declare -A SERVED.*$/m.exec(RUN)![0]}
${fn("serve")}
${fn("served")}
${fn("serve_roll")}
svc_part() { ( sleep 1; serve part "the test part" 0 "${r.d}/part" run ) & }   # a second of its own first, as when the options are read
served part
while true; do ${loop}; done
`);
    return Bun.spawn([BASH, join(r.w, `${tag}.sh`)], { env: r.env, stdout: "ignore", stderr: "ignore" });
  };

  test.skipIf(!LINUX)("Linux: the run script killed outright: its supervisor and part end, and the next run script runs one copy", async () => {
    const r = rig({ SERVE_SUP_S: "10" });
    const one = runScript(r, "one", "sleep 1");
    try {
      expect(await until(() => r.lines("pids").length === 1)).toBe(true);
      await Bun.sleep(300);
      const first = last(r, "pids");
      kill9(last(r, "one.pid"));
      runScript(r, "two", "sleep 1");
      expect(await until(() => r.lines("starts").length === 2, 10_000)).toBe(true);
      expect([await alive(r, first), r.lines("double"), r.lines("terms")]).toEqual([false, [], ["term"]]);
      await Bun.sleep(1_500);
      expect(r.lines("starts").length).toBe(2);
    } finally { one.kill(); await cleanup(r, "one", "two"); }
  }, 60_000);

  test.skipIf(!LINUX)("Linux: the roll call is silent through a normal start, leaves a living supervisor alone and starts a killed one again", async () => {
    const r = rig();
    const one = runScript(r, "one", "serve_roll; sleep 0.2");
    try {
      expect(await until(() => r.lines("pids").length === 1)).toBe(true);
      await Bun.sleep(2_000);
      expect([r.lines("starts").length, r.lines("one.log")]).toEqual([1, []]);
      kill9((await Bun.$`ps -o ppid= -p ${last(r, "pids")}`.text()).trim());
      expect(await until(() => r.lines("starts").length === 2, 10_000)).toBe(true);
      expect(r.lines("double")).toEqual([]);
      expect(r.lines("one.log").join("\n")).toContain("its supervisor is started again");
    } finally { one.kill(); await cleanup(r, "one"); }
  }, 60_000);

  test("the roll call: silent while a part's process is there, lock or no lock; once it is gone, it is started again, and said", async () => {
    const r = rig();   // the lock is free all along: here the stand-in flock, on Linux no one takes it
    mkdirSync(join(r.w, "locks"));
    writeFileSync(join(r.w, "roll.sh"), `set -euo pipefail
bashio::log.warning() { echo "$*" >> "${r.d}/said"; }
${["served", "serve_roll"].map(fn).join("\n")}
declare -A SERVED=()
svc_part() { sleep 2 & echo start >> "${r.d}/starts"; }
serve_roll
served part
for i in 1 2 3; do serve_roll; done
cp "${r.d}/starts" "${r.d}/first"; [ ! -e "${r.d}/said" ]
wait "\${SERVED[part]}"; serve_roll; serve_roll
`);
    try {
      expect(await r.sh(`bash "${r.d}/roll.sh"`)).toBe(0);
      expect([r.lines("first").length, r.lines("starts").length]).toEqual([1, 2]);
      expect(r.lines("said")).toEqual(["Nothing was supervising the App's part part: its supervisor is started again"]);
    } finally { await cleanup(r); }
  }, 30_000);

  test("no two parts share a mark", () => {
    const names = [...RUN.matchAll(/^  serve (\w+) "|\( serve (\w+) "/gm)].map((m) => m[1] ?? m[2]);
    expect(names.length).toBe(7);
    const line = /^mark=.*$/m.exec(readFileSync(join(OPT, "serve.sh"), "utf8"))![0];
    const p = Bun.spawnSync([BASH, "-c", names.map((n) => `name=${n}; ${line.replace(/\s+#.*$/, "")}; echo $mark`).join("; ")]);
    const marks = p.stdout.toString().trim().split("\n").map(Number);
    expect(new Set(marks).size).toBe(7);
    expect(marks.every((m) => m >= 10_000 && m < 60_000)).toBe(true);
  });

  test("the run script: each moved part ends its subshell in serve, and the roll call runs in its loops", () => {
    for (const s of ["record", "feed", "pcjobs", "review", "security", "probe"]) expect(fn(`svc_${s}`) + `\nserved ${s}\n`).toMatch(new RegExp(`\\n  serve ${s} "[a-z A-Z]+" 10 bun [^\\n]+\\n\\) &\\n\\}\\nserved ${s}\\n$`));
    for (const l of ['if [ "$mode" = own ]; then served broker; fi', '\nserve_roll\n', '\n  serve_roll\n', '"; serve_roll\n', "roll_sleep 600", "roll_sleep 3600"]) expect(RUN).toContain(l);
    expect(RUN).not.toMatch(/while true; do bun [^\n]*2>&1; sleep/);
  });

  test.skipIf(!LINUX)("Linux: notice.sh says the alarm once; its tick clears it after an hour with no end and of the App up", () => {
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
      expect(sent("has stopped several times")).toBe(1);
      writeFileSync(bad, "");
      n(now - 7200, "tick");
      expect(state()).toContain("kind service");
      Bun.spawnSync(["touch", "-d", "61 minutes ago", bad]);
      n(now - 600, "tick");
      expect([existsSync(bad), state().includes("kind service")]).toEqual([false, true]);
      n(now - 7200, "tick");
      expect(state()).not.toContain("kind service");
      expect(sent("No part of Cain's App has stopped for an hour")).toBe(1);
    } finally { rmSync(d, { recursive: true, force: true }); }
  }, 60_000);
});
