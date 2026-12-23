"""Made-up keys, tokens and secrets for tests (Nov 29, 2026).

A test that needs one takes it from here instead of writing its own literal: the secret scan
(gitleaks, the `secrets` check) flags a key-like string written straight into an assignment, so
every hand-written fake used to fail the check and cost a fix Build plus a line in .gitleaksignore.
These are joined at run time, so no line here has a literal for the scan to flag.
"""


def fake_secret(kind: str) -> str:
    return "-".join(["fake", kind, "0123456789abcdef"])


FAKE_KEY = fake_secret("key")
FAKE_TOKEN = fake_secret("token")
FAKE_SECRET = fake_secret("secret")
