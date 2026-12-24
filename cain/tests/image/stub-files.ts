// A stand-in for the Discord plugin's server in the CI image test of a reply's files (in.sh
// attach_file), started by the real broker as the discord user. As the real server does, it stats and
// opens each path a reply names; it makes /tmp/attach-opened (the broker's log never shows a plugin's text, Cain 0.35.18),
// holds its answer until /tmp/attach-go is there (20 seconds at most), and answers with who it is and what it read, or
// with the error.
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { createInterface } from "node:readline";

const send = (id: unknown, result: unknown) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
for await (const line of createInterface({ input: process.stdin })) {
  const m = JSON.parse(line);
  if (m.method === "initialize") send(m.id, { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "discord", version: "files" } });
  else if (m.method === "tools/call") {
    try {
      const read = (m.params.arguments.files as string[]).map((f) => { statSync(f); return `${basename(f)} = ${readFileSync(f, "utf8").trim()}`; });
      process.stderr.write("opened\n"); writeFileSync("/tmp/attach-opened", "");
      for (let i = 0; i < 100 && !existsSync("/tmp/attach-go"); i++) await Bun.sleep(200);
      send(m.id, { content: [{ type: "text", text: `sent (id: 100000000000000005) as uid ${process.getuid?.()}: ${read.join(", ")}` }] });
    } catch (e) {
      send(m.id, { isError: true, content: [{ type: "text", text: `reply failed: ${String(e)}` }] });
    }
  }
}
