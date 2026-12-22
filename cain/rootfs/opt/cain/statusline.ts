// Cain's status line (Cain 0.20.0), set in his managed settings. Claude Code runs it as Cain on each
// refresh of his session and hands it the session's JSON on stdin; for a Pro or Max plan that carries
// rate_limits.seven_day (used_percentage, resets_at). It keeps that week's figure in planFile() for the
// usage guard (plan-usage.ts), written whole and then renamed into place, and prints a short line for
// his screen. Anything it can't read leaves the file as it was: the guard then reads the last figure,
// and one over 2 hours old counts as below the floor. The figure is advisory: Cain's own user runs this, so it
// can only hold ordinary work (since 0.20.3 no daily count backs it; the review seats' caps are root's).
import { renameSync, writeFileSync } from "node:fs";
import { planFile, planRecord } from "./plan-usage.ts";

export function keep(input: any, now: Date, file = planFile()): string {
  const rec = planRecord(input, now);
  if (!rec) return "Cain";
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(rec) + "\n", { mode: 0o644 });
  renameSync(tmp, file);
  return `Cain, week ${Math.round(rec.used_percentage)}% used`;
}

if (import.meta.main) {
  let line = "Cain";
  try { line = keep(JSON.parse(await Bun.stdin.text()), new Date()); } catch { /* the line stays plain */ }
  process.stdout.write(line);
}
