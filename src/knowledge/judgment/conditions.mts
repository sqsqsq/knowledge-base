import { canonical } from '../../shared/values.mjs';
import { object, scalar, unique, type Inputs, type Numeric, type Predicate, type Scalar } from '../model/semantics.mjs';

type Atom = { field: string; op: '=' | 'lt' | 'lte' | 'gt' | 'gte'; values: Scalar[]; unit?: string; not: boolean };
type Terms = Atom[][];
type Truth = 'yes' | 'no' | 'unknown';
const limit = 256;

function forms(raw: unknown, invert = false, depth = 0): Terms | undefined {
  if (!object(raw) || depth > 12) return;
  const nodes: Terms[] = [];
  for (const [field, value] of Object.entries(raw)) {
    if (!field.trim()) return;
    let node: Terms | undefined;
    if (field === 'always') {
      if (value !== true) return;
      node = invert ? [] : [[]];
    } else if (field === 'all' || field === 'any') {
      if (!Array.isArray(value) || field === 'any' && !value.length || value.length > limit) return;
      const parts = value.map(item => forms(item, invert, depth + 1));
      if (parts.some(part => !part)) return;
      node = combine(parts as Terms[], (field === 'all') !== invert);
    } else if (field === 'not') {
      node = forms(value, !invert, depth + 1);
    } else if (scalar(value) || Array.isArray(value) && value.length > 0 && value.length <= limit && value.every(scalar)) {
      node = [[{ field, op: '=', values: Array.isArray(value) ? value : [value], not: invert }]];
    } else if (object(value) && scalar(value.value) &&
        ['eq', 'lt', 'lte', 'gt', 'gte'].includes(value.op as string) &&
        (value.op === 'eq' || typeof value.value === 'number') &&
        (value.unit === undefined || typeof value.value === 'number' && typeof value.unit === 'string' && value.unit.trim()) &&
        Object.keys(value).every(key => ['op', 'value', 'unit'].includes(key))) {
      node = [[{ field, op: value.op === 'eq' ? '=' : value.op as Atom['op'], values: [value.value],
        unit: value.unit as string | undefined, not: invert }]];
    }
    if (!node) return;
    nodes.push(node);
  }
  return combine(nodes, !invert);
}

function combine(nodes: Terms[], all: boolean): Terms | undefined {
  let result: Terms = all ? [[]] : [];
  for (const node of nodes) {
    if (all ? result.length * node.length > limit : result.length + node.length > limit) return;
    result = all ? result.flatMap(left => node.map(right => [...left, ...right])) : [...result, ...node];
    if (result.some(term => term.length > limit)) return;
  }
  return result;
}

export const supported = (value: unknown): value is Predicate => forms(value) !== undefined;

function test(atom: Atom, observed: unknown): Truth {
  const reading = object(observed) && scalar(observed.value) && typeof observed.unit === 'string' ? observed : undefined;
  if (reading?.unit !== atom.unit) return 'unknown';
  const value = reading?.value ?? observed;
  if (!scalar(value)) return 'unknown';
  let match: boolean;
  if (atom.op === '=') match = atom.values.includes(value);
  else {
    if (typeof value !== 'number') return 'unknown';
    const bound = atom.values[0] as number;
    match = atom.op === 'lt' ? value < bound : atom.op === 'lte' ? value <= bound :
      atom.op === 'gt' ? value > bound : value >= bound;
  }
  return match !== atom.not ? 'yes' : 'no';
}

