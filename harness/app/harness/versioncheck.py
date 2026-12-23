"""The version in config.yaml, read strictly, and the image build's check that it is the one version everywhere.

The image installs nothing, so there is no YAML library in it: this reads config.yaml's top level as YAML does and
refuses what YAML would refuse or read another way. Each top-level line is `key:` or `key: value` (a key of letters,
digits and _); a key twice is refused, as is anything else at the top level (`version:1.2.3` is one scalar, not a
key). Indented lines belong to the key above, and none may follow `version` (YAML would join it to the value).
`version` must be exactly "X.Y.Z", quoted or not, with nothing after it but a comment after white space
(`1.2.3#draft` is one string to YAML). The tests hold this to PyYAML on the real config.yaml and on what it refuses.

The Dockerfile's label is read from its LABEL instructions only, comment lines dropped and continued lines joined as
Docker does: exactly one io.hass.version assignment, quoted.
"""
from __future__ import annotations

import re

_KEY = re.compile(r"([A-Za-z_][A-Za-z0-9_]*):(?:[ ](.*))?")
_VERSION = re.compile(r'(?:"(\d+\.\d+\.\d+)"|(\d+\.\d+\.\d+))(?:[ ]+#.*)?')
_LABEL = re.compile(r'(?<!\S)io\.hass\.version="([^"\\]*)"(?!\S)')


class Bad(ValueError):
    """config.yaml or the Dockerfile can't be read as one clear version."""


def top_level(text: str) -> dict[str, str]:
    """config.yaml's top-level keys, each with the rest of its line. Raises Bad for what YAML wouldn't read so."""
    keys: dict[str, str] = {}
    last = None
    for n, line in enumerate(text.split("\n"), 1):
        if line.startswith(" ") and line.strip() and last == "version":
            raise Bad(f"config.yaml's version goes on to line {n}: {line[:60]!r}")
        if line.strip() == "" or line.startswith("#") or line.startswith(" "):
            continue
        found = _KEY.fullmatch(line.rstrip(" "))
        if not found:
            raise Bad(f"config.yaml line {n} is not a top-level key: {line[:60]!r}")
        if found.group(1) in keys:
            raise Bad(f"config.yaml has {found.group(1)!r} twice (line {n})")
        keys[found.group(1)] = (found.group(2) or "").strip(" ")
        last = found.group(1)
    return keys


def version(text: str) -> str:
    """The one top-level version in config.yaml's text. Raises Bad if there isn't exactly one clear X.Y.Z."""
    keys = top_level(text)
    if "version" not in keys:
        raise Bad("config.yaml has no version")
    found = _VERSION.fullmatch(keys["version"])
    if not found:
        raise Bad(f"config.yaml's version is not \"X.Y.Z\": {keys['version'][:40]!r}")
    return found.group(1) or found.group(2)


def labels(dockerfile: str) -> list[str]:
    """The io.hass.version labels of the Dockerfile's uncommented LABEL instructions. Raises Bad unless the key is
    set exactly once there."""
    instructions, current = [], ""
    for line in dockerfile.split("\n"):
        if line.lstrip().startswith("#"):
            continue                                         # a comment, even inside a continued instruction
        if line.rstrip().endswith("\\"):
            current += line.rstrip()[:-1] + " "
            continue
        instructions.append(current + line)
        current = ""
    said = " ".join(i for i in [*instructions, current] if re.match(r"\s*LABEL\s", i, re.I))
    if said.count("io.hass.version") != 1:
        raise Bad(f"the Dockerfile sets io.hass.version {said.count('io.hass.version')} times, not once")
    return _LABEL.findall(said)


def check(imported: str, config: str, dockerfile: str) -> int | str:
    """For the image build: 0 when config.yaml's version, the package's imported version and the Dockerfile's label
    are one and the same, else why not (sys.exit prints it and fails the build). A file that can't be read, or a
    config.yaml that doesn't read as one version, raises: that fails the build too. No assert: python -O drops those."""
    with open(config, encoding="utf-8") as f:
        mine = version(f.read())
    with open(dockerfile, encoding="utf-8") as f:
        said = labels(f.read())
    if said != [mine] or imported != mine:
        return f"the versions differ: config.yaml {mine}, imported {imported}, Dockerfile labels {said}"
    return 0
