import { DatabaseSync } from 'node:sqlite';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { canonical, Problem } from '../../access/values.mjs';
import { initial, type Candidate, type Content, type Ledger, type LedgerSelection, type Plan,
  type FormalCatalog, type FormalReader, type FormalStamp, type Receipt, type State } from '../../publication/contracts.mjs';
import type { RecordPage } from '../../knowledge/records.mjs';
import type { Manifest } from '../../access/connector.mjs';
import { index } from '../../publication/plan.mjs';

type Item = Candidate['groups'][number];
type Value = string | number | null;
const parse = <T,>(value: unknown): T => JSON.parse(String(value)) as T;
const str = (value: unknown) => String(value);
const stored = (view?: Manifest) => (view?.pages.filter(page => page.semantic) ?? []) as Content[];

function observedStatus(status: Item['status'], checked: boolean | undefined, receipt?: Receipt) {
  return !checked && receipt ? receipt.status : status;
}

const incompatible = () => new Problem('stale_input', '发布台账格式不兼容，请先只读盘点');

const schema = `
CREATE TABLE IF NOT EXISTS pub_scope (
  scope TEXT PRIMARY KEY, revision INTEGER NOT NULL, active TEXT, rollback TEXT
);
CREATE TABLE IF NOT EXISTS pub_manifest (
  scope TEXT NOT NULL, id TEXT NOT NULL, step INTEGER NOT NULL,
  target TEXT NOT NULL, audience TEXT NOT NULL, limited INTEGER NOT NULL,
  PRIMARY KEY (scope,id), UNIQUE (scope,step)
);
CREATE TABLE IF NOT EXISTS pub_member (
  scope TEXT NOT NULL, object TEXT NOT NULL, first INTEGER NOT NULL, last INTEGER,
  slot INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (scope,object,first)
);
CREATE UNIQUE INDEX IF NOT EXISTS pub_current_member ON pub_member (scope,object) WHERE last IS NULL;
CREATE TABLE IF NOT EXISTS pub_intent (
  scope TEXT NOT NULL, id TEXT NOT NULL, ordinal INTEGER NOT NULL, data TEXT NOT NULL,
  PRIMARY KEY (scope,id), UNIQUE (scope,ordinal)
);
CREATE TABLE IF NOT EXISTS pub_group (
  scope TEXT NOT NULL, intent TEXT NOT NULL, id TEXT NOT NULL, ordinal INTEGER NOT NULL,
  batch TEXT NOT NULL, status TEXT NOT NULL, checked INTEGER, reason TEXT, promoted TEXT,
  PRIMARY KEY (scope,intent,id)
);
CREATE INDEX IF NOT EXISTS pub_in_flight ON pub_group(scope,intent) WHERE promoted IS NULL;
CREATE TABLE IF NOT EXISTS pub_group_member (
  scope TEXT NOT NULL, intent TEXT NOT NULL, group_id TEXT NOT NULL, object TEXT NOT NULL,
  slot INTEGER NOT NULL, data TEXT, PRIMARY KEY (scope,intent,group_id,object)
);
CREATE INDEX IF NOT EXISTS pub_intents_for_member ON pub_group_member(scope,object,intent);
CREATE TABLE IF NOT EXISTS pub_attempt (
  scope TEXT NOT NULL, batch TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (scope,batch)
);
CREATE TABLE IF NOT EXISTS pub_group_attempt (
  scope TEXT NOT NULL, intent TEXT NOT NULL, group_id TEXT NOT NULL, batch TEXT NOT NULL,
  ordinal INTEGER NOT NULL, PRIMARY KEY (scope,intent,group_id,batch)
);
CREATE TABLE IF NOT EXISTS pub_readback (
  scope TEXT NOT NULL, intent TEXT NOT NULL, group_id TEXT NOT NULL, data TEXT NOT NULL,
  PRIMARY KEY (scope,intent,group_id)
);
CREATE TABLE IF NOT EXISTS pub_constraint (
  scope TEXT NOT NULL, kind TEXT NOT NULL, snapshot TEXT NOT NULL, member TEXT NOT NULL, value TEXT NOT NULL,
  ordinal INTEGER NOT NULL, PRIMARY KEY (scope,kind,snapshot,member)
);
`;
const tables = [...schema.matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g)].map(match => match[1]).sort();
const formalSchema = `
  CREATE TABLE IF NOT EXISTS pub_formal_catalog (
    scope TEXT PRIMARY KEY, source TEXT NOT NULL, revision TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS pub_formal_input (
    scope TEXT NOT NULL, path TEXT NOT NULL, blob TEXT NOT NULL, id TEXT, type TEXT, stamp TEXT NOT NULL, record TEXT,
    PRIMARY KEY (scope,path), UNIQUE (scope,id)
  );
  CREATE TABLE IF NOT EXISTS pub_formal_dependency (
    scope TEXT NOT NULL, id TEXT NOT NULL, term TEXT NOT NULL, PRIMARY KEY (scope,id,term)
  );
  CREATE INDEX IF NOT EXISTS pub_formal_readers ON pub_formal_dependency(scope,term,id);
`;
const mergedTables = [...tables, 'pub_formal_catalog', 'pub_formal_dependency', 'pub_formal_input'].sort();

