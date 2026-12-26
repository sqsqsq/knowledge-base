import type { Expression } from './model.mjs';
import { canonical, digest } from '../../shared/values.mjs';
import type { Scan } from '../inventory.mjs';

type Value = string | number | boolean | null;
type Inputs = Record<string, Value>;
export type Endpoint = {
  source: string; path: string; entry: string; receive?: string;
  vary?: Record<string, Value[]>; absentWhen?: Inputs; forward?: Value[];
};
export type FieldRoute = { id: string; steps: Endpoint[] };
type Address = Pick<Endpoint, 'source' | 'path' | 'entry'>;
type Origin = { value: Value } | { unavailableAt: number; inputs: Inputs };
type Visit = { step: number; input: Inputs; value: Value; evidence: string[]; reached: boolean };
type Trace = { origin?: Origin; visits: Visit[] };
export type Transfer = {
  id: string; status: 'bounded' | 'partial'; kind: 'registered_static_route';
  steps: ({ coverage: 'outside_scope' } | (Address & { coverage: 'fixed' | 'unavailable'; version?: string }))[];
  traces: Trace[];
  reverse: { step: number; value: Value; origins: Origin[]; unique: boolean; evidence: string[] }[];
  limitations: string[];
};

const sizeLimit = 512;
const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
const scalar = (value: unknown): value is Value =>
  value === null || typeof value === 'string' || typeof value === 'boolean' ||
  typeof value === 'number' && Number.isFinite(value);
const properties = (value: Record<string, unknown>, keys: string[]) => Object.keys(value).every(key => keys.includes(key));
const safePath = (value: unknown): value is string => text(value) && value.split('/').every(part =>
  part && !['.', '..', '.git', '.kb'].includes(part.toLowerCase()) && !/[:\\\x00-\x1f]/.test(part));
const values = (value: unknown): value is Value[] => Array.isArray(value) && value.every(scalar);

function validStep(value: unknown, index: number) {
  if (!isObject(value) || !properties(value, ['source', 'path', 'entry', 'receive', 'vary', 'absentWhen', 'forward']) ||
      !text(value.source) || !safePath(value.path) || !text(value.entry)) return false;
  const { receive, vary, absentWhen, forward } = value;
  if ((index === 0 ? receive !== undefined || absentWhen !== undefined : !text(receive)) ||
      forward !== undefined && !values(forward)) return false;
  if (vary !== undefined && (!isObject(vary) || Object.entries(vary).some(([key, choices]) =>
      !text(key) || key === receive || !values(choices) || !choices.length))) return false;
  if (absentWhen === undefined) return true;
  return isObject(vary) && isObject(absentWhen) && Object.keys(absentWhen).length > 0 &&
    Object.entries(absentWhen).every(([key, match]) => {
      const choices = vary[key];
      return values(choices) && scalar(match) && choices.includes(match);
    });
}

export function fieldRoutes(value: unknown): FieldRoute[] | undefined {
  if (value === undefined) return;
  if (!Array.isArray(value) || value.some(route => !isObject(route) || !properties(route, ['id', 'steps']) ||
      !text(route.id) || !Array.isArray(route.steps) || route.steps.length < 2 || route.steps.length > 12 ||
      !route.steps.every(validStep)) || new Set(value.map(route => route.id)).size !== value.length) {
    throw new Error('Invalid installed field route');
  }
  return value as FieldRoute[];
}

function evaluate(expr: Expression | undefined, input: Inputs): Value | undefined {
  if (expr?.kind === 'literal') return expr.scalar;
  if (expr?.kind === 'name') return Object.hasOwn(input, expr.text) ? input[expr.text] : undefined;
  if (expr?.kind === 'binary' && ['==', '===', '!=', '!=='].includes(expr.op!)) {
    const [lhs, rhs] = expr.parts ?? [];
    const left = evaluate(lhs, input);
    const right = evaluate(rhs, input);
    if (left === undefined || right === undefined) return;
    // Mixed types in non-strict comparisons may be coerced by the source language.
    if (['==', '!='].includes(expr.op!) && typeof left !== typeof right) return;
    return /^!/.test(expr.op!) ? left !== right : left === right;
  }
}

function readsName(expression: Expression | undefined, name: string): boolean {
  return !!expression && (expression.kind === 'name' && expression.text === name ||
    !!expression.parts?.some(part => readsName(part, name)));
}

function domain(step: Endpoint) {
  let rows: Inputs[] = [{}];
  for (const [key, options] of Object.entries(step.vary ?? {})) {
    if (rows.length * options.length > sizeLimit) return;
    rows = rows.flatMap(row => options.map(value => ({ ...row, [key]: value })));
  }
  return rows;
}

function unique<T>(rows: T[]) {
  return [...new Map(rows.map(row => [canonical(row), row])).values()];
}

type SourceView = { id: string; commit?: string; managed?: { revision: string }; files?: Record<string, string | null>; selection?: { paths: string[] } };

