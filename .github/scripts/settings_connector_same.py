"""The Ship step's settings check (RELEASING.md, Ship, step 3): can the change between what is
installed and what is being installed change which MCP servers, plugins or claude.ai connectors
load for Cain?

What it replaces, and only that: the old live check (cain/tools/connector-check.sh,
cain/docs/connector-check.md) listed which claude.ai connectors load under the candidate settings
file. It never ran hooks, status-line commands or the candidate image's code, so those are covered
by the pull request's review and the owner's Ship tap, then as now. The live check can't run on the
Pi any more: Cain runs as his own user, and `claude mcp list` under his managed settings starts a
second Discord bridge, which takes the owner's Discord channel. So when nothing that decides what
loads has changed, in the narrow ways below, this says so and the listing isn't needed. Any other
difference, or anything it can't decide, is "changed", and the live check's passing line stays the
rule.

  python settings_connector_same.py --installed <Cain version> --head <full sha> [--ref <rev>] [--explain]
  python settings_connector_same.py <old settings.json> <new settings.json> [--explain]

The first form is the Ship step's, run from main's own copy of this file at that same sha
(`git show <sha>:.github/scripts/settings_connector_same.py | python3 -I - ...`). It takes the old
side from git: every commit reachable from --ref (default: --head) whose cain/config.yaml carries
the installed version, so a stray commit under that version can't make a false "unchanged". The
new side is --head, the full sha of main's tip as Home Assistant builds it. Besides the settings it
needs nothing changed between each old commit and the head in the other paths that decide what
loads (OTHER_PATHS, below), and it refuses a shallow clone (`git fetch --unshallow origin main`
first). The second form compares two settings files only, with the status-line file looked up in
this checkout; it is a build session's aid, never the Ship answer.

Output. Unchanged: exactly one line, "connector rules unchanged", on stdout, nothing on stderr,
exit 0. With --explain it adds detail lines (both commits) after it, for the report; the Ship
decision is always taken from a run without --explain. Changed: "connector rules changed: <why>"
and the reasons, exit 1. Any other output, a traceback, a timeout or another exit counts as changed
(RELEASING.md). It compares parsed JSON, never text, type-sensitively, and fails closed: a file that
can't be read, isn't UTF-8, starts with a byte-order mark, doesn't parse, has a duplicate key at any
depth, uses NaN or Infinity, a float (1.0, 1e3), -0 or an integer beyond plus or minus 2^53, holds
a lone surrogate escape, or isn't an object counts as changed ("can't decide").
"""
from __future__ import annotations

import argparse
import collections
import json
import pathlib
import re
import subprocess
import sys

SETTINGS = "cain/rootfs/opt/cain/settings.json"
CONFIG = "cain/config.yaml"
OPT = "cain/rootfs/opt/cain/"
UNCHANGED = "connector rules unchanged"
CHANGED = "connector rules changed"

# -- the settings file ----------------------------------------------------------------
#
# Keys whose values may differ, each only in the way its checker allows. A key is a path from the
# top of the file. Everything else must be identical, present or absent alike: permissions.allow
# and hooks included (any difference there, an entry removed, the order, a matcher, a timeout or
# an onFailure, is a change).
#
# permissions.deny and permissions.ask: only ADDED entries, and each only a file rule,
# Read(//<path>), Edit(//<path>) or Write(//<path>), on an absolute path with no * before its last
# segment (FILE_RULE). A file rule gates Claude's own file tools on that path; it names no MCP
# server, plugin, skill or other tool, so it loads or unloads nothing. A removed entry, or any other
# added entry (mcp__..., *, Skill(...), ToolSearch, WaitForMcpServers, WebFetch, WebSearch, Bash or
# any other tool), is a change.
#
# statusLine: may differ only when the new side is exactly {"type": "command", "command":
# "/usr/local/bin/bun /opt/cain/<name>.ts"} (STATUS_COMMAND; <name> only letters, digits, -, _
# and /, no empty segment), the file a regular file, git mode 100644, at
# cain/rootfs/opt/cain/<name>.ts at the head, and the old side is absent or of that same shape.

MISSING = object()

