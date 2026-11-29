// The deploy's scripts (surface/README.md, Deploy): the setup against Cloudflare's API in memory (made
// up whole), idempotent and refusing what it didn't make; the tokens minted for an hour; the sealed box
// to the Pi; the Pi's publisher step making its secrets where they stay; and the smoke test's checks.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeBoxKey, open, seal } from "./box";
import { cloudflare, CfError } from "./cloudflare";
import { ACCOUNT, fakeCloudflare, OWNER, ZONE } from "./fake-cloudflare";
import { BOX_KEY, envText, openPayload, publisher, PUBLISHER_ENV, readEnv, tokenSmoke } from "./pi";
import { deployedProblems, EXPORTER_POLICY, hostnameProblem, mint, MINT_TTL_MS, OWNER_POLICY, revoke, setup, touches } from "./setup";
import { accountProblems, anonymous, notTheWorker, requiredCheckProblems, urlsFor } from "./smoke";

const HOST = "surface.example.com";
const TEAM = "https://example-team.cloudflareaccess.com";
const quiet = () => {
  const lines: string[] = [];
  return { log: (l: string) => void lines.push(l), lines };
};
const client = (f = fakeCloudflare({ org: true })) => ({ f, cf: cloudflare("setup-token-example", f.fetch) });

describe("the hostname is one configured value", () => {
  test("a plain lower-case hostname on the owner's domain passes; anything else is named", () => {
    expect(hostnameProblem("surface.example.com")).toBeNull();
    expect(hostnameProblem("app.surface.example.co.uk")).toBeNull();
    for (const bad of ["", "https://surface.example.com", "surface.example.com/x", "Surface.example.com", "*.example.com", "example", "surface.pages.dev", "x.workers.dev", "surface.example.com:443"])
      expect([bad, hostnameProblem(bad)]).not.toEqual([bad, null]);
  });
});

