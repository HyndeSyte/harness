// Cain 0.19.4: each of Cain's background services is its own s6 longrun (services.d/cain-*), started again by s6
// whenever it ends and stopped with the App, never by a bash loop in the run script; a finish script per service logs
// how it ended and sets its back-off. And the drill store's errors name their cause (code, system call, path), and a
// stray temp in its folder is refused, left in place.
// What only real s6 can show (a killed service's process comes back, the App's stop stops every service) runs in
// Cain's real image, in the required bun job: cain/tests/image/c1.sh, its "services under s6" case.
import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drillDeps, fileStore, HIGH_WATER, linkDrillStore, storeWhy } from "../rootfs/opt/cain/link/drill";

const ROOT = join(import.meta.dir, "..");
const SD = join(ROOT, "rootfs/etc/services.d");
const START = join(ROOT, "rootfs/opt/cain/svc/start.sh");
const FINISH = join(ROOT, "rootfs/opt/cain/svc/finish.sh");
const RUN = readFileSync(join(SD, "cain/run"), "utf8");
// Each service, its base wait (the old loop's sleep) and the step of Cain's start it waits for.
const SERVICES: Record<string, { base: number; gate: string; exec?: string }> = {
  "cain-notice": { base: 0, gate: "context" },
  "cain-health": { base: 0, gate: "context" },
  "cain-upkeep": { base: 60, gate: "context", exec: 'exec bun "$OPT/discord/upkeep.ts" 2>&1' },
  "cain-broker": { base: 2, gate: "context", exec: 'exec bun "$OPT/discord/broker-main.ts" 2>&1' },
  "cain-link": { base: 5, gate: "late", exec: 'exec bun "$OPT/link/main.ts" 2>&1' },
  "cain-record": { base: 10, gate: "late", exec: 'exec bun "$OPT/record/main.ts" 2>&1' },
  "cain-pcjobs": { base: 10, gate: "late", exec: 'exec bun "$OPT/pcjobs/main.ts" 2>&1' },
  "cain-review": { base: 10, gate: "late", exec: 'exec bun "$OPT/review/main.ts" 2>&1' },
  "cain-security": { base: 10, gate: "late", exec: "exec bun /opt/cain/security/main.ts run 2>&1" },
  "cain-probe": { base: 10, gate: "late", exec: 'exec bun "$OPT/probe/main.ts" loop 2>&1' },
  "cain-checkin": { base: 5, gate: "checkins" },
  "cain-signin": { base: 2, gate: "late" },
};
const svc = (n: string) => readFileSync(join(SD, n, "run"), "utf8");
const code = (t: string) => t.split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");   // without its comments
const all = () => [RUN, ...Object.keys(SERVICES).map(svc)].join("\n");
const dirs: string[] = [];
const tmp = (p = "cain-svc-") => { const d = mkdtempSync(join(tmpdir(), p)); dirs.push(d); return d; };
afterAll(() => { for (const d of dirs) { try { chmodSync(d, 0o700); } catch { /* gone */ } rmSync(d, { recursive: true, force: true }); } });
const posix = process.platform !== "win32" && !!Bun.which("bash");
const bash = (script: string, env: Record<string, string> = {}, timeout = 20_000) =>
  Bun.spawnSync(["bash", "-c", script], { env: { ...process.env, ...env } as any, stdout: "pipe", stderr: "pipe", timeout });
const asRoot = typeof process.getuid === "function" && process.getuid() === 0;

