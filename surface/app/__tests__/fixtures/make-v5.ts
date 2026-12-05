// Remakes v5.json and v5.pub here (Cain 0.27.0): the plain fixture record exported as snapshot version 5,
// with one waiting row, signed by the exporter itself with a throwaway key whose private half is never
// written down. The app's tests verify it with its own Ed25519 code.
// Run from the repo root: bun run surface/app/__tests__/fixtures/make-v5.ts
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildSnapshot, makeKeyPair, makePolicy, privateKey, signSnapshot } from "../../../export/lib";

const here = import.meta.dir;
const fix = join(here, "../../../export/fixtures");
const keys = makeKeyPair();
const policy = makePolicy(readFileSync(join(fix, "private-terms.txt"), "utf8"), JSON.parse(readFileSync(join(fix, "exporter.json"), "utf8")));
const built = buildSnapshot(join(fix, "plain"), policy, new Date("2026-12-03T12:00:00Z"), null, undefined, null, {
  live: 3,
  dm: "100000000000000001",
  rows: [
    { message: "200000000000000001", text: "Is the shed layout right?", posted: Date.parse("2026-12-03T09:00:00Z"), item: "P204" },
    { message: "200000000000000002", text: "Ask Juniper about it?", posted: Date.parse("2026-12-03T08:00:00Z"), item: null },
  ],
});
writeFileSync(join(here, "v5.json"), JSON.stringify(signSnapshot(built.snapshot, privateKey(keys.privatePem), policy), null, 2) + "\n");
writeFileSync(join(here, "v5.pub"), keys.publicEntry + "\n");
console.log("wrote v5.json and v5.pub");
