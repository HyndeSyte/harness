"""The harness controller.

A small deterministic program behind Cain on Discord that keeps the
ledger, and holds the only keys that can change anything. Models are
engines: they read what the controller hands them and return an answer
or a typed proposal. They never hold a credential.

Design of record: DESIGN-v1.4 (2026-10-05), option A, chosen after four
adversarial review rounds.
"""

import pathlib
import re


def _version(package: pathlib.Path) -> str:
    """The version line of the config.yaml that belongs to the package's layout, and no other: harness/config.yaml in
    a source tree, known by what it holds (the package's grandparent holds app/ and a config.yaml beside a
    Dockerfile), else beside the package's folder, as the image lays it out (the Dockerfile puts it there), whatever
    that folder is named. "unknown" when it is missing, can't be read or has no one valid version: the App runs on,
    and Keeper calls its report unreadable instead of believing a wrong number."""
    grand = package.parent.parent
    source = (grand / "app").is_dir() and (grand / "config.yaml").is_file() and (grand / "Dockerfile").is_file()
    config = (grand if source else package.parent) / "config.yaml"
    try:
        found = re.findall(r'^version: ?"?(\d+\.\d+\.\d+)"?$', config.read_text("utf-8"), re.M)
    except (OSError, ValueError):
        return "unknown"
    return found[0] if len(found) == 1 else "unknown"


__version__ = _version(pathlib.Path(__file__).resolve().parent)
