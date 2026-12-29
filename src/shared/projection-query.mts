import type { ProjectionFile, ProjectionQuery, QueryProjection } from '../ports/enterprise-reading.mjs';
import type { ProjectedMember, ProjectionEvent } from '../ports/projection.mjs';
import { normalized } from './search-terms.mjs';

type Select = ProjectionQuery['select'];
type RelationEvent = Extract<ProjectionEvent, { kind: 'edge' | 'gap' }>;

function labels(row: ProjectedMember) {
  const field = row.payload.field;
  const plain = row.member.kind === 'record' || row.member.kind === 'scenario' ? [row.member.name, ...row.aliases] : [];
  return [...plain, ...field ? [row.member.page + '.' + field.name] : []].map(normalized);
}

export function projectionEdgeRoots(event: RelationEvent, direction: 'in' | 'out'): readonly string[] {
  if (event.kind === 'gap') return event.direction === direction ? [event.root] : [];
  const { edge, finishOwner } = event.value;
  if (direction === 'out') return [edge.from];
  return finishOwner && finishOwner !== edge.to ? [edge.to, finishOwner] : [edge.to];
}

/** The selection tests a returned event within its already bound view. Visibility is checked separately. */
export function projectionSelects(select: Select, event: ProjectionEvent): boolean {
  switch (select.kind) {
    case 'inspect': return false;
    case 'member': return event.kind === 'member' && (select.refs.includes(event.value.member.id) ||
      select.refs.includes(event.value.member.ref) || !!select.names?.length &&
      labels(event.value).some(label => select.names!.includes(label)));
    case 'rule': {
      if (event.kind !== 'rule') return false;
      const { id, controls, event: when, stage } = event.value;
      return select.ids.includes(id) || !!select.point &&
        (controls === '' || controls === select.point.controls) && (when === '' || when === select.point.event) &&
        (stage === '' || stage === select.point.stage);
    }
    case 'edge':
      return (event.kind === 'edge' || event.kind === 'gap') &&
        (!select.relation || select.relation === (event.kind === 'edge' ? event.value.edge.relation : event.relation)) &&
        projectionEdgeRoots(event, select.direction).some(root => select.roots.includes(root));
    case 'priority': return event.kind === 'priority' && select.rules.includes(event.rule);
    case 'evidenceUse': return event.kind === 'evidenceUse' && select.proofs.includes(event.proof);
    case 'search': return event.kind === 'member' &&
      (select.types === undefined || select.types.includes(event.value.member.type)) &&
      select.terms.some(word => normalized(event.value.searchText ?? '').includes(word));
  }
}

/** The verifier can index its fixed expected side once. The file reference still scans by kind. */
export function projectionFileQuery(file: ProjectionFile, indexEdges = false): QueryProjection {
  const kinds = Map.groupBy(file.events, event => event.kind);
  const members = new Map((kinds.get('member') ?? []).flatMap(event => event.kind === 'member' ? [[event.value.member.id, event]] : []));
  const exact = new Map([...members.values()].map(event => [event.value.member.ref, event]));
  const relations = [...(kinds.get('edge') ?? []), ...(kinds.get('gap') ?? [])] as RelationEvent[];
  const endpoints = { in: new Map<string, RelationEvent[]>(), out: new Map<string, RelationEvent[]>() };
  if (indexEdges) {
    for (const event of relations) for (const direction of ['in', 'out'] as const) {
      for (const root of projectionEdgeRoots(event, direction)) {
        const matches = endpoints[direction].get(root);
        if (matches) matches.push(event);
        else endpoints[direction].set(root, [event]);
      }
    }
  }
  return ({ select }) => {
    let candidates: ProjectionEvent[];
    switch (select.kind) {
      case 'inspect': candidates = []; break;
      case 'member': {
        const byRef = select.refs.flatMap(ref => members.get(ref) ?? exact.get(ref) ?? []);
        candidates = select.names?.length ? [...new Set([...byRef, ...members.values()])] : [...new Set(byRef)];
        break;
      }
      case 'edge':
        candidates = indexEdges ? [...new Set(select.roots.flatMap(root => endpoints[select.direction].get(root) ?? []))] : relations;
        break;
      case 'search': candidates = kinds.get('member') ?? []; break;
      default: candidates = kinds.get(select.kind) ?? [];
    }
    return { view: file.view, events: candidates.filter(event => projectionSelects(select, event)), complete: true,
      projectionDigest: file.digest };
  };
}
