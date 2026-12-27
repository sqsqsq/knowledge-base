import type { Registration, Scope } from './legacy/consume-contract.mjs';
import type { ConsumeRequestV2, Stage, SuiteBinding } from './contract.mjs';
import type { Findings } from './reading.mjs';
import { resultKey, verifyArtifact } from './artifact.mjs';

const sequence = ['input', 'artifact', 'delivery', 'receive'] as const;

export function traceHandoff(q: ConsumeRequestV2, current: Findings, prior: Findings | undefined,
    scope: Scope[], registration: Registration, binding: SuiteBinding, received: ReturnType<typeof verifyArtifact>) {
  const original = binding.registration;
  if (!original) return;
  const visibleRules = new Set(current.rules.map(row => row.member.id));
  const visibleProofs = new Set([...current.evidence.values()].map(row => row.member.id));
  const visibleUses = new Set(scope.map(row => row.use));
  const historical = prior && prior.snapshot === original.knowledge.snapshot && {
    ...prior,
    rules: prior.rules.filter(row => visibleRules.has(row.member.id)),
    scopes: prior.scopes.filter(use => visibleUses.has(use.id)),
    evidence: new Map([...prior.evidence].filter(([, row]) => visibleProofs.has(row.member.id))),
    restricted: prior.restricted || current.restricted,
  };
  const originalScope = original.scope.filter(row => visibleUses.has(row.use));
  type Difference = { stage: Stage; where: string; reason: string; ref?: string; use?: string; slot?: string;
    interval?: { after: Stage | null; atOrBefore: Stage } };
  const earliest = new Map<string, Difference>();
  const recovered = new Set<string>();
  const audited = new Set<string>();
  const extraChanges = new Set<string>();
  let lastVerified: Stage | null = null;
  let unverified = false;
  function remember(key: string, row: Difference) {
    if (!earliest.has(key)) earliest.set(key, unverified ? { ...row, interval: { after: lastVerified, atOrBefore: row.stage } } : row);
    recovered.delete(key);
  }
  const stages = sequence.map(stage => {
    function unobserved() {
      unverified = true;
      return { stage, state: 'unobserved' as const };
    }
    let actual;
    try {
      actual = stage === 'receive' ? q.actual : binding.readActual?.(stage);
    } catch {
      return unobserved();
    }
    if (!historical || !actual) return unobserved();
    const { check, handoff, wrongVersion, natural, changeKeys } = verifyArtifact({ ...q, actual }, historical, originalScope,
      registration, binding, historical, stage, stage !== 'receive');
    if (wrongVersion || !check.observed) return unobserved();
    const differences: Difference[] = [];
    for (const result of check.purposes) {
      const key = resultKey(result.ref, result.use, result.slot);
      if (['contrary', 'conflict', 'missing_basis'].includes(result.state)) {
        const row = { stage, where: result.where, reason: result.state, ref: result.ref, use: result.use, slot: result.slot };
        remember(key, row);
        if (natural) audited.add(key);
        differences.push(row);
      } else if (['supported', 'covered', 'excluded'].includes(result.state) && earliest.has(key)) {
        recovered.add(key);
      }
      if (check.usable && ['supported', 'covered', 'excluded'].includes(result.state)) {
        for (const repaired of [result.ref + '/' + result.use, result.where]) {
          if (earliest.has(repaired)) recovered.add(repaired);
        }
      }
    }
    for (const finding of [...check.lost, ...check.changed, ...check.extra, ...check.closed, ...check.switched]) {
      const row = { stage, where: finding.where, reason: finding.why };
      const key = handoff?.differences.get(finding);
      if (key) {
        audited.add(key);
        if (check.extra.includes(finding) && changeKeys?.has(key)) extraChanges.add(key);
      }
      remember(key ?? finding.where, row);
      differences.push(row);
    }
    const state = differences.length ? 'difference' as const : check.usable ? 'verified' as const : 'limited' as const;
    if (state === 'verified') {
      lastVerified = stage;
      unverified = false;
    } else if (state === 'limited' || check.limited.length || check.purposes.some(row => row.state === 'limited')) unverified = true;
    return { stage, state, receipt: check.observed };
  });
  return { stages, firstDifferences: [...earliest].map(([key, row]) => ({
    ...row, recovered: row.stage !== 'receive' && !!received.check.observed &&
      (received.natural ? !!received.handoff?.observed.has(key) ||
        received.check.usable && !audited.has(key) ||
        !!received.completeChanges && extraChanges.has(key) && !received.changeKeys?.has(key) : received.check.usable ||
        (audited.has(key) ? !!received.handoff?.observed.has(key) : recovered.has(key))),
  })) };
}
