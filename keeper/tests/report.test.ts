// Keeper 0.2.0: the read-only watch on an App's own report (report.ts). It reads and logs; it has no way to do more.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Keeper, parseOptions } from "../rootfs/opt/keeper/core.ts";
import { NOT_200, parseReport, parseReportEntry, readReport, REPORT_LOOKUP_FRESH_MS, REPORT_LOOKUP_RETRY_MS, REPORT_MAX_BYTES, REPORT_READ_MS, REPORT_RISE_MS, reportUrl, ReportWatch,
  UNREADABLE } from "../rootfs/opt/keeper/report.ts";

const HARNESS = "0fcc2575_harness";
const APPS = { [HARNESS]: 8098 };
const rep = (over: any = {}, inv: any = {}) => ({ format: 1, app: "harness", version: "0.30.0", build: "0123456789abcdef", status: "ok", uptime_s: 5,
  invariants: { outbox_queued: 0, outbox_dead: 0, handover_queue: 0, errors: 0, outward_unsettled: 0, record_errors: 0, counts_age_s: 1, ...inv }, ...over });
function rig(installed: string | null = "0.30.0") {
  const f = { answer: rep() as unknown, installed, fail: false, lookups: 0, now: 1_000_000, logs: [] as string[], urls: [] as (string | null)[] };
  const w = new ReportWatch({ read: async (url) => { f.urls.push(url); return f.answer; },
    installed: async () => { f.lookups++; if (f.fail) throw new Error("supervisor down"); return f.installed; }, log: (l) => f.logs.push(l), now: () => f.now,
    name: () => "Harness" });
  return { f, w, poll: () => w.poll(APPS) };
}

describe("0.2.0: an App's report is parsed whole or not at all", () => {
  test("the address: the known App's own hostname, its port, and always /report", () => {
    expect(reportUrl(HARNESS, 8098)).toBe("http://0fcc2575-harness:8098/report");
    expect(reportUrl(HARNESS, 1)).toBe("http://0fcc2575-harness:1/report");
    expect(reportUrl(HARNESS, 65535)).toBe("http://0fcc2575-harness:65535/report");
  });
  test("a whole report of this format counts; anything else is no reading", () => {
    expect(parseReport(rep())).toEqual({ version: "0.30.0", build: "0123456789abcdef", status: "ok", invariants: rep().invariants });
    expect(parseReport(rep({}, { outbox_queued: null }))?.invariants.outbox_queued).toBeNull();
    for (const bad of [null, "x", [], rep({ format: 2 }), rep({ version: "0.30" }), rep({ build: "no spaces here" }), rep({ invariants: [] }), rep({ invariants: null }),
      rep({}, { errors: -1 }), rep({}, { errors: 1.5 }), rep({}, { errors: "3" }), rep({}, { "Bad Name": 1 })]) expect(parseReport(bad)).toBeNull();
  });
  test("the read: only a 200 with a small JSON body; a failure is no reading, never a throw", async () => {
    const real = globalThis.fetch;
    const answer = (status: number, body: string) => { globalThis.fetch = (async () => new Response(body, { status })) as any; };
    try {
      answer(200, JSON.stringify(rep())); expect(parseReport(await readReport("http://h/report"))?.version).toBe("0.30.0");
      answer(403, JSON.stringify(rep())); expect(await readReport("http://h/report")).toBeNull(); expect(await readReport("http://h/report", undefined, undefined, true)).toBe(NOT_200);
      answer(200, "not json"); expect(await readReport("http://h/report")).toBe(UNREADABLE);
      answer(200, JSON.stringify({ pad: "x".repeat(REPORT_MAX_BYTES) })); expect(await readReport("http://h/report")).toBe(UNREADABLE);
      globalThis.fetch = (async () => { throw new Error("down"); }) as any; expect(await readReport("http://h/report")).toBeNull();
      expect(await readReport(null)).toBeNull();
    } finally { globalThis.fetch = real; }
  });
});

