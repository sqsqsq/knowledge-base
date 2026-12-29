import { canonical } from '../shared/values.mjs';
import { eventDateFormat, knownAtFormat, validKnownAt } from '../shared/reading-time.mjs';
import { readOps, type ItemsV2, type ReadOp, type ReadStatus, type ReadV2, type RequestV2,
  type ResponseV2, type SendV2 } from '../ports/reading.mjs';

export const operations: readonly ReadOp[] = readOps;
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '' && value.length <= 4096;
const list = (value: unknown): value is string[] =>
  Array.isArray(value) && value.length > 0 && value.length <= 64 && value.every(text);
const optional = (value: unknown, check: (value: unknown) => boolean) => value === undefined || check(value);
const scalar = (value: unknown) => text(value) || typeof value === 'boolean' ||
  typeof value === 'number' && Number.isFinite(value);
const inputValues = (value: unknown) => isObject(value) && Object.values(value).every(input =>
  scalar(input) || isObject(input) && Object.keys(input).length === 2 &&
    typeof input.value === 'number' && Number.isFinite(input.value) && text(input.unit));

const date = (value: unknown) => text(value) && /^\d{4}-\d\d-\d\d(?:T.*Z)?$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(Date.parse(value)).toISOString().startsWith(value.slice(0, 10));

const fields: Record<ReadOp, readonly string[]> = {
  open: ['requestedSnapshot', 'purpose', 'knownAt', 'eventAt'],
  resolve: ['snapshot', 'refs', 'names', 'uses', 'pageSize', 'cursor'],
  search: ['snapshot', 'question', 'filters', 'pageSize', 'cursor'],
  neighbors: ['snapshot', 'roots', 'relation', 'direction', 'pageSize', 'cursor'],
  rulesFor: ['snapshot', 'controls', 'event', 'stage', 'uses', 'knownInputs', 'pageSize', 'cursor'],
  fetch: ['snapshot', 'refs', 'projection'],
  history: ['snapshot', 'subject', 'range', 'releaseHint', 'pageSize', 'cursor'],
  diff: ['snapshot', 'left', 'right', 'subject', 'question', 'inputs', 'eventAt', 'knownAt', 'pageSize', 'cursor'],
  impact: ['snapshot', 'before', 'after', 'changes', 'resultSlots', 'depth', 'pageSize', 'cursor'],
};

export function validRead(value: unknown): value is RequestV2 {
  if (!isObject(value) || value.providerV !== 2 || !text(value.requestId) || !text(value.target) ||
      !operations.includes(value.op as ReadOp)) return false;
  const op = value.op as ReadOp;
  if (Object.keys(value).some(key => !['providerV', 'requestId', 'target', 'op'].includes(key) && !fields[op].includes(key))) return false;
  if (op === 'open') return text(value.purpose) && optional(value.requestedSnapshot, text) &&
    optional(value.knownAt, validKnownAt) && optional(value.eventAt, date);
  if (!text(value.snapshot) || !optional(value.cursor, text) || !optional(value.pageSize,
    size => typeof size === 'number' && Number.isInteger(size) && size >= 1 && size <= 100)) return false;
  switch (op) {
    case 'resolve': return (list(value.refs) || list(value.names)) && optional(value.refs, list) &&
      optional(value.names, list) && optional(value.uses, list);
    case 'search': return text(value.question) && optional(value.filters, filters =>
      isObject(filters) && Object.keys(filters).every(key => key === 'types') && optional(filters.types, list));
    case 'neighbors': return list(value.roots) && text(value.relation) && ['in', 'out'].includes(value.direction as string);
    case 'rulesFor': return [value.controls, value.event, value.stage].every(text) &&
      optional(value.uses, list) && optional(value.knownInputs, inputValues);
    case 'fetch': return list(value.refs) && ['record', 'clause', 'evidence', 'content', 'field', 'premise'].includes(value.projection as string);
    case 'history': return text(value.subject) && isObject(value.range) &&
      Object.keys(value.range).every(key => key === 'from' || key === 'until') &&
      optional(value.range.from, validKnownAt) && optional(value.range.until, validKnownAt) && optional(value.releaseHint, text) &&
      (!value.range.from || !value.range.until || Date.parse(value.range.from as string) < Date.parse(value.range.until as string));
    case 'diff': return [value.left, value.right, value.subject, value.question].every(text) &&
      value.snapshot === value.right && inputValues(value.inputs) && optional(value.eventAt, date) && optional(value.knownAt, validKnownAt);
    case 'impact': return text(value.before) && text(value.after) && value.snapshot === value.after &&
      list(value.changes) && optional(value.resultSlots, list) && optional(value.depth,
        depth => typeof depth === 'number' && Number.isSafeInteger(depth) && depth >= 1 && depth <= 8);
  }
}

export function readFailure(request: unknown, status: ReadStatus) {
  const input = isObject(request) ? request : {};
  const gaps = status === 'version_mismatch' && text(input.cursor) ? ['游标已失效，请从第一页重新读取'] : [];
  if (status === 'invalid_request' && (input.op === 'open' || input.op === 'diff')) {
    if (!optional(input.knownAt, validKnownAt)) gaps.push(knownAtFormat);
    if (!optional(input.eventAt, date)) gaps.push(eventDateFormat);
  }
  if (status === 'invalid_request' && input.op === 'history' && isObject(input.range) &&
      (!optional(input.range.from, validKnownAt) || !optional(input.range.until, validKnownAt))) {
    gaps.push('range.from 和 range.until 使用 YYYY-MM-DD，或带时区的 ISO 时刻');
  }
  return {
    providerV: 2 as const, requestId: text(input.requestId) ? input.requestId : null,
    target: text(input.target) ? input.target : null, op: operations.includes(input.op as ReadOp) ? input.op : null,
    status, snapshot: null, items: [], coverage: { scope: 'request', state: 'unknown' as const },
    gaps,
  };
}

