"""The pull request's own check, run by .github/workflows/pr.yml (RELEASING.md).

1. The branch is up to date: main is an ancestor of its head.
2. The description follows .github/pull_request_template.md: each of its four
   headings is there, with something written under it. In CI it is read live
   from the GitHub API, so a re-run sees the current text.
3. Each App whose shipped files changed goes up exactly one version step from
   main (patch, minor or major), and its CHANGELOG.md opens with a section for
   that version. An App whose shipped files didn't change keeps main's version.
   A version an App goes up to must not already have a section heading in main's
   CHANGELOG for that App: that version is taken, so step it again.
   Shipped means anything in the App's folder except its tests/ and tools/
   (neither can reach the image: tests/test_check_pr.py checks the Dockerfiles).
   A change to a repo-root release file (repository.yaml) needs at least one App
   bumped. Versions fail closed: a config.yaml that exists must parse, with no
   duplicate keys, and carry a top-level string version X.Y.Z.
4. The description is for this round: for each App that goes up a version, it carries
   the line "Changelog: <App> <version> <hash>", the hash being the first 12 hex digits
   of the SHA-256 of that App's newest CHANGELOG section (its heading through the line
   before the next heading, LF line ends, trailing spaces dropped). Every round of fixes
   changes the newest section, so a description left from an earlier round fails until
   it is refreshed; the failure prints the line to add.
5. The PC worker's guard is consistent (only when the pull request changes the hook,
   worker.ts, the pinned session settings or the pinned Public Suffix List): the hook's
   policy version (POLICY_VERSION) steps above main's whenever main has one, so a branch
   rebased over another pull request that touched the guard bumps it again; every hook
   timeout in the pinned settings equals the hook's HOOK_TIMEOUT_S; and the description
   carries the line "Hook policy version: <N>" for that version and the guard-surface
   section's hash line of each of the three files as they are at the head
   (cain/tools/guard-surface.sh prints them).
6. The required checks keep reporting: the pytest, bun and secrets jobs in tests.yml
   and the pr job in pr.yml keep their names, with no path or branch filters and no
   `if` or `continue-on-error`, and no other workflow reuses those names. The
   pcjobs-windows job in tests.yml isn't required by GitHub, but the link reads it
   before a Ship card whenever tests.yml names it: while it is there, the same rules
   hold for it (its name stays, no `if` or `continue-on-error`, no other job or
   workflow reports under its name). It may be removed. Neither it nor secrets sits in
   a concurrency group, on the job or its whole workflow: a newer push would end it.
7. The branch is its own few commits on main: at most MAX_COMMITS that main doesn't have
   (a stacked change's are counted from the parent it stands on), and it starts from main,
   not from a first commit of its own. A shallow copy can't tell, so it fails.

A pull request that adds a change note (changes/<app>/<name>.md, RELEASING.md "Change
notes") is refused while NOTE_FORM_ON is False. Once it is on, such a head is judged in
the note form instead of by rules 1, 3 and 4:
- Each App whose shipped files changed, and a change to repository.yaml, has exactly one
  new note, under a name main doesn't have, that parses. No version line or CHANGELOG.md
  changes, and the App's Dockerfile carries no io.hass.version label (the stamp edits no Dockerfile). The head is compared with its merge base with main, so
  it may fall behind main; rules 2, 5 and 6 hold as above.
- A head that is a stamp commit (the exact message of stamp_message, one parent) is a
  candidate: its Main trailer is main now, its parent passes the note form against main
  now, and its tree is its parent's with exactly the stamp recomputed here (stamp), byte
  for byte, no other path different.
- Size (RELEASING.md "Size before build"): an unstamped head over 40,000 characters that
  affect a release fails with "stack it"; one "Stacked on: #<n>" is judged from that parent.

It reads the pull request only through git (diff, show, ls-tree) and never runs
or imports its files. In CI, pr.yml runs main's copy of this script:
  check_pr.py --base origin/main --head refs/remotes/pr/head --expect-head <sha>
              --pr <number> --repo <owner/name>      (GITHUB_TOKEN in the env)
By hand, from the repo (needs PyYAML):
  python .github/scripts/check_pr.py --base origin/main --head HEAD --body-file body.md
Exit 0 when everything passes; otherwise one line per problem and exit 1.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import urllib.request

import yaml

APPS = ("harness", "cain")
NOT_SHIPPED = ("tests/", "tools/")
# Files outside the Apps that Home Assistant reads from main when it installs.
ROOT_RELEASE = ("repository.yaml",)
# How a round marker names each App.
APP_NAMES = {"harness": "Harness", "cain": "Cain"}
# The PC worker's guard surface (cain/tools/guard-surface.sh): the hook, the pinned session
# settings and the pinned Public Suffix List.
GUARD_HOOK = "cain/rootfs/opt/cain/pcjobs/worker.ts"
GUARD_SETTINGS = "cain/docs/pc-worker/session-settings.json"
GUARD_FILES = (GUARD_HOOK, GUARD_SETTINGS, "cain/rootfs/opt/cain/pcjobs/public_suffix_list.dat")
HEADINGS = ("What changed", "How it was tested", "Not verified", "Anything the owner must do")
# A heading's earlier wording, still accepted so a description written before the rename passes.
EARLIER_HEADINGS = {"Anything the owner must do": "Anything Dane must do"}
SEMVER_RE = re.compile(r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$")
# The required checks (RELEASING.md): workflow file -> job ids that must stay as they are.
# secrets (Cain 0.13.0): the secret scan. GitHub's rulesets don't require it yet, so this keeps
# it there and always reporting; its result is GitHub's to require (RELEASING.md).
REQUIRED_JOBS = {".github/workflows/tests.yml": ("pytest", "bun", "secrets"),
                 ".github/workflows/pr.yml": ("pr",)}
# Jobs no ruleset requires, but that the link reads before a Ship card whenever the
# head's workflow names them (RELEASING.md): while one is there, the rules above hold for it.
GATED_JOBS = {".github/workflows/tests.yml": ("pcjobs-windows",)}
# Jobs a newer push must never end, so neither they nor their workflow have a `concurrency` group
# (GitHub drops a waiting run from a full group even with cancel-in-progress off). The link refuses
# a commit for good once a Windows run on it was cancelled; only a commit's own run scans it for
# secrets once a force push has replaced it.
NEVER_ENDED = {".github/workflows/tests.yml": ("pcjobs-windows", "secrets")}
FILTER_KEYS = ("branches", "branches-ignore", "paths", "paths-ignore", "tags", "tags-ignore")
STALE = "The branch is not up to date with main, update it."
MAX_COMMITS = 80        # a branch's own commits; the last 60 landings brought 1 to 30

Version = tuple[int, int, int]


class VersionError(ValueError):
    pass


class _UniqueKeyLoader(yaml.SafeLoader):
    """SafeLoader that refuses a mapping with the same key twice."""


def _unique_mapping(loader, node, deep=False):
    seen = set()
    for key_node, _ in node.value:
        key = loader.construct_object(key_node, deep=deep)
        if key in seen:
            raise yaml.constructor.ConstructorError(
                None, None, f"duplicate key {key!r}", key_node.start_mark)
        seen.add(key)
    return loader.construct_mapping(node, deep=deep)


_UniqueKeyLoader.add_constructor(yaml.resolver.BaseResolver.DEFAULT_MAPPING_TAG, _unique_mapping)


def load_yaml(text: str):
    return yaml.load(text, Loader=_UniqueKeyLoader)  # noqa: S506 (a SafeLoader)


def parse_version(config_text: str) -> Version:
    """The version in a config.yaml, or VersionError saying why there isn't one."""
    try:
        data = load_yaml(config_text)
    except yaml.YAMLError as e:
        raise VersionError(f"doesn't parse ({str(e).splitlines()[0]})") from None
    if not isinstance(data, dict):
        raise VersionError("isn't a mapping")
    if "version" not in data:
        raise VersionError("has no version")
    v = data["version"]
    m = SEMVER_RE.match(v) if isinstance(v, str) else None
    if not m:
        raise VersionError(f'has version {v!r}; it must be a string "X.Y.Z"')
    return int(m[1]), int(m[2]), int(m[3])


