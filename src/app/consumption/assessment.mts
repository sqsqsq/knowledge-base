import { canonical, digest } from '../../shared/values.mjs';
import type { Scope } from './legacy/consume-contract.mjs';
import { scopeAllowed } from './legacy/handoff.mjs';
import { decide } from '../../knowledge/judgment/decide.mjs';
import { condition, unique, type Inputs, type Priority } from '../../knowledge/model/semantics.mjs';
import type { ConsumeRegistrationV2, ConsumeRequestV2, SuiteBinding } from './contract.mjs';
import type { Findings, VisibleRule } from './reading.mjs';

export function scopeFor(q: ConsumeRequestV2, local: Findings, binding?: SuiteBinding): Scope[] {
  const registered = binding?.scope ?? binding?.registration?.scope ?? [];
  return local.scopes.map(scope => {
    const before = registered.find(row => row.use === scope.id);
    const proposed = q.scope.find(row => row.use === scope.id);
    const initial = before ?? { use: scope.id, owner: '原任务负责人',
      state: '待定' as const, reason: '原任务尚未确认用途', uses: scope.capabilities };
    // Supply current dependencies from the read. An old choice cannot add a new capability.
    if (before && canonical(unique(before.uses ?? scope.capabilities)) !== canonical(scope.capabilities)) {
      return { ...initial, state: '待定', decision: undefined, reason: '用途依赖变化，需复核选择', uses: scope.capabilities };
    }
    if (before?.decision && !scopeAllowed({ ...before, decision: undefined }, before, binding)) {
      return { ...initial, state: '待定', decision: undefined, reason: '原决定在当前时间或范围下无效', uses: scope.capabilities };
    }
    if (proposed && binding && scopeAllowed(initial, { ...proposed, uses: initial.uses }, binding)) {
      return { ...proposed, owner: initial.owner, uses: scope.capabilities };
    }
    return { ...initial, uses: scope.capabilities };
  });
}

const declaredUnknown = (row: VisibleRule) => (row.context?.unknown ?? []).map(item => typeof item === 'string' ? item : item.text);

export function rowFor(row: VisibleRule): ConsumeRegistrationV2['rules'][number] {
  const { member, clause, rule, priorities, context } = row;
  return { ...clause, ref: member.ref, evidence: rule.evidence, controls: rule.controls, event: rule.event,
    stage: rule.stage, time_basis: rule.time_basis, zone: rule.zone, within: rule.within, when: rule.when,
    state: rule.state, applies_to: rule.use, kind: rule.kind, modality: rule.modality, effective: rule.effective,
    priorities, structured: rule.structured, limitations: unique([...rule.limitations ?? [], ...declaredUnknown(row)]),
    ...(context ? { context, stateless: context.stateless, conditions: context.conditions, unknown: declaredUnknown(row) } : {}) };
}

export function meaning(row: VisibleRule, local: Findings) {
  const { evidence, effective, ...rule } = row.rule;
  const proof = (refs: string[]) => refs.map(ref => local.evidence.get(ref)?.member.digest).sort();
  const context = row.context;
  const { rev: _, evidence: __, ...clause } = row.clause;
  return {
    rule, clause, uses: row.uses, effective: effective && { ...effective, evidence: proof(effective.evidence ?? []) },
    evidence: proof(unique([...row.evidence, ...evidence])),
    context: context && { ...context,
      premises: context.premises.map(({ id, text, evidence }) => ({ id, text, evidence: proof(evidence) })),
      unknown: context.unknown.map(item => typeof item === 'string' ? item : { ...item, evidence: proof(item.evidence) }),
    },
    priorities: row.priorities.map(({ evidence, ...edge }) => ({
      ...edge, evidence: evidence.map(ref => local.evidence.get(ref)?.member.digest).sort(),
    })).sort((a, b) => a.id.localeCompare(b.id)),
  };
}

export const normalizedCondition = (row: VisibleRule) => condition(row.rule);

function contextInputs(base: Inputs, matches: NonNullable<SuiteBinding['points']>, use: string) {
  const values = new Map(Object.entries(base));
  const ambiguous = new Set<string>();
  for (const rows of [matches.filter(point => point.use === undefined), matches.filter(point => point.use === use)]) {
    for (const field of unique(rows.flatMap(point => Object.keys(point.values)))) {
      const variants = rows.map(point => Object.hasOwn(point.values, field) ? point.values[field] : undefined);
      const first = variants[0];
      if (first === undefined || variants.some(value => canonical(value) !== canonical(first))) {
        values.delete(field);
        ambiguous.add(field);
      } else {
        values.set(field, first);
        ambiguous.delete(field);
      }
    }
  }
  values.set('use', use);
  return { values: Object.fromEntries(values), ambiguousInputs: [...ambiguous].sort() };
}