describe("the setup, against the API in memory", () => {
  test("an empty account: every piece made, Access before the hostname's DNS; a second run writes nothing", async () => {
    const { f, cf } = client(fakeCloudflare());
    const q = quiet();
    const r = await setup(cf, HOST, undefined, q.log);
    expect(r.accountId).toBe(ACCOUNT);
    expect(r.zoneId).toBe(ZONE);
    expect(r.teamDomain).toBe(`https://surface-${ACCOUNT.slice(0, 8)}.cloudflareaccess.com`);
    expect(r.pages).toBe("surface-x1.pages.dev");
    const app = f.state.apps[0] as Record<string, unknown>;
    expect((app.destinations as { uri: string }[]).map((d) => d.uri)).toEqual([HOST, "surface-x1.pages.dev", "*.surface-x1.pages.dev"]);
    expect(app.session_duration).toBe("720h");
    expect(app.allowed_idps).toEqual([f.state.idps[0].id]);
    expect(f.state.idps[0].type).toBe("onetimepin");
    expect(f.state.policies.map((p) => [p.name, p.decision, p.include])).toEqual([[OWNER_POLICY, "allow", [{ email: { email: OWNER } }]]]);
    expect(f.state.dns).toMatchObject([{ type: "CNAME", name: HOST, content: "surface-x1.pages.dev", proxied: true }]);
    expect(f.state.projects[0].source).toBeUndefined();
    // Access is made before the hostname points anywhere.
    const at = (w: string) => f.writes.findIndex((x) => x.includes(w));
    expect(at("/access/apps")).toBeLessThan(at("/dns_records"));
    expect(at("/access/apps")).toBeLessThan(at("/domains"));
    // Nothing logged holds the owner's email.
    expect(q.lines.join("\n")).not.toContain(OWNER);
    const before = f.writes.length;
    const again = await setup(cf, HOST, undefined, quiet().log);
    expect(f.writes.length).toBe(before);
    expect(again).toEqual(r);
  });

  test("once the Pi has made the exporter's token, its policy is exactly that token, attached second", async () => {
    const { f, cf } = client();
    await setup(cf, HOST, undefined, quiet().log);
    f.state.serviceTokens.push({ id: "e".repeat(32), name: "surface-exporter", client_id: "c.access" });
    await setup(cf, HOST, undefined, quiet().log);
    const exporter = f.state.policies.find((p) => p.name === EXPORTER_POLICY)!;
    expect(exporter.decision).toBe("non_identity");
    expect(exporter.include).toEqual([{ service_token: { token_id: "e".repeat(32) } }]);
    expect((f.state.apps[0].policies as { id: string }[]).map((p) => p.id)).toEqual([f.state.policies[0].id, exporter.id]);
  });

  test("it refuses what it didn't make: a DNS record elsewhere, another application on the hosts, two exporter tokens", async () => {
    const a = client();
    a.f.state.dns.push({ id: "1".repeat(32), type: "A", name: HOST, content: "192.0.2.1", proxied: false });
    await expect(setup(a.cf, HOST, undefined, quiet().log)).rejects.toThrow(/DNS surface\.example\.com already has a record/);
    expect(a.f.state.dns.length).toBe(1);
    const b = client();
    b.f.state.apps.push({ id: "2".repeat(32), name: "old", type: "self_hosted", destinations: [{ uri: HOST }], aud: "x" });
    await expect(setup(b.cf, HOST, undefined, quiet().log)).rejects.toThrow(/another Access application covers/);
    const c = client();
    for (const id of ["3", "4"]) c.f.state.serviceTokens.push({ id: id.repeat(32), name: "surface-exporter", client_id: "c.access" });
    await expect(setup(c.cf, HOST, undefined, quiet().log)).rejects.toThrow(/more than one service token/);
  });

  test("another application touches the hosts when it names one, a host below one, or a wildcard over one", () => {
    const hosts = [HOST, "surface-x1.pages.dev", "*.surface-x1.pages.dev"];
    for (const d of [HOST, `${HOST}/snapshot`, "*.example.com", "abc.surface-x1.pages.dev", "*.pages.dev", "x.surface.example.com"]) expect([d, touches(d, hosts)]).toEqual([d, true]);
    for (const d of ["other.example.com", "example.com", "surface-x2.pages.dev", "*.other.example.com"]) expect([d, touches(d, hosts)]).toEqual([d, false]);
  });

  test("no zone for the hostname, or one not active yet, stops it naming why", async () => {
    await expect(setup(client(fakeCloudflare({ zoneName: "other.example" })).cf, HOST, undefined, quiet().log)).rejects.toThrow(/no zone on this account holds/);
    await expect(setup(client(fakeCloudflare({ zoneStatus: "pending" })).cf, HOST, undefined, quiet().log)).rejects.toThrow(/is pending, not active/);
  });

  test("an error names the call and Cloudflare's codes, never the token", async () => {
    const f = fakeCloudflare();
    const cf = cloudflare("setup-token-example", f.fetch);
    const e = await cf.get("/accounts/x/nothing").catch((x) => x);
    expect(e).toBeInstanceOf(CfError);
    expect(String(e.message)).toBe("Cloudflare GET /accounts/x/nothing: 404 (codes 7003)");
    expect(String(e.message)).not.toContain("setup-token-example");
    expect(() => cloudflare("two words")).toThrow();
  });
});

describe("tokens for the hour", () => {
  test("each deploy's token is allowed only its own permission groups, on the account or the zone, for an hour", async () => {
    const { f, cf } = client();
    const now = Date.parse("2026-11-29T12:00:00Z");
    const pages = await mint(cf, "pages", ACCOUNT, null, now, "run-1");
    const worker = await mint(cf, "worker", ACCOUNT, ZONE, now, "run-1");
    const nameOf = (id: string) => f.state.groups.find((g) => g.id === id)!.name;
    type Made = { policies: { resources: Record<string, string>; permission_groups: { id: string }[] }[]; expires_on: string };
    const made = (id: string): Made => {
      const t = f.state.tokens.find((x) => x.id === id)!;
      return { policies: t.policies as Made["policies"], expires_on: String(t.expires_on) };
    };
    const madeP = made(pages.id);
    expect(madeP.policies.map((p) => [Object.keys(p.resources), p.permission_groups.map((g) => nameOf(g.id))])).toEqual([[[`com.cloudflare.api.account.${ACCOUNT}`], ["Pages Write"]]]);
    expect(Date.parse(madeP.expires_on) - now).toBe(MINT_TTL_MS);
    const madeW = made(worker.id);
    expect(madeW.policies.map((p) => [Object.keys(p.resources), p.permission_groups.map((g) => nameOf(g.id))])).toEqual([
      [[`com.cloudflare.api.account.${ACCOUNT}`], ["Workers Scripts Write"]],
      [[`com.cloudflare.api.account.zone.${ZONE}`], ["Workers Routes Write", "Zone Read"]],
    ]);
    await revoke(cf, pages.id);
    expect(f.state.tokens.some((t) => t.id === pages.id)).toBe(false);
    f.state.groups = f.state.groups.filter((g) => g.name !== "Pages Write");
    await expect(mint(cf, "pages", ACCOUNT, null, now, "run-2")).rejects.toThrow(/no single permission group named "Pages Write"/);
  });
});

