// The outbox: the messages this device sent to Cain from the site, one localStorage record per message, keyed by
// its nonce (the message's id). Each write touches only its own record, read and merged in the same synchronous
// step, so two tabs never overwrite each other's messages (the old single list, SENT_KEY, did: the last tab to
// write won). A record once delivered never goes back. Writes say whether they went (conversation.ts Kept): a
// message is posted only after its record was kept, so nothing goes out that this device has no copy of.
import { NONCE_KEEP_MS } from "../../shared/answer";
import type { Kept, Sent } from "./conversation";

export const OUT_PREFIX = "cain-talk-out:";
// What the sheet says when a message's record couldn't be written: nothing was sent.
export const NOT_SAVED = "This device couldn't save a copy, so nothing was sent. Try again once it can save.";
const OUT_MAX = 100;

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

const isSent = (v: unknown): v is Sent => {
  const p = v as Sent;
  return !!p && typeof p === "object" && typeof p.nonce === "string" && (p.about === null || typeof p.about === "string") && typeof p.text === "string" &&
    typeof p.sent === "string" && !Number.isNaN(Date.parse(p.sent)) && ["sending", "sent", "failed", "delivered"].includes(p.state);
};

const parse = (raw: string | null): Sent | null => {
  try {
    const v: unknown = raw ? JSON.parse(raw) : null;
    return isSent(v) ? v : null;
  } catch {
    return null;
  }
};

// A stored record and a new one for the same message: delivered stays delivered; otherwise the new one.
export const merged = (old: Sent | null, next: Sent): Sent => (old?.state === "delivered" && next.state !== "delivered" ? old : next);

// Writes one message's record. Not kept (no storage, quota, a browser refusing): the caller sends nothing.
export function putOut(store: Store | null | undefined, s: Sent): Kept {
  if (!store) return { kept: false, told: NOT_SAVED };
  try {
    const k = OUT_PREFIX + s.nonce;
    store.setItem(k, JSON.stringify(merged(parse(store.getItem(k)), s)));
    return { kept: true };
  } catch {
    return { kept: false, told: NOT_SAVED };
  }
}

export function dropOut(store: Store | null | undefined, nonce: string): void {
  try {
    store?.removeItem(OUT_PREFIX + nonce);
  } catch {}
}

// Every kept message, newest first, from the per-message records only (no site that talks was deployed before
// them, so no browser holds an older list). Older than the Pi keeps a nonce, a record is old news and is
// dropped; past OUT_MAX the oldest go. A "sending" left from a closed page isn't confirmed: its post may
// have reached the Worker.
export function readOut(store: Store | null | undefined, now: Date): Sent[] {
  if (!store) return [];
  const byNonce = new Map<string, Sent>();
  const keys: string[] = [];
  try {
    for (let i = 0; i < store.length; i++) {
      const k = store.key(i);
      if (k?.startsWith(OUT_PREFIX)) keys.push(k);
    }
  } catch {
    return [];
  }
  for (const k of keys) {
    let s: Sent | null = null;
    try {
      s = parse(store.getItem(k));
    } catch {}
    if (!s || k !== OUT_PREFIX + s.nonce || now.getTime() - Date.parse(s.sent) >= NONCE_KEEP_MS) {
      dropOut(store, k.slice(OUT_PREFIX.length));
      continue;
    }
    byNonce.set(s.nonce, s);
  }
  const list = [...byNonce.values()].sort((a, b) => Date.parse(b.sent) - Date.parse(a.sent));
  for (const s of list.slice(OUT_MAX)) dropOut(store, s.nonce);
  return list.slice(0, OUT_MAX).map((p) => (p.state === "sending" ? { ...p, state: "sent", unconfirmed: true } : p));
}
