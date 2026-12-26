import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { ancestor, hasCommit, inspectGit } from '../../access/git.mjs';
import { directory } from '../../access/directory.mjs';
import { loadPages, parsePages } from '../../access/pages.mjs';
import { digest } from '../../shared/values.mjs';
import { views } from '../../knowledge/projection/pages.mjs';
import { readRecords, restricted } from '../../knowledge/projection/legacy-reading.mjs';
import { protocols } from '../../ports/access.mjs';
import type { Send, Status } from '../../ports/legacy-reading.mjs';
import type { Binding } from '../../ports/legacy-consumption.mjs';

export { project } from '../../knowledge/projection/legacy-reading.mjs';

export type Mapping = {
  id: string; root: string; ref?: string; snapshot?: string;
  files?: { path: string; sha256: string }[]; allowed?: string[];
  tasks?: Binding[];
};

function external(root: string, mapping: Mapping) {
  if (!mapping.snapshot || !Array.isArray(mapping.files)) throw new Error('Missing controlled snapshot');
  const files = new Map<string, Buffer>();
  for (const item of mapping.files) {
    if (!item || typeof item.path !== 'string' || !/^[\p{L}\p{N}_.-]+(?:\/[\p{L}\p{N}_.-]+)*\.md$/u.test(item.path) ||
        item.path.split('/').some(part => ['.', '..', '.git'].includes(part.toLowerCase())) ||
        files.has(item.path) || !/^[a-f0-9]{64}$/.test(item.sha256)) throw new Error('Invalid snapshot manifest');
    const file = join(root, item.path);
    if (!lstatSync(file).isFile() || relative(root, realpathSync.native(file)).split(sep).join('/') !== item.path) {
      throw new Error('Outside snapshot');
    }
    const bytes = readFileSync(file);
    if (digest(bytes) !== item.sha256) return undefined;
    files.set(item.path, bytes);
  }
  return { snapshot: mapping.snapshot, records: parsePages(files).map(page => page.record) };
}

function open(mapping: Mapping, requested: string | null) {
  const root = directory(mapping.root);
  if (mapping.snapshot) {
    if (requested && requested !== mapping.snapshot) return undefined;
    return external(root, mapping);
  }
  if (!mapping.ref?.startsWith('refs/')) throw new Error('Expected a formal Git ref');
  const target = inspectGit(root, readdirSync(root), mapping.ref);
  if (target.status === 'empty' && !requested) return { snapshot: null, records: [] };
  if (target.status !== 'resolved' || !target.commit) {
    if (requested) return undefined;
    throw new Error('Formal ref unavailable');
  }
  const commit = requested ?? target.commit;
  if (commit !== target.commit && (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit) ||
      !hasCommit(root, commit) || !ancestor(root, commit, target.commit))) return undefined;
  const records = loadPages({ root, commit }).map(page => page.record);
  const current = mapping.allowed && commit !== target.commit
    ? loadPages({ root, commit: target.commit }).map(page => page.record) : records;
  return { snapshot: commit, records, current };
}

export function provider(mappings: Mapping[]): Send {
  const pins = new Map<string | null, ReturnType<typeof open>>();
  let bound: string | undefined;
  const send: Send = request => {
    const base = { providerV: protocols.providerV, requestId: request.requestId, target: request.target, op: request.op };
    const mapping = mappings.find(entry => entry.id === request.target);
    if (!mapping || bound && bound !== request.target) return { ...base, status: 'denied' };
    try {
      if (!pins.has(request.snapshot)) {
        const pinned = open(mapping, request.snapshot);
        pins.set(request.snapshot, pinned);
        if (pinned) pins.set(pinned.snapshot, pinned);
        bound = request.target;
      }
      const pinned = pins.get(request.snapshot);
      if (!pinned || request.snapshot && request.snapshot !== pinned.snapshot) return { ...base, status: 'version_mismatch' };
      return readRecords(request, pinned.snapshot, pinned.records, ('current' in pinned && pinned.current) || pinned.records, mapping.allowed);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      const status: Status = code === 'EACCES' || code === 'EPERM' ? 'denied' : 'unavailable';
      return { ...base, status };
    }
  };
  send.binding = (target, task) => mappings.find(row => row.id === target)?.tasks?.find(row => row.task === task);
  send.visiblePage = (target, snapshot, object, content) => {
    const pin = pins.get(snapshot);
    const mapping = mappings.find(row => row.id === target);
    if (!pin || !mapping || target !== bound) return false;
    const records = restricted(pin.records, ('current' in pin && pin.current) || pin.records, mapping.allowed);
    return views(records, snapshot).pages.some(page => page.id === object && page.digest === digest(content));
  };
  return send;
}

export function installation(root: string): Send {
  const path = join(root, 'kb.targets.json');
  const file = lstatSync(path, { throwIfNoEntry: false });
  if (!file) return provider([]);
  if (!file.isFile()) throw new Error('Invalid target mapping');
  const config = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(path)));
  if (config.format !== protocols.targetFormat || !Array.isArray(config.targets)) throw new Error('Invalid target mapping');
  const targets: Mapping[] = config.targets.map((row: Mapping) => {
    if (typeof row.id !== 'string' || !row.id.trim() || typeof row.root !== 'string' || !row.root.trim() ||
        !row.ref && !row.snapshot || row.ref && row.snapshot || row.allowed !== undefined && (!Array.isArray(row.allowed) || row.allowed.some(id => typeof id !== 'string' || !id.trim())) ||
        row.tasks && (!Array.isArray(row.tasks) || new Set(row.tasks.map(task => task.task)).size !== row.tasks.length)) {
      throw new Error('Invalid target');
    }
    return { ...row, root: isAbsolute(row.root) ? row.root : resolve(root, row.root) };
  });
  if (new Set(targets.map(entry => entry.id)).size !== targets.length) throw new Error('Ambiguous target');
  return provider(targets);
}
