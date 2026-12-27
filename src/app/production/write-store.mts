import { advance, locations, type History, type Observation, type validate } from './item.mjs';
import type { WriteItem } from '../../ports/authoring.mjs';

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
  groups: WriteGroup[];
};
export type WriteGroupReceipt = {
  id: string;
  items: WriteIntentResult[];
  steps: WriteGuard[];
  stale?: { expected: WriteGuard; current: WriteGuard }[];
  gaps?: string[];
};
export type WriteReceipt = Pick<WriteBatch, 'request' | 'at' | 'input' | 'scope' | 'frame' | 'access'> & {
  groups: WriteGroupReceipt[];
  observed: WriteGuard[];
};
export type WriteStore = {
  read(workspace: string, task: string, request: string): WriteReceipt | undefined;
  commit(batch: WriteBatch): { receipt: WriteReceipt; replay: boolean };
};

export function submissionDependencies(history: History, local: Observation[] = []) {
  return [...new Map([...locations(history.task), ...history.observations, ...local]
    .map(entry => [entry.id, entry])).values()];
}

export function acceptedEvidence(history: History) {
  return [...new Map(history.submissions.filter(row => row.revision !== null)
    .flatMap(row => row.dependencies).filter(row => row.digest).map(row => [row.id, row])).values()];
}
