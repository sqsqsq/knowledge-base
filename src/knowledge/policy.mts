import type { RecordPage } from './records.mjs';
import { canonical } from '../shared/values.mjs';
import { incompatible, normalizeEffect, unique, type Priority } from './model/semantics.mjs';
import { collisions, decide, evaluateRule, separate, type Context, type RuleInput } from './judgment/decide.mjs';
import { approvals, precedence, ruleInput, usesFor } from './projection/clauses.mjs';

export { approvals };
export type { Context };

const result = <T,>(state: string, signal: string, detail: T) => ({ state, signal, detail });

function resolve(rows: RuleInput[], orders: Priority[], context: Context) {
  const checked = decide(rows, orders, context);
  const hit = checked.findings.filter(row => row.state === 'hit');
  const open = checked.findings.filter(row => row.state === 'unknown');
  const effective = hit.filter(row => row.authorized.some(slot => checked.values.some(value =>
    value.id === row.rule.id && value.slot === slot)));
  const effects = unique(effective.map(row => typeof row.rule.effect === 'string' ? row.rule.effect : canonical(row.rule.effect)));
  const detail = {
    hit: hit.map(row => ({ id: row.rule.id, effect: row.rule.effect })),
    excluded: checked.findings.filter(row => row.state === 'excluded').map(row => ({ id: row.rule.id, because: row.different })),
    open: open.map(row => ({ id: row.rule.id, need: row.missing, effect: row.rule.effect })),
    choices: effective.map(row => ({ id: row.rule.id, effect: row.rule.effect })),
    covered: checked.covered, conflicts: checked.disputes, cycles: checked.cycles, pending: checked.undecided,
    pendingSlots: hit.flatMap(row => row.pendingSlots ? [{ id: row.rule.id, slots: row.pendingSlots }] : []),
    outcomes: checked.values, effect: undefined as string | undefined,
  };
  if (checked.cycles.length) return result('conflict', 'priority_cycle', detail);
  if (checked.undecided.some(pair => pair.why === 'conditions')) return result('partial', 'conditions_missing', detail);
  if (checked.undecided.some(pair => pair.why === 'comparability' || pair.why === 'legacy_text')) {
    return result('partial', 'compatibility_unknown', detail);
  }
  if (checked.undecided.length || checked.limited) return result('partial', 'priority_unknown', detail);
  if (checked.disputes.length) return result('conflict', 'incompatible_effects', detail);
  if (hit.some(row => row.authorized.some(slot => Object.hasOwn(row.pendingSlots ?? {}, slot)))) {
    return result('partial', 'outcomes_missing', detail);
  }
  if (open.some(row => !row.authorized.length || row.authorized.some(slot =>
    !checked.covered.some(entry => entry.id === row.rule.id && entry.slot === slot)))) {
    return result('partial', 'conditions_missing', detail);
  }
  if (!effective.length) return result('missing', 'uncovered', detail);
  const fullyApproved = effective.every(row => !row.rule.structured && (row.rule.modality ?? 'must') === 'must' &&
    Object.keys(row.slots).every(slot => checked.values.some(value => value.id === row.rule.id && value.slot === slot)));
  if (fullyApproved && effects.length === 1) detail.effect = effects[0];
  return result('observed', 'determined', detail);
}

export function policy(records: RecordPage[], context: Context, snapshot: string) {
  const { approve, registry } = approvals(records);
  const uses = usesFor(records);
  const verified = { ...context, hasEvidence: (ref: string) => registry.get(ref)?.type === 'Evidence' &&
    (!context.hasEvidence || context.hasEvidence(ref)) };
  const pending: string[] = [];
  const deviations: unknown[] = [];
  const groups = new Map<string, { subject: string; rows: RuleInput[] }>();
  const observations: RuleInput[] = [];
  for (const page of records) {
    if (!page.controls) continue;
    for (const claim of page.claims ?? []) {
      if (!(claim.kind ?? page.kind) || claim.effect === undefined) continue;
      const row = ruleInput(page, claim, approve(page, claim), uses);
      if (row.kind !== 'requirement') {
        if (row.kind === 'implementation' && row.evidence.length && (row.support || row.evidence.every(verified.hasEvidence)) &&
          (claim.state?.length || page.stateless || claim.within?.state || page.within?.state)) observations.push(row);
        continue;
      }
      if (!row.effective) {
        pending.push(row.id + ' 缺少有效批准、原状态或可核条件');
        continue;
      }
      const key = page.controls;
      const group = groups.get(key) ?? { subject: page.controls, rows: [] };
      group.rows.push(row);
      groups.set(key, group);
    }
  }
  const orders = precedence(records);
  for (const edge of orders) if (!edge.verified) pending.push(edge.id + ' 优先关系缺少有效依据');
  const results = [];
  const comparisons = [...groups.values()].flatMap(group => group.rows.some(row => row.structured) ? [group] :
    unique(group.rows.map(row => row.scope)).map(scope =>
      ({ ...group, rows: group.rows.filter(row => row.scope === scope) })));
  for (const { subject, rows } of comparisons) {
    const scopes = unique(rows.map(row => row.scope));
    const scope = scopes.length === 1 ? scopes[0]! : null;
    const evidence = unique([...rows.flatMap(row => row.evidence),
      ...orders.filter(edge => rows.some(row => row.id === edge.over)).flatMap(edge => edge.evidence)]);
    const overlapCheck = collisions(rows, orders, verified);
    const overlap = overlapCheck.witnesses.length ? result('conflict', 'overlap', overlapCheck) :
      overlapCheck.unresolved.length || overlapCheck.limited ? result('partial', 'overlap_unresolved', overlapCheck) :
        result('observed', 'no_collision_in_sample', overlapCheck);
    const current = context.at ? resolve(rows, orders, verified) : undefined;
    for (const observation of observations) {
      if (observation.controls !== subject) continue;
      const { finding: observed, evidence: observedBasis } = evaluateRule(observation, verified);
      if (observed.state !== 'hit') continue;
      for (const effect of current?.detail.outcomes ?? []) {
        const rule = rows.find(row => row.id === effect.id)!;
        if (Object.hasOwn(observed.pendingSlots ?? {}, effect.slot) || separate(rule, observation) || observation.scope !== rule.scope && !(observation.structured && rule.structured)) continue;
        const actual = normalizeEffect(observation.effect);
        if (actual && incompatible({ [effect.slot]: effect.value }, actual, effect.modality).includes(effect.slot)) {
          deviations.push({ subject, scope: rule.scope, ref: observation.id, slot: effect.slot,
            requirement: typeof rule.effect === 'string' ? rule.effect : effect.value,
            implementation: typeof observation.effect === 'string' ? observation.effect : actual[effect.slot],
            evidence: unique([...(observedBasis.get(effect.slot) ?? observation.evidence), ...effect.evidence]),
            conditions: context.values });
        }
      }
    }
    if (!current || current.state !== 'observed') pending.push(subject + ' ' + (current?.signal ?? '待提供目标日期'));
    results.push({ subject, scope, ...(scopes.length > 1 ? { scopes } : {}), snapshot, evidence, overlap, result: current });
  }
  return { results, pending: unique(pending), deviations };
}
