"""The Ship step's settings check (.github/scripts/settings_connector_same.py, RELEASING.md Ship
step 3): a change only inside the allow list is "unchanged"; anything else, or anything it can't
decide, is "changed"."""
import copy
import hashlib
import importlib.util
import json
import pathlib
import re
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


DOCKERFILE = """FROM x
ARG CLAUDE_VERSION=2.1.317
RUN curl -fsSL https://claude.ai/install.sh | bash -s "${CLAUDE_VERSION}"
LABEL io.hass.version="0.0.0"
"""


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
    lambda s: s["permissions"]["deny"].append("Edit(//data/x.json)"),
    lambda s: s["permissions"]["deny"].extend(["Read(//data/**)", "Write(//data/cain/a.json.*)"]),
    lambda s: s["permissions"].__setitem__("ask", ["Edit(//data/x.json)"]),
    lambda s: s["permissions"]["deny"].reverse(),
    lambda s: s.__setitem__("statusLine", {"type": "command", "command": "/usr/local/bin/bun /opt/cain/capfiles.ts"}),
    lambda s: s.__setitem__("statusLine", {"command": "/usr/local/bin/bun /opt/cain/gate/rules.ts", "type": "command"}),
])
def test_a_change_the_rules_allow_is_unchanged(edit):
    new = base()
    edit(new)
    assert run(base(), new) == (True, [scs.UNCHANGED])


@pytest.mark.parametrize("edit", [
    lambda s: s["permissions"]["allow"].pop(),
    lambda s: s["permissions"].__setitem__("allow", []),
    lambda s: s["permissions"].pop("allow"),
    lambda s: s["permissions"]["allow"].reverse(),
    lambda s: s["permissions"]["deny"].pop(),
    lambda s: s["permissions"].pop("deny"),
    lambda s: s.pop("statusLine"),
    lambda s: s["hooks"].clear(),
    lambda s: s.pop("hooks"),
])
def test_a_removal_or_reorder_that_round_1_let_through_is_changed(edit):
    new = base()
    edit(new)
    same, lines = run(base(), new)
    assert not same and lines[0].startswith(scs.CHANGED), lines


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


@pytest.mark.parametrize("key, value", [("promptSuggestionEnabled", True), ("skillOverrides", {}),
                                        ("skillOverrides", {"x": "off"})])
def test_display_keys_off_the_allow_list_are_changed(key, value):
    new = base()
    new[key] = value
    same, lines = run(base(), new)
    assert not same and any(line.startswith(key) for line in lines[1:])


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

    def commit(version, settings, files=None, gone=()):
        (repo / "cain/rootfs/opt/cain/hooks").mkdir(parents=True, exist_ok=True)
        (repo / "cain/config.yaml").write_text(f'name: Cain\nversion: "{version}"\nslug: cain\n')
        (repo / scs.SETTINGS).write_text(settings if isinstance(settings, str) else json.dumps(settings, indent=2))
        dockerfile = repo / "cain/Dockerfile"
        if not dockerfile.exists():
            dockerfile.write_text(DOCKERFILE)
        dockerfile.write_text(re.sub(r'io.hass.version="[^"]*"', f'io.hass.version="{version}"', dockerfile.read_text()))
        for rel in ("hooks/remote-trigger.ts", "statusline.ts"):
            if not (repo / scs.OPT / rel).exists():
                (repo / scs.OPT / rel).write_text("// stub\n")
        for path, text in (files or {}).items():
            (repo / path).parent.mkdir(parents=True, exist_ok=True)
            (repo / path).write_text(text)
        for path in gone:
            (repo / path).unlink()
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
    wide2["permissions"]["deny"].append("Edit(//data/x)")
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
    sha = subprocess.run(["git", "rev-parse", "HEAD"], check=True, capture_output=True, text=True).stdout.strip()
    same, lines = scs.judge_installed("0.20.0", sha, "origin/main")
    assert not same and "shallow" in lines[1]


# -- round 2 fixes --------------------------------------------------------------------

