import { randomBytes } from 'node:crypto';
import { readerV2 } from '../access/reading.mjs';
import { fitsJson } from '../app/production/review-output.mjs';
import { advance } from '../app/production/item.mjs';
import { actualUseCheckItems, advanceUseCheck, useCheckPage } from '../app/production/use-check.mjs';
import { compareUseChecks, useCheckOccurrenceInputs, type UseCheckContractComparison } from '../app/production/use-check-comparison.mjs';
import { trialIssue } from '../app/production/try-read-view.mjs';
import type { WorkspaceAction } from '../app/production/workspace.mjs';
import { unversionedRef } from '../knowledge/projection/formal-identity.mjs';
import { object } from '../knowledge/model/semantics.mjs';
import type { TrialQuestion } from '../ports/try-read.mjs';
import {
  useCheckProtocol, type UseCheckCapture, type UseCheckEntry, type UseCheckFeedback, type UseCheckFeedbackKey,
  type UseCheckFeedbackProgress, type UseCheckItem, type UseCheckObservation,
  type UseCheckPoint, type UseCheckPosition, type UseCheckRequest, type UseCheckSummary,
} from '../ports/use-check.mjs';
import { sourceSnapshot } from '../ports/source.mjs';
import { canonical, canonicalDigest, Problem } from '../shared/values.mjs';
import { readTrialQuestion, returnedRefs, trialAuthorScope, tryReadBudget, validateTrialQuestions } from './try-read.mjs';
import type { AuthorCheckFrame } from './use-check-frame.mjs';
import { unavailableCheck } from './use-check-frame.mjs';
import type { UseCheckCall } from './use-check-request.mjs';
import { checkSourceWindow } from './use-check-sources.mjs';

const unique = <T,>(rows: Iterable<T>) => [...new Set(rows)];
const equivalent = (left: unknown, right: unknown) => canonical(left) === canonical(right);
const questionKey = (question: TrialQuestion) => canonicalDigest([question.id, question.inputs]);
const anchor = (frame: AuthorCheckFrame) => canonicalDigest(['use-check:anchor', frame.binding]);
const stale = () => new Problem('stale_input', '当前使用复核输入已变化，请重新取得接续位置');
class FeedbackChanged extends Problem {
  constructor() { super('stale_input', '用法登记已变化，请从当前版本重新复核'); }
}

type Work = { task: string; mode: 'run' | 'show' | 'source'; capture?: UseCheckCapture };
type Response = Record<string, unknown>;

export function automaticUseCheck(action: WorkspaceAction, response: unknown, capture?: UseCheckCapture): Work | undefined {
  if (!object(response) || typeof response.task !== 'string') return;
  const task = response.task;
  if (capture?.kind === 'scan-ready' || capture?.kind === 'prepared') return { task, mode: 'run', capture };
  if (action.independent || action.review?.section || action.writeOutput?.section ||
      action.command === 'resume' && action.item) return;
  if (capture?.kind === 'source-lookup' && capture.coverage === 'limited' && !capture.members && !capture.localMatches) {
    return { task, mode: 'source', capture };
  }
  if ((capture?.kind === 'reviewed' || !action.uses && ['status', 'resume'].includes(action.command)) &&
      response.result !== 'waiting_for_scan') {
    return { task, mode: 'show', capture };
  }
  if (capture?.kind === 'candidate-saved' ||
      action.command === 'write' && !action.recover && !action.writeDraft &&
      (response.result === 'saved' || response.result === 'partial' && (response.saved === true ||
        Array.isArray(response.items) && response.items.some(item => object(item) && item.status === 'saved')))) {
    return { task, mode: 'run' };
  }
}

