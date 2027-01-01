// This device's two keys for answering from the site (org/projects/surface/answer-on-site-spec.md, Keys):
// the device key (WebCrypto ECDSA P-256, made non-extractable and kept in IndexedDB) and the passkey (a
// platform WebAuthn credential on RP_ID with Face ID or Windows Hello). Set-up makes both, signs the
// enrollment with the device key and posts it; only his Add it tap in Discord pins them on the Pi.
// Talking to Cain on the site (Cain 0.29.0, shared/talk.ts) adds a third: the box key (WebCrypto ECDH P-256, its
// private half non-extractable), kept beside the device key. Its public half rides in envelopes the device key
// signs, so his Add it tap vouches for it with no new tap. Set-up makes it before the enrollment is posted. A
// device set up before it gets one the first time it is loaded (withBox), never a new enrollment.
import {
  ANSWER_V,
  COSE_ES256,
  deviceIdOf,
  enrollCode,
  envelopeProblem,
  PURPOSE_ENROLL,
  RP_ID,
  signWithDevice,
  bytesOf,
  toBase64url,
  type Answer,
  type Enroll,
  type Envelope,
} from "../../shared/answer";
import { type Parcel, parcelProblem, replaces } from "../../shared/calendar";
import { toBase64 } from "../../shared/canonical";
import { makeBoxPair } from "../../shared/talk";
import { askFor } from "./lock";
import { browserOf, challengeNow, DEVICES_PATH, isComputer, newNonce, postEnvelope, systemOf, type Failure, type Posted } from "./answers";
import { spent } from "./sealed-keep";

// What IndexedDB keeps for this device. The key pair is a CryptoKeyPair (its private half never leaves
// the browser); the device id and the passkey's credential id are what a tap needs, loaded before any tap.
export interface StoredDevice {
  pair: CryptoKeyPair;
  id: string; // the device id (shared/answer.ts deviceIdOf)
  credential: string; // the passkey's credential id, base64url
  code: string; // the six digits shown at set-up and on the Discord card
  made: string; // ISO
  // The box key pair (talk): what the Pi seals the conversation to for this device, and what seals his
  // messages to the Pi. Absent on a device set up before Cain 0.29.0 until withBox adds it.
  box?: CryptoKeyPair;
  enroll?: Envelope; // kept before it is posted, to send it again as it is until home surely has it
  nonce?: string; // its enrollment's, which home answers by
  // Home's time on the board seen when it was made, and on the first newer one: how long it has waited, by home's clock alone.
  after?: string;
  from?: string;
  here?: string[]; // only for a passkey the browser said it made on this device: its transports, exactly as given
}

const DB = "cain-answers";
const STORE = "device";
const KEY = "this";
const NEXT = "next"; // a second set-up of this same browser, until his list has it. The one above is used until then

