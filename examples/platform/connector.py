"""Synthetic replacement client. Uses the approved example handbook only, never real company data."""
import hashlib
import json
import sys
from pathlib import Path

# The exercise maps a native section to a public knowledge ID and reference.
SECTIONS = {"delivery": 2, "eligibility": 1}
PATH = ["delivery", "self-service", "eligibility"]
HANDBOOK = Path(__file__).with_name("handbook.md").read_text(encoding="utf8")
# This fixture owns its complete data. A real connector must use a verified platform revision.
DATA = json.dumps([HANDBOOK, SECTIONS, PATH], ensure_ascii=False, sort_keys=True)
VERSION = "office-" + hashlib.sha256(DATA.encode("utf8")).hexdigest()


def record(key):
    number = SECTIONS[key]
    header = f"现行条款 {number}　"
    text = next(row[len(header):] for row in HANDBOOK.splitlines() if row.startswith(header))
    return dict(object=key, content=text, evidence=[dict(
        ref=f"section/{number}", locator=f"设备交付办法 · 第 {number} 条", supports=text
    )])


def reply(q):
    base = dict(providerV=1, requestId=q["requestId"], target=q["target"], op=q["op"])
    # Static scope is just a test substitute for a platform permission check at each call.
    if q["target"] != "office":
        return dict(base, status="denied")
    if q["providerV"] != 1:
        return dict(base, status="unsupported")
    if q["snapshot"] not in (None, VERSION):
        return dict(base, status="version_mismatch")
    rows = []
    if q["op"] == "search":
        if "自助柜" in q["question"]:
            rows.append(record("delivery"))
    elif q["op"] == "related" and q["snapshot"] == VERSION:
        if PATH[0] in q["objects"]:
            rows.append(dict(record(PATH[-1]), via=PATH))
    elif q["op"] == "read" and q["snapshot"] == VERSION:
        for key, number in SECTIONS.items():
            if q["ref"] == f"section/{number}":
                rows.append(record(key))
    else:
        return dict(base, status="unsupported")
    return dict(base, status="ok" if rows else "no_match", snapshot=VERSION, items=rows, gaps=[])


sys.stdout.buffer.write(json.dumps(reply(json.load(sys.stdin.buffer)), ensure_ascii=False).encode("utf8"))
