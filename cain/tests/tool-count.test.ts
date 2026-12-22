// The count of the tools Cain's sessions called (cain/tools/tool-count.ts), over transcripts laid out as the
// pinned Claude Code writes them. cain/tests/image/in.sh build-hook runs it over ones that program wrote.
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { count, report } from "../tools/tool-count";

const SCRIPT = join(import.meta.dir, "../tools/tool-count.ts");
const call = (id: string, name: unknown, day = "2026-01-05", input: unknown = {}) =>
  JSON.stringify({ type: "assistant", timestamp: `${day}T12:00:00.000Z`, message: { role: "assistant", content: [{ type: "tool_use", id, name, input }] } });
const result = (id: string, error?: boolean, text = "made-up answer") =>
  JSON.stringify({ type: "user", timestamp: "2026-01-05T12:00:01.000Z", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, is_error: error, content: text }] } });

function folder(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "tool-count-"));
  for (const [name, text] of Object.entries(files)) { mkdirSync(dirname(join(dir, name)), { recursive: true }); writeFileSync(join(dir, name), text); }
  return dir;
}
const rows = (out: string) => out.split("\n").slice(out.split("\n").indexOf("calls\tfailed\tlast\ttool") + 1);

describe("the count of tools", () => {
  test("counts each call once, a subagent's and a resumed session's copy included, with its errors and last day", async () => {
    const first = [call("a", "Read"), result("a"), call("b", "Bash", "2026-01-07"), result("b", true)].join("\n") + "\n";
    const c = await count(folder({
      "p/one.jsonl": first,
      "p/two.jsonl": first + call("c", "Read", "2026-01-09") + "\n",
      "p/one/subagents/agent-1.jsonl": call("d", "mcp__made_up__read_it") + "\n",
      "p/one/subagents/agent-1.meta.json": call("e", "Edit") + "\n",
    }));
    const out = report(c);
    expect(rows(out)).toEqual(["2\t0\t2026-01-09\tRead", "1\t1\t2026-01-07\tBash", "1\t0\t2026-01-05\tmcp__made_up__read_it"]);
    expect(out).toContain("4 calls of 3 tools, in 3 transcripts\nfrom 2026-01-05 to 2026-01-09 (UTC), with calls on 3 of those days");
    expect(out).not.toContain("NOT WHOLE");
  });

  test("a call quoted anywhere but in the model's own turn doesn't count", async () => {
    const quoted = JSON.parse(call("q", "Quoted"));
    const c = await count(folder({ "a.jsonl": [
      JSON.stringify({ ...quoted, type: "api-request-blob" }), JSON.stringify({ ...quoted, type: "user" }),
      result("x", false, call("q", "Quoted")), JSON.stringify({ type: "assistant", message: { content: '"tool_use"' } }), call("r", "Read"),
    ].join("\n") }));
    expect(rows(report(c)).map((r) => r.split("\t")[3])).toEqual(["Read"]);
  });

  test("names, counts and days only: nothing a call was given or answered, no transcript's name, no name of another form", async () => {
    const dir = folder({ "private-name.jsonl": [
      call("a", "Read", "2026-01-05", { file_path: "/private/input" }), result("a", true, "private answer"),
      call("b", "private words, not a name"), call("c", 7), call("d", "x".repeat(129)),
    ].join("\n") });
    const p = Bun.spawnSync([process.execPath, SCRIPT, dir], { cwd: dir });
    const out = p.stdout.toString();
    expect(p.exitCode).toBe(0);
    expect(out + p.stderr.toString()).not.toMatch(/private|xxx/);
    expect(out).toContain("3 calls not shown");
    expect(rows(out.trim())).toEqual(["1\t1\t2026-01-05\tRead"]);
    expect(readdirSync(dir)).toEqual(["private-name.jsonl"]);   // and it leaves nothing behind
  });

  test("a line of any length, and one holding characters other readers end a line at", async () => {
    const c = await count(folder({ "a.jsonl": [
      call("a", "Write", "2026-01-05", { content: "é".repeat(4_000_000) }), call("b", "Edit", "2026-01-05", { text: "one\u2028two\u2029three\u0085four" }), call("c", "Read"),
    ].join("\n") + "\n" }));
    expect(rows(report(c)).map((r) => r.split("\t")[3])).toEqual(["Edit", "Read", "Write"]);
    expect(c.badLines).toBe(0);
  });

  test("a broken line is said, and the count isn't whole; a last line still being written is no fault", async () => {
    const half = call("z", "Half").slice(0, -9);
    const broken = folder({ "a.jsonl": `${call("a", "Read")}\n${half}\n${call("b", "Read")}\n` });
    const p = Bun.spawnSync([process.execPath, SCRIPT, broken]);
    expect(p.exitCode).toBe(1);
    expect(p.stdout.toString()).toContain("NOT WHOLE: 0 files or folders and 1 lines");
    expect(p.stdout.toString()).toContain("2\t0\t2026-01-05\tRead");
    const live = await count(folder({ "a.jsonl": `${call("a", "Read")}\n${half}` }));
    expect(report(live)).not.toContain("NOT WHOLE");
  });

  test("no transcripts, or no such folder, is never a count of nothing", async () => {
    expect(report(await count(folder({ "a.txt": "x" })))).toContain("no calls were found");
    const p = Bun.spawnSync([process.execPath, SCRIPT, join(folder({}), "not-there")]);
    expect(p.exitCode).toBe(1);
    expect(p.stdout.toString()).toContain("NOT WHOLE: 1 files or folders");
  });

  test("the report has a most: 500 tools, the most called, and how many it left out", async () => {
    const many = Array.from({ length: 510 }, (_, i) => call(`m${i}`, `tool_${i}`)).join("\n");
    const out = report(await count(folder({ "a.jsonl": `${many}\n${call("top", "Read")}\n${call("top2", "Read")}\n` })));
    expect(rows(out).length).toBe(500);
    expect(rows(out)[0]).toBe("2\t0\t2026-01-05\tRead");
    expect(out).toContain("11 more tools not shown");
  });
});
