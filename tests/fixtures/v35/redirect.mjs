import { allocate } from './allocation.mjs';

export function redirect(sample, benches) {
  if (sample.sent) return sample.bench;
  const bench = allocate(benches);
  if (!bench) return null;
  sample.package = bench.bin;
  return sample.package;
}
