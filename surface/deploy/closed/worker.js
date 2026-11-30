// The surface's closed Worker (surface/deploy/upload.ts closeTraffic): what the Worker serves while
// traffic is closed. Every route answers 503 with nothing of the app or any record. It exports the
// store's Durable Object class under the same name, so the upload needs no migration and the store's
// data is left as it is; the class answers 503 too and never reads its storage.
const closed = () => new Response("Not available.\n", { status: 503, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
// surface closed worker
export class SnapshotStore {
  async fetch() {
    return closed();
  }
}
export default {
  async fetch() {
    return closed();
  },
};