_NAME = r"[A-Za-z0-9_-]+(?:/[A-Za-z0-9_-]+)*"
STATUS_COMMAND = re.compile(rf"/usr/local/bin/bun /opt/cain/({_NAME})\.ts")
STATUS_KEYS = {"type", "command"}
_DIR = r"[A-Za-z0-9_.+@-]+"
_LAST = r"[A-Za-z0-9_.+@*-]+"
FILE_RULE = re.compile(rf"(?:Read|Edit|Write)\(//((?:{_DIR}/)*{_LAST})\)")
MAX_INT = 2 ** 53


class Undecidable(ValueError):
    """The input can't be judged: it counts as changed."""


def _no_duplicates(pairs):
    seen = set()
    for key, _ in pairs:
        if key in seen:
            raise Undecidable(f"duplicate key {key!r}")
        seen.add(key)
    return dict(pairs)


def _no_constant(name):
    raise Undecidable(f"non-standard number {name}")


def _no_float(text):
    raise Undecidable(f"a float {text[:40]!r}")


def _strict_int(text):
    if text == "-0":
        raise Undecidable("-0")
    if len(text.lstrip("-")) > 16:
        raise Undecidable(f"an integer beyond plus or minus 2^53 ({text[:40]}...)")
    value = int(text)
    if abs(value) > MAX_INT:
        raise Undecidable(f"an integer beyond plus or minus 2^53 ({text})")
    return value


def _lone_surrogate(value) -> bool:
    # json joins a valid surrogate pair escape into one character; one left over is lone.
    if isinstance(value, str):
        return any(0xD800 <= ord(c) <= 0xDFFF for c in value)
    if isinstance(value, dict):
        return any(_lone_surrogate(k) or _lone_surrogate(v) for k, v in value.items())
    if isinstance(value, list):
        return any(_lone_surrogate(v) for v in value)
    return False


def parse(data: bytes, label: str) -> dict:
    """The settings as an object, or Undecidable saying why not."""
    if data.startswith(b"\xef\xbb\xbf"):
        raise Undecidable(f"{label} starts with a UTF-8 byte-order mark")
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        raise Undecidable(f"{label} isn't UTF-8") from None
    try:
        value = json.loads(text, object_pairs_hook=_no_duplicates, parse_constant=_no_constant,
                           parse_float=_no_float, parse_int=_strict_int)
    except Undecidable as e:
        raise Undecidable(f"{label}: {e}") from None
    except (ValueError, RecursionError) as e:
        raise Undecidable(f"{label} doesn't parse ({e})") from None
    if not isinstance(value, dict):
        raise Undecidable(f"{label} isn't a JSON object")
    if _lone_surrogate(value):
        raise Undecidable(f"{label} holds a lone surrogate escape")
    return value


def _same(a, b) -> bool:
    # Canonical text of the parsed values, so true and 1 never count as equal.
    return json.dumps(a, sort_keys=True) == json.dumps(b, sort_keys=True)


def _show(path: tuple) -> str:
    return ".".join(path)


def _rules(value, where: str) -> list[str]:
    if not isinstance(value, list) or not all(isinstance(r, str) for r in value):
        raise Undecidable(f"{where} isn't a list of strings")
    return value


def file_rule(rule: str) -> bool:
    """Read(//<path>), Edit(//<path>) or Write(//<path>): absolute, no * before the last segment."""
    m = FILE_RULE.fullmatch(rule)
    return bool(m) and not any(seg in (".", "..") for seg in m.group(1).split("/"))


def check_deny_ask(old, new, where, exists) -> list[str]:
    if new is MISSING:
        return [f"{where} removed"]
    new_rules = collections.Counter(_rules(new, where))
    old_rules = collections.Counter([] if old is MISSING else _rules(old, where))
    removed = sorted((old_rules - new_rules).elements())
    added = sorted((new_rules - old_rules).elements())
    out = [f"{where}: {r!r} removed" for r in removed]
    out += [f"{where}: {r!r} added, which isn't Read, Edit or Write on an absolute //path"
            for r in added if not file_rule(r)]
    return out


