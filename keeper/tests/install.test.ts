// Keeper 0.3.0: a new Harness version that doesn't come up working is noticed and told once (install.ts). Watch and tell only.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { hcHash, Keeper, loadState, optionsHash, parseOptions, POLL_MS } from "../rootfs/opt/keeper/core.ts";
import { checkKey, GAP_MS, InstallWatch, parseInstalls, WATCH_MS } from "../rootfs/opt/keeper/install.ts";

const H = "0fcc2575_harness", CAIN = "0fcc2575_cain", T0 = Date.parse("2026-12-22T15:00:00Z"), URL_H = "https://hc.example/ping/11111111-2222-3333-4444-555555555555";
const rep = (version: string, status = "ok") => ({ format: 1, app: "harness", version, build: "0123456789abcdef", status, invariants: { errors: 0 } });
const URL_B = "https://hc.example/ping/aaaaaaaa-2222-3333-4444-bbbbbbbbbbbb";
const END = WATCH_MS / POLL_MS;                  // polls in 15 minutes: the read at the end of them is poll END + 1

// disk: what a restart of Keeper finds.
// now: the device's clock; mono: the monotonic one, which a clock correction doesn't move. A restart's comes from saved state only.
function rig(disk: any = undefined, now = T0) {
  const f = { now, mono: 1_000, info: { version: "0.29.0", state: "started" } as any, answer: rep("0.29.0") as unknown, url: URL_H, why: "", up: true,
    pings: [] as string[], to: [] as string[], logs: [] as string[], reads: 0, asked: 0, disk, recs: parseInstalls(disk) };
  const w = new InstallWatch({ now: () => f.now, mono: () => f.mono, alert: () => ({ url: f.url, why: f.why }), info: async () => { f.asked++; return f.info; }, read: async () => { f.reads++; return f.answer; },
    ping: async (u, body) => { if (f.up) { f.pings.push(`${u.slice(f.url.length)} ${body}`); f.to.push(`${u.startsWith(URL_B) ? "B" : "A"} ${u.endsWith("/fail") ? "fail" : u.endsWith("/log") ? "log" : "ok"} ${body.split(" ")[1]}`); } return f.up; },
    recs: () => f.recs, save: () => { f.disk = JSON.parse(JSON.stringify(f.recs)); }, log: (l) => f.logs.push(l), name: () => "Harness" });
  const poll = async (n = 1) => { for (let i = 0; i < n; i++) { await w.poll({ [H]: 8098 }); f.now += POLL_MS; f.mono += POLL_MS; } };
  // Home Assistant shows that version from here on, and this is what answers
  const install = async (version: string, answer: unknown, state = "started") => { if (!f.recs[H]) await poll(); f.info = { version, state }; f.answer = answer; };
  return { f, poll, install, told: () => f.pings.filter((p) => !p.startsWith("/log ")) };
}

