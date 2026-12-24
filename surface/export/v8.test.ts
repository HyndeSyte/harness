// Snapshot version 8 (shared/v8.ts): version 7 plus the overdue promises and what is put off.
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { overdueFile } from "../../cain/rootfs/opt/cain/feed/core";
import { canonical, SCHEMA_V8 } from "../shared/canonical";
import { main } from "./index";
import { buildSnapshot, diskSource, LATE_MAX, makeKeyPair, makePolicy, parseOverdue } from "./lib";

const FIX = join(import.meta.dir, "fixtures");

describe("version 8: overdue and put off", () => {
  test("its schema is the one pinned for it: another field is another version", () => {
    const { version, ...fields } = SCHEMA_V8;
    expect([version, createHash("sha256").update(canonical(fields)).digest("hex").slice(0, 16)]).toEqual([8, "64c967e70c5ba1f3"]);
  });

  test("the overdue file is null or a count with its list; one that doesn't add up or can't be read is null, never an empty list, and holds nothing up; the feed's own file reads back", () => {
    for (const l of [null, [], [{ item: "P1", days: 2 }]]) expect(parseOverdue(() => overdueFile(l))).toEqual(l);
    const late = (list: unknown, count: unknown = Array.isArray(list) ? list.length : 1) => parseOverdue(() => JSON.stringify({ count, list }));
    expect([late([]), late([{ item: "P1", days: 2, text: "x" }]), late(Array(LATE_MAX).fill({ item: "P1", days: 2 }))?.length]).toEqual([[], [{ item: "P1", days: 2 }], LATE_MAX]);
    for (const bad of [null, {}, [null], [{ item: "P1" }], [{ item: 1, days: 2 }], [{ item: "P1", days: 0 }], Array(LATE_MAX + 1).fill({ item: "P1", days: 2 })]) expect(late(bad)).toBeNull();
    for (const n of [0, 2, "1", null]) expect(late([{ item: "P1", days: 2 }], n)).toBeNull();
    for (const text of ["null", "[]", "3", "{", ""]) expect(parseOverdue(() => text)).toBeNull();
  });

  test("an edit to state/later.md makes an upload due (feed/core.ts WATCHED), and the exporter never opens the file yet", () => {
    const read: string[] = [], disk = diskSource(join(FIX, "plain"));
    buildSnapshot(join(FIX, "plain"), makePolicy(readFileSync(join(FIX, "private-terms.txt"), "utf8"), JSON.parse(readFileSync(join(FIX, "exporter.json"), "utf8"))), new Date("2026-12-09T12:00:00Z"), null,
      { read: (f) => (read.push(f), disk.read(f)) });
    expect(read).toContain("state/surface.md");
    expect(read.filter((f) => f.includes("later"))).toEqual([]);
  });

  test("with no rows waiting on him, on the command line: --overdue goes only with --waiting, and changes nothing signed yet, a missing file included", async () => {
    const dir = mkdtempSync(join(tmpdir(), "overdue-")), at = (f: string) => join(dir, f);
    writeFileSync(at("key"), makeKeyPair().privatePem);
    writeFileSync(at("waiting"), JSON.stringify({ live: 7, dm: "100000000000000001", rows: [], site: { v: 1, seq: 3, offers: {}, answers: [], devices: [], pending: null, talk: { inbox: Buffer.alloc(65, 4).toString("base64"), thread: [] } } }));
    writeFileSync(at("late"), overdueFile([{ item: "P206", days: 9 }]));
    const run = async (...more: string[]) => [await main(["--record", join(FIX, "plain"), "--private-terms", join(FIX, "private-terms.txt"), "--config", join(FIX, "exporter.json"), "--key", at("key"), "--out", at("out"), ...more]),
      JSON.parse(readFileSync(at("out"), "utf8"))].map((x) => (typeof x === "number" ? x : [x.version, x.overdue]));
    expect(await run("--waiting", at("waiting"))).toEqual([0, [7, undefined]]);
    expect(await run("--waiting", at("waiting"), "--overdue", at("late"))).toEqual([0, [7, undefined]]);
    expect(await run("--waiting", at("waiting"), "--overdue", at("gone"))).toEqual([0, [7, undefined]]);
    expect((await run("--overdue", at("late")))[0]).toBe(2);
  });
});
