// The deploy job's side of the sealed handover (surface/README.md, Deploy; round 1, fix 1b). The setup
// token never reaches a job that installs npm code: the mint job (no install) mints the two narrow
// tokens and seals them to this job's key; this job, which holds only the deploy box secret, opens them.
//
//   public   derive the deploy key's public half from SURFACE_DEPLOY_BOX_SECRET (the deploy-key job's
//            output, which the mint job seals to); prints nothing secret
//   open     open SURFACE_DEPLOY_BOX (the mint job's output), refuse a box of another kind, run or
//            attempt or one past its time, mask both tokens and hand them to the later steps as
//            SURFACE_PAGES_TOKEN and SURFACE_WORKER_TOKEN
//
// Run: bun --no-install surface/deploy/deploy-box.ts public | open
import { appendFileSync } from "node:fs";
import { keyFromSecret, open } from "./box";
import { BOX_KINDS } from "./setup";

export interface DeployTokens {
  pages: string;
  worker: string;
  expires: string;
}

export function openDeploy(secret: string, sealed: string, at: { run: string; attempt: string; now: number }): DeployTokens {
  let box: unknown;
  try {
    box = JSON.parse(sealed);
  } catch {
    throw new Error("the deploy box is not JSON");
  }
  const p = JSON.parse(open(keyFromSecret(secret).privatePem, box)) as Record<string, unknown>;
  if (p.v !== 2 || p.kind !== BOX_KINDS.deploy) throw new Error("the box is not the deploy's tokens");
  if (p.run_id !== at.run || p.run_attempt !== at.attempt)
    throw new Error("the deploy box is from another run or attempt: re-run the whole workflow, so the mint job reads Access back first");
  if (typeof p.expires !== "string" || !(Date.parse(p.expires) > at.now)) throw new Error("the deploy box's tokens have expired");
  for (const k of ["pages", "worker"] as const) if (typeof p[k] !== "string" || !p[k] || /\s/.test(p[k] as string)) throw new Error(`the deploy box holds no ${k} token`);
  return { pages: p.pages as string, worker: p.worker as string, expires: p.expires };
}

if (import.meta.main) {
  const env = (k: string) => (process.env[k] ?? "").trim();
  const ghFile = (k: "GITHUB_ENV" | "GITHUB_OUTPUT", name: string, value: string) => {
    if (/[\r\n]/.test(value) || !env(k)) throw new Error(`${k}: can't write ${name}`);
    appendFileSync(env(k), `${name}=${value}\n`);
  };
  try {
    const cmd = process.argv[2];
    if (cmd === "public") {
      ghFile("GITHUB_OUTPUT", "public", keyFromSecret(process.env.SURFACE_DEPLOY_BOX_SECRET ?? "").publicRaw);
      console.log("deploy-box: the deploy key's public half is this job's output");
    } else if (cmd === "open") {
      const t = openDeploy(process.env.SURFACE_DEPLOY_BOX_SECRET ?? "", env("SURFACE_DEPLOY_BOX"), { run: env("GITHUB_RUN_ID"), attempt: env("GITHUB_RUN_ATTEMPT"), now: Date.now() });
      process.stdout.write(`::add-mask::${t.pages}\n::add-mask::${t.worker}\n`);
      ghFile("GITHUB_ENV", "SURFACE_PAGES_TOKEN", t.pages);
      ghFile("GITHUB_ENV", "SURFACE_WORKER_TOKEN", t.worker);
      console.log(`deploy-box: the Pages and Worker tokens, until ${t.expires}`);
    } else {
      console.error("usage: bun --no-install surface/deploy/deploy-box.ts public | open");
      process.exit(2);
    }
  } catch (e) {
    console.error(`deploy-box: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}
