// The lock on what is private: health, whatever on his list isn't marked free of amounts of money (src/sums.ts), and every
// question of Cain's (src/asks.ts). It opens with the passkey this device already answers with, and Face ID or Windows Hello
// must have said yes. Open is held in memory only: closing the site, two minutes away from it, or five in view
// with nothing touched shuts it again.
//
// What it is for: someone holding his phone while it is unlocked. What it is not: a guard on the list itself. The list is
// opened on the device with the device's own key, before this lock is asked, so someone who can run code in this browser,
// or take its unlocked key store, gets past it. The passkey's own signature isn't checked either: its public key is kept
// at home, not here, and nobody but this page asked. The older pages (the board, the calendar, his mail) are outside it, but
// for the questions on them (src/asks.ts), and what is opened or said of an item (told).
import { useSyncExternalStore } from "react";
import { fromBase64url, RP_ID, SITE_ORIGIN, toBase64url } from "../../shared/answer";
import { NO_NAME } from "./sums";

export const AWAY_MS = 2 * 60_000;
export const QUIET_MS = 5 * 60_000;
export const isLocked = (area: string | null | undefined) => area === "health";
// An item of the board has no mark of its own, so one that waits on him is locked as its card is, and so is all of health.
export const isKept = (i: { area: string; move: string }) => isLocked(i.area) || i.move === "you";
// What of an item may be read now: decided here alone, for its rows, its sheet and the talk list. While the lock is shut a
// kept one is only its part of life. One filed under Money, whatever its words, and one elsewhere that quotes an amount keep
// their name, unless the amount is in it, and no other words.
type Words = { title: string; area: string; move: string; status?: string; waits?: string | null; done?: string };
// A currency, or a number of hundreds or more. One like a year counts only near a word for paying, "grand" only after a
// quantity or near one, and the number of a PR, an error or a "#" not at all, unless it is written as a sum or a word for
// paying is there. "Issue 1200" may be a verb, so it counts. A smaller one with no currency is seen as an amount
// only in a name under Money.
const CURRENCY = /\p{Sc}|(?:^|[^a-z])(?:usd|eur|gbp|dollars?|bucks?|euros?|cents?)(?![a-z])/iu;
const NUMBERED = /(?:#|\b(?:prs?|errors?)\s?#?)\s?\d+(?![\da-z]|[,.]\d|[\s-]?(?:k|grand|hundred|thousand|million)\b)/giu;
const SUM = /\d[,.]\d{3}(?!\d)|\d\s?k\b|\b(?!(?:19|20)\d\d\b)\d{3,}|\b(?:hundred|thousand|million)s?\b/iu;
const GRAND = /(?:\d|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\w+teen|(?:twen|thir|for|fif|six|seven|eigh|nine)ty|half a|(?:few|couple)(?: of)?))[\s-]?grand\b/iu;
// "A grand" is an amount where the words end or go on past it ("a grand to the roofer"), not before what it describes.
const A_GRAND = /\b(?:a|another|several|many)[\s-]grand(?!\s+(?!(?:to|for|on|in|by|from|with|and|or|off|more|each|per|at|if|is|was|now|today|tomorrow|this|next|last|due|extra|total)\b)\p{L})/iu;
const PAY = "\\b(?:quot(?:e|es|ed|ing)|cost(?:s|ing)?|pay(?:s|ing|ments?)?|paid|ow(?:e|es|ed|ing)|deposit(?:s|ed)?|total(?:s|ed|ing|ling)?|rent(?:s|ed|al)?)\\b";
const YEAR = "\\b(?:19|20)\\d\\d\\b";
const NEAR = "(?:[\\s,:=-]+[^\\s,:;.!?=-]+){0,3}[\\s,:=-]+"; // up to three words between, in one sentence
const PAID = new RegExp(`${PAY}${NEAR}${YEAR}|${YEAR}${NEAR}${PAY}`, "iu");
const PAYING = new RegExp(PAY, "iu");
const PAID_GRAND = new RegExp(`${PAY}${NEAR}grand\\b|\\bgrand${NEAR}${PAY}`, "iu");
function quotes(words?: string | null): boolean {
  if (!words) return false;
  const rest = PAYING.test(words) ? words : words.replace(NUMBERED, " ");
  return CURRENCY.test(words) || [SUM, GRAND, A_GRAND, PAID, PAID_GRAND].some((r) => r.test(rest));
}
const isMoney = (i: Words) => i.area === "money";
const names = (i: Words) => quotes(i.title) || (isMoney(i) && /\b(?!(?:19|20)\d\d\b)\d/.test(i.title));
export const isHeld = (i: Words) => isKept(i) || isMoney(i) || [i.title, i.status, i.waits, i.done].some(quotes);
// held: the row says HELD where its reason would be, so it doesn't look like one nobody knows.
export const HELD = "Details locked";
export function told(i: Words, open: boolean): { title: string; status: string | null; waits: string | null; held: boolean } {
  if (open || !isHeld(i)) return { title: i.title, status: i.status ?? null, waits: i.waits?.trim() || null, held: false };
  const bare = (NO_NAME as Record<string, string>)[i.area] ?? "Something locked";
  return { title: isKept(i) || names(i) ? bare : i.title, status: null, waits: null, held: true };
}
export const useTold = (i: Words) => told(i, useLock() === "open");
// What a message is about is only a title: it is told while the lock is shut only when the board has it, on nothing held.
export const isTold = (about: string, items: readonly Words[]) => {
  const same = items.filter((i) => i.title === about);
  return same.length > 0 && !same.some(isHeld);
};

