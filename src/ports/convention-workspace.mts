import type { ConventionGuidance, SharedConventionProposal } from './convention-collaboration.mjs';
import type { ConventionUse } from './convention-installation.mjs';
import type { ConventionEvidence, ConventionFrame, ConventionRule, Identity, Observed, ProposalInput,
  RegistrationTable, Scalar, Value } from './conventions.mjs';
import type { LocalObservation } from '../knowledge/reconstruction/local-observations.mjs';
import type { Fact, Row } from '../knowledge/reconstruction/inventory.mjs';

export const conventionWorkspaceV = 1 as const;

export type ConventionTaskSelection = { task: string; item?: string; site?: string };
export type ConventionTaskPin = {
  workspace: string; task: string; item: string; input: string; revision: number;
  processing: string; question: string;
};
export type ConventionTaskExpectation = Pick<ConventionTaskPin, 'input' | 'revision'>;
export type ConventionTrialPoint = { item?: string; site: string; expected: ConventionTaskExpectation };
export type ConventionSite =
  | { id: string; route: 'native'; evidence: string; native: Row | Fact }
  | { id: string; route: 'managed' | 'read'; evidence: string; local: LocalObservation }
  | { id: string; route: 'discovery'; evidence: string };
export type ConventionMaterial = {
  pin: ConventionTaskPin; site: ConventionSite; sites: readonly ConventionSite[];
  evidence: readonly ConventionEvidence[];
  // Convert only an already registered evidence handle into current, pinned text.
  read(reference: string): string | undefined;
};
type CoverageBasis = { sources: readonly string[]; enumeration: readonly string[];
  selection: readonly string[]; exceptions: readonly string[] };
export type ConventionProjection = {
  unit: string;
  // List every known selection dimension, including dimensions with missing values.
  dimensions: readonly string[];
  context: Readonly<Record<string, Observed<Scalar>>>;
  fields?: Readonly<Record<string, Observed<Value>>>;
  tables?: Readonly<Record<string, { rows: RegistrationTable['rows']; closure?: CoverageBasis }>>;
};

export type WorkspaceProposalInput =
  | { kind: 'rule'; input: ProposalInput }
  | { kind: 'guidance'; proposed: ConventionGuidance; evidence: ProposalInput['evidence'] };
type Awaitable<T> = T | Promise<T>;
export interface ConventionWorkspaceHost {
  conventionWorkspaceV: 1;
  grant(task: ConventionTaskPin, purpose: 'investigate' | 'review' | 'export'): Awaitable<{
    actor: string; scope: string;
  } | undefined>;
  // Arranging K needs no task. The host decides who may do it, and can limit the caller to an audience copy by listing records.
  organize?(request: { action: 'preview' | 'prepare' | 'verify'; target: string; base: string | null }): Awaitable<{
    actor: string; scope: string; records?: readonly string[];
  } | undefined>;
  // Resolve the formal predecessor under the existing enterprise authorization.
  previous?(task: ConventionTaskPin, identity: Identity): Awaitable<ConventionRule | null>;
  // The host chooses or rechecks the task's actual installation, independently of W requests.
  use?(task: ConventionTaskPin, frame: ConventionFrame): Awaitable<ConventionUse>;
  projection?: {
    version: string;
    // An installed interpreter receives no candidate, rule, or user-supplied values.
    observe(material: ConventionMaterial): ConventionProjection | undefined;
  };
  // Authorizes this exact change and translates its currently supported references
  // into opaque cross-domain references. An absent mapping denies disclosure.
  disclose?(input: { task: ConventionTaskPin; actor: string; scope: string; proposal: SharedConventionProposal }):
    Awaitable<Readonly<Record<string, string>> | undefined>;
}

export type WorkspaceConventionFrame = {
  pin: ConventionTaskPin; material: string; frame: ConventionFrame;
};
