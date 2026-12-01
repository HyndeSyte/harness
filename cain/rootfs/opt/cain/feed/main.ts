// The surface feed (Cain 0.21.0): after the record keeper's change to the open list reaches GitHub
// (state/PENDING.md, state/holds.json or state/notes/ in the keeper's origin/main), it uploads a fresh
// signed snapshot to Dane's site, at most once a minute, the last change in a burst winning. No one
// approves each upload (Dane's decision of Dec 1): the exporter's strict checks and its signer decide,
// and a refusal sends nothing, so the site keeps its last snapshot.
//
// Runs as root, from the run script; the upload itself runs as Cain's own user (as-cain, side.ts),
// with the signing key in his folder. The three keys come from the App's options, reach this process's
// environment only, and go to side.ts on its stdin: never an argument, a file or a log line. With any of
// them empty the feed is off, and says so once.
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterRun, dueAt, emptyOptions, envName, fresh, noteChange, OPTION_NAMES, SETTLE_MS, statusLine, WATCHED, type FeedState, type RunResult } from "./core.ts";
import { takeRerun } from "./side.ts";

const log = (m: string) => console.log(`[surface-feed] ${m}`);

export interface Deps {
  now: () => number;
  tip: () => string | null;                         // the keeper's origin/main, or null
  touched: (from: string, to: string) => boolean;   // whether a watched path changed between them
  rerun: () => boolean;                             // Cain asked for an upload now
  upload: () => Promise<RunResult>;
  relay: (text: string) => void;                    // a line typed into Cain's session
  save: (st: FeedState) => void;
  status: (line: string) => void;
  log: (m: string) => void;
}

// One look: a new record commit that touched the open list, or Cain's ask, makes an upload due; a
// due upload runs. Returns the new state.
export async function tick(st: FeedState, d: Deps): Promise<FeedState> {
  const now = d.now();
  const tip = d.tip();
  if (tip && tip !== st.seen) {
    const changed = st.seen === null || d.touched(st.seen, tip);
    st = { ...st, seen: tip };
    if (changed) st = noteChange(st, now);
    d.save(st);
  }
  // Cain's rerun: due as soon as the minute since the last run allows.
  if (d.rerun()) {
    st = { ...st, lastChange: now - SETTLE_MS };
    d.save(st);
  }
  const due = dueAt(st);
  if (due !== null && now >= due) {
    const r = await d.upload();
    const out = afterRun(st, now, d.now(), r);
    st = out.state;
    d.log(out.log);
    if (out.cain) d.relay(out.cain);
    if (out.dane) d.relay(out.dane);
    d.save(st);
  }
  d.status(statusLine(st, null, d.now()));
  return st;
}

function gitOut(cwd: string, args: string[]): string | null {
  const p = Bun.spawnSync(["git", "-C", cwd, ...args], { stdout: "pipe", stderr: "pipe", env: { PATH: process.env.PATH ?? "/usr/bin:/bin", GIT_TERMINAL_PROMPT: "0" } });
  return p.exitCode === 0 ? p.stdout.toString().trim() : null;
}

function writeAtomic(path: string, text: string, mode: number) {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, text, { mode });
  chmodSync(tmp, mode);
  renameSync(tmp, path);
}

if (import.meta.main) {
  const record = process.env.RECORD_DIR ?? "/data/record";
  const stateDir = process.env.SURFACE_FEED_DIR ?? "/data/surface-feed";
  const surfaceDir = process.env.SURFACE_DIR ?? "/data/cain/surface";
  const relayQueue = process.env.RELAY_QUEUE ?? "/data/relay.queue";
  const asCain = (process.env.CAIN_AS_CMD ?? "/opt/cain/as-cain").split(" ").filter(Boolean);
  const side = new URL("./side.ts", import.meta.url).pathname;
  // The keys, kept only here and handed to the upload on its stdin.
  const keys = { id: process.env.SURFACE_ACCESS_CLIENT_ID ?? "", secret: process.env.SURFACE_ACCESS_CLIENT_SECRET ?? "", token: process.env.SURFACE_PUBLISHER_TOKEN ?? "" };
  const empty = emptyOptions(process.env);
  for (const n of OPTION_NAMES) delete process.env[envName(n)];

  mkdirSync(stateDir, { recursive: true, mode: 0o755 });
  chmodSync(stateDir, 0o755);
  const statusFile = join(stateDir, "status.txt");
  let lastStatus = "";
  const status = (line: string) => { if (line !== lastStatus) { writeAtomic(statusFile, line + "\n", 0o644); lastStatus = line; } };

  // His folder and its two files, as him (a starter made says so, one line each).
  const prep = Bun.spawnSync([...asCain, "bun", side, "prepare"], { stdout: "pipe", stderr: "pipe" });
  for (const l of prep.stdout.toString().split("\n").filter(Boolean)) log(l.slice(0, 300));
  if (prep.exitCode !== 0) log("couldn't prepare the surface folder; the uploads will say why");

  if (empty.length) {
    const why = `${empty.join(", ")} empty in the App's options`;
    log(`off: ${why}`);
    status(statusLine(fresh(), why, Date.now()));
    while (true) await Bun.sleep(3_600_000);
  }

  const stateFile = join(stateDir, "state.json");
  let st: FeedState = fresh();
  try { if (existsSync(stateFile)) st = { ...fresh(), ...JSON.parse(readFileSync(stateFile, "utf8")) }; } catch { log("its state couldn't be read; starting afresh"); }
  log("on: uploads after each change to the open list, at most once a minute");

  const deps: Deps = {
    now: Date.now,
    tip: () => gitOut(record, ["rev-parse", "--verify", "--quiet", "refs/remotes/origin/main"]),
    // A history the keeper's copy no longer has (a rewrite) counts as a change.
    touched: (from, to) => {
      const out = gitOut(record, ["diff", "--name-only", from, to, "--", ...WATCHED]);
      return out === null || out !== "";
    },
    rerun: () => takeRerun(surfaceDir),
    upload: async () => {
      const child = Bun.spawn([...asCain, "bun", side, "export"], { stdin: "pipe", stdout: "pipe", stderr: "ignore" });
      child.stdin.write(JSON.stringify(keys));
      await child.stdin.end();
      const out = await new Response(child.stdout).text();
      await child.exited;
      try {
        const r = JSON.parse(out.trim().split("\n").pop() ?? "");
        if (r && r.stored === true) return { stored: true };
        if (r && r.stored === false && typeof r.cls === "string") return r as RunResult;
      } catch { /* below */ }
      return { stored: false, cls: "unknown" };
    },
    relay: (text) => appendFileSync(relayQueue, JSON.stringify({ text }) + "\n"),
    save: (s) => writeAtomic(stateFile, JSON.stringify(s), 0o600),
    status,
    log,
  };
  while (true) {
    try { st = await tick(st, deps); } catch (e) { log(`a look failed: ${(e as Error).name}`); }
    await Bun.sleep(5_000);
  }
}
