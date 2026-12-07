// Fix round 2 of 0.27.6: where the exporter's signing path reads the link's own records of its notices, and the only
// owner they may have. Constants, read only by lib.ts buildSnapshotForSigning; no function takes them from a caller, and
// an importer can't rebind them. Tests replace this whole module (bun:test mock.module) to point the signing path at a
// copy they wrote: that is the only seam, and it exists only inside the test runner.
export const LINK_RECORDS = "/data/link/state.json";
export const LINK_OWNERS: ReadonlySet<number> = new Set([0]);
