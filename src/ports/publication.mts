import type { DomainView } from './domain.mjs';
import type { ProjectionFile, ProjectionKey, QueryProjection } from './enterprise-reading.mjs';
import type { ProjectionEvent } from './projection.mjs';

export type PublicationCoverageGap = Omit<Extract<ProjectionEvent, { kind: 'gap' }>, 'kind'>;

export type ContentIdentity = { object: string; revision: string; digest: string; parts: number };
export type ReadbackRequest = {
  target: string;
  audience: string;
  // Candidate, expected active M, and affected group identify the proposed member combination.
  candidate: string;
  baseline: string | null;
  group: string;
  revision: string;
  members: ContentIdentity[];
  removed: string[];
  projectionSnapshot?: string;
};

export type ExactReadback = {
  target: string;
  audience: string;
  candidate: string;
  baseline: string | null;
  group: string;
  members: ContentIdentity[];
  removed: string[];
  projectionSnapshot?: string;
  coverage: ('body' | 'clauses' | 'evidence' | 'forward' | 'reverse' | 'directory')[];
  proof: string;
};

export type SearchReadback = {
  target: string;
  audience: string;
  candidate: string;
  baseline: string | null;
  group: string;
  members: ContentIdentity[];
  removed: string[];
  projectionSnapshot?: string;
  proof: string;
};

export type PublicationReadback = {
  // Fixed by managed target configuration before delivery. Remote calls carry only ReadbackRequest.
  commitment: 'independent' | 'both';
  exact: (request: ReadbackRequest) => ExactReadback | 'denied' | undefined;
  search?: (request: ReadbackRequest) => SearchReadback | 'denied' | undefined;
  projection?: {
    // Expected output of prepareReadback, obtained independently of the service being checked.
    expected: (key: ProjectionKey) => ProjectionFile | undefined;
    query: QueryProjection;
  };
  /** Judgements served beside the same snapshot. Set only where this target offers them. A group then waits until they read back whole.
   * `undefined` says that this version holds no judgements. A side that cannot be read throws. */
  domain?: { expected: (key: ProjectionKey) => DomainView | undefined; query: (key: ProjectionKey) => DomainView | undefined };
};
