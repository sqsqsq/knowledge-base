import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Problem } from '../../shared/values.mjs';
import type { Observation, SourceVersion, Task } from '../../investigation/item.mjs';
import type { Scan, Work } from '../../knowledge/inventory.mjs';
import { matchesLocalUse, matchesUse } from '../../knowledge/reconstruction/source-survey.mjs';
import { relativePath, type Member, type SourceReceipt } from '../../ports/source.mjs';
import { unreadKey, type Checkpoint, type ScanPlan, type Chunk, type Links, type ReviewField, type ReviewRows, type ScanParts, type ScopedRead, type KeyCursor, type KeyMember } from '../../app/production/io.mjs';
export type { Checkpoint, ScanPlan, Chunk, Links } from '../../app/production/io.mjs';
import { memberPath, sourceSnapshot } from '../sources/material.mjs';
import { retired } from './registration.mjs';

export const scanTables = ['scan_plans', 'scan_members', 'scan_chunks', 'scan_links', 'scan_work', 'scan_refs', 'scan_link_refs',
  'scan_source_pages', 'scan_comparison_work', 'scan_keys', 'scan_key_pages'];
const comparisonSchema = 'CREATE TABLE IF NOT EXISTS scan_comparison_work (task TEXT NOT NULL REFERENCES scan_plans(task), ' +
  'ordinal INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(task, ordinal))';
// A lookup aid derived from the fixed originals. It can be dropped and is rebuilt when a review next needs it.
const keySchema = 'CREATE TABLE IF NOT EXISTS scan_keys (task TEXT NOT NULL REFERENCES scan_plans(task), key TEXT NOT NULL, ' +
  'source INTEGER NOT NULL, member INTEGER NOT NULL, lines TEXT NOT NULL, PRIMARY KEY(task, key, source, member)) WITHOUT ROWID;\n' +
  'CREATE TABLE IF NOT EXISTS scan_key_pages (task TEXT PRIMARY KEY REFERENCES scan_plans(task), source INTEGER NOT NULL, ' +
  'cursor INTEGER NOT NULL)';
const scopedMembers = "FROM json_each(?) s CROSS JOIN scan_members m " +
  "ON m.task=? AND m.source=json_extract(s.value, '$.source') AND m.path=json_extract(s.value, '$.path')";
const schema = [
  'CREATE TABLE IF NOT EXISTS scan_plans (task TEXT PRIMARY KEY REFERENCES tasks(id), phase TEXT NOT NULL, ' +
    'source INTEGER NOT NULL, cursor INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 0, data TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS scan_members (task TEXT NOT NULL REFERENCES scan_plans(task), source INTEGER NOT NULL, ' +
    'ordinal INTEGER NOT NULL, path TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(task, source, ordinal), UNIQUE(task, source, path))',
  'CREATE TABLE IF NOT EXISTS scan_source_pages (task TEXT NOT NULL REFERENCES scan_plans(task), source INTEGER NOT NULL, ' +
    'cursor INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(task, source, cursor))',
  'CREATE TABLE IF NOT EXISTS scan_chunks (task TEXT NOT NULL REFERENCES scan_plans(task), source INTEGER NOT NULL, ' +
    'ordinal INTEGER NOT NULL, members INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(task, source, ordinal))',
  'CREATE TABLE IF NOT EXISTS scan_links (task TEXT NOT NULL REFERENCES scan_plans(task), ordinal INTEGER NOT NULL, ' +
    'data TEXT NOT NULL, PRIMARY KEY(task, ordinal))',
  'CREATE TABLE IF NOT EXISTS scan_work (task TEXT NOT NULL REFERENCES scan_plans(task), ordinal INTEGER NOT NULL, ' +
    'item TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(task, ordinal), UNIQUE(task,item))',
  'CREATE TABLE IF NOT EXISTS scan_refs (task TEXT NOT NULL REFERENCES scan_plans(task), ref TEXT NOT NULL, ' +
    'source INTEGER NOT NULL, ordinal INTEGER NOT NULL, PRIMARY KEY(task, ref, source, ordinal))',
  'CREATE TABLE IF NOT EXISTS scan_link_refs (task TEXT NOT NULL REFERENCES scan_plans(task), ref TEXT NOT NULL, ' +
    'ordinal INTEGER NOT NULL, PRIMARY KEY(task, ref, ordinal))',
  comparisonSchema,
].join(';\n');

export function startScan(db: DatabaseSync, task: Task, plan: ScanPlan) {
  db.exec(schema);
  db.prepare("INSERT INTO scan_plans (task, phase, source, cursor, data) VALUES (?, 'listing', 0, 0, ?)").run(task.task, JSON.stringify(plan));
}