def next_steps(v: Version) -> list[Version]:
    major, minor, patch = v
    return [(major, minor, patch + 1), (major, minor + 1, 0), (major + 1, 0, 0)]


def show(v: Version | None) -> str:
    return ".".join(map(str, v)) if v else "none"


def changelog_top(text: str | None) -> str | None:
    for line in (text or "").splitlines():
        if line.startswith("## "):
            return line[3:].strip()
    return None


HEADING_VERSION = re.compile(r"v?(\d+)\.(\d+)\.(\d+)(?![\d.])", re.IGNORECASE)


def changelog_versions(text: str | None) -> set[Version]:
    """The version of every "## " heading of a CHANGELOG, normalised: the heading trimmed, a leading v
    dropped, the version parsed, so "## v0.4.6 " and "## 0.4.6" are the same version."""
    found = set()
    for line in (text or "").replace("\r\n", "\n").split("\n"):
        if line.startswith("## "):
            m = HEADING_VERSION.match(line[3:].strip())
            if m:
                found.add(tuple(int(g) for g in m.groups()))
    return found


def changelog_section(text: str | None) -> str | None:
    """The newest section of a CHANGELOG: its "## " heading through the line before the
    next one, LF line ends, trailing spaces dropped, blank lines at either end dropped."""
    lines, inside = [], False
    for line in (text or "").replace("\r\n", "\n").split("\n"):
        if line.startswith("## "):
            if inside:
                break
            inside = True
        if inside:
            lines.append(line.rstrip())
    return "\n".join(lines).strip() or None


def round_marker(app: str, version: str, changelog: str | None) -> str | None:
    section = changelog_section(changelog)
    if section is None:
        return None
    return f"Changelog: {app} {version} {hashlib.sha256(section.encode('utf-8')).hexdigest()[:12]}"


def expected_markers(base: "Snapshot", head: "Snapshot") -> list[str]:
    """The round marker of every App whose version on the branch differs from main's."""
    out = []
    for app in sorted(set(APPS) | set(head)):
        old_cfg = base.get(app, (None, None))[0]
        new_cfg, log = head.get(app, (None, None))
        if new_cfg is None:
            continue
        try:
            new = parse_version(new_cfg)
            old = parse_version(old_cfg) if old_cfg is not None else None
        except VersionError:
            continue  # check_versions reports it
        if new != old:
            m = round_marker(APP_NAMES.get(app, app), show(new), log)
            if m:
                out.append(m)
    return out


def check_round(body: str, markers: list[str]) -> list[str]:
    lines = {line.strip() for line in (body or "").replace("\r\n", "\n").split("\n")}
    return [f'The description isn\'t for this round of changes: add the line "{m}" (it changes '
            "whenever the newest CHANGELOG section does, so refresh the description with it)."
            for m in markers if m not in lines]


def _policy(text: str | None) -> int | None:
    m = re.search(r'^export const POLICY_VERSION = "(\d{1,3})";$', text or "", re.M)
    return int(m.group(1)) if m else None


def _hook_timeout(text: str | None) -> int | None:
    m = re.search(r"^export const HOOK_TIMEOUT_S = (\d{1,3});$", text or "", re.M)
    return int(m.group(1)) if m else None


def _settings_timeouts(text: str | None) -> list | None:
    try:
        doc = json.loads(text or "")
    except ValueError:
        return None
    out = []
    hooks = doc.get("hooks") if isinstance(doc, dict) else None
    for groups in (hooks or {}).values() if isinstance(hooks, dict) else []:
        for g in groups if isinstance(groups, list) else []:
            for h in (g.get("hooks") if isinstance(g, dict) else None) or []:
                out.append(h.get("timeout") if isinstance(h, dict) else None)
    return out


