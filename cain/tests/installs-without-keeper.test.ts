// Cain 0.19.4: Cain's own installs leave the keeper (KEEPER_WATCHES is WATCHED minus Cain). These tests go through the
// production path: the RemoteTrigger hook (decideAll, with postShipPass asking the link), the link's shipPass, and a
// register built the way main.ts builds it, on registerInstalls with the production watch set. A Cain-only change asks
// the keeper nothing, and still starts a Ship run only on a valid, unused Ship pass for that pull request and head.
// The Ship job's instructions for that install live in RELEASING.md, pinned at the end.
import { describe, expect, test } from "bun:test";
import { generateKeyPairSync, sign as edSign } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { decideAll, postShipPass, SHIP } from "../rootfs/opt/cain/hooks/remote-trigger";
import { claimFor, makeToken } from "../rootfs/opt/cain/ship-token";
import { KEEPER_WATCHES, passId, registerInstalls, shipPass, WATCHED, type PassDeps } from "../rootfs/opt/cain/link/ship-pass";
import { SHIP_KEYS, SHIP_PUB, keeperHolds } from "./link-rig";

const PR = "https://github.com/HyndeSyte/harness/pull/78";
const HEAD = "0123456789abcdef0123456789abcdef01234567";
const BASE = "fedcba9876543210fedcba9876543210fedcba98";
const OTHER_HEAD = "89abcdef0123456789abcdef0123456789abcdef";
const NOW = Date.now();
const signed = (pr: string, head: string, at: number, key = SHIP_KEYS.privateKey) => makeToken(claimFor(pr, head, at)!, (d) => edSign(null, d, key));
const TOKEN = signed(PR, HEAD, NOW);
const shipText = (token: string | null, head = HEAD) =>
  `Install pull request ${PR}, landed in main at ${head}.${token ? ` Ship token: ${token}.` : ""} Dane tapped Ship at 12:55.`;
const shipCall = (text: string) => ({ tool_name: "RemoteTrigger", tool_input: { action: "run", trigger_id: SHIP, body: { text } } });
const GO = { pub: SHIP_PUB, stop: { stopped: false, at: null }, now: NOW };

// GitHub as the link reads it: pull request 78 moves Cain from 0.19.3 to 0.19.4 and leaves Harness where it is.
const b64 = (t: string) => ({ content: Buffer.from(t).toString("base64"), encoding: "base64" });
const files: Record<string, any> = {
  [`cain/config.yaml@${BASE}`]: b64('version: "0.19.3"\n'), [`cain/config.yaml@${HEAD}`]: b64('version: "0.19.4"\n'),
  [`harness/config.yaml@${BASE}`]: b64('version: "0.31.0"\n'), [`harness/config.yaml@${HEAD}`]: b64('version: "0.31.0"\n'),
};
const api = async (path: string) => {
  if (path === "/repos/HyndeSyte/harness/pulls/78") return { status: 200, body: { base: { sha: BASE } } };
  const m = /^\/repos\/HyndeSyte\/harness\/contents\/(.+)\?ref=([0-9a-f]{40})$/.exec(path);
  const f = m ? files[`${m[1]}@${m[2]}`] : undefined;
  return f ? { status: 200, body: f } : { status: 404, body: null };
};

// The link as main.ts wires it, with every call to the keeper recorded: none may happen for a Cain-only change.
function production() {
  let file: string | null = null;
  const keeper: string[] = [];
  const logs: string[] = [];
  let asked = 0;
  const keeperCall = (what: string) => async () => { keeper.push(what); return null; };
  const d: PassDeps = {
    pub: () => SHIP_PUB, now: () => NOW, load: () => file, store: (t) => { file = t; },
    register: (tok, claim, done, note) => {
      void registerInstalls({ api, watched: KEEPER_WATCHES, log: (l) => logs.push(l), note, linkFp: null,
        post: keeperCall("POST /attempt"), get: keeperCall("GET /attempt"), markPost: keeperCall("POST drill-mark"),
        noSpace: () => keeper.push("free-space card") }, tok, claim)
        .then(done)
        .catch((e) => done({ ok: false, said: [`the keeper registration failed: ${String(e).slice(0, 80)}`] }));
    },
    claim: async () => { keeper.push("POST claim"); return null; },
    cancel: (a) => { keeper.push(`POST cancel ${a}`); },
    view: async () => { keeper.push("GET view"); return null; },
    log: (l) => logs.push(l),
  };
  // The hook's ask, over a fetch that hands the body to the link's /ship-pass route (http.ts answers shipPass's answer as JSON).
  const fetchLink = (async (_url: any, init: any) => { asked++; return new Response(JSON.stringify(await shipPass(d, JSON.parse(init.body))), { status: 200 }); }) as unknown as typeof fetch;
  const pass = (tok: string) => postShipPass(tok, { key: "cainkey", fetch: fetchLink, pauseMs: 1, budgetMs: 2_000 });
  const run = (text: string, env: any = GO) => decideAll(shipCall(text), keeperHolds({}), env, () => ({ ok: true }), async () => ({ logged: true }), pass);
  return { d, run, keeper, logs, get asked() { return asked; }, get file() { return file; } };
}

