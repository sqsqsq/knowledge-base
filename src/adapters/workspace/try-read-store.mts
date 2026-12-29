import { changedSourcePrefix, unreadCounterpart } from '../../app/production/use-check-counterparts.mjs';
import { randomBytes } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { TrialQuestion } from '../../ports/try-read.mjs';
import type { UseCheckBinding, UseCheckEntry, UseCheckGuard, UseCheckListing, UseCheckStore } from '../../ports/use-check.mjs';
import { canonicalDigest, Problem } from '../../shared/values.mjs';
import { retired } from './registration.mjs';

type OpenedQuestion = { question: TrialQuestion; refs: string[] };
type FirstAnswer = { receipt: string; signature: string; contentRevision: string; answer: string; refs: string[];
  unresolved: string[]; conditions?: string[] };
type TrialRecord = {
  scope: string;
  revision: string;
  kind: 'question' | 'answer' | 'request' | 'original';
  key: string;
};
type TrialRecords = {
  key: Uint8Array;
  question(at: Omit<TrialRecord, 'kind'>): OpenedQuestion | undefined;
  answer(at: Omit<TrialRecord, 'kind'>): FirstAnswer | undefined;
  get<T>(at: TrialRecord): T | undefined;
  save(at: TrialRecord, data: unknown): void;
};

const recordsSchema = `CREATE TABLE IF NOT EXISTS trial_records (
  task TEXT NOT NULL REFERENCES tasks(id), scope TEXT NOT NULL, revision TEXT NOT NULL,
  kind TEXT NOT NULL, key TEXT NOT NULL, data TEXT NOT NULL,
  PRIMARY KEY (task, scope, revision, kind, key)
)`;

type StoredUseCheck = { revision: string; view: string; questionScope?: string; entry: UseCheckEntry };

function open(root: string, write: boolean) {
  const path = join(root, '.kb', 'tasks.sqlite');
  const file = lstatSync(path, { throwIfNoEntry: false });
  if (!file?.isFile()) throw new Problem('out_of_scope', '任务库必须是工作区内的普通文件');
  const db = new DatabaseSync(path, { readOnly: !write });
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON');
  return db;
}

function checkOwner(db: DatabaseSync, workspace: string, task: string) {
  if (!db.prepare('SELECT 1 FROM tasks WHERE workspace=? AND id=?').get(workspace, task)) {
    throw new Problem('out_of_scope', '任务当前不可用');
  }
}

function checkActive(root: string) {
  if (retired(root)) throw new Problem('stale_input', '此工作区已迁移，复核须在新根接续');
}

function hasTable(db: DatabaseSync, table: string) {
  return !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table);
}

function checkStamp(db: DatabaseSync, workspace: string, task: string, preparedKey?: string) {
  const scan = hasTable(db, 'scan_plans') && db.prepare('SELECT phase, revision FROM scan_plans WHERE task=?').get(task);
  if (scan && scan.phase !== 'ready') throw new Problem('stale_input', '来源清点尚未完成');
  if (preparedKey !== undefined) {
    const prepared = hasTable(db, 'preparations') && db.prepare(
      'SELECT key FROM preparations WHERE task=? ORDER BY rowid DESC LIMIT 1',
    ).get(task);
    if (!prepared || prepared.key !== preparedKey) throw new Problem('stale_input', '当前准备件已变化');
  }
  // Both histories are append-only through the normal task operations.
  const submissions = db.prepare('SELECT count(*) AS count, max(rowid) AS last FROM submissions WHERE task=?').get(task);
  const observations = db.prepare('SELECT count(*) AS count, max(rowid) AS last FROM observations WHERE task=?').get(task);
  return canonicalDigest([workspace, task, scan || null, submissions, observations, preparedKey]);
}

function checkScope(binding: UseCheckBinding) {
  return canonicalDigest(['kb.use-check/1', binding.scope]);
}

function checkRevision(binding: UseCheckBinding) {
  return canonicalDigest([binding.subject, binding.revision]);
}

function checkLatest(db: DatabaseSync, binding: UseCheckBinding, at?: string) {
  const current = "SELECT data FROM trial_records WHERE task=? AND scope=? AND revision=? AND kind='check'";
  const order = ' ORDER BY rowid DESC LIMIT 1';
  const pin = [binding.task, checkScope(binding), checkRevision(binding)];
  const row = at === undefined ? db.prepare(current + order).get(...pin) :
    db.prepare(current + " AND json_extract(data, '$.entry.at')=?" + order).get(...pin, at);
  return row && JSON.parse(row.data as string) as StoredUseCheck;
}

function checkByKey(db: DatabaseSync, binding: UseCheckBinding, key: string, current: boolean) {
  const query = "SELECT data FROM trial_records WHERE task=? AND scope=? AND kind='check' AND key=?";
  const pin = [binding.task, checkScope(binding), key];
  const row = current ? db.prepare(query + ' AND revision=?').get(...pin, checkRevision(binding)) :
    db.prepare(query).get(...pin);
  return row && JSON.parse(row.data as string) as StoredUseCheck;
}

