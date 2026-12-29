import { lstatSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { readFailure, validRead } from '../../access/reading.mjs';
import { readCursor, sealScope } from '../../access/read-cursor.mjs';
import { authorizedScopeGap, readOps, type ReadOp, type ReadStatus, type RequestV2, type SendV2 } from '../../ports/reading.mjs';
import { statementId } from '../../knowledge/domain/statement.mjs';
import type { DomainView, OpenDomain } from '../../ports/domain.mjs';
import { compareKnownAt } from '../../shared/reading-time.mjs';
import { openIndex, type Slice, type Visibility } from '../index/read/store.mjs';
import { diff, history, impact } from './history.mjs';

type Entry = { snapshot: string; path: string; knownAt: string; domain?: { path: string; digest: string } };
type Target = {
  id: string; audience: string; current: string; snapshots: Entry[];
  allowed?: string[]; withdrawn?: string[];
  principal?: { tenant: string; reader: string };
};
type Binding = { format: 2; cursorKey: string; targets: Target[] };
type Store = ReturnType<typeof openIndex>;
const noTarget = () => { throw new Error('Invalid indexed installation'); };
const text = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';
const list = (value: unknown): value is string[] => Array.isArray(value) && value.every(text);
function validPrincipal(value: unknown) {
  if (value === undefined) return true;
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const identity = value as Record<string, unknown>;
  return Object.keys(identity).length === 2 && text(identity.tenant) && text(identity.reader);
}

function binding(root: string) {
  const filename = join(root, 'kb.reading.json');
  const file = lstatSync(filename, { throwIfNoEntry: false });
  if (!file) return;
  if (!file.isFile()) return noTarget();
  const config = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(filename))) as Binding;
  if (config.format !== 2 || !text(config.cursorKey) || !/^[0-9a-f]{64}$/i.test(config.cursorKey) ||
      !Array.isArray(config.targets)) return noTarget();
  const targets = new Set();
  for (const target of config.targets) {
    if (!target || ![target.id, target.audience, target.current].every(text) || targets.has(target.id) ||
        !Array.isArray(target.snapshots) || target.allowed !== undefined && !list(target.allowed) ||
        target.withdrawn !== undefined && !list(target.withdrawn) || !validPrincipal(target.principal)) return noTarget();
    const seen = new Set();
    for (const item of target.snapshots) {
      if (!item || !text(item.snapshot) || !text(item.path) || !text(item.knownAt) || !Number.isFinite(Date.parse(item.knownAt)) || seen.has(item.snapshot) ||
          item.domain !== undefined && !(item.domain && text(item.domain.path) && text(item.domain.digest))) return noTarget();
      seen.add(item.snapshot);
    }
    if (!seen.has(target.current)) return noTarget();
    targets.add(target.id);
  }
  return config;
}

export function installedReadingTargets(root: string) {
  return binding(root)?.targets.map(target => target.id) ?? [];
}

function readableScope(key: Buffer, target: Target, index: Store) {
  const selected = (ids: string[]) => [...new Set(ids)].sort();
  const { scope, semanticVersion, namespace, lineage } = index.metadata;
  return sealScope(key, [
    target.id, target.audience, target.principal ? [target.principal.tenant, target.principal.reader] : null,
    target.allowed ? selected(target.allowed) : null, selected(target.withdrawn ?? []),
    scope, namespace, lineage, semanticVersion,
  ]);
}

function store(root: string, entry: Entry, target: Target) {
  const visibility: Visibility = { allowed: target.allowed && new Set(target.allowed), withdrawn: new Set(target.withdrawn ?? []) };
  const index = openIndex(resolve(root, entry.path), visibility);
  if (index.metadata.target !== target.id || index.metadata.audience !== target.audience ||
      index.metadata.snapshot !== entry.snapshot || Date.parse(entry.knownAt) < Date.parse(index.metadata.knownAt)) {
    index.close();
    return;
  }
  return index;
}

function sameLine(left: Store, right: Store) {
  return left.metadata.namespace === right.metadata.namespace && left.metadata.lineage === right.metadata.lineage;
}

function result(request: RequestV2, index: Store, slice: Slice<unknown>, next?: string) {
  const gaps = [...new Set([...slice.gaps, ...(index.restricted ? [authorizedScopeGap] : [])])];
  const cover = next ? 'more' : gaps.length ? 'limited' : 'complete';
  return {
    providerV: 2 as const, requestId: request.requestId, op: request.op, target: request.target,
    snapshot: index.metadata.snapshot, items: slice.items, gaps,
    status: gaps.length ? 'partial' : slice.items.length ? 'ok' : 'no_match',
    coverage: { scope: request.op, state: cover }, ...(slice.candidateState ? { candidateState: slice.candidateState } : {}),
    ...(next ? { nextCursor: next } : {}),
  };
}

function query(index: Store, request: RequestV2, after: string) {
  switch (request.op) {
    case 'resolve': return index.resolve(request, after);
    case 'search': return index.search(request, after);
    case 'neighbors': return index.neighbors(request, after);
    case 'rulesFor': return index.rulesFor(request, after);
    case 'fetch': return index.fetch(request);
  }
}

