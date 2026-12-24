// Makes the key alerts are sent with (surface/README.md, Alerts), once, at go-live. It is only ever piped into the
// Worker's settings: printed to a screen it would be a leaked secret, so it refuses one.
// Run: bun surface/worker/push-key.ts | wrangler secret put PUSH_KEY --config surface/worker/wrangler.deploy.toml
if (process.stdout.isTTY) {
  console.error("push-key.ts: pipe this into wrangler secret put PUSH_KEY; nothing made");
  process.exit(1);
}
const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"])) as CryptoKeyPair;
const { kty, crv, x, y, d } = await crypto.subtle.exportKey("jwk", pair.privateKey);
process.stdout.write(JSON.stringify({ kty, crv, x, y, d }));
export {};