def check_guard(changed: list[str], base: dict, head: dict, body: str | None) -> list[str]:
    """The PC worker's guard, consistent: base and head map each GUARD_FILES path to its text
    (None when missing)."""
    if not any(f in GUARD_FILES for f in changed):
        return []
    problems = []
    n, old = _policy(head.get(GUARD_HOOK)), _policy(base.get(GUARD_HOOK))
    timeout = _hook_timeout(head.get(GUARD_HOOK))
    if head.get(GUARD_HOOK) is not None and (n is None or timeout is None):
        problems.append(f"{GUARD_HOOK} must define POLICY_VERSION and HOOK_TIMEOUT_S as plain lines.")
    if n is not None and old is not None and n <= old:
        problems.append(f"The PC worker's guard changed against main, so the hook's policy version must step above "
                        f"main's {old} (it is {n}): bump POLICY_VERSION, which needs a new probe and confirmation.")
    ts = _settings_timeouts(head.get(GUARD_SETTINGS))
    if head.get(GUARD_SETTINGS) is not None and timeout is not None and (not ts or any(t != timeout for t in ts)):
        problems.append(f"{GUARD_SETTINGS}: every hook timeout must be the hook's HOOK_TIMEOUT_S ({timeout}); "
                        f"it has {ts}.")
    if body is not None:
        lines = {line.strip() for line in body.replace("\r\n", "\n").split("\n")}
        if n is not None and f"Hook policy version: {n}" not in lines:
            problems.append(f'The description must carry the line "Hook policy version: {n}" (the hook\'s POLICY_VERSION).')
        for f in GUARD_FILES:
            if head.get(f) is None:
                continue
            want = f"- {f} sha256 {hashlib.sha256(head[f].encode('utf-8')).hexdigest()[:16]}"
            if want not in lines:
                problems.append(f'The description\'s guard-surface section is stale: it needs the line "{want}" '
                                "(regenerate it with cain/tools/guard-surface.sh).")
    return problems


def shipped(app: str, path: str) -> bool:
    if not path.startswith(app + "/"):
        return False
    return not path[len(app) + 1:].startswith(NOT_SHIPPED)


def check_body(body: str) -> list[str]:
    sections: dict[str, list[str]] = {}
    current = None
    for line in (body or "").replace("\r\n", "\n").split("\n"):
        if line.startswith("## "):
            current = line[3:].strip()
            sections.setdefault(current, [])
        elif current is not None:
            sections[current].append(line)
    problems = []
    for h in HEADINGS:
        if h not in sections and EARLIER_HEADINGS.get(h) in sections:
            sections[h] = sections[EARLIER_HEADINGS[h]]
        if h not in sections:
            problems.append(f'The description has no "## {h}" section '
                            "(see .github/pull_request_template.md).")
        elif not "\n".join(sections[h]).strip():
            problems.append(f'The "## {h}" section is empty. Write something, even "Nothing."')
    return problems


Snapshot = dict[str, tuple[str | None, str | None]]


def check_versions(changed: list[str], base: Snapshot, head: Snapshot) -> list[str]:
    """base and head: {app: (config.yaml text, CHANGELOG.md text)} on main and in the
    pull request, None where the file doesn't exist."""
    problems = []
    root_changed = sorted(p for p in changed if p in ROOT_RELEASE)
    bumped = []
    for app in sorted(set(APPS) | set(base) | set(head)):
        old_cfg = base.get(app, (None, None))[0]
        new_cfg, log = head.get(app, (None, None))
        if old_cfg is None and new_cfg is None:
            continue
        if new_cfg is None:
            problems.append(f"{app}/config.yaml is on main but not on this branch.")
            continue
        try:
            old = parse_version(old_cfg) if old_cfg is not None else None
        except VersionError as e:
            problems.append(f"main's {app}/config.yaml {e}; fix main before this can pass.")
            continue
        try:
            new = parse_version(new_cfg)
        except VersionError as e:
            problems.append(f"{app}/config.yaml {e}.")
            continue
        touched = any(shipped(app, p) for p in changed)
        if old is not None and not touched and (new == old or not root_changed):
            if new != old:
                problems.append(f"{app} says {show(new)}, but none of its shipped files changed. "
                                f"Keep main's {show(old)}.")
            continue
        if new != old:
            bumped.append(app)
        if old is not None and new not in next_steps(old):
            steps = ", ".join(show(s) for s in next_steps(old))
            problems.append(f"{app} changed, so its version goes one step up from main's {show(old)} "
                            f"({steps}). It says {show(new)}.")
        top = changelog_top(log)
        if top != show(new):
            problems.append(f'{app}/CHANGELOG.md should open with "## {show(new)}"; '
                            f'its first section is "{top or "missing"}".')
        if new != old and new in changelog_versions(base.get(app, (None, None))[1]):
            problems.append(f"{app} {show(new)} is taken: main's {app}/CHANGELOG.md already has it. "
                            "Step the version again.")
    if root_changed and not bumped:
        problems.append(f"{', '.join(root_changed)} changed, which ships from main, so at least one "
                        "App goes one version step up with a CHANGELOG section.")
    return problems


# -- change notes and the stamp (RELEASING.md "Change notes") ---------------------------------
# The link stamps in TypeScript; this is the second implementation, written apart from it.
# Both are tested against tests/fixtures/stamp-vectors.json.

# Off until the link can stamp and land a noted change (RELEASING.md "Change notes"): the pull
# request that switches the lane on sets it to True. While off, a note-form head fails.
NOTE_FORM_ON = False
NOT_ON = "Change notes are not on yet: build in today's form (a version step and a CHANGELOG section)."
NOTES = "changes/"
NOTE_PATH = re.compile(r"changes/([^/]+)/([a-z0-9][a-z0-9._-]*\.md)")
NOTE_SHAPE = "changes/<app>/<name>.md, the name in lower-case letters, digits, dots and dashes"
BUMPS = ("patch", "minor", "major")
NOTE_MAX = 1500
STAMP_SUBJECT = "Stamp versions from change notes"
STAMP_RE = re.compile(re.escape(STAMP_SUBJECT).encode() + rb"\n\nReviewed-head: ([0-9a-f]{40})\nMain: ([0-9a-f]{40})\n")
VERSION_FILES = ("config.yaml", "CHANGELOG.md")
# The stamp never edits a Dockerfile, so an App whose Dockerfile mentions this can't use notes.
LABEL = b"io.hass.version"
HAS_LABEL = "this App's Dockerfile carries its own version label: change notes need the build to supply the version first"


class NoteError(ValueError):
    pass


class StampError(ValueError):
    pass


