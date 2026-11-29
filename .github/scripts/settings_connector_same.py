"""The Ship step's settings check (RELEASING.md, Ship, step 3): can a change to Cain's managed
settings (cain/rootfs/opt/cain/settings.json) change which MCP servers, plugins or claude.ai
connectors load?

The full connector check (cain/tools/connector-check.sh, cain/docs/connector-check.md) can't run
on the Pi any more: Cain runs as his own user, and `claude mcp list` under his managed settings
starts a second Discord bridge, which takes the owner's Discord channel. So when two settings
files differ only inside keys that can't decide what loads, this says so and the full check isn't
needed. Any other difference, or anything it can't decide, is "changed", and the full check's
passing line stays the rule.

  python settings_connector_same.py <old settings.json> <new settings.json>
  python settings_connector_same.py --installed <Cain version> --head <sha> [--ref origin/main]

The second form takes the old side from git: the newest commit on --ref whose cain/config.yaml
carries the installed version. It also compares every other commit on --ref carrying that
version, so a stray commit under that version can't make a false "unchanged". It refuses a
shallow clone (`git fetch --unshallow origin main` first).

It prints one line, "connector rules unchanged" (exit 0) or "connector rules changed: <why>"
(exit 1), followed by detail lines. It compares parsed JSON, never text, and fails closed: a file
that can't be read, isn't UTF-8, doesn't parse, has a duplicate key at any depth, uses NaN or
Infinity, or isn't an object counts as changed.
"""
from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys

SETTINGS = "cain/rootfs/opt/cain/settings.json"
CONFIG = "cain/config.yaml"
UNCHANGED = "connector rules unchanged"
CHANGED = "connector rules changed"

# Keys whose values may differ freely: none of them can change which MCP servers, plugins or
# claude.ai connectors load. A key is a path from the top of the file. Everything else must be
# identical, present or absent alike. Add a key here only with its reason.
ALLOWED = {
    # Permission rules decide whether a tool call is allowed, asked about or refused. They act on
    # tools of servers that have already loaded; a rule naming an mcp__ tool can refuse its use,
    # never load or unload its server. Only these three lists: anything else under permissions
    # (disableBypassPermissionsMode, defaultMode, additionalDirectories, ...) must stay equal.
    ("permissions", "allow"): "allow rules gate tool calls, not which servers load",
    ("permissions", "deny"): "deny rules gate tool calls, not which servers load",
    ("permissions", "ask"): "ask rules gate tool calls, not which servers load",
    # The status line is a command whose output is shown under the prompt. It runs beside a
    # session whose servers have loaded and has no say in what loads.
    ("statusLine",): "a display command, with no say in what loads",
    # Hooks run commands at session events (a tool call, a prompt, the end of a turn). Which
    # servers, plugins and connectors load is set by the keys outside this list, and
    # allowManagedMcpServersOnly makes the managed allow list the only one that counts, whatever a
    # hook's command might write elsewhere. A hook is still code: its diff is read at review.
    ("hooks",): "event commands; what loads is set by the keys outside this list",
    # Prompt suggestions are a display setting of the input box.
    ("promptSuggestionEnabled",): "a display setting of the input box",
    # Skill overrides show or hide skills. Skills are instructions, not servers or plugins: hiding
    # one loads or unloads no MCP server, plugin or connector.
    ("skillOverrides",): "shows or hides skills, which are not servers or plugins",
}
ALLOWED_PARENTS = {path[:-1] for path in ALLOWED if len(path) > 1}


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


def parse(data: bytes, label: str) -> dict:
    """The settings as an object, or Undecidable saying why not."""
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        raise Undecidable(f"{label} isn't UTF-8") from None
    try:
        value = json.loads(text, object_pairs_hook=_no_duplicates, parse_constant=_no_constant)
    except Undecidable as e:
        raise Undecidable(f"{label}: {e}") from None
    except ValueError as e:
        raise Undecidable(f"{label} doesn't parse ({e})") from None
    if not isinstance(value, dict):
        raise Undecidable(f"{label} isn't a JSON object")
    return value


def _same(a, b) -> bool:
    # Canonical text of the parsed values, so true and 1, or 1 and 1.0, never count as equal.
    return json.dumps(a, sort_keys=True) == json.dumps(b, sort_keys=True)


def _show(path: tuple) -> str:
    return ".".join(path)


def differences(old: dict, new: dict, path: tuple = ()) -> list[str]:
    """Every difference outside ALLOWED, as a line naming its key; empty when none."""
    out = []
    for key in sorted(set(old) | set(new)):
        here = path + (key,)
        if here in ALLOWED:
            continue
        if key not in old:
            out.append(f"{_show(here)} added")
        elif key not in new:
            out.append(f"{_show(here)} removed")
        elif here in ALLOWED_PARENTS and isinstance(old[key], dict) and isinstance(new[key], dict):
            out.extend(differences(old[key], new[key], here))
        elif not _same(old[key], new[key]):
            out.append(f"{_show(here)} changed")
    return out


def judge(old_bytes: bytes, new_bytes: bytes, old_label="old", new_label="new") -> tuple[bool, list[str]]:
    """(unchanged, lines): lines[0] is the verdict, the rest say why."""
    try:
        old = parse(old_bytes, old_label)
        new = parse(new_bytes, new_label)
    except Undecidable as e:
        return False, [f"{CHANGED}: can't decide", str(e)]
    diff = differences(old, new)
    if diff:
        return False, [f"{CHANGED}: {len(diff)} key(s) outside the allow list differ"] + diff
    return True, [UNCHANGED]


# -- the old side from git ------------------------------------------------------------

_VERSION = re.compile(r'^version:\s*"(\d+\.\d+\.\d+)"\s*$', re.M)


def git(*args: str) -> bytes:
    return subprocess.run(("git", *args), check=True, capture_output=True).stdout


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
    except subprocess.CalledProcessError as e:
        return False, [f"{CHANGED}: can't decide", f"git failed: {(e.stderr or b'').decode(errors='replace').strip()}"]
    if not olds:
        return False, [f"{CHANGED}: can't decide", f"no commit on {ref} has Cain {version} in {CONFIG}"]
    seen: dict[bytes, str] = {}
    for sha in olds:
        try:
            blob = git("show", f"{sha}:{SETTINGS}")
        except subprocess.CalledProcessError:
            return False, [f"{CHANGED}: can't decide", f"{sha} has no {SETTINGS}"]
        if blob in seen:
            continue
        seen[blob] = sha
        same, lines = judge(blob, new_bytes, f"settings at {sha}", f"settings at {head_sha}")
        if not same:
            return False, lines + [f"old side {sha} (Cain {version}), new side {head_sha}"]
    return True, [UNCHANGED, f"old side {olds[0]} (the newest commit on {ref} with Cain {version}), "
                             f"new side {head_sha}; {len(olds)} commit(s) with Cain {version} compared"]


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("files", nargs="*", help="old and new settings.json")
    p.add_argument("--installed", help="the Cain version Home Assistant has installed")
    p.add_argument("--head", help="the commit being installed")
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
    else:
        p.error("give two settings files, or --installed and --head")
    print("\n".join(lines))
    return 0 if same else 1


if __name__ == "__main__":
    sys.exit(main())