def status_line_ok(value, where, exists) -> list[str]:
    if not isinstance(value, dict):
        return [f"{where} isn't an object"]
    out = [f"{where}.{k} isn't allowed" for k in sorted(set(value) - STATUS_KEYS)]
    if value.get("type") != "command":
        out.append(f"{where}.type isn't \"command\"")
    cmd = value.get("command")
    m = STATUS_COMMAND.fullmatch(cmd) if isinstance(cmd, str) else None
    if not m:
        out.append(f"{where}.command {cmd!r} isn't exactly `/usr/local/bin/bun /opt/cain/<name>.ts`")
    elif exists is not None and not exists(m.group(1) + ".ts"):
        out.append(f"{where}.command runs /opt/cain/{m.group(1)}.ts, which isn't a regular file "
                   f"(mode 100644) at {OPT}{m.group(1)}.ts on the new side")
    return out


def check_status_line(old, new, where, exists) -> list[str]:
    if new is MISSING:
        return [f"{where} removed"]
    out = [] if old is MISSING else [f"old {r}" for r in status_line_ok(old, where, None)]
    return out + status_line_ok(new, where, exists)


CHECKED = {
    ("permissions", "deny"): check_deny_ask,
    ("permissions", "ask"): check_deny_ask,
    ("statusLine",): check_status_line,
}
ALLOWED = set(CHECKED)
ALLOWED_PARENTS = {path[:-1] for path in ALLOWED if len(path) > 1}


def differences(old: dict, new: dict, exists, path: tuple = ()) -> list[str]:
    """Every difference that may decide what loads, as a line naming its key; empty when none."""
    out = []
    for key in sorted(set(old) | set(new)):
        here = path + (key,)
        a, b = old.get(key, MISSING), new.get(key, MISSING)
        if a is not MISSING and b is not MISSING and _same(a, b):
            continue
        if here in CHECKED:
            out.extend(CHECKED[here](a, b, _show(here), exists))
        elif a is MISSING:
            out.append(f"{_show(here)} added")
        elif b is MISSING:
            out.append(f"{_show(here)} removed")
        elif here in ALLOWED_PARENTS and isinstance(a, dict) and isinstance(b, dict):
            out.extend(differences(a, b, exists, here))
        else:
            out.append(f"{_show(here)} changed")
    return out


def _checkout_root() -> pathlib.Path:
    # The checkout this file sits in, or the working directory when it runs from stdin.
    try:
        return pathlib.Path(__file__).resolve().parents[2]
    except (NameError, IndexError):
        return pathlib.Path.cwd()


def tree_exists(root: pathlib.Path):
    """A lookup of /opt/cain/<rel> in a checkout: a regular file, not a link."""
    def exists(rel: str) -> bool:
        p = root / OPT / rel
        return p.is_file() and not p.is_symlink()
    return exists


def judge(old_bytes: bytes, new_bytes: bytes, old_label="old", new_label="new", exists=None) -> tuple[bool, list[str]]:
    """(unchanged, lines): lines[0] is the verdict, the rest say why."""
    if exists is None:
        exists = tree_exists(_checkout_root())
    try:
        old = parse(old_bytes, old_label)
        new = parse(new_bytes, new_label)
        diff = differences(old, new, exists)
    except Undecidable as e:
        return False, [f"{CHANGED}: can't decide", str(e)]
    if diff:
        return False, [f"{CHANGED}: {len(diff)} difference(s) can decide what loads"] + diff
    return True, [UNCHANGED]


# -- the other paths that decide what loads ----------------------------------------------
#
# Between each old commit and the head, none of these may change at all:
# - the Claude Code version pin: the lines of cain/Dockerfile naming CLAUDE_VERSION (only those
#   lines: the io.hass.version label changes every release);
# - the chat plugin's bridge and pin (cain/rootfs/opt/cain/discord/) and the plugin seed
#   (cain/rootfs/opt/cain/plugin-seed/, built in the image from the pin today);
# - any managed-mcp.json, and anything under a managed-settings.d, anywhere in the tree;
# - the files that install the managed settings into /etc/claude-code (INSTALLERS).
#
# Every tracked file that mentions /etc/claude-code is in INSTALLERS or in ETC_MENTIONS, with the
# reason it isn't one (tests/test_settings_connector_same.py greps the tree), so a new installer
# can't slip in unlisted.

