// Cain's link: its local HTTP API's routes (0.12.0, twenty-third round: moved here from main.ts, so a test
// serves exactly what main.ts serves). Since C1 the caller is decided in front of them (main.ts: the
// specialist signs, Cain shows his own key from this machine, root uses its own unix socket), and each
// caller may use only its own routes (auth.ts routeAllowed). The routes are described at the top of main.ts.
import { chmodSync, rmSync } from "node:fs";
import { since } from "../stop";
import { boundedText, type Caller, routeAllowed } from "./auth";
import { noteKey } from "../security/main";
import { type Link, Refusal, SAID_MAX } from "./core";
import type { PassAnswer } from "./ship-pass";
import { rootSock } from "./sock";

const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
const list = (v: unknown): string[] => (Array.isArray(v) ? v : []).map(String);

export interface RouteDeps {
  link: Link;
  toHarness: (path: string, body: unknown) => Promise<boolean>;
  tz?: string;
  shipPass?: (body: any) => Promise<PassAnswer>; // (0.19.0) the hook's one Ship run per token (ship-pass.ts; async since Keeper 0.1.5: the claim)
  // (0.28.0 review round 2) the devices that may answer from his site, and "forget my iPad" (site.ts list, find)
  site?: { list: () => { id: string; label: string; tag?: string }[]; find: (who: unknown) => { status: string; said: string; device?: { id: string; label: string; tag?: string }; devices?: { id: string; label: string; tag?: string }[] } };
}

// One request, from a caller already proven: refused unless the route is the caller's.
export function linkRoutes(d: RouteDeps) {
  const { link, toHarness } = d;
  return async (req: Request, url: URL, caller: Caller, raw: string, reqId?: string): Promise<Response> => {
    if (!routeAllowed(caller, url.pathname)) return json({ status: "refused" }, 403);
    if (req.method === "GET" && url.pathname === "/card-of") return json(link.cardInfo(url.searchParams.get("m") ?? ""));
    if (req.method === "GET" && url.pathname === "/cards") return json(await link.cardsFor());
    if (req.method !== "POST") return json({ status: "not found" }, 404);
    if (raw.length > 16384) return json({ status: "too large" }, 413);
    let b: any = {};
    try { b = raw ? JSON.parse(raw) : {}; } catch { return json({ status: "not JSON" }, 400); }
    try {
      switch (url.pathname) {
        case "/card": return json({ id: await link.addCard({ text: String(b.text ?? ""), rows: b.rows ?? [], kind: b.kind, expires: b.expires, after: b.after, req: reqId, role: b.role, ordinary: b.ordinary }) });
        case "/buttons": await link.editButtons(Number(b.card), b.rows ?? [], b.role, b.ordinary); return json({ status: "ok" });
        case "/answer": await link.followup(String(b.callback ?? ""), String(b.text ?? ""), typeof b.press === "string" ? b.press.slice(0, 200) : undefined); return json({ status: "ok" });
        case "/relay": { const t = String(b.text ?? "").trim(); if (t) link.relayLine(t); return json({ status: "ok" }); }
        case "/show": return json(await link.showCard(Number(b.id), { item: b.item, question: b.question, replyTo: b.reply_to }));
        case "/ask": return json(await link.ask({ text: String(b.text ?? ""), options: list(b.options),
          item: b.item, question: b.question, replyTo: b.reply_to }));
        case "/ship": return json(await link.ship({ text: String(b.text ?? ""), item: b.item, pr: b.pr, head: b.head, review: b.review, replyTo: b.reply_to }));
        case "/answered": return json(await link.answered({ item: b.item, question: b.question, message: b.message }));
        case "/replied": return json(await link.replied(b.m));
        case "/look": return json(await link.look(b.m));
        case "/reuse": return json(await link.reuseProof(b.m, b.values));
        case "/pc-notice": return json(await link.pcNotice(b.code, b.job, b.id, b.repeat));
        case "/check": return json(link.checkSend({ text: b.text, replyTo: b.reply_to, edit: b.edit }));
        case "/reply": return json(await link.reply({ text: b.text, replyTo: b.reply_to }));
        // keeper.sh key-expiry and key-ack as his own user (0.13.1): the key record is root's.
        case "/key-note": return json(noteKey(String(b.cmd ?? ""), String(b.name ?? ""), String(b.date ?? "")));
        case "/sent": return json(await link.sent(b, { background: true }));
        case "/replay": return json(link.replay(b.days));
        case "/connector": return json(await link.connector({ item: b.item, text: b.text }));
        case "/decision": return json(await link.decision(b));
        // Cain 0.35.7: root's feed asks for the card that turns a site dry run on, or retires it (root's socket only).
        case "/feed-dry": return json(await link.feedCard(b.id, b.n, b.retire, b.mixed === true));
        // Keeper 0.1.13: Cain asks for the drill card (keeper.sh drill-arm); only the owner's tap on it sets the flag
        case "/drill-arm": return json(await link.drillCard(b.mode, b.version));
        case "/review-grant": return json(await link.reviewGrant({ item: b.item, change: b.change, rounds: b.rounds, text: b.text, asked: b.asked, replyTo: b.reply_to, from: b.from }));
        // The usage guard's hold from a part of Cain's (round 2): the link decides again and logs it.
        case "/guard-hold": return json(link.guardHoldFor(b, caller));
        // Round 2 of 0.20.0: the starts root counted in the last 24 hours, ordinary and urgent, for review.sh guard.
        case "/guard-count": return json(link.guardCounts());
        case "/ship-pass": return json(d.shipPass ? await d.shipPass(b) : { status: "refused", said: "the link can't spend Ship tokens" });
        // 0.28.0 review round 2: keeper.sh site-devices and site-forget, Cain's (his "forget my iPad").
        case "/site-devices": return json(d.site ? { status: "ok", devices: d.site.list() } : { status: "refused", said: "answering from his site isn't running" });
        case "/site-forget": {
          if (!d.site) return json({ status: "refused", said: "answering from his site isn't running" });
          // Review round 4: it only asks. The card names the device; only his Remove it tap there removes it.
          const r = d.site.find(b.device);
          if (r.status !== "found" || !r.device) return json(r, 400);
          await link.forgetCard(r.device);
          return json({ status: "asked", said: `A card asking him to remove ${r.device.label}${r.device.tag ? ` (device ${r.device.tag})` : ""} went to him. It goes only on his Remove it tap there.` });
        }
        case "/stopped": {
          const st = link.stopped();
          return json({ status: "ok", stopped: st.stopped, said: !st.stopped ? "Nothing is stopped."
            : st.at === null ? "Nothing runs: the Stop state can't be read. Tell Dane in one line, and log a Build item."
            : `Everything has been stopped${since(st, d.tz)}: Dane tapped Stop. Only he can turn it back on.` });
        }
        case "/morning": {
          if (list(b.options).length) throw new Refusal("the morning message asks nothing: send each decision with ask");
          const m = await link.morningPost(String(b.text ?? ""));
          await toHarness("/morning-posted", {});
          return json({ status: "posted", ...m });
        }
      }
    } catch (e) {
      if (e instanceof Refusal) return json({ status: "refused", said: e.message.slice(0, SAID_MAX) }, 400);
      return json({ status: "error", said: String(e).slice(0, 200) }, 500);
    }
    return json({ status: "not found" }, 404);
  };
}

