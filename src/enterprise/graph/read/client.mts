import { randomUUID } from 'node:crypto';
import { ProjectionReadFailure, type ProjectionFailureStatus, type ProjectionKey, type ProjectionQuery,
  type ProjectionSlice, type QueryProjection } from '../../../ports/enterprise-reading.mjs';
import type { ProjectionEvent } from '../../../ports/projection.mjs';
import { object } from '../../../knowledge/model/semantics.mjs';
import { canonical } from '../../../shared/values.mjs';
import { normalized } from '../../../shared/search-terms.mjs';
import { eventKey } from '../../../shared/projection-events.mjs';
import { projectionSelects } from '../../../shared/projection-query.mjs';
import { notifyGraph, type GraphConnection, type GraphDiagnostic, type GraphHealthOptions, type GraphReporter } from '../shared/connection.mjs';
import { graphEvent, graphView, hash } from '../shared/encoding.mjs';
import { graphHealthTransport, graphTransport } from '../shared/transport.mjs';

type Select = ProjectionQuery['select'];
type Reply = ReturnType<ReturnType<typeof graphTransport>['request']>;
type Visit = { view?: ProjectionSlice['view']; digest?: string; events: Map<string, string> };
const exact = /^(?:[a-f0-9]{40}|[a-f0-9]{64})\/(.+?)(?:@\d+)?$/;
const uniq = (values: string[]) => [...new Set(values)];
const normalizedList = (values: string[]) => uniq(values.map(normalized).filter(Boolean));

export class GraphReadError extends ProjectionReadFailure {
  constructor(status: ProjectionFailureStatus, readonly diagnostic: GraphDiagnostic) {
    super(status);
  }
}

function branches(select: Select): Select[] {
  switch (select.kind) {
    case 'member': {
      const refs = uniq(select.refs);
      const names = normalizedList(select.names ?? []);
      return [...refs.length ? [{ kind: 'member', refs } satisfies Select] : [],
        ...names.length ? [{ kind: 'member', refs: [], names } satisfies Select] : []];
    }
    case 'rule': return [...select.ids.length ? [{ kind: 'rule', ids: uniq(select.ids) } satisfies Select] : [],
      ...select.point ? [{ kind: 'rule', ids: [], point: select.point } satisfies Select] : []];
    case 'search': return normalizedList(select.terms).map(term => ({ ...select, terms: [term] }));
    case 'edge': return select.roots.length ? [{ ...select, roots: uniq(select.roots) }] : [];
    case 'priority': return select.rules.length ? [{ ...select, rules: uniq(select.rules) }] : [];
    case 'evidenceUse': return select.proofs.length ? [{ ...select, proofs: uniq(select.proofs) }] : [];
    case 'inspect': return [select];
  }
}

function halves(select: Select): Select[] {
  function split(values: string[], make: (items: string[]) => Select) {
    const at = Math.ceil(values.length / 2);
    return values.length > 1 ? [make(values.slice(0, at)), make(values.slice(at))] : [];
  }
  switch (select.kind) {
    case 'member': return select.names?.length ? split(select.names, names => ({ ...select, names })) :
      split(select.refs, refs => ({ ...select, refs }));
    case 'rule': return split(select.ids, ids => ({ ...select, ids }));
    case 'edge': return split(select.roots, roots => ({ ...select, roots }));
    case 'priority': return split(select.rules, rules => ({ ...select, rules }));
    case 'evidenceUse': return split(select.proofs, proofs => ({ ...select, proofs }));
    default: return [];
  }
}
function wire(select: Select) {
  if (select.kind === 'member') return { ...select, refs: uniq(select.refs.map(ref => exact.exec(ref)?.[1] ?? ref)) };
  // The core treats missing event and stage on a stored rule as wildcards. The graph's point filters are exact.
  if (select.kind === 'rule' && select.point) return { ...select, point: { controls: select.point.controls } };
  return select;
}

const expectedKinds: Record<Select['kind'], readonly ProjectionEvent['kind'][]> = {
  inspect: [], member: ['member'], edge: ['edge', 'gap'], rule: ['rule'], priority: ['priority'],
  evidenceUse: ['evidenceUse'], search: ['member'],
};
export type GraphReadOptions = {
  connection: GraphConnection;
  authorize: (key: ProjectionKey) => boolean;
  report?: GraphReporter;
};

function diagnostic(report: GraphReporter | undefined, reply: Reply, status: GraphDiagnostic['status'], reason?: GraphDiagnostic['reason'],
    serviceStatus?: GraphDiagnostic['serviceStatus']) {
  const { requestId, operation, elapsedMs, httpStatus } = reply;
  const info = { requestId, operation, elapsedMs, httpStatus, status, reason, serviceStatus };
  notifyGraph(report, info);
  return info;
}
type Failure = (reply: Reply, status: ProjectionFailureStatus, reason: GraphDiagnostic['reason'], serviceStatus?: string) => never;
function successful(reply: Reply, fail: Failure) {
  if (reply.httpStatus === 401 || reply.httpStatus === 403) fail(reply, 'denied', 'http');
  if (reply.httpStatus !== undefined && (reply.httpStatus < 200 || reply.httpStatus >= 300)) {
    fail(reply, 'unavailable', 'http');
  }
  if ('reason' in reply) fail(reply, 'unavailable', reply.reason);
  const body = reply.body;
  if (!object(body)) fail(reply, 'unavailable', 'invalid_reply');
  switch (body.status) {
    case 'ok': return body;
    case 'denied': return fail(reply, 'denied', 'service', 'denied');
    case 'version_mismatch': return fail(reply, 'version_mismatch',
      body.view === null && Array.isArray(body.events) && body.events.length === 0 ? 'snapshot_missing' : 'service',
      'version_mismatch');
    case 'error': return fail(reply, 'unavailable', 'service', 'error');
    default: return fail(reply, 'unavailable', 'invalid_reply');
  }
}

