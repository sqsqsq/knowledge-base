import { canonical } from '../../shared/values.mjs';

export type Effect = { state?: string; returns?: string; sends?: string[]; [slot: string]: unknown };
export type Limit = { id: string; text: string; affects: string[]; evidence: string[]; slots?: string[] };
export type Support = { shared?: string[][]; slots?: Record<string, string[][]> };

export type Scalar = string | number | boolean;
export type Numeric = { value: number; unit: string };
export type Comparison = { op: 'eq' | 'lt' | 'lte' | 'gt' | 'gte'; value: Scalar; unit?: string };
export type Predicate = { [field: string]: Scalar | Scalar[] | Comparison | Predicate | Predicate[] };
export type Inputs = Record<string, Scalar | Numeric>;
export type Window = { from?: string | null; until?: string | null };
export type Modality = 'must' | 'must_not' | 'may';
export type Point = { controls?: string; event?: string; state?: string[]; stage?: string; time_basis?: string;
  zone?: string; use?: string[]; within?: Predicate; when?: Predicate | string };
export type Priority = Window & { id: string; over: string; under: string | string[]; authority?: string;
  scope?: string; when?: Predicate; use?: string[]; slots?: string[]; evidence: string[]; verified: boolean;
  missingEvidence?: boolean; scoped?: boolean };
export type Approval = Window & { authority: string | null; scope: string; claims?: string[];
  uses?: string[]; slots?: string[]; when?: Predicate; evidence?: string[] };

export const unique = (values: string[]) => [...new Set(values)].sort();
export const sortScalars = <T extends Scalar>(values: T[]) => values.sort((left, right) => {
  const a = String(left);
  const b = String(right);
  if (a !== b) return a < b ? -1 : 1;
  return typeof left < typeof right ? -1 : typeof left > typeof right ? 1 : 0;
});
export const scalar = (value: unknown): value is Scalar =>
  typeof value === 'string' && !!value.trim() || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value);
export const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

export function date(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}

export function active(window: Window, at?: string) {
  if (!window.from && !window.until && !Object.hasOwn(window, 'from') && !Object.hasOwn(window, 'until')) return true;
  const until = window.until === 'open' ? undefined : window.until;
  if (!date(at) || !date(window.from) || until !== undefined && (!date(until) || until <= window.from)) return null;
  return window.from <= at && (until === undefined || at < until);
}

export function period(a: Window, b: Window) {
  const starts = [a.from, b.from].filter(date).sort();
  const ends = [a.until, b.until].filter(date).sort();
  const from = starts.at(-1);
  const until = ends[0];
  return from && until && from >= until ? undefined : { from, until };
}

export const all = (...conditions: (Predicate | undefined)[]): Predicate =>
  ({ all: conditions.filter((value): value is Predicate => value !== undefined) });

export function condition(point: Point, withUse = true): Predicate | undefined {
  if (typeof point.when === 'string') return;
  if (point.use && !point.use.length) return { not: { always: true } };
  return all(point.within, point.when, {
    ...(point.event ? { event: point.event } : {}),
    ...(point.state?.length ? { state: point.state } : {}),
    ...(point.stage ? { stage: point.stage } : {}),
    ...(point.time_basis ? { time_basis: point.time_basis } : {}),
    ...(point.zone ? { zone: point.zone } : {}),
    ...(withUse && point.use?.length ? { use: point.use } : {}),
  });
}

export function conditionKeys(when: unknown): string[] {
  return object(when) ? Object.entries(when).flatMap(([key, value]) =>
    key === 'all' || key === 'any' ? Array.isArray(value) ? value.flatMap(conditionKeys) : [] :
      key === 'not' ? conditionKeys(value) : key === 'always' ? [] : [key]) : [];
}

export function normalizeEffect(effect: unknown, legacy = true): Record<string, unknown> | undefined {
  if (typeof effect === 'string' && scalar(effect) && legacy) return { outcome: effect };
  if (!object(effect) || !Object.keys(effect).length) return;
  const slots: Record<string, unknown> = Object.create(null);
  for (const [slot, value] of Object.entries(effect)) {
    if (slot === 'state') {
      if (typeof value === 'string' && legacy) slots.state = value === 'unchanged' ? 'keep' : { set: value };
      else if (value === 'keep' || object(value) && Object.keys(value).length === 1 &&
          (scalar(value.set) || typeof value.copy === 'string' && scalar(value.copy))) slots.state = value;
      else return;
    } else if (slot === 'sends' && Array.isArray(value) && value.every(x => typeof x === 'string' && scalar(x))) {
      slots.sends = [...value].sort();
    } else if (slot === 'request' ? typeof value === 'boolean' : scalar(value) ||
        object(value) && typeof value.value === 'number' && scalar(value.value) &&
          typeof value.unit === 'string' && scalar(value.unit) && Object.keys(value).length === 2) {
      slots[slot] = value;
    } else if (slot === 'before' && Array.isArray(value) && value.length === 2 && value.every(x => typeof x === 'string' && scalar(x))) {
      slots.before = value;
    } else return;
  }
  return slots;
}

export function incompatible(a: Record<string, unknown>, b: Record<string, unknown>,
    left: Modality = 'must', right: Modality = 'must') {
  if (left === 'may' || right === 'may' || left === 'must_not' && right === 'must_not') return [];
  return Object.keys(a).filter(slot => {
    if (!Object.hasOwn(b, slot) || differentUnits(a[slot], b[slot])) return false;
    if (slot === 'before') {
      return left === right ? canonical(a.before) === canonical((b.before as string[]).slice().reverse()) :
        canonical(a.before) === canonical(b.before);
    }
    const same = canonical(a[slot]) === canonical(b[slot]);
    return left === right ? !same : same;
  }).sort();
}

export function differentUnits(a: unknown, b: unknown) {
  const unit = (value: unknown) => object(value) && typeof value.unit === 'string' ? value.unit : undefined;
  return unit(a) !== unit(b);
}

export function unresolvedPermission(a: unknown, b: unknown, left?: Modality, right?: Modality) {
  return (left === 'may' && right === 'must_not' || left === 'must_not' && right === 'may') &&
    canonical(a) === canonical(b);
}
