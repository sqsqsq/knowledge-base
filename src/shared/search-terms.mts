export function normalized(value: string) {
  return value.normalize('NFKC').trim().toLowerCase();
}

// The same normalization is used in the index and in queries. Whitespace and punctuation split terms.
export function tokens(value: string) {
  const result = new Set<string>();
  for (const run of normalized(value).match(/[\p{L}\p{N}]+/gu) ?? []) {
    const chars = Array.from(run);
    if (chars.length <= 2) result.add(run);
    for (let i = 0; i < chars.length - 1; i++) result.add(chars[i]! + chars[i + 1]!);
    if (chars.length > 2 && chars.length <= 32) result.add(run);
  }
  return [...result];
}
