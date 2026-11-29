// The deploy's scripts (surface/README.md, Deploy): the setup against Cloudflare's API in memory (made
// up whole), idempotent and refusing what it didn't make; Access read back before anything is served;
// the account-owned tokens minted for an hour (the Pi's for 15 minutes); the sealed boxes (to the deploy
// job, to the Pi and back); the Pi's backup gate and publisher steps; the workflow's split, where the
// setup token never meets npm code; and the smoke test's checks. Round 1's fixes are named by number.
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { keyFromSecret, makeBoxKey, open, seal } from "./box";
import { cloudflare, CfError } from "./cloudflare";
import { openDeploy } from "./deploy-box";
import { ACCOUNT, fakeCloudflare, OWNER, ZONE } from "./fake-cloudflare";
import { BOX_KEY, backupExcludes, backupProblem, envText, finish, init, openPayload, PENDING, publisher, PUBLISHER_ENV, readEnv, tokenSmoke, uncovered } from "./pi";
import {
  attach,
  BOX_KINDS,
  deployedProblems,
  deployPayload,
  dnsVerdict,
  EXPORTER_POLICY,
  groupAt,
  hostnameProblem,
  mint,
  MINT_TTL_MS,
  OWNER_POLICY,
  ownerEmailOf,
  PI_TTL_MS,
  protectionProblems,
  revoke,
  setup,
  touches,
} from "./setup";
import { accessServed403, anonymous, notTheWorker, requiredCheckProblems, smoke, urlsFor } from "./smoke";

const HOST = "surface.example.com";
const PAGES = "surface-x1.pages.dev";
const TEAM = "https://example-team.cloudflareaccess.com";
const quiet = () => {
  const lines: string[] = [];
  return { log: (l: string) => void lines.push(l), lines };
};
const client = (f = fakeCloudflare({ org: true })) => ({ f, cf: cloudflare("setup-token-example", f.fetch) });
const made = async (f = fakeCloudflare({ org: true })) => {
  const c = client(f);
  const r = await setup(c.cf, HOST, undefined, OWNER, quiet().log);
  return { ...c, r };
};
const want = (r: { pages: string; aud: string }, workerMayBeAbsent = false) => ({ host: HOST, pages: r.pages, owner: OWNER, aud: r.aud, workerMayBeAbsent });

describe("the configured values", () => {
  test("a plain lower-case hostname on the owner's domain passes; anything else is named", () => {
    expect(hostnameProblem("surface.example.com")).toBeNull();
    expect(hostnameProblem("app.surface.example.co.uk")).toBeNull();
    for (const bad of ["", "https://surface.example.com", "surface.example.com/x", "Surface.example.com", "*.example.com", "example", "surface.pages.dev", "x.workers.dev", "surface.example.com:443"])
      expect([bad, hostnameProblem(bad)]).not.toEqual([bad, null]);
  });
  test("fix 1a: the owner's email comes from the SURFACE_OWNER_EMAIL secret, one address", () => {
    expect(ownerEmailOf(" Owner@Example.com ")).toBe(OWNER);
    for (const bad of [undefined, "", "owner", "a b@example.com", "owner@example"]) expect(() => ownerEmailOf(bad)).toThrow(/SURFACE_OWNER_EMAIL/);
  });
});

