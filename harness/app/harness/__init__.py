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
    """The version line of config.yaml: beside the package's folder in the image (the Dockerfile puts it
    there), one folder up in a source tree. "unknown" when it can't be read: the App runs on, and Keeper
    calls its report unreadable instead of believing a wrong number."""
    for folder in (package.parent, package.parent.parent):
        try:
            found = re.findall(r'^version: ?"?(\d+\.\d+\.\d+)"?$', (folder / "config.yaml").read_text("utf-8"), re.M)
        except (OSError, ValueError):
            continue
        if len(found) == 1:
            return found[0]
    return "unknown"


__version__ = _version(pathlib.Path(__file__).resolve().parent)
