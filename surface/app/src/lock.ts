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
import { HELD, SHORT, type One } from "./life";
import { NO_NAME } from "./sums";

export const isLocked = (area: string | null | undefined) => area === "health";
// An item of the board has no mark of its own, so one that waits on him is locked as its card is, and so is all of health.
export const isKept = (i: { area: string; move: string }) => isLocked(i.area) || i.move === "you";
// What of an item may be read now: decided here alone, for its rows, its sheet and the talk list. While the lock is shut a
// kept one is only its part of life. One filed under Money, whatever its words, and one elsewhere that quotes an amount keep
// their name, unless the amount is in it, and no other words.
type Words = { title: string; area: string; move: string; status?: string; waits?: string | null; done?: string };
// A currency, or a number of hundreds or more. One like a year counts only near a word for paying, and "grand" always. In
// doubt it counts. The number of a PR, an error or a "#" doesn't, unless it is written as a sum or a word for
// paying is there. "Issue 1200" may be a verb, so it counts too.
// The one list of words for money. Those in BESIDE mean something else too, so they are money only beside a number. Pounds are a weight here.
const MONEYS = "usd|eur|gbp|dollars?|bucks?|euros?|cents?|quid";
const BESIDE = "cad|aud|nzd|chf|jpy|cny|inr|mxn|sek|nok|dkk|yen|pesos?|rupees?|francs?";
// A number as a sum is written: "k" and "m" touch it ("20 K cups" are cups), a word may not.
const NUM = "\\d(?:[\\d,.]*\\d)?(?:[km]|\\s?(?:grand|hundred|thousand|million|billion))?";
const MARKED = `(?:(?:\\b[a-z]{1,2})?\\p{Sc}|\\b(?:${MONEYS}|${BESIDE}))\\s?${NUM}\\b`;
const COUNTED = `(?<![\\d,.])${NUM}\\s?(?:\\p{Sc}|(?:${MONEYS}|${BESIDE})\\b)`;
const CURRENCY = new RegExp(`\\p{Sc}|(?:^|[^a-z])(?:${MONEYS})(?![a-z])|${MARKED}|${COUNTED}`, "iu");
const NUMBERED = /(?:#|\b(?:prs?|errors?)\s?#?)\s?\d+(?![\da-z]|[,.]\d|[\s-]?(?:k|grand|hundred|thousand|million)\b)/giu;
const SUM = /\d[,.]\d{3}(?!\d)|\d\s?k\b|\b(?!(?:19|20)\d\d\b)\d{3,}|\b(?:hundred|thousand|million)s?\b/iu;
const GRAND = /(?:\d|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\w+teen|(?:twen|thir|for|fif|six|seven|eigh|nine)ty|half a|(?:few|couple)(?: of)?))[\s-]?grand\b/iu;
// Any other "grand" is one too, whatever it stands before.
const A_GRAND = /\bgrands?\b/iu;
// The one list of words for paying. A "fine" is one only where it isn't "good": "works fine" is no sum.
const FINE = "fine[sd]|(?:an?|the|this|that|parking|speeding|library|late) fine(?! (?!(?:is|was|of|for|to|due|came|comes)\\b)\\p{L})|fine(?=:? (?:of )?\\d)";
const PAY = `\\b(?:quot(?:e|es|ed|ing)|cost(?:s|ing)?|pay(?:s|ing|ments?)?|paid|ow(?:e|es|ed|ing)|deposit(?:s|ed)?|total(?:s|ed|ing|ling)?|rent(?:s|ed|al)?|(?:refund|fee|bill|loan)(?:s|ed|ing)?|(?:invoic|pric|charg)(?:e|es|ed|ing)|(?:balance|wage|mortgage|premium)s?|salar(?:y|ies)|tax(?:es|ed)?|budget(?:s|ed|ing)?|spen(?:t|d|ds|ding)|worth|${FINE})\\b`;
// Up to three words between, in one sentence. One that is no year of these is an amount however far off in it. No year is
// told from an amount by the words round it: "Pay 2035 tax" may be either.
const GAP = '\\s,:=#()~/"\u2013\u2014-';
const NEAR = `(?:[${GAP}]+[^\\s,:;.!?=-]+){0,3}[${GAP}]+`;
const FAR = `(?:[${GAP}]+[^;.!?${GAP}]+)*[${GAP}]+`;
const beside = (year: string, gap: string) => `${PAY}${gap}${year}|${year}${gap}${PAY}`;
const PAID = new RegExp(`${beside("\\b(?:19|20)\\d\\d\\b", NEAR)}|${beside("\\b(?:19\\d|20[014-9])\\d\\b", FAR)}`, "iu");
const PAYING = new RegExp(PAY, "iu");
function quotes(words?: string | null): boolean {
  if (!words) return false;
  const said = words.replace(/\b(approx|incl)\./giu, "$1 ");
  const rest = PAYING.test(said) ? said : said.replace(NUMBERED, " ");
  return CURRENCY.test(said) || [SUM, GRAND, A_GRAND, PAID].some((r) => r.test(rest));
}
const isMoney = (i: Words) => i.area === "money";
const names = (i: Words) => quotes(i.title) || (isMoney(i) && /\b(?!(?:19|20)\d\d\b)\d/.test(i.title));
export const isHeld = (i: Words) => isKept(i) || isMoney(i) || [i.title, i.status, i.waits, i.done].some(quotes);
// held: the row says HELD where its reason would be, so it doesn't look like one nobody knows.
export { HELD };
// The board's own trade words are never shown: a sentence with one is left out.
const TRADE = /\b(?:[Ss]hip cards?|PRs?|CI|pull requests?)\b/;
// When only some of it is left out, that is said.
export const plain = (words?: string | null): string | null => {
  const all = (words ?? "").trim().split(/(?<=[.!?])\s+/), kept = all.filter((s) => !TRADE.test(s)), said = kept.join(" ");
  return said && kept.length < all.length ? `${said}${/[.!?]$/.test(said) ? "" : "."} Part of this has no plain words yet.` : said || null;
};
export const inWords = (words: string | null | undefined, none = "") => plain(words) ?? (words?.trim() ? "No plain words for it yet" : none);
// A big project as Today has it: no amount of money, lock open or not. One bare number of three digits is a name's ("Course 360"),
// unless a word for paying is there.
const LONE = /(?<![\d,.])\d{3}(?![,.]?\d|[\s-]?(?:k|grand|hundred|thousand|million)\b)/giu;
const priced = (s?: string | null, lone = LONE) => !!s && (CURRENCY.test(s) || quotes(PAYING.test(s) ? s : s.replace(lone, " ")));
// In an event or a place a bare number is a flight, a room or a street, up to five digits.
const ROOM = new RegExp(LONE.source.replace("{3}", "{3,5}"), "giu");
// The one amount that may be taken out, and the small word it hangs on: a number with its mark or its word for money on it, whole.
const ON = "for|of|at|to";
const ONE = new RegExp(`(?:\\b(?:${ON})\\s+)?(?:(?:\\b[a-z]{1,2})?\\p{Sc}\\s?${NUM}(?:\\s?(?:${MONEYS}|${BESIDE})\\b)?|(?<![\\d,.])${NUM}\\s?(?:\\p{Sc}|(?:${MONEYS})\\b|(?:${BESIDE})\\b(?!\\s*[\\p{L}\\d])))`, "iu");
// A number, in words too, that runs into it may be more of the same sum ("$400-500", "4 500 €", "3 x $50"). Only "Data 360, $200" is two things.
const SPOKEN = "\\d|\\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\\w+teen|(?:twen|thir|for|fif|six|seven|eigh|nine)ty|dozens?|half)\\b";
const ANY = new RegExp(SPOKEN, "iu"), RUNS_IN = new RegExp(`(?:${SPOKEN})[^\\p{L}\\d]*(?:x\\s*)?$`, "iu"), APART = /(?<![\d,.])\d{3}, $/u;
// Small words that say nothing without what came after them, or before.
const HANGS = new RegExp(`\\b(?:an?|the|and|or|than|by|from|with|in|on|under|over|below|above|between|about|around|up|is|was|least|most|maybe|only|just|${ON})[^\\p{L}\\d]*$`, "iu"), HUNG = /^(?:\s*\/|[^\p{L}\d]*(?:of|per|each|apiece|more|off|(?:and|or) (?:up|under|over|more|less))\b)/iu;
// Every word Today draws or says that isn't the site's own goes through here: what it says with its one amount out of it, or `bare`.
// Nothing of a number is ever left: one cut in two, a second one after it, or an amount still there is `bare`.
export function noSum<T extends string | null | undefined>(s: T, bare: string, calendar = false): T | string {
  const lone = calendar ? ROOM : LONE;
  if (!s || !priced(s, lone)) return s;
  const sum = PAYING.test(s) ? null : ONE.exec(s), before = sum ? s.slice(0, sum.index) : "", after = sum ? s.slice(sum.index + sum[0].length) : "";
  if (!sum || ANY.test(after) || (RUNS_IN.test(before) && !(APART.test(before) && /^\p{Sc}/u.test(sum[0]))) || HANGS.test(before) || HUNG.test(after)) return bare;
  const start = before.trim().split(/(?<=[^\s,;:(/&+\u2013\u2014-])(?=[\s,;:(/&+\u2013\u2014-]*$)/u)[0]!, end = after.replace(/^[\s)]+/, (c) => (c.includes(" ") ? " " : ""));
  const left = /\p{L}/u.test(after) ? (/[\p{L}\d]/u.test(start) ? start + end : end.replace(new RegExp(`^(?:[^\\p{L}\\d]|(?:${ON})\\b)+`, "iu"), "")) : start;
  return !/\p{L}{2}/u.test(left) || priced(left, lone) ? bare : left;
}
export const sumless = (t: One): One => {
  const less = (s: string) => noSum(s, SHORT);
  const name = noSum(t.t, NO_NAME[t.a]);
  if (t.mine) t = { ...t, mine: less(t.mine) };
  return { ...t, t: name, choice: t.choice && { ...t.choice, q: priced(t.choice.q) ? name : t.choice.q }, next: t.next && less(t.next), whom: priced(t.whom) ? undefined : t.whom, steps: t.steps?.map((s) => ({ ...s, t: less(s.t) })) };
};
export function told(i: Words, open: boolean): { title: string; status: string | null; waits: string | null; held: boolean } {
  if (open || !isHeld(i)) return { title: i.title, status: plain(i.status), waits: inWords(i.waits) || null, held: false };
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
// device: when the yes was, and the device and passkey it was for; anything else there opens nothing. Where nothing can be
// stored, a yes holds for this visit. seen: the latest time this device's clock has shown since, written at most once a minute.
// A clock set back: to before the yes, it shuts, but for a moment (JUMP_MS), as a phone puts its clock right. To a time after it, an open page counts on by the browser's steady clock,
// which a phone may stop while it sleeps; a page loaded anew goes by seen: well before it, the yes is over. Between seen and
// 4:00 AM it can't tell, so BACK_MS gives nothing away, and a phone that puts its clock right isn't asked again.
export const LOCK_KEY = "cain-lock-yes";
export const DAY_MS = 24 * 60 * 60_000;
const JUMP_MS = 5000;
const BACK_MS = 10 * 60_000;
const SEEN_MS = 60_000;
const LOOK_MS = 15_000; // how often an open lock is looked at, so a wake that says nothing leaves it open no longer than this
export type Holder = { device: string; passkey: string; free: boolean };
type Yes = { at: number; seen: number; device: string; passkey: string };
function nextFour(at: number): number {
  const four = new Date(at);
  four.setHours(4, 0, 0, 0);
  if (four.getTime() <= at) four.setDate(four.getDate() + 1);
  return four.getTime();
}
export const endOf = (at: number) => Math.min(nextFour(at), at + DAY_MS); // the night the clocks go back has 25 hours
// A yes a moment ahead of the clock counts only on the same side of 4:00 AM.
const lasts = (at: number, now: number) => at - JUMP_MS <= now && now < endOf(at) && nextFour(now) === nextFour(at);
function keep(yes: Yes) {
  try {
    localStorage.setItem(LOCK_KEY, JSON.stringify(yes));
  } catch {}
}
// What is stored, when it is this holder's. Another's is never read, nor thrown away: it may be a newer tab's.
function stored(of: Holder | null): Partial<Yes> | null {
  try {
    const yes: Partial<Yes> | null = JSON.parse(localStorage.getItem(LOCK_KEY) ?? "null");
    return of && yes?.device === of.device && yes.passkey === of.passkey ? yes : null;
  } catch {
    return null;
  }
}
// Where it can't be taken away the page shuts all the same.
function drop(of: Holder | null) {
  try {
    if (stored(of)) localStorage.removeItem(LOCK_KEY);
  } catch {}
}
function kept(of: Holder | null): number | null {
  const { at, seen } = stored(of) ?? {};
  if (typeof at !== "number" || typeof seen !== "number" || !Number.isSafeInteger(at)) return null;
  return lasts(at, Date.now()) && Date.now() >= seen - BACK_MS ? at : null;
}
// The clock has shown this time: a yes from before it can't be had back by setting the clock back.
function saw(every: number) {
  const was = stored(holder);
  if (holder && yes && was?.at === yes.at && Date.now() - (was.seen ?? 0) >= every) keep({ at: yes.at, seen: Date.now(), device: holder.device, passkey: holder.passkey });
}

export type State = "shut" | "asking" | "failed" | "open";
let state: State = "shut";
let holder: Holder | null = null;
let yes: { at: number; steady: number } | null = null; // the yes this page goes by, on both clocks
let asked = 0;
let since = { at: 0, steady: 0 }; // when the passkey was last asked for
let timer: ReturnType<typeof setTimeout> | undefined;
let cover = () => {}; // draws the cover, once the page is watched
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
  if (typeof document !== "undefined" && document.visibilityState === "hidden") cover();
  set("open");
  settle();
}
// How long a request has left, by whichever clock ran on further. None once the clock was set back: its start can't be told.
function left(from: typeof since): number {
  const gone = Date.now() - from.at;
  return gone < -JUMP_MS ? 0 : ASK_MS - Math.max(gone, performance.now() - from.steady);
}
// Shuts it once its yes has run out, unless he has said another in another tab, which ends a request here too.
function settle() {
  clearTimeout(timer);
  if (holder?.free) return;
  if (state === "open" && yes) {
    const steady = yes.at + performance.now() - yes.steady;
    if (lasts(yes.at, Date.now()) && lasts(yes.at, steady)) {
      timer = setTimeout(settle, Math.min(LOOK_MS, endOf(yes.at) - Math.max(Date.now(), steady)));
      return saw(SEEN_MS);
    }
  }
  const at = kept(holder);
  if (at !== null && at !== yes?.at) return opened(at);
  if (state === "asking") {
    // A phone can drop a request and never say so. Past its own time it is over, so he can ask again.
    if (left(since) > 0) return void (timer = setTimeout(settle, left(since)));
    asked++;
    return shut();
  }
  if (state !== "open") return;
  drop(holder);
  shut();
}
// Asked outside any drawing, as he taps.
export const lockNow = (): State => (settle(), state);
// Whose lock it is, once the device is read (null: it has no passkey, or was taken off his list).
export function hold(to: Holder | null) {
  if (!to && !holder) return;
  clearTimeout(timer);
  if (to?.device !== holder?.device || to?.passkey !== holder?.passkey) drop(holder);
  [holder, yes] = [to, null];
  if (to?.free) return set("open");
  const at = kept(to);
  if (at !== null) return opened(at);
  drop(to);
  shut();
}
export async function unlock(ask: () => Promise<boolean>): Promise<void> {
  if (lockNow() === "open" || state === "asking") return;
  const mine = ++asked;
  const start = (since = { at: Date.now(), steady: performance.now() });
  set("asking");
  settle();
  const yes = await ask().catch(() => false);
  // Shut again while it was asking: a late yes opens nothing, not even while a newer question stands.
  if (mine !== asked || now() !== "asking") return;
  clearTimeout(timer);
  // The page may have slept since: an answer that late is no yes of now.
  if (left(start) <= 0) return shut();
  if (!yes) return set("failed");
  const at = Date.now();
  if (holder) keep({ at, seen: at, device: holder.device, passkey: holder.passkey });
  opened(at);
}

const COVER = "cover";
// Watches the site going out of sight. While it is, and there is a lock and it is open, a plain sheet covers the page, so the picture the
// phone keeps for its app switcher shows none of it, as far as the browser draws it in time. Coming back, the lock is
// settled first and the cover taken off after. The clock is read then, since a phone stops timers in the background, and at
// each of WAKES, before the page acts on it: a page can sleep in full view. Being idle shuts nothing. "storage" is another tab's yes.
const WAKES = ["focus", "resume", "online", "storage", "pointerdown", "touchstart", "keydown"];
export function watchAway(color: () => string): () => void {
  let away = false;
  cover = () => {
    if (holder?.free || document.getElementById(COVER)) return;
    const over = document.createElement("div");
    over.id = COVER;
    over.style.cssText = `position:fixed;inset:0;z-index:2147483647;background:${color()}`;
    document.body.appendChild(over);
  };
  const out = () => {
    away = true;
    if (state === "open") saw(0);
    if (state !== "shut") cover();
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
  for (const w of WAKES) window.addEventListener(w, settle, { capture: true, passive: true });
  return () => {
    for (const w of WAKES) window.removeEventListener(w, settle, true);
    cover = () => {};
    document.removeEventListener("visibilitychange", turn);
    window.removeEventListener("pagehide", out);
    window.removeEventListener("pageshow", back);
    document.getElementById(COVER)?.remove();
  };
}
