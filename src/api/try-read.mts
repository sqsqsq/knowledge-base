import { randomUUID } from 'node:crypto';
import { readerV2, validRead } from '../access/reading.mjs';
import { consume } from '../app/consumption/consume.mjs';
import { consumeV2 } from '../ports/access.mjs';
import { trialReadOps, type TrialQuestion, type TrialReaderGrant, type TrialStatus, type TryReadRequest } from '../ports/try-read.mjs';
import { canonical, canonicalDigest, Problem } from '../shared/values.mjs';
import type { trialStore } from '../adapters/workspace/try-read-store.mjs';
import { candidateView } from '../adapters/providers/candidate.mjs';
import { trialIssue, type candidateContents } from '../app/production/try-read-view.mjs';
import { fitsJson } from '../app/production/review-output.mjs';
import type { ReadV2 } from '../ports/reading.mjs';
import type { UseCheckPoint, UseCheckReadback } from '../ports/use-check.mjs';

export type TrialReader = { grant: TrialReaderGrant; session: string; questions: readonly TrialQuestion[] };
type Store = ReturnType<typeof trialStore>;
type Contents = ReturnType<typeof candidateContents>;
export const tryReadBudget = 2 * 1024 * 1024;
const unobserved = 'unobserved' as const;
const text = (value: unknown, max = 4096): value is string => typeof value === 'string' && !!value.trim() && value.length <= max;
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const only = (value: object, keys: string[]) => Object.keys(value).every(key => keys.includes(key));
const list = (value: unknown): value is string[] => Array.isArray(value) && value.length <= 256 && value.every(item => text(item));
const statusFor = (error: unknown): TrialStatus => {
  if (!(error instanceof Problem)) return 'unavailable';
  if (error.result === 'out_of_scope') return 'denied';
  if (error.result === 'invalid_arguments') return 'invalid_request';
  return error.result;
};

export function validateTrialQuestions(value: unknown): value is TrialQuestion[] {
  if (!Array.isArray(value) || !value.length || value.length > 16) return false;
  return value.every(row => object(row) && only(row, ['id', 'question', 'role', 'purpose', 'inputs']) &&
    text(row.id, 128) && text(row.question) && text(row.role, 256) &&
    (row.purpose === 'explain' || row.purpose === 'impact') &&
    (row.inputs === undefined || validRead({ providerV: 2, requestId: 'validate', target: 'validate', snapshot: 'validate',
      op: 'rulesFor', controls: 'validate', event: 'validate', stage: 'validate', knownInputs: row.inputs }))) &&
    new Set(value.map(row => row.id)).size === value.length;
}

export function parseTrial(raw: unknown): TryReadRequest {
  const invalid = () => new Problem('invalid_arguments', '试读请求格式无效');
  if (!object(raw) || !text(raw.requestId, 128)) throw invalid();
  const keys = ['op', 'requestId', 'revision'];
  if (raw.op === 'ask' && only(raw, [...keys, 'questions']) &&
    (raw.revision === undefined || text(raw.revision, 128)) && validateTrialQuestions(raw.questions)) {
    return raw as TryReadRequest;
  }
  if (!text(raw.revision, 128) || !text(raw.questionId, 128)) throw invalid();
  keys.push('questionId');
  if (raw.op === 'read' && only(raw, [...keys, 'query']) && object(raw.query) &&
      !['providerV', 'requestId', 'target', 'snapshot', 'requestedSnapshot', 'knownAt'].some(key => Object.hasOwn(raw.query as object, key)) &&
      (trialReadOps as readonly unknown[]).includes(raw.query.op) &&
      validRead({ ...raw.query, providerV: 2, requestId: raw.requestId, target: 'validate',
        ...(raw.query.op === 'open' ? {} : { snapshot: raw.revision }) })) return raw as TryReadRequest;
  if (raw.op === 'answer' && only(raw, [...keys, 'answer', 'refs', 'unresolved', 'conditions']) &&
      text(raw.answer, 32 * 1024) && list(raw.refs) && list(raw.unresolved) &&
      (raw.conditions === undefined || list(raw.conditions))) return raw as TryReadRequest;
  throw invalid();
}

