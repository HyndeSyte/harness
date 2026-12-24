"""A test that starts git writes only in the repository it made, whatever the shell says (conftest.py, GIT_POINTS_AT).
Every repository here is a throwaway one."""
import os
import re
import subprocess
import sys
from pathlib import Path

from conftest import GIT_POINTS_AT

ROOT = Path(__file__).resolve().parents[1]
MAKES_A_REPOSITORY = "tests/test_check_pr.py::test_a_stale_description_fails_on_git"


def _files(folder):
    return {str(p.relative_to(folder)): p.read_bytes() for p in sorted(folder.rglob("*")) if p.is_file()}


def _run(tmp_path, *flags):
    """That test, with GIT_DIR naming a second repository: what the second one held before and after."""
    second = tmp_path / "second"
    second.mkdir()
    subprocess.run(["git", "init", "-q", "-b", "main"], cwd=second, check=True)
    before = _files(second)
    r = subprocess.run([sys.executable, "-m", "pytest", "-q", "-p", "no:cacheprovider", *flags,
                        f"--basetemp={tmp_path / 'inner'}", MAKES_A_REPOSITORY], cwd=ROOT, capture_output=True, text=True,
                       env={**os.environ, "GIT_DIR": str(second / ".git"), "PYTHONDONTWRITEBYTECODE": "1"})
    return before, _files(second), r


def test_a_repository_named_by_the_shell_is_untouched(tmp_path):
    before, after, r = _run(tmp_path)
    assert r.returncode == 0, r.stdout[-2000:]
    assert after == before


def test_without_the_conftest_the_same_test_writes_into_it(tmp_path):
    before, after, _ = _run(tmp_path, "--noconftest")
    assert after != before


def test_the_names_are_gone_here_and_both_halves_have_one_list():
    assert not set(GIT_POINTS_AT) & set(os.environ)
    text = (ROOT / "cain" / "tests" / "own-git.ts").read_text(encoding="utf-8")
    assert tuple(re.findall(r'"(GIT_[A-Z_]+)"', text)) == GIT_POINTS_AT
    assert 'preload = ["./cain/tests/own-git.ts"]' in (ROOT / "bunfig.toml").read_text(encoding="utf-8")
