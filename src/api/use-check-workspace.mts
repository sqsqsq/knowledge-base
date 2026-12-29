import { randomBytes } from 'node:crypto';
import { readerV2 } from '../access/reading.mjs';
import { fitsJson } from '../app/production/review-output.mjs';
import { advance } from '../app/production/item.mjs';
import { authoringIdentity } from '../app/production/tasks.mjs';
import { actionReasonLimit, actualUseCheckItems, advanceUseCheck, isVersionInquiry, preciseSourceSelection,
  presentUseCheck, useCheckPage, useCheckReadbackId, type PreciseSourceSelection } from '../app/production/use-check.mjs';
import { citedCondition, flat } from '../app/production/use-check-distinctions.mjs';
import { changedSourcePrefix, unreadCounterpart } from '../app/production/use-check-counterparts.mjs';
import { exitDependency } from '../app/production/source-discovery.mjs';
import { compareUseChecks, useCheckOccurrenceInputs, type UseCheckContractComparison } from '../app/production/use-check-comparison.mjs';
import { trialIssue } from '../app/production/try-read-view.mjs';
import type { WorkspaceAction } from '../app/production/workspace.mjs';
import { unversionedRef } from '../knowledge/projection/formal-identity.mjs';
import { object } from '../knowledge/model/semantics.mjs';
import { ordinaryKey, revisions, type Candidate, type Claim } from '../knowledge/reconstruction/revisions.mjs';
import type { Rule } from '../knowledge/reconstruction/rules.mjs';
import { lifted, restrictions } from '../knowledge/reconstruction/revised-sentences.mjs';
import { overlap, wordsOf, type Draft } from '../knowledge/reconstruction/source-distinctions.mjs';
import { sourceLines } from '../knowledge/reconstruction/exploration.mjs';
import { lineSpan } from '../knowledge/reconstruction/source-windows.mjs';
import type { TrialQuestion } from '../ports/try-read.mjs';
import {
  useCheckProtocol, type UseCheckCapture, type UseCheckEntry, type UseCheckFeedback, type UseCheckFeedbackKey,
  type UseCheckFeedbackProgress, type UseCheckItem, type UseCheckObservation,
  type UseCheckPoint, type UseCheckPosition, type UseCheckRequest, type UseCheckSourceProbe, type UseCheckSummary,
} from '../ports/use-check.mjs';
import { sourceSnapshot } from '../ports/source.mjs';
import { canonical, canonicalDigest, digest as contentDigest, Problem } from '../shared/values.mjs';
import { readTrialQuestion, returnedRefs, trialAuthorScope, tryReadBudget, validateTrialQuestions } from './try-read.mjs';
import type { Lead } from './review-hint.mjs';
import type { AuthorCheckFrame } from './use-check-frame.mjs';
import { unavailableCheck } from './use-check-frame.mjs';
import { formalSourceReader, queuedPredecessor, readFormalClaims,
  type FormalSourceClaim } from './use-check-formal-sources.mjs';
import type { UseCheckCall } from './use-check-request.mjs';
import { checkSourceWindow, covers } from './use-check-sources.mjs';
import { listedPlaces, unwritten, type Unwritten } from './use-check-unwritten.mjs';

const unique = <T,>(rows: Iterable<T>) => [...new Set(rows)];
const equivalent = (left: unknown, right: unknown) => canonical(left) === canonical(right);
const questionKey = (question: TrialQuestion) => canonicalDigest([question.id, question.inputs]);
const anchor = (frame: AuthorCheckFrame) => canonicalDigest(['use-check:anchor', frame.binding]);
const stale = () => new Problem('stale_input', '当前使用复核输入已变化，请重新取得接续位置');
class FeedbackChanged extends Problem {
  constructor() { super('stale_input', '用法登记已变化，请从当前版本重新复核'); }
}
class FeedbackUnavailable extends Problem {
  constructor() { super('out_of_scope', '用法引用不在当前获准范围'); }
}
class RetainedSourceUnavailable extends Problem {
  constructor(result: Problem['result']) { super(result, '原复核材料当前无法复验，请按获准范围重新核对'); }
}
const retainedInvalid = (error: unknown) => error instanceof FeedbackChanged || error instanceof FeedbackUnavailable ||
  error instanceof RetainedSourceUnavailable;

type Work = { task: string; mode: 'run' | 'show' | 'source'; capture?: UseCheckCapture; changed?: true };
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
    return { task, mode: 'run', changed: true };
  }
}

