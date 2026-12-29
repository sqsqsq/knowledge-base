import { advance, locations, type History, type Observation, type validate } from './item.mjs';
import type { WriteItem } from '../../ports/authoring.mjs';
import type { CarryResult } from './working-memory.mjs';
import type { DomainResult } from './domain-proposals.mjs';
import { names } from '../../knowledge/identity.mjs';
import type { Page } from '../../knowledge/records.mjs';
import { shareableClaim } from '../../knowledge/reconstruction/merge.mjs';
import { rules, type Candidate, type RecordEdit } from '../../knowledge/reconstruction/revisions.mjs';
import { canonical } from '../../shared/values.mjs';

export type WriteGuard = Pick<ReturnType<typeof advance>['next'], 'item' | 'input' | 'revision'>;
export type WriteSubmission = {
  item: string;
  raw: string;
  proposal: ReturnType<typeof validate>;
  dependencies: Observation[];
};
export type WriteIntentResult = WriteItem;
export type WriteGroup = {
  id: string;
  guards: WriteGuard[];
  submissions: WriteSubmission[];
  items: WriteIntentResult[];
  requires?: string[];
  gaps?: string[];
  carries?: CarryResult[];
  domain?: DomainResult[];
};
export type WriteBatch = {
  workspace: string;
  task: string;
  request: string;
  at: string;
  input: string;
  scope?: string;
  frame?: string;
  access?: Record<string, string>;
  baseline?: readonly Page[];
  groups: WriteGroup[];
};
export type WriteGroupReceipt = {
  id: string;
  items: WriteIntentResult[];
  steps: WriteGuard[];
  stale?: { expected: WriteGuard; current: WriteGuard }[];
  gaps?: string[];
  carries?: CarryResult[];
  domain?: DomainResult[];
};
export type WriteReceipt = Pick<WriteBatch, 'request' | 'at' | 'input' | 'scope' | 'frame' | 'access'> & {
  groups: WriteGroupReceipt[];
  observed: WriteGuard[];
};
export type WriteStore = {
  read(workspace: string, task: string, request: string): WriteReceipt | undefined;
  /** This task first, then the tasks it continues. */
  list(workspace: string, task: string): { task: string; receipts: WriteReceipt[] }[];
  commit(batch: WriteBatch): { receipt: WriteReceipt; replay: boolean };
};

export type FormalEdit = Pick<RecordEdit, 'record' | 'collection' | 'member'>;
export const formalEditKey = ({ record, collection, member }: FormalEdit) => canonical([record, collection, member]);

export function formalEdits(baseline: readonly Page[]) {
  const pages = [...baseline];
  const ruleKey = (controls: string, scope: string, member: string) => canonical([controls, scope, member]);
  let owners: Map<string, FormalEdit | undefined> | undefined;
  function ruleOwners() {
    if (owners) return owners;
    owners = new Map();
    for (const { record } of pages) {
      if (record.type !== 'BusinessRule' || !record.controls) continue;
      for (const clause of record.claims ?? []) {
        const key = ruleKey(record.controls, clause.scope, clause.id);
        owners.set(key, owners.has(key) ? undefined : { record: record.id, collection: 'claims', member: clause.id });
      }
    }
    return owners;
  }
  return (candidate: Candidate | undefined): FormalEdit[] => {
    const edits: FormalEdit[] = (candidate?.recordEdits ?? []).map(({ record, collection, member }) => ({ record, collection, member }));
    const replacements = rules(candidate).filter(rule => shareableClaim(rule) && rule.detail.branches.some(branch => branch.replaces));
    if (!replacements.length) return edits;
    const resolve = names(candidate, pages);
    const targets = ruleOwners();
    for (const rule of replacements) {
      const owner = resolve(rule.detail.controls);
      for (const branch of rule.detail.branches) {
        const target = branch.replaces && targets.get(ruleKey(owner, rule.scope, branch.replaces));
        if (target) edits.push(target);
      }
    }
    return edits;
  };
}

export function submissionDependencies(history: History, local: Observation[] = []) {
  return [...new Map([...locations(history.task), ...history.observations, ...local]
    .map(entry => [entry.id, entry])).values()];
}

export function acceptedEvidence(history: History) {
  return [...new Map(history.submissions.filter(row => row.revision !== null)
    .flatMap(row => row.dependencies).filter(row => row.digest).map(row => [row.id, row])).values()];
}