function premise(value: unknown) {
  return isObject(value) && [value.id, value.ref, value.text].every(text) &&
    Array.isArray(value.evidence) && value.evidence.every(text);
}

function ruleContext(value: unknown) {
  return isObject(value) && optional(value.stateless, text) && optional(value.conditions, isObject) &&
    Array.isArray(value.premises) && value.premises.every(premise) &&
    Array.isArray(value.unknown) && value.unknown.every(limit => text(limit) || isObject(limit) && text(limit.text));
}

function response(op: ReadOp, value: unknown) {
  if (!isObject(value) || !Array.isArray(value.items) || !Array.isArray(value.gaps) ||
      !value.gaps.every(text) || !isObject(value.coverage) || !text(value.coverage.scope) ||
      !['complete', 'more', 'limited', 'unknown'].includes(value.coverage.state as string) ||
      !optional(value.coverage.restricted, value => typeof value === 'boolean') ||
      !['ok', 'no_match', 'partial', 'denied', 'version_mismatch', 'unsupported', 'unavailable', 'invalid_request']
        .includes(value.status as string) ||
      (value.coverage.state === 'more') !== text(value.nextCursor)) return false;
  const ok = value.status === 'ok' || value.status === 'partial' || value.status === 'no_match';
  const state = value.candidateState;
  if (state !== undefined && (op !== 'search' || !ok || !['hits', 'empty', 'limited'].includes(state as string) ||
      state === 'hits' && !value.items.length ||
      state === 'empty' && (value.items.length > 0 || value.coverage.state === 'more' || value.coverage.restricted === true))) return false;
  if (!ok) return true;
  if (!text(value.snapshot) || value.status === 'no_match' && (value.items.length || value.coverage.state !== 'complete') ||
      value.status === 'ok' && (!value.items.length || value.gaps.length) ||
      value.status === 'partial' && value.gaps.length === 0) return false;
  const member = (item: unknown) => isObject(item) &&
    [item.id, item.ref, item.page, item.revision, item.digest, item.kind, item.type, item.name].every(text);
  return value.items.every(item => {
    if (!isObject(item)) return false;
    switch (op) {
      case 'open': return text(item.semanticVersion) && text(item.readableScope) &&
        Array.isArray(item.capabilities) && item.capabilities.every(name => operations.includes(name as ReadOp));
      case 'resolve': return member(item) && ['ref', 'name', 'alias'].includes(item.reason as string);
      case 'search': return member(item) && item.source === 'indexed_content';
      case 'neighbors': return [item.from, item.to, item.relation, item.ref].every(text) && Array.isArray(item.evidence);
      case 'rulesFor': return member(item.member) && isObject(item.clause) && isObject(item.rule) &&
        Array.isArray(item.priorities) && Array.isArray(item.evidence) && optional(item.context, ruleContext);
      case 'fetch': return member(item.member) && Array.isArray(item.evidence) &&
        (item.projection === 'record' || item.projection === 'evidence' ? isObject(item.record) :
         item.projection === 'clause' ? isObject(item.clause) && optional(item.context, ruleContext) :
         item.projection === 'field' ? isObject(item.field) :
         item.projection === 'premise' ? premise(item.premise) : item.projection === 'content' && typeof item.content === 'string');
      case 'history': return text(item.snapshot) && text(item.knownAt) && member(item.member);
      case 'diff': return text(item.id) && Array.isArray(item.basis) && text(item.change) &&
        optional(item.before, member) && optional(item.after, member);
      case 'impact': return text(item.id) && Array.isArray(item.before) && Array.isArray(item.after) &&
        optional(item.changed, changed => typeof changed === 'boolean') && Array.isArray(item.basis);
    }
  });
}

export function readerV2(send: SendV2): ReadV2 {
  return <Op extends ReadOp>(request: RequestV2<Op>) => {
    const failure = (status: ReadStatus) => readFailure(request, status) as ResponseV2<Op>;
    const q = request as RequestV2;
    if (!validRead(q)) return failure('invalid_request');
    try {
      const value = send(q);
      if (!isObject(value) || value.providerV !== 2 || value.requestId !== request.requestId ||
          value.target !== request.target || value.op !== request.op || !response(request.op, value)) return failure('unavailable');
      if (!['ok', 'no_match', 'partial'].includes(value.status as string)) return failure(value.status as ReadStatus);
      const required = q.op === 'open' ? q.requestedSnapshot : q.snapshot;
      if (required && required !== value.snapshot) return failure('version_mismatch');
      if (q.op === 'fetch') {
        const refs = new Set(q.refs);
        if ((value.items as ItemsV2['fetch'][]).some(item => item.projection !== q.projection ||
            !refs.has(item.member.ref) && !refs.has(item.member.id))) return failure('unavailable');
      }
      return value as ResponseV2<Op>;
    } catch {
      return failure('unavailable');
    }
  };
}

export function readScope(request: object) {
  const { requestId: _id, cursor: _cursor, ...scope } = request as { requestId?: string; cursor?: string };
  return canonical(scope);
}