// A scoped read has already returned its authorized original; it needs no task-wide trial.
export function readUseCheck(action: WorkspaceAction, response: unknown): UseCheckSummary | undefined {
  if (action.command !== 'read' || action.result || action.independent || action.review?.section ||
      !object(response) || response.result !== 'ok' || !object(response.current) || response.current.state !== 'read' ||
      !object(response.current.at)) return;
  const { source, path, snapshot, version, lines, digest } = response.current.at;
  if (typeof source !== 'string' || typeof path !== 'string' || typeof snapshot !== 'string' ||
      typeof version !== 'string' || typeof digest !== 'string' || lines !== undefined && typeof lines !== 'string') return;
  const position = { source, path, snapshot, version, lines, digest };
  const id = canonicalDigest(['use-check:scoped-original', response.task, position]);
  const refs = typeof response.evidence === 'string' ? [response.evidence] : [];
  return {
    v: useCheckProtocol, stop: 'limited', coverage: 'limited', more: false,
    counts: { observed: 1, compared: 0, unresolved: 0, remaining: null },
    items: [{ id, kind: 'source', basis: 'source', observation: 'present', support: 'literal',
      summary: '已读取当前工作项的固定原件。', refs, position }],
    next: [{ kind: 'read', items: [id], reason: '用原 read 按显示的来源、路径和行段复查这处原件' }],
  };
}

export function sameProductionResult(frame: AuthorCheckFrame, response: Response) {
  if (response.replay !== true) return true;
  if (typeof response.revision === 'number' && typeof response.item === 'string') {
    const row = frame.rows.find(entry => entry.task.item === response.item);
    return !!row && advance(row).next.revision === response.revision;
  }
  return response.continuable === true;
}

export function limitCheck(error: unknown) {
  return unavailableCheck(error instanceof Problem && error.result === 'out_of_scope' ? 'denied' :
    error instanceof Problem && error.result === 'stale_input' ? 'stale_input' : 'unavailable');
}

function suggestions(summary: UseCheckSummary) {
  return process.env.KB_USE_CHECK_SUGGESTIONS === '0' && summary.next
    ? { ...summary, next: summary.next.filter(row => row.kind !== 'agent' && row.kind !== 'question') } : summary;
}

export function presentCheck(summary: UseCheckSummary) {
  const visible = suggestions(summary);
  if (fitsJson(visible, 32 * 1024)) return visible;
  return { ...visible, items: visible.items?.slice(0, 3), next: visible.next?.slice(0, 1) };
}

export function showUseCheck(frame: AuthorCheckFrame): UseCheckSummary {
  const previous = frame.store.latest(frame.binding);
  if (previous) verifyRetained(frame, previous);
  return previous ? presentCheck(previous.run.summary) : {
    ...unavailableCheck('unavailable'), at: anchor(frame), subject: frame.binding.subject.kind, stop: 'unobserved',
  };
}

function naturalQuestion(frame: AuthorCheckFrame) {
  const goal = frame.first.task.goal;
  const question: TrialQuestion = { id: 'task-' + frame.binding.task, question: goal, role: '本次提问者',
    purpose: /^\s*(解释|说明|explain\b)/iu.test(goal) ? 'explain' : 'impact' };
  return validateTrialQuestions([question]) ? question : undefined;
}