describe("0.2.0: the watch reads and logs, and says each thing once", () => {
  test("the version and build are said when they first show, not on every poll, and again when they change", async () => {
    const { f, w, poll } = rig();
    await poll(); await poll(); await poll();
    expect(f.urls).toEqual(Array(3).fill("http://0fcc2575-harness:8098/report"));
    expect(f.logs).toEqual(["report: Harness runs 0.30.0 build 0123456789abcdef (status ok; outbox_queued 0, outbox_dead 0, handover_queue 0, errors 0, outward_unsettled 0, record_errors 0, counts_age_s 1); read only"]);
    expect(w.last(HARNESS)?.build).toBe("0123456789abcdef");
    f.answer = rep({ build: "fedcba9876543210" }); await poll();
    expect(f.logs.length).toBe(2);
    expect(f.logs[1]).toContain("build fedcba9876543210");
  });
  test("a report that stops answering is said once, and its return is said", async () => {
    const { f, w, poll } = rig();
    await poll();
    f.answer = null; await poll(); await poll();
    expect(f.logs[1]).toBe("report: Harness didn't answer (read only: nothing is done)");
    expect(f.logs.length).toBe(2);
    expect(w.last(HARNESS)).toBeNull();
    f.answer = { format: 1, version: "x" }; await poll(); await poll();   // not a whole report: no reading, said once
    expect(f.logs[2]).toBe("report: Harness unreadable (read only: nothing is done)");
    expect(f.logs.length).toBe(3);
    f.answer = rep(); await poll();
    expect(f.logs.length).toBe(4);
    expect(f.logs[3]).toStartWith("report: Harness runs 0.30.0");
  });
  test("the old version still answering after an install is named, and proves nothing", async () => {
    const { f, poll } = rig("0.30.1");
    await poll(); await poll();
    expect(f.logs[0]).toBe("report: Harness answers as 0.30.0 while Home Assistant has 0.30.1 installed (read only: nothing is done)");
    expect(f.logs[1]).toStartWith("report: Harness runs 0.30.0 build 0123456789abcdef");
    expect(f.logs.length).toBe(2);                                  // said once while it lasts
    f.answer = rep({ version: "0.30.1", build: "aaaaaaaaaaaaaaaa" }); await poll();
    expect(f.logs[2]).toBe("report: Harness answers as 0.30.1, the version Home Assistant has installed (read only: nothing is done)");
    expect(f.logs[3]).toStartWith("report: Harness runs 0.30.1 build aaaaaaaaaaaaaaaa");
    f.installed = null; await poll();                               // Home Assistant not answering: the report alone is read
    expect(f.logs.length).toBe(4);
  });
  test("a count of trouble that rises is said, at most once an hour, against the last one said", async () => {
    const { f, poll } = rig();
    await poll();
    f.answer = rep({}, { outbox_queued: 9, handover_queue: 4 }); await poll();     // depth moving is ordinary
    expect(f.logs.length).toBe(1);
    f.answer = rep({}, { outbox_dead: 2, errors: 5 }); await poll();
    expect(f.logs[1]).toBe("report: Harness outbox_dead 0 to 2, errors 0 to 5 (read only: nothing is done)");
    f.answer = rep({}, { outbox_dead: 3, errors: 5 }); await poll();
    expect(f.logs.length).toBe(2);                                   // inside the hour
    f.now += REPORT_RISE_MS; await poll();
    expect(f.logs[2]).toBe("report: Harness outbox_dead 2 to 3 (read only: nothing is done)");
    f.now += REPORT_RISE_MS; await poll();
    expect(f.logs.length).toBe(3);                                   // nothing rose since
  });
  test("a count unknown at first is measured from when it is first known", async () => {
    const { f, poll } = rig();
    f.answer = rep({}, { outbox_dead: null }); await poll();
    f.answer = rep({}, { outbox_dead: 4 }); await poll();
    expect(f.logs.length).toBe(1);
    f.answer = rep({}, { outbox_dead: 5 }); await poll();
    expect(f.logs[1]).toBe("report: Harness outbox_dead 4 to 5 (read only: nothing is done)");
  });
  test("a read that throws is only a missed reading, and an App taken off the option is forgotten", async () => {
    const logs: string[] = [];
    const w = new ReportWatch({ read: async () => { throw new Error("boom"); }, installed: async () => null, log: (l) => logs.push(l), now: () => 0, name: () => "Harness" });
    await w.poll(APPS);
    expect(logs).toEqual([]);
    const { f, w: w2 } = rig();
    await w2.poll(APPS); await w2.poll({});
    expect(w2.last(HARNESS)).toBeNull();
    await w2.poll(APPS);
    expect(f.logs.length).toBe(2);                                   // read afresh
  });
});

