import { protocols } from '../ports/access.mjs';
import type { Item, QueryRequest, Request, Send, Status, Usage } from '../ports/legacy-reading.mjs';

type Result = { status: Status; items: Item[]; gaps: string[]; snapshot: string | null };
const failure = new Set(['denied', 'unavailable', 'version_mismatch', 'unsupported']);

const text = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(text);

function item(row: Item, request: Request): Item {
  if (!text(row.object)) throw new Error('Invalid object');
  if (request.op === 'list') {
    if (!text(row.name) || !strings(row.aliases) || !text(row.about)) throw new Error('Invalid entry');
    return { object: row.object, name: row.name, aliases: row.aliases, about: row.about };
  }
  if (!text(row.content) || !Array.isArray(row.evidence)) throw new Error('Invalid content');
  const via = request.op === 'related' ? row.via : [row.object];
  if (!strings(via) || via.at(-1) !== row.object ||
      request.op === 'related' && (via.length < 2 || !request.objects?.includes(via[0]!))) {
    throw new Error('Invalid path');
  }
  const evidence = row.evidence.map(({ ref, locator, supports }) => {
    if (![ref, locator, supports].every(text)) throw new Error('Invalid evidence');
    return { ref, locator, supports };
  });
  if (request.op === 'read' && !evidence.some(entry => entry.ref === request.ref)) throw new Error('Wrong reference');
  if (request.op === 'page' && row.object !== request.object) throw new Error('Wrong page');
  return { object: row.object, content: row.content, via, evidence };
}

function exchange(send: Send, request: Request): Result {
  const answer = send(request) as Request & Result;
  if (answer?.providerV !== protocols.providerV || answer.op !== request.op || answer.target !== request.target ||
      answer.requestId !== request.requestId) throw new Error('Provider mismatch');
  const failed = (status: Status): Result => ({ status, items: [], gaps: [], snapshot: null });
  if (failure.has(answer.status)) return failed(answer.status);
  if (!['ok', 'partial', 'no_match'].includes(answer.status) ||
      answer.snapshot !== null && !text(answer.snapshot) || !Array.isArray(answer.items) || !strings(answer.gaps)) {
    throw new Error('Invalid response');
  }
  if (request.snapshot !== null && answer.snapshot !== request.snapshot) return failed('version_mismatch');
  const items = answer.items.map(row => item(row, request));
  const gaps = [...answer.gaps];
  if (answer.status === 'ok' && (!items.length || gaps.length) ||
      answer.status === 'partial' && !gaps.length ||
      answer.status === 'no_match' && (items.length || gaps.length) ||
      request.op === 'page' && items.length > 1) throw new Error('Inconsistent response');
  if (request.op !== 'list' && items.some(row => !row.evidence?.length) && !gaps.length) {
    gaps.push('缺少可复核的引用');
  }
  return { status: gaps.length ? 'partial' : answer.status, items, gaps, snapshot: answer.snapshot };
}

function table(content: string, tag: string) {
  const marker = '\n\x60\x60\x60' + tag + '\n';
  const normalized = content.replace(/\r\n/g, '\n');
  const index = normalized.lastIndexOf(marker);
  const end = normalized.lastIndexOf('\n\x60\x60\x60');
  if (index < 0 || end < index || normalized.slice(end + 4).trim()) return undefined;
  try {
    return JSON.parse(normalized.slice(index + marker.length, end));
  } catch {
    return undefined;
  }
}