function visibleFeedback(frame: AuthorCheckFrame, requested: readonly string[], cursor?: string) {
  const port = frame.context.ports?.useFeedback;
  if (!port) {
    if (requested.length) throw new Problem('out_of_scope', '用法引用不在当前获准范围');
    return { items: [] as UseCheckFeedback[], nextCursor: undefined };
  }
  const { task } = frame.first;
  const step = advance(frame.first).next;
  const pin = { workspace: task.workspace, task: task.task, item: task.item, processing: task.guide,
    input: step.input, revision: step.revision, question: step.question };
  const allowed = new Set(frame.rows.map(row => row.task.item));
  function page(refs: readonly string[], after?: string) {
    const result = port!.read({ pin, refs: refs.length ? refs : undefined, pageSize: 16, cursor: after });
    if (result?.coverage === 'wrong_version') throw stale();
    const items = result && result.coverage !== 'denied' ? result.items.slice(0, 16).filter(row =>
      row.coverage !== 'denied' && row.coverage !== 'wrong_version' && (!refs.length || refs.includes(row.id)) &&
      (!frame.access.managed || row.item && allowed.has(row.item))) : [];
    return { items, nextCursor: result?.coverage === 'more' ? result.nextCursor : undefined };
  }
  if (!requested.length) return page([], cursor);
  const items = new Map<string, UseCheckFeedback>();
  for (let offset = 0; offset < requested.length; offset += 16) {
    const group = requested.slice(offset, offset + 16);
    let after: string | undefined;
    const seen = new Set<string>();
    do {
      const result = page(group, after);
      for (const item of result.items) items.set(item.id, item);
      after = result.nextCursor;
      if (!after || group.every(ref => items.has(ref))) break;
      if (seen.has(after) || seen.size >= 16) throw new Problem('unavailable', '用法登记无法完成定向续页');
      seen.add(after);
    } while (after);
    if (group.some(ref => !items.has(ref))) throw new Problem('out_of_scope', '用法引用不在当前获准范围');
  }
  return { items: [...items.values()], nextCursor: undefined };
}

const feedbackKey = (item: UseCheckFeedback): UseCheckFeedbackKey => ({ id: item.id, stamp: canonicalDigest(item) });

function matchFeedback(frame: AuthorCheckFrame, known: readonly UseCheckFeedbackKey[]) {
  const rows: UseCheckFeedback[] = [];
  for (let offset = 0; offset < known.length; offset += 16) {
    const group = known.slice(offset, offset + 16);
    const page = visibleFeedback(frame, group.map(row => row.id));
    const byId = new Map(page.items.map(row => [row.id, row]));
    for (const key of group) {
      const found = byId.get(key.id)!;
      if (feedbackKey(found).stamp !== key.stamp) throw new FeedbackChanged();
      rows.push(found);
    }
  }
  return rows;
}

function feedbackBatch(frame: AuthorCheckFrame, uses: string[], previous: UseCheckFeedbackProgress | undefined,
    continuing: boolean) {
  const version = frame.context.ports?.useFeedback?.version;
  const empty = { items: [] as UseCheckFeedback[], nextCursor: undefined, seenCursors: [] as string[], version };
  if (!version) {
    if (previous || uses.length) throw new Problem('out_of_scope', '用法引用已不在当前授权范围');
    return empty;
  }
  if (continuing && !previous) return empty;
  if (previous?.version !== undefined && previous.version !== version) throw new FeedbackChanged();
  const seenCursors = [...previous?.seenCursors ?? []];
  if (continuing && previous?.pending.length) {
    return { items: matchFeedback(frame, previous.pending), nextCursor: previous.nextCursor, version, seenCursors };
  }
  if (continuing && !previous?.nextCursor) return empty;
  const page = visibleFeedback(frame, uses, continuing ? previous?.nextCursor : undefined);
  if (page.nextCursor) {
    if (seenCursors.includes(page.nextCursor)) throw new Problem('unavailable', '用法登记续页重复');
    seenCursors.push(page.nextCursor);
  }
  return { ...page, seenCursors, version };
}

function readBatch(frame: AuthorCheckFrame, view = frame.readView()) {
  const cursorKey = randomBytes(32);
  function read(question: TrialQuestion, route: UseCheckObservation['route'], point?: UseCheckPoint, eventAt?: string) {
    if (!view.haveRecord) return {
      question, route, refs: [], result: { questionId: question.id, status: 'unavailable',
        materials: [], findings: [], gaps: view.baselineGaps, next: null },
    } satisfies UseCheckObservation;
    const reasons = new Set<string>();
    const key = canonicalDigest([frame.binding, question, route, point, eventAt]);
    const bound = readerV2(view.read(cursorKey, key, issue => reasons.add(trialIssue[issue])));
    const result = readTrialQuestion(question, bound, view, key, reasons, point && { point, eventAt });
    if (!fitsJson(result, tryReadBudget)) return {
      question, route, refs: [], limit: 'response_budget', result: { questionId: question.id, status: 'partial',
        materials: [], findings: [], gaps: ['本题原话读回超出响应预算，可继续按题分段查询'], next: null },
    } satisfies UseCheckObservation;
    return { question, route, refs: returnedRefs(result, view.revision), result } satisfies UseCheckObservation;
  }
  return { read, restricted: view.restricted };
}

