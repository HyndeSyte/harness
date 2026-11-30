// Cain's review runner: outside-model reviews from the Pi. Started by the add-on's
// run script, like the record keeper. Its keys come from the add-on's options in
// its own environment only; they are read once, removed from the environment, and
// never printed. Codex (the OpenAI seat) gets an environment with none of them.
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { pinSocket } from "../pinned.ts";
import { readStop } from "../stop.ts";
import { configFromEnv } from "./config.ts";
import { Runner, type RunnerDeps } from "./runner.ts";
import { selfCheck } from "../capfiles.ts";
import { claudeSeat } from "./seats/claude.ts";
import { geminiSeat } from "./seats/gemini.ts";
import { codexSeat } from "./seats/openai.ts";
import { perplexitySeat } from "./seats/perplexity.ts";
import { CodexLogin, handle, openaiUnavailable } from "./signin.ts";
import { geminiPrice, openaiResponsesPrice, perplexityPrice, type PriceSeats } from "./price.ts";

const log = (m: string) => console.log(`[review] ${m}`);


if (import.meta.main) {
  const env = process.env;
  const keys = { gemini: env.REVIEW_GEMINI_KEY || "", perplexity: env.REVIEW_PERPLEXITY_KEY || "", anthropic: env.REVIEW_ANTHROPIC_KEY || "" };
  for (const k of ["REVIEW_GEMINI_KEY", "REVIEW_PERPLEXITY_KEY", "REVIEW_ANTHROPIC_KEY"]) delete env[k];
  const cfg = configFromEnv();
  const codexHome = env.CODEX_HOME_DIR ?? "/data/codex";
  mkdirSync(codexHome, { recursive: true, mode: 0o700 });

  const seats: RunnerDeps["seats"] = {
    openai: codexSeat({ home: codexHome, model: env.REVIEW_CODEX_MODEL || undefined }),
  };
  if (keys.gemini) seats.gemini = geminiSeat({ key: keys.gemini, model: cfg.models.gemini, bigModel: cfg.models.geminiBig,
    schemaField: env.GEMINI_SCHEMA_FIELD === "responseJsonSchema" ? "responseJsonSchema" : "responseFormat" });
  if (keys.perplexity) seats.perplexity = perplexitySeat({ key: keys.perplexity, model: cfg.models.perplexity });
  if (keys.anthropic) seats.claude = claudeSeat({ key: keys.anthropic, model: cfg.models.claude, selftestModel: "claude-haiku-5-5",
    version: env.ANTHROPIC_VERSION_HEADER || undefined });

  // Cain 0.20.1: the store reader's indexed lookups, through the Gemini and Perplexity keys, plain HTTP only.
  // Never the Codex seat (round 1): OpenAI's hook stays off until an OpenAI API key option exists (price.ts).
  const price: PriceSeats = {};
  const openaiPrice = openaiResponsesPrice({ key: null });
  if (openaiPrice) price.OpenAI = openaiPrice;
  if (keys.gemini) price.Gemini = geminiPrice({ key: keys.gemini, model: cfg.models.gemini });
  if (keys.perplexity) price.Perplexity = perplexityPrice({ key: keys.perplexity, model: cfg.models.perplexity });

  // The sign-in page and the openai seat's availability read the same standing (Cain 0.19.6): a
  // sign-in whose last run or status check failed on its sign-in counts as signed out, not as on.
  const login = new CodexLogin({ home: codexHome, health: () => {
    try { return JSON.parse(readFileSync(cfg.healthFile, "utf8"))?.openai; } catch { return undefined; }
  } });
  const runner = new Runner(cfg, {
    seats, log, price,
    stopped: () => readStop().stopped,
    unavailable: (s) => (s === "openai" ? openaiUnavailable(login) : null),
  });
  log(`seats: ${(["openai", "gemini", "perplexity", "claude"] as const).map((s) => `${s} ${runner.unavailable(s) ? "off" : "on"}`).join(", ")}`);
  // The Reviewed lines, rebuilt from the queue: a restart loses none (../reviewed.ts).
  runner.publishReviewed();
  // The cap and caps it really uses, for review.sh and the Build hook (run as Cain).
  try { runner.writeSettings(); } catch (e) { log(`couldn't write its settings for review.sh: ${(e as Error).message}`); }
  // The install-time self-check (Cain 0.16.0, round 2, ../capfiles.ts): a file of the cap's or guard's
  // with the wrong owner or mode turns both off here (no brief is taken), with one alarm naming it.
  runner.capOff = selfCheck({ log });

  // The ChatGPT sign-in page, reached as <Cain page>/codex through nginx. On a unix socket
  // only nginx's workers and root can open (C1): a TCP port could be taken by Cain's user while
  // this restarts, and a page of his would be served in the panel as this one.
  try {
    const sock = env.REVIEW_SOCK ?? "/run/cain-web/upstream/codex.sock";
    if (env.REVIEW_PORT) Bun.serve({ hostname: "127.0.0.1", port: Number(env.REVIEW_PORT), fetch: (req) => handle(req, login) });
    else {
      try { rmSync(sock, { force: true }); } catch { /* none */ }
      Bun.serve({ unix: sock, fetch: (req) => handle(req, login) });
      pinSocket(sock);                                 // root:nogroup 0770, as ttyd's (../pinned.ts)
    }
  } catch (e) { log(`sign-in page didn't start: ${(e as Error).message}`); }

  const checkAt = env.REVIEW_CHECK_AT ?? "0300";
  let lastCheck = "", lastTry = 0;
  while (true) {
    // Round 3: the self-check again at each tick, so the cap and guard come back without a restart once
    // the file is right (the alarm is raised or cleared only when its finding changes).
    try { runner.capOff = selfCheck({ log, prev: runner.capOff }); } catch (e) { log(`self-check error: ${(e as Error).message}`); }
    try { await runner.tick(); } catch (e) { log(`tick error: ${(e as Error).message}`); }
    const now = new Date();
    const hm = now.toLocaleTimeString("en-GB", { timeZone: cfg.tz, hour: "2-digit", minute: "2-digit" }).replace(":", "");
    const day = now.toLocaleDateString("en-CA", { timeZone: cfg.tz });
    if (hm >= checkAt && lastCheck !== day && Date.now() - lastTry > 3_600_000) {
      lastTry = Date.now();
      try { await runner.selftest(); lastCheck = day; log("nightly seat check done"); }
      catch (e) { log(`nightly seat check didn't finish: ${(e as Error).message}`); }
    }
    await Bun.sleep(Number(env.REVIEW_INTERVAL_S ?? 15) * 1000);
  }
}
