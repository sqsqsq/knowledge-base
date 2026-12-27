import type { ConventionFrame, ConventionRule, ConventionResult, ConventionEvidence, Identity, Scope, Value } from './conventions.mjs';

export const collaborationV = 1 as const;

export type ConventionGuidance = {
  question: string;
  scope: Scope;
  materials: readonly string[];
  counterexamples: readonly string[];
};

export type ConventionComposition = {
  // The installation's non-convention assembly and processing identities.
  assembly: string;
  processing: string;
  rules: readonly ConventionRule[];
  guidance: readonly ConventionGuidance[];
};

export type FormalConventions = { revision: string; composition: ConventionComposition };

export type SharedConventionProposal = {
  // The host projects a pinned local revision into this form. References are
  // opaque to the receiver and must pass its current disclosure policy.
  workspace: string;
  revision: string;
  evidence: readonly { purpose: 'support' | 'counterexample' | 'prior_path'; reference: string }[];
  change:
    | { kind: 'rule'; before: string | null; previous: ConventionRule | null; proposed: ConventionRule }
    | { kind: 'guidance'; proposed: ConventionGuidance };
};

export type AcceptedConventionProposal = { id: string; topic: string; proposal: SharedConventionProposal };
export type ProposalReceipt = Pick<AcceptedConventionProposal, 'id' | 'topic'>;

// All refs are immutable revisions, selected by the evaluator/installation ahead of
// the trial. authorization changes when permission or evidence eligibility changes.
export type ConventionTrialPolicy = {
  target: string;
  scope: string;
  authorization: string;
  evaluator: string;
  criteria: string;
  samples: string;
};

export type TrialBinding = {
  collaborationV: 1;
  policy: ConventionTrialPolicy;
  proposal: string;
  base: string;
  baseline: string;
  candidate: string;
};

export type ConventionTrial = {
  id: string;
  binding: TrialBinding;
  current: FormalConventions;
  candidate: ConventionComposition;
};

// The cross-domain response is deliberately small. reference is an opaque receipt
// from the authorized evaluation domain, not a locator for its private report.
export type ConventionTrialReceipt = {
  trial: string;
  reference: string;
  verdict: 'supported' | 'counterexample' | 'unknown';
};

export type ConventionMerge = {
  proposal: string;
  trial: string;
  reference: string;
  revision: string;
  combination: string;
};

export type ConventionQualification = {
  formal: FormalConventions;
  merge: ConventionMerge;
  binding: TrialBinding;
  evaluation: ConventionTrialReceipt;
  policy: ConventionTrialPolicy;
};

type Awaitable<T> = T | Promise<T>;

export interface ConventionCollaborationPort {
  collaborationV: 1;
  // Bound at the managed installation to an actual principal, target and workspace.
  // Resolve the exact prepared ConventionProposal or local guide in W. Preserve its
  // rule/before pair and resolve previous from managed history. Project only approved
  // material. Recheck grants at each operation, including recovery reads.
  localProposal(revision: string): Awaitable<SharedConventionProposal>;
  // Deduplicate on the bound target and id. Retain each admitted source, even for a shared topic.
  accept(entry: AcceptedConventionProposal): Awaitable<ProposalReceipt>;
  // Read admitted history and a complete, permitted combination for this scope.
  // When a required composition member cannot be read, deny the trial for that scope.
  read(proposal: string): Awaitable<{
    accepted: AcceptedConventionProposal; current: FormalConventions; policy: ConventionTrialPolicy;
  }>;
  // Dispatch only to the bound evaluation authority, using its preselected policy.
  trial(request: ConventionTrial): Awaitable<ConventionTrialReceipt>;
  reviewed(trial: string): Awaitable<ConventionTrialReceipt | undefined>;
  merged(proposal: string, trial: string): Awaitable<ConventionMerge | undefined>;
  // In the original review/merge transaction, check current authority, admission,
  // review permission, exact evaluation receipt and base ref. Commit and save the
  // result atomically under (proposal, trial). Expect stale_input on a lost race.
  merge(request: ConventionTrial, receipt: ConventionTrialReceipt): Awaitable<ConventionMerge>;
  // In one authorized read, resolve the exact formal revision, unexpired review
  // and current policy, including whether the evidence and ref remain eligible for activation.
  qualification(revision: string): Awaitable<ConventionQualification | undefined>;
}

export type TrialOutcome =
  | { state: 'value'; value: Value }
  | { state: 'unmatched' | 'outside' | 'absent' | 'needs_more' | 'conflict' };

export type ConventionTrialCase = {
  id: string;
  frame: ConventionFrame;
  checks: readonly { id: string; identity: Identity; expected: TrialOutcome; evidence: readonly string[] }[];
};

export type FrozenConventionTrial = {
  policy: ConventionTrialPolicy;
  cases: readonly ConventionTrialCase[];
  criterionEvidence: readonly ConventionEvidence[];
};

export type ConventionTrialReport = {
  binding: TrialBinding;
  verdict: ConventionTrialReceipt['verdict'];
  cases: {
    id: string;
    baseline: ConventionResult;
    candidate: ConventionResult;
    checks: {
      id: string; identity: Identity; expected: TrialOutcome;
      criterionEvidence: readonly string[];
      baseline: TrialOutcome; candidate: TrialOutcome;
      change: 'preserved' | 'recovered' | 'loss' | 'miss' | 'unknown';
    }[];
    unexpected: { baseline: Identity[]; candidate: Identity[] };
    unverified: Identity[];
    firstDifference?: string;
  }[];
  unverifiedScopes: { identity: Identity; revision: string; required: Scope; witnessed: Scope }[];
  gaps: {
    id: string;
    reason: 'material_unavailable' | 'processing_mismatch';
    baseline?: ConventionResult;
    candidate?: ConventionResult;
  }[];
  reason?: 'material_unavailable' | 'unverified_independence' | 'invalid_inventory';
};

export interface ConventionTrialPort {
  collaborationV: 1;
  // Resolve preselected immutable cases, source frames and criterion lineage using
  // the evaluator's own rights. This method receives no candidate or proposal.
  frozen(): Awaitable<FrozenConventionTrial | undefined>;
  // Independently bind usable rule evidence by exact composition and frame.
  // The host may restrict evidence or return no binding for incompatible assembly.
  basis(composition: ConventionComposition, frame: ConventionFrame): Awaitable<{
    evidence: readonly ConventionEvidence[];
    references: Readonly<Record<string, readonly string[]>>;
  } | undefined>;
  // Persist the private report and issue only an authorized, recoverable receipt.
  // Recheck the current policy and issuer on save and retrieval. No W/K/M writes.
  receipt(trial: string): Awaitable<ConventionTrialReceipt | undefined>;
  record(request: ConventionTrial, report: ConventionTrialReport): Awaitable<ConventionTrialReceipt>;
}