function readbackItem(observed: UseCheckObservation, frame: AuthorCheckFrame): UseCheckItem {
  const { question, route, result, refs, limit } = observed;
  const observedRead = result.materials.length > 0 || result.findings.some(row => object(row) &&
    (Array.isArray(row.starts) && row.starts.length > 0 || row.rule !== undefined));
  const observation = observedRead ? 'present' : result.status === 'unavailable' ? 'unobserved' : 'incomplete';
  const title = route === 'natural' ? '原题' : '复核题';
  const starts = result.findings.flatMap(row => object(row) && Array.isArray(row.starts) ? row.starts : [])
    .flatMap(row => object(row) && typeof row.name === 'string' ? [row.name] : []).slice(0, 3);
  const place = starts.length ? '（' + starts.join('、') + '）' : '';
  return { id: canonicalDigest(['author-check', route, questionKey(question)]), kind: 'readback', basis: 'author_check',
    observation, support: observedRead ? 'literal' : 'unknown', refs, questionId: question.id, input: question.inputs,
    summary: observedRead ? title + '经普通消费实际读到候选材料' + place + '。' :
      (limit ? title + '读回超出响应预算，可分段取材。' :
        title + (result.status === 'no_match' ? '的普通读取在当前范围未命中。' : '暂未取得可用材料。')),
    coverage: result.status === 'ok' ? 'complete' : result.status === 'denied' ? 'denied' :
      result.status === 'version_mismatch' ? 'wrong_version' : 'limited',
    after: { route, status: result.status, gaps: result.gaps.slice(0, 16), view: frame.binding.revision },
  };
}

function pointFindings(result: UseCheckObservation['result'], point: UseCheckPoint, complete = false) {
  return result.findings.flatMap(finding => {
    if (!object(finding) || !object(finding.judgment) || finding.judgment.use !== point.use ||
        !Array.isArray(finding.judgment.findings) || complete && (finding.judgment.coverage !== 'complete' ||
          finding.judgment.limited || ['disputes', 'undecided', 'cycles'].some(key => {
            const blocked = (finding.judgment as Record<string, unknown>)[key];
            return Array.isArray(blocked) && blocked.length > 0;
          }))) return [];
    return finding.judgment.findings.filter(match => object(match) && object(match.rule) &&
      match.rule.controls === point.controls && match.rule.event === point.event && match.rule.stage === point.stage);
  });
}

function sourceOnly(frame: AuthorCheckFrame, capture?: UseCheckCapture): UseCheckSummary | undefined {
  if (!frame.access.original) return;
  const batch = checkSourceWindow(frame, [], [], [], undefined, capture?.kind === 'source-lookup' ? capture : undefined);
  const result = advanceUseCheck({ binding: frame.binding, at: anchor(frame), input: anchor(frame),
    items: batch.items, remaining: null, coverage: batch.coverage, capabilities: ['read'] });
  const original = batch.items.find(item => item.position);
  return presentCheck({ ...result.summary, at: undefined, more: false, nextCursor: undefined,
    next: original ? [{ kind: 'read', items: [original.id], reason: '用原 read 按显示的来源、路径和行段复查这处原件' }] : [] });
}

type Recorded = { entry: UseCheckEntry; replay: boolean };
type Pending = { entry: UseCheckEntry; preceding?: string };
const checkActions = (items: UseCheckItem[]) => items.filter(item => item.observation === 'different' ||
  item.observation === 'missing' || item.kind === 'source' && (item.observation === 'present' || item.observation === 'incomplete'))
  .map(item => ({ id: item.id, kind: 'agent' as const, reason: '核对实际影响与依据范围' }));

