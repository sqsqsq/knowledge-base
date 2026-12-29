import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { assemble } from '../../access/fragments.mjs';
import type { Page, Piece } from '../../ports/legacy-reading.mjs';
import type { Delivery, Receipt } from '../../publication/contracts.mjs';
import { canonical, digest, Problem } from '../../shared/values.mjs';

const texts = (values: readonly string[]) => JSON.stringify(values);
const sortPieces = (pieces: Piece[]) => pieces.sort((a, b) =>
  (a.object < b.object ? -1 : a.object > b.object ? 1 : 0) || a.index - b.index);

export function deliveryReceiver(root: string) {
  const db = new DatabaseSync(join(root, 'received.sqlite'));
  db.exec(`
    PRAGMA foreign_keys=ON;
    PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS delivery (
      batch TEXT PRIMARY KEY, plan TEXT NOT NULL, group_id TEXT NOT NULL, target TEXT NOT NULL, audience TEXT NOT NULL,
      revision TEXT NOT NULL, removed TEXT NOT NULL, proof TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS fragment (
      batch TEXT NOT NULL REFERENCES delivery(batch), object TEXT NOT NULL, revision TEXT NOT NULL,
      digest TEXT NOT NULL, parts INTEGER NOT NULL, ordinal INTEGER NOT NULL, content TEXT NOT NULL,
      PRIMARY KEY (batch,object,ordinal)
    );
    CREATE INDEX IF NOT EXISTS received_identity ON fragment(object,revision,digest,batch,ordinal);
  `);
  const existing = db.prepare('SELECT proof FROM delivery WHERE batch=?');
  const stored = db.prepare('SELECT plan,group_id AS groupId,target,audience,revision,removed FROM delivery WHERE batch=?');
  const scoped = db.prepare(`SELECT f.object, f.revision AS version, f.digest, f.parts AS count, f.ordinal AS 'index', f.content
    FROM fragment f WHERE f.batch=? ORDER BY f.object,f.ordinal`);
  const latest = db.prepare(`SELECT f.batch FROM fragment f JOIN delivery d ON d.batch=f.batch
    WHERE f.object=? AND f.revision=? AND f.digest=? AND d.target=? AND d.audience=? ORDER BY d.rowid DESC LIMIT 1`);
  const selected = db.prepare(`SELECT object,revision AS version,digest,parts AS count,ordinal AS 'index',content
    FROM fragment WHERE batch=? AND object=? ORDER BY ordinal`);
  const insert = db.prepare('INSERT INTO delivery VALUES (?,?,?,?,?,?,?,?)');
  const fragment = db.prepare('INSERT INTO fragment VALUES (?,?,?,?,?,?,?)');
  const parts = (batch: string, object: string) => selected.all(batch, object) as Piece[];
  function observed(id: string) {
    const row = stored.get(id);
    if (!row) return;
    const { plan, groupId, target, audience, revision, removed } = row;
    const pieces = sortPieces(scoped.all(id) as Piece[]);
    const delivery = { id, plan, group: groupId, target, audience, revision,
      remove: JSON.parse(String(removed)), pieces } as Delivery;
    const proof = digest(canonical(delivery));
    if (proof !== existing.get(id)?.proof) throw new Problem('unavailable', '实际接收副本与分片回执不一致');
    return { delivery, proof };
  }
  function send(payload: Delivery): Receipt {
    const { id, plan, group, target, audience, revision } = payload;
    const remove = [...new Set(payload.remove)].sort();
    const pieces = sortPieces(payload.pieces.slice());
    const proof = digest(canonical({ id, plan, group, target, audience, revision, pieces, remove }));
    db.exec('BEGIN IMMEDIATE');
    try {
      const prior = observed(id);
      if (prior) {
        if (prior.proof !== proof) throw new Problem('stale_input', '投递批次内容已固定');
      } else {
        for (const [object, chunks] of Map.groupBy(pieces, piece => piece.object)) {
          const first = chunks[0]!;
          const body = assemble({ ...first, refs: [], evidence: [] }, chunks);
          if (remove.includes(object) || first.version !== revision || chunks.length !== first.count ||
              body.mismatch || body.missing?.length) throw new Problem('unavailable', '实际分片未能组成完整正文');
        }
        insert.run(id, plan, group, target, audience, revision, texts(remove), proof);
        for (const piece of pieces) fragment.run(id, piece.object, piece.version, piece.digest, piece.count, piece.index, piece.content);
      }
      db.exec('COMMIT');
      return { id, status: 'accepted', proof };
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  function fetch(page: Page, target: string, audience: string) {
    const row = latest.get(page.object, page.version, page.digest, target, audience);
    return typeof row?.batch === 'string' ? parts(row.batch, page.object) : [];
  }
  return { send, observed, fetch, close: () => db.close() };
}
