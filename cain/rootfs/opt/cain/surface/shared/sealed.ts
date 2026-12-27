// A sealed page: one body the house makes for his added devices alone, replaced whole, at an address of its own on
// the Worker. His calendar (calendar.ts) is the first, the mail he owes (mail.ts) the second. Each is a road: a row
// of names, sizes and a shape check. Everything else is here, once, so a fix to one is a fix to both.
// Sealed as his talk is (talk.ts): one new content key a parcel, wrapped for each added device by ECDH between the
// Pi's inbox key and that device's box key, so opening it also proves the Pi made it. A road's own purpose, HKDF info
// and signature prefix: no parcel of one road opens, or uploads, as another's, and none as a talk entry.
import { canonical, isPlainObject } from "./canonical";
import { instant } from "./instant";
import { agreed, b64Bytes, enc, exactly, isB64, isIv, jsonOf, KEYS_MAX, openWith, own, randomBytes, sealWith, WRAP_FIELDS } from "./talk";
import { isDeviceId, isNonce } from "./v6";

export interface Names<P extends string = string> {
  purpose: P; // in the parcel, in the open, and under every seal
  info: string; // HKDF info for the key that wraps the content key
  signedAs: string; // first in the bytes an upload's signature covers. The same key signs the snapshot, whose bytes start with "{"
  path: string; // its address on the Worker, and the name the Worker keeps it under
  name: string; // in a refusal: "calendar"
  over: string; // how a body past bodyMax is refused, before its size
  bodyMax: number; // the canonical body, in UTF-8
  padStep: number; // the body is padded to a whole number of these, so its size says little; bodyMax itself says nothing
  parcelMax: number; // the whole signed upload, as JSON
}
export interface Road<B, P extends string = string> extends Names<P> {
  problem(body: unknown): string | null; // names a field and a place, never his words, so it can be logged
  known(body: B): B; // only the fields the road decided on
  made(body: B): string; // when the house put the body together: a moment
}

// The sealed pages a side takes, by path. No two share a purpose, an info, a signature prefix, a path or a name, so none
// passes as another; a path is one lower-case word.
export function roads<R extends Names>(list: readonly R[]): Readonly<Record<string, R>> {
  for (const f of ["purpose", "info", "signedAs", "path", "name"] as const)
    if (new Set(list.map((r) => r[f])).size < list.length) throw new Error(`two sealed pages share a ${f}`);
  if (list.some((r) => !/^\/[a-z]+$/.test(r.path))) throw new Error("a sealed page's path is one lower-case word");
  return Object.fromEntries(list.map((r) => [r.path, r]));
}

export interface Sealed<P extends string = string> {
  v: 1;
  purpose: P;
  at: string; // the body's own `made`, said in the open: an older one never replaces a newer. Sealed with the body too, so
  // a page left with an old parcel can always show its true age
  n: number; // when it was sealed, in milliseconds, never before `at` and always past the one before: none goes up twice
  id: string; // 16 random bytes, hex: new each parcel
  iv: string;
  ct: string; // AES-GCM of the padded body under the content key; associated data {v, purpose, at, n, id}
  keys: Record<string, { iv: string; wrapped: string }>; // device id -> the content key sealed for that device
}
export const PARCEL_FIELDS = ["v", "purpose", "at", "n", "id", "iv", "ct", "keys"] as const;
export const PARCEL_V = 1;

// What the link uploads: the parcel, signed with the key that signs the snapshot. The Worker takes no other, so the
// push token alone can't put an old or a made-up parcel in its place and freeze the page.
export interface SignedParcel<P extends string = string> {
  parcel: Sealed<P>;
  key_id: string;
  sig: string; // Ed25519 over uploadBytes, base64
}
export const uploadBytes = <P extends string>(road: Names<P>, parcel: Sealed<P>, key_id: string): Uint8Array => enc.encode(road.signedAs + canonical({ key_id, parcel }));
// A GET names the device that asks. One that isn't among the parcel's devices is told so (410, this error): it was
// removed, or hasn't sent its box key yet, and the page wipes the copy it keeps.
export const DEVICE_HEADER = "x-surface-device";
export const NOT_A_DEVICE = "not a device";

// Every moment is one form, UTC to the second ("2027-01-05T19:30:00Z"), so two compare as text. Every day is
// "2027-01-05", at home.
const MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
export const isMoment = (v: unknown): v is string => typeof v === "string" && MOMENT.test(v) && !Number.isNaN(instant(v));
export const isDay = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(instant(`${v}T00:00:00Z`));
export const dayNumber = (d: string) => Date.parse(`${d}T00:00:00Z`) / 86_400_000;
// The day a moment falls on at home, or null when no engine here knows the zone.
export function dayAt(tz: unknown): ((moment: string) => string) | null {
  if (typeof tz !== "string" || !/^[A-Za-z0-9_+\-/]{1,64}$/.test(tz)) return null;
  try {
    const f = new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
    return (moment) => {
      const p = Object.fromEntries(f.formatToParts(instant(moment)).map((x) => [x.type, x.value]));
      return `${p.year}-${p.month}-${p.day}`;
    };
  } catch {
    return null;
  }
}