export function computeAuthorCheck(frame: AuthorCheckFrame, request?: UseCheckRequest, continueCurrent = false): Recorded | Pending {
  try {
    return computeBatch(frame, request, continueCurrent);
  } catch (error) {
    if (request || !continueCurrent || !(error instanceof FeedbackChanged) ||
        !frame.store.latest(frame.binding)?.run.summary.nextCursor) throw error;
    return computeBatch(frame);
  }
}

function computeBatch(frame: AuthorCheckFrame, request?: UseCheckRequest, continueCurrent = false,
    previousAuthorRevision?: string): Recorded | Pending {
  const { store, binding } = frame;
  const latest = store.latest(binding);
  if (!request && continueCurrent && latest && !latest.run.summary.nextCursor) {
    verifyRetained(frame, latest);
    return { entry: latest, replay: true };
  }
  const signature = request && canonicalDigest(request);
  if (request) {
    const original = store.request(binding, request.requestId);
    if (original) {
      if (original.signature !== signature) throw new Problem('invalid_arguments', '复核请求号已经用于不同内容');
      if (original.revision !== binding.revision) throw stale();
      verifyRetained(frame, original);
      return { entry: original, replay: true };
    }
  }
  const previous = request?.at && request.at !== anchor(frame) ? store.latest(binding, request.at) : latest;
  const continuation = request?.cursor ?? (!request && continueCurrent ? latest?.run.summary.nextCursor : undefined);
  if (request?.at && request.at !== anchor(frame) && !previous ||
      continuation && (previous?.key !== latest?.key || continuation !== previous?.run.summary.nextCursor)) throw stale();
  const evidence = unique([...previous?.evidence ?? [], ...request?.sources ?? []]);
  const uses = unique([...previous?.uses ?? [], ...request?.uses ?? []]);
  verifyReferenceInputs(frame, evidence);
  const continuing = !!continuation;
  const feedback = feedbackBatch(frame, uses, continuing ? previous?.run.feedback : undefined, continuing);
  const existingFeedback = continuing ? previous?.feedback ?? [] : [];
  if (continuing && previous) verifyRetained(frame, previous);
  for (const note of request?.notes ?? []) {
    if (!previous?.run.items.some(item => item.id === note.id) ||
        note.refs.some(ref => !previous.run.items.some(item => item.refs.includes(ref)))) {
      throw new Problem('out_of_scope', '复核说明的项目或引用不在当前可见记录中');
    }
  }
  const originalQuestion = naturalQuestion(frame);
  const questions = new Map<string, TrialQuestion>();
  const predecessor = previous ? undefined : frame.predecessorQuestions();
  const authorScope = frame.access.managed ? frame.access.trialScope : trialAuthorScope();
  const authorQuestions = !continuing && !frame.disclosure && authorScope && binding.subject.kind !== 'prepared'
    ? unique([binding.revision, ...previousAuthorRevision ? [previousAuthorRevision] : []])
      .flatMap(revision => store.authorQuestions?.(binding.workspace, binding.task, authorScope, revision) ?? []) : [];
  const historical = [...previous?.questions ?? (frame.disclosure ? [] :
    [...store.priorQuestions(binding), ...predecessor?.questions ?? []]), ...authorQuestions];
  const history = [...new Map(historical.filter(question => validateTrialQuestions([question]) &&
    (!originalQuestion || questionKey(question) !== questionKey(originalQuestion))).map(question => [questionKey(question), question])).values()];
  for (const question of [...originalQuestion ? [originalQuestion] : [], ...history, ...request?.questions ?? []]) {
    const key = questionKey(question);
    const existing = questions.get(key);
    if (existing && !equivalent(existing, question)) throw new Problem('invalid_arguments', '同一复核题号已用于不同题面或输入');
    questions.set(key, question);
  }
  const selected = [...questions.values()];
  const input = continuing ? previous!.input : canonicalDigest([binding, selected, evidence.slice().sort(),
    uses.slice().sort(), feedback.version, feedback.items, feedback.nextCursor]);
  const at = continuing ? previous!.at : canonicalDigest([binding, input]);
  if (!continuing && previous?.input === input) {
    verifyRetained(frame, previous);
    if (!request) return { entry: previous, replay: true };
    const { run: retained } = previous;
    const run = advanceUseCheck({ binding, at, input, items: [], remaining: retained.summary.counts?.remaining ?? null,
      previous: retained, notes: request.notes, sourceCursor: retained.sourceCursor,
      pendingQuestions: retained.pendingQuestions, pendingSources: retained.pendingSources, feedback: retained.feedback,
      capabilities: ['agent', 'read'], actions: checkActions(retained.items) });
    return { entry: { ...previous, key: canonicalDigest([input, request.requestId]), requestId: request.requestId, signature, run },
      preceding: latest?.key };
  }
  const batch = readBatch(frame);
  const queue = continuing ? previous?.run.pendingQuestions ?? [] : selected;
  const visible = queue.slice(0, 16);
  const pendingQuestions = queue.slice(visible.length);
  const observations = visible.map(question => batch.read(question, equivalent(question, originalQuestion) ? 'natural' : 'diagnostic'));
  const items = observations.map(row => readbackItem(row, frame));
  if (predecessor?.limited) items.push({ id: 'previous-questions', kind: 'task', basis: 'author_check',
    observation: 'unobserved', support: 'unknown', summary: '本次还没有取得可按当前范围复验的前驱题面。', refs: [], coverage: 'limited' });
  if (!originalQuestion && !continuing) {
    items.push({ id: 'natural-entry', kind: 'task', basis: 'author_check', observation: 'unobserved', support: 'unknown',
      summary: '原任务没有可直接用于普通消费的题面。可另给获准的核对问题。', refs: [], coverage: 'unknown' });
  }
  const sourceBatch = frame.access.original ? checkSourceWindow(frame, observations, feedback.items,
    continuing ? previous?.run.pendingSources ?? [] : evidence,
    continuing ? previous?.run.sourceCursor ?? null : undefined) : undefined;
  items.push(...sourceBatch?.items ?? []);
  let baselineRead: ReturnType<typeof readBatch> | undefined;
  const occurrences = sourceBatch?.occurrences.map(occurrence => {
    const witness = sourceBatch.recordedFeedback.get(canonicalDigest([occurrence.ref, occurrence.memberRef, occurrence.point]));
    const fields = witness?.origin?.fields;
    const values = useCheckOccurrenceInputs(occurrence, fields);
    const original = witness?.question ?? originalQuestion;
    if (!values || !fields || !original || !occurrence.point) return { occurrence, fields };
    const replay = { ...original, id: canonicalDigest([original.id, occurrence.ref, occurrence.point, values]), inputs: values };
    if (!batch.restricted && frame.contents.replacements.some(pair => pair.before === unversionedRef(occurrence.memberRef ?? ''))) {
      baselineRead ??= readBatch(frame, frame.beforeView());
    }
    const replaced = frame.contents.replacements.some(pair => pair.before === unversionedRef(occurrence.memberRef ?? ''));
    return { occurrence, fields, questionId: original.id,
      before: replaced && baselineRead ? {
        observation: baselineRead.read(replay, 'diagnostic', occurrence.point, occurrence.eventAt), eventAt: occurrence.eventAt,
      } : undefined,
      after: { observation: batch.read(replay, 'diagnostic', occurrence.point, occurrence.eventAt), eventAt: occurrence.eventAt } };
  });
  items.push(...compareUseChecks({
    basis: binding.subject.kind === 'prepared' ? 'prepared' : 'candidate',
    ...(!batch.restricted && binding.subject.kind !== 'baseline' ? { before: frame.official, after: frame.contents.pages } : {}),
    beforeRevision: frame.first.task.knowledge.commit, afterRevision: binding.revision,
    replacements: batch.restricted ? [] : frame.contents.replacements,
    occurrences,
  }));
  // Feedback pages can arrive after the original question batch has already completed.
  const currentReadbacks = new Map(observations.map(observation => [canonical(observation.question), observation.result]));
  const actual = feedback.items.filter(row => {
    const formal = binding.subject.kind === 'baseline' && frame.first.task.knowledge.commit === row.version;
    if (!row.receipt || !row.version || row.version !== binding.revision && !formal || !row.point?.use || !row.question ||
        !row.input || !equivalent(row.input, row.question.inputs) || !validateTrialQuestions([row.question]) ||
        row.knownAt !== undefined && !formal ||
        !formal && !equivalent(questions.get(questionKey(row.question)), row.question)) return false;
    const ordinary = !row.eventAt && currentReadbacks.get(canonical(row.question));
    if (ordinary && pointFindings(ordinary, row.point).length) return true;
    const key = canonical([row.question, row.point, row.eventAt]);
    let current = currentReadbacks.get(key);
    if (!current) {
      current = batch.read(row.question, 'readback', row.point, row.eventAt).result;
      currentReadbacks.set(key, current);
    }
    return pointFindings(current, row.point).length > 0;
  });
  items.push(...actualUseCheckItems(binding, actual));
  const contracts: UseCheckContractComparison[] = [];
  const replayReads = new Map<string, UseCheckObservation>();
  for (const expected of feedback.items) {
    const { receipt, question, input: values, point, projection, eventAt, knownAt } = expected;
    if (!receipt || !question || !values || !point?.use || !projection ||
        expected.location !== 'slots.' + projection.slot || !equivalent(question.inputs, values)) continue;
    const comparison: UseCheckContractComparison = { expected, basis: 'replay' };
    contracts.push(comparison);
    const key = canonical([question, point, eventAt, knownAt]);
    let read = replayReads.get(key);
    if (!read) {
      read = batch.read(question, 'readback', point, eventAt);
      replayReads.set(key, read);
    }
    if (read.limit || batch.restricted || knownAt || !['ok', 'partial'].includes(read.result.status)) continue;
    const hits = pointFindings(read.result, point, true).filter(row => row.state === 'hit' && object(row.slots));
    if (hits.length !== 1) continue;
    const slots = hits[0]!.slots as Record<string, unknown>;
    const readback = Object.hasOwn(slots, projection.slot)
      ? { slot: projection.slot, state: 'present' as const, value: slots[projection.slot] }
      : { slot: projection.slot, state: 'missing' as const };
    comparison.observed = { id: canonicalDigest([binding.revision, key, expected.location]), version: binding.revision,
      location: expected.location, point, input: values, eventAt, coverage: 'complete', projection: readback, refs: read.refs };
  }
  items.push(...compareUseChecks({ contracts }));
  if (frame.held) items.push({ id: 'prepared-held', kind: 'task', basis: 'prepared', support: 'computed',
    observation: 'incomplete', summary: '本次拟采用组合保留了部分正式前版，留置项需要按本次准备视图核对。', refs: [], coverage: 'limited' });
  const queueFeedback = sourceBatch?.pendingFeedback.map(feedbackKey) ?? [];
  const nextFeedback = feedback.version && (queueFeedback.length || feedback.nextCursor) ? {
    version: feedback.version, pending: queueFeedback, nextCursor: feedback.nextCursor, seenCursors: feedback.seenCursors,
  } : undefined;
  const pendingSources = sourceBatch?.pendingSources;
  const remaining = feedback.nextCursor || sourceBatch?.cursor ? null :
    pendingQuestions.length + queueFeedback.length + (pendingSources?.length ?? 0);
  const run = advanceUseCheck({ binding, at, input, items, remaining,
    previous: previous?.run, notes: request?.notes, cursor: continuation,
    sourceCursor: sourceBatch?.cursor, pendingQuestions, pendingSources, feedback: nextFeedback, capabilities: ['agent', 'read'],
    actions: checkActions(items),
  });
  run.feedback = nextFeedback;
  run.pendingSources = pendingSources;
  const originals = originalFiles([...continuing ? previous?.originals ?? [] : [],
    ...sourceBatch?.rechecked.map(row => row.position) ?? [], ...frame.checkedProofs]);
  const entry: UseCheckEntry = { key: canonicalDigest([input, request?.requestId, continuation]), at, input,
    requestId: request?.requestId, signature, run, questions: selected, evidence, uses,
    feedback: [...new Map([...existingFeedback, ...feedback.items.map(feedbackKey)].map(key => [key.id, key])).values()], originals };
  return { entry, preceding: latest?.key };
}

