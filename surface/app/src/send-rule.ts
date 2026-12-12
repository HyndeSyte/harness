// When Send may go on this device. Its own file, with nothing from the site's packages, so home's tests can run this
// same rule against home's real code (cain/tests/site-first-message.test.ts) where those packages aren't installed.
import type { Opened } from "../../shared/talk";
import type { AnswerResult } from "../../shared/v6";

// An entry of the thread as this device's box key opened it (null: it doesn't).
export type Opening = { id: string; at: string; open: Opened | null };

// The last box note home's queue took: when, its id, and the box key it carried.
export type BoxNote = { at: string; nonce: string; key: string };

// Whether Send may go, as far as this device's current box key is concerned. With nothing said yet there is nothing
// for the key to open, and every message carries the key itself, so an empty thread never holds Send back (Dec 12,
// 2026: it did, and no device could send a first message). Otherwise home has confirmed the key once the thread's
// newest entry opens with it, or a signed "applied" result names the box note that carried it, sent after that entry.
// Home settles a box note without listing it, so the newest entry is what confirms it in practice
// (cain/tests/site-first-message.test.ts runs both halves together). Null while the newest entry is being opened.
export function boxConfirmed(newest: Opening | null | undefined, newestAt: string | null, note: BoxNote | null, key: string, results: readonly AnswerResult[] | undefined): boolean | null {
  if (newestAt === null) return true;
  const applied = !!note && note.key === key && !!results?.some((r) => r.nonce === note.nonce && r.state === "applied") && Date.parse(note.at) >= Date.parse(newestAt);
  if (applied) return true;
  if (!newest) return null;
  return newest.open !== null;
}
