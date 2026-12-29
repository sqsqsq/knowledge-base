import { canonical } from '../../shared/values.mjs';
import { object, unique, type Support } from './semantics.mjs';

export const supportRefs = (value: Support) => unique([
  ...value.shared?.flat() ?? [], ...Object.values(value.slots ?? {}).flat(2),
]);

export function names(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 &&
    value.every(item => typeof item === 'string' && !!item.trim()) && new Set(value).size === value.length;
}

/** If a scoped limit cannot be mapped to the same result across all affected branches, keep the wider limit. */
export function validSlots(value: unknown, effects: (Record<string, unknown> | undefined)[]): value is string[] {
  return names(value) && effects.length > 0 && value.every(slot =>
    effects.every(effect => effect && Object.hasOwn(effect, slot) &&
      canonical(effect[slot]) === canonical(effects[0]?.[slot])));
}

/** A complete support declaration accounts for every result and exactly the existing clause citations. */
export function validSupport(value: unknown, slots: string[], citations?: string[]): value is Support {
  if (!object(value) || !slots.length || Object.keys(value).some(key => key !== 'shared' && key !== 'slots')) return false;
  const groups = (rows: unknown) => Array.isArray(rows) && rows.length > 0 && rows.every(names);
  if (Object.hasOwn(value, 'shared') && !groups(value.shared) ||
      Object.hasOwn(value, 'slots') && (!object(value.slots) || !Object.keys(value.slots).length ||
        Object.entries(value.slots).some(([slot, rows]) => !slots.includes(slot) || !groups(rows))) ||
      !value.shared && !slots.every(slot => value.slots && Object.hasOwn(value.slots, slot))) return false;
  const refs = supportRefs(value as Support);
  return refs.length > 0 && (citations === undefined || canonical(refs) === canonical(unique(citations)));
}

export function supportGroups(value: Support, slot: string) {
  return {
    shared: value.shared ?? [[]],
    local: value.slots && Object.hasOwn(value.slots, slot) ? value.slots[slot]! : [[]],
  };
}

export function* availableBases(value: Support, slot: string, available: (ref: string) => boolean) {
  const { shared, local } = supportGroups(value, slot);
  const usable = local.filter(group => group.every(available));
  for (const common of shared) if (common.every(available)) {
    for (const own of usable) yield unique([...common, ...own]);
  }
}

export function hasResultBasis(value: Support, slot: string, available: (ref: string) => boolean,
    matches: (refs: string[]) => boolean) {
  for (const group of availableBases(value, slot, available)) if (matches(group)) return true;
  return false;
}

export function coversSupport(value: Support, slots: string[], citations: string[]) {
  const available = new Set(citations);
  return slots.every(slot => hasResultBasis(value, slot, ref => available.has(ref), () => true));
}

export function combineSupport(before: Support, after: Support, slots: string[]) {
  const sameLocalScope = slots.every(slot =>
    Object.hasOwn(before.slots ?? {}, slot) === Object.hasOwn(after.slots ?? {}, slot));
  const shared = sameLocalScope && canonical(before.shared) === canonical(after.shared) ? before.shared : undefined;
  const combined = slots.flatMap<[string, string[][]]>(slot => {
    const left = supportGroups(before, slot);
    const right = supportGroups(after, slot);
    if (shared && !Object.hasOwn(before.slots ?? {}, slot)) return [];
    const alternatives = (groups: typeof left) => shared ? groups.local :
      groups.shared.flatMap(common => groups.local.map(own => unique([...common, ...own])));
    return [[slot, [...alternatives(left), ...alternatives(right)]]];
  });
  return mapSupport({ shared, slots: combined.length ? Object.fromEntries(combined) : undefined }, ref => ref);
}

export function mapSupport(value: Support, map: (ref: string) => string): Support {
  const groups = (alternatives: string[][]) => {
    const sorted = alternatives.map(group => unique(group.map(map)));
    return [...new Map(sorted.map(group => [canonical(group), group])).values()]
      .sort((left, right) => canonical(left).localeCompare(canonical(right)));
  };
  return {
    ...(value.shared ? { shared: groups(value.shared) } : {}),
    ...(value.slots ? { slots: Object.fromEntries(Object.entries(value.slots).map(([slot, rows]) => [slot, groups(rows)])) } : {}),
  };
}
