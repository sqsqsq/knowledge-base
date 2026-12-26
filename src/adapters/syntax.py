"""Convert Python AST nodes to the same source facts as the JavaScript adapter."""
import ast
import json
import math
import sys


def parse(text):
    procedures, gaps = [], []
    lines = text.splitlines(keepends=True)

    def span(node):
        line = node.lineno
        column = len(lines[line - 1].encode("utf8")[:node.col_offset].decode("utf8")) + 1
        return dict(line=line, end=node.end_lineno, column=column)

    def source(node):
        return ast.get_source_segment(text, node) or ""

    def expr(node):
        raw = source(node)
        if isinstance(node, ast.Await):
            return expr(node.value)
        if isinstance(node, ast.Name):
            return dict(kind="name", text=raw)
        if isinstance(node, ast.Constant):
            value = node.value
            typed = (value is None or type(value) in (str, bool)
                     or type(value) is int and abs(value) <= 2**53 - 1
                     or type(value) is float and math.isfinite(value))
            return dict(kind="literal", text=raw, value=str(value), **({"scalar": value} if typed else {}))
        if isinstance(node, ast.Attribute):
            return dict(kind="member", text=raw, value=node.attr, parts=[expr(node.value)])
        if isinstance(node, ast.Subscript):
            return dict(kind="index", text=raw, parts=[expr(node.value), expr(node.slice)])
        if isinstance(node, ast.Compare) and len(node.ops) == 1:
            op = {ast.Eq: "==", ast.NotEq: "!="}.get(type(node.ops[0]), type(node.ops[0]).__name__)
            return dict(kind="binary", text=raw, op=op, parts=[expr(node.left), expr(node.comparators[0])])
        if isinstance(node, ast.BoolOp):
            return dict(kind="boolean", text=raw, parts=list(map(expr, node.values)))
        if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.Not):
            return dict(kind="boolean", text=raw, parts=[expr(node.operand)])
        if isinstance(node, ast.Dict):
            fields = {}
            for key, value in zip(node.keys, node.values):
                if isinstance(key, ast.Constant) and isinstance(key.value, str):
                    fields[key.value] = expr(value)
                else:
                    gaps.append(dict(**span(node), why="动态字段未解析"))
            return dict(kind="object", text=raw, fields=fields)
        if isinstance(node, ast.Call):
            fields = {arg.arg: expr(arg.value) for arg in node.keywords if arg.arg}
            if isinstance(node.func, ast.Name) and node.func.id == "dict" and not node.args:
                return dict(kind="object", text=raw, fields=fields)
            return dict(kind="call", text=raw, parts=[expr(node.func), *map(expr, node.args)], fields=fields)
        return dict(kind="unknown", text=raw)

    def statement(node):
        row = dict(**span(node), text=source(node))
        if isinstance(node, ast.Pass) or isinstance(node, ast.Expr) and isinstance(node.value, ast.Constant):
            return dict(**row, kind="empty")
        if isinstance(node, ast.If):
            return dict(**row, kind="if", value=expr(node.test),
                        yes=list(map(statement, node.body)), no=list(map(statement, node.orelse)))
        if isinstance(node, (ast.Return, ast.Raise)):
            value = node.value if isinstance(node, ast.Return) else node.exc
            return dict(**row, kind="return" if isinstance(node, ast.Return) else "raise",
                        value=expr(value) if value else None)
        if isinstance(node, ast.Assign):
            target = expr(node.targets[0]) if len(node.targets) == 1 else None
            return dict(**row, kind="assign", target=target, value=expr(node.value))
        if isinstance(node, ast.Expr):
            return dict(**row, kind="expression", value=expr(node.value))
        return dict(**row, kind="unknown")

    try:
        tree = ast.parse(text)
        for node in tree.body:
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                procedures.append(dict(**span(node), name=node.name,
                                       params=[param.arg for param in node.args.args],
                                       body=list(map(statement, node.body))))
            elif isinstance(node, (ast.Import, ast.ImportFrom)):
                continue
            elif isinstance(node, ast.Expr) and isinstance(node.value, ast.Constant):
                continue
            else:
                gaps.append(dict(**span(node), why="顶层语句未解析"))
    except SyntaxError as error:
        line = error.lineno or 1
        gaps.append(dict(line=line, end=line, column=error.offset or 1, why="Python 语法错误"))
    except (ValueError, RecursionError):
        gaps.append(dict(line=1, end=1, column=1, why="Python 语法超出解析范围"))
    return dict(procedures=procedures, gaps=gaps)


if __name__ == "__main__":
    files = json.loads(sys.stdin.buffer.read())
    sys.stdout.buffer.write(json.dumps([parse(text) for text in files], ensure_ascii=False).encode("utf8"))
