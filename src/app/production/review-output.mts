import { canonical, canonicalDigest, digest, Problem } from '../../shared/values.mjs';
import type { ReviewPosition, ReviewRows } from './io.mjs';

const maxLegacyBytes = 4 * 1024 * 1024;
const maxFocusedReviewBytes = 192 * 1024;
const maxPageBytes = 512 * 1024;
const defaultPageSize = 50;
const stringChunk = 32 * 1024;

export type ReviewOutput = { summary?: boolean; section?: string; cursor?: string; pageSize?: number };

export function fitsJson(value: unknown, max = maxLegacyBytes) {
  let remaining = max;
  function count(value: unknown, depth = 0): boolean {
    if (depth > 192) return false;
    if (value && typeof value === 'object') {
      remaining -= 2;
      if (Array.isArray(value)) {
        for (const item of value) if (--remaining < 0 || !count(item, depth + 1)) return false;
      } else {
        for (const [key, item] of Object.entries(value)) {
          if (item === undefined) continue;
          remaining -= Buffer.byteLength(JSON.stringify(key)) + 2;
          if (remaining < 0 || !count(item, depth + 1)) return false;
        }
      }
    } else {
      if (typeof value === 'string' && value.length > remaining) return false;
      remaining -= Buffer.byteLength(JSON.stringify(value) ?? 'null');
    }
    return remaining >= 0;
  }
  return count(value);
}

const pointer = (parent: string, key: string) => parent + '/' + key.replaceAll('~', '~0').replaceAll('/', '~1');
const definedKeys = (value: object) => Object.keys(value).filter(key => (value as Record<string, unknown>)[key] !== undefined);

export function describeReviewSection(section: string, value: unknown) {
  if (Array.isArray(value)) return { section, kind: 'array', total: value.length };
  if (value && typeof value === 'object') return { section, kind: 'object', total: definedKeys(value).length };
  if (typeof value === 'string') return { section, kind: 'string', total: value.length };
  return { section, kind: 'value', total: 1 };
}

export function validateReviewOutput(options: ReviewOutput) {
  const { section, cursor, pageSize } = options;
  if (options.summary && (section !== undefined || cursor !== undefined || pageSize !== undefined) ||
      section !== undefined && (typeof section !== 'string' || section.length > 2048 || !/^(?:\/(?:[^~/]|~[01])*)+$/.test(section)) ||
      cursor !== undefined && (!section || typeof cursor !== 'string' || !/^[a-f0-9]{64}\.\d{1,12}(?:\.\d{1,12}){0,3}$/.test(cursor)) ||
      pageSize !== undefined && (!section || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 200)) {
    throw new Problem('invalid_arguments', '评审摘要和分段参数无效');
  }
}

function reviewRecord(key: string, path: string, value: unknown) {
  const item = { key, path, value };
  return fitsJson(item, maxPageBytes / 2) ? item : { key, path, detail: describeReviewSection(path, value) };
}

function staleCursor(): never {
  throw new Problem('stale_input', '评审输入或范围已变化，请从第一页重查');
}

function reviewBinding(revision: string, section: string, pageSize: number, current?: unknown) {
  const fields = ['kb.review/1', revision, section, pageSize];
  return canonicalDigest(current === undefined ? fields : [...fields, current]);
}

export function reviewStartCursor(section: string, revision: string) {
  return reviewBinding(revision, section, defaultPageSize) + '.0';
}

export function scanReviewOutput(workspace: string, task: string, options: ReviewOutput, revision: string, rows: ReviewRows) {
  const { section, cursor, pageSize = defaultPageSize } = options;
  const token = digest(canonical(['kb.review-scan/2', revision, section, pageSize]));
  const [binding, index, source, chunk, offset, ...rest] = cursor?.split('.') ?? [token, '0', '0', '0', '0'];
  if (binding !== token || offset === undefined || rest.length) staleCursor();
  let position = Number(index);
  const records: ReturnType<typeof reviewRecord>[] = [];
  let bytes = 0;
  let next: ReviewPosition | undefined;
  rows({ source: Number(source), chunk: Number(chunk), offset: Number(offset) }, (value, at) => {
    const key = String(position);
    const row = reviewRecord(key, pointer(section!, key), value);
    const size = Buffer.byteLength(JSON.stringify(row)) + 1;
    if (records.length >= pageSize || bytes + size > maxPageBytes - 8192) {
      next = at;
      return false;
    }
    records.push(row);
    bytes += size;
    position++;
    return true;
  });
  if (cursor && !records.length) staleCursor();
  return { workspace, task, result: 'ok', review: { mode: 'page', revision, section, kind: 'array', records,
    more: !!next, nextCursor: next && [token, position, next.source, next.chunk, next.offset].join('.') } };
}

