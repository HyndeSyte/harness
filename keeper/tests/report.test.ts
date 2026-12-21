// Keeper 0.2.0: the read-only watch on an App's own report (report.ts). It reads and logs; it has no way to do more.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseOptions } from "../rootfs/opt/keeper/core.ts";
import { parseReport, readReport, REPORT_MAX_BYTES, REPORT_RISE_MS, reportUrl, ReportWatch } from "../rootfs/opt/keeper/report.ts";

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
    expect(parseReport(rep({ status: "<b>x</b>" }))?.status).toBe("unknown");
    for (const bad of [null, "x", [], rep({ format: 2 }), rep({ version: "0.30" }), rep({ build: "no spaces here" }), rep({ invariants: [] }), rep({ invariants: null }),
      rep({}, { errors: -1 }), rep({}, { errors: 1.5 }), rep({}, { errors: "3" }), rep({}, { "Bad Name": 1 })]) expect(parseReport(bad)).toBeNull();
  });
  test("the read: only a 200 with a small JSON body; a failure is no reading, never a throw", async () => {
    const real = globalThis.fetch;
    const answer = (status: number, body: string) => { globalThis.fetch = (async () => new Response(body, { status })) as any; };
    try {
      answer(200, JSON.stringify(rep())); expect(parseReport(await readReport("http://h/report"))?.version).toBe("0.30.0");
      answer(403, JSON.stringify(rep())); expect(await readReport("http://h/report")).toBeNull();
      answer(200, "not json"); expect(await readReport("http://h/report")).toBeNull();
      answer(200, JSON.stringify({ pad: "x".repeat(REPORT_MAX_BYTES) })); expect(await readReport("http://h/report")).toBeNull();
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
    f.answer = { format: 1, version: "x" }; await poll();           // not a whole report: still no reading
    expect(f.logs.length).toBe(2);
    f.answer = rep(); await poll();
    expect(f.logs.length).toBe(3);
    expect(f.logs[2]).toStartWith("report: Harness runs 0.30.0");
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
