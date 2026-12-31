// The part of src/remind.ts the service worker runs, with the phone's real storage and network. scripts/make-sw.mjs
// builds this file into dist/sw.js; public/sw.js calls what it leaves on `self.remind`.
import { decide, noted, say, type Deps } from "./remind";

declare const self: { registration: ServiceWorkerRegistration }; // what a service worker has there, which a page's own type lacks

// The keys' own database and store (src/device.ts), made here only as they are made there. `run` starts its requests in one
// transaction, so nothing comes between a read and the write that goes by it.
const store = <T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>) =>
  new Promise<T>((done, fail) => {
    const open = indexedDB.open("cain-answers", 1);
    open.onupgradeneeded = () => {
      if (!open.result.objectStoreNames.contains("device")) open.result.createObjectStore("device");
    };
    open.onerror = () => fail(open.error);
    open.onsuccess = () => {
      const db = open.result;
      try {
        const t = db.transaction("device", mode), r = run(t.objectStore("device"));
        t.oncomplete = () => (db.close(), done(r.result));
        t.onerror = t.onabort = () => (db.close(), fail(t.error));
      } catch (e) {
        db.close();
        fail(e);
      }
    };
  });
const deps: Deps = {
  now: () => Date.now(),
  fetch: (url, init) => fetch(url, init),
  address: async () => (await self.registration.pushManager.getSubscription())?.endpoint ?? null,
  get: (key) => store("readonly", (s) => s.get(key)),
  change: (key, next) =>
    store("readwrite", (s) => {
      const r = s.get(key);
      r.onsuccess = () => {
        const to = next(r.result);
        if (to === null) s.delete(key);
        else if (to !== undefined) s.put(to, key);
      };
      return r;
    }).then(() => undefined),
};
Object.assign(self, { remind: { decide: () => decide(deps), noted: (notes: Parameters<typeof noted>[1]) => noted(deps, notes), say: () => say(deps) } });
