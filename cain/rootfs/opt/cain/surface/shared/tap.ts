// One tap on a thing his site shows (an invitation, a change Cain proposes): what his device signs, whatever the kind.
// The calendar App checks the same bytes itself (harness/app/harness/site_taps.py); tests/fixtures/site-taps.json and
// site-tap-words.json hold the examples and the words both sides are tested against.
//
// `id` is the App's own id for the thing and `shown` a digest of the very strings the App sent for it, so a page made to
// show something else yields a tap the App refuses. A tap never travels in the open: it goes inside the sealed words of an
// ordinary message (talk.ts), where Cloudflare sees neither the answer nor a digest it could guess a title from.
import { signWithDevice } from "./answer";
import { canonical, hex, isPlainObject } from "./canonical";

export const PURPOSE_TAP = "heycain-tap";

export interface Tap {
  v: 1;
  purpose: typeof PURPOSE_TAP;
  device: string; // the device id (answer.ts deviceIdOf)
  at: string; // the device clock, ISO with milliseconds
  nonce: string; // 16 random bytes, hex
  kind: string;
  id: string;
  answer: string; // a word the App offers for that thing
  shown: string; // shownOf(the strings)
}
export interface SignedTap {
  t: Tap;
  sig: string; // base64, the device key over canonical(t)
}

const SHAPES: Record<Exclude<keyof Tap, "v" | "purpose">, RegExp> = {
  device: /^[0-9a-f]{16}$/,
  at: /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/,
  nonce: /^[0-9a-f]{32}$/,
  kind: /^[a-z]{1,16}$/,
  id: /^[A-Za-z0-9_-]{1,64}$/,
  answer: /^[a-z]{1,16}$/,
  shown: /^[0-9a-f]{64}$/,
};

export function tapProblem(s: unknown): string | null {
  if (!isPlainObject(s) || Object.keys(s).length !== 2 || typeof s.sig !== "string" || !/^[A-Za-z0-9+/]{86}==$/.test(s.sig)) return "not a signed tap";
  const t = s.t;
  if (!isPlainObject(t) || Object.keys(t).length !== 9 || t.v !== 1 || t.purpose !== PURPOSE_TAP) return "not a version 1 tap";
  for (const [k, shape] of Object.entries(SHAPES)) if (typeof t[k] !== "string" || !shape.test(t[k] as string)) return `${k}: not one`;
  return null;
}

/** What a tap says of what was shown: the SHA-256, in hex, of the App's own strings, exactly as it sent them. */
export async function shownOf(strings: readonly string[]): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical(strings)))));
}

export async function signTap(key: CryptoKey, device: string, on: Pick<Tap, "kind" | "id" | "answer">, strings: readonly string[], now = new Date()): Promise<SignedTap> {
  const nonce = hex(crypto.getRandomValues(new Uint8Array(16)));
  const t: Tap = { v: 1, purpose: PURPOSE_TAP, device, at: now.toISOString(), nonce, ...on, shown: await shownOf(strings) };
  return { t, sig: await signWithDevice(key, new TextEncoder().encode(canonical(t))) };
}

// The App's words for how a tap ended (site_taps.py SETTLED). Any other word, or one of `not` with nothing said to him,
// means it isn't settled yet: the link asks again.
export const TAP_WORDS = { took: ["sending", "same", "done", "declined", "undone"], not: ["refused", "nothing", "error"] } as const;
export const tapSettled = (word: unknown, him: unknown): boolean =>
  (TAP_WORDS.took as readonly unknown[]).includes(word) || ((TAP_WORDS.not as readonly unknown[]).includes(word) && typeof him === "string" && him !== "");
