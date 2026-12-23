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
    """The version in this layout's own config.yaml, or "unknown": never another folder's. The source tree alone holds
    SOURCE_TREE beside the package, which says the config.yaml is one folder up. Anywhere else, the image included,
    it is the one beside the package's folder (the Dockerfile leaves it there), or none: nothing above is looked at,
    whatever the folders are named or happen to hold."""
    beside = package.parent
    config = (beside.parent if (beside / "SOURCE_TREE").is_file() else beside) / "config.yaml"
    try:
        found = re.findall(r'^version: ?"?(\d+\.\d+\.\d+)"?$', config.read_text("utf-8"), re.M)
    except (OSError, ValueError):
        return "unknown"
    return found[0] if len(found) == 1 else "unknown"


__version__ = _version(pathlib.Path(__file__).resolve().parent)
