import { changes, list, object, registration, scopes, text, type Binding, type Change,
  type Registration, type RuleRow, type Scope } from './legacy/consume-contract.mjs';
import { date, object as fields, scalar, type Inputs } from '../../knowledge/model/semantics.mjs';
import type { Checkpoint, Intent, Reply, Step } from '../../investigation/advance.mjs';
import type { RuleContextV2 } from '../../ports/reading.mjs';

import { consumeV2 } from '../../ports/access.mjs';

export { consumeV2 };

export type Use = 'explain' | 'learn' | 'impact' | 'regression' | 'compare' | 'requirement' | 'acceptance' | 'activation';
export const uses: Use[] = ['explain', 'learn', 'impact', 'regression', 'compare', 'requirement', 'acceptance', 'activation'];
export type InquiryPurpose = 'explain' | 'learn';
export type Actual = { revision: string; purpose: Use; content: string };
export type Stage = 'input' | 'artifact' | 'receive';
export type BoundActual = { stage: Stage; revision: string; digest: string; author?: string; where: string };
export type PointInputs = { controls: string; event: string; stage: string; use?: string; values: Inputs };
export type SuiteBinding = Binding & {
  checkpoint?: Checkpoint;
  readerScope?: string;
  replies?: Reply[];
  scope?: Scope[];
  changes?: Change[];
  actuals?: BoundActual[];
  canReview?: boolean;
  canAsk?: boolean;
  points?: PointInputs[];
  // The suite chooses the formal purposes to check. It can require more than one for the same result.
  formal?: { id: string; use: string; ref?: string; slot?: string; purpose: 'requirement' | 'acceptance' | 'activation'; at?: string }[];
};
export type ConsumeRequestV2 = {
  v: typeof consumeV2;
  requestId: string;
  target: string;
  task?: string;
  op: 'prepare' | 'verify' | 'receive';
  stage?: 'input' | 'artifact';
  goal: string;
  purpose?: InquiryPurpose;
  snapshot?: string;
  knownAt?: string;
  eventAt?: string;
  changes: Change[];
  scope: Scope[];
  values?: Inputs;
  progress?: Step;
  suggestion?: Step & { action: string; text: string; evidence: string[] };
  actual?: Actual;
};

export type ConsumeRegistrationV2 = Omit<Registration, 'rules'> & { rules: (RuleRow & { context?: RuleContextV2 })[] };

export type ConsumeResponseV2 = {
  v: typeof consumeV2;
  requestId: string | null;
  target: string | null;
  op: string | null;
  status: 'ok' | 'partial' | 'no_match' | 'invalid_request' | 'denied' | 'version_mismatch' |
    'unavailable' | 'unsupported' | 'stale_input';
  snapshot: string | null;
  findings: unknown[];
  gaps: string[];
  progress?: Step;
  next: Intent | null;
  check?: Record<string, unknown>;
  investigation?: {
    checkpoint?: Checkpoint; reopened: { id: string; reasons: string[] }[]; removed: string[];
    receipts: { action: string; kind: string; state: string; revision?: number }[];
    next: Intent[];
    stop: string;
  };
  registration?: ConsumeRegistrationV2;
  grounding?: { authority: string; complete: boolean; items: { id: string; digest: string }[] };
};

function step(value: Step) {
  return object(value) && text(value.item) && text(value.input) && Number.isSafeInteger(value.revision) && value.revision >= 0;
}

export function validV2(q: ConsumeRequestV2) {
  if (!object(q) || q.v !== consumeV2 || !text(q.requestId) || !text(q.target) || !text(q.goal) ||
      !['prepare', 'verify', 'receive'].includes(q.op) || !changes(q.changes) || !scopes(q.scope) ||
      q.purpose !== undefined && (q.op !== 'prepare' || q.task !== undefined || !['explain', 'learn'].includes(q.purpose)) ||
      q.task !== undefined && !text(q.task) || q.snapshot !== undefined && !text(q.snapshot) ||
      q.knownAt !== undefined && !date(q.knownAt) || q.eventAt !== undefined && !date(q.eventAt) ||
      q.progress !== undefined && !step(q.progress) ||
      q.suggestion !== undefined && (!step(q.suggestion) || !text(q.suggestion.action) ||
        !text(q.suggestion.text) || !list(q.suggestion.evidence)) ||
      q.values !== undefined && (!fields(q.values) || !Object.values(q.values).every(value => scalar(value) ||
        fields(value) && Object.keys(value).length === 2 && typeof value.value === 'number' &&
          scalar(value.value) && text(value.unit)))) return false;
  const allowed = ['v', 'requestId', 'target', 'task', 'op', 'goal', 'purpose', 'snapshot', 'knownAt', 'eventAt',
    'changes', 'scope', 'values', 'progress', 'suggestion'];
  if (q.op !== 'prepare') allowed.push('actual');
  if (q.op === 'verify') allowed.push('stage');
  return Object.keys(q).every(key => allowed.includes(key)) && (q.op === 'prepare' ||
    (q.op === 'receive' || q.stage === 'input' || q.stage === 'artifact') && !!q.actual &&
      object(q.actual) && text(q.actual.revision) && uses.includes(q.actual.purpose) &&
      typeof q.actual.content === 'string');
}

export function isRegistration(value: unknown): value is Registration {
  return registration(value as Registration);
}
