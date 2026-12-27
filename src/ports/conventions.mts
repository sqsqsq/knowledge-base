export const conventionsV = 1 as const;

export type Scalar = null | boolean | number | string;
export type Value = Scalar | readonly Scalar[];
export type Identity = { family: string; role: string; output: string };
export type Condition =
  | { kind: 'members'; values: readonly Scalar[] }
  | { kind: 'irrelevant' }
  | { kind: 'unknown' };
export type ScopeRow = Readonly<Record<string, Condition>>;
export type Scope = readonly ScopeRow[];

export type Operand =
  | { from: 'literal'; value: Value }
  | { from: 'field' | 'context'; name: string }
  | { from: 'rule'; identity: Identity; revision: string };
export type Predicate = { input: Operand; values: readonly Scalar[] };
export type Operation =
  | { op: 'copy'; input: Operand }
  | { op: 'tuple'; items: readonly Operand[] }
  | { op: 'select'; cases: readonly { when: readonly Predicate[]; value: Operand }[]; otherwise: Operand }
  | { op: 'member'; input: Operand; values: readonly Scalar[] }
  | { op: 'alias'; input: Operand; entries: readonly { from: Scalar; to: Value }[]; otherwise: 'identity' | 'unknown' }
  | { op: 'lookup'; key: Operand; table: string };
export type ConventionRule = { conventionV: 1; identity: Identity; scope: Scope; operation: Operation };

export type EvidenceRoute = 'native' | 'read' | 'managed' | 'discovery';
export type OriginPosition = {
  source: string; snapshot: string; path: string; version: string; lines?: string; digest: string;
};
// Roots identify independent material, not files, executions, observation IDs or authors.
// Only the current scoped host can supply this catalog. Derived material follows its original roots.
export type ConventionEvidence =
  | { id: string; route: EvidenceRoute; origin: string; at: OriginPosition }
  | { id: string; route: EvidenceRoute; parents: readonly string[]; at?: OriginPosition };
export type EvidenceSummary = {
  references: string[];
  origins: { origin: string; references: string[]; positions: OriginPosition[] }[];
  trace: ConventionEvidence[];
  unresolved: boolean;
};

export type Observed<T> =
  | { state: 'known'; value: T; evidence: readonly string[] }
  | { state: 'unknown' | 'unchecked' | 'restricted' };
export type RegistrationTable = {
  rows: readonly { id: string; key: readonly Scalar[]; value: Value; evidence: readonly string[] }[];
  // Complete requires a verified enumeration, selection order and relevant exception coverage
  // for this assembled runtime unit. Otherwise only positively observed entries are usable.
  coverage: Observed<'complete'>;
};
// Obtained by the production host from currently permitted, pinned material.
export type ConventionFrame = {
  task: string; site: string; processing: string; unit: string;
  context: Readonly<Record<string, Observed<Scalar>>>;
  fields: Readonly<Record<string, Observed<Value>>>;
  tables: Readonly<Record<string, RegistrationTable>>;
  evidence: readonly ConventionEvidence[];
};
// Bound by the installation host after checking its current authorization, actual version and
// disabled rules. There is no conversion from a proposal into this binding.
export type ManagedConventions = {
  conventionV: 1; installation: string; processing: string;
  rules: readonly { reference: string; rule: ConventionRule; evidence: readonly string[] }[];
};

export type ConventionLookup = { table: string; key: readonly Scalar[]; matches: readonly { id: string; value: Value }[] };
export type ConventionInputCheck =
  | { from: 'field' | 'context'; name: string; state: Observed<Scalar>['state'] | 'unverified' }
  | { from: 'rule'; identity: Identity; revision: string; state: 'known' | 'unresolved' };
export type ConventionContribution = {
  reference: string; revision?: string;
  state: 'value' | 'unmatched' | 'outside' | 'needs_more';
  value?: Value;
  reason?: string;
  scope?: { included: Scope; unresolved: Scope };
  inputs: ConventionInputCheck[];
  lookup?: ConventionLookup;
  evidence: EvidenceSummary;
};
export type ConventionGroup = {
  identity: Identity;
  state: ConventionContribution['state'] | 'conflict';
  value?: Value;
  contributions: ConventionContribution[];
};
export type ConventionResult = {
  conventionV: 1; task: string; site: string; processing: string; unit: string;
  installation?: string;
  status: 'ok' | 'partial' | 'unsupported' | 'version_mismatch';
  groups: ConventionGroup[];
};

export type ProposalInput = {
  conventionV: 1;
  question: string;
  before: string | null;
  rule: ConventionRule;
  premises: readonly string[];
  expected: string;
  limits: readonly string[];
  preserved: readonly string[];
  counterexamples: readonly string[];
  evidence: readonly { purpose: 'support' | 'counterexample' | 'prior_path'; reference: string }[];
  recheck: readonly string[];
};
// Task, scope of disclosure and original reference are determined by the host.
export type ProposalContext = {
  workspace: string; task: string; actor: string; scope: string; processing: string;
  before: string | null; evidence: readonly ConventionEvidence[];
};
export type ConventionProposal = {
  conventionV: 1; status: 'local';
  revision: string; ruleRevision: string;
  workspace: string; task: string; actor: string; scope: string; processing: string;
  input: ProposalInput;
  evidence: Readonly<Record<ProposalInput['evidence'][number]['purpose'], EvidenceSummary>>;
};