// A scoped read has already returned its authorized original; it needs no task-wide trial.
export function readUseCheck(action: WorkspaceAction, response: unknown, offerEvidenceCheck = false): UseCheckSummary | undefined {
  if (action.command !== 'read' || action.result || action.independent || action.review?.section ||
      !object(response) || response.result !== 'ok' || !object(response.current) || response.current.state !== 'read' ||
      !object(response.current.at)) return;
  const { source, path, snapshot, version, lines, digest } = response.current.at;
  if (typeof source !== 'string' || typeof path !== 'string' || typeof snapshot !== 'string' ||
      typeof version !== 'string' || typeof digest !== 'string' || lines !== undefined && typeof lines !== 'string') return;
  const position = { source, path, snapshot, version, lines, digest };
  const id = canonicalDigest(['use-check:scoped-original', response.task, position]);
  const refs = typeof response.evidence === 'string' ? [response.evidence] : [];
  const content = typeof response.content === 'string' && !action.find ? response.content : undefined;
  const raw = content === undefined ? [] : sourceLines(content);
  const span = lines === undefined ? { line: 1, end: raw.length } : lineSpan(lines);
  const probes = span && raw.length && Array.isArray(response.current.probes) ?
    (response.current.probes as UseCheckSourceProbe[]).flatMap(row => {
      if (!row.probe.sites.length) return [];
      const excerpts: { role: string; original?: string }[] = [];
      let clipped = false;
      for (const site of row.probe.sites) {
        const at = lineSpan(site.lines);
        if (site.source !== source || site.path !== path || site.snapshot !== snapshot || site.version !== version ||
            !at || at.line < span.line || at.end > span.end || at.end - span.line >= raw.length) return [];
        const original = raw.slice(at.line - span.line, at.end - span.line + 1).join('\n');
        if (site.digest && site.digest !== contentDigest(original)) return [];
        const excerpt = { role: site.role, original };
        if (fitsJson([...excerpts, excerpt], 3 * 1024)) excerpts.push(excerpt);
        else {
          clipped = true;
          excerpts.push({ role: site.role });
        }
      }
      return [{ ...row, excerpts, clipped }];
    }).slice(0, 2) : [];
  const task = response.task;
  const command = offerEvidenceCheck && typeof task === 'string' && /^[\w-]+$/.test(task) &&
    refs[0] && /^[a-f0-9]{64}$/.test(refs[0]) ? `kb.cmd try-read ${task} --check --evidence ${refs[0]}` : undefined;
  const items: UseCheckItem[] = probes.map(({ id, probe, excerpts, clipped }) => ({ id, kind: 'source', basis: 'source',
    support: 'computed', observation: 'present', coverage: 'limited', refs: probe.sites.flatMap(site => site.ref ?? []),
    summary: probe.distinction, probe, position: probe.sites[0], after: { excerpts, ...(clipped ? { clipped: true } : {}) } }));
  items.push({ id, kind: 'source', basis: 'source', observation: 'present', support: 'literal',
    summary: '已读取当前工作项的固定原件。', refs, position });
  const suggestions = probes.flatMap((row, index) => {
    const exact = typeof row.relation === 'string' && !!row.relation.trim() && /^[a-f0-9]{64}$/.test(row.id);
    if (index > 0 && !exact) return [];
    const hint = command ? ` 可用 ${command}${exact ? ` --probe ${row.id}` : ''} --json 续查。` : '';
    const reason = hint && hint.length < actionReasonLimit ?
      row.probe.distinction.slice(0, actionReasonLimit - hint.length).toWellFormed() + hint : row.probe.distinction;
    return [{ kind: 'agent' as const, items: [row.id], reason }];
  });
  return presentCheck({
    v: useCheckProtocol, stop: 'limited', coverage: 'limited', more: false,
    counts: { observed: items.length, compared: 0, unresolved: probes.length, remaining: null },
    items,
    next: [...suggestions,
      { kind: 'read', items: [id], reason: '用原 read 按显示的来源、路径和行段复查这处原件' }],
  });
}

export function sameProductionResult(frame: AuthorCheckFrame, response: Response) {
  if (response.replay !== true) return true;
  if (typeof response.revision === 'number' && typeof response.item === 'string') {
    const row = frame.rows.find(entry => entry.task.item === response.item);
    return !!row && advance(row).next.revision === response.revision;
  }
  return response.continuable === true;
}

/** What this write saved. A brief reply names the entries without their wording. */
const receiptOf = ({ context, binding }: AuthorCheckFrame, response?: Response) => typeof response?.request === 'string' ?
  context.io.state.write?.read(binding.workspace, binding.task, response.request) : undefined;

function acceptedLocalBasis(frame: AuthorCheckFrame, response?: Response) {
  const { access, binding, context, rows } = frame;
  if (!response || !access.original || access.managed || access.items || frame.disclosure || binding.subject.kind === 'prepared' ||
    frame.official.length || authoringIdentity(context)) return [];
  const receipt = receiptOf(frame, response);
  const steps = receipt ? receipt.groups.flatMap(group => group.steps) :
    typeof response.item === 'string' && typeof response.revision === 'number' ?
      [{ item: response.item, revision: response.revision }] : [];
  const byItem = Map.groupBy(steps, step => step.item);
  if (!byItem.size) return [];
  // Documents and requirements can have their own readable record without a registered object.
  const localClaim = (claim: Claim) => (!claim.form || claim.form === 'claim') &&
    (claim.kind === 'implementation' || claim.kind === 'observation');
  return rows.flatMap(row => {
    const written = byItem.get(row.task.item);
    if (!written || row.submissions.findLast(entry => entry.revision !== null)?.revision !== Math.max(...written.map(step => step.revision))) return [];
    const saved = new Set(written.map(step => step.revision));
    const introduced = new Set(row.submissions.flatMap(entry => entry.revision !== null && saved.has(entry.revision) ?
      ((JSON.parse(entry.raw) as Candidate).claims ?? []).filter(localClaim).map(ordinaryKey) : []));
    if (!introduced.size) return [];
    const registered = new Set(row.observations.filter(proof => !proof.query && proof.version && proof.digest).map(proof => proof.id));
    const effective = revisions(row.submissions).current?.claims ?? [];
    const registeredObjects = new Set(effective.flatMap(claim => claim.form === 'object' && object(claim.detail) && claim.detail.identity ?
      [claim.subject] : []));
    return effective.filter(claim => localClaim(claim) && !registeredObjects.has(claim.subject) && introduced.has(ordinaryKey(claim)))
      .flatMap(claim => claim.evidence.filter(ref => registered.has(ref)));
  });
}

/** Current sentences and the originals they cite, limited to work this author can see. */
function currentDrafts(frame: AuthorCheckFrame, relations = false): Draft[] {
  const work = frame.rows.flatMap(({ submissions }) => revisions(submissions).current ?? []);
  const claims = work.flatMap(row => row.claims ?? []);
  // A rewritten formal statement is a sentence of this author too.
  const pages = new Map(frame.official.map(({ record }) => [record.id, record.name]));
  const rewritten = work.flatMap(row => row.recordEdits ?? []).flatMap(({ record, change, evidence }) => {
    const text = [change?.text, change?.value, change?.unit, change?.rel, change?.to].filter(Boolean).join(' ');
    return text ? [{ text, refs: evidence, about: pages.get(record) }] : [];
  });
  const names = new Map(claims.flatMap(claim => claim.form === 'object' ? [[claim.subject, claim.text] as const] : []));
  return [...rewritten, ...claims.flatMap(claim => {
    if (claim.form === 'object' || claim.form === 'link' && !relations) return [];
    const about = names.get(claim.subject);
    if (claim.form !== 'rule') return [{ text: claim.text, refs: claim.evidence, about }];
    const { detail } = claim as Rule;
    // Structured branches can carry a condition that their short text does not repeat.
    return [{ text: claim.text + '\n' + wordsOf(detail), about,
      refs: unique([...claim.evidence, ...detail.branches.flatMap(branch => branch.evidence)]) }];
  })];
}