export function publicationFormat(db: DatabaseSync) {
  const names = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all().map(row => row.name);
  if (!names.length) return 0;
  if (names.length === 1 && names[0] === 'publication') return 1;
  if (canonical(names) === canonical(tables) || canonical(names) === canonical(mergedTables)) return 2;
  throw incompatible();
}

function oldState(input: unknown): State {
  try {
    const state = parse<State>(input);
    if (!state || !Number.isSafeInteger(state.version) || state.version < 0 ||
      !Array.isArray(state.versions) || !Array.isArray(state.candidates) || !Array.isArray(state.withdrawn) ||
      !state.floor || typeof state.floor !== 'object' || Array.isArray(state.floor) ||
      state.active && !state.versions.some(view => view.snapshot === state.active?.snapshot) ||
      state.versions.some(view => !view.snapshot || !view.target || !view.audience || !Array.isArray(view.pages)) ||
      new Set(state.versions.map(view => view.snapshot)).size !== state.versions.length ||
      state.candidates.some(candidate => !candidate.id || !candidate.plan || !Array.isArray(candidate.groups) ||
        candidate.groups.some(item => !item.batch || !item.group.id || !Array.isArray(item.group.objects))) ||
      state.blocked !== undefined && !Array.isArray(state.blocked)) throw incompatible();
    return state;
  } catch { throw incompatible(); }
}

export function inspectPublication(db: DatabaseSync) {
  const format = publicationFormat(db);
  if (format !== 1) return format;
  for (const row of db.prepare('SELECT target,data FROM publication').iterate()) {
    if (typeof row.target !== 'string') throw incompatible();
    oldState(row.data);
  }
  return format;
}

function manifests(db: DatabaseSync, key: string, active: unknown, selected: LedgerSelection['manifests']) {
  if (selected === 'none') return [];
  const rows = selected === undefined || selected === 'all' || selected === 'headers'
    ? db.prepare('SELECT * FROM pub_manifest WHERE scope=? ORDER BY step').all(key)
    : db.prepare('SELECT * FROM pub_manifest WHERE scope=? AND id=?').all(key,
      selected === 'active' ? (active as Value ?? null) : selected.snapshot);
  const members = db.prepare(`
    SELECT data FROM pub_member WHERE scope=? AND first<=? AND (last IS NULL OR last>?) ORDER BY first,slot
  `);
  return rows.map(row => ({
    target: str(row.target), audience: str(row.audience), snapshot: str(row.id), limited: !!row.limited,
    pages: selected === 'headers' ? [] : members.all(key, Number(row.step), Number(row.step)).map(entry => parse<Content>(entry.data)), paths: [],
  }));
}

