// In the CI image test, in place of the model: answers Claude Code's requests on this machine by asking for
// the given tool calls one after another, then ends the turn, and keeps what each call came back with.
//   bun stub-model.ts <port> <results file> '[{"name": "Read", "input": {...}}, ...]'
import { writeFileSync } from "node:fs";
const [port, file, list] = process.argv.slice(2);
const calls: { name: string; input: unknown }[] = JSON.parse(list);
Bun.serve({ hostname: "127.0.0.1", port: Number(port), idleTimeout: 60, async fetch(r) {
  if (new URL(r.url).pathname !== "/v1/messages") return Response.json({}, { status: 404 });
  const q: any = await r.json();
  const results = q.messages.flatMap((m: any) => Array.isArray(m.content) ? m.content.filter((c: any) => c.type === "tool_result") : []);
  // Its side requests (a title, say) offer no tools: they get plain words.
  const next = q.tools?.length ? calls[results.length] : undefined;
  if (q.tools?.length) writeFileSync(file, JSON.stringify(results.map((c: any) => ({ error: c.is_error === true, text: JSON.stringify(c.content) }))));
  const block = next ? { type: "tool_use", id: `toolu_${crypto.randomUUID()}`, name: next.name, input: {} } : { type: "text", text: "" };
  const delta = next ? { type: "input_json_delta", partial_json: JSON.stringify(next.input) } : { type: "text_delta", text: "done" };
  const stop_reason = next ? "tool_use" : "end_turn";
  const message = { id: "msg_1", type: "message", role: "assistant", model: q.model, content: [] as unknown[], stop_reason: null as string | null,
    stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
  if (!q.stream) return Response.json({ ...message, content: [next ? { ...block, input: next.input } : { type: "text", text: "done" }], stop_reason });
  const events = [{ type: "message_start", message }, { type: "content_block_start", index: 0, content_block: block },
    { type: "content_block_delta", index: 0, delta }, { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: 1 } }, { type: "message_stop" }];
  return new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
} });
console.log("up");