def parse_note(text: str) -> tuple[str, str]:
    """A change note's (bump, text), or NoteError saying why it isn't one. The first line
    is "bump: patch", "bump: minor" or "bump: major"; the text is the rest, without the
    blank lines at either end, and is what the CHANGELOG will show."""
    if len(text) > NOTE_MAX:
        raise NoteError(f"is over {NOTE_MAX} characters")
    if "\r" in text:
        raise NoteError("has Windows line ends")
    if "\u2014" in text:
        raise NoteError("has an em dash")
    first, _, rest = text.partition("\n")
    if not first.startswith("bump: ") or first[6:] not in BUMPS:
        raise NoteError('must start with the line "bump: patch", "bump: minor" or "bump: major"')
    body = rest.strip("\n")
    if not body.strip():
        raise NoteError("has no text after its bump line")
    if any(line.startswith("#") for line in body.split("\n")):
        raise NoteError("has a line that starts with #, which the CHANGELOG would read as a heading")
    return first[6:], body


def stamp_message(reviewed: str, main: str) -> str:
    """A stamp commit's whole message: fixed text and two trailers, nothing from the branch."""
    return f"{STAMP_SUBJECT}\n\nReviewed-head: {reviewed}\nMain: {main}\n"


def stamp_trailers(message: bytes) -> tuple[str, str] | None:
    """(reviewed head, main) when a commit's raw message is exactly a stamp commit's, else None."""
    m = STAMP_RE.fullmatch(message)
    return (m[1].decode(), m[2].decode()) if m else None


def notes_in(paths) -> dict[str, list[str]]:
    """{app: its note paths in file name order}. Anything else under changes/ is a StampError."""
    out: dict[str, list[str]] = {}
    for p in sorted(paths):
        if p.startswith(NOTES):
            m = NOTE_PATH.fullmatch(p)
            if not m:
                raise StampError(f"{p} isn't a change note ({NOTE_SHAPE})")
            out.setdefault(m[1], []).append(p)
    return out


def stamp(paths, read) -> dict[str, bytes | None]:
    """The stamp of a tree: {path: its new bytes, or None for a note it deletes}. paths
    are the tree's files and read(path) gives one's bytes (None when missing). For each
    App with notes: its version goes up once by the largest bump among them, on the one
    line of config.yaml that mentions it (_version_line; the config is parsed again after,
    so the version Home Assistant reads is the one stepped); CHANGELOG.md gets "## <version>",
    a blank line, the notes'
    texts in file name order one per line group, and a blank line, right before its first
    section; the notes go. No Dockerfile is edited: an App whose Dockerfile mentions
    io.hass.version at all is refused. Anything it can't do exactly is a StampError."""
    out: dict[str, bytes | None] = {}

    def text(path: str) -> str:
        raw = read(path)
        if raw is None:
            raise StampError(f"{path} is missing")
        try:
            return raw.decode("utf-8")
        except UnicodeDecodeError:
            raise StampError(f"{path} isn't UTF-8") from None

    for app, notes in notes_in(paths).items():
        cfg, log = (f"{app}/{f}" for f in VERSION_FILES)
        if LABEL in (read(f"{app}/Dockerfile") or b""):
            raise StampError(f"{app}: {HAS_LABEL}")
        parsed = []
        for n in notes:
            try:
                parsed.append(parse_note(text(n)))
            except NoteError as e:
                raise StampError(f"{n} {e}") from None
            out[n] = None
        try:
            was = parse_version(text(cfg))
        except VersionError as e:
            raise StampError(f"{cfg} {e}") from None
        bump = max((b for b, _ in parsed), key=BUMPS.index)
        now = next_steps(was)[BUMPS.index(bump)]
        old, new = show(was), show(now)
        out[cfg] = _version_line(cfg, text(cfg), old, new).encode("utf-8")
        try:
            if parse_version(out[cfg].decode("utf-8")) != now:
                raise VersionError("isn't read")
        except VersionError:
            raise StampError(f"{cfg}'s version line isn't the version Home Assistant reads") from None
        changelog = text(log)
        first = re.search(r"^## ", changelog, re.M)
        if not first:
            raise StampError(f"{log} has no section to put the new one before")
        if now in changelog_versions(changelog):
            raise StampError(f"{log} already has a section for {new}")
        section = f"## {new}\n\n" + "\n".join(t for _, t in parsed) + "\n\n"
        out[log] = (changelog[:first.start()] + section + changelog[first.start():]).encode("utf-8")
    return out


def _version_line(path: str, text: str, old: str, new: str) -> str:
    """text with old replaced by new on its one line that mentions "version". That line must
    be exactly version: "<old>", and no other line may mention the word; else StampError."""
    lines = text.split("\n")
    at = [i for i, ln in enumerate(lines) if "version" in ln]
    if len(at) != 1 or lines[at[0]] != f'version: "{old}"':
        raise StampError(f'{path} must mention version on one line only, exactly version: "{old}"')
    lines[at[0]] = f'version: "{new}"'
    return "\n".join(lines)


def _version_part(name: str, data: bytes | None):
    """What of an App's file the stamp owns: config.yaml's lines that mention the version and
    its version as parsed, the whole CHANGELOG."""
    if data is None or name == "CHANGELOG.md":
        return data
    part: list = [ln for ln in data.split(b"\n") if b"version" in ln]
    try:
        part.append(parse_version(data.decode("utf-8")))
    except (VersionError, UnicodeDecodeError) as e:
        part.append(str(e))
    return part


def check_notes(changed: list[str], apps, old, new, on_main) -> list[str]:
    """The note rule. changed: the paths the pull request changed; apps: every App's folder;
    old(path) and new(path): a file's bytes before and after (None when missing); on_main:
    the paths under changes/ on main now."""
    problems = []
    noted: dict[str, int] = {}
    for p in sorted(c for c in changed if c.startswith(NOTES)):
        m = NOTE_PATH.fullmatch(p)
        data = new(p)
        if not m or m[1] not in apps:
            problems.append(f"{p} isn't a change note: a note is {NOTE_SHAPE}, for an App here.")
        elif old(p) is not None or p in on_main or data is None:
            problems.append(f"{p} is on main: a pull request only adds its own note, under a name main doesn't have.")
        else:
            noted[m[1]] = noted.get(m[1], 0) + 1
            try:
                parse_note(data.decode("utf-8"))
            except UnicodeDecodeError:
                problems.append(f"{p} isn't UTF-8.")
            except NoteError as e:
                problems.append(f"{p} {e}.")
    for app in sorted(apps):
        if noted.get(app, 0) > 1:
            problems.append(f"{app} has {noted[app]} new change notes; a pull request adds exactly one for an App.")
        elif app not in noted and any(shipped(app, p) for p in changed):
            problems.append(f"{app} changed, so it needs one change note, changes/{app}/<branch-slug>.md.")
        for f in VERSION_FILES:
            if _version_part(f, old(f"{app}/{f}")) != _version_part(f, new(f"{app}/{f}")):
                what = "" if f == "CHANGELOG.md" else "'s version"
                problems.append(f"{app}/{f}{what} must stay as main has it: with a change note, the version "
                                "and the CHANGELOG section are stamped when the change lands.")
    root_changed = sorted(p for p in changed if p in ROOT_RELEASE)
    if root_changed and not noted:
        problems.append(f"{', '.join(root_changed)} changed, which ships from main, so it needs a change note.")
    return problems