function originalFiles(positions: UseCheckPosition[]) {
  return [...new Map(positions.map(position =>
    [canonical([position.source, position.path, position.version, position.snapshot]), position])).values()];
}

function verifyRetained(frame: AuthorCheckFrame, entry: UseCheckEntry) {
  if (entry.originals?.length && !frame.access.original) {
    throw new Problem('out_of_scope', '复核原件已不在当前许可范围');
  }
  for (const position of entry.originals ?? []) {
    const source = frame.first.task.sources.find(row => row.id === position.source);
    if (!source || sourceSnapshot(source) !== position.snapshot) throw stale();
    const { observation } = frame.context.io.sources.read(frame.binding.task, source, position.path, position.lines);
    if (observation.version !== position.version || observation.digest !== position.digest) throw stale();
  }
  matchFeedback(frame, entry.feedback ?? []);
}

function verifyReferenceInputs(frame: AuthorCheckFrame, evidence: string[]) {
  if (!evidence.length) return;
  const known = new Map(frame.contents.evidence);
  const originals = new Map([...known.values(), ...frame.rows.flatMap(row => row.observations)].map(row => [row.id, row]));
  for (const ref of evidence) {
    const id = unversionedRef(ref);
    if (id !== ref && ref !== frame.binding.revision + '/' + id) throw stale();
    const position = known.get(id) ?? originals.get(id);
    if (!frame.access.original || !position) throw new Problem('out_of_scope', '复核原件不在当前获准范围');
    const source = frame.first.task.sources.find(row => row.id === position.source);
    if (!source) throw new Problem('out_of_scope', '复核原件不在当前获准范围');
    const { observation } = frame.context.io.sources.read(frame.binding.task, source, position.path, position.lines);
    if (observation.id !== position.id) throw stale();
  }
}

