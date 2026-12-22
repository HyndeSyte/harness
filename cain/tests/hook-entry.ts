// The RemoteTrigger hook as Cain's managed settings start it (rootfs/opt/cain/settings.json), for the tests
// that run it: the shipped program and arguments with the image's paths pointed at this checkout, and a
// folder of the test's in place of /data. The first program is the image's own and isn't on a test machine,
// so it's checked and left out here; cain/tests/image/in.sh build-hook runs the entry whole, in the image.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

export const OPT = resolve(import.meta.dir, "../rootfs/opt/cain").replaceAll("\\", "/");
export const HOOK_SCRIPT = `${OPT}/hooks/remote-trigger.ts`;

export function hookEntry(): { command: string; args: string[]; timeout: number; onFailure: string } {
  const pre = JSON.parse(readFileSync(`${OPT}/settings.json`, "utf8")).hooks.PreToolUse.filter((e: any) => e.matcher === "RemoteTrigger");
  if (pre.length !== 1 || pre[0].hooks.length !== 1) throw new Error("the settings don't have exactly one RemoteTrigger hook");
  return pre[0].hooks[0];
}

// A folder laid out as /data, holding these files.
export function dataFolder(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "cain-hook-"));
  mkdirSync(join(dir, "trust"));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}

export async function runHook(input: string, data: string, o: { script?: string; env?: Record<string, string> } = {}): Promise<{ out: string; code: number }> {
  const { command, args } = hookEntry();
  if (command !== "/command/emptyenv" || args[0] !== "/usr/bin/env") throw new Error(`the hook starts with ${command} ${args[0]}`);
  const here = (a: string) => a === "/usr/bin/env" ? Bun.which("env") ?? a : a === "/usr/local/bin/bun" ? process.execPath
    : a === "/opt/cain/hooks/remote-trigger.ts" ? o.script ?? HOOK_SCRIPT : a === "/opt/cain" ? OPT : a;
  const p = Bun.spawn([...args.map(here), data], { stdin: new TextEncoder().encode(input), stdout: "pipe", stderr: "ignore",
    cwd: dirname(data), env: { ...process.env, ...o.env } });
  return { out: await new Response(p.stdout).text(), code: await p.exited };
}
