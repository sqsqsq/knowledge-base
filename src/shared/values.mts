import { createHash } from 'node:crypto';

export class Problem extends Error {
  constructor(readonly result: 'invalid_arguments' | 'out_of_scope' | 'stale_input' | 'unavailable', message: string) {
    super(message);
  }
}

export function digest(value: string | Buffer) {
  return createHash('sha256').update(value).digest('hex');
}

export function canonical(value: unknown): string {
  return JSON.stringify(value, (_, item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
    return Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]));
  });
}
