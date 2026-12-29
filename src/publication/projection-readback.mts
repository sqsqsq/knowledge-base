import { projectionEdgeRoots, projectionFileQuery } from '../shared/projection-query.mjs';
import type { ProjectionFile, ProjectionQuery } from '../ports/enterprise-reading.mjs';
import { projectionFormat } from '../ports/enterprise-reading.mjs';
import type { PublicationReadback, ReadbackRequest } from '../ports/publication.mjs';
import { eventKey, projectionFile } from '../shared/projection-events.mjs';
import { canonical } from '../shared/values.mjs';
import { validView } from '../knowledge/domain/view.mjs';

type Select = ProjectionQuery['select'];
const batchSize = 128;

function* batches(values: Iterable<string>, size = batchSize) {
  const ids = [...new Set(values)];
  for (let start = 0; start < ids.length; start += size) yield ids.slice(start, start + size);
}

function previousSelections(file: ProjectionFile | undefined, access: ProjectionQuery['access']) {
  const allowed = access.allowed && new Set(access.allowed);
  const withdrawn = new Set(access.withdrawn);
  const events = file?.events ?? [];
  const members = events.flatMap(event => event.kind === 'member' ? [event.value] : []);
  const permitted = new Set(members.flatMap(({ member }) =>
    (!allowed || allowed.has(member.page)) && !withdrawn.has(member.id) && !withdrawn.has(member.page) ? [member.id] : []));
  const readable = (id: string, accesses: string[] = []) => permitted.has(id) && accesses.every(key => permitted.has(key));
  return {
    members: members.filter(row => readable(row.member.id, row.accesses)).map(row => row.member),
    selected: events.filter(event => {
      switch (event.kind) {
        case 'rule': return readable(event.value.id, event.value.accesses);
        case 'edge': return readable(event.value.owner, event.value.accesses) && readable(event.value.edge.from);
        case 'gap': return readable(event.owner);
        case 'priority': return readable(event.rule, event.accesses);
        case 'evidenceUse': return readable(event.proof) && readable(event.member);
        default: return false;
      }
    }),
  };
}

export function checkDomain(binding: NonNullable<PublicationReadback['domain']>, { target, audience, projectionSnapshot: snapshot }: ReadbackRequest) {
  if (!snapshot) return false;
  const [expected, actual] = [binding.expected, binding.query].map(read => read({ target, audience, snapshot }));
  // A version without judgements has none to show. Anything else, on either side only, has not been confirmed.
  if (expected === undefined && actual === undefined) return true;
  return validView(expected) && validView(actual) && expected.target === target && expected.audience === audience &&
    expected.snapshot === snapshot && actual.digest === expected.digest;
}

export function checkProjection(
  binding: NonNullable<PublicationReadback['projection']>,
  request: ReadbackRequest,
  access: ProjectionQuery['access'],
  previousSnapshot = request.baseline,
) {
  return verifiedProjection(binding, request, access, previousSnapshot)?.digest;
}

