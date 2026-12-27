import { conventionsV } from '../../ports/conventions.mjs';
import type { ConventionContribution, ConventionFrame, ConventionGroup, ConventionInputCheck, ConventionLookup, ConventionResult,
  ConventionRule, Identity, ManagedConventions, Observed, Operand, Operation, Scalar, Value } from '../../ports/conventions.mjs';
import { canonical, digest } from '../../shared/values.mjs';
import { conventionEvidence } from './evidence.mjs';
import { normalized, parseConventionRule, parseIdentity } from './format.mjs';
import { applyScope } from './scope.mjs';

type Computation =
  | { state: 'value'; value: Value; evidence: readonly string[]; lookup?: ConventionLookup }
  | { state: 'unmatched'; evidence: readonly string[]; lookup: ConventionLookup }
  | { state: 'needs_more'; reason: string; evidence: readonly string[]; lookup?: ConventionLookup };
type Bound = Pick<ManagedConventions['rules'][number], 'reference' | 'evidence'> & {
  rule?: ConventionRule; revision?: string;
};

const known = (value: Value, evidence: readonly string[] = []): Computation => ({ state: 'value', value, evidence });
const unknown = (reason: string, evidence: readonly string[] = [], lookup?: ConventionLookup): Computation =>
  ({ state: 'needs_more', reason, evidence, ...(lookup && { lookup }) });
const get = <T,>(record: Readonly<Record<string, T>>, key: string) =>
  Object.hasOwn(record, key) ? record[key] : undefined;

function evaluate(operation: Operation, operand: (input: Operand) => Computation,
    lookup: (table: string, key: readonly Scalar[], evidence: readonly string[]) => Computation): Computation {
  switch (operation.op) {
    case 'copy':
      return operand(operation.input);
    case 'tuple': {
      const parts = operation.items.map(operand);
      const evidence = parts.flatMap(part => part.evidence);
      const values: Scalar[] = [];
      for (const part of parts) {
        if (part.state !== 'value') return unknown('tuple_part_unresolved', evidence);
        if (Array.isArray(part.value)) return unknown('tuple_part_not_scalar', evidence);
        values.push(part.value as Scalar);
      }
      return known(values, evidence);
    }
    case 'select': {
      const evidence: string[] = [];
      for (const branch of operation.cases) {
        const tests = branch.when.map(test => {
          const input = operand(test.input);
          evidence.push(...input.evidence);
          return input.state === 'value' && !Array.isArray(input.value) ? test.values.includes(input.value as Scalar) : undefined;
        });
        if (tests.includes(false)) continue;
        if (tests.includes(undefined)) return unknown('selection_unresolved', evidence);
        const chosen = operand(branch.value);
        return { ...chosen, evidence: [...evidence, ...chosen.evidence] };
      }
      const chosen = operand(operation.otherwise);
      return { ...chosen, evidence: [...evidence, ...chosen.evidence] };
    }
    case 'member': {
      const input = operand(operation.input);
      if (input.state !== 'value') return input;
      if (Array.isArray(input.value)) return unknown('member_not_scalar', input.evidence);
      return known(operation.values.includes(input.value as Scalar), input.evidence);
    }
    case 'alias': {
      const input = operand(operation.input);
      if (input.state !== 'value') return input;
      if (Array.isArray(input.value)) return unknown('alias_not_scalar', input.evidence);
      const entry = operation.entries.find(row => row.from === input.value);
      if (entry) return known(entry.to, input.evidence);
      return operation.otherwise === 'identity' ? input : unknown('alias_unresolved', input.evidence);
    }
    case 'lookup': {
      const key = operand(operation.key);
      if (key.state !== 'value') return key;
      if (!Array.isArray(key.value) || !key.value.length) return unknown('lookup_key_unresolved', key.evidence);
      return lookup(operation.table, key.value, key.evidence);
    }
  }
}