function checkQuestions(db: DatabaseSync, binding: UseCheckBinding): TrialQuestion[] {
  const scope = [binding.task, checkScope(binding), binding.questionScope ?? null];
  const records = `FROM trial_records WHERE task=? AND kind='check'
    AND ((scope=? AND json_extract(data, '$.questionScope') IS NULL) OR json_extract(data, '$.questionScope')=?)`;
  const rows = db.prepare(`SELECT revision, json_extract(data, '$.revision') AS visible ${records}
    AND json_array_length(data, '$.entry.questions')>0 ORDER BY rowid DESC`);
  let view: string | undefined;
  for (const row of rows.iterate(...scope)) {
    if (typeof row.visible !== 'string' || typeof row.revision !== 'string') continue;
    const revision = row.visible;
    if (row.revision === checkRevision({ ...binding, revision, subject: { kind: 'candidate' } }) ||
        row.revision === checkRevision({ ...binding, revision, subject: { kind: 'baseline' } })) {
      view = row.revision;
      break;
    }
  }
  if (!view) return [];
  const questions = db.prepare(`SELECT json_extract(data, '$.entry.questions') AS questions ${records}
    AND revision=? ORDER BY rowid DESC`);
  const selected = new Map<string, TrialQuestion>();
  for (const row of questions.iterate(...scope, view)) {
    if (typeof row.questions !== 'string') continue;
    for (const { id, question, role, purpose, inputs } of JSON.parse(row.questions) as TrialQuestion[]) {
      const key = canonicalDigest([id, inputs]);
      if (!selected.has(key)) selected.set(key, { id, question, role, purpose, ...(inputs !== undefined && { inputs }) });
    }
  }
  return [...selected.values()];
}

