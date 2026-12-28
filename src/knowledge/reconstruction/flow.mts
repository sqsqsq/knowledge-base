import type { Expression, Procedure, Program, Statement, Span } from './model.mjs';
import type { Document, Fact, Row } from './inventory.mjs';

type Path = {
  entry: string; when: [string, boolean][]; did: string[];
  writes: { owner: string; value?: string }[]; sends: string[]; calls: string[];
  reads: string[]; received?: Row; payload?: string; bindings: Map<string, Row>; incomplete?: boolean;
  controlUnknown?: boolean; summarized?: boolean; mayHandleRaise?: true;
};

function label(expression?: Expression) {
  return expression?.kind === 'literal' ? expression.value! : expression?.text ?? '';
}

function member(value?: Expression) {
  const base = value?.parts?.[0];
  const name = value?.kind === 'member' ? value.value : value?.kind === 'index' && value.parts?.[1]?.kind === 'literal' ?
    value.parts[1].value : undefined;
  if (base && name && base.text.length <= 96 && name.length <= 96 && ['name', 'member', 'index'].includes(base.kind)) {
    return { object: base.text, field: name };
  }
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
      step.regions?.forEach(visit);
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

const outputLimit = Symbol('Local observations exceeded the file budget');
const procedureLimit = Symbol('Local observations exceeded the procedure budget');
const fileBudget = 2 * 1024 * 1024;
const procedureBudget = 128 * 1024;
const continuationReserve = 16 * 1024;
const discoveryBudget = 16 * 1024;

type DiscoveryFields = Pick<Fact, 'origin' | 'arguments' | 'member' | 'fromMember' | 'declaration' | 'regionEnd'> &
  Pick<Row, 'positional' | 'keywords'>;
type DiscoveryAddition = { target: Row | Fact; fields: DiscoveryFields } |
  { at: Span; entry: string; op: 'catch' | 'declaration'; text: string; when: Fact['when']; fields: DiscoveryFields };

export function matchesUseTarget(row: Row, name: string | undefined) {
  return name !== undefined && row.kind === 'use' && (row.target === name || row.uses === name);
}

export function code(output: Document, program: Program) {
  let size = 0;
  let queued = 0;
  const additions: DiscoveryAddition[] = [];
  let procedureStart: number | undefined;
  let last: Span = { line: 1, column: 1, end: 1 };
  function offer(addition: DiscoveryAddition) {
    if (queued >= discoveryBudget) return;
    const payload = 'target' in addition ? addition.fields : addition;
    const cost = Buffer.byteLength(JSON.stringify(payload)) + ('target' in addition ? 0 : 256);
    if (queued + cost > discoveryBudget) return;
    queued += cost;
    additions.push(addition);
  }
  function charge(at: Span, data: unknown) {
    last = at;
    // Include per-record metadata and references as well as the observed values.
    const next = size + JSON.stringify(data).length + 256;
    if (next > fileBudget) throw outputLimit;
    if (procedureStart !== undefined && next - procedureStart > procedureBudget) throw procedureLimit;
    size = next;
  }
  const doc: Document = {
    ...output,
    get origin() { return output.origin; },
    set origin(value) { output.origin = value; },
    row(kind, at, data) {
      charge(at, data);
      return output.row(kind, at, data);
    },
    fact(at, entry, op, text, when) {
      charge(at, [entry, op, text, when]);
      const fact = output.fact(at, entry, op, text, when);
      if (output.origin) offer({ target: fact, fields: { origin: output.origin } });
      return fact;
    },
    gap(at, why, affects) {
      charge(at, [why, affects]);
      output.gap(at, why, affects);
    },
  };
  const states = new Map<string, Row>();
  const procedures = new Set(program.procedures.map(proc => proc.name));

  function state(at: Span, path: Path, owner: string, value: string | undefined, effect: string, target?: string) {
    const stateKey = doc.origin + '/' + owner;
    let row = states.get(stateKey);
    const event = doc.row('event', at, {
      name: path.entry, entry: path.entry, on: owner, effect, target, conditions: path.when.map(([id, yes]) => id + ':' + yes),
      when: path.when, readsBeforeWrite: effect === 'write' ? path.reads.includes(owner) : undefined,
    });
    if (!row) {
      row = doc.row('state', at, { owner, values: ['NONE'], evidence: [] });
      states.set(stateKey, row);
    }
    if (value !== undefined && !row.values!.includes(value)) row.values!.push(value);
    extendEvidence(row, event.evidence);
    if (effect === 'read') path.reads.push(owner);
  }

  function extendEvidence(row: Row, evidence: string[]) {
    for (const id of evidence) if (!row.evidence.includes(id)) row.evidence.push(id);
  }

  function guard(at: Span, path: Path, value: Expression) {
    const fact = doc.fact(at, path.entry, 'guard', value.text, path.when);
    charge(at, value);
    fact.test = value.text;
    fact.predicate = value;
    return fact.id;
  }

  function branch(path: Path, id: string, yes: boolean): Path {
    return { ...path, when: [...path.when, [id, yes]],
      did: [...path.did], reads: [...path.reads], writes: [...path.writes], sends: [...path.sends],
      calls: [...path.calls], bindings: new Map(path.bindings) };
  }

  function local(path: Path): Path {
    return { ...path, did: [], reads: [], writes: [], sends: [], calls: [], bindings: new Map(),
      received: undefined, payload: undefined, incomplete: true, controlUnknown: true };
  }

  function unresolvedAssignment(at: Span, path: Path, text: string, why: string) {
    doc.fact(at, path.entry, 'unresolved_assignment', text, path.when);
    doc.gap(at, why, path.entry);
    path.incomplete = true;
  }

  function observeResult(at: Span, path: Path, value: Expression | undefined, destination: string, evidence: string[]) {
    if (!value || !['name', 'member', 'index'].includes(value.kind)) return;
    let root = value;
    while (root.kind === 'member' || root.kind === 'index') root = root.parts![0]!;
    if (root.kind !== 'name') return;
    const previous = path.bindings.get(root.text);
    if (!previous) return;
    const edge = ' → ' + value.text + ' → ' + destination;
    if (!previous.result!.includes(edge) && previous.result!.length + edge.length <= 2048) {
      charge(at, edge);
      previous.result += edge;
      extendEvidence(previous, evidence);
    }
  }

  function inspect(at: Span, path: Path, value?: Expression, result?: string, exception = false) {
    function visit(expr: Expression, current: Path, compared?: string) {
      const site = expr.at ?? at;
      const [first, second, third] = expr.parts ?? [];
      if (expr.kind === 'conditional' && first && second && third) {
        visit(first, current);
        const check = guard(at, current, first);
        visit(second, local(branch(current, check, true)));
        visit(third, local(branch(current, check, false)));
        doc.gap(at, '条件表达式的结果和效果待核', current.entry);
        current.incomplete = true;
        return;
      }
      const and = expr.op === '&&' || expr.kind === 'boolean' && expr.op === 'and';
      const or = expr.op === '||' || expr.kind === 'boolean' && expr.op === 'or';
      if ((and || or || expr.op === '??') && first) {
        visit(first, current);
        let next = current;
        for (const [index, operand] of (expr.parts ?? []).slice(1).entries()) {
          const previous = expr.parts![index]!;
          const test = expr.op === '??' ? { kind: 'unknown', text: previous.text + ' 为 null 或 undefined' } : previous;
          next = local(branch(next, guard(at, next, test), !or));
          visit(operand, next);
          if (next.did.length || next.reads.length) current.incomplete = true;
        }
        return;
      }

      if (expr.kind === 'unknown') {
        doc.gap(site, '表达式未解析，可能有未见调用或效果', current.entry);
        current.incomplete = true;
      }
      if (expr.kind === 'binary' && expr.op === '=') {
        unresolvedAssignment(site, current, expr.text, '表达式内的赋值未解析');
      }
      const equality = expr.kind === 'binary' && ['==', '!=', '===', '!=='].includes(expr.op!);
      const accessor = expr.kind === 'call' && first?.value === 'get' ? first : undefined;
      if (current.received && current.payload && (first?.text === current.payload || accessor?.parts?.[0]?.text === current.payload)) {
        const key = accessor ? second?.value : expr.kind === 'member' && expr.value !== 'get'
          ? expr.value : expr.kind === 'index' ? second?.value : undefined;
        if (key && key !== 'type' && !current.received.keys!.includes(key)) {
          current.received.keys!.push(key);
          current.received.correlation = correlation(current.received.keys!);
          extendEvidence(current.received, doc.fact(site, current.entry, 'payload', expr.text, current.when).evidence);
        }
      }

      const optionalCall = expr.kind === 'call' && first && expr.op === 'optional';
      if (optionalCall) {
        const receiver = first.parts?.[0];
        if ((first.kind === 'member' || first.kind === 'index') && receiver) visit(receiver, current);
        else visit(first, current);
        const test = { kind: 'unknown', text: '可选调用的接收者存在' };
        current = local(branch(current, guard(site, current, test), true));
        doc.gap(site, '可选调用的接收者及效果待核', current.entry);
        path.incomplete = true;
      }
      for (const [index, child] of (expr.parts ?? []).entries()) {
        if (index === 0 && optionalCall) {
          if (child.kind === 'index' && child.parts?.[1]) visit(child.parts[1], current);
          continue;
        }
        if (index === 0 && expr.kind === 'call' && child.kind === 'member') {
          const receiver = child.parts?.[0];
          if (receiver) visit(receiver, current);
        } else {
          const other = index === 0 ? second : index === 1 ? first : undefined;
          visit(child, current, equality && other?.kind === 'literal' ? other.value : undefined);
        }
      }
      for (const child of Object.values(expr.fields ?? {})) visit(child, current);

      if (expr.kind === 'index' || expr.kind === 'member') {
        const fact = doc.fact(site, current.entry, 'read', expr.text, current.when);
        const read = member(expr);
        if (read) offer({ target: fact, fields: { member: read } });
      }
      if (expr.kind !== 'call' || !first) return;
      const callee = first;
      const args = (expr.parts ?? []).slice(1);
      const call = doc.fact(site, current.entry, 'call', expr.text, current.when);
      if (args.every(arg => arg.kind !== 'unknown')) {
        const supplied = [...args.map((arg, index) => [index, arg] as const), ...Object.entries(expr.fields ?? {})];
        const literals = supplied.flatMap(([name, arg]) => arg.kind === 'literal' && arg.scalar !== undefined &&
          (typeof arg.scalar !== 'string' || arg.scalar.length <= 120) ? [{ name, value: arg.scalar }] : []);
        if (literals.length) offer({ target: call, fields: { arguments: literals } });
      }
      const arg = args[0];
      const method = callee.parts?.[0];
      const assigned = expr === value && current === path ? result : undefined;
      if (callee.value === 'get' && method && method.text === current.payload) {
        doc.row('use', site, { entry: current.entry, uses: callee.text, target: callee.text, plan: '待核',
          result: assigned ?? '未见后续使用', when: current.when, effect: expr.text });
        return;
      }
      if (callee.value === 'get' && method && (compared !== undefined || states.has(doc.origin + '/' + method.text))) {
        state(site, current, method.text, compared, 'read', callee.text);
        doc.fact(site, current.entry, 'read', expr.text, current.when);
        return;
      }

      const fields = arg?.fields ?? expr.fields;
      const type = fields?.type;
      const named = callee.kind === 'name' || callee.kind === 'member';
      const sendsMessage = type?.kind === 'literal' && !exception && expr.op !== 'new';
      if (sendsMessage) {
        current.sends.push(type.value!);
        const keys = Object.keys(fields!).filter(key => key !== 'type');
        const sent = doc.row('message', site, { ...message(type.value!), entry: current.entry, way: '发送', target: callee.text,
          keys, correlation: correlation(keys), when: current.when, effect: expr.text });
        if (current.received) {
          const passed = correlation(keys).filter(key => fields?.[key]?.text === current.payload + '.' + key);
          current.received.reply = { message: type.value!, keys: passed };
          extendEvidence(current.received, sent.evidence);
        }
      } else if (named) {
        const literalKey = arg?.kind === 'literal' && !procedures.has(callee.text) && expr.op !== 'new' && !exception;
        const called = literalKey ? arg.value! : callee.text;
        const parameters = [...args.flatMap(parameter => Object.entries(parameter.fields ?? {})), ...Object.entries(expr.fields ?? {})];
        const flow = parameters.map(([key, parameter]) => key + ' ← ' + parameter.text);
        const use = doc.row('use', site, { entry: current.entry, uses: called, target: callee.text, result: assigned ?? '未见后续使用',
          plan: '待核', keys: [...new Set(parameters.map(([key]) => key))], flows: flow, when: current.when, effect: expr.text });
        for (const [name, field] of parameters) observeResult(site, current, field, called + '.' + name, use.evidence);
        for (const [index, parameter] of args.entries()) {
          observeResult(site, current, parameter, called + ' 参数 ' + (index + 1), use.evidence);
        }
        if (assigned && assigned !== '直接返回') current.bindings.set(assigned, use);
        current.calls.push(called);
      } else {
        doc.gap(site, '调用或动态目标未解析', current.entry);
        current.incomplete = true;
      }
      if ((named || sendsMessage) && (!procedures.has(callee.text) || callee.kind === 'member')) {
        doc.gap(site, '调用绑定或动态目标待核', current.entry);
        if (!sendsMessage) current.incomplete = true;
      }
      current.did.push(expr.text);
    }

    if (value) visit(value, path);
  }

  function exit(at: Span, path: Path, value: string, op: string, expression?: Expression) {
    const fact = doc.fact(at, path.entry, op, value, path.when);
    if (op === 'raise') fact.mayHandleRaise = path.mayHandleRaise === true;
    if (op === 'return') observeResult(at, path, expression, '返回', fact.evidence);
    if (!path.controlUnknown) {
      doc.row('exit', at, { entry: path.entry, returns: value, returnKind: expression?.kind,
        output: op === 'return' && !path.summarized ? expression : undefined, did: [...path.did], when: path.when,
        effects: { writes: [...path.writes], sends: [...path.sends], calls: [...path.calls], incomplete: path.incomplete } });
    }
  }

  function procedure(proc: Procedure, remainingProcedures: number) {
    doc.origin = proc.line + ':' + proc.column;
    const clauses = [...proc.body];
    for (const statement of clauses) {
      if (statement.no?.length === 1 && statement.no[0]?.kind === 'if') clauses.push(statement.no[0]);
    }
    const dispatch = clauses.filter(node => node.kind === 'if' && node.value?.op === '==' &&
      node.value.parts?.[0]?.kind === 'name' && node.value.parts?.[1]?.kind === 'literal');
    const selector = dispatch.length > 1 ? dispatch[0]?.value?.parts?.[0]?.text : undefined;
    const start = size;
    // Keep room for later methods in a dense file before expanding alternate histories.
    const branchBudget = Math.min(procedureBudget - continuationReserve,
      Math.max(continuationReserve, 2 * (fileBudget - start) / remainingProcedures));

    function boundPaths(at: Span, paths: Path[], stepBytes = 0): Path[] {
      if (paths.length < 2) return paths;
      const nextBytes = paths.reduce((sum, path) => sum + stepBytes + 1024 +
        JSON.stringify([path.when, path.did, path.writes, path.sends, path.calls]).length, 0);
      if (size - start + nextBytes < branchBudget) return paths;
      const groups = new Map<string, Path[]>();
      for (const path of paths) {
        const key = JSON.stringify([path.entry, !!path.controlUnknown]);
        const group = groups.get(key) ?? [];
        group.push(path);
        groups.set(key, group);
      }
      return [...groups.values()].flatMap(group => {
        if (group.length < 2 || group.every(path => path.summarized)) return group;
        const first = group[0]!;
        const when = first.when.filter(([id, yes]) => group.every(path =>
          path.when.some(([other, direction]) => other === id && direction === yes)));
        doc.gap(at, '分支超出本地解析范围，出口保留共同条件，完整路径待核', first.entry);
        return { ...local(first), when, controlUnknown: first.controlUnknown, summarized: true };
      });
    }

    function walk(body: Statement[], incoming: Path[], top = false): Path[] {
      let paths = incoming;
      for (const step of body) {
        paths = boundPaths(step, paths, (step.value?.text.length ?? 0) * 2);
        const next: Path[] = [];
        for (const path of paths) {
          const value = step.value;
          if (step.kind === 'if' && value) {
            const at = { ...step, end: step.line };
            const check = guard(value.at ?? at, path, value);
            inspect(at, path, value);
            const detailed = !path.controlUnknown && !path.summarized;
            const yes = branch(path, check, true);
            const no = branch(path, check, false);
            const left = value.parts?.[0];
            const right = value.parts?.[1];
            if (detailed && top && selector && selector === left?.text && value.op === '==' && right?.kind === 'literal') {
              yes.entry = proc.name + '/' + right.value;
              doc.row('entry', at, { name: right.value, entry: yes.entry, how: '分派', when: yes.when });
            }
            if (detailed && right?.kind === 'literal' && (left?.value === 'type' || /\.v\d+$/.test(right.value!))) {
              const receiver = ['!=', '!=='].includes(value.op!) ? no : yes;
              receiver.payload = left?.value === 'type' ? left.parts?.[0]?.text
                : payloadName(receiver === yes ? step.yes ?? [] : step.no ?? [], proc.params);
              receiver.received = doc.row('message', at, {
                ...message(right.value!), entry: receiver.entry, keys: [], correlation: [], way: '接收', when: receiver.when,
              });
              if (!receiver.payload) doc.gap(at, '接收载荷来源未知', receiver.entry);
            }
            const taken = walk(step.yes ?? [], [yes]);
            const skipped = walk(step.no ?? [], [no], top && step.no?.length === 1 && step.no[0]?.kind === 'if');
            if (!detailed && taken.length && skipped.length) {
              next.push({ ...local(path), controlUnknown: taken.some(row => row.controlUnknown) ||
                skipped.some(row => row.controlUnknown) });
            } else next.push(...taken, ...skipped);
            continue;
          }
          if (step.kind === 'empty') {
            next.push(path);
            continue;
          }
          if (step.kind === 'loop' || step.kind === 'iterate' || step.kind === 'post-test' || step.kind === 'region') {
            const at = { ...step, end: step.line };
            const candidate = local(path);
            if (step.kind !== 'post-test') inspect(at, candidate, value);
            if (step.kind !== 'region') {
              const bodyPath = value && step.kind === 'loop' ? branch(candidate, guard(at, candidate, value), true) : candidate;
              if (value && step.kind === 'iterate') doc.fact(at, path.entry, 'iterate', value.text, path.when);
              if (step.target?.kind === 'name') {
                const assignment = doc.fact(at, path.entry, 'assign', step.target.text, bodyPath.when);
                assignment.assignedName = step.target.text;
              } else if (step.target) {
                unresolvedAssignment(at, candidate, step.target.text, '循环赋值目标待核');
              }
              walk(step.yes ?? [], [bodyPath]);
              walk(step.no ?? [], [candidate]);
              if (value && step.kind === 'post-test') {
                guard(value.at ?? at, candidate, value);
                inspect(at, candidate, value);
              }
            }
            for (const at of step.catches ?? []) {
              offer({ at: { ...at, end: at.line }, entry: path.entry, op: 'catch', text: '异常捕获', when: path.when,
                fields: { origin: doc.origin, regionEnd: at.end } });
            }
            const regions = step.regions ?? [];
            const catches = step.catches?.length ?? 0;
            const cleanup = step.kind === 'region' && regions.length > catches + 1 && !!regions.at(-1)?.length;
            for (const [index, region] of regions.entries()) {
              const body = local(candidate);
              // A handler protects the first body. Context managers and a later cleanup can also change propagation.
              if (step.kind === 'region' && (step.value || index === 0 && catches || cleanup && index < regions.length - 1)) {
                body.mayHandleRaise = true;
              }
              walk(region, [body]);
            }
            doc.gap(at, step.kind === 'region' ? '控制转移、异常处理或清理顺序待核' : '循环次数、回跳和到达条件待核', path.entry);
            next.push(local(path));
            continue;
          }
          if (step.kind === 'continue' || step.kind === 'break') {
            doc.fact(step, path.entry, step.kind, step.text, path.when);
            continue;
          }

          const target = step.target;
          const binding = step.kind === 'assign' && target?.kind === 'name' ? target.text : undefined;
          const previous = binding ? path.bindings.get(binding) : undefined;
          const alias = value?.kind === 'name' ? path.bindings.get(value.text) : undefined;
          inspect(step, path, value, step.kind === 'return' ? '直接返回' : binding ?? target?.text, step.kind === 'raise');
          if (binding && previous === path.bindings.get(binding)) {
            if (alias) path.bindings.set(binding, alias);
            else path.bindings.delete(binding);
          }
          for (const base of target?.parts ?? []) inspect(step, path, base);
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
              const observed = doc.fact(step, path.entry, 'write', step.text, path.when);
              const destination = member(target);
              const origin = member(value);
              if (destination || origin) offer({ target: observed, fields: { member: destination, fromMember: origin } });
              if (value.kind !== 'literal') doc.gap(step, '写入值来自动态输入', path.entry);
            } else {
              unresolvedAssignment(step, path, step.text, '赋值目标未解析');
            }
          } else if (step.kind === 'unknown') {
            doc.gap(step, '语句未解析', path.entry);
            next.push(local(path));
            continue;
          }
          next.push(path);
        }
        paths = next;
      }
      return paths;
    }

    const remaining = walk(proc.body, [{ entry: proc.name, when: [], did: [], reads: [], writes: [], sends: [], calls: [],
      bindings: new Map() }], true);
    const atEnd = { ...proc, line: proc.end };
    for (const path of boundPaths(atEnd, remaining.filter(path => !path.controlUnknown))) exit(atEnd, path, '隐式结束', 'return');
  }

  try {
    for (const proc of program.procedures) {
      doc.origin = proc.line + ':' + proc.column;
      const at = { line: proc.line, column: proc.column, end: proc.line };
      const row = doc.row('entry', at, { name: proc.name, how: proc.role ?? '函数', entry: proc.name, parameters: proc.params });
      if (proc.positional || proc.keywords) offer({ target: row, fields: { positional: proc.positional, keywords: proc.keywords } });
    }
    doc.origin = undefined;
    for (const gap of program.gaps) doc.gap(gap, gap.why, gap.affects);
    for (const [index, proc] of program.procedures.entries()) {
      procedureStart = size;
      try {
        procedure(proc, program.procedures.length - index);
      } catch (error) {
        if (error !== procedureLimit) throw error;
        procedureStart = undefined;
        doc.gap({ ...last, end: proc.end }, '本作用域局部事实超过分析范围，剩余原文待查', proc.name);
      } finally {
        procedureStart = undefined;
      }
    }
  } catch (error) {
    if (error !== outputLimit) throw error;
    output.gap(last, '单文件局部事实超过分析范围，后续原文待查');
  }
  for (const { owner, name, mentions, ...at } of program.declarations ?? []) {
    offer({ at, entry: owner, op: 'declaration', text: name, when: [], fields: { declaration: { name, mentions } } });
  }
  return { additions, budget: Math.max(0, Math.min(discoveryBudget, fileBudget - size)) };
}
