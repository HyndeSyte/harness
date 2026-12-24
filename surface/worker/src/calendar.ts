// His calendar's sealed parcel in the Worker (shared/calendar.ts). Kept apart from the snapshot, one value replaced
// whole. The Worker never opens it: it checks who made it and that it is newer, and says which devices it is for.
import { fromBase64, isPlainObject, type KeyEntry } from "../../shared/canonical";
import { type Parcel, parcelBytes, parcelProblem, replaces } from "../../shared/calendar";
import type { DOState } from "./worker";

export const CALENDAR_AHEAD_MS = 5 * 60_000;
const KEY = "calendar";

const held = async (state: DOState): Promise<Parcel | null> => {
  const v = await state.storage.get(KEY);
  // One it can't make sense of counts as none, so the next upload takes its place.
  return parcelProblem(v) === null ? (v as Parcel) : null;
};

// In the Durable Object: the one held, or a new one put in its place if it may be, read and written under its lock.
export async function calendarFetch(state: DOState, request: Request): Promise<Response> {
  try {
    if (request.method !== "POST") return Response.json({ result: "held", parcel: await held(state) });
    const next = (await request.json()) as Parcel;
    return Response.json(
      await state.blockConcurrencyWhile(async () => {
        const now = await held(state);
        if (!replaces(next, now)) return { result: "older", n: now?.n, at: now?.at };
        await state.storage.put(KEY, next);
        return { result: "stored" };
      }),
    );
  } catch {
    return Response.json({ result: "failed" });
  }
}

// An upload's parcel, or its refusal: exactly a signed parcel, signed by an active key of the snapshot's own list, and
// sealed just now (so an old one can't come back even to an empty store).
export async function readUpload(v: unknown, keys: readonly KeyEntry[], nowMs: number, refused: string): Promise<Parcel | { status: number; error: string }> {
  if (!isPlainObject(v) || Object.keys(v).sort().join() !== "key_id,parcel,sig" || typeof v.key_id !== "string" || typeof v.sig !== "string") return { status: 400, error: "not exactly a signed parcel's fields" };
  const problem = parcelProblem(v.parcel);
  if (problem) return { status: 400, error: problem };
  const { key_id, sig } = v;
  const parcel = v.parcel as Parcel;
  const entry = keys.find((k) => k.id === key_id && !k.retired);
  let ok = false;
  try {
    const key = entry && (await crypto.subtle.importKey("raw", new Uint8Array(entry.raw), { name: "Ed25519" }, false, ["verify"]));
    ok = !!key && (await crypto.subtle.verify({ name: "Ed25519" }, key, new Uint8Array(fromBase64(sig)), new Uint8Array(parcelBytes(parcel, key_id))));
  } catch {
    // Not a signature: refused below.
  }
  if (!ok) return { status: 403, error: refused };
  if (Math.abs(parcel.n - nowMs) > CALENDAR_AHEAD_MS || Date.parse(parcel.at) > nowMs + CALENDAR_AHEAD_MS)
    return { status: 400, error: "not sealed within 5 minutes of the Worker's clock" };
  return parcel;
}
