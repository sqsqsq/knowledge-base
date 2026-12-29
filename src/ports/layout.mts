import type { Layout, LayoutProblem, LayoutTree, Unassigned } from '../knowledge/projection/layout.mjs';
import type { Page, RecordPage } from '../knowledge/records.mjs';
import type { Statement } from '../knowledge/domain/statement.mjs';
import type { DomainRow } from './domain.mjs';

export type ReadingTarget = { id?: string; root?: string; ref?: string; commit?: string; status: string };
/** A file the reviewed layout owns inside K. Formal records are reported separately and never appear here. */
export type ReadingFile = { path: string; op: 'add' | 'update' | 'remove'; kind: 'layout' | 'page'; from?: string;
  before: string | null; after: string | null };
export type ReadingConflict = { path: string; why: 'edited' | 'occupied' | 'extra' | 'layout'; text: string };
export type ReadingPlan = {
  layout: Layout; source: 'request' | 'formal' | 'suggested'; problems: LayoutProblem[]; unassigned: Unassigned[]; tree: LayoutTree;
  pages: ReadonlyMap<string, string>; guides: ReadonlyMap<string, string>; changes: ReadingFile[]; conflicts: ReadingConflict[];
  contents: Map<string, { before?: string; after?: string }>;
  home: { path: 'README.md'; exists: boolean; linked: boolean; add?: string };
};
export type ReadingInput = { target: ReadingTarget; pages: Page[]; layout?: Layout; records?: RecordPage[]; paths?: ReadonlyMap<string, string>;
  /** Approved judgements this batch adds or replaces. */ statements?: readonly Statement[] };
/** What a prepared patch says about the reading files it carries. */
export type PreparedReading = { format: 'kb.reading/1'; target: string; ref: string; base: string | null; layout: string; template: string;
  root: string; records: { id: string; path: string; before: string | null; after: string }[]; files: ReadingFile[]; conflicts: ReadingConflict[] };
export type ReadingCheck = { result: 'aligned' | 'not_seen' | 'differs' | 'not_enabled'; files?: { path: string; state: 'aligned' | 'not_seen' | 'modified' }[];
  stale: { path: string; op: string }[]; links: { checked: number; broken: { from: string; to: string }[] }; conflicts: ReadingConflict[];
  problems: LayoutProblem[]; unassigned: number };

export interface ReadingStore {
  /** The adopted layout, or what stands in its place. */
  adopted(target: ReadingTarget): { layout?: Layout; text?: string; problems: LayoutProblem[] };
  plan(input: ReadingInput): ReadingPlan;
  /** What approved judgements say about the records one reader may see. */
  judged(target: ReadingTarget, pages: Page[], shown: RecordPage[]): DomainRow[];
  check(target: ReadingTarget, pages: Page[], prepared?: PreparedReading): ReadingCheck;
  /** Writes a complete, openable tree inside W and returns its location. */
  preview(key: string, files: ReadonlyMap<string, string>): string;
  prepared(key: string): PreparedReading | undefined;
}