def _hook(s):
    return s["hooks"]["PreToolUse"][0]


# 1. hooks must stay identical; statusLine may differ only as exactly Bun on one regular .ts file.

def test_the_allow_list_is_the_round_2_one():
    assert scs.ALLOWED == {("permissions", "deny"), ("permissions", "ask"), ("statusLine",)}


@pytest.mark.parametrize("edit", [
    lambda s: _hook(s).__setitem__("matcher", "RemoteTrigger|Bash"),
    lambda s: _hook(s)["hooks"][0].__setitem__("timeout", 30),
    lambda s: _hook(s)["hooks"][0].__setitem__("onFailure", "allow"),
    lambda s: _hook(s)["hooks"][0].pop("onFailure"),
    lambda s: _hook(s)["hooks"][0].__setitem__("command", "/usr/local/bin/bun /opt/cain/hooks/remote-trigger.ts || exit 2"),
    lambda s: _hook(s)["hooks"][0].__setitem__("command", "bun /opt/cain/hooks/remote-trigger.ts"),
    lambda s: s["hooks"].__setitem__("Stop", [{"hooks": [{"type": "command", "command": "/usr/local/bin/bun /opt/cain/capfiles.ts"}]}]),
    lambda s: _hook(s)["hooks"].append(dict(_hook(s)["hooks"][0])),
])
def test_any_hooks_difference_is_changed(edit):
    new = base()
    edit(new)
    same, lines = run(base(), new)
    assert not same and any(line.startswith("hooks") for line in lines[1:]), lines


def test_an_odd_old_hook_left_alone_is_unchanged_but_any_edit_of_it_is_changed():
    old = base()
    _hook(old)["hooks"][0]["command"] = "sh -c 'anything'"
    assert run(old, copy.deepcopy(old))[0]
    assert not run(old, base())[0]


STATUS_OK = "/usr/local/bin/bun /opt/cain/statusline.ts"


@pytest.mark.parametrize("cmd", [
    "bun /opt/cain/statusline.ts",                         # bare bun
    "/usr/local/bin/bun /opt/cain/statusline.ts || exit 2",  # a suffix
    "/usr/local/bin/bun /opt/cain/statusline.ts ",
    "/usr/local/bin/bun /opt/cain/statusline.ts\n",
    "/usr/local/bin/bun /opt/cain/statusline.ts; true",
    "/usr/local/bin/bun /opt/cain/statusline.ts x",
    " /usr/local/bin/bun /opt/cain/statusline.ts",
    "/usr/local/bin/bun  /opt/cain/statusline.ts",
    "/usr/local/bin/bun\t/opt/cain/statusline.ts",
    "/usr/local/bin/bun run /opt/cain/statusline.ts",
    "/usr/bin/bun /opt/cain/statusline.ts",
    "/usr/local/bin/node /opt/cain/statusline.ts",
    "/usr/local/bin/bun /opt/cain/../cain/statusline.ts",  # ..
    "/usr/local/bin/bun /opt/cain/gate/../statusline.ts",
    "/usr/local/bin/bun /opt/cain//statusline.ts",         # //
    "/usr/local/bin/bun /opt/cain/gate//rules.ts",
    "/usr/local/bin/bun //opt/cain/statusline.ts",
    "/usr/local/bin/bun /opt/cain/./statusline.ts",
    "/usr/local/bin/bun /opt/cain/gate/.ts",
    "/usr/local/bin/bun /opt/cain/gate/.hidden.ts",
    "/usr/local/bin/bun /opt/cain/status.line.ts",         # a dot in the name
    "/usr/local/bin/bun /opt/cain/statusline.js",
    "/usr/local/bin/bun /opt/cain/statusline.ts.ts",
    "/usr/local/bin/bun /opt/cain/$(id).ts",
    "/usr/local/bin/bun /opt/cain/`id`.ts",
    "/usr/local/bin/bun /opt/cain/*.ts",
    "/usr/local/bin/bun /opt/cain/st~tusline.ts",
    "/usr/local/bin/bun /opt/cain/stätusline.ts",          # not ASCII
    "/usr/local/bin/bun /tmp/statusline.ts",
    "/usr/local/bin/bun /opt/cain/missing.ts",             # no such file
    "/usr/local/bin/bun /opt/cain/gate.ts",
    "/usr/local/bin/bun /opt/cain/gate/",
    "",
])
def test_a_status_line_command_that_isnt_exactly_bun_on_a_repo_file_is_changed(cmd):
    new = base()
    new["statusLine"]["command"] = cmd
    same, lines = run(base(), new)
    assert not same and any(line.startswith("statusLine") for line in lines[1:]), lines


