"""One contract, held on both sides: the App's codes for turning a press from his site away for its device (site_press.py)
are the ones Cain's link knows (link/site.ts), and none of them can be taken for another word a press may answer with."""
import re
from pathlib import Path

from harness import site_press

ROOT = Path(__file__).resolve().parents[1]


def test_the_codes_are_the_same_on_both_sides_and_like_no_other_word():
    ours = {v[0] for v in vars(site_press).values()
            if isinstance(v, tuple) and len(v) == 2 and all(isinstance(x, str) for x in v) and " " in v[1]}
    text = (ROOT / "cain/rootfs/opt/cain/link/site.ts").read_text(encoding="utf-8")
    theirs = set(re.findall(r'(\w+): "', re.search(r"PRESS_WHYS: Record<string, string> = \{(.*?)\};", text, re.S)[1]))
    assert ours == theirs == {"device_unknown", "device_removed", "device_thumbs_up", "device_paused", "device_unread"}
    # "paused", "unread" and "removed" mean other things elsewhere, so each code says it is about the device.
    assert all(code.startswith("device_") for code in ours)