def _on(doc: dict):
    # YAML 1.1 reads a bare `on:` key as True.
    return doc.get("on", doc.get(True))


def _filters(on) -> list[str]:
    found = []
    if isinstance(on, dict):
        for event, cfg in on.items():
            if isinstance(cfg, dict):
                found += [f"{event}.{k}" for k in FILTER_KEYS if k in cfg]
    return found


def check_workflows(workflows: dict[str, str | None]) -> list[str]:
    """workflows: {path: text} for every workflow file on the branch, with the
    required ones present as None when they're missing."""
    problems = []
    names = {j for jobs in REQUIRED_JOBS.values() for j in jobs}
    gated_names = {j for jobs in GATED_JOBS.values() for j in jobs}
    for path in sorted(workflows):
        text = workflows[path]
        required = REQUIRED_JOBS.get(path, ())
        if text is None:
            problems.append(f"{path} is gone; it runs the required check(s) {', '.join(required)}.")
            continue
        try:
            doc = load_yaml(text)
        except yaml.YAMLError as e:
            problems.append(f"{path} doesn't parse ({str(e).splitlines()[0]}).")
            continue
        if not isinstance(doc, dict):
            problems.append(f"{path} isn't a workflow mapping.")
            continue
        jobs = doc.get("jobs") if isinstance(doc.get("jobs"), dict) else {}
        gated = tuple(j for j in GATED_JOBS.get(path, ()) if j in jobs)
        if required or gated:
            for f in _filters(_on(doc)):
                problems.append(f"{path} filters its trigger ({f}); the required checks must "
                                "run on every pull request.")
        kept = [j for j in NEVER_ENDED.get(path, ()) if j in jobs]
        if kept and "concurrency" in doc:
            problems.append(f"{path} has `concurrency` on the whole workflow; a newer push would "
                            f"end {' and '.join(kept)}, which must always finish.")
        for job_id, job in jobs.items():
            job = job if isinstance(job, dict) else {}
            if job_id in kept and "concurrency" in job:
                problems.append(f"{path}: job {job_id} has `concurrency`; it must always finish.")
            shown = job.get("name", job_id)
            if job_id in required or job_id in gated:
                what = "a required check" if job_id in required else "the Ship card reads it, so it"
                if "name" in job and job["name"] != job_id:
                    problems.append(f"{path}: job {job_id} is renamed to {job['name']!r}; "
                                    + ("the required check names stay fixed." if job_id in required
                                       else "the Ship card reads it by its name, keep it."))
                for key in ("if", "continue-on-error"):
                    if key in job:
                        problems.append(f"{path}: job {job_id} has `{key}`; {what} "
                                        "must always run and report.")
                for i, step in enumerate(job.get("steps") or []):
                    if isinstance(step, dict):
                        for key in ("if", "continue-on-error"):
                            if key in step:
                                problems.append(f"{path}: job {job_id} step {i + 1} has `{key}`.")
            elif job_id in names or shown in names:
                problems.append(f"{path}: job {job_id} reports as {shown!r}, the name of a "
                                "required check from another workflow.")
            elif job_id in gated_names or shown in gated_names:
                problems.append(f"{path}: job {job_id} reports as {shown!r}, the name of a "
                                "check the Ship card reads; only tests.yml's own job of that "
                                "name may.")
        for job_id in required:
            if job_id not in jobs:
                problems.append(f"{path} has no {job_id} job; it's a required check, keep its name.")
    return problems


def git(*args: str) -> str:
    return subprocess.run(["git", *args], capture_output=True, text=True, check=True).stdout


def changed_files(base: str, head: str) -> list[str]:
    """Every path added, deleted or modified. No rename detection, so a move
    counts at both its old and its new path."""
    out = git("diff", "--no-renames", "--name-only", "-z", base, head)
    return [p for p in out.split("\0") if p]


def is_up_to_date(base: str, head: str) -> bool:
    r = subprocess.run(["git", "merge-base", "--is-ancestor", base, head], capture_output=True)
    return r.returncode == 0


def check_commits(main: str, head: str, stands: str | None = None) -> list[str]:
    """head is its own few commits on main; a stacked one's count from `stands`, the commit it stands on."""
    if git("rev-parse", "--is-shallow-repository").strip() != "false":
        return ["This copy of the repository is shallow, so the branch's commits can't be read. "
                "Run `git fetch --unshallow origin`, then check again."]
    problems = []
    if git("rev-list", "--max-parents=0", f"{main}..{head}", "--").strip():
        problems.append("The branch has a first commit of its own, so it doesn't start from main. "
                        "Put its change on a new branch from main.")
    count = int(git("rev-list", "--count", f"{main}..{head}", *([f"^{stands}"] if stands else []), "--"))
    if count > MAX_COMMITS:
        problems.append(f"The branch brings {count} commits that aren't in main, over the {MAX_COMMITS} allowed. "
                        "Put its change on a new branch from main in fewer commits.")
    return problems


def file_at(ref: str, path: str) -> str | None:
    """The file's text at ref, or None when the file isn't there."""
    r = subprocess.run(["git", "cat-file", "-e", f"{ref}:{path}"], capture_output=True)
    if r.returncode != 0:
        return None
    return git("show", f"{ref}:{path}")


def tree(ref: str) -> list[str]:
    return [p for p in git("ls-tree", "-r", "-z", "--name-only", ref).split("\0") if p]


def apps_at(ref: str) -> set[str]:
    # Home Assistant takes any top-level folder with a config.yaml as an App.
    return set(APPS) | {p.split("/")[0] for p in tree(ref) if re.fullmatch(r"[^/]+/config\.yaml", p)}


