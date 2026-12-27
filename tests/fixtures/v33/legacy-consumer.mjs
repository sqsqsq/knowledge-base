// The original use reads this literal key from the selected finding.
export function readLegacyReturn(finding) {
  return finding?.slots?.returns;
}

// Only compare a selected finding for this exact use and input. An absent finding
// and a missing value on a selected finding have different observable causes.
export function compareLegacyReturn(observation, finding) {
  if (!finding) return { status: 'unobserved' };
  const value = readLegacyReturn(finding);
  if (value === undefined) return { status: 'missing' };
  return { status: Object.is(value, observation.result) ? 'present' : 'different', value };
}
