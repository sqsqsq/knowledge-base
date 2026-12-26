"""Exercise a separate site installation against an unmodified read-only ZIP. Offline by default."""
from pathlib import Path
import argparse
import json
import shutil
import subprocess
import sys
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
SITE = ROOT / "examples/platform"
QUERY = dict(v=1, op="context", requestId="suite-01", target="office", question="改用自助柜")


def request(entry, cwd, payload, code=0):
    proc = subprocess.run(["node", str(entry)], cwd=cwd, timeout=12, capture_output=True,
                          input=json.dumps(payload, ensure_ascii=False).encode("utf8"))
    assert proc.returncode == code, (proc.returncode, proc.stderr.decode("utf8", "replace")[:160])
    r = json.loads(proc.stdout)
    assert (r["v"], r["target"], r["requestId"]) == (1, payload["target"], payload["requestId"])
    return r


def verify_reference(call):
    linked = call(QUERY)
    assert linked["status"] == "ok" and linked["snapshot"] and not linked["gaps"]
    related = next(x for x in linked["items"] if x["object"] == "eligibility")
    assert related["via"] == ["delivery", "self-service", "eligibility"]
    assert "资格" in related["content"] and "资格" not in QUERY["question"]
    ref = related["evidence"][0]["ref"]
    follow = dict(v=1, target=QUERY["target"], op="evidence", requestId="suite-02",
                  snapshot=linked["snapshot"], ref=ref)
    page = call(follow)
    assert page["status"] == "ok" and page["snapshot"] == linked["snapshot"]
    assert any(r["ref"] == ref for x in page["items"] for r in x["evidence"])
    assert call(dict(follow, snapshot="absent-snapshot"), 4)["status"] == "version_mismatch"
    assert call(dict(follow, target="forbidden"), 3)["status"] == "denied"
    return linked, follow


def exercise(root, archive, demo):
    site, caller = root / "组合 A", root / "套件 B"
    site.mkdir()
    caller.mkdir()
    upstream = site / "upstream"
    with zipfile.ZipFile(archive) as bundle:
        bundle.extractall(upstream)
    entry = site / "kb-access.mjs"
    shutil.copyfile(SITE / entry.name, entry)
    shutil.copyfile(ROOT / "examples/office/inputs/handbook.md", site / "handbook.md")
    connector = site / "connector.py"

    def call(payload, code=0):
        return request(entry, caller, payload, code)

    # Swap only the synthetic client. An actual rollout selects a tested installation as a whole.
    shutil.copyfile(SITE / "search-only.py", connector)
    preview = call(QUERY)
    assert preview["status"] == "partial" and preview["snapshot"] is None and preview["gaps"]
    assert len(preview["items"]) == 1 and not preview["items"][0]["evidence"]
    shutil.copyfile(SITE / "connector.py", connector)
    linked, follow = verify_reference(call)
    assert call(dict(QUERY, target="sample-k"), 3)["status"] == "denied"
    assert call(dict(QUERY, op="publish"), 2)["status"] == "invalid_request"
    assert call(dict(QUERY, question="不存在的词"))["status"] == "no_match"
    with (site / "handbook.md").open("a", encoding="utf8") as f:
        f.write("\n演练中修订了知识。\n")
    assert call(follow, 4)["status"] == "version_mismatch"
    assert call(QUERY)["snapshot"] != linked["snapshot"]
    shutil.copyfile(SITE / "search-only.py", connector)
    rollback = call(QUERY)
    assert rollback == preview
    assert call(follow, 5)["status"] == "unavailable"
    connector.rename(site / "disabled.py")
    assert call(QUERY, 5)["status"] == "unavailable"
    assert not list(caller.iterdir()) and entry.read_bytes() == (SITE / entry.name).read_bytes()
    with zipfile.ZipFile(archive) as bundle:
        assert {p.relative_to(upstream).as_posix(): p.read_bytes() for p in upstream.rglob("*") if p.is_file()} == {
            f: bundle.read(f) for f in bundle.namelist()
        }
    if demo:
        for label, value in [("原连接器", preview), ("替换后", linked), ("回退后", rollback)]:
            print(label, json.dumps(value, ensure_ascii=False))
    print("PASS: same request and upstream ZIP, Python connector swap, evidence, denial, version mismatch, rollback, missing provider.")


if __name__ == "__main__":
    cli = argparse.ArgumentParser()
    cli.add_argument("--demo", action="store_true")
    source = cli.add_mutually_exclusive_group()
    source.add_argument("--archive", type=Path, help="locally built KB read-only example ZIP")
    source.add_argument("--fixture-entry", type=Path, help="trusted local Node entry for the isolated office fixture only")
    args = cli.parse_args()
    with tempfile.TemporaryDirectory(prefix="kb-site-") as name:
        folder = Path(name)
        if args.fixture_entry:
            verify_reference(lambda payload, code=0: request(args.fixture_entry.resolve(), folder, payload, code))
            print("PASS: installed office fixture, related item, evidence, denial and version mismatch.")
            sys.exit(0)
        if not args.archive:
            subprocess.run([sys.executable, "-B", str(ROOT / "scripts/package-examples.py"), "--out", str(folder)],
                           check=True, timeout=20)
        exercise(folder, args.archive or folder / "KB-只读接入体验包.zip", args.demo)
