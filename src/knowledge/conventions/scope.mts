import type { Condition, Scalar, Scope, ScopeRow } from '../../ports/conventions.mjs';
import { canonical } from '../../shared/values.mjs';
import { normalized, parseScope } from './format.mjs';

const unspecified = { kind: 'unknown' } as const;
const at = (row: ScopeRow, dimension: string): Condition =>
  Object.hasOwn(row, dimension) ? row[dimension]! : unspecified;
const dimensions = (...scopes: Scope[]) => [...new Set(scopes.flatMap(scope => scope.flatMap(Object.keys)))].sort();

function intersect(left: ScopeRow, right: ScopeRow, axes: string[]) {
  const entries: [string, Condition][] = [];
  let proven = true;
  for (const axis of axes) {
    const a = at(left, axis);
    const b = at(right, axis);
    if (a.kind === 'unknown' || b.kind === 'unknown') proven = false;
    if (a.kind === 'members' && b.kind === 'members') {
      const values = a.values.filter(value => b.values.includes(value));
      if (!values.length) return;
      entries.push([axis, { kind: 'members', values }]);
    } else {
      entries.push([axis, a.kind === 'irrelevant' || a.kind === 'unknown' ? b : a]);
    }
  }
  return { row: Object.fromEntries(entries), proven };
}

const other = Symbol('not in any listed set');
const known = (row: ScopeRow, axes: string[]) => axes.every(axis => at(row, axis).kind !== 'unknown');

// A union can cover a row through several disjoint finite sets. Test the distinct value
// classes induced by the lists, including all unlisted values as one class.
function covered(source: Scope, target: Scope, axes: string[]) {
  const proven = target.filter(row => known(row, axes));
  let remaining = 4096;
  return source.every(row => {
    function visit(index: number, rows: Scope): boolean {
      if (!rows.length || --remaining < 0) return false;
      if (index === axes.length || rows.some(candidate =>
        axes.slice(index).every(axis => at(candidate, axis).kind === 'irrelevant'))) return true;
      const axis = axes[index]!;
      const condition = at(row, axis);
      const matches = rows.map(candidate => ({ candidate, condition: at(candidate, axis) }));
      const classes: readonly (Scalar | typeof other)[] = condition.kind === 'members' ? condition.values : [
        ...new Set(matches.flatMap(item => item.condition.kind === 'members' ? item.condition.values : [])), other,
      ];
      const partitions = new Map<string, ScopeRow[]>();
      for (const value of classes) {
        const part = matches.filter(item => item.condition.kind === 'irrelevant' || value !== other &&
          item.condition.kind === 'members' && item.condition.values.includes(value)).map(item => item.candidate);
        partitions.set(canonical(part), part);
      }
      return [...partitions.values()].every(part => visit(index + 1, part));
    }
    return visit(0, proven);
  });
}

export function compareParsedScopes(left: Scope, right: Scope) {
  const axes = dimensions(left, right);
  const certain: ScopeRow[] = [];
  const possible: ScopeRow[] = [];
  for (const a of left) for (const b of right) {
    const overlap = intersect(a, b, axes);
    if (!overlap) continue;
    (overlap.proven ? certain : possible).push(overlap.row);
  }
  const leftCovered = covered(left, right, axes);
  const rightCovered = covered(right, left, axes);
  const relation = !certain.length && !possible.length ? 'disjoint' :
    leftCovered && rightCovered ? 'equal' : certain.length ? 'overlap' : 'unknown';
  return { relation, leftCovered, rightCovered, intersection: normalized(certain), possibleOverlap: normalized(possible) } as const;
}

export function compareConventionScopes(left: unknown, right: unknown) {
  return compareParsedScopes(parseScope(left), parseScope(right));
}

type ContextValue = { value: Scalar; evidence: readonly string[] };
export function applyScope(scope: Scope, contextDimensions: string[], context: (name: string) => ContextValue | undefined) {
  const axes = [...new Set([...dimensions(scope), ...contextDimensions])].sort();
  const evidence = new Set<string>();
  const included: ScopeRow[] = [];
  const unresolved: ScopeRow[] = [];
  for (const row of scope) {
    let state: 'inside' | 'outside' | 'unknown' = 'inside';
    for (const axis of axes) {
      const condition = at(row, axis);
      if (condition.kind === 'irrelevant') continue;
      if (condition.kind === 'unknown') {
        state = 'unknown';
        continue;
      }
      const actual = context(axis);
      if (!actual) {
        state = 'unknown';
        continue;
      }
      for (const ref of actual.evidence) evidence.add(ref);
      if (!condition.values.includes(actual.value)) {
        state = 'outside';
        break;
      }
    }
    if (state === 'inside') included.push(row);
    if (state === 'unknown') unresolved.push(row);
  }
  return {
    state: included.length ? 'inside' : unresolved.length ? 'unknown' : 'outside',
    included, unresolved, evidence: [...evidence].sort(),
  } as const;
}
