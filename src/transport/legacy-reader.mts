import { query } from '../access/query-v1.mjs';
import type { Send } from '../ports/legacy-reading.mjs';
import { exitCodes, serveJson } from './stdio.mjs';

export function serve(send: Send, dispatch: (input: unknown, send: Send) => { status: keyof typeof exitCodes } = query) {
  return serveJson(input => dispatch(input, send));
}
