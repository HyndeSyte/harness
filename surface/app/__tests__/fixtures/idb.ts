import { done, start } from "./settle";

// A small IndexedDB stand-in, as in talk.test.ts: one store, transactions one at a time in the order they were made.
export function fakeIdb(data = new Map<string, unknown>()): IDBFactory {
  let chain: Promise<void> = Promise.resolve();
  const tick = () => new Promise<void>((r) => setTimeout(r, 0));
  type Req = { result: unknown; onsuccess: null | (() => void) };
  const db = {
    objectStoreNames: { contains: () => true },
    createObjectStore: () => undefined,
    close: done,
    transaction() {
      const t = { oncomplete: null as null | (() => void), onerror: null, onabort: null, error: null, objectStore: () => store };
      const queue: (() => void)[] = [];
      const op = (f: () => unknown): Req => {
        const q: Req = { result: undefined, onsuccess: null };
        queue.push(() => {
          q.result = f();
          q.onsuccess?.();
        });
        return q;
      };
      const store = { get: (k: string) => op(() => data.get(k)), put: (v: unknown, k: string) => op(() => void data.set(k, v)), delete: (k: string) => op(() => void data.delete(k)) };
      const prev = chain;
      chain = (async () => {
        await prev;
        await tick();
        while (queue.length) {
          queue.shift()!();
          await tick();
        }
        t.oncomplete?.();
      })();
      return t;
    },
  };
  const factory: unknown = {
    open() {
      start();
      const r = { result: db, onupgradeneeded: null, onsuccess: null as null | (() => void), onerror: null };
      setTimeout(() => r.onsuccess?.(), 0);
      return r;
    },
  };
  return factory as IDBFactory;
}
