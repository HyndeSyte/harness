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
    """The version line of the config.yaml that belongs to the package's layout, and no other: beside the package's
    folder in the image (the Dockerfile puts it there), harness/config.yaml in a source tree (the package is in
    harness/app). "unknown" when it is missing, can't be read or has no one valid version: the App runs on, and
    Keeper calls its report unreadable instead of believing a wrong number."""
    source = package.parent.name == "app"
    config = (package.parent.parent if source else package.parent) / "config.yaml"
    try:
        found = re.findall(r'^version: ?"?(\d+\.\d+\.\d+)"?$', config.read_text("utf-8"), re.M)
    except (OSError, ValueError):
        return "unknown"
    return found[0] if len(found) == 1 else "unknown"


__version__ = _version(pathlib.Path(__file__).resolve().parent)
