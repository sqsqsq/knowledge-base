import { lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { Problem, digest, type Observation, type SourceVersion } from '../../investigation/item.mjs';
import { readBlob } from '../git.mjs';
import { managedRead } from './managed.mjs';
import type { SourceProvider } from '../../ports/source.mjs';

import { relativePath, sourceSnapshot } from '../../ports/source.mjs';
export { relativePath, sourceSnapshot } from '../../ports/source.mjs';

export function changedMembers(source: SourceVersion) {
  if (!source.files) return false;
  const known = new Set(Object.keys(source.files));
  function visit(prefix: string): boolean {
    let entries;
    try {
      entries = readdirSync(join(source.root, prefix), { withFileTypes: true });
    } catch (error) {
      if (!prefix) throw error;
      return !known.delete(prefix);
    }
    for (const entry of entries) {
      const path = prefix + entry.name;
      if (entry.isDirectory() && entry.name !== '.git' && entry.name !== '.kb') {
        if (visit(path + '/')) return true;
      } else if (!known.delete(path)) return true;
    }
    return false;
  }
  return visit('') || known.size > 0;
}

function localMember(source: SourceVersion, path: string) {
  let full = source.root;
  let file;
  for (const part of path.split('/')) {
    full = join(full, part);
    file = lstatSync(full, { throwIfNoEntry: false });
    if (file?.isSymbolicLink()) throw new Problem('out_of_scope', '不能沿链接取证');
    if (!file) break;
  }
  if (file?.isFile()) {
    path = relativePath(relative(source.root, realpathSync.native(full)).split(sep).join('/'));
  }
  return { path, full, file };
}

export function memberPath(source: SourceVersion, path: string) {
  if (source.selection && !source.selection.paths.includes(path)) throw new Problem('out_of_scope', '路径不在获准材料中');
  return source.commit || source.managed ? relativePath(path) : localMember(source, path).path;
}

function ordinary(source: SourceVersion, original: string) {
  const { path, full, file } = localMember(source, original);
  if (!source.files || !Object.hasOwn(source.files, path)) {
    if (file?.isFile()) throw new Problem('stale_input', '原查询范围出现新文件');
    return { path, bytes: undefined };
  }
  const version = source.files[path];
  if (version === null) throw new Problem('stale_input', '建任务时未读取该文件，请重新固定来源版本');
  if (!file?.isFile()) throw new Problem('stale_input', '原文件已不可用');
  const bytes = readFileSync(full);
  if (digest(bytes) !== version) throw new Problem('stale_input', '普通文件版本已变化');
  return { path, bytes };
}

import { evidence, excerpt } from '../../knowledge/reconstruction/evidence.mjs';
export { evidence, evidenceIdentity, excerpt } from '../../knowledge/reconstruction/evidence.mjs';

export function observe(task: string, source: SourceVersion, path: string, lines?: string, provider?: SourceProvider) {
  if (source.selection && !source.selection.paths.includes(path)) throw new Problem('out_of_scope', '路径不在获准材料中');
  if (source.skipped && Object.keys(source.skipped).some(key => key === path || key.endsWith('/') && path.startsWith(key))) {
    throw new Problem('stale_input', '建任务时未读取该范围，请重新固定来源版本');
  }
  let bytes: Buffer | null | undefined;
  try {
    if (source.managed) {
      const descriptor = Object.hasOwn(source.members ?? {}, path) ? source.members?.[path] : undefined;
      if (!descriptor) throw new Problem('out_of_scope', '未在获准的固定成员中取得定位');
      bytes = Buffer.from(managedRead(provider, source, descriptor));
    } else if (source.commit) {
      bytes = readBlob(source.root, source.commit, path);
    } else {
      ({ path, bytes } = ordinary(source, path));
    }
  } catch (error) {
    if (error instanceof Problem) throw error;
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EACCES' || code === 'EPERM') throw new Problem('out_of_scope', '证据读取权限已失效');
    throw new Problem('unavailable', '证据暂时不可读');
  }
  if (bytes === null) throw new Problem('out_of_scope', '只允许读取普通文件');
  const version = source.managed?.revision ?? source.commit ?? (bytes ? source.files?.[path] ?? undefined : sourceSnapshot(source));
  let content: string | undefined;
  if (bytes) {
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      throw new Problem('invalid_arguments', '只支持 UTF-8 文本');
    }
    content = excerpt(text, lines);
  }
  const observation = evidence(task, source.id, path, lines, version, content);
  return { observation, content };
}
