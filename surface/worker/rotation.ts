// Writes the exporter's rotation record (surface/README.md, Settings: EXPORTER_ROTATION; pull request
// 109's follow-up, item 1). The end time is checked here, once, against the moment of writing: more than
// 31 days ahead, in the past or malformed is refused and nothing is printed. The record printed carries
// that moment beside the end ("<written at>/<end>"), and the Worker judges the end against it for good.
// Run: bun surface/worker/rotation.ts <end, a UTC time like 2026-12-08T12:00:00Z> | wrangler secret put EXPORTER_ROTATION
import { writeRotation } from "./src/worker";

if (import.meta.main) {
  const r = writeRotation(process.argv[2] ?? "", Date.now());
  if ("error" in r) {
    console.error(`rotation.ts: ${r.error}; nothing written`);
    process.exit(1);
  }
  process.stdout.write(r.record);
}
