import type { Condition, NumericRange } from '../records.mjs';
import { all, object, scalar, type Comparison, type Predicate, type Scalar } from './semantics.mjs';
import type { RangeCell } from '../reconstruction/rules.mjs';

export type Boundary = Comparison & { value: number; unit: string; op: 'lt' | 'lte' | 'gt' | 'gte' };
export type NumericCondition = { field: string; bounds: Boundary[] };
type Conditions = { enums: Record<string, Scalar | Scalar[]>; numeric?: NumericCondition };

export const symbols = { '<': 'lt', '<=': 'lte', '>': 'gt', '>=': 'gte' } as const;
export const comparisons = { lt: '<', lte: '<=', gt: '>', gte: '>=' } as const;
export const complements = { lt: 'gte', lte: 'gt', gt: 'lte', gte: 'lt' } as const;
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const hasText = (value: unknown): value is string => typeof value === 'string' && !!value.trim();

export function validRange(value: unknown): value is NumericRange {
  return object(value) && Object.keys(value).every(key => ['unit', 'basis', 'precision', 'min', 'max'].includes(key)) &&
    hasText(value.unit) && hasText(value.basis) && value.precision === 'unrounded' &&
    (value.min === undefined || finite(value.min)) && (value.max === undefined || finite(value.max)) &&
    (!finite(value.min) || !finite(value.max) || value.min <= value.max);
}

function boundary(value: unknown): value is Boundary {
  return object(value) && Object.keys(value).every(key => ['op', 'value', 'unit'].includes(key)) &&
    typeof value.op === 'string' && Object.hasOwn(comparisons, value.op) && finite(value.value) && hasText(value.unit);
}

/** The authored subset of Predicate has enum equalities and at most one field with a lower and an upper bound. */
export function splitConditions(value: unknown): Conditions | undefined {
  if (!object(value)) return;
  const enums: Conditions['enums'] = Object.create(null);
  let numeric: NumericCondition | undefined;
  function add(field: string, part: unknown) {
    if (!field.trim()) return false;
    if (boundary(part)) {
      if (['always', 'all', 'any', 'not', 'event', 'stage', 'state', 'use', 'time_basis', 'zone'].includes(field) ||
          numeric && (numeric.field !== field || numeric.bounds[0]!.unit !== part.unit) ||
          Object.hasOwn(enums, field)) return false;
      numeric ??= { field, bounds: [] };
      numeric.bounds.push(part);
      return numeric.bounds.length <= 2;
    }
    if (Object.hasOwn(enums, field) || numeric?.field === field ||
        !(scalar(part) || Array.isArray(part) && part.length && part.every(scalar))) return false;
    enums[field] = part as Scalar | Scalar[];
    return true;
  }
  for (const [field, part] of Object.entries(value)) {
    if (field === 'all' && Array.isArray(part) && part.some(object)) {
      if (part.length > 2) return;
      for (const atom of part) {
        if (!object(atom) || Object.keys(atom).length !== 1) return;
        const [name, bound] = Object.entries(atom)[0]!;
        if (!boundary(bound) || !add(name, bound)) return;
      }
    } else if (!add(field, part)) return;
  }
  return { enums, numeric };
}

export function rangePredicate(field: string, range: NumericRange): Predicate {
  return all(range.min === undefined ? undefined : { [field]: { op: 'gte', value: range.min, unit: range.unit } },
    range.max === undefined ? undefined : { [field]: { op: 'lte', value: range.max, unit: range.unit } });
}

export function cellPredicate({ field, unit, lower, upper }: RangeCell): Predicate {
  if (lower !== undefined && lower === upper) return { [field]: { op: 'eq', value: lower, unit } };
  return all(lower === undefined ? undefined : { [field]: { op: 'gt', value: lower, unit } },
    upper === undefined ? undefined : { [field]: { op: 'lt', value: upper, unit } });
}

export function describeRange({ field, unit, lower, upper }: RangeCell) {
  return lower !== undefined && lower === upper ? field + ' = ' + lower + ' ' + unit :
    [lower === undefined ? undefined : field + ' > ' + lower + ' ' + unit,
      upper === undefined ? undefined : field + ' < ' + upper + ' ' + unit].filter(Boolean).join(' 且 ') || field + '（' + unit + '）';
}

export function agreesWithAxes(when: Conditions, axes: Record<string, Condition>) {
  const numeric = when.numeric;
  const ranges = Object.entries(axes).filter(([, axis]) => axis.range !== undefined);
  return !ranges.length ? !numeric : ranges.length === 1 && numeric?.field === ranges[0]![0] &&
    validRange(ranges[0]![1].range) && ranges[0]![1].range!.unit === numeric.bounds[0]!.unit;
}
