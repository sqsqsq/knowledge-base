import type { Approval, Effect, Limit, Modality, Predicate, Scalar, Support, Window } from './model/semantics.mjs';
export type NumericRange = { unit: string; basis: string; precision: 'unrounded'; min?: number; max?: number };
export type Condition = { named: Scalar[]; rest?: string; of?: string; unseen?: string[]; range?: NumericRange };

export type Identity = { namespace: string; key: string; period: string };
export type Clause = {
  id: string; label: string; kind: string; text: string; scope: string;
  evidence: string[]; support?: Support; event?: string; state?: string[]; when?: Predicate | string;
  effect?: Effect | string | Record<string, unknown>; premises?: string[]; depends_on?: string[]; order?: string;
  from?: string; until?: string | null;
  status?: string; applies_to?: string | string[]; useUnresolved?: boolean; within?: Predicate; stage?: string; time_basis?: string;
  zone?: string; modality?: Modality; rev?: number; valid?: Window; approval?: Approval;
};
type Term = { version: string; name: string };
type Qualifier = { kind: string; scope: string; qualifier?: string; status?: string; text?: string; evidence: string[]; term?: Term };
export type Relation = Qualifier & { id: string; rel: string; to: string; role?: string };
export type Field = Qualifier & { id: string; name: string; value: unknown; unit?: string };
export type RecordPage = {
  id: string; type: string; name: string; identity?: Identity; aliases?: string[];
  term?: Term;
  evidence: string[]; fields?: Field[]; links?: Relation[]; claims?: Clause[];
  scenarios?: { id: string; name: string; uses: string | string[]; evidence: string[] }[];
  key?: { field: string; from?: string; retry?: string };
  applies_to?: string | string[]; controls?: string; stateless?: string;
  conditions?: Record<string, Condition>;
  premises?: { id: string; text: string; evidence?: string[] }[];
  states?: { id: string; name: string }[]; unknown?: (string | Limit)[];
  source?: string; version?: string; location?: string; digest?: string;
  status?: string; authority?: string; from?: string; until?: string | null;
  over?: string; under?: string | string[]; when?: Predicate; scope?: string;
  approval?: Approval;
  format?: 'kb.record/2'; kind?: string; modality?: Modality; event?: string; stage?: string;
  time_basis?: string; zone?: string; within?: Predicate; slots?: string[]; authorizes?: string[];
  precedence?: { id: string; rev?: number; over: string; under: string[]; when: 'intersection' | Predicate;
    slots: string[]; evidence: string[]; authority?: string }[];
};
export type Page = { path: string; record: RecordPage; text?: string; body?: string };
export type Difference = { id: string; path: string; before?: RecordPage; after: RecordPage; evidence: string[] };
export type Changes = {
  added: Difference[]; modified: Difference[]; unchanged: string[];
  excluded: { subject: string; why: string }[]; pending: string[]; unknown: string[];
  decisions: unknown[]; affected: string[]; retest: string[]; conflicts: unknown[];
  deviations: unknown[];
  blocked?: { record: string; member?: string; reason: 'pending' | 'conflict' }[];
};
