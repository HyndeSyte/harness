// Everything the app needs from outside, in one place. Set these with EXPO_PUBLIC_ variables
// (an .env.local file for dev, the build's environment for Pages); nothing else is hard-coded.
export const config = {
  // Where the signed snapshot is read from: the Worker's owner route, /latest on the app's own
  // hostname (so connect-src 'self' holds and no CORS is needed). Never /snapshot or anything under it:
  // that is the exporter's place, and its Access application lets the exporter's token in (round 2 of
  // pull request 106, item 5). Dev sets /snapshot.json, a file of its own.
  snapshotUrl: process.env.EXPO_PUBLIC_SURFACE_SNAPSHOT_URL || "/latest",
  // The exporter's Ed25519 public keys, raw 32 bytes each in base64, comma-separated (the new key
  // beside the old during a rotation). Empty: nothing verifies.
  publicKey: process.env.EXPO_PUBLIC_SURFACE_PUBLIC_KEY || "",
  // The talk bar's Discord DM link. A placeholder until Cain sets the real one.
  talkUrl: process.env.EXPO_PUBLIC_SURFACE_TALK_URL || "https://discord.com/channels/@me",
};