describe("the setup, against the API in memory", () => {
  test("an empty account: every piece made, Access before the hostname's DNS; a second run writes nothing; no user-level call", async () => {
    const { f, cf } = client(fakeCloudflare());
    const q = quiet();
    const r = await setup(cf, HOST, undefined, OWNER, q.log);
    expect(r.accountId).toBe(ACCOUNT);
    expect(r.zoneId).toBe(ZONE);
    expect(r.teamDomain).toBe(`https://surface-${ACCOUNT.slice(0, 8)}.cloudflareaccess.com`);
    expect(r.pages).toBe(PAGES);
    const app = f.state.apps[0] as Record<string, unknown>;
    expect((app.destinations as { uri: string }[]).map((d) => d.uri)).toEqual([HOST, PAGES, `*.${PAGES}`]);
    expect(app.session_duration).toBe("720h");
    expect(app.allowed_idps).toEqual([f.state.idps[0].id]);
    expect(f.state.idps[0].type).toBe("onetimepin");
    expect(f.state.policies.map((p) => [p.name, p.decision, p.include])).toEqual([[OWNER_POLICY, "allow", [{ email: { email: OWNER } }]]]);
    expect(f.state.dns).toMatchObject([{ type: "CNAME", name: HOST, content: PAGES, proxied: true }]);
    expect(f.state.projects[0].source).toBeUndefined();
    const at = (w: string) => f.writes.findIndex((x) => x.includes(w));
    expect(at("/access/apps")).toBeLessThan(at("/dns_records"));
    expect(at("/access/apps")).toBeLessThan(at("/domains"));
    expect(q.lines.join("\n")).not.toContain(OWNER);
    expect(cf.calls.some((c) => c.includes(" /user"))).toBe(false);
    const before = f.writes.length;
    const again = await setup(cf, HOST, undefined, OWNER, quiet().log);
    expect(f.writes.length).toBe(before);
    expect(again).toEqual(r);
  });

  test("it refuses what it didn't make: a DNS record elsewhere, another application on the hosts", async () => {
    const a = client();
    a.f.state.dns.push({ id: "1".repeat(32), type: "A", name: HOST, content: "192.0.2.1", proxied: false });
    await expect(setup(a.cf, HOST, undefined, OWNER, quiet().log)).rejects.toThrow(/DNS surface\.example\.com already has a record/);
    expect(a.f.state.dns.length).toBe(1);
    const b = client();
    b.f.state.apps.push({ id: "2".repeat(32), name: "old", type: "self_hosted", destinations: [{ uri: HOST }], aud: "x" });
    await expect(setup(b.cf, HOST, undefined, OWNER, quiet().log)).rejects.toThrow(/another Access application covers/);
  });

  test("fix 7: Pages making the custom domain's CNAME itself is accepted, idempotently; one elsewhere is still refused", async () => {
    const { f, cf } = client(fakeCloudflare({ org: true, pagesMakesCname: true }));
    await setup(cf, HOST, undefined, OWNER, quiet().log);
    expect(f.state.dns.length).toBe(1);
    expect(f.state.dns[0]).toMatchObject({ type: "CNAME", content: PAGES, proxied: true });
    const writes = f.writes.length;
    await setup(cf, HOST, undefined, OWNER, quiet().log);
    expect(f.writes.length).toBe(writes);
    // Whoever made it, a CNAME to this project (a trailing dot, any case) passes; another target, or one
    // not proxied, or two records, does not.
    const rec = (content: string, proxied = true, type = "CNAME") => ({ id: "1".repeat(32), type, name: HOST, content, proxied });
    expect(dnsVerdict([rec(`${PAGES.toUpperCase()}.`)], HOST, PAGES)).toBe("ok");
    expect(dnsVerdict([], HOST, PAGES)).toBe("none");
    expect(dnsVerdict([rec("other-project.pages.dev")], HOST, PAGES)).toMatch(/not a proxied CNAME to/);
    expect(dnsVerdict([rec(PAGES, false)], HOST, PAGES)).toMatch(/not proxied/);
    expect(dnsVerdict([rec(PAGES), rec(PAGES)], HOST, PAGES)).toMatch(/not a proxied CNAME/);
    expect(dnsVerdict([rec("192.0.2.1", true, "A")], HOST, PAGES)).toMatch(/not a proxied CNAME/);
    // Pages making it between the read and the write: the write's refusal is read again.
    const g = fakeCloudflare({ org: true });
    const racing: typeof g.fetch = async (url, i) => {
      if (String(i.method) === "POST" && new URL(url).pathname.endsWith("/dns_records")) {
        g.state.dns.push({ id: "9".repeat(32), type: "CNAME", name: HOST, content: PAGES, proxied: true });
        return new Response(JSON.stringify({ success: false, errors: [{ code: 81053 }], result: null }), { status: 400 });
      }
      return g.fetch(url, i);
    };
    await setup(cloudflare("setup-token-example", racing), HOST, undefined, OWNER, quiet().log);
    expect(g.state.dns.length).toBe(1);
    // A pointing-elsewhere record made meanwhile is still refused.
    const h = fakeCloudflare({ org: true });
    const elsewhere: typeof h.fetch = async (url, i) => {
      if (String(i.method) === "POST" && new URL(url).pathname.endsWith("/dns_records")) {
        h.state.dns.push({ id: "9".repeat(32), type: "CNAME", name: HOST, content: "evil.example.net", proxied: true });
        return new Response(JSON.stringify({ success: false, errors: [{ code: 81053 }], result: null }), { status: 400 });
      }
      return h.fetch(url, i);
    };
    await expect(setup(cloudflare("setup-token-example", elsewhere), HOST, undefined, OWNER, quiet().log)).rejects.toThrow(/not a proxied CNAME to/);
  });

  test("another application touches the hosts when it names one, a host below one, or a wildcard over one", () => {
    const hosts = [HOST, PAGES, `*.${PAGES}`];
    for (const d of [HOST, `${HOST}/snapshot`, "*.example.com", `abc.${PAGES}`, "*.pages.dev", "x.surface.example.com"]) expect([d, touches(d, hosts)]).toEqual([d, true]);
    for (const d of ["other.example.com", "example.com", "surface-x2.pages.dev", "*.other.example.com"]) expect([d, touches(d, hosts)]).toEqual([d, false]);
  });

  test("no zone for the hostname, or one not active yet, stops it naming why", async () => {
    await expect(setup(client(fakeCloudflare({ zoneName: "other.example" })).cf, HOST, undefined, OWNER, quiet().log)).rejects.toThrow(/no zone on this account holds/);
    await expect(setup(client(fakeCloudflare({ zoneStatus: "pending" })).cf, HOST, undefined, OWNER, quiet().log)).rejects.toThrow(/is pending, not active/);
  });

  test("an error names the call and Cloudflare's codes, never the token; a list that isn't one throws", async () => {
    const f = fakeCloudflare();
    const cf = cloudflare("setup-token-example", f.fetch);
    const e = await cf.get("/accounts/x/nothing").catch((x) => x);
    expect(e).toBeInstanceOf(CfError);
    expect(String(e.message)).toBe("Cloudflare GET /accounts/x/nothing: 404 (codes 7003)");
    expect(String(e.message)).not.toContain("setup-token-example");
    expect(() => cloudflare("two words")).toThrow();
    const odd = cloudflare("t", async () => new Response(JSON.stringify({ success: true, result: { not: "a list" } })));
    await expect(odd.list("/accounts/x/access/apps")).rejects.toThrow(/not a list/);
    await expect(odd.rows("/accounts")).rejects.toThrow(/not a list/);
  });
});

