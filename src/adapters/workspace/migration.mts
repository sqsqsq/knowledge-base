import {
  copyFileSync, rmdirSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync, unlinkSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { scanTables } from './scan-store.mjs';
import { randomUUID } from 'node:crypto';
import { canonical, digest, Problem } from '../../shared/values.mjs';
import { directory, load, migrationMarker as marker, retired, save } from './registration.mjs';
import { histories } from './tasks.mjs';
import { parseSaved, type Registration } from '../../app/configuration.mjs';
import { convertPublication, inspectPublication } from '../publication/ledger.mjs';
import { contains, inspect } from './inspection.mjs';
import { installed } from './installed.mjs';
import { selection } from '../../ports/source.mjs';

type Options = { from: string; identity: string; apply: boolean; stopped: boolean; rollback: boolean };
type Marker = { workspace: string; target: string; digest: string; original: string };
const failure = (message: string) => new Problem('stale_input', message);
const exists = (path: string) => !!lstatSync(path, { throwIfNoEntry: false });

export { retired };

function owned(root: string) {
  const raw = load(root);
  if (!raw) throw new Problem('invalid_arguments', '原工作区未登记');
  try {
    return parseSaved(raw);
  } catch {
    throw failure('原工作区身份或配置格式不兼容');
  }
}

function checkPackage(root: string) {
  const file = join(root, 'kit', 'version.json');
  const info = JSON.parse(readFileSync(file, 'utf8'));
  if (info.role !== 'workspace' || info.workspaceFormat !== 1 || !info.source?.fingerprint ||
      !info.commands?.includes('migrate') || info.migration !== 'single-writer/1') {
    throw failure('工作区版本未声明兼容格式');
  }
  return info.version as string;
}

function state(root: string, registration: Registration) {
  const local = join(root, '.kb');
  const files: string[] = [];
  let publicationFormat = 0;
  for (const name of readdirSync(local)) {
    const path = join(local, name);
    if (name === 'migrated.json') continue;
    if (name === 'tasks.sqlite' || name === 'publication.sqlite' || name === 'publication-v1.backup.sqlite') {
      if (!lstatSync(path).isFile()) throw failure('状态文件类型不符');
      const db = new DatabaseSync(path, { readOnly: true });
      try {
        const rows = db.prepare('PRAGMA quick_check').all();
        if (rows.length !== 1 || rows[0]!.quick_check !== 'ok') throw failure('状态库检查未通过');
        const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(row => row.name);
        if (name === 'tasks.sqlite') {
          const allowed = ['tasks', 'submissions', 'observations', 'preparations', 'convention_records',
            'write_receipts', 'trial_keys', 'trial_records', ...scanTables];
          if (tables.some(table => !allowed.includes(String(table)))) throw failure('状态库格式不兼容');
        } else if (name === 'publication.sqlite') publicationFormat = inspectPublication(db);
        else if (inspectPublication(db) !== 1) throw failure('原发布台账备份格式不兼容');
        if (name === 'tasks.sqlite' && tables.length) {
          if (db.prepare('SELECT 1 FROM tasks WHERE workspace<>? LIMIT 1').get(registration.workspace)) {
            throw failure('任务库身份不符');
          }
        }
      } finally {
        db.close();
      }
      files.push(name);
    } else if (name === 'changes' && lstatSync(path).isDirectory()) {
      for (const item of readdirSync(path)) {
        const file = join(path, item);
        if (!/^[0-9a-f]{64}\.patch$/.test(item) || !lstatSync(file).isFile() ||
            digest(readFileSync(file)) !== item.slice(0, -6)) throw failure('补丁未能核对');
        files.push('changes/' + item);
      }
    } else throw failure('存在未识别状态或运行中的事务');
  }
  const tasks = histories(root, registration.workspace);
  const fingerprint = digest(canonical([registration, files.sort().map(name => [name, digest(readFileSync(join(local, name)))])]));
  return { files, fingerprint, tasks, publicationFormat };
}

function verifyRoots(from: string, to: string, registration: Registration) {
  if (registration.sources.some(source => source.kind === 'managed')) {
    throw failure('受管版本来源须由原安装方在新工作区独立绑定，当前迁移仅核实本机来源');
  }
  const prior = inspect(from, registration);
  if (prior.problems.length || prior.gaps.length) throw failure('原来源或正式引用无法核对');
  const sources = registration.sources.map(source => ({ ...source, root: directory(resolve(from, source.root)) }));
  const knowledge = registration.knowledge && { ...registration.knowledge, root: directory(resolve(from, registration.knowledge.root)) };
  const mapped = { ...registration, sources, knowledge };
  const next = inspect(to, mapped);
  if (next.problems.length || next.gaps.length || canonical(prior.knowledge) !== canonical(next.knowledge)) {
    throw failure('新目录不能使用原来源或正式引用');
  }
  return mapped;
}

function checkTarget(root: string) {
  if (exists(join(root, '.kb')) || exists(join(root, 'kb.workspace.json'))) throw failure('目标已有工作区状态');
  const allowed = new Set(['kit', 'kb.cmd', 'AGENTS.md', '使用说明.md', '.agents', '.codex', '.dsh', '.claude', '.pi',
    'kb.sources.json']);
  if (readdirSync(root).some(item => !allowed.has(item))) throw failure('目标不是新解压的工作区');
}

function checkPolicy(from: string, to: string) {
  if (exists(join(from, 'kb.targets.json')) || exists(join(to, 'kb.targets.json'))) {
    throw failure('读取目标须由原安装方单独核实');
  }
  const before = installed(from);
  const after = installed(to);
  if (!before && !after) return;
  if (!before || !after || canonical(JSON.parse(readFileSync(join(from, 'kb.sources.json'), 'utf8'))) !==
      canonical(JSON.parse(readFileSync(join(to, 'kb.sources.json'), 'utf8')))) {
    throw failure('受管来源授权须由安装方在新根独立配置并保持一致');
  }
  for (const source of owned(from).sources) {
    if (canonical(selection(before, source)) !== canonical(selection(after, source))) {
      throw failure('受管来源授权不一致');
    }
  }
}

function rollback(oldRoot: string, newRoot: string, options: Options) {
  const source = owned(oldRoot);
  const target = owned(newRoot);
  const previous = JSON.parse(readFileSync(marker(oldRoot), 'utf8')) as Marker;
  if (previous.target !== newRoot || previous.workspace !== options.identity || source.workspace !== options.identity ||
      target.workspace !== options.identity || retired(newRoot)) throw failure('原迁移记录不一致');
  const current = state(newRoot, target);
  if (previous.digest !== current.fingerprint || previous.original !== state(oldRoot, source).fingerprint) {
    throw failure('迁移后工作区已发生变化，须先保全或兼容迁回');
  }
  verifyRoots(newRoot, oldRoot, target);
  if (!options.apply) return { result: 'preview', workspace: source.workspace, tasks: current.tasks.length, gaps: [], next: '确认停写后应用回退' };
  writeFileSync(marker(newRoot), JSON.stringify({ target: oldRoot, workspace: source.workspace, digest: current.fingerprint }), { flag: 'wx' });
  unlinkSync(marker(oldRoot));
  return { result: 'restored', workspace: source.workspace, gaps: [], next: 'doctor' };
}

export function checkRoots(from: string, root: string) {
  if (contains(from, root) || contains(root, from)) {
    throw new Problem('out_of_scope', '工作区必须是两个独立目录');
  }
}

export function migrate(root: string, options: Options) {
  const from = directory(options.from);
  checkRoots(from, root);
  if (options.apply && !options.stopped) throw new Problem('invalid_arguments', '请先确认停写');
  const oldVersion = checkPackage(from);
  const version = checkPackage(root);
  checkPolicy(from, root);
  if (options.rollback) return rollback(root, from, options);
  checkTarget(root);
  const registration = owned(from);
  if (options.identity !== registration.workspace || retired(from)) throw failure('前驱身份不符或已迁移');
  const mapped = verifyRoots(from, root, registration);
  const old = state(from, registration);
  for (const { task } of old.tasks) {
    if (task.sources.some(source => !mapped.sources.some(row => row.id === source.id && row.root === source.root && row.kind === source.kind)) ||
        task.knowledge.root && (task.knowledge.root !== mapped.knowledge?.root || task.knowledge.ref !== mapped.knowledge?.ref)) {
      throw failure('历史任务映射与登记不符');
    }
    for (const source of task.sources) {
      if (canonical(source.selection) !== canonical(selection(installed(root), source))) {
        throw failure('历史任务的授权与新安装不符');
      }
    }
  }
  const summary = { workspace: registration.workspace, version, oldVersion, tasks: old.tasks.length,
    files: old.files.length, publicationFormat: old.publicationFormat, gaps: [] };
  if (!options.apply) return { ...summary, result: 'preview', next: '确认停写后应用迁移' };
  const stage = join(root, '.migration-' + randomUUID());
  mkdirSync(stage);
  let marked = false;
  let moved = false;
  try {
    save(stage, undefined, JSON.stringify(mapped, null, 2) + '\n');
    const local = join(stage, '.kb');
    if (old.files.some(file => file.startsWith('changes/'))) mkdirSync(join(local, 'changes'));
    for (const name of old.files) copyFileSync(join(from, '.kb', name), join(local, name));
    const copied = state(stage, mapped);
    if (state(from, owned(from)).fingerprint !== old.fingerprint || copied.tasks.length !== old.tasks.length ||
        old.files.some(name => digest(readFileSync(join(local, name))) !== digest(readFileSync(join(from, '.kb', name))))) {
      throw failure('迁移时原工作区仍在变化');
    }
    if (copied.publicationFormat === 1) {
      const publication = join(local, 'publication.sqlite');
      const backup = join(local, 'publication-v1.backup.sqlite');
      if (exists(backup)) throw failure('发布台账备份已存在');
      copyFileSync(publication, backup);
      convertPublication(publication);
    }
    const installedState = copied.publicationFormat === 1 ? state(stage, mapped) : copied;
    checkTargetDuringApply(root, stage);
    writeFileSync(marker(from), JSON.stringify({ workspace: mapped.workspace, target: root,
      digest: installedState.fingerprint, original: old.fingerprint }), { flag: 'wx' });
    marked = true;
    renameSync(local, join(root, '.kb'));
    moved = true;
    renameSync(join(stage, 'kb.workspace.json'), join(root, 'kb.workspace.json'));
    return { ...summary, result: 'migrated', next: 'doctor' };
  } catch (error) {
    if (marked && !exists(join(root, 'kb.workspace.json'))) {
      if (moved) renameSync(join(root, '.kb'), join(stage, '.kb'));
      unlinkSync(marker(from));
    }
    throw error;
  } finally {
    if (exists(stage)) {
      const local = join(stage, '.kb');
      if (exists(local)) for (const file of new Set([...old.files, 'publication-v1.backup.sqlite'])) {
        const path = join(local, file);
        if (exists(path)) unlinkSync(path);
      }
      const config = join(stage, 'kb.workspace.json');
      if (exists(config)) unlinkSync(config);
      if (exists(join(local, 'changes'))) rmdirSync(join(local, 'changes'));
      if (exists(local)) rmdirSync(local);
      rmdirSync(stage);
    }
  }
}

function checkTargetDuringApply(root: string, stage: string) {
  if (!exists(stage) || exists(join(root, '.kb')) || exists(join(root, 'kb.workspace.json'))) {
    throw failure('目标已变化');
  }
}