// One passkey, asked for by its id, with Face ID or Windows Hello required.
export function askFor(challenge: Uint8Array<ArrayBuffer>, credential: string): CredentialRequestOptions {
  return {
    publicKey: {
      challenge,
      allowCredentials: [{ type: "public-key", id: new Uint8Array(fromBase64url(credential)) }],
      userVerification: "required",
      rpId: RP_ID,
      timeout: 120_000,
    },
  };
}

const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);
type Got = { rawId?: ArrayBuffer; response?: { clientDataJSON?: ArrayBuffer; authenticatorData?: ArrayBuffer } };
// Whether what came back is this passkey's answer to this question, on this site, with him present and verified.
export async function saysYes(got: Credential | null, credential: string, challenge: Uint8Array): Promise<boolean> {
  try {
    const { rawId, response } = (got ?? {}) as Got;
    if (!rawId || !response?.clientDataJSON || !response.authenticatorData) return false;
    if (toBase64url(new Uint8Array(rawId)) !== credential) return false;
    const said: { type?: unknown; origin?: unknown; challenge?: unknown } = JSON.parse(new TextDecoder().decode(response.clientDataJSON));
    if (said.type !== "webauthn.get" || said.origin !== SITE_ORIGIN || said.challenge !== toBase64url(challenge)) return false;
    const auth = new Uint8Array(response.authenticatorData);
    const site = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(RP_ID)));
    return auth.length >= 37 && same(auth.slice(0, 32), site) && (auth[32] & 0x05) === 0x05;
  } catch {
    return false;
  }
}
// Called inside the tap itself, with nothing awaited before the browser is asked: Safari wants that.
export function prove(credentials: Pick<CredentialsContainer, "get">, credential: string): Promise<boolean> {
  const challenge = crypto.getRandomValues(new Uint8Array(32));
  try {
    return credentials.get(askFor(challenge, credential)).then(
      (got) => saysYes(got, credential, challenge),
      () => false,
    );
  } catch {
    return Promise.resolve(false);
  }
}

export type State = "shut" | "asking" | "failed" | "open";
let state: State = "shut";
const now = (): State => state;
export const lockNow = now; // asked as he taps, outside any drawing
const hearing = new Set<() => void>();
const set = (to: State) => {
  if (state === to) return;
  state = to;
  hearing.forEach((f) => f());
};
const hear = (f: () => void) => {
  hearing.add(f);
  return () => void hearing.delete(f);
};
export const useLock = (): State => useSyncExternalStore(hear, now, () => "shut");
export const shut = () => set("shut");
let asked = 0;
export async function unlock(ask: () => Promise<boolean>): Promise<void> {
  if (state === "open" || state === "asking") return;
  const mine = ++asked;
  set("asking");
  const yes = await ask().catch(() => false);
  // Shut again while it was asking: a late yes opens nothing, not even while a newer question stands.
  if (mine === asked && now() === "asking") set(yes ? "open" : "failed");
}

