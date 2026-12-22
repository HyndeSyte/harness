"""Cain's backup_exclude, run through the Supervisor's own matching (PR 320 round 1, point 3).

The Supervisor (home-assistant/supervisor, supervisor/apps/app.py, App._is_excluded_by_filter and App.backup) hands
securetar's atomic_contents_add the App's data folder with arcname "data", and its filter turns each item's archive
path back into the path as the Supervisor sees it (origin_path / item_arcpath.relative_to("data")), then tests
every pattern with PurePath.match. The data folder is /data/apps/data/<slug> (supervisor/config.py, APPS_DATA;
/data/addons/data before the rename). A folder that matches is skipped before it is walked, so all under it stays out.
"""
import re
from pathlib import Path, PurePath

import pytest

ROOT = Path(__file__).resolve().parents[1]
ORIGINS = ["/data/apps/data/0fcc2575_cain", "/data/addons/data/0fcc2575_cain"]


def patterns() -> list:
    text = (ROOT / "cain" / "config.yaml").read_text()
    block = text[text.index("backup_exclude:"):text.index("\ntimeout:")]
    return re.findall(r'^\s+- "([^"]+)"$', block, re.M)


def excluded(origin: str, rel: str) -> bool:
    """As atomic_contents_add walks: each folder on the way, then the item itself."""
    parts = rel.split("/")
    return any(PurePath(origin, *parts[:i + 1]).match(p) for i in range(len(parts)) for p in patterns())


LEFT_OUT = [
    "surface-feed/mirror", "surface-feed/mirror/objects/ab/cd", "surface-feed/run", "surface-feed/run/record/.git/HEAD",
    "link/repo.git", "link/repo.git/refs/ship/main", "codex/.tmp/plugins/x", "codex/tmp/arg0/y",
    ".bun/install/cache/@t@/a.pile", "cain/.bun/install/cache/@t@/a.pile", ".cache/x", "cain/.cache/x",
    "cain/.claude/shell-snapshots/a.sh", "cain/.claude/session-env/s/e", "link/deploy_key", "link/ship.key",
    "link/keeper-drill-spent.json", "trust/keeper-drill.json", "trust/keeper-drill-mark",
]
# What must stay in: the record, his answers, keys, Cain's work, and folders inside it named like the ones left out.
KEPT = [
    "options.json", "record/state/PENDING.md", "record/.git/HEAD", "link/state.json", "link/talk-key", "link/landings.jsonl",
    "surface-feed/key/surface.key", "surface-feed/state.json", "surface-feed/enabled", "surface-feed/dry-run/a.txt",
    "codex/auth.json", "cain/.claude/.credentials.json", "cain/.claude/projects/-data-work/s.jsonl",
    "cain/.claude/projects/-data-work/memory/MEMORY.md", "cain/.bun/bin/x", "work/pending/note.md",
    # same-named folders inside Cain's own home and work
    "cain/surface-feed/mirror/x", "cain/surface-feed/run/x", "cain/link/repo.git/HEAD", "cain/codex/.tmp/x", "cain/codex/tmp/x",
    "cain/cain/.cache/x", "cain/cain/.claude/session-env/x", "cain/x/.bun/install/cache/a", "work/r/.bun/install/cache/a",
    "work/r/.cache/x", "work/r/surface-feed/mirror/x", "work/r/link/repo.git/HEAD", "work/r/cain/.claude/shell-snapshots/a",
    "work/x_cain/surface-feed/mirror/a",
]


@pytest.mark.parametrize("origin", ORIGINS)
def test_what_is_made_again_is_left_out(origin):
    assert [f for f in LEFT_OUT if not excluded(origin, f)] == []


@pytest.mark.parametrize("origin", ORIGINS)
def test_cains_work_and_state_stay_in(origin):
    assert [f for f in KEPT if excluded(origin, f)] == []


def test_every_pattern_matches_something_and_anchors_at_the_data_folder():
    for p in patterns():
        assert any(PurePath(ORIGINS[0], *f.split("/")[:i + 1]).match(p) for f in LEFT_OUT for i in range(f.count("/") + 1)), p
    # Matched from the right against the full path: the archive's own "data/" prefix is never what is tested.
    assert not PurePath(ORIGINS[0], "surface-feed/mirror").match("data/surface-feed/mirror")
    assert PurePath(ORIGINS[0], "surface-feed/mirror").match("data/*_cain/surface-feed/mirror")
