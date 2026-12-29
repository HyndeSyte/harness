"""The secret scan's baseline matches the history it covers (Dec 28, 2026).

Run by the `secrets` job in .github/workflows/tests.yml and by secrets-main.yml, after the scan, with
the pinned gitleaks they install. It holds .gitleaksignore (as the scanned head has it) to these rules:

1. The baseline lists exactly the findings: gitleaks runs with no baseline over the head's whole
   history (`--full-history <head>`, as the full-history scans walk main), and the set of its finding
   fingerprints must equal the set of entries. A stale entry (no finding) and an unlisted finding fail.
2. Each entry's commit exists, is an ancestor of the head, and holds the entry's file.
3. Each entry's reason, the "#" line right above it, ends with "[line:<12 hex>]": the first 12 hex of
   the SHA-256 of the flagged line (the file at that commit, that line, no line end). The check
   recomputes it, so a reason can't be moved onto another value. A finding over several lines is
   bound to every line from its start to its end. A fingerprint the scan sees more than once (two
   values of one rule on one line) fails unless the reason states "[count:<N>]" before its line tag. The reason itself is at least
   MIN_REASON characters. gitleaks reads every "#" line as a comment, so it still reads the file.
4. Before any of that, a self-check on a throwaway repository proves the gitleaks given still flags a
   made-up key under docs/ and in a test file, skips a line marked inline as TESTONLY with gitleaks'
   own allow marker, and reads a baseline whose reason lines carry the hash.

Never prints a value or a line of text: files, lines, rules and commits only.
    baseline_check.py --gitleaks BIN [--head REV]       exit 0 clean, 1 problems, 2 couldn't check
    baseline_check.py --line-hash COMMIT FILE LINE [END]  the tag to put on a new entry's reason line
"""
import argparse
import collections
import hashlib
import json
import os
import re
import secrets
import string
import subprocess
import sys
import tempfile
from pathlib import Path

MIN_REASON = 20
ALLOW = "gitleaks" + ":allow"      # joined, so this file holds no marker of its own
ENTRY = re.compile(r"^([0-9a-f]{40}):(.+):([a-z0-9]+(?:-[a-z0-9]+)*):([1-9][0-9]*)$")
TAG = re.compile(r"\s*(?:\[count:([1-9][0-9]*)\]\s*)?\[line:([0-9a-f]{12})\]$")


class CantCheck(Exception):
    pass


def git(repo, *args, data=False):
    p = subprocess.run(["git", *args], cwd=repo, capture_output=True)
    if p.returncode != 0:
        return None
    return p.stdout if data else p.stdout.decode("utf-8", "replace").strip()


def line_hash(text: bytes, line: int, end: int | None = None) -> str | None:
    """The first 12 hex of the SHA-256 of lines `line` to `end` (default: that line alone), each without
    its line end, joined by "\n": a finding over several lines is bound to all of them."""
    lines = text.split(b"\n")
    end = line if end is None else end
    if line < 1 or end < line or end > len(lines):
        return None
    return hashlib.sha256(b"\n".join(l.rstrip(b"\r") for l in lines[line - 1:end])).hexdigest()[:12]


def parse(text: str):
    """Returns ({fingerprint: (commit, file, rule, line, reason, tag, count)}, problems). `count` is the
    `[count:N]` the reason states before its line tag, or None (the finding is seen once)."""
    entries, problems = {}, []
    lines = text.split("\n")
    for i, raw in enumerate(lines):
        line = raw.rstrip()
        if not line or line.startswith("#"):
            continue
        at = f".gitleaksignore line {i + 1}"
        m = ENTRY.match(line)
        if not m:
            problems.append(f"{at}: not a fingerprint (commit:file:rule:line)")
            continue
        if line in entries:
            problems.append(f"{at}: listed twice: {line}")
            continue
        above = lines[i - 1].strip() if i else ""
        if not above.startswith("#"):
            problems.append(f"{at}: no reason on the line above: {line}")
            continue
        t = TAG.search(above)
        reason = TAG.sub("", above)[1:].strip()
        if not t:
            problems.append(f"{at}: its reason doesn't end with the flagged line's hash, [line:<12 hex>]: {line}")
        if len(reason) < MIN_REASON:
            problems.append(f"{at}: its reason is shorter than {MIN_REASON} characters: {line}")
        entries[line] = (m.group(1), m.group(2), m.group(3), int(m.group(4)), reason,
                         t.group(2) if t else None, int(t.group(1)) if t and t.group(1) else None)
    return entries, problems


def as_findings(found) -> list:
    """Findings as the JSON report gives them; a bare fingerprint stands for one single-line finding."""
    out = []
    for f in found:
        if isinstance(f, str):
            n = int(f.rsplit(":", 1)[1])
            f = {"Fingerprint": f, "StartLine": n, "EndLine": n}
        out.append(f)
    return out


