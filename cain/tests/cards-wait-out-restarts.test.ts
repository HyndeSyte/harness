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
import { digest, emptyState, Link, RESUME, STOP, type State } from "../rootfs/opt/cain/link/core";
import { answerable, greyedComponents, greyIds, NEVER_GREYED, PAUSE_BOUND_MS, PAUSE_EARLY_MS, PAUSE_EXIT_MS, PAUSE_PENDING_GRACE_MS, PAUSE_STOP_MS, PAUSE_STUCK_MS, pauseFile, type Paused, shapeOf } from "../rootfs/opt/cain/link/pause";
import { registerInstalls, KEEPER_WATCHES } from "../rootfs/opt/cain/link/ship-pass";
import { claimFor } from "../rootfs/opt/cain/ship-token";
import { BOT, DAY, DM, keeperHolds, MIN, OWNER, pendingWith, rig } from "./link-rig";

const ROOT = join(import.meta.dir, "..");
const src = (p: string) => readFileSync(join(ROOT, p), "utf8");
const copy = <T>(o: T): T => JSON.parse(JSON.stringify(o));
// The custom ids a grey of these components disables: all an entry keeps of them (PR 284 review round 1).
const idsOf = (components: any[]) => greyIds(components);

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
    expect(w.mem.file[open]).toMatchObject({ ids: idsOf(before.open.components), why: "stop", state: "greyed" });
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
    expect(w.mem.file[open].ids).toEqual(idsOf(before.components));  // never the greyed buttons as its own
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
    expect(w.mem.file[bId].ids).toEqual(idsOf(before.b.components));
    expect(w.mem.file[a].ids).toEqual(idsOf(before.a.components));
    expect(await first.unpauseCards()).toBe(0);                      // a stopping link puts nothing back
    expect(await w.r.restart().unpauseCards()).toBe(2);
    expect(snap(w, a)).toEqual(before.a);
    expect(snap(w, bId)).toEqual(before.b);
    expect(w.mem.file).toEqual({});
  });
});

