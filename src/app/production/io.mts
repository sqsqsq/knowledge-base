import type { Difference, Page } from '../../knowledge/records.mjs';
import type { Row, Scan, Work } from '../../knowledge/inventory.mjs';
import type { Program } from '../../knowledge/reconstruction/model.mjs';
import type { Member } from '../../ports/source.mjs';
import type { Input } from '../../ports/workspace.mjs';
import type { Configuration, Source } from '../configuration.mjs';
import type { advance, History, Observation, SourceVersion, Task } from './item.mjs';

type Step = ReturnType<typeof advance>;
export type Phase = 'listing' | 'scanning' | 'checking' | 'linking' | 'ready';
export type Checkpoint = { phase: Phase; source: number; cursor: number };
export type ScanPlan = { previous?: string; feedback?: unknown[] };
export type Chunk = Omit<Scan, 'items'> & { reused: string[] };
export type Links = { matches: { id: string; matches: string[] }[]; extra: Row[]; items: Work[]; transfers?: Scan['transfers'] };
export type Prepared = {
  key: string; patch: string; target: string; ref: string; base: string | null;
  changes: { id: string; path: string; before: string | null; after: string }[];
};
export type Target = Task['knowledge'];
export type Inspection = {
  mapping: Configuration; sourceRoots: Map<string, string>; knowledgeRoot?: string;
  sources: { id: string; kind: Source['kind']; status: string; commit?: string }[];
  knowledge: Target; gaps: string[]; problems: string[];
};
export type ScanStore = {
  pending(): { task: Task; state: Checkpoint; plan: ScanPlan } | undefined;
  progress(): Checkpoint & { revision: number; listed: number; scanned: number; batches: number };
  manifest(source: number, fixed: SourceVersion): SourceVersion;
  members(state: Checkpoint, limit: number): Member[];
  advance(state: Checkpoint, next: Checkpoint): void;
  include(source: SourceVersion, path: string): void;
  save(state: Checkpoint, count: number, chunk: Chunk): void;
  collect(): { scan: Scan; reused: string[] };
  link(state: Checkpoint, links: Links): Checkpoint;
  finish(state: Checkpoint, task: Task): void;
};

export type Production = {
  state: {
    newId(): string;
    fingerprint(): string;
    feedbackText(path: string): string;
    histories(workspace: string, id?: string, item?: string, allItems?: boolean): History[];
    create(task: Task, plan: ScanPlan): void;
    scan(workspace: string, task: string): ScanStore;
    record(task: Task, observation: Observation): Step;
    submit(task: Task, raw: string, proposal: { input: string; revision: number; key: string }, gaps: string[]):
      Step & { revision: number | null; replay: boolean; history: History };
    savePreparation(history: History, prepared: Prepared): void;
  };
  sources: {
    fix(source: Source): SourceVersion;
    check(source: SourceVersion, checkRevision: boolean): boolean;
    verify(task: Task, source: SourceVersion, scanned: Observation[], manual: Observation[],
      query: boolean): string[];
    list(task: Task, fixed: SourceVersion, state: Checkpoint, next: Checkpoint): Checkpoint;
    recheck(task: Task, fixed: SourceVersion, state: Checkpoint): void;
    snapshot(source: SourceVersion): string;
    read(task: string, source: SourceVersion, path: string, lines?: string): { observation: Observation; content?: string };
    readBatch(source: SourceVersion, members: Member[]): Map<string, Uint8Array>;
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
    patch(target: Target, pages: Page[], changes: Difference[], sources: string[]): Prepared;
    adoption(prepared: Prepared, target: Target, pages: Page[]): {
      result: string; records: { id: string; status: string }[]; commit?: string; base?: string | null;
    };
  };
};

export type Parsed = { format?: 'code' | 'markdown'; program?: Program; gap?: string; invalidAdapter?: boolean };
export type SourceDifference = {
  source: string; previous: string; current: string; status: 'ok' | 'partial'; limits: string[];
  changes: { kind: 'added' | 'removed' | 'changed' | 'renamed'; before?: string; after?: string }[];
};
