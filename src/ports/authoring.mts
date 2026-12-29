import type { History, Observation } from '../app/production/item.mjs';
import type { Vocabulary } from '../knowledge/model/vocabulary.mjs';
import type { Identity, Page } from '../knowledge/records.mjs';
import type { Effect, Values } from '../knowledge/reconstruction/rules.mjs';
import type { WriteGroup as StoredWriteGroup } from '../app/production/write-store.mjs';

export type WriteOperation = 'object' | 'claim' | 'note' | 'link' | 'field' | 'inventory' | 'rule' |
  'rename' | 'replace' | 'withdraw' | 'select' | 'challenge' | 'carry' | 'domain';

/** What a domain proposal needs beyond the ordinary fields. Nothing here is guessed when it is left out. */
export type DomainInput = {
  action?: 'add' | 'revise' | 'withdraw'; prior?: string;
  space?: string; axis?: string; from?: string; until?: string; language?: string;
  external?: Identity;
  /** How an earlier formal reference relates to what holds now: what changed, which exact references, and where each use goes. */
  change?: string; sources?: readonly string[]; destinations?: readonly { members: readonly string[]; when?: readonly string[] }[];
};

export type WriteIntent = {
  id: string;
  op: WriteOperation;
  group?: string;
  item?: string;
  target?: string;
  controls?: string;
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
  prior?: string;
  domain?: DomainInput;
};

/** Business text with its original positions. The program registers the evidence and builds the intents. */
export const proseFormat = 'kb.prose/1' as const;

export type WriteRequest = {
  format?: typeof proseFormat;
  request: string;
  at: string;
  mode: 'apply' | 'preview';
  intents: readonly WriteIntent[];
};

export type AuthoringIdentity = { strategy: 'anchored-local/1'; namespace: string; period: string };

export type SourcePosition = { source?: string; path: string; lines: string };

export type AuthoringContext = {
  /** Current authorized task, pinned records and effective vocabulary. */
  histories: readonly History[];
  baseline: readonly Page[];
  revision: string;
  item?: string;
  vocabulary?: Vocabulary;
  identity?: AuthoringIdentity;
  hiddenSubmissions?: boolean;
  /** Whether the current author may inspect the fixed source of this work item. */
  canInspectSource?(history: History): boolean;
  /** Read the exact fixed passage under current access. Undefined means unavailable. */
  evidenceText?(history: History, observation: Observation): string | undefined;
  /** Reads one position of a source fixed for this task, without registering it. A string says why it is unavailable. */
  locate?(history: History, position: SourcePosition): Observation | string;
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

type SourceSite = { source: string; path: string; lines?: string; version?: string; column?: number };
export type SourcePath = {
  ref: string;
  cited: boolean;
  entry: string;
  at: SourceSite;
  returns?: string | number | boolean | null;
  result?: { op: string; raw: string };
  conditions: { raw?: string; holds: boolean; at?: SourceSite }[];
  operations: { op: string; raw?: string; at: SourceSite }[];
  bindings: { op: string; raw: string; at: SourceSite }[];
  unresolved?: boolean;
  gaps: SourceSite[];
  enumerable?: { when: Values; returns: string };
};

export type SourceContrast = {
  item: string;
  intent?: string;
  ref?: string;
  basis: string;
  at: SourceSite;
  passage?: { text: string; status?: string; at: SourceSite };
  partial?: boolean;
  paths: SourcePath[];
  remaining?: number;
  pending: string;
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
  sourceContrast?: SourceContrast[];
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