describe("0.3.0: what counts as an install, and as working", () => {
  test("a good install is quiet, and once it has worked for 15 minutes nothing more is read", async () => {
    const r = rig();
    await r.install("0.29.1", rep("0.29.1"));
    await r.poll(END); expect(r.f.recs[H].watching).toBe(true);
    await r.poll(1); expect(r.f.recs[H]).toEqual({ version: "0.29.1", since: T0 + POLL_MS });
    const n = r.f.reads; await r.poll(9); expect(r.f.reads).toBe(n); expect(r.told()).toEqual([]);
  });
  test("a restart, a crash or a long silence of the same version is no install; nor is the first version ever seen", async () => {
    const r = rig(); r.f.answer = null; r.f.info.state = "stopped";
    await r.poll(5 * END); expect(r.f.reads).toBe(0); expect(r.told()).toEqual([]);
  });
  test("a slow start is quiet, also one that is ready only in the last minute", async () => {
    for (const early of [null, rep("0.29.1", "starting"), rep("0.29.0")]) {
      const r = rig(); await r.install("0.29.1", early);
      await r.poll(END - 1); r.f.answer = rep("0.29.1");
      await r.poll(3 * END); expect(r.told()).toEqual([]); expect(r.f.recs[H].watching).toBeUndefined();
    }
  });
  test("never comes up: told once at 15 minutes and not before, then once when it has worked again for 15 minutes", async () => {
    const r = rig(); await r.install("0.29.1", null, "error");
    await r.poll(END); expect(r.told()).toEqual([]);
    await r.poll(1);
    const page = "/fail Harness 0.29.1 isn't working after 15 minutes of Keeper watching it: Home Assistant shows it isn't running. Keeper only watches: it changed nothing. It will say once when Harness has worked again for 15 minutes.";
    expect(r.told()).toEqual([page]);
    await r.poll(3 * END); r.f.answer = rep("0.29.1"); r.f.info.state = "started";
    await r.poll(END); r.f.answer = null; await r.poll(1); r.f.answer = rep("0.29.1");       // one miss: 15 minutes from the start again
    await r.poll(END); expect(r.told()).toEqual([page]);
    await r.poll(1); const all = [page, " Harness 0.29.1 is working again: it has answered and said it is well for 15 minutes."];
    expect(r.told()).toEqual(all); await r.poll(3 * END); expect(r.told()).toEqual(all);
  });
  test("each way of not working is said in plain words, and nothing else of the answer", async () => {
    for (const [answer, words] of [[null, "it doesn't answer"], [rep("0.29.0"), "version 0.29.0 is still the one answering"], [rep("0.29.1", "starting"), "it is still starting"], [rep("0.29.1", "stuck"), "it says it is stuck"],
      [rep("0.29.1", "degraded"), "it is held by a problem it found as it started"], [rep("0.29.1", "unknown"), "it doesn't say whether it is well"], [{ ...rep("0.29.1"), note: "secret words" }, "its answer can't be read"]] as [unknown, string][]) {
      const r = rig(); await r.install("0.29.1", answer);
      await r.poll(END + 1); expect(r.told().length).toBe(1); expect(r.told()[0]).toContain(`watching it: ${words}. Keeper only watches`);
    }
  });
  test("its loop hangs as it starts: ok for ten minutes, then stuck. It never passes, and is told within 17 minutes", async () => {
    const r = rig(); await r.install("0.29.1", rep("0.29.1"));
    await r.poll(21); r.f.answer = rep("0.29.1", "stuck");
    await r.poll(13); expect(r.told().length).toBe(1);
  });
  test("a few missed reads as the time ends are no verdict; ten in a row are", async () => {
    for (const [missed, pages] of [[1, 0], [9, 0], [10, 1]]) {
      const r = rig(); await r.install("0.29.1", rep("0.29.1"));
      await r.poll(END - 2); r.f.answer = null; await r.poll(missed); r.f.answer = rep("0.29.1");
      expect(r.told().length).toBe(pages); await r.poll(2 * END); expect(r.told().length).toBe(2 * pages);
    }
  });
  test("one that keeps coming and going is told once, from 30 minutes; one late miss of a slow start isn't", async () => {
    const r = rig(); await r.install("0.29.1", null);
    const flap = async (n: number) => { for (let i = 0; i < n; i++) { r.f.answer = i % 4 < 2 ? rep("0.29.1") : null; await r.poll(1); } };
    await flap(2 * END); expect(r.told()).toEqual([]);
    await flap(3 * END); expect(r.told().length).toBe(1);
    const s = rig(); await s.install("0.29.1", null); await s.poll(END - 1);
    for (const [answer, n] of [[rep("0.29.1"), 15], [null, 1], [rep("0.29.1"), 20], [null, 1], [rep("0.29.1"), END + 1]] as [unknown, number][]) { s.f.answer = answer; await s.poll(n); }
    expect(s.told()).toEqual([]);
  });
  test("at 30 minutes ten failed among the last 31 is told, even when the read that makes it is good", async () => {
    const r = rig(); await r.install("0.29.1", null);
    for (let i = 0; i < 2 * END; i++) { r.f.answer = i % 4 < 2 ? rep("0.29.1") : null; await r.poll(1); }
    expect(r.told()).toEqual([]); r.f.answer = rep("0.29.1"); await r.poll(1);
    expect(r.told()).toEqual(["/fail Harness 0.29.1 isn't working after 30 minutes of Keeper watching it: 16 of its last 31 reads failed. Keeper only watches: it changed nothing. It will say once when Harness has worked again for 15 minutes."]);
    await r.poll(END); expect(r.told().length).toBe(2); expect(r.told()[1]).toContain("working again");
  });
});

