import { done, start } from "./settle";

// A small IndexedDB stand-in: one store, transactions one at a time in the order they were made.
type Done = null | (() => void);
export function fakeIdb(data = new Map<string, unknown>()): IDBFactory {
  let last = Promise.resolve();
  const transaction = () => {
    const todo: (() => void)[] = [];
    const op = (f: () => unknown) => {
      const q = { result: undefined as unknown, onsuccess: null as Done };
      todo.push(() => ((q.result = f()), q.onsuccess?.()));
      return q;
    };
    const store = { get: (k: string) => op(() => data.get(k)), put: (v: unknown, k: string) => op(() => data.set(k, v)), delete: (k: string) => op(() => data.delete(k)) };
    const t = { oncomplete: null as Done, objectStore: () => store };
    last = last.then(async () => {
      for (await null; todo.length; await null) todo.shift()!();
      t.oncomplete?.();
    });
    return t;
  };
  const open = () => {
    start();
    const r = { result: { transaction, close: done }, onsuccess: null as Done };
    queueMicrotask(() => r.onsuccess?.());
    return r;
  };
  const factory: unknown = { open };
  return factory as IDBFactory;
}
