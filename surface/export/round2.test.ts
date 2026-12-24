// Round 2 of pull request 109, item 4: no silent ingest stop. The exporter logs every push that isn't a
// 2xx with its status, and gives one clear line once 3 pushes in a row have failed, counted across runs
// in a file beside the key.
import "../../cain/tests/own-git.ts";
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileFailures, memoryFailures, PUSH_FAILURES, PUSH_FAILURES_ALERT, upload, type IO } from "./index";

// Made-up values only.
const URL_ = "https://ingest.example.com/snapshot";
const ID = "d".repeat(64);
const env = { SURFACE_ACCESS_CLIENT_ID: "id-example", SURFACE_ACCESS_CLIENT_SECRET: "secret-example", SURFACE_PUBLISHER_TOKEN: "publisher-example" };
const capture = async <T>(f: () => Promise<T>) => {
  const err: string[] = [], out: string[] = [];
  const e = console.error, l = console.log;
  console.error = (m: string) => void err.push(String(m));
  console.log = (m: string) => void out.push(String(m));
  try {
    return { value: await f(), err, out };
  } finally {
    console.error = e;
    console.log = l;
  }
};
// A Worker stand-in answering each PUT with the next of `answers` (the last repeats); the digest
// read-back fails, so an unknown outcome stays unknown.
function io(answers: (() => Response | Promise<Response>)[]): IO {
  let i = 0;
  return {
    env,
    sleep: async () => {},
    fetch: async (url, init) => {
      if (init.method === "GET") return new Response("no", { status: 500 });
      const a = answers[Math.min(i++, answers.length - 1)];
      return a();
    },
  };
}
const stored = () => Response.json({ stored: "ok", id: ID });
const refused = (status: number) => () => Response.json({ error: "refused" }, { status });

describe("round 2 of pull request 109, item 4: the exporter's failed pushes are never silent", () => {
  test("each push that isn't a 2xx is logged with its status; no answer says so", async () => {
    for (const [answer, status] of [
      [refused(403), "status 403"],
      [refused(404), "status 404"],
      [refused(405), "status 405"],
      [() => new Response(null, { status: 302, headers: { location: "https://example-team.cloudflareaccess.com/cdn-cgi/access/login/x" } }), "status 302"],
    ] as const) {
      const r = await capture(() => upload(URL_, "{}", ID, io([answer])));
      expect(r.err).toContain(`PUT https://ingest.example.com/snapshot: push failed: ${status}`);
      expect(r.err.filter((l) => l.includes("push failed"))).toHaveLength(1);
    }
    const five = await capture(() => upload(URL_, "{}", ID, io([refused(503)])));
    expect(five.err.filter((l) => l.endsWith("push failed: status 503"))).toHaveLength(3);
    const none = await capture(() => upload(URL_, "{}", ID, io([() => Promise.reject(new Error("offline"))])));
    expect(none.err.filter((l) => l.endsWith("push failed: no answer"))).toHaveLength(3);
  });

  test("a stored push logs no failure; a 409 naming this snapshot counts as stored", async () => {
    const r = await capture(() => upload(URL_, "{}", ID, io([stored])));
    expect(r.value.kind).toBe("stored");
    expect(r.err.join("\n")).not.toContain("push failed");
    const c = memoryFailures(2);
    await capture(() => upload(URL_, "{}", ID, io([() => Response.json({ error: "x", id: ID }, { status: 409 })]), c));
    expect(c.add()).toBe(1);
  });

  test("3 failures in a row within one run (every reconciling try a 5xx) give one clear line", async () => {
    expect(PUSH_FAILURES_ALERT).toBe(3);
    const r = await capture(() => upload(URL_, "{}", ID, io([refused(502)])));
    const alerts = r.err.filter((l) => l.startsWith("upload: 3 pushes in a row have failed"));
    expect(alerts).toEqual([expect.stringContaining("(the last: status 502): nothing is reaching the surface")]);
  });

  test("across runs: the count is kept beside the key, the third failed run gives the line, a stored push resets it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "surface-round2-"));
    const file = join(dir, PUSH_FAILURES);
    const run = () => capture(() => upload(URL_, "{}", ID, io([refused(403)]), fileFailures(file)));
    const alertsOf = (r: { err: string[] }) => r.err.filter((l) => l.includes("pushes in a row have failed"));
    expect(alertsOf(await run())).toEqual([]);
    expect(alertsOf(await run())).toEqual([]);
    expect(alertsOf(await run())).toEqual([expect.stringMatching(/^upload: 3 pushes in a row have failed \(the last: status 403\)/)]);
    expect(alertsOf(await run())).toEqual([expect.stringMatching(/^upload: 4 pushes in a row/)]);
    expect(JSON.parse(readFileSync(file, "utf8")).count).toBe(4);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    await capture(() => upload(URL_, "{}", ID, io([stored]), fileFailures(file)));
    expect(JSON.parse(readFileSync(file, "utf8")).count).toBe(0);
    expect(alertsOf(await run())).toEqual([]);
  });

  test("an unreadable count file counts from 0; a stored push with no file writes none", async () => {
    const dir = mkdtempSync(join(tmpdir(), "surface-round2-"));
    const file = join(dir, PUSH_FAILURES);
    writeFileSync(file, "not json");
    expect(fileFailures(file).add()).toBe(1);
    const fresh = join(mkdtempSync(join(tmpdir(), "surface-round2-")), PUSH_FAILURES);
    await capture(() => upload(URL_, "{}", ID, io([stored]), fileFailures(fresh)));
    expect(existsSync(fresh)).toBe(false);
  });
});
