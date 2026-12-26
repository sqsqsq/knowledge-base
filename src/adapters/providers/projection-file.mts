import { readFileSync } from 'node:fs';
import { canonical } from '../../shared/values.mjs';
import { projectionFile } from '../../shared/projection-events.mjs';
import { projectionFormat, type ProjectionFile, type ProjectionKey,
  type QueryProjection } from '../../ports/enterprise-reading.mjs';
import type { ProjectedMember, ProjectionEvent } from '../../ports/projection.mjs';

export const term = (value: string) => value.normalize('NFKC').trim().toLowerCase();
export function projectionKey(view: ProjectionKey) { return canonical([view.target, view.audience, view.snapshot]); }

export function openProjectionFiles(paths: readonly string[]): QueryProjection {
  const indexes = new Map<string, ReturnType<typeof queryFile>>();
  for (const path of paths) {
    const file: ProjectionFile = JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(readFileSync(path)));
    const key = projectionKey(file.view);
    if (file.view.format !== projectionFormat || !Array.isArray(file.events) ||
        projectionFile(file.view, file.events).digest !== file.digest || indexes.has(key)) {
      throw new Error('Invalid or duplicate projection file');
    }
    indexes.set(key, queryFile(file));
  }
  return request => indexes.get(projectionKey(request))?.(request);
}

function labels(row: ProjectedMember) {
  const field = row.payload.field;
  const plain = row.member.kind === 'record' || row.member.kind === 'scenario' ? [row.member.name, ...row.aliases] : [];
  return [...plain, ...field ? [row.member.page + '.' + field.name] : []].map(term);
}

function queryFile(file: ProjectionFile): QueryProjection {
  const kinds = Map.groupBy(file.events, event => event.kind);
  const members = new Map((kinds.get('member') ?? []).flatMap(event => event.kind === 'member' ? [[event.value.member.id, event]] : []));
  const exact = new Map([...members.values()].map(event => [event.value.member.ref, event]));
  return ({ select }) => {
    let events: ProjectionEvent[] = [];
    switch (select.kind) {
      case 'inspect': break;
      case 'member': {
        const byRef = select.refs.flatMap(ref => members.get(ref) ?? exact.get(ref) ?? []);
        const byName = select.names?.length ? [...members.values()].filter(row =>
          labels(row.value).some(label => select.names!.includes(label))) : [];
        events = [...new Set([...byRef, ...byName])];
        break;
      }
      case 'rule':
        events = (kinds.get('rule') ?? []).filter(event => {
          if (event.kind !== 'rule') return false;
          const { id, controls, event: when, stage } = event.value;
          return select.ids.includes(id) || !!select.point && controls !== undefined &&
            (!controls || controls === select.point.controls) && (!when || when === select.point.event) &&
            (!stage || stage === select.point.stage);
        });
        break;
      case 'edge':
        events = [...(kinds.get('edge') ?? []).filter(event => event.kind === 'edge' &&
          (!select.relation || event.value.edge.relation === select.relation) && (select.direction === 'out'
            ? select.roots.includes(event.value.edge.from)
            : select.roots.includes(event.value.edge.to) ||
              !!event.value.finishOwner && select.roots.includes(event.value.finishOwner))),
        ...(kinds.get('gap') ?? []).filter(event => event.kind === 'gap' && event.direction === select.direction &&
          (!select.relation || event.relation === select.relation) && select.roots.includes(event.root))];
        break;
      case 'priority':
        events = (kinds.get('priority') ?? []).filter(event => event.kind === 'priority' && select.rules.includes(event.rule));
        break;
      case 'evidenceUse':
        events = (kinds.get('evidenceUse') ?? []).filter(event => event.kind === 'evidenceUse' && select.proofs.includes(event.proof));
        break;
      case 'search':
        events = [...members.values()].filter(row => (select.types === undefined || select.types.includes(row.value.member.type)) &&
          select.terms.some(word => term(row.value.searchText ?? '').includes(word)));
        break;
    }
    return { view: file.view, events, complete: true };
  };
}
