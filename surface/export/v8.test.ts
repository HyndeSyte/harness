// Snapshot version 8 (shared/v8.ts): version 7 plus the overdue promises and what is put off.
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { canonical, SCHEMA_V8 } from "../shared/canonical";

describe("version 8: overdue and put off", () => {
  test("its schema is the one pinned for it: another field is another version", () => {
    const { version, ...fields } = SCHEMA_V8;
    expect([version, createHash("sha256").update(canonical(fields)).digest("hex").slice(0, 16)]).toEqual([8, "64c967e70c5ba1f3"]);
  });
});
