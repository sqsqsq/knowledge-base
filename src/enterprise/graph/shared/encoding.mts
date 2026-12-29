import { projectionFormat, type ProjectionView } from '../../../ports/enterprise-reading.mjs';
import type { ProjectionEvent } from '../../../ports/projection.mjs';
import { object } from '../../../knowledge/model/semantics.mjs';
import { validKnownAt } from '../../../shared/reading-time.mjs';

export const hash = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const text = (value: unknown): value is string => typeof value === 'string' && !!value.trim();
export const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(text);

export function graphView(value: unknown): value is ProjectionView {
  return object(value) && value.format === projectionFormat &&
    [value.target, value.audience, value.snapshot, value.namespace, value.lineage, value.semanticVersion, value.policy].every(text) &&
    typeof value.restricted === 'boolean' && text(value.knownAt) && validKnownAt(value.knownAt) && strings(value.revisions) &&
    value.revisions.every(revision => /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision));
}

export function graphEvent(event: unknown): event is ProjectionEvent {
  if (!object(event)) return false;
  const value = event.value;
  switch (event.kind) {
    case 'member': {
      if (!object(value)) return false;
      const { member, origin, payload } = value;
      return object(member) && [member.id, member.ref, member.page, member.kind, member.type, member.revision].every(text) &&
        hash(member.digest) && typeof member.name === 'string' && object(origin) &&
        [origin.namespace, origin.path, origin.revision, origin.blob].every(text) &&
        object(payload) && strings(payload.evidence) && strings(value.accesses) && strings(value.aliases) &&
        typeof value.limited === 'boolean' && (value.searchText === undefined || typeof value.searchText === 'string');
    }
    case 'edge':
      return object(value) && text(value.key) && text(value.owner) && (value.finishOwner === undefined || text(value.finishOwner)) &&
        strings(value.accesses) && object(value.edge) && [value.edge.from, value.edge.to, value.edge.ref, value.edge.relation].every(text) &&
        strings(value.edge.evidence);
    case 'rule':
      return object(value) && text(value.id) && (value.controls === undefined || typeof value.controls === 'string') &&
        typeof value.event === 'string' && typeof value.stage === 'string' && strings(value.accesses) && object(value.data) &&
        object(value.data.clause) && object(value.data.rule) && strings(value.data.evidence);
    case 'gap':
      return [event.owner, event.root, event.relation].every(text) && (event.direction === 'in' || event.direction === 'out');
    case 'priority':
      return text(event.rule) && strings(event.accesses) && object(value) && text(value.id) && text(value.over) &&
        (text(value.under) || strings(value.under)) && strings(value.evidence) && typeof value.verified === 'boolean';
    case 'evidenceUse': return text(event.proof) && text(event.member);
    default: return false;
  }
}