export function trialFailure(raw: unknown, task: string, managed: boolean, error: unknown) {
  const value = object(raw) ? raw : {};
  const op = ['ask', 'read', 'answer'].includes(String(value.op)) ? value.op : null;
  const requestId = text(value.requestId, 128) ? value.requestId : null;
  const status = typeof error === 'string' ? error as TrialStatus : statusFor(error);
  const gaps = {
    stale_input: ['任务输入已变化，请重新核对当前登记与候选'],
    unavailable: ['当前无法取得可读的候选组合'],
    denied: ['当前未获准处理该试读请求'],
    invalid_request: ['试读请求无效或已用于另一项操作'],
    version_mismatch: ['指定试读修订或游标已失效'],
  }[status as 'stale_input' | 'unavailable' | 'denied' | 'invalid_request' | 'version_mismatch'] ?? [];
  const ids = op === 'ask' && validateTrialQuestions(value.questions) ? value.questions.map(row => row.id) :
    text(value.questionId, 128) ? [value.questionId] : [];
  return { op, requestId, task, mode: 'candidate', independence: managed ? 'host_bound' : 'author_check',
    status, revision: null, results: ids.map(questionId => ({ questionId, status, gaps })), gaps };
}

export function returnedRefs(value: unknown, revision: string) {
  const refs = new Set<string>();
  function visit(item: unknown) {
    if (Array.isArray(item)) { for (const row of item) visit(row); return; }
    if (!object(item)) return;
    if (typeof item.ref === 'string' && item.ref.startsWith(revision + '/')) refs.add(item.ref);
    for (const [key, child] of Object.entries(item)) {
      if (key === 'evidence' && Array.isArray(child)) for (const ref of child) {
        if (typeof ref === 'string' && ref.startsWith(revision + '/')) refs.add(ref);
      }
      if (child && typeof child === 'object') visit(child);
    }
  }
  visit(value);
  return [...refs];
}

export function readTrialQuestion(question: TrialQuestion, read: ReadV2,
    view: { target: string; revision: string; baselineGaps: string[]; restricted: boolean },
    requestId: string, reasons: ReadonlySet<string>, use?: { point: UseCheckPoint; eventAt?: string }): UseCheckReadback {
  const { target, revision } = view;
  const result = consume({ v: consumeV2, op: 'prepare', requestId, target, snapshot: revision,
    goal: question.question, purpose: question.purpose === 'explain' ? 'explain' : undefined,
    changes: [], values: question.inputs, eventAt: use?.eventAt,
    scope: use?.point.use ? [{ use: use.point.use, uses: [use.point.controls], state: '待定',
      owner: '原任务负责人', reason: '按获准的既有用法复核' }] : [] }, read);
  const materials = result.findings.flatMap(finding => object(finding) && Array.isArray(finding.materials)
    ? finding.materials as UseCheckReadback['materials'] : []);
  const findings = result.findings.filter(finding => !object(finding) || !Object.hasOwn(finding, 'materials'));
  const started = findings.some(finding => object(finding) && Array.isArray(finding.starts) && finding.starts.length);
  const loaded = ['ok', 'partial', 'no_match'].includes(result.status);
  const gaps = [...new Set([...view.baselineGaps, ...loaded ? reasons : [],
    ...result.gaps.filter(gap => gap !== '尚未核对实际改动')])];
  const status = !loaded ? result.status : !started ? (view.restricted || view.baselineGaps.length ? 'partial' : 'no_match') :
    gaps.length ? 'partial' : 'ok';
  return { questionId: question.id, status, materials, findings, gaps, next: result.next };
}

const readerScope = (reader: TrialReader) =>
  canonicalDigest(['host_bound', reader.session, reader.grant.actor, reader.grant.scope]);
export const trialAuthorScope = (author?: { actor: string; scope: string }) =>
  canonicalDigest(['author_check', author?.actor ?? null, author?.scope ?? null]);

export function trialFirstAnswer(store: Store, contents: Contents, reader: TrialReader, questionId: string, revision: string) {
  const view = candidateView(contents, reader.grant);
  if (view.revision !== revision) throw new Problem('stale_input', '指定试读修订已不可用');
  return store.transaction(contents.task.workspace, contents.task.task, records => {
    const at = { scope: readerScope(reader), revision, key: questionId };
    const question = records.question(at)?.question;
    const first = records.answer(at);
    if (!question || !first || !reader.questions.some(row => canonical(row) === canonical(question))) return;
    const { signature: _signature, ...result } = first;
    return { ...result, question, revision };
  }, contents.submissions);
}

