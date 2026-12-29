import { consume } from '../app/consumption/consume.mjs';
import { consumeLegacy } from '../app/consumption/legacy/consume.mjs';
import { consumeV2, protocols } from '../ports/access.mjs';
import type { ReadDomain } from '../ports/domain.mjs';
import type { ReadV2 } from '../ports/reading.mjs';
import { query } from './query-v1.mjs';
import type { Send } from '../ports/legacy-reading.mjs';

export function dispatch(input: unknown, send: Send, read?: ReadV2, domain?: ReadDomain) {
  const version = (input as { v?: unknown } | null)?.v;
  if (version === consumeV2) return consume(input, read, send.binding, domain);
  if (version === protocols.consume) return consumeLegacy(input, send);
  return query(input, send);
}