describe("the sealed box to the Pi", () => {
  test("only the Pi's key opens it; a changed box or another key is refused", () => {
    const pi = makeBoxKey();
    const other = makeBoxKey();
    const sealed = seal(pi.publicRaw, "a value for the Pi");
    expect(JSON.stringify(sealed)).not.toContain("a value for the Pi");
    expect(open(pi.privatePem, sealed)).toBe("a value for the Pi");
    expect(() => open(other.privatePem, sealed)).toThrow(/does not open/);
    const ct = Buffer.from(sealed.ct, "base64url");
    ct[0] ^= 1;
    expect(() => open(pi.privatePem, { ...sealed, ct: ct.toString("base64url") })).toThrow(/does not open/);
    expect(() => seal("not a key", "x")).toThrow();
  });
});

describe("the Pi's publisher step: the secrets are made where they stay", () => {
  async function onPi() {
    const { f, cf } = client();
    const r = await setup(cf, HOST, undefined, quiet().log);
    const dir = mkdtempSync(join(tmpdir(), "surface-pi-"));
    const box = makeBoxKey();
    writeFileSync(join(dir, BOX_KEY), box.privatePem);
    const payload = { v: 1, token: "pi-token-example", token_id: "9".repeat(32), expires: new Date(Date.now() + 3_600_000).toISOString(), account_id: ACCOUNT, host: HOST, app_id: r.appId };
    const sealed = JSON.stringify(seal(box.publicRaw, JSON.stringify(payload)));
    return { f, cf, dir, sealed, r };
  }
  test("the service token, its policy attached second, the Worker's two secrets and publisher.env; nothing secret logged; a second run makes nothing", async () => {
    const t = await onPi();
    const q = quiet();
    const p = openPayload(t.dir, t.sealed);
    await publisher(t.cf, t.dir, p, q.log);
    const tok = t.f.state.serviceTokens[0];
    const env = readEnv(join(t.dir, PUBLISHER_ENV));
    expect(env).toEqual({
      SURFACE_PUT_HOST: HOST,
      SURFACE_ACCESS_CLIENT_ID: tok.client_id,
      SURFACE_ACCESS_CLIENT_SECRET: tok.client_secret,
      SURFACE_PUBLISHER_TOKEN: env.SURFACE_PUBLISHER_TOKEN,
    });
    expect(env.SURFACE_PUBLISHER_TOKEN.length).toBeGreaterThanOrEqual(43);
    expect(t.f.state.secrets.get("PUBLISHER_CLIENT_ID")).toBe(String(tok.client_id));
    expect(t.f.state.secrets.get("PUBLISHER_TOKEN")).toBe(env.SURFACE_PUBLISHER_TOKEN);
    const exporter = t.f.state.policies.find((x) => x.name === EXPORTER_POLICY)!;
    expect(exporter.include).toEqual([{ service_token: { token_id: tok.id } }]);
    expect((t.f.state.apps[0].policies as { id: string; precedence: number }[]).map((x) => x.id)).toEqual([t.f.state.policies[0].id, exporter.id]);
    const logged = q.lines.join("\n");
    for (const secret of [String(tok.client_secret), String(tok.client_id), env.SURFACE_PUBLISHER_TOKEN, "pi-token-example"]) expect(logged).not.toContain(secret);
    if (process.platform !== "win32") expect(statSync(join(t.dir, PUBLISHER_ENV)).mode & 0o777).toBe(0o600);
    // The smoke's account check passes with the exporter's policy in place.
    expect(await accountProblems(t.cf, ACCOUNT, HOST, t.r.pages, OWNER)).toEqual([]);
    const writes = t.f.writes.length;
    await publisher(t.cf, t.dir, p, quiet().log);
    expect(t.f.writes.length).toBe(writes);
    // --rotate: a new token, the old one deleted, the policy moved to the new one.
    await publisher(t.cf, t.dir, p, quiet().log, true);
    expect(t.f.state.serviceTokens.length).toBe(1);
    expect(t.f.state.serviceTokens[0].id).not.toBe(tok.id);
    expect(t.f.state.policies.find((x) => x.name === EXPORTER_POLICY)!.include).toEqual([{ service_token: { token_id: t.f.state.serviceTokens[0].id } }]);
  });
  test("an expired or foreign box is refused before any call", async () => {
    const t = await onPi();
    expect(() => openPayload(t.dir, t.sealed, Date.now() + 2 * 3_600_000)).toThrow(/expired/);
    writeFileSync(join(t.dir, BOX_KEY), makeBoxKey().privatePem);
    expect(() => openPayload(t.dir, t.sealed)).toThrow(/does not open/);
  });
  test("publisher.env takes plain values only", () => {
    expect(() => envText({ SURFACE_PUT_HOST: HOST, SURFACE_ACCESS_CLIENT_ID: "a b", SURFACE_ACCESS_CLIENT_SECRET: "x", SURFACE_PUBLISHER_TOKEN: "y" })).toThrow();
    expect(readFileSync).toBeDefined();
  });
});

