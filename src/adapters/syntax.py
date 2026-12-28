"""Convert local Python syntax to source observations without importing the input."""
import ast
import json
import math
import sys


EXPRESSION_BYTES = 2048
MAX_PROGRAM_BYTES = 2 * 1024 * 1024
GAP_RESERVE = 512


class AnalysisLimit(Exception):
    def __init__(self, node, why):
        self.node = node
        self.why = why


def dump(value):
    return json.dumps(value, ensure_ascii=True, allow_nan=False, separators=(",", ":"))


def unknown_file(why, line=1, column=1):
    return dict(procedures=[], gaps=[dict(line=line, end=line, column=column, why=why)])


def parse(text):
    procedures, gaps = [], []
    # AST positions are UTF-8 byte offsets. Only encode and index the source once.
    text = text.replace("\r\n", "\n")
    if "\r" in text:
        return unknown_file("Python 原文含不支持的换行")
    raw = text.encode("utf8")
    lines = raw.split(b"\n")
    offsets, offset = [], 0
    for line in lines:
        offsets.append(offset)
        offset += len(line) + 1
    accounted = encoded = 0
    pending = None

    def span(node):
        prefix = lines[node.lineno - 1][:node.col_offset].decode("utf8")
        return dict(line=node.lineno, end=node.end_lineno, column=len(prefix.encode("utf-16-le")) // 2 + 1)

    def source(node):
        nonlocal accounted
        start = offsets[node.lineno - 1] + node.col_offset
        end = offsets[node.end_lineno - 1] + node.end_col_offset
        accounted += min(end - start, EXPRESSION_BYTES) + 64
        if accounted > MAX_PROGRAM_BYTES:
            raise AnalysisLimit(pending or node, "Python 单文件语法超出解析范围")
        if end - start <= EXPRESSION_BYTES:
            return raw[start:end].decode("utf8")

    def save(bucket, node, **row):
        nonlocal encoded
        size = len(dump(row)) + 1
        if encoded + size > MAX_PROGRAM_BYTES - GAP_RESERVE:
            raise AnalysisLimit(node, "Python 单文件语法事实超过分析范围")
        encoded += size
        bucket.append(row)

    def expr(node):
        content = source(node)
        if content is None:
            return dict(kind="unknown", text="表达式超过分析长度")
        if isinstance(node, ast.Await):
            return expr(node.value)
        if isinstance(node, ast.Name):
            return dict(kind="name", text=content)
        if isinstance(node, ast.Constant):
            value = node.value
            typed = (value is None or type(value) in (str, bool)
                     or type(value) is int and abs(value) <= 2**53 - 1
                     or type(value) is float and math.isfinite(value))
            return dict(kind="literal", text=content, value=str(value), **({"scalar": value} if typed else {}))
        if isinstance(node, ast.Attribute):
            return dict(kind="member", text=content, value=node.attr, parts=[expr(node.value)], at=span(node))
        if isinstance(node, ast.Subscript):
            return dict(kind="index", text=content, parts=[expr(node.value), expr(node.slice)], at=span(node))
        if isinstance(node, ast.Compare) and len(node.ops) == 1:
            op = {ast.Eq: "==", ast.NotEq: "!="}.get(type(node.ops[0]), type(node.ops[0]).__name__)
            return dict(kind="binary", text=content, op=op, parts=[expr(node.left), expr(node.comparators[0])])
        if isinstance(node, ast.BinOp):
            return dict(kind="binary", text=content, op=type(node.op).__name__, parts=[expr(node.left), expr(node.right)])
        if isinstance(node, ast.BoolOp):
            return dict(kind="boolean", text=content, op="and" if isinstance(node.op, ast.And) else "or",
                        parts=list(map(expr, node.values)))
        if isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.Not):
            return dict(kind="boolean", text=content, op="not", parts=[expr(node.operand)])
        if isinstance(node, ast.IfExp):
            return dict(kind="conditional", text=content, parts=list(map(expr, (node.test, node.body, node.orelse))))
        if isinstance(node, ast.Lambda):
            return dict(kind="function", text="lambda")
        if isinstance(node, (ast.List, ast.Tuple, ast.Set)):
            return dict(kind="collection", text=content, parts=list(map(expr, node.elts)))
        if isinstance(node, ast.Dict):
            fields, extra = {}, []
            for key, value in zip(node.keys, node.values):
                if isinstance(key, ast.Constant) and isinstance(key.value, str):
                    fields[key.value] = expr(value)
                else:
                    extra.extend(expr(part) for part in (key, value) if part is not None)
            if extra:
                return dict(kind="unknown", text=content, parts=[*fields.values(), *extra])
            return dict(kind="object", text=content, fields=fields)
        if isinstance(node, ast.Call):
            args = list(map(expr, node.args))
            fields = {arg.arg: expr(arg.value) for arg in node.keywords if arg.arg}
            unpacked = [expr(arg.value) for arg in node.keywords if not arg.arg]
            if isinstance(node.func, ast.Name) and node.func.id == "dict" and not args and not unpacked:
                return dict(kind="object", text=content, fields=fields)
            if unpacked:
                args.append(dict(kind="unknown", text="动态参数未解析", parts=unpacked))
            return dict(kind="call", text=content, parts=[expr(node.func), *args], fields=fields, at=span(node))
        # Within unsupported expressions these children are still directly visible.
        # Comprehensions and generators require their own execution scope and order.
        parts = [] if isinstance(node, (ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp)) else [
            expr(child) for child in ast.iter_child_nodes(node) if isinstance(child, ast.expr)]
        return dict(kind="unknown", text=content, parts=parts)

    functions = (ast.FunctionDef, ast.AsyncFunctionDef)
    def block(nodes):
        return list(map(statement, nodes))

    def handler(node):
        at = dict(**span(node), text="except")
        body = block(node.body)
        if not node.type:
            return body
        check = expr(node.type)
        return [dict(**at, kind="if", value=dict(kind="unknown", text="except " + check["text"], parts=[check]), yes=body)]

    def statement(node):
        row = dict(**span(node), text=source(node) or "语句超过分析长度")
        if isinstance(node, (ast.Pass, ast.Import, ast.ImportFrom, *functions, ast.ClassDef)):
            return dict(**row, kind="empty")
        if isinstance(node, ast.If):
            return dict(**row, kind="if", value=expr(node.test), yes=block(node.body), no=block(node.orelse))
        if isinstance(node, (ast.While, ast.For, ast.AsyncFor)):
            check = isinstance(node, ast.While)
            return dict(**row, kind="loop" if check else "iterate", value=expr(node.test if check else node.iter),
                        target=None if check else expr(node.target), yes=block(node.body), no=block(node.orelse))
        if isinstance(node, (ast.Try, getattr(ast, "TryStar", ast.Try))):
            return dict(**row, kind="region",
                        catches=[span(h) for h in node.handlers],
                        regions=[block(node.body), *(handler(h) for h in node.handlers),
                                 block(node.orelse), block(node.finalbody)])
        if isinstance(node, (ast.With, ast.AsyncWith)):
            context = [expr(item.context_expr) for item in node.items]
            return dict(**row, kind="region", value=dict(kind="unknown", text="上下文管理", parts=context),
                        regions=[block(node.body)])
        if isinstance(node, (ast.Return, ast.Raise)):
            value = node.value if isinstance(node, ast.Return) else node.exc
            if isinstance(node, ast.Raise) and node.cause:
                cause = expr(node.cause)
                raised = expr(value)
                return dict(**row, kind="raise",
                            value=dict(kind="unknown", text=raised["text"] + " from " + cause["text"],
                                       parts=[raised, cause]))
            return dict(**row, kind="return" if isinstance(node, ast.Return) else "raise",
                        value=expr(value) if value else None)
        if isinstance(node, (ast.Continue, ast.Break)):
            return dict(**row, kind="continue" if isinstance(node, ast.Continue) else "break")
        if isinstance(node, (ast.Assign, ast.AnnAssign, ast.AugAssign)):
            target = node.targets[0] if isinstance(node, ast.Assign) and len(node.targets) == 1 else getattr(node, "target", None)
            value = expr(node.value) if node.value else None
            if isinstance(node, ast.AugAssign):
                value = dict(kind="unknown", text=row["text"], parts=[expr(node.target), value])
            return dict(**row, kind="assign", target=expr(target) if target else None, value=value)
        if isinstance(node, ast.Expr):
            return dict(**row, kind="empty") if isinstance(node.value, ast.Constant) else dict(
                **row, kind="expression", value=expr(node.value))
        return dict(**row, kind="unknown")

    def qualify(scope, name):
        return f"{scope}.{name}" if scope else name

    def parameter_defaults(node, name):
        for value in [*node.args.defaults, *node.args.kw_defaults]:
            if value is not None and not isinstance(value, ast.Constant):
                save(gaps, value, **span(value), why="参数默认值的求值与调用未解析", affects=name)

    def discover(node, scope="", in_class=False):
        nonlocal pending
        if isinstance(node, (ast.ClassDef, *functions, ast.Lambda)):
            role = "方法" if in_class else "函数"
            if isinstance(node, ast.Lambda):
                at = span(node)
                name = qualify(scope, f"<匿名@{at['line']}:{at['column']}>")
                pending = node
                save(procedures, node, **at, name=name, role="回调", params=parameters(node),
                     body=[dict(**span(node.body), kind="return", text=source(node.body) or "", value=expr(node.body))])
                pending = None
                parameter_defaults(node, name)
            else:
                name = qualify(scope, node.name)
                if isinstance(node, functions):
                    pending = node
                    save(procedures, node, **span(node), name=name, role=role, params=parameters(node), body=block(node.body),
                         positional=[arg.arg for arg in [*node.args.posonlyargs, *node.args.args]],
                         keywords=[arg.arg for arg in [*node.args.args, *node.args.kwonlyargs]])
                    pending = None
                    parameter_defaults(node, name)
                elif node.bases or node.keywords:
                    save(gaps, node, **span(node), why="类继承或装配待核", affects=name)
                for decorator in node.decorator_list:
                    save(gaps, decorator, **span(decorator), why="装饰器绑定待核", affects=name)
                    discover(decorator, scope)
                for child in node.body:
                    if isinstance(node, ast.ClassDef) and not isinstance(child, (ast.ClassDef, *functions)) and (
                            not isinstance(child, ast.Pass) and not (
                                isinstance(child, ast.Expr) and isinstance(child.value, ast.Constant))):
                        save(gaps, child, **span(child), why="类体初始化待核", affects=name)
                        declaration(child, name)
                    discover(child, name, isinstance(node, ast.ClassDef))
                return
            discover(node.body, name)
            return
        for child in ast.iter_child_nodes(node):
            discover(child, scope, in_class)

    def parameters(node):
        args = node.args
        return [arg.arg for arg in [*args.posonlyargs, *args.args, args.vararg, *args.kwonlyargs, args.kwarg] if arg]

    declarations = []

    def declaration(node, owner):
        if isinstance(node, ast.Assign) and len(node.targets) == 1:
            target = node.targets[0]
        elif isinstance(node, ast.AnnAssign):
            target = node.target
        else:
            return
        if not isinstance(target, ast.Name) or node.value is None or node.end_lineno - node.lineno > 12:
            return
        values = [node.value]
        if isinstance(node.value, ast.Call):
            values.extend(node.value.args)
            values.extend(arg.value for arg in node.value.keywords)
        mentions = []
        for value in values[:12]:
            name = value.value if isinstance(value, ast.Constant) else value.id if isinstance(value, ast.Name) else None
            if isinstance(name, str) and len(name) <= 96 and all(part.isidentifier() for part in name.split(".")):
                mentions.append(name)
        save(declarations, node, **span(node), owner=owner, name=target.id, mentions=mentions)

    tree = ast.parse(text)
    try:
        for node in tree.body:
            if not isinstance(node, (ast.ClassDef, *functions, ast.Import, ast.ImportFrom)) and not (
                    isinstance(node, ast.Expr) and isinstance(node.value, ast.Constant)):
                save(gaps, node, **span(node), why="顶层语句未解析")
                declaration(node, "")
            discover(node)
    except (AnalysisLimit, RecursionError) as limit:
        failed = limit.node if isinstance(limit, AnalysisLimit) else pending or node
        why = limit.why if isinstance(limit, AnalysisLimit) else "Python 单文件语法超出解析范围"
        at = span(failed)
        at["end"] = tree.body[-1].end_lineno
        gaps.append(dict(**at, why=why + "，剩余原文待查"))
    return dict(procedures=procedures, gaps=gaps, declarations=declarations)


def encode_file(text):
    try:
        return dump(parse(text))
    except SyntaxError as error:
        gap = unknown_file("Python 语法错误", error.lineno or 1, max(1, error.offset or 1))
    except (TypeError, ValueError, RecursionError, OverflowError):
        gap = unknown_file("Python 单文件语法超出解析范围")
    return dump(gap)


if __name__ == "__main__":
    files = json.loads(sys.stdin.buffer.read())
    output = sys.stdout.buffer
    output.write(b"[")
    for index, text in enumerate(files):
        if index:
            output.write(b",")
        output.write(encode_file(text).encode("ascii"))
    output.write(b"]")
