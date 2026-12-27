import { compareConventionChange, compareConventions, conventionRevision, parseConventionRule } from '../../api/conventions.mjs';
import type { ConventionRule } from '../../ports/conventions.mjs';
import type { ConventionComposition, ConventionGuidance, ConventionTrial, SharedConventionProposal, TrialBinding } from '../../ports/convention-collaboration.mjs';
import { normalized, parseScope } from '../conventions/format.mjs';
import { canonical, digest, Problem } from '../../shared/values.mjs';

export const same = (left: unknown, right: unknown) => canonical(left) === canonical(right);
export const reference = (value: unknown) => digest(canonical(value));

function guidance(proposed: ConventionGuidance): ConventionGuidance {
  const { question, scope, materials, counterexamples } = proposed;
  if (typeof question !== 'string' || !question.trim() ||
      ![materials, counterexamples].every(list => Array.isArray(list) && list.length &&
        list.every(item => typeof item === 'string' && item.trim()))) {
    throw new Problem('invalid_arguments', '调查指引缺少问题、建议取材或区别性反例');
  }
  return { question, scope: parseScope(scope), materials: normalized(materials), counterexamples: normalized(counterexamples) };
}

function change(input: SharedConventionProposal['change']): SharedConventionProposal['change'] {
  if (input.kind === 'guidance') return { kind: 'guidance', proposed: guidance(input.proposed) };
  if (input.kind !== 'rule') throw new Problem('invalid_arguments', '不支持的协作提议类型');
  const { before, previous } = input;
  if ((previous === null ? null : conventionRevision(previous)) !== before) {
    throw new Problem('stale_input', '受管前版与提议记录不一致');
  }
  const proposed = parseConventionRule(input.proposed);
  if (previous && !same(previous.identity, proposed.identity)) {
    throw new Problem('invalid_arguments', '技术约定修订须沿用原受管身份');
  }
  return { kind: 'rule', before, previous: previous === null ? null : parseConventionRule(previous), proposed };
}

export function admittedProposal(input: SharedConventionProposal): SharedConventionProposal {
  if (!input.workspace || !input.revision) throw new Problem('out_of_scope', '缺少受管工作区或本地修订');
  return {
    workspace: input.workspace,
    revision: input.revision,
    change: change(input.change),
    evidence: normalized(input.evidence.map(({ purpose, reference }) => ({ purpose, reference }))),
  };
}

export function composition(input: ConventionComposition): ConventionComposition {
  if (!input.assembly || !input.processing) throw new Problem('stale_input', '实际装配或处理版本未固定');
  return {
    assembly: input.assembly, processing: input.processing,
    rules: normalized(input.rules.map(parseConventionRule)),
    guidance: normalized(input.guidance.map(guidance)),
  };
}

export const conventionCombination = (input: ConventionComposition) => reference(composition(input));
export const trialId = (binding: TrialBinding) => reference(binding);

export function exactTrial(request: ConventionTrial) {
  const { binding, current, candidate } = request;
  return request.id === trialId(binding) && binding.base === current.revision &&
    binding.baseline === conventionCombination(current.composition) &&
    binding.candidate === conventionCombination(candidate) &&
    current.composition.assembly === candidate.assembly && current.composition.processing === candidate.processing;
}

type ThreeWay = ReturnType<typeof compareConventionChange>;
type Pair = ReturnType<typeof compareConventions>;

export type ConventionComparison =
  | { kind: 'guidance'; disposition: 'append' | 'reuse' }
  | { kind: 'rule'; changes: ThreeWay[]; overlaps: Pair[] };

function ruleChange(rules: readonly ConventionRule[], update: Extract<SharedConventionProposal['change'], { kind: 'rule' }>) {
  const { before, previous, proposed } = update;
  const peers = rules.filter(rule => same(rule.identity, proposed.identity));
  const exact = before === null ? undefined : peers.find(rule => conventionRevision(rule) === before);
  const affected = exact ? [exact] : peers.filter(rule =>
    previous === null || compareConventions(previous, rule).scope.relation !== 'disjoint');
  const changes = (affected.length ? affected : [null]).map(current =>
    compareConventionChange({ previous, proposed, current }));
  const comparison: ConventionComparison = { kind: 'rule', changes, overlaps: [] };
  const blocked = (result: ThreeWay | Pair) => result.disposition === 'conflict' || result.disposition === 'needs_more';
  if (changes.some(blocked)) return { comparison };

  const retained = rules.filter(rule => !affected.includes(rule));
  const revised = normalized(changes.flatMap(result => [...result.candidates]));
  // Check against other branches following a direct replacement as well as a merge.
  for (const updated of revised) for (const installed of retained) {
    if (!same(updated.identity, installed.identity)) continue;
    const overlap = compareConventions(installed, updated);
    if (blocked(overlap)) comparison.overlaps.push(overlap);
  }
  return comparison.overlaps.length ? { comparison } :
    { comparison, rules: normalized([...retained, ...revised]) };
}

export function compareProposal(current: ConventionComposition, proposal: SharedConventionProposal): {
  comparison: ConventionComparison; candidate?: ConventionComposition;
} {
  const base = composition(current);
  const update = change(proposal.change);
  if (update.kind === 'guidance') {
    const exists = base.guidance.some(item => same(item, update.proposed));
    return { comparison: { kind: 'guidance', disposition: exists ? 'reuse' : 'append' },
      candidate: { ...base, guidance: normalized([...base.guidance, update.proposed]) } };
  }
  const { comparison, rules } = ruleChange(base.rules, update);
  return { comparison, ...(rules && { candidate: { ...base, rules } }) };
}
