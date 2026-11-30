"""The Ship step's settings check (RELEASING.md, Ship, step 3): can the change between what is
installed and what is being installed change which MCP servers, plugins or claude.ai connectors
load for Cain?

The full connector check (cain/tools/connector-check.sh, cain/docs/connector-check.md) can't run
on the Pi any more: Cain runs as his own user, and `claude mcp list` under his managed settings
starts a second Discord bridge, which takes the owner's Discord channel. So when nothing that
decides what loads has changed, this says so and the full check isn't needed. Any other
difference, or anything it can't decide, is "changed", and the full check's passing line stays
the rule.

  python settings_connector_same.py --installed <Cain version> --head <full sha> [--ref origin/main]
  python settings_connector_same.py <old settings.json> <new settings.json>

The first form is the Ship step's. It takes the old side from git: every commit on --ref whose
cain/config.yaml carries the installed version (the newest is named), so a stray commit under that
version can't make a false "unchanged". The new side is --head, main's tip as Home Assistant builds
it. Besides the settings it needs nothing changed between each old commit and the head in the other
paths that decide what loads (OTHER_PATHS, below), and it refuses a shallow clone
(`git fetch --unshallow origin main` first). The second form compares two settings files only, with
the run commands looked up in this checkout; it is a build session's aid, never the Ship answer.

It prints one line, "connector rules unchanged" (exit 0) or "connector rules changed: <why>"
(exit 1), followed by detail lines. Only exit 0 with that exact first line means unchanged: any
other output, a traceback, a timeout or another exit counts as changed (RELEASING.md). It compares
parsed JSON, never text, and fails closed: a file that can't be read, isn't UTF-8, starts with a
byte-order mark, doesn't parse, has a duplicate key at any depth, uses NaN or Infinity, holds a
lone surrogate escape, or isn't an object counts as changed.
"""
from __future__ import annotations

import argparse
import json
import os
import pathlib
import re
import subprocess
import sys

SETTINGS = "cain/rootfs/opt/cain/settings.json"
CONFIG = "cain/config.yaml"
OPT = "cain/rootfs/opt/cain/"
UNCHANGED = "connector rules unchanged"
CHANGED = "connector rules changed"
ROOT = pathlib.Path(__file__).resolve().parents[2]

# -- the settings file ----------------------------------------------------------------
#
# Keys whose values may differ, each only in the way its checker allows. A key is a path from the
# top of the file. Everything else must be identical, present or absent alike.
#
# permissions.allow: only removed entries. An allow rule can't load a server, but an added one
# lets a tool run unasked, so it is read as a change.
# permissions.deny and permissions.ask: an added rule gates tool calls of servers that have
# already loaded; it loads or unloads nothing. Except one that reaches the chat plugin (Discord)
# or its bridge: refusing or holding its tools cuts Dane's channel, so that is a change.
# statusLine and hooks: run commands. They may differ only when every command is Bun running one
# of Cain's own .ts files from the image (RUN_COMMAND), so the code that runs is in this
# repository at the head and read at review.

MISSING = object()

# The chat plugin's tools and server, as Claude Code names them, and its bridge's (the "discord"
# server of cain/rootfs/opt/cain/discord/seed-mcp.json, named mcp__discord should it ever load
# outside the plugin). A deny or ask rule that names or prefix-covers any of these reaches the chat.
CHAT_TOOLS = ("reply", "fetch_messages", "download_attachment", "edit_message", "react")
CHAT_SERVERS = ("mcp__plugin_discord_discord", "mcp__discord")
CHAT_NAMES = CHAT_SERVERS + tuple(f"{s}__{t}" for s in CHAT_SERVERS for t in CHAT_TOOLS)
CHAT_PREFIXES = ("mcp__plugin_discord", "mcp__discord")
WILDCARDS = "*?["

_SEG = r"[A-Za-z0-9_][A-Za-z0-9_.-]*"
RUN_COMMAND = re.compile(rf"(?:bun|/usr/local/bin/bun) (/opt/cain/(?:{_SEG}/)*{_SEG}\.ts)(?: \|\| exit 2)?")
HOOK_GROUP_KEYS = {"matcher", "hooks"}
HOOK_KEYS = {"type", "command", "timeout", "onFailure"}
STATUS_KEYS = {"type", "command", "padding"}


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
        value = json.loads(text, object_pairs_hook=_no_duplicates, parse_constant=_no_constant)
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
    # Canonical text of the parsed values, so true and 1, or 1 and 1.0, never count as equal.
    return json.dumps(a, sort_keys=True) == json.dumps(b, sort_keys=True)


def _show(path: tuple) -> str:
    return ".".join(path)


def _rules(value, where: str) -> list[str]:
    if value is MISSING:
        return []
    if not isinstance(value, list) or not all(isinstance(r, str) for r in value):
        raise Undecidable(f"{where} isn't a list of strings")
    return value


def reaches_chat(rule: str) -> bool:
    """Does this deny or ask rule name or cover a tool of the chat plugin or its bridge?"""
    r = rule.strip().lower()
    if r.startswith(CHAT_PREFIXES):
        return True
    cut = min((r.find(c) for c in WILDCARDS if c in r), default=-1)
    if cut >= 0:
        literal = r[:cut]
        # A wildcard whose literal part is a prefix of mcp__ (bare *, m*, mcp*) or goes on from it
        # (mcp__*, mcp__plugin*, mcp__x*): read as one that can match the chat's tools.
        if "mcp__".startswith(literal) or literal.startswith("mcp__"):
            return True
    # A prefix of the chat server's or a chat tool's name (mcp__, mcp__plugin, mcp__plugin_dis...).
    return bool(r) and any(name.startswith(r) for name in CHAT_NAMES)


