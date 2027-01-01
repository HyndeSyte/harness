// The two keys this browser may keep for answering: the one in use, and a new one waiting for his Add it tap. planOf says
// what to do about the new one on each board, and carry does it. On his list: it takes the other's place. Refused or
// expired: it goes. Sent, and no word: it goes once home can have no card up for it: one is taken within 10 minutes of
// its signed time, and is up for 30. Not sent yet: it stays, and is posted again.
import { ENROLL_OPEN_MS, ENROLL_TAKE_MS } from "./answers";
import type { StoredDevice, deviceStore } from "./device";
import type { Board } from "./snapshot";

type Slot = StoredDevice | null | undefined; // undefined: not read, which is never taken as empty
export interface Slots {
  device: Slot;
  next: Slot;
}
type Store = { load: () => Promise<StoredDevice | null>; next?: ReturnType<typeof deviceStore>["next"] };
type Home = Pick<Board, "madeAt" | "devices" | "enrolling" | "answers">;

export const unsent = (d: StoredDevice, sent: string | null) => !!d.enroll && sent !== d.id;
const on = (d: Slot, home?: Home) => !!d && !!home?.devices?.some((x) => x.id === d.id);

// seen: the last id this browser saw on his list. sent: the last one the site took.
export function planOf({ device, next }: Slots, home: Home | undefined, seen: string | null, sent: string | null) {
  const own = on(device, home);
  const listed = on(next, home);
  const removed = !!device && !own && !listed && !!home?.devices && seen === device.id;
  const bare = !device || removed;
  // The one in use is off his list: the new one is shown, both are kept.
  const alone = bare && !listed ? (next ?? null) : null;
  const phase: "loading" | "none" | "waiting" | "ready" = own || listed ? "ready" : device === undefined || (bare && next === undefined) ? "loading" : bare && !alone ? "none" : "waiting";
  const word = next ? home?.answers?.find((r) => r.nonce === next.nonce && r.state !== "applied") : undefined;
  const late = !!next && !unsent(next, sent) && own && home!.enrolling?.id !== next.id && Date.parse(home!.madeAt) - Date.parse(next.made) >= ENROLL_TAKE_MS + ENROLL_OPEN_MS;
  const todo: "read" | "take" | "drop" | null = device === undefined || next === undefined ? "read" : listed ? "take" : word || late ? "drop" : null;
  return { use: (!own && listed ? next : device) ?? null, removed, alone, phase, word, todo };
}

// The new one first: one taken up between the two reads is then found in both, never in neither.
export async function readSlots(store: Store): Promise<Slots> {
  const next = await (store.next?.load() ?? Promise.resolve(null)).catch(() => undefined);
  return { next, device: await store.load().catch(() => undefined) };
}
// What was read, in a tab that held `was`: one another tab took up waits here until this tab's board lists it.
export const found = (was: Slots, now: Slots, home?: Home): Slots =>
  was.device && now.device && was.device.id !== now.device.id && on(was.device, home) && !on(now.device, home) ? { device: was.device, next: now.device } : { device: now.device === undefined ? was.device || undefined : now.device, next: now.next };

// Rejects, with nothing changed, when it couldn't be saved.
export async function carry(store: Store, s: Slots, todo: "take" | "drop"): Promise<Slots> {
  const { id } = s.next!;
  if (todo === "drop") return await store.next!.drop(id), { ...s, next: null };
  const d = await store.next!.take(id);
  return d ? { device: d, next: null } : readSlots(store);
}