function candidates(db: DatabaseSync, key: string, selected: LedgerSelection['candidates']) {
  if (selected === 'none') return [];
  const where = selected === 'pending'
    ? 'AND EXISTS (SELECT 1 FROM pub_group g WHERE g.scope=i.scope AND g.intent=i.id AND g.promoted IS NULL)'
    : typeof selected === 'object' ? 'AND i.id=?' : '';
  const scope = typeof selected === 'object' ? [key, selected.id] : [key];
  const groups = db.prepare(`
    SELECT g.*, EXISTS (
      SELECT 1 FROM pub_group_member own
      JOIN pub_group_member following ON following.scope=own.scope AND following.object=own.object
      JOIN pub_intent later ON later.scope=following.scope AND later.id=following.intent
      WHERE own.scope=g.scope AND own.intent=g.intent AND own.group_id=g.id AND later.ordinal>?
    ) AS superseded
    FROM pub_group g WHERE scope=? AND intent=? ORDER BY ordinal
  `);
  const members = db.prepare(`
    SELECT object,data FROM pub_group_member WHERE scope=? AND intent=? AND group_id=? ORDER BY slot
  `);
  const attempts = db.prepare(`
    SELECT a.data FROM pub_group_attempt link JOIN pub_attempt a USING (scope,batch)
    WHERE link.scope=? AND link.intent=? AND link.group_id=? ORDER BY link.ordinal
  `);
  const checks = db.prepare('SELECT data FROM pub_readback WHERE scope=? AND intent=? AND group_id=?');
  const lastReceipt = db.prepare('SELECT data FROM pub_attempt WHERE scope=? AND batch=?');
  return db.prepare('SELECT * FROM pub_intent i WHERE scope=? ' + where + ' ORDER BY ordinal').all(...scope).map((row): Candidate => {
    const id = str(row.id);
    const items = groups.all(Number(row.ordinal), key, id).map((group): Item => {
      const groupId = str(group.id);
      const rows = members.all(key,id,groupId);
      const receipts = attempts.all(key,id,groupId).map(receipt => parse<Receipt>(receipt.data));
      const currentReceipt = lastReceipt.get(key,str(group.batch));
      const observed = currentReceipt ? parse<Receipt>(currentReceipt.data) : undefined;
      if (observed && !receipts.some(receipt => receipt.id === observed.id)) receipts.push(observed);
      const check = checks.get(key,id,groupId);
      return {
        group: { id: groupId, objects: rows.map(member => str(member.object)),
          pages: rows.flatMap(member => member.data === null ? [] : [parse<Content>(member.data)]),
          removed: rows.filter(member => member.data === null).map(member => str(member.object)) },
        batch: str(group.batch), status: observedStatus(group.status as Item['status'], !!group.checked, observed),
        ...(group.checked === null ? {} : { checked: !!group.checked }),
        ...(group.reason === null ? {} : { reason: str(group.reason) }),
        ...(group.promoted === null ? {} : { promoted: str(group.promoted) }),
        ...(receipts.length ? { attempts: receipts } : {}),
        ...(check ? { observation: parse<Item['observation']>(check.data) } : {}),
        superseded: !!group.superseded,
      };
    });
    return { id, plan: { ...parse<Omit<Plan, 'groups'>>(row.data), groups: items.map(item => item.group) }, groups: items };
  });
}

