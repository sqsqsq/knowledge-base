import { isDeepStrictEqual } from 'node:util';

const accepted = status => status === 'complete' || status === 'reasonable-unknown';

export function compare(expected, observed) {
  if (!observed) return 'unobserved';
  if (observed.state === 'absent') {
    return observed.evidence === expected.evidence && observed.witness ? 'omitted' : 'insufficient-evidence';
  }
  if (expected.state === 'unknown' && observed.state !== 'unknown') return 'unsupported';
  if (expected.state === 'confirmed' && observed.state === 'unknown') return 'unresolved';
  const expectedFacts = expected.facts;
  const observedFacts = observed.facts ?? {};
  if (Object.hasOwn(expectedFacts, 'target') && Object.hasOwn(observedFacts, 'target')
    && !isDeepStrictEqual(expectedFacts.target, observedFacts.target)) return 'mislinked';
  if (Object.entries(observedFacts).some(([key, value]) => !Object.hasOwn(expectedFacts, key)
    || !isDeepStrictEqual(expectedFacts[key], value))) return 'incorrect';
  if (observed.evidence !== expected.evidence || !observed.witness) return 'insufficient-evidence';
  if (observed.state !== expected.state || !isDeepStrictEqual(observedFacts, expectedFacts)) return 'partial';
  return expected.state === 'unknown' ? 'reasonable-unknown' : 'complete';
}

// The caller supplies the expected applicable stages in chronological order.
export function compareTrace(expected, observed) {
  const stages = [];
  let previousCorrect = true;
  for (const [stage, expectation] of Object.entries(expected)) {
    const status = compare(expectation, observed[stage]);
    stages.push({ stage, status, eligible: previousCorrect });
    previousCorrect = accepted(status);
  }
  const first = stages.findIndex(({ status }) => status !== 'unobserved' && !accepted(status));
  return {
    stages,
    firstDifference: first < 0 ? null : stages[first].stage,
    unobservedBeforeDifference: first < 0 ? [] : stages.slice(0, first)
      .filter(({ status }) => status === 'unobserved').map(({ stage }) => stage),
    recoveredAt: first < 0 ? null : stages.slice(first + 1).find(({ status }) => accepted(status))?.stage ?? null,
  };
}