/** The view is trusted only as far as this installation names its digest. A file beside the index says nothing by itself. */
export function installationDomain(root: string): OpenDomain {
  return ({ target: id, snapshot }) => {
    try {
      const config = binding(root);
      if (!config) return 'unsupported';
      const target = config.targets.find(item => item.id === id);
      if (!target) return 'denied';
      const entry = target.snapshots.find(item => item.snapshot === snapshot);
      if (!entry) return 'version_mismatch';
      if (!entry.domain) return 'unsupported';
      const view = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(resolve(root, entry.domain.path)))) as DomainView;
      if (view.digest !== entry.domain.digest || view.audience !== target.audience) return 'version_mismatch';
      const key = Buffer.from(config.cursorKey, 'hex'), allowed = target.allowed && new Set(target.allowed), withdrawn = new Set(target.withdrawn);
      return { view, cursorKey: key,
        scope: sealScope(key, ['domain', id, target.audience, target.principal ? [target.principal.tenant, target.principal.reader] : null,
          allowed ? [...allowed].sort() : null, [...withdrawn].sort()]),
        // Access names records. A statement follows the records it speaks about, and can be withdrawn by its own name.
        visible: (name, record = name) => !withdrawn.has(name) && !withdrawn.has(record) && (statementId(name) || !allowed || allowed.has(record)) };
    } catch {
      return 'unavailable';
    }
  };
}

export function installationV2(root: string): SendV2 {
  return request => {
    const failure = (status: ReadStatus) => readFailure(request, status);
    if (!validRead(request)) return failure('invalid_request');
    try {
      const config = binding(root);
      if (!config) return failure('unsupported');
      const target = config.targets.find(item => item.id === request.target);
      if (!target) return failure('denied');
      const at = request.op === 'open' && request.knownAt ? Date.parse(request.knownAt) : undefined;
      const current = at === undefined ? target.current : target.snapshots
        .filter(item => Date.parse(item.knownAt) <= at)
        .sort((a, b) => compareKnownAt(b, a))[0]?.snapshot;
      const selected = request.op === 'open' ? request.requestedSnapshot ?? current : request.snapshot;
      const entry = target.snapshots.find(item => item.snapshot === selected);
      if (!entry) return failure('version_mismatch');
      const index = store(root, entry, target);
      if (!index) return failure('version_mismatch');
      try {
        const key = Buffer.from(config.cursorKey, 'hex');
        const scope = readableScope(key, target, index);
        const pager = readCursor(key, request, scope);
        const position = pager.read('cursor' in request ? request.cursor : undefined);
        if (!position) return failure('version_mismatch');
        const { after: positionKey, gaps: priorGaps } = position;
        const searchPrefix = 'member/1:';
        if (request.op === 'search' && positionKey && !positionKey.startsWith(searchPrefix)) {
          return failure('version_mismatch');
        }
        const after = request.op === 'search' && positionKey ? positionKey.slice(searchPrefix.length) : positionKey;
        const finish = (slice: Slice<unknown>) => {
          const gaps = [...new Set([...priorGaps, ...slice.gaps])];
          const next = slice.next && (request.op === 'search' ? searchPrefix + slice.next : slice.next);
          return result(request, index, { ...slice, gaps }, next ? pager.write(next, gaps) : undefined);
        };
        if (request.op === 'open') {
          if (at !== undefined && at < Date.parse(entry.knownAt)) {
            return failure('version_mismatch');
          }
          const capabilities: ReadOp[] = [...readOps];
          return result(request, index, { items: [{
            semanticVersion: index.metadata.semanticVersion, capabilities,
            readableScope: scope, retained: { from: [...target.snapshots].sort(compareKnownAt)[0]?.knownAt },
          }], gaps: [] });
        }
        if (request.op === 'history') {
          const subject = index.lookup(request.subject)?.id ?? request.subject;
          const out = history({ ...request, subject }, target.snapshots, selected => {
            const version = store(root, selected as Entry, target);
            if (!version || sameLine(index, version)) return version;
            version.close();
          }, after);
          if (out.stale) return failure('version_mismatch');
          return finish(out);
        }
        if (request.op === 'diff' || request.op === 'impact') {
          const oldId = request.op === 'diff' ? request.left : request.before;
          const oldEntry = target.snapshots.find(item => item.snapshot === oldId);
          if (!oldEntry || request.op === 'diff' && request.knownAt &&
              Math.max(Date.parse(oldEntry.knownAt), Date.parse(entry.knownAt)) > Date.parse(request.knownAt)) {
            return failure('version_mismatch');
          }
          const old = store(root, oldEntry, target);
          if (!old) return failure('version_mismatch');
          try {
            if (!sameLine(old, index)) return failure('version_mismatch');
            const out = request.op === 'diff' ? diff(request, old, index) : impact(request, old, index, after);
            return finish(out);
          } finally {
            old.close();
          }
        }
        const out = query(index, request, after);
        if (!out) return failure('unsupported');
        if ('stale' in out && out.stale && !out.items.length) return failure('version_mismatch');
        return finish(out);
      } finally {
        index.close();
      }
    } catch {
      return failure('unavailable');
    }
  };
}
