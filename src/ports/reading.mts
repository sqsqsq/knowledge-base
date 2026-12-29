import type { Inputs, Priority } from '../knowledge/model/semantics.mjs';
import type { RuleInput } from '../knowledge/judgment/decide.mjs';
import type { Clause, Condition, Field, RecordPage } from '../knowledge/records.mjs';

import type { Limit } from '../knowledge/model/semantics.mjs';
import { providerV2Ops as readOps } from './access.mjs';
export { readOps };
// This advisory alone means the query is complete within the bound reader's visible subset.
export const authorizedScopeGap = '仅覆盖本次授权的读取范围';
type Envelope = { providerV: 2; requestId: string; target: string };
type Scope = { snapshot: string };
type Page = { pageSize?: number; cursor?: string };
export type PointQuery = { controls: string; event: string; stage: string; uses?: string[]; knownInputs?: Inputs };

export type RequestsV2 = {
  open: { requestedSnapshot?: string; purpose: string; knownAt?: string; eventAt?: string };
  resolve: Scope & Page & { refs?: string[]; names?: string[]; uses?: string[] };
  search: Scope & Page & { question: string; filters?: { types?: string[] } };
  neighbors: Scope & Page & { roots: string[]; relation: string; direction: 'in' | 'out' };
  rulesFor: Scope & Page & PointQuery;
  fetch: Scope & { refs: string[]; projection: 'record' | 'clause' | 'evidence' | 'content' | 'field' | 'premise' };
  history: Scope & Page & { subject: string; range: { from?: string; until?: string }; releaseHint?: string };
  diff: Scope & Page & { left: string; right: string; subject: string; question: string; inputs: Inputs; eventAt?: string; knownAt?: string };
  impact: Scope & Page & { before: string; after: string; changes: string[]; resultSlots?: string[]; depth?: number };
};
export type ReadOp = keyof RequestsV2;
export type RequestV2<Op extends ReadOp = ReadOp> = {
  [Key in Op]: Envelope & { op: Key } & RequestsV2[Key];
}[Op];

export type CoverageV2 = { scope: string; state: 'complete' | 'more' | 'limited' | 'unknown'; restricted?: boolean };
export type ReadStatus = 'ok' | 'no_match' | 'partial' | 'denied' | 'version_mismatch' |
  'unsupported' | 'unavailable' | 'invalid_request';
/** What this search returned. It never states whether the knowledge exists. */
export type CandidateState = 'hits' | 'empty' | 'limited';
export type MemberV2 = {
  id: string; ref: string; page: string; revision: string; digest: string;
  kind: 'record' | 'clause' | 'scenario' | 'relation' | 'premise' | 'field' | 'state' | 'key'; type: string; name: string;
  point?: Pick<RuleInput, 'controls' | 'event' | 'stage'>;
};
export type OpenV2 = {
  semanticVersion: string; capabilities: ReadOp[];
  // Issued by the trusted binding. Equality means the same authorized reading context and semantics.
  readableScope: string; retained?: { from?: string; until?: string };
};
export type EdgeV2 = { from: string; to: string; relation: string; ref: string;
  evidence: string[]; scope?: string; qualifier?: string; role?: string };
export type PremiseV2 = { id: string; ref: string; text: string; evidence: string[] };
export type RuleContextV2 = {
  stateless?: string; conditions?: Record<string, Condition>;
  premises: PremiseV2[]; unknown: (string | Limit)[];
};
export type RuleV2 = {
  member: MemberV2; clause: Clause; rule: RuleInput; priorities: Priority[]; evidence: string[]; context?: RuleContextV2;
};
export type FetchedV2 = { member: MemberV2; evidence: string[] } &
  ({ projection: 'record'; record: RecordPage } |
   { projection: 'clause'; clause: Clause; rule?: RuleInput; priorities?: Priority[]; context?: RuleContextV2 } |
   { projection: 'evidence'; record: RecordPage; content?: string } |
   { projection: 'content'; content: string } |
   { projection: 'field'; field: Field } |
   { projection: 'premise'; premise: PremiseV2 });
export type VersionV2 = { snapshot: string; knownAt: string; lineage: string; member: MemberV2 };
export type DifferenceV2 = { id: string; before?: MemberV2; after?: MemberV2;
  change: 'added' | 'removed' | 'content' | 'location' | 'unchanged'; basis: string[];
  meaning?: 'same' | 'changed' | 'unknown'; basisChanged?: boolean;
  results?: { before?: OutcomeV2[]; after?: OutcomeV2[]; changed?: boolean; missing?: { before: string[]; after: string[] } };
};
export type OutcomeV2 = { id: string; slot: string; value: unknown; modality: string; evidence: string[] };
export type ImpactV2 = { id: string; before: EdgeV2[]; after: EdgeV2[]; changed?: boolean; basis: string[]; paths?: { before: EdgeV2[][]; after: EdgeV2[][] } };

export type ItemsV2 = {
  open: OpenV2;
  resolve: MemberV2 & { reason: 'ref' | 'name' | 'alias' };
  search: MemberV2 & { source: 'indexed_content' };
  neighbors: EdgeV2;
  rulesFor: RuleV2;
  fetch: FetchedV2;
  history: VersionV2;
  diff: DifferenceV2;
  impact: ImpactV2;
};
export type ResponseV2<Op extends ReadOp = ReadOp> = {
  [Key in Op]: Envelope & {
    op: Key; snapshot: string | null; status: ReadStatus; items: ItemsV2[Key][];
    coverage: CoverageV2; gaps: string[]; nextCursor?: string; candidateState?: CandidateState;
  }
}[Op];

// The application binds the real principal before providing this transport.
export type Slice<T> = { items: T[]; next?: string; gaps: string[]; stale?: boolean; candidateState?: CandidateState;
  failed?: 'unavailable' | 'denied' | 'version_mismatch' };
export type SendV2 = (request: RequestV2) => unknown;
export type ReadV2 = <Op extends ReadOp>(request: RequestV2<Op>) => ResponseV2<Op>;
