import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { dirty, patch } from './git.mjs';
import { retired } from './workspace/registration.mjs';
import { renderRecord } from '../knowledge/format.mjs';
import { layoutPath, safePath } from '../knowledge/projection/layout.mjs';
import { readingHeader } from './layout.mjs';
import { loadStatements, statementPath, statementText } from './domain.mjs';
import type { Statement } from '../knowledge/domain/statement.mjs';
import type { PreparedReading, ReadingPlan } from '../ports/layout.mjs';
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
  return !existing;
}

const localPath = /(?:(?<![a-z])[a-z]:[\\/]|\/Users\/)/i;

export function createPatch(root: string, target: Target, pages: Page[], changes: Difference[], sources: string[], reading?: ReadingPlan,
    statements: Statement[] = []) {
  if (!target.root || !target.id || !target.ref || !['empty', 'resolved'].includes(target.status)) {
    throw new Problem('invalid_arguments', '请先登记可解析的知识目标');
  }
  if (dirty(target.root)) {
    throw new Problem('stale_input', '知识仓有未提交改动。先核对暂存区、工作树和未跟踪文件。' +
      '若普通 Git 状态干净，请核对 K 的文本行尾和仓库局部配置。KB 不采用系统与全局 Git 设置，也不会自动修改 K。');
  }
  const known = new Map(pages.map(page => [page.path, page]));
  const records = changes.map(change => ({
    id: change.id, path: change.path,
    before: change.before ? digest(canonical(change.before)) : null, after: digest(canonical(change.after)),
  }));
  const held = statements.length ? loadStatements(target).texts : undefined;
  const domain = statements.map(row => ({ id: row.id, path: statementPath(row.id), before: held!.get(row.id), after: statementText(row) }));
  const local = (text: string) => [root, target.root!, ...sources].some(path => text.includes(path) || text.includes(path.replaceAll('\\', '/'))) ||
    localPath.test(text);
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
      if (local(rendered) ||
          /\\\\[^\\\s]+\\[^\\\s]+/.test(JSON.stringify(change.after).replaceAll('\\\\', '\\'))) {
        throw new Problem('out_of_scope', '候选含本机目录信息');
      }
      writeFileSync(file, rendered);
    }
    // Only the declared layout and pages inside its reading folder may join the records.
    for (const { path } of reading?.changes ?? []) {
      const { before, after } = reading!.contents.get(path)!;
      if (path !== layoutPath && (!safePath(path) || !/\.md$/i.test(path) || path.startsWith('kb/')) || known.has(path) || after && local(after)) {
        throw new Problem('out_of_scope', '阅读文件的路径或内容不能写入补丁 ' + path);
      }
      for (const [side, text] of [['before', before], ['after', after]] as const) if (text !== undefined) {
        const file = join(folder, side, path);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, text);
      }
    }
    for (const { id, path, before, after } of domain) {
      if (local(after)) throw new Problem('out_of_scope', '领域声明含本机目录信息 ' + id);
      for (const [side, text] of [['before', before], ['after', after]] as const) if (text !== undefined) {
        const file = join(folder, side, path);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, text);
      }
    }
    text = patch(folder);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
  if (!text) throw new Problem('invalid_arguments', '没有需要准备的变化');
  const attached: PreparedReading | undefined = reading?.changes.length ? { format: 'kb.reading/1', target: target.id, ref: target.ref,
    base: target.commit ?? null, layout: digest(canonical(reading.layout)), template: reading.layout.template, root: reading.layout.root,
    records, files: reading.changes, conflicts: reading.conflicts } : undefined;
  if (attached) text = readingHeader(attached) + text;
  const key = digest(text);
  const stopped = () => new Problem('stale_input', '此工作区已迁移，写端已停用');
  if (retired(root)) throw stopped();
  const place = join(root, '.kb', 'changes');
  mkdirSync(place, { recursive: true, mode: 0o700 });
  if (!lstatSync(place).isDirectory()) throw new Problem('out_of_scope', '补丁目录不在工作区');
  const added = safeFile(place, key + '.patch', text);
  if (retired(root)) {
    if (added) rmSync(join(place, key + '.patch'));
    throw stopped();
  }
  const prepared: Prepared = {
    key, patch: '.kb/changes/' + key + '.patch', target: target.id, ref: target.ref, base: target.commit ?? null,
    changes: records, ...(attached && { reading: attached }),
    ...(domain.length && { domain: domain.map(({ id, path, before, after }) => ({ id, path, before: before === undefined ? null : digest(before), after: digest(after) })) }),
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
  const texts = prepared.domain && loadStatements(target).texts;
  const domain = prepared.domain?.map(({ id, before, after }) => {
    const text = texts!.get(id), hash = text === undefined ? null : digest(text);
    return { id, status: hash === after ? 'visible' : hash === before ? 'not_seen' : 'modified' };
  });
  const all = [...records, ...domain ?? []];
  const result = all.every(record => record.status === 'visible') ? 'visible'
    : all.some(record => record.status === 'modified') ? 'modified'
    : all.every(record => record.status === 'not_seen') ? 'not_seen' : 'partial';
  return { result, records, ...(domain && { domain }), commit: target.commit, base: prepared.base };
}