describe("fix 3: Access read back before anything is served", () => {
  test("right after the setup it passes (no Worker yet is safe before the first deploy, a problem after)", async () => {
    const { cf, r } = await made(fakeCloudflare({ org: true, noScript: true }));
    expect(await protectionProblems(cf, ACCOUNT, want(r, true))).toEqual([]);
    expect((await protectionProblems(cf, ACCOUNT, want(r, false))).join("\n")).toMatch(/workers\.dev setting could not be read/);
  });
  test("each mismatch is named: hosts, policies, logins, audience, another application, workers.dev and previews", async () => {
    const cases: [string, (f: ReturnType<typeof fakeCloudflare>) => void, RegExp][] = [
      ["a host missing (a partial setup)", (f) => void (f.state.apps[0].destinations = [{ uri: HOST }]), /doesn't cover exactly/],
      ["a host added", (f) => void (f.state.apps[0].destinations as unknown[]).push({ uri: "other.example.com" }), /doesn't cover exactly/],
      ["a looser owner policy", (f) => void (f.state.policies[0].include = [{ email: { email: OWNER } }, { everyone: {} }]), /not Allow for exactly the owner's email/],
      ["an exclude on the owner policy", (f) => void (f.state.policies[0].exclude = [{ everyone: {} }]), /not Allow for exactly/],
      ["an extra policy", (f) => {
        f.state.policies.push({ id: "8".repeat(32), name: "extra", decision: "bypass", include: [{ everyone: {} }] });
        (f.state.apps[0].policies as unknown[]).push({ id: "8".repeat(32), precedence: 2 });
      }, /policies are not exactly/],
      ["no policy at all", (f) => void (f.state.apps[0].policies = []), /policies are not exactly .*none/],
      ["an exporter policy for any service token", (f) => {
        f.state.policies.push({ id: "7".repeat(32), name: EXPORTER_POLICY, decision: "non_identity", include: [{ any_valid_service_token: {} }] });
        (f.state.apps[0].policies as unknown[]).push({ id: "7".repeat(32), precedence: 2 });
      }, /not Service Auth for exactly one/],
      ["an exporter policy for an unknown token", (f) => {
        f.state.policies.push({ id: "7".repeat(32), name: EXPORTER_POLICY, decision: "non_identity", include: [{ service_token: { token_id: "f".repeat(32) } }] });
        (f.state.apps[0].policies as unknown[]).push({ id: "7".repeat(32), precedence: 2 });
      }, /not Service Auth for exactly one/],
      ["another login", (f) => void (f.state.apps[0].allowed_idps = ["x".repeat(32)]), /a login other than the one-time PIN/],
      ["another application on a host", (f) => void f.state.apps.push({ id: "6".repeat(32), name: "loose", type: "self_hosted", destinations: [{ uri: `*.${PAGES}` }], aud: "y" }), /another Access application \(loose\)/],
      ["a second application named surface", (f) => void f.state.apps.push({ ...f.state.apps[0], id: "5".repeat(32) }), /2 Access applications named surface/],
      ["workers.dev on", (f) => void (f.state.scriptSubdomain.enabled = true), /workers\.dev host is on/],
      ["previews on", (f) => void (f.state.scriptSubdomain.previews_enabled = true), /preview URLs are on/],
      ["an unreadable setting", (f) => void ((f.state.scriptSubdomain as Record<string, unknown>).enabled = "no"), /not a plain off/],
      ["a Git-connected Pages project", (f) => void (f.state.projects[0].source = { type: "github" }), /not the Direct Upload project/],
    ];
    for (const [name, change, expected] of cases) {
      const { f, cf, r } = await made();
      change(f);
      expect([name, (await protectionProblems(cf, ACCOUNT, want(r))).join("\n")]).toEqual([name, expect.stringMatching(expected)]);
    }
    const { cf, r } = await made();
    expect((await protectionProblems(cf, ACCOUNT, { ...want(r), aud: "another-aud" })).join("\n")).toMatch(/audience tag is not the one/);
  });
  test("an ambiguous answer fails closed: a list that isn't one, or a call refused", async () => {
    const { f, r } = await made();
    const odd = cloudflare("t", async (url, i) => {
      if (new URL(url).pathname.endsWith("/access/policies")) return new Response(JSON.stringify({ success: true, result: { id: "x" } }));
      if (new URL(url).pathname.endsWith("/access/identity_providers")) return new Response(JSON.stringify({ success: false, errors: [{ code: 10000 }] }), { status: 403 });
      return f.fetch(url, i);
    });
    const p = (await protectionProblems(odd, ACCOUNT, want(r))).join("\n");
    expect(p).toMatch(/Access policies could not be read/);
    expect(p).toMatch(/Access logins could not be read/);
    const none = cloudflare("t", async () => new Response("", { status: 500 }));
    expect((await protectionProblems(none, ACCOUNT, want(r))).join("\n")).toMatch(/Access applications could not be read/);
  });
});

describe("tokens for the hour, owned by the account (fix 1a, fix 6)", () => {
  type Made = { policies: { resources: Record<string, string>; permission_groups: { id: string }[] }[]; expires_on: string };
  test("each token is minted through the account's token API, allowed only its own groups, at their own scope", async () => {
    const { f, cf } = client();
    const now = Date.parse("2026-11-29T12:00:00Z");
    const pages = await mint(cf, "pages", ACCOUNT, null, now, "run-1");
    const worker = await mint(cf, "worker", ACCOUNT, ZONE, now, "run-1");
    const pi = await mint(cf, "pi", ACCOUNT, null, now, "run-1");
    expect(cf.calls.filter((c) => c.startsWith("POST"))).toEqual(Array(3).fill(`POST /accounts/${ACCOUNT}/tokens`));
    expect(cf.calls.some((c) => c.includes("/user"))).toBe(false);
    const nameOf = (id: string) => f.state.groups.find((g) => g.id === id)!.name;
    const madeOf = (id: string): Made => {
      const t = f.state.tokens.find((x) => x.id === id)!;
      return { policies: t.policies as Made["policies"], expires_on: String(t.expires_on) };
    };
    const shape = (m: Made) => m.policies.map((p) => [Object.keys(p.resources), p.permission_groups.map((g) => nameOf(g.id))]);
    expect(shape(madeOf(pages.id))).toEqual([[[`com.cloudflare.api.account.${ACCOUNT}`], ["Pages Write"]]]);
    expect(Date.parse(madeOf(pages.id).expires_on) - now).toBe(MINT_TTL_MS);
    expect(shape(madeOf(worker.id))).toEqual([
      [[`com.cloudflare.api.account.${ACCOUNT}`], ["Workers Scripts Write"]],
      [[`com.cloudflare.api.account.zone.${ZONE}`], ["Workers Routes Write", "Zone Read"]],
    ]);
    // Fix 4: the Pi's token, Access service tokens only, for 15 minutes.
    expect(shape(madeOf(pi.id))).toEqual([[[`com.cloudflare.api.account.${ACCOUNT}`], ["Access: Service Tokens Write"]]]);
    expect(Date.parse(madeOf(pi.id).expires_on) - now).toBe(PI_TTL_MS);
    expect(PI_TTL_MS).toBe(15 * 60_000);
  });
  test("fix 6: a name at both scopes resolves at the scope it is used at; none, or two at that scope, fails", () => {
    const groups = [
      { id: "1".repeat(32), name: "Access: Apps and Policies Write", scopes: ["com.cloudflare.api.account"] },
      { id: "2".repeat(32), name: "Access: Apps and Policies Write", scopes: ["com.cloudflare.api.account.zone"] },
      { id: "3".repeat(32), name: "Zone Read", scopes: ["com.cloudflare.api.account.zone"] },
      { id: "4".repeat(32), name: "Twice", scopes: ["com.cloudflare.api.account"] },
      { id: "5".repeat(32), name: "Twice", scopes: ["com.cloudflare.api.account"] },
    ];
    expect(groupAt(groups, "Access: Apps and Policies Write", "account")).toEqual({ id: "1".repeat(32) });
    expect(groupAt(groups, "Access: Apps and Policies Write", "zone")).toEqual({ id: "2".repeat(32) });
    expect(() => groupAt(groups, "Zone Read", "account")).toThrow(/no permission group named "Zone Read" at the account scope/);
    expect(() => groupAt(groups, "Twice", "account")).toThrow(/more than one permission group named "Twice" at the account scope/);
    expect(() => groupAt([{ id: "6".repeat(32), name: "Pages Write" }], "Pages Write", "account")).toThrow(/no permission group/);
  });
  test("a group missing or doubled at its scope stops the mint before any token is made", async () => {
    const { f, cf } = client();
    f.state.groups.push({ id: "b".repeat(32), name: "Pages Write", scopes: ["com.cloudflare.api.account"] });
    await expect(mint(cf, "pages", ACCOUNT, null, 0, "r")).rejects.toThrow(/more than one permission group named "Pages Write"/);
    f.state.groups = f.state.groups.filter((g) => g.name !== "Zone Read");
    await expect(mint(cf, "worker", ACCOUNT, ZONE, 0, "r")).rejects.toThrow(/no permission group named "Zone Read" at the zone/);
    expect(f.state.tokens.length).toBe(0);
  });
  test("revoke deletes only a token the surface minted, of that kind, by id; one already gone is fine", async () => {
    const { f, cf } = client();
    const t = await mint(cf, "pages", ACCOUNT, null, Date.now(), "run-1");
    await expect(revoke(cf, ACCOUNT, t.id, "worker")).rejects.toThrow(/not one the surface minted for worker/);
    await revoke(cf, ACCOUNT, t.id, "pages");
    expect(f.state.tokens.some((x) => x.id === t.id)).toBe(false);
    await revoke(cf, ACCOUNT, t.id, "pages");
    f.state.tokens.push({ id: "c".repeat(32), name: "the owner's setup token" });
    await expect(revoke(cf, ACCOUNT, "c".repeat(32))).rejects.toThrow(/not one the surface minted/);
    expect(f.state.tokens.length).toBe(1);
    await expect(revoke(cf, ACCOUNT, "not-an-id")).rejects.toThrow(/not a token id/);
  });
});

describe("the sealed boxes", () => {
  test("only the Pi's key opens a box to it; a changed box or another key is refused", () => {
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
  test("fix 1b: the deploy box opens only with the deploy secret, only in its own run and attempt, only in time", () => {
    // A made-up password, built from its parts (no value for the secret scan to flag).
    const secret = ["correct", "horse", "battery", "staple", "1"].join("-");
    const key = keyFromSecret(secret);
    expect(keyFromSecret(secret)).toEqual(key);
    expect(keyFromSecret(secret + "x").publicRaw).not.toBe(key.publicRaw);
    expect(() => keyFromSecret("short")).toThrow(/at least 20/);
    const now = Date.parse("2026-11-29T12:00:00Z");
    const payload = deployPayload({ pages: { id: "1".repeat(32), value: "pages-value" }, worker: { id: "2".repeat(32), value: "worker-value" }, expires: "2026-11-29T13:00:00Z", run: "77", attempt: "1" });
    const box = JSON.stringify(seal(key.publicRaw, payload));
    expect(box).not.toContain("pages-value");
    expect(openDeploy(secret, box, { run: "77", attempt: "1", now })).toEqual({ pages: "pages-value", worker: "worker-value", expires: "2026-11-29T13:00:00Z" });
    expect(() => openDeploy(secret, box, { run: "77", attempt: "2", now })).toThrow(/another run or attempt/);
    expect(() => openDeploy(secret, box, { run: "78", attempt: "1", now })).toThrow(/another run or attempt/);
    expect(() => openDeploy(secret, box, { run: "77", attempt: "1", now: now + 2 * 3_600_000 })).toThrow(/expired/);
    expect(() => openDeploy(["another", "made", "up", "password"].join("-"), box, { run: "77", attempt: "1", now })).toThrow(/does not open/);
    const piKind = JSON.stringify(seal(key.publicRaw, JSON.stringify({ v: 2, kind: BOX_KINDS.pi, run_id: "77", run_attempt: "1", expires: "2026-11-29T13:00:00Z", pages: "x", worker: "y" })));
    expect(() => openDeploy(secret, piKind, { run: "77", attempt: "1", now })).toThrow(/not the deploy's tokens/);
  });
});

describe("fix 5: the Pi's init needs Cain's backups to leave its secrets out", () => {
  const yaml = (lines: string[]) => `name: Cain\nbackup_exclude:\n${lines.map((l) => `  - "${l}"`).join("\n")}\ntimeout: 30\n`;
  const ALL = ["surface/box.key*", "surface/keys/surface.key*", "surface/publisher.env*"];
  test("the list is read from config.yaml; each of the three must be covered", () => {
    expect(backupExcludes(yaml(["link/deploy_key*", ...ALL]))).toEqual(["link/deploy_key*", ...ALL]);
    expect(backupExcludes("name: x\n")).toEqual([]);
    expect(uncovered(ALL, "surface/")).toEqual([]);
    expect(uncovered(["surface/**"], "surface/")).toEqual([]);
    expect(uncovered(["/data/surface/box.key*", "surface/keys/surface.key*", "surface/publisher.env*"], "surface/")).toEqual([]);
    expect(uncovered(["surface/*"], "surface/")).toEqual(["surface/keys/surface.key*"]);
    expect(uncovered(["surface/box.key", "surface/keys/surface.key*", "surface/publisher.env"], "surface/")).toEqual(["surface/box.key*", "surface/publisher.env*"]);
  });
  test("init refuses, making nothing, while Cain's config lacks them; with them it makes the keys", () => {
    const root = mkdtempSync(join(tmpdir(), "surface-data-"));
    const dir = join(root, "surface");
    const cfg = join(root, "config.yaml");
    writeFileSync(cfg, yaml(["link/deploy_key*", "surface/box.key*"]));
    expect(() => init(dir, quiet().log, { cainConfig: cfg, dataRoot: root })).toThrow(/doesn't leave out surface\/keys\/surface\.key\*, surface\/publisher\.env\*/);
    expect(existsSync(dir)).toBe(false);
    expect(backupProblem(dir, join(root, "missing.yaml"), root)).toMatch(/can't be read/);
    expect(backupProblem("/elsewhere/surface", cfg, root)).toMatch(/not inside Cain's data folder/);
    writeFileSync(cfg, yaml(ALL));
    const q = quiet();
    const r = init(dir, q.log, { cainConfig: cfg, dataRoot: root });
    expect(r.box).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(existsSync(join(dir, BOX_KEY))).toBe(true);
    if (process.platform !== "win32") expect(statSync(join(dir, "keys", "surface.key")).mode & 0o777).toBe(0o600);
  });
  test("Cain's config.yaml in this repository doesn't leave them out yet (a separate Cain change), so init refuses today", () => {
    expect(backupProblem("/data/surface", join(import.meta.dir, "..", "..", "cain", "config.yaml"))).toMatch(/doesn't leave out surface\/box\.key\*/);
  });
});

describe("fix 4: the Pi's publisher step, the attach run and finish", () => {
  async function onPi() {
    const { f, cf, r } = await made();
    const dir = mkdtempSync(join(tmpdir(), "surface-pi-"));
    mkdirSync(dir, { recursive: true });
    const box = makeBoxKey();
    writeFileSync(join(dir, BOX_KEY), box.privatePem);
    const piToken = await mint(cf, "pi", ACCOUNT, null, Date.now(), "run-1");
    const payload = { v: 2, kind: BOX_KINDS.pi, token: piToken.value, token_id: piToken.id, expires: piToken.expires, account_id: ACCOUNT, host: HOST };
    const sealed = JSON.stringify(seal(box.publicRaw, JSON.stringify(payload)));
    const piCf = cloudflare(piToken.value, f.fetch);
    return { f, cf, piCf, dir, sealed, r, box, piToken };
  }
  test("the whole flow: the token made on the Pi, attached by CI, the publisher value back to the Pi sealed; nothing secret logged", async () => {
    const t = await onPi();
    const q = quiet();
    const p = openPayload(t.dir, t.sealed);
    const ids = await publisher(t.piCf, t.dir, p, q.log);
    // The Pi's token touched Access service tokens only.
    expect(t.piCf.calls.every((c) => c.includes(`/accounts/${ACCOUNT}/access/service_tokens`))).toBe(true);
    const tok = t.f.state.serviceTokens[0];
    expect(ids).toEqual({ clientId: String(tok.client_id), piTokenId: t.piToken.id });
    expect(q.lines.join("\n")).toContain(String(tok.client_id));
    expect(q.lines.join("\n")).not.toContain(String(tok.client_secret));
    expect(q.lines.join("\n")).not.toContain(t.piToken.value);
    if (process.platform !== "win32") expect(statSync(join(t.dir, PENDING)).mode & 0o777).toBe(0o600);
    expect(existsSync(join(t.dir, PUBLISHER_ENV))).toBe(false);
    // A second run makes nothing and prints the same ids.
    const writes = t.f.writes.length;
    expect(await publisher(t.piCf, t.dir, p, quiet().log)).toEqual(ids);
    expect(t.f.writes.length).toBe(writes);
    // The attach run: the setup token, the client id the Pi printed.
    const a = quiet();
    const { sealed } = await attach(t.cf, { host: HOST, owner: OWNER, clientId: ids.clientId, piBoxKey: t.box.publicRaw, now: Date.now() }, a.log);
    const exporter = t.f.state.policies.find((x) => x.name === EXPORTER_POLICY)!;
    expect(exporter.decision).toBe("non_identity");
    expect(exporter.include).toEqual([{ service_token: { token_id: tok.id } }]);
    expect((t.f.state.apps[0].policies as { id: string }[]).map((x) => x.id)).toEqual([t.f.state.policies[0].id, exporter.id]);
    expect(t.f.state.secrets.get("PUBLISHER_CLIENT_ID")).toBe(ids.clientId);
    const value = t.f.state.secrets.get("PUBLISHER_TOKEN")!;
    expect(value.length).toBeGreaterThanOrEqual(43);
    expect(sealed).not.toContain(value);
    expect(a.lines.join("\n")).not.toContain(value);
    // The Pi's token, revoked by id.
    await revoke(t.cf, ACCOUNT, t.piToken.id, "pi");
    expect(t.f.state.tokens.some((x) => x.id === t.piToken.id)).toBe(false);
    // finish: publisher.env whole, the pending file and the box key gone.
    finish(t.dir, sealed, quiet().log);
    expect(readEnv(join(t.dir, PUBLISHER_ENV))).toEqual({
      SURFACE_PUT_HOST: HOST,
      SURFACE_ACCESS_CLIENT_ID: ids.clientId,
      SURFACE_ACCESS_CLIENT_SECRET: String(tok.client_secret),
      SURFACE_PUBLISHER_TOKEN: value,
    });
    if (process.platform !== "win32") expect(statSync(join(t.dir, PUBLISHER_ENV)).mode & 0o777).toBe(0o600);
    expect(existsSync(join(t.dir, PENDING))).toBe(false);
    expect(existsSync(join(t.dir, BOX_KEY))).toBe(false);
    expect(() => openPayload(t.dir, t.sealed)).toThrow(/no box key/);
    // The smoke's account check passes with the exporter's policy in place.
    expect(await protectionProblems(t.cf, ACCOUNT, want(t.r))).toEqual([]);
  });
  test("--rotate: a new token on the Pi; the attach moves the policy to it and deletes the old one", async () => {
    const t = await onPi();
    const p = openPayload(t.dir, t.sealed);
    const first = await publisher(t.piCf, t.dir, p, quiet().log);
    finish(t.dir, (await attach(t.cf, { host: HOST, owner: OWNER, clientId: first.clientId, piBoxKey: t.box.publicRaw, now: Date.now() }, quiet().log)).sealed, quiet().log);
    // Without --rotate, a working publisher.env makes nothing.
    writeFileSync(join(t.dir, BOX_KEY), t.box.privatePem);
    expect((await publisher(t.piCf, t.dir, p, quiet().log)).clientId).toBe(first.clientId);
    const second = await publisher(t.piCf, t.dir, p, quiet().log, true);
    expect(second.clientId).not.toBe(first.clientId);
    expect(t.f.state.serviceTokens.length).toBe(2);
    // Before the attach, Access still lets in only the first.
    expect(await protectionProblems(t.cf, ACCOUNT, want(t.r))).toEqual([]);
    const { sealed } = await attach(t.cf, { host: HOST, owner: OWNER, clientId: second.clientId, piBoxKey: t.box.publicRaw, now: Date.now() }, quiet().log);
    expect(t.f.state.serviceTokens.map((x) => x.client_id)).toEqual([second.clientId]);
    expect(t.f.state.policies.find((x) => x.name === EXPORTER_POLICY)!.include).toEqual([{ service_token: { token_id: t.f.state.serviceTokens[0].id } }]);
    finish(t.dir, sealed, quiet().log);
    expect(readEnv(join(t.dir, PUBLISHER_ENV)).SURFACE_ACCESS_CLIENT_ID).toBe(second.clientId);
  });
  test("refusals: an expired, foreign or wrong-kind box; an attach for an unknown client id; a finish for another token", async () => {
    const t = await onPi();
    expect(() => openPayload(t.dir, t.sealed, Date.now() + 2 * 3_600_000)).toThrow(/expired/);
    const wrongKind = JSON.stringify(seal(t.box.publicRaw, JSON.stringify({ v: 2, kind: BOX_KINDS.publisher, token: "x", token_id: "1".repeat(32), expires: "2999-01-01T00:00:00Z", account_id: ACCOUNT, host: HOST })));
    expect(() => openPayload(t.dir, wrongKind)).toThrow(/no token for the publisher step/);
    await expect(attach(t.cf, { host: HOST, owner: OWNER, clientId: "0".repeat(32) + ".access", piBoxKey: t.box.publicRaw, now: Date.now() }, quiet().log)).rejects.toThrow(/no single surface-exporter/);
    await expect(attach(t.cf, { host: HOST, owner: OWNER, clientId: "not an id", piBoxKey: t.box.publicRaw, now: Date.now() }, quiet().log)).rejects.toThrow(/not one/);
    const ids = await publisher(t.piCf, t.dir, openPayload(t.dir, t.sealed), quiet().log);
    const other = JSON.stringify(seal(t.box.publicRaw, JSON.stringify({ v: 2, kind: BOX_KINDS.publisher, client_id: "1".repeat(32) + ".access", host: HOST, publisher: "p".repeat(43), expires: "2999-01-01T00:00:00Z" })));
    expect(() => finish(t.dir, other, quiet().log)).toThrow(/another service token/);
    expect(existsSync(join(t.dir, BOX_KEY))).toBe(true);
    const late = JSON.stringify(seal(t.box.publicRaw, JSON.stringify({ v: 2, kind: BOX_KINDS.publisher, client_id: ids.clientId, host: HOST, publisher: "p".repeat(43), expires: "2000-01-01T00:00:00Z" })));
    expect(() => finish(t.dir, late, quiet().log)).toThrow(/expired/);
    writeFileSync(join(t.dir, BOX_KEY), makeBoxKey().privatePem);
    expect(() => openPayload(t.dir, t.sealed)).toThrow(/does not open/);
  });
  test("publisher.env takes plain values only", () => {
    expect(() => envText({ SURFACE_PUT_HOST: HOST, SURFACE_ACCESS_CLIENT_ID: "a b", SURFACE_ACCESS_CLIENT_SECRET: "x", SURFACE_PUBLISHER_TOKEN: "y" })).toThrow();
    expect(readFileSync).toBeDefined();
  });
});

describe("fix 1: the workflow's split", () => {
  const wf = Bun.YAML.parse(readFileSync(join(import.meta.dir, "..", "..", ".github", "workflows", "surface.yml"), "utf8")) as {
    jobs: Record<string, { environment?: string; if?: string; needs?: string[]; env?: Record<string, string>; steps: { run?: string; uses?: string; env?: Record<string, string>; "working-directory"?: string }[] }>;
  };
  const text = (j: string) => JSON.stringify(wf.jobs[j]);
  const installs = (j: string) => /bun install|bunx|npm |npx |node_modules|wrangler /.test(wf.jobs[j].steps.map((s) => s.run ?? "").join("\n"));
  test("every job that holds the setup token installs nothing and runs bun with --no-install", () => {
    const holders = Object.keys(wf.jobs).filter((j) => text(j).includes("secrets.CLOUDFLARE_SETUP_TOKEN"));
    expect(holders.sort()).toEqual(["surface-attach", "surface-cleanup", "surface-mint"]);
    for (const j of holders) {
      expect([j, installs(j)]).toEqual([j, false]);
      expect([j, wf.jobs[j].environment]).toEqual([j, "surface-cloudflare"]);
      for (const s of wf.jobs[j].steps) for (const line of (s.run ?? "").split("\n").filter((l) => /^\s*bun /.test(l))) expect(line).toMatch(/^\s*bun --no-install /);
      expect(text(j)).not.toContain("download-artifact");
    }
  });
  test("the deploy job never gets the setup token, opens the box, and installs wrangler only from the lockfile", () => {
    const d = wf.jobs["surface-deploy"];
    expect(d.environment).toBe("surface-deploy");
    expect(text("surface-deploy")).not.toContain("CLOUDFLARE_SETUP_TOKEN");
    expect(text("surface-deploy")).not.toContain("bunx");
    const runs = d.steps.map((s) => s.run ?? "");
    expect(runs).toContain("bun install --frozen-lockfile --ignore-scripts");
    expect(d.steps.find((s) => s.run === "bun install --frozen-lockfile --ignore-scripts")!["working-directory"]).toBe("surface/deploy/wrangler");
    expect(runs.findIndex((r) => r.includes("deploy-box.ts open"))).toBeGreaterThan(runs.indexOf("bun install --frozen-lockfile --ignore-scripts"));
    expect(d.needs).toEqual(["surface-mint"]);
    expect(Object.keys(wf.jobs["surface-deploy-key"].steps.at(-1)!.env!)).toEqual(["SURFACE_DEPLOY_BOX_SECRET"]);
    expect(installs("surface-deploy-key")).toBe(false);
    const lock = readFileSync(join(import.meta.dir, "wrangler", "bun.lock"), "utf8");
    const pkg = JSON.parse(readFileSync(join(import.meta.dir, "wrangler", "package.json"), "utf8"));
    expect(pkg.devDependencies).toEqual({ wrangler: "4.156.2" });
    expect(lock).toContain('"wrangler@4.156.2"');
  });
  test("the cleanup job runs always, after the deploy, and reads only the mint job's outputs", () => {
    const c = wf.jobs["surface-cleanup"];
    expect(c.if).toMatch(/^always\(\)/);
    expect(c.needs).toEqual(["surface-mint", "surface-deploy"]);
    expect(text("surface-cleanup")).not.toMatch(/needs\.surface-deploy\.outputs|download-artifact/);
    const runs = c.steps.map((s) => s.run ?? "").join("\n");
    expect(runs.indexOf("revoke pages")).toBeLessThan(runs.indexOf("smoke.ts"));
    expect(runs).toContain("check-deployed");
  });
  test("fix 3: the mint job reads Access back before it mints; fix 8: the Worker's route matches a query string", () => {
    const runs = wf.jobs["surface-mint"].steps.map((s) => s.run ?? "");
    const verify = runs.findIndex((r) => r.includes("setup.ts verify --before-deploy"));
    expect(verify).toBeGreaterThan(runs.findIndex((r) => r.includes("setup.ts setup")));
    expect(verify).toBeLessThan(runs.findIndex((r) => r.includes("mint deploy")));
    const deploy = wf.jobs["surface-deploy"].steps.map((s) => s.run ?? "").join("\n");
    expect(deploy).toContain('--route "$SURFACE_HOSTNAME/snapshot*"');
    expect(deploy).not.toMatch(/--route "\$SURFACE_HOSTNAME\/snapshot"(?!\*)/);
  });
});

describe("the smoke test's checks", () => {
  const AUD = "aud-of-this-app";
  const login = (kid = AUD, host = TEAM) => `${host}/cdn-cgi/access/login/${HOST}?kid=${kid}&redirect_url=%2F`;
  const reply = (status: number, headers: Record<string, string> = {}, body = "") => async () => new Response(body, { status, headers });
  const verdict = async (r: ReturnType<typeof reply>) => anonymous(r, `https://${HOST}/`, TEAM, AUD);
  test("fix 2: only a 302 to this team's login for this application's audience, or Access's own 403, passes", async () => {
    expect((await verdict(reply(302, { location: login() }))).ok).toBe(true);
    expect((await verdict(reply(403, { "cf-access-domain": "example-team.cloudflareaccess.com" }))).ok).toBe(true);
    expect((await verdict(reply(403, { "cf-access-domain": HOST }))).ok).toBe(true);
    expect((await verdict(reply(403, { "content-type": "text/html" }, `<html><a href="${TEAM}/cdn-cgi/access/logout">Forbidden</a></html>`))).ok).toBe(true);
    const fails: [string, ReturnType<typeof reply>, RegExp][] = [
      ["another application's login", reply(302, { location: login("another-aud") }), /another application/],
      ["no audience", reply(302, { location: `${TEAM}/cdn-cgi/access/login/${HOST}` }), /another application/],
      ["this team, not its login", reply(302, { location: `${TEAM}/somewhere` }), /not to its Access login/],
      ["another team", reply(302, { location: login(AUD, "https://other-team.cloudflareaccess.com") }), /other than this team's Access/],
      ["elsewhere", reply(302, { location: "https://elsewhere.example/" }), /other than this team's Access/],
      ["a 301 to the login", reply(301, { location: login() }), /^301$/],
      ["a 307 to the login", reply(307, { location: login() }), /^307$/],
      ["the Worker's 403", reply(403, { "content-type": "application/json" }, JSON.stringify({ error: "not the owner" })), /not one Access served/],
      ["a JSON 403 naming the team", reply(403, {}, JSON.stringify({ error: `${TEAM}/cdn-cgi/access/x` })), /not one Access served/],
      ["Pages' 403", reply(403, { "content-type": "text/html" }, "<html>Forbidden</html>"), /not one Access served/],
      ["a bare 403", reply(403), /not one Access served/],
      ["another domain's Access header", reply(403, { "cf-access-domain": "other-team.cloudflareaccess.com" }), /not one Access served/],
      ["a 404", reply(404), /^404$/],
      ["a 500", reply(500), /^500$/],
      ["a 503", reply(503), /^503$/],
      ["a 200", reply(200, {}, "<html>"), /served without Access/],
      ["no answer", async () => Promise.reject(new Error("dns")), /no answer/],
    ];
    for (const [name, r, why] of fails) {
      const v = await verdict(r);
      expect([name, v.ok, v.what]).toEqual([name, false, expect.stringMatching(why)]);
    }
    // Only no answer and a 5xx are tried again (a certificate still coming).
    expect((await verdict(reply(503))).retry).toBe(true);
    expect((await verdict(reply(403))).retry).toBeUndefined();
    expect(accessServed403(new Headers(), "", TEAM, `https://${HOST}/`)).toBe(false);
  });
  test("workers.dev: no answer or Cloudflare's own page passes; the Worker's JSON fails", async () => {
    expect((await notTheWorker(async () => Promise.reject(new Error("dns")), "https://w/")).ok).toBe(true);
    expect((await notTheWorker(reply(404, { "content-type": "text/html" }, "<html>nothing here</html>"), "https://w/")).ok).toBe(true);
    expect((await notTheWorker(reply(503, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }, JSON.stringify({ error: "x" })), "https://w/")).ok).toBe(false);
  });
  test("every hostname at / and /snapshot, and the digest on the custom one", () => {
    expect(urlsFor([HOST, "p.pages.dev"], HOST)).toEqual([`https://${HOST}/`, `https://${HOST}/snapshot`, `https://${HOST}/snapshot/digest`, "https://p.pages.dev/", "https://p.pages.dev/snapshot"]);
  });
  test("the whole smoke, against the API in memory: passes with Access's answers everywhere; one Worker 403 fails it", async () => {
    const { f, cf, r } = await made();
    const site = (bad?: string) => async (url: string) => {
      const u = new URL(url);
      if (u.host.endsWith(".workers.dev")) throw new Error("no such host");
      if (bad && url === bad) return new Response(JSON.stringify({ error: "not the owner" }), { status: 403 });
      return new Response("", { status: 302, headers: { location: `${TEAM}/cdn-cgi/access/login/${u.host}?kid=${r.aud}` } });
    };
    const gh = { repo: "o/r", token: "t" };
    const ghRules = JSON.stringify([{ type: "required_status_checks", parameters: { required_status_checks: ["pytest", "bun", "pr"].map((context) => ({ context, integration_id: 15368 })) } }]);
    const both = (s: ReturnType<typeof site>) => async (url: string, i: RequestInit) => (url.startsWith("https://api.github.com/") ? new Response(ghRules) : s(url));
    expect(await smoke(cf, { host: HOST, owner: OWNER, aud: r.aud }, both(site()), gh, quiet().log, 0)).toEqual([]);
    const p = await smoke(cf, { host: HOST, owner: OWNER, aud: r.aud }, both(site(`https://${HOST}/snapshot`)), gh, quiet().log, 0);
    expect(p).toEqual([`anonymous https://${HOST}/snapshot: 403, but not one Access served (the Worker's or Pages' own)`]);
    f.state.scriptSubdomain.previews_enabled = true;
    expect(await smoke(cf, { host: HOST, owner: OWNER, aud: r.aud }, both(site()), gh, quiet().log, 0)).toEqual(["the Worker's preview URLs are on"]);
    expect(await smoke(cf, { host: HOST, owner: OWNER, aud: "" }, both(site()), gh, quiet().log, 0)).toEqual(["SURFACE_AUD is not set (the setup's audience tag)"]);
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
