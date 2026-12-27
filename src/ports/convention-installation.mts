import type { ConventionComposition, ConventionGuidance, ConventionMerge, ConventionTrialPolicy,
  ConventionTrialReceipt, TrialBinding } from './convention-collaboration.mjs';
import type { Identity, ManagedConventions } from './conventions.mjs';

export const installationV = 1 as const;

export type InstallationScope = { target: string; scope: string };
export type InstallationHead = { revision: string; active: string | null };

export type ConventionArtifact = {
  reference: string;
  formal: string;
  composition: ConventionComposition;
};

export type ConventionRelease = InstallationScope & {
  id: string;
  artifact: string;
  formal: string;
  combination: string;
};

export type ConventionMaterial = {
  artifact: ConventionArtifact;
  // Revisions map to the evidence references available to the current scoped reader.
  // A missing rule, an empty basis or a missing guidance digest excludes that member.
  rules: Readonly<Record<string, readonly string[]>>;
  guidance: readonly string[];
};

export type InstallationSnapshot = {
  head: InstallationHead;
  policy: ConventionTrialPolicy;
  runtime: Pick<ConventionComposition, 'assembly' | 'processing'>;
  // The artifact read from the actual installation or its retained, eligible history.
  selected?: ConventionMaterial & { release: string };
};

type Restriction = { kind: 'limit'; rules: readonly string[]; guidance: readonly string[] };
type Suspension = { kind: 'disable' };

export type InstallationApproval = InstallationScope & {
  id: string;
  expected: InstallationHead;
  authorization: string;
} & (
  | { kind: 'activate'; artifact: string }
  | { kind: 'recover'; fallback: string | null }
  | Restriction
  | Suspension
);

type Switch = { kind: 'activate' | 'recover'; release: ConventionRelease };
export type InstallationEffect = Switch | Restriction | Suspension;

export type InstallationCommit = { approval: InstallationApproval } & (
  | { effect: Switch; proof: { merge: ConventionMerge; binding: TrialBinding; evaluation: ConventionTrialReceipt } }
  | { effect: Restriction | Suspension; proof?: never }
);

export type InstallationReceipt = InstallationScope & {
  id: string;
  effect: InstallationEffect;
  after: InstallationHead;
};

export type ConventionUse =
  | { status: 'raw'; reason: 'offline' | 'inactive' | 'recheck' }
  | { status: 'usable' | 'limited'; pin: string; binding: ManagedConventions; guidance: readonly ConventionGuidance[] };

export type ConventionUseReference = { receipt: string; output: Identity };

type Awaitable<T> = T | Promise<T>;

// Supplied by the authenticated enterprise host for one installation scope.
// There is no port construction from W requests, source material or agent proposals.
export interface ConventionInstallationPort {
  installationV: 1;
  // One live, authorized view. Without a pin, read the actually loaded active artifact.
  // Report a still-loaded artifact even if the requested suspension took effect in
  // the installation record. A pin may select only a release previously witnessed
  // loaded and still eligible under current access, in the same installation scope.
  // Omit unavailable material rather than serving a stale cache. Undefined means offline.
  read(pin?: string): Awaitable<InstallationSnapshot | undefined>;
  // Read actual immutable staged bytes and the current scope's access before trial.
  // Withhold revoked grants and artifacts barred from activation.
  staged(artifact: string): Awaitable<ConventionMaterial | undefined>;
  // Read approvals and historic receipts under the caller's current authority.
  approval(id: string): Awaitable<InstallationApproval | undefined>;
  receipt(id: string): Awaitable<InstallationReceipt | undefined>;
  // In the original installation transaction, recheck the authenticated approval,
  // target, head, current policy, artifact, exact current qualification and trial.
  // Deduplicate by the approval id and atomically record the actual effect. Advance
  // the head revision for every effect, including restrictions on an unchanged R.
  // Restoring retires the failed active R. Suspension stops use in the scope and
  // retires the active R. Restrictions affect pinned and future releases too.
  // A retired R or restricted revision cannot be made eligible by an old approval.
  commit(change: InstallationCommit): Awaitable<InstallationReceipt>;
}