DOCKERFILE = "cain/Dockerfile"
PIN = "CLAUDE_VERSION"
WATCHED_DIRS = ("cain/rootfs/opt/cain/discord/", "cain/rootfs/opt/cain/plugin-seed/")
INSTALLERS = (
    "cain/rootfs/opt/cain/c1/lock.sh",          # installs settings.json as managed-settings.json
    "cain/rootfs/opt/cain/c1/cutover.sh",       # removes /etc/claude-code and runs lock.sh managed
    "cain/rootfs/etc/services.d/cain/run",      # chooses lock.sh managed or old at every start
)
ETC_MENTIONS = {
    SETTINGS: "the settings themselves, judged above (a deny rule on /etc/claude-code)",
    DOCKERFILE: "a comment only; its version pin is compared on its own",
    "cain/rootfs/opt/cain/c1/check.ts": "checks Cain can't write the managed files; installs nothing",
    "cain/rootfs/opt/cain/pcjobs/worker.ts": "the PC worker reads the path on the owner's PC; installs nothing here",
    "cain/DOCS.md": "documentation",
    "RELEASING.md": "documentation",
    "cain/docs/connector-check.md": "documentation",
    "cain/tools/connector-check.sh": "a tool outside the image (tools/ doesn't ship)",
    "cain/tests/settings.test.ts": "a test",
    "tests/test_addon.py": "a test",
    "tests/test_settings_connector_same.py": "this check's test",
    "tests/fixtures/settings_pr88_old.json": "a test fixture",
    "tests/fixtures/settings_pr88_new.json": "a test fixture",
    ".github/scripts/settings_connector_same.py": "this check",
}


def watched(path: str) -> bool:
    parts = path.split("/")
    return (path.startswith(WATCHED_DIRS) or parts[-1] == "managed-mcp.json"
            or "managed-settings.d" in parts[:-1] or path in INSTALLERS)


def pin_lines(dockerfile: bytes | None) -> list[str] | None:
    if dockerfile is None:
        return None
    return [line.strip() for line in dockerfile.decode("utf-8", "replace").splitlines() if PIN in line]


def other_paths(old_sha: str, head_sha: str) -> list[str]:
    """Each change between the two commits to a path that decides what loads, as a reason."""
    names = git("diff", "--name-only", "--no-renames", "-z", old_sha, head_sha).decode("utf-8", "replace")
    out = [f"{p} changed" for p in sorted(n for n in names.split("\0") if n and watched(n))]
    old_pin, new_pin = pin_lines(show_or_none(old_sha, DOCKERFILE)), pin_lines(show_or_none(head_sha, DOCKERFILE))
    if new_pin is None or not any(line.startswith(f"ARG {PIN}=") for line in new_pin):
        out.append(f"{DOCKERFILE} has no ARG {PIN} line on the new side")
    elif old_pin != new_pin:
        out.append(f"the Claude Code version pin in {DOCKERFILE} changed ({old_pin} to {new_pin})")
    return out


# -- the old side from git ------------------------------------------------------------

_VERSION = re.compile(r'^version:\s*"(\d+\.\d+\.\d+)"\s*$', re.M)
FULL_SHA = re.compile(r"[0-9a-f]{40}|[0-9a-f]{64}")


def git(*args: str) -> bytes:
    return subprocess.run(("git", *args), check=True, capture_output=True).stdout


def show_or_none(sha: str, path: str) -> bytes | None:
    try:
        return git("show", f"{sha}:{path}")
    except subprocess.CalledProcessError:
        return None


def git_exists(sha: str):
    """A lookup of /opt/cain/<rel> at a commit: exactly one entry, a regular file of mode 100644."""
    def exists(rel: str) -> bool:
        path = OPT + rel
        out = git("ls-tree", "-z", "--full-tree", sha, "--", path).decode("utf-8", "replace")
        entries = [e for e in out.split("\0") if e]
        if len(entries) != 1 or "\t" not in entries[0]:
            return False
        meta, name = entries[0].split("\t", 1)
        return name == path and meta.split(" ")[:2] == ["100644", "blob"]
    return exists


