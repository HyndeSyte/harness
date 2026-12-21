// Cards that wait out a planned restart (Cain 0.34.1, link/pause.ts, core.ts pauseCards and unpauseCards). On Dec 21 a
// card's three answer buttons were up when a Ship run installed Cain: the App was stopped for three minutes, and a tap
// meanwhile got Discord's "The application didn't respond in time" and was lost. Now, before a planned stop, every open
// card's answer buttons are greyed (only its buttons: its words never change), and the next start puts them back as they
// were; a card answered, replaced or removed meanwhile is left as it is. A tap during the stop gets a line to tap again. A Ship run that installs Cain greys them early, and
// that early grey comes back by itself after 10 minutes if no restart follows.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { digest, emptyState, Link, type State } from "../rootfs/opt/cain/link/core";
import { answerable, greyedComponents, PAUSE_BOUND_MS, PAUSE_STOP_MS, pauseFile, type Paused, shapeOf } from "../rootfs/opt/cain/link/pause";
import { registerInstalls, KEEPER_WATCHES } from "../rootfs/opt/cain/link/ship-pass";
import { claimFor } from "../rootfs/opt/cain/ship-token";
import { BOT, DAY, DM, keeperHolds, MIN, OWNER, pendingWith, rig } from "./link-rig";

const ROOT = join(import.meta.dir, "..");
const src = (p: string) => readFileSync(join(ROOT, p), "utf8");
const copy = <T>(o: T): T => JSON.parse(JSON.stringify(o));

// The link's record of greyed cards, kept in memory as paused.json would keep it. broken: it can't be read.
function memory() {
  let file: Paused = {};
  const m = {
    broken: false, saves: 0,
    store: { load: () => { if (m.broken) throw new Error("EIO: i/o error, read"); return copy(file); }, save: (p: Paused) => { m.saves++; file = copy(p); } },
    get file() { return file; }, set file(p: Paused) { file = copy(p); },
  };
  return m;
}
// Holds the first call that matches until released, so two operations really overlap: at Discord before it acts
// (an edit out, not made yet), or late (answered = Discord answered as the card was then, and the answer is slow).
function hold(w: World, match: (method: string, path: string) => boolean, answered = false) {
  let release!: () => void, reached!: () => void;
  const gate = new Promise<void>((ok) => { release = ok; });
  const at = new Promise<void>((ok) => { reached = ok; });
  let used = false;
  const key = answered ? "onAnswer" : "onCall";
  const prev = w.r.spy[key];
  w.r.spy[key] = (m: string, p: string) => {
    if (!used && match(m, p)) { used = true; reached(); return gate; }
    return prev?.(m, p);
  };
  return { release, reached: at };
}
const on = (method: string, id: string) => (m: string, p: string) => m === method && p === `/channels/${DM}/messages/${id}`;
const settle = () => new Promise((ok) => setTimeout(ok, 20));
function world() {
  const mem = memory();
  const r = rig({ pending: pendingWith(["P08", "P09"], []), holds: keeperHolds({}), extra: { paused: mem.store } });
  return { r, mem };
}
type World = ReturnType<typeof world>;
async function ask(w: World, item: string, question = "Q1", text = "Is the business-license packet filed?") {
  const out = await w.r.link.ask({ text, options: ["Filed", "Not filed", "Not sure"], item, question });
  if (out.status !== "posted") throw new Error(`not posted: ${JSON.stringify(out)}`);
  return out.message;
}
// A message of the link's with an answer button and a link button side by side (as Discord holds it), recorded as live.
function mixed(w: World) {
  const id = w.r.snowflake();
  const components = [{ type: 1, components: [
    { type: 2, style: 1, label: "Got it", custom_id: "k:n:gotit" },
    { type: 2, style: 5, label: "Open the page", url: "https://claude.ai/customize/connectors" },
  ] }];
  const content = "Your connector needs a look.";
  w.r.posted[id] = { id, content, components, author: { id: BOT } };
  const s = w.r.state();
  s.messages[id] = { digest: digest(content, components), until: w.r.t.now + 30 * DAY, kind: "notice", item: "none", question: "note",
    posted: w.r.t.now, expires: null, buttons: true, labels: ["Got it", "Open the page"] };
  w.r.setState(s);
  return id;
}
const patches = (w: World, id: string) => w.r.calls.filter((c) => c.method === "PATCH" && c.path === `/channels/${DM}/messages/${id}`);
const disabled = (w: World, id: string) => (w.r.msg(id).components ?? []).flatMap((row: any) => row.components.map((b: any) => b.disabled === true));
const snap = (w: World, id: string) => copy({ content: w.r.msg(id).content, components: w.r.msg(id).components });

