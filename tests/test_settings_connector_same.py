"""The Ship step's settings check (.github/scripts/settings_connector_same.py, RELEASING.md Ship
step 3): a change only inside the allow list is "unchanged"; anything else, or anything it can't
decide, is "changed"."""
import copy
import hashlib
import importlib.util
import json
import pathlib
import subprocess
import sys

import pytest

ROOT = pathlib.Path(__file__).resolve().parents[1]
SCRIPT = ROOT / ".github" / "scripts" / "settings_connector_same.py"
_spec = importlib.util.spec_from_file_location("settings_connector_same", SCRIPT)
scs = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(scs)

FIX = ROOT / "tests" / "fixtures"
# Pull request 88 (Cain 0.20.0): cain/rootfs/opt/cain/settings.json at 9902136 (before) and at
# 7bd60b0 (its head, in main). The git blob ids prove the fixtures are those exact files.
PR88_OLD = FIX / "settings_pr88_old.json"
PR88_NEW = FIX / "settings_pr88_new.json"
PR88_BLOBS = {PR88_OLD: "eced344f985b60742a1c0395ef20326f6d8f4f7d",
              PR88_NEW: "74f7489515c3cd62c605c6019209fb3df9acc671"}


def blob_id(data: bytes) -> str:
    return hashlib.sha1(b"blob %d\0" % len(data) + data).hexdigest()


def base():
    return json.loads(PR88_NEW.read_bytes())


def run(old, new):
    enc = lambda v: v if isinstance(v, bytes) else json.dumps(v, indent=2).encode()
    return scs.judge(enc(old), enc(new))


def test_the_fixtures_are_pull_request_88s_real_files():
    for path, blob in PR88_BLOBS.items():
        assert blob_id(path.read_bytes()) == blob, path


def test_pull_request_88s_real_pair_is_unchanged():
    same, lines = scs.judge(PR88_OLD.read_bytes(), PR88_NEW.read_bytes())
    assert same and lines == [scs.UNCHANGED]


def test_pull_request_88s_pair_really_differs():
    # Not a pass for want of a difference: the files differ, and only inside the allow list.
    assert PR88_OLD.read_bytes() != PR88_NEW.read_bytes()
    old, new = json.loads(PR88_OLD.read_bytes()), json.loads(PR88_NEW.read_bytes())
    assert old["permissions"]["deny"] != new["permissions"]["deny"]
    assert "statusLine" not in old and "statusLine" in new


@pytest.mark.parametrize("edit", [
    lambda s: s["permissions"]["allow"].append("Bash(ls)"),
    lambda s: s["permissions"]["deny"].pop(),
    lambda s: s["permissions"].__setitem__("ask", ["Bash(rm:*)"]),
    lambda s: s.__setitem__("statusLine", {"type": "command", "command": "true"}),
    lambda s: s.pop("statusLine"),
    lambda s: s["hooks"].clear(),
    lambda s: s.__setitem__("promptSuggestionEnabled", True),
    lambda s: s.__setitem__("skillOverrides", {}),
])
def test_a_change_inside_the_allow_list_is_unchanged(edit):
    new = base()
    edit(new)
    assert run(base(), new) == (True, [scs.UNCHANGED])


def test_text_differences_alone_are_unchanged():
    # Parsed JSON is compared, not text: key order and spacing don't matter.
    new = json.dumps(base(), sort_keys=True, separators=(",", ":")).encode()
    assert scs.judge(PR88_NEW.read_bytes(), new)[0]


@pytest.mark.parametrize("key, value", [
    ("allowedMcpServers", [{"serverUrl": "https://example.com/*"}]),
    ("enabledPlugins", {"evil@anthropics/claude-plugins-official": True}),
    ("strictKnownMarketplaces", []),
    ("allowManagedMcpServersOnly", False),
    ("syncClaudeAiPlugins", True),
])
def test_a_connector_key_change_is_changed(key, value):
    new = base()
    assert key in new
    new[key] = value
    same, lines = run(base(), new)
    assert not same
    assert lines[0].startswith(scs.CHANGED) and f"{key} changed" in lines


def test_a_type_change_with_equal_python_value_is_changed():
    # false == 0 in Python; the check must still see it.
    new = base()
    new["syncClaudeAiPlugins"] = 0
    assert not run(base(), new)[0]


def test_an_unknown_new_key_is_changed():
    new = base()
    new["mcpServers"] = {"x": {"command": "x"}}
    same, lines = run(base(), new)
    assert not same and "mcpServers added" in lines


def test_a_removed_key_is_changed():
    new = base()
    del new["strictPluginOnlyCustomization"]
    same, lines = run(base(), new)
    assert not same and "strictPluginOnlyCustomization removed" in lines


def test_other_permissions_keys_must_stay_equal():
    for edit in (lambda p: p.__setitem__("disableBypassPermissionsMode", "allow"),
                 lambda p: p.__setitem__("defaultMode", "bypassPermissions"),
                 lambda p: p.pop("disableBypassPermissionsMode")):
        new = base()
        edit(new["permissions"])
        assert not run(base(), new)[0]


def test_permissions_removed_or_not_an_object_is_changed():
    for value in (None, [], "x"):
        new = base()
        if value is None:
            del new["permissions"]
        else:
            new["permissions"] = value
        assert not run(base(), new)[0]


