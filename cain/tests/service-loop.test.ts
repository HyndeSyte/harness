// The run script's service_loop (rootfs/etc/services.d/cain/run), PR 320 round 1: a service that fails at every start
// backs off and is told once, a wait that can't be had never spins, a heartbeat service in a crash loop sends no outside
// ping, and a restart of the run script leaves one copy of each service. Each test runs the function as the script has
// it, in bash under errexit, with stand-ins for bun and bashio.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CAIN = join(import.meta.dir, "..");
const RUN = readFileSync(join(CAIN, "rootfs/etc/services.d/cain/run"), "utf8").replace(/\r\n/g, "\n");
const FN = /^service_loop\(\) \{[\s\S]*?^\}$/m.exec(RUN)![0];
const SVC_STOP = /^svc_pids=""\nsvc_stop\(\) \{.*\}$/m.exec(RUN)?.[0] ?? "svc_stop() { :; }";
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
  test("a service that ends at once on every start backs off, doubling to 15 minutes, and Cain hears once per run of failures", async () => {
    const dir = fresh();
    // Its 7th start lasts over a minute (the stand-in wait adds 61 seconds to SECONDS); every other start fails at once.
    writeFileSync(join(dir, "svc"), `#!/bin/bash\nn=$(( $(cat "${dir}/n" 2>/dev/null || echo 0) + 1 )); echo $n > "${dir}/n"\n[ $n -ne 7 ] || touch "${dir}/long"\nexit 3\n`, { mode: 0o755 });
    const { code, err } = await bash(head(dir, `
wait() { local r=0; builtin wait "$@" || r=$?; if [ -e "${dir}/long" ]; then rm -f "${dir}/long"; SECONDS=$(( SECONDS + 61 )); fi; return $r; }
sleep() { echo "$1" >> "${dir}/waits"; [ "$(wc -l < "${dir}/waits")" -lt 20 ] || exit 0; }`) + `service_loop "test service" 10 "${dir}/svc"\n`);
    expect([code, err]).toEqual([0, ""]);
    // 1 to 4: its own pause; 5 and 6: doubled; 7 ran long: back to its pause; 8 to 11: its pause; then doubling to the cap.
    expect(lines(join(dir, "waits")).map(Number)).toEqual([10, 10, 10, 10, 20, 40, 10, 10, 10, 10, 10, 20, 40, 80, 160, 320, 640, 900, 900, 900]);
    const relays = lines(join(dir, "relays"));
    expect(relays).toHaveLength(2);                                   // once at the 5th failure, again only after the long run
    expect(relays[0]).toContain("The Cain App's test service fails at every start (5 times in a row, last exit 3)");
    expect(relays.join("\n")).not.toContain(dir);
    expect(lines(join(dir, "log"))[4]).toBe("warn Cain's test service ended (exit 3): starting it again in 20 seconds");
  }, 30_000);

  test("a daily job that ends cleanly at once is no crash loop: its own pause, never shorter, and nothing told", async () => {
    const dir = fresh();
    const { code } = await bash(head(dir, `sleep() { echo "$1" >> "${dir}/waits"; [ "$(wc -l < "${dir}/waits")" -lt 7 ] || exit 0; }`)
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

  test("a restart of the run script leaves one copy of each service: its traps end the loops and their services", async () => {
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
    first.kill("SIGTERM");
    await first.exited;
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
});