describe("before a planned stop: only open cards, only their answer buttons", () => {
  test("an open ask's buttons are greyed, its words untouched; a link button stays; a closed card and the connector notice are left be", async () => {
    const w = world();
    const closed = await ask(w, "P09");
    await w.r.link.answered({ item: "P09", question: "Q1", message: w.r.his("Filed it this morning.").id });
    await w.r.link.sweep();                                          // its buttons came off: closed
    const open = await ask(w, "P08");
    const both = mixed(w);
    const notice = (await w.r.link.connector({ item: "none", text: "Installing Harness 0.30.0" })).message;
    const before = { open: snap(w, open), both: snap(w, both), closed: snap(w, closed), notice: snap(w, notice) };
    expect(answerable(before.notice.components)).toBe(false);       // a link button needs no answer

    expect(await w.r.link.pauseCards("stop", PAUSE_STOP_MS)).toBe(2);
    expect(disabled(w, open)).toEqual([true, true, true]);
    expect(w.r.msg(open).content).toBe(before.open.content);
    expect(Object.keys(patches(w, open).at(-1)!.body)).toEqual(["components"]);   // only the buttons are edited
    expect(w.r.buttons(open)).toEqual(["Filed", "Not filed", "Not sure"]);
    expect(disabled(w, both)).toEqual([true, false]);               // the answer greyed, the link button not
    expect(w.r.msg(both).components[0].components[1]).toEqual(before.both.components[0].components[1]);
    expect(patches(w, notice)).toEqual([]);
    expect(snap(w, closed)).toEqual(before.closed);
    // What each was is kept, before its edit: its buttons as they were, with a token of that grey's own.
    expect(Object.keys(w.mem.file).sort()).toEqual([both, open].sort());
    expect(w.mem.file[open]).toMatchObject({ components: before.open.components, why: "stop", state: "greyed" });
    expect(w.mem.file[open].token).not.toBe(w.mem.file[both].token);
  });

  test("a second stop's pause leaves a card already greyed as it is, its first buttons kept", async () => {
    const w = world();
    const open = await ask(w, "P08");
    const before = snap(w, open);
    await w.r.link.pauseCards("update", PAUSE_STOP_MS);
    const n = patches(w, open).length;
    expect(await w.r.link.pauseCards("stop", PAUSE_STOP_MS)).toBe(1);
    expect(patches(w, open).length).toBe(n);                          // no second edit
    expect(w.mem.file[open].components).toEqual(before.components);  // never the greyed buttons as its own
    expect(w.mem.file[open].why).toBe("update");
  });

  test("the helpers: answer buttons greyed at any depth, link buttons never", () => {
    const rows = [{ type: 1, components: [{ type: 2, style: 2, label: "Undo", custom_id: "k:c:1" }, { type: 2, style: 5, label: "Page", url: "https://example.com" }] }];
    const g = greyedComponents(rows);
    expect(g[0].components.map((b: any) => b.disabled)).toEqual([true, undefined]);
    expect(rows[0].components[0]).not.toHaveProperty("disabled"); // a copy, never the card's own
    expect(answerable(rows)).toBe(true);
    expect(answerable(g)).toBe(false);
    // Discord's own fields in its answer (a component id) don't count.
    expect(shapeOf(g.map((r: any) => ({ ...r, id: 1, components: r.components.map((b: any, i: number) => ({ ...b, id: i + 2 })) })))).toBe(shapeOf(g));
  });
});

describe("after the start: the buttons come back", () => {
  test("a new run of the link puts each greyed card back exactly as it was, and a tap on it works again", async () => {
    const w = world();
    const open = await ask(w, "P08");
    const both = mixed(w);
    const before = { open: snap(w, open), both: snap(w, both) };
    await w.r.link.pauseCards("stop", PAUSE_STOP_MS);
    const link = w.r.restart();                                       // the App started again: a new run of the link
    expect(await link.unpauseCards()).toBe(2);
    expect(snap(w, open)).toEqual(before.open);
    expect(snap(w, both)).toEqual(before.both);
    expect(w.mem.file).toEqual({});
    expect(w.r.logs.join("\n")).toContain("put the buttons back on 2 cards greyed for a restart");
    // The card is the one the link recorded, so his tap counts.
    const id0 = w.r.ids(open)[0];
    expect(await w.r.tap(w.r.msg(open), id0)).toBe("to Cain");
    expect(w.r.relayed.join("\n")).toContain('tapped "Filed"');
  });

  test("the restore is idempotent: run again, or with an entry its first run couldn't drop, it changes nothing", async () => {
    const w = world();
    const open = await ask(w, "P08");
    const before = snap(w, open);
    await w.r.link.pauseCards("stop", PAUSE_STOP_MS);
    const kept = copy(w.mem.file);
    const link = w.r.restart();
    await link.unpauseCards();
    const n = patches(w, open).length;
    expect(await link.unpauseCards()).toBe(0);
    w.mem.file = kept;                                               // as if a stop came between its edit and the drop
    expect(await w.r.restart().unpauseCards()).toBe(0);
    expect(patches(w, open).length).toBe(n);                          // nothing edited again
    expect(snap(w, open)).toEqual(before);
    expect(w.mem.file).toEqual({});
  });

  test("an answer from his site waits while the card is greyed, and says why", async () => {
    const w = world();
    const open = await ask(w, "P08");
    await w.r.link.pauseCards("update", PAUSE_STOP_MS);
    const v = await w.r.link.siteTap({ card: open, rev: "x", revOf: () => "x", choice: 0, label: "Filed", strong: true, nonce: "n1", id: 1, at: w.r.t.now });
    expect(v).toMatchObject({ state: "refused", open: true });
    expect(v.why).toContain("Cain is restarting");
    expect(w.r.state().messages[open].outcome).toBeUndefined();
  });
});

