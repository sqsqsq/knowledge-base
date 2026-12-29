import type { Predicate, Inputs } from '../knowledge/model/semantics.mjs';
import type { Identity } from '../knowledge/records.mjs';
import type { CoverageV2, ReadStatus } from './reading.mjs';

export { domainOps, domainV } from './access.mjs';
import type { domainOps } from './access.mjs';
export const domainViewFormat = 'kb.domain-view/1';
export type DomainOp = typeof domainOps[number];

type Envelope = { domainV: 1; requestId: string; target: string; snapshot: string; pageSize?: number; cursor?: string };
/**
 * A business moment with its zone. Without it only direct facts can be listed, each with its own time.
 * A reader who does not know which scopes or angles exist leaves them out, and every answer states its own.
 */
type Within = { space?: string; asOf?: string };
/** What lies further up or down is only one answer within one scope and one angle. */
type Along = { axis?: string; depth?: 'direct' } | { space: string; axis: string; depth: 'all' };
export type DomainRequest = Envelope & (
  | { op: 'lookup'; name: string; language?: string } & Within
  | { op: 'lookup'; external: Identity } & Within
  | { op: 'parents'; subject: string } & Within & Along
  | { op: 'members'; parent: string } & Within & Along
  | { op: 'members'; group: string; axis?: string } & Within
  | { op: 'members'; term: { version: string; name: string } } & Within
  | { op: 'successors'; sourceRef: string; values?: Inputs } & Within
  | { op: 'successors'; sourceId: string; values?: Inputs } & Within
  | { op: 'explain'; statement: string } & Within);

type Valid = { from: string | null; until: string | null };
export type Pointer = { id: string; ref: string };
/** An object as it stands in this snapshot, with the statement that says what it is. */
export type Endpoint = Pointer & { definition: string };
type Row = { id: string; ref: string; digest: string; space: string; valid: Valid; reason: string; basis: string[];
  /** Part of the basis is kept by a managed installation and is not opened here. */
  held?: true };
export type DomainRow = Row & (
  | { kind: 'label'; subject: Endpoint; label: string; language?: string }
  | { kind: 'source'; subject: Endpoint; external: Identity }
  | { kind: 'facet'; axis: string; subject: Endpoint; group: Endpoint }
  | { kind: 'is_a'; axis: string; subject: Endpoint; target: Endpoint }
  | { kind: 'evolution'; change: string; sources: string[]; /** The record that held each source, which is what access is given for. */ owners: string[]; destinations: { when: Predicate; members: Pointer[] }[] });
/** What one audience may read beside one snapshot. It repeats no business text. */
export type DomainView = {
  format: typeof domainViewFormat; target: string; audience: string; snapshot: string; semantics: 1; knownAt: string;
  rows: DomainRow[]; terms: (Pointer & { version: string; name: string })[]; digest: string;
};

export type Named = { id: string; ref: string; name: string; type: string };
export type Step = { statement: string; child: string; parent: string; space: string; axis: string; valid: Valid };
export type DomainItem =
  | Named & { matched: { by: 'name' | 'alias' | 'label' | 'source'; statement?: string; label?: string; language?: string; space?: string; valid?: Valid }[] }
  | Named & { direct: boolean; through: Step[]; path: Step[] }
  | Named & { statements: { statement: string; space: string; axis: string; valid: Valid }[] }
  | { statement: string; change: string; space: string; valid: Valid; reason: string; sources: string[];
      destinations: { when: Predicate; state: 'yes' | 'no' | 'unknown'; missing: string[]; members: Named[] }[] }
  | { statement: string; row: DomainRow };
export type DomainResponse = {
  domainV: 1; requestId: string | null; target: string | null; op: DomainOp | null; snapshot: string | null;
  status: ReadStatus; items: DomainItem[]; coverage: CoverageV2; gaps: string[]; nextCursor?: string;
};
/** What a trusted installation binds to one snapshot. A client never supplies any of it. */
export type DomainBinding = { view: DomainView; cursorKey: Uint8Array; scope: string;
  /** Access is given for a record. One member of it can be withdrawn on its own. */
  visible: (id: string, record?: string) => boolean };
export type OpenDomain = (key: { target: string; snapshot: string }) => DomainBinding | 'unsupported' | 'unavailable' | 'denied' | 'version_mismatch';
export type ReadDomain = (request: unknown) => DomainResponse;