def snapshot(ref: str) -> Snapshot:
    return {app: (file_at(ref, f"{app}/config.yaml"), file_at(ref, f"{app}/CHANGELOG.md"))
            for app in apps_at(ref)}


def blob(ref: str, path: str) -> bytes | None:
    """The file's bytes at ref, or None when the file isn't there."""
    r = subprocess.run(["git", "cat-file", "blob", f"{ref}:{path}"], capture_output=True)
    return r.stdout if r.returncode == 0 else None


def git_bytes(*args: str) -> bytes:
    return subprocess.run(["git", *args], capture_output=True, check=True).stdout


def entries(ref: str) -> dict[str, str]:
    """{path: "<mode> <type> <object>"} for every file of ref's tree, read as bytes and split
    on NUL, so each path keeps its exact bytes (the ones that aren't UTF-8 as surrogates)."""
    rows = (row.partition(b"\t") for row in git_bytes("ls-tree", "-r", "-z", ref).split(b"\0") if row)
    return {path.decode("utf-8", "surrogateescape"): entry.decode("ascii") for entry, _, path in rows}


def commit_of(ref: str) -> tuple[list[str], bytes]:
    """A commit's parents and its whole message as raw bytes (a message needn't be UTF-8)."""
    headers, _, message = git_bytes("cat-file", "commit", ref).partition(b"\n\n")
    return [ln[7:].decode("ascii") for ln in headers.split(b"\n") if ln.startswith(b"parent ")], message


def touches_notes(base: str, head: str) -> bool:
    """Whether head's own changes (since where it left base) touch anything under changes/.
    Never raises: no answer from git means no."""
    r = subprocess.run(["git", "diff", "--no-renames", "--name-only", "-z", f"{base}...{head}", "--", NOTES],
                       capture_output=True)
    return r.returncode == 0 and bool(r.stdout)


def merge_base(base: str, head: str) -> str | None:
    """The one merge base of the two, or None when there is none or more than one."""
    r = subprocess.run(["git", "merge-base", "--all", base, head], capture_output=True, text=True)
    found = r.stdout.split()
    return found[0] if r.returncode == 0 and len(found) == 1 else None


def check_stamp(parent: str, cand: str) -> list[str]:
    """The stamp check: cand's tree is parent's with exactly the stamp computed from parent's."""
    before, after = entries(parent), entries(cand)
    try:
        want = stamp(before, lambda p: blob(parent, p))
    except StampError as e:
        return [f"The stamp can't be computed: {e}."]
    plain = "100644 blob "
    problems = []
    for p in sorted(set(before) | set(after)):
        if p not in want:
            ok = before.get(p) == after.get(p)
        elif want[p] is None:
            ok = p not in after
        else:
            ok = (before.get(p, "").startswith(plain) and after.get(p, "").startswith(plain)
                  and blob(cand, p) == want[p])
        if not ok:
            problems.append(f"{p} isn't what the stamp gives: a stamp commit holds the stamp and nothing else.")
    return problems


def note_form(main: str, old: str, new: str, body: str | None) -> list[str]:
    """The note rule on git, then rules 5 and 6. new is judged against old: an unstamped
    head against its merge base with main, a candidate's parent against main now."""
    changed = changed_files(old, new)
    problems = check_notes(changed, apps_at(old) | apps_at(new), lambda p: blob(old, p),
                           lambda p: blob(new, p), {p for p in entries(main) if p.startswith(NOTES)})
    if not problems:
        try:
            stamp(entries(new), lambda p: blob(new, p))
        except StampError as e:
            problems.append(f"The stamp would fail when this lands: {e}.")
    problems += check_guard(changed, {f: file_at(main, f) for f in GUARD_FILES},
                            {f: file_at(new, f) for f in GUARD_FILES}, body)
    return problems + check_workflows(workflows_at(new))


def check_candidate(main: str, head: str, parents: list[str], trailers: tuple[str, str],
                    body: str | None) -> list[str]:
    """A stamped candidate: up to date with main now, its parent in the note form, its tree the stamp's."""
    reviewed, stamped_on = trailers
    if len(parents) != 1:
        return ["A stamp commit has exactly one parent."]
    if stamped_on != git("rev-parse", "--verify", f"{main}^{{commit}}").strip() or not is_up_to_date(main, parents[0]):
        return ["The head is a stamp commit for an earlier main. " + STALE]
    if not is_up_to_date(reviewed, parents[0]):
        return ["The stamp commit's Reviewed-head isn't in its own history."]
    return note_form(main, main, parents[0], body) + check_stamp(parents[0], head)


# -- size before build (RELEASING.md "Size before build") --------------------------------------
# release_size is review/diff.ts releaseSize, written apart; tests/fixtures/size-vectors.json tests both.

SIZE_LIMIT = 40_000
LEGACY_PULLS = frozenset({251, 258, 259, 260, 264, 267, 268})
STACKED_RE = re.compile(r"Stacked on: #([1-9]\d{0,8})")
INDEX_RE = re.compile(r"index [0-9a-f]+\.\.[0-9a-f]+(?: [0-7]{6})?")
# What JavaScript's regular expressions take as a line break and as white space.
_BREAK = "\n\r\u2028\u2029"
_SPACE = "\t\n\x0b\x0c\r \xa0\u1680\u202f\u205f\u3000\ufeff\u2028\u2029" + "".join(map(chr, range(0x2000, 0x200b)))
_ESCAPES = {"a": 7, "b": 8, "t": 9, "n": 10, "v": 11, "f": 12, "r": 13, '"': 34, "\\": 92}
_RENAME = re.compile(rf"(?:rename|copy) (from|to) ([^{_BREAK}]*)")
_SIDE = re.compile(rf"(---|\+\+\+) ([^{_BREAK}]*?)\t?")
_NOT_CODE = (re.compile(r"(^|/)(tests?|__tests__)/|\.test\.[a-z]+\Z|(^|/)test_[^/]*\.py\Z"),
             re.compile(r"\.(md|txt)\Z", re.I), re.compile(r"(^|/)rootfs/"))


class SizeError(ValueError):
    pass


