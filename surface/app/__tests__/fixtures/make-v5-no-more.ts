// Remakes v5-no-more.json and v5-no-more.pub here (round 2 of review): a version 5 snapshot signed with no
// waiting_more at all, as an exporter from before the count signed it. The exporter's own gate takes the
// snapshot first; the count is then dropped and the rest signed over its canonical signed bytes, with a
// throwaway key whose private half is never written down. Readers must verify it and read the count as 0.
// Run from the repo root: bun run surface/app/__tests__/fixtures/make-v5-no-more.ts
import { sign } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildSnapshot, gateForSigning, keyIdOfPrivate, makeKeyPair, makePolicy, privateKey } from "../../../export/lib";
import { signedBytes, toBase64 } from "../../../shared/canonical";

const here = import.meta.dir;
const fix = join(here, "../../../export/fixtures");
const keys = makeKeyPair();
const key = privateKey(keys.privatePem);
const policy = makePolicy(readFileSync(join(fix, "private-terms.txt"), "utf8"), JSON.parse(readFileSync(join(fix, "exporter.json"), "utf8")));
const built = buildSnapshot(join(fix, "plain"), policy, new Date("2026-12-03T12:00:00Z"), null, undefined, null, {
  live: 4,
  dm: "100000000000000001",
  rows: [{ message: "200000000000000001", text: "Is the shed layout right?", posted: Date.parse("2026-12-03T09:00:00Z"), item: "P204" }],
});
const signed = Object.fromEntries(Object.entries(gateForSigning(built.snapshot, keyIdOfPrivate(key), policy)).filter(([k]) => k !== "waiting_more"));
const sig = toBase64(new Uint8Array(sign(null, signedBytes(signed), key)));
writeFileSync(join(here, "v5-no-more.json"), JSON.stringify({ ...signed, sig }, null, 2) + "\n");
writeFileSync(join(here, "v5-no-more.pub"), keys.publicEntry + "\n");
console.log("wrote v5-no-more.json and v5-no-more.pub");
