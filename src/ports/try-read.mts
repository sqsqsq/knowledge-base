import type { Inputs } from '../knowledge/model/semantics.mjs';
import type { ConventionTaskPin } from './convention-workspace.mjs';
import type { ReadOp, RequestsV2, ReadStatus } from './reading.mjs';

export const trialReadOps = ['open', 'resolve', 'search', 'neighbors', 'rulesFor', 'fetch'] as const satisfies readonly ReadOp[];
export type TrialReadOp = typeof trialReadOps[number];
export type TrialQuery = { [Op in TrialReadOp]: { op: Op } & Omit<RequestsV2[Op], 'snapshot' | 'requestedSnapshot' | 'knownAt'> }[TrialReadOp];
export type TrialQuestion = { id: string; question: string; role: string; purpose: 'explain' | 'impact'; inputs?: Inputs };
type Envelope = { requestId: string; revision?: string };
export type TryReadRequest = Envelope & (
  { op: 'ask'; questions: TrialQuestion[] } |
  { op: 'read'; questionId: string; revision: string; query: TrialQuery } |
  { op: 'answer'; questionId: string; revision: string; answer: string; refs: string[]; unresolved: string[]; conditions?: string[] }
);
export type TrialStatus = ReadStatus | 'stale_input';
export type TrialSession = { task: string; session: string; questions: TrialQuestion[] };
export type TrialDisclosure = { record: string; type: string; member?: string; evidence?: {
  source: string; path: string; lines?: string; version?: string;
} };
export type TrialReaderGrant = {
  actor: string;
  scope: string;
  // This callback runs in the trusted host. It can use the current recipient's
  // rights over both a member and the evidence from which it was produced.
  disclose(entry: TrialDisclosure): boolean;
};
export type TrialAuthority = {
  reader(pin: ConventionTaskPin, session: string): TrialReaderGrant | undefined | Promise<TrialReaderGrant | undefined>;
  observer?(pin: ConventionTaskPin, session: string): TrialObserverGrant | undefined | Promise<TrialObserverGrant | undefined>;
};
export type TrialOriginal = { source: string; path: string; lines?: string };
export type TrialObserverGrant = {
  actor: string; scope: string;
  disclose(entry: TrialOriginal): boolean;
};
export type TrialObservationSession = { task: string; session: string; questions: TrialQuestion[] };
