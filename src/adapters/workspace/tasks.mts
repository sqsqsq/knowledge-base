import { classifyStep } from '../../investigation/advance.mjs';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { advance, locations, Problem, type History, type Observation, type Task } from '../../investigation/item.mjs';
import type { Prepared } from '../knowledge.mjs';
import { hydrateScan, scanCheckpoint, scanWork, startScan, type ScanPlan } from './scan-store.mjs';

const schema = `
  CREATE TABLE tasks (id TEXT PRIMARY KEY, workspace TEXT NOT NULL, data TEXT NOT NULL);
  CREATE TABLE observations (
    task TEXT NOT NULL REFERENCES tasks(id), item TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL,
    PRIMARY KEY (task, item, id)
  );
  CREATE TABLE submissions (
    task TEXT NOT NULL REFERENCES tasks(id), item TEXT NOT NULL, key TEXT NOT NULL, revision INTEGER,
    raw TEXT NOT NULL, dependencies TEXT NOT NULL,
    PRIMARY KEY (task, key), UNIQUE (task, item, revision)
  );
`;

function transaction<T>(db: DatabaseSync, write: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    if (empty(db)) db.exec(schema);
    else if (!hasItems(db)) {
      db.exec(`
        ALTER TABLE observations RENAME TO previous_observations;
        ALTER TABLE submissions RENAME TO previous_submissions;
        ${schema.replace('CREATE TABLE tasks', 'CREATE TABLE IF NOT EXISTS tasks')}
        INSERT INTO observations SELECT o.task, json_extract(t.data, '$.item'), o.id, o.data
          FROM previous_observations o JOIN tasks t ON t.id=o.task;
        INSERT INTO submissions SELECT task, json_extract(raw, '$.item'), key, revision, raw, dependencies
          FROM previous_submissions;
        DROP TABLE previous_observations;
        DROP TABLE previous_submissions;
      `);
    }
    const outcome = write();
    db.exec('COMMIT');
    return outcome;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function open(root: string, write: boolean, create = false) {
  const path = join(root, '.kb', 'tasks.sqlite');
  const file = lstatSync(path, { throwIfNoEntry: false });
  if (!file && !create) return undefined;
  if (file && !file.isFile()) throw new Problem('out_of_scope', '任务库必须是工作区内的普通文件');
  const db = new DatabaseSync(path, { readOnly: !write });
  db.exec('PRAGMA busy_timeout = 5000');
  return db;
}

function empty(db: DatabaseSync) {
  return !db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' LIMIT 1").get();
}

function hasItems(db: DatabaseSync) {
  return !!db.prepare("SELECT 1 FROM pragma_table_info('observations') WHERE name='item'").get();
}

function get(db: DatabaseSync, workspace: string, id: string, item?: string, stored?: Task): History {
  const row = db.prepare(stored ? 'SELECT workspace FROM tasks WHERE id=?' : 'SELECT workspace, data FROM tasks WHERE id=?').get(id);
  if (!row) throw new Problem('invalid_arguments', '任务不存在');
  if (row.workspace !== workspace) throw new Problem('out_of_scope', '任务属于另一工作区');
  const task: Task = stored ? { ...stored } : JSON.parse(row.data as string);
  const ready = !stored && scanCheckpoint(db, id)?.phase === 'ready';
  const work = ready && item && item !== task.item ? scanWork(db, id, item) : undefined;
  if (task.workspace !== workspace || task.task !== id) throw new Problem('out_of_scope', '任务身份不一致');
  if (item && item !== task.item) {
    if (!work && !task.scan?.items.some(entry => entry.item === item)) throw new Problem('invalid_arguments', '工作项与任务不一致');
    task.item = item;
  }
  const multi = hasItems(db);
  const filter = multi ? 'task=? AND item=?' : 'task=?';
  const params = multi ? [id, task.item] : [id];
  const observations = db.prepare('SELECT data FROM observations WHERE ' + filter + ' ORDER BY rowid').all(...params)
    .map(row => JSON.parse(row.data as string));
  if (ready) hydrateScan(db, task, work, observations);
  const submissions = db.prepare('SELECT revision, raw, dependencies FROM submissions WHERE ' + filter + ' ORDER BY rowid').all(...params)
    .map(row => ({
      revision: row.revision as number | null, raw: row.raw as string,
      dependencies: JSON.parse(row.dependencies as string),
    }));
  const revisions = multi ? Object.fromEntries(db.prepare(
    'SELECT item, max(revision) AS revision FROM submissions WHERE task=? AND revision IS NOT NULL GROUP BY item',
  ).all(id).map(row => [row.item, row.revision])) : {};
  const hasPrepares = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='preparations'").get();
  const prepared = hasPrepares && db.prepare('SELECT data FROM preparations WHERE task=? ORDER BY rowid DESC LIMIT 1').get(id);
  return { task, observations, submissions, revisions,
    prepared: prepared ? JSON.parse(prepared.data as string) : undefined };
}

export function savePreparation(root: string, history: History, prepared: Prepared) {
  const db = open(root, true)!;
  try {
    transaction(db, () => {
      const current = get(db, history.task.workspace, history.task.task, history.task.item, history.task);
      if (JSON.stringify(current.revisions) !== JSON.stringify(history.revisions)) {
        throw new Problem('stale_input', '准备期间工作项已更新');
      }
      db.exec('CREATE TABLE IF NOT EXISTS preparations (task TEXT NOT NULL REFERENCES tasks(id), key TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(task,key))');
      db.prepare('INSERT OR IGNORE INTO preparations VALUES (?,?,?)').run(history.task.task, prepared.key, JSON.stringify(prepared));
    });
  } finally {
    db.close();
  }
}

export function createTask(root: string, task: Task, plan?: ScanPlan) {
  const db = open(root, true, true)!;
  try {
    transaction(db, () => {
      const owner = db.prepare('SELECT workspace FROM tasks LIMIT 1').get();
      if (owner && owner.workspace !== task.workspace) throw new Problem('out_of_scope', '任务库属于另一工作区');
      db.prepare('INSERT INTO tasks VALUES (?,?,?)').run(task.task, task.workspace, JSON.stringify(task));
      if (plan) startScan(db, task, plan);
    });
  } finally {
    db.close();
  }
}

export function histories(root: string, workspace: string, id?: string, item?: string, allItems = false) {
  function read(write: boolean) {
    const db = open(root, write);
    if (!db) return [];
    try {
      db.exec('BEGIN');
      if (empty(db)) return [];
      const ids = id ? [id] : db.prepare('SELECT id FROM tasks WHERE workspace=? ORDER BY rowid').all(workspace)
        .map(row => row.id as string);
      const result = ids.map(id => get(db, workspace, id, item));
      if (allItems && hasItems(db)) {
        for (const history of [...result]) {
          const list = db.prepare(`SELECT item FROM (
            SELECT item FROM submissions WHERE task=? UNION SELECT item FROM observations WHERE task=?
          ) WHERE item<>?`).all(
            history.task.task, history.task.task, history.task.item,
          );
          for (const row of list) result.push(get(db, workspace, history.task.task, row.item as string, history.task));
        }
      }
      return result;
    } finally {
      db.close();
    }
  }
  try {
    return read(false);
  } catch (error) {
    // A crash can leave a hot journal. SQLite needs write access to roll it back.
    const sqliteReadonlyRollback = 776;
    if ((error as { errcode?: number }).errcode !== sqliteReadonlyRollback) throw error;
    return read(true);
  }
}

export function record(root: string, task: Task, observation: Observation) {
  const db = open(root, true)!;
  try {
    return transaction(db, () => {
      const history = get(db, task.workspace, task.task, task.item, task);
      if (!history.observations.some(entry => entry.id === observation.id)) {
        db.prepare('INSERT INTO observations VALUES (?,?,?,?)').run(task.task, task.item, observation.id, JSON.stringify(observation));
        history.observations.push(observation);
      }
      return advance(history);
    });
  } finally {
    db.close();
  }
}

export function submit(
  root: string, task: Task, raw: string, proposal: { input: string; revision: number; key: string }, gaps: string[],
) {
  const db = open(root, true)!;
  try {
    return transaction(db, () => {
      const history = get(db, task.workspace, task.task, task.item, task);
      const before = advance(history);
      const existing = db.prepare('SELECT revision FROM submissions WHERE task=? AND key=?').get(task.task, proposal.key);
      if (existing) return { ...before, revision: existing.revision as number | null, replay: true, history };
      if (gaps.length) throw new Problem('stale_input', gaps.join('；'));
      const acceptance = classifyStep(before.next, { ...proposal, item: task.item });
      if (acceptance === 'stale_input') {
        throw new Problem('stale_input', '输入或预期修订已变化');
      }
      const revision = acceptance === 'ready' ? proposal.revision + 1 : null;
      const dependencies = [...new Map([...locations(task), ...history.observations].map(entry => [entry.id, entry])).values()];
      db.prepare('INSERT INTO submissions VALUES (?,?,?,?,?,?)').run(
        task.task, task.item, proposal.key, revision, raw, JSON.stringify(dependencies),
      );
      history.submissions.push({ revision, raw, dependencies });
      return { ...advance(history), revision, replay: false, history };
    });
  } finally {
    db.close();
  }
}