function useChecks(root: string) {
  function read<T>(workspace: string, task: string, action: (db: DatabaseSync) => T) {
    checkActive(root);
    const db = open(root, false);
    try {
      db.exec('BEGIN');
      checkOwner(db, workspace, task);
      const value = action(db);
      checkActive(root);
      return value;
    } finally {
      db.close();
    }
  }
  return {
    capture(workspace: string, task: string, preparedKey?: string) {
      return read(workspace, task, db => checkStamp(db, workspace, task, preparedKey));
    },
    latest(binding: UseCheckBinding, at?: string) {
      return read(binding.workspace, binding.task, db => hasTable(db, 'trial_records') ?
        checkLatest(db, binding, at)?.entry : undefined);
    },
    request(binding: UseCheckBinding, requestId: string) {
      return read(binding.workspace, binding.task, db => {
        if (!hasTable(db, 'trial_records')) return undefined;
        const record = checkByKey(db, binding, 'request:' + requestId, false);
        return record && { ...record.entry, revision: record.revision };
      });
    },
    priorQuestions(binding: UseCheckBinding) {
      return read(binding.workspace, binding.task, db => hasTable(db, 'trial_records') ? checkQuestions(db, binding) : []);
    },
    priorChangedWork(binding: UseCheckBinding) {
      return read(binding.workspace, binding.task, db => {
        if (!hasTable(db, 'trial_records')) return false;
        const row = db.prepare(`SELECT json_extract(data, '$.entry.run.sourceCursor') AS cursor,
          EXISTS (SELECT 1 FROM json_each(data, '$.entry.run.pendingProbes')
            WHERE json_extract(value, '$.probe.reason')=?) AS queued
          FROM trial_records WHERE task=? AND scope=? AND kind='check' ORDER BY rowid DESC LIMIT 1`)
          .get(unreadCounterpart, binding.task, checkScope(binding));
        return !!row?.queued || typeof row?.cursor === 'string' && row.cursor.startsWith(changedSourcePrefix);
      });
    },
    listings(binding: UseCheckBinding) {
      return read(binding.workspace, binding.task, db => hasTable(db, 'trial_records') ? db.prepare(`SELECT json_extract(data, '$.entry.run.listed') AS row
        FROM trial_records WHERE task=? AND scope=? AND kind='check' AND row IS NOT NULL ORDER BY rowid`)
        .all(binding.task, checkScope(binding)).map(({ row }) => JSON.parse(row as string) as UseCheckListing) : []);
    },
    authorQuestions(workspace: string, task: string, scope: string, revision: string): TrialQuestion[] {
      // The caller supplies the ordinary author scope after checking current access.
      return read(workspace, task, db => {
        if (!hasTable(db, 'trial_records')) return [];
        const rows = db.prepare(`SELECT json_extract(data, '$.question') AS question FROM trial_records
          WHERE task=? AND scope=? AND revision=? AND kind='question' ORDER BY rowid DESC`).all(task, scope, revision);
        return rows.map(row => {
          const { id, question, role, purpose, inputs } = JSON.parse(row.question as string) as TrialQuestion;
          return { id, question, role, purpose, ...(inputs !== undefined && { inputs }) };
        });
      });
    },
    append(binding: UseCheckBinding, entry: UseCheckEntry, guard: UseCheckGuard) {
      const { workspace, task, subject, revision } = binding;
      const preparedKey = subject.kind === 'prepared' ? subject.key : undefined;
      if (entry.requestId !== undefined && (!entry.requestId || !entry.signature)) {
        throw new Problem('invalid_arguments', '显式复核须绑定请求号及内容签名');
      }
      const key = entry.requestId === undefined ? 'auto:' + entry.key : 'request:' + entry.requestId;
      const view = checkRevision(binding);
      const record: StoredUseCheck = { revision, view, questionScope: binding.questionScope, entry };
      const data = JSON.stringify(record);
      const saved = (JSON.parse(data) as StoredUseCheck).entry;
      checkActive(root);
      const db = open(root, true);
      try {
        db.exec('BEGIN IMMEDIATE');
        try {
          checkActive(root);
          checkOwner(db, workspace, task);
          if (guard.state !== checkStamp(db, workspace, task, preparedKey)) {
            throw new Problem('stale_input', '复核期间候选、证据或准备件已变化');
          }
          db.exec(recordsSchema);
          const stored = checkByKey(db, binding, key, entry.requestId === undefined);
          if (stored) {
            if (stored.entry.signature !== entry.signature) {
              throw new Problem('invalid_arguments', '复核请求号已经用于不同内容');
            }
            if (stored.view !== view || stored.entry.input !== entry.input || stored.entry.at !== entry.at) {
              throw new Problem('stale_input', '复核请求原视图已变化');
            }
            checkActive(root);
            db.exec('COMMIT');
            return { entry: stored.entry, replay: true };
          }
          if (checkLatest(db, binding)?.entry.key !== (guard.preceding ?? undefined)) {
            throw new Problem('stale_input', '复核进度已更新，请从当前记录接续');
          }
          db.prepare("INSERT INTO trial_records VALUES (?,?,?,'check',?,?)").run(
            task, checkScope(binding), view, key, data,
          );
          checkActive(root);
          db.exec('COMMIT');
          return { entry: saved, replay: false };
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
      } finally {
        db.close();
      }
    },
  } satisfies UseCheckStore;
}

export function trialStore(root: string) {
  return {
    useChecks: useChecks(root),
    transaction<T>(workspace: string, task: string, action: (store: TrialRecords) => T,
        submissions?: readonly { raw: string; revision: number | null }[]): T {
      const db = open(root, true);
      try {
        db.exec('BEGIN IMMEDIATE');
        try {
          checkOwner(db, workspace, task);
          if (submissions) {
            const current = db.prepare('SELECT raw, revision FROM submissions WHERE task=?').all(task);
            const compare = (rows: readonly { raw: unknown; revision: unknown }[]) =>
              rows.map(row => JSON.stringify([row.raw, row.revision])).sort();
            if (JSON.stringify(compare(current.map(row => ({ raw: row.raw, revision: row.revision })))) !==
                JSON.stringify(compare(submissions))) throw new Problem('stale_input', '保存期间候选已更新');
          }
          db.exec('CREATE TABLE IF NOT EXISTS trial_keys (task TEXT PRIMARY KEY REFERENCES tasks(id), value BLOB NOT NULL); ' + recordsSchema);
          let key = db.prepare('SELECT value FROM trial_keys WHERE task=?').get(task)?.value as Uint8Array | undefined;
          if (!key) {
            key = randomBytes(32);
            db.prepare('INSERT INTO trial_keys VALUES (?,?)').run(task, key);
          }
          const read = db.prepare('SELECT data FROM trial_records WHERE task=? AND scope=? AND revision=? AND kind=? AND key=?');
          function get<T>({ scope, revision, kind, key }: TrialRecord): T | undefined {
            const row = read.get(task, scope, revision, kind, key);
            return row && JSON.parse(row.data as string);
          }
          const write = db.prepare(`INSERT INTO trial_records VALUES (?,?,?,?,?,?)
            ON CONFLICT(task,scope,revision,kind,key) DO UPDATE SET data=excluded.data`);
          const result = action({
            key, get,
            question: at => get({ ...at, kind: 'question' }),
            answer: at => get({ ...at, kind: 'answer' }),
            save({ scope, revision, kind, key }, data) {
              write.run(task, scope, revision, kind, key, JSON.stringify(data));
            },
          });
          checkActive(root);
          db.exec('COMMIT');
          return result;
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
      } finally {
        db.close();
      }
    },
    reviewed(workspace: string, task: string, revision: string) {
      const db = open(root, false);
      try {
        if (!hasTable(db, 'trial_records')) return false;
        return !!db.prepare(`SELECT 1 FROM trial_records r JOIN tasks t ON t.id=r.task
          WHERE t.workspace=? AND r.task=? AND r.kind='answer' AND json_extract(r.data,'$.contentRevision')=? LIMIT 1`)
        .get(workspace, task, revision);
      } finally {
        db.close();
      }
    },
  };
}