/** With `typed`, a value of another type than the one asked about, such as the text "3" for the number 3, is not known to differ from it. */
export function evaluate(when: Predicate | undefined, values: Inputs, typed = false) {
  const terms = forms(when);
  if (!terms) return { state: 'unknown' as Truth, missing: ['条件结构'], different: [] };
  const missing: string[] = [];
  const different: string[] = [];
  for (const term of terms) {
    const checks = term.map(atom => {
      const value = Object.hasOwn(values, atom.field) ? values[atom.field] : undefined;
      const represented = object(value) && atom.unit !== undefined ? value.value : value;
      const apart = typed && atom.op === '=' && atom.values.every(known => typeof known !== typeof represented);
      return { field: atom.field, state: test(atom, apart ? undefined : value) };
    });
    const failed = checks.filter(check => check.state === 'no').map(check => check.field);
    if (failed.length) {
      different.push(...failed);
      continue;
    }
    const open = checks.filter(check => check.state === 'unknown').map(check => check.field);
    if (!open.length) return { state: 'yes' as Truth, missing: [], different: [] };
    missing.push(...open);
  }
  return { state: (missing.length ? 'unknown' : 'no') as Truth,
    missing: unique(missing), different: missing.length ? [] : unique(different) };
}

function fieldIntersection(atoms: Atom[], known?: Scalar | Numeric) {
  const units = new Set(atoms.map(atom => atom.unit));
  if (units.size > 1) return { state: 'unknown' as Truth };
  const unit = atoms[0]?.unit;
  const equality = atoms.find(atom => atom.op === '=' && !atom.not);
  const values = (data: Scalar[]) => data.map(value => unit === undefined ? value : { value: value as number, unit });
  const satisfies = (value: Scalar | Numeric) => atoms.every(atom => test(atom, value) === 'yes');
  if (equality) {
    const matches = values(equality.values).filter(satisfies);
    return { state: (matches.length ? 'yes' : 'no') as Truth, matches };
  }
  if (known !== undefined && satisfies(known)) return { state: 'yes' as Truth, matches: [known] };
  const bounds = [...new Set(atoms.flatMap(atom => atom.values.filter((value): value is number => typeof value === 'number')))]
    .sort((a, b) => a - b);
  if (!bounds.length || !atoms.some(atom => atom.op !== '=')) return { state: 'unknown' as Truth };
  // Between consecutive bounds every atom is constant. Witness values are optional.
  const edges = [-Infinity, ...bounds, Infinity];
  const open = edges.slice(1).flatMap((upper, index) => {
    const lower = edges[index]!;
    const match = atoms.every(atom => {
      const bound = atom.values[0] as number;
      const inside = atom.op === '=' ? false : atom.op === 'lt' || atom.op === 'lte' ? upper <= bound : lower >= bound;
      return inside !== atom.not;
    });
    return match ? [{ lower, upper }] : [];
  });
  const matches = values(bounds).filter(satisfies);
  for (const { lower, upper } of open) {
    const sample = lower === -Infinity ? upper - Math.max(1, Math.abs(upper) * Number.EPSILON) :
      upper === Infinity ? lower + Math.max(1, Math.abs(lower) * Number.EPSILON) : lower / 2 + upper / 2;
    if (Number.isFinite(sample) && sample > lower && sample < upper) matches.push(...values([sample]));
  }
  return { state: (matches.length || open.length ? 'yes' : 'no') as Truth, matches };
}

export function intersect(when: Predicate | undefined, known: Inputs = {}) {
  const terms = forms(when);
  if (!terms) return { state: 'unknown' as Truth, examples: [] };
  let unknown = false;
  const examples: Record<string, (Scalar | Numeric)[]>[] = [];
  for (const term of terms) {
    const fields = new Map<string, Atom[]>();
    for (const atom of term) fields.set(atom.field, [...fields.get(atom.field) ?? [], atom]);
    const checked = [...fields].map(([field, atoms]) => [field, fieldIntersection(atoms,
      Object.hasOwn(known, field) ? known[field] : undefined)] as const);
    if (checked.some(([, result]) => result.state === 'no')) continue;
    if (checked.some(([, result]) => result.state === 'unknown')) {
      unknown = true;
      continue;
    }
    examples.push(Object.fromEntries(checked.map(([key, result]) => [key, result.matches!])));
  }
  const distinct = [...new Map(examples.map(value => [canonical(value), value])).values()];
  return { state: (distinct.length ? 'yes' : unknown ? 'unknown' : 'no') as Truth, examples: distinct };
}
