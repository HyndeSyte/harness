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
    lambda s: s["permissions"]["allow"].pop(),
    lambda s: s["permissions"].__setitem__("allow", []),
    lambda s: s["permissions"]["deny"].pop(),
    lambda s: s["permissions"]["deny"].append("Bash(rm:*)"),
    lambda s: s["permissions"]["deny"].append("mcp__claude_ai_Gmail__create_draft"),
    lambda s: s["permissions"].__setitem__("ask", ["Bash(rm:*)", "Edit(//data/x.json)"]),
    lambda s: s.__setitem__("statusLine", {"type": "command", "command": "bun /opt/cain/statusline.ts"}),
    lambda s: s.pop("statusLine"),
    lambda s: s["hooks"].clear(),
    lambda s: s.pop("hooks"),
    lambda s: s["hooks"]["PreToolUse"][0].__setitem__("matcher", "RemoteTrigger|Bash"),
    lambda s: s["hooks"]["PreToolUse"][0]["hooks"][0].update(timeout=30, onFailure="allow"),
    lambda s: s["hooks"]["PreToolUse"][0]["hooks"][0].__setitem__("command", "/usr/local/bin/bun /opt/cain/guard.ts"),
    lambda s: s["hooks"].__setitem__("Stop", [{"hooks": [{"type": "command", "command": "bun /opt/cain/stop.ts || exit 2"}]}]),
])
def test_a_change_the_rules_allow_is_unchanged(edit):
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
    # promptSuggestionEnabled and skillOverrides are off it (round 1, fix 4): they must stay equal.
    assert scs.ALLOWED == {("permissions", "allow"), ("permissions", "deny"), ("permissions", "ask"),
                           ("statusLine",), ("hooks",)}


@pytest.mark.parametrize("key, value", [("promptSuggestionEnabled", True), ("skillOverrides", {}),
                                        ("skillOverrides", {"x": "off"})])
def test_display_keys_off_the_allow_list_are_changed(key, value):
    new = base()
    new[key] = value
    same, lines = run(base(), new)
    assert not same and any(line.startswith(key) for line in lines[1:])


def test_the_command_line(tmp_path):
    def cli(*args):
        return subprocess.run([sys.executable, str(SCRIPT), *map(str, args)], capture_output=True, text=True)
    r = cli(PR88_OLD, PR88_NEW)
    assert r.returncode == 0 and r.stdout.splitlines()[0] == scs.UNCHANGED
    assert "need the --installed form" in r.stdout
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


# -- round 1 fixes --------------------------------------------------------------------

def _hook_cmd(s, cmd):
    s["hooks"]["PreToolUse"][0]["hooks"][0]["command"] = cmd


# 1. hooks and statusLine run only Bun on one of Cain's own .ts files.

@pytest.mark.parametrize("cmd", [
    "true",
    "bun /opt/cain/hooks/remote-trigger.ts; curl x",
    "bun /opt/cain/hooks/remote-trigger.ts && true",
    "bun /opt/cain/hooks/remote-trigger.ts | tee x",
    "bun /opt/cain/hooks/remote-trigger.ts || exit 1",
    "bun /opt/cain/hooks/remote-trigger.ts ||exit 2",
    "bun /opt/cain/hooks/remote-trigger.ts || exit 2 ",
    "bun /opt/cain/hooks/remote-trigger.ts\n",
    "bun  /opt/cain/hooks/remote-trigger.ts",
    " bun /opt/cain/hooks/remote-trigger.ts",
    "bun\t/opt/cain/hooks/remote-trigger.ts",
    "bun /opt/cain/hooks/remote-trigger.ts x",
    "bun run /opt/cain/hooks/remote-trigger.ts",
    "/usr/bin/bun /opt/cain/hooks/remote-trigger.ts",
    "node /opt/cain/hooks/remote-trigger.ts",
    "bun /tmp/x.ts",
    "bun /opt/cain/../../tmp/x.ts",
    "bun /opt/cain/./hooks/remote-trigger.ts",
    "bun /opt/cain//hooks/remote-trigger.ts",
    "bun /opt/cain/hooks/remote-trigger.js",
    "bun /opt/cain/hooks/$(id).ts",
    "bun /opt/cain/hooks/`id`.ts",
    "bun /opt/cain/hooks/*.ts",
    "bun /opt/cain/hooks/nope.ts",
    "bun /opt/cain/discord/../statusline.ts",
])
def test_a_hook_command_that_isnt_bun_on_a_repo_file_is_changed(cmd):
    new = base()
    _hook_cmd(new, cmd)
    same, lines = run(base(), new)
    assert not same and lines[0].startswith(scs.CHANGED)


