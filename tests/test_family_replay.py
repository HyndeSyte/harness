"""Family writes against the installed release (Harness 0.24.0, sixth and seventh rounds).

The recorded feeds (full, cut short, split, cancellation, five gone at once) through this head's sync
loop with the drive dry run on write to Google exactly what the installed release's Family path wrote
(method, title, start, end, read by read) and make exactly as many map lookups on the Family path. The
dry run's own lookups (it looks his drives up) are counted apart and its writes for him are none. The
release's own run is the fixture tests/tools/family_replay_main.json, made by
tests/tools/family_replay.py --record from the release's tag or commit (never main): the CI checkout has
no release to import (see that file).
"""
import json
import re
import subprocess
import sys
from pathlib import Path

import pytest

from fake_caldav import no_network  # noqa: F401  (autouse)
from test_family_add import on, plain_prompt, rig  # noqa: F401
from test_family_gmail import g  # noqa: F401
from test_meaning_live import drives, live  # noqa: F401
from test_family_add_051 import changelog_versions, harness_tags, newest

sys.path.insert(0, str(Path(__file__).resolve().parent / "tools"))

import family_replay  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
# The installed release. The repository has no release tags (the CI checkout has none either), so the
# commit is hard-coded with the tag name it will have: the last commit on main that changed harness/.
INSTALLED_TAG = "harness-0.29.4"
INSTALLED_COMMIT = "d087fa73165c239f580a2a61c48eac8043853fb1"


def _git(*args):
    return subprocess.run(["git", *args], cwd=ROOT, capture_output=True, text=True)


def test_the_dry_run_writes_to_google_and_looks_up_exactly_what_the_installed_release_does(drives, monkeypatch):
    installed = json.loads(family_replay.FIXTURE.read_text())
    head = family_replay.scenario(drives, monkeypatch, dry=True)
    assert head["writes"] == installed["writes"]           # the Family path's writes, read by read
    assert head["lookups"] == installed["lookups"]         # the Family path's map lookups
    assert head["own_writes"] == []                        # the dry run writes nothing for his appointments
    assert head["own_lookups"] > 0                         # and it does look his drives up
    assert any(w[1] == "Busy (drive there)" for read in installed["writes"] for w in read)   # Family's drives


def check_fresh(header, tags):
    """With harness-* tags: the fixture is the newest release's, recorded from that tag's commit."""
    top = newest(tags)
    assert header["tag"] == f"harness-{top}" and header["release"] == f"Harness {top}", \
        f"fixture is {header['tag']}, the newest release is harness-{top}"
    assert header["commit"] == tags[top], f"fixture commit {header['commit']} is not harness-{top}'s {tags[top]}"


def test_the_fixture_was_recorded_from_the_installed_release():
    header = json.loads(family_replay.FIXTURE.read_text())["recorded_from"]
    assert header["commit"] == INSTALLED_COMMIT == family_replay.RELEASE_COMMIT
    assert header["tag"] == INSTALLED_TAG == family_replay.RELEASE_TAG
    # The release named is one already out: a section below this branch's newest, with its own tag name.
    named = header["release"].removeprefix("Harness ")
    assert named in changelog_versions((ROOT / "harness" / "CHANGELOG.md").read_text(encoding="utf-8"))[1:]
    assert header["tag"] == f"harness-{named}"
    shown = _git("show", f"{header['commit']}:harness/config.yaml")
    if shown.returncode == 0:
        assert f'\nversion: "{named}"\n' in shown.stdout


def test_the_fixture_is_the_newest_release_where_tags_exist():
    tags = harness_tags()
    if not tags:
        pytest.skip("no harness-* release tags in this checkout (a shallow clone, or none pushed yet): "
                    "the fixture can't be checked against the newest release")
    check_fresh(json.loads(family_replay.FIXTURE.read_text())["recorded_from"], tags)


def _stale():
    header = json.loads(family_replay.FIXTURE.read_text())["recorded_from"]
    named = header["release"].removeprefix("Harness ")
    major, minor, patch = (int(part) for part in named.split("."))
    newer = f"{major}.{minor}.{patch + 1}"
    return {   # case: (tags, what the failure names)
        "an older release while a newer tag exists": ({named: header["commit"], newer: "1" * 40}, f"harness-{newer}"),
        "its own tag missing while a newer one exists": ({newer: "1" * 40}, f"harness-{newer}"),
        "its tag on another commit": ({named: "1" * 40}, "1" * 40),
    }


STALE = ["an older release while a newer tag exists", "its own tag missing while a newer one exists",
         "its tag on another commit"]


@pytest.mark.parametrize("case", STALE)
def test_a_stale_fixture_fails(case):
    assert sorted(_stale()) == sorted(STALE)
    tags, named = _stale()[case]
    with pytest.raises(AssertionError, match=re.escape(named)):
        check_fresh(json.loads(family_replay.FIXTURE.read_text())["recorded_from"], tags)
