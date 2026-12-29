import type { ProjectionView } from '../ports/enterprise-reading.mjs';
import type { Manifest, Page, Piece, Platform } from '../ports/legacy-reading.mjs';
import type { PublicationCoverageGap, PublicationReadback, ReadbackRequest } from '../ports/publication.mjs';
import type { RecordPage } from '../knowledge/records.mjs';

export type Content = Page & {
  // Stable identifiers of the records/clauses represented in this page.
  includes: string[];
  semantic: string;
  group?: string;
  commitment?: PublicationReadback['commitment'];
  coverageVersion?: string;
  input?: FormalStamp;
};
export type PublicationPartition = { object: string; path: string }[];
export type FormalStamp = { path: string; blob: string; read: string[]; wake: string[] };
export type FormalEntry = { stamp: FormalStamp; record?: RecordPage };
export type FormalCatalog = { source: string; revision: string; rows: FormalEntry[]; removed: string[]; replace: boolean };
export type FormalReader = {
  source: string;
  revision: string;
  byPath(path: string): { id?: string; stamp: FormalStamp } | undefined;
  stamp(id: string): FormalStamp | undefined;
  record(id: string): RecordPage | undefined;
  records(): Iterable<RecordPage>;
  dependents(term: string, limit: number): string[];
  drift(limit: number): string[];
};
export type FormalPublicationInput = {
  catalog?: FormalCatalog;
  reads: number;
  affected(target: Target, state: State, rollback: boolean, supplied?: Iterable<string>): Set<string> | undefined;
  projectionInput(selected?: ReadonlySet<string>): { records: RecordPage[]; stamps: Map<string, FormalStamp> };
};
export type FormalPublicationSource = {
  commit: string;
  head(): string | undefined;
  hasAncestor(revision: string, tip: string): boolean;
  at(revision: string, previous?: FormalReader, partition?: PublicationPartition): FormalPublicationInput;
};
export type PublicationSelection = { target: string; revision?: string; manifest?: string; items: string[]; preview?: boolean };
export type ProjectionWork = { mode: 'incremental' | 'full'; blobsRead: number; pagesProjected: number };

export type Group = { id: string; objects: string[]; pages: Content[]; removed: string[] };
export type Plan = {
  target: string; audience: string; revision: string; baseline: string | null; scope: string;
  groups: Group[]; omitted: string[]; rollback: boolean; key: string; limited: boolean; projection?: string;
  work?: ProjectionWork;
};
export type Request = {
  action: 'preview' | 'publish' | 'verify' | 'activate' | 'withdraw' | 'restore' | 'rollback' | 'retry' | 'resume';
  target: string; audience: string; revision?: string; key?: string; objects?: string[]; manifest?: string;
};
export type Receipt = { id: string; status: 'accepted' | 'processing' | 'unknown' | 'failed' | 'visible'; proof?: string };
export type Delivery = { id: string; plan: string; group: string; target: string; audience: string;
  revision: string; pieces: Piece[]; remove: string[] };
export type Observation = {
  baseline: string | null;
  exact: 'legacy' | 'visible' | 'unverified';
  search: 'visible' | 'unverified' | 'not_required';
  exactProof?: string;
  searchProof?: string;
  projectionSnapshot?: string;
  projectionDigest?: string;
  projectionView?: ProjectionView;
};
export type Candidate = {
  id: string;
  plan: Plan;
  groups: { group: Group; batch: string; status: Receipt['status']; checked?: boolean;
    reason?: string; promoted?: string; attempts?: Receipt[]; observation?: Observation; superseded?: boolean }[];
};
export type State = {
  version: number; active?: Manifest; versions: Manifest[]; candidates: Candidate[];
  withdrawn: string[]; floor: Record<string, string>; rollback?: string;
  // Earlier ledgers recorded only the manifest id. Keep those restrictions conservative.
  blocked?: (string | { snapshot: string; object: string; inherited?: true })[];
  formalCatalog?: FormalCatalog;
  activatedReadbacks?: { snapshot: string; observation: Observation }[];
};
export type LedgerSelection = {
  manifests?: 'active' | 'all' | 'headers' | 'none' | { snapshot: string };
  candidates?: 'pending' | 'all' | 'none' | { id: string };
  activatedReadbacks?: boolean;
};
// In-process compatibility for installed callers. A remote platform never receives an update callback.
export type Ledger = {
  read(key: string, selection?: LedgerSelection): State;
  update<T>(key: string, apply: (state: State) => T, selection?: LedgerSelection): T;
  formal?<T>(key: string, read: (catalog: FormalReader) => T): T | undefined;
};

export type ChangeRequest = {
  target: string; audience: string; revision: string; baseline: string; scope: string;
  // A mixed manifest carries its actual selected K revisions, never a substitute current K ref.
  current: { object: string; revision: string; digest: string }[];
  inFlight: string[];
};
export type PublicationChanges = Pick<ChangeRequest, 'target' | 'audience' | 'revision' | 'baseline' | 'scope'> & {
  // Complete set of changed output pages (including removals) and their required expanded pages.
  // Source approval, publication authority and actual readback remain independent.
  pages: string[];
  complete: boolean;
};

export type Target = {
  id: string; audience: string; mode: 'copy' | 'replace'; allowed?: string[];
  partition?: PublicationPartition;
  together?: string[][]; migrations?: string[][];
  authorize: (request: Request) => boolean;
  send: (delivery: Delivery) => Receipt;
  fetch: Platform['fetch']; search: Platform['search'];
  // Legacy v1 installations continue using fetch. New bindings may authorize the read side separately.
  authorizeRead?: (request: Omit<Request, 'action'> & { action: 'read' }) => boolean;
  readback?: PublicationReadback;
  // Read disclosed coverage from the original managed receipts at this exact K
  // revision and for this audience. The source workspaces need not be online.
  coverageGaps?: (request: ReadbackRequest & { view: Manifest }) => readonly PublicationCoverageGap[];
  coverageVersions?: Readonly<Record<string, string>>;
  // Trusted producer stages an immutable exact view under the supplied key. Readers only bind through the ledger.
  prepareReadback?: (draft: {
    view: Manifest; candidate: string; baseline: string | null; group: string; withdrawn: string[];
    coverageGaps?: readonly PublicationCoverageGap[];
  }) => void;
  // This installed target needs the verified candidate to remain readable until its formal snapshot is checked.
  retainVerifiedCandidate?: true;
  allowRetry?: (batch: string) => boolean;
  // Observes the original action. Only an explicit failed result authorizes nothing on its own.
  receipt?: (batch: string) => Receipt | undefined;
};
export type Publication = {
  ledger: Ledger; target: (alias: string) => Target | undefined;
  // In-process bridge for the exact P5 change/expansion set. Omit when coverage cannot be certified.
  changes?: (request: ChangeRequest) => PublicationChanges | undefined;
};
export const initial = (): State => ({ version: 0, versions: [], candidates: [], withdrawn: [], floor: {} });