function readNormalized(db: DatabaseSync, key: string, selection: LedgerSelection) {
  const scope = db.prepare('SELECT * FROM pub_scope WHERE scope=?').get(key);
  if (!scope) return initial();
  const state = initial();
  state.version = Number(scope.revision);
  state.rollback = scope.rollback === null ? undefined : str(scope.rollback);
  state.versions = manifests(db,key,scope.active,selection.manifests);
  state.active = state.versions.find(view => view.snapshot === scope.active);
  state.candidates = candidates(db,key,selection.candidates);
  if (selection.activatedReadbacks) state.activatedReadbacks = db.prepare(`
    SELECT g.promoted AS snapshot,r.data FROM pub_group g JOIN pub_readback r
      ON r.scope=g.scope AND r.intent=g.intent AND r.group_id=g.id
    WHERE g.scope=? AND g.promoted IS NOT NULL
  `).all(key).map(row => ({ snapshot:str(row.snapshot), observation:parse<NonNullable<Item['observation']>>(row.data) }));
  for (const row of db.prepare('SELECT * FROM pub_constraint WHERE scope=? ORDER BY kind,ordinal').iterate(key)) {
    if (row.kind === 'floor') state.floor[str(row.member)] = str(row.value);
    else if (row.kind === 'withdrawn') state.withdrawn.push(str(row.member));
    else (state.blocked ??= []).push(row.member === '' ? str(row.snapshot) : {
      snapshot: str(row.snapshot), object: str(row.member), ...(row.value === 'inherited' ? { inherited: true } : {}),
    });
  }
  return state;
}

function saveManifest(db: DatabaseSync, key: string, base: Manifest | undefined, view: Manifest) {
  const step = Number(db.prepare('SELECT coalesce(max(step),0)+1 AS next FROM pub_manifest WHERE scope=?').get(key)!.next);
  db.prepare('INSERT INTO pub_manifest VALUES (?,?,?,?,?,?)').run(key,view.snapshot,step,view.target,view.audience,+!!view.limited);
  const previous = new Map(stored(base).map(page => [page.object, canonical(page)]));
  const next = new Map(stored(view).map(page => [page.object, canonical(page)]));
  const close = db.prepare('UPDATE pub_member SET last=? WHERE scope=? AND object=? AND last IS NULL');
  const put = db.prepare('INSERT INTO pub_member VALUES (?,?,?,NULL,?,?)');
  for (const [object,data] of previous) if (next.get(object) !== data) close.run(step,key,object);
  let slot = 0;
  for (const [object,data] of next) if (previous.get(object) !== data) put.run(key,object,step,slot++,data);
}

function saveGroup(db: DatabaseSync, key: string, candidate: string, item: Item, ordinal: number, before?: Item) {
  const group = item.group.id;
  const { group: ignored, attempts, superseded, observation, ...progress } = item;
  if (!before || canonical(progress) !== canonical({
    batch: before.batch, status: before.status, checked: before.checked, reason: before.reason, promoted: before.promoted,
  })) db.prepare(`
    INSERT INTO pub_group VALUES (?,?,?,?,?,?,?,?,?)
    ON CONFLICT(scope,intent,id) DO UPDATE SET batch=excluded.batch,status=excluded.status,
      checked=excluded.checked,reason=excluded.reason,promoted=excluded.promoted
  `).run(key,candidate,group,ordinal,item.batch,item.status,item.checked === undefined ? null : +item.checked,
    item.reason ?? null,item.promoted ?? null);
  if (!before || canonical(before.group) !== canonical(item.group)) {
    db.prepare('DELETE FROM pub_group_member WHERE scope=? AND intent=? AND group_id=?').run(key,candidate,group);
    const member = db.prepare('INSERT INTO pub_group_member VALUES (?,?,?,?,?,?)');
    const pages = new Map(item.group.pages.map(page => [page.object, page]));
    for (const [slot,object] of item.group.objects.entries()) {
      member.run(key,candidate,group,object,slot,pages.has(object) ? canonical(pages.get(object)) : null);
    }
  }
  if (canonical(observation ?? null) !== canonical(before?.observation ?? null)) {
    if (observation) db.prepare(`
      INSERT INTO pub_readback VALUES (?,?,?,?)
      ON CONFLICT(scope,intent,group_id) DO UPDATE SET data=excluded.data
    `).run(key,candidate,group,canonical(observation));
    else db.prepare('DELETE FROM pub_readback WHERE scope=? AND intent=? AND group_id=?').run(key,candidate,group);
  }
  if (canonical(attempts ?? []) !== canonical(before?.attempts ?? [])) {
    const receipt = db.prepare(`
      INSERT INTO pub_attempt VALUES (?,?,?)
      ON CONFLICT(scope,batch) DO UPDATE SET data=excluded.data
    `);
    const link = db.prepare('INSERT OR IGNORE INTO pub_group_attempt VALUES (?,?,?,?,?)');
    for (const [sequence,attempt] of (attempts ?? []).entries()) {
      receipt.run(key,attempt.id,canonical(attempt));
      link.run(key,candidate,group,attempt.id,sequence);
    }
  }
}

