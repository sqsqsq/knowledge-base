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

// Hash the same canonical JSON without joining a task's scan arrays into one string.
export function canonicalDigest(value: unknown) {
  const hash = createHash('sha256');
  let buffer = '';
  function write(text: string) {
    buffer += text;
    if (buffer.length >= 64 * 1024) {
      hash.update(buffer);
      buffer = '';
    }
  }
  function* values(item: unknown[] | Record<string, unknown>) {
    if (Array.isArray(item)) {
      for (const entry of item) yield { value: entry ?? null };
    } else {
      const keys = Object.keys(Object.fromEntries(Object.keys(item).sort().map(key => [key, true])));
      for (const key of keys) if (item[key] !== undefined) yield { key, value: item[key] };
    }
  }
  const stack: { values: ReturnType<typeof values>; end: string; first: boolean }[] = [];
  let item = value;
  for (;;) {
    if (item && typeof item === 'object') {
      const array = Array.isArray(item);
      write(array ? '[' : '{');
      stack.push({ values: values(item as Record<string, unknown>), end: array ? ']' : '}', first: true });
    } else write(JSON.stringify(item));
    let frame = stack.at(-1);
    while (frame) {
      const entry = frame.values.next();
      if (!entry.done) {
        if (!frame.first) write(',');
        frame.first = false;
        if (entry.value.key !== undefined) write(JSON.stringify(entry.value.key) + ':');
        item = entry.value.value;
        break;
      }
      write(frame.end);
      stack.pop();
      frame = stack.at(-1);
    }
    if (!frame) break;
  }
  return hash.update(buffer).digest('hex');
}

/** Windows PowerShell 5.1 pipes each Chinese character as `?` unless it is told otherwise. What arrives is valid text, only the content is gone. JSON that spells such a character out has lost nothing. */
export const garbled = (text: string) => !/[^\x00-\x7f]|\\u(?!00[0-7])[\da-f]{4}/iu.test(text) && /\?{3,}|^\s*\?+\s*$/u.test(text);