export function scanCheckpoint(db: DatabaseSync, id: string) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='scan_plans'").get()) return;
  return db.prepare('SELECT phase, source, cursor, revision, data FROM scan_plans WHERE task=?').get(id) as
    (Checkpoint & { data: string; revision: number }) | undefined;
}

function progress(db: DatabaseSync, id: string, state: NonNullable<ReturnType<typeof scanCheckpoint>>) {
  const chunks = db.prepare('SELECT coalesce(sum(members), 0) AS scanned, count(*) AS batches FROM scan_chunks WHERE task=?')
    .get(id)!;
  return { phase: state.phase, source: state.source, cursor: state.cursor, revision: state.revision,
    listed: Number(db.prepare('SELECT count(*) AS n FROM scan_members WHERE task=?').get(id)!.n),
    scanned: Number(chunks.scanned), batches: Number(chunks.batches) };
}

function find(db: DatabaseSync, workspace: string, id: string) {
  const raw = db.prepare('SELECT workspace, data FROM tasks WHERE id=?').get(id);
  if (!raw || raw.workspace !== workspace) throw new Problem('out_of_scope', '任务不在当前工作区');
  const task: Task = JSON.parse(raw.data as string);
  if (task.workspace !== workspace || task.task !== id) throw new Problem('out_of_scope', '任务身份不一致');
  return task;
}

function viewRevision(db: DatabaseSync, id: string, revision: number) {
  return [revision,
    db.prepare('SELECT item,id FROM observations WHERE task=? ORDER BY item,id').all(id),
    db.prepare('SELECT item,key,revision FROM submissions WHERE task=? ORDER BY item,key').all(id)];
}


function sourcePages(db: DatabaseSync, id: string, source: number) {
  return db.prepare('SELECT data FROM scan_source_pages WHERE task=? AND source=? ORDER BY cursor')
    .all(id, source).map(row => JSON.parse(row.data as string) as SourceReceipt);
}

function sourceLimits(db: DatabaseSync, id: string, index: number, fixed: SourceVersion) {
  return fixed.managed ? [...new Set([...fixed.limits ?? [], ...sourcePages(db, id, index).flatMap(page => page.limits)])] :
    [...fixed.limits ?? []];
}

function memberRows(db: DatabaseSync, id: string, source: number, fixed: SourceVersion) {
  const result: SourceVersion = { ...fixed, files: Object.create(null), skipped: Object.create(null),
    limits: sourceLimits(db, id, source, fixed) };
  const sql = 'SELECT data FROM scan_members WHERE task=? AND source=? ORDER BY ordinal';
  for (const row of db.prepare(sql).iterate(id, source)) addMember(result, JSON.parse(row.data as string));
  return result;
}

function addMember(source: SourceVersion, member: Member) {
  const files = source.files ??= Object.create(null);
  files[member.path] = member.key;
  if (member.remote) (source.members ??= Object.create(null))[member.path] = member.remote;
  if (member.skipped) {
    (source.skipped ??= Object.create(null))[member.path] = member.skipped;
    (source.limits ??= []).push(source.id + ' ' + member.path + ' ' + member.skipped);
  }
}

function fileScan(chunk: Chunk, requested: { source?: string; path?: string }) {
  const sameFile = (value: { source?: string; path?: string }) =>
    value.source === requested.source && value.path === requested.path;
  const range = chunk.ranges.find(sameFile);
  if (!range) return;
  return { ranges: [range], items: [], locations: chunk.locations.filter(sameFile),
    inventory: chunk.inventory.filter(sameFile), facts: chunk.facts.filter(sameFile) };
}