describe("fix round: nothing a report says reaches the log unless it is on a list", () => {
  const SECRET = ["sk", "live", "Zx9Qp2Lm8Rt4Vw6Y"].join("-");   // made up, and built here so no scan reads it as a key
  test("a secret in any field makes the whole report unreadable, and the log never holds it", async () => {
    const cases: unknown[] = [rep({ build: SECRET }), rep({ build: "0123456789ABCDEF" }), rep({ build: "0123456789abcde" }), rep({ status: "skliveabc" }), rep({ status: SECRET }),
      rep({ version: SECRET }), rep({}, { sklivezxqplm: 1 }), rep({}, { [SECRET]: 1 }), rep({}, { errors: SECRET }), rep({ [SECRET]: 1 }), rep({ note: SECRET }), rep({ app: SECRET }),
      rep({ uptime_s: SECRET }), { format: 1, version: "0.30.0", build: "0123456789abcdef", status: "ok" }, SECRET, [SECRET]];
    for (const bad of cases) {
      expect(parseReport(bad)).toBeNull();
      const { f, poll } = rig();
      f.answer = bad; await poll();
      expect(f.logs).toEqual(["report: Harness unreadable (read only: nothing is done)"]);
    }
  });
  test("every status and count Harness sends is accepted, and only those", () => {
    for (const status of ["ok", "stuck", "starting", "degraded", "unknown"]) expect(parseReport(rep({ status }))?.status).toBe(status);
    expect(Object.keys(parseReport(rep())!.invariants).sort()).toEqual(["counts_age_s", "errors", "handover_queue", "outbox_dead", "outbox_queued", "outward_unsettled", "record_errors"]);
    expect(parseReport(rep({}, { errors: Number.MAX_SAFE_INTEGER + 1 }))).toBeNull();
  });
});

describe("fix round: the body's cap holds while it is read", () => {
  test("a body over the cap is cancelled part way, never read whole", async () => {
    const real = globalThis.fetch;
    let pulled = 0, cancelled = false;
    const chunk = new Uint8Array(4096).fill(120);
    globalThis.fetch = (async () => new Response(new ReadableStream({ pull(c) { pulled++; if (pulled > 1000) c.close(); else c.enqueue(chunk); }, cancel() { cancelled = true; } }), { status: 200 })) as any;
    try {
      expect(await readReport("http://h/report")).toBe(UNREADABLE);
      expect(cancelled).toBe(true);
      expect(pulled).toBeLessThan(8);                                 // 3 chunks pass the cap; the rest is never asked for
      // bytes, not characters: 3,000 three-byte characters are 9,000 bytes
      globalThis.fetch = (async () => new Response(JSON.stringify({ pad: "\u20ac".repeat(3000) }), { status: 200 })) as any;
      expect(await readReport("http://h/report")).toBe(UNREADABLE);
      globalThis.fetch = (async () => new Response("x", { status: 200, headers: { "content-length": "999999" } })) as any;
      expect(await readReport("http://h/report")).toBe(UNREADABLE);
      globalThis.fetch = (async () => new Response(JSON.stringify(rep()), { status: 200 })) as any;
      expect(parseReport(await readReport("http://h/report"))?.build).toBe("0123456789abcdef");
    } finally { globalThis.fetch = real; }
  });
});