def spans(findings: list) -> dict:
    """{fingerprint: [(start line, end line) of each time it was seen]}."""
    out = collections.defaultdict(list)
    for f in findings:
        start = int(f.get("StartLine") or f["Fingerprint"].rsplit(":", 1)[1])
        out[f["Fingerprint"]].append((start, max(start, int(f.get("EndLine") or start))))
    return out


def count_problems(fp: str, seen: int, stated: int | None) -> list:
    """A fingerprint seen more than once in one scan must have its count stated, and a stated count must
    be what was seen: two findings under one fingerprint (a second value on its line) can't hide."""
    if stated is None and seen > 1:
        return [f"seen {seen} times in one scan but its reason states no [count:{seen}] (a second value on its line?): {fp}"]
    if stated is not None and seen and stated != seen:
        return [f"its reason states [count:{stated}] but the scan saw it {seen} times: {fp}"]
    return []


def judge(repo, head: str, entries: dict, found) -> list:
    """Rules 1 to 3, for entries from parse() and what a scan with no baseline found (findings or bare
    fingerprints)."""
    problems = []
    seen = spans(as_findings(found))
    for fp in sorted(set(seen) - set(entries)):
        problems.append(f"found but not in the baseline: {fp}")
    for fp in sorted(set(entries) - set(seen)):
        problems.append(f"in the baseline but no such finding in the history scanned (stale): {fp}")
    for fp, (commit, path, _rule, line, _reason, tag, count) in sorted(entries.items()):
        problems += count_problems(fp, len(seen.get(fp, [])), count)
        if git(repo, "cat-file", "-e", f"{commit}^{{commit}}") is None:
            problems.append(f"no such commit here: {fp}")
            continue
        if git(repo, "merge-base", "--is-ancestor", commit, head) is None:
            problems.append(f"its commit isn't an ancestor of the head scanned: {fp}")
        blob = git(repo, "show", f"{commit}:{path}", data=True)
        if blob is None:
            problems.append(f"its file isn't in its commit: {fp}")
            continue
        hashes = {line_hash(blob, start, end) for start, end in (seen.get(fp) or [(line, line)])}
        if None in hashes:
            problems.append(f"its file has no line {line} at its commit: {fp}")
        elif tag is not None and hashes != {tag}:
            problems.append(f"its reason's line hash isn't the flagged line's at that commit (moved onto another value?): {fp}")
    return problems


def scan(gitleaks: str, repo, log_opts: str, ignore: str | None = None, config: bytes | None = None) -> set:
    """Fingerprints gitleaks finds; with no `ignore` text, no baseline at all."""
    return {f["Fingerprint"] for f in scan_findings(gitleaks, repo, log_opts, ignore, config)}


def scan_findings(gitleaks: str, repo, log_opts: str, ignore: str | None = None, config: bytes | None = None) -> list:
    """The findings of the JSON report, each time a fingerprint was seen."""
    gitdir = git(repo, "rev-parse", "--absolute-git-dir")
    if gitdir is None:
        raise CantCheck(f"{repo} isn't a git repository")
    with tempfile.TemporaryDirectory() as tmp:
        at = Path(tmp)
        args = [gitleaks, "git", "--no-banner", "--redact", "--no-color", "--exit-code", "10",
                "--report-format", "json", "--report-path", str(at / "found.json"), f"--log-opts={log_opts}"]
        if ignore is not None:
            (at / "baseline").write_text(ignore)
            args += ["--gitleaks-ignore-path", str(at / "baseline")]
        if config is not None:      # the repository's own settings, as the scans in CI read them
            (at / ".gitleaks.toml").write_bytes(config)
        env = {k: v for k, v in os.environ.items() if k not in ("GITLEAKS_CONFIG", "GITLEAKS_CONFIG_TOML")}
        env["GIT_DIR"] = gitdir
        p = subprocess.run([*args, "."], cwd=at, env=env, capture_output=True, text=True)
        errors = [l for l in (p.stdout + p.stderr).splitlines() if re.search(r" (ERR|FTL) ", l)]
        if p.returncode not in (0, 10) or errors:
            raise CantCheck(f"gitleaks failed (exit {p.returncode}): " + " | ".join(errors[:3]))
        return read_report(at / "found.json", p.returncode)


def read_report(path: Path, code: int) -> list:
    """The JSON report, required on both accepted exits and agreeing with the exit status: exit 0 with
    an empty list, exit 10 with a nonempty one. Anything else means the scan can't be trusted."""
    try:
        report = json.loads(path.read_text())
    except OSError:
        raise CantCheck(f"gitleaks exited {code} but wrote no report")
    except ValueError:
        raise CantCheck(f"gitleaks exited {code} but its report isn't JSON")
    if not isinstance(report, list) or not all(isinstance(f, dict) and isinstance(f.get("Fingerprint"), str) for f in report):
        raise CantCheck(f"gitleaks exited {code} but its report isn't a list of findings")
    if code == 0 and report:
        raise CantCheck(f"gitleaks exited 0 (clean) but its report holds {len(report)} findings")
    if code == 10 and not report:
        raise CantCheck("gitleaks exited 10 (findings) but its report is empty")
    return report