function scopedScan(db: DatabaseSync, task: Task, work: Work, observations: Observation[], read?: ScopedRead) {
  const evidence = new Set(work.evidence);
  const rows = new Set(work.rows);
  const refs = JSON.stringify([...evidence, ...rows]);
  const scan: Scan = { inventory: [], facts: [], locations: [], ranges: [], items: [work] };
  const inScope = (item: { evidence: string[] }) => item.evidence.some(ref => evidence.has(ref));
  const sql = 'SELECT DISTINCT c.source, c.ordinal, c.data FROM scan_refs AS r ' +
    'JOIN scan_chunks AS c ON c.task=r.task AND c.source=r.source AND c.ordinal=r.ordinal ' +
    'WHERE r.task=? AND r.ref IN (SELECT value FROM json_each(?)) ORDER BY c.source,c.ordinal';
  const chunks = db.prepare(sql);
  const manual = read?.evidence ? observations.find(ref => ref.id === read.evidence) : undefined;
  for (const row of chunks.iterate(task.task, refs)) {
    const chunk: Chunk = JSON.parse(row.data as string);
    if (read && !read.scan) {
      const requested = read.evidence ? manual ?? chunk.locations.find(ref => ref.id === read.evidence) : read;
      if (requested) read.scan = fileScan(chunk, requested);
    }
    scan.inventory.push(...chunk.inventory.filter(value => rows.has(value.id) || value.kind === 'gap' && inScope(value)));
    scan.locations.push(...chunk.locations.filter(value => evidence.has(value.id)));
    const local = chunk.localObservations?.filter(inScope);
    if (local?.length) (scan.localObservations ??= []).push(...local);
    scan.facts.push(...chunk.facts.filter(inScope));
    scan.ranges.push(...chunk.ranges);
  }
  if (read) read.scan ??= null;
  const visible = new Set([...scan.locations, ...scan.inventory].map(value => value.source + '/' + value.path));
  if (work.investigation) visible.add(work.investigation.source + '/' + work.investigation.path);
  scan.ranges = scan.ranges.filter(value => visible.has(value.source + '/' + value.path));
  const byId = new Map(scan.inventory.map(row => [row.id, row]));
  const related = 'SELECT DISTINCT l.ordinal, l.data FROM scan_link_refs AS r JOIN scan_links AS l ' +
    'ON l.task=r.task AND l.ordinal=r.ordinal WHERE r.task=? AND r.ref IN (SELECT value FROM json_each(?)) ORDER BY l.ordinal';
  for (const item of db.prepare(related).iterate(task.task, refs)) {
    const links: Omit<Links, 'items'> = JSON.parse(item.data as string);
    for (const link of links.matches) {
      const row = byId.get(link.id);
      if (row) row.matches = link.matches;
    }
    scan.inventory.push(...links.extra.filter(inScope));
  }
  if (task.sources.some(source => source.managed)) {
    const linked = new Set(scan.inventory.filter(row => row.kind === 'gap').flatMap(row =>
      row.evidence.filter(id => !evidence.has(id))));
    if (linked.size) for (const row of chunks.iterate(task.task, JSON.stringify([...linked]))) {
      const chunk = JSON.parse(row.data as string) as Chunk;
      scan.locations.push(...chunk.locations.filter(ref => linked.has(ref.id)));
    }
  }
  const paths = new Map<string, Set<string>>();
  for (const ref of [...scan.locations, ...observations]) {
    if (!ref.path) continue;
    const members = paths.get(ref.source) ?? new Set();
    members.add(ref.path);
    paths.set(ref.source, members);
  }
  if (work.investigation) {
    const { source, path } = work.investigation;
    const members = paths.get(source) ?? new Set<string>();
    members.add(path);
    paths.set(source, members);
  }
  const hasQuery = observations.some(item => item.query);
  task.sources = task.sources.map((source, index) => {
    if (hasQuery && source.kind === 'directory' && !source.selection) {
      // This explicit lookup depends on the directory membership, even when its result was empty.
      return memberRows(db, task.task, index, source);
    }
    const memberSql = 'SELECT data FROM scan_members WHERE task=? AND source=? AND path IN (SELECT value FROM json_each(?))';
    const scoped = { ...source, files: Object.create(null), skipped: Object.create(null), limits: sourceLimits(db, task.task, index, source) };
    for (const row of db.prepare(memberSql).iterate(task.task, index, JSON.stringify([...paths.get(source.id) ?? []]))) {
      addMember(scoped, JSON.parse(row.data as string));
    }
    return scoped;
  });
  task.scan = scan;
}

export function scanWork(db: DatabaseSync, id: string, item: string) {
  const row = db.prepare('SELECT data FROM scan_work WHERE task=? AND item=?').get(id, item);
  return row ? JSON.parse(row.data as string) as Work : undefined;
}

function collected(db: DatabaseSync, id: string) {
  const scan: Scan = { inventory: [], facts: [], locations: [], ranges: [], items: [] };
  const reused: string[] = [];
  for (const row of db.prepare('SELECT data FROM scan_chunks WHERE task=? ORDER BY source, ordinal').iterate(id)) {
    const chunk: Chunk = JSON.parse(row.data as string);
    for (const value of chunk.inventory) scan.inventory.push(value);
    for (const value of chunk.facts) scan.facts.push(value);
    for (const value of chunk.locations) scan.locations.push(value);
    if (chunk.localObservations?.length) (scan.localObservations ??= []).push(...chunk.localObservations);
    for (const value of chunk.ranges) scan.ranges.push(value);
    for (const path of chunk.reused) reused.push(path);
  }
  return { scan, reused };
}

