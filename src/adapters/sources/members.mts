import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { digest, Problem } from '../../shared/values.mjs';
import type { SourceVersion } from '../../investigation/item.mjs';
import type { Source } from '../../app/configuration.mjs';
import { selection, type Ports } from '../../app/ports.mjs';
import { blobs, head } from '../git.mjs';
import { relativePath } from './material.mjs';
import { openManaged, managedRead } from './managed.mjs';
import { maxParseBytes as maxFile, maxVerifiableBytes, oversizedMember, unverifiableMember, type Member } from '../../ports/source.mjs';
export type { Member } from '../../ports/source.mjs';

export { maxFile };
export { maxBatchBytes, maxBatchMembers } from '../../ports/source.mjs';
const supported = /\.(?:js|cjs|mjs|ts|py|md|markdown)$/i;

export type TreeEntry = { path: string; object: string; size: number; regular: boolean };

export function fixedSource(source: Source, ports?: Ports): SourceVersion {
  const { id, root, kind } = source;
  if (kind === 'managed') {
    const { pin, limits } = openManaged(ports?.sourceProvider, id);
    return { id, root, kind, managed: pin, limits };
  }
  const commit = kind === 'git' ? head(root) ?? undefined : undefined;
  if (kind === 'git' && !commit) throw new Problem('stale_input', 'Git 来源没有可固定的提交');
  const grant = selection(ports, { id, kind, commit });
  if (grant && (new Set(grant.paths).size !== grant.paths.length || grant.paths.some(path => relativePath(path) !== path))) {
    throw new Problem('invalid_arguments', '受管来源路径重复或不规范');
  }
  return { id, root, kind, commit, selection: grant, limits: grant?.limits ?? [] };
}

export function skipped(path: string, reason: string): Member {
  return { path, key: null, size: 0, skipped: reason };
}

export function versionedMember(entry: TreeEntry): Member {
  if (!entry.regular) return skipped(entry.path, '链接或子模块未读取');
  if (entry.size > maxFile) return { ...skipped(entry.path, oversizedMember), key: entry.object };
  return { path: relativePath(entry.path), key: entry.object, size: entry.size };
}

function bounds(source: SourceVersion, path: string) {
  const full = join(source.root, path);
  const actual = relative(source.root, realpathSync.native(full)).split(sep).join('/');
  if (actual !== path) throw new Problem('out_of_scope', '实际路径超出原目录成员');
  return full;
}

// Check the member before reading. A worktree change is never substituted for a pinned member.
function directoryBytes(source: SourceVersion, path: string) {
  let current = source.root;
  for (const part of relativePath(path).split('/')) {
    current = join(current, part);
    const entry = lstatSync(current, { throwIfNoEntry: false });
    if (!entry || entry.isSymbolicLink()) throw new Problem('stale_input', '原成员已移除或变为链接');
  }
  const before = lstatSync(current);
  if (!before.isFile() || before.size > maxVerifiableBytes) throw new Problem('stale_input', '原成员已变化');
  const bytes = readFileSync(bounds(source, path));
  const after = lstatSync(current);
  if (before.size !== after.size || bytes.length !== after.size || before.ino !== after.ino ||
      before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) {
    throw new Problem('stale_input', '普通文件在读取期间变化');
  }
  return bytes;
}

export type DirectoryMember = Member & { permissionDenied?: true };

