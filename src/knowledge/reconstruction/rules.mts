import type { Effect, Limit } from '../model/semantics.mjs';
export type { Effect, Limit } from '../model/semantics.mjs';

export type Values = Record<string, string | string[]>;
export type Branch = {
  id: string; exit: string; event?: string; state?: string[]; when: Values; effect: Effect;
  replaces?: string; applies_to?: string | string[];
  checkedUses?: string[];
  evidence: string[]; depends_on?: string[]; premises?: string[]; order?: string;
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
export type Point = { state?: string; event: string; when: Record<string, string>; controls: string; use?: string };
export type Answer = Point & {
  effect: Effect; branch: string; rule: string; evidence: string[];
};
export type Frame = { scope: string; snapshot: string; subject: string; verified: Set<string> };