@pytest.mark.parametrize("edit", [
    lambda s: s["statusLine"].__setitem__("type", "static"),
    lambda s: s["statusLine"].pop("type"),
    lambda s: s["statusLine"].pop("command"),
    lambda s: s["statusLine"].__setitem__("command", ["/usr/local/bin/bun", "/opt/cain/statusline.ts"]),
    lambda s: s["statusLine"].__setitem__("padding", 0),
    lambda s: s["statusLine"].__setitem__("env", {}),
    lambda s: s.__setitem__("statusLine", STATUS_OK),
    lambda s: s.__setitem__("statusLine", None),
])
def test_a_status_line_of_another_shape_is_changed(edit):
    old = base()
    old["statusLine"]["command"] = "/usr/local/bin/bun /opt/cain/capfiles.ts"
    new = base()
    edit(new)
    assert not run(old, new)[0]


def test_an_old_status_line_of_another_shape_is_changed():
    for value in ({"type": "command", "command": "sh -c x"}, {"type": "command", "command": STATUS_OK, "padding": 1}, "x"):
        old = base()
        old["statusLine"] = value
        assert not run(old, base())[0], value


def test_the_status_line_file_is_looked_up_on_the_new_side_only_when_it_differs():
    seen = []
    same, _ = scs.judge(json.dumps(base()).encode(), json.dumps(base()).encode(),
                        exists=lambda rel: seen.append(rel) or False)
    assert same and seen == []
    old = base()
    old.pop("statusLine")
    same, lines = scs.judge(json.dumps(old).encode(), json.dumps(base()).encode(),
                            exists=lambda rel: seen.append(rel) or False)
    assert not same and seen == ["statusline.ts"] and any("isn't a regular file" in line for line in lines)


def _status_repo(tmp_path, place):
    repo, commit = _repo(tmp_path)
    commit("0.19.7", PR88_OLD_TEXT)
    place(repo)
    head = commit("0.20.0", PR88_NEW_TEXT)
    return repo, head


def test_a_symlinked_status_line_file_is_changed(tmp_path, monkeypatch):
    def place(repo):
        f = repo / scs.OPT / "statusline.ts"
        f.unlink()
        (repo / scs.OPT / "real.ts").write_text("//\n")
        f.symlink_to("real.ts")
    repo, head = _status_repo(tmp_path, place)
    assert "120000" in subprocess.run(["git", "-C", str(repo), "ls-tree", head, "--", scs.OPT + "statusline.ts"],
                                      capture_output=True, text=True).stdout
    same, lines = _installed(repo, monkeypatch, "0.19.7", head)
    assert not same and any("isn't a regular file (mode 100644)" in line for line in lines)


def test_an_executable_status_line_file_is_changed(tmp_path, monkeypatch):
    repo, head = _status_repo(tmp_path, lambda repo: (repo / scs.OPT / "statusline.ts").chmod(0o755))
    assert not _installed(repo, monkeypatch, "0.19.7", head)[0]


def test_a_status_line_directory_is_changed(tmp_path, monkeypatch):
    def place(repo):
        (repo / scs.OPT / "statusline.ts").unlink()
        (repo / scs.OPT / "statusline.ts").mkdir()
        (repo / scs.OPT / "statusline.ts" / "x").write_text("//\n")
    repo, head = _status_repo(tmp_path, place)
    assert not _installed(repo, monkeypatch, "0.19.7", head)[0]