const revisedQuestion = '旧句 was 的限制在换稿后没有哪一句再作，draft 却仍在说同一件事。新依据改变了原来那类对象、动作或时点吗？有据可保留。';

/** Restrictions these changes have taken away from an object. `settled` names those that stand in the new wording. */
function liftedRestrictions(frame: AuthorCheckFrame, changes: readonly UseCheckItem[], drafts: readonly Draft[]) {
  const settled: string[] = [];
  const found = changes.flatMap(({ id: item, before, after }) => {
    if (!object(before) || !object(after) || typeof before.text !== 'string' || typeof after.text !== 'string') return [];
    const id = (was: string) => canonicalDigest(['use-check:revised/1', before.id, was]);
    // What the new wording makes again can be lost again.
    settled.push(...restrictions(after.text).map(row => id(row.was)));
    if (after.textChanged !== true) return [];
    // A reader who asks about this object does not get what stands under another one.
    const name = frame.official.find(({ record }) => record.id === before.record)?.record.name;
    const [own, elsewhere] = [true, false].map(mine => [...drafts, ...name === undefined ? [] : frame.formalStatements()]
      .filter(row => (row.about === undefined || name === undefined || row.about === name) === mine));
    const rows = lifted(before.text, { own: own!.map(row => row.text), elsewhere, name });
    settled.push(...restrictions(before.text).filter(row => !rows.some(({ was }) => was === row.was)).map(row => id(row.was)));
    return rows.map(row => ({ item, id: id(row.was), text: after.text as string, ...row }));
  });
  return { found, settled };
}

/** Pairs a sentence with the one it replaced, as the comparison of both versions found them. */
function withFormer(drafts: Draft[], changes: readonly UseCheckItem[]): Draft[] {
  const former = new Map(changes.flatMap(({ before, after }) => object(before) && object(after) && after.textChanged === true &&
    typeof before.text === 'string' && typeof after.text === 'string' ? [[after.text, before.text] as const] : []));
  return former.size ? drafts.map(row => former.has(row.text) ? { ...row, was: former.get(row.text) } : row) : drafts;
}

/** All text an ordinary reader gets for the task's own question. Nothing is said where that cannot be asked. */
function heard(frame: AuthorCheckFrame): string | undefined {
  const question = naturalQuestion(frame);
  if (!question) return;
  const batch = readBatch(frame);
  const texts: string[] = [];
  for (const row of question.purpose === 'explain' ? [question] : [question, explanationQuestion(question)]) {
    const { result, limit } = batch.read(row, 'natural');
    if (limit || result.status !== 'ok' && result.status !== 'partial') return;
    for (const { record } of result.materials) for (const part of [...record.claims ?? [], ...record.fields ?? []]) texts.push(flat(part.text ?? ''));
    for (const finding of result.findings) if (object(finding) && object(finding.rule) && typeof finding.rule.text === 'string') texts.push(flat(finding.rule.text));
  }
  return texts.join('\n');
}

const statementLimit = 200;
/** A large knowledge base is narrowed by the task's own words before any original is opened. */
function relevantStatements(frame: AuthorCheckFrame): Draft[] {
  const all = frame.earlierStatements();
  if (all.length <= statementLimit) return all;
  const { goal } = frame.first.task;
  return all.map(row => ({ row, near: overlap(goal, row.text) })).sort((a, b) => b.near - a.near).slice(0, statementLimit).map(({ row }) => row);
}

export function limitCheck(error: unknown) {
  return unavailableCheck(error instanceof Problem && error.result === 'out_of_scope' ? 'denied' :
    error instanceof Problem && error.result === 'stale_input' ? 'stale_input' : 'unavailable');
}

export function presentCheck(summary: UseCheckSummary) {
  return presentUseCheck(summary, process.env.KB_USE_CHECK_SUGGESTIONS !== '0');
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
  if (!port) return { items: [] as UseCheckFeedback[], nextCursor: undefined };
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
      const found = byId.get(key.id);
      if (!found) throw new FeedbackUnavailable();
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
    if (continuing && previous) throw new FeedbackUnavailable();
    return empty;
  }
  if (continuing && !previous) return empty;
  if (previous?.version !== undefined && previous.version !== version) throw new FeedbackChanged();
  const seenCursors = [...previous?.seenCursors ?? []];
  if (continuing && previous?.pending.length) {
    return { items: matchFeedback(frame, previous.pending), nextCursor: previous.nextCursor, version, seenCursors };
  }
  if (continuing && !previous?.nextCursor) return empty;
  const page = visibleFeedback(frame, continuing ? [] : uses, continuing ? previous?.nextCursor : undefined);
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