export function recognizeConventions(binding: ManagedConventions | undefined, frame: ConventionFrame): ConventionResult {
  const { task, site, processing, unit } = frame;
  const scope = { conventionV: conventionsV, task, site, processing, unit };
  if (!binding || binding.conventionV !== conventionsV) return { ...scope, status: 'unsupported', groups: [] };
  if (!processing || processing !== binding.processing) return { ...scope, status: 'version_mismatch', groups: [] };
  if (!binding.installation || !task || !site || !unit || !Array.isArray(binding.rules)) {
    return { ...scope, status: 'partial', groups: [] };
  }
  const basis = conventionEvidence(frame.evidence);
  const definitions = new Map<string, { identity: Identity; entries: Bound[] }>();
  for (const { rule: raw, reference, evidence } of binding.rules) {
    let identity: Identity;
    try {
      identity = parseIdentity(raw.identity);
    } catch {
      // Without an identity the failure cannot be restricted to an output group.
      return { ...scope, status: 'partial', groups: [] };
    }
    const key = canonical(identity);
    const group = definitions.get(key) ?? { identity, entries: [] };
    try {
      const rule = parseConventionRule(raw);
      group.entries.push({ reference, evidence, rule, revision: digest(canonical(rule)) });
    } catch {
      group.entries.push({ reference, evidence });
    }
    definitions.set(key, group);
  }

  const observed = <T extends Value>(item: Observed<T> | undefined) =>
    item?.state === 'known' && basis.supports(item.evidence) ? item : undefined;

  function lookup(table: string, key: readonly Scalar[], evidence: readonly string[]): Computation {
    const source = get(frame.tables, table);
    const inquiry: ConventionLookup = { table, key, matches: [] };
    if (!source) return unknown('table_unavailable', evidence, inquiry);
    const rows = new Map<string, ConventionFrame['tables'][string]['rows'][number]>();
    const conflicting = new Set<string>();
    const coverage = observed(source.coverage);
    let complete = coverage?.value === 'complete';
    for (const row of source.rows) {
      if (!basis.supports(row.evidence)) {
        complete = false;
        continue;
      }
      const prior = rows.get(row.id);
      if (prior && canonical([prior.key, prior.value]) !== canonical([row.key, row.value])) {
        conflicting.add(row.id);
        complete = false;
        continue;
      }
      rows.set(row.id, prior ? { ...row, evidence: [...prior.evidence, ...row.evidence] } : row);
    }
    const matches = [...rows.keys()].sort().flatMap(id => {
      const row = rows.get(id)!;
      return !conflicting.has(id) && canonical(row.key) === canonical(key) ? [row] : [];
    });
    const refs = [...evidence, ...matches.flatMap(row => row.evidence)];
    inquiry.matches = matches.map(({ id, value }) => ({ id, value }));
    if (matches.length > 1) return unknown('ambiguous_registration', refs, inquiry);
    if (!complete) return unknown('selection_or_inventory_unresolved', refs, inquiry);
    const proof = [...refs, ...coverage!.evidence];
    return matches.length ? { state: 'value', value: matches[0]!.value, evidence: proof, lookup: inquiry } :
      { state: 'unmatched', evidence: proof, lookup: inquiry };
  }

  const active = new Set<string>();
  const resolved = new Map<string, ConventionGroup>();
  function contribution({ reference, rule, revision, evidence }: Bound): ConventionContribution {
    const inputs: ConventionInputCheck[] = [];
    if (!rule) return { reference, inputs, state: 'needs_more', reason: 'unsupported_rule', evidence: basis.summary([]) };
    function read<T extends Value>(from: 'context' | 'field', name: string, item: Observed<T> | undefined) {
      const visible = observed(item);
      const state = visible ? 'known' : item?.state === 'known' ? 'unverified' : item?.state ?? 'unchecked';
      inputs.push({ from, name, state });
      return visible;
    }
    function operand(input: Operand): Computation {
      if (input.from === 'literal') return known(input.value);
      if (input.from === 'rule') {
        const key = canonical(input.identity);
        const cyclic = active.has(key);
        const group = cyclic ? undefined : resolve(key);
        const usable = group?.state === 'value' &&
          group.contributions.some(item => item.revision === input.revision && item.state === 'value');
        inputs.push({ ...input, state: usable ? 'known' : 'unresolved' });
        return usable ? known(group.value!, group.contributions.flatMap(item => item.evidence.references)) :
          unknown(cyclic ? 'dependency_cycle' : 'predecessor_unresolved');
      }
      const item = get(input.from === 'field' ? frame.fields : frame.context, input.name);
      const visible = read(input.from, input.name, item);
      return visible ? known(visible.value, visible.evidence) : unknown('observation_unverified');
    }
    const applies = applyScope(rule.scope, Object.keys(frame.context), name => read('context', name, get(frame.context, name)));
    const region = { included: applies.included, unresolved: applies.unresolved };
    const start = () => ({ reference, revision, scope: region, inputs: normalized(inputs) });
    if (applies.state === 'outside') {
      return { ...start(), state: 'outside', evidence: basis.summary(applies.evidence) };
    }
    if (applies.state === 'unknown' || !reference || !basis.supports(evidence)) {
      return { ...start(), state: 'needs_more', reason: applies.state === 'unknown' ? 'scope_unresolved' : 'rule_basis_unverified',
        evidence: basis.summary(applies.evidence) };
    }
    const { evidence: consumed, ...outcome } = evaluate(rule.operation, operand, lookup);
    return { ...start(), ...outcome, evidence: basis.summary([...evidence, ...applies.evidence, ...consumed]) };
  }

  function resolve(key: string): ConventionGroup | undefined {
    if (resolved.has(key)) return resolved.get(key);
    const definition = definitions.get(key);
    if (!definition) return;
    active.add(key);
    const contributions = normalized(definition.entries).map(contribution);
    active.delete(key);
    const values = normalized(contributions.filter(item => item.state === 'value').map(item => item.value!));
    const unmatched = contributions.some(item => item.state === 'unmatched');
    const pending = contributions.some(item => item.state === 'needs_more');
    const state = values.length > 1 || values.length && unmatched ? 'conflict' :
      pending ? 'needs_more' : values.length ? 'value' : unmatched ? 'unmatched' : 'outside';
    const group: ConventionGroup = { identity: definition.identity, state, contributions,
      ...(state === 'value' && { value: values[0]! }) };
    resolved.set(key, group);
    return group;
  }
  const groups = [...definitions.keys()].sort().map(key => resolve(key)!);
  const status = groups.some(group => group.state === 'needs_more' || group.state === 'conflict') ? 'partial' : 'ok';
  return { ...scope, installation: binding.installation, status, groups };
}
