import type { ProjectionEvent } from './projection.mjs';

export const projectionFormat = 'kb.projection/1' as const;

export type ProjectionView = {
  format: typeof projectionFormat;
  target: string;
  audience: string;
  snapshot: string;
  namespace: string;
  lineage: string;
  semanticVersion: string;
  knownAt: string;
  policy: string;
  restricted: boolean;
  revisions: string[];
};

export type ProjectionKey = Pick<ProjectionView, 'target' | 'audience' | 'snapshot'>;
type Access = { allowed?: string[]; withdrawn: string[] };
type Select =
  | { kind: 'inspect' }
  | { kind: 'member'; refs: string[]; names?: string[] }
  | { kind: 'rule'; ids: string[]; point?: { controls: string; event: string; stage: string } }
  | { kind: 'edge'; roots: string[]; relation: string; direction: 'in' | 'out' }
  | { kind: 'priority'; rules: string[] }
  | { kind: 'evidenceUse'; proofs: string[] }
  | { kind: 'search'; terms: string[]; types?: string[] };

export type ProjectionQuery = ProjectionKey & { access: Access; select: Select };
export type ProjectionSlice = { view: ProjectionView; events: ProjectionEvent[]; complete: boolean;
  /** Optional identity of the actual stored projection, if independently available at this exact source. */
  projectionDigest?: string };
export type ProjectionFailureStatus = 'unavailable' | 'denied' | 'version_mismatch' | 'inconsistent';
export class ProjectionReadFailure extends Error {
  constructor(readonly status: ProjectionFailureStatus, message: string = status) { super(message); }
}
/** Throw ProjectionReadFailure for known failures. Legacy undefined means no usable response. */
export type QueryProjection = (query: ProjectionQuery) => ProjectionSlice | undefined;

// Accepted only from a trusted host. The public V2 request has no identity, policy or channel flags.
export type PublishedView = ProjectionView & {
  exact: 'verified' | 'pending';
  search: 'verified' | 'pending';
  commitment: 'independent' | 'both';
  projectionDigest?: string;
  withdrawn?: string[];
};
export type EnterpriseBinding = {
  target: string;
  audience: string;
  tenant: string;
  reader: string;
  current: string;
  views: PublishedView[];
  allowed?: string[];
  withdrawn?: string[];
};
/** `complete: false` means the service knows that candidates are missing. An empty list only answers this one query. */
export type SearchAnswer = (ProjectionKey & { refs: string[]; complete?: boolean }) |
  { status: 'unavailable' | 'denied' | 'version_mismatch' };
/** `undefined` remains accepted from older adapters and means that no usable answer arrived. */
export type SearchCandidates = (query: ProjectionKey & { question: string; types?: string[] }) => SearchAnswer | undefined;

export type ProjectionFile = { view: ProjectionView; events: ProjectionEvent[]; digest: string };
