import type { Clause, RecordPage } from '../knowledge/records.mjs';
import type { Approval, Inputs, Priority } from '../knowledge/model/semantics.mjs';
import type { protocols } from './access.mjs';

export type Scope = { use: string; state: '包含' | '不包含' | '待定'; owner: string; reason: string;
  decision?: string; uses?: string[] };
export type Change = { kind: string; item: string; from: string; to: string; joins?: string[] };
export type RuleRow = Clause & { ref: string; applies_to?: string | string[]; controls?: string;
  stateless?: string; conditions?: RecordPage['conditions']; unknown?: string[]; approval?: RecordPage['approval'];
  effective?: Approval; priorities?: Priority[]; limitations?: string[]; structured?: boolean; slotLimits?: Record<string, string[]> };
export type Issue = { id: string; topic: string; disposition: 'use' | 'exclude' | 'pending'; scope: string;
  clauses: string[]; basis: string; version: string; reason: string; unresolved: string[]; options: string[];
  owner: string; affects: string[]; decision?: string; choice?: string };
/** Which version was read, from which objects, and whether words alone led to them. Made before 0.14.1, it does not say from where. */
export type Origin = { target: string; snapshot: string; starts?: string[]; unconfirmed?: true };
export type Registration = { knowledge: Origin; scope: Scope[]; changes: Change[]; rules: RuleRow[]; items: Issue[] };
export type Decision = { id: string; item: string; authority: string; choice: string; scope: string;
  from: string; until?: string | null; kind: 'approved' | 'temporary'; disposition?: 'use' | 'exclude' };
export type Binding = { task: string; at: string; decisions?: Decision[]; requirements?: Decision[];
  acceptance?: string[]; activation?: { id: string; scope: string; from: string }[];
  ranges?: Record<string, string[]>; registration?: Registration;
  review?: { revision: string; digest: string; reviewer: string; items: {
    ref: string; where: string; reason: string; contrast: string; result: 'consistent' | 'contradiction' | 'unknown';
  }[] } };
export type Step = { item: string; input: string; revision: number };
export type Progress = Step & { asked: boolean };
export type Request = {
  v: typeof protocols.consume; requestId: string; target: string; task?: string; snapshot?: string;
  op: typeof protocols.consumeOps[number]; stage?: 'input' | 'artifact'; goal: string;
  changes: Change[]; scope: Scope[]; values?: Inputs;
  progress?: Progress; answer?: Step & { suggestion: string; evidence: string[] };
  registration?: Registration; actual?: { revision: string; purpose: string; content: string };
};
export type Response = {
  v: typeof protocols.consume; requestId: string | null; target: string | null; op: string | null;
  status: 'ok' | 'partial' | 'no_match' | 'invalid_request' | 'denied' | 'version_mismatch' | 'unavailable' | 'stale_input';
  findings: unknown[]; gaps: string[]; snapshot: string | null;
  progress?: Progress; next: (Step & { kind: string; question: string }) | null;
  check?: Record<string, unknown>;
};
