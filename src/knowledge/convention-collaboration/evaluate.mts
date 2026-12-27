import { compareConventionScopes, conventionRevision, recognizeConventions, summarizeConventionEvidence } from '../../api/conventions.mjs';
import { collaborationV } from '../../ports/convention-collaboration.mjs';
import type { ConventionComposition, ConventionTrial, ConventionTrialCase, ConventionTrialPort, ConventionTrialReport,
  FrozenConventionTrial, TrialOutcome } from '../../ports/convention-collaboration.mjs';
import type { ConventionFrame, ConventionResult, ConventionRule, Identity, ScopeRow } from '../../ports/conventions.mjs';
import { conventionsV } from '../../ports/conventions.mjs';
import { canonical, Problem } from '../../shared/values.mjs';
import { composition, exactTrial, same } from './compose.mjs';

function prepare(selected: ConventionComposition, installation: string) {
  return { selected, installation, rules: selected.rules.map(rule => ({ rule, reference: conventionRevision(rule) })) };
}

async function run(port: ConventionTrialPort, prepared: ReturnType<typeof prepare>, sample: ConventionTrialCase) {
  const { selected, installation, rules } = prepared;
  const { frame } = sample;
  const basis = await port.basis(selected, frame);
  if (!basis) return;
  const evidence = [...frame.evidence, ...basis.evidence];
  const result = recognizeConventions({
    conventionV: conventionsV,
    installation,
    processing: selected.processing,
    rules: rules.map(({ rule, reference }) => ({
      rule, reference, evidence: Object.hasOwn(basis.references, reference) ? basis.references[reference]! : [],
    })),
  }, { ...frame, evidence });
  return { result, evidence };
}

function outcomes(result: ConventionResult) {
  return new Map(result.groups.map(group => [canonical(group.identity), group] as const));
}

type Groups = ReturnType<typeof outcomes>;
const usable = ({ state }: { state: TrialOutcome['state'] }) => state === 'value' || state === 'unmatched';

function observed(groups: Groups, key: string): TrialOutcome {
  const group = groups.get(key);
  if (!group) return { state: 'absent' };
  return group.state === 'value' ? { state: group.state, value: group.value! } : { state: group.state };
}

function compare(sample: ConventionTrialCase, baseline: ConventionResult, candidate: ConventionResult) {
  const before = outcomes(baseline);
  const after = outcomes(candidate);
  const checks: ConventionTrialReport['cases'][number]['checks'] = sample.checks.map(({ id, identity, expected, evidence }) => {
    const key = canonical(identity);
    const baseline = observed(before, key);
    const candidate = observed(after, key);
    const previouslyCorrect = same(baseline, expected);
    const correct = candidate.state !== 'conflict' && same(candidate, expected);
    return { id, identity, expected, criterionEvidence: evidence, baseline, candidate,
      change: correct ? previouslyCorrect ? 'preserved' : 'recovered' :
        previouslyCorrect ? 'loss' : candidate.state === 'needs_more' ? 'unknown' : 'miss' };
  });

  const expected = new Set(sample.checks.map(check => canonical(check.identity)));
  const unexpected = { baseline: [] as Identity[], candidate: [] as Identity[] };
  const unverified: Identity[] = [];
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    if (expected.has(key)) continue;
    const original = observed(before, key);
    const selected = observed(after, key);
    if (selected.state !== 'conflict' && same(original, selected)) continue;
    const { identity } = (after.get(key) ?? before.get(key))!;
    if (usable(original) || original.state === 'conflict') unexpected.baseline.push(identity);
    if (usable(selected) || selected.state === 'conflict') unexpected.candidate.push(identity);
    else if (selected.state === 'needs_more' || usable(original)) unverified.push(identity);
  }
  const firstDifference = checks.find(row => row.change !== 'preserved')?.id ??
    unverified[0]?.output ?? (unexpected.candidate.length ? 'unexpected_groups' : undefined);
  return { id: sample.id, baseline, candidate, checks, unexpected, unverified, ...(firstDifference && { firstDifference }) };
}

type RuleWitnesses = Map<string, { rule: ConventionRule; rows: Map<string, ScopeRow> }>;

function countWitnesses(witnesses: RuleWitnesses, frame: ConventionFrame, compared: ReturnType<typeof compare>) {
  if (!witnesses.size) return;
  const checked = new Set(compared.checks.filter(check =>
    usable(check.candidate) && (check.change === 'preserved' || check.change === 'recovered'))
    .map(check => canonical(check.identity)));
  for (const group of compared.candidate.groups) {
    if (!checked.has(canonical(group.identity))) continue;
    for (const part of group.contributions) {
      const witness = part.revision && witnesses.get(part.revision);
      if (!witness || !usable(part)) continue;
      for (const row of part.scope?.included ?? []) {
        // The recognizer verified this row against a single frame. Its finite
        // conditions witness only the actual member tuple in that frame.
        const point: ScopeRow = Object.fromEntries(Object.entries(row).map(([axis, condition]) => {
          if (condition.kind !== 'members') return [axis, condition];
          const actual = frame.context[axis];
          return [axis, actual?.state === 'known' ? { kind: 'members', values: [actual.value] } : { kind: 'unknown' }];
        }));
        witness.rows.set(canonical(point), point);
      }
    }
  }
}

