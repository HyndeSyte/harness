// Made-up keys, tokens and secrets for tests (Nov 29, 2026). A test that needs one takes it from here
// instead of writing its own literal: the secret scan (gitleaks, the `secrets` check) flags a key-like
// string written straight into an assignment, so every hand-written fake used to fail the check and
// cost a fix Build plus a line in .gitleaksignore. These are joined at run time, so no line here has a
// literal for the scan to flag. Each is readable as fake and the same on every run.
export function fakeSecret(kind: string): string {
  return ["fake", kind, "0123456789abcdef"].join("-");
}
export const FAKE_KEY = fakeSecret("key");
export const FAKE_TOKEN = fakeSecret("token");
export const FAKE_SECRET = fakeSecret("secret");