@pytest.mark.parametrize("text", [
    b'{"a": 1, "a": 2}',
    b'{"permissions": {"allow": [], "allow": []}}',
    b'{"hooks": {"x": 1, "x": 1}}',
])
def test_a_duplicate_key_is_changed_at_any_depth(text):
    same, lines = scs.judge(text, text)
    assert not same and lines[0] == f"{scs.CHANGED}: can't decide" and "duplicate key" in lines[1]


@pytest.mark.parametrize("text", [b"{", b"", b"[]", b"null", b'{"a": NaN}', b"\xff\xfe{}",
                                  b'{"a": 1} trailing'])
def test_a_file_that_doesnt_parse_is_changed(text):
    for old, new in ((text, PR88_NEW.read_bytes()), (PR88_NEW.read_bytes(), text), (text, text)):
        same, lines = scs.judge(old, new)
        assert not same and lines[0] == f"{scs.CHANGED}: can't decide"


def test_the_allow_list_is_the_agreed_one():
    assert set(scs.ALLOWED) == {("permissions", "allow"), ("permissions", "deny"), ("permissions", "ask"),
                                ("statusLine",), ("hooks",), ("promptSuggestionEnabled",),
                                ("skillOverrides",)}
    assert all(scs.ALLOWED.values())


def test_the_command_line(tmp_path):
    def cli(*args):
        return subprocess.run([sys.executable, str(SCRIPT), *map(str, args)], capture_output=True, text=True)
    r = cli(PR88_OLD, PR88_NEW)
    assert r.returncode == 0 and r.stdout.strip() == scs.UNCHANGED
    bad = tmp_path / "bad.json"
    bad.write_text('{"allowedMcpServers": []}')
    r = cli(PR88_OLD, bad)
    assert r.returncode == 1 and r.stdout.startswith(scs.CHANGED)
    r = cli(PR88_OLD, tmp_path / "missing.json")
    assert r.returncode == 1 and "can't decide" in r.stdout
    assert cli(PR88_OLD).returncode != 0


# -- the old side from git ------------------------------------------------------------

def _repo(tmp_path):
    repo = tmp_path / "repo"
    repo.mkdir()

    def g(*args):
        return subprocess.run(["git", "-C", str(repo), *args], check=True, capture_output=True,
                              text=True).stdout.strip()
    g("init", "-q", "-b", "main")
    g("config", "user.email", "t@example.invalid")
    g("config", "user.name", "t")

    def commit(version, settings):
        (repo / "cain/rootfs/opt/cain").mkdir(parents=True, exist_ok=True)
        (repo / "cain/config.yaml").write_text(f'name: Cain\nversion: "{version}"\nslug: cain\n')
        (repo / scs.SETTINGS).write_text(json.dumps(settings, indent=2))
        g("add", "-A")
        g("commit", "-q", "-m", version)
        return g("rev-parse", "HEAD")
    return repo, commit


def _installed(repo, monkeypatch, version, head):
    monkeypatch.chdir(repo)
    return scs.judge_installed(version, head, "main")


def test_installed_side_from_git(tmp_path, monkeypatch):
    repo, commit = _repo(tmp_path)
    old = json.loads(PR88_OLD.read_bytes())
    c1 = commit("0.19.7", old)
    head = commit("0.20.0", json.loads(PR88_NEW.read_bytes()))
    same, lines = _installed(repo, monkeypatch, "0.19.7", head)
    assert same and lines[0] == scs.UNCHANGED and c1 in lines[1] and head in lines[1]


def test_installed_side_compares_against_what_is_installed_not_the_last_diff(tmp_path, monkeypatch):
    # Installed: 0.19.7 with the old rules. A later commit changed the connector rules, and the
    # head being installed only touches a deny rule on top of it: still changed, against 0.19.7.
    repo, commit = _repo(tmp_path)
    old = base()
    commit("0.19.7", old)
    wide = copy.deepcopy(old)
    wide["allowedMcpServers"].append({"serverUrl": "http://*"})
    commit("0.19.8", wide)
    wide2 = copy.deepcopy(wide)
    wide2["permissions"]["deny"].append("Bash(x)")
    head = commit("0.20.0", wide2)
    same, lines = _installed(repo, monkeypatch, "0.19.7", head)
    assert not same and "allowedMcpServers changed" in lines
    assert _installed(repo, monkeypatch, "0.19.8", head)[0]


def test_installed_side_checks_every_commit_with_that_version(tmp_path, monkeypatch):
    repo, commit = _repo(tmp_path)
    old = base()
    commit("0.19.7", old)
    odd = copy.deepcopy(old)
    odd["enabledPlugins"] = {}
    commit("0.19.7", odd)
    head = commit("0.20.0", odd)
    same, lines = _installed(repo, monkeypatch, "0.19.7", head)
    assert not same and "enabledPlugins changed" in lines


def test_installed_side_fails_closed(tmp_path, monkeypatch):
    repo, commit = _repo(tmp_path)
    head = commit("0.20.0", base())
    same, lines = _installed(repo, monkeypatch, "0.19.1", head)
    assert not same and "no commit" in lines[1]
    same, lines = _installed(repo, monkeypatch, "0.20.0", "0" * 40)
    assert not same and lines[1].startswith("git failed")
    shallow = tmp_path / "shallow"
    subprocess.run(["git", "clone", "-q", "--depth", "1", f"file://{repo}", str(shallow)], check=True)
    monkeypatch.chdir(shallow)
    same, lines = scs.judge_installed("0.20.0", "HEAD", "origin/main")
    assert not same and "shallow" in lines[1]
