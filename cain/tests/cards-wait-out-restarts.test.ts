// Cards that wait out a planned restart (Cain 0.33.1, link/pause.ts, core.ts pauseCards and unpauseCards). On Dec 21 a
// card's three answer buttons were up when a Ship run installed Cain: the App was stopped for three minutes, and a tap
// meanwhile got Discord's "The application didn't respond in time" and was lost. Now, before a planned stop, every open
// card's answer buttons are greyed with one plain line saying why, and the next start puts them back as they were;
// a card answered, replaced or removed meanwhile is left as it is. A Ship run that installs Cain greys them early, and
// that early grey comes back by itself after 10 minutes if no restart follows.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { digest, emptyState, Link, type State } from "../rootfs/opt/cain/link/core";
import {
  answerable, greyedComponents, hasPauseLine, PAUSE_BOUND_MS, PAUSE_STOP_LINE, PAUSE_STOP_MS, PAUSE_UPDATE_LINE, pauseFile, type Paused,
  shapeOf, withoutPauseLine,
} from "../rootfs/opt/cain/link/pause";
import { registerInstalls, KEEPER_WATCHES } from "../rootfs/opt/cain/link/ship-pass";
import { claimFor } from "../rootfs/opt/cain/ship-token";
import { BOT, DAY, DM, keeperHolds, MIN, OWNER, pendingWith, rig } from "./link-rig";

const ROOT = join(import.meta.dir, "..");
const src = (p: string) => readFileSync(join(ROOT, p), "utf8");
const copy = <T>(o: T): T => JSON.parse(JSON.stringify(o));