describe("each background service is its own s6 longrun, with its own run and finish", () => {
  test("the twelve services, and nothing else under services.d but Cain's start and the terminal", () => {
    expect(readdirSync(SD).sort()).toEqual(["cain", ...Object.keys(SERVICES), "terminal"].sort());
  });
  for (const [name, o] of Object.entries(SERVICES)) {
    test(`${name}: run and finish, its own name, its own step and wait, started through svc/start.sh`, () => {
      const run = svc(name);
      const fin = readFileSync(join(SD, name, "finish"), "utf8");
      expect(run.split("\n")[0]).toBe("#!/usr/bin/with-contenv bashio");
      if (process.platform !== "win32") {
        expect(statSync(join(SD, name, "run")).mode & 0o111).toBe(0o111);
        expect(statSync(join(SD, name, "finish")).mode & 0o111).toBe(0o111);
      }
      expect(run).toContain(`\nSVC_NAME=${name} SVC_GATE=${o.gate} SVC_BASE=${o.base}\n. /opt/cain/svc/start.sh\n`);
      // the start comes before anything is read, run or looped
      const at = run.indexOf(". /opt/cain/svc/start.sh");
      const first = run.slice(at).search(/bashio::config|\nexec |\nwhile true|\nsleep /);
      expect(first).toBeGreaterThan(0);
      expect(run.slice(0, at)).not.toMatch(/bashio::config|^exec |^while /m);
      expect(fin).toMatch(new RegExp(`^exec /opt/cain/svc/finish\\.sh ${name} "[a-zA-Z -]+" "\\$@"$`, "m"));
      if (o.exec) {
        expect(run.trimEnd().endsWith(o.exec)).toBe(true);              // the service is the process s6 watches
        expect(code(run)).not.toContain("while");
      }
    });
  }
  test("no bash restart loop anywhere: the run script starts none of them, and no service loops a long-running child", () => {
    expect(code(all())).not.toMatch(/while true; do bun/);
    for (const part of ["link/main.ts", "record/main.ts", "pcjobs/main.ts", "review/main.ts", "security/main.ts run", "probe/main.ts\" loop",
      "discord/upkeep.ts", "discord/broker-main.ts", "notice.sh\" tick", "checkin.sh", "capture-pane -p -J -t cain -S -400"])
      expect(code(RUN)).not.toContain(part);
    // the periodic ones keep their passes as they were, each pass's failure caught
    expect(svc("cain-notice").endsWith('sleep 60\nwhile true; do "$OPT/notice.sh" tick 2>&1 || true; sleep 600; done\n')).toBe(true);
    expect(svc("cain-health")).toContain("\nwhile true; do sleep 60; health_misses || true; health_ok_trim || true; gateway_stale || true; done\n");
    expect(svc("cain-checkin")).toContain('\nwhile true; do "$OPT/checkin.sh" || true; sleep 5; done\n');
    // the broker only the new way
    expect(svc("cain-broker")).toContain('if [ "$mode" != own ]; then exec sleep infinity; fi');
  });
  test("the image makes the shared start and finish runnable", () => {
    expect(readFileSync(join(ROOT, "Dockerfile"), "utf8")).toContain("/opt/cain/svc/*.sh");
    expect(readFileSync(FINISH, "utf8").split("\n")[0]).toBe("#!/usr/bin/env bashio");
  });
  test("the run script opens each step where it used to start those services", () => {
    const ctx = RUN.indexOf("\nsvc_context ||");
    expect(ctx).toBeGreaterThan(RUN.indexOf("export TMUX_CMD\n"));
    expect(ctx).toBeLessThan(RUN.indexOf('if [ "$mode" != none ] && [ -z "$held" ]; then start_his_session || true; fi'));
    const late = RUN.indexOf("\nsvc_gate late\n");
    expect(late).toBeGreaterThan(RUN.indexOf('if [ "$mode" != none ] && [ -z "$held" ] && session_up; then with_session; fi'));
    expect(late).toBeGreaterThan(RUN.indexOf("No sign-in link on screen yet"));
    expect(RUN.indexOf('checkins() { [ -e "$SVC_ROOT/checkins" ] || svc_gate checkins; }')).toBeGreaterThan(late);
    expect(RUN).toContain("if start_his_session; then with_session; checkins; else session_ended; continue; fi");
    expect(RUN).not.toMatch(/svc_gate context/);                          // the context is its own step: never emptied
  });
});