describe("a card answered, replaced or removed while greyed is left as it is", () => {
  test("answered in words: its buttons stay off, nothing is put back", async () => {
    const w = world();
    const open = await ask(w, "P08");
    await w.r.link.pauseCards("update", PAUSE_STOP_MS);
    await w.r.link.answered({ item: "P08", question: "Q1", message: w.r.his("Filed it.").id });
    await w.r.link.sweep();                                          // the sweep takes its buttons off
    expect(w.r.msg(open).components).toEqual([]);
    w.r.later(PAUSE_BOUND_MS + MIN);
    expect(await w.r.restart().unpauseCards()).toBe(0);
    expect(w.r.msg(open).components).toEqual([]);
    expect(w.mem.file).toEqual({});
  });

  test("replaced while the link was down: the restore leaves its buttons greyed for the sweep", async () => {
    const w = world();
    const open = await ask(w, "P08");
    await w.r.link.pauseCards("stop", PAUSE_STOP_MS);
    const s = w.r.state();                                           // closed in the record before the restore reads it
    Object.assign(s.messages[open], { outcome: "replaced", why: "replaced" });
    w.r.setState(s);
    expect(await w.r.restart().unpauseCards()).toBe(0);
    expect(disabled(w, open)).toEqual([true, true, true]);           // never back up
    expect(w.mem.file).toEqual({});
    await w.r.link.sweep();
    expect(w.r.msg(open).components).toEqual([]);
    expect(w.r.msg(open).content).toContain("Replaced by a newer card");
  });

  test("removed from Discord: its entry goes", async () => {
    const w = world();
    const open = await ask(w, "P08");
    await w.r.link.pauseCards("stop", PAUSE_STOP_MS);
    // Any other refusal of the read keeps the entry for the next try.
    w.r.refusing.add(`GET /channels/${DM}/messages/${open}`);
    const link = w.r.restart();
    expect(await link.unpauseCards()).toBe(0);
    expect(Object.keys(w.mem.file)).toEqual([open]);
    w.r.refusing.clear();
    // Discord's 404 for it: gone, and so is its entry.
    w.r.spy.onCall = (m: string, p: string) => { if (m === "GET" && p === `/channels/${DM}/messages/${open}`) throw new Error("discord 404: Unknown Message"); };
    expect(await link.unpauseCards()).toBe(0);
    expect(w.mem.file).toEqual({});
    expect(patches(w, open).length).toBe(1);                          // only the grey: nothing edited after
  });
});

describe("a second restart in the middle of the restore", () => {
  test("a card not put back yet keeps its first buttons; one already back is greyed again; the next start puts both back as they were", async () => {
    const w = world();
    const a = await ask(w, "P08");
    const bId = mixed(w);
    const before = { a: snap(w, a), b: snap(w, bId) };
    await w.r.link.pauseCards("update", PAUSE_STOP_MS);
    const first = w.r.restart();
    w.r.failing.add(`PATCH /channels/${DM}/messages/${bId}`);       // the restore of one fails (the stop comes mid-way)
    expect(await first.unpauseCards()).toBe(1);
    expect(snap(w, a)).toEqual(before.a);
    expect(Object.keys(w.mem.file)).toEqual([bId]);
    // The second stop, then a third run of the link.
    w.r.failing.clear();
    expect(await first.pauseCards("stop", PAUSE_STOP_MS)).toBe(2);
    expect(disabled(w, a)).toEqual([true, true, true]);
    expect(w.mem.file[bId].why).toBe("update");                      // still the first grey
    expect(w.mem.file[bId].components).toEqual(before.b.components);
    expect(w.mem.file[a].components).toEqual(before.a.components);
    expect(await first.unpauseCards()).toBe(0);                      // a stopping link puts nothing back
    expect(await w.r.restart().unpauseCards()).toBe(2);
    expect(snap(w, a)).toEqual(before.a);
    expect(snap(w, bId)).toEqual(before.b);
    expect(w.mem.file).toEqual({});
  });
});

describe("the early grey, when a Ship run that installs Cain is let through", () => {
  test("no restart follows: this run of the link puts the cards back after 10 minutes, not before", async () => {
    const w = world();
    const open = await ask(w, "P08");
    const before = snap(w, open);
    await w.r.link.pauseCards("update", PAUSE_STOP_MS);
    expect(w.r.msg(open).content).toBe(before.content);
    expect(disabled(w, open)).toEqual([true, true, true]);
    w.r.later(5 * MIN);
    expect(await w.r.link.unpauseCards()).toBe(0);                   // the install may still come
    expect(disabled(w, open)).toEqual([true, true, true]);
    w.r.later(PAUSE_BOUND_MS - 5 * MIN);
    expect(await w.r.link.unpauseCards()).toBe(1);
    expect(snap(w, open)).toEqual(before);
  });

  test("the Ship pass names every App the tap installs, Cain included though the keeper watches none of his", async () => {
    const BASE = "f".repeat(40), HEAD = "0123456789abcdef0123456789abcdef01234567";
    const b64 = (t: string) => ({ content: Buffer.from(t).toString("base64"), encoding: "base64" });
    const files: Record<string, any> = {
      [`cain/config.yaml@${BASE}`]: b64('version: "0.33.0"\n'), [`cain/config.yaml@${HEAD}`]: b64('version: "0.33.1"\n'),
      [`harness/config.yaml@${BASE}`]: b64('version: "0.28.0"\n'), [`harness/config.yaml@${HEAD}`]: b64('version: "0.28.0"\n'),
    };
    const api = async (path: string) => {
      if (path === "/repos/HyndeSyte/harness/pulls/9") return { status: 200, body: { base: { sha: BASE } } };
      const m = /^\/repos\/HyndeSyte\/harness\/contents\/(.+)\?ref=([0-9a-f]{40})$/.exec(path);
      const f = m ? files[`${m[1]}@${m[2]}`] : undefined;
      return f ? { status: 200, body: f } : { status: 404, body: null };
    };
    const claim = claimFor("https://github.com/HyndeSyte/harness/pull/9", HEAD, Date.now())!;
    const r = await registerInstalls({ api, watched: KEEPER_WATCHES, log: () => {}, post: async () => null }, "tok", claim);
    expect(r).toMatchObject({ ok: true, installs: ["Cain"] });
    // main.ts greys the open cards on such a pass, not awaited, and gives the hook its answer as it was.
    const main = src("rootfs/opt/cain/link/main.ts");
    expect(main).toContain('if (a.status === "ok" && a.installs?.includes("Cain"))');
    expect(main).toContain('void link.pauseCards("update", PAUSE_EARLY_MS)');
    expect(main).toContain("shipPass: passAndPause");
    const pass = src("rootfs/opt/cain/link/ship-pass.ts");
    expect(pass).toContain("if (r.installs) e.installs = r.installs;");
    expect(pass).toContain("...(cur.installs ? { installs: cur.installs } : {})");
  });
});

