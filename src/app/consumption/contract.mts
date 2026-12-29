import { changes, list, object, registration, scopes, text, type Binding, type Change,
  type Registration, type RuleRow, type Scope } from './legacy/consume-contract.mjs';
import { date, object as fields, scalar, type Inputs } from '../../knowledge/model/semantics.mjs';
import type { Checkpoint, Intent, Reply, Step } from '../../investigation/advance.mjs';
import type { CandidateState, CoverageV2, ReadStatus, RuleContextV2 } from '../../ports/reading.mjs';
import { validKnownAt } from '../../shared/reading-time.mjs';

import { consumeV2 } from '../../ports/access.mjs';
import type { DomainStarts } from './domain-starts.mjs';

export { consumeV2 };

export type Use = 'explain' | 'learn' | 'impact' | 'regression' | 'compare' | 'requirement' | 'acceptance' | 'activation';
export const uses: Use[] = ['explain', 'learn', 'impact', 'regression', 'compare', 'requirement', 'acceptance', 'activation'];
export type InquiryPurpose = 'explain' | 'learn';
export type Stage = 'input' | 'artifact' | 'delivery' | 'receive';
export type AttachmentIdentity = { id: string; where: string; revision: string; digest: string };
type ReadableFragment = { contentDigest: string; coverage: 'complete' | 'partial' };
export type ActualAttachment = AttachmentIdentity & (ReadableFragment & { content: string } |
  { coverage?: 'unreadable'; content?: never; contentDigest?: never });
export type Actual = { revision: string; purpose: Use; content: string; attachments?: ActualAttachment[] };
export type BoundActual = { stage: Stage; revision: string; digest: string; author?: string; where: string;
  purpose?: Use; attachments?: (AttachmentIdentity & { readable?: ReadableFragment })[] };
export type NaturalObservation = {
  revision: string;
  coverage: { attachment?: string; state: 'complete' | 'partial' | 'unreadable' }[];
  items: {
    id: string; where: string; attachment?: string; offset?: number; quote?: string;
    state?: 'observed' | 'unobserved' | 'unreadable'; conditions: string[];
    effects: { kind: 'assertion' | 'citation'; text: string; order?: number }[];
    unresolved: string[];
  }[];
};
export type NaturalCorrespondence = {
  observationRevision: string;
  observationDigest: string;
  rows: ({ item: string; effect: number; reason: string; contrast: string } & (
    { kind: 'rule'; ref: string; use: string; slot: string; value: unknown; conditions: unknown;
      modality?: 'must' | 'must_not' | 'may'; premises?: string[]; formalId?: string;
      disposition?: 'use' | 'exclude' | 'covered' | 'pending' } |
    { kind: 'scope'; value: Scope } | { kind: 'change'; value: Change } |
    { kind: 'issue'; value: Registration['items'][number] } | { kind: 'context' }
  ))[];
};
export type NaturalReview = {
  kind: 'natural'; stage: Stage; revision: string; digest: string; attachmentsDigest: string;
  reviewer: string; readerScope?: string; observation: NaturalObservation; correspondence?: NaturalCorrespondence;
};
type LegacyReview = NonNullable<Binding['review']> & { kind?: undefined };
export type PointInputs = { controls: string; event: string; stage: string; use?: string; values: Inputs };
export type SuiteBinding = Binding & {
  checkpoint?: Checkpoint;
  readerScope?: string;
  replies?: Reply[];
  scope?: Scope[];
  changes?: Change[];
  actuals?: BoundActual[];
  // The original suite supplies persisted bytes under the current task and reader.
  // Each read is still matched against the suite's existing actuals receipt.
  readActual?: (stage: Exclude<Stage, 'receive'>) => Actual | undefined;
  reviews?: (LegacyReview | NaturalReview)[];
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
  /** Entries found through `domainV`, only where that was negotiated. They name places to start. They choose no use and change nothing else. */
  domainStarts?: DomainStart[];
};
/** `via` repeats the question that led to `ref`, without its envelope. The reader asks it again before anything rests on the entry. */
export type DomainStart = { ref?: string; via: { op: 'lookup' | 'parents' | 'members' | 'successors'; [field: string]: unknown } };