def _unquote(s: str) -> str | None:
    """A path as git wrote it: plain, or C-quoted. None when it can't be read."""
    if not s.startswith('"'):
        return s
    if len(s) < 2 or not s.endswith('"'):
        return None
    out, body, i = bytearray(), s[1:-1], 0
    while i < len(body):
        if body[i] == '"':
            return None
        if body[i] != "\\":
            out += body[i].encode("utf-8")
            i += 1
        elif re.fullmatch(r"[0-3][0-7]{2}", body[i + 1:i + 4]):
            out.append(int(body[i + 1:i + 4], 8))
            i += 4
        elif body[i + 1:i + 2] in _ESCAPES:
            out.append(_ESCAPES[body[i + 1]])
            i += 2
        else:
            return None
    try:
        return out.decode("utf-8")
    except UnicodeDecodeError:
        return None


def _git_line(rest: str) -> tuple[str, str] | None:
    """The names on a "diff --git" line: one or both quoted, or both plain and the same."""
    def side(token: str, prefix: str) -> str | None:
        u = _unquote(token)
        return u[2:] if u is not None and u.startswith(prefix) else None
    for i in range(1, len(rest) - 1):
        left, right = rest[:i], rest[i + 1:]
        if rest[i] == " " and (left.startswith('"') or right.startswith('"')):
            a, b = side(left, "a/"), side(right, "b/")
            if a is not None and b is not None:
                return a, b
    half = (len(rest) - 1) // 2
    if (len(rest) % 2 and rest[half] == " " and rest.startswith("a/") and rest[half + 1:].startswith("b/")
            and rest[2:half] == rest[half + 3:]):
        return rest[2:half], rest[half + 3:]
    return None


def _diff_paths(text: str) -> tuple[str, str]:
    """One file's (old, new) paths, from every header that names one. They must agree."""
    lines = text.split("\n")
    olds, news = [], []
    pair = _git_line(lines[0][11:])
    if pair:
        olds.append(pair[0])
        news.append(pair[1])
    for line in lines[1:]:
        if line.startswith("@@"):
            break
        m, prefix = _RENAME.fullmatch(line), ""
        if not m:
            m = _SIDE.fullmatch(line)
            if not m or m[2] == "/dev/null":
                continue
            prefix = "a/" if m[1] == "---" else "b/"
        u = _unquote(m[2])
        if u is None or not u.startswith(prefix):
            raise SizeError
        (olds if m[1] in ("from", "---") else news).append(u[len(prefix):])
    if len(set(olds)) > 1 or len(set(news)) > 1 or not olds + news or "" in olds + news:
        raise SizeError
    return (olds or news)[0], (news or olds)[0]


def release_size(diff: str, skip=frozenset()) -> int:
    """The characters (UTF-16 code units) of a diff that affect a release: each file's text
    without git's index lines and trailing white space, plus one line break. Left out: tests
    and documents outside a rootfs (a moved file only when both its paths are), and a file
    whose old and new paths are both in skip."""
    total = 0
    for old, path, part in _files(diff):
        if not (_code(old) or _code(path)) or (old in skip and path in skip):
            continue
        if re.search(r"^(Binary files .* differ|GIT binary patch)$", part.split("\n@@")[0], re.M):
            raise SizeError         # no lines to count: read the diff with --text
        kept = "\n".join(ln for ln in part.rstrip(_SPACE).split("\n") if not INDEX_RE.fullmatch(ln))
        total += len(kept) + sum(c > "\uffff" for c in kept) + 1
    return total


def _code(path: str) -> bool:
    tests, document, rootfs = (r.search(path) for r in _NOT_CODE)
    return bool(rootfs) or not (tests or document)     # a rootfs ships whole


def _files(diff: str) -> list[tuple[str, str, str]]:
    """Each file of a diff as (old path, new path, text). A file starts only after a line feed."""
    return [(*_diff_paths(part), part) for part in re.split(r"(?:\A|(?<=\n))(?=diff --git )", diff)
            if part.startswith("diff --git ")]


def diff_text(base: str, head: str) -> str:
    """The diff as review/diff.ts readDiff reads it, with --text so no attribute hides a file's
    lines. Each file's paths must be the ones git's NUL-delimited list gives, or SizeError."""
    def run(*more: str) -> str:
        r = subprocess.run(["git", "-c", "core.quotePath=false", "-c", "diff.suppressBlankEmpty=false", "diff", *more,
                            "--text", "--no-color", "--no-ext-diff", "--no-textconv", "--find-renames",
                            "--src-prefix=a/", "--dst-prefix=b/", f"{base}...{head}", "--"], capture_output=True, check=True)
        return r.stdout.decode("utf-8", "replace")
    diff, tok, listed = run(), run("--name-status", "-z").split("\0")[:-1], []
    while tok:
        n = 3 if tok[0][:1] in ("R", "C") else 2
        listed.append((tok[1], tok[n - 1]))
        tok = tok[n:]
    if [f[:2] for f in _files(diff)] != listed:
        raise SizeError
    return diff


def reverted_paths(base: str, head: str) -> set[str]:
    """The paths head only puts back: for a commit S in base that a commit after base says
    it reverts, a path base has as S left it and head has as S's first parent had it."""
    out: set[str] = set()
    was, now = entries(base), entries(head)
    for sha in set(re.findall(r"^This reverts commit ([0-9a-f]{40})\b", git("log", "--format=%B", f"{base}..{head}"), re.M)):
        if is_up_to_date(sha, base):
            try:
                before, after = entries(sha + "^"), entries(sha)
            except subprocess.CalledProcessError:
                continue
            out |= {p for p in set(was) | set(now)
                    if was.get(p) != now.get(p) and was.get(p) == after.get(p) and now.get(p) == before.get(p)}
    return out


def stacked_on(body: str | None) -> int | None:
    """The parent a description names on a line of its own, "Stacked on: #<n>"."""
    found = {int(m[1]) for m in map(STACKED_RE.fullmatch, map(str.strip, (body or "").split("\n"))) if m}
    if len(found) > 1:
        raise SizeError('The description names more than one parent: it has one "Stacked on: #<n>" line.')
    return found.pop() if found else None


def fetch_parent(number: int) -> str | None:
    """The parent pull request's head now, fetched from origin; None when it can't be."""
    ref = "refs/remotes/pr/parent"
    r = subprocess.run(["git", "fetch", "--no-tags", "--quiet", "origin", f"+refs/pull/{int(number)}/head:{ref}"],
                       capture_output=True, timeout=120, env={**os.environ, "GIT_TERMINAL_PROMPT": "0"})
    return ref if r.returncode == 0 else None


