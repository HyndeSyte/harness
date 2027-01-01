import { notifyManager, type QueryClient } from "@tanstack/react-query";
import { act } from "@testing-library/react";

// Waits until the page has finished what it started, however slow the machine is, never a guessed number of
// milliseconds or turns: no fetch under way, no WebCrypto call or stand-in database (idb.ts) without its answer, and nothing that came still on its
// way to the page. It looks again after each act, since the effects that open a parcel only start once act has drawn
// what came. A page that never finishes is said as that, with act closed again, so the tests after it still tell the
// truth. Its clock is not Date, which some tests move.
let open = 0;
let begun = 0;
export const start = () => {
  begun++;
  open++;
};
export const done = () => void open--;
export function countCrypto(): void {
  const s = globalThis.crypto.subtle;
  for (const k of ["decrypt", "deriveBits", "deriveKey", "digest", "encrypt", "exportKey", "generateKey", "importKey", "sign", "verify"] as const) {
    const real: (...a: never[]) => Promise<unknown> = s[k];
    const value = (...a: never[]) => {
      start();
      return real.apply(s, a).finally(done);
    };
    Object.defineProperty(s, k, { value, configurable: true, writable: true });
  }
  // What a query was told goes to the page on a timer of its own.
  notifyManager.setScheduler((tell) => {
    start();
    setTimeout(() => {
      done();
      tell();
    }, 0);
  });
}
export async function settle(client: QueryClient): Promise<void> {
  const end = performance.now() + 30_000;
  const turn = async () => {
    if (performance.now() > end) throw new Error(`The page never finished: ${client.isFetching()} fetches and ${open} other steps still going`);
    await new Promise((r) => setTimeout(r, 0));
  };
  let was: number;
  do {
    was = begun;
    await act(async () => {
      do await turn();
      while (open > 0 || client.isFetching() > 0);
    });
  } while (begun !== was);
}
