import type { EvidenceLocation, Expression, Span } from './model.mjs';
import type { Condition } from '../records.mjs';
import type { Effect } from '../model/semantics.mjs';
import type { Values } from './rules.mjs';
export type { Condition } from '../records.mjs';

export type Kind = 'entry' | 'exit' | 'state' | 'event' | 'use' | 'message' | 'gap';
export type Row = {
  id: string; kind: Kind; by: 'scan' | 'read'; evidence: string[];
  source?: string; path?: string; line?: number; column?: number; origin?: string;
  entry?: string; name?: string; how?: string; returns?: string; returnKind?: string; did?: string[];
  parameters?: string[]; output?: Expression;
  positional?: string[]; keywords?: string[];
  effects?: { writes: { owner: string; value?: string }[]; sends: string[]; calls?: string[]; incomplete?: boolean };
  clause?: string; status?: string; heading?: string; negations?: string[]; exceptions?: string[];
  table?: Record<string, string>; owner?: string; values?: string[]; conditions?: string[] | Record<string, Condition>;
  on?: string; uses?: string; result?: string; plan?: string; keys?: string[]; way?: string;
  reply?: { message: string; keys?: string[]; key?: string; event?: string }; correlation?: string[]; version?: string; where?: string; why?: string;
  affects?: string; when?: [string, boolean][]; flows?: string[]; matches?: string[];
  operation?: string; effect?: string; readsBeforeWrite?: boolean; target?: string;
  scope?: string; stateless?: string; event?: string; forEvent?: string; exitWhen?: Values; exitState?: string[];
  observedEffect?: Effect;
};
export type Fact = Span & {
  id: string; op: string; source: string; path: string; entry: string; text: string;
  evidence: string[]; when: [string, boolean][]; test?: string; predicate?: Expression; assignedName?: string;
  origin?: string;
  arguments?: { name: string | number; value: string | number | boolean | null }[];
  member?: { object: string; field: string };
  fromMember?: { object: string; field: string };
  declaration?: { name: string; mentions: string[] };
  regionEnd?: number;
  mayHandleRaise?: boolean;
};
export type Work = { item: string; question: string; rows: string[]; evidence: string[];
  investigation?: { kind: 'raw' | 'unmatched' | 'observation'; source: string; path: string; site?: string };
  advice?: { claims: import('../revisions.mjs').Claim[]; guidance: { text: string; evidence: string[] }[]; limitation?: string } };
export type Range = { source: string; snapshot: string; path: string; status: string;
  raw?: import('./source-survey.mjs').RawSurvey; localLimits?: string[];
  discovery?: import('./source-windows.mjs').SourceWindows & { version: string };
};
export type Scan = {
  inventory: Row[]; facts: Fact[]; locations: EvidenceLocation[]; ranges: Range[]; items: Work[];
  localObservations?: import('./local-observations.mjs').LocalObservation[];
  transfers?: import('./transfer.mjs').Transfer[];
};
export type Document = {
  source: string; path: string; text: string; origin?: string;
  row(kind: Kind, at: Span, data: Partial<Row>): Row;
  fact(at: Span, entry: string, op: string, text: string, when: [string, boolean][]): Fact;
  gap(at: Span, why: string, affects?: string): void;
};

export function scanEvidence(scan: Scan | undefined, item: string) {
  const work = scan?.items.find(entry => entry.item === item);
  return scan?.locations.filter(ref => !work || work.evidence.includes(ref.id)) ?? [];
}
