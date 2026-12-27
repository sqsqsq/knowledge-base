import { maxVerifiableBytes, oversizedMember, relativePath, sourceSnapshot } from '../../ports/source.mjs';
import { canonicalDigest, Problem } from '../../shared/values.mjs';
import { literalWindows, sourceLines } from '../../knowledge/reconstruction/exploration.mjs';
import type { SourceVersion, Task } from './item.mjs';
import type { Production } from './io.mjs';
import { fitsJson } from './review-output.mjs';

type Scope = { source?: string; prefix?: string; cursor?: string; pageSize?: number };
type Location = { source: string; snapshot: string; path: string; version: string | null; lines?: string };
type Request = ({ action: 'list' } & Scope) | ({ action: 'find'; literal: string } & Scope) |
  { action: 'read'; locations: Location[] };
export type ExplorationAuthority = { actor: string; scope: string };
type Read = Production['sources']['read'];
const maxLocations = 4;
const maxFindFiles = 8;
const maxHits = 4;

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function invalid(): never {
  throw new Problem('invalid_arguments', '原件请求需要有效的 action、固定位置或分页范围');
}

function unavailable(): never {
  throw new Problem('out_of_scope', '原件不在当前获准的固定来源范围');
}

function stale(): never {
  throw new Problem('stale_input', '原件版本或可读范围已变化，请重新取得固定位置');
}

function exactKeys(value: object, keys: string[]) {
  return Object.keys(value).every(key => keys.includes(key));
}

function text(value: unknown, length = 4096): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= length;
}

export function parseExploration(input: string): Request {
  let value: unknown;
  try { value = JSON.parse(input); } catch { invalid(); }
  if (!object(value)) invalid();
  if (value.action === 'read') {
    if (!exactKeys(value, ['action', 'locations']) || !Array.isArray(value.locations) || !value.locations.length ||
      value.locations.length > maxLocations) invalid();
    const locations = value.locations.map((location: unknown): Location => {
      if (!object(location) || !exactKeys(location, ['source', 'snapshot', 'path', 'version', 'lines'])) invalid();
      const { source, snapshot, path, version, lines } = location;
      if (!text(source) || !text(snapshot) || !text(path) || version !== null && !text(version) ||
        lines !== undefined && (!text(lines, 31) || !/^[1-9]\d{0,14}-[1-9]\d{0,14}$/.test(lines))) invalid();
      if (lines) {
        const [first, last] = lines.split('-').map(Number) as [number, number];
        if (first > last) invalid();
      }
      return { source, snapshot, path: relativePath(path), version, lines };
    });
    return { action: 'read', locations };
  }
  const { action, source, prefix, cursor, pageSize, literal } = value;
  const max = action === 'list' ? 50 : maxFindFiles;
  if ((action !== 'list' && action !== 'find') || !exactKeys(value,
    ['action', 'source', 'prefix', 'cursor', 'pageSize', ...action === 'find' ? ['literal'] : []]) ||
    source !== undefined && !text(source) || prefix !== undefined && !text(prefix) ||
    cursor !== undefined && (!text(cursor, 100) || !/^[a-f0-9]{64}\.\d{1,12}\.\d{1,12}$/.test(cursor)) ||
    pageSize !== undefined && (typeof pageSize !== 'number' || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > max)) invalid();
  const scope = { source, prefix: prefix && relativePath(prefix.replace(/\/$/, '')), cursor, pageSize };
  if (action === 'list') return { action, ...scope };
  if (!text(literal, 512) || /[\r\n]/.test(literal)) invalid();
  return { action, ...scope, literal };
}

function inScope(source: SourceVersion, path: string) {
  return !source.selection || source.selection.paths.includes(path) || path.endsWith('/') &&
    source.selection.paths.some(member => member.startsWith(path));
}

function memberVersion(source: SourceVersion, path: string) {
  return source.files?.[path] ?? source.members?.[path]?.sha256 ?? null;
}

export function originalLocation(source: SourceVersion, path: string, lines?: string): Location | undefined {
  if (!Object.hasOwn(source.files ?? {}, path)) return;
  return { source: source.id, snapshot: sourceSnapshot(source), path, version: memberVersion(source, path), lines };
}

function take(task: string, source: SourceVersion, at: Location, read: Read) {
  const bytes = source.members?.[at.path]?.bytes;
  if (!at.version || bytes !== undefined && bytes > maxVerifiableBytes) return { state: 'unavailable' as const, at };
  if (!at.lines && source.skipped?.[at.path] === oversizedMember) return { state: 'narrow_range' as const, at };
  let raw: ReturnType<Read>;
  try {
    raw = read(task, source, at.path, at.lines);
  } catch (error) {
    if (!(error instanceof Problem)) throw error;
    if (error.result === 'out_of_scope') unavailable();
    if (source.managed && error.result === 'stale_input') stale();
    return { state: error.result, at };
  }
  const { observation, content, coverage } = raw;
  if (observation.source !== at.source || observation.path !== at.path || observation.lines !== at.lines ||
      observation.version !== (source.managed?.revision ?? source.commit ?? at.version)) stale();
  if (content === undefined || !observation.digest) return { state: 'unavailable' as const, at };
  return { state: 'ok' as const, at, content, coverage, digest: observation.digest };
}

