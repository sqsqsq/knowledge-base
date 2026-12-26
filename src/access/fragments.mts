import { digest } from '../shared/values.mjs';
import type { Page, Piece } from '../ports/legacy-reading.mjs';

export function assemble(page: Page, parts: Piece[]) {
  const received = new Map<number, string>();
  let foreign = false;
  for (const part of parts) {
    if (part.object !== page.object || part.version !== page.version || part.digest !== page.digest) {
      foreign = true;
      continue;
    }
    if (!Number.isSafeInteger(part.index) || part.index < 1 || part.index > page.count || part.count !== page.count ||
        typeof part.content !== 'string' || received.has(part.index) && received.get(part.index) !== part.content) {
      return { mismatch: true };
    }
    received.set(part.index, part.content);
  }
  const missing: number[] = [];
  const ordered = [];
  for (let index = 1; index <= page.count; index++) {
    if (!received.has(index)) missing.push(index);
    else ordered.push(received.get(index)!);
  }
  const content = ordered.join('');
  if (missing.length ? foreign : digest(content) !== page.digest) return { mismatch: true };
  return { content, missing };
}