// Root's own unix socket (C1): only root can open it, so being root is the key. What main.ts serves on
// it, and what a test serves on one of its own: the broker's /sent, and the PC job keeper's /reuse and
// /pc-notice (the keeper runs as root). A body larger than any route takes is refused unread.
export function rootFetch(d: RouteDeps, maxBody = 16_384) {
  const routes = linkRoutes(d);
  return async (req: Request): Promise<Response> => {
    const url = new URL(req.url);
    const raw = req.method === "POST" ? await boundedText(req, maxBody) : "";
    if (raw === null) return json({ status: "too large" }, 413);
    return routes(req, url, "root", raw);
  };
}
// Cain 0.35.10: root's socket as main.ts serves it, exported so a test serves exactly that: at the path root's callers
// post to, worked out from the same environment (sock.ts rootSock), rootFetch behind it, and closed to everyone but its
// owner (ROOT_SOCK_MODE). Review round 1, point 7: it takes the environment, never a path, and says the path it serves.
export const ROOT_SOCK_MODE = 0o600;
export function serveRoot(d: RouteDeps, maxBody: number, env: Record<string, string | undefined> = process.env, log = (m: string) => console.log(`[cain] link: ${m}`)) {
  const sock = rootSock(env);
  try { rmSync(sock, { force: true }); } catch { /* none */ }
  const srv = Bun.serve({ unix: sock, idleTimeout: 30, maxRequestBodySize: maxBody, fetch: rootFetch(d, maxBody) });
  try { chmodSync(sock, ROOT_SOCK_MODE); } catch (e) { log(`couldn't close its root socket to others: ${String(e).slice(0, 80)}`); }
  return { srv, sock };
}