def check_allow(old, new, where, exists) -> list[str]:
    added = sorted(set(_rules(new, where)) - set(_rules(old, where)))
    return [f"{where}: {r!r} added" for r in added]


def check_deny_ask(old, new, where, exists) -> list[str]:
    added = sorted(set(_rules(new, where)) - set(_rules(old, where)))
    return [f"{where}: {r!r} added, which reaches the chat plugin or its bridge" for r in added if reaches_chat(r)]


def _command(cmd, where: str, exists) -> list[str]:
    if not isinstance(cmd, str):
        return [f"{where} isn't a string"]
    m = RUN_COMMAND.fullmatch(cmd)
    if not m:
        return [f"{where} {cmd!r} isn't `bun <one /opt/cain/ .ts file>`, optionally `|| exit 2`"]
    if exists is not None and not exists(m.group(1)[len("/opt/cain/"):]):
        return [f"{where} runs {m.group(1)}, which isn't a file at {OPT}{m.group(1)[len('/opt/cain/'):]} on the new side"]
    return []


def _status_line(value, where, exists) -> list[str]:
    if value is MISSING:
        return []
    if not isinstance(value, dict):
        return [f"{where} isn't an object"]
    out = [f"{where}.{k} isn't a known key" for k in sorted(set(value) - STATUS_KEYS)]
    if value.get("type") != "command":
        out.append(f"{where}.type isn't \"command\"")
    return out + _command(value.get("command"), f"{where}.command", exists)


def _hooks(value, where, exists) -> list[str]:
    if value is MISSING:
        return []
    if not isinstance(value, dict):
        return [f"{where} isn't an object"]
    out = []
    for event, groups in value.items():
        if not isinstance(groups, list):
            out.append(f"{where}.{event} isn't a list")
            continue
        for i, group in enumerate(groups):
            g = f"{where}.{event}[{i}]"
            if not isinstance(group, dict) or not isinstance(group.get("hooks"), list):
                out.append(f"{g} isn't an object with a hooks list")
                continue
            out += [f"{g}.{k} isn't a known key" for k in sorted(set(group) - HOOK_GROUP_KEYS)]
            for j, hook in enumerate(group["hooks"]):
                h = f"{g}.hooks[{j}]"
                if not isinstance(hook, dict):
                    out.append(f"{h} isn't an object")
                    continue
                out += [f"{h}.{k} isn't a known key" for k in sorted(set(hook) - HOOK_KEYS)]
                if hook.get("type") != "command":
                    out.append(f"{h}.type isn't \"command\"")
                out += _command(hook.get("command"), f"{h}.command", exists)
    return out


def _runs(shape):
    def check(old, new, where, exists) -> list[str]:
        # Both sides must have the allowed shape; the files run must be there on the new side.
        return [f"old {r}" for r in shape(old, where, None)] + shape(new, where, exists)
    return check


CHECKED = {
    ("permissions", "allow"): check_allow,
    ("permissions", "deny"): check_deny_ask,
    ("permissions", "ask"): check_deny_ask,
    ("statusLine",): _runs(_status_line),
    ("hooks",): _runs(_hooks),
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


def tree_exists(root: pathlib.Path):
    """A lookup of /opt/cain/<rel> in a checkout: a regular file, not a link."""
    def exists(rel: str) -> bool:
        p = root / OPT / rel
        return p.is_file() and not p.is_symlink()
    return exists


def judge(old_bytes: bytes, new_bytes: bytes, old_label="old", new_label="new", exists=None) -> tuple[bool, list[str]]:
    """(unchanged, lines): lines[0] is the verdict, the rest say why."""
    if exists is None:
        exists = tree_exists(ROOT)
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


def git(*args: str) -> bytes:
    return subprocess.run(("git", *args), check=True, capture_output=True).stdout


def show_or_none(sha: str, path: str) -> bytes | None:
    try:
        return git("show", f"{sha}:{path}")
    except subprocess.CalledProcessError:
        return None


def git_exists(sha: str):
    """A lookup of /opt/cain/<rel> at a commit: a regular file (mode 100644 or 100755)."""
    def exists(rel: str) -> bool:
        out = git("ls-tree", "-z", sha, "--", OPT + rel).decode("utf-8", "replace")
        entries = [e for e in out.split("\0") if e]
        return len(entries) == 1 and entries[0].split(" ", 2)[:2] in (["100644", "blob"], ["100755", "blob"])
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


def judge_installed(version: str, head: str, ref: str) -> tuple[bool, list[str]]:
    try:
        if git("rev-parse", "--is-shallow-repository").decode().strip() != "false":
            return False, [f"{CHANGED}: can't decide", "shallow clone: run git fetch --unshallow origin main first"]
        head_sha = git("rev-parse", "--verify", f"{head}^{{commit}}").decode().strip()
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
    p.add_argument("--head", help="main's tip, the commit Home Assistant builds")
    p.add_argument("--ref", default="origin/main", help="where to look for the installed version")
    a = p.parse_args(argv)
    if a.installed or a.head:
        if a.files or not (a.installed and a.head):
            p.error("--installed and --head go together, without files")
        same, lines = judge_installed(a.installed, a.head, a.ref)
    elif len(a.files) == 2:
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
    print("\n".join(lines))
    return 0 if same else 1


if __name__ == "__main__":
    sys.exit(main())