def test_a_regular_status_line_file_passes(tmp_path, monkeypatch):
    repo, head = _status_repo(tmp_path, lambda repo: None)
    assert _installed(repo, monkeypatch, "0.19.7", head) [0]


def test_the_status_line_file_is_looked_up_at_the_head(tmp_path, monkeypatch):
    repo, commit = _repo(tmp_path)
    commit("0.19.7", PR88_OLD_TEXT)
    head = commit("0.20.0", PR88_NEW_TEXT, gone=("cain/rootfs/opt/cain/statusline.ts",))
    same, lines = _installed(repo, monkeypatch, "0.19.7", head)
    assert not same and any("/opt/cain/statusline.ts, which isn't a regular file" in line for line in lines)


# 2. permissions: allow must stay identical; deny and ask may only gain file rules.

@pytest.mark.parametrize("rule", ["Bash(ls)", "mcp__claude_ai_Gmail__send_message", "Edit(//data/x)", "Read(//data/x)"])
def test_an_added_allow_rule_is_changed(rule):
    new = base()
    new["permissions"]["allow"].append(rule)
    same, lines = run(base(), new)
    assert not same and "permissions.allow changed" in lines


def test_allow_added_where_there_was_none_and_removed_whole_are_changed():
    old = base()
    del old["permissions"]["allow"]
    assert not run(old, base())[0]
    assert not run(base(), old)[0]


FILE_RULES = ["Edit(//data/cain/plan-usage.json)", "Edit(//data/cain/plan-usage.json.*)",
              "Read(//data/**)", "Write(//etc/claude-code/managed-settings.json)", "Read(//*)",
              "Edit(//home/cain/.claude/settings.json)", "Read(//data/a-b_c+d@e/f.json)"]


@pytest.mark.parametrize("key", ["deny", "ask"])
@pytest.mark.parametrize("rule", FILE_RULES)
def test_an_added_file_rule_is_unchanged(key, rule):
    new = base()
    new["permissions"].setdefault(key, []).append(rule)
    assert run(base(), new) == (True, [scs.UNCHANGED])


NOT_FILE_RULES = [
    "mcp__claude_ai_Gmail__create_draft", "mcp__claude_ai_Notion", "mcp__plugin_discord_discord__reply",
    "mcp__", "mcp__*", "*", "Skill", "Skill(x)", "Skill(*)", "ToolSearch", "ToolSearch(*)",
    "WaitForMcpServers", "WebFetch", "WebFetch(domain:example.com)", "WebSearch", "Bash", "Bash(curl:*)",
    "Bash(*)", "Agent", "Task", "NotebookEdit(//data/x)", "MultiEdit(//data/x)", "Glob(//data/x)",
    "Grep(//data/x)", "LS(//data/x)",
    "Read", "Read(*)", "Read(**)", "Edit(/data/x)", "Edit(~/x)", "Edit(./x)", "Edit(data/x)",
    "Edit(//)", "Edit(//data/)", "Edit(///data/x)", "Edit(//data//x)", "Edit(//data/*/x)",
    "Edit(//*/x)", "Edit(//data/**/x)", "Edit(//data/x*/y)", "Edit(//data/../etc/x)", "Edit(//data/./x)",
    "Edit(//../x)", "edit(//data/x)", "EDIT(//data/x)", " Edit(//data/x)", "Edit(//data/x) ",
    "Edit (//data/x)", "Edit(//data/x", "Edit(//data/x))", "Edit(//data/x)(y)", "Edit(//data/x y)",
    "Edit(//data/x\n)", "Edit(//data/x?)", "Edit(//data/[x])", "Edit(//data/{a,b})", "Edit(//data/x\\y)",
    "Edit(//data/é)", "Edit(//data/x),mcp__", "",
]


@pytest.mark.parametrize("key", ["deny", "ask"])
@pytest.mark.parametrize("rule", NOT_FILE_RULES)
def test_an_added_rule_that_isnt_a_file_rule_is_changed(key, rule):
    new = base()
    new["permissions"].setdefault(key, []).append(rule)
    same, lines = run(base(), new)
    assert not same and any(f"{key}: {rule!r} added" in line for line in lines), lines


