import type { Fact, Row } from '../knowledge/inventory.mjs';
import type { LocalObservation } from '../knowledge/reconstruction/local-observations.mjs';
import type { Clause } from '../knowledge/records.mjs';
import type { CoverageImpactPort } from '../app/production/coverage-impact.mjs';

export const sourceCoverageV = 1 as const;

export type CoveragePartition = { source: string; scope: string; snapshot: string };
export type CoveragePin = {
  workspace: string; task: string; processing: string;
  baseline: KnowledgeRevision | null;
  partitions: readonly CoveragePartition[];
};
export type KnowledgeRevision = { target: string; ref: string; revision: string };
export type CoverageAnchor = {
  id: string; kind: 'raw' | 'unmatched' | 'observation' | 'use' | 'message' | 'exit' | 'effect';
  source: string; scope: string; snapshot: string; path: string; evidence: readonly string[];
  rows: readonly Row[]; facts: readonly Fact[]; local: readonly LocalObservation[];
  raw?: { fullText: boolean; unread?: string[]; limitations: string[] };
};
export type CoverageQuestion = { root: string; relation: string; direction: 'in' | 'out' };
export type CoveredMeaning =
  | { kind: 'relation'; from: string; to: string; relation: string; role?: string; scope?: string; qualifier?: string }
  | { kind: 'rule'; controls: string; use: string; scope: string;
      event: string; state?: string[]; stage?: string; time_basis?: string; zone?: string;
      when: NonNullable<Clause['when']>; within?: Clause['within']; premises?: string[]; order?: string;
      effect: NonNullable<Clause['effect']> };
export type SourceAssertion = {
  anchor: string;
  // Separate reasons at one occurrence are independent obligations.
  reason: string;
  evidence: readonly string[];
  question?: CoverageQuestion;
} & (
  | { meaning: CoveredMeaning }
  | { exclusion: { because: string; basis: string } }
  | { unresolved: true }
);
export type SourceFrame = {
  pin: CoveragePin; anchors: readonly CoverageAnchor[];
  // Only source evidence registered and rechecked for this task is available.
  read(evidence: string): string | undefined;
};
export type RetainedCoverageCheck = {
  // An original review or adoption receipt, authorized for disclosure today.
  id: string; partition: CoveragePartition; question?: CoverageQuestion; meaning?: string;
};
export interface SourceCoverageHost {
  sourceCoverageV: 1;
  version?: string;
  authorize(pin: CoveragePin): boolean;
  // An installed interpreter observes pinned source material independently of W candidates and K.
  // Bind business identities and conditions here. The engine compares them against actual records.
  interpret?(frame: SourceFrame): readonly SourceAssertion[];
  // Explicitly close selected raw ranges after reviewing all verified text.
  closeRaw?(frame: SourceFrame): readonly string[];
  retained?(pin: CoveragePin): readonly RetainedCoverageCheck[];
  impact?: CoverageImpactPort;
}