export function traceFields(scan: Scan, sources: SourceView[], definition: FieldRoute): Transfer {
  const limitations = new Set<string>();
  const steps: Transfer['steps'] = [];
  for (const { source, path, entry } of definition.steps) {
    const manifest = sources.find(row => row.id === source);
    if (!manifest || manifest.selection && !manifest.selection.paths.includes(path)) {
      steps.push({ coverage: 'outside_scope' });
      break;
    }
    const member = manifest.files?.[path];
    const version = member ? manifest.managed?.revision ?? manifest.commit ?? member : undefined;
    steps.push({ source, path, entry, version, coverage: version ? 'fixed' : 'unavailable' });
  }
  const hidden = steps.some(step => step.coverage === 'outside_scope');
  const guards = new Map(scan.facts.filter(fact => fact.op === 'guard').map(fact => [fact.id, fact]));
  let current: Trace[] = [{ visits: [] }];
  const stopped: Trace[] = [];
  for (const [index, step] of definition.steps.entries()) {
    if (!current.length) break;
    const boundary = steps[index];
    if (!boundary || boundary.coverage === 'outside_scope') {
      limitations.add('字段链有未获准读取的边界');
      break;
    }
    const name = step.source + '/' + step.path + '/' + step.entry;
    const at = (row: { source?: string; path?: string }) => row.source === step.source && row.path === step.path;
    const entries = scan.inventory.filter(row => at(row) && row.kind === 'entry' && row.entry === step.entry);
    const entry = entries[0];
    const scope = scan.ranges.find(row => at(row));
    if (!entry || entries.length !== 1 || !boundary.version || !scope ||
        !Object.keys(step.vary ?? {}).every(key => entry.parameters?.includes(key)) ||
        (step.receive && !entry.parameters?.includes(step.receive))) {
      limitations.add(name + ' 的固定位置、入口或参数未核实');
      break;
    }
    if (scope.status !== 'scanned') limitations.add(name + ' 所在文件仍有未解析范围');
    const inEntry = (row: { source?: string; path?: string; entry?: string }) =>
      at(row) && (row.entry === step.entry || row.entry?.startsWith(step.entry + '/'));
    const exits = scan.inventory.filter(row => inEntry(row) && row.kind === 'exit' && row.origin === entry.origin);
    const assigned = scan.facts.find(fact => {
      if (!inEntry(fact)) return false;
      if (fact.op === 'unresolved_assignment') return true;
      const parameter = fact.assignedName;
      return parameter && entry.parameters?.includes(parameter) && exits.some(row =>
        readsName(row.output, parameter) ||
        row.when?.some(([id]) => readsName(guards.get(id)?.predicate, parameter)));
    });
    if (assigned) {
      const why = assigned.op === 'unresolved_assignment' ? ' 的赋值目标或表达式内赋值未核实' :
        ' 的求值参数 ' + assigned.assignedName + ' 被改写';
      limitations.add(name + why + '，未传递本步结果');
      break;
    }
    const cases = domain(step);
    if (!cases || current.length * cases.length * Math.max(exits.length, 1) > sizeLimit) {
      limitations.add(name + ' 的明示输入组合超过本地范围');
      break;
    }
    const next: Trace[] = [];
    for (const trace of current) for (const inputs of cases) {
      const previous = trace.visits.at(-1);
      const unavailable = step.absentWhen && Object.entries(step.absentWhen).every(([key, value]) => inputs[key] === value);
      const input = step.receive && previous && !unavailable ? { ...inputs, [step.receive]: previous.value } : inputs;
      const reachable = exits.flatMap(row => {
        const branches = (row.when ?? []).map(([id, direction]) => {
          const guard = guards.get(id);
          return { value: evaluate(guard?.predicate, input), direction, evidence: guard?.evidence ?? [] };
        });
        if (branches.some(branch => typeof branch.value === 'boolean' && branch.value !== branch.direction)) return [];
        if (branches.some(branch => typeof branch.value !== 'boolean')) limitations.add(name + ' 有未确认的分支条件');
        const value = evaluate(row.output, input);
        if (value === undefined) {
          limitations.add(name + ' 有未核实的返回值或异常出口');
          return [];
        }
        return [{ value, evidence: [...new Set([...entry.evidence, ...row.evidence,
          ...branches.flatMap(branch => branch.evidence)])] }];
      });
      if (!reachable.length) limitations.add(name + ' 没有可证的到达结果');
      for (const outcome of reachable) {
        const origin = unavailable ? { unavailableAt: index, inputs } : trace.origin ?? { value: outcome.value };
        const onward = step.forward === undefined || step.forward.includes(outcome.value);
        const journey: Trace = { origin, visits: [...(unavailable ? [] : trace.visits),
          { step: index, input, ...outcome, reached: onward }] };
        if (onward) next.push(journey);
        else stopped.push(journey);
      }
    }
    current = unique(next);
  }
  const traces = unique([...current, ...stopped]).filter(trace => trace.visits.length > 0);
  const reverse = new Map<string, { step: number; value: Value; origins: Origin[]; evidence: string[] }>();
  for (const trace of traces) for (const visit of trace.visits) {
    const key = canonical([visit.step, visit.value]);
    const result = reverse.get(key) ?? { step: visit.step, value: visit.value, origins: [], evidence: [] };
    if (trace.origin) result.origins.push(trace.origin);
    result.evidence.push(...visit.evidence);
    reverse.set(key, result);
  }
  return { id: hidden ? digest(definition.id) : definition.id, kind: 'registered_static_route', steps, traces,
    status: limitations.size ? 'partial' : 'bounded', limitations: [...limitations],
    reverse: [...reverse.values()].map(result => {
      const origins = unique(result.origins);
      return { ...result, origins, evidence: [...new Set(result.evidence)],
        unique: !limitations.size && origins.length === 1 && 'value' in origins[0]! };
    }) };
}