@pytest.mark.parametrize("cmd", ["true", "/usr/local/bin/bun /opt/cain/statusline.ts; true",
                                 "bun /opt/cain/missing.ts", "bun /opt/cain/statusline.ts || exit 3"])
def test_a_status_line_that_isnt_bun_on_a_repo_file_is_changed(cmd):
    new = base()
    new["statusLine"]["command"] = cmd
    assert not run(base(), new)[0]


@pytest.mark.parametrize("edit", [
    lambda s: s["hooks"]["PreToolUse"][0]["hooks"][0].__setitem__("type", "prompt"),
    lambda s: s["hooks"]["PreToolUse"][0]["hooks"][0].__setitem__("type", "http"),
    lambda s: s["hooks"]["PreToolUse"][0]["hooks"][0].pop("type"),
    lambda s: s["hooks"]["PreToolUse"][0]["hooks"][0].pop("command"),
    lambda s: s["hooks"]["PreToolUse"][0]["hooks"][0].__setitem__("url", "https://example.invalid"),
    lambda s: s["hooks"]["PreToolUse"][0].__setitem__("extra", 1),
    lambda s: s["hooks"]["PreToolUse"][0].pop("hooks"),
    lambda s: s["hooks"].__setitem__("Stop", {"hooks": []}),
    lambda s: s.__setitem__("hooks", []),
    lambda s: s["statusLine"].__setitem__("type", "static"),
    lambda s: s["statusLine"].__setitem__("env", {}),
    lambda s: s.__setitem__("statusLine", "bun /opt/cain/statusline.ts"),
])
def test_a_hook_or_status_line_of_another_shape_is_changed(edit):
    new = base()
    edit(new)
    assert not run(base(), new)[0]


def test_an_odd_old_hook_is_changed_too():
    old = base()
    _hook_cmd(old, "sh -c 'anything'")
    assert not run(old, base())[0]


def test_the_command_file_must_exist_on_the_new_side():
    new = base()
    same, lines = scs.judge(json.dumps(base()).encode(), json.dumps(new).encode(), exists=lambda rel: False)
    assert same  # identical hooks and status line aren't re-checked
    _hook_cmd(new, "bun /opt/cain/guard.ts")
    seen = []
    same, lines = scs.judge(json.dumps(base()).encode(), json.dumps(new).encode(),
                            exists=lambda rel: seen.append(rel) or rel != "guard.ts")
    assert not same and "guard.ts" in seen and any("isn't a file" in line for line in lines)


# 2. allow: only removed entries pass.

@pytest.mark.parametrize("rule", ["Bash(ls)", "mcp__claude_ai_Gmail__send_message", "Edit(//data/x)"])
def test_an_added_allow_rule_is_changed(rule):
    new = base()
    new["permissions"]["allow"].append(rule)
    same, lines = run(base(), new)
    assert not same and any(repr(rule) in line for line in lines)


def test_allow_added_where_there_was_none_is_changed():
    old = base()
    del old["permissions"]["allow"]
    assert not run(old, base())[0]
    assert run(base(), old)[0]  # all of them removed


def test_allow_reordered_is_unchanged():
    new = base()
    new["permissions"]["allow"].reverse()
    assert run(base(), new)[0]


@pytest.mark.parametrize("value", ["Bash(ls)", [1], {"a": 1}])
def test_rules_that_arent_a_list_of_strings_are_changed(value):
    for key in ("allow", "deny", "ask"):
        new = base()
        new["permissions"][key] = value
        assert not run(base(), new)[0], key


# 3. deny and ask: an added rule that reaches the chat plugin or its bridge.