export function hydrateScan(db: DatabaseSync, task: Task, work?: Work, observations: Observation[] = [], read?: ScopedRead) {
  if (work) return scopedScan(db, task, work, observations, read);
  const { scan } = collected(db, task.task);
  const members = new Map(scan.inventory.map(row => [row.id, row]));
  for (const row of db.prepare('SELECT data FROM scan_links WHERE task=? ORDER BY ordinal').iterate(task.task)) {
    const links: Omit<Links, 'items'> = JSON.parse(row.data as string);
    for (const link of links.matches) {
      const target = members.get(link.id);
      if (!target) throw new Error('Missing linked scan row');
      target.matches = link.matches;
    }
    scan.inventory.push(...links.extra);
    if (links.transfers?.length) (scan.transfers ??= []).push(...links.transfers);
  }
  for (const row of db.prepare('SELECT data FROM scan_work WHERE task=? ORDER BY ordinal').iterate(task.task)) {
    scan.items.push(JSON.parse(row.data as string));
  }
  task.sources = task.sources.map((source, index) => memberRows(db, task.task, index, source));
  task.scan = scan;
}

export function openScan(root: string, workspace: string, id: string) {
  const path = join(root, '.kb', 'tasks.sqlite');
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) throw new Problem('out_of_scope', '未取得当前工作区的任务库');
  function use<T>(write: boolean, read: (db: DatabaseSync) => T, recovery = false): T {
    if (retired(root)) throw new Problem('stale_input', '原工作区已停用，请在新根接续清点');
    const db = new DatabaseSync(path, { readOnly: !write && !recovery });
    try {
      db.exec('PRAGMA busy_timeout=5000');
      db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
      const result = read(db);
      if (write && retired(root)) throw new Problem('stale_input', '原工作区已停用，请在新根接续清点');
      db.exec('COMMIT');
      return result;
    } catch (error) {
      if (write || recovery || (error as { errcode?: number }).errcode !== 776) throw error;
    } finally {
      db.close();
    }
    return use(false, read, true);
  }
  function step<T>(expected: Checkpoint, next: Checkpoint, write: (db: DatabaseSync, task: Task) => T) {
    return use(true, db => {
      const task = find(db, workspace, id);
      const changed = db.prepare(
        'UPDATE scan_plans SET phase=?, source=?, cursor=?, revision=revision+1 WHERE task=? AND phase=? AND source=? AND cursor=?',
      ).run(next.phase, next.source, next.cursor, id, expected.phase, expected.source, expected.cursor);
      if (!changed.changes) throw new Problem('stale_input', '清点检查点已被另一进程推进，请重新接续');
      return write(db, task);
    });
  }
  function writeMembers(db: DatabaseSync, state: Checkpoint, members: Member[], receipt?: SourceReceipt) {
    if (receipt) db.prepare('INSERT INTO scan_source_pages VALUES (?,?,?,?)').run(id, state.source, state.cursor, JSON.stringify(receipt));
    const insert = db.prepare('INSERT INTO scan_members VALUES (?,?,?,?,?)');
    for (const [i, member] of members.entries()) {
      insert.run(id, state.source, state.cursor + i + 1, member.path, JSON.stringify(member));
    }
  }
  return {
    pending() {
      return use(false, db => {
        const state = scanCheckpoint(db, id);
        return state && state.phase !== 'ready' ? { task: find(db, workspace, id), state, plan: JSON.parse(state.data) as ScanPlan } : undefined;
      });
    },
    state() {
      return use(false, db => {
        const task = find(db, workspace, id);
        const state = scanCheckpoint(db, id);
        if (!state) throw new Problem('invalid_arguments', '没有可恢复的清点计划');
        return { task, state, plan: JSON.parse(state.data) as ScanPlan };
      });
    },
    progress() {
      return use(false, db => {
        find(db, workspace, id);
        return progress(db, id, scanCheckpoint(db, id)!);
      });
    },
    readySummary() {
      return use(false, db => {
        const state = scanCheckpoint(db, id);
        if (state?.phase !== 'ready') return;
        const task = find(db, workspace, id);
        const item = db.prepare('SELECT item FROM scan_work WHERE task=? ORDER BY ordinal LIMIT 1').get(id)?.item as string | undefined;
        const itemCount = Number(db.prepare('SELECT count(*) AS n FROM scan_work WHERE task=?').get(id)!.n);
        return { task, progress: progress(db, id, state), item, itemCount };
      });
    },
    manifest(source: number, fixed: SourceVersion) {
      return use(false, db => memberRows(db, id, source, fixed));
    },
    members({ source, cursor }: Checkpoint, limit: number) {
      return use(false, db => db.prepare(
        'SELECT data FROM scan_members WHERE task=? AND source=? AND ordinal>? ORDER BY ordinal LIMIT ?',
      ).all(id, source, cursor, limit).map(row => JSON.parse(row.data as string) as Member));
    },
    last({ source, cursor }: Checkpoint) {
      return use(false, db => db.prepare('SELECT path FROM scan_members WHERE task=? AND source=? AND ordinal=?')
        .get(id, source, cursor)?.path as string | undefined);
    },
    sourcePage(state: Checkpoint) {
      return use(false, db => sourcePages(db, id, state.source).at(-1));
    },
    append(state: Checkpoint, members: Member[], receipt?: SourceReceipt) {
      const next = { ...state, cursor: state.cursor + members.length };
      step(state, next, db => writeMembers(db, state, members, receipt));
      return next;
    },
    seal(state: Checkpoint, next: Checkpoint, missing: Member[], receipt?: SourceReceipt) {
      step(state, next, db => writeMembers(db, state, missing, receipt));
    },
    advance(state: Checkpoint, next: Checkpoint) {
      step(state, next, () => {});
    },
    include(source: SourceVersion, path: string) {
      use(false, db => {
        const task = find(db, workspace, id);
        const ordinal = task.sources.findIndex(row => row.id === source.id);
        const member = memberPath(source, path);
        if (Object.hasOwn(source.files ?? {}, member)) return;
        const row = db.prepare('SELECT data FROM scan_members WHERE task=? AND source=? AND path=?')
          .get(id, ordinal, member);
        if (row) addMember(source, JSON.parse(row.data as string));
      });
    },
    member(source: string, path: string) {
      return use(false, db => {
        if (scanCheckpoint(db, id)?.phase !== 'ready') return undefined;
        const task = find(db, workspace, id);
        const ordinal = task.sources.findIndex(row => row.id === source);
        const fixed = task.sources[ordinal];
        if (!fixed || relativePath(path) !== path || fixed.selection && !fixed.selection.paths.includes(path)) return undefined;
        const row = db.prepare('SELECT data FROM scan_members WHERE task=? AND source=? AND path=?').get(id, ordinal, path);
        return row ? JSON.parse(row.data as string) as Member : undefined;
      });
    },
    memberScan(source: number, paths: string[]) {
      return use(false, db => {
        if (!db.prepare('SELECT 1 FROM tasks WHERE id=? AND workspace=?').get(id, workspace)) {
          throw new Problem('out_of_scope', '任务不在当前工作区');
        }
        const requested = new Set(paths);
        const scan: Scan = { inventory: [], facts: [], locations: [], ranges: [], items: [] };
        const rows = db.prepare(`SELECT c.data FROM scan_chunks c WHERE c.task=? AND c.source=? AND c.ordinal IN (
          SELECT (SELECT max(p.ordinal) FROM scan_chunks p WHERE p.task=m.task AND p.source=m.source AND p.ordinal<m.ordinal)
          FROM scan_members m WHERE m.task=? AND m.source=? AND m.path IN (SELECT value FROM json_each(?))
        ) ORDER BY c.ordinal`).iterate(id, source, id, source, JSON.stringify(paths));
        for (const row of rows) {
          const chunk = JSON.parse(row.data as string) as Chunk;
          for (const range of chunk.ranges) if (requested.has(range.path)) scan.ranges.push(range);
          for (const entry of chunk.inventory) if (entry.path && requested.has(entry.path)) scan.inventory.push(entry);
          for (const fact of chunk.facts) if (requested.has(fact.path)) scan.facts.push(fact);
          for (const position of chunk.locations) if (requested.has(position.path)) scan.locations.push(position);
        }
        return scan;
      });
    },
    project<T>(read: (parts: ScanParts) => T) {
      return use(false, db => {
        find(db, workspace, id);
        function* rows<T>(table: 'scan_chunks' | 'scan_links' | 'scan_work', order: string) {
          for (const row of db.prepare(`SELECT data FROM ${table} WHERE task=? ORDER BY ${order}`).iterate(id)) {
            yield JSON.parse(row.data as string) as T;
          }
        }
        return read({ chunks: rows<Chunk>('scan_chunks', 'source, ordinal'), links: rows<Omit<Links, 'items'>>('scan_links', 'ordinal'),
          work: rows<Work>('scan_work', 'ordinal') });
      });
    },
    keyCursor() {
      return use(false, db => {
        if (scanCheckpoint(db, id)?.phase !== 'ready') return undefined;
        if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='scan_key_pages'").get()) return { source: 0, cursor: 0 };
        return db.prepare('SELECT source, cursor FROM scan_key_pages WHERE task=?').get(id) as { source: number; cursor: number } | undefined ??
          { source: 0, cursor: 0 };
      });
    },
    saveKeys(from: { source: number; cursor: number }, next: { source: number; cursor: number },
        rows: readonly { source: number; member: number; keys: ReadonlyMap<string, readonly number[]> }[]) {
      use(true, db => {
        db.exec(keySchema);
        const saved = db.prepare('SELECT source, cursor FROM scan_key_pages WHERE task=?').get(id) ?? { source: 0, cursor: 0 };
        // Another process may already have advanced the same page.
        if (saved.source !== from.source || saved.cursor !== from.cursor) return;
        const insert = db.prepare('INSERT OR REPLACE INTO scan_keys VALUES (?,?,?,?,?)');
        for (const { source, member, keys } of rows) for (const [key, lines] of keys) insert.run(id, key, source, member, lines.join(','));
        db.prepare('INSERT OR REPLACE INTO scan_key_pages VALUES (?,?,?)').run(id, next.source, next.cursor);
      });
    },
    /** Members whose content could not be read when their page was indexed. */
    unkeyed(limit: number) {
      return use(false, db => db.prepare('SELECT k.source, k.member, m.data FROM scan_keys k JOIN scan_members m ' +
        'ON m.task=k.task AND m.source=k.source AND m.ordinal=k.member WHERE k.task=? AND k.key=? LIMIT ?').all(id, unreadKey, limit)
        .map(row => ({ source: Number(row.source), ordinal: Number(row.member), member: JSON.parse(row.data as string) as Member })));
    },
    rekey(rows: readonly { source: number; member: number; keys: ReadonlyMap<string, readonly number[]> }[]) {
      if (!rows.length) return;
      use(true, db => {
        db.exec(keySchema);
        const insert = db.prepare('INSERT OR REPLACE INTO scan_keys VALUES (?,?,?,?,?)');
        const remove = db.prepare('DELETE FROM scan_keys WHERE task=? AND key=? AND source=? AND member=?');
        for (const { source, member, keys } of rows) {
          remove.run(id, unreadKey, source, member);
          for (const [key, lines] of keys) insert.run(id, key, source, member, lines.join(','));
        }
      });
    },
    /** Members that hold every key of a group, with the lines where they hold each. `done` once the group was followed there. */
    findAll(groups: readonly { id: string; keys: readonly string[] }[]) {
      return use(false, db => {
        if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='scan_keys'").get()) return [];
        return db.prepare("SELECT g.key AS at, k.source, k.member, m.path, group_concat(k.lines, ';') AS lines, EXISTS (SELECT 1 FROM scan_keys d WHERE d.task=k.task " +
          "AND d.key='#' || json_extract(g.value, '$.id') AND d.source=k.source AND d.member=k.member) AS done FROM json_each(?) g " +
          "CROSS JOIN json_each(g.value, '$.keys') v CROSS JOIN scan_keys k ON k.task=? AND k.key=v.value " +
          'JOIN scan_members m ON m.task=k.task AND m.source=k.source AND m.ordinal=k.member ' +
          "GROUP BY g.key, k.source, k.member HAVING count(*)=json_array_length(g.value, '$.keys')").all(JSON.stringify(groups), id)
          .map(row => ({ group: groups[Number(row.at)]!.id, source: Number(row.source), member: Number(row.member), path: row.path as string, done: !!row.done,
            lines: (row.lines as string).split(';').map(places => places.split(',').map(Number)) }));
      });
    },
    keyMembers(scope: readonly KeyMember[], limit: number, after?: KeyCursor) {
      return use(false, db => db.prepare('SELECT DISTINCT m.source, m.ordinal, m.data ' + scopedMembers +
        ' WHERE (m.source, m.ordinal)>(?,?) ORDER BY m.source, m.ordinal LIMIT ?')
        .all(JSON.stringify(scope), id, after?.source ?? -1, after?.cursor ?? 0, limit).map(row =>
        ({ source: Number(row.source), ordinal: Number(row.ordinal), member: JSON.parse(row.data as string) as Member })));
    },
    /** One ordered page per key. The manifest scope is applied before taking the page. */
    findKeys(keys: readonly string[], limit: number, scope?: readonly KeyMember[], after?: ReadonlyMap<string, KeyCursor>) {
      return use(false, db => {
        const matches = new Map<string, { source: number; path: string; lines: number[] }[]>();
        const next = new Map<string, KeyCursor>();
        const members = scope?.length ?? Number(db.prepare('SELECT count(*) AS n FROM scan_members WHERE task=?').get(id)!.n);
        if (!members || !db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='scan_keys'").get()) {
          return { members, matches, next };
        }
        const scoped = scope && JSON.stringify(scope);
        const rows = db.prepare(scoped === undefined ?
          'SELECT k.source, k.member, m.path, k.lines FROM scan_keys k JOIN scan_members m ' +
          'ON m.task=k.task AND m.source=k.source AND m.ordinal=k.member ' +
          'WHERE k.task=? AND k.key=? AND (k.source, k.member)>(?,?) ORDER BY k.source, k.member LIMIT ?' :
          'SELECT DISTINCT k.source, k.member, m.path, k.lines ' + scopedMembers + ' CROSS JOIN scan_keys k ' +
          'ON k.task=m.task AND k.key=? AND k.source=m.source AND k.member=m.ordinal ' +
          'WHERE (k.source, k.member)>(?,?) ORDER BY k.source, k.member LIMIT ?');
        for (const key of keys) {
          const at = after?.get(key);
          const page = rows.all(...scoped === undefined ? [] : [scoped], id, key, at?.source ?? -1, at?.cursor ?? 0, limit + 1);
          const visible = page.slice(0, limit);
          const last = visible.at(-1);
          if (last && page.length > limit) next.set(key, { source: Number(last.source), cursor: Number(last.member) });
          matches.set(key, visible.map(row =>
            ({ source: Number(row.source), path: row.path as string, lines: (row.lines as string).split(',').map(Number) })));
        }
        return { members, matches, next };
      });
    },
    comparison<T>(read: (task: Task, revision: unknown, count: number, rows: ReviewRows) => T) {
      return use(false, db => {
        const state = scanCheckpoint(db, id);
        if (state?.phase !== 'ready') return undefined;
        const task = find(db, workspace, id);
        if (!task.incremental || task.incremental.work !== undefined) return undefined;
        const count = Number(db.prepare('SELECT count(*) AS n FROM scan_comparison_work WHERE task=?').get(id)!.n);
        return read(task, viewRevision(db, id, state.revision), count, ({ chunk }, visit) => {
          const entries = db.prepare('SELECT ordinal,data FROM scan_comparison_work WHERE task=? AND ordinal>=? ORDER BY ordinal');
          for (const row of entries.iterate(id, chunk)) {
            if (!visit(JSON.parse(row.data as string), { source: 0, chunk: Number(row.ordinal), offset: 0 })) return;
          }
        });
      });
    },
    readContext(at: Observation) {
      return use(false, db => {
        if (scanCheckpoint(db, id)?.phase !== 'ready') return;
        const task = find(db, workspace, id);
        const index = task.sources.findIndex(source => source.id === at.source);
        const source = task.sources[index];
        if (!source) return;
        const row = db.prepare('SELECT ordinal,data FROM scan_members WHERE task=? AND source=? AND path=?')
          .get(id, index, at.path);
        if (!row) return;
        const member = JSON.parse(row.data as string) as Member;
        if ((source.managed?.revision ?? source.commit ?? member.key) !== at.version) return;
        // Members are numbered from one. A chunk starts at the preceding zero-based cursor.
        const ordinal = Number(row.ordinal);
        const chunk = db.prepare('SELECT ordinal,members,data FROM scan_chunks WHERE task=? AND source=? AND ordinal<? ' +
          'ORDER BY ordinal DESC LIMIT 1').get(id, index, ordinal);
        if (!chunk || ordinal > Number(chunk.ordinal) + Number(chunk.members)) return;
        return fileScan(JSON.parse(chunk.data as string) as Chunk, at);
      });
    },
    surveyInput(uses?: string) {
      return use(false, db => {
        if (scanCheckpoint(db, id)?.phase !== 'ready') return;
        const task = find(db, workspace, id);
        const sources = task.sources.map((source, ordinal) => memberRows(db, id, ordinal, source));
        const ranges: Scan['ranges'] = [];
        const rows: Scan['inventory'] = [];
        const local: NonNullable<Scan['localObservations']> = [];
        const chunks = db.prepare('SELECT data FROM scan_chunks WHERE task=? ORDER BY source, ordinal');
        for (const row of chunks.iterate(id)) {
          const chunk: Chunk = JSON.parse(row.data as string);
          ranges.push(...chunk.ranges);
          if (uses) {
            for (const row of chunk.inventory) if (matchesUse(row, uses)) rows.push(row);
            for (const row of chunk.localObservations ?? []) if (matchesLocalUse(row, uses)) local.push(row);
          }
        }
        if (rows.length) {
          const byId = new Map(rows.map(row => [row.id, row]));
          const links = db.prepare('SELECT data FROM scan_links WHERE task=? ORDER BY ordinal');
          for (const row of links.iterate(id)) {
            for (const { id, matches } of (JSON.parse(row.data as string) as Links).matches) {
              const member = byId.get(id);
              if (member) member.matches = matches;
            }
          }
        }
        return { sources, ranges, rows, local };
      });
    },
    reviewRows<T>(field: ReviewField, read: (task: Task, revision: unknown, rows: ReviewRows) => T) {
      return use(false, db => {
        const state = scanCheckpoint(db, id);
        if (state?.phase !== 'ready') return undefined;
        const task = find(db, workspace, id);
        const revision = viewRevision(db, id, state.revision);
        return read(task, revision, (start, visit) => {
          if (field === 'items') {
            const statement = db.prepare(`SELECT w.ordinal, w.data, coalesce((SELECT max(s.revision) FROM submissions s
              WHERE s.task=w.task AND s.item=w.item), 0) AS revision FROM scan_work w
              WHERE w.task=? AND w.ordinal>=? ORDER BY w.ordinal`);
            for (const item of statement.iterate(id, start.chunk)) {
              const value = { ...JSON.parse(item.data as string) as Work, revision: Number(item.revision) };
              if (!visit(value, { source: 0, chunk: Number(item.ordinal), offset: 0 })) return;
            }
            return;
          }
          const statement = db.prepare('SELECT source, ordinal, data FROM scan_chunks WHERE task=? AND ' +
            '(source,ordinal)>=(?,?) ORDER BY source,ordinal');
          for (const chunk of statement.iterate(id, start.source, start.chunk)) {
            const values = (JSON.parse(chunk.data as string) as Chunk)[field] ?? [];
            const source = Number(chunk.source);
            const ordinal = Number(chunk.ordinal);
            const offset = start.source === source && start.chunk === ordinal ? start.offset : 0;
            for (let index = offset; index < values.length; index++) {
              if (!visit(values[index], { source, chunk: ordinal, offset: index })) return;
            }
          }
        });
      });
    },
    save(state: Checkpoint, count: number, chunk: Chunk) {
      step(state, { ...state, cursor: state.cursor + count }, db => {
        db.prepare('INSERT INTO scan_chunks VALUES (?,?,?,?,?)').run(id, state.source, state.cursor, count, JSON.stringify(chunk));
        const insert = db.prepare('INSERT OR IGNORE INTO scan_refs VALUES (?,?,?,?)');
        for (const point of [...chunk.inventory, ...chunk.locations]) insert.run(id, point.id, state.source, state.cursor);
      });
    },
    collect() {
      return use(false, db => collected(db, id));
    },
    link(state: Checkpoint, links: Links) {
      const next = { ...state, cursor: state.cursor + 1 };
      step(state, next, db => {
        const { items, ...data } = links;
        db.prepare('INSERT INTO scan_links VALUES (?,?,?)').run(id, state.cursor, JSON.stringify(data));
        const byRef = db.prepare('INSERT OR IGNORE INTO scan_link_refs VALUES (?,?,?)');
        for (const match of links.matches) byRef.run(id, match.id, state.cursor);
        for (const gap of links.extra) for (const proof of gap.evidence) byRef.run(id, proof, state.cursor);
        const work = db.prepare('INSERT INTO scan_work VALUES (?,?,?,?)');
        for (const [index, item] of items.entries()) work.run(id, state.cursor * 64 + index, item.item, JSON.stringify(item));
      });
      return next;
    },
    finish(state: Checkpoint, task: Task) {
      const { scan: _, sources, incremental, ...metadata } = task;
      step(state, { ...state, phase: 'ready' }, (db, original) => {
        const headers = sources.map(({ files, skipped, limits, members, ...base }, index) =>
          ({ ...base, snapshot: sourceSnapshot({ ...base, files }), limits: original.sources[index]?.limits ?? [] }));
        const { work, ...comparison } = incremental ?? {};
        if (work) {
          db.exec(comparisonSchema);
          const insert = db.prepare('INSERT INTO scan_comparison_work VALUES (?,?,?)');
          for (const [ordinal, row] of work.entries()) insert.run(id, ordinal, JSON.stringify(row));
        }
        const data = JSON.stringify({ ...metadata, incremental: incremental && comparison, sources: headers });
        db.prepare('UPDATE tasks SET data=? WHERE id=? AND workspace=?').run(data, id, workspace);
      });
    },
  };
}
