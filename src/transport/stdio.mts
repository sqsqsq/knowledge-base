import { readFileSync } from 'node:fs';
import type { Status } from '../ports/legacy-reading.mjs';

export const exitCodes: Record<Status | 'stale_input', number> = {
  stale_input: 4,
  ok: 0, partial: 0, no_match: 0, invalid_request: 2, denied: 3, version_mismatch: 4, unavailable: 5, unsupported: 5,
};

export function serveJson(dispatch: (input: unknown) => { status: keyof typeof exitCodes }) {
  let input;
  try {
    input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(0)));
  } catch {
    input = null;
  }
  const response = dispatch(input);
  process.stdout.write(JSON.stringify(response) + '\n');
  process.exitCode = exitCodes[response.status];
}