/** Probe only GET /api/health. No snapshot selection, scope or credentials are involved. */
export function probeGraphHealth(options: GraphHealthOptions, report?: GraphReporter) {
  const transport = graphHealthTransport(new URL('./worker.mjs', import.meta.url), options);
  try {
    const reply = transport.request();
    successful(reply, (row, status, reason, serviceStatus) => {
      throw new GraphReadError(status, diagnostic(report, row, status, reason, serviceStatus));
    });
    diagnostic(report, reply, 'ok', undefined, 'ok');
    return { status: 'ok' as const, observedAt: new Date().toISOString() };
  } finally { transport.close(); }
}
export function createGraphReader({ connection, authorize, report }: GraphReadOptions) {
  const transport = graphTransport(new URL('./worker.mjs', import.meta.url), connection);
  const trial = connection.trial && { ...connection.trial };
  let head: { key: string; view: ProjectionSlice['view']; projectionDigest?: string } | undefined;

  const observe = (reply: Reply, status: GraphDiagnostic['status'], reason?: GraphDiagnostic['reason'], serviceStatus?: string | number) =>
    diagnostic(report, reply, status, reason, serviceStatus);
  const fail: Failure = (reply, status, reason, serviceStatus) => {
    throw new GraphReadError(status, observe(reply, status, reason, serviceStatus));
  };
  function exactSelection(key: ProjectionKey, select: Select, visit: Visit): ProjectionSlice {
    const reply = transport.request('query', { op: 'select', ...key, select: wire(select) });
    const body = successful(reply, fail);
    const { view, events, complete, projectionDigest } = body;
    if (!graphView(view) || typeof complete !== 'boolean' || !Array.isArray(events) ||
        projectionDigest !== undefined && !hash(projectionDigest)) fail(reply, 'unavailable', 'invalid_reply');
    if (view.target !== key.target || view.audience !== key.audience || view.snapshot !== key.snapshot ||
        visit.view && canonical(visit.view) !== canonical(view)) fail(reply, 'version_mismatch', 'service');
    if (projectionDigest !== undefined && visit.digest !== undefined && projectionDigest !== visit.digest) {
      fail(reply, 'inconsistent', 'invalid_reply');
    }
    const seen = new Set<string>();
    const matches: ProjectionEvent[] = [];
    for (const event of events) {
      if (!graphEvent(event) || !expectedKinds[select.kind].includes(event.kind)) fail(reply, 'inconsistent', 'invalid_reply');
      const id = eventKey(event);
      const data = canonical(event);
      const prior = visit.events.get(id);
      if (seen.has(id) || prior !== undefined && prior !== data) fail(reply, 'inconsistent', 'invalid_reply');
      seen.add(id);
      visit.events.set(id, data);
      if (projectionSelects(select, event)) matches.push(event);
    }
    visit.view = view;
    visit.digest ??= projectionDigest;
    observe(reply, complete ? 'ok' : 'partial', complete ? undefined : 'truncated', 'ok');
    return { view, events: matches, complete, projectionDigest };
  }
  function leg(key: ProjectionKey, select: Select, visit: Visit): ProjectionSlice {
    const slice = exactSelection(key, select, visit);
    const split = slice.complete ? [] : halves(select);
    return split.length ? merge(split.map(part => leg(key, part, visit))) : slice;
  }
  function merge(slices: ProjectionSlice[]): ProjectionSlice {
    const first = slices[0]!;
    const events = new Map<string, ProjectionEvent>();
    for (const slice of slices) for (const item of slice.events) events.set(eventKey(item), item);
    return { view: first.view, events: [...events.values()], complete: slices.every(slice => slice.complete),
      projectionDigest: slices.every(slice => slice.projectionDigest === first.projectionDigest) ? first.projectionDigest : undefined };
  }

  const query: QueryProjection = request => {
    const key = { target: request.target, audience: request.audience, snapshot: request.snapshot };
    if (trial && (key.target !== trial.target || key.audience !== trial.audience) || !authorize(key)) {
      const info: GraphDiagnostic = { requestId: randomUUID(), operation: 'query', elapsedMs: 0, status: 'denied', reason: 'scope' };
      notifyGraph(report, info);
      throw new GraphReadError('denied', info);
    }
    const visit: Visit = { events: new Map() };
    const parts = branches(request.select);
    const signature = canonical(key);
    if (!parts.length && head?.key === signature) return { view: head.view, events: [], complete: true,
      projectionDigest: head.projectionDigest };
    const read = parts.length ? merge(parts.map(select => leg(key, select, visit))) :
      exactSelection(key, { kind: 'inspect' }, visit);
    if (read.complete) head = { key: signature, view: read.view, projectionDigest: read.projectionDigest };
    return read;
  };
  return {
    query,
    health() {
      const reply = transport.request('health');
      successful(reply, fail);
      observe(reply, 'ok', undefined, 'ok');
      return { status: 'ok' as const, observedAt: new Date().toISOString() };
    },
    close() { head = undefined; transport.close(); },
  };
}
