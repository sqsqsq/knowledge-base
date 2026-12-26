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
};