function restrictions(state: State) {
  const rows: [string,string,string,string][] = [
    ...state.withdrawn.map((member): [string,string,string,string] => ['withdrawn','',member,'']),
    ...Object.entries(state.floor).map(([member,value]): [string,string,string,string] => ['floor','',member,value]),
    ...state.blocked?.map((row): [string,string,string,string] => typeof row === 'string' ? ['blocked',row,'','']
      : ['blocked',row.snapshot,row.object,row.inherited ? 'inherited' : '']) ?? [],
  ];
  return new Map(rows.map((row, ordinal) => [canonical(row.slice(0,3)), [...row,ordinal] as const]));
}

function rememberFormal(db: DatabaseSync, key: string, catalog: FormalCatalog) {
  db.exec(formalSchema);
  if (catalog.replace) {
    db.prepare('DELETE FROM pub_formal_dependency WHERE scope=?').run(key);
    db.prepare('DELETE FROM pub_formal_input WHERE scope=?').run(key);
  } else {
    const removeDependencies = db.prepare(`
      DELETE FROM pub_formal_dependency WHERE scope=? AND id=(
        SELECT id FROM pub_formal_input WHERE scope=? AND path=?)
    `);
    const remove = db.prepare('DELETE FROM pub_formal_input WHERE scope=? AND path=?');
    for (const path of new Set([...catalog.removed,...catalog.rows.map(row => row.stamp.path)])) {
      removeDependencies.run(key,key,path);
      remove.run(key,path);
    }
  }
  const put = db.prepare('INSERT INTO pub_formal_input VALUES (?,?,?,?,?,?,?)');
  const depends = db.prepare('INSERT INTO pub_formal_dependency VALUES (?,?,?)');
  for (const { stamp,record } of catalog.rows) {
    put.run(key,stamp.path,stamp.blob,record?.id ?? null,record?.type ?? null,canonical(stamp),record ? canonical(record) : null);
    if (record) for (const term of new Set([record.id,...stamp.read,...stamp.wake])) depends.run(key,record.id,term);
  }
  db.prepare(`
    INSERT INTO pub_formal_catalog VALUES (?,?,?)
    ON CONFLICT(scope) DO UPDATE SET source=excluded.source,revision=excluded.revision
  `).run(key,catalog.source,catalog.revision);
}

