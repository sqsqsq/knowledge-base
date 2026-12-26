import type { DatabaseSync } from 'node:sqlite';
import { projectFormal } from '../../../knowledge/projection/formal.mjs';
import { canonical } from '../../../shared/values.mjs';
import type { FormalOrigin, ProjectionEvent, ProjectionState } from '../../../ports/projection.mjs';
import { legacyFieldKey } from '../../../ports/projection.mjs';
import { normalized, tokens } from '../../../shared/search-terms.mjs';
import type { sourceCatalog } from './catalog.mjs';

export function writeProjection(db: DatabaseSync, source: ReturnType<typeof sourceCatalog>, restricted: boolean) {
  const published = db.prepare('SELECT 1 FROM members WHERE id = ?');
  const state: ProjectionState = {
    // The consumer writes each emitted member before advancing the iterator.
    hasMember: id => !!published.get(id),
    markMember: () => {},
    noteProof: (proof, visible) => { source.proofUse.run(proof, Number(visible)); },
    proofUse: proof => {
      const seen = source.uses.get(proof);
      return seen ? !!seen.visible : undefined;
    },
  };
  writeProjectionEvents(db, projectFormal(source, state, { restricted }), source.inputKey);
}

export function writeProjectionEvents(db: DatabaseSync, events: Iterable<ProjectionEvent>,
    inputKey: (origin: FormalOrigin) => string) {
  const insert = db.prepare(`INSERT INTO members
    (id, ref, page, revision, digest, kind, type, name, payload, accesses, limited)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const name = db.prepare('INSERT OR IGNORE INTO names (term, member, reason) VALUES (?, ?, ?)');
  const search = db.prepare('INSERT INTO search_content (rowid, tokens) VALUES (?, ?)');
  const input = db.prepare('INSERT INTO inputs VALUES (?, ?, ?)');
  const edge = db.prepare('INSERT OR IGNORE INTO edges VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const edgeGap = db.prepare('INSERT OR IGNORE INTO edge_gaps VALUES (?, ?, ?, ?)');
  const evidenceUse = db.prepare('INSERT OR IGNORE INTO evidence_uses VALUES (?, ?)');
  const rule = db.prepare('INSERT INTO rules VALUES (?, ?, ?, ?, ?, ?)');
  const order = db.prepare('INSERT OR IGNORE INTO priorities VALUES (?, ?, ?, ?)');
  for (const event of events) {
    switch (event.kind) {
      case 'member': {
        const { member, origin, payload, accesses, limited, aliases, searchText } = event.value;
        const inserted = insert.run(member.id, member.ref, member.page, member.revision, member.digest, member.kind,
          member.type, member.name, canonical(payload), canonical(accesses), Number(limited));
        if (member.kind === 'record' || member.kind === 'scenario') {
          name.run(normalized(member.name), member.id, 'name');
          for (const alias of aliases) name.run(normalized(alias), member.id, 'alias');
        }
        if (payload.field) name.run(normalized(legacyFieldKey(member.page, payload.field.name)), member.id, 'alias');
        if (searchText !== undefined) search.run(inserted.lastInsertRowid, tokens(searchText).join(' '));
        if (member.kind === 'record') input.run(inputKey(origin), origin.blob, member.id);
        break;
      }
      case 'edge': {
        const value = event.value;
        edge.run(value.key, value.edge.relation, value.edge.from, value.edge.to, value.finishOwner ?? null,
          value.owner, canonical(value.edge), canonical(value.accesses));
        break;
      }
      case 'gap': edgeGap.run(event.root, event.relation, event.direction, event.owner); break;
      case 'rule': {
        const value = event.value;
        rule.run(value.id, value.controls ?? null, value.event, value.stage, canonical(value.data), canonical(value.accesses));
        break;
      }
      case 'priority': order.run(event.rule, event.value.id, canonical(event.value), canonical(event.accesses)); break;
      case 'evidenceUse': evidenceUse.run(event.proof, event.member); break;
    }
  }
}
