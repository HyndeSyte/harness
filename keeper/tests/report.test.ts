// Keeper 0.2.0: the read-only watch on an App's own report (report.ts). It reads and logs; it has no way to do more.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseOptions } from "../rootfs/opt/keeper/core.ts";
import { parseReport, readReport, REPORT_MAX_BYTES, REPORT_RISE_MS, reportUrl, ReportWatch, UNREADABLE } from "../rootfs/opt/keeper/report.ts";

const HARNESS = "0fcc2575_harness";
const APPS = { [HARNESS]: "0fcc2575-harness:8098/report" };
const rep = (over: any = {}, inv: any = {}) => ({ format: 1, app: "harness", version: "0.30.0", build: "0123456789abcdef", status: "ok", uptime_s: 5,
  invariants: { outbox_queued: 0, outbox_dead: 0, handover_queue: 0, errors: 0, outward_unsettled: 0, record_errors: 0, counts_age_s: 1, ...inv }, ...over });
function rig(installed: string | null = "0.30.0") {
  const f = { answer: rep() as unknown, installed, now: 1_000_000, logs: [] as string[], urls: [] as (string | null)[] };
  const w = new ReportWatch({ read: async (url) => { f.urls.push(url); return f.answer; }, installed: async () => f.installed, log: (l) => f.logs.push(l), now: () => f.now,
    name: () => "Harness" });
  return { f, w, poll: () => w.poll(APPS) };
}

describe("0.2.0: an App's report is parsed whole or not at all", () => {
  test("the address: the option's path, or /report", () => {
    expect(reportUrl("0fcc2575-harness:8098/report")).toBe("http://0fcc2575-harness:8098/report");
    expect(reportUrl("h:8098")).toBe("http://h:8098/report");
    expect(reportUrl("h:8098/x?y=1")).toBeNull();
    expect(reportUrl("http://h:8098/report")).toBeNull();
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
      answer(403, JSON.stringify(rep())); expect(await readReport("http://h/report")).toBeNull();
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
    expect(f.logs).toEqual(["report: Harness answers as 0.30.0 while Home Assistant has 0.30.1 installed (read only: nothing is done)"]);
    f.answer = rep({ version: "0.30.1", build: "aaaaaaaaaaaaaaaa" }); await poll();
    expect(f.logs[1]).toStartWith("report: Harness runs 0.30.1 build aaaaaaaaaaaaaaaa");
    f.installed = null; await poll();                               // Home Assistant not answering: the report alone is read
    expect(f.logs.length).toBe(2);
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
    expect(cfg).toContain(`  report:\n    - "${HARNESS}=0fcc2575-harness:8098/report"\nschema:`);
    expect(cfg).toMatch(/\n  watch:\n    - 0fcc2575_cain\n  health:/);
    expect(parseOptions({ report: [`${HARNESS}=0fcc2575-harness:8098/report`, "Bad Slug=h:1", "nopair"] }).report).toEqual(APPS);
    expect(parseOptions({}).report).toEqual({});
    expect(parseOptions({ report: [`${HARNESS}=h:1`] }).watch).toEqual([]);
  });
  test("main.ts hands the watch only a read, the installed version, the log and the clock", () => {
    const main = readFileSync(join(dir, "rootfs/opt/keeper/main.ts"), "utf8");
    expect(main).toContain("new ReportWatch({ read: readReport, installed: async (slug) => (await sup.appInfo(slug))?.version ?? null, log, now: Date.now, name: appName });");
  });
});
