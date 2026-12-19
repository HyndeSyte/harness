#!/bin/sh
# The `secrets` check, run before a push (Nov 29, 2026). A Build runs it on its branch before every
# push, so a key-like string in a commit is caught in the same session, where rewriting the unpushed
# commit is cheap, instead of failing the check after the push and costing another Build.
#   .github/scripts/secrets-scan.sh [range]      (default origin/main..HEAD)
# Same gitleaks version and flags as the secrets job in .github/workflows/tests.yml (a test checks
# they agree), the same baseline (.gitleaksignore). Uses gitleaks from PATH when it is that version;
# otherwise, on Linux x64, fetches the same pinned, hash-checked release the check uses.
set -eu
VERSION="8.28.0"
SHA256="a65b5253807a68ac0cafa4414031fd740aeb55f54fb7e55f386acb52e6a840eb"
range="${1:-origin/main..HEAD}"
bin=""
if command -v gitleaks >/dev/null 2>&1 && [ "$(gitleaks version 2>/dev/null | sed 's/^v//')" = "$VERSION" ]; then
  bin="gitleaks"
elif [ "$(uname -s)-$(uname -m)" = "Linux-x86_64" ]; then
  dir="${TMPDIR:-/tmp}/gitleaks-$VERSION"
  if [ ! -x "$dir/gitleaks" ]; then
    mkdir -p "$dir"
    curl -fsSL -o "$dir/gitleaks.tgz" "https://github.com/gitleaks/gitleaks/releases/download/v${VERSION}/gitleaks_${VERSION}_linux_x64.tar.gz"
    echo "${SHA256}  $dir/gitleaks.tgz" | sha256sum -c - >/dev/null
    tar -xzf "$dir/gitleaks.tgz" -C "$dir" gitleaks && rm "$dir/gitleaks.tgz"
  fi
  bin="$dir/gitleaks"
elif command -v gitleaks >/dev/null 2>&1; then
  echo "secrets-scan: using gitleaks $(gitleaks version) from PATH; the check pins $VERSION" >&2
  bin="gitleaks"
else
  echo "secrets-scan: no gitleaks here; install gitleaks $VERSION" >&2
  exit 2
fi
echo "Scanning $range."
exec "$bin" git --no-banner --redact --exit-code 1 --gitleaks-ignore-path .gitleaksignore --log-opts="$range" .