describe("the smoke test's checks", () => {
  const reply = (status: number, headers: Record<string, string> = {}, body = "") => async () => new Response(body, { status, headers });
  test("anonymous: a redirect to this team's Access or a 403 passes; a 200, another host, another team or no answer fails", async () => {
    expect((await anonymous(reply(302, { location: `${TEAM}/cdn-cgi/access/login/x` }), "https://h/", TEAM)).ok).toBe(true);
    expect((await anonymous(reply(403), "https://h/", TEAM)).ok).toBe(true);
    expect((await anonymous(reply(200, {}, "<html>"), "https://h/", TEAM)).ok).toBe(false);
    expect((await anonymous(reply(302, { location: "https://elsewhere.example/" }), "https://h/", TEAM)).ok).toBe(false);
    expect((await anonymous(reply(302, { location: "https://other-team.cloudflareaccess.com/x" }), "https://h/", TEAM)).ok).toBe(false);
    expect((await anonymous(reply(404), "https://h/", TEAM)).ok).toBe(false);
    expect((await anonymous(async () => Promise.reject(new Error("dns")), "https://h/", TEAM)).ok).toBe(false);
  });
  test("workers.dev: no answer or Cloudflare's own page passes; the Worker's JSON fails", async () => {
    expect((await notTheWorker(async () => Promise.reject(new Error("dns")), "https://w/")).ok).toBe(true);
    expect((await notTheWorker(reply(404, { "content-type": "text/html" }, "<html>nothing here</html>"), "https://w/")).ok).toBe(true);
    expect((await notTheWorker(reply(503, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }, JSON.stringify({ error: "x" })), "https://w/")).ok).toBe(false);
  });
  test("every hostname at / and /snapshot, and the digest on the custom one", () => {
    expect(urlsFor([HOST, "p.pages.dev"], HOST)).toEqual([
      `https://${HOST}/`, `https://${HOST}/snapshot`, `https://${HOST}/snapshot/digest`, "https://p.pages.dev/", "https://p.pages.dev/snapshot",
    ]);
  });
  test("the account: an extra policy, a looser owner policy, another token in the exporter's, or workers.dev on, is named", async () => {
    const { f, cf } = client();
    const r = await setup(cf, HOST, undefined, quiet().log);
    expect(await accountProblems(cf, ACCOUNT, HOST, r.pages, OWNER)).toEqual([]);
    f.state.policies[0].include = [{ email: { email: OWNER } }, { everyone: {} }];
    expect((await accountProblems(cf, ACCOUNT, HOST, r.pages, OWNER)).join("\n")).toMatch(/not Allow for exactly the owner's email/);
    f.state.policies[0].include = [{ email: { email: OWNER } }];
    f.state.policies.push({ id: "8".repeat(32), name: "extra", decision: "bypass", include: [{ everyone: {} }] });
    (f.state.apps[0].policies as unknown[]).push({ id: "8".repeat(32), precedence: 3 });
    expect((await accountProblems(cf, ACCOUNT, HOST, r.pages, OWNER)).join("\n")).toMatch(/policies are not exactly/);
    (f.state.apps[0].policies as unknown[]).pop();
    f.state.serviceTokens.push({ id: "e".repeat(32), name: "surface-exporter", client_id: "c.access" });
    f.state.policies.push({ id: "7".repeat(32), name: EXPORTER_POLICY, decision: "non_identity", include: [{ service_token: { token_id: "f".repeat(32) } }] });
    (f.state.apps[0].policies as unknown[]).push({ id: "7".repeat(32), precedence: 2 });
    expect((await accountProblems(cf, ACCOUNT, HOST, r.pages, OWNER)).join("\n")).toMatch(/not Service Auth for exactly the one/);
    f.state.scriptSubdomain.enabled = true;
    expect((await accountProblems(cf, ACCOUNT, HOST, r.pages, OWNER)).join("\n")).toMatch(/workers\.dev host is on/);
  });
  test("follow-up 7: bun, pytest and pr required on main from GitHub Actions, as GitHub answers it", async () => {
    const rules = [
      { type: "deletion" },
      { type: "required_status_checks", parameters: { required_status_checks: [{ context: "pytest", integration_id: 15368 }, { context: "bun", integration_id: 15368 }, { context: "pr", integration_id: 15368 }] } },
    ];
    expect(await requiredCheckProblems(reply(200, {}, JSON.stringify(rules)), "o/r", "t")).toEqual([]);
    const noBun = [{ type: "required_status_checks", parameters: { required_status_checks: [{ context: "pytest", integration_id: 15368 }, { context: "pr", integration_id: 15368 }, { context: "bun", integration_id: 1 }] } }];
    expect(await requiredCheckProblems(reply(200, {}, JSON.stringify(noBun)), "o/r", "t")).toEqual(["bun is not a required check on main from GitHub Actions"]);
    expect((await requiredCheckProblems(reply(403), "o/r", "t"))[0]).toMatch(/could not be read/);
  });
  test("follow-up 12, on the Pi: the service token gets the Worker's 403 at /snapshot and the four digest fields only", async () => {
    const env = { SURFACE_PUT_HOST: HOST, SURFACE_ACCESS_CLIENT_ID: "c.access", SURFACE_ACCESS_CLIENT_SECRET: "s", SURFACE_PUBLISHER_TOKEN: "p" };
    const digest = JSON.stringify({ digest: "a".repeat(64), seq: 3, commit: "b".repeat(40), key_id: "c".repeat(16) });
    const site = (over: Record<string, Response> = {}) => async (url: string) => {
      const path = new URL(url).pathname;
      if (over[path]) return over[path];
      if (path === "/snapshot") return new Response(JSON.stringify({ error: "not the owner" }), { status: 403 });
      if (path === "/snapshot/digest") return new Response(digest, { status: 200 });
      return new Response("<html>app</html>", { status: 200 });
    };
    expect(await tokenSmoke(site(), env, false, quiet().log)).toEqual([]);
    expect((await tokenSmoke(site({ "/snapshot": new Response("", { status: 302, headers: { location: `${TEAM}/x` } }) }), env, false, quiet().log))[0]).toMatch(/got 302/);
    const extra = JSON.stringify({ digest: "a".repeat(64), seq: 3, commit: "b".repeat(40), key_id: "c".repeat(16), made_at: "x" });
    expect((await tokenSmoke(site({ "/snapshot/digest": new Response(extra, { status: 200 }) }), env, false, quiet().log))[0]).toMatch(/fields outside/);
    expect(await tokenSmoke(site({ "/snapshot/digest": new Response("{}", { status: 404 }) }), env, true, quiet().log)).toEqual([]);
    expect((await tokenSmoke(site({ "/": new Response(JSON.stringify({ threads: [] }), { status: 200 }) }), env, false, quiet().log))[0]).toMatch(/snapshot fields/);
  });
  test("follow-up 5: the deployed key list must be the file's, entry for entry; the Access settings the account's", async () => {
    const { f, cf } = client();
    const keys = "0123456789abcdef:" + "A".repeat(43) + "=";
    f.state.settings.bindings = [
      { name: "SNAPSHOT_PUBLIC_KEYS", type: "plain_text", text: keys },
      { name: "ACCESS_TEAM_DOMAIN", type: "plain_text", text: TEAM },
      { name: "ACCESS_AUD", type: "plain_text", text: "aud-1" },
      { name: "STORE", type: "durable_object_namespace", class_name: "SnapshotStore" },
    ];
    expect(await deployedProblems(cf, ACCOUNT, { keys, team: TEAM, aud: "aud-1" })).toEqual({ problems: [], missingSecrets: ["OWNER_EMAIL", "PUBLISHER_CLIENT_ID", "PUBLISHER_TOKEN"] });
    const other = await deployedProblems(cf, ACCOUNT, { keys: keys + ",fedcba9876543210:" + "B".repeat(43) + "=", team: TEAM, aud: "aud-2" });
    expect(other.problems.join("\n")).toMatch(/deployed: 0123456789abcdef; file: 0123456789abcdef, fedcba9876543210/);
    expect(other.problems.join("\n")).toMatch(/ACCESS_AUD/);
  });
});
