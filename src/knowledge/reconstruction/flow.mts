import type { Expression, Procedure, Program, Statement, Span } from './model.mjs';
import type { Document, Row } from './inventory.mjs';

type Path = {
  entry: string; when: [string, boolean][]; did: string[];
  writes: { owner: string; value?: string }[]; sends: string[]; calls: string[];
  reads: string[]; received?: Row; payload?: string; bindings: Map<string, Row>; incomplete?: boolean;
  controlUnknown?: boolean;
};

function nodes(expression?: Expression): Expression[] {
  if (!expression) return [];
  return [expression, ...(expression.parts ?? []).flatMap(nodes), ...Object.values(expression.fields ?? {}).flatMap(nodes)];
}

function label(expression?: Expression) {
  return expression?.kind === 'literal' ? expression.value! : expression?.text ?? '';
}

function payloadName(steps: Statement[], params: string[]) {
  const inputs = new Set<string>();
  function inspect(value: Expression | undefined) {
    if (!value) return;
    if (value.kind === 'binary' || value.kind === 'boolean') value.parts?.forEach(inspect);
    const first = value.parts?.[0];
    const source = value.kind === 'index' ? first
      : value.kind === 'call' && first?.value === 'get' && value.parts?.[1]?.kind === 'literal'
        ? first.parts?.[0] : undefined;
    if (source?.kind === 'name' && params.includes(source.text)) inputs.add(source.text);
  }
  function visit(nodes: Statement[]) {
    for (const step of nodes) {
      inspect(step.value);
      if (step.target?.kind === 'index') inspect(step.target.parts?.[1]);
      visit(step.yes ?? []);
      visit(step.no ?? []);
    }
  }
  visit(steps);
  return inputs.size === 1 ? [...inputs][0] : undefined;
}

function message(name: string) {
  const match = /^(.*)\.(v\d+)$/.exec(name);
  return { name: match?.[1] ?? name, version: match?.[2] };
}

function correlation(keys: string[]) {
  return keys.filter(key => /(?:Id|ID|Key|_id|_key)$/.test(key));
}