export function assessment(local: Findings, scope: Scope[], values: Inputs | undefined, at?: string, points?: SuiteBinding['points']) {
  return scope.filter(row => row.state !== '不包含').flatMap(use => {
    const groups = new Map<string, VisibleRule[]>();
    for (const row of local.rules.filter(rule => rule.uses.includes(use.use))) {
      const { controls, event, stage, time_basis, zone } = row.rule;
      const group = canonical([controls, event, stage, time_basis, zone]);
      groups.set(group, [...groups.get(group) ?? [], row]);
    }
    return [...groups.values()].map(rows => {
      const { controls, event, stage, time_basis, zone } = rows[0]!.rule;
      const priorities = new Map<string, Priority>();
      for (const row of rows) for (const edge of row.priorities) {
        const missingEvidence = edge.missingEvidence || edge.evidence.some(ref => !local.evidence.has(ref));
        const valid = edge.verified && edge.evidence.length > 0 && !missingEvidence;
        const previous = priorities.get(edge.id);
        const priority = { ...edge, verified: valid, missingEvidence };
        priorities.set(edge.id, !previous || canonical(previous) === canonical(priority) ? priority : { ...priority, verified: false });
      }
      const verifiedRows = rows.map(row => ({ ...row.rule,
        use: [use.use],
        limitations: unique([...row.rule.limitations ?? [], ...declaredUnknown(row),
          ...row.rule.effective?.evidence?.some(ref => !local.evidence.has(ref)) ? ['批准依据未取得'] : []]),
      }));
      const point = canonical([controls, event, stage]);
      const coverage = controls && rows.every(row => row.searches.length) &&
        !local.limits.has(canonical([point, use.use])) && !local.limits.has(canonical([point, undefined])) ?
        'complete' : 'limited';
      const matches = (points ?? []).filter(point => point.controls === controls && point.event === event &&
        point.stage === stage && (point.use === undefined || point.use === use.use));
      const context = contextInputs({ ...(event ? { event } : {}), ...(stage ? { stage } : {}),
        ...(time_basis ? { time_basis } : {}), ...(zone ? { zone } : {}), ...values }, matches, use.use);
      const result = decide(verifiedRows, [...priorities.values()], { at, values: context.values, coverage });
      return { use: use.use, coverage, ...result, ambiguousInputs: context.ambiguousInputs };
    });
  });
}

export function consequences(local: Findings, scope: Scope[]) {
  const options = scope.map(row => {
    const visible = local.rules.filter(rule => rule.uses.includes(row.use));
    const values = unique(visible.map(({ rule, context, priorities }) => canonical({
      controls: rule.controls, condition: condition(rule, false), effect: rule.effect,
      kind: rule.kind, modality: rule.modality, from: rule.from, until: rule.until,
      approval: rule.effective && { scope: rule.effective.scope, from: rule.effective.from, until: rule.effective.until,
        when: rule.effective.when, slots: rule.effective.slots, authority: rule.effective.authority },
      priorities: priorities.map(({ evidence: _, ...edge }) => canonical(edge)).sort(),
      premises: context?.premises.map(({ id, text }) => canonical([id, text])).sort(),
    })));
    // One choice of use may rest on several relations. Each keeps the scope its author wrote and its own basis.
    const relations = local.scopes.find(known => known.id === row.use)!.relations
      .map(({ from: _, relation: __, ...edge }) => edge).sort((a, b) => a.ref.localeCompare(b.ref));
    return { use: row.use, owner: row.owner, state: row.state, capabilities: row.uses, relations, consequences: values,
      effects: visible.map(({ member, rule }) => ({ ref: member.ref, controls: rule.controls,
        event: rule.event, stage: rule.stage, results: rule.effect })) };
  });
  return options.sort((a, b) => a.use.localeCompare(b.use));
}

export function questionPrompt(local: Findings, scope: Scope[]) {
  const names = new Map(local.scopes.map(row => [row.id, row.name?.trim()]));
  const options = scope.map(row => row.use).sort().map(id => ({ id, label: names.get(id) || id }));
  const normalized = (label: string) => label.normalize('NFKC').toLowerCase();
  const groups = Map.groupBy(options, row => normalized(row.label));
  const labels = options.map(({ id, label }) => groups.get(normalized(label))!.length > 1 ? label + '（' + id + '）' : label);
  return '本次包含哪些用途？当前查到' + labels.join('、') + '，各用途的条件有差异。';
}

export function questionKey(local: Findings, q: ConsumeRequestV2, scope: Scope[], binding?: SuiteBinding) {
  const choices = consequences(local, scope);
  if (new Set(choices.map(row => canonical(row.consequences))).size < 2 ||
      !binding?.canAsk || local.gaps.length) return undefined;
  const stable = choices.map(({ effects: _, state: __, relations: ___, ...row }) => row);
  const changes = q.changes.map(row => canonical({ ...row, joins: row.joins && unique(row.joins) })).sort();
  return digest(canonical([q.target, q.task, q.goal, local.auth, binding.readerScope, local.semantics,
    changes, q.values, q.eventAt, binding.points, stable]));
}