describe("fix round: one poll at a time, bounded lookups, resets and status changes", () => {
  test("a poll still running makes the next one a no-op", async () => {
    const { f, w } = rig();
    let release = () => {};
    const slow = new ReportWatch({ read: () => new Promise((r) => { f.urls.push("asked"); release = () => r(rep()); }), installed: async () => null, log: (l) => f.logs.push(l), now: () => 0, name: () => "Harness" });
    const first = slow.poll(APPS);
    await slow.poll(APPS); await slow.poll(APPS);
    expect(f.urls).toEqual(["asked"]);
    release(); await first;
    expect(f.logs.length).toBe(1);
    void w;
  });
  test("a version lookup that never answers is given up on, and the report is still read", async () => {
    const logs: string[] = [];
    const w = new ReportWatch({ read: async () => rep(), installed: () => new Promise(() => {}), log: (l) => logs.push(l), now: () => 0, name: () => "Harness", lookupMs: 20 });
    await w.poll(APPS);
    expect(logs[0]).toStartWith("report: Harness runs 0.30.0");
  });
  test("a count that fell (a restart) is the new base, so a later rise is said", async () => {
    const { f, poll } = rig();
    f.answer = rep({}, { errors: 5 }); await poll();
    f.answer = rep({}, { errors: 0 }); await poll();
    f.answer = rep({}, { errors: 4 }); await poll();
    expect(f.logs[1]).toBe("report: Harness errors 0 to 4 (read only: nothing is done)");
  });
  test("a status change on the same version and build is said, once", async () => {
    const { f, poll } = rig();
    await poll();
    f.answer = rep({ status: "stuck" }); await poll(); await poll();
    expect(f.logs[1]).toBe("report: Harness status ok to stuck (read only: nothing is done)");
    expect(f.logs.length).toBe(2);
    f.answer = rep({ status: "stuck" }, { errors: 2 }); await poll();
    expect(f.logs[2]).toBe("report: Harness errors 0 to 2 (read only: nothing is done)");   // the counts' base was kept
  });
});

// Review fix 1: the option names only a known App's slug (and port); the host and path are never the option's.
const REFUSED = ["127.0.0.1:8097/x", "localhost:8097", "supervisor:80/addons", "homeassistant:8123", "example.com:80", "10.0.0.5:8098", "[::1]:8098",
  "0fcc2575-harness.local:8098", "0fcc2575.harness:8098", "0fcc2575_cain:8098", "0fcc2575_keeper", `${HARNESS}:0`, `${HARNESS}:70000`, `${HARNESS}:65536`,
  `${HARNESS}:08098x`, `${HARNESS}:08098`, `${HARNESS}:01`, ` ${HARNESS}`, `${HARNESS} `, ` ${HARNESS}:8098 `, `\t${HARNESS}:8098`,
  `${HARNESS}=0fcc2575-harness:8098/report`, `${HARNESS}:8098/report`, `${HARNESS}:8098/x`, "constructor", "__proto__", ""];
const SLUGS: [string, number][] = [["127.0.0.1", 8097], ["localhost", 8097], ["supervisor", 80], ["homeassistant", 8123], ["example.com", 80], ["10.0.0.5", 8098],
  ["0fcc2575-harness", 8098], ["0fcc2575.harness", 8098], ["0fcc2575_cain", 8098], ["constructor", 8098], ["__proto__", 8098], [HARNESS, 0], [HARNESS, 70000],
  [HARNESS, 1.5], [HARNESS, NaN], [HARNESS, -1]];
const minimalKeeper = (appInfo: (slug: string) => Promise<any>, logs: string[]) => new Keeper({
  now: () => Date.parse("2026-12-21T10:00:00Z"), version: "0.2.0", self: "0fcc2575_keeper",
  appInfo, backupInfo: async () => ({ homeassistant: null, addons: [], folders: [], sizeBytes: 0 }), makeBackup: async () => null as any,
  restore: async () => ({ kind: "refused", why: "no" } as any), job: async () => null,
  live: async () => true, ready: async () => true, ping: async () => true, options: () => null, save: () => true, log: (l) => logs.push(l),
  deleteBackup: async () => true, backups: async () => [],
  keyFiles: { place: () => [], read: () => null, control: () => "backup-check-control", clear: () => {}, sweep: () => [] },
  download: async () => null,
} as any, null);

