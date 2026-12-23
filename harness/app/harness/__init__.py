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
    """The version in this layout's own config.yaml, or "unknown": never another folder's. The image is marked by
    the BUILD_ID its Dockerfile writes beside the package's folder, and its config.yaml is there too, whatever lies
    above; the source tree is harness/app/harness, and its config.yaml is harness/'s. The marker, not where a
    config.yaml happens to be, decides, so a missing one is never made up for by a neighbour's."""
    if (package.parent / "BUILD_ID").exists():
        config = package.parent / "config.yaml"
    elif package.parts[-3:] == ("harness", "app", "harness"):
        config = package.parents[1] / "config.yaml"
    else:
        return "unknown"
    try:
        found = re.findall(r'^version: ?"?(\d+\.\d+\.\d+)"?$', config.read_text("utf-8"), re.M)
    except (OSError, ValueError):
        return "unknown"
    return found[0] if len(found) == 1 else "unknown"


__version__ = _version(pathlib.Path(__file__).resolve().parent)