describe("0.3.0: restarts, installs close together, things out of reach", () => {
  test("Keeper restarts in the middle: the time watched stands, its own down time isn't counted, a verdict takes ten reads of its own, nothing is said twice", async () => {
    const a = rig(); await a.install("0.29.1", null); await a.poll(10);
    const b = rig(a.f.disk, a.f.now); await b.install("0.29.1", null);
    await b.poll(END - 9); expect(b.told()).toEqual([]);
    await b.poll(1); expect(b.told().length).toBe(1);
    const c = rig(b.f.disk, b.f.now); await c.install("0.29.1", null);
    await c.poll(END); expect(c.told()).toEqual([]);
    c.f.answer = rep("0.29.1"); await c.poll(END + 1); expect(c.told().length).toBe(1); expect(c.told()[0]).toContain("working again");
    const late = rig(a.f.disk, a.f.now + 5 * WATCH_MS); await late.install("0.29.1", null);   // it was down past the end
    await late.poll(9); expect(late.told()).toEqual([]);
    const kept = rig({ [H]: { version: "0.29.1", since: T0, watched: 14 * 60_000, watching: true } }, T0 + 15 * 60_000); await kept.install("0.29.1", null);
    await kept.poll(9); expect(kept.told()).toEqual([]); await kept.poll(1); expect(kept.told().length).toBe(1);
    const gone = rig({ [H]: { version: "0.29.0", since: T0 } }); await gone.install("0.29.1", null);    // it went in while Keeper was down
    await gone.poll(END); expect(gone.told()).toEqual([]); await gone.poll(1); expect(gone.told().length).toBe(1);
  });
  test("restarted from its saved state alone after fourteen minutes of failed reads: those minutes are kept", async () => {
    const a = rig(); await a.install("0.29.1", null); await a.poll(29); expect(a.told()).toEqual([]);
    expect(a.f.disk[H].watched).toBe(14 * 60_000);                                                     // checkpointed as it polled
    const b = rig(a.f.disk, a.f.now + 60_000); b.f.mono = 7; await b.install("0.29.1", null);           // a new process: its own clocks
    await b.poll(9); expect(b.told()).toEqual([]);
    await b.poll(1); expect(b.told()).toEqual([expect.stringContaining("/fail Harness 0.29.1 isn't working after 18 minutes")] as any);
  });
  test("a newer install starts the watch again; while a page is open it adds none, and the version that works closes it", async () => {
    const r = rig(); await r.install("0.29.1", null); await r.poll(END - 1);
    await r.install("0.29.2", null); await r.poll(END); expect(r.told()).toEqual([]);
    await r.poll(1); expect(r.told().length).toBe(1); expect(r.told()[0]).toContain("Harness 0.29.2 isn't working");
    await r.install("0.29.3", null); await r.poll(3 * END); expect(r.told().length).toBe(1);
    await r.install("0.29.1", rep("0.29.1")); await r.poll(END + 1);                             // the older one put back by hand
    expect(r.told().length).toBe(2); expect(r.told()[1]).toContain("Harness 0.29.1 is working again");
  });
  test("the Supervisor doesn't answer: nothing is judged, and a version that went in meanwhile gets its own watch", async () => {
    const r = rig(); await r.install("0.29.1", null); await r.poll(3); r.f.info = null; const n = r.f.reads;
    await r.poll(3 * END); expect(r.f.reads).toBe(n); expect(r.told()).toEqual([]);
    await r.install("0.29.2", rep("0.29.2")); await r.poll(END + 1); expect(r.told()).toEqual([]); expect(r.f.recs[H].watching).toBeUndefined();
  });
  test("Healthchecks out of reach: the page and the all clear are kept and tried, in order, until taken", async () => {
    const r = rig(); await r.install("0.29.1", null); r.f.up = false; await r.poll(END + 20); expect(r.f.disk[H].out.length).toBe(1);
    r.f.up = true; await r.poll(1); expect(r.told().length).toBe(1); expect(r.f.disk[H].out).toBeUndefined();
    r.f.up = false; r.f.answer = rep("0.29.1"); await r.poll(END + 9); r.f.up = true; await r.poll(9); expect(r.told().length).toBe(2);
    // out of reach through the whole trouble: it is still told once, then its all clear
    const s = rig(); await s.install("0.29.1", null); s.f.up = false; await s.poll(END + 20); s.f.answer = rep("0.29.1");
    await s.poll(2 * END); expect(s.f.recs[H].watching).toBeUndefined(); s.f.up = true; await s.poll(3);
    expect(s.told()).toEqual([expect.stringMatching(/^\/fail Harness 0.29.1 isn't working/), expect.stringMatching(/^ Harness 0.29.1 is working again/)] as any);
    await s.poll(3 * END); expect(s.told().length).toBe(2);
    // and through a restart of Keeper and a newer install
    const t = rig(); await t.install("0.29.1", null); t.f.up = false; await t.poll(END + 1);
    const u = rig(t.f.disk, t.f.now); u.f.up = false; await u.install("0.29.2", rep("0.29.2")); await u.poll(END + 1);
    u.f.up = true; await u.poll(1); expect(u.told()).toEqual([expect.stringMatching(/^\/fail Harness 0.29.1 isn't working/), expect.stringMatching(/^ Harness 0.29.2 is working again/)] as any);
  });
  test("the Supervisor silent for a while, then one missed read of a healthy install: the misses from before don't count", async () => {
    const r = rig(); await r.install("0.29.1", null); await r.poll(9);
    const info = r.f.info; r.f.info = null; await r.poll(8); r.f.info = info; await r.poll(1);     // under the gap, so only the clear holds it
    r.f.answer = rep("0.29.1"); await r.poll(16); r.f.answer = null; await r.poll(9); r.f.info = null; await r.poll(1); r.f.info = info; await r.poll(1);
    r.f.answer = rep("0.29.1"); await r.poll(2 * END); expect(r.told()).toEqual([]); expect(r.f.recs[H].watching).toBeUndefined();
  });
  test("good reads of one version don't count for the next", async () => {
    const r = rig(); await r.install("0.29.1", rep("0.29.1")); await r.poll(25);
    await r.install("0.29.2", rep("0.29.2")); await r.poll(END); expect(r.f.recs[H].watching).toBe(true); await r.poll(1); expect(r.f.recs[H].watching).toBeUndefined();
  });
  test("the clock jumps, or Keeper is away for over 5 minutes: that time isn't counted, so a slow start is still quiet", async () => {
    for (const jump of [3_600_000, -86_400_000]) {                                                    // the device's clock: nothing moves
      const r = rig(); await r.install("0.29.1", null); await r.poll(2); r.f.now += jump;
      await r.poll(END - 2); expect(r.told()).toEqual([]); await r.poll(1); expect(r.told().length).toBe(1);
    }
    const g = rig(); await g.install("0.29.1", null); await g.poll(2); g.f.mono += 3_600_000;           // Keeper itself stalled for an hour
    await g.poll(END - 3); expect(g.told()).toEqual([]); await g.poll(3); expect(g.told().length).toBe(1);
    const s = rig(); await s.install("0.29.1", rep("0.29.1")); await s.poll(25); s.f.answer = null; await s.poll(9); s.f.mono += 3_600_000; await s.poll(1); expect(s.told()).toEqual([]);
    const a = rig(); await a.install("0.29.1", null); await a.poll(1); const b = rig(a.f.disk, a.f.now + 3_600_000); await b.install("0.29.1", null);
    await b.poll(END - 2); expect(b.told()).toEqual([]); await b.poll(3); expect(b.told().length).toBe(1);
  });
  test("a forward correction of the clock under the gap is no time watched, so no early page", async () => {
    const r = rig(); await r.install("0.29.1", null); await r.poll(END - 10); r.f.now += GAP_MS - 1_000;
    await r.poll(10); expect(r.told()).toEqual([]); await r.poll(1); expect(r.told()[0]).toContain("after 15 minutes");
  });
  test("a call that hangs is given up on, and the next poll goes on", async () => {
    const never = () => new Promise<any>(() => {}), calls: string[] = [], recs = parseInstalls({ [H]: { version: "0.29.0", since: T0 } });
    let hang = "ping"; const at = (name: string, v: any) => async () => { calls.push(name); return hang === name ? never() : v; };
    const w = new InstallWatch({ now: () => T0, mono: () => 0, alert: () => ({ url: URL_H, why: "" }), info: at("info", { version: "0.29.1", state: "started" }), read: at("read", rep("0.29.1")), ping: at("ping", true),
      recs: () => recs, save: () => {}, log: () => {}, name: () => "Harness" }, 5);
    for (hang of ["ping", "info", "read", ""]) await w.poll({ [H]: 8098 });
    expect(calls).toEqual(["ping", "info", "read", "info", "info", "read", "info", "read"]);
  }, 2_000);
  test("a ping that answers after the deadline is aborted then, counts as not taken, and is sent again", async () => {
    const r = rig(); await r.install("0.29.1", null); await r.poll(END);
    const seen: boolean[] = [];
    const w = new InstallWatch({ now: () => r.f.now, mono: () => r.f.mono, alert: () => ({ url: URL_H, why: "" }), info: async () => r.f.info, read: async () => null,
      ping: (u, _b, signal) => u.endsWith("/log") ? Promise.resolve(true) : new Promise((ok) => setTimeout(() => { seen.push(signal.aborted); ok(true); }, 30)),
      recs: () => r.f.recs, save: () => {}, log: () => {}, name: () => "Harness" }, 5);
    for (let i = 0; i < 12; i++) { await w.poll({ [H]: 8098 }); r.f.mono += POLL_MS; }
    await new Promise((ok) => setTimeout(ok, 60));
    expect(seen.length).toBeGreaterThan(0); expect(seen.every(Boolean)).toBe(true); expect(r.f.recs[H].out?.length).toBe(1);
    await r.poll(1); expect(r.told().length).toBe(1); expect(r.f.recs[H].out).toBeUndefined();
  });
  test("harness_alert replaced while trouble is open: the new check is told it, and only it gets the all clear", async () => {
    const r = rig(); await r.install("0.29.1", null); await r.poll(END + 1); expect(r.f.to).toEqual(["A log install", "A fail 0.29.1"]);
    r.f.url = URL_B; await r.poll(1); expect(r.f.to.slice(2)).toEqual(["B log install", "B fail 0.29.1"]);
    expect(r.f.logs).toContain("install watch: harness_alert names another check: the trouble still open is told to the new one"); expect(JSON.stringify(r.f.disk)).not.toContain("hc.example");
    r.f.answer = rep("0.29.1"); await r.poll(END + 1); expect(r.f.to.slice(4)).toEqual(["B ok 0.29.1"]);
    // the all clear owed to the old check when it changes: the new one never got the trouble, so it gets nothing
    const s = rig(); await s.install("0.29.1", null); await s.poll(END + 1); s.f.up = false; s.f.answer = rep("0.29.1"); await s.poll(END + 1);
    expect(s.f.recs[H].out?.length).toBe(1); s.f.up = true; s.f.url = URL_B; await s.poll(END); expect(s.f.to).toEqual(["A log install", "A fail 0.29.1", "B log install"]);
    expect(s.f.recs[H].out).toBeUndefined(); expect(s.f.logs).toContain("install watch: harness_alert names another check: 1 message(s) owed to the old one are dropped");
    // the trouble not yet taken by the old check: the new one gets it, once
    const t = rig(); await t.install("0.29.1", null); t.f.up = false; await t.poll(END + 3); t.f.up = true; t.f.url = URL_B; await t.poll(3);
    expect(t.f.to).toEqual(["A log install", "B log install", "B fail 0.29.1"]);
  });
  test("harness_alert emptied, then set again, while trouble is open: nothing is read meanwhile, and the same check gets one all clear", async () => {
    const r = rig(); await r.install("0.29.1", null); await r.poll(END + 1); r.f.url = ""; r.f.why = "harness_alert is empty";
    r.f.answer = rep("0.29.1"); const n = r.f.reads; await r.poll(2 * END); expect(r.f.reads).toBe(n);
    r.f.url = URL_H; await r.poll(END); expect(r.f.to).toEqual(["A log install", "A fail 0.29.1", "A log install"]);
    await r.poll(1); expect(r.f.to.slice(3)).toEqual(["A ok 0.29.1"]); await r.poll(END); expect(r.f.to.length).toBe(4);
    // and a check set again after the trouble passed unseen gets nothing
    const s = rig(); await s.install("0.29.1", null); await s.poll(END + 1); s.f.url = ""; s.f.why = "harness_alert is empty"; await s.poll(1);
    s.f.url = URL_B; s.f.answer = rep("0.29.1"); await s.poll(END + 1); expect(s.f.to).toEqual(["A log install", "A fail 0.29.1", "B log install", "B fail 0.29.1", "B ok 0.29.1"]);
  });
  test("off: nothing asked, read or kept, said once in the log; on: one test ping that pages no one", async () => {
    const r = rig(); r.f.url = ""; r.f.why = "harness_alert is empty";
    await r.poll(5); expect([r.f.asked, r.f.reads, r.f.recs, r.f.pings]).toEqual([0, 0, {}, []]); expect(r.f.logs).toEqual(["install watch: off: harness_alert is empty"]);
    r.f.url = URL_H; await r.poll(5); expect(r.f.pings).toEqual(["/log Keeper's install watch is on"]); expect(r.f.logs.join()).not.toContain("hc.example");
  });
});

describe("0.3.0: Harness's alert check stands apart from Cain's", () => {
  const cain = "https://hc.example/ping/99999999-2222-3333-4444-555555555555";
  const base = { watch: [CAIN], report: [`${H}:8098`], hc_done: "https://hc.example/ping/d", hc_deadman: "https://hc.example/ping/m", hc_failed: [`${CAIN}=${cain}`] };
  function keeper(opts: any, saved: any = null) {
    const pings: string[] = [], no = async () => null as any;
    const k = new Keeper({ now: () => T0, version: "0.3.0", self: "0fcc2575_keeper", log: () => {}, options: () => opts, appInfo: no, backupInfo: no, makeBackup: no, restore: no, job: no,
      live: async () => true, ready: async () => true, ping: async (u: string) => { pings.push(u); return true; }, save: () => true } as any, saved);
    k.useOptions(opts); k.start();
    return { k, pings };
  }
  test("setting it leaves the phone test, the drill binding and every other ping as they were", async () => {
    const on = { ...base, harness_alert: URL_H }, phoneHc = hcHash(parseOptions(base));
    expect(hcHash(parseOptions(on))).toBe(phoneHc); expect(optionsHash(parseOptions(on))).toBe(optionsHash(parseOptions(base)));
    const { k, pings } = keeper(on, { format: 1, phoneHc });
    await k.poll(); expect(k.st.phoneHc).toBe(phoneHc); expect(k.installAlert()).toEqual({ url: URL_H, why: "" });
    expect(pings).toContain(`${cain}/log`); expect(pings.join()).not.toContain("11111111");
  });
  test("only a check of its own, however its address is written", () => {
    const of = (o: any) => keeper({ ...base, ...o }).k.installAlert();
    expect(of({ harness_alert: `${URL_H}/` }).url).toBe(URL_H);
    for (const harness_alert of [undefined, "", "http://hc.example/x", `${URL_H}/fail`, `${URL_H}?x=1`, cain, `${cain.toUpperCase().replace("HTTPS", "https")}/`, base.hc_done, base.hc_deadman]) {
      const a = of({ harness_alert }); expect(a.url).toBe(""); expect(a.why).toContain("harness_alert is"); expect(a.why).not.toContain("hc.example");
    }
    expect(of({ harness_alert: URL_H, hc_failed: [URL_H] }).url).toBe(""); expect(of({ harness_alert: URL_H, report: [] }).why).toBe("option report is empty");
  });
  test("its record is kept in Keeper's state whole or not at all", () => {
    const n = { to: checkKey(URL_H), ok: false, line: "x" }, good = { version: "0.29.1", since: T0, watched: 60_000, watching: true, open: true, to: n.to, out: [n] };
    expect(loadState({ format: 1, installs: { [H]: good, other: good } }).installs).toEqual({ [H]: good } as any);
    for (const bad of [{ ...good, version: "x" }, { ...good, since: 0 }, null, "s"]) expect(parseInstalls({ [H]: bad })).toEqual({});
    expect(parseInstalls({ [H]: { ...good, to: URL_H, out: [n, { ...n, to: URL_H }, { ...n, ok: 1 }] } })[H]).toEqual({ version: "0.29.1", since: T0, watched: 60_000, watching: true, out: [n] });
    expect("installs" in loadState({ format: 1 })).toBe(false);
  });
  test("it ships off, is handed nothing that acts (the undo is set apart, 0.4.0), and config.yaml promises only that", () => {
    const dir = join(import.meta.dir, ".."), text = (p: string) => readFileSync(join(dir, p), "utf8").replace(/\r/g, "");
    const cfg = text("config.yaml"), src = text("rootfs/opt/keeper/install.ts"), made = /new InstallWatch\(\{.*\}\);/.exec(text("rootfs/opt/keeper/main.ts"))![0];
    expect(cfg).toContain('\n  harness_alert: ""\n'); expect(cfg).toContain("\n  harness_alert: password?\n");
    expect(/^description:[\s\S]*?(?=^arch:)/m.exec(cfg)![0]).toBe("description: >-\n  Covers only the first 15 minutes after each App install: tells you on your phone when a\n  new version of Harness does not come up working, once you give it an alert check. It\n  puts back a new Harness version that never answered, once, from a backup made before it.\n");
    expect([...src.matchAll(/^import .* from "(.*)";$/gm)].map((m) => m[1])).toEqual(["node:crypto", "./report.ts"]); expect(src).not.toMatch(/fetch\(/);
    expect([...src.matchAll(/import\(.*/g)].map((m) => m[0])).toEqual(['import("./undo.ts").Undo;']);   // a type only: the undo is handed in
    expect([...made.matchAll(/\b(?:sup|k)\.(\w+)/g)].map((m) => m[1]).sort()).toEqual(["appInfo", "installAlert", "save", "st"]);
    // (0.4.0) the undo is handed exactly these Supervisor calls, and nothing else of the Supervisor's
    const main = text("rootfs/opt/keeper/main.ts"), undo = /new Undo\(\{[\s\S]*?\}\);/.exec(main)![0];
    expect(/sup: \{ ([\w, ]+) \}/.exec(undo)![1]).toBe("appInfo, makeBackup, backupInfo, backups, deleteBackup, restore, diskFree, busy"); expect(undo.match(/\bsup\b/g)!.length).toBe(1);
    expect(/const \{ ([\w, ]+) \} = sup;/.exec(main)![1]).toBe("appInfo, makeBackup, backupInfo, backups, deleteBackup, restore, diskFree, busy");
    // (0.4.0, round 2) the one thing main.ts sets on the install watch is the undo
    expect([...main.matchAll(/\binstalls\s*(?:\.\s*(\w+)|\[[^\]]*\])\s*(?:[-+*\/|&?]{0,3})=(?!=)/g)].map((m) => m[1])).toEqual(["undo"]);
  });
});
