import { canonical, digest, Problem } from '../shared/values.mjs';
import { project } from '../knowledge/projection/legacy-reading.mjs';
import type { Manifest, Page, Piece } from '../ports/legacy-reading.mjs';
import type { RecordPage } from '../knowledge/records.mjs';
import type { Candidate, Content, FormalStamp, State, Group, Target, Plan } from './contracts.mjs';

export function contents(view?: Manifest) {
  return (view?.pages.filter(page => page.semantic) ?? []) as Content[];
}

export function blocked(state: State, snapshot: string, object: string) {
  return state.blocked?.some(entry => typeof entry === 'string' ? entry === snapshot
    : entry.snapshot === snapshot && entry.object === object) ?? false;
}

export function superseded(state: State, candidate: Candidate, item: Candidate['groups'][number]) {
  return item.superseded ?? state.candidates.slice(state.candidates.indexOf(candidate) + 1).some(other =>
    other.groups.some(row => row.group.objects.some(id => item.group.objects.includes(id))));
}

export function inFlight(target: Target, state: State) {
  return state.candidates.flatMap(candidate => candidate.groups.filter(item =>
    !item.promoted && (target.mode === 'replace' || !superseded(state, candidate, item))));
}

export function signature(pages: Content[]) {
  return digest(canonical(pages.map(page => page.coverageVersion === undefined ? [page.object, page.semantic] :
    [page.object, page.semantic, page.coverageVersion]).sort()));
}

export function allowedObjects(target: Target) {
  return target.partition ? target.partition.map(page => page.object).filter(id => !target.allowed || target.allowed.includes(id))
    : target.allowed;
}

export function canonicalScope(target: Target, state: State) {
  const withdrawals = state.blocked?.filter(entry => typeof entry === 'string' || !entry.inherited);
  const scope: unknown[] = [target.allowed, target.together, target.migrations, state.withdrawn, state.floor, withdrawals];
  if (target.partition) scope.push(['partition', ...target.partition.map(({ object,path }) => [object,path]).sort()]);
  if (target.readback?.projection) scope.push(['projection-readback']);
  if (target.coverageGaps) scope.push(['coverage-gaps']);
  return digest(canonical(target.readback ? [...scope, ['readback', target.readback.commitment]] : scope));
}

export function projection(target: Target, revision: string, records: RecordPage[], state: State, pages?: ReadonlySet<string>,
    stamps?: ReadonlyMap<string, FormalStamp>) {
  const blocked = new Set(state.withdrawn);
  const selected = allowedObjects(target);
  const allowed = records.filter(row => (!selected || selected.includes(row.id)) && !blocked.has(row.id))
    .map(row => row.id);
  const projected = records.map(row => ({ ...row, claims: row.claims?.filter(clause => !blocked.has(row.id + '/' + clause.id)) }));
  const release = project(projected, {
    target: target.id, audience: target.audience, version: revision, snapshot: revision, allowed, delivery: { pages },
  });
  if (blocked.size || target.partition) release.manifest.limited = true;
  const commitment = target.readback?.commitment;
  return { ...release, pages: contents(release.manifest).map(page => {
    const input = stamps?.get(page.object);
    const coverageVersion = target.coverageVersions && Object.hasOwn(target.coverageVersions, page.object)
      ? target.coverageVersions[page.object] : undefined;
    return { ...page, ...(commitment ? { commitment } : {}), ...(input ? { input } : {}),
      ...(coverageVersion === undefined ? {} : { coverageVersion }) };
  }) };
}

export class NeedsPublicationContext extends Error {}

