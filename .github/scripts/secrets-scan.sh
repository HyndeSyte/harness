#!/bin/sh
# The `secrets` check, run before a push, so a key-like string is caught while rewriting the unpushed
# commit is still cheap. The laptop's pre-push hook (cain/tools/record-prepush.ts) runs it on every push
# to the harness repository; a cloud Build, whose clone has no such hook, runs it by hand.
#   .github/scripts/secrets-scan.sh [--installed-only] [commit]      (default HEAD)
# Scans the commit's history that isn't in origin/main (all of it when there is no origin/main here), with
# the flags of the secrets job in .github/workflows/tests.yml (a test checks they agree) and .gitleaks.toml
# as the commit itself has it: an edit not committed counts for nothing, as in the check.
# Uses gitleaks from PATH. If that isn't the pinned version, Linux x64 fetches the pinned, hash-checked
# release the check uses; --installed-only never fetches, and another version is used and named.
# Prints one line a finding on stdout: file, line, rule and commit, never the value or its line of text.
# Exit 0 clean, 1 findings, 2 the scan couldn't be done, 3 no gitleaks here so nothing was scanned.
set -eu
VERSION="8.28.0"
SHA256="a65b5253807a68ac0cafa4414031fd740aeb55f54fb7e55f386acb52e6a840eb"
fail() { echo "secrets-scan: $1" >&2; exit 2; }
fetch=1
if [ "${1:-}" = --installed-only ]; then fetch=""; shift; fi
commit="$(git rev-parse --verify --quiet "${1:-HEAD}^{commit}")" || fail "${1:-HEAD} isn't a commit here"
gitdir="$(git rev-parse --absolute-git-dir)" || fail "this isn't a git repository"
tmp="$(mktemp -d)" || fail "no temporary folder"
trap 'rm -rf "$tmp"' EXIT

have=""
if command -v gitleaks >/dev/null 2>&1; then have="$(gitleaks version 2>/dev/null | sed 's/^v//')"; have="${have:-of an unknown version}"; fi
bin=gitleaks
if [ "$have" != "$VERSION" ]; then
  if [ -n "$fetch" ] && [ "$(uname -s)-$(uname -m)" = "Linux-x86_64" ]; then
    curl -fsSL -o "$tmp/gitleaks.tgz" "https://github.com/gitleaks/gitleaks/releases/download/v${VERSION}/gitleaks_${VERSION}_linux_x64.tar.gz" || fail "gitleaks $VERSION couldn't be fetched"
    echo "${SHA256}  $tmp/gitleaks.tgz" | sha256sum -c - >/dev/null || fail "the gitleaks fetched isn't the pinned one"
    mkdir "$tmp/bin" && tar -xzf "$tmp/gitleaks.tgz" -C "$tmp/bin" gitleaks || fail "gitleaks couldn't be unpacked"
    bin="$tmp/bin/gitleaks"
  elif [ -n "$have" ]; then
    echo "secrets-scan: using gitleaks $have from PATH; the check pins $VERSION, so it may still differ" >&2
  else
    echo "secrets-scan: no gitleaks here, so nothing was scanned" >&2
    exit 3
  fi
fi

range="$commit"
if git rev-parse --verify --quiet "origin/main^{commit}" >/dev/null; then range="origin/main..$commit"; fi
# The scan runs in a folder holding only the commit's own settings, so the working tree can't change it.
mkdir "$tmp/at"
for f in .gitleaksignore .gitleaks.toml .gitattributes; do
  if git cat-file -e "$commit:$f" 2>/dev/null; then git show "$commit:$f" > "$tmp/at/$f" || fail "$f couldn't be read"; fi
done
# An empty or half-written .gitleaks.toml has no rules, and gitleaks passes everything with it.
if [ -e "$tmp/at/.gitleaks.toml" ] && [ "$(grep -Ev '^[[:space:]]*(#|$)' "$tmp/at/.gitleaks.toml" | head -n 2 | tr -d '\r' | tr '\n' ' ')" != "[extend] useDefault = true " ]; then
  fail ".gitleaks.toml doesn't start with [extend] and useDefault = true, so nothing would be scanned"
fi
printf '%s' '{{ range . }}{{ .File }}:{{ .StartLine }} ({{ .RuleID }}, commit {{ printf "%.10s" .Commit }}){{ "\n" }}{{ end }}' > "$tmp/at/report.tmpl"
unset GITLEAKS_CONFIG GITLEAKS_CONFIG_TOML
export GIT_DIR="$gitdir"
cd "$tmp/at"
code=0
# Findings exit 10 here, since gitleaks' own failures exit 1.
"$bin" git --no-banner --redact --exit-code 10 --gitleaks-ignore-path .gitleaksignore --log-opts="$range" \
  --no-color --report-format template --report-template report.tmpl --report-path found.txt . >log.txt 2>&1 || code=$?
cd "$tmp"
# When its git log fails, gitleaks still exits 0 with "no leaks found"; only an error line in its log tells.
if [ "$code" != 10 ] && { [ "$code" != 0 ] || grep -Eq ' (ERR|FTL) ' at/log.txt; }; then
  grep -E ' (ERR|FTL) ' at/log.txt >&2 || true
  fail "gitleaks failed (exit $code), so the scan can't be trusted"
fi
[ "$code" = 10 ] || exit 0
[ -s at/found.txt ] || fail "gitleaks found something but wrote no report"
sort -u at/found.txt
exit 1