SELFCHECK_TRIES = 4


def made_up() -> str:
    # Random letters and digits, made here at run time, so no file holds a value the scan flags. Every
    # fourth character is a digit, so the value always holds several digits spread among its letters
    # (the generic rule's entropy and shape both want that; a run of letters alone may go unflagged).
    return "".join(secrets.choice(string.digits if i % 4 == 3 else string.ascii_letters) for i in range(28))


def selfcheck(gitleaks: str, tries: int = SELFCHECK_TRIES) -> list:
    """A made-up value that goes unflagged is tried again with fresh ones, up to `tries` times, before
    the self-check fails; anything else wrong fails at once."""
    problems = []
    for _ in range(tries):
        problems, unflagged = selfcheck_once(gitleaks)
        if not unflagged:
            return problems
    return problems


def selfcheck_once(gitleaks: str):
    """Returns (problems, whether the only problem was a made-up value gitleaks didn't flag)."""
    with tempfile.TemporaryDirectory() as tmp:
        def g(*a):
            subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", *a],
                           cwd=tmp, check=True, capture_output=True)
        g("init", "--quiet", "-b", "main")
        files = {
            "docs/notes.md": f'api_key = "{made_up()}"\n',
            "tests/plain.test.ts": f'const api_key = "{made_up()}";\n',
            "tests/marked.test.ts": f'const api_key = "{made_up()}";  // TESTONLY {ALLOW}\n',
        }
        for name, text in files.items():
            Path(tmp, name).parent.mkdir(parents=True, exist_ok=True)
            Path(tmp, name).write_text(text)
        g("add", "-A")
        g("commit", "--quiet", "-m", "x")
        head = git(tmp, "rev-parse", "HEAD")
        found = scan(gitleaks, tmp, f"--full-history {head}")
        files_found = {fp.split(":")[1] for fp in found}
        want = {"docs/notes.md", "tests/plain.test.ts"}
        if files_found != want:
            return ([f"self-check: gitleaks flagged {sorted(files_found)}, expected the key under docs/ "
                     "and the unmarked test key, not the marked one"], files_found < want)
        problems = []
        fp = next(f for f in found if ":tests/plain.test.ts:" in f)
        tag = line_hash(Path(tmp, "tests/plain.test.ts").read_bytes(), 1)
        ignore = f"# A made-up key for this self-check, the baseline's form [line:{tag}]\n{fp}\n"
        entries, bad = parse(ignore)
        problems += [f"self-check: {p}" for p in bad + judge(tmp, head, entries, {fp})]
        left = {f.split(":")[1] for f in scan(gitleaks, tmp, f"--full-history {head}", ignore=ignore)}
        if left != {"docs/notes.md"}:
            problems.append(f"self-check: with a baseline in this form gitleaks still flagged {sorted(left)}")
        return problems, False


def check(gitleaks: str, repo, head: str) -> list:
    problems = selfcheck(gitleaks)
    if problems:
        return problems
    text = git(repo, "show", f"{head}:.gitleaksignore", data=True)
    text = text.decode("utf-8") if text is not None else ""
    config = git(repo, "show", f"{head}:.gitleaks.toml", data=True)
    entries, problems = parse(text)
    found = scan_findings(gitleaks, repo, f"--full-history {head}", config=config)
    return problems + judge(repo, head, entries, found)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--gitleaks")
    ap.add_argument("--head", default="HEAD")
    ap.add_argument("--repo", default=".")
    ap.add_argument("--line-hash", nargs="+", metavar="COMMIT FILE LINE [END]")
    a = ap.parse_args(argv)
    if a.line_hash:
        if len(a.line_hash) not in (3, 4) or not all(n.isdigit() for n in a.line_hash[2:]):
            ap.error("--line-hash takes COMMIT FILE LINE [END LINE]")
        commit, path, line, *end = a.line_hash
        blob = git(a.repo, "show", f"{commit}:{path}", data=True)
        h = line_hash(blob, int(line), int(end[0]) if end else None) if blob is not None else None
        if h is None:
            print(f"baseline-check: no line {line} of {path} at {commit}", file=sys.stderr)
            return 2
        print(f"[line:{h}]")
        return 0
    if not a.gitleaks:
        ap.error("--gitleaks is needed")
    head = git(a.repo, "rev-parse", "--verify", f"{a.head}^{{commit}}")
    if head is None:
        print(f"baseline-check: {a.head} isn't a commit here", file=sys.stderr)
        return 2
    if git(a.repo, "rev-parse", "--is-shallow-repository") != "false":
        print("baseline-check: this clone is shallow, so the history can't be checked", file=sys.stderr)
        return 2
    try:
        problems = check(a.gitleaks, a.repo, head)
    except CantCheck as e:
        print(f"baseline-check: {e}", file=sys.stderr)
        return 2
    for p in problems:
        print(p)
    if not problems:
        print(f"baseline-check: .gitleaksignore matches the findings in {head[:12]}'s whole history")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
