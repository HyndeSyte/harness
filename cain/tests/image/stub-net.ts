// Discord and GitHub as the link reaches them, served from inside the test container (in.sh ship-card):
// one TLS server on 443 for discord.com, gateway.discord.gg and api.github.com, which /etc/hosts points
// at 127.0.0.1 there, with a certificate from a throwaway CA c1.sh makes for this run. No real network,
// no token: everything here is made up.
//   bun stub-net.ts <cert dir> <out dir>
// The out dir gets discord.jsonl (each message posted or edited, as Discord would keep it) and
// unknown.log (any request this stub has no answer for, so a failure can say what was asked).
// Made-up pull requests in HyndeSyte/harness:
//   9001 at HEAD_OK: Cain 0.10.0 to 0.11.0, 4 commits and 12 files, its required checks passed;
//   9002 at HEAD_FAIL: the same, but its pytest check failed.
import { appendFileSync } from "node:fs";

const [certs, out] = [process.argv[2], process.argv[3]];
if (!certs || !out) { console.error("usage: stub-net.ts <cert dir> <out dir>"); process.exit(2); }

export const OWNER = "4242", BOT = "999", DM = "5151";
export const BASE = "b".repeat(40), HEAD_OK = "1".repeat(40), HEAD_FAIL = "2".repeat(40);
const ACTIONS_APP = 15368;
const REPO = "/repos/HyndeSyte/harness";
const PULLS: Record<string, { head: string; pytest: string }> = {
  "9001": { head: HEAD_OK, pytest: "success" },
  "9002": { head: HEAD_FAIL, pytest: "failure" },
};
const FILES = ["cain/rootfs/opt/cain/link/core.ts", "cain/rootfs/opt/cain/CLAUDE.md", "cain/config.yaml", "cain/CHANGELOG.md",
  ...Array.from({ length: 8 }, (_, i) => `cain/tests/made-up-${i}.test.ts`)];
const b64 = (s: string) => Buffer.from(s).toString("base64");
const config = (v: string) => ({ encoding: "base64", content: b64(`name: Made up\nversion: "${v}"\nslug: made_up\n`) });

const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
const unknown = (req: Request, url: URL) => {
  appendFileSync(`${out}/unknown.log`, `${req.method} ${url.host}${url.pathname}${url.search}\n`);
  return json({ message: "Not Found" }, 404);
};

function github(url: URL): Response | null {
  const p = url.pathname, q = url.searchParams;
  let m = /^\/repos\/HyndeSyte\/harness\/pulls\/(\d+)$/.exec(p);
  if (m && PULLS[m[1]]) return json({ number: Number(m[1]), state: "open", merged: false, title: "A made-up change",
    head: { sha: PULLS[m[1]].head }, base: { sha: BASE }, commits: 4, changed_files: FILES.length });
  m = /^\/repos\/HyndeSyte\/harness\/pulls\/(\d+)\/files$/.exec(p);
  if (m && PULLS[m[1]]) return json(q.get("page") === "1" ? FILES.map((filename) => ({ filename })) : []);
  m = /^\/repos\/HyndeSyte\/harness\/contents\/(.+)$/.exec(p);
  if (m) {
    const ref = q.get("ref") ?? "";
    if (m[1] === "cain/config.yaml" && ref === BASE) return json(config("0.10.0"));
    if (m[1] === "cain/config.yaml" && (ref === HEAD_OK || ref === HEAD_FAIL)) return json(config("0.11.0"));
    if (m[1] === "harness/config.yaml" && [BASE, HEAD_OK, HEAD_FAIL].includes(ref)) return json(config("0.24.0"));
    if (m[1] === ".github/workflows/tests.yml") return json({ message: "Not Found" }, 404);   // names no Windows check
    return null;
  }
  m = /^\/repos\/HyndeSyte\/harness\/commits\/([0-9a-f]{40})\/check-runs$/.exec(p);
  if (m) {
    const pr = Object.values(PULLS).find((x) => x.head === m![1]);
    if (!pr) return json({ message: "No commit found" }, 404);
    const name = q.get("check_name") ?? "";
    const runs = ["pytest", "bun", "pr"].includes(name)
      ? [{ id: name.length, name, status: "completed", conclusion: name === "pytest" ? pr.pytest : "success", head_sha: m[1], app: { id: ACTIONS_APP } }]
      : [];
    return json({ total_count: runs.length, check_runs: runs });
  }
  if (p === `${REPO}/actions/runs`) return json({ total_count: 0, workflow_runs: [] });
  return null;
}

let seq = 1_000_000;
const posted: Record<string, any> = {};
function keep(msg: any) { appendFileSync(`${out}/discord.jsonl`, JSON.stringify(msg) + "\n"); }
async function discord(req: Request, url: URL): Promise<Response | null> {
  const p = url.pathname.replace(/^\/api\/v10/, "");
  if (p === "/oauth2/applications/@me") return json({ id: BOT, owner: { id: OWNER } });
  if (p === "/users/@me") return json({ id: BOT, bot: true, username: "made-up-bot" });
  if (p === "/users/@me/channels" && req.method === "POST") return json({ id: DM, type: 1 });
  if (p === `/channels/${DM}/messages` && req.method === "POST") {
    const body: any = await req.json().catch(() => ({}));
    const msg = { id: String(++seq), channel_id: DM, content: body.content ?? "", components: body.components ?? [], author: { id: BOT },
      ...(body.message_reference ? { message_reference: body.message_reference } : {}) };
    posted[msg.id] = msg;
    keep(msg);
    return json(msg);
  }
  if (p === `/channels/${DM}/messages` && req.method === "GET") return json([]);
  const one = new RegExp(`^/channels/${DM}/messages/(\\d+)$`).exec(p);
  if (one && req.method === "GET") return posted[one[1]] ? json(posted[one[1]]) : json({ message: "Unknown Message", code: 10008 }, 404);
  if (one && req.method === "PATCH") {
    const m = posted[one[1]];
    if (!m) return json({ message: "Unknown Message", code: 10008 }, 404);
    const body: any = await req.json().catch(() => ({}));
    if (body.content !== undefined) m.content = body.content;
    if (body.components !== undefined) m.components = body.components;
    keep(m);
    return json(m);
  }
  return null;
}

Bun.serve({
  port: 443,
  tls: { cert: Bun.file(`${certs}/srv.pem`), key: Bun.file(`${certs}/srv.key`) },
  async fetch(req, server) {
    const url = new URL(req.url);
    const host = (req.headers.get("host") ?? url.host).split(":")[0];
    if (host === "gateway.discord.gg") return server.upgrade(req) ? undefined : unknown(req, url);
    if (host === "api.github.com") return github(url) ?? unknown(req, url);
    if (host === "discord.com") return (await discord(req, url)) ?? unknown(req, url);
    return unknown(req, url);
  },
  // Discord's gateway, as far as the link's Protocol goes: hello, then READY on identify, and acks.
  websocket: {
    open(ws) { ws.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 41_250 } })); },
    message(ws, raw) {
      let m: any;
      try { m = JSON.parse(String(raw)); } catch { return; }
      if (m.op === 1) ws.send(JSON.stringify({ op: 11 }));
      if (m.op === 2) ws.send(JSON.stringify({ op: 0, s: 1, t: "READY",
        d: { session_id: "made-up-session", resume_gateway_url: "wss://gateway.discord.gg", user: { id: BOT } } }));
    },
  },
});
console.log("stub-net: listening on 443");