export type ConsumeRegistrationV2 = Omit<Registration, 'rules'> & { rules: (RuleRow & { context?: RuleContextV2 })[] };

/** How the discovery search ended. It is not evidence for or against any business fact. */
export type SearchSummary = {
  status: ReadStatus; coverage: CoverageV2['state']; candidateState?: CandidateState;
  action: 'retry' | 'rebind' | 'refine' | 'resolve' | 'continue' | 'stop';
};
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
  search?: SearchSummary;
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
  domain?: DomainStarts;
  grounding?: { authority: string; complete: boolean; items: { id: string; digest: string }[] };
};

const envelope = ['domainV', 'requestId', 'target', 'snapshot', 'pageSize', 'cursor'];
const domainStart = (value: DomainStart) => object(value) && Object.keys(value).every(key => key === 'ref' || key === 'via') &&
  (value.ref === undefined || text(value.ref)) && object(value.via) && ['lookup', 'parents', 'members', 'successors'].includes(value.via.op) &&
  !envelope.some(key => Object.hasOwn(value.via, key));

function step(value: Step) {
  return object(value) && text(value.item) && text(value.input) && Number.isSafeInteger(value.revision) && value.revision >= 0;
}

const checksum = (value: unknown) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
export function attachmentIdentity(value: AttachmentIdentity) {
  return object(value) && text(value.id) && text(value.where) && text(value.revision) && checksum(value.digest);
}

export function validActual(value: Actual) {
  return object(value) && text(value.revision) && uses.includes(value.purpose) && typeof value.content === 'string' &&
    (value.attachments === undefined || Array.isArray(value.attachments) && value.attachments.every(attachment =>
      attachmentIdentity(attachment) && (attachment.content === undefined ?
        attachment.contentDigest === undefined && (attachment.coverage === undefined || attachment.coverage === 'unreadable') :
        typeof attachment.content === 'string' && checksum(attachment.contentDigest) &&
        (attachment.coverage === 'complete' || attachment.coverage === 'partial'))) &&
      new Set(value.attachments.map(attachment => attachment.id)).size === value.attachments.length);
}

export function validV2(q: ConsumeRequestV2) {
  if (!object(q) || q.v !== consumeV2 || !text(q.requestId) || !text(q.target) || !text(q.goal) ||
      !['prepare', 'verify', 'receive'].includes(q.op) || !changes(q.changes) || !scopes(q.scope) ||
      q.purpose !== undefined && (q.op !== 'prepare' || q.task !== undefined || !['explain', 'learn'].includes(q.purpose)) ||
      q.task !== undefined && !text(q.task) || q.snapshot !== undefined && !text(q.snapshot) ||
      q.knownAt !== undefined && !validKnownAt(q.knownAt) || q.eventAt !== undefined && !date(q.eventAt) ||
      q.progress !== undefined && !step(q.progress) ||
      q.domainStarts !== undefined && (q.op !== 'prepare' || !Array.isArray(q.domainStarts) || !q.domainStarts.length ||
        q.domainStarts.length > 16 || !q.domainStarts.every(domainStart)) ||
      q.suggestion !== undefined && (!step(q.suggestion) || !text(q.suggestion.action) ||
        !text(q.suggestion.text) || !list(q.suggestion.evidence)) ||
      q.values !== undefined && (!fields(q.values) || !Object.values(q.values).every(value => scalar(value) ||
        fields(value) && Object.keys(value).length === 2 && typeof value.value === 'number' &&
          scalar(value.value) && text(value.unit)))) return false;
  const allowed = ['v', 'requestId', 'target', 'task', 'op', 'goal', 'purpose', 'snapshot', 'knownAt', 'eventAt',
    'changes', 'scope', 'values', 'progress', 'suggestion'];
  allowed.push(q.op === 'prepare' ? 'domainStarts' : 'actual');
  if (q.op === 'verify') allowed.push('stage');
  return Object.keys(q).every(key => allowed.includes(key)) && (q.op === 'prepare' ||
    (q.op === 'receive' || q.stage === 'input' || q.stage === 'artifact') && !!q.actual && validActual(q.actual));
}

export function isRegistration(value: unknown): value is Registration {
  return registration(value as Registration);
}
