import type { RecordPage } from './records.mjs';
import { conditionKeys, object } from './model/semantics.mjs';
import { declaredPrecedence } from './projection/clauses.mjs';

function predicateReferences(when: unknown): string[] {
  if (!object(when)) return [];
  return Object.entries(when).flatMap(([key, value]) =>
    key === 'all' || key === 'any' ? Array.isArray(value) ? value.flatMap(predicateReferences) : [] :
      key === 'not' ? predicateReferences(value) :
        key === 'use' ? [value].flat().filter((id): id is string => typeof id === 'string') : []);
}

const axes = (value: unknown) => [...conditionKeys(value), ...predicateReferences(value)];

export function effectReferences(effect: unknown) {
  if (!object(effect)) return [];
  const source = object(effect.state) && typeof effect.state.copy === 'string' ? [effect.state.copy] : [];
  const sequence = Array.isArray(effect.before) ? effect.before.filter((id): id is string => typeof id === 'string') : [];
  return [...source, ...sequence];
}

export function owners(rows: RecordPage[]) {
  const records = new Set(rows.map(row => row.id));
  const scenarios = new Map(rows.flatMap(row => (row.scenarios ?? []).map(item => [item.id, row.id] as const)));
  function lookup(id: string) {
    while (id) {
      if (records.has(id)) return id;
      if (scenarios.has(id)) return scenarios.get(id);
      const end = id.lastIndexOf('.');
      if (end < 0) break;
      id = id.slice(0, end);
    }
  }
  return (ref: string) => {
    const parts = ref.split('/');
    if (parts.length >= 3) return lookup(parts[1]!);
    if (parts.length === 2) return lookup(parts[0]!) ?? lookup(parts[1]!);
    return lookup(ref);
  };
}

export function dependencies(row: RecordPage) {
  return [
    ...[row.applies_to ?? []].flat(), ...(row.links ?? []).map(link => link.to),
    ...(row.claims ?? []).flatMap(clause => [...clause.depends_on ?? [], ...clause.premises ?? [],
      ...[clause.applies_to ?? []].flat(), ...axes(clause.when), ...axes(clause.within),
      ...effectReferences(clause.effect),
      ...clause.approval?.uses ?? [], ...axes(clause.approval?.when),
      ...(clause.approval?.authority ? [clause.approval.authority] : [])]),
    ...(row.scenarios ?? []).flatMap(scenario => [scenario.uses].flat()),
    ...Object.entries(row.conditions ?? {}).flatMap(([key, axis]) => axis.of ? [key, axis.of] : [key]),
    ...axes(row.when), ...axes(row.within), ...axes(row.approval?.when), ...row.approval?.uses ?? [],
    ...row.authorizes ?? [], ...[row.under ?? []].flat(),
    ...declaredPrecedence(row).flatMap(edge => [edge.over, ...edge.under, ...axes(edge.when), ...(edge.authority ? [edge.authority] : [])]),
    ...[row.controls, row.key?.field, row.over, row.authority, row.approval?.authority, row.version]
      .filter((id): id is string => !!id),
  ];
}

export function citations(row: RecordPage) {
  return [...new Set([
    ...row.evidence, ...(row.premises ?? []).flatMap(item => item.evidence ?? []),
    ...(row.scenarios ?? []).flatMap(item => item.evidence ?? []),
    ...(row.claims ?? []).flatMap(clause => clause.evidence ?? []),
    ...declaredPrecedence(row).flatMap(edge => edge.evidence ?? []),
    ...(row.fields ?? []).flatMap(field => field.evidence ?? []),
    ...(row.links ?? []).flatMap(link => link.evidence ?? []),
    ...(row.unknown ?? []).flatMap(limit => typeof limit === 'string' ? [] : limit.evidence ?? []),
  ])];
}
