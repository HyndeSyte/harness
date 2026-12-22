// Cain 0.19.2: the link's drill store is the drill's own (link/drill.ts linkDrillStore, as main.ts builds it). From 0.19.0 main.ts
// imported fileStore from both ./drill and ./watch; Bun binds the later one without checking, so the drill got the watch's store
// ({load, save}: no highWater) and every install of Cain was refused ("the drill flags' high-water time can't be kept").
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLAIM_SUFFIX, type DrillStore, drillDeps, helperMode, linkDrillStore, saidStore, storeWhy } from "../rootfs/opt/cain/link/drill";

const MAIN = join(import.meta.dir, "../rootfs/opt/cain/link/main.ts");

describe("the link's drill store (Cain 0.19.2)", () => {
  test("is the drill's store, with highWater, refused, storeRefused and recordNonce", () => {
    const dir = mkdtempSync(join(tmpdir(), "drill-store-"));
    const store = linkDrillStore({}, join(dir, "trust"), join(dir, "link"), Date.now);
    for (const k of ["highWater", "refused", "storeRefused", "recordNonce"] as const) expect(typeof store[k]).toBe("function");
  });

  test("with no flag file, spend on a temp folder answers mode null", () => {
    const dir = mkdtempSync(join(tmpdir(), "drill-store-"));
    const env = { CAIN_DRILL_FLAG: join(dir, "trust", "keeper-drill.json") };
    const lines: string[] = [];
    const drill = drillDeps(linkDrillStore(env, join(dir, "trust"), join(dir, "link"), Date.now), () => null, Date.now, (l) => lines.push(l));
    expect(drill.spend("0.19.2")).toEqual({ mode: null });
    expect(lines.join("\n")).not.toContain("high-water");
  });

  test("main.ts builds it with linkDrillStore and imports the watch's store under its own name", () => {
    const src = readFileSync(MAIN, "utf8");
    expect(src).toMatch(/const drillStore = linkDrillStore\(/);
    expect(src).toMatch(/fileStore as watchFileStore[^\n]*from "\.\/watch"/);
  });
});

// Dec 22 (Nov 27's outage logged no cause): a store failure says its error's code, system call and path, and never a file's
// contents or an error's message.
describe("a drill store failure names its cause", () => {
  const SECRET = "contents-of-the-file";
  const caught = (f: () => unknown) => { try { f(); } catch (e) { return e; } throw new Error("it didn't throw"); };

  test("storeWhy: a real error's three facts; a parse error or a fault in the code only its kind; no control characters", () => {
    const missing = join(mkdtempSync(join(tmpdir(), "drill-store-")), "none");
    expect(storeWhy(caught(() => readFileSync(missing)))).toBe(`ENOENT, open, ${missing}`);
    expect(storeWhy(caught(() => JSON.parse(SECRET)))).toBe("SyntaxError");
    expect(storeWhy(caught(() => ({} as any).highWater()))).toBe("TypeError");
    expect(storeWhy({ code: "E\nX", path: "/a\u0000b" })).toBe("E?X, /a?b");
    for (const odd of [undefined, null, SECRET, 7, {}]) expect(storeWhy(odd)).toBe("no error code");
  });

  test("whichever call of the store fails, its line names the call and why, and the error goes on to the caller", () => {
    const e = Object.assign(new Error(`EIO: i/o error, ${SECRET}`), { code: "EIO", syscall: "read", path: "/x/file" });
    const names = Object.keys(linkDrillStore({}, "/x", "/x"));
    expect(names.length).toBeGreaterThan(12);
    for (const k of names) {
      const lines: string[] = [];
      const store = saidStore({ [k]: () => { throw e; } } as unknown as DrillStore, (l) => lines.push(l)) as any;
      expect(caught(() => store[k]())).toBe(e);
      expect(lines).toEqual([`the drill store's ${k} failed (EIO, read, /x/file)`]);
    }
  });

  test("the link's own store on real files: a failed call and one the store goes on from are both said; a missing file isn't a failure", () => {
    const d = mkdtempSync(join(tmpdir(), "drill-store-")), lines: string[] = [];
    const open = () => linkDrillStore({}, join(d, "trust"), join(d, "link"), Date.now, (l) => lines.push(l));
    const spend = (s: DrillStore) => drillDeps(s, () => null, Date.now, (l) => lines.push(l)).spend("0.1.0");
    expect(spend(open())).toEqual({ mode: null });
    expect(lines).toEqual([]);
    writeFileSync(join(d, "link/keeper-drill-refused.json"), SECRET);             // damaged: its parse error quotes it
    expect(spend(open())).toHaveProperty("error");
    expect(lines[0]).toBe("the drill store's refused failed (SyntaxError)");
    // Folders where files belong: each read or write fails for real, by a code the platform picks.
    mkdirSync(join(d, `trust/keeper-drill.json${CLAIM_SUFFIX}${"a".repeat(12)}`), { recursive: true });
    mkdirSync(join(d, "trust/keeper-drill-aborted.jsonl"));
    open().claimed();
    open().aborted(`{"why":"${SECRET}"}`);
    for (const what of ["a claimed flag can't be read", "the aborted record couldn't be written"])
      expect(lines.filter((l) => l.startsWith(`${what} (E`)).length).toBe(1);
    expect(lines.join("\n")).not.toContain(SECRET);
  });

  test("the run script's helper: a mark that can't be read is said with its cause, and the start goes on", async () => {
    const lines: string[] = [];
    expect(await helperMode({ version: "0.1.0", now: Date.now, sleep: async () => {}, loadMark: () => { throw Object.assign(new Error(SECRET), { code: "EACCES" }); },
      dropMark: () => {}, pub: () => null, ask: null, abortedFor: () => false, aborted: () => {}, log: (l) => lines.push(l) })).toBe("");
    expect(lines).toEqual(["the drill mark can't be read (EACCES): this start goes on as usual"]);
  });
});
