"""Build evidence for the synthetic modeling exercise. Parse only, never import the input."""
import ast
import hashlib
import json
from pathlib import Path

SOURCES = Path(__file__).resolve().parents[1] / "examples/modeling"


def collect(files):
    rows = []
    for name, source in files.items():
        for fn in ast.parse(source).body:
            if not isinstance(fn, ast.FunctionDef):
                continue
            bindings = {}
            guards = []

            def record(kind, **data):
                ref = f"F{len(rows)+1}"
                rows.append(dict(ref=ref, source=name, line=stmt.lineno, entry=fn.name,
                                 op=kind, code=ast.get_source_segment(source, stmt), **data))
                return ref

            for stmt in fn.body:
                if isinstance(stmt, ast.If):
                    test = stmt.test
                    if (isinstance(test, ast.Compare) and len(test.ops) == 1
                            and isinstance(test.ops[0], (ast.Eq, ast.NotEq))
                            and isinstance(test.comparators[0], ast.Constant)
                            and isinstance(test.left, ast.Attribute)
                            and isinstance(test.left.value, ast.Name) and test.left.value.id in bindings
                            and not stmt.orelse and len(stmt.body) == 1 and isinstance(stmt.body[0], ast.Return)
                            and isinstance(stmt.body[0].value, ast.Constant)):
                        guards.append(record("exit", read=bindings[test.left.value.id], test=ast.unparse(test),
                                             condition=dict(field=ast.unparse(test.left),
                                                            op="eq" if isinstance(test.ops[0], ast.Eq) else "ne",
                                                            value=test.comparators[0].value),
                                             result=stmt.body[0].value.value))
                        continue
                call = getattr(stmt, "value", None)
                if not isinstance(stmt, (ast.Expr, ast.Assign, ast.Return)) or not isinstance(call, ast.Call):
                    record("unknown")
                    break
                op = ast.unparse(call.func)
                if not (call.args and isinstance(call.args[0], ast.Constant)
                        and isinstance(call.args[0].value, str) and len(call.args) == 2):
                    record("unknown")
                    break
                resource, key = call.args[0].value, call.args[1]
                if op == "send" and isinstance(stmt, ast.Expr):
                    record("send", message=resource, exits=guards.copy())
                    continue
                if op not in ("store.create", "store.update", "store.get") or any(
                        kw.arg is None for kw in call.keywords):
                    record("unknown")
                    break
                if isinstance(stmt, ast.Assign) and (op != "store.get" or len(stmt.targets) != 1
                                                   or not isinstance(stmt.targets[0], ast.Name)):
                    record("unknown")
                    break
                link = {}
                if (isinstance(key, ast.Attribute) and isinstance(key.value, ast.Name)
                        and key.value.id in bindings and op == "store.get"):
                    link = dict(viaRead=bindings[key.value.id], viaField=key.attr)
                elif not isinstance(key, ast.Name):
                    record("unknown")
                    break
                ref = record(op.split(".")[1], resource=resource, key=ast.unparse(key),
                             fields=[kw.arg for kw in call.keywords], exits=guards.copy(), **link)
                if isinstance(stmt, ast.Assign):
                    bindings[stmt.targets[0].id] = ref
                if isinstance(stmt, ast.Return):
                    break
    serialized = json.dumps(files, ensure_ascii=False, sort_keys=True).encode()
    return dict(format=1, snapshot=hashlib.sha256(serialized).hexdigest()[:16], facts=rows)


def packaged_cases():
    files = {"fixture.py": (SOURCES / "fixture.py").read_text(encoding="utf8")}
    return {"base": collect(files),
            "more": collect({**files, "extra.py": (SOURCES / "extra.py").read_text(encoding="utf8")}),
            "probe": contrast()}


def contrast():
    # An independent conformance question, generated without running any source code.
    def variant(state):
        code = f"""def open_case(ref):
    record = store.get("agreement", ref)
    if record.state == "{state}":
        return "OPEN"
    send("request", ref)
"""
        return collect({"example.py": code})
    return dict(question="当前状态是 REUSABLE，两版是否都直接开通？",
                field="record.state", value="REUSABLE",
                variants=[variant("REUSABLE"), variant("SPECIAL")], expected=["OPEN", "send"])


if __name__ == "__main__":
    print(json.dumps(packaged_cases(), ensure_ascii=True))
