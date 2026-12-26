// keeper.sh's piece D commands (card, check, replay, connector) reach the right routes on
// Cain's link with the link's key: keeper.sh run for real against a fake link.
import { describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const KEEPER = join(import.meta.dir, "../rootfs/opt/cain/keeper.sh");
const ready = !!Bun.which("bash") && !!Bun.which("jq") && !!Bun.which("curl");
const TOKEN = "not-a-real-token.for-the-keeper-test";

describe("keeper.sh against a fake link", () => {
  test.skipIf(!ready)("card, check, replay, connector and ship reach /look, /check, /replay, /connector and /ship, keyed", async () => {
    const dir = mkdtempSync(join(tmpdir(), "keeper-"));
    writeFileSync(join(dir, ".env"), `DISCORD_BOT_TOKEN=${TOKEN}\n`);
    writeFileSync(join(dir, "access.json"), JSON.stringify({ dmPolicy: "allowlist", allowFrom: ["4242"], groups: {} }));
    const key = createHmac("sha256", TOKEN).update("harness-relay-v1").digest("hex");
    const seen: { path: string; keyed: boolean; body: any }[] = [];
    const server = Bun.serve({ port: 0, async fetch(req) {
      const raw = await req.text();
      let body: any;
      try { body = JSON.parse(raw); } catch { body = { not_json: raw }; }   // shown in the diff, never thrown
      seen.push({ path: new URL(req.url).pathname, keyed: req.headers.get("x-harness-key") === key, body });
      return Response.json({ status: "ok" });
    } });
    const env = { ...process.env, CAIN_LINK: `http://127.0.0.1:${server.port}`, CAIN_DISCORD_DIR: dir };
    // Spawned without blocking: the fake link answers from this same process.
    const keeper = async (...args: string[]) => {
      const p = Bun.spawn(["bash", KEEPER, ...args], { env, stdout: "pipe", stderr: "pipe" });
      const out = (await new Response(p.stdout).text()).trim();
      return { code: await p.exited, out };
    };
    try {
      expect(await keeper("card", "1234567890123456789")).toEqual({ code: 0, out: '{"status":"ok"}' });
      await keeper("check", "--reply-to", "1234567890123456789", "Tap Undo if it's wrong.");
      await keeper("check", "--edit", "99999999999999999", "Fixed.");
      await keeper("replay");
      await keeper("replay", "30");
      await keeper("connector", "--item", "P41", "Installing Harness 0.22.0");
      await keeper("show", "17", "--item", "none");
      // The Ship card (0.11.0): --review goes through to /ship; left out, there's none.
      const pr = "https://github.com/HyndeSyte/harness/pull/64", head = "a".repeat(40);
      await keeper("ship", "--item", "P64", "--pr", pr, "--head", head, "--review", "2026-11-14-ship-cards", "Stop stays in reach.");
      await keeper("ship", "--item", "P64", "--pr", pr, "--head", head, "Stop stays in reach.");
      expect(seen).toEqual([
        { path: "/look", keyed: true, body: { m: "1234567890123456789" } },
        { path: "/check", keyed: true, body: { text: "Tap Undo if it's wrong.", reply_to: "1234567890123456789" } },
        { path: "/check", keyed: true, body: { text: "Fixed.", edit: "99999999999999999" } },
        { path: "/replay", keyed: true, body: { days: 14 } },
        { path: "/replay", keyed: true, body: { days: 30 } },
        { path: "/connector", keyed: true, body: { item: "P41", text: "Installing Harness 0.22.0" } },
        { path: "/show", keyed: true, body: { item: "none", id: 17 } },
        { path: "/ship", keyed: true, body: { item: "P64", text: "Stop stays in reach.", pr, head, review: "2026-11-14-ship-cards" } },
        { path: "/ship", keyed: true, body: { item: "P64", text: "Stop stays in reach.", pr, head } },
      ]);
      expect(await keeper("ship", "--item", "P64", "--review")).toMatchObject({ code: 2 });   // a flag needs its value
      expect(await keeper("check", "--edit")).toMatchObject({ code: 2 }); // a flag needs its value
    } finally { server.stop(true); }
  }, 30_000);

  test.skipIf(!Bun.which("bash"))("selftest runs the message gate's reply hook on its own, with no key and no link", async () => {
    const hooks = join(import.meta.dir, "../rootfs/opt/cain/hooks");
    const p = Bun.spawn(["bash", KEEPER, "selftest"], { stdout: "pipe", stderr: "pipe",
      env: { ...process.env, CAIN_HOOKS: hooks, CAIN_SETTINGS: join(import.meta.dir, "../rootfs/opt/cain/legacy/settings.json"),
        CAIN_DISCORD_DIR: join(tmpdir(), "no-discord-here"), CAIN_MODE_FILE: join(tmpdir(), "no-mode-here") } });
    const out = JSON.parse((await new Response(p.stdout).text()).trim());
    expect(await p.exited).toBe(0);
    expect(out).toMatchObject({ status: "ok", said: expect.stringContaining("passed its self-test") });
  }, 60_000);

  test("its link is the local one unless a test moves it, and card goes to /look (the link's /card is the specialist's)", async () => {
    const text = await Bun.file(KEEPER).text();
    expect(text).toContain('link="${CAIN_LINK:-http://127.0.0.1:8097}"');
    expect(text).toContain('card) url="$link/look"; ctx=harness-relay-v1 ;;');
    expect(text).toContain('dir="${CAIN_DISCORD_DIR:-/data/.claude/channels/discord}"');
  });

  test("ship takes --review and sends it as review, only when given (read here too, for where jq is missing)", async () => {
    const text = (await Bun.file(KEEPER).text()).replace(/\r\n/g, "\n");
    expect(text).toContain("--item|--question|--reply-to|--pr|--head|--edit|--review)");
    expect(text).toContain('--review) review="$2" ;;');
    expect(text).toMatch(/ship\)\s+body=\$\(jq -nc [^\n]*--arg v "\$review" \\\n\s+"\$meta"' \+ \{text: \$t, pr: \$p, head: \$h\} \+ opt\("review"; \$v\)'\) ;;/);
    expect(text).toContain("keeper.sh ship --item P41 --pr <pull request url> --head <full sha> [--review <review id>]");
  });

  test.skipIf(!ready)("handover passes the message it rests on, and no command prints usage, handing nothing over", async () => {
    const dir = mkdtempSync(join(tmpdir(), "keeper-"));
    writeFileSync(join(dir, ".env"), `DISCORD_BOT_TOKEN=${TOKEN}\n`);
    writeFileSync(join(dir, "access.json"), JSON.stringify({ dmPolicy: "allowlist", allowFrom: ["4242"], groups: {} }));
    const key = createHmac("sha256", TOKEN).update("harness-handover-v1").digest("hex");
    const seen: { path: string; keyed: boolean; body: any }[] = [];
    const server = Bun.serve({ port: 0, async fetch(req) {
      seen.push({ path: new URL(req.url).pathname, keyed: req.headers.get("x-harness-key") === key, body: JSON.parse(await req.text()) });
      return Response.json({ status: "card" });
    } });
    const env = { ...process.env, CAIN_HARNESS: `http://127.0.0.1:${server.port}`, CAIN_KEEPER_TEST: "1", CAIN_DISCORD_DIR: dir };
    const keeper = async (...args: string[]) => {
      const p = Bun.spawn(["bash", KEEPER, ...args], { env, stdout: "pipe", stderr: "pipe" });
      const out = (await new Response(p.stdout).text()).trim();
      const err = (await new Response(p.stderr).text()).trim();
      return { code: await p.exited, out, err };
    };
    try {
      await keeper("handover", "--message", "1439000000000000002", "Wednesday drop-off at 8:15 from now on");
      await keeper("handover", "Dentist Thu Nov 12 2 PM, from the office's email");
      await keeper("handover");
      expect(seen).toEqual([
        { path: "/handover", keyed: true, body: { suggestion: "Wednesday drop-off at 8:15 from now on", paired: "4242", message: "1439000000000000002" } },
        { path: "/handover", keyed: true, body: { suggestion: "Dentist Thu Nov 12 2 PM, from the office's email", paired: "4242" } },
        { path: "/handover", keyed: true, body: { suggestion: "", paired: "4242" } },
      ]);
      const none = await keeper();
      expect(none.code).toBe(2);
      expect(none.out).toContain("keeper.sh handover [--message <id>] [--change <json>] [--undo <last|message id>]");
      expect(await keeper("handover", "--message")).toMatchObject({ code: 2 });          // a flag needs its value
      expect(await keeper("handover", "--message", "P31")).toMatchObject({ code: 2 });   // digits only
      expect(seen.length).toBe(3);                                                        // none of those handed over
      // Cain's answer to a question the specialist sent him: a note on the same message.
      await keeper("handover", "--message", "1439000000000000002", "It's the 8:00 drop-off, on his Gmail");
      expect(seen[3]).toEqual({ path: "/handover", keyed: true,
        body: { suggestion: "It's the 8:00 drop-off, on his Gmail", paired: "4242", message: "1439000000000000002" } });
      // The override is in use only with the test flag, and says so.
      expect((await keeper("handover", "--message", "1439000000000000002")).err).toContain("test override in use");
      expect(seen.length).toBe(5);
      // 0.29.0: the change Cain built from his words goes over as JSON, and an undo by his words names what to undo.
      const built = { changes: [{ calendar: "gmail", op: "add", title: "Dentist", dates: "", start: "2026-11-12T14:00:00-05:00",
                                  end: "2026-11-12T15:00:00-05:00", days: "", until: "", location: "" }] };
      await keeper("handover", "--message", "1439000000000000002", "--change", JSON.stringify(built));
      expect(seen[5]).toEqual({ path: "/handover", keyed: true,
        body: { suggestion: "", paired: "4242", message: "1439000000000000002", change: built } });
      await keeper("handover", "--message", "1439000000000000003", "--undo", "last");
      await keeper("handover", "--undo", "1439000000000000002", "--message", "1439000000000000003");
      expect(seen.slice(6).map((x) => x.body)).toEqual([
        { suggestion: "", paired: "4242", message: "1439000000000000003", undo: "last" },
        { suggestion: "", paired: "4242", message: "1439000000000000003", undo: "1439000000000000002" }]);
      // An undo names his message asking for it, and never rides with a change.
      const bare = await keeper("handover", "--undo", "last");
      expect(bare.code).toBe(2);
      expect(bare.out).toContain("--undo needs --message");
      const both = await keeper("handover", "--message", "1439000000000000003", "--undo", "last",
                                "--change", JSON.stringify(built));
      expect(both.code).toBe(2);
      expect(both.out).toContain("separate handovers");
      expect(await keeper("handover", "--change", "not json")).toMatchObject({ code: 2 });
      expect(await keeper("handover", "--change", "[1,2]")).toMatchObject({ code: 2 });
      expect(await keeper("handover", "--change", "{}")).toMatchObject({ code: 2 });     // no changes list
      expect(await keeper("handover", "--undo", "that one")).toMatchObject({ code: 2 });
      expect(await keeper("handover", "--undo")).toMatchObject({ code: 2 });
      expect(seen.length).toBe(8);                                                        // none of those handed over
    } finally { server.stop(true); }
  }, 30_000);

  test.skipIf(!ready)("waiting lists the requests waiting on his tap, and expire names exactly one, keyed (0.27.3)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "keeper-"));
    writeFileSync(join(dir, ".env"), `DISCORD_BOT_TOKEN=${TOKEN}\n`);
    writeFileSync(join(dir, "access.json"), JSON.stringify({ dmPolicy: "allowlist", allowFrom: ["4242"], groups: {} }));
    const key = createHmac("sha256", TOKEN).update("harness-handover-v1").digest("hex");
    const seen: { path: string; keyed: boolean; body: any }[] = [];
    const server = Bun.serve({ port: 0, async fetch(req) {
      seen.push({ path: new URL(req.url).pathname, keyed: req.headers.get("x-harness-key") === key, body: JSON.parse(await req.text()) });
      return Response.json({ status: "ok", waiting: [] });
    } });
    const env = { ...process.env, CAIN_HARNESS: `http://127.0.0.1:${server.port}`, CAIN_KEEPER_TEST: "1", CAIN_DISCORD_DIR: dir };
    const keeper = async (...args: string[]) => {
      const p = Bun.spawn(["bash", KEEPER, ...args], { env, stdout: "pipe", stderr: "pipe" });
      const out = (await new Response(p.stdout).text()).trim();
      return { code: await p.exited, out };
    };
    const id = "0f1e2d3c-4b5a-4697-8877-665544332211";
    const rev = "0123456789ab";
    try {
      expect(await keeper("waiting")).toMatchObject({ code: 0 });
      expect(await keeper("waiting", "expire", id, rev)).toMatchObject({ code: 0 });
      expect(seen).toEqual([
        { path: "/waiting", keyed: true, body: {} },
        { path: "/waiting", keyed: true, body: { state: "expire", expire: id, revision: rev } },
      ]);
      // Nothing goes out for an id that isn't one, a missing id or revision, a revision that isn't one, two ids,
      // or another word (review round 1 of pull request 185: the revision binds it to the listing).
      expect(await keeper("waiting", "expire")).toMatchObject({ code: 2 });
      expect(await keeper("waiting", "expire", id)).toMatchObject({ code: 2 });
      expect(await keeper("waiting", "expire", "P31", rev)).toMatchObject({ code: 2 });
      expect(await keeper("waiting", "expire", id, "XYZ")).toMatchObject({ code: 2 });
      expect(await keeper("waiting", "expire", id, rev + "0")).toMatchObject({ code: 2 });
      expect(await keeper("waiting", "expire", id, id)).toMatchObject({ code: 2 });
      expect(await keeper("waiting", "expire", id, rev, rev)).toMatchObject({ code: 2 });
      expect(await keeper("waiting", "clear")).toMatchObject({ code: 2 });
      expect(seen.length).toBe(2);
    } finally { server.stop(true); }
  }, 30_000);

  test.skipIf(!Bun.which("bash"))("help: the waiting entries come after the whole meanings entry, never inside digest or meanings (0.27.3)", async () => {
    const p = Bun.spawn(["bash", KEEPER, "help"], { stdout: "pipe", stderr: "pipe" });
    const lines = (await new Response(p.stdout).text()).split("\n");
    await p.exited;
    const at = (start: string) => lines.findIndex((l) => l.startsWith(`  keeper.sh ${start}`));
    const digest = at("digest "), meanings = at("meanings "), waiting = at("waiting "), expire = at("waiting expire ");
    const places = at("places ");
    expect([digest, meanings, waiting, expire, places].every((i) => i >= 0)).toBe(true);
    // digest is one line, then meanings and every line of it, then waiting and expire, then places.
    expect(meanings).toBe(digest + 1);
    expect(lines[waiting - 1]).toContain("or a JSON list of {kind, meaning, said_on}");
    expect(digest < meanings && meanings < waiting && waiting < expire && expire < places).toBe(true);
    for (let i = meanings + 1; i < waiting; i++) expect(lines[i]).toMatch(/^ {39}\S/);   // meanings' own lines
    for (let i = expire + 1; i < places; i++) expect(lines[i]).toMatch(/^ {39}\S/);      // expire's own lines
    expect(lines.slice(waiting, places).join(" ")).toContain("refused for card up, card on its way, held");
  }, 30_000);

  test.skipIf(!ready)("fastpath starts a smoke run, names it, or turns off; no pass or fail record is sent", async () => {
    const dir = mkdtempSync(join(tmpdir(), "keeper-"));
    writeFileSync(join(dir, ".env"), `DISCORD_BOT_TOKEN=${TOKEN}\n`);
    writeFileSync(join(dir, "access.json"), JSON.stringify({ dmPolicy: "allowlist", allowFrom: ["4242"], groups: {} }));
    const record = { gmail: { add: "pass", move: "pass", remove: "pass", undo: "pass", stale: "pass" },
                     family: { add: "pass", move: "pass", remove: "pass", undo: "pass", stale: "pass" },
                     series: "pass", late_landing: "pass", listing_lag_seconds: 12 };
    writeFileSync(join(dir, "result.json"), JSON.stringify(record));
    const key = createHmac("sha256", TOKEN).update("harness-handover-v1").digest("hex");
    const seen: { path: string; keyed: boolean; body: any }[] = [];
    const server = Bun.serve({ port: 0, async fetch(req) {
      seen.push({ path: new URL(req.url).pathname, keyed: req.headers.get("x-harness-key") === key, body: JSON.parse(await req.text()) });
      return Response.json({ status: "ok", run: "a1b2c3d4e5f6" });
    } });
    const env = { ...process.env, CAIN_HARNESS: `http://127.0.0.1:${server.port}`, CAIN_KEEPER_TEST: "1", CAIN_DISCORD_DIR: dir };
    const keeper = async (...args: string[]) => {
      const p = Bun.spawn(["bash", KEEPER, ...args], { env, stdout: "pipe", stderr: "pipe" });
      const out = (await new Response(p.stdout).text()).trim();
      return { code: await p.exited, out };
    };
    try {
      expect(await keeper("fastpath")).toMatchObject({ code: 2 });             // smoke-start, on or off
      expect(await keeper("fastpath", "on")).toMatchObject({ code: 2 });       // on names the run
      expect(await keeper("fastpath", "on", "it all worked")).toMatchObject({ code: 2 });   // words aren't a run
      expect(await keeper("fastpath", "on", join(dir, "result.json"))).toMatchObject({ code: 2 });   // nor a record
      expect(await keeper("fastpath", "maybe")).toMatchObject({ code: 2 });
      expect(seen.length).toBe(0);
      expect((await keeper("fastpath", "smoke-start")).out).toContain("a1b2c3d4e5f6");   // the specialist's id
      await keeper("fastpath", "on", "a1b2c3d4e5f6");                          // the specialist judges it
      await keeper("fastpath", "off");
      expect(seen).toEqual([
        { path: "/fastpath", keyed: true, body: { state: "smoke-start" } },
        { path: "/fastpath", keyed: true, body: { state: "on", run: "a1b2c3d4e5f6" } },
        { path: "/fastpath", keyed: true, body: { state: "off" } },
      ]);
      const usage = (await keeper("help")).out;
      expect(usage).toContain("keeper.sh fastpath smoke-start");
      expect(usage).toContain("keeper.sh fastpath on <run id>");
    } finally { server.stop(true); }
  }, 30_000);

  test.skipIf(!ready)("fastpath gate-open names one calendar, and migrate-check sends a ledger path or none", async () => {
    const dir = mkdtempSync(join(tmpdir(), "keeper-"));
    writeFileSync(join(dir, ".env"), `DISCORD_BOT_TOKEN=${TOKEN}\n`);
    writeFileSync(join(dir, "access.json"), JSON.stringify({ dmPolicy: "allowlist", allowFrom: ["4242"], groups: {} }));
    const key = createHmac("sha256", TOKEN).update("harness-handover-v1").digest("hex");
    const seen: { path: string; keyed: boolean; body: any }[] = [];
    const server = Bun.serve({ port: 0, async fetch(req) {
      seen.push({ path: new URL(req.url).pathname, keyed: req.headers.get("x-harness-key") === key, body: JSON.parse(await req.text()) });
      return Response.json({ status: "ok", result: { schema: 2, open_turn_on_cards: 0 } });
    } });
    const env = { ...process.env, CAIN_HARNESS: `http://127.0.0.1:${server.port}`, CAIN_KEEPER_TEST: "1", CAIN_DISCORD_DIR: dir,
                  CAIN_MARKERS: mkdtempSync(join(tmpdir(), "markers-")) };
    const keeper = async (...args: string[]) => {
      const p = Bun.spawn(["bash", KEEPER, ...args], { env, stdout: "pipe", stderr: "pipe" });
      const out = (await new Response(p.stdout).text()).trim();
      return { code: await p.exited, out };
    };
    try {
      expect(await keeper("fastpath", "gate-open")).toMatchObject({ code: 2 });            // names a calendar
      expect(await keeper("fastpath", "gate-open", "outlook")).toMatchObject({ code: 2 }); // gmail or family only
      expect(await keeper("fastpath", "migrate-check", "data/harness.sqlite")).toMatchObject({ code: 2 });   // absolute
      expect(await keeper("fastpath", "migrate-check", "/data/x;rm")).toMatchObject({ code: 2 });            // plain characters
      expect(seen.length).toBe(0);
      await keeper("fastpath", "gate-open", "family");
      await keeper("fastpath", "migrate-check");
      expect((await keeper("fastpath", "migrate-check", "/backup/harness-copy.sqlite")).out).toContain("open_turn_on_cards");
      expect(seen).toEqual([
        { path: "/fastpath", keyed: true, body: { state: "gate-open", calendar: "family" } },
        { path: "/fastpath", keyed: true, body: { state: "migrate-check" } },
        { path: "/fastpath", keyed: true, body: { state: "migrate-check", path: "/backup/harness-copy.sqlite" } },
      ]);
      const usage = (await keeper("help")).out;
      expect(usage).toContain("keeper.sh fastpath gate-open <gmail|family>");
      expect(usage).toContain("keeper.sh fastpath migrate-check [path]");
    } finally { server.stop(true); }
  }, 30_000);

  test.skipIf(!ready)("smoke-step opens one step of a run, handover --smoke names the run, and migrate-check writes its marker", async () => {
    const dir = mkdtempSync(join(tmpdir(), "keeper-"));
    const markers = mkdtempSync(join(tmpdir(), "markers-"));
    writeFileSync(join(dir, ".env"), `DISCORD_BOT_TOKEN=${TOKEN}\n`);
    writeFileSync(join(dir, "access.json"), JSON.stringify({ dmPolicy: "allowlist", allowFrom: ["4242"], groups: {} }));
    const key = createHmac("sha256", TOKEN).update("harness-handover-v1").digest("hex");
    const seen: { path: string; keyed: boolean; body: any }[] = [];
    let answer: any = { status: "ok", result: { ok: true, build: "b1", checksum: "c".repeat(64), open_turn_on_cards: 0 } };
    const server = Bun.serve({ port: 0, async fetch(req) {
      seen.push({ path: new URL(req.url).pathname, keyed: req.headers.get("x-harness-key") === key, body: JSON.parse(await req.text()) });
      return Response.json(answer);
    } });
    const env = { ...process.env, CAIN_HARNESS: `http://127.0.0.1:${server.port}`, CAIN_KEEPER_TEST: "1",
                  CAIN_DISCORD_DIR: dir, CAIN_MARKERS: markers };
    const keeper = async (...args: string[]) => {
      const p = Bun.spawn(["bash", KEEPER, ...args], { env, stdout: "pipe", stderr: "pipe" });
      const out = (await new Response(p.stdout).text()).trim();
      return { code: await p.exited, out };
    };
    try {
      expect(await keeper("fastpath", "smoke-step")).toMatchObject({ code: 2 });                          // names the run
      expect(await keeper("fastpath", "smoke-step", "a1b2c3d4e5f6")).toMatchObject({ code: 2 });          // and the step
      expect(await keeper("fastpath", "smoke-step", "a1b2c3d4e5f6", "Gmail Add")).toMatchObject({ code: 2 });   // a slug
      expect(await keeper("fastpath", "smoke-step", "not-a-run", "gmail-add")).toMatchObject({ code: 2 });
      expect(await keeper("handover", "--message", "1439000000000000002", "--smoke")).toMatchObject({ code: 2 });
      expect(await keeper("handover", "--message", "1439000000000000002", "--smoke", "P31")).toMatchObject({ code: 2 });
      // Tenth round: an ordinary step needs its script; a conformance step takes none.
      expect(await keeper("fastpath", "smoke-step", "a1b2c3d4e5f6", "gmail-add")).toMatchObject({ code: 2 });
      expect(await keeper("fastpath", "smoke-step", "a1b2c3d4e5f6", "gmail-add", "outlook", "add", "2026-11-17", "Piano", "13:00-14:00")).toMatchObject({ code: 2 });
      expect(await keeper("fastpath", "smoke-step", "a1b2c3d4e5f6", "gmail-add", "gmail", "add", "Nov 17", "Piano")).toMatchObject({ code: 2 });
      expect(await keeper("fastpath", "smoke-step", "a1b2c3d4e5f6", "gmail-add", "gmail", "add", "2026-11-17", "Piano", "1pm")).toMatchObject({ code: 2 });
      expect(await keeper("fastpath", "smoke-step", "a1b2c3d4e5f6", "conformance-family", "gmail")).toMatchObject({ code: 2 });
      expect(await keeper("fastpath", "migrate-check", "--candidate")).toMatchObject({ code: 2 });
      expect(await keeper("fastpath", "migrate-check", "--candidate", "relative/tree")).toMatchObject({ code: 2 });
      expect(await keeper("fastpath", "migrate-check", "/data/harness.sqlite", "/extra")).toMatchObject({ code: 2 });
      expect(await keeper("fastpath", "migrate-override", "now")).toMatchObject({ code: 2 });
      // Twelfth round: a restore names the backup's schema version and build, nothing else.
      expect(await keeper("fastpath", "migrate-restore")).toMatchObject({ code: 2 });
      expect(await keeper("fastpath", "migrate-restore", "one", "b1234")).toMatchObject({ code: 2 });
      expect(await keeper("fastpath", "migrate-restore", "1", "b 1")).toMatchObject({ code: 2 });
      expect(await keeper("fastpath", "migrate-restore", "1", "b1234", "now")).toMatchObject({ code: 2 });
      // Thirteenth round: migrate-clock takes nothing more.
      expect(await keeper("fastpath", "migrate-clock", "now")).toMatchObject({ code: 2 });
      expect(await keeper("fastpath", "invite-test", "now")).toMatchObject({ code: 2 });
      expect(seen.length).toBe(0);
      await keeper("fastpath", "smoke-step", "a1b2c3d4e5f6", "gmail-add", "gmail", "add", "2026-11-17", "Piano lesson", "13:00-14:00");
      await keeper("fastpath", "smoke-step", "a1b2c3d4e5f6", "family-remove", "family", "remove", "2026-11-18", "Swim");
      await keeper("handover", "--message", "1439000000000000002", "--smoke", "a1b2c3d4e5f6");
      await keeper("fastpath", "smoke-step", "a1b2c3d4e5f6", "conformance-family");
      expect(seen).toEqual([
        { path: "/fastpath", keyed: true, body: { state: "smoke-step", run: "a1b2c3d4e5f6", step: "gmail-add",
          script: { calendar: "gmail", kind: "add", day: "2026-11-17", title: "Piano lesson", times: "13:00-14:00" } } },
        { path: "/fastpath", keyed: true, body: { state: "smoke-step", run: "a1b2c3d4e5f6", step: "family-remove",
          script: { calendar: "family", kind: "remove", day: "2026-11-18", title: "Swim" } } },
        { path: "/handover", keyed: true, body: { suggestion: "", paired: "4242", message: "1439000000000000002", smoke_run: "a1b2c3d4e5f6" } },
        { path: "/fastpath", keyed: true, body: { state: "smoke-step", run: "a1b2c3d4e5f6", step: "conformance-family" } },
      ]);
      const marker = join(markers, "harness-migrate-check.json");
      expect(existsSync(marker)).toBe(false);                     // only migrate-check writes it
      await keeper("fastpath", "migrate-check");
      const ok = JSON.parse(readFileSync(marker, "utf8"));
      expect(ok).toMatchObject({ ok: true, status: "ok", build: "b1", checksum: "c".repeat(64) });
      expect(Date.now() - Date.parse(ok.at)).toBeLessThan(60_000);
      seen.length = 0;
      answer = { status: "ok", result: { ok: true, build: "b2", checksum: "d".repeat(64), candidate: "/tmp/next/harness" } };
      await keeper("fastpath", "migrate-check", "--candidate", "/tmp/next/harness");
      await keeper("fastpath", "migrate-check", "/backup/copy.sqlite", "--candidate", "/opt/next/harness");
      await keeper("fastpath", "migrate-override");
      await keeper("fastpath", "migrate-restore", "1", "b1234abcd");
      await keeper("fastpath", "migrate-clock");
      await keeper("fastpath", "invite-test");
      expect(seen).toEqual([
        { path: "/fastpath", keyed: true, body: { state: "migrate-check", candidate: "/tmp/next/harness" } },
        { path: "/fastpath", keyed: true, body: { state: "migrate-check", path: "/backup/copy.sqlite", candidate: "/opt/next/harness" } },
        { path: "/fastpath", keyed: true, body: { state: "migrate-override" } },
        { path: "/fastpath", keyed: true, body: { state: "migrate-restore", restore: "1 b1234abcd" } },
        { path: "/fastpath", keyed: true, body: { state: "migrate-clock" } },
        { path: "/fastpath", keyed: true, body: { state: "invite-test" } },
      ]);
      expect(JSON.parse(readFileSync(marker, "utf8"))).toMatchObject({ ok: true, build: "b2", candidate: "/tmp/next/harness" });
      answer = { status: "refused", said: "The dry run failed.", result: { ok: false } };
      await keeper("fastpath", "migrate-check");                  // a failed one replaces the pass
      expect(JSON.parse(readFileSync(marker, "utf8"))).toMatchObject({ ok: false, status: "refused" });
      const usage = (await keeper("help")).out;
      expect(usage).toContain("keeper.sh fastpath smoke-step <run id> <step> <gmail|family> <add|move|remove> <YYYY-MM-DD> <title> [HH:MM-HH:MM]");
      expect(usage).toContain("keeper.sh fastpath migrate-check [path] [--candidate <path>]");
      expect(usage).toContain("keeper.sh fastpath migrate-override");
      expect(usage).toContain("keeper.sh fastpath migrate-restore <schema> <build>");
      expect(usage).toContain("keeper.sh fastpath migrate-clock");
      expect(usage).toContain("keeper.sh fastpath invite-test");
      expect(usage).toContain("harness-migrate-check.json");
    } finally { server.stop(true); }
  }, 30_000);

  // Cain 0.24.2: the marker lives in Cain's own folder (/data/work/markers), since /data is root's and the
  // old folder could never be made. Second round (outside review of pull request 156): the older marker
  // goes before the specialist is asked, one JSON object per run, a pass only on result.ok exactly true,
  // an atomic write, CAIN_MARKERS the only override, and a prior pass that can't be cleared is an error.
  describe("migrate-check's marker", () => {
    const MARKER = "harness-migrate-check.json";
    const PASS = { status: "ok", result: { ok: true, build: "b1", checksum: "c".repeat(64), open_turn_on_cards: 0 } };
    // A fake specialist that answers with raw text (so a malformed answer can be sent), a hook run in
    // its handler, and keeper.sh run against it with its own environment per call.
    const rig = () => {
      const dir = mkdtempSync(join(tmpdir(), "keeper-"));
      writeFileSync(join(dir, ".env"), `DISCORD_BOT_TOKEN=${TOKEN}\n`);
      writeFileSync(join(dir, "access.json"), JSON.stringify({ dmPolicy: "allowlist", allowFrom: ["4242"], groups: {} }));
      const r = { raw: JSON.stringify(PASS), calls: 0, during: () => {} };
      const server = Bun.serve({ port: 0, async fetch(req) {
        await req.text(); r.calls++; r.during();
        return new Response(r.raw, { headers: { "content-type": "application/json" } });
      } });
      const base: Record<string, string | undefined> = { ...process.env, CAIN_HARNESS: `http://127.0.0.1:${server.port}`,
        CAIN_KEEPER_TEST: "1", CAIN_DISCORD_DIR: dir };
      delete base.CAIN_MARKERS;
      const run = async (env: Record<string, string | undefined>, script = KEEPER, ...args: string[]) => {
        const p = Bun.spawn(["bash", script, ...(args.length ? args : ["fastpath", "migrate-check"])], { env, stdout: "pipe", stderr: "pipe" });
        const out = (await new Response(p.stdout).text()).trim();
        return { code: await p.exited, out };
      };
      const one = (out: string) => {                              // exactly one JSON object, one line
        expect(out.split("\n").length).toBe(1);
        const v = JSON.parse(out);
        expect(typeof v === "object" && v !== null && !Array.isArray(v)).toBe(true);
        return v;
      };
      return { r, server, base, run, one, at: (markers: string) => ({ ...base, CAIN_MARKERS: markers }) };
    };
    const read = (f: string) => JSON.parse(readFileSync(f, "utf8"));

    test.skipIf(!ready)("point 5: the default is /data/work/markers with CAIN_MARKERS unset, CAIN_WORK moves nothing", async () => {
      const { server, base, run, one } = rig();
      try {
        // The real script's one default line, run from a copy whose default sits under a temp root, so
        // the real /data/work is never written.
        const text = await Bun.file(KEEPER).text();
        const line = 'markers="${CAIN_MARKERS:-/data/work/markers}"';
        expect(text.split(line).length).toBe(2);
        const root = mkdtempSync(join(tmpdir(), "root-"));
        const copy = join(root, "keeper.sh");
        writeFileSync(copy, text.replace(line, `markers="\${CAIN_MARKERS:-${root}/data/work/markers}"`));
        const work = mkdtempSync(join(tmpdir(), "work-"));
        const env = { ...base, CAIN_WORK: work };
        expect(env.CAIN_MARKERS).toBeUndefined();
        const marker = join(root, "data/work/markers", MARKER);
        const pass = await run(env, copy);
        expect(pass.code).toBe(0);
        expect(one(pass.out)).toMatchObject({ status: "ok", marker: { path: marker, written: true } });
        expect(read(marker)).toMatchObject({ ok: true, status: "ok", build: "b1" });
        expect(existsSync(join(work, "markers"))).toBe(false);   // CAIN_WORK is no override
      } finally { server.stop(true); }
    }, 30_000);

    test.skipIf(!ready)("point 1: the older pass goes before the specialist is asked, so an unreachable link leaves none", async () => {
      const { server, run, one, at } = rig();
      const markers = mkdtempSync(join(tmpdir(), "markers-"));
      const marker = join(markers, MARKER);
      try {
        expect((await run(at(markers))).code).toBe(0);
        expect(read(marker)).toMatchObject({ ok: true });          // a real pass, written by keeper.sh
      } finally { server.stop(true); }
      // The link is gone now (connection refused).
      const gone = await run(at(markers));
      expect(gone.code).not.toBe(0);
      expect(one(gone.out)).toMatchObject({ status: "error" });
      const left = existsSync(marker) ? read(marker) : null;
      expect(left === null || left.ok === false).toBe(true);
      expect(existsSync(marker)).toBe(false);
    }, 30_000);

    test.skipIf(!ready)("point 3: only status ok with result.ok exactly true passes; point 2: a bad answer is one error object", async () => {
      const { r, server, run, one, at } = rig();
      const markers = mkdtempSync(join(tmpdir(), "markers-"));
      const marker = join(markers, MARKER);
      const seedPass = async () => {
        r.raw = JSON.stringify(PASS);
        expect((await run(at(markers))).code).toBe(0);
        expect(read(marker)).toMatchObject({ ok: true });
      };
      try {
        // Empty, malformed and multi-value answers: a failed rehearsal, one error object holding the text, exit 1.
        for (const raw of ["", "{\"status\":\"ok\",", JSON.stringify(PASS) + "\n" + JSON.stringify(PASS), "[" + JSON.stringify(PASS) + "]", "\"ok\""]) {
          await seedPass();
          r.raw = raw;
          const got = await run(at(markers));
          expect(got.code).toBe(1);
          const v = one(got.out);
          expect(v).toMatchObject({ status: "error", answer: raw, marker: { path: marker, written: true } });
          expect(v.said).toContain("not one JSON object");
          expect(read(marker)).toMatchObject({ ok: false, status: "unreadable" });
        }
        // ok given as anything but the boolean true, or a status other than ok: a failed rehearsal.
        for (const answer of [
          { status: "ok", result: { ok: "false", build: "b9" } },
          { status: "ok", result: { ok: "true", build: "b9" } },
          { status: "ok", result: { ok: 1, build: "b9" } },
          { status: "ok", result: { build: "b9" } },
          { status: "ok", result: "ok" },
          { status: "refused", said: "The dry run failed.", result: { ok: true } },
        ]) {
          await seedPass();
          r.raw = JSON.stringify(answer);
          const got = await run(at(markers));
          expect(got.code).toBe(0);
          expect(one(got.out)).toMatchObject({ ...answer, marker: { path: marker, written: true } });
          expect(read(marker)).toMatchObject({ ok: false, status: answer.status });
        }
        await seedPass();
        expect(readdirSync(markers)).toEqual([MARKER]);           // no temp file left behind
      } finally { server.stop(true); }
    }, 60_000);

    test.skipIf(!ready)("point 2: a marker that can't be written is a top-level error, the rehearsal in its own field", async () => {
      const { r, server, run, one, at } = rig();
      // The folder can't be made: it would sit under a file, which stops root too.
      const blocker = join(mkdtempSync(join(tmpdir(), "work-")), "a-file");
      writeFileSync(blocker, "not a folder");
      const stuck = join(blocker, "markers");
      const env = at(stuck);
      try {
        const loud = await run(env);
        expect(loud.code).toBe(1);
        const v = one(loud.out);
        expect(v).toMatchObject({ status: "error", marker: { path: join(stuck, MARKER), written: false }, rehearsal: PASS });
        expect(v.marker.error).toContain("couldn't be made");
        expect(v.said).toContain(join(stuck, MARKER));
        expect(v.said).toContain(v.marker.error);
        // Malformed output and a marker that can't be written: still one object, the bad answer under rehearsal.
        r.raw = "not json at all";
        const both = await run(env);
        expect(both.code).toBe(1);
        const w = one(both.out);
        expect(w).toMatchObject({ status: "error", marker: { path: join(stuck, MARKER), written: false },
                                  rehearsal: { status: "error", answer: "not json at all" } });
        expect(w.said).toContain(join(stuck, MARKER));
      } finally { server.stop(true); }
    }, 30_000);

    test.skipIf(!ready)("point 4: written through a temp file and moved over the marker; a failed move is reported like a failed write", async () => {
      const { r, server, run, one, at } = rig();
      const markers = mkdtempSync(join(tmpdir(), "markers-"));
      const marker = join(markers, MARKER);
      try {
        expect((await run(at(markers))).code).toBe(0);
        expect(readdirSync(markers)).toEqual([MARKER]);
        // While the specialist answers, something takes the marker's place (a folder with something in
        // it), so the move over it fails, for root too.
        r.during = () => mkdirSync(join(marker, "x"), { recursive: true });
        const got = await run(at(markers));
        expect(got.code).toBe(1);
        const v = one(got.out);
        expect(v).toMatchObject({ status: "error", marker: { path: marker, written: false }, rehearsal: PASS });
        expect(v.marker.error).toContain("moving it into place failed");
        expect(v.said).toContain(marker);
        expect(readdirSync(markers)).toEqual([MARKER]);           // the temp file is cleaned up
        expect(existsSync(join(marker, "x"))).toBe(true);         // and nothing passes
      } finally { server.stop(true); }
    }, 30_000);

    const root = typeof process.getuid === "function" && process.getuid() === 0;
    test.skipIf(!ready || root)("point 6: a readable prior pass that can't be removed or overwritten is a top-level error, nothing asked", async () => {
      const { r, server, run, one, at } = rig();
      const markers = mkdtempSync(join(tmpdir(), "markers-"));
      const marker = join(markers, MARKER);
      try {
        expect((await run(at(markers))).code).toBe(0);
        expect(read(marker)).toMatchObject({ ok: true });
        chmodSync(marker, 0o444);
        chmodSync(markers, 0o555);
        const calls = r.calls;
        const got = await run(at(markers));
        expect(got.code).toBe(1);
        const v = one(got.out);
        expect(v).toMatchObject({ status: "error", marker: { path: marker, written: false } });
        expect(v.marker.error).toContain("could neither be removed");
        expect(v.said).toContain(marker);
        expect(v.rehearsal).toBeUndefined();
        expect(r.calls).toBe(calls);                              // the specialist was never asked
      } finally {
        chmodSync(markers, 0o755);
        server.stop(true);
      }
    }, 30_000);

    test.skipIf(!ready)("the rendered help and Cain's rules name the new folder, and the old one is gone from both", async () => {
      const { server, base, run } = rig();
      try {
        const usage = (await run(base, KEEPER, "help")).out;
        expect(usage).toContain("/data/work/markers/harness-migrate-check.json");
        expect(usage).not.toContain("/data/markers");
        expect(usage).not.toContain("CAIN_WORK");
        const rules = await Bun.file(join(import.meta.dir, "../rootfs/opt/cain/CLAUDE.md")).text();
        expect(rules).toContain("keeper.sh writes it to /data/work/markers/harness-migrate-check.json.");
        expect(rules).not.toContain("/data/markers/");
      } finally { server.stop(true); }
    }, 30_000);
  });

  test.skipIf(!ready)("the specialist's address moves only with the test flag, and an ignored one is logged", async () => {
    const dir = mkdtempSync(join(tmpdir(), "keeper-"));
    writeFileSync(join(dir, ".env"), `DISCORD_BOT_TOKEN=${TOKEN}\n`);
    writeFileSync(join(dir, "access.json"), JSON.stringify({ dmPolicy: "allowlist", allowFrom: ["4242"], groups: {} }));
    let hits = 0;
    const server = Bun.serve({ port: 0, fetch() { hits++; return Response.json({ status: "card" }); } });
    const base = { ...process.env, CAIN_HARNESS: `http://127.0.0.1:${server.port}`, CAIN_DISCORD_DIR: dir };
    delete (base as any).CAIN_KEEPER_TEST;
    try {
      const p = Bun.spawn(["bash", KEEPER, "handover", "--message", "1439000000000000002"],
        { env: base, stdout: "pipe", stderr: "pipe" });
      const err = (await new Response(p.stderr).text()).trim();
      await p.exited;
      expect(hits).toBe(0);                          // not sent to the address in the environment
      expect(err).toContain("CAIN_HARNESS ignored");
      const text = (await Bun.file(KEEPER).text()).replace(/\r\n/g, "\n");
      expect(text).toContain('harness="http://0fcc2575-harness:8098"');
      expect(text).toContain('if [ "${CAIN_KEEPER_TEST:-}" = 1 ]; then');
    } finally { server.stop(true); }
  }, 30_000);
});
