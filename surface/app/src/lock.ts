// The lock on what is private: health, whatever on his list isn't marked free of amounts of money (src/sums.ts), and every
// question of Cain's (src/asks.ts). It opens with the passkey this device already answers with, and Face ID or Windows Hello
// must have said yes. On a phone or tablet one yes opens it until 4:00 AM. A computer that is one of his has no lock.
//
// What it is for: someone holding his unlocked phone before he has opened it that day. What it is not: a guard after that, or on the list itself. The list is
// opened on the device with the device's own key, before this lock is asked, so someone who can run code in this browser,
// or take its unlocked key store, gets past it. The passkey's own signature isn't checked either: its public key is kept
// at home, not here, and nobody but this page asked. The older pages (the board, the calendar, his mail) are outside it, but
// for the questions on them (src/asks.ts), and what is opened or said of an item (told).
import { useSyncExternalStore } from "react";
import { fromBase64url, RP_ID, SITE_ORIGIN, toBase64url } from "../../shared/answer";
import { NO_NAME } from "./sums";

export const isLocked = (area: string | null | undefined) => area === "health";
// An item of the board has no mark of its own, so one that waits on him is locked as its card is, and so is all of health.
export const isKept = (i: { area: string; move: string }) => isLocked(i.area) || i.move === "you";
// What of an item may be read now: decided here alone, for its rows, its sheet and the talk list. While the lock is shut a
// kept one is only its part of life. One filed under Money, whatever its words, and one elsewhere that quotes an amount keep
// their name, unless the amount is in it, and no other words.
type Words = { title: string; area: string; move: string; status?: string; waits?: string | null; done?: string };
// A currency, or a number of hundreds or more. One like a year counts only near a word for paying, "grand" always,
// and the number of a PR, an error or a "#" not at all, unless it is written as a sum or a word for
// paying is there. "Issue 1200" may be a verb, so it counts. A smaller one with no currency is seen as an amount
// only in a name under Money.
const CURRENCY = /\p{Sc}|(?:^|[^a-z])(?:usd|eur|gbp|dollars?|bucks?|euros?|cents?)(?![a-z])/iu;
const NUMBERED = /(?:#|\b(?:prs?|errors?)\s?#?)\s?\d+(?![\da-z]|[,.]\d|[\s-]?(?:k|grand|hundred|thousand|million)\b)/giu;
const SUM = /\d[,.]\d{3}(?!\d)|\d\s?k\b|\b(?!(?:19|20)\d\d\b)\d{3,}|\b(?:hundred|thousand|million)s?\b/iu;
const GRAND = /(?:\d|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\w+teen|(?:twen|thir|for|fif|six|seven|eigh|nine)ty|half a|(?:few|couple)(?: of)?))[\s-]?grand\b/iu;
// Any other "grand" is one too, whatever it stands before.
const A_GRAND = /\bgrands?\b/iu;
const PAY = "\\b(?:quot(?:e|es|ed|ing)|cost(?:s|ing)?|pay(?:s|ing|ments?)?|paid|ow(?:e|es|ed|ing)|deposit(?:s|ed)?|total(?:s|ed|ing|ling)?|rent(?:s|ed|al)?)\\b";
const YEAR = "\\b(?:19|20)\\d\\d\\b";
const NEAR = "(?:[\\s,:=-]+[^\\s,:;.!?=-]+){0,3}[\\s,:=-]+"; // up to three words between, in one sentence
const PAID = new RegExp(`${PAY}${NEAR}${YEAR}|${YEAR}${NEAR}${PAY}`, "iu");
const PAYING = new RegExp(`${PAY}|\\b(?:refund|invoice|fee|price|bill|charge|loan)(?:s|d|ed)?\\b`, "iu"); // beside one, no number is only a reference
function quotes(words?: string | null): boolean {
  if (!words) return false;
  const rest = PAYING.test(words) ? words : words.replace(NUMBERED, " ");
  return CURRENCY.test(words) || [SUM, GRAND, A_GRAND, PAID].some((r) => r.test(rest));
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

const ASK_MS = 120_000;
// One passkey, asked for by its id, with Face ID or Windows Hello required.
export function askFor(challenge: Uint8Array<ArrayBuffer>, credential: string): CredentialRequestOptions {
  return {
    publicKey: {
      challenge,
      allowCredentials: [{ type: "public-key", id: new Uint8Array(fromBase64url(credential)) }],
      userVerification: "required",
      rpId: RP_ID,
      timeout: ASK_MS,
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

// How long it stays open. A computer that is one of his (free) has no lock: it is open for as long as the device is his.
// Anywhere else one yes lasts until 4:00 AM next comes on this device's clock, and never more than 24 hours. Kept on the
// device: when the yes was, and the device and passkey it was for; anything else there is thrown away. Where nothing can be
// stored, a yes holds for this visit.
// A clock set back: to before the yes, it shuts, but for a moment (JUMP_MS), as a phone puts its clock right. To a time after it, an open page counts on by the browser's steady clock,
// which a phone may stop while it sleeps; a page loaded anew has only the clock, and can't tell.
export const LOCK_KEY = "cain-lock-yes";
export const DAY_MS = 24 * 60 * 60_000;
const JUMP_MS = 5000;
const LOOK_MS = 15_000; // how often an open lock is looked at, so a wake that says nothing leaves it open no longer than this
export type Holder = { device: string; passkey: string; free: boolean };
type Yes = { at: number; device: string; passkey: string };
export function endOf(at: number): number {
  const four = new Date(at);
  four.setHours(4, 0, 0, 0);
  if (four.getTime() <= at) four.setDate(four.getDate() + 1);
  return Math.min(four.getTime(), at + DAY_MS); // the night the clocks go back has 25 hours
}
const lasts = (at: number, now: number) => at - JUMP_MS <= now && now < endOf(at);
function keep(yes: Yes | null) {
  try {
    if (yes) localStorage.setItem(LOCK_KEY, JSON.stringify(yes));
    else localStorage.removeItem(LOCK_KEY);
  } catch {}
}
function kept({ device, passkey }: Holder): number | null {
  try {
    const yes: Partial<Yes> | null = JSON.parse(localStorage.getItem(LOCK_KEY) ?? "null");
    if (yes?.device !== device || yes.passkey !== passkey || typeof yes.at !== "number") return null;
    return Number.isSafeInteger(yes.at) && lasts(yes.at, Date.now()) ? yes.at : null;
  } catch {
    return null;
  }
}

export type State = "shut" | "asking" | "failed" | "open";
let state: State = "shut";
let holder: Holder | null = null;
let yes: { at: number; steady: number } | null = null; // the yes this page goes by, on both clocks
let asked = 0;
let since = { at: 0, steady: 0 }; // when the passkey was last asked for
let timer: ReturnType<typeof setTimeout> | undefined;
const now = (): State => state;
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
function opened(at: number) {
  yes = { at, steady: performance.now() - (Date.now() - at) };
  set("open");
  settle();
}
// Shuts it once its yes has run out, unless he has said a later one in another tab.
function settle() {
  clearTimeout(timer);
  if (holder?.free) return;
  if (state === "asking") {
    // A phone can drop a request and never say so. Past its own time it is over, so he can ask again.
    if (Math.max(Date.now() - since.at, performance.now() - since.steady) < ASK_MS) return;
    asked++;
    shut();
  }
  if (state === "open" && yes && lasts(yes.at, Date.now()) && lasts(yes.at, yes.at + performance.now() - yes.steady)) {
    timer = setTimeout(settle, Math.min(LOOK_MS, endOf(yes.at) - Date.now()));
    return;
  }
  const at = holder && kept(holder);
  if (at !== null && at > (yes?.at ?? 0)) return opened(at);
  if (state !== "open") return;
  keep(null);
  shut();
}
// Asked outside any drawing, as he taps.
export const lockNow = (): State => (settle(), state);
// Whose lock it is, once the device is read (null: it has no passkey, or was taken off his list).
export function hold(to: Holder | null) {
  if (!to && !holder) return keep(null);
  [holder, yes] = [to, null];
  if (to?.free) return set("open");
  const at = to && kept(to);
  if (at !== null) return opened(at);
  keep(null);
  shut();
}
export async function unlock(ask: () => Promise<boolean>): Promise<void> {
  if (lockNow() === "open" || state === "asking") return;
  const mine = ++asked;
  since = { at: Date.now(), steady: performance.now() };
  set("asking");
  const yes = await ask().catch(() => false);
  // Shut again while it was asking: a late yes opens nothing, not even while a newer question stands.
  if (mine !== asked || now() !== "asking") return;
  if (!yes) return set("failed");
  const at = Date.now();
  if (holder) keep({ at, device: holder.device, passkey: holder.passkey });
  opened(at);
}

const COVER = "cover";
// Watches the site going out of sight. While it is, and there is a lock and it is open, a plain sheet covers the page, so the picture the
// phone keeps for its app switcher shows none of it, as far as the browser draws it in time. Coming back, the lock is
// settled first and the cover taken off after. The clock is read then, since a phone stops timers in the background.
export function watchAway(color: () => string): () => void {
  let away = false;
  const out = () => {
    away = true;
    if (state === "shut" || holder?.free || document.getElementById(COVER)) return;
    const over = document.createElement("div");
    over.id = COVER;
    over.style.cssText = `position:fixed;inset:0;z-index:2147483647;background:${color()}`;
    document.body.appendChild(over);
  };
  const back = () => {
    // A page can be shown again while still out of sight: that isn't him coming back.
    if (document.visibilityState === "hidden") return;
    away = false;
    settle();
    requestAnimationFrame(() => requestAnimationFrame(() => (away ? undefined : document.getElementById(COVER)?.remove())));
  };
  const turn = () => (document.visibilityState === "hidden" ? out() : back());
  document.addEventListener("visibilitychange", turn);
  window.addEventListener("pagehide", out);
  window.addEventListener("pageshow", back);
  return () => {
    document.removeEventListener("visibilitychange", turn);
    window.removeEventListener("pagehide", out);
    window.removeEventListener("pageshow", back);
    document.getElementById(COVER)?.remove();
  };
}