CHAT_RULES = [
    "mcp__plugin_discord_discord__reply", "mcp__plugin_discord_discord__fetch_messages",
    "mcp__plugin_discord_discord", "mcp__plugin_discord", "mcp__plugin_discord_discord__reply(x)",
    "MCP__Plugin_Discord_discord__reply", " mcp__plugin_discord_discord__react",
    "mcp__", "mcp__plugin", "mcp__plugin_", "mcp__plugin_d", "mcp", "m",
    "mcp__*", "mcp__plugin*", "mcp__plugin_*", "mcp__plugin_discord*", "mcp__claude_ai_*", "mcp*", "*",
    "mcp__?lugin_discord_discord__reply", "mcp__[p]lugin_discord_discord__reply", "mcp__**",
    "mcp__discord", "mcp__discord__reply", "mcp__disc",
]


@pytest.mark.parametrize("key", ["deny", "ask"])
@pytest.mark.parametrize("rule", CHAT_RULES)
def test_an_added_rule_that_reaches_the_chat_is_changed(key, rule):
    new = base()
    new["permissions"].setdefault(key, []).append(rule)
    same, lines = run(base(), new)
    assert not same and any("reaches the chat" in line for line in lines), lines


@pytest.mark.parametrize("rule", ["Edit(//data/cain/plan-usage.json)", "Edit(//data/cain/plan-usage.json.*)",
                                  "mcp__claude_ai_Gmail__create_draft", "mcp__claude_ai_Notion",
                                  "Bash(curl:*)", "Read(//data/**)", "WebFetch"])
def test_an_added_rule_away_from_the_chat_is_unchanged(rule):
    for key in ("deny", "ask"):
        new = base()
        new["permissions"].setdefault(key, []).append(rule)
        assert run(base(), new)[0], (key, rule)


def test_pull_request_88s_edit_denies_pass_and_its_status_line_is_the_bun_one():
    old, new = json.loads(PR88_OLD.read_bytes()), json.loads(PR88_NEW.read_bytes())
    added = sorted(set(new["permissions"]["deny"]) - set(old["permissions"]["deny"]))
    assert added == ["Edit(//data/cain/plan-usage.json)", "Edit(//data/cain/plan-usage.json.*)"]
    assert not any(scs.reaches_chat(r) for r in added)
    assert new["statusLine"] == {"type": "command", "command": "/usr/local/bin/bun /opt/cain/statusline.ts"}
    assert scs.judge(PR88_OLD.read_bytes(), PR88_NEW.read_bytes()) == (True, [scs.UNCHANGED])


def test_an_existing_chat_rule_kept_is_unchanged():
    old = base()
    old["permissions"]["ask"] = ["mcp__plugin_discord_discord__edit_message"]
    assert run(old, copy.deepcopy(old))[0]
    new = copy.deepcopy(old)
    new["permissions"]["ask"] = []
    assert run(old, new)[0]  # removed: the chat is less gated, nothing loads differently


# 8. Reading the file.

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


# 5. Other paths that decide what loads.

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


def test_the_command_file_is_looked_up_at_the_head(tmp_path, monkeypatch):
    repo, commit = _repo(tmp_path)
    commit("0.19.7", PR88_OLD_TEXT)
    head = commit("0.20.0", PR88_NEW_TEXT, gone=("cain/rootfs/opt/cain/statusline.ts",))
    same, lines = _installed(repo, monkeypatch, "0.19.7", head)
    assert not same and any("/opt/cain/statusline.ts, which isn't a file" in line for line in lines)
    # A symbolic link where the file should be isn't a file either.
    (repo / scs.OPT / "statusline.ts").symlink_to("/etc/passwd")
    head = commit("0.20.0", PR88_NEW_TEXT)
    assert not _installed(repo, monkeypatch, "0.19.7", head)[0]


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


def test_this_repos_hook_and_status_line_files_exist():
    s = json.loads((ROOT / scs.SETTINGS).read_bytes())
    assert scs._runs(scs._hooks)(s["hooks"], s["hooks"], "hooks", scs.tree_exists(ROOT)) == []
    assert scs._runs(scs._status_line)(s["statusLine"], s["statusLine"], "statusLine", scs.tree_exists(ROOT)) == []