export function verifiedProjection(
  binding: NonNullable<PublicationReadback['projection']>,
  request: ReadbackRequest,
  access: ProjectionQuery['access'],
  previousSnapshot = request.baseline,
) {
  const { target, audience, projectionSnapshot: snapshot } = request;
  if (!snapshot) return;
  const key = { target, audience, snapshot };
  const expected = binding.expected(key);
  if (!expected || expected.view.format !== projectionFormat || expected.view.target !== target ||
      expected.view.audience !== audience || expected.view.snapshot !== snapshot ||
      projectionFile(expected.view, expected.events).digest !== expected.digest ||
      new Set(expected.events.map(eventKey)).size !== expected.events.length) return;

  const reference = projectionFileQuery(expected, true);
  const view = canonical(expected.view);
  const digest = expected.digest;
  function matches(select: Select) {
    const query = { ...key, access, select };
    const wanted = reference(query)!;
    const actual = binding.query(query);
    return actual?.complete === true && Array.isArray(actual.events) && canonical(actual.view) === view &&
      (actual.projectionDigest === undefined || actual.projectionDigest === digest) &&
      canonical(actual.events.map(canonical).sort()) === canonical(wanted.events.map(canonical).sort());
  }

  const members = new Map(expected.events.flatMap(event =>
    event.kind === 'member' ? [[event.value.member.id, event.value.member] as const] : []));
  if (request.members.some(row => members.get(row.object)?.revision !== row.revision) ||
      request.removed.some(id => members.has(id))) return;
  const before = previousSnapshot && previousSnapshot !== snapshot
    ? binding.expected({ ...key, snapshot: previousSnapshot }) : undefined;
  if (before && (before.view.target !== target || before.view.audience !== audience ||
      before.view.snapshot !== previousSnapshot || before.view.format !== projectionFormat)) return;
  const previous = previousSelections(before, access);
  const deleted = previous.members.filter(row => !members.has(row.id));
  const supersededRefs = previous.members.filter(row => members.get(row.id)?.ref !== row.ref).map(row => row.ref);
  if (!matches({ kind: 'inspect' })) return;
  for (const refs of batches([...members.keys(), ...request.removed, ...deleted.map(row => row.id)])) {
    if (!matches({ kind: 'member', refs })) return;
  }
  // A current ref can mask an incorrect stable-id fallback for an older ref in the same request.
  for (const refs of batches([...members.values()].map(row => row.ref))) {
    if (!matches({ kind: 'member', refs })) return;
  }
  for (const refs of batches(supersededRefs)) {
    if (!matches({ kind: 'member', refs })) return;
  }

  const relations = new Map<string, { direction: 'in' | 'out'; relation: string; roots: Set<string> }>();
  const related = { in: new Set<string>(), out: new Set<string>() };
  function addRoots(direction: 'in' | 'out', relation: string, roots: readonly string[]) {
    for (const root of roots) related[direction].add(root);
    if (!relation) return;
    const key = canonical([direction, relation]);
    const prior = relations.get(key);
    if (prior) for (const root of roots) prior.roots.add(root);
    else relations.set(key, { direction, relation, roots: new Set(roots) });
  }
  const rules = new Set<string>();
  const proofs = new Set([...members.values()].filter(row => row.type === 'Evidence').map(row => row.id));
  const points = new Map<string, NonNullable<Extract<Select, { kind: 'rule' }>['point']>>();
  for (const event of [...expected.events, ...previous.selected]) {
    switch (event.kind) {
      case 'edge': {
        const { relation } = event.value.edge;
        addRoots('out', relation, projectionEdgeRoots(event, 'out'));
        addRoots('in', relation, projectionEdgeRoots(event, 'in'));
        break;
      }
      case 'gap':
        addRoots(event.direction, event.relation, [event.root]);
        break;
      case 'rule': {
        const { id, controls, event: when, stage } = event.value;
        rules.add(id);
        if (controls && members.has(controls)) {
          const point = { controls, event: when, stage };
          points.set(canonical(point), point);
        }
        break;
      }
      case 'priority': rules.add(event.rule); break;
      case 'evidenceUse': proofs.add(event.proof); break;
    }
  }
  function matchesEdges(direction: 'in' | 'out', relation: string, roots: Iterable<string>, singles: ReadonlySet<string>) {
    const checked = new Set<string>();
    for (const subset of batches(roots)) {
      if (!matches({ kind: 'edge', direction, relation, roots: subset })) return false;
      if (subset.length === 1) checked.add(subset[0]!);
    }
    // A combined read can hide an error in an ordinary single-root lookup, and vice versa.
    for (const root of singles) {
      if (!checked.has(root) && !matches({ kind: 'edge', direction, relation, roots: [root] })) return false;
    }
    return true;
  }
  for (const direction of ['in', 'out'] as const) {
    if (!matchesEdges(direction, '', [...members.keys(), ...request.removed, ...related[direction]], related[direction])) return;
  }
  for (const { direction, relation, roots } of relations.values()) {
    if (!matchesEdges(direction, relation, roots, roots)) return;
  }
  for (const ids of batches(rules)) {
    if (!matches({ kind: 'rule', ids }) || !matches({ kind: 'priority', rules: ids })) return;
  }
  for (const point of points.values()) {
    if (!matches({ kind: 'rule', ids: [], point })) return;
  }
  for (const subset of batches(proofs)) {
    if (!matches({ kind: 'evidenceUse', proofs: subset })) return;
  }
  return { digest, view: JSON.parse(view) as ProjectionFile['view'] };
}