// The link's record of greyed cards, kept in memory as paused.json would keep it.
function memory() {
  let file: Paused = {};
  return { store: { load: () => copy(file), save: (p: Paused) => { file = copy(p); } }, get file() { return file; }, set file(p: Paused) { file = copy(p); } };
}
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
  test("an open ask is greyed with one plain line; a link button stays; a closed card and the connector notice are left be", async () => {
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
    expect(w.r.msg(open).content).toBe(`${before.open.content}\n\n${PAUSE_STOP_LINE}`);
    expect(w.r.buttons(open)).toEqual(["Filed", "Not filed", "Not sure"]);
    expect(disabled(w, both)).toEqual([true, false]);               // the answer greyed, the link button not
    expect(w.r.msg(both).components[0].components[1]).toEqual(before.both.components[0].components[1]);
    expect(patches(w, notice)).toEqual([]);
    expect(snap(w, closed)).toEqual(before.closed);
    // What each was is kept, before its edit: its words and components as they were.
    expect(Object.keys(w.mem.file).sort()).toEqual([both, open].sort());
    expect(w.mem.file[open]).toMatchObject({ content: before.open.content, components: before.open.components, why: "stop" });
    // Plain words, no codes, no em dash.
    for (const l of [PAUSE_STOP_LINE, PAUSE_UPDATE_LINE]) { expect(l).not.toMatch(/\u2014|P\d\d|Q\d/); expect(l.length).toBeLessThan(100); }
  });

  test("a second stop's pause leaves a card already greyed as it is, its first words kept", async () => {
    const w = world();
    const open = await ask(w, "P08");
    const before = snap(w, open);
    await w.r.link.pauseCards("update", PAUSE_STOP_MS);
    const n = patches(w, open).length;
    expect(await w.r.link.pauseCards("stop", PAUSE_STOP_MS)).toBe(1);
    expect(patches(w, open).length).toBe(n);                          // no second edit
    expect(w.mem.file[open].content).toBe(before.content);          // never the greyed words as its own
    expect(w.r.msg(open).content).toContain(PAUSE_UPDATE_LINE);
  });

  test("the helpers: answer buttons greyed at any depth, the line taken off only at the end", () => {
    const rows = [{ type: 1, components: [{ type: 2, style: 2, label: "Undo", custom_id: "k:c:1" }, { type: 2, style: 5, label: "Page", url: "https://example.com" }] }];
    const g = greyedComponents(rows);
    expect(g[0].components.map((b: any) => b.disabled)).toEqual([true, undefined]);
    expect(rows[0].components[0]).not.toHaveProperty("disabled"); // a copy, never the card's own
    expect(answerable(rows)).toBe(true);
    expect(answerable(g)).toBe(false);
    // Discord's own fields in its answer (a component id) don't count.
    expect(shapeOf(g.map((r: any) => ({ ...r, id: 1, components: r.components.map((b: any, i: number) => ({ ...b, id: i + 2 })) })))).toBe(shapeOf(g));
    expect(withoutPauseLine(`Filed?\n\n${PAUSE_STOP_LINE}`)).toBe("Filed?");
    expect(withoutPauseLine(`\n\n${PAUSE_UPDATE_LINE}`)).toBe("");
    expect(hasPauseLine(`${PAUSE_STOP_LINE} And more.`)).toBe(false);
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
  test("answered in words: its buttons stay off, the line comes off with them, nothing is put back", async () => {
    const w = world();
    const open = await ask(w, "P08");
    await w.r.link.pauseCards("update", PAUSE_STOP_MS);
    await w.r.link.answered({ item: "P08", question: "Q1", message: w.r.his("Filed it.").id });
    await w.r.link.sweep();                                          // the sweep takes its buttons off
    expect(w.r.msg(open).components).toEqual([]);
    expect(hasPauseLine(w.r.msg(open).content)).toBe(false);
    w.r.later(PAUSE_BOUND_MS + MIN);
    expect(await w.r.restart().unpauseCards()).toBe(0);
    expect(w.r.msg(open).components).toEqual([]);
    expect(w.mem.file).toEqual({});
  });

  test("replaced while the link was down: the restore leaves its buttons greyed for the sweep and only takes the line off", async () => {
    const w = world();
    const open = await ask(w, "P08");
    await w.r.link.pauseCards("stop", PAUSE_STOP_MS);
    const s = w.r.state();                                           // closed in the record before the restore reads it
    Object.assign(s.messages[open], { outcome: "replaced", why: "replaced" });
    w.r.setState(s);
    expect(await w.r.restart().unpauseCards()).toBe(0);
    expect(disabled(w, open)).toEqual([true, true, true]);           // never back up
    expect(hasPauseLine(w.r.msg(open).content)).toBe(false);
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
  test("a card not put back yet keeps its first words; one already back is greyed again; the next start puts both back as they were", async () => {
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
    expect(w.r.msg(a).content).toContain(PAUSE_STOP_LINE);
    expect(w.r.msg(bId).content).toContain(PAUSE_UPDATE_LINE);       // still the first grey
    expect(w.mem.file[bId].content).toBe(before.b.content);
    expect(w.mem.file[a].content).toBe(before.a.content);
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
    expect(w.r.msg(open).content).toBe(`${before.content}\n\n${PAUSE_UPDATE_LINE}`);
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
    expect(main).toContain("setTimeout(() => process.exit(0), PAUSE_STOP_MS + 500);");
    expect(main).toMatch(/ready: \(\) => \{[\s\S]{0,300}link\.unpauseCards\(\)/);
    const run = src("rootfs/etc/services.d/cain/run");
    expect(run).toContain("trap 'term_caught=1; link_stop; stop_asked; trap - TERM; kill -TERM $$' TERM");
    expect(run.indexOf("link_loop=$!")).toBeGreaterThan(run.indexOf('bun "$OPT/link/main.ts" 2>&1 &'));
    // The Supervisor's limit (config.yaml timeout) and s6's last grace stay what the bound was measured against.
    expect(src("config.yaml")).toMatch(/^timeout: 30$/m);
    expect(src("Dockerfile")).toContain("S6_KILL_GRACETIME=3000");
  });

  test("the run script's link loop, run for real: a TERM reaches the link once, the loop waits for it and doesn't start it again", async () => {
    const run = src("rootfs/etc/services.d/cain/run").replace(/\r\n/g, "\n");
    const stopFn = /^link_stop\(\) \{.*\}$/m.exec(run)![0];
    const loopAt = run.indexOf('  link_pid=""');
    const loop = run.slice(loopAt, run.indexOf("link_loop=$!") + "link_loop=$!".length);
    const dir = mkdtempSync(join(tmpdir(), "linkloop-"));
    mkdirSync(join(dir, "bin"));
    mkdirSync(join(dir, "opt/link"), { recursive: true });
    // A stand-in for bun: records each start and each TERM, takes a moment to grey, then exits 0 as the link does.
    writeFileSync(join(dir, "bin/bun"), `#!/bin/bash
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
      for (let i = 0; i < 100 && !(existsSync(join(dir, "up")) && existsSync(join(dir, "bun.pid"))); i++) await Bun.sleep(50);
      const t0 = Date.now();
      await sh(`kill -TERM ${pid("run.pid")}`);
      await p.exited;
      for (let i = 0; i < 40 && !existsSync(join(dir, "terms")); i++) await Bun.sleep(50);
      await Bun.sleep(6_000);                                        // past the loop's 5 seconds: no second start
      expect(Date.now() - t0).toBeLessThan(10_000);
      expect(readFileSync(join(dir, "terms"), "utf8")).toBe("term\n");
      expect(readFileSync(join(dir, "starts"), "utf8")).toBe("start\n");
    } finally {
      if (existsSync(join(dir, "bun.pid"))) await sh(`kill -KILL ${pid("bun.pid")} 2>/dev/null; true`);
      p.kill();
    }
  }, 20_000);
});

describe("paused.json", () => {
  test("written whole and read back; one that doesn't read starts over; a bad entry is dropped", () => {
    const dir = mkdtempSync(join(tmpdir(), "paused-"));
    const path = join(dir, "paused.json");
    const logs: string[] = [];
    const f = pauseFile(path, (l) => logs.push(l));
    expect(f.load()).toEqual({});
    const e = { content: "Filed?", components: [], greyed: `Filed?\n\n${PAUSE_STOP_LINE}`, at: 1, boot: "b", why: "stop" as const };
    f.save({ "123": e });
    expect(f.load()).toEqual({ "123": e });
    expect(existsSync(`${path}.tmp`)).toBe(false);
    writeFileSync(path, JSON.stringify({ cards: { "123": e, "x": e, "456": { ...e, why: "other" } } }));
    expect(Object.keys(f.load())).toEqual(["123"]);
    writeFileSync(path, "{");
    expect(f.load()).toEqual({});
    expect(logs.join("\n")).toContain("doesn't read");
  });
});