function readbackItem(observed: UseCheckObservation, frame: AuthorCheckFrame, formalClaims: FormalSourceClaim[]): UseCheckItem {
  const { question, route, result, refs, limit } = observed;
  const fragments: { member?: string; field: string; text: string }[] = [];
  const maximum = 8;
  let clipped = !!limit;
  const seen = new Set<string>();
  function retain(value: unknown, field: string, member?: string) {
    if (typeof value !== 'string' || !value.trim()) return;
    const key = canonical([member, field, value]);
    if (seen.has(key)) return;
    if (fragments.length === maximum) { clipped = true; return; }
    seen.add(key);
    clipped ||= value.length > 420;
    fragments.push({ member, field, text: value.slice(0, 420) });
  }
  for (const row of result.findings) {
    if (!object(row) || !object(row.rule)) continue;
    const { rule } = row;
    retain(rule.text, 'claim.text', typeof rule.ref === 'string' ? rule.ref : undefined);
  }
  for (const { member, record } of result.materials) {
    if (record.type === 'Evidence') continue;
    for (const claim of record.claims ?? []) retain(claim.text, 'claims/' + claim.id + '/text', member.ref);
    for (const field of record.fields ?? []) retain(field.text, 'fields/' + field.id + '/text', member.ref);
    for (const premise of record.premises ?? []) retain(premise.text, 'premises/' + premise.id + '/text', member.ref);
  }
  const title = route === 'natural' ? '原题' : '复核题';
  const starts = result.findings.flatMap(row => object(row) && Array.isArray(row.starts) ? row.starts : [])
    .flatMap(row => object(row) && typeof row.name === 'string' ? [row.name] : []).slice(0, 3);
  const level = fragments.length ? 'content' : starts.length || refs.length ? 'location' : 'unobserved';
  const observation = level === 'content' ? 'present' : result.status === 'unavailable' ? 'unobserved' : 'incomplete';
  const place = starts.length ? '（' + starts.join('、') + '）' : '';
  return { id: useCheckReadbackId(question, route), kind: 'readback', basis: 'author_check',
    observation, support: level === 'unobserved' ? 'unknown' : 'literal', refs, questionId: question.id, input: question.inputs,
    summary: level === 'content' ? title + '经普通消费取得这些可见正文片段' + place + '。' :
      level === 'location' ? title + '只取得入口或引用' + place + '，当前回包未带可引用正文。' :
      (limit ? title + '读回超出响应预算，可分段取材。' :
        title + (result.status === 'no_match' ? '的普通读取在当前范围未命中。' : '暂未取得可用材料。')),
    coverage: result.status === 'ok' ? 'complete' : result.status === 'denied' ? 'denied' :
      result.status === 'version_mismatch' ? 'wrong_version' : 'limited',
    after: { route, level, purpose: question.purpose, role: question.role, status: result.status, view: frame.binding.revision,
      ...(fragments.length ? { fragments } : {}), clipped, gaps: result.gaps.slice(0, 16),
      ...(formalClaims.length ? { formalClaims } : {}) },
  };
}

const explanationQuestion = (original: TrialQuestion): TrialQuestion => ({
  ...original, id: 'explain-' + canonicalDigest(original), purpose: 'explain',
});

function investigationInput(frame: AuthorCheckFrame) {
  if (!frame.access.original) return [];
  return unique(frame.rows.flatMap(({ task, observations }) => observations
    .filter(observation => !observation.query && observation.digest && observation.version)
    .map(observation => canonical([task.item, observation.source, observation.path, observation.lines,
      observation.version, observation.digest])))).sort();
}

function reusableReadbacks(frame: AuthorCheckFrame, previous: UseCheckEntry | undefined):
    { items?: UseCheckItem[]; feedback?: UseCheckFeedback[] } {
  if (!previous) return {};
  try {
    return { items: previous.run.items, feedback: verifyRetained(frame, previous) };
  } catch (error) {
    if (!(error instanceof Problem)) throw error;
    return {};
  }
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
  const lookup = capture?.kind === 'source-lookup' ? capture : undefined;
  const batch = checkSourceWindow(frame, [], [], [], undefined, lookup);
  const result = advanceUseCheck({ binding: frame.binding, at: anchor(frame), input: anchor(frame),
    items: batch.items, remaining: null, coverage: batch.coverage, capabilities: ['read'] });
  const isHit = (item: UseCheckItem) => lookup !== undefined && item.position !== undefined &&
    object(item.after) && item.after.literal === lookup.literal;
  const items = result.items.toSorted((left, right) => Number(isHit(right)) - Number(isHit(left))).slice(0, 6);
  const targets = items.flatMap(item => item.position ? [item.id] : []);
  const shown = presentCheck({ ...result.summary, at: undefined, nextCursor: undefined, items,
    next: targets.length ? [{ kind: 'read', items: targets,
      reason: '用当前获准工作项的 read 按显示的来源、路径和行段复查。其它获准原件可用 read --find 按相同字面核对。' }] : [] });
  return { ...shown, more: (shown.items?.length ?? 0) < result.items.length };
}

type Recorded = { entry: UseCheckEntry; replay: boolean };
type Pending = { entry: UseCheckEntry; preceding?: string; lead?: Lead };
const actualDifference = (item: UseCheckItem) => item.kind !== 'source' &&
  (item.observation === 'different' || item.observation === 'missing') && item.refs.length > 0;

function checkActions(items: UseCheckItem[], retainedProbeIds?: ReadonlySet<string>, focusedProbeIds?: ReadonlySet<string>,
    questions?: ReadonlyMap<string, { question: string }>) {
  items = items.filter(item => item.probe?.reason !== exitDependency);
  const difference = items.find(item => questions?.has(item.id)) ?? items.find(actualDifference);
  const cited = focusedProbeIds?.size ? [] : items.filter(item => item.probe?.reason === citedCondition);
  const unread = focusedProbeIds?.size ? [] : items.filter(item => item.probe?.reason === unreadCounterpart);
  if (cited.length || unread.length) items = items.filter(item => !cited.includes(item) && !unread.includes(item));
  const inquiries = items.filter(isVersionInquiry);
  const missingVersion = inquiries.find(item => object(item.after) && item.after.versionStatus === 'no_current_match');
  const version = missingVersion ?? inquiries[0];
  const complete = items.filter(item => item.observation === 'present' && item.probe?.sites.length);
  const eligible = new Map(items.map(item => [item.id, item]));
  const focused = [...focusedProbeIds ?? []].flatMap(id => eligible.get(id) ?? []);
  const fresh = complete.filter(item => !retainedProbeIds?.has(item.id));
  const probe = focused.find(item => item.probe?.direction && item.probe.sites.length > 1) ??
    focused.find(item => (item.probe?.sites.length ?? 0) > 1) ?? focused[0] ??
    fresh.find(item => item.probe!.sites.length > 1) ?? complete.find(item => item.probe!.sites.length > 1) ??
    fresh.find(item => item.probe!.direction) ?? complete.find(item => item.probe!.direction) ?? fresh[0] ?? complete[0];
  const directions = new Set([probe?.probe?.direction]);
  const other = [...focused, ...fresh.filter(item => item.probe!.sites.length > 1),
    ...complete.filter(item => item.probe!.sites.length > 1), ...fresh, ...complete].filter(item => {
    const direction = item.probe?.direction;
    if (!direction || directions.has(direction)) return false;
    directions.add(direction);
    return true;
  });
  const source = items.find(item => item.kind === 'source' && item.position &&
    (item.observation === 'present' || item.observation === 'incomplete'));
  const chosen = probe ?? (!difference && !version ? source : undefined);
  // A pair that already shows both ends of the same place says more than the lone end.
  const lone = unread[0]?.probe?.sites[0];
  const paired = lone && chosen?.probe?.sites.some(site => site.source === lone.source && site.path === lone.path &&
    covers(site.lines, lone.lines)) ? chosen : undefined;
  return [difference, ...cited.slice(0, 1), paired, ...unread.slice(0, 1),
    ...[...focused.length ? [chosen, version] : [version, chosen]].filter(item => item !== paired), ...other,
    ...cited.slice(1), ...unread.slice(1)].flatMap(item => !item ? [] : ({
    id: item.id, kind: 'agent' as const,
    reason: item === version ? item === missingVersion ?
      '本次同来源清点尚无该旧说法所用依据的同版内容，可按当前原件核实。' :
      '同来源成员清单未查到旧引用版号，可继续核对旧版层级和对应原位。' :
      preciseSourceSelection(item) ? item.summary :
        item.probe && item.observation === 'present' ? item.probe.distinction : questions?.get(item.id)?.question ?? '核对实际影响与依据范围。',
  }));
}