function persist(db: DatabaseSync, key: string, before: State, state: State, active = state.active?.snapshot ?? null) {
  if (state.formalCatalog) rememberFormal(db,key,state.formalCatalog);
  db.prepare(`
    INSERT INTO pub_scope VALUES (?,?,?,?) ON CONFLICT(scope) DO UPDATE SET
      revision=excluded.revision,active=excluded.active,rollback=excluded.rollback
  `).run(key,state.version,active,state.rollback ?? null);
  const previous = new Set(before.versions.map(view => view.snapshot));
  let base = before.active;
  for (const view of state.versions) if (!previous.has(view.snapshot)) {
    saveManifest(db,key,base,view);
    base = view;
  }
  let ordinal = Number(db.prepare('SELECT coalesce(max(ordinal),0)+1 AS next FROM pub_intent WHERE scope=?').get(key)!.next);
  const earlier = new Map(before.candidates.map(candidate => [candidate.id,candidate]));
  for (const candidate of state.candidates) {
    const old = earlier.get(candidate.id);
    const { groups, ...header } = candidate.plan;
    if (!old) db.prepare('INSERT INTO pub_intent VALUES (?,?,?,?)').run(key,candidate.id,ordinal++,canonical(header));
    const oldItems = new Map(old?.groups.map(item => [item.group.id,item]));
    for (const [index,item] of candidate.groups.entries()) {
      const prior = oldItems.get(item.group.id);
      if (!prior || canonical(prior) !== canonical(item)) saveGroup(db,key,candidate.id,item,index,prior);
    }
  }
  const old = restrictions(before);
  const next = restrictions(state);
  const drop = db.prepare('DELETE FROM pub_constraint WHERE scope=? AND kind=? AND snapshot=? AND member=?');
  const put = db.prepare(`
    INSERT INTO pub_constraint VALUES (?,?,?,?,?,?)
    ON CONFLICT(scope,kind,snapshot,member) DO UPDATE SET value=excluded.value,ordinal=excluded.ordinal
  `);
  for (const [id,row] of old) if (!next.has(id)) drop.run(key,row[0],row[1],row[2]);
  for (const [id,row] of next) if (old.get(id)?.[3] !== row[3] || old.get(id)?.[4] !== row[4]) put.run(key,...row);
}

function manifestForComparison(view: Manifest | undefined) {
  if (!view) return undefined;
  // The interval store retains member identities. Its enumeration can differ after an unchanged group is moved.
  const pages = stored(view).sort((a, b) => a.object < b.object ? -1 : a.object > b.object ? 1 : 0);
  return [view.snapshot, view.target, view.audience, !!view.limited, pages];
}

function stateForComparison(input: State, legacy: boolean) {
  return {
    ...input,
    active: manifestForComparison(input.active),
    versions: input.versions.map(manifestForComparison),
    candidates: input.candidates.map(candidate => ({
      ...candidate,
      groups: candidate.groups.map(({ superseded, ...item }) => {
        // v1 could leave the visible status after an unsuccessful recheck.
        if (!legacy || item.checked !== false || item.status !== 'visible') return item;
        const receipt = item.attempts?.find(attempt => attempt.id === item.batch);
        return { ...item, status: observedStatus(item.status, item.checked, receipt) };
      }),
    })),
    constraints: [...restrictions(input).entries()].sort(),
    withdrawn: undefined, floor: undefined, blocked: undefined,
  };
}

export function convertPublication(file: string) {
  const db = new DatabaseSync(file);
  try {
    db.exec('BEGIN IMMEDIATE');
    if (inspectPublication(db) !== 1) throw incompatible();
    const old = db.prepare('SELECT target,data FROM publication').all().map(row => [str(row.target), oldState(row.data)] as const);
    db.exec(schema);
    for (const [key,state] of old) {
      persist(db,key,initial(),state);
      const actual = readNormalized(db,key,{});
      if (canonical(stateForComparison(actual, false)) !== canonical(stateForComparison(state, true))) throw incompatible();
    }
    db.exec('DROP TABLE publication; COMMIT');
  } finally { db.close(); }
}

