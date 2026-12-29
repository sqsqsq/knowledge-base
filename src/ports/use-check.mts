import type { Checkpoint, Coverage, Intent, Obligation } from '../investigation/advance.mjs';
import type { Inputs } from '../knowledge/model/semantics.mjs';
import type { Difference, Page, RecordPage } from '../knowledge/records.mjs';
import type { AcceptedReplacement } from '../knowledge/merge.mjs';
import type { History } from '../app/production/item.mjs';
import type { CandidateContents } from '../app/production/try-read-view.mjs';
import type { ConventionTaskPin } from './convention-workspace.mjs';
import type { FetchedV2, PointQuery, ReadStatus } from './reading.mjs';
import type { TrialQuestion } from './try-read.mjs';

export { useCheckV } from './workspace-version.mjs';
export const useCheckProtocol = 'kb.use-check/1' as const;

export type UseCheckTarget = { kind: 'candidate' } | { kind: 'prepared'; key: string };
export type UseCheckSubject = UseCheckTarget | { kind: 'baseline' };
export type UseCheckNote = { id: string; judgment: 'keep' | 'challenge' | 'defer'; reason: string; refs: string[] };
export type UseCheckRequest = {
  requestId: string;
  at: string;
  subject?: UseCheckTarget;
  questions?: TrialQuestion[];
  sources?: string[];
  probe?: string;
  uses?: string[];
  notes?: UseCheckNote[];
  cursor?: string;
};
export type UseCheckSelection = Pick<UseCheckRequest, 'at' | 'subject'>;
export type UseCheckPage = { section: string; cursor?: string; pageSize?: number };

export type UseCheckPosition = { source: string; path: string; snapshot: string; version?: string; lines?: string; digest?: string };
export type UseCheckProbeSite = UseCheckPosition & { role: string; ref?: string };
export type UseCheckProbe = {
  direction?: 'input' | 'effect' | 'alternative' | 'caller';
  reason: string; distinction: string; sites: UseCheckProbeSite[]; limitations: string[];
};
export type UseCheckSourceProbe = { id: string; probe: UseCheckProbe; relation?: string };
export type UseCheckPoint = Omit<PointQuery, 'uses' | 'knownInputs'> & { use?: string };
export type UseCheckItem = {
  id: string;
  kind: 'source' | 'readback' | 'contract' | 'task';
  basis: 'source' | 'candidate' | 'prepared' | 'author_check' | 'replay' | 'actual';
  observation: 'present' | 'different' | 'missing' | 'incomplete' | 'unobserved';
  support: 'literal' | 'computed' | 'unknown';
  summary: string;
  refs: string[];
  point?: UseCheckPoint;
  input?: Inputs;
  position?: UseCheckPosition;
  probe?: UseCheckProbe;
  before?: unknown;
  after?: unknown;
  coverage?: Coverage;
  questionId?: string;
  outcome?: Obligation['outcome'];
};
export type UseCheckStop = 'complete' | 'actionable' | 'limited' | 'conflict' | 'waiting_decision' |
  'cancelled' | 'budget' | 'stale_input' | 'unobserved';
export type UseCheckNext = { kind: Intent['kind']; items: string[]; reason: string;
  locate?: { id: string; section: string; cursor: string }[] };
export type UseCheckSummary = {
  v: typeof useCheckProtocol;
  subject?: UseCheckSubject['kind'];
  at?: string;
  stop: UseCheckStop;
  coverage: Coverage;
  counts?: { observed: number; compared: number; unresolved: number; remaining: number | null };
  items?: UseCheckItem[];
  next?: UseCheckNext[];
  more: boolean;
  nextCursor?: string;
  newMaterial?: true;
  sourceBasis?: { section: '/sourceBasis'; observed: number; pending: number };
};

