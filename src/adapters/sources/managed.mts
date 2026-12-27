import { canonical, digest, Problem } from '../../shared/values.mjs';
import { oversizedMember as oversized, relativePath, type SourceChange, type SourceCoverage, type SourceFailure, type SourceMember,
  type SourcePin, type SourceProvider } from '../../ports/source.mjs';
import type { SourceVersion } from '../../app/production/item.mjs';
import type { Member } from './members.mjs';

const opaque = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 512 && !/[\x00-\x1f]/.test(value);
const same = (left: unknown, right: unknown) => canonical(left) === canonical(right);
const invalid = () => new Problem('unavailable', '受管来源回复未通过固定版本校验');

export class ManagedMemberUnavailable extends Problem {
  constructor() {
    super('unavailable', '受管来源成员暂时不可读取');
  }
}

function usable(provider: SourceProvider | undefined) {
  if (!provider || provider.sourceV !== 1 || !opaque(provider.version) ||
      ![provider.open, provider.list, provider.read, provider.diff].every(fn => typeof fn === 'function')) {
    throw new Problem('unavailable', '此来源未装配可用的受管来源端口');
  }
  return provider;
}

function answer<T extends object>(value: (T & SourceCoverage) | SourceFailure): T & SourceCoverage {
  if (value?.status === 'denied') throw new Problem('out_of_scope', '受管来源当前未授予权限');
  if (value?.status === 'missing_history' || value?.status === 'version_mismatch') {
    throw new Problem('stale_input', '受管来源固定版本已不可核');
  }
  if (value?.status === 'ok') return value;
  if (value?.status === 'partial' && Array.isArray(value.limits) && value.limits.length && value.limits.every(opaque)) return value;
  throw invalid();
}

function actualPin(pin: SourcePin) {
  if (!pin || !opaque(pin.revision) || !opaque(pin.scope)) throw invalid();
  return { revision: pin.revision, scope: pin.scope };
}

function samePin(expected: SourcePin, received: SourcePin) {
  const current = actualPin(received);
  if (expected.scope !== current.scope) throw new Problem('out_of_scope', '受管来源授权范围已变更');
  if (expected.revision !== current.revision) throw new Problem('stale_input', '受管来源回复了其他版本');
}

function member(value: SourceMember): SourceMember {
  if (!value || !opaque(value.path) || relativePath(value.path) !== value.path || !opaque(value.locator) ||
      typeof value.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(value.sha256) || !Number.isSafeInteger(value.bytes) || value.bytes < 0) throw invalid();
  return { path: value.path, locator: value.locator, sha256: value.sha256, bytes: value.bytes };
}

function cursor(previous: string | undefined, next: unknown, count: number) {
  if (next === undefined) return;
  if (!count || !opaque(next) || next === previous) throw invalid();
  return next;
}

const pageLimits = (response: SourceCoverage) => response.status === 'partial' ? response.limits : [];

export function openManaged(provider: SourceProvider | undefined, id: string, previous?: SourcePin) {
  const port = usable(provider);
  const result = answer(port.open({ id, ...(previous ? { revision: previous.revision } : {}) }));
  const pin = actualPin(result.pin);
  if (previous) samePin(previous, pin);
  return { pin, limits: pageLimits(result) };
}

export function managedPage(provider: SourceProvider | undefined, source: SourceVersion, previous: string | undefined,
    limit: number, maxFile: number) {
  const pin = source.managed!;
  const result = answer(usable(provider).list({ id: source.id, pin: { ...pin }, cursor: previous, limit }));
  samePin(pin, result.pin);
  if (!Array.isArray(result.members) || result.members.length > limit) throw invalid();
  const descriptors = result.members.map(member);
  if (new Set(descriptors.map(item => item.path)).size !== descriptors.length) throw invalid();
  const members: Member[] = descriptors.map(item => item.bytes > maxFile ?
    { path: item.path, key: null, size: 0, skipped: oversized, remote: item } :
    { path: item.path, key: item.sha256, size: item.bytes, remote: item });
  return { members, next: cursor(previous, result.next, members.length), limits: pageLimits(result) };
}

