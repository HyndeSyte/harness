"""Harness 0.29.3: the image build reads config.yaml strictly and fails unless its one version is the one imported and
the one on the image's label (harness/versioncheck.py, run by the Dockerfile). The image has no YAML library, so the
reader is held here to PyYAML, with duplicate keys refused."""
import subprocess
import sys
from pathlib import Path

import pytest
import yaml

from harness import __version__, versioncheck

ADDON = Path(__file__).resolve().parents[1] / "harness"


class _Strict(yaml.SafeLoader):
    """PyYAML, refusing a key twice (its own loader takes the last)."""


def _no_twice(loader, node, deep=False):
    keys = [loader.construct_object(k, deep=deep) for k, _ in node.value]
    if len(keys) != len(set(keys)):
        raise yaml.constructor.ConstructorError(None, None, f"a key twice: {keys}", node.start_mark)
    return loader.construct_mapping(node, deep)


_Strict.add_constructor(yaml.resolver.BaseResolver.DEFAULT_MAPPING_TAG, _no_twice)


def _pyyaml(text):
    return yaml.load(text, Loader=_Strict)


def test_the_real_config_reads_the_same_as_pyyaml_and_agrees_with_the_label():
    text = (ADDON / "config.yaml").read_text(encoding="utf-8")
    assert set(versioncheck.top_level(text)) == set(_pyyaml(text))
    assert versioncheck.version(text) == str(_pyyaml(text)["version"]) == __version__
    assert versioncheck.check(__version__, str(ADDON / "config.yaml"), str(ADDON / "Dockerfile")) == 0


BAD = [
    "version:1.2.3\n",                                  # one scalar to YAML, no key
    'version: "1.2.3\n',                                # unmatched quote
    "version: 1.2.3\"\n",
    'name: X\nversion: "1.2.3"\nversion: "1.2.3"\n',     # twice, even the same
    'version: "1.2.3"\nname: X\nname: Y\n',              # any key twice
    "\tversion: 1.2.3\n",                               # a tab is no indent in YAML
    'version: ["1.2.3"]\n',
    "version: 1.2.3#draft\n",                          # round 2: one string to YAML, no comment
    "version: 1.2.3\n  .4\n",                           # round 2: YAML joins it on, "1.2.3 .4"
    "version: 1.2.3\n\n  4\nname: X\n",
]


@pytest.mark.parametrize("text", BAD)
def test_what_yaml_refuses_or_reads_otherwise_is_refused(text):
    with pytest.raises(versioncheck.Bad):
        versioncheck.version(text)
    try:
        read = _pyyaml(text)
    except yaml.YAMLError:
        return                                           # PyYAML refuses it too
    assert not (isinstance(read, dict) and isinstance(read.get("version"), str)
                and read["version"].count(".") == 2 and read["version"].replace(".", "").isdigit()), read


@pytest.mark.parametrize("text", ['version: "1.2.3"\n', "version: 1.2.3\n", 'version: "1.2.3"  # a comment\n',
                                  "version: 1.2.3 # a comment\n", 'version: "1.2.3"\n# a comment\nname: X\n',
                                  'name: X\ndescription: >-\n  two\n  lines\nversion: "1.2.3"\narch:\n  - aarch64\n'])
def test_a_clear_version_reads_as_pyyaml_reads_it(text):
    assert versioncheck.version(text) == str(_pyyaml(text)["version"]) == "1.2.3"


def _files(tmp_path, config, label):
    (tmp_path / "config.yaml").write_text(config, encoding="utf-8")
    (tmp_path / "Dockerfile").write_text(f'FROM x\nLABEL \\\n    io.hass.version="{label}"\n', encoding="utf-8")
    return str(tmp_path / "config.yaml"), str(tmp_path / "Dockerfile")


@pytest.mark.parametrize("imported, label", [("1.2.3", "1.2.4"), ("unknown", "1.2.3"), ("1.2.4", "1.2.3")])
def test_the_image_build_fails_unless_the_three_agree(tmp_path, imported, label):
    assert "the versions differ" in versioncheck.check(imported, *_files(tmp_path, 'version: "1.2.3"\n', label))
    assert versioncheck.check("1.2.3", *_files(tmp_path, 'version: "1.2.3"\n', "1.2.3")) == 0


@pytest.mark.parametrize("config, why", [('version: "1.2.3"\nversion: "1.2.4"\n', "twice"),
                                         ("version:1.2.3\n", "not a top-level key")])
def test_a_config_that_doesnt_read_as_one_version_fails_the_build(tmp_path, config, why):
    with pytest.raises(versioncheck.Bad, match=why):
        versioncheck.check("1.2.3", *_files(tmp_path, config, "1.2.3"))
    with pytest.raises(OSError):
        versioncheck.check("1.2.3", str(tmp_path / "none.yaml"), str(tmp_path / "Dockerfile"))


def test_the_build_fails_as_the_dockerfile_runs_it_even_under_python_o(tmp_path):
    """The Dockerfile's own line: sys.exit with the reason, a non-zero exit, no assert for -O to drop."""
    for flags in ([], ["-O"]):
        for text, label, why in (('version: "1.2.3"\n', "1.2.4", "the versions differ"),
                                 ('version: "1.2.3"\nversion: "1.2.3"\n', "1.2.3", "twice")):
            config, docker = _files(tmp_path, text, label)
            done = subprocess.run([sys.executable, *flags, "-c", "import sys; from harness import versioncheck as v; "
                                   f"sys.exit(v.check('1.2.3', {config!r}, {docker!r}))"],
                                  cwd=ADDON / "app", capture_output=True, text=True)
            assert done.returncode == 1 and why in done.stderr, (flags, done)


@pytest.mark.parametrize("dockerfile, why", [
    ('FROM x\n# LABEL io.hass.version="1.2.3"\nLABEL io.hass.version=9.9.9\n', "differ"),     # round 2
    ('FROM x\nLABEL a="b" \\\n#   io.hass.version="1.2.3" \\\n    io.hass.version="9.9.9"\n', "differ"),
    ('FROM x\nRUN echo io.hass.version="1.2.3"\nLABEL io.hass.version="9.9.9"\n', "differ"),
    ('FROM x\nLABEL io.hass.version="1.2.3"\nLABEL io.hass.version="1.2.3"\n', "2 times"),
    ('FROM x\nLABEL io.hass.version="1.2.3" xio.hass.version="9"\n', "2 times"),
    ('FROM x\n# LABEL io.hass.version="1.2.3"\n', "0 times"),
])
def test_only_one_uncommented_label_instruction_sets_the_version(tmp_path, dockerfile, why):
    config, docker = _files(tmp_path, 'version: "1.2.3"\n', "1.2.3")
    Path(docker).write_text(dockerfile, encoding="utf-8")
    if why == "differ":
        assert "the versions differ" in versioncheck.check("1.2.3", config, docker)
    else:
        with pytest.raises(versioncheck.Bad, match=why):
            versioncheck.check("1.2.3", config, docker)
    Path(docker).write_text('FROM x\n# LABEL io.hass.version="9.9.9"\nlabel a="b" \\\n  io.hass.version="1.2.3"\n',
                            encoding="utf-8")
    assert versioncheck.check("1.2.3", config, docker) == 0
