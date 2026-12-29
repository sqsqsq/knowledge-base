import { projectionFileQuery } from '../shared/projection-query.mjs';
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
  const readable = (id: string, accesses: string[]) => permitted.has(id) && accesses.every(key => permitted.has(key));
  return {
    members: members.filter(row => readable(row.member.id, row.accesses)).map(row => row.member),
    rules: events.flatMap(event => event.kind === 'rule' && readable(event.value.id, event.value.accesses) ? [event] : []),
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
  const { target, audience, projectionSnapshot: snapshot } = request;
  if (!snapshot) return;
  const key = { target, audience, snapshot };
  const expected = binding.expected(key);
  if (!expected || expected.view.format !== projectionFormat || expected.view.target !== target ||
      expected.view.audience !== audience || expected.view.snapshot !== snapshot ||
      projectionFile(expected.view, expected.events).digest !== expected.digest ||
      new Set(expected.events.map(eventKey)).size !== expected.events.length) return;

  const reference = projectionFileQuery(expected);
  const view = canonical(expected.view);
  function matches(select: Select) {
    const query = { ...key, access, select };
    const wanted = reference(query)!;
    const actual = binding.query(query);
    return actual?.complete === true && canonical(actual.view) === view &&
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
  if (!matches({ kind: 'inspect' })) return;
  for (const refs of batches([...members.keys(), ...request.removed, ...deleted.map(row => row.id)])) {
    if (!matches({ kind: 'member', refs })) return;
  }
  // Ask for exact references separately so a backend answering only stable ids cannot pass.
  for (const refs of batches([...members.values(), ...deleted].map(row => row.ref))) {
    if (!matches({ kind: 'member', refs })) return;
  }

  const relations = new Map<string, { direction: 'in' | 'out'; relation: string; roots: Set<string> }>();
  function addRoots(direction: 'in' | 'out', relation: string, roots: Iterable<string>) {
    const key = canonical([direction, relation]);
    const prior = relations.get(key);
    if (prior) for (const root of roots) prior.roots.add(root);
    else relations.set(key, { direction, relation, roots: new Set(roots) });
  }
  for (const direction of ['in', 'out'] as const) {
    addRoots(direction, '', [...members.keys(), ...request.removed]);
  }
  const rules = new Set<string>();
  const proofs = new Set([...members.values()].filter(row => row.type === 'Evidence').map(row => row.id));
  const points = new Map<string, NonNullable<Extract<Select, { kind: 'rule' }>['point']>>();
  for (const event of [...expected.events, ...previous.rules]) {
    switch (event.kind) {
      case 'edge': {
        const { edge, finishOwner } = event.value;
        addRoots('out', edge.relation, [edge.from]);
        const ends = finishOwner ? [edge.to, finishOwner] : [edge.to];
        addRoots('in', edge.relation, ends);
        addRoots('in', '', ends);
        break;
      }
      case 'gap':
        addRoots(event.direction, event.relation, [event.root]);
        addRoots(event.direction, '', [event.root]);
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
  for (const { direction, relation, roots } of relations.values()) {
    // A combined read can hide an error in the ordinary single-root lookup.
    for (const subset of batches(roots, relation ? 1 : batchSize)) {
      if (!matches({ kind: 'edge', direction, relation, roots: subset })) return;
    }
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
  return expected.digest;
}