export function computeAuthorCheck(frame: AuthorCheckFrame, request?: UseCheckRequest, continueCurrent = false): Recorded | Pending {
  try {
    return computeBatch(frame, request, continueCurrent);
  } catch (error) {
    if (request || !continueCurrent || !retainedInvalid(error)) throw error;
    return computeBatch(frame);
  }
}

export function computeAuthorCheckFromEvidence(frame: AuthorCheckFrame, ref: string, probe?: string): Recorded | Pending {
  if (frame.access.managed) throw new Problem('out_of_scope', '当前工作区应使用完整复核请求');
  return computeBatch(frame, undefined, false, { focus: ref, probe });
}

function computeBatch(frame: AuthorCheckFrame, request?: UseCheckRequest, continueCurrent = false,
    { previousAuthorRevision, response, change, focus, probe }: { previousAuthorRevision?: string; response?: Response;
      change?: string; focus?: string; probe?: string } = {}): Recorded | Pending {
  const { store, binding } = frame;
  const latest = store.latest(binding);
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
  const selectedAt = request?.at && request.at !== anchor(frame) ? store.latest(binding, request.at) : latest;
  const continuation = request?.cursor ?? (!request && continueCurrent ? latest?.run.summary.nextCursor : undefined);
  if (request?.at && request.at !== anchor(frame) && !selectedAt ||
      continuation && (selectedAt?.key !== latest?.key || continuation !== selectedAt?.run.summary.nextCursor)) throw stale();
  const requested = focus === undefined ? request?.sources ?? [] : [focus];
  const previous = requested.length && !continuation ? latest ?? selectedAt : selectedAt;
  const evidence = unique([...previous?.evidence ?? [], ...request?.sources ?? []]);
  const uses = unique([...previous?.uses ?? [], ...request?.uses ?? []]);
  const continuing = !!continuation;
  const localProbe = probe ?? request?.probe;
  let precise: PreciseSourceSelection | undefined;
  if (localProbe !== undefined) {
    if (continuing || requested.length !== 1) throw new Problem('invalid_arguments', '选择局部线索须指定一条本次取证');
    const ref = requested[0]!;
    precise = { ref, probe: localProbe, item: frame.preciseOriginal(ref).item };
  } else if (continuing && previous) {
    const selected = new Map(previous.run.items.flatMap(item => {
      const selection = preciseSourceSelection(item);
      return selection?.pending ? [[selection.pending, selection] as const] : [];
    }));
    precise = previous.run.pendingProbes?.flatMap(row => selected.get(row.id) ?? [])[0];
  }
  // The selected original is read through the batch so its raw bytes can also serve the chosen sites.
  const verifyEvidence = focus === undefined ? evidence : unique([...evidence, focus]);
  verifyReferenceInputs(frame, precise ? verifyEvidence.filter(ref => ref !== precise.ref) : verifyEvidence);
  const priorFeedback = previous?.run.feedback;
  const page = feedbackBatch(frame, uses, continuing ? priorFeedback : undefined, continuing);
  if (request?.uses?.some(id => !page.items.some(row => row.id === id))) throw new FeedbackUnavailable();
  const pending = !continuing && priorFeedback?.pending.length ?
    visibleFeedback(frame, priorFeedback.pending.map(row => row.id)).items : [];
  const carryCursor = !continuing && uses.length > 0 && priorFeedback?.version === page.version && priorFeedback?.nextCursor;
  const feedback = !continuing ? {
    ...page,
    items: [...new Map([...pending, ...page.items].map(row => [row.id, row])).values()],
    nextCursor: page.nextCursor ?? (carryCursor || undefined),
    seenCursors: carryCursor ? priorFeedback!.seenCursors : page.seenCursors,
  } : page;
  let feedbackLimited = !continuing && (pending.length < (priorFeedback?.pending.length ?? 0) ||
    uses.some(id => !page.items.some(row => row.id === id)));
  const existingFeedback = continuing ? previous?.feedback ?? [] : [];
  const continuedFeedback = continuing && previous ? verifyRetained(frame, previous) : undefined;
  for (const note of request?.notes ?? []) {
    if (!selectedAt?.run.items.some(item => item.id === note.id) ||
        note.refs.some(ref => !selectedAt.run.items.some(item => item.refs.includes(ref)))) {
      throw new Problem('out_of_scope', '复核说明的项目或引用不在当前可见记录中');
    }
  }
  const originalQuestion = naturalQuestion(frame);
  const questions = new Map<string, TrialQuestion>();
  const predecessor = previous ? undefined : frame.predecessorQuestions();
  const authorScope = frame.access.managed ? frame.access.trialScope : trialAuthorScope();
  function readAuthorQuestions(revision: string) {
    return !frame.disclosure && authorScope && binding.subject.kind !== 'prepared' ?
      store.authorQuestions?.(binding.workspace, binding.task, authorScope, revision) ?? [] : [];
  }
  const currentQuestions = readAuthorQuestions(binding.revision);
  const authorQuestions = continuing ? [] : [...currentQuestions,
    ...previousAuthorRevision && previousAuthorRevision !== binding.revision ? readAuthorQuestions(previousAuthorRevision) : []];
  const currentMaterial = canonicalDigest([investigationInput(frame), unique(currentQuestions.map(canonical)).sort()]);
  const selectedMaterial = continuing ? previous?.selectedMaterial : currentMaterial;
  const transferable = !frame.disclosure && (!previous || response) ?
    [...store.priorQuestions(binding), ...predecessor?.questions ?? []] : [];
  const historical = [...previous?.questions ?? [], ...transferable, ...authorQuestions];
  const history = [...new Map(historical.filter(question => validateTrialQuestions([question]) &&
    (!originalQuestion || questionKey(question) !== questionKey(originalQuestion))).map(question => [questionKey(question), question])).values()];
  for (const question of [...originalQuestion ? [originalQuestion] : [], ...history, ...request?.questions ?? []]) {
    const key = questionKey(question);
    const existing = questions.get(key);
    if (existing && !equivalent(existing, question)) throw new Problem('invalid_arguments', '同一复核题号已用于不同题面或输入');
    questions.set(key, question);
  }
  const selected = [...questions.values()];
  change ??= previous?.change;
  let input: string;
  let baseInput: string | undefined;
  if (continuing) input = previous!.input;
  else {
    baseInput = canonicalDigest(['use-check-selection/4', binding, selected, evidence.slice().sort(),
      uses.slice().sort(), page.version, page.items.map(item => canonical(feedbackKey(item))).sort(), page.nextCursor,
      selectedMaterial, change]);
    // A default check replays the last focus while its underlying inputs still match.
    input = requested.length ? baseInput + ':' + canonicalDigest(localProbe === undefined ? unique(requested.map(unversionedRef)).sort() :
      ['use-check:chosen-probe', precise]) :
      previous?.input.split(':', 1)[0] === baseInput ? previous.input : baseInput;
  }
  let at = continuing || previous?.input === input ? previous!.at : canonicalDigest([binding, input,
    requested.length ? latest?.key : undefined]);
  let reuseProgress = true;
  if (!continuing && previous?.input === input) {
    try {
      verifyRetained(frame, previous);
    } catch (error) {
      if (!retainedInvalid(error)) throw error;
      // A later page can expire while the newly selected first page stays
      // identical. Restart that traversal under a fresh computation version.
      feedbackLimited ||= error instanceof FeedbackUnavailable;
      reuseProgress = false;
      if (!requested.length) input = baseInput!;
      at = canonicalDigest([binding, input, previous.key]);
    }
    if (reuseProgress) {
      if (!request) return { entry: previous, replay: true };
      const { run: retained } = previous;
      const key = canonicalDigest([input, request.requestId]);
      if (!request.notes?.length) return { entry: { ...previous, key, requestId: request.requestId, signature }, preceding: latest?.key };
      const run = advanceUseCheck({ binding, at: previous.at, input, items: [], remaining: retained.summary.counts?.remaining ?? null,
        previous: retained, notes: request.notes, sourceCursor: retained.sourceCursor,
        pendingQuestions: retained.pendingQuestions, pendingSources: retained.pendingSources, pendingProbes: retained.pendingProbes,
        feedback: retained.feedback,
        capabilities: ['agent', 'read'], actions: checkActions(retained.items) });
      return { entry: { ...previous, key, requestId: request.requestId, signature, run },
        preceding: latest?.key };
    }
  }
  const batch = readBatch(frame);
  const formerQueue = previous?.run.pendingQuestions ?? [];
  const queue = continuing ? formerQueue : [...new Map([...selected, ...formerQueue].map(question => [questionKey(question), question])).values()];
  const visible = queue.slice(0, 16);
  const pendingQuestions = queue.slice(visible.length);
  const retained = !continuing && !response && reuseProgress ? reusableReadbacks(frame, previous) :
    { items: undefined, feedback: continuedFeedback };
  const priorItems = new Map((retained.items ?? []).map(item => [item.id, item]));
  const priorQuestions = new Map(previous?.questions.map(prior => [questionKey(prior), prior]));
  const observations: UseCheckObservation[] = [];
  const sourceInputs: Pick<UseCheckObservation, 'question' | 'route' | 'refs'>[] = [];
  const items: UseCheckItem[] = [];
  let readFormal: ReturnType<typeof formalSourceReader> | undefined;
  function observe(question: TrialQuestion, route: UseCheckObservation['route']) {
    const prior = priorItems.get(useCheckReadbackId(question, route));
    const sameQuestion = equivalent(priorQuestions.get(questionKey(question)), question) ||
      originalQuestion && equivalent(question, explanationQuestion(originalQuestion));
    if (sameQuestion && prior && object(prior.after) && prior.after.status === 'ok' && prior.after.view === binding.revision) {
      items.push(prior);
      sourceInputs.push({ question, route, refs: prior.refs });
      return;
    }
    const observed = batch.read(question, route);
    observations.push(observed);
    sourceInputs.push(observed);
    const formal = frame.access.original ? (readFormal ??= formalSourceReader(frame.official))(observed, binding.revision) : [];
    items.push(readbackItem(observed, frame, formal));
  }
  for (const question of visible) observe(question, equivalent(question, originalQuestion) ? 'natural' : 'diagnostic');
  if (!continuing && originalQuestion?.purpose !== 'explain' && originalQuestion &&
      items.some(item => item.questionId === originalQuestion.id && object(item.after) && item.after.level === 'location') &&
      !queue.some(question => question.purpose === 'explain' && question.question === originalQuestion.question &&
        equivalent(question.inputs, originalQuestion.inputs))) {
    const explanation = explanationQuestion(originalQuestion);
    if (visible.length === 16) pendingQuestions.push(explanation);
    else observe(explanation, 'diagnostic');
  }
  if (!previous && frame.predecessorChangedWork()) items.push({
    id: 'previous-changed-range', kind: 'source', basis: 'source', refs: [],
    observation: 'unobserved', support: 'unknown', coverage: 'limited',
    summary: '前驱任务尚有材料未取齐。本次按最近两版的差异调查，前次未核范围仍需单独复核。',
  });
  if (predecessor?.limited) items.push({ id: 'previous-questions', kind: 'task', basis: 'author_check',
    observation: 'unobserved', support: 'unknown', summary: '本次还没有取得可按当前范围复验的前驱题面。', refs: [], coverage: 'limited' });
  if (feedbackLimited) items.push({ id: 'feedback-scope', kind: 'task', basis: 'author_check',
    observation: 'unobserved', support: 'unknown', refs: [], coverage: 'limited', summary: '部分用法登记当前无法取得。' });
  if (!originalQuestion && !continuing) {
    items.push({ id: 'natural-entry', kind: 'task', basis: 'author_check', observation: 'unobserved', support: 'unknown',
      summary: '原任务没有可直接用于普通消费的题面。可另给获准的核对问题。', refs: [], coverage: 'unknown' });
  }
  // A local save can guide the author's inquiry without becoming a member of the candidate read view.
  const used = !continuing && !requested.length ? acceptedLocalBasis(frame, response) : [];
  if (!continuing && frame.access.original && frame.contents.changed.size) {
    for (const { member, payload } of frame.readView().projectedMembers()) {
      if (frame.contents.changed.has(member.page)) used.push(...payload.evidence);
    }
  }
  const former = !continuing && previousAuthorRevision && previousAuthorRevision !== binding.revision ?
    store.latest({ ...binding, revision: previousAuthorRevision }) ??
      store.latest({ ...binding, subject: { kind: 'baseline' }, revision: frame.beforeView().revision }) : undefined;
  const previousView = previous ? undefined : former;
  const delivery = !continuing && (response || binding.subject.kind !== 'baseline') ? frame.deliveryItems(response) : [];
  const changingSources = continuing && previous?.run.sourceCursor?.startsWith(changedSourcePrefix);
  const drafts = continuing && !changingSources ? undefined : withFormer(currentDrafts(frame), delivery);
  // A prepared view lists no changed pages. The sentences about to be handed over still say which originals they rest on.
  if (binding.subject.kind === 'prepared' && !requested.length) used.push(...(drafts ?? []).flatMap(row => row.refs));
  const formalClaims = items.flatMap(readFormalClaims);
  // A draft that returns to earlier wording follows the one before it, which may have settled what was asked back then.
  const raised = (former ?? previous)?.run.raised;
  const lost = liftedRestrictions(frame, delivery, drafts ?? []);
  // One reply asks about the first restriction of a change that has not come up yet.
  const revised = new Map(lost.found.filter(row => !raised?.includes(row.id)).toReversed().map(row => [row.item, { ...row, question: revisedQuestion }]));
  const sourceBatch = frame.access.original ? checkSourceWindow(frame, sourceInputs, feedback.items,
    continuing ? [] : evidence,
    continuing ? previous?.run.sourceCursor ?? null : undefined, undefined,
    previous?.run.pendingProbes, { ...retained, pendingSources: previous?.run.pendingSources, focus: requested, precise, used, formalClaims,
      changedCursor: reuseProgress && previous?.run.sourceCursor?.startsWith(changedSourcePrefix) ? previous.run.sourceCursor : undefined,
      drafts, statements: continuing && !changingSources ? undefined : relevantStatements(frame), raised,
      offerComplement: !continuing && !requested.length && !delivery.some(actualDifference),
      followedFrom: reusableReadbacks(frame, previousView).items }) : undefined;
  items.push(...sourceBatch?.items ?? [], ...delivery);
  if (!frame.access.original && !continuing) items.push({
    id: 'use-check:source-scope', kind: 'source', basis: 'source', observation: 'unobserved',
    support: 'unknown', coverage: 'limited', refs: [], summary: '当前权限未提供原件复读。',
  });
  let baselineRead: ReturnType<typeof readBatch> | undefined;
  const occurrences = sourceBatch?.occurrences.filter(occurrence => occurrence.feedbackId).map(occurrence => {
    const witness = occurrence.feedbackId ? sourceBatch.recordedFeedback.get(occurrence.feedbackId) : undefined;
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
  const pendingProbes = sourceBatch?.pendingProbes;
  const remaining = feedback.nextCursor || sourceBatch?.cursor || frame.access.managed &&
    (pendingProbes?.length || pendingSources?.some(queuedPredecessor)) ? null :
    pendingQuestions.length + queueFeedback.length + (pendingSources?.length ?? 0) + (pendingProbes?.length ?? 0);
  const run = advanceUseCheck({ binding, at, input, items, remaining,
    previous: reuseProgress ? previous?.run : undefined, notes: request?.notes, cursor: continuation,
    sourceCursor: sourceBatch?.cursor, pendingQuestions, pendingSources, pendingProbes, feedback: nextFeedback,
    coverage: sourceBatch?.coverage, capabilities: ['agent', 'read'],
    actions: checkActions(items, sourceBatch?.retainedProbeIds, sourceBatch?.focusedProbeIds, revised),
  });
  run.feedback = nextFeedback;
  run.pendingSources = pendingSources;
  const { distinctions, counterparts } = sourceBatch ?? {};
  const [cited] = distinctions?.items ?? [];
  // What this very write has changed comes before what was open already.
  const rewritten = cited && distinctions!.crossed.has(cited.id) ? undefined : delivery.find(item => revised.has(item.id));
  const first = rewritten ?? cited ?? counterparts?.[0];
  const draft = first && sourceBatch?.drafts.get(first.id), restriction = first && revised.get(first.id);
  const asked = restriction?.text ?? draft;
  // The same sentence can stand in two entries. The one that rests on the original in question is meant.
  const same = asked === undefined ? [] : receiptOf(frame, response)?.groups.flatMap(group => group.items).filter(row => row.ref && row.after === asked) ?? [];
  const lead: Lead | undefined = first && { item: first, draft, said: distinctions?.said.get(first.id), revised: restriction,
    ref: (same.find(row => row.evidence?.some(ref => first.refs.includes(ref))) ?? same[0])?.ref };
  // Only a question that this reply really shows counts as asked.
  const shown = new Set(presentCheck(run.summary).next?.flatMap(action => action.kind === 'agent' ? action.items : []));
  const leads = process.env.KB_USE_CHECK_SUGGESTIONS === '0' ? [] :
    unique([first?.id, cited?.id, counterparts?.[0]?.id]).flatMap(id => id && (id === first?.id || shown.has(id)) ? [revised.get(id)?.id ?? id] : []);
  const settled = new Set([...distinctions?.settled ?? [], ...lost.settled]);
  run.raised = unique([...(raised ?? []).filter(id => !settled.has(id)), ...leads]).slice(-256);
  if (!run.raised.length) delete run.raised;
  // Losing again what an earlier list had brought in must be listed again, even when nothing was prepared in between.
  const { listed } = listedPlaces(store.listings(binding));
  const written = [...settled].filter(id => listed.has(id));
  if (written.length || leads.length) run.listed = { draft: '', ids: [], ...(written.length ? { settled: written } : {}), ...(leads.length ? { asked: leads } : {}) };
  if (continuing && selectedMaterial && selectedMaterial !== currentMaterial) run.summary.newMaterial = true;
  const originals = originalFiles([...continuing ? previous?.originals ?? [] : [],
    ...sourceBatch?.rechecked.map(row => row.position) ?? [], ...frame.checkedProofs]);
  const entry: UseCheckEntry = { key: canonicalDigest([input, at, request?.requestId, continuation]), at, input,
    requestId: request?.requestId, signature, run, questions: selected, evidence, uses, change, selectedMaterial,
    feedback: [...new Map([...existingFeedback, ...feedback.items.map(feedbackKey)].map(key => [key.id, key])).values()], originals };
  return { entry, preceding: latest?.key, lead };
}

function originalFiles(positions: UseCheckPosition[]) {
  return [...new Map(positions.map(position =>
    [canonical([position.source, position.path, position.version, position.snapshot]), position])).values()];
}

function verifyRetained(frame: AuthorCheckFrame, entry: UseCheckEntry) {
  if (entry.originals?.length && !frame.access.original) {
    throw new RetainedSourceUnavailable('out_of_scope');
  }
  for (const item of entry.run.items) {
    const selection = preciseSourceSelection(item);
    const reference = object(item.after) ? item.after.preciseAuthorization : undefined;
    const admitted = selection ?? (object(reference) && typeof reference.ref === 'string' && typeof reference.item === 'string' ?
      { ref: reference.ref, item: reference.item } : undefined);
    if (!admitted) continue;
    try { frame.preciseOriginal(admitted.ref, admitted.item); }
    catch (error) {
      if (!(error instanceof Problem)) throw error;
      throw new RetainedSourceUnavailable(error.result);
    }
  }
  const historical = new Set([...(entry.run.pendingSources ?? []).flatMap(input => queuedPredecessor(input) ?? []),
    ...entry.run.items.flatMap(item => {
      if (isVersionInquiry(item) && item.after.versionStatus === 'no_current_match' && Array.isArray(item.after.associations)) {
        return item.after.associations.flatMap(row => object(row) && Array.isArray(row.evidence) ?
          row.evidence.flatMap(ref => typeof ref === 'string' ? [unversionedRef(ref)] : []) : []);
      }
      if (item.kind !== 'source' || !object(item.after)) return [];
      const evidence = item.after.predecessorEvidence;
      return typeof evidence === 'string' ? [evidence] : [];
    })]);
  if (historical.size) {
    const admitted = frame.predecessorEvidence(historical);
    if ([...historical].some(id => !admitted.has(id))) throw new RetainedSourceUnavailable('out_of_scope');
  }
  for (const position of entry.originals ?? []) {
    const source = frame.first.task.sources.find(row => row.id === position.source);
    if (!source || sourceSnapshot(source) !== position.snapshot) throw new RetainedSourceUnavailable('stale_input');
    try {
      const { observation } = frame.context.io.sources.read(frame.binding.task, source, position.path, position.lines);
      if (observation.version !== position.version || observation.digest !== position.digest) throw stale();
    } catch (error) {
      if (!(error instanceof Problem)) throw error;
      throw new RetainedSourceUnavailable(error.result === 'invalid_arguments' ? 'stale_input' : error.result);
    }
  }
  return matchFeedback(frame, entry.feedback ?? []);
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

/** Shown where a draft is reviewed or prepared. Only a preparation, which already writes, records what was shown. */
export function checkpoint(frame: AuthorCheckFrame, capture: UseCheckCapture | undefined, observed: ReturnType<typeof automaticCheckResult>): (() => Unwritten | undefined) | undefined {
  if (process.env.KB_USE_CHECK_SUGGESTIONS === '0' || capture?.kind !== 'prepared' && capture?.kind !== 'reviewed') return;
  try {
    const changes = observed && 'entry' in observed ? observed.entry.run.items.filter(item => object(item.before) && item.before.stage === 'formal') : [];
    const drafts = withFormer(currentDrafts(frame, true), changes);
    const found = unwritten(frame, drafts, capture.kind === 'prepared', liftedRestrictions(frame, changes, drafts), () => heard(frame));
    // A managed caller confirms this after the last check of its grants, when nothing else can come between.
    return found && (() => {
      if (frame.access.managed && !found.current()) return;
      if (observed && 'entry' in observed && !('replay' in observed) && found.listing) {
        observed.entry.run.listed = { ...found.listing, ...(observed.entry.run.listed?.asked ? { asked: observed.entry.run.listed.asked } : {}) };
      }
      return found.shown;
    });
  } catch {
    // The draft and its preparation stand on their own. A comparison that failed must not pass for one that found nothing.
    return () => ({ note: '交付前对照这次没有完成，稿件与准备结果不受影响。可稍后用 review --summary 重看。' });
  }
}

export function automaticCheckResult(frame: AuthorCheckFrame, work: Work, response: Response) {
  const change = work.changed ? canonicalDigest(['use-check:accepted-change', response.request, response.item, response.revision]) : undefined;
  const saved = response.replay === true ? frame.store.latest(frame.binding) : undefined;
  if (work.mode === 'show' || work.mode === 'run' &&
      (!sameProductionResult(frame, response) || saved && (!change || saved.change === change))) {
    return showUseCheck(frame);
  }
  if (work.mode === 'source') return sourceOnly(frame, work.capture);
  return computeBatch(frame, undefined, false, {
    previousAuthorRevision: work.changed ? frame.previousAuthorRevision(response) : undefined,
    response: work.changed ? response : undefined, change,
  });
}
