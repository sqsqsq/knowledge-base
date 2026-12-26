import { createHmac, timingSafeEqual } from 'node:crypto';
import { canonical } from '../shared/values.mjs';
import { readScope } from './reading.mjs';
import type { RequestV2 } from '../ports/reading.mjs';

export function sealScope(key: Uint8Array, context: unknown) {
  return 'kb.scope/1:' + createHmac('sha256', key).update('kb.readable-scope/1\n').update(canonical(context)).digest('hex');
}

export function readCursor(key: Uint8Array, request: RequestV2, scope: string) {
  const bound = canonical([readScope(request), scope]);
  const mac = (tag: string) => createHmac('sha256', key).update('kb.cursor/1\n').update(bound).update('\n').update(tag).digest();
  function read(token?: string) {
    if (token === undefined) return { after: '', gaps: [] as string[] };
    const [data, signature, ...rest] = token.split('.');
    if (!data || !signature || rest.length || !/^[A-Za-z0-9_-]+$/.test(data) || !/^[A-Za-z0-9_-]{43}$/.test(signature)) return;
    const supplied = Buffer.from(signature, 'base64url');
    if (!timingSafeEqual(supplied, mac(data))) return;
    return JSON.parse(Buffer.from(data, 'base64url').toString('utf8')) as { after: string; gaps: string[] };
  }
  function write(after: string, gaps: string[]) {
    const data = Buffer.from(canonical({ after, gaps })).toString('base64url');
    return data + '.' + mac(data).toString('base64url');
  }
  return { read, write };
}