export function ledger(root: string): Ledger {
  const file = join(root,'.kb','publication.sqlite');
  function checkActive() {
    if (lstatSync(join(root,'.kb','migrated.json'), { throwIfNoEntry: false })) {
      throw new Problem('stale_input', '原工作区台账已停用，请通过新根重新绑定');
    }
  }
  function open(write: boolean) {
    checkActive();
    const entry = lstatSync(file, { throwIfNoEntry: false });
    if (!entry && !write) return undefined;
    if (entry && !entry.isFile()) throw new Problem('out_of_scope', '台账位置无效');
    const db = new DatabaseSync(file, { readOnly: !write });
    db.exec('PRAGMA busy_timeout=5000');
    return db;
  }
  return {
    formal(key, read) {
      const db = open(false);
      if (!db) return;
      try {
        db.exec('BEGIN');
        if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='pub_formal_catalog'").get()) return;
        const meta = db.prepare('SELECT source,revision FROM pub_formal_catalog WHERE scope=?').get(key);
        if (!meta) return;
        const path = db.prepare('SELECT id,stamp FROM pub_formal_input WHERE scope=? AND path=?');
        const byId = db.prepare('SELECT stamp FROM pub_formal_input WHERE scope=? AND id=?');
        const readRecord = db.prepare('SELECT record FROM pub_formal_input WHERE scope=? AND id=?');
        const ordered = db.prepare('SELECT record FROM pub_formal_input WHERE scope=? AND id IS NOT NULL ORDER BY path');
        const deps = db.prepare('SELECT id FROM pub_formal_dependency WHERE scope=? AND term=? LIMIT ?');
        const drift = db.prepare(`
          SELECT m.object AS id FROM pub_member m LEFT JOIN pub_formal_input f ON f.scope=m.scope AND f.id=m.object
          WHERE m.scope=? AND m.last IS NULL AND (f.id IS NULL OR json_extract(m.data,'$.input.blob') IS NOT f.blob
            OR json_extract(m.data,'$.input.path') IS NOT f.path)
          UNION
          SELECT f.id FROM pub_formal_input f LEFT JOIN pub_member m
            ON m.scope=f.scope AND m.object=f.id AND m.last IS NULL
          WHERE f.scope=? AND f.type<>'Evidence' AND m.object IS NULL
          LIMIT ?
        `);
        const catalog: FormalReader = {
          source: str(meta.source), revision: str(meta.revision),
          byPath(name) {
            const row = path.get(key,name);
            return row && { id: row.id === null ? undefined : str(row.id), stamp: parse<FormalStamp>(row.stamp) };
          },
          stamp: id => { const row = byId.get(key,id); return row && parse<FormalStamp>(row.stamp); },
          record: id => { const row = readRecord.get(key,id); return row && parse<RecordPage>(row.record); },
          *records() { for (const row of ordered.iterate(key)) yield parse<RecordPage>(row.record); },
          dependents: (term,limit) => deps.all(key,term,limit).map(row => str(row.id)),
          drift: limit => drift.all(key,key,limit).map(row => str(row.id)),
        };
        return read(catalog);
      } finally { db.close(); }
    },
    read(key, selection = {}) {
      const db = open(false);
      if (!db) return initial();
      try {
        db.exec('BEGIN');
        const format = publicationFormat(db);
        if (format === 2) {
          const state = readNormalized(db,key,selection);
          if (selection.manifests === undefined) {
            state.versions = state.versions.map(view =>
              index(view.target,view.audience,view.snapshot,stored(view),!!view.limited).manifest);
            state.active = state.versions.find(view => view.snapshot === state.active?.snapshot);
          }
          return state;
        }
        if (format === 1) {
          const row = db.prepare('SELECT data FROM publication WHERE target=?').get(key);
          if (row) return oldState(row.data);
        }
        return initial();
      } finally { db.close(); }
    },
    update(key, apply, selection = {}) {
      const db = open(true)!;
      try {
        db.exec('BEGIN IMMEDIATE');
        const format = publicationFormat(db);
        if (format === 1) throw new Problem('stale_input', '旧发布台账保留只读，请停写后通过工作区迁移');
        if (!format) db.exec(schema);
        const before = readNormalized(db,key,selection);
        const state = structuredClone(before);
        const result = apply(state);
        state.version++;
        // Operations without members still preserve the active pointer.
        const active = selection.manifests === 'none'
          ? db.prepare('SELECT active FROM pub_scope WHERE scope=?').get(key)?.active as string | null | undefined
          : state.active?.snapshot;
        persist(db,key,before,state,active ?? null);
        checkActive();
        db.exec('COMMIT');
        return result;
      } finally { db.close(); }
    },
  };
}
