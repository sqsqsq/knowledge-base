import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { History } from '../../app/production/item.mjs';
import type { ConventionTaskPin } from '../../ports/convention-workspace.mjs';
import { canonical, digest, Problem } from '../../shared/values.mjs';
import { retired } from './registration.mjs';

type ConventionRecord = { revision: string; pin: ConventionTaskPin; kind: 'proposal' | 'trial' | 'use' };
const table = 'convention_records';

function open(root: string, write: boolean) {
  const path = join(root, '.kb', 'tasks.sqlite');
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (!entry?.isFile()) throw new Problem('out_of_scope', '缺少工作区任务库');
  const db = new DatabaseSync(path, { readOnly: !write });
  db.exec('PRAGMA busy_timeout = 5000');
  return db;
}

export function readConventionRecord<T extends ConventionRecord>(root: string, workspace: string,
    kind: T['kind'], revision: string): T | undefined {
  function read(recover: boolean) {
    const db = open(root, recover);
    try {
      if (!db.prepare('SELECT 1 FROM sqlite_schema WHERE type=\'table\' AND name=?').get(table)) return;
      const row = db.prepare('SELECT data FROM convention_records WHERE workspace=? AND kind=? AND revision=?')
        .get(workspace, kind, revision);
      if (!row) return;
      const record = JSON.parse(row.data as string) as T;
      if (record.pin.workspace !== workspace || record.kind !== kind || record.revision !== revision) {
        throw new Problem('stale_input', '技术约定记录与指定修订不一致');
      }
      return record;
    } finally {
      db.close();
    }
  }
  try {
    return read(false);
  } catch (error) {
    if ((error as { errcode?: number }).errcode !== 776 || retired(root)) throw error;
    return read(true);
  }
}

export function saveConventionRecord<T extends ConventionRecord>(root: string, history: History, record: T): T {
  const db = open(root, true);
  try {
    db.exec('BEGIN IMMEDIATE');
    if (retired(root)) throw new Problem('out_of_scope', '原工作区已经停写');
    const { workspace, task, item, processing } = record.pin;
    const owner = db.prepare('SELECT workspace, json_extract(data, \'$.guide\') AS guide FROM tasks WHERE id=?').get(task);
    const multi = !!db.prepare("SELECT 1 FROM pragma_table_info('observations') WHERE name='item'").get();
    const filter = multi ? 'task=? AND item=?' : 'task=?';
    const args = multi ? [task, item] : [task];
    const observed = db.prepare('SELECT id FROM observations WHERE ' + filter + ' ORDER BY rowid').all(...args).map(row => row.id);
    const submitted = db.prepare('SELECT revision, raw FROM submissions WHERE ' + filter + ' ORDER BY rowid')
      .all(...args).map(row => [row.revision, digest(row.raw as string)]);
    if (owner?.workspace !== workspace || owner.guide !== processing ||
        canonical(observed) !== canonical(history.observations.map(row => row.id)) ||
        canonical(submitted) !== canonical(history.submissions.map(row => [row.revision, digest(row.raw)]))) {
      throw new Problem('stale_input', '技术约定核对期间任务输入已更新');
    }
    db.exec(`CREATE TABLE IF NOT EXISTS convention_records (
      workspace TEXT NOT NULL, task TEXT NOT NULL REFERENCES tasks(id), kind TEXT NOT NULL,
      revision TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (workspace, kind, revision)
    )`);
    const data = canonical(record);
    db.prepare('INSERT OR IGNORE INTO convention_records VALUES (?,?,?,?,?)').run(workspace, task, record.kind, record.revision, data);
    const stored = db.prepare('SELECT data FROM convention_records WHERE workspace=? AND kind=? AND revision=?')
      .get(workspace, record.kind, record.revision);
    if (stored?.data !== data) throw new Problem('stale_input', '技术约定修订已被不同内容占用');
    db.exec('COMMIT');
    return record;
  } finally {
    db.close();
  }
}
