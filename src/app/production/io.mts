import type { PreparedReading, ReadingPlan, ReadingStore } from '../../ports/layout.mjs';
import type { Difference, Page } from '../../knowledge/records.mjs';
import type { Row, Scan, Work } from '../../knowledge/inventory.mjs';
import type { Program } from '../../knowledge/reconstruction/model.mjs';
import type { Member } from '../../ports/source.mjs';
import type { Input } from '../../ports/workspace.mjs';
import type { Configuration, Source } from '../configuration.mjs';
import type { advance, History, Observation, SourceVersion, Task, validate } from './item.mjs';
import type { ConventionChecks, PreparedConventionUse } from './convention-use.mjs';
import type { CoveragePreparation } from './coverage-delivery.mjs';
import type { CoverageViews, reviewSourceCoverage } from './coverage.mjs';
import type { UseCheckCapture } from '../../ports/use-check.mjs';
import type { WriteStore } from './write-store.mjs';
import type { Member as FormalMember, Statement } from '../../knowledge/domain/statement.mjs';

type Step = ReturnType<typeof advance>;
export type Phase = 'listing' | 'scanning' | 'checking' | 'linking' | 'ready';
export type Checkpoint = { phase: Phase; source: number; cursor: number };
export type ScanPlan = { previous?: string; feedback?: unknown[] };
export type Chunk = Omit<Scan, 'items'> & { reused: string[] };
export type ReviewField = 'facts' | 'locations' | 'ranges' | 'localObservations' | 'items';
export type ScanProgress = Checkpoint & { revision: number; listed: number; scanned: number; batches: number };
export type ReviewPosition = { source: number; chunk: number; offset: number };
export type SurveyInput = { sources: SourceVersion[]; ranges: Scan['ranges']; rows: Row[];
  local: NonNullable<Scan['localObservations']>;
};
// A null scan means the requested file was outside the loaded work-item chunks.
export type ScopedRead = { source?: string; path?: string; evidence?: string; scan?: Scan | null };
export type Links = { matches: { id: string; matches: string[] }[]; extra: Row[]; items: Work[]; transfers?: Scan['transfers'] };
export type ScanParts = { chunks: Iterable<Chunk>; links: Iterable<Omit<Links, 'items'>>; work: Iterable<Work> };
export type Prepared = {
  key: string; patch: string; target: string; ref: string; base: string | null;
  conventionUses?: PreparedConventionUse[];
  conventionInput?: string;
  coverage?: CoveragePreparation;
  held?: string[];
  reading?: PreparedReading;
  /** Statements that go into K beside the records, by content. */
  domain?: { id: string; path: string; before: string | null; after: string }[];
  changes: { id: string; path: string; before: string | null; after: string }[];
};
export type Target = Task['knowledge'];
export type Inspection = {
  mapping: Configuration; sourceRoots: Map<string, string>; knowledgeRoot?: string;
  sources: { id: string; kind: Source['kind']; status: string; commit?: string }[];
  knowledge: Target; gaps: string[]; problems: string[];
};
/** Stored in place of a member's names while its content could not be read. No name is spelled this way. */
export const unreadKey = '?';
export type KeyCursor = { source: number; cursor: number };
export type KeyMember = { source: number; path: string };
export type ScanStore = {
  pending(): { task: Task; state: Checkpoint; plan: ScanPlan } | undefined;
  progress(): ScanProgress;
  readySummary(): { task: Task; progress: ScanProgress; item?: string; itemCount: number } | undefined;
  manifest(source: number, fixed: SourceVersion): SourceVersion;
  members(state: Checkpoint, limit: number): Member[];
  /** Read a single member from a ready task's frozen, authorized manifest. */
  member(source: string, path: string): Member | undefined;
  memberScan(source: number, paths: string[]): Scan;
  project<T>(read: (parts: ScanParts) => T): T;
  /** Where the rebuildable key lookup stopped, or nothing while the scan itself is unfinished. */
  keyCursor(): KeyCursor | undefined;
  saveKeys(from: KeyCursor, next: KeyCursor,
    rows: readonly { source: number; member: number; keys: ReadonlyMap<string, readonly number[]> }[]): void;
  unkeyed(limit: number): { source: number; ordinal: number; member: Member }[];
  rekey(rows: readonly { source: number; member: number; keys: ReadonlyMap<string, readonly number[]> }[]): void;
  findAll(groups: readonly { id: string; keys: readonly string[] }[]):
    { group: string; source: number; member: number; path: string; done: boolean; lines: number[][] }[];
  keyMembers(scope: readonly KeyMember[], limit: number, after?: KeyCursor): { source: number; ordinal: number; member: Member }[];
  findKeys(keys: readonly string[], limit: number, scope?: readonly KeyMember[],
    after?: ReadonlyMap<string, KeyCursor>): { members: number;
    matches: Map<string, { source: number; path: string; lines: number[] }[]>; next: Map<string, KeyCursor> };
  comparison<T>(read: (task: Task, revision: unknown, count: number, rows: ReviewRows) => T): T | undefined;
  advance(state: Checkpoint, next: Checkpoint): void;
  include(source: SourceVersion, path: string): void;
  readContext(at: Observation): Scan | undefined;
  surveyInput(uses?: string): SurveyInput | undefined;
  reviewRows<T>(field: ReviewField, read: (task: Task, revision: unknown,
    rows: ReviewRows) => T): T | undefined;
  save(state: Checkpoint, count: number, chunk: Chunk): void;
  collect(): { scan: Scan; reused: string[] };
  link(state: Checkpoint, links: Links): Checkpoint;
  finish(state: Checkpoint, task: Task): void;
};