@pytest.mark.parametrize("key", ["deny", "ask"])
def test_a_removed_deny_or_ask_entry_is_changed(key):
    old = base()
    old["permissions"][key] = ["Edit(//data/a)", "mcp__plugin_discord_discord__edit_message"]
    for kept in (["Edit(//data/a)"], ["mcp__plugin_discord_discord__edit_message"], []):
        new = copy.deepcopy(old)
        new["permissions"][key] = kept
        same, lines = run(old, new)
        assert not same and any("removed" in line for line in lines), (kept, lines)
    new = copy.deepcopy(old)
    del new["permissions"][key]
    assert not run(old, new)[0]
    # A duplicate dropped is a removal too.
    dup = copy.deepcopy(old)
    dup["permissions"][key] = old["permissions"][key] * 2
    assert not run(dup, old)[0]


def test_an_existing_rule_of_any_kind_kept_is_unchanged():
    old = base()
    old["permissions"]["ask"] = ["mcp__plugin_discord_discord__edit_message", "Bash(x)"]
    new = copy.deepcopy(old)
    new["permissions"]["ask"].insert(1, "Edit(//data/y)")
    assert run(old, new) == (True, [scs.UNCHANGED])


def test_deny_or_ask_added_where_there_was_none():
    new = base()
    new["permissions"]["ask"] = ["Edit(//data/y)"]
    assert run(base(), new)[0]
    new["permissions"]["ask"] = []
    assert run(base(), new)[0]
    new["permissions"]["ask"] = ["Bash"]
    assert not run(base(), new)[0]


@pytest.mark.parametrize("value", ["Edit(//data/x)", [1], {"a": 1}, None])
def test_rules_that_arent_a_list_of_strings_are_changed(value):
    for key in ("allow", "deny", "ask"):
        new = base()
        new["permissions"][key] = value
        assert not run(base(), new)[0], key


def test_pull_request_88s_edit_denies_pass_and_its_status_line_is_the_bun_one():
    old, new = json.loads(PR88_OLD.read_bytes()), json.loads(PR88_NEW.read_bytes())
    added = sorted(set(new["permissions"]["deny"]) - set(old["permissions"]["deny"]))
    assert added == ["Edit(//data/cain/plan-usage.json)", "Edit(//data/cain/plan-usage.json.*)"]
    assert set(old["permissions"]["deny"]) <= set(new["permissions"]["deny"])
    assert all(scs.file_rule(r) for r in added)
    assert new["statusLine"] == {"type": "command", "command": STATUS_OK}
    assert old["hooks"] == new["hooks"] and old["permissions"]["allow"] == new["permissions"]["allow"]
    assert scs.judge(PR88_OLD.read_bytes(), PR88_NEW.read_bytes()) == (True, [scs.UNCHANGED])


# 3. Strict values.

@pytest.mark.parametrize("number", [b"1.0", b"0.5", b"1e3", b"1E3", b"-1.5e-3", b"0.0", b"-0", b"-0.0",
                                    b"9007199254740993", b"-9007199254740993", b"18014398509481984",
                                    b"1" + b"0" * 5000])
def test_a_float_minus_zero_or_big_integer_anywhere_cant_be_decided(number):
    for text in (b'{"a": ' + number + b'}', b'{"permissions": {"deny": [], "x": [' + number + b']}}',
                 b'{"hooks": {"x": [{"timeout": ' + number + b'}]}}'):
        for old, new in ((text, PR88_NEW.read_bytes()), (PR88_NEW.read_bytes(), text), (text, text)):
            same, lines = scs.judge(old, new)
            assert not same and lines[0] == f"{scs.CHANGED}: can't decide", (number, lines)


@pytest.mark.parametrize("number", [b"0", b"9007199254740992", b"-9007199254740992", b"15"])
def test_integers_within_2_to_the_53_are_fine(number):
    text = b'{"a": ' + number + b'}'
    assert scs.judge(text, text) == (True, [scs.UNCHANGED])