describe("each service's keys are set in its own run script alone, never in the shared context", () => {
  const OWN: Record<string, string[]> = {
    "cain-link": ["KEEPER_TOKEN=", "KEEPER_URL="],
    "cain-record": ["RECORD_TOKEN="],
    "cain-pcjobs": ["PC_JOBS_TOKEN="],
    "cain-review": ["REVIEW_GEMINI_KEY=", "REVIEW_PERPLEXITY_KEY=", "REVIEW_ANTHROPIC_KEY="],
    "cain-security": ["HEARTBEAT_URL=", "KEY_SHA_"],
    "cain-probe": ["PROBE_PING_URL="],
  };
  test("set in that one service, in no other", () => {
    for (const [owner, names] of Object.entries(OWN))
      for (const name of names)
        for (const other of Object.keys(SERVICES)) {
          if (other === owner) expect(svc(other)).toContain(name);
          else expect(svc(other)).not.toContain(name);
        }
    // in the run script only where it was before: the drill helper's and the verdict probe's own subshells
    expect(RUN).not.toMatch(/RECORD_TOKEN|PC_JOBS_TOKEN|REVIEW_[A-Z]+_KEY|HEARTBEAT_URL=|PROBE_PING_URL=/);
  });
  test("never logged or traced: no echo, printf or log of a key; xtrace off before anything is read", () => {
    for (const n of Object.keys(SERVICES))
      for (const line of svc(n).split("\n"))
        if (/\$\{?[A-Z_]*(TOKEN|_KEY|_URL)\b/.test(line) && !line.startsWith("#")) expect(line).not.toMatch(/\becho\b|log\.|set -x/);
    const start = readFileSync(START, "utf8");
    const code = start.split("\n").filter((l) => !l.startsWith("#"));
    expect(code[0]).toBe("unset SUPERVISOR_TOKEN HASSIO_TOKEN HEARTBEAT_URL PROBE_PING_URL");
    expect(code[1]).toBe("{ set +x; } 2>/dev/null");
  });
  test.skipIf(!posix)("the context carries the start's environment and places, without the Supervisor's token or any key, token or URL", () => {
    const d = tmp();
    const fn = RUN.slice(RUN.indexOf("svc_context() {"), RUN.indexOf("\n}\n", RUN.indexOf("svc_context() {")) + 3);
    const p = bash(`set -o errexit -o nounset -o pipefail
export SUPERVISOR_TOKEN=sup-fixture-0001 HASSIO_TOKEN=hassio-fixture-0002 KEEPER_TOKEN=keeper-fixture-0003 SOME_URL=https://x.example/fixture-0004
export MY_KEY=key-fixture-0005 CAIN_TRANSCRIPTS=/data/cain/.claude/projects TMUX_CMD="/opt/cain/as-cain tmux -S /run/cain/tmux/cain.sock"
export CAIN_ODD=$'two\\nlines with "quotes" and $dollars'
declare -rx CAIN_FIXED=ro
OPT=/opt/cain SOCK_TMUX=/run/cain/tmux/cain.sock mode=own TOKEN_FILE=/data/link/discord.env ACCESS_FILE=/data/discord/access.json
CRED=/data/cain/.claude/.credentials.json version=0.19.4 SVC_ROOT=${d}
${fn}
svc_context
stat -c %a ${d}/context
# read back as a service reads it, under errexit, with the read-only name already set
bash -c 'set -o errexit -o nounset -o pipefail; declare -rx CAIN_FIXED=ro; unset CAIN_TRANSCRIPTS TMUX_CMD CAIN_ODD; . ${d}/context
  printf "%s|%s|%s|%s|%s\\n" "$CAIN_TRANSCRIPTS" "$TMUX_CMD" "$mode" "$TOKEN_FILE" "$CRED"; printf "%s" "$CAIN_ODD" | od -c | head -n 1 >/dev/null; [ "$CAIN_ODD" = $'"'"'two\\nlines with "quotes" and $dollars'"'"' ] && echo odd-ok'`);
    const out = p.stdout.toString();
    expect(p.stderr.toString()).toBe("");
    expect(out).toContain("600\n");
    expect(out).toContain("/data/cain/.claude/projects|/opt/cain/as-cain tmux -S /run/cain/tmux/cain.sock|own|/data/link/discord.env|/data/cain/.claude/.credentials.json");
    expect(out).toContain("odd-ok");
    const ctx = readFileSync(join(d, "context"), "utf8");
    for (const secret of ["sup-fixture-0001", "hassio-fixture-0002", "keeper-fixture-0003", "fixture-0004", "key-fixture-0005"]) expect(ctx).not.toContain(secret);
    expect(ctx).not.toMatch(/SUPERVISOR_TOKEN|HASSIO_TOKEN|KEEPER_TOKEN|SOME_URL|MY_KEY|CAIN_FIXED/);
  });
});

describe("svc/start.sh: waits for Cain's start, sleeps its back-off, reads the context", () => {
  const runner = (d: string, gate: string, base = 3) => `set -o errexit -o nounset -o pipefail
SVC_NAME=cain-x SVC_GATE=${gate} SVC_BASE=${base}
. ${START}
env > ${d}/env.out
echo "$mode" > ${d}/mode.out`;
  test.skipIf(!posix)("nothing runs until the context and its step are there; then the service runs with the context, without the Supervisor's token", async () => {
    const d = tmp();
    const env = { ...process.env, CAIN_SVC_ROOT: join(d, "svc"), CAIN_SVC_POLL_S: "0.1", SUPERVISOR_TOKEN: "sup-fixture-0009", HEARTBEAT_URL: "https://hb.example/fixture" };
    const p = Bun.spawn(["bash", "-c", runner(d, "late")], { env: env as any, stdout: "pipe", stderr: "pipe" });
    await Bun.sleep(600);
    expect(existsSync(join(d, "env.out"))).toBe(false);
    writeFileSync(join(d, "svc", "context"), "export CAIN_FROM_CONTEXT=yes\nmode=own\n");
    await Bun.sleep(400);
    expect(existsSync(join(d, "env.out"))).toBe(false);                 // the context alone isn't its step
    writeFileSync(join(d, "svc", "late"), "");
    await p.exited;
    expect(p.exitCode).toBe(0);
    const out = readFileSync(join(d, "env.out"), "utf8");
    expect(out).toContain("CAIN_FROM_CONTEXT=yes");
    expect(out).not.toContain("sup-fixture-0009");
    expect(out).not.toContain("hb.example");
    expect(readFileSync(join(d, "mode.out"), "utf8")).toBe("own\n");
    expect(readFileSync(join(d, "svc", "cain-x", "base"), "utf8")).toBe("3\n");
    expect(Number(readFileSync(join(d, "svc", "cain-x", "started"), "utf8"))).toBeGreaterThan(Date.now() / 1000 - 30);
  });
  test.skipIf(!posix)("the back-off the finish set is slept first", () => {
    const d = tmp();
    mkdirSync(join(d, "svc", "cain-x"), { recursive: true });
    writeFileSync(join(d, "svc", "context"), "mode=old\n");
    writeFileSync(join(d, "svc", "cain-x", "delay"), "2\n");
    const t0 = Date.now();
    const p = bash(runner(d, "context"), { CAIN_SVC_ROOT: join(d, "svc") });
    expect(p.exitCode).toBe(0);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(1900);
    expect(readFileSync(join(d, "mode.out"), "utf8")).toBe("old\n");
  });
});

describe("svc/finish.sh: how it ended, logged once, and a back-off so a crash loop doesn't spin", () => {
  // finish.sh as s6 runs it, with bashio's log stubbed: finish.sh <service> <what> <exit code> <signal>
  const finish = (d: string, code: string, sig = "", env: Record<string, string> = {}) => {
    const p = bash(`bashio::log.warning() { echo "warn: $*"; }; bashio::log.info() { echo "info: $*"; }
set -- cain-x "x service" ${code} ${sig}
. ${FINISH}`, { CAIN_SVC_ROOT: d, ...env });
    expect(p.exitCode).toBe(0);
    return p.stdout.toString().trim();
  };
  const at = (d: string, ranS: number, base = 5) => {
    mkdirSync(join(d, "cain-x"), { recursive: true });
    writeFileSync(join(d, "cain-x", "base"), `${base}\n`);
    writeFileSync(join(d, "cain-x", "started"), `${Math.floor(Date.now() / 1000) - ranS}\n`);
  };
  const delay = (d: string) => Number(readFileSync(join(d, "cain-x", "delay"), "utf8"));
  test.skipIf(!posix)("a quick failure waits its base, then twice as long each time, up to 5 minutes; a long run or a clean exit goes back to the base", () => {
    const d = tmp();
    const seen: number[] = [];
    for (let i = 0; i < 9; i++) { at(d, 3); finish(d, "1"); seen.push(delay(d)); }
    expect(seen).toEqual([5, 10, 20, 40, 80, 160, 300, 300, 300]);
    at(d, 600); finish(d, "1"); expect(delay(d)).toBe(5);              // ran 10 minutes: back to its own wait
    at(d, 3); finish(d, "1"); expect(delay(d)).toBe(5);                // a new streak starts at its own wait
    at(d, 3); finish(d, "1"); expect(delay(d)).toBe(10);
    at(d, 3); finish(d, "0"); expect(delay(d)).toBe(5);                // a clean exit: its own wait
  });
  test.skipIf(!posix)("a service with no wait of its own (a periodic one) still backs off from a second, never spins", () => {
    const d = tmp();
    const seen: number[] = [];
    for (let i = 0; i < 4; i++) { at(d, 1, 0); finish(d, "1"); seen.push(delay(d)); }
    expect(seen).toEqual([1, 2, 4, 8]);
  });
  test.skipIf(!posix)("one line, with the exit code or the signal and how long it ran", () => {
    const d = tmp();
    at(d, 12, 10);
    expect(finish(d, "3")).toBe("warn: Cain's x service ended with exit code 3 after 12 seconds; s6 starts it again in 10 seconds");
    at(d, 2, 10);
    expect(finish(d, "256", "9")).toBe("warn: Cain's x service ended by signal 9 after 2 seconds; s6 starts it again in 20 seconds");
  });
  test.skipIf(!posix)("Cain's start restarting it: one plain line, no back-off; a name that isn't a service: nothing", () => {
    const d = tmp();
    at(d, 1); writeFileSync(join(d, "cain-x", "delay"), "160\n"); writeFileSync(join(d, "cain-x", "restart"), "");
    expect(finish(d, "256", "15")).toBe("info: Cain's x service starts again with Cain's new start");
    expect(delay(d)).toBe(0);
    expect(existsSync(join(d, "cain-x", "restart"))).toBe(false);
    const p = bash(`bashio::log.warning() { echo "warn: $*"; }\nset -- ../evil x 1 ""\n. ${FINISH}`, { CAIN_SVC_ROOT: d });
    expect(p.stdout.toString()).toBe("");
  });
  test.skipIf(!posix)("the App stopping (s6 wants it down): nothing logged, nothing to wait for", () => {
    const d = tmp(), bin = join(d, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "s6-svstat"), '#!/bin/bash\n[ "$1 $2 $3" = "-o wantedup ." ] && echo false\n');
    chmodSync(join(bin, "s6-svstat"), 0o755);
    at(d, 2);
    expect(finish(d, "256", "15", { PATH: `${bin}:${process.env.PATH}` })).toBe("");
    expect(existsSync(join(d, "cain-x", "delay"))).toBe(false);
  });
  test("the run script restarts every service when an earlier start in this container left them running", () => {
    const top = RUN.slice(RUN.indexOf('SVC_ROOT="${CAIN_SVC_ROOT:-/run/cain-svc}"'), RUN.indexOf("\nfi\n", RUN.indexOf('SVC_ROOT="${CAIN_SVC_ROOT:-/run/cain-svc}"')));
    expect(top).toContain('rm -f "$SVC_ROOT/context" "$SVC_ROOT/late" "$SVC_ROOT/checkins"');
    expect(top).toContain(': > "$SVC_ROOT/${svc##*/}/restart"');
    expect(top).toContain('{ s6-svc -r "$svc" || /command/s6-svc -r "$svc"; } 2>/dev/null || true');
    expect(RUN.indexOf('SVC_ROOT="${CAIN_SVC_ROOT:-/run/cain-svc}"')).toBeLessThan(RUN.indexOf("trap '"));
  });
});

