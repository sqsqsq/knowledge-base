import { canonical, digest } from './values.mjs';
import type { ProjectionEvent } from '../ports/projection.mjs';
import type { ProjectionFile, ProjectionView } from '../ports/enterprise-reading.mjs';

export function eventKey(event: ProjectionEvent) {
  switch (event.kind) {
    case 'member': return canonical([event.kind, event.value.member.id]);
    case 'edge': return canonical([event.kind, event.value.key]);
    case 'rule': return canonical([event.kind, event.value.id]);
    case 'priority': return canonical([event.kind, event.rule, event.value.id]);
    case 'gap': return canonical([event.kind, event.owner, event.root, event.relation, event.direction]);
    case 'evidenceUse': return canonical([event.kind, event.proof, event.member]);
  }
}

export function projectionFile(view: ProjectionView, events: ProjectionEvent[]): ProjectionFile {
  const ordered = events.map(event => ({ event, key: eventKey(event) })).sort((a,b) =>
    Number(b.event.kind === 'member') - Number(a.event.kind === 'member') ||
    (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)).map(row => row.event);
  return { view, events: ordered, digest: digest(canonical([view, ordered])) };
}
