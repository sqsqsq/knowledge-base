import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { dirty, patch } from './git.mjs';
import { renderRecord } from '../knowledge/format.mjs';
import type { Difference, Page } from '../knowledge/records.mjs';
import { canonical, digest, Problem, type Task } from '../investigation/item.mjs';

type Target = Task['knowledge'];
import type { Prepared } from '../app/production/io.mjs';
export type { Prepared } from '../app/production/io.mjs';

export { loadPages } from '../access/pages.mjs';

function safeFile(root: string, path: string, text: string) {
  const file = join(root, path);
  const existing = lstatSync(file, { throwIfNoEntry: false });
  if (existing) {
    if (!existing.isFile() || readFileSync(file, 'utf8') !== text) {
      throw new Problem('out_of_scope', '同名工作文件已经存在');
    }
  } else writeFileSync(file, text, { flag: 'wx', mode: 0o600 });
}

export function createPatch(root: string, target: Target, pages: Page[], changes: Difference[], sources: string[]) {
  if (!target.root || !target.id || !target.ref || !['empty', 'resolved'].includes(target.status)) {
    throw new Problem('invalid_arguments', '请先登记可解析的知识目标');
  }
  if (dirty(target.root)) {
    throw new Problem('stale_input', '知识仓有未提交改动。先核对暂存区、工作树和未跟踪文件。' +
      '若普通 Git 状态干净，请核对 K 的文本行尾和仓库局部配置。KB 不采用系统与全局 Git 设置，也不会自动修改 K。');
  }
  const known = new Map(pages.map(page => [page.path, page]));
  const folder = mkdtempSync(join(tmpdir(), 'kb-prepare-'));
  let text: string;
  try {
    mkdirSync(join(folder, 'before'));
    mkdirSync(join(folder, 'after'));
    for (const change of changes) {
      if (!/^[\p{L}\p{N}_.-]+(?:\/[\p{L}\p{N}_.-]+)*\.md$/u.test(change.path) ||
          change.path.split('/').some(part => ['.', '..', '.git'].includes(part.toLowerCase()))) {
        throw new Problem('out_of_scope', '知识路径不能安全写入补丁');
      }
      const previous = known.get(change.path);
      if (previous) {
        const file = join(folder, 'before', change.path);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, previous.text!);
      }
      const file = join(folder, 'after', change.path);
      mkdirSync(dirname(file), { recursive: true });
      const rendered = renderRecord(change.after, previous);
      if ([root, target.root, ...sources].some(path => rendered.includes(path) || rendered.includes(path.replaceAll('\\', '/'))) ||
          /(?:(?<![a-z])[a-z]:[\\/]|\/Users\/)/i.test(rendered) ||
          /\\\\[^\\\s]+\\[^\\\s]+/.test(JSON.stringify(change.after).replaceAll('\\\\', '\\'))) {
        throw new Problem('out_of_scope', '候选含本机目录信息');
      }
      writeFileSync(file, rendered);
    }
    text = patch(folder);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
  if (!text) throw new Problem('invalid_arguments', '没有需要准备的变化');
  const key = digest(text);
  const local = join(root, '.kb', 'changes');
  mkdirSync(local, { recursive: true, mode: 0o700 });
  if (!lstatSync(local).isDirectory()) throw new Problem('out_of_scope', '补丁目录不在工作区');
  safeFile(local, key + '.patch', text);
  const prepared: Prepared = {
    key, patch: '.kb/changes/' + key + '.patch', target: target.id, ref: target.ref, base: target.commit ?? null,
    changes: changes.map(change => ({
      id: change.id, path: change.path,
      before: change.before ? digest(canonical(change.before)) : null, after: digest(canonical(change.after)),
    })),
  };
  return prepared;
}

export function adoption(prepared: Prepared, target: Target, pages: Page[]) {
  if (prepared.target !== target.id || prepared.ref !== target.ref || !['resolved', 'empty'].includes(target.status)) {
    return { result: 'unverified', records: [] };
  }
  const records = prepared.changes.map(change => {
    const current = pages.find(page => page.record.id === change.id);
    const hash = current ? digest(canonical(current.record)) : null;
    const status = hash === change.after ? 'visible' : hash === change.before ? 'not_seen' : 'modified';
    return { id: change.id, status };
  });
  const result = records.every(record => record.status === 'visible') ? 'visible'
    : records.some(record => record.status === 'modified') ? 'modified'
    : records.every(record => record.status === 'not_seen') ? 'not_seen' : 'partial';
  return { result, records, commit: target.commit, base: prepared.base };
}