describe("Cain 0.19.4 through the production path: the hook, the link's pass, registerInstalls with KEEPER_WATCHES", () => {
  test("the production watch set is WATCHED minus Cain", () => {
    expect(WATCHED.has("0fcc2575_cain")).toBe(true);
    expect(KEEPER_WATCHES.has("0fcc2575_cain")).toBe(false);
    expect([...KEEPER_WATCHES]).toEqual([...WATCHED].filter((s) => s !== "0fcc2575_cain"));
  });

  test("a Cain-only change with a valid, unused Ship pass starts the run, asks the keeper nothing, and spends the token", async () => {
    const p = production();
    expect(await p.run(shipText(TOKEN))).toBe("");
    expect(p.keeper).toEqual([]);                                  // no registration, poll, claim, cancel or card
    expect(p.file).toContain(passId(TOKEN));                       // the token's id is recorded as spent
    expect(p.file).not.toContain(TOKEN);
    expect(JSON.parse(p.file!).spent[0].state).toBe("passed");
    expect(p.logs.join("\n")).toContain("let a Ship run through for pull request 78");
  });

  test("a replayed token is refused by the hook: one tap, one run, and still no keeper call", async () => {
    const p = production();
    expect(await p.run(shipText(TOKEN))).toBe("");
    const again = await p.run(shipText(TOKEN));
    expect(again).toContain("The link didn't let this Ship run start");
    expect(again).toContain("already started a Ship run");
    expect(p.keeper).toEqual([]);
  });

  test("a missing token is refused before the link is asked", async () => {
    const p = production();
    const r = await p.run(shipText(null));
    expect(r).toContain("Ship token from his relayed Ship tap");
    expect(p.asked).toBe(0);
    expect(p.file).toBeNull();
  });

  test("an invalid token is refused before the link is asked: forged, expired, or for another head", async () => {
    const other = generateKeyPairSync("ed25519");
    const cases: [string, string, string][] = [
      ["forged", shipText(signed(PR, HEAD, NOW, other.privateKey)), "That Ship token can't be used"],
      ["expired", shipText(signed(PR, HEAD, NOW - 3 * 3_600_000)), "That Ship token can't be used"],
      ["another head", shipText(signed(PR, OTHER_HEAD, NOW)), "This Ship token is for another pull request or head"],
      ["garbled", shipText(`${TOKEN.slice(0, -4)}AAAA`), "That Ship token can't be used"],
    ];
    for (const [what, text, said] of cases) {
      const p = production();
      const r = await p.run(text);
      expect(r, what).toContain(said);
      expect(p.asked, what).toBe(0);
      expect(p.file, what).toBeNull();
      expect(p.keeper, what).toEqual([]);
    }
  });

  test("the link itself refuses a token it can't verify, so a run can't start past the hook either", async () => {
    const p = production();
    const other = generateKeyPairSync("ed25519");
    const a = await shipPass(p.d, { token: signed(PR, HEAD, NOW, other.privateKey) });
    expect(a.status).toBe("refused");
    expect(p.file).toBeNull();
  });

  test("a Stop accepted before dispatch refuses the run: while stopped, and after Turn back on for a tap from before it", async () => {
    const stopped = production();
    const r1 = await stopped.run(shipText(TOKEN), { ...GO, stop: { stopped: true, at: NOW + 1_000 } });
    expect(r1).not.toBe("");
    expect(stopped.asked).toBe(0);
    expect(stopped.file).toBeNull();                              // the token isn't spent: nothing started
    const resumed = production();
    const r2 = await resumed.run(shipText(TOKEN), { ...GO, stop: { stopped: false, at: NOW + 1_000 } });
    expect(r2).toContain("from before his last Stop or Turn back on");
    expect(resumed.asked).toBe(0);
    expect(resumed.file).toBeNull();
    expect([...stopped.keeper, ...resumed.keeper]).toEqual([]);
  });
});

describe("RELEASING.md: the Ship job's instructions for Cain's install since 0.19.4", () => {
  const releasing = readFileSync(join(import.meta.dir, "../../RELEASING.md"), "utf8").replace(/\r\n/g, "\n");
  const ship = releasing.split("## Ship (only after Dane's go)")[1].split("\n## ")[0].replace(/\s+/g, " ");

  test("Cain's install is Home Assistant's update with backup true; a failed backup stops the job and installs nothing", () => {
    for (const must of [
      "4b. Cain's own install (Cain 0.19.4)",
      "`KEEPER_WATCHES`, WATCHED minus Cain",
      "Cain's install is Home Assistant's update of the Cain App with `backup: true`",
      "If the backup fails, or the update's answer doesn't show it was taken, the Ship job stops there and reports `Cain: backup failed, nothing installed`",
      "installing nothing (not Harness either)",
      "never runs the update again without the backup",
      "a valid, unused Ship pass for that pull request and head",
    ]) expect(ship).toContain(must);
    expect(ship.indexOf("4b. Cain's own install")).toBeLessThan(ship.indexOf("In Home Assistant: check for App updates"));
  });

  test("a backup already running is waited for, so his tap isn't lost; any other failed backup still stops the job", () => {
    for (const must of [
      "A backup already running is waited for, for every App this job installs.",
      "Right before each install, read `sensor.backup_backup_manager_state`",
      "for up to 45 minutes in all",
      "An install answered `Backup manager busy` started nothing",
      "then send that same install again, with its backup",
      "another backup was still running after 45 minutes, nothing installed",
      "Any other failed backup is the next rule's: stop, no second try.",
    ]) expect(ship).toContain(must);
    expect(ship.indexOf("A backup already running is waited for")).toBeLessThan(ship.indexOf("If the backup fails, or the update's answer"));
  });

  test("the one-time install of 0.19.4 itself, as exact steps, on his one tap", () => {
    for (const must of [
      "### The one-time install of Cain 0.19.4",
      "His Ship tap lands pull request 78",
      "the running 0.19.3 link's keeper pass fails, as expected",
      "The laptop session then runs the Ship job for pull request 78 once, on that tap",
      "with `backup: true` and nothing else",
      "His tap is the authorization",
    ]) expect(ship).toContain(must);
  });
});
