import { canonical } from '../../shared/values.mjs';
import type { Task } from './item.mjs';
import type { Production } from './io.mjs';
import type { Transfer } from '../../knowledge/reconstruction/transfer.mjs';
import type { Row, Work } from '../../knowledge/inventory.mjs';

export function unlinkedRevisions(previous: Task | undefined, next: Task, linked: Production['sources']['linked']) {
  const sources = new Map(previous?.sources.map(source => [source.id, source]));
  const unlinked = new Set<string>();
  for (const source of next.sources) {
    const old = sources.get(source.id);
    if (old && !linked(old, source)) unlinked.add(source.id);
  }
  return unlinked;
}

function meaning(route: Transfer | undefined) {
  if (!route) return;
  return canonical([
    route.status, route.steps.map(step => step.coverage === 'outside_scope' ? step :
      { source: step.source, path: step.path, entry: step.entry, coverage: step.coverage }),
    route.traces.map(trace => canonical({ origin: trace.origin,
      visits: trace.visits.map(({ evidence: _, ...visit }) => visit) })).sort(),
    route.limitations.slice().sort(),
  ]);
}

const point = (source?: string, path?: string, entry?: string) => canonical([source, path, entry]);

type ImpactTask = { scan?: { inventory: Row[]; items: Pick<Work, 'item' | 'rows'>[]; transfers?: Transfer[] } };

function exits(task: ImpactTask) {
  const rows = new Map(task.scan?.inventory.filter(row => row.kind === 'exit').map(row => [row.id, row]));
  return new Map(task.scan?.items.map(work => [work.item, work.rows.map(id => rows.get(id)).find(row => row)]));
}

const address = (row: Row) => point(row.source, row.path, row.entry);

export function sourceImpact(previous: ImpactTask, next: ImpactTask, unlinked: Set<string>) {
  const before = new Map(previous.scan?.transfers?.map(route => [route.id, route]));
  const after = new Map(next.scan?.transfers?.map(route => [route.id, route]));
  const changes = new Set<string>();
  const lineage = new Set<string>();
  const changed = [];
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const a = before.get(id);
    const b = after.get(id);
    const steps = [...a?.steps ?? [], ...b?.steps ?? []].filter(step => step.coverage !== 'outside_scope');
    if (steps.some(step => unlinked.has(step.source))) {
      for (const step of steps) lineage.add(point(step.source, step.path, step.entry));
    }
    if (meaning(a) === meaning(b)) continue;
    changed.push({ id, result: !a ? '新增' : !b ? '退役' : '变化', before: a?.status, after: b?.status });
    for (const step of steps) changes.add(point(step.source, step.path, step.entry));
  }
  const oldItems = changes.size || unlinked.size ? exits(previous) : new Map<string, Row>();
  const newItems = changes.size || unlinked.size ? exits(next) : new Map<string, Row>();
  return {
    fieldRoutes: changed,
    unlinkedSources: [...unlinked].sort(),
    forWork(previousItem: string, currentItem?: string) {
      const related = [oldItems.get(previousItem), currentItem ? newItems.get(currentItem) : undefined]
        .filter((exit): exit is Row => !!exit);
      return {
        fieldsChanged: related.some(exit => changes.has(address(exit))),
        lineageChanged: related.some(exit => lineage.has(address(exit)) || !!exit.source && unlinked.has(exit.source)),
      };
    },
  };
}

export function attachFieldEvidence(task: Task) {
  const scan = task.scan;
  if (!scan?.transfers?.length) return;
  const rows = new Map(scan.inventory.map(row => [row.id, row]));
  const byAddress = new Map<string, Set<string>>();
  for (const transfer of scan.transfers) {
    const evidence = new Set(transfer.traces.flatMap(trace => trace.visits.flatMap(visit => visit.evidence)));
    for (const step of transfer.steps) {
      if (step.coverage !== 'fixed') continue;
      const id = point(step.source, step.path, step.entry);
      const entry = byAddress.get(id) ?? new Set<string>();
      for (const ref of evidence) entry.add(ref);
      byAddress.set(id, entry);
    }
  }
  for (const work of scan.items) {
    const exit = work.rows.map(id => rows.get(id)).find(row => row?.kind === 'exit');
    const basis = exit && byAddress.get(point(exit.source, exit.path, exit.entry));
    if (basis?.size) work.evidence = [...new Set([...work.evidence, ...basis])];
  }
}