export function managedRead(provider: SourceProvider | undefined, source: SourceVersion, descriptor: SourceMember) {
  const pin = source.managed!;
  const reply = usable(provider).read({ id: source.id, pin: { ...pin }, member: { ...descriptor } });
  if (reply?.status === 'unavailable') throw new ManagedMemberUnavailable();
  const result = answer(reply);
  samePin(pin, result.pin);
  if (result.status !== 'ok' || typeof result.text !== 'string' || !same(member(result.member), descriptor) ||
      Buffer.byteLength(result.text, 'utf8') !== descriptor.bytes || digest(result.text) !== descriptor.sha256) throw invalid();
  return result.text;
}

type Difference = { kind: SourceChange['kind']; before?: string; after?: string };
export type SourceDifference = { source: string; previous: string; current: string;
  status: 'ok' | 'partial'; changes: Difference[]; limits: string[] };

export function managedDifference(provider: SourceProvider | undefined, before: SourceVersion, after: SourceVersion,
    maxFile: number): SourceDifference {
  const previous = before.managed!;
  const pin = after.managed!;
  const port = usable(provider);
  openManaged(port, after.id, pin);
  const point = { source: after.id, previous: previous.revision, current: pin.revision };
  try {
    openManaged(port, before.id, previous);
  } catch (error) {
    if (!(error instanceof Problem) || error.result !== 'stale_input') throw error;
    return { ...point, status: 'partial', changes: [], limits: ['原受管修订已不可核，未能对照版本差异'] };
  }
  const changes: Difference[] = [];
  const limits = new Set<string>();
  const oldMembers = before.members ?? {};
  const newMembers = after.members ?? {};
  const oldSeen = new Set<string>();
  const newSeen = new Set<string>();
  const checked = (raw: SourceMember, source: SourceVersion, listed: Record<string, SourceMember>, seen: Set<string>) => {
    const item = member(raw);
    if (seen.has(item.path)) throw invalid();
    if (Object.hasOwn(listed, item.path)) {
      if (!same(listed[item.path], item)) throw invalid();
    } else if (source.files?.[item.path] === null && source.skipped?.[item.path] === oversized && item.bytes > maxFile) {
      limits.add('超限成员只核对了原登记路径');
    } else throw invalid();
    seen.add(item.path);
    return item;
  };
  let next: string | undefined;
  for (let page = 0; ; page++) {
    const result = port.diff({ id: after.id, pin: { ...pin }, previous: { ...previous }, cursor: next, limit: 128 });
    if (result?.status === 'missing_history' || result?.status === 'unsupported' || result?.status === 'unavailable') {
      limits.add('未能核实受管来源的版本差异');
      break;
    }
    const batch = answer(result);
    samePin(pin, batch.pin);
    samePin(previous, batch.previous);
    if (!Array.isArray(batch.changes) || batch.changes.length > 128) throw invalid();
    for (const limit of pageLimits(batch)) limits.add(limit);
    for (const change of batch.changes) {
      if (!change || !['renamed', 'changed', 'added', 'removed'].includes(change.kind)) throw invalid();
      const old = 'before' in change ? checked(change.before, before, oldMembers, oldSeen) : undefined;
      const current = 'after' in change ? checked(change.after, after, newMembers, newSeen) : undefined;
      if (change.kind === 'added' && (old || !current) ||
          change.kind === 'removed' && (current || !old) ||
          change.kind === 'changed' && (!old || old.path !== current?.path || same(old, current)) ||
          change.kind === 'renamed' && (!old || !current || old.path === current.path)) throw invalid();
      changes.push({ kind: change.kind, before: old?.path, after: current?.path });
    }
    next = cursor(next, batch.next, batch.changes.length);
    if (next === undefined) break;
    if (page === 255) {
      limits.add('版本差异超过本地页数上限');
      break;
    }
  }
  const missingSide = (listed: Record<string, SourceMember>, other: Record<string, SourceMember>,
      seen: Set<string>, opposite: Set<string>) =>
    Object.keys(listed).some(path => !seen.has(path) && (!same(listed[path], other[path]) || opposite.has(path)));
  if (missingSide(oldMembers, newMembers, oldSeen, newSeen) || missingSide(newMembers, oldMembers, newSeen, oldSeen)) {
    limits.add('来源端差异未覆盖已核对的成员变化');
  }
  if (before.limits?.length || after.limits?.length) limits.add('存在未覆盖的来源成员');
  return { ...point, status: limits.size ? 'partial' : 'ok', changes, limits: [...limits] };
}
