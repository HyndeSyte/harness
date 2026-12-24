// Makes the key alerts are sent with (surface/README.md, Alerts), once, at go-live. It is only ever piped into the
// Worker's settings: anywhere else it would be a leaked secret. So it makes one only when its output is a pipe and
// PUSH_KEY_INTO says where that leads. The name is needed too: a shell whose output is captured (an agent's), and Git
// Bash's older window on Windows, look like a pipe.
// Run: PUSH_KEY_INTO=wrangler bun surface/worker/push-key.ts | wrangler secret put PUSH_KEY --config surface/worker/wrangler.deploy.toml
import { fstatSync } from "node:fs";
if (process.stdout.isTTY || !fstatSync(1).isFIFO() || process.env.PUSH_KEY_INTO !== "wrangler") {
  console.error("push-key.ts: only with PUSH_KEY_INTO=wrangler, piped into wrangler secret put PUSH_KEY; nothing made");
  process.exit(1);
}
const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"])) as CryptoKeyPair;
const { kty, crv, x, y, d } = await crypto.subtle.exportKey("jwk", pair.privateKey);
process.stdout.write(JSON.stringify({ kty, crv, x, y, d }));
export {};
