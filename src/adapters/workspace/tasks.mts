import { classifyStep } from '../../investigation/advance.mjs';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { advance, canonical, Problem, type History, type Observation, type Task, type validate } from '../../investigation/item.mjs';
import type { Prepared } from '../knowledge.mjs';
import { hydrateScan, scanCheckpoint, scanWork, startScan, type ScanPlan } from './scan-store.mjs';
import type { ScopedRead } from '../../app/production/io.mjs';
import { revisions, type Candidate } from '../../knowledge/reconstruction/revisions.mjs';
import { formalEditKey, formalEdits, submissionDependencies, type WriteBatch, type WriteGroupReceipt, type WriteGuard,
  type WriteReceipt, type WriteStore } from '../../app/production/write-store.mjs';
import { superseded, type CarryResult } from '../../app/production/working-memory.mjs';
import { proposed, settled, type DomainResult, type Proposal } from '../../app/production/domain-proposals.mjs';
import { retired } from './registration.mjs';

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

/** The stop mark is set while this database is locked. Whoever began earlier and saves later finds it here. */
function transaction<T>(root: string, db: DatabaseSync, write: () => T): T {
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
    if (retired(root)) throw new Problem('stale_input', '此工作区已迁移，写端已停用');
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
  if (!file && retired(root)) throw new Problem('stale_input', '此工作区已迁移，写端已停用');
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

function taskRow(db: DatabaseSync, workspace: string, id: string, ownerOnly = false) {
  const row = db.prepare(ownerOnly ? 'SELECT workspace FROM tasks WHERE id=?' : 'SELECT workspace, data FROM tasks WHERE id=?').get(id);
  if (!row) throw new Problem('invalid_arguments', '任务不存在');
  if (row.workspace !== workspace) throw new Problem('out_of_scope', '任务属于另一工作区');
  return row;
}

function get(db: DatabaseSync, workspace: string, id: string, item?: string, stored?: Task, headOnly = false,
    scopedRead?: ScopedRead): History {
  const row = taskRow(db, workspace, id, !!stored);
  const task: Task = stored ? { ...stored } : JSON.parse(row.data as string);
  const ready = !stored && scanCheckpoint(db, id)?.phase === 'ready';
  const work = ready && item && (headOnly || item !== task.item) ? scanWork(db, id, item) : undefined;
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
  if (headOnly && work) task.scan = { items: [work], inventory: [], facts: [], locations: [], ranges: [] };
  else if (ready) hydrateScan(db, task, work, observations, scopedRead);
  const submissions = headOnly ? [] : db.prepare('SELECT revision, raw, dependencies FROM submissions WHERE ' + filter + ' ORDER BY rowid').all(...params)
    .map(row => ({
      revision: row.revision as number | null, raw: row.raw as string,
      dependencies: JSON.parse(row.dependencies as string),
    }));
  const revisions = multi ? Object.fromEntries(db.prepare(
    'SELECT item, max(revision) AS revision FROM submissions WHERE ' + (headOnly ? filter : 'task=?') +
    ' AND revision IS NOT NULL GROUP BY item',
  ).all(...(headOnly ? params : [id])).map(row => [row.item, row.revision])) : {};
  const hasPrepares = !headOnly && db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='preparations'").get();
  const prepared = hasPrepares && db.prepare('SELECT data FROM preparations WHERE task=? ORDER BY rowid DESC LIMIT 1').get(id);
  return { task, observations, submissions, revisions,
    prepared: prepared ? JSON.parse(prepared.data as string) : undefined };
}

export function savePreparation(root: string, observed: History | History[], prepared: Prepared) {
  const histories = [observed].flat();
  const { task } = histories[0]!;
  const steps = histories.map(row => advance(row).next);
  const db = open(root, true)!;
  try {
    transaction(root, db, () => {
      for (const [index, history] of histories.entries()) {
        const current = get(db, task.workspace, task.task, history.task.item, history.task);
        const expected = steps[index]!;
        if (canonical(current.revisions) !== canonical(history.revisions) ||
          advance({ ...current, submissions: [] }).next.input !== expected.input ||
          current.submissions.filter(row => row.revision === null).length !== history.submissions.filter(row => row.revision === null).length) {
          throw new Problem('stale_input', '准备期间工作项或证据已更新');
        }
      }
      db.exec('CREATE TABLE IF NOT EXISTS preparations (task TEXT NOT NULL REFERENCES tasks(id), key TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(task,key))');
      db.prepare('INSERT OR REPLACE INTO preparations VALUES (?,?,?)').run(task.task, prepared.key, JSON.stringify(prepared));
    });
  } finally {
    db.close();
  }
}

export function createTask(root: string, task: Task, plan?: ScanPlan) {
  const db = open(root, true, true)!;
  try {
    transaction(root, db, () => {
      const owner = db.prepare('SELECT workspace FROM tasks LIMIT 1').get();
      if (owner && owner.workspace !== task.workspace) throw new Problem('out_of_scope', '任务库属于另一工作区');
      db.prepare('INSERT INTO tasks VALUES (?,?,?)').run(task.task, task.workspace, JSON.stringify(task));
      if (plan) startScan(db, task, plan);
    });
  } finally {
    db.close();
  }
}

export function histories(root: string, workspace: string, id?: string, item?: string, allItems = false,
    scopedRead?: ScopedRead) {
  function read(write: boolean) {
    const db = open(root, write);
    if (!db) return [];
    try {
      db.exec('BEGIN');
      if (empty(db)) return [];
      const ids = id ? [id] : db.prepare('SELECT id FROM tasks WHERE workspace=? ORDER BY rowid').all(workspace)
        .map(row => row.id as string);
      const result = ids.map(id => get(db, workspace, id, item, undefined, false, scopedRead));
      if (allItems && hasItems(db)) {
        for (const history of [...result]) {
          const list = db.prepare(`SELECT item FROM (
            SELECT item FROM submissions WHERE task=? UNION SELECT item FROM observations WHERE task=?
          ) WHERE item<>? ORDER BY item`).all(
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

/** Read task identity and original observations without assembling any work or scan. */
export function recordedTask<T>(root: string, workspace: string, id: string,
    read: (task: Task, observations: Iterable<{ item: string; observation: Observation }>) => T): T | undefined {
  function access(recover: boolean) {
    const db = open(root, recover);
    if (!db) return;
    try {
      db.exec('BEGIN');
      if (empty(db)) return;
      const row = db.prepare("SELECT json_remove(data, '$.scan', '$.incremental') AS data FROM tasks WHERE id=? AND workspace=?")
        .get(id, workspace);
      if (!row) return;
      const task = JSON.parse(row.data as string) as Task;
      if (task.task !== id || task.workspace !== workspace) return;
      const checkpoint = scanCheckpoint(db, id);
      if (checkpoint && checkpoint.phase !== 'ready') return;
      function* observations(db: DatabaseSync) {
        if (checkpoint?.phase !== 'ready' || !hasItems(db)) return;
        const entries = db.prepare(`SELECT o.item, o.data FROM observations o WHERE o.task=? AND (o.item=? OR
          EXISTS (SELECT 1 FROM scan_work w WHERE w.task=o.task AND w.item=o.item))`);
        for (const row of entries.iterate(id, task.item)) {
          yield { item: row.item as string, observation: JSON.parse(row.data as string) as Observation };
        }
      }
      return read(task, observations(db));
    } finally {
      db.close();
    }
  }
  try {
    return access(false);
  } catch (error) {
    if ((error as { errcode?: number }).errcode !== 776) throw error;
    return access(true);
  }
}

export function taskIds(root: string, workspace: string, id?: string) {
  function read(recover: boolean) {
    const db = open(root, recover);
    if (!db) return [];
    try {
      if (empty(db)) return [];
      const partitioned = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='scan_chunks'").get();
      const large = partitioned ? `EXISTS (SELECT 1 FROM scan_chunks c WHERE c.task=t.id
        GROUP BY c.task HAVING sum(length(CAST(c.data AS BLOB))) > ${16 * 1024 * 1024})` : '0';
      return db.prepare(`SELECT id, ${large} AS large FROM tasks t WHERE workspace=?${id ? ' AND id=?' : ''} ORDER BY rowid`)
        .all(...(id ? [workspace, id] : [workspace])).map(row => ({ id: row.id as string, large: !!row.large }));
    } finally {
      db.close();
    }
  }
  try {
    return read(false);
  } catch (error) {
    if ((error as { errcode?: number }).errcode !== 776) throw error;
    return read(true);
  }
}

export function record(root: string, task: Task, observation: Observation) {
  const db = open(root, true)!;
  try {
    return transaction(root, db, () => {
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
  root: string, task: Task, raw: string, proposal: ReturnType<typeof validate>, gaps: string[],
) {
  const db = open(root, true)!;
  try {
    return transaction(root, db, () => {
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
      const dependencies = submissionDependencies(history, proposal.localDependencies);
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

function writeReceipt(db: DatabaseSync, task: string, request: string): WriteReceipt | undefined {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='write_receipts'").get()) return undefined;
  const row = db.prepare('SELECT data FROM write_receipts WHERE task=? AND request=?').get(task, request);
  return row && JSON.parse(row.data as string) as WriteReceipt;
}

function writeReceipts(db: DatabaseSync, task: string): WriteReceipt[] {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='write_receipts'").get()) return [];
  return db.prepare('SELECT data FROM write_receipts WHERE task=? ORDER BY rowid').all(task).map(row => JSON.parse(row.data as string) as WriteReceipt);
}

export function readWrite(root: string, workspace: string, task: string, request: string) {
  return fromReceipts(root, workspace, task, db => writeReceipt(db, task, request));
}

export function listWrites(root: string, workspace: string, task: string) {
  return fromReceipts(root, workspace, task, db => {
    const chain = new Set<string>();
    const read = db.prepare(`SELECT json_extract(data, '$.incremental.previous') AS previous,
      (SELECT json_group_array(json_extract(value, '$.id')) FROM json_each(data, '$.sources')) AS sources FROM tasks WHERE id=? AND workspace=?`);
    let registered: Set<string> | undefined;
    for (let id: string | null | undefined = task; id && !chain.has(id);) {
      const row = read.get(id, workspace);
      const sources = JSON.parse(row?.sources as string ?? '[]') as string[];
      registered ??= new Set(sources);
      // What an earlier task noted about a source that is no longer registered stays there.
      if (!sources.every(source => registered!.has(source))) break;
      chain.add(id);
      id = row?.previous as string | null | undefined;
    }
    return [...chain].map(id => ({ task: id, receipts: writeReceipts(db, id) }));
  }) ?? [];
}

function fromReceipts<T>(root: string, workspace: string, task: string, select: (db: DatabaseSync) => T) {
  function read(recovery: boolean) {
    const db = open(root, recovery);
    if (!db) return undefined;
    try {
      db.exec('BEGIN');
      if (empty(db)) return undefined;
      taskRow(db, workspace, task, true);
      return select(db);
    } finally {
      db.close();
    }
  }
  try {
    return read(false);
  } catch (error) {
    if ((error as { errcode?: number }).errcode !== 776) throw error;
    return read(true);
  }
}

export function commitWrite(root: string, batch: WriteBatch): ReturnType<WriteStore['commit']> {
  const { workspace, task, request, at, input, scope, frame, access } = batch;
  const db = open(root, true);
  if (!db) throw new Problem('invalid_arguments', '任务不存在');
  try {
    return transaction(root, db, () => {
      taskRow(db, workspace, task, true);
      const existing = writeReceipt(db, task, request);
      if (existing) {
        if (existing.scope !== scope) {
          throw new Problem('out_of_scope', '编写回执超出当前授权范围');
        }
        if (existing.input !== input || existing.at !== at) throw new Problem('invalid_arguments', '请求号已经用于不同内容');
        return { receipt: existing, replay: true };
      }
      const checkpoint = scanCheckpoint(db, task);
      if (checkpoint && checkpoint.phase !== 'ready') throw new Problem('stale_input', '来源清点尚未完成');
      const latest = new Map<string, WriteGuard>();
      function current(item: string) {
        const known = latest.get(item);
        if (known) return known;
        const row = get(db!, workspace, task, item, undefined, true);
        const { next } = advance({ ...row, submissions: [] });
        const step = { item, input: next.input, revision: row.revisions?.[item] ?? 0 };
        latest.set(item, step);
        return step;
      }
      function changed(expected: WriteGuard, now: WriteGuard) {
        return expected.input !== now.input || expected.revision !== now.revision;
      }
      const groups = new Map<string, WriteGroupReceipt>();
      // Two sessions may answer the same open question. The later one has to look again.
      const replaced = batch.groups.some(group => group.carries?.some(row => row.carry?.replaces)) ? superseded(writeReceipts(db, task)) : new Set<string>();
      function carried(rows: CarryResult[] | undefined, accepted: boolean) {
        return rows && { carries: rows.map((row): CarryResult => {
          if (row.status !== 'recorded') return row;
          const { id, group, carry } = row;
          if (!accepted) return { id, group, status: 'blocked', reason: '同组判断未保存' };
          if (carry?.replaces && replaced.has(carry.replaces)) return { id, group, status: 'stale_input', reason: '所接续的问题已有更新，请重新查看 /working' };
          if (carry?.replaces) replaced.add(carry.replaces);
          return row;
        }) };
      }
      const proposals = batch.groups.some(group => group.domain) ? proposed(writeReceipts(db, task)) : new Map<string, Proposal>();
      function judged(rows: DomainResult[] | undefined, accepted: boolean) {
        if (accepted) for (const { status, proposal } of rows ?? []) if (status === 'recorded' && proposal) proposals.set(proposal.statement.id, proposal);
        return rows && { domain: accepted ? rows : rows.map((row): DomainResult =>
          settled(row) ? { id: row.id, group: row.group, status: 'blocked', reason: '同组判断未保存' } : row) };
      }
      const complete = new Set<string>();
      const insert = db.prepare('INSERT INTO submissions VALUES (?,?,?,?,?,?)');
      const edits = formalEdits(batch.baseline ?? []);
      const competingEdit = db.prepare(`
        SELECT DISTINCT json_extract(pending.value, '$.item') AS item, accepted.item AS other
        FROM json_each(?) AS pending
        JOIN submissions AS accepted ON accepted.task=? AND accepted.revision IS NOT NULL
          AND accepted.item<>json_extract(pending.value, '$.item')
        WHERE EXISTS (
          SELECT 1 FROM json_each(accepted.raw, '$.recordEdits') AS prior
          WHERE json_extract(prior.value, '$.record')=json_extract(pending.value, '$.record')
            AND json_extract(prior.value, '$.collection')=json_extract(pending.value, '$.collection')
            AND json_extract(prior.value, '$.member') IS json_extract(pending.value, '$.member')
        ) OR (json_extract(pending.value, '$.collection')='claims' AND EXISTS (
          SELECT 1 FROM json_each(accepted.raw, '$.claims') AS rule
          CROSS JOIN json_each(rule.value, '$.detail.branches') AS branch
          WHERE json_extract(rule.value, '$.form')='rule'
            AND json_extract(branch.value, '$.replaces')=json_extract(pending.value, '$.member')
        ))
      `);
      const accepted = db.prepare('SELECT revision, raw FROM submissions WHERE task=? AND item=? AND revision IS NOT NULL ORDER BY rowid');
      function conflictingItem(group: WriteBatch['groups'][number]) {
        const pending = group.submissions.flatMap(({ item, raw }) =>
          edits(JSON.parse(raw) as Candidate).map(edit => ({ ...edit, item })));
        if (!pending.length) return undefined;
        // Historical rows locate a possible owner. Only that item's effective candidate can still hold the member.
        const live = new Map<string, Set<string>>();
        for (const match of competingEdit.all(JSON.stringify(pending), task)) {
          const other = String(match.other);
          let keys = live.get(other);
          if (!keys) {
            const rows = accepted.all(task, other).map(row => ({ revision: Number(row.revision), raw: String(row.raw) }));
            const sameGroup = group.submissions.find(submission => submission.item === other);
            if (sameGroup) rows.push({ revision: sameGroup.proposal.revision + 1, raw: sameGroup.raw });
            keys = new Set(edits(revisions(rows).current).map(formalEditKey));
            live.set(other, keys);
          }
          if (pending.some(edit => edit.item === match.item && keys.has(formalEditKey(edit)))) return match.item;
        }
      }
      for (const group of batch.groups) {
        const { id, items } = group;
        if (groups.has(id)) throw new Problem('invalid_arguments', '编写组号重复');
        const steps: WriteGuard[] = [];
        const aside = { ...carried(group.carries, false), ...judged(group.domain, false) };
        if (items.some(item => item.status !== 'saved' && item.status !== 'unchanged') || group.domain?.some(row => !settled(row))) {
          groups.set(id, { id, items, steps, gaps: group.gaps, ...aside });
          continue;
        }
        if (group.requires?.some(parent => !complete.has(parent))) {
          groups.set(id, { id, items: items.map(item => ({ ...item, ref: undefined, status: 'blocked',
            reason: '前序变更未保存' })), steps, ...aside });
          continue;
        }
        const overtaken = group.domain?.find(({ status, proposal }) => status === 'recorded' && proposal && proposals.get(proposal.statement.id)?.digest !== proposal.seen);
        if (overtaken) {
          groups.set(id, { id, steps, ...carried(group.carries, false), items: items.map(item => ({ ...item, ref: undefined, status: 'blocked', reason: '同组的领域判断已过期' })),
            domain: group.domain!.map(row => ({ id: row.id, group: id, status: row === overtaken ? 'stale_input' : 'blocked',
              reason: row === overtaken ? '另一会话刚写了同一判断，请从 review --section /domain 重新取得' : '同组的其他判断已过期' })) });
          continue;
        }
        const stale = group.guards.map(expected => ({ expected, current: current(expected.item) }))
          .filter(pair => changed(pair.expected, pair.current));
        if (stale.length) {
          const changed = new Set(stale.map(pair => pair.expected.item));
          const named = items.some(item => item.item !== undefined && changed.has(item.item));
          groups.set(id, { id, steps, stale, ...aside, items: items.map((item, index) => {
            const affected = named ? !!item.item && changed.has(item.item) : index === 0;
            return { ...item, ref: undefined, status: affected ? 'stale_input' : 'blocked',
              reason: affected ? '工作项的材料或修订已变化' : '同组的其他变更已过期' };
          }) });
          continue;
        }
        const conflict = conflictingItem(group);
        if (conflict) {
          groups.set(id, { id, steps, ...aside, items: items.map(item => ({ ...item, ref: undefined,
            status: item.item === conflict ? 'stale_input' : 'blocked',
            reason: item.item === conflict ? '正式维护位置已变化，请按当前授权核对评审' : '同组的其他变更已过期',
          })) });
          continue;
        }
        const byItem = new Map(group.guards.map(guard => [guard.item, guard]));
        const submitted = new Set<string>();
        for (const { item, raw, proposal, dependencies } of group.submissions) {
          const guard = byItem.get(item);
          if (!guard || guard.input !== proposal.input || guard.revision !== proposal.revision || submitted.has(item)) {
            throw new Problem('invalid_arguments', '编写组的提交与已核工作项不一致');
          }
          submitted.add(item);
          const step = { ...guard, revision: guard.revision + 1 };
          insert.run(task, item, proposal.key, step.revision, raw, JSON.stringify(dependencies));
          steps.push(step);
          latest.set(item, step);
        }
        groups.set(id, { id, items, steps, gaps: group.gaps, ...carried(group.carries, true), ...judged(group.domain, true) });
        complete.add(id);
      }
      const receipt = { request, at, input, scope, frame, access,
        groups: [...groups.values()], observed: [...latest.values()] };
      db.exec(`CREATE TABLE IF NOT EXISTS write_receipts (
        task TEXT NOT NULL REFERENCES tasks(id), request TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(task,request)
      )`);
      const data = JSON.stringify(receipt);
      db.prepare('INSERT INTO write_receipts VALUES (?,?,?)').run(task, request, data);
      return { receipt: JSON.parse(data) as WriteReceipt, replay: false };
    });
  } finally {
    db.close();
  }
}