const COVER = "cover";
// Watches the site going out of sight. While it is, and the lock is open, a plain sheet covers the page, so the picture the
// phone keeps for its app switcher shows none of it, as far as the browser draws it in time. Coming back, the lock is
// settled first and the cover taken off after. The clock is read then, since a phone stops timers in the background.
export function watchAway(color: () => string): () => void {
  let left: { wall: number; steady: number } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const out = () => {
    if (left) return;
    left = { wall: Date.now(), steady: performance.now() };
    if (state === "shut") return;
    timer = setTimeout(shut, AWAY_MS);
    if (document.getElementById(COVER)) return;
    const over = document.createElement("div");
    over.id = COVER;
    over.style.cssText = `position:fixed;inset:0;z-index:2147483647;background:${color()}`;
    document.body.appendChild(over);
  };
  const back = () => {
    // A page can be shown again while still out of sight: that isn't him coming back.
    if (!left || document.visibilityState === "hidden") return;
    const [wall, steady] = [Date.now() - left.wall, performance.now() - left.steady];
    left = null;
    clearTimeout(timer);
    // A clock set back while he was away proves nothing, so it shuts.
    if (wall < 0 || Math.max(wall, steady) >= AWAY_MS) shut();
    requestAnimationFrame(() => requestAnimationFrame(() => (left ? undefined : document.getElementById(COVER)?.remove())));
  };
  const turn = () => (document.visibilityState === "hidden" ? out() : back());
  document.addEventListener("visibilitychange", turn);
  window.addEventListener("pagehide", out);
  window.addEventListener("pageshow", back);
  return () => {
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", turn);
    window.removeEventListener("pagehide", out);
    window.removeEventListener("pageshow", back);
    document.getElementById(COVER)?.remove();
  };
}

const SIGNS = ["pointerdown", "pointermove", "touchstart", "touchmove", "wheel", "scroll", "keydown", "input", "focusin"];
const ITSELF = ["scroll", "focusin"]; // what a page also does with nobody there
const ROLL_MS = 10_000; // how long after a touch or a key one of those is still his: later, the page did it itself
const TICK_MS = 15_000; // how often the open lock is looked at, so a wake that says nothing leaves it open no longer than this
const JUMP_MS = 5_000; // a clock put right by a moment is no reason to shut
// Watches the open lock while the page is in view: five minutes with no touch, key, move of the pointer, or scroll or
// move of the focus of his shuts it, and anything typed stays. Both clocks are read, since a laptop that slept with the page in view stopped its timers and maybe
// one clock. Whatever comes after that (a touch, the page hidden, shown or focused, the next look) shuts it first.
export function watchQuiet(): () => void {
  let last = { wall: 0, steady: 0 };
  let touched = -Infinity; // his last sign that a page can't give by itself
  let hid = document.visibilityState === "hidden"; // out of sight, which is watchAway's to count
  let at = ""; // where the pointer was: a browser can say it moved when only the page under it did
  let timer: ReturnType<typeof setTimeout> | undefined;
  const start = () => {
    clearTimeout(timer);
    if (state !== "open" || document.visibilityState === "hidden") return;
    last = { wall: Date.now(), steady: performance.now() };
    timer = setTimeout(look, TICK_MS);
  };
  const quiet = () => {
    const wall = Date.now() - last.wall;
    return wall < -JUMP_MS ? QUIET_MS : Math.max(wall, performance.now() - last.steady);
  };
  const look = () => {
    const since = quiet();
    if (since >= QUIET_MS) return shut();
    timer = setTimeout(look, Math.min(TICK_MS, QUIET_MS - since));
  };
  const over = () => {
    if (state !== "open" || hid || quiet() < QUIET_MS) return false;
    shut();
    return true;
  };
  const check = () => void over();
  const sign = (e: Event) => {
    if (e.type === "pointermove" && e instanceof MouseEvent) {
      const now = `${e.screenX} ${e.screenY}`;
      if (now === at) return;
      at = now;
    }
    const itself = ITSELF.includes(e.type);
    const his = !itself || performance.now() - touched < ROLL_MS;
    if (!itself) touched = performance.now();
    if (state !== "open" || document.visibilityState === "hidden" || over() || !his) return;
    last = { wall: Date.now(), steady: performance.now() };
  };
  // Hidden, or shown with nothing hidden before it, the five minutes are settled first. Coming back in time is him, so it starts again.
  const turn = () => {
    over();
    hid = document.visibilityState === "hidden";
    start();
  };
  const heard = hear(start);
  document.addEventListener("visibilitychange", turn);
  document.addEventListener("resume", check);
  window.addEventListener("focus", check);
  SIGNS.forEach((s) => window.addEventListener(s, sign, { capture: true, passive: true }));
  start();
  return () => {
    clearTimeout(timer);
    heard();
    document.removeEventListener("visibilitychange", turn);
    document.removeEventListener("resume", check);
    window.removeEventListener("focus", check);
    SIGNS.forEach((s) => window.removeEventListener(s, sign, { capture: true }));
  };
}