def _noted(base: str | None, tip: str) -> bool:
    return bool(base) and any(p.startswith(NOTES) for p in changed_files(base, tip))


def stack_base(main: str, head: str, parents: list[str], trailers, base: str | None, body: str | None,
               pr: int | None = None, parent=None) -> tuple[str | None, str | None, list[str]]:
    """(the note rule's base, the size's base, problems). Both are base unless the description
    names a parent and the parent commit this head stands on isn't in main: then the size is
    measured from it, and the note rule too when the head adds its own note after it."""
    same = (base, base, [])
    if not NOTE_FORM_ON or (trailers and len(parents) != 1):
        return same
    tip = parents[0] if trailers else head
    said = lambda problem: (base, base, [problem] if trailers or _noted(base, tip) else [])  # noqa: E731
    try:
        number = stacked_on(body)
    except SizeError as e:
        return said(str(e))
    if number is None:
        return same
    ref = (parent or fetch_parent)(number)
    stands = merge_base(ref, tip) if ref else None
    if number == pr or stands == git("rev-parse", tip).strip():
        return said(f"Stacked on: #{number} names this pull request itself, or one that already holds this head.")
    if not stands:
        return said(f"Stacked on: #{number}, but that pull request's head can't be read here, or this head "
                    "doesn't stand on it. Re-run, or fix the line.")
    if is_up_to_date(stands, main):
        return same
    if trailers:
        return said(f"This stands on a commit of #{number} that isn't in main: a stacked change lands only after "
                    "that commit.")
    return (stands if _noted(stands, tip) else base, stands, [])


def check_size(head: str, base: str | None, measured: str | None, trailers, pr: int | None) -> list[str]:
    """The size backstop, for an unstamped head in the note form. Today's form and
    LEGACY_PULLS are exempt; a revert's exact put-backs are not counted."""
    if not NOTE_FORM_ON or trailers or pr in LEGACY_PULLS or not measured or not _noted(base, head):
        return []
    try:
        size = release_size(diff_text(measured, head), reverted_paths(measured, head))
    except SizeError:
        return ["The diff has a file whose name can't be read, so its size can't be measured."]
    if size > SIZE_LIMIT:
        return [f"This change has {size:,} characters that affect a release, over the {SIZE_LIMIT:,} one review "
                "can see whole: stack it (RELEASING.md, Size before build)."]
    return []


def workflows_at(ref: str) -> dict[str, str | None]:
    paths = {p for p in tree(ref) if re.fullmatch(r"\.github/workflows/[^/]+\.ya?ml", p)}
    return {p: file_at(ref, p) for p in paths | set(REQUIRED_JOBS)}


def fetch_body(repo: str, number: int, token: str, opener=urllib.request.urlopen) -> str:
    """The description as it is now, from the GitHub API (not the event payload)."""
    req = urllib.request.Request(
        f"https://api.github.com/repos/{repo}/pulls/{int(number)}",
        headers={"Accept": "application/vnd.github+json", "Authorization": f"Bearer {token}",
                 "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "check-pr"})
    with opener(req, timeout=30) as r:
        return json.load(r).get("body") or ""


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--base", required=True, help="main, as a git ref (in CI, origin/main fetched now)")
    ap.add_argument("--head", default="HEAD", help="the pull request's head, as a git ref")
    ap.add_argument("--expect-head", help="the head sha this run is for; fail if the ref moved")
    ap.add_argument("--body-file", help="the description, to check it too")
    ap.add_argument("--pr", type=int, help="pull request number: read its description live")
    ap.add_argument("--repo", default=os.environ.get("GITHUB_REPOSITORY"), help="owner/name")
    a = ap.parse_args(argv)
    problems: list[str] = []

    body = None
    if a.body_file:
        body = open(a.body_file, encoding="utf-8").read()
    elif a.pr is not None:
        try:
            body = fetch_body(a.repo, a.pr, os.environ["GITHUB_TOKEN"])
        except Exception as e:  # noqa: BLE001 (fail closed, whatever went wrong)
            problems.append(f"Couldn't read the description from GitHub ({type(e).__name__}). Re-run.")
    elif os.environ.get("GITHUB_ACTIONS"):
        problems.append("No pull request number, so the description can't be checked.")
    if body is not None:
        problems += check_body(body)

    head = git("rev-parse", "--verify", f"{a.head}^{{commit}}").strip()
    # All that runs for today's form: is the head a stamp commit, does it touch changes/.
    parents, message = commit_of(head)
    trailers = stamp_trailers(message)
    noted = not trailers and touches_notes(a.base, head)
    base = merge_base(a.base, head) if noted and NOTE_FORM_ON else None
    base, measured, stacked = stack_base(a.base, head, parents, trailers, base, body, a.pr)
    form = "versions step up where Apps changed"
    if a.expect_head and head != a.expect_head:
        problems.append(f"The pull request head is {head[:12]}, not {a.expect_head[:12]} as this "
                        "run expected. The run for the newer head checks it.")
    elif (trailers or noted) and not NOTE_FORM_ON:
        problems.append(NOT_ON)
    elif trailers:
        form = "the head is exactly the stamp of its change notes"
        problems += check_candidate(a.base, head, parents, trailers, body)
    elif base:
        form = "each App that changed has its change note"
        problems += note_form(a.base, base, head, body)
    elif not is_up_to_date(a.base, head):
        problems.append(STALE)
    else:
        base_snap, head_snap = snapshot(a.base), snapshot(head)
        changed = changed_files(a.base, head)
        problems += check_versions(changed, base_snap, head_snap)
        if body is not None:
            problems += check_round(body, expected_markers(base_snap, head_snap))
        problems += check_guard(changed, {f: file_at(a.base, f) for f in GUARD_FILES},
                                {f: file_at(head, f) for f in GUARD_FILES}, body)
        problems += check_workflows(workflows_at(head))

    if not (a.expect_head and head != a.expect_head):
        problems += check_commits(a.base, head, measured)
        problems += stacked + check_size(head, base, measured, trailers, a.pr)

    for p in problems:
        print(f"::error::{p}" if os.environ.get("GITHUB_ACTIONS") else p)
    if not problems:
        print(f"ok: the description follows the template, {form}, and the required checks are intact")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