def config_version(text: str) -> str | None:
    """The one top-level quoted version in a config.yaml, or None."""
    found = _VERSION.findall(text)
    return found[0] if len(found) == 1 else None


def commits_with_version(ref: str, version: str) -> list[str]:
    """Every commit reachable from ref whose cain/config.yaml carries version, newest first."""
    out = []
    for sha in git("rev-list", "--topo-order", ref).decode().split():
        try:
            text = git("show", f"{sha}:{CONFIG}").decode("utf-8")
        except (subprocess.CalledProcessError, UnicodeDecodeError):
            continue
        if config_version(text) == version:
            out.append(sha)
    return out


def judge_installed(version: str, head: str, ref: str | None = None) -> tuple[bool, list[str]]:
    """(unchanged, lines): lines[0] is the verdict, the rest say why (or, unchanged, the commits)."""
    if not FULL_SHA.fullmatch(head or ""):
        return False, [f"{CHANGED}: can't decide", f"--head {head!r} isn't a full commit sha"]
    ref = ref or head
    try:
        if git("rev-parse", "--is-shallow-repository").decode().strip() != "false":
            return False, [f"{CHANGED}: can't decide", "shallow clone: run git fetch --unshallow origin main first"]
        head_sha = git("rev-parse", "--verify", f"{head}^{{commit}}").decode().strip()
        if head_sha != head:
            return False, [f"{CHANGED}: can't decide", f"--head {head} resolves to {head_sha}"]
        new_bytes = git("show", f"{head_sha}:{SETTINGS}")
        olds = commits_with_version(ref, version)
        if not olds:
            return False, [f"{CHANGED}: can't decide", f"no commit on {ref} has Cain {version} in {CONFIG}"]
        exists = git_exists(head_sha)
        seen: set[bytes] = set()
        for sha in olds:
            tail = f"old side {sha} (Cain {version}), new side {head_sha}"
            blob = show_or_none(sha, SETTINGS)
            if blob is None:
                return False, [f"{CHANGED}: can't decide", f"{sha} has no {SETTINGS}"]
            if blob not in seen:
                seen.add(blob)
                same, lines = judge(blob, new_bytes, f"settings at {sha}", f"settings at {head_sha}", exists)
                if not same:
                    return False, lines + [tail]
            reasons = other_paths(sha, head_sha)
            if reasons:
                return False, [f"{CHANGED}: {len(reasons)} other path(s) that decide what loads changed"] + reasons + [tail]
    except subprocess.CalledProcessError as e:
        return False, [f"{CHANGED}: can't decide", f"git failed: {(e.stderr or b'').decode(errors='replace').strip()}"]
    return True, [UNCHANGED, f"old side {olds[0]} (the newest commit on {ref} with Cain {version}), "
                             f"new side {head_sha}; {len(olds)} commit(s) with Cain {version} compared"]


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("files", nargs="*", help="old and new settings.json")
    p.add_argument("--installed", help="the Cain version Home Assistant has installed")
    p.add_argument("--head", help="the full sha of main's tip, the commit Home Assistant builds")
    p.add_argument("--ref", help="where to look for the installed version (default: --head)")
    p.add_argument("--explain", action="store_true",
                   help="after the verdict, print the detail lines (both commits) for the report")
    a = p.parse_args(argv)
    if a.installed or a.head:
        if a.files or not (a.installed and a.head):
            p.error("--installed and --head go together, without files")
        same, lines = judge_installed(a.installed, a.head, a.ref)
    elif len(a.files) == 2 and not a.ref:
        try:
            with open(a.files[0], "rb") as f:
                old = f.read()
            with open(a.files[1], "rb") as f:
                new = f.read()
        except OSError as e:
            same, lines = False, [f"{CHANGED}: can't decide", f"can't read: {e}"]
        else:
            same, lines = judge(old, new, a.files[0], a.files[1])
            if same:
                lines.append("settings files only: the other paths that decide what loads need the --installed form")
    else:
        p.error("give two settings files, or --installed and --head")
    if same and not a.explain:
        lines = lines[:1]
    sys.stdout.write("\n".join(lines) + "\n")
    return 0 if same else 1


if __name__ == "__main__":
    sys.exit(main())