export function* directoryMembers(source: SourceVersion, boundary = '', checkAccess = false): Generator<DirectoryMember> {
  if (realpathSync.native(source.root) !== source.root) throw new Problem('out_of_scope', '来源实际位置已变化');
  const allowed = source.selection && new Set(source.selection.paths);
  const folders = new Set<string>();
  for (const name of allowed ?? []) {
    const parts = name.split('/');
    for (let index = 1; index < parts.length; index++) folders.add(parts.slice(0, index).join('/'));
  }
  function unread(path: string, why: string, error: unknown): DirectoryMember {
    const member = skipped(path, why);
    const code = (error as NodeJS.ErrnoException).code;
    return checkAccess && (code === 'EACCES' || code === 'EPERM') ? { ...member, permissionDenied: true } : member;
  }
  function* visit(prefix: string): Generator<DirectoryMember> {
    let entries;
    try {
      if (prefix) bounds(source, prefix.slice(0, -1));
      entries = readdirSync(join(source.root, prefix), { withFileTypes: true });
    } catch (error) {
      if (!prefix || error instanceof Problem) throw error;
      yield unread(prefix, '子目录无法列出，以下成员未核', error);
      return;
    }
    entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    for (const entry of entries) {
      const path = prefix + entry.name;
      if (allowed && !allowed.has(path) && !folders.has(path)) continue;
      if (['.git', '.kb'].includes(entry.name.toLowerCase())) yield skipped(path, '链接或私有目录未读取');
      else if (entry.isSymbolicLink()) yield skipped(folders.has(path) ? path + '/' : path, '链接或私有目录未读取');
      else if (entry.isDirectory()) yield* visit(path + '/');
      else if (entry.isFile()) {
        if (boundary && compareMembers(path, boundary) <= 0) continue;
        try {
          const info = lstatSync(join(source.root, path));
          if (info.size > maxVerifiableBytes) {
            yield skipped(path, unverifiableMember);
            continue;
          }
          const bytes = directoryBytes(source, path);
          yield bytes.length > maxFile ? { ...skipped(path, oversizedMember), key: digest(bytes) } :
            { path, key: digest(bytes), size: bytes.length };
        } catch (error) {
          if (error instanceof Problem) throw error;
          if (!(error as NodeJS.ErrnoException).code) throw error;
          yield unread(path, '建任务时未读取', error);
        }
      } else yield skipped(path, '非常规文件未读取');
    }
  }
  for (const member of visit('')) if (!boundary || compareMembers(member.path, boundary) > 0) yield member;
}

// Directory traversal compares name components, rather than the slash in a joined path.
export function compareMembers(a: string, b: string) {
  const left = a.replace(/\/$/, '').split('/');
  const right = b.replace(/\/$/, '').split('/');
  for (let index = 0; index < Math.min(left.length, right.length); index++) {
    if (left[index] !== right[index]) return left[index]! < right[index]! ? -1 : 1;
  }
  return left.length - right.length;
}

export const canParse = (path: string, ports?: Ports) => supported.test(path) || !!ports?.facts;

export function readMembers(source: SourceVersion, members: Member[], ports?: Ports) {
  const ready = members.filter(member => member.key && !member.skipped);
  const contents = new Map<string, Buffer>();
  const gaps = new Map<string, string>();
  if (source.commit) {
    function readGit(batch: Member[]) {
      try {
        for (const [path, bytes] of blobs(source.root, batch.map(member =>
          ({ path: member.path, object: member.key!, size: member.size, regular: true })))) contents.set(path, bytes);
      } catch {
        if (batch.length === 1) gaps.set(batch[0]!.path, 'Git 对象不可读');
        else {
          const middle = Math.floor(batch.length / 2);
          readGit(batch.slice(0, middle));
          readGit(batch.slice(middle));
        }
      }
    }
    if (ready.length) readGit(ready);
  } else for (const member of ready) {
    try {
      if (source.managed) {
        if (!member.remote) throw new Problem('stale_input', '未固定原位读取位置');
        contents.set(member.path, Buffer.from(managedRead(ports?.sourceProvider, source, member.remote)));
      } else {
        const bytes = directoryBytes(source, member.path);
        if (digest(bytes) !== member.key) throw new Problem('stale_input', '普通文件版本已变化，请重新固定来源');
        contents.set(member.path, bytes);
      }
    } catch (error) {
      if (error instanceof Problem && error.result !== 'unavailable') throw error;
      if (!(error instanceof Problem) && !(error as NodeJS.ErrnoException).code) throw error;
      gaps.set(member.path, error instanceof Problem ? error.message : '成员原文当前不可读');
    }
  }
  return { contents, gaps };
}