def test_true_against_1_is_changed():
    assert scs.judge(b'{"a": true}', b'{"a": 1}')[1] == [f"{scs.CHANGED}: 1 difference(s) can decide what loads", "a changed"]
    assert scs.judge(b'{"a": false}', b'{"a": 0}')[0] is False
    assert scs.judge(b'{"a": 1}', b'{"a": "1"}')[0] is False


def test_1_against_1_0_cant_be_decided():
    for old, new in ((b'{"a": 1}', b'{"a": 1.0}'), (b'{"a": 1.0}', b'{"a": 1}')):
        same, lines = scs.judge(old, new)
        assert not same and lines[0] == f"{scs.CHANGED}: can't decide" and "float" in lines[1]


# 4. The exact answer.

def cli(*args, stdin=None, cwd=None):
    cmd = [sys.executable, "-I", str(SCRIPT)] if stdin is None else [sys.executable, "-I", "-"]
    return subprocess.run(cmd + list(map(str, args)), capture_output=True, input=stdin, cwd=cwd)


def test_unchanged_prints_exactly_one_line_and_nothing_else():
    r = cli(PR88_OLD, PR88_NEW)
    assert (r.returncode, r.stdout, r.stderr) == (0, b"connector rules unchanged\n", b"")


def test_explain_adds_the_details():
    r = cli(PR88_OLD, PR88_NEW, "--explain")
    assert r.returncode == 0 and r.stderr == b""
    lines = r.stdout.decode().splitlines()
    assert lines[0] == scs.UNCHANGED and len(lines) == 2 and "need the --installed form" in lines[1]


def test_changed_and_errors_on_the_command_line(tmp_path):
    bad = tmp_path / "bad.json"
    bad.write_text('{"allowedMcpServers": []}')
    r = cli(PR88_OLD, bad)
    assert r.returncode == 1 and r.stdout.startswith(scs.CHANGED.encode())
    r = cli(PR88_OLD, tmp_path / "missing.json")
    assert r.returncode == 1 and b"can't decide" in r.stdout
    r = cli(PR88_OLD)
    assert r.returncode == 2 and r.stdout == b""
    r = cli("--installed", "0.19.7")
    assert r.returncode == 2 and r.stdout == b""


def test_it_runs_from_stdin_as_the_ship_step_runs_it(tmp_path, monkeypatch):
    repo, commit = _repo(tmp_path)
    commit("0.19.7", PR88_OLD_TEXT)
    head = commit("0.20.0", PR88_NEW_TEXT)
    r = cli("--installed", "0.19.7", "--head", head, stdin=SCRIPT.read_bytes(), cwd=repo)
    assert (r.returncode, r.stdout, r.stderr) == (0, b"connector rules unchanged\n", b"")
    r = cli("--installed", "0.19.7", "--head", head, "--explain", stdin=SCRIPT.read_bytes(), cwd=repo)
    lines = r.stdout.decode().splitlines()
    assert r.returncode == 0 and lines[0] == scs.UNCHANGED and head in lines[1] and len(lines) == 2
    # An empty script (git show failed) prints nothing: not the answer, so changed.
    r = cli("--installed", "0.19.7", "--head", head, stdin=b"", cwd=repo)
    assert r.stdout != b"connector rules unchanged\n"


# 5. One commit.

def test_head_must_be_a_full_sha(tmp_path, monkeypatch):
    repo, commit = _repo(tmp_path)
    commit("0.19.7", PR88_OLD_TEXT)
    head = commit("0.20.0", PR88_NEW_TEXT)
    for given in ("HEAD", "main", head[:12], head.upper(), head + "\n", f"{head}^{{commit}}"):
        same, lines = _installed(repo, monkeypatch, "0.19.7", given)
        assert not same and "isn't a full commit sha" in lines[1], given
    assert _installed(repo, monkeypatch, "0.19.7", head)[0]


