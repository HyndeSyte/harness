"""Cain's backup_exclude by the Supervisor's own rule (supervisor/apps/app.py, App._is_excluded_by_filter): each item's full
path as the Supervisor sees it, tested with PurePath.match; a folder that matches is left out with all in it."""
import re
from pathlib import Path, PurePosixPath

CONFIG = (Path(__file__).resolve().parents[1] / "cain/config.yaml").read_text(encoding="utf-8")
PATTERNS = re.findall(r'^  - "([^"]+)"$', CONFIG.split("\nbackup_exclude:\n", 1)[1].split("\ntimeout:", 1)[0], re.M)
HOMES = ["/data/apps/data/0fcc2575_cain", "/data/addons/data/local_cain"]
ANCHORED = ["surface-feed/mirror", "surface-feed/run", "link/repo.git", "codex/.tmp", ".cache", "cain/.cache",
            ".bun/install/cache", "cain/.bun/install/cache"]
KEPT = ["options.json", "relay.queue", "data-upkeep.json", "record/.git/HEAD", "record-queue/a.json", "link/state.json", "link/landings.jsonl",
        "link/talk-key", "trust/cards.json", "surface-feed/state.json", "surface-feed/enabled", "surface-feed/key/surface.key",
        "surface-feed/dry-run/a.txt", "codex/auth.json", "codex/config.toml", "cain/.claude/.credentials.json", "cain/.bun/bin/x",
        "cain/.claude/projects/p/s.jsonl", "cain/.claude/projects/p/memory/MEMORY.md", "work/note.md"]


def left_out(home: str, rel: str) -> bool:
    parts = rel.split("/")
    return any(PurePosixPath(home, *parts[:i + 1]).match(p) for i in range(len(parts)) for p in PATTERNS)


def test_only_what_is_made_again_and_the_keys_are_left_out():
    for home in HOMES:
        for f in ANCHORED + ["link/deploy_key", "link/ship.key", "trust/keeper-drill.json"]:
            assert left_out(home, f) and left_out(home, f + "/x/y"), f
        assert [f for f in KEPT if left_out(home, f)] == []


def test_a_folder_of_the_same_name_deeper_down_stays_in():
    for home in HOMES:
        for f in ANCHORED:
            for inside in ("work", "work/x_cain", "work/data/x_cain", "work/data/apps/data/x_cain", "cain/x"):
                assert not left_out(home, f"{inside}/{f}/x"), f"{inside}/{f}"
    assert sorted(p for p in PATTERNS if p.startswith("/")) == sorted(f"/data/*/data/*_cain/{f}" for f in ANCHORED)