describe("review fix 1: the report address is confined to the known App it names", () => {
  test("the option: only Harness's slug, optionally with a port of 1 to 65535", () => {
    expect(parseReportEntry(HARNESS)).toEqual([HARNESS, 8098]);
    expect(parseReportEntry(`${HARNESS}:8098`)).toEqual([HARNESS, 8098]);
    expect(parseReportEntry(`${HARNESS}:1`)).toEqual([HARNESS, 1]);
    expect(parseReportEntry(`${HARNESS}:65535`)).toEqual([HARNESS, 65535]);
    for (const bad of [...REFUSED, null, 8098, {}]) expect(parseReportEntry(bad)).toBeNull();
    const o = parseOptions({ report: [...REFUSED, `${HARNESS}:8098`] });
    expect({ ...o.report }).toEqual({ [HARNESS]: 8098 });
    expect(o.report_dropped).toBe(REFUSED.length);
    expect(Object.getPrototypeOf(o.report)).toBeNull();
  });
  test("config.yaml's schema allows the same entries and refuses the same ones", () => {
    const cfg = readFileSync(join(import.meta.dir, "..", "config.yaml"), "utf8");
    const m = /\n  report:\n    - match\((.*)\)\n/.exec(cfg.slice(cfg.indexOf("\nschema:")));
    expect(m).not.toBeNull();
    const re = new RegExp(m![1]);
    for (const ok of [HARNESS, `${HARNESS}:8098`, `${HARNESS}:1`, `${HARNESS}:65535`, `${HARNESS}:9999`, `${HARNESS}:60000`]) {
      expect(re.test(ok)).toBe(true);
      expect(parseReportEntry(ok)).not.toBeNull();
    }
    for (const bad of [...REFUSED, `${HARNESS}:00`, `${HARNESS}:65540`, `${HARNESS}:99999`]) {
      expect(re.test(bad)).toBe(false);
      expect(parseReportEntry(bad)).toBeNull();
    }
  });
  test("reportUrl refuses anything but a known slug and a port of 1 to 65535", () => {
    for (const [slug, port] of SLUGS) expect(reportUrl(slug, port)).toBeNull();
  });
  test("a refused entry is never fetched: neither by the watch nor by readReport, and nothing of it is logged", async () => {
    const real = globalThis.fetch;
    let fetched = 0;
    globalThis.fetch = (async () => { fetched++; return new Response(JSON.stringify(rep()), { status: 200 }); }) as any;
    try {
      for (const [slug, port] of SLUGS) {
        const logs: string[] = [];
        const w = new ReportWatch({ read: readReport, installed: async () => null, log: (l) => logs.push(l), now: () => 0, name: () => "Harness" });
        await w.poll({ [slug]: port }); await w.poll({ [slug]: port });
        expect(logs).toEqual(["report: an entry is not a known report and is not read (read only: nothing is done)"]);
      }
      expect(fetched).toBe(0);
    } finally { globalThis.fetch = real; }
  });
  test("dropped at option parse with a fixed line, said once, holding nothing of the entries", () => {
    const logs: string[] = [];
    const k = minimalKeeper(async () => null, logs);
    k.useOptions({ report: [...REFUSED, `${HARNESS}:8098`] });
    k.useOptions({ report: [...REFUSED, `${HARNESS}:8098`] });
    const said = logs.filter((l) => l.startsWith("report:"));
    expect(said).toEqual([`report: an entry is not a known report and is not read (${REFUSED.length} of the report option's entries dropped)`]);
    for (const l of logs) for (const bad of ["127.0.0.1", "localhost", "supervisor:80", "homeassistant", "example.com", "10.0.0.5"]) expect(l).not.toContain(bad);
    expect({ ...k.opts.report }).toEqual({ [HARNESS]: 8098 });
  });
});

describe("review fix 2: the seen list is a Map", () => {
  test("the slugs constructor, __proto__ and toString are only ever their own entries", async () => {
    const logs: string[] = [];
    const w = new ReportWatch({ read: async () => rep(), installed: async () => "0.30.0", log: (l) => logs.push(l), now: () => 0, name: () => "Harness" });
    for (const slug of ["constructor", "__proto__", "toString"]) expect(w.last(slug)).toBeNull();
    await w.poll({ constructor: 8098, toString: 8098, [HARNESS]: 8098 });
    await w.poll({ constructor: 8098, [HARNESS]: 8098 });
    for (const slug of ["constructor", "__proto__", "toString"]) expect(w.last(slug)).toBeNull();
    expect(w.last(HARNESS)?.version).toBe("0.30.0");
    expect((Object as any).said).toBeUndefined();
    expect(({} as any).said).toBeUndefined();
    expect(logs.filter((l) => l.includes("not a known report")).length).toBe(2);   // one for each refused slug, once each
    await w.poll({});
    expect(w.last(HARNESS)).toBeNull();
  });
});

