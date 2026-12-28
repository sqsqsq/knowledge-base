import { allocate } from './allocation.mjs';

// 样品移交
export function receive(sample, benches) {
  const destination = allocate(benches);
  if (!destination) return null;
  sample.bench = destination.id;
  return sample;
}
