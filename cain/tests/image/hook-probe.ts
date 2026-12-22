// In the CI image test, in place of a hook's script: refuses the call as the real one does (a denial on its
// output, exit 0), its reason saying what started it, in which folder and with which environment.
//   bun hook-probe.ts [long | killed]     "long" never answers; "killed" ends by a signal
import { readFileSync } from "node:fs";
if (process.argv[2] === "long") await Bun.sleep(600_000);
if (process.argv[2] === "killed") { process.kill(process.pid, "SIGKILL"); await Bun.sleep(600_000); }
const list = (path: string) => { try { return readFileSync(path, "utf8").split("\0").filter(Boolean); } catch (e: any) { return [String(e?.code)]; } };
const seen = `by ${list(`/proc/${process.ppid}/cmdline`)[0]}, in ${process.cwd()}, with [${list("/proc/self/environ").join(" ")}]`;
process.stdout.write(JSON.stringify({ hookSpecificOutput: {
  hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: `The probe refuses: ${seen}.` } }));