describe("review fix 3: the installed version's lookup", () => {
  test("is made once for each new version or build, and not again while its answer is fresh and agrees", async () => {
    let calls = 0;
    const logs: string[] = [];
    let answer: unknown = rep();
    const w = new ReportWatch({ read: async () => answer, installed: async () => { calls++; return "0.30.0"; }, log: (l) => logs.push(l), now: () => 0, name: () => "Harness" });
    expect(calls).toBe(0);
    await w.poll(APPS); expect(calls).toBe(1);                             // first seen: the one lookup
    for (let i = 0; i < 4; i++) { await w.poll(APPS); expect(calls).toBe(1); }   // the same build: none
    answer = null; await w.poll(APPS); expect(calls).toBe(1);              // no answer: none
    answer = rep(); await w.poll(APPS); expect(calls).toBe(1);             // back after a gap with the same build: none
    answer = rep({ build: "fedcba9876543210" }); await w.poll(APPS); expect(calls).toBe(2);   // a new build: one more
    await w.poll(APPS); expect(calls).toBe(2);                             // the same build again: none
    answer = rep({ version: "0.30.1", build: "1111111111111111" }); await w.poll(APPS); expect(calls).toBe(3);   // a new version and build: one more
  });
  test("a hanging lookup is never stacked, holds up no later poll, and doesn't delay the install tick", async () => {
    let calls = 0, release = (_v: any) => {};
    const appInfo = (slug: string) => slug === HARNESS ? (calls++, new Promise((r) => { release = r; })) : Promise.resolve(null);
    const logs: string[] = [];
    let answer: unknown = rep();
    const w = new ReportWatch({ read: async () => answer, installed: async (slug) => ((await appInfo(slug)) as any)?.version ?? null, log: (l) => logs.push(l), now: () => 0,
      name: () => "Harness", lookupMs: 200 });
    const k = minimalKeeper(appInfo, []);
    k.useOptions({ watch: ["0fcc2575_cain"], report: [HARNESS] });
    expect(calls).toBe(0);
    let t = Date.now();
    await w.poll(APPS);                                                    // the first waits at most lookupMs
    expect(Date.now() - t).toBeLessThan(1_000);
    expect(calls).toBe(1);
    expect(logs[0]).toStartWith("report: Harness runs 0.30.0");
    t = Date.now();
    for (let i = 0; i < 3; i++) { await w.poll(APPS); expect(calls).toBe(1); }   // the same build while it hangs: none
    answer = rep({ build: "fedcba9876543210" });                          // a new build while the lookup still hangs
    await w.poll(APPS); expect(calls).toBe(1);                             // would be looked up, but one is outstanding: none
    for (let i = 0; i < 3; i++) { await w.poll(APPS); expect(calls).toBe(1); }
    expect(Date.now() - t).toBeLessThan(150);                             // no later poll waits on it
    expect(logs[1]).toStartWith("report: Harness runs 0.30.0 build fedcba9876543210");
    // the install tick, with the lookup still outstanding, runs through as it would without the report
    t = Date.now();
    await k.poll();
    expect(Date.now() - t).toBeLessThan(1_000);
    expect(calls).toBe(1);
    // once it settles, the next poll looks up again (the build it was for is gone), and the one after makes none
    release({ version: "0.30.0" }); await new Promise((r) => setTimeout(r, 0));
    expect(calls).toBe(1);
    answer = rep({ version: "0.30.0", build: "1111111111111111" }); await w.poll(APPS); expect(calls).toBe(2);
    release({ version: "0.30.0" }); await new Promise((r) => setTimeout(r, 0));
    await w.poll(APPS); expect(calls).toBe(2);
  });
});