export function runTrial(store: Store, contents: Contents, request: TryReadRequest, reader?: TrialReader, author?: { actor: string; scope: string }) {
  const { workspace, task } = contents.task;
  const failure = (reason: TrialStatus) => trialFailure(request, task, !!reader, reason);
  if (reader && request.op === 'ask' && request.questions.some(question =>
      !reader.questions.some(authorized => canonical(question) === canonical(authorized)))) return failure('denied');
  if (reader && request.op !== 'ask' && !reader.questions.some(row => row.id === request.questionId)) return failure('denied');
  const view = candidateView(contents, reader?.grant);
  const { target, revision } = view;
  if (request.revision && request.revision !== revision) return failure('version_mismatch');
  const independence = reader ? 'host_bound' : 'author_check';
  const envelope = { op: request.op, requestId: request.requestId, task, mode: 'candidate', independence,
    target, revision, contentRevision: reader ? undefined : contents.contentRevision };
  if (!view.haveRecord) {
    const status = contents.uncompiled && !reader ? 'unavailable' : view.restricted ? 'denied' : 'unavailable';
    return { ...failure(status), ...envelope };
  }
  const scope = reader ? readerScope(reader) : trialAuthorScope(author);
  return store.transaction(workspace, task, records => {
    const call = { scope, revision: '', key: request.requestId, kind: 'request' as const };
    const signature = canonicalDigest([revision, request]);
    const prior = records.get<string>(call);
    if (prior && prior !== signature) return failure('invalid_request');
    const point = (key: string) => ({ scope, revision, key });
    function finish<T extends { status: unknown }>(results: T[], remember = true) {
      if (remember && !prior) records.save(call, signature);
      return { ...envelope, status: request.op === 'ask' ? 'ok' : results[0]!.status as TrialStatus, results };
    }
    if (request.op === 'ask') {
      const existing = request.questions.map(question => records.question(point(question.id)));
      if (existing.some((row, index) => row && canonical(row.question) !== canonical(request.questions[index]))) {
        return failure('invalid_request');
      }
      const results = request.questions.map(question => {
        const reasons = new Set<string>();
        const read = readerV2(view.read(records.key, canonicalDigest([scope, question]), issue => reasons.add(trialIssue[issue])));
        const response = readTrialQuestion(question, read, view, request.requestId, reasons);
        return fitsJson(response, Math.floor(tryReadBudget / request.questions.length)) ? response : {
          questionId: question.id, status: 'partial', materials: [], findings: [],
          gaps: ['首问材料超过响应预算。多题可在同一修订用新请求号拆批重问，也可按题用 read 分段查询，例如用原题 search 或用已知名称 resolve，按返回引用 fetch，有游标可续页。'], next: null,
        };
      });
      for (const [index, question] of request.questions.entries()) {
        records.save({ ...point(question.id), kind: 'question' }, { question,
          refs: [...new Set([...existing[index]?.refs ?? [], ...returnedRefs(results[index], revision)])] });
      }
      return finish(results);
    }
    const at = point(request.questionId);
    const opened = records.question(at);
    if (!opened || reader && !reader.questions.some(question => canonical(question) === canonical(opened.question))) {
      return failure('denied');
    }
    if (request.op === 'read') {
      const read = view.read(records.key, canonicalDigest([scope, opened.question]));
      const payload = read({ ...request.query, providerV: 2, requestId: request.requestId, target,
        ...(request.query.op === 'open' ? { requestedSnapshot: revision } : { snapshot: revision }) } as Parameters<typeof read>[0]);
      if (!object(payload)) return failure('unavailable');
      const { items, coverage, gaps, nextCursor, status } = payload;
      const result = { questionId: request.questionId, status, items, coverage, gaps, nextCursor };
      if (!fitsJson(result, tryReadBudget)) return finish([{ questionId: request.questionId, status: 'partial', items: [],
        gaps: ['读取结果超过响应预算，请减小每页条数或每次引用数'] }], false);
      const refs = returnedRefs(result, revision);
      if (refs.length) records.save({ ...at, kind: 'question' }, { ...opened, refs: [...new Set([...opened.refs, ...refs])] });
      return finish([result]);
    }
    const previous = records.answer(at);
    if (previous && previous.signature !== signature) return failure('invalid_request');
    if (request.refs.some(ref => !opened.refs.includes(ref))) return failure('invalid_request');
    const receipt = previous?.receipt ?? randomUUID();
    if (!previous) {
      const { answer, refs, unresolved, conditions } = request;
      records.save({ ...at, kind: 'answer' }, { receipt, signature, contentRevision: contents.contentRevision,
        answer, refs, unresolved, conditions });
    }
    return finish([{ questionId: request.questionId, status: 'ok', result: 'saved', receipt,
      references: request.refs.length ? 'returned_for_question' : 'none', delivery: unobserved, gaps: [] }]);
  }, contents.submissions);
}
