import type { History, Observation } from '../app/production/item.mjs';
import type { Vocabulary } from '../knowledge/model/vocabulary.mjs';
import type { Page } from '../knowledge/records.mjs';
import type { Effect, Values } from '../knowledge/reconstruction/rules.mjs';
import type { WriteGroup as StoredWriteGroup } from '../app/production/write-store.mjs';

export type WriteOperation = 'object' | 'claim' | 'note' | 'link' | 'field' | 'inventory' | 'rule' |
  'rename' | 'replace' | 'withdraw' | 'select' | 'challenge';

export type WriteIntent = {
  id: string;
  op: WriteOperation;
  group?: string;
  item?: string;
  target?: string;
  name?: string;
  type?: string;
  anchor?: string;
  scope?: string;
  basis?: readonly string[];
  text?: string;
  kind?: string;
  relation?: string;
  to?: string;
  premise?: readonly string[];
  value?: string;
  unit?: string;
  entry?: string;
  event?: string;
  axis?: readonly string[];
  other?: readonly string[];
  unknown?: readonly string[];
  values?: string;
  state?: string;
  reason?: string;
  when?: readonly string[];
  effect?: readonly string[];
  version?: string;
  way?: string;
  use?: string;
  exit?: string;
  stage?: string;
  stageBasis?: readonly string[];
  at?: string;
  where?: readonly string[];
};

export type WriteRequest = {
  request: string;
  at: string;
  mode: 'apply' | 'preview';
  intents: readonly WriteIntent[];
};

export type AuthoringIdentity = { strategy: 'anchored-local/1'; namespace: string; period: string };

export type AuthoringContext = {
  /** Current authorized task, pinned records and effective vocabulary. */
  histories: readonly History[];
  baseline: readonly Page[];
  revision: string;
  item?: string;
  vocabulary?: Vocabulary;
  identity?: AuthoringIdentity;
  hiddenSubmissions?: boolean;
  /** Read the exact fixed passage under current access. Undefined means unavailable. */
  evidenceText?(history: History, observation: Observation): string | undefined;
};

export type WriteStatus = 'saved' | 'unchanged' | 'preview' | 'stale_input' | 'ambiguous' | 'contradiction' |
  'needs_evidence' | 'unsupported' | 'denied' | 'blocked';

export type WriteReference = {
  ref: string;
  kind: 'evidence' | 'object' | 'claim' | 'link' | 'field' | 'rule' | 'action' | 'state' | 'exit' | 'message';
  item?: string;
  name: string;
  scope?: string;
  basis?: readonly string[];
};

export type WriteItem = {
  id: string;
  group: string;
  status: WriteStatus;
  ref?: string;
  reason?: string;
  basis?: readonly string[];
  evidence?: string[];
  item?: string;
  before?: string;
  after?: string;
  choices?: WriteReference[];
};

export type WriteGroup = Omit<StoredWriteGroup, 'items'> & {
  items: WriteItem[];
  gaps: string[];
};

export type WriteDraftQuery = { item?: string; event?: string; target?: string };
export type WriteDraftMember = {
  ref: string;
  when: Values;
  effect: Effect;
  basis: string[];
  state?: string[];
};
export type WriteDraft = {
  at: string;
  observations: { ref: string; item: string; event: string; original?: string; excerpt?: true; conditions: string[]; effect?: Effect;
    actions?: string[]; basis: string[]; pending?: string }[];
  options: {
    ref: string;
    item: string;
    name: string;
    target: string;
    use?: string | string[];
    event: string;
    stage?: string;
    scope: string;
    kind: string;
    state?: string[];
    premises?: string[];
    dependsOn?: string[];
    order?: string;
    predicate: Effect;
    denominator: number;
    variants: { effect: Effect; members: string[] }[];
    counterexample?: WriteDraftMember;
    members: WriteDraftMember[];
    limits: string[];
  }[];
};
