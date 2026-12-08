// Fix round 2 of 0.27.6: where the exporter's signing path reads the link's own records of its notices. A constant, read
// only by lib.ts buildSnapshotForSigning; no function takes it from a caller, and an importer can't rebind it. Tests
// replace this whole module (bun:test mock.module) to point the signing path at a copy they wrote: that is the only
// seam, and it exists only inside the test runner. Fix round 3: the owner the signing path accepts is not here: lib.ts
// checks owner uid 0 itself, with a module-private check nothing exported can widen.
export const LINK_RECORDS = "/data/link/state.json";