describe("the drill store names its cause, and leaves a stray temp in place", () => {
  const store = (d: string) => fileStore(join(d, "trust/flag.json"), join(d, "trust/mark.json"), join(d, "link/spent"), join(d, "trust/aborted.jsonl"), Date.now, join(d, "link/refused.json"));
  test("storeWhy: the code, the system call and the path, never the message", () => {
    const e = Object.assign(new Error("secret file text here"), { code: "EACCES", syscall: "open", path: "/data/link/x" });
    expect(storeWhy(e)).toBe("EACCES, open, /data/link/x");
    expect(storeWhy(new SyntaxError("Unexpected token in {\"secret\": 1}"))).toBe("SyntaxError");
    expect(storeWhy(null)).toBe("no error code");
  });
  test("a stray temp at the high-water file is refused with one line naming it, and nothing is moved or deleted", () => {
    const d = tmp(), spent = join(d, "link/spent");
    mkdirSync(spent, { recursive: true });
    const stray = join(spent, `${HIGH_WATER}.tmp`);
    writeFileSync(stray, "left by a write that never finished\n");
    const before = statSync(stray), names = readdirSync(spent).sort();
    const lines: string[] = [];
    const r = drillDeps(store(d), () => null, () => Date.now(), (l) => lines.push(l)).spend("0.19.4");
    expect(r).toEqual({ error: "the drill flags' spent list can't be written, so nothing was installed" });
    expect(lines).toEqual([`the drill flags' high-water time can't be kept (EEXIST, open, ${stray}, a stray temp file, left in place: nothing was moved or deleted): nothing is installed`]);
    expect(readdirSync(spent).sort()).toEqual(names);
    const after = statSync(stray);
    expect([after.ino, after.mtimeMs, after.size]).toEqual([before.ino, before.mtimeMs, before.size]);
    expect(readFileSync(stray, "utf8")).toBe("left by a write that never finished\n");
    expect(existsSync(join(spent, HIGH_WATER))).toBe(false);
  });
  test("a stray folder or link at a temp's name is left as it is too, its contents and target untouched", () => {
    const d = tmp(), trust = join(d, "trust");
    mkdirSync(join(trust, "flag.json.tmp"), { recursive: true });
    writeFileSync(join(trust, "flag.json.tmp", "inside"), "kept\n");
    const s = store(d);
    let err: unknown = null;
    try { s.storeFlag("x"); } catch (e) { err = e; }
    expect(storeWhy(err)).toBe(`EEXIST, open, ${join(trust, "flag.json.tmp")}, a stray temp file, left in place: nothing was moved or deleted`);
    expect(readFileSync(join(trust, "flag.json.tmp", "inside"), "utf8")).toBe("kept\n");
    expect(existsSync(join(trust, "flag.json"))).toBe(false);
    if (process.platform !== "win32") {
      const target = join(d, "outside.txt");
      writeFileSync(target, "not the store's\n");
      Bun.spawnSync(["ln", "-s", target, join(trust, "mark.json.tmp")]);
      err = null;
      try { s.storeMark("y"); } catch (e) { err = e; }
      expect(storeWhy(err)).toContain(`EEXIST, open, ${join(trust, "mark.json.tmp")}, a stray temp file, left in place`);
      expect(readFileSync(target, "utf8")).toBe("not the store's\n");
      expect(existsSync(join(trust, "mark.json"))).toBe(false);
    }
  });
  test("an unreadable refused intent names its code, call and path in its line", () => {
    const d = tmp();
    mkdirSync(join(d, "link/spent"), { recursive: true });
    mkdirSync(join(d, "link/refused.json"));                             // a folder where the file should be: EISDIR
    const lines: string[] = [];
    drillDeps(store(d), () => null, () => Date.now(), (l) => lines.push(l)).spend("0.19.4");
    expect(lines[0]).toMatch(new RegExp(`^the refused drill intent can't be read \\(EISDIR, read, ${join(d, "link/refused.json").replace(/[/.]/g, "\\$&")}\\): nothing is installed$`));
  });
  test.skipIf(asRoot || process.platform === "win32")("a folder it can't write names EACCES, the call and the file (as a user other than root)", () => {
    const d = tmp(), spent = join(d, "link/spent");
    mkdirSync(spent, { recursive: true });
    chmodSync(spent, 0o500);
    const lines: string[] = [];
    drillDeps(store(d), () => null, () => Date.now(), (l) => lines.push(l)).spend("0.19.4");
    chmodSync(spent, 0o700);
    expect(lines[0]).toBe(`the drill flags' high-water time can't be kept (EACCES, open, ${join(spent, `${HIGH_WATER}.tmp`)}): nothing is installed`);
  });
  test("an aborted record that can't be written says why in its one line", () => {
    const d = tmp();
    mkdirSync(join(d, "trust/aborted.jsonl"), { recursive: true });       // a folder: the append fails
    const lines: string[] = [];
    drillDeps(store(d), () => null, () => Date.now(), (l) => lines.push(l)).aborted("ship-1-cain-abcdef12", "0.19.4", "a test");
    expect(lines).toEqual([`the drill attempt ship-1-cain-abcdef12 is aborted, but its record couldn't be written (EISDIR, open, ${join(d, "trust/aborted.jsonl")}): a test`]);
  });
  test("the link's store is the same store, and the link logs the public half's failure with its cause", () => {
    const d = tmp();
    const s = linkDrillStore({}, join(d, "trust"), join(d, "link"));
    mkdirSync(join(d, "link/keeper-drill-spent"), { recursive: true });
    writeFileSync(join(d, "link/keeper-drill-spent", `${HIGH_WATER}.tmp`), "");
    expect(() => s.highWater(Date.now())).toThrow(/stray temp/);
    expect(readFileSync(join(ROOT, "rootfs/opt/cain/link/main.ts"), "utf8")).toContain("couldn't keep the drill key's public half (${storeWhy(e)})");
  });
});