def test_the_old_side_is_looked_for_from_the_head_by_default(tmp_path, monkeypatch):
    # A later commit on main carries the installed version too, with a connector change: from the
    # head alone it isn't seen, since the head is the one commit judged.
    repo, commit = _repo(tmp_path)
    commit("0.19.7", PR88_OLD_TEXT)
    head = commit("0.20.0", PR88_NEW_TEXT)
    wide = json.loads(PR88_OLD_TEXT)
    wide["allowedMcpServers"].append({"serverUrl": "http://*"})
    later = commit("0.19.7", wide)
    monkeypatch.chdir(repo)
    assert scs.judge_installed("0.19.7", head)[0]
    assert not scs.judge_installed("0.19.7", later)[0]
    assert not scs.judge_installed("0.19.7", head, "main")[0]


# Round 1, kept: reading the file.

def test_a_byte_order_mark_is_changed():
    data = b"\xef\xbb\xbf" + PR88_NEW.read_bytes()
    for old, new in ((data, PR88_NEW.read_bytes()), (PR88_NEW.read_bytes(), data)):
        same, lines = scs.judge(old, new)
        assert not same and lines[0] == f"{scs.CHANGED}: can't decide" and "byte-order mark" in lines[1]


@pytest.mark.parametrize("text", [b'{"a": "\\ud800"}', b'{"a": "\\udfff x"}', b'{"\\ud83d": 1}',
                                  b'{"permissions": {"deny": ["mcp__\\udc00"]}}', b'{"a": ["\\ude00\\ud83d"]}'])
def test_a_lone_surrogate_escape_is_changed(text):
    same, lines = scs.judge(text, text)
    assert not same and lines[0] == f"{scs.CHANGED}: can't decide" and "lone surrogate" in lines[1]


def test_a_surrogate_pair_escape_is_fine():
    text = b'{"a": "\\ud83d\\ude00"}'
    assert scs.judge(text, text) == (True, [scs.UNCHANGED])


def test_deep_nesting_is_changed_not_a_crash():
    text = b'{"a": ' + b"[" * 100000 + b"]" * 100000 + b"}"
    same, lines = scs.judge(text, text)
    assert not same and lines[0] == f"{scs.CHANGED}: can't decide"


# Round 1, kept: other paths that decide what loads.

PR88_OLD_TEXT, PR88_NEW_TEXT = PR88_OLD.read_text(), PR88_NEW.read_text()


@pytest.mark.parametrize("files, gone, why", [
    ({"cain/Dockerfile": DOCKERFILE.replace("2.1.317", "2.1.318")}, (), "version pin"),
    ({"cain/Dockerfile": DOCKERFILE.replace('bash -s "${CLAUDE_VERSION}"', 'bash -s "${CLAUDE_VERSION}" latest')}, (), "version pin"),
    ({"cain/Dockerfile": "FROM x\n"}, (), "no ARG CLAUDE_VERSION"),
    ({"cain/rootfs/opt/cain/discord/bridge.ts": "// new\n"}, (), "discord/bridge.ts changed"),
    ({"cain/rootfs/opt/cain/plugin-seed/x.json": "{}\n"}, (), "plugin-seed/x.json changed"),
    ({"cain/rootfs/etc/claude-code/managed-mcp.json": "{}\n"}, (), "managed-mcp.json changed"),
    ({"managed-mcp.json": "{}\n"}, (), "managed-mcp.json changed"),
    ({"cain/rootfs/etc/claude-code/managed-settings.d/10.json": "{}\n"}, (), "managed-settings.d/10.json changed"),
    ({"cain/rootfs/opt/cain/c1/lock.sh": "# new\n"}, (), "c1/lock.sh changed"),
    ({"cain/rootfs/opt/cain/c1/cutover.sh": "# new\n"}, (), "c1/cutover.sh changed"),
    ({"cain/rootfs/etc/services.d/cain/run": "# new\n"}, (), "services.d/cain/run changed"),
    ({}, ("cain/rootfs/opt/cain/discord/pin.json",), "discord/pin.json changed"),
])
def test_another_path_that_decides_what_loads_is_changed(tmp_path, monkeypatch, files, gone, why):
    repo, commit = _repo(tmp_path)
    old = commit("0.19.7", PR88_OLD_TEXT, {"cain/rootfs/opt/cain/discord/pin.json": "{}\n"})
    head = commit("0.20.0", PR88_NEW_TEXT, files, gone)
    same, lines = _installed(repo, monkeypatch, "0.19.7", head)
    assert not same and lines[0].startswith(scs.CHANGED) and any(why in line for line in lines[1:]), lines
    assert old in lines[-1] and head in lines[-1]


