// Snapshot version 7 (Cain 0.29.0): version 6 plus `talk`, the sealed conversation he has with Cain from the
// site (org/projects/surface/talk-on-site-spec.md; shapes and sealing in talk.ts). `talk` is {inbox, thread}:
// the Pi's inbox public key, which a device seals its messages to, and the last THREAD_MAX entries, each
// sealed once under its own content key with that key sealed for each added device. Nothing in it is
// readable without the Pi's or one of his devices' private keys, so it passes no word filter.
import { SIGNED_FIELDS_V6 } from "./v6";

export const SNAPSHOT_VERSION_7 = 7;
export const SIGNED_FIELDS_V7 = [...SIGNED_FIELDS_V6, "talk"] as const;
export type { SealedEntry, Talk } from "./talk";