function openDb(idb: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = idb.open(DB, 1);
    r.onupgradeneeded = () => {
      if (!r.result.objectStoreNames.contains(STORE)) r.result.createObjectStore(STORE);
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function withStore<T>(idb: IDBFactory, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb(idb);
  try {
    return await new Promise<T>((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const r = fn(t.objectStore(STORE));
      t.oncomplete = () => resolve(r.result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  } finally {
    db.close();
  }
}

const isStored = (v: unknown): v is StoredDevice => {
  const d = v as StoredDevice;
  return !!d && typeof d === "object" && !!d.pair && !!d.pair.privateKey && typeof d.id === "string" && typeof d.credential === "string" &&
    typeof d.code === "string" && typeof d.made === "string" && (d.box === undefined || (!!d.box && !!d.box.privateKey && !!d.box.publicKey));
};

export async function loadDevice(idb: IDBFactory): Promise<StoredDevice | null> {
  try {
    const v = await withStore(idb, "readonly", (s) => s.get(KEY));
    return isStored(v) ? v : null;
  } catch {
    return null;
  }
}

// Kept in place of `from`, the device this tab knows of (null: none), and says which one is kept: another that is stored
// by now is another tab's set-up, and stays.
export const saveDevice = (idb: IDBFactory, d: StoredDevice, from: string | null = null) =>
  changeAt(idb, KEY, (cur, s, done) => (cur && cur.id !== from ? done(cur) : (done(d), s.put(d, KEY))));

// This device's record as it stands after `to` had its say: read, changed and written in one transaction, so another
// tab's change is never undone. `to` gives null to leave it. Null, with nothing written, when it can't be read or
// saved, or it is another device's by now.
export async function changeDevice(idb: IDBFactory, id: string, to: (cur: StoredDevice) => StoredDevice | null): Promise<StoredDevice | null> {
  let out: StoredDevice | null = null;
  try {
    await withStore(idb, "readwrite", (s) => {
      const r = s.get(KEY);
      r.onsuccess = () => {
        const cur: unknown = r.result;
        if (!isStored(cur) || cur.id !== id) return;
        const next = to(cur);
        if (next) s.put(next, KEY);
        out = next ?? cur;
      };
      return r;
    });
    return out;
  } catch {
    return null;
  }
}

// The device with its box key: as it is when it has one, else with a new one made (private half non-extractable) and
// added to the stored record, only if it is still this device (same id and credential) with no box key yet; one
// already there is kept. Null when the key can't be made or saved, or the device was cleared or replaced meanwhile:
// the conversation then stays closed to this device.
export async function withBox(idb: IDBFactory, d: StoredDevice): Promise<StoredDevice | null> {
  if (d.box) return d;
  let box: CryptoKeyPair;
  try {
    box = await makeBoxPair();
  } catch {
    return null;
  }
  const out = await changeDevice(idb, d.id, (cur) => (cur.box || cur.credential !== d.credential ? null : { ...cur, box }));
  return out?.box && out.credential === d.credential ? out : null;
}

// Each is one transaction, so two tabs never undo each other.
async function changeAt(idb: IDBFactory, at: string, fn: (cur: StoredDevice | null, s: IDBObjectStore, done: (d: StoredDevice | null) => void) => void): Promise<StoredDevice | null> {
  let out: StoredDevice | null = null;
  await withStore(idb, "readwrite", (s) => {
    const r = s.get(at);
    r.onsuccess = () => fn(isStored(r.result) ? r.result : null, s, (d) => (out = d));
    return r;
  });
  return out;
}
// The set-up that waits beside the device in use.
export const nextStore = (idb: IDBFactory) => ({
  load: () => changeAt(idb, NEXT, (cur, _, done) => done(cur)),
  // The first one stays: home holds one at a time, the first it was sent. So does a device another tab has taken up in
  // place of `from`, the one this tab knows of.
  add: (d: StoredDevice, from: string | null) =>
    changeAt(idb, NEXT, (cur, s, done) => {
      if (cur) return done(cur);
      const r = s.get(KEY);
      r.onsuccess = () => (isStored(r.result) && r.result.id !== from ? done(r.result) : (done(d), s.put(d, NEXT)));
    }),
  drop: (id: string) => changeAt(idb, NEXT, (cur, s) => cur?.id === id && s.delete(NEXT)),
  // A board was seen while it waits (StoredDevice.after, from).
  saw: (id: string, at: string) =>
    changeAt(idb, NEXT, (cur, s, done) => {
      if (cur?.id !== id) return;
      const d = !cur.after ? { ...cur, after: at } : !cur.from && Date.parse(at) > Date.parse(cur.after) ? { ...cur, from: at } : cur;
      if (d !== cur) s.put(d, NEXT);
      done(d);
    }),
  // It becomes this device, in place of the one before, or did in another tab. Null when it is neither.
  take: (id: string) =>
    changeAt(idb, NEXT, (cur, s, done) => {
      if (cur?.id === id) return void (s.put(cur, KEY), s.delete(NEXT), done(cur));
      const r = s.get(KEY);
      r.onsuccess = () => isStored(r.result) && r.result.id === id && done(r.result);
    }),
});

// The site has this set-up's enrollment, so none is left to send again. The one that waits first: it can only move to the other.
export async function dropEnroll(idb: IDBFactory, id: string): Promise<void> {
  for (const at of [NEXT, KEY]) await changeAt(idb, at, (cur, s) => cur?.id === id && cur.enroll && s.put({ ...cur, enroll: undefined }, at)).catch(() => null);
}

// Takes this tab's device (null: it knows of none) out, or puts back the one it took the place of. Another tab's stays.
export async function clearDevice(idb: IDBFactory, id: string | null, back?: StoredDevice | null): Promise<void> {
  await changeAt(idb, KEY, (cur, s) => {
    if (cur && cur.id !== id) return;
    if (back) return void (cur && s.put(back, KEY));
    for (const k of [CALENDAR, NEXT, KEY]) s.delete(k);
  }).catch(() => null);
}

// --- the calendar, for the service worker ---------------------------------------------------------

// What the service worker needs to word a reminder with nobody at the site (public/sw.js): the sealed parcel this
// device last opened and home's public box key, kept beside the device's own record, which holds its id and its box
// key. The app's own copy is in localStorage (src/data.ts), which a service worker can't read. Sealed here as
// there: only the box key, which never leaves this browser, opens it.
export interface KeptCalendar {
  device: string;
  inbox: string;
  parcel: Parcel | null; // null once it was past its time (src/sealed-keep.ts): home's key stays, so a newer one can be read
}
const CALENDAR = "calendar";
const isKept = (v: unknown): v is KeptCalendar => {
  const c = v as KeptCalendar;
  return !!c && typeof c === "object" && typeof c.device === "string" && typeof c.inbox === "string" && !!c.inbox && (c.parcel === null || parcelProblem(c.parcel) === null);
};
// Reads what is kept and, in the same transaction, puts what `next` makes of it: undefined leaves it, null deletes it.
async function changeCalendar(idb: IDBFactory, next: (cur: KeptCalendar | null) => KeptCalendar | null | undefined): Promise<void> {
  try {
    await withStore(idb, "readwrite", (s) => {
      const r = s.get(CALENDAR);
      r.onsuccess = () => {
        const to = next(isKept(r.result) ? r.result : null);
        if (to) s.put(to, CALENDAR);
        else if (to === null && r.result !== undefined) s.delete(CALENDAR);
      };
      return r;
    });
  } catch {}
}
export async function loadCalendar(idb: IDBFactory): Promise<KeptCalendar | null> {
  try {
    const v = await withStore(idb, "readonly", (s) => s.get(CALENDAR));
    return isKept(v) ? v : null;
  } catch {
    return null;
  }
}
// Over none, over another device's, or over an older one of this device's: never an older parcel over a newer.
export const keepCalendar = (idb: IDBFactory, c: KeptCalendar & { parcel: Parcel }) =>
  isKept(c) ? changeCalendar(idb, (cur) => (!cur || cur.device !== c.device || replaces(c.parcel, cur.parcel) ? c : undefined)) : Promise.resolve();
// Wiped with the app's copy: all of it, or with `but` any that isn't that device's, and that device's parcel past its time.
export const dropCalendar = (idb: IDBFactory, but?: string) => changeCalendar(idb, (cur) => (!cur || cur.device !== but ? null : cur.parcel && spent(cur.parcel.at) ? { ...cur, parcel: null } : undefined));

// This browser's own store, as the page uses it (answering.tsx WebEnv).
export const deviceStore = (idb: IDBFactory) => ({
  load: () => loadDevice(idb),
  save: (d: StoredDevice, from: string | null) => saveDevice(idb, d, from),
  clear: (id: string | null, back?: StoredDevice | null) => clearDevice(idb, id, back),
  addBox: (d: StoredDevice) => withBox(idb, d),
  posted: (id: string) => dropEnroll(idb, id),
  keep: (c: Parameters<typeof keepCalendar>[1]) => keepCalendar(idb, c),
  drop: (but?: string) => dropCalendar(idb, but),
  next: nextStore(idb),
});

// --- set-up -------------------------------------------------------------------------------------

export interface SetUpEnv {
  credentials: Pick<CredentialsContainer, "create">;
  ua: string;
  touchPoints: number;
  standalone: boolean;
  post?: (path: string, env: Envelope) => Promise<Posted>;
  // Puts it in this browser before it is posted, and says which one waits there: another tab's may be first.
  keep?: (d: StoredDevice) => Promise<StoredDevice | null>;
  drop?: (id: string) => Promise<unknown>; // takes it out again, once it surely didn't go
  now?: () => Date;
}

export class SetUpError extends Error {
  constructor(public failure: Failure | "nopasskey" | "elsewhere") {
    super(failure);
    this.name = "SetUpError";
  }
}

// Where a passkey is, from what the browser says as it makes or uses one (WebAuthn Level 3, 5.1 and 5.2.1):
// - authenticatorAttachment is what was used this time: "platform", part of this device or a password manager on it,
//   so no phone is needed; "cross-platform", a phone or a security key. It may be null, and one we don't know is null.
//   The browser works it out from the road it really used (Chromium, authenticator_common_impl.cc), so its own word is
//   sure. A password manager that answers in the page instead hands over an object of its own making (Bitwarden's
//   webauthn-utils.ts), with what it likes written on it: "cross-platform" there says nothing, and the key is on this
//   computer or reached from it. Refused, he would have no way in. So only the browser's own object counts for a phone.
// - getTransports() is how the passkey can be reached, not how it just was: a phone's says "internal" too, and so does
//   a synced one, beside "hybrid". So with no attachment it settles only the plain cases.
// What can't be told: which password manager took it, whether a synced one is on his other devices, or why a request
// failed (a refusal, a time-out and no key here are one error). The backup flags say a key may be synced, never where
// it is; the AAGUID names a maker, unproved without attestation, never a place. So neither is read. All of it is the
// browser's word, good for ours only.
export type Where = "here" | "elsewhere" | "unknown";
type Told = { authenticatorAttachment?: string | null; response?: { getTransports?: () => string[] } };
const ROAMS = ["usb", "nfc", "ble", "smart-card", "hybrid"];
const transportsOf = (c: Told): string[] => {
  try {
    return [...(c.response?.getTransports?.() ?? [])];
  } catch {
    return [];
  }
};
export function whereIs(cred: unknown): Where {
  const c = (cred ?? {}) as Told;
  if (!browsersOwn(c)) return "unknown"; // a password manager's own object can say anything
  if (c.authenticatorAttachment === "platform") return "here";
  if (c.authenticatorAttachment === "cross-platform") return "elsewhere";
  const by = transportsOf(c);
  if (!by.length) return "unknown";
  return by.every((t) => t === "internal") ? "here" : by.every((t) => ROAMS.includes(t)) ? "elsewhere" : "unknown";
}
// The browser's own getter reads only what the browser made, and throws on anything else.
function browsersOwn(c: Told): boolean {
  try {
    const own = Object.getOwnPropertyDescriptor(globalThis.PublicKeyCredential.prototype, "authenticatorAttachment")?.get;
    return !!own && (own.call(c), true);
  } catch {
    return false;
  }
}

// A passkey nothing answers to any more: whoever keeps it is told, where the browser can (5.1.10.2), so it isn't
// offered again. One on a phone isn't reached.
export function disown(credentialId: string): void {
  try {
    const api: { signalUnknownCredential?: (o: { rpId: string; credentialId: string }) => Promise<void> } = globalThis.PublicKeyCredential ?? {};
    void api.signalUnknownCredential?.({ rpId: RP_ID, credentialId })?.catch(() => {});
  } catch {}
}

const P256 = { name: "ECDSA", namedCurve: "P-256" } as const;

type Hints = { hints: string[] }; // WebAuthn Level 3, 5.8.7: only what the browser offers first, never what it allows

// The passkey's creation options: this site's RP ID, Face ID or Windows Hello required, ES256 only, no
// attestation. The challenge is random: nothing checks a creation, only the assertions made with it later.
export function createOptions(random: (n: number) => Uint8Array<ArrayBuffer> = (n) => crypto.getRandomValues(new Uint8Array(n))): { publicKey: PublicKeyCredentialCreationOptions & Hints } {
  return {
    publicKey: {
      rp: { id: RP_ID, name: "Cain" },
      user: { id: random(16), name: "Cain", displayName: "Answers to Cain" },
      challenge: random(32),
      pubKeyCredParams: [{ type: "public-key", alg: COSE_ES256 }],
      authenticatorSelection: { authenticatorAttachment: "platform", residentKey: "preferred", userVerification: "required" },
      attestation: "none",
      hints: ["client-device"],
      timeout: 120_000,
    },
  };
}

// Makes the passkey. Asked for before any await, so Safari takes it as part of the tap. On a computer, one that went
// to a phone or a security key is refused here, before anything is kept or posted. A phone or tablet is never refused one.
async function makePasskey(env: SetUpEnv): Promise<{ passkey: Enroll["passkey"]; here?: string[] }> {
  let cred: Credential | null;
  try {
    cred = await env.credentials.create(createOptions());
  } catch {
    throw new SetUpError("cancelled");
  }
  const pk = cred as (Credential & { rawId?: ArrayBuffer; response?: { getPublicKey?: () => ArrayBuffer | null } }) | null;
  const spki = pk?.response?.getPublicKey?.() ?? null;
  if (!pk?.rawId || !spki) throw new SetUpError("nopasskey");
  const id = toBase64url(new Uint8Array(pk.rawId));
  const where = whereIs(pk);
  if (where === "elsewhere" && isComputer(env.ua, env.touchPoints)) {
    disown(id);
    throw new SetUpError("elsewhere");
  }
  return { passkey: { id, key: toBase64(new Uint8Array(spki)), alg: COSE_ES256 }, ...(where === "here" ? { here: transportsOf(pk as Told) } : {}) };
}

async function enrollWith(env: SetUpEnv, pair: CryptoKeyPair, passkey: Enroll["passkey"]) {
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const enroll: Enroll = {
    v: ANSWER_V,
    purpose: PURPOSE_ENROLL,
    device_key: toBase64(raw),
    passkey,
    browser: browserOf(env.ua, env.touchPoints, env.standalone),
    system: systemOf(env.ua, env.touchPoints),
    at: (env.now?.() ?? new Date()).toISOString(),
    nonce: newNonce(),
  };
  const envelope: Envelope = { kind: "enroll", enroll, sig: await signWithDevice(pair.privateKey, bytesOf(enroll)) };
  if (envelopeProblem(envelope) !== null) throw new SetUpError("other");
  return { raw, enroll, envelope };
}
const post = (env: SetUpEnv, e: Envelope) => (env.post ?? ((p, x) => postEnvelope(p, x)))(DEVICES_PATH, e);
// Why it surely didn't go. With no answer home may have it, so what was sent is kept, and its card says where that stands.
const refusal = (p: Posted): Failure | null => (p.ok || p.failure === "unconfirmed" || p.failure === "offline" ? null : p.failure);

// Makes both keys and the enrollment signed by the device key, keeps them, then posts it to /devices: a page closed before
// the answer finds the same key and code when it opens again. Nothing stays kept when the post surely didn't go.
export async function setUp(env: SetUpEnv): Promise<StoredDevice> {
  const { passkey, here } = await makePasskey(env);
  try {
    const pair = (await crypto.subtle.generateKey(P256, false, ["sign", "verify"])) as CryptoKeyPair;
    // The box key before the post: a browser that can't make it posts nothing, so the Pi never holds an
    // enrollment for a device that kept nothing.
    let box: CryptoKeyPair;
    try {
      box = await makeBoxPair();
    } catch {
      throw new SetUpError("other");
    }
    const { raw, enroll, envelope } = await enrollWith(env, pair, passkey);
    const d: StoredDevice = { pair, id: await deviceIdOf(raw), credential: passkey.id, code: await enrollCode(enroll), made: enroll.at, nonce: enroll.nonce, box, ...(here ? { here } : {}), enroll: envelope };
    const waits = await env.keep?.(d);
    if (waits && waits.id !== d.id) return disown(passkey.id), waits;
    const posted = await post(env, envelope);
    const no = refusal(posted);
    if (no) {
      await env.drop?.(d.id).catch(() => {});
      throw new SetUpError(no);
    }
    return posted.ok ? { ...d, enroll: undefined } : d;
  } catch (e) {
    disown(passkey.id);
    throw e;
  }
}

// --- a strong answer ----------------------------------------------------------------------------

// The passkey request for a strong answer: its challenge the answer's own hash (worked out with no await),
// only this device's passkey, Face ID or Windows Hello required.
export const getOptions = (a: Answer, credential: string): CredentialRequestOptions => askFor(new Uint8Array(challengeNow(a)), credential);