describe("the stop itself: bounded, whatever Discord does", () => {
  // A link of its own over a Discord that never answers, or fails, with two open cards already recorded.
  function stuck(rest: (method: string, path: string) => Promise<any>) {
    const mem = memory();
    let state: State = { ...emptyState(), owner: OWNER, dm: DM, bot: BOT };
    const now = Date.UTC(2026, 11, 21, 12, 19);
    for (const id of ["1100000000000000001", "1100000000000000002"]) {
      const components = [{ type: 1, components: [{ type: 2, style: 1, label: "Yes", custom_id: `q:${id}:0` }] }];
      state.messages[id] = { digest: digest("Go?", components), until: now + 30 * DAY, kind: "ask", item: "none", question: "Q1", posted: now,
        expires: now + DAY, buttons: true, labels: ["Yes"] };
    }
    const logs: string[] = [];
    const link = new Link({ rest: (m, p) => rest(m, p), load: () => copy(state), save: (s) => { state = copy(s); }, now: () => now, relay: () => {},
      toHarness: async () => true, paired: () => OWNER, log: (l) => logs.push(l), paused: mem.store });
    return { link, mem, logs };
  }

  test("a Discord that never answers: the pause gives up at its bound and the link can exit", async () => {
    const w = stuck(() => new Promise(() => {}));
    const t0 = performance.now();
    expect(await w.link.pauseCards("stop", 300)).toBe(0);
    expect(performance.now() - t0).toBeLessThan(1_000);
    expect(w.logs.join("\n")).toContain("2 not done within 300 ms, left as they are");
    expect(PAUSE_STOP_MS).toBeLessThan(3_000);                       // inside s6's last 3 seconds (S6_KILL_GRACETIME)
  });

  test("a Discord that fails: done at once, nothing greyed, nothing kept that the restore can't settle", async () => {
    const w = stuck(async () => { throw new Error("discord 500: unavailable"); });
    const t0 = performance.now();
    expect(await w.link.pauseCards("stop", PAUSE_STOP_MS)).toBe(0);
    expect(performance.now() - t0).toBeLessThan(1_000);
    expect(w.mem.file).toEqual({});                                  // the read failed: nothing written
    expect(await w.link.unpauseCards()).toBe(0);                     // stopping: nothing put back
  });

  test("an edit that fails after its entry was kept: the next start finds the card as it was and drops the entry", async () => {
    const w = world();
    const open = await ask(w, "P08");
    const before = snap(w, open);
    w.r.failing.add(`PATCH /channels/${DM}/messages/${open}`);
    expect(await w.r.link.pauseCards("stop", PAUSE_STOP_MS)).toBe(0);
    expect(Object.keys(w.mem.file)).toEqual([open]);
    w.r.failing.clear();
    const n = patches(w, open).length;
    expect(await w.r.restart().unpauseCards()).toBe(0);
    expect(patches(w, open).length).toBe(n);
    expect(snap(w, open)).toEqual(before);
    expect(w.mem.file).toEqual({});
  });

  test("main.ts exits on SIGTERM after the bounded pause; the run script hands the stop to the link first", () => {
    const main = src("rootfs/opt/cain/link/main.ts");
    expect(main).toContain('process.on("SIGTERM", () => {');
    expect(main).toContain('link.pauseCards("stop", PAUSE_STOP_MS)');
    expect(main).toContain("link.drain(PAUSE_STOP_MS)");               // the taps already taken get the same bound
    expect(main).toContain("setTimeout(() => process.exit(0), PAUSE_STOP_MS + 500);");
    expect(main).toMatch(/ready: \(\) => \{[\s\S]{0,300}link\.unpauseCards\(\)/);
    const run = src("rootfs/etc/services.d/cain/run");
    expect(run).toContain("trap 'term_caught=1; link_stop; stop_asked; trap - TERM; kill -TERM $$' TERM");
    expect(run.indexOf("link_loop=$!")).toBeGreaterThan(run.indexOf('bun "$OPT/link/main.ts" 2>&1 &'));
    // The Supervisor's limit (config.yaml timeout) and s6's last grace stay what the bound was measured against.
    expect(src("config.yaml")).toMatch(/^timeout: 30$/m);
    expect(src("Dockerfile")).toContain("S6_KILL_GRACETIME=3000");
  });

  test("the run script's link loop, run for real under errexit: a crashed link is started again; a TERM reaches the link once, and it isn't started again", async () => {
    const run = src("rootfs/etc/services.d/cain/run").replace(/\r\n/g, "\n");
    const stopFn = /^link_stop\(\) \{.*\}$/m.exec(run)![0];
    const loopAt = run.indexOf('  link_pid=""');
    const loop = run.slice(loopAt, run.indexOf("link_loop=$!") + "link_loop=$!".length);
    const dir = mkdtempSync(join(tmpdir(), "linkloop-"));
    mkdirSync(join(dir, "bin"));
    mkdirSync(join(dir, "opt/link"), { recursive: true });
    // A stand-in for bun: records each start and each TERM, takes a moment to grey, then exits 0 as the link does. Its
    // first start crashes (exit 1), as an ordinary bug would (review round 1: errexit ended the loop then).
    writeFileSync(join(dir, "bin/bun"), `#!/bin/bash
[ -e "${dir}/starts" ] || { echo start >> "${dir}/starts"; exit 1; }
echo start >> "${dir}/starts"
echo $$ > "${dir}/bun.pid"
trap 'echo term >> "${dir}/terms"; sleep 0.3; exit 0' TERM
while true; do sleep 1 & wait $!; done
`, { mode: 0o755 });
    writeFileSync(join(dir, "t.sh"), `#!/bin/bash
set -o errexit -o nounset
export PATH="${dir}/bin:$PATH"
echo $$ > "${dir}/run.pid"
OPT="${dir}/opt"
link_loop=""
${stopFn}
trap 'link_stop; trap - TERM; kill -TERM $$' TERM
(
${loop}
echo up > "${dir}/up"
while true; do sleep 10 & wait $! || true; done
`);
    // The TERM goes through bash's own kill, as s6 sends a signal (on Windows a kill from here would end it unsignalled).
    const pid = (f: string) => readFileSync(join(dir, f), "utf8").trim();
    const sh = (cmd: string) => Bun.spawn(["bash", "-c", cmd]).exited;
    const p = Bun.spawn(["bash", join(dir, "t.sh")]);
    try {
      // The crash, then the loop's 5 seconds, then the second start.
      for (let i = 0; i < 200 && !(existsSync(join(dir, "up")) && existsSync(join(dir, "bun.pid"))); i++) await Bun.sleep(50);
      expect(readFileSync(join(dir, "starts"), "utf8")).toBe("start\nstart\n");
      const t0 = Date.now();
      await sh(`kill -TERM ${pid("run.pid")}`);
      await p.exited;
      for (let i = 0; i < 40 && !existsSync(join(dir, "terms")); i++) await Bun.sleep(50);
      await Bun.sleep(6_000);                                        // past the loop's 5 seconds: no second start
      expect(Date.now() - t0).toBeLessThan(10_000);
      expect(readFileSync(join(dir, "terms"), "utf8")).toBe("term\n");
      expect(readFileSync(join(dir, "starts"), "utf8")).toBe("start\nstart\n");   // no third start after the TERM
    } finally {
      if (existsSync(join(dir, "bun.pid"))) await sh(`kill -KILL ${pid("bun.pid")} 2>/dev/null; true`);
      p.kill();
    }
  }, 30_000);
});

describe("other edits while a restore or a grey is on its way (real overlap)", () => {
  test("his answer and the sweep come while the restore's read is out: the sweep's edit waits, nothing is put back, the card stays closed", async () => {
    const w = world();
    const open = await ask(w, "P08");
    await w.r.link.pauseCards("stop", PAUSE_STOP_MS);
    const link = w.r.restart();
    const h = hold(w, on("GET", open), true);
    const restore = link.unpauseCards();
    await h.reached;
    const close = link.answered({ item: "P08", question: "Q1", message: w.r.his("Filed it.").id }).then(() => link.sweep());
    await settle();
    h.release();
    expect(await restore).toBe(0);
    await close;
    expect(w.r.msg(open).components).toEqual([]);                    // never put back
    expect(w.r.state().messages[open].outcome).toBe("answered");
    expect(w.mem.file).toEqual({});
    expect(patches(w, open).every((c) => !("content" in c.body) || String(c.body.content).includes("answered"))).toBe(true);
  });

  test("the sweep's edit asked while the restore's own edit is at Discord goes after it, so the close wins", async () => {
    const w = world();
    const open = await ask(w, "P08");
    await w.r.link.pauseCards("stop", PAUSE_STOP_MS);
    const link = w.r.restart();
    const h = hold(w, on("PATCH", open));
    const restore = link.unpauseCards();
    await h.reached;                                                 // the restore's edit is out, not answered yet
    const n = patches(w, open).length;
    const close = link.answered({ item: "P08", question: "Q1", message: w.r.his("Filed it.").id }).then(() => link.sweep());
    await settle();
    expect(patches(w, open).length).toBe(n);                          // the close waits its turn in the card's queue
    h.release();
    expect(await restore).toBe(1);
    await close;
    const all = patches(w, open);
    expect(all.length).toBeGreaterThan(n);
    expect(all.at(-1)!.body.components).toEqual([]);                 // the close went last
    expect(w.r.msg(open).components).toEqual([]);
    expect(w.r.state().messages[open].outcome).toBe("answered");
    expect(w.mem.file).toEqual({});
  });

  test("a tap that comes while the restore's own edit is out waits for it: his answer lands last and the card stays answered", async () => {
    const w = world();
    const open = await ask(w, "P08");
    await w.r.link.pauseCards("stop", PAUSE_STOP_MS);
    const link = w.r.restart();
    const h = hold(w, on("PATCH", open));
    const restore = link.unpauseCards();
    await h.reached;                                                 // the restore's edit is out, not made yet
    const before = w.r.calls.length;
    const tap = w.r.tap(w.r.msg(open), w.r.ids(open)[0]);
    await settle();
    const early = w.r.calls.slice(before).filter((c) => c.path.startsWith("/interactions/"));
    expect(early.every((c) => c.body.type === 6)).toBe(true);        // only deferred meanwhile: nothing changed yet
    h.release();
    expect(await restore).toBe(1);
    expect(await tap).toBe("to Cain");
    await settle();
    expect(w.r.msg(open).components).toEqual([]);                    // his answer went last: no buttons put back over it
    expect(w.r.state().messages[open].outcome).toBe("answered");
    expect(w.mem.file).toEqual({});
  });

  test("a specialist's new buttons asked while the restore's read is out: they go after it, they stay, a tap on them is taken", async () => {
    const w = world();
    const btn = (label: string, custom_id: string) => ({ type: 2, style: 2, label, custom_id });
    const card = await w.r.link.addCard({ text: "Moved Swim to 4:30.", rows: [{ type: 1, components: [btn("Undo", "k:c:u1")] }], kind: "card" });
    const id = await w.r.link.show(card, { item: "none" });
    await w.r.link.pauseCards("stop", PAUSE_STOP_MS);
    expect(disabled(w, id)).toEqual([true]);
    const link = w.r.restart();
    const h = hold(w, on("GET", id), true);
    const restore = link.unpauseCards();
    await h.reached;
    const fresh = [{ type: 1, components: [btn("Undo all 3", "k:c:u3")] }];
    const edit = link.editButtons(card, fresh);
    await settle();
    h.release();
    expect(await restore).toBe(0);                                    // the newer edit was asked after its read: it stands down
    await edit;
    expect(w.r.msg(id).components).toEqual(fresh);                   // the newer buttons, not the old ones put back
    expect(await link.unpauseCards()).toBe(0);
    expect(w.mem.file).toEqual({});
    expect(await w.r.tap(w.r.msg(id), "k:c:u3")).not.toMatch(/refused/);
  });
});

describe("review round 2: the grey and the restore are each one operation in the card's edit queue", () => {
  const btn = (label: string, custom_id: string) => ({ type: 2, style: 2, label, custom_id });
  async function card(w: World) {
    const c = await w.r.link.addCard({ text: "Moved Swim to 4:30.", rows: [{ type: 1, components: [btn("Undo", "k:c:u1")] }], kind: "card" });
    return { c, id: await w.r.link.show(c, { item: "none" }) };
  }

  test("two edits queued before the pause: the grey reads after both, greys the newest buttons, and the restore puts the newest back", async () => {
    const w = world();
    const { c, id } = await card(w);
    const words = w.r.msg(id).content;
    const two = [{ type: 1, components: [btn("Undo both", "k:c:u2")] }];
    const three = [{ type: 1, components: [btn("Undo all 3", "k:c:u3")] }];
    const h = hold(w, on("PATCH", id));
    const a = w.r.link.editButtons(c, two);                           // out at Discord, not made yet
    await h.reached;
    const b = w.r.link.editButtons(c, three);                         // queued behind it
    const pause = w.r.link.pauseCards("stop", PAUSE_STOP_MS);
    await settle();
    h.release();
    await Promise.all([a, b]);
    expect(await pause).toBe(1);
    expect(w.r.msg(id).components[0].components.map((x: any) => [x.label, x.disabled])).toEqual([["Undo all 3", true]]);
    expect(w.mem.file[id].components).toEqual(three);                // never the buttons the first edit had
    expect(w.r.msg(id).content).toBe(words);
    expect(await w.r.restart().unpauseCards()).toBe(1);
    expect(w.r.msg(id).components).toEqual(three);
    expect(w.r.msg(id).content).toBe(words);
  });

  test("an edit asked while the grey's read is out goes only after the grey, and the restore leaves the newer buttons", async () => {
    const w = world();
    const { c, id } = await card(w);
    const n = patches(w, id).length;
    const h = hold(w, on("GET", id), true);
    const pause = w.r.link.pauseCards("update", PAUSE_STOP_MS);
    await h.reached;
    const fresh = [{ type: 1, components: [btn("Undo all 3", "k:c:u3")] }];
    const edit = w.r.link.editButtons(c, fresh);
    await settle();
    expect(patches(w, id).length).toBe(n);                            // the edit waits for the grey to finish
    h.release();
    expect(await pause).toBe(0);                                      // the newer edit was asked after its read: it stands down
    await edit;
    expect(w.r.msg(id).components).toEqual(fresh);
    expect(w.mem.file).toEqual({});
  });

  test("a tap answered while the restore's read is out: the card stays as the tap left it, nothing is put back", async () => {
    const w = world();
    const open = await ask(w, "P08");
    const msg = w.r.msg(open), id0 = w.r.ids(open)[0];
    await w.r.link.pauseCards("update", PAUSE_STOP_MS);
    w.r.later(PAUSE_BOUND_MS + MIN);
    const h = hold(w, on("GET", open), true);
    const restore = w.r.link.unpauseCards();
    await h.reached;
    expect(await w.r.tap(msg, id0)).toBe("to Cain");                  // the restore doesn't hold the tap key: answered now
    const after = snap(w, open);
    h.release();
    expect(await restore).toBe(0);
    expect(snap(w, open)).toEqual(after);                            // the tap's answer stands
    expect(w.r.msg(open).components).toEqual([]);
    expect(w.mem.file).toEqual({});
  });

  test("a tap waits for the grey that holds its card, then is answered against the card as it is", async () => {
    const w = world();
    const open = await ask(w, "P08");
    const msg = w.r.msg(open), id0 = w.r.ids(open)[0];
    const h = hold(w, on("PATCH", open));
    const pause = w.r.link.pauseCards("update", PAUSE_STOP_MS);
    await h.reached;                                                 // the grey's edit is out
    let tapped = false;
    const tap = w.r.tap(msg, id0).then((r) => { tapped = true; return r; });
    await settle();
    expect(tapped).toBe(false);                                      // behind the grey, never between its read and its edit
    h.release();
    expect(await pause).toBe(1);
    expect(await tap).toBe("to Cain");
    expect(w.r.msg(open).components).toEqual([]);                    // the tap's answer went last
    w.r.later(PAUSE_BOUND_MS + MIN);
    expect(await w.r.link.unpauseCards()).toBe(0);
    expect(w.r.msg(open).components).toEqual([]);
    expect(w.mem.file).toEqual({});
  });

  test("each grey has a token of its own: an entry from an older grey is never mistaken for the newer one", async () => {
    const w = world();
    const open = await ask(w, "P08");
    await w.r.link.pauseCards("update", PAUSE_STOP_MS);
    const first = w.mem.file[open].token;
    w.r.later(PAUSE_BOUND_MS + MIN);
    expect(await w.r.link.unpauseCards()).toBe(1);
    await w.r.link.pauseCards("update", PAUSE_STOP_MS);              // the same run, the same minute's clock: a new grey
    expect(w.mem.file[open].token).not.toBe(first);
    expect(w.mem.file[open].token).toMatch(/^[0-9a-f-]{36}$/);
  });

  test("a turn-away line at the stop is counted by the drain until Discord has it", async () => {
    const w = world();
    const open = await ask(w, "P08");
    const msg = w.r.msg(open), id0 = w.r.ids(open)[0];
    await w.r.link.pauseCards("stop", PAUSE_STOP_MS);
    const h = hold(w, (m, p) => m === "POST" && p.startsWith("/interactions/"));
    const tap = w.r.tap(msg, id0);
    await h.reached;
    expect(await w.r.link.drain(100)).toBe(1);
    h.release();
    expect(await tap).toBe("refused: restarting");
    expect(await w.r.link.drain(100)).toBe(0);
  });

  test("a grey whose turn in the queue comes after its deadline reads nothing and greys nothing", async () => {
    const w = world();
    const { c, id } = await card(w);
    const before = snap(w, id);
    const h = hold(w, on("PATCH", id));
    const edit = w.r.link.editButtons(c, before.components);
    await h.reached;
    expect(await w.r.link.pauseCards("update", 150)).toBe(0);
    await Bun.sleep(60);                                             // its turn comes surely after the deadline (timers and the clock differ by a tick)
    h.release();
    await edit;
    await settle();
    expect(w.r.calls.filter((x) => x.method === "GET" && x.path === `/channels/${DM}/messages/${id}`)).toEqual([]);
    expect(disabled(w, id)).toEqual([false]);
    expect(w.mem.file).toEqual({});
  });
});

describe("review round 1: the stop during a restore, taps at the stop, the bound inside each card's work", () => {
  test("a stop while the restore's read is out: its grey waits its turn, nothing is put back after it, the next start puts the card back", async () => {
    const w = world();
    const open = await ask(w, "P08");
    const before = snap(w, open);
    await w.r.link.pauseCards("update", PAUSE_STOP_MS);
    const link = w.r.restart();
    const h = hold(w, on("GET", open), true);
    const restore = link.unpauseCards();
    await h.reached;
    const t0 = performance.now();
    const stop = link.pauseCards("stop", PAUSE_STOP_MS);            // the stop's grey waits behind the restore in the card's queue
    await settle();
    h.release();
    expect(await restore).toBe(0);
    expect(await stop).toBe(1);                                      // still greyed: counted, its first buttons kept
    expect(performance.now() - t0).toBeLessThan(1_000);
    expect(disabled(w, open)).toEqual([true, true, true]);
    expect(w.mem.file[open].components).toEqual(before.components);
    expect(await link.unpauseCards()).toBe(0);
    expect(await w.r.restart().unpauseCards()).toBe(1);
    expect(snap(w, open)).toEqual(before);
  });

  test("a tap that comes during the stop is turned away at once with a line to tap again; nothing of it is done", async () => {
    const w = world();
    const open = await ask(w, "P08");
    const msg = w.r.msg(open), id0 = w.r.ids(open)[0];
    await w.r.link.pauseCards("stop", PAUSE_STOP_MS);
    expect(w.r.link.restarting).toBe(true);
    expect(await w.r.tap(msg, id0)).toBe("refused: restarting");
    const said = w.r.calls.filter((c) => c.path.startsWith("/interactions/")).at(-1)!.body;
    expect(said.type).toBe(4);
    expect(said.data.flags & 64).toBe(64);                           // only he sees it
    expect(said.data.content).toContain("Tap again in a few minutes");
    expect(w.r.relayed.join("\n")).not.toContain("tapped");
    expect(w.r.state().messages[open].outcome).toBeUndefined();
  });

  test("a tap being answered when the stop comes: the pause waits behind it within the bound, never greys after it; drain counts it", async () => {
    const w = world();
    const open = await ask(w, "P08");
    const h = hold(w, (m, p) => m === "POST" && p.startsWith("/interactions/"));
    const tap = w.r.tap(w.r.msg(open), w.r.ids(open)[0]);
    await h.reached;
    const t0 = performance.now();
    const [greyed, left] = await Promise.all([w.r.link.pauseCards("stop", 300), w.r.link.drain(300)]);
    expect(performance.now() - t0).toBeLessThan(1_000);
    expect(greyed).toBe(0);
    expect(left).toBe(1);
    h.release();
    expect(await tap).toBe("to Cain");
    await settle();
    expect(patches(w, open).some((c) => (c.body.components ?? []).some((r: any) => r.components?.some((b: any) => b.disabled)))).toBe(false);   // past its bound: never greyed
    expect(w.mem.file).toEqual({});
  });

  test("drain also waits for a tap-again reply that starts after it began, within the same bound", async () => {
    const w = world();
    const open = await ask(w, "P08");
    await w.r.link.pauseCards("stop", 50);                           // the stop: taps from here on are turned away
    const h = hold(w, (m, p) => m === "POST" && p.startsWith("/interactions/"));
    const first = w.r.tap(w.r.msg(open), w.r.ids(open)[0]);
    await h.reached;
    const drained = w.r.link.drain(2_000);                           // began with one reply out
    const h2 = hold(w, (m, p) => m === "POST" && p.startsWith("/interactions/"));
    const late = w.r.tap(w.r.msg(open), w.r.ids(open)[0]);          // a second one, after the drain began
    await h2.reached;
    let done = false;
    void drained.then(() => { done = true; });
    h.release();
    await first;
    await new Promise((r) => setTimeout(r, 100));
    expect(done).toBe(false);                                        // still waiting for the later reply
    h2.release();
    await late;
    expect(await drained).toBe(0);
  });

  test("drain ends as soon as the taps being answered finish", async () => {
    const w = world();
    const open = await ask(w, "P08");
    const h = hold(w, (m, p) => m === "POST" && p.startsWith("/interactions/"));
    const tap = w.r.tap(w.r.msg(open), w.r.ids(open)[0]);
    await h.reached;
    setTimeout(h.release, 50);
    const t0 = performance.now();
    expect(await w.r.link.drain(2_000)).toBe(0);
    expect(performance.now() - t0).toBeLessThan(1_000);
    expect(await tap).toBe("to Cain");
  });

  test("an early grey whose read comes back after its bound greys nothing and keeps nothing", async () => {
    const w = world();
    const open = await ask(w, "P08");
    const before = snap(w, open);
    const h = hold(w, on("GET", open), true);
    expect(await w.r.link.pauseCards("update", 200)).toBe(0);
    h.release();
    await settle();
    expect(patches(w, open)).toEqual([]);
    expect(snap(w, open)).toEqual(before);
    expect(w.mem.file).toEqual({});
  });
});

describe("review round 1: a grey Discord confirmed, one it didn't, and a record that can't be read", () => {
  const siteAnswer = (w: World, card: string) => w.r.link.siteTap({ card, rev: "x", revOf: () => "x", choice: 0, label: "Filed", strong: true, nonce: "n2", id: 2, at: w.r.t.now });

  test("an edit Discord may not have made stays pending, and his site's answer isn't turned away for a restart", async () => {
    const w = world();
    const open = await ask(w, "P08");
    w.r.failing.add(`PATCH /channels/${DM}/messages/${open}`);
    expect(await w.r.link.pauseCards("update", PAUSE_STOP_MS)).toBe(0);
    expect(w.mem.file[open].state).toBe("pending");
    const v = await siteAnswer(w, open);
    expect(String(v.why ?? "")).not.toContain("restarting");
  });

  test("Discord's definite no keeps no entry; a confirmed grey is marked greyed", async () => {
    const w = world();
    const a = await ask(w, "P08");
    w.r.refusing.add(`PATCH /channels/${DM}/messages/${a}`);
    expect(await w.r.link.pauseCards("update", PAUSE_STOP_MS)).toBe(0);
    expect(w.mem.file).toEqual({});
    w.r.refusing.clear();
    expect(await w.r.link.pauseCards("update", PAUSE_STOP_MS)).toBe(1);
    expect(w.mem.file[a].state).toBe("greyed");
  });

  test("a record that can't be read: nothing is greyed or put back, and it is never written over; once it reads, all is put back", async () => {
    const w = world();
    const a = await ask(w, "P08");
    const before = snap(w, a);
    await w.r.link.pauseCards("stop", PAUSE_STOP_MS);
    const kept = copy(w.mem.file), saves = w.mem.saves;
    w.mem.broken = true;
    const link = w.r.restart();
    expect(await link.unpauseCards()).toBe(0);
    expect(w.r.logs.join("\n")).toContain("can't read its record of greyed cards");
    const both = mixed(w);
    expect(await link.pauseCards("update", PAUSE_STOP_MS)).toBe(0);
    expect(disabled(w, both)).toEqual([false, false]);              // nothing greyed it can't record
    expect(w.mem.saves).toBe(saves);
    w.mem.broken = false;
    expect(w.mem.file).toEqual(kept);
    expect(await w.r.restart().unpauseCards()).toBe(1);
    expect(snap(w, a)).toEqual(before);
  });
});

describe("paused.json", () => {
  test("written whole and read back; no file is empty; one that can't be read whole throws, never read as empty", () => {
    const dir = mkdtempSync(join(tmpdir(), "paused-"));
    const path = join(dir, "paused.json");
    const f = pauseFile(path);
    expect(f.load()).toEqual({});
    const e = { components: [], at: 1, boot: "b", why: "stop" as const, token: "t1", state: "greyed" as const };
    f.save({ "123": e });
    expect(f.load()).toEqual({ "123": e });
    expect(existsSync(`${path}.tmp`)).toBe(false);
    for (const bad of ["{", "[]", JSON.stringify({ cards: { "123": e, "x": e } }), JSON.stringify({ cards: { "456": { ...e, why: "other" } } }),
      JSON.stringify({ cards: { "456": { ...e, state: undefined } } }), JSON.stringify({ cards: { "456": { ...e, token: "" } } })]) {
      writeFileSync(path, bad);
      expect(() => f.load()).toThrow();
    }
  });
});
