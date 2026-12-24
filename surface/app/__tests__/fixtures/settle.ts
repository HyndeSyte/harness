import type { QueryClient } from "@tanstack/react-query";
import { act } from "@testing-library/react";

// Waits until the page has finished what it started, however slow the machine is, never a guessed number of
// milliseconds: no fetch under way and no WebCrypto call without its answer, inside act and again after it, since the
// effects that open a parcel only start once act has drawn what came.
let unanswered = 0;
export function countCrypto(): void {
  const s = globalThis.crypto.subtle as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
  for (const k of ["decrypt", "deriveBits", "deriveKey", "digest", "encrypt", "exportKey", "generateKey", "importKey", "sign", "verify"]) {
    const real = s[k].bind(s);
    s[k] = (...a) => {
      unanswered++;
      return real(...a).finally(() => void unanswered--);
    };
  }
}
export async function settle(client: QueryClient): Promise<void> {
  const busy = () => unanswered > 0 || client.isFetching() > 0;
  const turn = () => new Promise((r) => setTimeout(r, 0));
  do
    await act(async () => {
      do await turn();
      while (busy());
      // What came is handed to the page on a timer of its own.
      await turn();
      await turn();
    });
  while (busy());
}
