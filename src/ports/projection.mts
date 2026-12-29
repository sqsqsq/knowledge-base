import type { Priority } from '../knowledge/model/semantics.mjs';
import type { Clause, Field, RecordPage } from '../knowledge/records.mjs';
import type { EdgeV2, MemberV2, PremiseV2, RuleV2 } from './reading.mjs';

export type FormalOrigin = { namespace: string; revision: string; path: string; blob: string };
export type FormalMember = {
  record: RecordPage; origin: FormalOrigin; content: string; body: string; visible: boolean;
  withheldRequirement?: boolean;
};
export type FormalIdentity = Pick<MemberV2, 'id' | 'page' | 'kind' | 'ref'> & { visible: boolean };
export type FormalUse = { member: string; witness: string; evidence: string[] };

export interface ProjectionSource {
  members(): Iterable<FormalMember>;
  lookup(ref: string, page?: string): FormalIdentity | undefined;
  owner(ref: string, page?: string): FormalIdentity | undefined;
  page(id: string): RecordPage | undefined;
  fields(ref: string, container?: FormalIdentity): FormalIdentity[];
  users(use: string): Iterable<FormalUse>;
}

export interface ProjectionState {
  hasMember(id: string): boolean;
  markMember(id: string): void;
  noteProof(proof: string, visible: boolean): void;
  proofUse(proof: string): boolean | undefined;
}

export type ProjectedPayload = {
  record?: RecordPage; content?: string; clause?: Clause; field?: Field; premise?: PremiseV2;
  evidence: string[]; point?: MemberV2['point'];
};
// Internal projection metadata. Serialized projections and member digests omit symbol keys.
export const projectedEvidenceIncomplete = Symbol('projected evidence incomplete');
export type ProjectedMember = { member: MemberV2; origin: FormalOrigin; payload: ProjectedPayload;
  accesses: string[]; limited: boolean; aliases: string[]; searchText?: string; [projectedEvidenceIncomplete]?: true };
export type ProjectedEdge = { key: string; edge: EdgeV2; owner: string; finishOwner?: string; accesses: string[] };
export type ProjectedRule = { id: string; controls?: string; event: string; stage: string;
  data: Omit<RuleV2, 'member' | 'priorities'>; accesses: string[] };
export type ProjectionEvent =
  | { kind: 'member'; value: ProjectedMember }
  | { kind: 'edge'; value: ProjectedEdge }
  | { kind: 'rule'; value: ProjectedRule }
  | { kind: 'gap'; root: string; relation: string; direction: 'in' | 'out'; owner: string }
  | { kind: 'priority'; rule: string; value: Priority; accesses: string[] }
  | { kind: 'evidenceUse'; proof: string; member: string };

export const legacyFieldKey = (page: string, name: string) => page + '.' + name;