describe("the early grey, when a Ship run that installs Cain is let through", () => {
  test("no restart follows: this run of the link puts the cards back after its bound (2 minutes), not before", async () => {
    const w = world();
    const open = await ask(w, "P08");
    const before = snap(w, open);
    await w.r.link.pauseCards("update", PAUSE_STOP_MS);
    expect(w.r.msg(open).content).toBe(before.content);
    expect(disabled(w, open)).toEqual([true, true, true]);
    expect(PAUSE_BOUND_MS).toBe(2 * MIN);
    w.r.later(MIN);
    expect(await w.r.link.unpauseCards()).toBe(0);                   // the install may still come
    expect(disabled(w, open)).toEqual([true, true, true]);
    w.r.later(PAUSE_BOUND_MS - MIN);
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
    const next = w.r.restart();
    expect(await next.unpauseCards()).toBe(0);
    expect(Object.keys(w.mem.file)).toEqual([open]);                 // PR 284 round 1: a pending entry waits out a grace first
    w.r.later(PAUSE_PENDING_GRACE_MS);
    expect(await next.unpauseCards()).toBe(0);
    expect(patches(w, open).length).toBe(n);
    expect(snap(w, open)).toEqual(before);
    expect(w.mem.file).toEqual({});
  });

  test("review round 2: the run script's TERM trap ends bg_wait's child right after the link, run for real", async () => {
    const run = src("rootfs/etc/services.d/cain/run").replace(/\r\n/g, "\n");
    const line = (re: RegExp) => re.exec(run)![0];
    const dir = mkdtempSync(join(tmpdir(), "bgwait-"));
    writeFileSync(join(dir, "child.sh"), `#!/bin/bash
echo $$ > "${dir}/child.pid"
trap 'echo term > "${dir}/child.term"; exit 0' TERM
while true; do sleep 1 & wait $!; done
`, { mode: 0o755 });
    writeFileSync(join(dir, "t.sh"), `#!/bin/bash
set -o errexit -o nounset
echo $$ > "${dir}/run.pid"
link_loop=""
term_caught=""
stop_asked() { :; }
${line(/^link_stop\(\) \{.*\}$/m)}
${line(/^bg_pid=""$/m)}
${line(/^bg_stop\(\) \{.*\}$/m)}
${line(/^trap 'term_caught=1; link_stop; bg_stop;.*$/m)}
${line(/^bg_wait\(\) \{.*\}$/m)}
bg_wait "${dir}/child.sh" || true
echo after > "${dir}/after"
`);
    const p = Bun.spawn(["bash", join(dir, "t.sh")], { stdout: "ignore", stderr: "ignore" });
    try {
      for (let i = 0; i < 100 && !existsSync(join(dir, "child.pid")); i++) await Bun.sleep(50);
      await Bun.spawn(["bash", "-c", `kill -TERM ${readFileSync(join(dir, "run.pid"), "utf8").trim()}`]).exited;
      await p.exited;
      for (let i = 0; i < 40 && !existsSync(join(dir, "child.term")); i++) await Bun.sleep(50);
      expect(existsSync(join(dir, "child.term"))).toBe(true);        // the child had the TERM
      expect(existsSync(join(dir, "after"))).toBe(false);            // the script ended on the TERM, not after the step
      const alive = () => Bun.spawn(["bash", "-c", `kill -0 ${readFileSync(join(dir, "child.pid"), "utf8").trim()} 2>/dev/null`]).exited;
      let gone = false;
      for (let i = 0; i < 40 && !gone; i++) { gone = (await alive()) !== 0; if (!gone) await Bun.sleep(50); }
      expect(gone).toBe(true);                                         // nothing of the step left running
    } finally {
      p.kill();
      if (existsSync(join(dir, "child.pid"))) await Bun.spawn(["bash", "-c", `kill -KILL ${readFileSync(join(dir, "child.pid"), "utf8").trim()} 2>/dev/null; true`], { stdout: "ignore", stderr: "ignore" }).exited;
    }
  }, 15_000);

  test("main.ts exits on SIGTERM after the bounded pause; the run script hands the stop to the link first", () => {
    const main = src("rootfs/opt/cain/link/main.ts");
    expect(main).toContain('process.on("SIGTERM", () => {');
    expect(main).toContain('link.pauseCards("stop", PAUSE_STOP_MS)');
    expect(main).toContain("link.drain(PAUSE_STOP_MS)");               // the taps already taken get the same bound
    expect(main).toContain("setTimeout(exit, PAUSE_EXIT_MS);");         // PR 284 round 1: before s6's kill at 3 seconds
    expect(PAUSE_EXIT_MS).toBeGreaterThan(PAUSE_STOP_MS);
    expect(PAUSE_EXIT_MS).toBeLessThanOrEqual(2_700);
    expect(main).toContain("exiting while a tap was still being answered: ${what}");
    expect(main).toMatch(/ready: \(\) => \{[\s\S]{0,300}link\.unpauseCards\(\)/);
    const run = src("rootfs/etc/services.d/cain/run");
    expect(run).toContain("trap 'term_caught=1; link_stop; bg_stop; stop_asked; trap - TERM; kill -TERM $$' TERM");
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

  // The same for every other background service (Dec 22): each block of the run script that starts one, as it is there,
  // with a stand-in bun that crashes, then is killed, then ends cleanly, and a sleep that fails once.
  const SERVICES: [name: string, pause: number, args: string][] = [
    ["Discord upkeep", 60, "$OPT/discord/upkeep.ts"], ["Discord broker", 2, "$OPT/discord/broker-main.ts"],
    ["record keeper", 10, "$OPT/record/main.ts"], ["site feed", 10, "$OPT/feed/main.ts"], ["PC job keeper", 10, "$OPT/pcjobs/main.ts"],
    ["review runner", 10, "$OPT/review/main.ts"], ["security watch", 10, "/opt/cain/security/main.ts run"], ["probe", 10, "$OPT/probe/main.ts loop"],
    ["data upkeep", 85500, "$OPT/data-upkeep.ts"],
  ];
  const runScript = () => src("rootfs/etc/services.d/cain/run").replace(/\r\n/g, "\n");
  test("no background service runs in a loop without the guard", () => {
    const code = runScript().split("\n").filter((l) => !/^\s*#/.test(l)).join("\n");
    expect([...code.matchAll(/^\s*service_loop "([^"]+)" (\d+) /gm)].map((m) => [m[1], Number(m[2])]).sort()).toEqual(SERVICES.map(([n, s]) => [n, s]).sort());
    // Each loop's pid is kept for the EXIT trap, which a TERM reaches too (PR 320 round 1, point 2).
    expect(code.match(/svc_pids="\$svc_pids \$!"/g)?.length).toBe(SERVICES.length);
    expect(code).toMatch(/^trap 'rc=\$\?; svc_stop 2>\/dev\/null \|\| true; /m);
    expect(code).toMatch(/^trap '.*; trap - TERM; kill -TERM \$\$' TERM$/m);
    expect(code).not.toMatch(/while true; do\s+(\S+=\S+ )*bun [^\n&|]*(2>&1)?\s*;/);   // the bare form; the link's own loop puts its bun behind &
  });

  test("the run script's other service loops, run for real under errexit: each starts its service again after a crash, a kill and a clean end, and says each end by name and code only", async () => {
    const run = runScript();
    const fn = /^service_loop\(\) \{[\s\S]*?^\}$/m.exec(run)![0];
    const blocks = SERVICES.map(([name]) => {
      const at = run.indexOf(`service_loop "${name}" `);
      const line = run.slice(run.lastIndexOf("\n", at) + 1, run.indexOf("\n", at));
      return line.endsWith("&") ? line : run.slice(run.lastIndexOf("\n(\n", at) + 1, run.indexOf("\n) &", at) + 4);
    });
    const dir = mkdtempSync(join(tmpdir(), "svcloops-")).replace(/\\/g, "/");
    mkdirSync(join(dir, "bin"));
    // Which service this is, by its first argument's folder and file; its nth start ends its nth way.
    writeFileSync(join(dir, "bin/bun"), `#!/bin/bash
f="${dir}/starts.$(printf '%s' "$*" | tr -c 'a-z' '_')"
echo "$*" >> "$f"
case "$(wc -l < "$f" | tr -d ' ')" in 1) echo "secret-output"; exit 1 ;; 2) kill -KILL $$ ;; *) exit 0 ;; esac
`, { mode: 0o755 });
    writeFileSync(join(dir, "t.sh"), `#!/bin/bash
set -o errexit -o errtrace -o nounset -o pipefail
PATH="$(cd "${dir}/bin" && pwd):$PATH"; export PATH
OPT=/opt/cain; TOKEN_FILE=/nowhere; CAIN_AS=/opt/cain/as-cain
relay() { echo "$1" >> "${dir}/relays"; }
read() { return 142; }                                                # read's timeout, not waited out either
bashio::config() { echo "option-$1"; }
bashio::log.warning() { echo "$*" >> "${dir}/log"; }
mkdir() { return 1; }                                                 # the review runner's folder can't be made either
# The loop's own pause, not waited out: noted, failing the first time; the third ends this service's loop, and the test.
sleep() { [ -n "\${name:-}" ] || return 0; naps=$(( \${naps:-0} + 1 )); echo "$name $1" >> "${dir}/pauses"; [ "$naps" -lt 3 ] || { echo "$name" >> "${dir}/done"; exit 0; }; [ "$naps" -gt 1 ]; }
${fn}
${blocks.join("\n")}
wait
`);
    const p = Bun.spawn(["bash", join(dir, "t.sh")], { stdout: "pipe", stderr: "pipe", timeout: 25_000 });
    expect([await p.exited, (await new Response(p.stderr).text()).replace(/.*Killed.*\n/g, "")]).toEqual([0, ""]);
    const lines = (f: string) => readFileSync(join(dir, f), "utf8").trim().split("\n");
    expect(lines("done").sort()).toEqual(SERVICES.map(([n]) => n).sort());
    const log = lines("log"), pauses = lines("pauses");
    for (const [name, pause, args] of SERVICES) {
      const cmd = args.replace("$OPT", "/opt/cain");
      expect(lines(`starts.${cmd.replace(/[^a-z]/g, "_")}`)).toEqual([cmd, cmd, cmd]);
      expect(pauses.filter((l) => l.startsWith(`${name} `))).toEqual(Array(3).fill(`${name} ${pause}`));
      expect(log.filter((l) => l.startsWith(`Cain's ${name} ended`)))
        .toEqual([1, 137, 0].map((rc) => `Cain's ${name} ended (exit ${rc}): starting it again in ${pause} seconds`));
    }
    expect(log.length).toBe(SERVICES.length * 3 + 1);                 // and the folder that couldn't be made
    expect(existsSync(join(dir, "relays"))).toBe(false);              // three ends in a row aren't a crash loop
    expect(log.join("\n")).not.toMatch(/secret-output|option-/);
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
    expect(w.mem.file[id].ids).toEqual(idsOf(three));                // never the buttons the first edit had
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

  test("a tap that comes while the restore's read is out waits for the restore (PR 284 round 1: it holds the tap lock), then is answered last", async () => {
    const w = world();
    const open = await ask(w, "P08");
    const msg = w.r.msg(open), id0 = w.r.ids(open)[0];
    await w.r.link.pauseCards("update", PAUSE_STOP_MS);
    w.r.later(PAUSE_BOUND_MS + MIN);
    const h = hold(w, on("GET", open), true);
    const restore = w.r.link.unpauseCards();
    await h.reached;
    let tapped = false;
    const tap = w.r.tap(msg, id0).then((r) => { tapped = true; return r; });
    await settle();
    expect(tapped).toBe(false);                                      // behind the restore, never between its read and its edit
    h.release();
    expect(await restore).toBe(1);
    expect(await tap).toBe("to Cain");
    await settle();
    expect(w.r.msg(open).components).toEqual([]);                    // the tap's answer went last: no buttons put back over it
    expect(w.r.state().messages[open].outcome).toBe("answered");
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
    expect(w.mem.file[open].ids).toEqual(idsOf(before.components));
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
    const e = { ids: [{ id: "k:a:1", was: false }], shape: "s", at: 1, boot: "b", why: "stop" as const, token: "t1", state: "greyed" as const };
    f.save({ "123": e });
    expect(f.load()).toEqual({ "123": e });
    expect(existsSync(`${path}.tmp`)).toBe(false);
    for (const bad of ["{", "[]", JSON.stringify({ cards: { "123": e, "x": e } }), JSON.stringify({ cards: { "456": { ...e, why: "other" } } }),
      JSON.stringify({ cards: { "456": { ...e, state: undefined } } }), JSON.stringify({ cards: { "456": { ...e, token: "" } } }),
      JSON.stringify({ cards: { "456": { ...e, ids: [{ id: 1 }] } } }), JSON.stringify({ cards: { "456": { ...e, shape: undefined } } })]) {
      writeFileSync(path, bad);
      expect(() => f.load()).toThrow();
    }
  });
});

// PR 284 review round 1: Stop stays tappable, the restore works on what Discord shows now under the tap lock, a pending
// entry waits out a grace, a stuck card is told, the stop's saves fit its bound, the early bound holds at its deadline,
// and the edit counter is pruned.
function custom(w: World, components: any[], content = "Pick one.") {
  const id = w.r.snowflake();
  w.r.posted[id] = { id, content, components: copy(components), author: { id: BOT } };
  const s = w.r.state();
  s.dm ??= DM; s.bot ??= BOT; s.owner ??= OWNER;                     // as the link knows them once it has posted
  s.messages[id] = { digest: digest(content, components), until: w.r.t.now + 30 * DAY, kind: "notice", item: "none", question: "note",
    posted: w.r.t.now, expires: null, buttons: true, labels: [] };
  w.r.setState(s);
  return id;
}
const withStop = [
  { type: 1, components: [{ type: 2, style: 1, label: "Got it", custom_id: "k:n:gotit" }] },
  { type: 1, components: [{ type: 2, style: 4, label: "Stop", custom_id: STOP }] },
];
const stopOf = (w: World, id: string) => w.r.msg(id).components.flatMap((r: any) => r.components).find((b: any) => b.custom_id === STOP);

describe("review round 1 of PR 284: Stop and Resume stay tappable", () => {
  test("never greyed, early or at the stop; only the answer buttons are kept in the entry; core's ids are the ones kept", async () => {
    expect([...NEVER_GREYED].sort()).toEqual([RESUME, STOP].sort());
    const w = world();
    const id = custom(w, withStop);
    const onlyStop = custom(w, [withStop[1]]);
    expect(await w.r.link.pauseCards("update", PAUSE_STOP_MS)).toBe(1);
    expect(stopOf(w, id).disabled).toBeUndefined();
    expect(w.r.msg(id).components[0].components[0].disabled).toBe(true);
    expect(w.mem.file[id].ids).toEqual([{ id: "k:n:gotit", was: false }]);
    expect(patches(w, onlyStop)).toEqual([]);                         // nothing on it to grey
    expect(await w.r.link.pauseCards("stop", PAUSE_STOP_MS)).toBe(1);
    expect(stopOf(w, id).disabled).toBeUndefined();
  });

  test("review round 2: an answer from his site during the stop is looked at by its chosen id first; only Stop and Turn back on go on", async () => {
    const w = world();
    const open = await ask(w, "P08");
    await w.r.link.pauseCards("stop", PAUSE_STOP_MS);
    const v = await w.r.link.siteTap({ card: open, rev: "x", revOf: () => "x", choice: 0, label: "Filed", strong: true, nonce: "n9", id: 9, at: w.r.t.now });
    expect(v).toMatchObject({ state: "refused", open: true });
    expect(v.why).toContain("Cain is restarting");
    expect(w.r.calls.filter((c) => c.method === "GET" && c.path.endsWith(`/messages/${open}`)).length).toBe(1);   // only the grey's read
    // The site offers no Stop or Turn back on choice today (siteChoices leaves them out), so the order is pinned here: the
    // chosen id is read before the stopping refusal, and those two go on to the ordinary path, as a tap on Discord does.
    const core = src("rootfs/opt/cain/link/core.ts");
    const at = core.indexOf("  async siteTap(a:");
    const body = core.slice(at, core.indexOf("  private async siteTapNow(", at));
    expect(body).toMatch(/if \(this\.stopping\) \{\s+const chosen = siteChoices\(this\.d\.load\(\), a\.card, this\.d\.now\(\)\)\?\.choices\[a\.choice\]\?\.id;\s+if \(chosen !== STOP && chosen !== RESUME\) return \{ state: "refused", why: SITE_RESTART_WHY, open: true \};\s+\}\s+return this\.tracked\(this\.siteTapNow\(a\)/);
  });

  test("a Stop tap during the early window is taken, and one during the stop itself too", async () => {
    const w = world();
    const id = custom(w, withStop);
    await w.r.link.pauseCards("update", PAUSE_EARLY_MS);
    await w.r.tap(w.r.msg(id), STOP);
    expect(w.r.stop.stopped).toBe(true);
    expect(w.r.ephemerals().some((b: any) => String(b?.content ?? "").includes("restarting"))).toBe(false);
    const w2 = world();
    const id2 = custom(w2, withStop);
    await w2.r.link.pauseCards("stop", PAUSE_STOP_MS);
    expect(await w2.r.tap(w2.r.msg(id2), STOP)).not.toBe("refused: restarting");
    expect(w2.r.stop.stopped).toBe(true);
    // Any other tap at the stop is still turned away.
    expect(await w2.r.tap(w2.r.msg(id2), "k:n:gotit")).toBe("refused: restarting");
  });

  test("the early grey's Ship run cancelled by the hook: the cards come back at once, not after the bound", async () => {
    const w = world();
    const open = await ask(w, "P08");
    const before = snap(w, open);
    await w.r.link.pauseCards("update", PAUSE_EARLY_MS);
    expect(await w.r.link.unpauseCards()).toBe(0);
    expect(await w.r.link.endEarly()).toBe(1);
    expect(snap(w, open)).toEqual(before);
    expect(w.mem.file).toEqual({});
    expect(src("rootfs/opt/cain/link/main.ts")).toMatch(/b\?\.cancel[\s\S]{0,120}link\.endEarly\(\)/);
  });
});

describe("review round 1 of PR 284: the restore un-greys what Discord shows now", () => {
  const rowsOf = () => [
    { type: 1, components: [{ type: 2, style: 1, label: "Apply", custom_id: "k:a:1", emoji: { name: "✅" } }, { type: 2, style: 2, label: "Leave it", custom_id: "k:c:1" }] },
    { type: 1, components: [{ type: 3, custom_id: "k:s:1", placeholder: "Pick", options: [{ label: "One", value: "1" }, { label: "Two", value: "2" }] }] },
  ];
  // Review round 2 of PR 284, cut: an open card whose tree changed in any way while greyed (a label, an emoji, an
  // option, its text) is never edited; it stays greyed, its entry is kept, and the stuck line reaches him.
  const changes: [string, (c: any[]) => void][] = [
    ["label", (c) => { c[0].components[1].label = "Leave it as is"; }],
    ["emoji", (c) => { c[0].components[0].emoji = { name: "👍" }; }],
    ["options", (c) => { c[1].components[0].options.push({ label: "Three", value: "3" }); }],
    ["text display", (c) => { c.unshift({ type: 10, content: "Moved to Thursday." }); }],
    ["two labels swapped, their ids kept", (c) => { const [a, b] = c[0].components; [a.label, b.label] = [b.label, a.label]; }],
  ];
  const stays = async (change: (c: any[]) => void) => {
    const w = world();
    const id = custom(w, rowsOf(), "Move the dentist to Thursday?");
    const s = w.r.state();
    s.messages[id].q = { q: "Move the dentist to Thursday?" } as any;
    w.r.setState(s);
    await w.r.link.pauseCards("stop", PAUSE_STOP_MS);
    const now = copy(w.r.msg(id).components);
    change(now);
    w.r.posted[id].components = copy(now);
    const n = patches(w, id).length;
    const link = w.r.restart();
    expect(await link.unpauseCards()).toBe(0);
    expect(patches(w, id).length).toBe(n);                           // not edited
    expect(w.r.msg(id).components).toEqual(now);                     // stays greyed, the change as Discord shows it
    expect(Object.keys(w.mem.file)).toEqual([id]);                   // kept
    w.r.later(PAUSE_STUCK_MS);
    await link.unpauseCards();
    expect(w.r.cards().filter((m: any) => /greyed for Cain's restart/.test(String(m.content))).length).toBe(1);
    expect(patches(w, id).length).toBe(n);                           // still never edited
    expect(w.mem.file).toEqual({});
  };
  for (const [what, change] of changes) {
    test(`an open card whose ${what} changed while greyed stays greyed, its entry kept, and he is told after the stuck bound`, () => stays(change));
    test(`a closed card whose ${what} changed while greyed stays as it is`, async () => {
      const w = world();
      const id = custom(w, rowsOf());
      await w.r.link.pauseCards("stop", PAUSE_STOP_MS);
      const now = copy(w.r.msg(id).components);
      change(now);
      w.r.posted[id].components = copy(now);
      const s = w.r.state();
      Object.assign(s.messages[id], { outcome: "replaced", why: "replaced" });
      w.r.setState(s);
      const n = patches(w, id).length;
      expect(await w.r.restart().unpauseCards()).toBe(0);
      expect(patches(w, id).length).toBe(n);
      expect(w.r.msg(id).components).toEqual(now);
      expect(w.mem.file).toEqual({});
    });
  }

  test("an open card that can't be put back safely (only some greyed ids left) keeps its entry, and the stuck line reaches him", async () => {
    const w = world();
    const id = custom(w, rowsOf(), "Move the dentist to Thursday?");
    const s = w.r.state();
    s.messages[id].q = { q: "Move the dentist to Thursday?" } as any;
    w.r.setState(s);
    await w.r.link.pauseCards("stop", PAUSE_STOP_MS);
    const now = copy(w.r.msg(id).components);
    now[0].components.splice(1, 1);                                  // "Leave it" taken off, the rest still greyed
    w.r.posted[id].components = copy(now);
    const link = w.r.restart();
    expect(await link.unpauseCards()).toBe(0);
    expect(Object.keys(w.mem.file)).toEqual([id]);                   // kept
    expect(w.r.msg(id).components).toEqual(now);                     // nothing edited
    w.r.later(PAUSE_STUCK_MS);
    await link.unpauseCards();
    expect(w.r.cards().filter((m: any) => /greyed for Cain's restart/.test(String(m.content))).length).toBe(1);
    expect(w.r.msg(id).components).toEqual(now);                     // still never edited from a copy
    expect(w.mem.file).toEqual({});
  });

  test("what Discord added itself doesn't count, and is kept: only disabled comes back on exactly the greyed ids", async () => {
    const w = world();
    const rows = rowsOf();
    rows[0].components[1] = { ...rows[0].components[1], disabled: true } as any;   // off before the grey: stays off
    const id = custom(w, rows);
    await w.r.link.pauseCards("stop", PAUSE_STOP_MS);
    expect(w.mem.file[id].ids.map((x) => x.id)).toEqual(["k:a:1", "k:s:1"]);
    let n = 100;
    const added = (v: any): any => Array.isArray(v) ? v.map(added) : v && typeof v === "object"
      ? { ...Object.fromEntries(Object.entries(v).map(([k, x]) => [k, added(x)])), ...(v.type ? { id: n++ } : {}), ...(v.type === 3 ? { min_values: 1, max_values: 1 } : {}) } : v;
    w.r.posted[id].components = added(w.r.msg(id).components);
    const shown = copy(w.r.msg(id).components);
    expect(await w.r.restart().unpauseCards()).toBe(1);
    const back = w.r.msg(id).components;
    expect(typeof back[0].id).toBe("number");
    expect(back[0].id).toBe(shown[0].id);                              // Discord's own fields as Discord has them now
    expect(back[1].components[0].max_values).toBe(1);
    expect(back[0].components.map((b: any) => b.disabled)).toEqual([undefined, true]);
    expect(back[1].components[0].disabled).toBeUndefined();
    expect(back[1].components[0].options).toEqual(rowsOf()[1].components[0].options);
    expect(shapeOf(back)).toBe(shapeOf(rows));
  });
});

describe("review round 1 of PR 284: the restore takes the card's tap lock", () => {
  test("a tap already being answered when the restore starts: the restore waits, and the answered card never gets its buttons back", async () => {
    const w = world();
    const open = await ask(w, "P08");
    const msg = w.r.msg(open), id0 = w.r.ids(open)[0];
    await w.r.link.pauseCards("update", PAUSE_STOP_MS);
    w.r.later(PAUSE_BOUND_MS + MIN);
    const h = hold(w, (m, p) => m === "POST" && p.startsWith("/interactions/"));
    const tap = w.r.tap(msg, id0);
    await h.reached;                                                 // his answer is out at Discord
    const reads = w.r.calls.filter((c) => c.method === "GET" && c.path.endsWith(`/messages/${open}`)).length;
    const restore = w.r.link.unpauseCards();
    await settle();
    expect(w.r.calls.filter((c) => c.method === "GET" && c.path.endsWith(`/messages/${open}`)).length).toBe(reads);   // waits for the tap
    h.release();
    expect(await tap).toBe("to Cain");
    expect(await restore).toBe(0);
    expect(w.r.msg(open).components).toEqual([]);
    expect(w.r.state().messages[open].outcome).toBe("answered");
    expect(w.mem.file).toEqual({});
  });

  test("an answer from his site that comes while the restore is out waits for it, and lands last", async () => {
    const w = world();
    const open = await ask(w, "P08");
    await w.r.link.pauseCards("stop", PAUSE_STOP_MS);
    const link = w.r.restart();
    const h = hold(w, on("GET", open), true);
    const restore = link.unpauseCards();
    await h.reached;
    let done = false;
    const site = link.siteTap({ card: open, rev: "x", revOf: () => "x", choice: 0, label: "Filed", strong: true, nonce: "n1", id: 1, at: w.r.t.now })
      .then((v) => { done = true; return v; });
    await settle();
    expect(done).toBe(false);
    h.release();
    expect(await restore).toBe(1);
    expect((await site).state).toBe("applied");
    expect(w.r.state().messages[open].outcome).toBe("answered");
    expect(answerable(w.r.msg(open).components)).toBe(false);        // never given its buttons back after his answer
    expect(w.mem.file).toEqual({});
  });
});

describe("review round 1 of PR 284: a pending entry waits out a grace", () => {
  test("the old grey lands after the new run's first read: the entry was kept, and the card ends up with its buttons back", async () => {
    const w = world();
    const open = await ask(w, "P08");
    const before = snap(w, open);
    w.r.failing.add(`PATCH /channels/${DM}/messages/${open}`);       // the grey's answer never came: it may still land
    await w.r.link.pauseCards("stop", PAUSE_STOP_MS);
    expect(w.mem.file[open].state).toBe("pending");
    w.r.failing.clear();
    const link = w.r.restart();
    expect(await link.unpauseCards()).toBe(0);                       // shows its buttons: kept, looked at again
    expect(Object.keys(w.mem.file)).toEqual([open]);
    w.r.posted[open].components = greyedComponents(before.components); // the old process's grey lands late
    w.r.later(MIN);
    expect(await link.unpauseCards()).toBe(1);
    expect(snap(w, open)).toEqual(before);
    expect(w.mem.file).toEqual({});
  });
});

describe("review round 1 of PR 284: cards never stay greyed silently", () => {
  const told = (w: World) => w.r.cards().filter((m: any) => /greyed for Cain's restart|greyed for a restart/.test(String(m.content)));
  test("a card that can't be put back for 30 minutes is told once by what it asked, no ids, and its entry dropped", async () => {
    const w = world();
    const open = await ask(w, "P08");
    await w.r.link.pauseCards("stop", PAUSE_STOP_MS);
    const link = w.r.restart();
    w.r.failing.add(`GET /channels/${DM}/messages/${open}`);
    expect(await link.unpauseCards()).toBe(0);
    w.r.later(29 * MIN);
    expect(await link.unpauseCards()).toBe(0);
    expect(told(w)).toEqual([]);
    expect(w.mem.file[open].failing).toBeDefined();
    w.r.later(MIN);
    await link.unpauseCards();
    const lines = told(w);
    expect(lines.length).toBe(1);
    expect(lines[0].content).toContain("Is the business-license packet filed?");
    expect(lines[0].content).not.toContain(open);
    expect(w.mem.file).toEqual({});
    w.r.later(MIN);
    await link.unpauseCards();
    expect(told(w).length).toBe(1);                                  // once
  });

  test("review round 2: a specialist's card dropped at the cap is only told of, never edited from the link's stored copy", async () => {
    const w = world();
    const id = custom(w, [{ type: 1, components: [{ type: 2, style: 1, label: "Apply", custom_id: "k:a:7" }, { type: 2, style: 2, label: "Leave it", custom_id: "k:c:7" }] }]);
    const s = w.r.state();
    s.cards["7"] = { text: "Move the dentist to Thursday?", rows: copy(w.r.msg(id).components), kind: "approval", created: w.r.t.now, shown: id } as any;
    s.messages[id] = { ...s.messages[id], kind: "card", card: 7, labels: ["Apply", "Leave it"] };
    w.r.setState(s);
    await w.r.link.pauseCards("stop", PAUSE_STOP_MS);
    const link = w.r.restart();
    w.r.failing.add(`GET /channels/${DM}/messages/${id}`);
    await link.unpauseCards();
    w.r.later(PAUSE_STUCK_MS);
    await link.unpauseCards();
    expect(told(w)[0].content).toContain("Move the dentist to Thursday?");
    expect(answerable(w.r.msg(id).components)).toBe(false);          // still greyed: no edit from an old copy
    expect(patches(w, id).length).toBe(1);                            // only the grey
    expect(w.mem.file).toEqual({});
  });

  test("a record that can't be read for 30 minutes is told once", async () => {
    const w = world();
    await ask(w, "P08");
    await w.r.link.pauseCards("stop", PAUSE_STOP_MS);
    const link = w.r.restart();
    w.mem.broken = true;
    await link.unpauseCards();
    w.r.later(PAUSE_STUCK_MS);
    await link.unpauseCards();
    w.r.later(MIN);
    await link.unpauseCards();
    expect(w.r.cards().filter((m: any) => String(m.content).includes("can't read his note of the cards he greyed")).length).toBe(1);
  });
});

describe("review round 1 of PR 284: the stop's bound, the early bound, the edit counter", () => {
  test("ten open cards and a slow save (200 ms): one pending save and one confirming save, all greyed inside PAUSE_STOP_MS", async () => {
    const mem = memory();
    const slow = { load: mem.store.load, save: (p: Paused) => { Bun.sleepSync(200); mem.store.save(p); } };
    const r = rig({ pending: pendingWith(["P08", "P09"], []), holds: keeperHolds({}), extra: { paused: slow } });
    const w = { r, mem };
    const st = r.state();
    st.dm = DM; st.bot = BOT; st.owner = OWNER;
    r.setState(st);
    const ids = Array.from({ length: 10 }, () => mixed(w));
    const t0 = performance.now();
    expect(await r.link.pauseCards("stop", PAUSE_STOP_MS)).toBe(10);
    expect(performance.now() - t0).toBeLessThan(PAUSE_STOP_MS);
    expect(mem.saves).toBe(2);
    for (const id of ids) expect(disabled(w, id)).toEqual([true, false]);
    expect(Object.values(mem.file).every((e) => e.state === "greyed")).toBe(true);
  });

  test("the early bound is checked at the entry's own deadline, not only on the minute's tick", async () => {
    const mem = memory(), timers: { ms: number; f: () => void }[] = [];
    const r = rig({ pending: pendingWith(["P08", "P09"], []), holds: keeperHolds({}), extra: { paused: mem.store, after: (ms: number, f: () => void) => timers.push({ ms, f }) } });
    const w = { r, mem };
    const open = await ask(w, "P08");
    const before = snap(w, open);
    await r.link.pauseCards("update", PAUSE_EARLY_MS);
    expect(timers.length).toBe(1);
    expect(timers[0].ms).toBeGreaterThan(PAUSE_BOUND_MS);
    expect(timers[0].ms).toBeLessThan(PAUSE_BOUND_MS + 5_000);
    r.later(timers[0].ms);
    timers[0].f();
    await settle();
    expect(snap(w, open)).toEqual(before);
    expect(mem.file).toEqual({});
  });

  test("the per-message edit counter is pruned once a card closes", async () => {
    const w = world();
    const open = await ask(w, "P08");
    await w.r.link.pauseCards("update", PAUSE_EARLY_MS);
    const count = (w.r.link as any).editCount as Map<string, number>;
    expect(count.has(open)).toBe(true);
    await w.r.link.answered({ item: "P08", question: "Q1", message: w.r.his("Filed it.").id });
    await w.r.link.sweep();
    expect(count.has(open)).toBe(false);
  });

  test("review round 2: the restore doesn't reset an open card's edit counter, so an edit after it is still seen", async () => {
    const w = world();
    const btn = (label: string, custom_id: string) => ({ type: 2, style: 2, label, custom_id });
    const c = await w.r.link.addCard({ text: "Moved Swim to 4:30.", rows: [{ type: 1, components: [btn("Undo", "k:c:u1")] }], kind: "card" });
    const id = await w.r.link.show(c, { item: "none" });
    await w.r.link.pauseCards("stop", PAUSE_STOP_MS);
    const link = w.r.restart();
    const count = (link as any).editCount as Map<string, number>;
    expect(await link.unpauseCards()).toBe(1);
    const after = count.get(id);
    expect(after).toBeGreaterThan(0);                                 // kept while the card is open
    // An edit made after the restore, while a new grey's read is out: the grey sees it and stands down.
    const h = hold(w, on("GET", id), true);
    const pause = link.pauseCards("update", PAUSE_STOP_MS);
    await h.reached;
    const fresh = [{ type: 1, components: [btn("Undo all 3", "k:c:u3")] }];
    const edit = link.editButtons(c, fresh);
    await settle();
    h.release();
    expect(await pause).toBe(0);
    await edit;
    expect(count.get(id)).toBeGreaterThan(after!);
    expect(w.r.msg(id).components).toEqual(fresh);
    await link.sweep();
    expect(count.has(id)).toBe(true);                                 // still open: not pruned
  });

  test("at exit each tap still being answered is named in the log: its card and button", async () => {
    const w = world();
    const open = await ask(w, "P08");
    w.r.hang.interactions = true;
    void w.r.tap(w.r.msg(open), w.r.ids(open)[0]);
    await settle();
    expect(w.r.link.unfinished()).toEqual([`card ${open} button ${w.r.ids(open)[0]}`]);
  });
});