// Stored identifiers are opaque to requests. Scope is derived from checked author permissions.
export type UseCheckBinding = {
  workspace: string; task: string; scope: string; subject: UseCheckSubject; revision: string;
  questionScope?: string;
};
export type UseCheckReadback = {
  questionId: string;
  status: ReadStatus | 'stale_input';
  materials: Extract<FetchedV2, { projection: 'record' }>[];
  findings: unknown[];
  gaps: string[];
  next: Intent | null;
};
export type UseCheckObservation = {
  question: TrialQuestion;
  route: 'natural' | 'diagnostic' | 'readback';
  refs: string[];
  result: UseCheckReadback;
  limit?: 'response_budget';
};
export type UseCheckOccurrence = {
  ref: string; position: UseCheckPosition; memberRef?: string; point?: UseCheckPoint;
  role?: 'positive' | 'background' | 'counterexample' | 'unknown';
  input?: Inputs; actual?: unknown; knownAt?: string; eventAt?: string; feedbackId?: string;
};
export type UseCheckSourceUse = {
  questionId: string; readback: string; purpose: TrialQuestion['purpose']; route: UseCheckObservation['route'];
};
export type UseCheckSourceInput = string | { ref: string; uses: UseCheckSourceUse[] };
export type UseCheckSourceBatch = {
  items: UseCheckItem[]; occurrences: UseCheckOccurrence[]; coverage: Coverage; cursor?: string;
  pendingOrigins?: number[]; pendingProbes?: UseCheckSourceProbe[];
};
export type UseCheckOriginBinding = {
  sourceRef: string;
  position: UseCheckPosition & { version: string; lines: string; digest: string };
  evidence: string;
  memberRef: string;
  point: UseCheckPoint;
  role: NonNullable<UseCheckOccurrence['role']>;
  // Existing typed input name to key in the original row. Values are obtained from S.
  fields: Readonly<Record<string, string>>;
  knownAt?: string;
  eventAt?: string;
};
export type UseCheckFeedback = {
  id: string; item?: string; version?: string; question?: TrialQuestion; point?: UseCheckPoint; input?: Inputs;
  knownAt?: string; eventAt?: string; location?: string; refs?: string[];
  projection?: { slot: string; value?: unknown; state: 'present' | 'missing' | 'unobserved' };
  receipt?: string; coverage?: Coverage;
  origin?: UseCheckOriginBinding;
};
type UseFeedbackQuery = { pin: ConventionTaskPin; refs?: readonly string[]; cursor?: string; pageSize: number };
export type UseFeedbackPage = { items: UseCheckFeedback[]; coverage: Coverage; nextCursor?: string };
export type UseFeedbackPort = { version: string; read(query: UseFeedbackQuery): UseFeedbackPage | undefined };

/** What one draft was shown before handover, and which places listed before it has since written. */
/** `asked` came up in the reply to a write. `reread` was put beside the sentence that answers it now. */
export type UseCheckListing = { draft: string; ids: string[]; settled?: string[]; asked?: string[]; reread?: string[] };
export type UseCheckRun = {
  summary: UseCheckSummary; items: UseCheckItem[]; checkpoint?: Checkpoint;
  sourceCursor?: string; pendingQuestions?: TrialQuestion[];
  view?: string; equivalents?: Record<string, string>; comparisons?: string[];
  feedback?: UseCheckFeedbackProgress;
  pendingSources?: UseCheckSourceInput[];
  pendingProbes?: UseCheckSourceProbe[];
  /** Conditions already shown to this author. One is shown again only after a draft carried and then lost it. */
  raised?: string[];
  listed?: UseCheckListing;
};
export type UseCheckFeedbackKey = { id: string; stamp: string };
export type UseCheckFeedbackProgress = {
  version: string;
  pending: UseCheckFeedbackKey[];
  nextCursor?: string;
  seenCursors: string[];
};
export type UseCheckAdvanceInput = {
  binding: UseCheckBinding; at: string; input: string; items: UseCheckItem[];
  remaining: number | null; previous?: UseCheckRun; notes?: readonly UseCheckNote[];
  sourceCursor?: string; pendingQuestions?: TrialQuestion[];
  feedback?: UseCheckFeedbackProgress;
  pendingSources?: UseCheckSourceInput[];
  pendingProbes?: UseCheckSourceProbe[];
};
export type UseCheckEntry = {
  key: string; at: string; input: string; requestId?: string; signature?: string;
  run: UseCheckRun; questions: TrialQuestion[]; evidence: string[]; uses: string[];
  feedback?: UseCheckFeedbackKey[];
  originals?: UseCheckPosition[];
  change?: string;
  selectedMaterial?: string;
};
export type UseCheckGuard = { state: string; preceding?: string | null };
export type UseCheckStore = {
  capture(workspace: string, task: string, preparedKey?: string): string;
  latest(binding: UseCheckBinding, at?: string): UseCheckEntry | undefined;
  priorQuestions(binding: UseCheckBinding): TrialQuestion[];
  priorChangedWork?(binding: UseCheckBinding): boolean;
  /** In the order they were shown, across every version of this work. */
  listings(binding: UseCheckBinding): UseCheckListing[];
  authorQuestions?(workspace: string, task: string, scope: string, revision: string): TrialQuestion[];
  request(binding: UseCheckBinding, requestId: string): (UseCheckEntry & { revision: string }) | undefined;
  append(binding: UseCheckBinding, entry: UseCheckEntry, guard: UseCheckGuard): { entry: UseCheckEntry; replay: boolean };
};

// In-process inputs collected by ordinary production for its checked response.
export type UseCheckCapture =
  | { kind: 'scan-ready'; task: string }
  | { kind: 'candidate-saved'; task: string }
  | { kind: 'reviewed'; task: string; rows: History[]; official: Page[]; candidate?: CandidateContents }
  | { kind: 'source-lookup'; task: string; literal: string; coverage: 'complete' | 'limited'; members: number; localMatches: number }
  | { kind: 'prepared'; task: string; key: string; official: Page[]; eligible: Difference[]; records: RecordPage[];
      held: readonly string[]; replacements: readonly AcceptedReplacement[] };