export function reviewOutput(report: { workspace: string; task: string; result: string } & Record<string, unknown>,
    options: ReviewOutput, revision: string, extraSections?: () => ReturnType<typeof describeReviewSection>[]) {
  const { workspace, task, result, current, ...details } = report;
  const { section, cursor, pageSize = defaultPageSize } = options;
  if (!section) {
    if (!options.summary && fitsJson(report, current ? maxFocusedReviewBytes : maxLegacyBytes)) {
      return current ? { workspace, task, result, current, ...details } : report;
    }
    return { workspace, task, result, current, baseline: report.baseline, official: report.official,
      review: { mode: 'summary', revision, limited: !options.summary,
        sections: [...Object.entries(report).filter(([, value]) => value !== undefined)
          .map(([key, value]) => describeReviewSection(pointer('', key), value)), ...extraSections?.() ?? []] },
      next: '以 --section 和可选 --page-size 读取明细，随后用返回的 nextCursor 续读' };
  }
  return reviewPage(report, { section, cursor, pageSize }, revision);
}

export function reviewPage(report: { workspace: string; task: string; result: string } & Record<string, unknown>,
    { section, cursor, pageSize = defaultPageSize }: ReviewOutput & { section: string }, revision: string,
    storedDetails?: ReadonlyMap<string, ReturnType<typeof describeReviewSection>>) {
  const { workspace, task, result, current } = report;
  let value: unknown = report;
  for (const part of section.slice(1).split('/')) {
    const key = part.replaceAll('~1', '/').replaceAll('~0', '~');
    if (!value || typeof value !== 'object' || key === 'length' && Array.isArray(value) || !Object.hasOwn(value, key)) {
      throw new Problem('invalid_arguments', '评审分段不存在');
    }
    value = (value as Record<string, unknown>)[key];
  }
  if (value === undefined) throw new Problem('invalid_arguments', '评审分段不存在');
  const descriptor = describeReviewSection(section, value);
  const focus = section === '/current' || section.startsWith('/current/');
  const token = reviewBinding(revision, section, pageSize, focus ? current : undefined);
  const [binding, index, ...rest] = cursor?.split('.') ?? [token, '0'];
  let position = Number(index);
  if (binding !== token || rest.length || cursor && position >= descriptor.total) staleCursor();
  const keys = value && typeof value === 'object' && !Array.isArray(value) ? definedKeys(value).sort() : undefined;
  const records = [];
  let bytes = 0;
  while (position < descriptor.total && records.length < pageSize) {
    const key = keys?.[position] ?? String(position);
    let end = position + 1;
    let content = value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : value;
    if (typeof value === 'string') {
      end = Math.min(value.length, position + stringChunk);
      if (end < value.length && /[\uDC00-\uDFFF]/.test(value[end]!)) end--;
      content = value.slice(position, end);
    }
    const path = descriptor.kind === 'object' || descriptor.kind === 'array' ? pointer(section, key) : section;
    const detail = storedDetails?.get(path);
    const row = detail ? { key, path, detail } : reviewRecord(key, path, content);
    const size = Buffer.byteLength(JSON.stringify(row)) + 1;
    if (bytes + size > maxPageBytes - 8192) break;
    records.push(row);
    bytes += size;
    position = end;
  }
  return { workspace, task, result, review: { mode: 'page', revision, ...descriptor, records,
    more: position < descriptor.total, nextCursor: position < descriptor.total ? token + '.' + position : undefined } };
}