def test_other_files_and_the_version_label_may_change(tmp_path, monkeypatch):
    repo, commit = _repo(tmp_path)
    commit("0.19.7", PR88_OLD_TEXT, {"cain/rootfs/opt/cain/discord/pin.json": "{}\n", "cain/DOCS.md": "a\n"})
    head = commit("0.20.0", PR88_NEW_TEXT, {"cain/DOCS.md": "b\n", "cain/rootfs/opt/cain/plan-usage.ts": "//\n"})
    same, lines = _installed(repo, monkeypatch, "0.19.7", head)
    assert same and lines[0] == scs.UNCHANGED
    # The Dockerfiles differ (the version label), and that alone is no change.
    assert scs.show_or_none(head, "cain/Dockerfile") != scs.show_or_none(f"{head}~1", "cain/Dockerfile")


def test_every_old_commit_is_compared_for_other_paths(tmp_path, monkeypatch):
    # Two commits carry the installed version; the earlier one had another bridge.
    repo, commit = _repo(tmp_path)
    commit("0.19.7", PR88_OLD_TEXT, {"cain/rootfs/opt/cain/discord/bridge.ts": "// a\n"})
    commit("0.19.7", PR88_OLD_TEXT, {"cain/rootfs/opt/cain/discord/bridge.ts": "// b\n"})
    head = commit("0.20.0", PR88_NEW_TEXT)
    same, lines = _installed(repo, monkeypatch, "0.19.7", head)
    assert not same and "cain/rootfs/opt/cain/discord/bridge.ts changed" in lines


def test_the_installers_list_covers_every_mention_of_etc_claude_code():
    tracked = subprocess.run(["git", "-C", str(ROOT), "ls-files", "-z"], check=True, capture_output=True).stdout
    mentions = set()
    for rel in filter(None, tracked.decode().split("\0")):
        path = ROOT / rel
        if path.is_file() and not path.is_symlink() and b"/etc/claude-code" in path.read_bytes():
            mentions.add(rel)
    listed = set(scs.INSTALLERS) | set(scs.ETC_MENTIONS)
    assert mentions - listed == set(), "a file mentions /etc/claude-code but isn't in INSTALLERS or ETC_MENTIONS"
    assert not set(scs.INSTALLERS) & set(scs.ETC_MENTIONS)
    assert all(scs.ETC_MENTIONS.values())
    for rel in scs.INSTALLERS:
        assert (ROOT / rel).is_file(), rel
    assert 'install -m 0644 -o root -g root "$OPT/settings.json" /etc/claude-code/managed-settings.json' in \
        (ROOT / "cain/rootfs/opt/cain/c1/lock.sh").read_text()


def test_this_repos_dockerfile_has_one_pin_line_apart_from_its_use():
    lines = scs.pin_lines((ROOT / scs.DOCKERFILE).read_bytes())
    assert sum(line.startswith("ARG CLAUDE_VERSION=") for line in lines) == 1
    assert not any("io.hass.version" in line for line in lines)


def test_this_repos_status_line_has_the_allowed_shape(monkeypatch):
    s = json.loads((ROOT / scs.SETTINGS).read_bytes())
    assert scs.status_line_ok(s["statusLine"], "statusLine", scs.tree_exists(ROOT)) == []
    monkeypatch.chdir(ROOT)
    head = scs.git("rev-parse", "HEAD").decode().strip()
    assert scs.git_exists(head)("statusline.ts")
    assert not scs.git_exists(head)("nope.ts")
