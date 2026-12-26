import { consumeV2 } from '../ports/access.mjs';

export function question(goal: string, target: string, indexed: boolean) {
  return indexed ? { v: consumeV2, op: 'prepare', requestId: 'personal', target, goal,
    purpose: 'explain', scope: [], changes: [] } :
    { v: 1, op: 'context', requestId: 'personal', target, question: goal };
}