/** Sources must already be authorized at the time of this call, with their sealed member manifests.
 *  This path accepts no candidate or author history and never registers an observation or receipt. */
export function exploreSources(task: Pick<Task, 'workspace' | 'task' | 'guide'>,
    sources: readonly SourceVersion[], read: Read, input: string | Request, authority?: ExplorationAuthority) {
  const request = typeof input === 'string' ? parseExploration(input) : input;
  const identity = { workspace: task.workspace, task: task.task, processing: task.guide, action: request.action };
  if (request.action === 'read') {
    const selected = request.locations.map(at => {
      const source = sources.find(source => source.id === at.source);
      if (!source || !inScope(source, at.path) || !Object.hasOwn(source.files ?? {}, at.path)) unavailable();
      if (at.snapshot !== sourceSnapshot(source) || at.version !== memberVersion(source, at.path)) stale();
      return { source, at };
    });
    const records = selected.map(({ source, at }) => {
      const matter = take(task.task, source, at, read);
      if (matter.state !== 'ok') return matter;
      const totalLines = matter.coverage?.totalLines ?? (at.lines ? undefined : sourceLines(matter.content).length);
      if (fitsJson(matter, 112 * 1024)) return { ...matter, totalLines };
      return { state: 'narrow_range' as const, at, totalLines };
    });
    return { ...identity, result: records.every(row => row.state === 'ok') ? 'ok' : 'needs_more', records };
  }

  const chosen = sources.filter(source => !request.source || source.id === request.source)
    .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  if (request.source && !chosen.length) unavailable();
  const scope = chosen.map(source => ({ source: source.id, snapshot: sourceSnapshot(source),
    listed: source.files !== undefined, limited: !source.files || !!source.limits?.length }));
  const members = chosen.flatMap((source, index) => {
    const { snapshot } = scope[index]!;
    const allowed = source.selection && new Set(source.selection.paths);
    const folders = new Set<string>();
    for (const path of allowed ?? []) {
      for (let slash = path.indexOf('/'); slash >= 0; slash = path.indexOf('/', slash + 1)) folders.add(path.slice(0, slash + 1));
    }
    return Object.keys(source.files ?? {}).filter(path => (!allowed || allowed.has(path) || folders.has(path)) &&
      (!request.prefix || path === request.prefix || path.startsWith(request.prefix + '/'))).sort().map(path =>
      ({ source, at: { source: source.id, snapshot, path, version: memberVersion(source, path) }, limited: !!source.skipped?.[path] }));
  });
  const pageSize = request.pageSize ?? (request.action === 'list' ? 20 : maxFindFiles);
  const token = canonicalDigest(['kb.originals/1', identity, request.prefix, pageSize,
    request.action === 'find' ? request.literal : undefined, authority, scope,
    members.map(({ at, limited }) => [at, limited])]);
  const [binding, memberIndex, lineIndex] = request.cursor?.split('.') ?? [token, '0', '0'];
  const start = Number(memberIndex);
  const startLine = Number(lineIndex);
  if (binding !== token || request.cursor && start >= members.length || request.action === 'list' && startLine) stale();
  const page = members.slice(start, start + pageSize);
  const response = { ...identity, scope, prefix: request.prefix, members: members.length };
  if (request.action === 'list') {
    const next = start + page.length;
    return { ...response, result: 'ok', records: page.map(({ at, limited }) => ({ at, limited: limited || !at.version })),
      nextCursor: next < members.length ? [token, next, 0].join('.') : undefined };
  }

  const records = [];
  let next = start;
  let line = startLine;
  for (const { source, at } of page) {
    const material = take(task.task, source, at, read);
    if (material.state !== 'ok') {
      if (line) stale();
      records.push(material);
    } else {
      const lines = sourceLines(material.content);
      if (line && line >= lines.length) stale();
      const { hits, next: continued } = literalWindows(lines, request.literal, line, maxHits);
      records.push({ at, state: 'ok' as const, totalLines: lines.length, hits, digest: material.digest,
        checkedLines: lines.length ? [line + 1, continued ?? lines.length] : [], more: continued !== undefined });
      if (continued !== undefined) {
        line = continued;
        break;
      }
    }
    next++;
    line = 0;
  }
  const more = next < members.length;
  const lastFailure = records.findLast(row => row.state !== 'ok');
  return { ...response, literal: request.literal, result: lastFailure || scope.some(source => source.limited) ? 'needs_more' : 'ok',
    records, lastFailure, visited: { from: start, finishedBefore: next },
    nextCursor: more ? [token, next, line].join('.') : undefined };
}