export function plan(target: Target, revision: string, records: RecordPage[], state: State, selected: string[],
    rollback: boolean, affected?: ReadonlySet<string>, stamps?: ReadonlyMap<string, FormalStamp>,
    blobsRead = records.length, completeRecords = true): { proposal: Plan; pieces: Piece[] } {
  const next = projection(target, revision, records, state, affected, stamps);
  const old = new Map(contents(state.active).map(row => [row.object, row]));
  for (const entry of inFlight(target, state)) {
    for (const removed of entry.group.removed) old.delete(removed);
    for (const page of entry.group.pages) old.set(page.object, page);
  }
  const previous = new Map(contents(state.active).map(page => [page.object, page]));
  const fresh = new Map(affected ? [...previous].filter(([id]) => !affected.has(id)) : []);
  for (const row of next.pages) fresh.set(row.object, row);
  const objects = new Set([...old.keys(), ...previous.keys(), ...fresh.keys()]);
  const diff = [...objects].filter(id => previous.get(id)?.semantic !== fresh.get(id)?.semantic ||
    previous.get(id)?.commitment !== fresh.get(id)?.commitment ||
    old.get(id)?.semantic !== fresh.get(id)?.semantic || old.get(id)?.commitment !== fresh.get(id)?.commitment ||
    previous.get(id)?.coverageVersion !== fresh.get(id)?.coverageVersion ||
    old.get(id)?.coverageVersion !== fresh.get(id)?.coverageVersion ||
    previous.get(id)?.includes.some(key => !!state.floor[key] && (previous.get(id)?.version !== revision ||
      blocked(state, state.active!.snapshot, key))));
  const links = new Map<string, Set<string>>();
  const register = (item: string, object: string) => {
    const pages = links.get(item) ?? new Set<string>();
    pages.add(object);
    links.set(item, pages);
  };
  const keys = new Map<string, Set<string>>();
  for (const id of objects) {
    const refs = new Set([id, ...old.get(id)?.includes ?? [], ...previous.get(id)?.includes ?? [], ...fresh.get(id)?.includes ?? []]);
    keys.set(id, refs);
    for (const key of refs) register(key, id);
  }
  for (const key of selected) if (!links.has(key)) throw new Problem('invalid_arguments', '所选知识未登记');
  const together = [...target.together ?? [], ...target.migrations ?? []];
  for (const set of together) {
    for (const key of set) for (const id of links.get(key) ?? []) {
      for (const other of set) keys.get(id)?.add(other);
    }
  }
  const allGroups: Group[] = [];
  const visited = new Set<string>();
  const differences = new Set(diff);
  const changedEvidence = new Set(diff.filter(id => !(fresh.get(id) ?? previous.get(id))?.name));
  for (const id of diff) {
    if (visited.has(id)) continue;
    const group = new Set([id]);
    for (const node of group) {
      visited.add(node);
      for (const key of keys.get(node) ?? []) for (const other of links.get(key) ?? []) {
        if (differences.has(other) || changedEvidence.has(key) || !fresh.get(other)?.name ||
            together.some(set => set.includes(key))) group.add(other);
      }
    }
    const members = [...group].sort();
    if (affected && members.some(object => !affected.has(object))) {
      if (!completeRecords) throw new NeedsPublicationContext();
      return plan(target, revision, records, state, selected, rollback, undefined, stamps, blobsRead);
    }
    const groupId = digest(canonical(members));
    const pages = members.flatMap(object => {
      const page = fresh.get(object);
      const earlier = previous.get(object);
      if (!page) return [];
      const shared = !page.name && earlier?.semantic === page.semantic;
      return [{ ...page, group: groupId, refs: shared ? [...new Set([...page.refs, ...earlier.refs])] : page.refs,
        evidence: shared ? [...new Map([...page.evidence, ...earlier.evidence].map(row => [row.ref, row])).values()] : page.evidence }];
    });
    allGroups.push({ id: groupId, objects: members, pages, removed: members.filter(object => !fresh.has(object)) });
  }
  const groups = allGroups.filter(group => !selected.length || selected.some(key =>
    group.objects.some(id => keys.get(id)?.has(key))));
  const omitted = allGroups.filter(group => !groups.includes(group)).flatMap(group => group.objects);
  const scope = canonicalScope(target, state);
  const data = { target: target.id, audience: target.audience, revision, scope, baseline: state.active?.snapshot ?? null,
    groups, rollback, omitted, limited: !!next.manifest.limited, projection: signature([...fresh.values()]) };
  const proposal: Plan = { ...data, work: { mode: affected ? 'incremental' : 'full', blobsRead, pagesProjected: next.pages.length }, key: digest(canonical([data.target, data.audience, data.revision, data.scope,
    data.baseline, groups, rollback])) };
  return { proposal, pieces: next.pieces };
}

export function index(target: string, audience: string, snapshot: string, pages: Content[], limited: boolean) {
  const manifest: Manifest = { target, audience, snapshot, pages: [...pages], paths: [], limited, empty: [] };
  const known = new Set(pages.map(page => page.object));
  const edges = new Map<string, Set<string>>();
  for (const page of pages) for (const other of page.links ?? []) {
    if (!known.has(other)) continue;
    for (const [a, b] of [[page.object, other], [other, page.object]] as const) {
      const links = edges.get(a) ?? new Set<string>();
      links.add(b);
      edges.set(a, links);
    }
  }
  for (const page of pages) {
    const visited = new Set([page.object]);
    const paths = [[page.object]];
    for (const path of paths) for (const node of edges.get(path.at(-1)!) ?? []) {
      if (visited.has(node)) continue;
      visited.add(node);
      const next = [...path, node];
      paths.push(next);
      manifest.paths.push(next);
    }
  }
  const keys = new Set(pages.flatMap(page => [...page.keys ?? [], ...page.used?.map(row => row.key) ?? []]));
  const pieces: Piece[] = [];
  for (const key of keys) {
    const object = 'depends/' + key;
    const entries = new Map<string, { clause: string; label: string; pages: string[] }>();
    const evidence: Page['evidence'] = [];
    for (const page of pages) for (const row of page.used ?? []) {
      if (row.key !== key) continue;
      const entry = entries.get(row.clause) ?? { clause: row.clause, label: row.label, pages: [] };
      entry.pages.push(page.object);
      entries.set(row.clause, entry);
      const ref = page.version + '/' + row.clause;
      if (!evidence.some(item => item.ref === ref)) evidence.push({ ref, supports: row.label, locator: row.clause });
    }
    if (!entries.size) {
      manifest.empty!.push(object);
      continue;
    }
    const content = object + '\n\n\x60\x60\x60kb-used-by\n' + JSON.stringify({ key, used_by: [...entries.values()] }) +
      '\n\x60\x60\x60\n';
    const header = { object, version: snapshot, digest: digest(content), count: 1 };
    manifest.pages.push({ ...header, refs: [], evidence });
    pieces.push({ ...header, index: 1, content });
  }
  return { manifest, pieces };
}
