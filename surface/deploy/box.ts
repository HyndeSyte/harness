// A sealed box to the Pi (surface/README.md, Deploy): the setup job hands the Pi a short-lived,
// narrow Cloudflare token without anyone else being able to read it. The Pi makes an X25519 key pair
// and keeps the private half (mode 0600, never printed); its public half is the repository variable
// SURFACE_PI_BOX_KEY. The job seals to it: an ephemeral X25519 key, HKDF-SHA256 over the shared secret
// (bound to both public keys), AES-256-GCM. The sealed box is public data: whoever carries it (the
// job's artifact, an agent piping it to the Pi) sees only ciphertext, and what it holds expires within
// the hour anyway.
import { createCipheriv, createDecipheriv, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, scryptSync, type KeyObject } from "node:crypto";

export const BOX_VERSION = 1;
const INFO = "harness-surface pi box v1";

const b64u = (b: Uint8Array) => Buffer.from(b).toString("base64url");
const fromB64u = (s: string) => new Uint8Array(Buffer.from(s, "base64url"));

// The raw 32-byte public key, base64url (43 characters): the form SURFACE_PI_BOX_KEY holds.
export function rawPublic(key: KeyObject): string {
  const x = (key.export({ format: "jwk" }) as { x?: string }).x;
  if (!x) throw new Error("not an X25519 key");
  return x;
}
export function publicFromRaw(raw: string): KeyObject {
  if (!/^[A-Za-z0-9_-]{43}$/.test(raw.trim())) throw new Error("not an X25519 public key (43 base64url characters)");
  const k = createPublicKey({ key: { kty: "OKP", crv: "X25519", x: raw.trim() }, format: "jwk" });
  if (k.asymmetricKeyType !== "x25519") throw new Error("not an X25519 public key");
  return k;
}

export function makeBoxKey(): { privatePem: string; publicRaw: string } {
  const { privateKey, publicKey } = generateKeyPairSync("x25519");
  return { privatePem: privateKey.export({ format: "pem", type: "pkcs8" }).toString(), publicRaw: rawPublic(publicKey) };
}

function keyFor(shared: Uint8Array, epk: string, rpk: string): Buffer {
  return Buffer.from(hkdfSync("sha256", shared, Buffer.from(epk + "." + rpk, "utf8"), INFO, 32));
}

export interface Sealed {
  v: number;
  epk: string;
  iv: string;
  ct: string;
  tag: string;
}

export function seal(recipientRaw: string, plaintext: string): Sealed {
  const recipient = publicFromRaw(recipientRaw);
  const eph = generateKeyPairSync("x25519");
  const epk = rawPublic(eph.publicKey);
  const shared = diffieHellman({ privateKey: eph.privateKey, publicKey: recipient });
  const key = keyFor(shared, epk, recipientRaw.trim());
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from(INFO, "utf8"));
  const ct = Buffer.concat([c.update(plaintext, "utf8"), c.final()]);
  return { v: BOX_VERSION, epk, iv: b64u(iv), ct: b64u(ct), tag: b64u(c.getAuthTag()) };
}

export function open(privatePem: string, sealed: unknown): string {
  const s = sealed as Partial<Sealed> | null;
  if (!s || s.v !== BOX_VERSION || typeof s.epk !== "string" || typeof s.iv !== "string" || typeof s.ct !== "string" || typeof s.tag !== "string")
    throw new Error("not a sealed box of this version");
  const priv = createPrivateKey(privatePem);
  if (priv.asymmetricKeyType !== "x25519") throw new Error("not an X25519 private key");
  const mine = rawPublic(createPublicKey(priv));
  const shared = diffieHellman({ privateKey: priv, publicKey: publicFromRaw(s.epk) });
  const d = createDecipheriv("aes-256-gcm", keyFor(shared, s.epk, mine), Buffer.from(fromB64u(s.iv)));
  d.setAAD(Buffer.from(INFO, "utf8"));
  d.setAuthTag(Buffer.from(fromB64u(s.tag)));
  try {
    return Buffer.concat([d.update(Buffer.from(fromB64u(s.ct))), d.final()]).toString("utf8");
  } catch {
    throw new Error("the sealed box does not open with this key (sealed to another key, or changed)");
  }
}

// The deploy job's key (round 1, fix 1b), from one strong password the owner made: the secret
// SURFACE_DEPLOY_BOX_SECRET of the surface-deploy environment, which only the deploy-key and deploy jobs
// get. scrypt turns it into the X25519 private key; the public half is derived again at each run (the
// deploy-key job's output), so nothing else needs setting. At least 20 characters.
const DEPLOY_SALT = "harness-surface deploy box v1";
export function keyFromSecret(secret: string): { privatePem: string; publicRaw: string } {
  if (typeof secret !== "string" || secret.trim().length < 20 || /[\r\n]/.test(secret)) throw new Error("the deploy box secret must be one line of at least 20 characters");
  const raw = scryptSync(secret.trim(), DEPLOY_SALT, 32, { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  // PKCS#8 for an X25519 private key: the fixed prefix, then the 32 raw bytes.
  const der = Buffer.concat([Buffer.from("302e020100300506032b656e04220420", "hex"), raw]);
  const priv = createPrivateKey({ key: der, format: "der", type: "pkcs8" });
  return { privatePem: priv.export({ format: "pem", type: "pkcs8" }).toString(), publicRaw: rawPublic(createPublicKey(priv)) };
}