export function saveAuthorCheck(frame: AuthorCheckFrame, computed: Recorded | Pending): UseCheckSummary {
  if ('replay' in computed) return presentCheck(computed.entry.run.summary);
  frame.verify();
  verifyRetained(frame, computed.entry);
  const saved = frame.store.append(frame.binding, computed.entry,
    { state: frame.guard, preceding: computed.preceding });
  return presentCheck(saved.entry.run.summary);
}

export function displayCheckPage(frame: AuthorCheckFrame, call: Extract<UseCheckCall, { mode: 'page' }>) {
  const record = frame.store.latest(frame.binding, call.selector?.at);
  if (!record) {
    if (call.selector || call.page.cursor) throw stale();
    return { workspace: frame.binding.workspace, task: frame.binding.task, result: 'ok', useCheck: showUseCheck(frame) };
  }
  verifyRetained(frame, record);
  return useCheckPage(frame.binding, record.run, call.page);
}

export function automaticCheckResult(frame: AuthorCheckFrame, work: Work, response: Response) {
  if (work.mode === 'show' || work.mode === 'run' &&
      (!sameProductionResult(frame, response) || response.replay === true && frame.store.latest(frame.binding))) {
    return showUseCheck(frame);
  }
  if (work.mode === 'source') return sourceOnly(frame, work.capture);
  return computeBatch(frame, undefined, false, work.capture ? undefined : frame.previousAuthorRevision(response));
}
