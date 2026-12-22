// Fix round 2 of 0.27.6: where the exporter's signing path reads the link's own records of its notices. A constant, read
// only by lib.ts buildSnapshotForSigning; no function takes it from a caller, and an importer can't rebind it. Tests
// replace this whole module (bun:test mock.module) to point the signing path at a copy they wrote: that is the only
// seam, and it exists only inside the test runner. Fix round 3: the owner the signing path accepts is not here: lib.ts
// checks owner uid 0 itself, with a module-private check nothing exported can widen.
// Cain 0.28.2: the uploader runs as its own user, which can't open the link's folder (root's 0700, beside the link's
// keys), so it never could read the link's own file there (EACCES: every notice row stayed generic). It reads root's
// copy instead: each record listed in Needs you, reduced to what says what it is and whether it's open (feed/core.ts
// recordsCopy), written by root's feed for one run beside the waiting file, 0640 root:surface in root's 0750 run folder.
// The reader's checks are unchanged: owner root, not writable by group or others, nor any folder above it.
export const LINK_RECORDS = "/data/surface-feed/run/link-records.json";
