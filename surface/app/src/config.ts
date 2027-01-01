// Everything the app needs from outside, in one place. Set these with EXPO_PUBLIC_ variables
// (an .env.local file for dev, the build's environment for Pages); nothing else is hard-coded.
export const config = {
  // Where the signed snapshot is read from: the Worker's route, /snapshot on the app's own
  // hostname (so connect-src 'self' holds and no CORS is needed). Dev sets /snapshot.json.
  snapshotUrl: process.env.EXPO_PUBLIC_SURFACE_SNAPSHOT_URL || "/snapshot",
  // The exporter's Ed25519 public keys, raw 32 bytes each in base64, comma-separated (the new key
  // beside the old during a rotation). Empty: nothing verifies.
  publicKey: process.env.EXPO_PUBLIC_SURFACE_PUBLIC_KEY || "",
  // Where Send takes him after copying his message: Cain's Discord DM. A placeholder until set.
  talkUrl: process.env.EXPO_PUBLIC_SURFACE_TALK_URL || "https://discord.com/channels/@me",
  // His iPhone training app's own link, <scheme>://open, for Start and Short (src/moves.ts is the one place that uses it).
  // Empty, or anything else such as a web address: neither is shown. The real one is never written in this repository.
  trainUrl: process.env.EXPO_PUBLIC_SURFACE_TRAIN_URL || "",
  // Dev only: EXPO_PUBLIC_SURFACE_FIXTURE=1 shows the sample fixture (src/dev/fixture.ts),
  // unsigned, instead of reading the snapshot. A production build ignores it and never contains the
  // fixture (metro.config.js).
  fixture: typeof __DEV__ !== "undefined" && __DEV__ && process.env.EXPO_PUBLIC_SURFACE_FIXTURE === "1",
};
