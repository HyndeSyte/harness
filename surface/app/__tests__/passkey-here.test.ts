import type { Envelope } from "../../shared/answer";
import { createOptions, setUp, SetUpError, whereIs, type StoredDevice, type Where } from "../src/device";

// Where a passkey was made, by what a browser says of it, with a made-up one of each kind.

const like = <T,>(v: unknown): T => v as T;
const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1";
const ANDROID = "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

const ANDROID_TABLET = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"; // asking for the desktop site

const KINDS: [string, string | null | undefined, string[] | null, Where][] = [
  ["Windows Hello", "platform", ["internal"], "here"],
  ["a synced one opened by this computer", "platform", ["hybrid", "internal"], "here"],
  ["his phone, by its camera", "cross-platform", ["hybrid", "internal"], "elsewhere"],
  ["a security key", "cross-platform", ["usb", "nfc"], "elsewhere"],
  ["no attachment said, only on this device", null, ["internal"], "here"],
  ["no attachment said, only a security key", null, ["usb"], "elsewhere"],
  ["no attachment said, a phone's or a synced one", null, ["hybrid", "internal"], "unknown"],
  ["an attachment and a transport not known yet", "implant", ["telepathy"], "unknown"],
  ["nothing said", undefined, [], "unknown"],
  ["a browser with no getTransports", undefined, null, "unknown"],
];
// As a browser's own: what it says is read by a getter that takes nothing else.
class BrowsersOwn {
  static signalUnknownCredential = jest.fn(async (_: { rpId: string; credentialId: string }) => {});
  #said: string | null | undefined;
  constructor(said: string | null | undefined, rest: object) {
    this.#said = said;
    Object.assign(this, rest);
  }
  get authenticatorAttachment() {
    return this.#said;
  }
}
const passkey = async (attachment: string | null | undefined, transports: string[] | null, id = 7) => {
  const k = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"])) as CryptoKeyPair;
  const spki = await crypto.subtle.exportKey("spki", k.publicKey);
  return like<Credential>(new BrowsersOwn(attachment, { rawId: new Uint8Array([id]).buffer, response: { getPublicKey: () => spki, ...(transports ? { getTransports: () => transports } : {}) } }));
};
const signal = BrowsersOwn.signalUnknownCredential;
beforeAll(() => void Object.defineProperty(globalThis, "PublicKeyCredential", { value: BrowsersOwn, configurable: true }));
afterAll(() => void Reflect.deleteProperty(globalThis, "PublicKeyCredential"));
beforeEach(() => signal.mockClear());

// A set-up with that passkey, and what was posted.
async function made(cred: Credential, ua: string, touchPoints = 0) {
  const post = jest.fn(async (_: string, e: Envelope) => ({ ok: true as const, e }));
  const out = await setUp({ credentials: { create: async () => cred }, ua, touchPoints, standalone: false, post }).catch((e: unknown) => e);
  return { out, post };
}

describe("where a passkey is", () => {
  test.each(KINDS)("%s", async (_, attachment, transports, where) => {
    expect(whereIs(await passkey(attachment, transports))).toBe(where);
  });
  test("a browser whose getTransports fails, or none at all", () => {
    expect(whereIs({ response: { getTransports: () => { throw new Error("no"); } } })).toBe("unknown");
    expect(whereIs(null)).toBe("unknown");
  });

  test.each(KINDS)("set-up on a computer, %s: refused only when it is surely elsewhere, with nothing kept or posted", async (_, attachment, transports, where) => {
    for (const ua of [WINDOWS, MAC]) {
      signal.mockClear();
      const { out, post } = await made(await passkey(attachment, transports), ua);
      if (where === "elsewhere") {
        expect(out).toEqual(new SetUpError("elsewhere"));
        expect(post).not.toHaveBeenCalled();
        expect(signal.mock.calls).toEqual([[{ rpId: "heycain.com", credentialId: "Bw" }]]);
      } else {
        expect(like<StoredDevice>(out).here).toEqual(where === "here" ? transports : undefined);
        expect(signal).not.toHaveBeenCalled();
      }
    }
  });
  // A password manager that answers in the page: an object of its own, made to look like the browser's.
  test.each([["cross-platform", ["internal", "hybrid"]], ["cross-platform", ["hybrid"]], ["cross-platform", null], [null, ["hybrid"]], ["platform", ["internal"]], [null, ["internal"]]])("a password manager on this computer that says %s, %j: never refused, and never taken as this computer's own", async (said, transports) => {
    const { rawId, response } = like<{ rawId: ArrayBuffer; response: object }>(await passkey(said, transports));
    const cred = like<Credential>(Object.setPrototypeOf({ rawId, response }, BrowsersOwn.prototype));
    Object.defineProperty(cred, "authenticatorAttachment", { value: said });
    expect(whereIs(cred)).toBe("unknown");
    const { out, post } = await made(cred, WINDOWS);
    expect([like<StoredDevice>(out).credential, like<StoredDevice>(out).here, post.mock.calls.length, signal.mock.calls.length]).toEqual(["Bw", undefined, 1, 0]);
  });
  test("a browser without that getter: what it says is not sure enough to refuse", async () => {
    const cred = await passkey("cross-platform", ["hybrid"]);
    Object.defineProperty(globalThis, "PublicKeyCredential", { value: { prototype: {} }, configurable: true });
    try {
      expect(whereIs(cred)).toBe("unknown");
    } finally {
      Object.defineProperty(globalThis, "PublicKeyCredential", { value: BrowsersOwn, configurable: true });
    }
  });
  test.each(KINDS)("set-up on a phone or tablet, %s: never refused", async (_, attachment, transports) => {
    for (const [ua, touch] of [[IPHONE, 5], [MAC, 5], [ANDROID, 5], [ANDROID_TABLET, 5]] as const) {
      const { out, post } = await made(await passkey(attachment, transports), ua, touch);
      expect(like<StoredDevice>(out).credential).toBe("Bw");
      expect(post).toHaveBeenCalledTimes(1);
    }
  });
  test("home is told nothing of where it is", async () => {
    const { post } = await made(await passkey("platform", ["internal"]), WINDOWS);
    expect(JSON.stringify(post.mock.calls)).not.toMatch(/platform|internal|elsewhere/);
  });
});

describe("what the browser is asked for", () => {
  test("a new one: this device first, and he is checked as ever", () => {
    const { hints, authenticatorSelection } = createOptions().publicKey;
    expect([hints, authenticatorSelection?.userVerification, authenticatorSelection?.authenticatorAttachment]).toEqual([["client-device"], "required", "platform"]);
  });
});
