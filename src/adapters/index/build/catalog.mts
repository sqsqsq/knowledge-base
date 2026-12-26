import type { DatabaseSync } from 'node:sqlite';
import type { RecordPage } from '../../../knowledge/records.mjs';
import { projectionFootprint } from '../../../knowledge/projection/formal-dependencies.mjs';
import { objectType } from '../../../knowledge/model/vocabulary.mjs';
import { formalOwnerKeys, identities, fieldId, localId } from '../../../knowledge/projection/formal-identity.mjs';
import { legacyFieldKey, type FormalIdentity, type FormalMember, type FormalOrigin, type FormalUse } from '../../../ports/projection.mjs';
import { canonical, digest } from '../../../shared/values.mjs';

type SourceRow = { id: string; path: string; origin: string; blob: string; record: string; content: string; body: string; visible: number };
const list = (value: string | string[]) => typeof value === 'string' ? [value] : value;

export function sourceCatalog(db: DatabaseSync, composed: boolean) {
  const dependency = db.prepare('INSERT INTO source_dependencies VALUES (?, ?, ?)');
  const insert = db.prepare('INSERT INTO source VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const identity = db.prepare('INSERT INTO identities VALUES (?, ?, ?, ?)');
  const selected = 'SELECT i.*, s.visible FROM identities i JOIN source s ON s.id = i.page';
  const at = db.prepare(selected + ' WHERE i.id = ?');
  const exact = db.prepare(selected + ' WHERE i.exact = ?');
  const record = db.prepare('SELECT record FROM source WHERE id = ? AND visible');
  const usage = db.prepare('INSERT OR IGNORE INTO use_members VALUES (?, ?, ?, ?)');
  const users = db.prepare(`SELECT u.member, u.witness, u.evidence FROM use_members u
    JOIN identities i ON i.id = u.witness JOIN source s ON s.id = i.page
    WHERE u.capability = ? AND s.visible ORDER BY u.member, u.witness`);
  const proofUse = db.prepare('INSERT OR IGNORE INTO proof_use VALUES (?, ?)');
  const uses = db.prepare('SELECT visible FROM proof_use WHERE proof = ? ORDER BY visible DESC LIMIT 1');
  function lookup(ref: string, owner?: string): FormalIdentity | undefined {
    const found = at.get(ref) ?? exact.get(ref) ?? (owner ? at.get(localId(owner, ref)) : undefined);
    if (found) return { ...found, ref: String(found.exact), visible: !!found.visible } as FormalIdentity;
    // Match an authored clause revision without borrowing another source's commit.
    const mark = ref.lastIndexOf('@');
    if (mark > 0) {
      const id = ref.slice(0, mark);
      const declared = at.get(id) ?? (owner ? at.get(localId(owner, id)) : undefined);
      if (declared && String(declared.exact).endsWith('/' + declared.id + ref.slice(mark))) {
        return { ...declared, ref: String(declared.exact), visible: !!declared.visible } as FormalIdentity;
      }
    }
  }
  function owner(ref: string, page?: string): FormalIdentity | undefined {
    const found = lookup(ref, page);
    if (found) return found;
    for (const key of formalOwnerKeys(ref)) {
      const entry = lookup(key);
      if (entry) return entry;
    }
  }
  function page(ref: string) {
    const found = record.get(ref);
    return found ? JSON.parse(found.record as string) as RecordPage : undefined;
  }
  function fields(ref: string, container?: FormalIdentity) {
    if (!container?.visible || container.kind !== 'record' || !ref.startsWith(container.page + '.')) return [];
    const record = page(container.page);
    return record ? (record.fields ?? []).filter(field => legacyFieldKey(record.id, field.name) === ref)
      .map(field => lookup(fieldId(record, field))!) : [];
  }
  function inputKey(origin: Pick<FormalOrigin, 'namespace' | 'path'>) {
    return composed ? origin.namespace + '/' + origin.path : origin.path;
  }
  function put(origin: FormalOrigin, record: RecordPage, content: string, body: string, readable: boolean) {
    if (record.aliases !== undefined && (!Array.isArray(record.aliases) ||
        record.aliases.some(alias => typeof alias !== 'string' || !alias.trim()))) throw new Error('Invalid record aliases');
    insert.run(record.id, inputKey(origin), canonical(origin), origin.blob, canonical(record), content, body, digest(content), Number(readable));
    for (const item of identities(record, origin.revision)) identity.run(item.id, item.page, item.kind, item.ref);
    const footprint = projectionFootprint(record, origin.revision);
    for (const key of footprint.read) dependency.run(record.id, key, Number(footprint.wake.has(key)));
    if (!objectType(record.type)) return;
    for (const link of record.links ?? []) {
      if (link.rel === 'uses') usage.run(link.to, record.id, localId(record.id, link.id), canonical(link.evidence ?? []));
    }
    for (const scenario of record.scenarios ?? []) for (const capability of list(scenario.uses)) {
      usage.run(capability, scenario.id, scenario.id, canonical(scenario.evidence ?? []));
    }
  }
  let selection: ReadonlySet<string> | undefined;
  function select(pages: ReadonlySet<string>) { selection = pages; }
  const entries = db.prepare('SELECT * FROM source ORDER BY path');
  const one = db.prepare('SELECT * FROM source WHERE id = ?');
  function* selectedEntries() {
    if (!selection) {
      yield* entries.iterate();
      return;
    }
    for (const key of [...selection].sort()) {
      const row = one.get(key);
      if (row) yield row;
    }
  }
  function* members(): Iterable<FormalMember> {
    for (const row of selectedEntries()) {
      const value = row as SourceRow;
      yield { record: JSON.parse(value.record) as RecordPage,
        origin: JSON.parse(value.origin) as FormalOrigin,
        visible: !!value.visible, content: value.content, body: value.body };
    }
  }
  function* membersUsing(use: string): Iterable<FormalUse> {
    for (const row of users.iterate(use)) {
      yield { member: String(row.member), witness: String(row.witness), evidence: JSON.parse(String(row.evidence)) };
    }
  }
  return { lookup, owner, page, fields, put, inputKey, proofUse, uses, users: membersUsing, members, select };

}