function unverifiedScopes(witnesses: RuleWitnesses): ConventionTrialReport['unverifiedScopes'] {
  return [...witnesses].flatMap(([revision, { rule, rows }]) => {
    const witnessed = [...rows.values()];
    const required = rule.scope.filter(row => !witnessed.length || !compareConventionScopes([row], witnessed).leftCovered);
    return required.length ? [{ identity: rule.identity, revision, required, witnessed }] : [];
  });
}

function criterionRoots(frozen: FrozenConventionTrial) {
  const cases = new Set<string>();
  const roots = new Set<string>();
  if (!frozen.cases.length) return;
  for (const sample of frozen.cases) {
    if (!sample.id || cases.has(sample.id) || !sample.checks.length) return;
    cases.add(sample.id);
    const identities = new Set<string>();
    const checks = new Set<string>();
    for (const item of sample.checks) {
      const identity = canonical(item.identity);
      if (!item.id || !item.identity.family || !item.identity.role || !item.identity.output ||
          identities.has(identity) || checks.has(item.id) || !item.evidence.length) return;
      identities.add(identity);
      checks.add(item.id);
      const summary = summarizeConventionEvidence(frozen.criterionEvidence, item.evidence);
      if (summary.unresolved || !summary.origins.length) return;
      for (const root of summary.origins) roots.add(root.origin);
    }
  }
  return roots;
}

async function report(port: ConventionTrialPort, request: ConventionTrial, frozen: FrozenConventionTrial | undefined):
    Promise<ConventionTrialReport> {
  const { binding, current, candidate } = request;
  const unknown = (reason: NonNullable<ConventionTrialReport['reason']>): ConventionTrialReport =>
    ({ binding, verdict: 'unknown', cases: [], unverifiedScopes: [], gaps: [], reason });
  if (!frozen) return unknown('material_unavailable');
  const independent = criterionRoots(frozen);
  if (!independent) return unknown('invalid_inventory');
  const baseline = prepare(composition(current.composition), binding.baseline);
  const selected = prepare(composition(candidate), binding.candidate);
  const installed = new Set(baseline.rules.map(({ reference }) => reference));
  const witnesses: RuleWitnesses = new Map(selected.rules.filter(({ reference }) => !installed.has(reference))
    .map(({ rule, reference }) => [reference, { rule, rows: new Map() }]));
  const cases: ConventionTrialReport['cases'] = [];
  const gaps: ConventionTrialReport['gaps'] = [];
  for (const sample of frozen.cases) {
    if (!sample.frame.task || !sample.frame.site || !sample.frame.unit || sample.frame.processing !== baseline.selected.processing) {
      gaps.push({ id: sample.id, reason: 'processing_mismatch' });
      continue;
    }
    const before = await run(port, baseline, sample);
    const after = await run(port, selected, sample);
    for (const run of [before, after]) {
      if (!run) continue;
      const roots = summarizeConventionEvidence(run.evidence, run.evidence.map(item => item.id)).origins;
      if (roots.some(root => independent.has(root.origin))) return unknown('unverified_independence');
    }
    if (before && after) {
      const compared = compare(sample, before.result, after.result);
      cases.push(compared);
      countWitnesses(witnesses, sample.frame, compared);
    } else {
      gaps.push({ id: sample.id, reason: 'material_unavailable',
        ...(before && { baseline: before.result }), ...(after && { candidate: after.result }) });
    }
  }
  const changes = cases.flatMap(item => item.checks.map(check => check.change));
  const scopeGaps = unverifiedScopes(witnesses);
  const verdict = changes.includes('loss') || changes.includes('miss') || cases.some(item => item.unexpected.candidate.length) ?
    'counterexample' : changes.includes('unknown') || cases.some(item => item.unverified.length) ||
      gaps.length || scopeGaps.length ? 'unknown' : 'supported';
  return { binding, verdict, cases, unverifiedScopes: scopeGaps, gaps };
}

export async function evaluateConventionTrial(port: ConventionTrialPort, request: ConventionTrial) {
  if (port?.collaborationV !== collaborationV || request.binding.collaborationV !== collaborationV) {
    throw new Problem('invalid_arguments', '独立复验版本不兼容');
  }
  if (!exactTrial(request)) throw new Problem('stale_input', '独立复验输入与固定组合不一致');
  const frozen = await port.frozen();
  if (frozen && !same(frozen.policy, request.binding.policy)) {
    throw new Problem('stale_input', '独立判据、材料或授权范围已变化');
  }
  const cached = frozen ? await port.receipt(request.id) : undefined;
  if (cached) {
    if (cached.trial !== request.id || !cached.reference) throw new Problem('unavailable', '独立复验回执不一致');
    return cached;
  }
  const result = await report(port, request, frozen);
  const receipt = await port.record(request, result);
  if (receipt.trial !== request.id || receipt.verdict !== result.verdict || !receipt.reference) {
    throw new Problem('unavailable', '独立复验回执与实际对照结果不一致');
  }
  return receipt;
}
