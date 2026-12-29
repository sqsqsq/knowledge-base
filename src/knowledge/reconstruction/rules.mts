import type { Effect, Limit, Predicate, Scalar, Support } from '../model/semantics.mjs';
export type { Effect, Limit } from '../model/semantics.mjs';

export type Values = Predicate;
export type RangeCell = { field: string; unit: string; lower?: number; upper?: number };
export type Branch = {
  id: string; exit: string; event?: string; state?: string[]; when: Values; effect: Effect;
  stage?: string; stageEvidence?: string[]; text?: string; revises?: string;
  replaces?: string; replaceWhole?: true; applies_to?: string | string[];
  checkedUses?: string[];
  evidence: string[]; support?: Support; depends_on?: string[]; premises?: string[]; order?: string;
};
export type Rule = {
  subject: string; form: 'rule'; kind: string; scope: string; text: string; evidence: string[];
  detail: {
    applies_to: string | string[]; controls: string; branches: Branch[]; stateless?: string;
    checkedUses?: string[];
    unknown?: Limit[];
    approval?: { authority: string | null; scope: string; from: string | null; until?: string | null };
  };
};
export type Cell = {
  id?: string;
  state?: string[]; event: string; when: Values; controls?: string;
  answer: 'unexplained' | 'unreachable'; why: string; evidence: string[];
};
export type Point = { state?: string; event: string; when: Record<string, Scalar>; controls: string; use?: string; stage?: string; range?: RangeCell };
export type Answer = Point & {
  effect: Effect; branch: string; rule: string; evidence: string[];
};
export type Frame = { scope: string; snapshot: string; subject: string; verified: Set<string> };