export type Production = {
  captureUseCheck?(event: UseCheckCapture): void;
  conventions?: ConventionChecks;
  authoringAuthority?: string;
  authoringAccess?: ReadonlyMap<string, string>;
  /** Items whose originals this author may also open by position. */
  authoringOriginals?: ReadonlySet<string>;
  authoringBlocked?: boolean;
  /** Set for every command of a managed workspace. Settings kept in the workspace itself then decide nothing. */
  managed?: boolean;
  trialBlocked?: boolean;
  coverage?(check: Inspection, histories: History[], views?: CoverageViews): ReturnType<typeof reviewSourceCoverage>;
  state: {
    newId(): string;
    fingerprint(): string;
    feedbackText(path: string): string;
    taskIds(workspace: string, id?: string): { id: string; large: boolean }[];
    histories(workspace: string, id?: string, item?: string, allItems?: boolean, read?: ScopedRead): History[];
    recordedTask<T>(workspace: string, id: string,
      read: (task: Task, observations: Iterable<{ item: string; observation: Observation }>) => T): T | undefined;
    create(task: Task, plan: ScanPlan): void;
    scan(workspace: string, task: string): ScanStore;
    record(task: Task, observation: Observation): Step;
    submit(task: Task, raw: string, proposal: ReturnType<typeof validate>, gaps: string[]):
      Step & { revision: number | null; replay: boolean; history: History };
    savePreparation(histories: History[], prepared: Prepared): void;
    write?: WriteStore;
    trialReviewed?(workspace: string, task: string, revision: string): boolean;
  };
  sources: {
    fix(source: Source): SourceVersion;
    check(source: SourceVersion, checkRevision: boolean): boolean;
    verify(task: Task, source: SourceVersion, scanned: Observation[], manual: Observation[],
      query: boolean): string[];
    list(task: Task, fixed: SourceVersion, state: Checkpoint, next: Checkpoint): Checkpoint;
    recheck(task: Task, fixed: SourceVersion, state: Checkpoint, checkAccess?: boolean,
      options?: { allowUnavailableMembers?: boolean }): void;
    snapshot(source: SourceVersion): string;
    read(task: string, source: SourceVersion, path: string, lines?: string): { observation: Observation; content?: string;
      coverage?: { totalLines: number; remaining: string[] } };
    readBatch(source: SourceVersion, members: Member[]): { contents: Map<string, Uint8Array>; gaps: Map<string, string> };
    parseable(path: string): boolean;
    missingCached(source: SourceVersion, members: Member[]): Set<string>;
    linked(previous: SourceVersion, next: SourceVersion): boolean;
    differences(previous: SourceVersion[], next: SourceVersion[]): SourceDifference[];
  };
  syntax: {
    supported(inputs: Input[]): Map<string, Parsed>;
  };
  knowledge: {
    pages(target: Target): Page[];
    historical(root: string, commit: string, current: string): boolean;
    patch(target: Target, pages: Page[], changes: Difference[], sources: string[], reading?: ReadingPlan, statements?: Statement[]): Prepared;
    /** Judgements about objects that K holds at this revision, and how to open what it held before. */
    domain?(target: Target): { statements: Statement[]; problems: { path: string; reason: string }[]; history(ref: string): FormalMember | undefined };
    reading?: ReadingStore;
    patchIntact(prepared: Prepared): boolean;
    adoption(prepared: Prepared, target: Target, pages: Page[]): {
      result: string; records: { id: string; status: string }[]; commit?: string; base?: string | null;
    };
  };
};

export type Parsed = { format?: 'code' | 'markdown'; program?: Program; gap?: string; invalidAdapter?: boolean };
export type ReviewRows = (position: ReviewPosition, visit: (row: unknown, position: ReviewPosition) => boolean) => void;
export type SourceDifference = {
  source: string; previous: string; current: string; status: 'ok' | 'partial'; limits: string[];
  changes: { kind: 'added' | 'removed' | 'changed' | 'renamed'; before?: string; after?: string }[];
};