function page(result: Result, object: string, complete = false) {
  const row = result.items[0];
  if (!row || !row.content) return;
  if (object.startsWith('depends/')) {
    const data = table(row.content, 'kb-used-by');
    if (data?.key === object.slice(8) && Array.isArray(data.used_by) &&
        data.used_by.every((item: { clause: string; label: string; pages: string[] }) =>
          text(item.clause) && text(item.label) && strings(item.pages) && item.pages.length > 0)) {
      row.used_by = data.used_by.map(({ clause, label, pages }: { clause: string; label: string; pages: string[] }) =>
        ({ clause, label, pages }));
    } else {
      result.status = 'partial';
      result.gaps.push('别的页没有查全');
    }
    return;
  }
  if (result.status !== 'ok' && !complete) {
    result.gaps.push('没有取得这一页的依赖');
    return;
  }
  const data = table(row.content, 'kb-clauses');
  if (data?.page === object && Array.isArray(data.clauses) && data.count === data.clauses.length &&
      data.clauses.every((clause: { ref: string; text: string; evidence: string[] }) =>
        clause && text(clause.ref) && text(clause.text) && strings(clause.evidence)) &&
      new Set(data.clauses.map((clause: { ref: string }) => clause.ref)).size === data.count) {
    row.clauses = data.clauses;
    if (Array.isArray(data.usage) && data.usage.every((use: Usage) =>
      use && text(use.use) && text(use.name) && text(use.capability) && strings(use.evidence))) {
      row.usage = data.usage;
    }
  } else {
    result.status = 'partial';
    result.gaps.push('没有取得这一页的依赖');
  }
}

function fallback(send: Send, base: Request, object: string): Result {
  const found = exchange(send, { ...base, op: 'search', question: object });
  if (failure.has(found.status)) return found;
  const items = found.items.filter(row => row.object === object);
  const gaps = [...found.gaps, '没有核对整页是否完整'];
  if (found.snapshot && items[0]?.evidence?.length) {
    const result = exchange(send, { ...base, snapshot: found.snapshot, op: 'read', ref: items[0].evidence[0]!.ref });
    if (failure.has(result.status)) return result;
    const page = result.items.find(row => row.object === object);
    if (page) items[0] = page;
    gaps.push(...result.gaps);
  }
  return { status: 'partial', items, gaps, snapshot: found.snapshot };
}

/** `from` replaces what the search found as the place to follow relations from. */
export function query(input: unknown, send: Send, from?: string[]) {
  const q = input as QueryRequest | null;
  const requestId = text(q?.requestId) ? q.requestId : null;
  const target = text(q?.target) ? q.target : null;
  const result = (status: Status, items: Item[] = [], gaps: string[] = [], snapshot: string | null = null) =>
    ({ v: protocols.v, requestId, target, status, items, gaps: [...new Set(gaps)], snapshot });
  if (!requestId || !target || q?.v !== protocols.v || !protocols.ops.includes(q.op) ||
      q.snapshot !== undefined && !text(q.snapshot) || q.op === 'evidence' && (!text(q.ref) || !q.snapshot) ||
      q.op === 'context' && !text(q.question) || q.op === 'page' && !text(q.object)) {
    return result('invalid_request');
  }
  const base: Request = { providerV: protocols.providerV, requestId, target, snapshot: q.snapshot ?? null, op: 'list' };
  try {
    const command: Request = q.op === 'context' ? { ...base, op: 'search', question: q.question }
      : q.op === 'evidence' ? { ...base, op: 'read', ref: q.ref }
      : q.op === 'page' ? { ...base, op: 'page', object: q.object } : base;
    let first = exchange(send, command);
    const downgraded = q.op === 'page' && first.status === 'unsupported';
    if (downgraded) first = fallback(send, base, q.object!);
    if (failure.has(first.status)) return result(first.status === 'unsupported' ? 'unavailable' : first.status);
    const { items, gaps, snapshot } = first;
    if (snapshot === null) return result('partial', items, [...gaps, '未核实知识版本，仅供调查'], null);
    if (q.op === 'page' && !downgraded) {
      const complete = first.status === 'partial' && items[0]?.content && send.visiblePage?.(target, snapshot, q.object!, items[0].content);
      page(first, q.object!, !!complete);
    }
    const objects = q.op === 'context' ? from ?? [...new Set(items.map(row => row.object))] : [];
    if (!objects.length) return result(first.status, items, gaps, snapshot);
    const next = exchange(send, { ...base, op: 'related', snapshot, objects });
    if (next.status === 'denied' || next.status === 'version_mismatch') return result(next.status);
    if (next.status === 'unsupported') gaps.push('来源不支持关联查询，不能排除其他约束');
    else if (next.status === 'unavailable') gaps.push('关联读取失败，不能排除其他约束');
    else {
      items.push(...next.items);
      gaps.push(...next.gaps);
    }
    return result(gaps.length ? 'partial' : 'ok', items, gaps, snapshot);
  } catch {
    return result('unavailable');
  }
}