describe("final review fix: the installed version is asked again, never cached for ever", () => {
  const MIS = "report: Harness answers as 0.30.0 while Home Assistant has 0.30.1 installed (read only: nothing is done)";
  const BACK = "report: Harness answers as 0.30.0, the version Home Assistant has installed (read only: nothing is done)";
  test("a mismatch is asked again on the next poll, and the installed version catching up is said (the build unchanged)", async () => {
    const { f, poll } = rig("0.30.1");
    await poll(); expect(f.lookups).toBe(1);
    expect(f.logs).toEqual([MIS, expect.stringMatching(/^report: Harness runs 0\.30\.0 build 0123456789abcdef/)]);
    await poll(); expect(f.lookups).toBe(2);                              // still a mismatch: asked again, said once
    expect(f.logs.length).toBe(2);
    f.installed = "0.30.0"; await poll(); expect(f.lookups).toBe(3);      // Home Assistant caught up, the report unchanged
    expect(f.logs[2]).toBe(BACK);
    await poll(); expect(f.lookups).toBe(3);                              // agrees and fresh: not asked
    expect(f.logs.length).toBe(3);
  });
  test("an answer over 10 minutes old is asked again", async () => {
    const { f, poll } = rig();
    await poll(); expect(f.lookups).toBe(1);
    f.now += REPORT_LOOKUP_FRESH_MS - 1; await poll(); expect(f.lookups).toBe(1);
    f.now += 1; await poll(); expect(f.lookups).toBe(2);
    f.installed = "0.30.1"; f.now += REPORT_LOOKUP_FRESH_MS; await poll(); expect(f.lookups).toBe(3);
    expect(f.logs[1]).toBe(MIS);
  });
  test("a failed lookup is asked again at most once a minute, and then its answer is said", async () => {
    const { f, poll } = rig("0.30.1");
    f.fail = true;
    await poll(); expect(f.lookups).toBe(1);
    expect(f.logs.length).toBe(1);                                        // the version unknown: the report alone
    expect(f.logs[0]).toStartWith("report: Harness runs 0.30.0");
    f.now += REPORT_LOOKUP_RETRY_MS - 1; await poll(); expect(f.lookups).toBe(1);   // inside the minute: not asked
    f.now += 1; await poll(); expect(f.lookups).toBe(2);                  // still failing: asked once more
    f.fail = false;
    f.now += 1_000; await poll(); expect(f.lookups).toBe(2);
    f.now += REPORT_LOOKUP_RETRY_MS; await poll(); expect(f.lookups).toBe(3);
    expect(f.logs[1]).toBe(MIS);
  });
  test("a lookup that answers nothing counts as failed, and is asked again", async () => {
    const { f, poll } = rig(null);
    await poll(); expect(f.lookups).toBe(1);
    await poll(); expect(f.lookups).toBe(1);
    f.installed = "0.30.1"; f.now += REPORT_LOOKUP_RETRY_MS; await poll(); expect(f.lookups).toBe(2);
    expect(f.logs[1]).toBe(MIS);
  });
  test("a lookup that timed out is asked again once it has settled, a minute after it began", async () => {
    let calls = 0, release = (_v: string | null) => {};
    const logs: string[] = [];
    let now = 0;
    const w = new ReportWatch({ read: async () => rep(), installed: () => (calls++, new Promise((r) => { release = r; })), log: (l) => logs.push(l), now: () => now,
      name: () => "Harness", lookupMs: 20 });
    await w.poll(APPS); expect(calls).toBe(1);
    now += REPORT_LOOKUP_RETRY_MS; await w.poll(APPS); expect(calls).toBe(1);   // still outstanding: never a second
    release(null); await new Promise((r) => setTimeout(r, 0));
    await w.poll(APPS); expect(calls).toBe(2);
    release("0.30.1"); await new Promise((r) => setTimeout(r, 0));
    expect(logs).toEqual([expect.stringMatching(/^report: Harness runs 0\.30\.0/)]);
    await w.poll(APPS); expect(calls).toBe(3);                            // a mismatch is asked again
    expect(logs[1]).toBe(MIS);
  });
  test("status changes and rising counts after a mismatch are still said", async () => {
    const { f, poll } = rig("0.30.1");
    await poll();
    expect(f.logs[0]).toBe(MIS);
    f.answer = rep({ status: "stuck" }); await poll();
    expect(f.logs[2]).toBe("report: Harness status ok to stuck (read only: nothing is done)");
    f.answer = rep({ status: "stuck" }, { errors: 3 }); await poll();
    expect(f.logs[3]).toBe("report: Harness errors 0 to 3 (read only: nothing is done)");
    f.now += REPORT_RISE_MS; f.answer = rep({ status: "stuck" }, { errors: 7 }); await poll();
    expect(f.logs[4]).toBe("report: Harness errors 3 to 7 (read only: nothing is done)");
    expect(f.logs.filter((l) => l === MIS).length).toBe(1);
    expect(f.lookups).toBe(4);                                            // asked on every poll while it differs
  });
});