export function parcelProblem<P extends string>(road: Names<P>, p: unknown): string | null {
  if (!isPlainObject(p) || !exactly(p, PARCEL_FIELDS)) return `not exactly a ${road.name} parcel's fields`;
  if (p.v !== PARCEL_V || p.purpose !== road.purpose) return `not a version 1 ${road.name} parcel`;
  if (!isMoment(p.at)) return "at: not a moment";
  if (!Number.isSafeInteger(p.n) || (p.n as number) < 1) return "n: not a whole number from 1";
  if (!isNonce(p.id)) return "id: not 32 hex digits";
  if (!isIv(p.iv)) return "iv: not 12 bytes";
  if (!isB64(p.ct, Math.ceil((road.bodyMax + 16) / 3) * 4)) return `ct: not sealed text of a ${road.name}'s size`;
  const k = p.keys;
  if (!isPlainObject(k) || Object.keys(k).length > KEYS_MAX) return `keys: not at most ${KEYS_MAX} devices`;
  for (const [dev, w] of Object.entries(k)) {
    if (!isDeviceId(dev)) return "keys: not keyed by device id";
    if (!isPlainObject(w) || !exactly(w, WRAP_FIELDS) || !isIv(w.iv) || !b64Bytes(w.wrapped, 48)) return "keys: not a sealed content key";
  }
  return null;
}

type Head = Pick<Sealed, "at" | "n" | "id">;
const head = <P extends string>(road: Names<P>, p: Head) => ({ v: PARCEL_V, purpose: road.purpose, at: p.at, n: p.n, id: p.id }) as const;
const bodyAad = (road: Names, p: Head) => enc.encode(canonical(head(road, p)));
const keyAad = (road: Names, p: Head, device: string) => enc.encode(canonical({ ...head(road, p), device }));

// The body's bytes with spaces after them up to the next whole step, which JSON reads past.
// A body's bytes as sealed. A road that caps its size in its own shape check measures with this, so the two never disagree.
export const bodyBytes = (body: unknown): Uint8Array => enc.encode(canonical(body));
export function padded<B>(road: Road<B>, body: B): Uint8Array {
  const plain = bodyBytes(body);
  if (plain.length > road.bodyMax) throw new Error(`${road.over} ${road.bodyMax} bytes`);
  const out = new Uint8Array(Math.ceil(plain.length / road.padStep) * road.padStep).fill(0x20);
  out.set(plain);
  return out;
}

// Seals a body for exactly the devices in `boxes` (id -> raw box public key). A device not in it can't open this parcel
// or any later one. `n`: past every one sealed before. Throws, naming no word of his, on a body no device would take,
// one made after `n`, or more devices than a parcel may hold: a device is never left out quietly.
export async function seal<B, P extends string>(road: Road<B, P>, inboxPriv: CryptoKey, body: B, boxes: Record<string, string>, n = Date.now()): Promise<Sealed<P>> {
  const wrong = road.problem(body) ?? (!isMoment(road.made(body)) ? "made: not a moment" : Date.parse(road.made(body)) > n ? "made: after it is sealed" : null);
  if (wrong) throw new Error(wrong);
  const devices = Object.keys(boxes).sort();
  if (devices.length > KEYS_MAX) throw new Error(`more than ${KEYS_MAX} devices`);
  const h = { at: road.made(body), n, id: Array.from(randomBytes(16), (b) => b.toString(16).padStart(2, "0")).join("") };
  const raw = randomBytes(32);
  const ck = await crypto.subtle.importKey("raw", own(raw), "AES-GCM", false, ["encrypt"]);
  const { iv, ct } = await sealWith(ck, padded(road, road.known(body)), bodyAad(road, h));
  const keys: Sealed["keys"] = {};
  for (const device of devices) {
    const wk = await agreed(inboxPriv, boxes[device], enc.encode(h.id), road.info);
    const w = await sealWith(wk, raw, keyAad(road, h, device));
    keys[device] = { iv: w.iv, wrapped: w.ct };
  }
  return { ...head(road, h), iv, ct, keys };
}

// Opens a parcel on a device. `inbox` is the Pi's key from the signed snapshot (talk.inbox), never from the parcel.
// "not-for-this-device": this device isn't among its keys (not added yet, or removed). "unreadable": it is, but it
// doesn't open or isn't this road's body. Only the fields the road knows come out, whatever version sealed it.
export async function open<B, P extends string>(road: Road<B, P>, boxPriv: CryptoKey, inbox: string, device: string, p: Sealed<P>): Promise<B | "not-for-this-device" | "unreadable"> {
  try {
    if (parcelProblem(road, p)) return "unreadable";
    if (!Object.hasOwn(p.keys, device)) return "not-for-this-device";
    const w = p.keys[device];
    const wk = await agreed(boxPriv, inbox, enc.encode(p.id), road.info);
    const raw = await openWith(wk, w.iv, w.wrapped, keyAad(road, p, device));
    if (!raw || raw.length !== 32) return "unreadable";
    const ck = await crypto.subtle.importKey("raw", own(raw), "AES-GCM", false, ["decrypt"]);
    const body = jsonOf(await openWith(ck, p.iv, p.ct, bodyAad(road, p)));
    if (road.problem(body) || road.made(body as B) !== p.at) return "unreadable";
    return road.known(body as B);
  } catch {
    return "unreadable";
  }
}

// Whether `next` may take the place of `held`; the Worker and the device both ask it. Its number must be higher, so one
// sent again never does, and its body no older. The same body may be sealed again (`at` equal), on purpose: that is how
// a device he removed drops out, once the site has taken it.
export const replaces = (next: Pick<Sealed, "at" | "n">, held: Pick<Sealed, "at" | "n"> | null | undefined): boolean =>
  !held || (next.n > held.n && next.at >= held.at);
