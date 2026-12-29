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
  fromBase64url,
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
import { browserOf, challengeNow, DEVICES_PATH, newNonce, postEnvelope, systemOf, type Failure, type Posted } from "./answers";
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
  enroll?: Envelope; // kept when its post got no answer or couldn't go, to send it again
}

const DB = "cain-answers";
const STORE = "device";
const KEY = "this";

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

export const saveDevice = (idb: IDBFactory, d: StoredDevice) => withStore(idb, "readwrite", (s) => s.put(d, KEY)).then(() => undefined);

// The device with its box key: as it is when it has one, else with a new one made (private half non-extractable)
// and added to the stored record in one readwrite transaction: the record is read again there, and the key goes
// in only if it is still this device (same id and credential) with no box key yet; one already there is kept.
// What it returns is the record as committed. Null, with nothing written, when the key can't be made or saved,
// or the device was cleared or replaced meanwhile: the conversation then stays closed to this device.
export async function withBox(idb: IDBFactory, d: StoredDevice): Promise<StoredDevice | null> {
  if (d.box) return d;
  let box: CryptoKeyPair;
  try {
    box = await makeBoxPair();
  } catch {
    return null;
  }
  try {
    const db = await openDb(idb);
    try {
      return await new Promise<StoredDevice | null>((resolve, reject) => {
        const t = db.transaction(STORE, "readwrite");
        const s = t.objectStore(STORE);
        let out: StoredDevice | null = null;
        const r = s.get(KEY);
        r.onsuccess = () => {
          const cur: unknown = r.result;
          if (!isStored(cur) || cur.id !== d.id || cur.credential !== d.credential) return;
          if (cur.box) {
            out = cur;
            return;
          }
          const next: StoredDevice = { ...cur, box };
          s.put(next, KEY);
          out = next;
        };
        t.oncomplete = () => resolve(out);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
      });
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

export async function clearDevice(idb: IDBFactory): Promise<void> {
  try {
    await withStore(idb, "readwrite", (s) => (s.delete(CALENDAR), s.delete(KEY)));
  } catch {}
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

// --- set-up -------------------------------------------------------------------------------------

export interface SetUpEnv {
  credentials: Pick<CredentialsContainer, "create">;
  ua: string;
  touchPoints: number;
  standalone: boolean;
  post?: (path: string, env: Envelope) => Promise<Posted>;
  now?: () => Date;
}

export class SetUpError extends Error {
  constructor(public failure: Failure | "nopasskey") {
    super(failure);
    this.name = "SetUpError";
  }
}

const P256 = { name: "ECDSA", namedCurve: "P-256" } as const;

// The passkey's creation options: this site's RP ID, Face ID or Windows Hello required, ES256 only, no
// attestation. The challenge is random: nothing checks a creation, only the assertions made with it later.
export function createOptions(random: (n: number) => Uint8Array<ArrayBuffer> = (n) => crypto.getRandomValues(new Uint8Array(n))): CredentialCreationOptions {
  return {
    publicKey: {
      rp: { id: RP_ID, name: "Cain" },
      user: { id: random(16), name: "Cain", displayName: "Answers to Cain" },
      challenge: random(32),
      pubKeyCredParams: [{ type: "public-key", alg: COSE_ES256 }],
      authenticatorSelection: { authenticatorAttachment: "platform", residentKey: "preferred", userVerification: "required" },
      attestation: "none",
      timeout: 120_000,
    },
  };
}

// Makes both keys, the enrollment signed by the device key, and posts it to /devices. The passkey is asked
// for first, before any await, so Safari takes it as part of the tap. Nothing is kept unless the post went.
export async function setUp(env: SetUpEnv): Promise<StoredDevice> {
  let cred: Credential | null;
  try {
    cred = await env.credentials.create(createOptions());
  } catch {
    throw new SetUpError("cancelled");
  }
  const pk = cred as (Credential & { rawId?: ArrayBuffer; response?: { getPublicKey?: () => ArrayBuffer | null } }) | null;
  const spki = pk?.response?.getPublicKey?.() ?? null;
  if (!pk?.rawId || !spki) throw new SetUpError("nopasskey");
  const pair = (await crypto.subtle.generateKey(P256, false, ["sign", "verify"])) as CryptoKeyPair;
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  // The box key before the post: a browser that can't make it posts nothing, so the Pi never holds an
  // enrollment for a device that kept nothing.
  let box: CryptoKeyPair;
  try {
    box = await makeBoxPair();
  } catch {
    throw new SetUpError("other");
  }
  const enroll: Enroll = {
    v: ANSWER_V,
    purpose: PURPOSE_ENROLL,
    device_key: toBase64(raw),
    passkey: { id: toBase64url(new Uint8Array(pk.rawId)), key: toBase64(new Uint8Array(spki)), alg: COSE_ES256 },
    browser: browserOf(env.ua, env.touchPoints, env.standalone),
    system: systemOf(env.ua, env.touchPoints),
    at: (env.now?.() ?? new Date()).toISOString(),
    nonce: newNonce(),
  };
  const envelope: Envelope = { kind: "enroll", enroll, sig: await signWithDevice(pair.privateKey, bytesOf(enroll)) };
  if (envelopeProblem(envelope) !== null) throw new SetUpError("other");
  const posted = await (env.post ?? ((p, e) => postEnvelope(p, e)))(DEVICES_PATH, envelope);
  // With no answer home may have it: the device is kept, and its card says where that stands.
  if (!posted.ok && posted.failure !== "unconfirmed" && posted.failure !== "offline") throw new SetUpError(posted.failure);
  return { pair, id: await deviceIdOf(raw), credential: enroll.passkey.id, code: await enrollCode(enroll), made: enroll.at, box, ...(posted.ok ? {} : { enroll: envelope }) };
}

// --- a strong answer ----------------------------------------------------------------------------

// The passkey request for a strong answer: its challenge the answer's own hash (worked out with no await),
// only this device's passkey, Face ID or Windows Hello required.
export function getOptions(a: Answer, credential: string): CredentialRequestOptions {
  return {
    publicKey: {
      challenge: new Uint8Array(challengeNow(a)),
      allowCredentials: [{ type: "public-key", id: new Uint8Array(fromBase64url(credential)) }],
      userVerification: "required",
      rpId: RP_ID,
      timeout: 120_000,
    },
  };
}