export function code(doc: Document, program: Program) {
  for (const gap of program.gaps) doc.gap(gap, gap.why);
  const states = new Map<string, Row>();
  const procedures = new Set(program.procedures.map(proc => proc.name));

  function state(at: Span, path: Path, owner: string, value: string | undefined, effect: string) {
    const stateKey = doc.origin + '/' + owner;
    let row = states.get(stateKey);
    const event = doc.row('event', at, {
      name: path.entry, entry: path.entry, on: owner, effect, conditions: path.when.map(([id, yes]) => id + ':' + yes),
      when: path.when, readsBeforeWrite: effect === 'write' ? path.reads.includes(owner) : undefined,
    });
    if (!row) {
      row = doc.row('state', at, { owner, values: ['NONE'], evidence: [] });
      states.set(stateKey, row);
    }
    if (value !== undefined && !row.values!.includes(value)) row.values!.push(value);
    row.evidence.push(...event.evidence);
    if (effect === 'read') path.reads.push(owner);
  }

  function unresolvedAssignment(at: Span, path: Path, text: string, why: string) {
    doc.fact(at, path.entry, 'unresolved_assignment', text, path.when);
    doc.gap(at, why, path.entry);
    path.incomplete = true;
  }

  function inspect(at: Span, path: Path, value?: Expression, result?: string) {
    const expressions = nodes(value);
    const assignment = expressions.find(expr => expr.kind === 'binary' && expr.op === '=');
    if (assignment) unresolvedAssignment(at, path, assignment.text, '表达式内的赋值未解析');
    const compared = new Map<Expression, string>();
    for (const expr of expressions) {
      if (expr.kind === 'binary' && ['==', '!=', '===', '!=='].includes(expr.op!)) {
        const [left, right] = expr.parts!;
        if (left && right?.kind === 'literal') compared.set(left, right.value!);
        if (right && left?.kind === 'literal') compared.set(right, left.value!);
      }
    }
    for (const expr of expressions) {
      if (expr.kind === 'unknown') {
        doc.gap(at, '表达式未解析，可能有未见调用或效果', path.entry);
        path.incomplete = true;
      }
      const accessor = expr.kind === 'call' && expr.parts?.[0]?.value === 'get' ? expr.parts[0] : undefined;
      if (path.received && path.payload && (expr.parts?.[0]?.text === path.payload || accessor?.parts?.[0]?.text === path.payload)) {
        const key = accessor ? expr.parts?.[1]?.value : expr.kind === 'member' && expr.value !== 'get'
          ? expr.value : expr.kind === 'index' ? expr.parts?.[1]?.value : undefined;
        if (key && key !== 'type' && !path.received.keys!.includes(key)) {
          path.received.keys!.push(key);
          path.received.correlation = correlation(path.received.keys!);
          path.received.evidence.push(...doc.fact(at, path.entry, 'payload', expr.text, path.when).evidence);
        }
      }
      if (expr.kind !== 'call') continue;
      const [callee, arg, payload] = expr.parts!;
      if (!callee) continue;
      const method = callee.parts?.[0];
      if (callee.value === 'get' && method && method.text === path.payload) continue;
      if (callee.value === 'get' && method && (compared.has(expr) || states.has(doc.origin + '/' + method.text))) {
        state(at, path, method.text, compared.get(expr), 'read');
        continue;
      }
      const fields = arg?.fields ?? expr.fields;
      const type = fields?.type;
      if (type?.kind === 'literal') {
        path.sends.push(type.value!);
        const keys = Object.keys(fields!).filter(key => key !== 'type');
        const sent = doc.row('message', at, { ...message(type.value!), entry: path.entry, way: '发送',
          keys, correlation: correlation(keys), when: path.when, effect: expr.text });
        if (path.received) {
          const passed = correlation(keys).filter(key => fields?.[key]?.text === path.payload + '.' + key);
          path.received.reply = { message: type.value!, keys: passed };
          path.received.evidence.push(...sent.evidence);
        }
      } else if (arg?.kind === 'literal' || procedures.has(callee.text)) {
        const called = arg?.kind === 'literal' ? arg.value! : callee.text;
        path.calls.push(called);
        const parameters = payload?.fields ?? expr.fields ?? {};
        const flow = Object.entries(parameters).map(([key, expr]) => key + ' ← ' + expr.text);
        const use = doc.row('use', at, { entry: path.entry, uses: called, result: result ?? '未见后续使用',
          plan: '待核', keys: Object.keys(parameters), flows: flow, when: path.when, effect: expr.text });
        for (const [name, field] of Object.entries(parameters)) {
          for (const [variable, previous] of path.bindings) {
            if (field.text === variable || field.text.startsWith(variable + '.')) {
              previous.result += ' → ' + field.text + ' → ' + called + '.' + name;
              previous.evidence.push(...use.evidence);
            }
          }
        }
        if (result) path.bindings.set(result, use);
      } else {
        doc.gap(at, '调用或动态目标未解析', path.entry);
        path.incomplete = true;
      }
      path.did.push(expr.text);
      doc.fact(at, path.entry, 'call', expr.text, path.when);
    }
  }

  function exit(at: Span, path: Path, value: string, op: string, output?: Expression) {
    doc.row('exit', at, { entry: path.entry, returns: value, returnKind: output?.kind, output: op === 'return' ? output : undefined, did: [...path.did], when: path.when,
      effects: { writes: [...path.writes], sends: [...path.sends], calls: [...path.calls], incomplete: path.incomplete } });
    doc.fact(at, path.entry, op, value, path.when);
  }

  function procedure(proc: Procedure) {
    doc.origin = proc.line + ':' + proc.column;
    const start = { ...proc, end: proc.line };
    doc.row('entry', start, { name: proc.name, how: '函数', entry: proc.name, parameters: proc.params });
    const clauses = [...proc.body];
    for (const statement of clauses) {
      if (statement.no?.length === 1 && statement.no[0]?.kind === 'if') clauses.push(statement.no[0]);
    }
    const dispatch = clauses.filter(node => node.kind === 'if' && node.value?.op === '==' &&
      node.value.parts?.[0]?.kind === 'name' && node.value.parts?.[1]?.kind === 'literal');
    const selector = dispatch.length > 1 ? dispatch[0]?.value?.parts?.[0]?.text : undefined;
    function walk(body: Statement[], incoming: Path[], top = false): Path[] {
      let paths = incoming;
      for (const step of body) {
        const next: Path[] = [];
        for (const path of paths) {
          const value = step.value;
          if (step.kind === 'if' && value) {
            const at = { ...step, end: step.line };
            const guard = doc.fact(at, path.entry, 'guard', value.text, path.when);
            guard.test = value.text;
            guard.predicate = value;
            inspect(at, path, value);
            const branch = (yes: boolean): Path => ({ ...path, when: [...path.when, [guard.id, yes]],
              did: [...path.did], reads: [...path.reads], writes: [...path.writes], sends: [...path.sends],
              calls: [...path.calls],
              bindings: new Map(path.bindings) });
            const yes = branch(true);
            const no = branch(false);
            const left = value.parts?.[0];
            const right = value.parts?.[1];
            if (top && selector && selector === left?.text && value.op === '==' && right?.kind === 'literal') {
              yes.entry = proc.name + '/' + right.value;
              doc.row('entry', at, { name: right.value, entry: yes.entry, how: '分派', when: yes.when });
            }
            if (right?.kind === 'literal' && (left?.value === 'type' || /\.v\d+$/.test(right.value!))) {
              const receiver = ['!=', '!=='].includes(value.op!) ? no : yes;
              receiver.payload = left?.value === 'type' ? left.parts?.[0]?.text
                : payloadName(receiver === yes ? step.yes ?? [] : step.no ?? [], proc.params);
              receiver.received = doc.row('message', at, {
                ...message(right.value!), entry: receiver.entry, keys: [], correlation: [], way: '接收', when: receiver.when,
              });
              if (!receiver.payload) doc.gap(at, '接收载荷来源未知', receiver.entry);
            }
            next.push(...walk(step.yes ?? [], [yes]), ...walk(step.no ?? [], [no],
              top && step.no?.length === 1 && step.no[0]?.kind === 'if'));
            continue;
          }
          if (step.kind === 'empty') {
            next.push(path);
            continue;
          }
          const target = step.target;
          const previous = target?.kind === 'name' ? path.bindings.get(target.text) : undefined;
          if (step.kind !== 'raise') inspect(step, path, value, step.kind === 'return' ? '直接返回' : target?.text);
          if (target?.kind === 'name' && previous === path.bindings.get(target.text)) path.bindings.delete(target.text);
          if (target?.kind === 'index') inspect(step, path, target.parts?.[1]);
          if (step.kind === 'return' || step.kind === 'raise') {
            exit(step, path, value ? label(value) : '无返回值', step.kind, value);
            continue;
          }
          if (step.kind === 'assign') {
            const owner = target?.parts?.[0];
            if (target?.kind === 'name') {
              const fact = doc.fact(step, path.entry, value ? 'assign' : 'declaration', step.text, path.when);
              if (value) fact.assignedName = target.text;
            } else if ((target?.kind === 'index' || target?.kind === 'member') && owner && value) {
              const key = target.kind === 'member' ? target.text : owner.text;
              const stored = value.kind === 'literal' ? value.value : undefined;
              state(step, path, key, stored, 'write');
              path.writes.push({ owner: key, value: stored });
              path.did.push(step.text);
              doc.fact(step, path.entry, 'write', step.text, path.when);
              if (value.kind !== 'literal') doc.gap(step, '写入值来自动态输入', path.entry);
            } else {
              unresolvedAssignment(step, path, step.text, '赋值目标未解析');
            }
          } else if (step.kind !== 'expression' || value?.kind !== 'call') {
            doc.gap(step, '语句未解析', path.entry);
            path.incomplete = true;
            if (step.kind === 'unknown') path.controlUnknown = true;
          }
          next.push(path);
        }
        paths = next;
        if (paths.length > 512) {
          doc.gap(step, '分支超出本地解析范围', proc.name);
          return [];
        }
      }
      return paths;
    }
    const remaining = walk(proc.body, [{ entry: proc.name, when: [], did: [], reads: [], writes: [], sends: [], calls: [],
      bindings: new Map() }], true);
    for (const path of remaining) if (!path.controlUnknown) exit({ ...proc, line: proc.end }, path, '隐式结束', 'return');
  }

  for (const proc of program.procedures) procedure(proc);
}
