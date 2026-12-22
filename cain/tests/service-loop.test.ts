// The run script's service_loop (rootfs/etc/services.d/cain/run), PR 320 rounds 1 and 2: a service that ends 5 times
// within an hour backs off and is told once (a failed notice tried again), a wait that can't be had never spins, a heartbeat service in a crash loop sends no outside
// ping, and a restart of the run script leaves one copy of each service. Each test runs the function as the script has
// it, in bash under errexit, with stand-ins for bun and bashio.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CAIN = join(import.meta.dir, "..");
const RUN = readFileSync(join(CAIN, "rootfs/etc/services.d/cain/run"), "utf8").replace(/\r\n/g, "\n");
const FN = /^service_loop\(\) \{[\s\S]*?^\}$/m.exec(RUN)![0];
const SVC_STOP = /^svc_pids=""\n(?:.*\n)*?svc_stop\(\) \{.*\}$/m.exec(RUN)![0];
const fresh = () => mkdtempSync(join(tmpdir(), "svcloop-")).replace(/\\/g, "/");
const lines = (f: string) => (existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").filter(Boolean) : []);
const head = (dir: string, more = "") => `#!/bin/bash
set -o errexit -o errtrace -o nounset -o pipefail
bashio::log.warning() { echo "warn $*" >> "${dir}/log"; }
bashio::log.error() { echo "error $*" >> "${dir}/log"; }
relay() { echo "$1" >> "${dir}/relays"; }
${more}
${FN}
`;
async function bash(script: string, ms = 20_000) {
  const p = Bun.spawn(["bash", "-c", script], { stdout: "pipe", stderr: "pipe", timeout: ms });
  const [code, out, err] = await Promise.all([p.exited, new Response(p.stdout).text(), new Response(p.stderr).text()]);
  return { code, out, err };
}

describe("service_loop", () => {
  test("a service that ends 5 times within an hour backs off, doubling to 15 minutes, and Cain hears once until a run of over an hour", async () => {
    const dir = fresh();
    // Its 7th start lasts over an hour (the stand-in wait adds 3601 seconds to SECONDS); every other start fails at once.
    writeFileSync(join(dir, "svc"), `#!/bin/bash\nn=$(( $(cat "${dir}/n" 2>/dev/null || echo 0) + 1 )); echo $n > "${dir}/n"\n[ $n -ne 7 ] || touch "${dir}/long"\nexit 3\n`, { mode: 0o755 });
    const { code, err } = await bash(head(dir, `
wait() { local r=0; builtin wait "$@" || r=$?; if [ "$fin" = "$child" ] && [ -e "${dir}/long" ]; then rm -f "${dir}/long"; SECONDS=$(( SECONDS + 3601 )); fi; return $r; }
sleep() { SECONDS=$(( SECONDS + $1 )); echo "$1" >> "${dir}/waits"; [ "$(wc -l < "${dir}/waits")" -lt 20 ] || exit 0; }`) + `service_loop "test service" 10 "${dir}/svc"\n`);
    expect([code, err]).toEqual([0, ""]);
    // 1 to 4: its own pause; 5 and 6: doubled; 7 ran over an hour: a fresh count; 7 to 10: its pause; then doubling to the cap.
    expect(lines(join(dir, "waits")).map(Number)).toEqual([10, 10, 10, 10, 20, 40, 10, 10, 10, 10, 20, 40, 80, 160, 320, 640, 900, 900, 900, 900]);
    const relays = lines(join(dir, "relays"));
    expect(relays).toHaveLength(2);                                   // once at the 5th end, again only after the long run
    expect(relays[0]).toContain("The Cain App's test service keeps ending (5 times within an hour, last exit 3)");
    expect(relays.join("\n")).not.toContain(dir);
    expect(lines(join(dir, "log"))[4]).toBe("warn Cain's test service ended (exit 3): starting it again in 20 seconds");
  }, 30_000);

  test("PR 320 round 2: a watch that crashes about 65 seconds after every start (past its first ping's wait) backs off, told once", async () => {
    const dir = fresh();
    const { code, err } = await bash(head(dir, `
wait() { local r=0; builtin wait "$@" || r=$?; [ "$fin" != "$child" ] || SECONDS=$(( SECONDS + 65 )); return $r; }
sleep() { SECONDS=$(( SECONDS + $1 )); echo "$1" >> "${dir}/waits"; [ "$(wc -l < "${dir}/waits")" -lt 14 ] || exit 0; }`) + `service_loop "security watch" 10 sh -c 'exit 1'\n`);
    expect([code, err]).toEqual([0, ""]);
    expect(lines(join(dir, "waits")).map(Number)).toEqual([10, 10, 10, 10, 20, 40, 80, 160, 320, 640, 900, 900, 900, 900]);
    expect(lines(join(dir, "relays"))).toEqual(["The Cain App's security watch keeps ending (5 times within an hour, last exit 1), so it is started again less often, up to every 15 minutes. Log it as a Build item (necessary fix)."]);
  }, 30_000);

  test("PR 320 round 2: a notice the relay couldn't take is said in the log and sent at the next end: one delivered", async () => {
    const dir = fresh();
    const { code } = await bash(head(dir, `
relay() { [ -e "${dir}/failed" ] || { touch "${dir}/failed"; return 1; }; echo "$1" >> "${dir}/relays"; }
sleep() { SECONDS=$(( SECONDS + $1 )); echo "$1" >> "${dir}/waits"; [ "$(wc -l < "${dir}/waits")" -lt 9 ] || exit 0; }`) + `service_loop "test service" 10 false\n`);
    expect(code).toBe(0);
    expect(lines(join(dir, "relays"))).toHaveLength(1);
    expect(lines(join(dir, "relays"))[0]).toContain("keeps ending (6 times within an hour, last exit 1)");
    expect(lines(join(dir, "log")).filter((l) => l.includes("couldn't be sent"))).toEqual([
      "warn Cain's test service: the notice that it keeps ending couldn't be sent; tried again at its next end"]);
  }, 30_000);

  test("a daily job that ends cleanly at once is no crash loop: its own pause, never shorter, and nothing told", async () => {
    const dir = fresh();
    const { code } = await bash(head(dir, `sleep() { SECONDS=$(( SECONDS + $1 )); echo "$1" >> "${dir}/waits"; [ "$(wc -l < "${dir}/waits")" -lt 7 ] || exit 0; }`)
      + `service_loop "daily" 85500 true\n`);
    expect(code).toBe(0);
    expect(lines(join(dir, "waits"))).toEqual(Array(7).fill("85500"));
    expect(existsSync(join(dir, "relays"))).toBe(false);
  });

  test("a sleep that always fails doesn't spin: read's timeout waits instead", async () => {
    const dir = fresh();
    writeFileSync(join(dir, "svc"), `#!/bin/bash\necho x >> "${dir}/starts"\nexit 1\n`, { mode: 0o755 });
    const t = Date.now();
    const { code } = await bash(head(dir, `sleep() { return 1; }`) + `( service_loop "test service" 1 "${dir}/svc" ) & l=$!\n/bin/sleep 3.5; kill $l\n`);
    expect(code).toBe(0);
    expect(Date.now() - t).toBeGreaterThan(3000);
    const n = lines(join(dir, "starts")).length;
    expect(n).toBeGreaterThanOrEqual(2);
    expect(n).toBeLessThanOrEqual(5);
  }, 20_000);

  test("when read returns at once as well, the loop ends, said once in the log", async () => {
    const dir = fresh();
    writeFileSync(join(dir, "svc"), `#!/bin/bash\necho x >> "${dir}/starts"\nexit 1\n`, { mode: 0o755 });
    const { code } = await bash(head(dir, `sleep() { return 1; }\nread() { return 1; }`) + `rc=0; service_loop "test service" 10 "${dir}/svc" || rc=$?; echo "$rc" > "${dir}/rc"\n`, 10_000);
    expect(code).toBe(0);
    expect(lines(join(dir, "starts"))).toHaveLength(1);
    expect(lines(join(dir, "rc"))).toEqual(["1"]);
    expect(lines(join(dir, "log")).filter((l) => l.startsWith("error "))).toEqual([
      "error Cain's test service can't be started again: neither sleep nor read can wait between its starts, so its loop ends here"]);
    // PR 320 round 2: and Cain is told it stopped.
    expect(lines(join(dir, "relays"))).toEqual(["The Cain App's test service has stopped until the App restarts: its loop couldn't wait between starts. Log it as a Build item (necessary fix)."]);
  });

  test("the heartbeat services in a crash loop send no outside ping: the security watch waits past a minute, the probe two", async () => {
    const dir = fresh();
    // Every fetch the service makes is written down; the service is ended after 2 seconds, every start, as a crash would.
    writeFileSync(join(dir, "mock.ts"), `globalThis.fetch = (async (u: unknown) => { require("node:fs").appendFileSync(${JSON.stringify(join(dir, "pings"))}, String(u) + "\\n"); return new Response("", { status: 200 }); }) as typeof fetch;\n`);
    const env = `export HEARTBEAT_URL=https://hc.example.com/ping/abc PROBE_PING_URL=https://hc.example.com/ping/def SECURITY_HEARTBEAT_STATE="${dir}/beat.json" SECURITY_KEYS="${dir}/keys.json" CAIN_DISCORD_ENV=/nowhere LINK_DEPLOY_KEY=/nowhere LINK_SHIP_KEY=/nowhere`;
    const loop = (name: string, cmd: string) => `( ${env}; service_loop "${name}" 10 timeout -s KILL 2 bun --preload "${dir}/mock.ts" ${cmd} ) &`;
    const { code, out } = await bash(head(dir, `sleep() { n=$(( \${n:-0} + 1 )); [ $n -lt 3 ] || exit 0; }`)
      + `${loop("security watch", join(CAIN, "rootfs/opt/cain/security/main.ts") + " run")}\n${loop("probe", join(CAIN, "rootfs/opt/cain/probe/main.ts") + " loop")}\nwait\n`, 30_000);
    expect(code).toBe(0);
    // Three starts each, every one really up (its start line said) and ended by the kill before its hold was out.
    expect(lines(join(dir, "log")).filter((l) => /^warn Cain's (security watch|probe) ended \(exit \d+\)/.test(l))).toHaveLength(6);
    expect(out.split("\n").filter((l) => l.includes("[security] outside heartbeat on"))).toHaveLength(3);
    expect(out.split("\n").filter((l) => l.includes("liveness every 5 minutes; its outside heartbeat on"))).toHaveLength(3);
    expect(lines(join(dir, "pings"))).toEqual([]);
    // The run script sets neither wait itself; a watch that stays up does ping (the stand-in proves it can).
    expect(RUN).not.toMatch(/SECURITY_FIRST_S|PROBE_FIRST_S/);
    const ok = Bun.spawnSync(["bash", "-c", `${env} SECURITY_FIRST_S=0; timeout -s KILL 3 bun --preload "${dir}/mock.ts" ${join(CAIN, "rootfs/opt/cain/security/main.ts")} run; true`]);
    expect(ok.exitCode).toBe(0);
    expect(lines(join(dir, "pings"))).toEqual(["https://hc.example.com/ping/abc"]);
  }, 40_000);

  // PR 320 round 2: killed outright too (no trap runs), each loop sees the script gone within 5 seconds and ends its service.
  test.each(["SIGTERM", "SIGKILL"] as const)("a restart of the run script after a %s leaves one copy of each service", async (sig) => {
    const dir = fresh();
    mkdirSync(join(dir, "bin"));
    writeFileSync(join(dir, "bin/bun"), `#!/bin/bash\necho $$ >> "${dir}/pids"\nexec /bin/sleep 300\n`, { mode: 0o755 });
    const blocks = [...RUN.matchAll(/^\s*service_loop "([^"]+)" /gm)].map((m) => {
      const at = m.index!, line = RUN.slice(at, RUN.indexOf("\n", at));
      return line.trimEnd().endsWith("&") ? `${line.trim()}\nsvc_pids="$svc_pids $!"` : `( ${line.trim()} ) &\nsvc_pids="$svc_pids $!"`;
    });
    // The real svc_stop, called from the EXIT trap as the run script does; its TERM trap ends by dying of the signal.
    writeFileSync(join(dir, "t.sh"), head(dir, `PATH="${dir}/bin:$PATH"; OPT=/opt/cain; CAIN_AS=""\n${SVC_STOP}\ntrap 'rc=$?; svc_stop' EXIT\ntrap 'term_caught=1; trap - TERM; kill -TERM $$' TERM`)
      + `${blocks.join("\n")}\nwhile true; do /bin/sleep 1 & wait $! || true; done\n`);
    const until = async (n: number) => { for (let i = 0; i < 100 && lines(join(dir, "pids")).length < n; i++) await Bun.sleep(100); };
    // A service that ended and waits to be reaped (a zombie, state Z) has ended.
    const alive = () => lines(join(dir, "pids")).filter((p) => { try { return !/^\d+ \(.*\) Z/.test(readFileSync(`/proc/${p}/stat`, "utf8")); } catch { return false; } }).sort();
    const first = Bun.spawn(["bash", join(dir, "t.sh")], { stdout: "ignore", stderr: "ignore" });
    await until(blocks.length);
    expect(alive()).toHaveLength(blocks.length);
    first.kill(sig);
    await first.exited;
    for (let i = 0; i < 80 && alive().length; i++) await Bun.sleep(100);
    expect(alive()).toEqual([]);                                      // within 8 seconds, before any restart
    const second = Bun.spawn(["bash", join(dir, "t.sh")], { stdout: "ignore", stderr: "ignore" });
    try {
      await until(blocks.length * 2);
      await Bun.sleep(500);
      expect(lines(join(dir, "pids"))).toHaveLength(blocks.length * 2);
      expect(alive()).toEqual(lines(join(dir, "pids")).slice(blocks.length).sort());
    } finally {
      second.kill("SIGTERM");
      await second.exited;
      for (const p of alive()) try { process.kill(Number(p), "SIGKILL"); } catch { /* gone */ }
    }
  }, 30_000);

  test("PR 320 round 2: a stop waits for a service slow to end on TERM, within its bound", async () => {
    const dir = fresh();
    writeFileSync(join(dir, "svc"), `#!/bin/bash\ntrap '/bin/sleep 2; touch "${dir}/done"; exit 0' TERM\ntouch "${dir}/up"\nwhile :; do /bin/sleep 0.1; done\n`, { mode: 0o755 });
    writeFileSync(join(dir, "t.sh"), head(dir, `${SVC_STOP}\ntrap 'rc=$?; svc_stop' EXIT\ntrap 'trap - TERM; kill -TERM $$' TERM`)
      + `service_loop "slow" 10 "${dir}/svc" &\nsvc_pids="$svc_pids $!"\nwhile true; do /bin/sleep 1 & wait $! || true; done\n`);
    const p = Bun.spawn(["bash", join(dir, "t.sh")], { stdout: "ignore", stderr: "ignore" });
    for (let i = 0; i < 50 && !existsSync(join(dir, "up")); i++) await Bun.sleep(100);
    const t = Date.now();
    p.kill("SIGTERM");
    await p.exited;
    expect(existsSync(join(dir, "done"))).toBe(true);                // the script ended only once its service had
    expect(Date.now() - t).toBeLessThan(10_000);
  }, 20_000);
});