describe("review fix 4: a body that drips in under the cap", () => {
  test("is given up on within the read's limit, and the watch's busy clears", async () => {
    const real = globalThis.fetch;
    let fetched = 0, cancelled = false, dripped = 0;
    const drip = () => new Response(new ReadableStream({
      async pull(c) { await new Promise((r) => setTimeout(r, 1_000)); if (!cancelled) { dripped++; c.enqueue(new Uint8Array([32])); } },
      cancel() { cancelled = true; },
    }), { status: 200 });
    globalThis.fetch = (async () => { fetched++; return fetched === 1 ? drip() : new Response(JSON.stringify(rep()), { status: 200 }); }) as any;
    const logs: string[] = [];
    const w = new ReportWatch({ read: readReport, installed: async () => "0.30.0", log: (l) => logs.push(l), now: () => 0, name: () => "Harness" });
    try {
      expect(REPORT_READ_MS).toBe(5_000);
      const t = Date.now();
      await w.poll(APPS);
      const took = Date.now() - t;
      expect(took).toBeGreaterThanOrEqual(REPORT_READ_MS - 100);
      expect(took).toBeLessThan(REPORT_READ_MS + 1_500);
      expect(cancelled).toBe(true);
      expect(dripped).toBeLessThan(REPORT_MAX_BYTES);
      expect(logs).toEqual(["report: Harness didn't answer (read only: nothing is done)"]);
      await w.poll(APPS);                                                  // busy cleared: the next poll reads
      expect(fetched).toBe(2);
      expect(logs[1]).toStartWith("report: Harness runs 0.30.0");
    } finally { globalThis.fetch = real; }
  }, 15_000);
  test("headers that never come are no answer within the limit too", async () => {
    const real = globalThis.fetch;
    globalThis.fetch = (() => new Promise(() => {})) as any;
    try {
      const t = Date.now();
      expect(await readReport("http://0fcc2575-harness:8098/report", 100)).toBeNull();
      expect(Date.now() - t).toBeLessThan(1_000);
    } finally { globalThis.fetch = real; }
  });
});

describe("0.2.0: it ships dark", () => {
  const dir = join(import.meta.dir, "..");
  const src = readFileSync(join(dir, "rootfs/opt/keeper/report.ts"), "utf8");
  test("the watch imports nothing: it can reach no attempt, backup, restore, ping or state", () => {
    const code = src.replace(/^\s*\/\/.*$/gm, "");
    expect(code).not.toMatch(/\bimport\b/);
    expect(code).not.toMatch(/restore|makeBackup|\bsave\b|writeFile|method:|POST/);
    expect(code.match(/fetch\(/g)?.length).toBe(1);                                  // one GET, in readReport
  });
  test("the option: Harness's report by default, parsed like health, and Harness is not on the watch list", () => {
    const cfg = readFileSync(join(dir, "config.yaml"), "utf8");
    expect(cfg).toContain(`  report:\n    - "${HARNESS}:8098"\nschema:`);
    expect(cfg).toMatch(/\n  watch:\n    - 0fcc2575_cain\n  health:/);
    expect({ ...parseOptions({ report: [`${HARNESS}:8098`, "Bad Slug:1", "nopair"] }).report }).toEqual(APPS);
    expect({ ...parseOptions({ report: [HARNESS] }).report }).toEqual(APPS);                   // the port defaults to Harness's own
    expect({ ...parseOptions({}).report }).toEqual({});
    expect(parseOptions({ report: [`${HARNESS}:1`] }).watch).toEqual([]);
  });
  test("main.ts hands the watch only a read, the installed version, the log and the clock", () => {
    const main = readFileSync(join(dir, "rootfs/opt/keeper/main.ts"), "utf8");
    expect(main).toContain("new ReportWatch({ read: readReport, installed: async (slug) => (await sup.appInfo(slug))?.version ?? null, log, now: Date.now, name: appName });");
  });
});
