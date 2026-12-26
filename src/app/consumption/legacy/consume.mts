import type { Send } from '../../../ports/legacy-reading.mjs';
import { version, valid, text, type Request, type Response } from './consume-contract.mjs';
import { prepare } from './prepare.mjs';
import { verify } from './verify.mjs';
import { report, scopeAllowed } from './handoff.mjs';

export function consumeLegacy(input: unknown, send: Send) {
  const q = input as Request;
  const response: Response = {
    v: version, op: text(q.op) ? q.op : null, requestId: text(q.requestId) ? q.requestId : null,
    target: text(q.target) ? q.target : null, status: 'invalid_request', snapshot: null, findings: [], gaps: [], next: null,
  };
  if (!valid(q)) return response;
  try {
    const binding = q.task ? send.binding?.(q.target, q.task) : undefined;
    if (q.task && !binding) return { ...response, status: 'denied' as const };
    const original = binding?.registration ?? q.registration;
    if (q.op === 'receive' && !original || original && original.knowledge.target !== q.target) return response;
    const request = original ? { ...q, registration: original, scope: [
      ...original.scope.map(before => {
        const chosen = q.scope.find(row => row.use === before.use);
        return chosen && scopeAllowed(before, chosen, binding) ? chosen : before;
      }),
      ...q.scope.filter(row => !original.scope.some(before => before.use === row.use)),
    ] } : q;
    if (q.op !== 'prepare') response.check = report();
    const plan = prepare(q.op === 'receive' ? { ...request, snapshot: undefined } : request, send, response, binding);
    if (!plan) {
      response.findings = [];
      if (response.check) response.check.limited = response.gaps;
      return response;
    }
    if (q.op === 'prepare') return response;
    if (q.op === 'receive' && q.snapshot && q.snapshot !== response.snapshot && q.snapshot !== original?.knowledge.snapshot) {
      return { ...response, status: 'version_mismatch' as const, findings: [], next: null, progress: undefined };
    }
    const previous: Response = { ...response, findings: [], gaps: [], snapshot: null, next: null };
    const before = original && prepare({ ...request, scope: original.scope, changes: original.changes,
      snapshot: original.knowledge.snapshot, progress: undefined, answer: undefined }, send, previous, binding);
    if (original && !before) {
      return { ...response, status: previous.status, findings: [], next: null, progress: undefined,
        gaps: ['无法按当前权限核对原登记'], check: { ...report(), limited: ['无法核实原登记'] } };
    }
    verify(q, response, plan, binding, before);
    return response;
  } catch {
    return { ...response, findings: [], snapshot: null, status: 'unavailable' as const };
  }
}
