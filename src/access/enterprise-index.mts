import { canonical, digest } from '../shared/values.mjs';
import { comparisonRefs, unversionedRef } from '../knowledge/projection/formal-identity.mjs';
import { tokens, normalized } from '../shared/search-terms.mjs';
import type { ProjectionQuery, ProjectionView, PublishedView, QueryProjection, SearchCandidates } from '../ports/enterprise-reading.mjs';
import type { ProjectionEvent, ProjectedMember } from '../ports/projection.mjs';
import type { EdgeV2, FetchedV2, ItemsV2, MemberV2, RequestV2, RuleV2, Slice } from '../ports/reading.mjs';

type Kind = ProjectionEvent['kind'];
type Event<K extends Kind> = Extract<ProjectionEvent, { kind: K }>;
type Scope = ProjectionQuery['access'];
const order = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));
const exact = /^([a-f0-9]{40}|[a-f0-9]{64})\/(.+?)(?:@\d+)?$/;
const missing = '部分内容无法在本次可读范围内核实';
const hint = '搜索命中仅供定向取证';
const uniq = <T,>(items: readonly T[]) => [...new Set(items)];
const fields = (row: ProjectedMember) => row.payload.field ? row.member.page + '.' + row.payload.field.name : undefined;

export class ProjectionMismatch extends Error {}

/** Only a well-formed answer for the bound view can describe candidates. Everything else is a channel state. */
function candidateAnswer(value: unknown, key: Pick<ProjectionView, 'target' | 'audience' | 'snapshot'>):
    { refs: string[]; complete: boolean } | { failed: 'unavailable' | 'denied' | 'version_mismatch' } {
  if (typeof value !== 'object' || value === null) return { failed: 'unavailable' };
  const row = value as Record<string, unknown>;
  if ('status' in row) return { failed: row.status === 'denied' || row.status === 'version_mismatch' ? row.status : 'unavailable' };
  if (row.target !== key.target || row.audience !== key.audience) return { failed: 'unavailable' };
  if (row.snapshot !== key.snapshot) return { failed: 'version_mismatch' };
  if (!Array.isArray(row.refs) || !row.refs.every(ref => typeof ref === 'string' && ref) ||
      row.complete !== undefined && typeof row.complete !== 'boolean') return { failed: 'unavailable' };
  return { refs: row.refs, complete: row.complete !== false };
}
type Entry<T> = { key: string; row: T };
function page<T>(rows: Entry<T>[], after: string, count: number | undefined, gaps: string[] = []): Slice<T> {
  const size = count ?? 25;
  const remaining = [...new Map(rows.map(row => [row.key, row])).values()]
    .filter(row => order(row.key, after) > 0).sort((a, b) => order(a.key, b.key));
  const selected = remaining.slice(0, size);
  return { items: selected.map(row => row.row), gaps, next: remaining.length > size ? selected.at(-1)?.key : undefined };
}

export function enterpriseIndex(view: PublishedView, access: Scope, backend: QueryProjection, candidates?: SearchCandidates) {
  const { exact: exactChannel, search: searchChannel, commitment, withdrawn: withheld, ...metadata } = view;
  return projectionIndex(metadata, access, backend, candidates && (request =>
    searchChannel === 'verified' ? candidates(request) : { status: 'unavailable' }));
}

export function projectionIndex(view: ProjectionView, access: Scope, backend: QueryProjection, candidates?: SearchCandidates) {
  const key = { target: view.target, audience: view.audience, snapshot: view.snapshot };
  const withdrawn = new Set(access.withdrawn);
  const allowed = access.allowed && new Set(access.allowed);
  const restricted = view.restricted || !!allowed || withdrawn.size > 0;
  const members = new Map<string, ProjectedMember | undefined>();
  let incomplete = false;
  const listGaps = () => incomplete ? [missing] : [];
  const viewKey = canonical(view);
  function selection(query: ProjectionQuery['select']) {
    const slice = backend({ ...key, access, select: query });
    if (slice && canonical(slice.view) !== viewKey) throw new ProjectionMismatch();
    incomplete ||= !slice?.complete;
    return { events: slice?.events ?? [], complete: slice?.complete === true };
  }
  const select = (query: ProjectionQuery['select']) => selection(query).events;
  const keep = <K extends Kind,>(events: ProjectionEvent[], kind: K): Event<K>[] =>
    events.filter((event): event is Event<K> => event.kind === kind);
  function found(events: ProjectionEvent[]) {
    const rows = keep(events, 'member').map(({ value }) => value.payload.point
      ? { ...value, member: { ...value.member, point: value.payload.point } } : value);
    for (const row of rows) {
      const { member, origin } = row;
      if (!view.revisions.includes(origin.revision) || member.revision !== origin.revision ||
          member.ref.replace(/@\d+$/, '') !== origin.revision + '/' + member.id ||
          member.digest !== digest(canonical(row.payload))) throw new ProjectionMismatch();
      const known = members.get(member.id);
      if (known && canonical(known) !== canonical(row)) throw new ProjectionMismatch();
      members.set(member.id, row);
      members.set(member.ref, row);
    }
    return rows;
  }
  function load(ids: string[]) {
    const absent = uniq(ids.filter(id => !members.has(id)));
    if (absent.length) {
      for (const id of absent) members.set(id, undefined);
      found(select({ kind: 'member', refs: absent }));
    }
  }
  function baseVisible(row: ProjectedMember | undefined): row is ProjectedMember {
    return !!row && (!allowed || allowed.has(row.member.page)) &&
      !withdrawn.has(row.member.page) && !withdrawn.has(row.member.id);
  }
  function accessVisible(ids: string[]) {
    load(ids);
    return ids.every(id => baseVisible(members.get(id)));
  }
  function visible(rows: ProjectedMember[]) {
    const base = rows.filter(baseVisible);
    load(base.flatMap(row => row.accesses));
    const filtered = base.filter(row => accessVisible(row.accesses));
    if (!restricted) return filtered;
    const proofs = filtered.filter(row => row.member.type === 'Evidence' && row.member.kind === 'record').map(row => row.member.id);
    if (!proofs.length) return filtered;
    const observed = selection({ kind: 'evidenceUse', proofs });
    const uses = Map.groupBy(keep(observed.events, 'evidenceUse'), row => row.proof);
    load([...uses.values()].flatMap(rows => rows.map(row => row.member)));
    return filtered.filter(row => {
      const links = uses.get(row.member.id);
      return links ? links.some(link => {
        const use = members.get(link.member);
        return baseVisible(use) && accessVisible(use.accesses);
      }) : observed.complete;
    });
  }
  function lookup(ref: string) {
    load([ref]);
    const raw = members.get(ref);
    const row = raw && visible([raw])[0];
    return row && { ...row.member, row };
  }
  function stale(ref: string) {
    const match = exact.exec(ref);
    return !!match && (!view.revisions.includes(match[1]!) || !!lookup(match[2]!) && !lookup(ref));
  }
  const catalog = (refs: string[], names: string[] = []) => visible(found(select({ kind: 'member', refs, names })));
  function resolve(request: RequestV2<'resolve'>, after: string): Slice<ItemsV2['resolve']> {
    const refs = uniq(request.refs ?? []);
    const names = uniq((request.names ?? []).map(normalized));
    const rows = catalog(refs, uniq([...names, ...refs.map(normalized)]));
    const matches: Entry<ItemsV2['resolve']>[] = [];
    for (const ref of refs) {
      const direct = rows.find(row => row.member.id === ref || row.member.ref === ref);
      const options = direct ? [direct] : rows.filter(row => normalized(fields(row) ?? '') === normalized(ref));
      for (const row of options) matches.push({ key: canonical(['r:' + ref, row.member.id]),
        row: { ...row.member, reason: direct ? 'ref' : 'alias' } });
    }
    for (const name of names) for (const row of rows) {
      const named = row.member.kind === 'record' || row.member.kind === 'scenario';
      const direct = named && normalized(row.member.name) === name;
      if (direct || named && row.aliases.some(alias => normalized(alias) === name) || normalized(fields(row) ?? '') === name) {
        matches.push({ key: canonical(['n:' + name, row.member.id]), row: { ...row.member, reason: direct ? 'name' : 'alias' } });
      }
    }
    const result = page(matches, after, request.pageSize, listGaps());
    return { ...result, stale: refs.some(stale) };
  }

  function search(request: RequestV2<'search'>, after: string): Slice<ItemsV2['search']> {
    const terms = tokens(request.question).slice(0, 32);
    let rows: ProjectedMember[];
    let partial = false;
    if (candidates) {
      const result: unknown = candidates({ ...key, question: request.question, types: request.filters?.types });
      const answer = candidateAnswer(result, key);
      if ('failed' in answer) return { items: [], gaps: [], failed: answer.failed };
      const { refs } = answer;
      rows = refs.length ? catalog(refs).filter(row => refs.includes(row.member.id) || refs.includes(row.member.ref)) : [];
      partial = !answer.complete || !restricted && refs.some(ref => !rows.some(row => row.member.id === ref || row.member.ref === ref));
    } else rows = terms.length ? visible(found(select({ kind: 'search', terms, types: request.filters?.types }))) : [];
    const items = rows.filter(row => !request.filters?.types || request.filters.types.includes(row.member.type)).map(row =>
      ({ key: row.member.id, row: { ...row.member, source: 'indexed_content' as const } }));
    // A limited reader cannot be told whether nothing matched or something was withheld.
    const candidateState = partial || incomplete || !items.length && (restricted || rows.length > 0) ? 'limited' as const :
      items.length ? 'hits' as const : 'empty' as const;
    return { ...page(items, after, request.pageSize, [...listGaps(), hint]), candidateState };
  }

  function dependencyKeys(root: string) {
    const row = lookup(root)?.row;
    if (row && row.member.kind !== 'field') return { ids: [row.member.id], ambiguous: false, registered: true };
    const alias = row ? fields(row) : root;
    const matching = alias ? catalog([], [normalized(alias)]).filter(item => fields(item) === alias) : [];
    return { ids: uniq([row?.member.id ?? root, ...alias ? [alias] : [], ...matching.map(item => item.member.id)]),
      ambiguous: matching.length > 1, registered: !!row || matching.length > 0 };
  }
  function edgeRows(roots: string[], relation: string, direction: 'in' | 'out') {
    const events = select({ kind: 'edge', direction, relation, roots });
    const related = keep(events, 'edge').map(event => event.value);
    load(related.flatMap(row => [row.edge.from, row.owner, ...row.accesses]));
    const valid = related.filter(row =>
      (!relation || row.edge.relation === relation) && (direction === 'out' ? roots.includes(row.edge.from)
        : roots.includes(row.edge.to) || !!row.finishOwner && roots.includes(row.finishOwner)) &&
      baseVisible(members.get(row.edge.from)) && baseVisible(members.get(row.owner)) &&
      accessVisible(row.accesses) && accessVisible(members.get(row.owner)!.accesses));
    const gap = keep(events, 'gap').some(row => row.direction === direction && roots.includes(row.root) &&
      (!relation || row.relation === relation) && !!lookup(row.owner));
    return { rows: valid.sort((a, b) => order(a.key, b.key)), gap };
  }
  function neighbors(request: RequestV2<'neighbors'>, after: string): Slice<EdgeV2> {
    if (request.roots.some(stale)) return { items: [], gaps: [], stale: true };
    const sets = request.direction === 'in' && request.relation === 'depends_on'
      ? request.roots.map(dependencyKeys)
      : request.roots.map(root => {
        const member = lookup(root);
        return { ids: member ? [member.id] : [], ambiguous: false, registered: !!member };
      });
    const roots = uniq(sets.flatMap(set => set.ids));
    const result = edgeRows(roots, request.relation, request.direction);
    const gap = result.gap || sets.some(set => set.ambiguous || !set.registered &&
      !result.rows.some(row => set.ids.includes(row.edge.to) || !!row.finishOwner && set.ids.includes(row.finishOwner)));
    return page(result.rows.map(row => ({ key: row.key, row: row.edge })), after, request.pageSize,
      uniq([...listGaps(), ...(gap ? [missing] : [])]));
  }

  function rules(ids: string[], point?: ProjectionQuery['select'] & { kind: 'rule' }) {
    const rows = keep(select(point ?? { kind: 'rule', ids }), 'rule').map(event => event.value);
    load(rows.flatMap(row => [row.id, ...row.accesses]));
    const priorities = Map.groupBy(keep(select({ kind: 'priority', rules: rows.map(row => row.id) }), 'priority'), row => row.rule);
    return rows.flatMap(stored => {
      const member = members.get(stored.id);
      if (!member || !visible([member]).length || !accessVisible(stored.accesses)) return [];
      const orders = priorities.get(stored.id) ?? [];
      load(orders.flatMap(item => item.accesses));
      const available = orders.filter(item => accessVisible(item.accesses)).map(item => item.value);
      const row: RuleV2 = { ...stored.data, member: member.member, priorities: available };
      return [{ row, limited: member.limited || available.length !== orders.length }];
    });
  }
  function rulesFor(request: RequestV2<'rulesFor'>, after: string): Slice<RuleV2> {
    if (stale(request.controls)) return { items: [], gaps: [], stale: true };
    const control = lookup(request.controls);
    if (!control) return { items: [], gaps: [missing] };
    const point = { controls: control.id, event: request.event, stage: request.stage };
    const rows = rules([], { kind: 'rule', ids: [], point });
    return page(rows.map(({ row }) => ({ key: row.member.id, row })), after, request.pageSize,
      uniq([...listGaps(), ...(rows.some(row => row.limited) ? [missing] : [])]));
  }
  function fetch(request: RequestV2<'fetch'>): Slice<FetchedV2> & { stale: boolean } {
    const refs = uniq(request.refs);
    load(refs);
    const rows = visible(refs.flatMap(ref => members.get(ref) ?? []));
    const byRule = request.projection === 'clause'
      ? new Map(rules(rows.map(row => row.member.id)).map(item => [item.row.member.id, item])) : undefined;
    const items: FetchedV2[] = [];
    let limited = rows.length !== refs.length;
    for (const row of rows) {
      const { member, payload } = row;
      const base = { member, evidence: payload.evidence };
      let item: FetchedV2 | undefined;
      switch (request.projection) {
        case 'record': if (payload.record) item = { ...base, projection: 'record', record: payload.record }; break;
        case 'evidence':
          if (member.type === 'Evidence' && payload.record) {
            item = { ...base, projection: 'evidence', record: payload.record, content: payload.content };
          }
          break;
        case 'content':
          if (payload.content !== undefined) item = { ...base, projection: 'content', content: payload.content };
          break;
        case 'clause': {
          const match = byRule?.get(member.id);
          if (payload.clause) item = { ...base, projection: 'clause', clause: payload.clause, rule: match?.row.rule,
            context: match?.row.context, priorities: match?.row.priorities };
          limited ||= !match || match.limited;
          break;
        }
        case 'field': if (payload.field) item = { ...base, projection: 'field', field: payload.field }; break;
        case 'premise': if (payload.premise) item = { ...base, projection: 'premise', premise: payload.premise }; break;
      }
      limited ||= !item || row.limited;
      if (item) items.push(item);
    }
    const wrong = refs.some(stale);
    return { items, stale: wrong, gaps: limited || wrong || incomplete ? [missing] : [] };
  }
  function impactFields(ref: string) {
    const row = lookup(ref)?.row;
    const matching = row ? [row] : catalog([], [normalized(ref)]);
    return matching.flatMap(item => {
      const alias = fields(item);
      return alias ? [{ id: item.member.id, alias }] : [];
    });
  }
  function withheldField(ref: string) {
    if (!restricted) return false;
    const row = lookup(ref);
    if (row) return false;
    const candidates = found(select({ kind: 'member', refs: [exact.exec(ref)?.[2] ?? ref], names: [normalized(ref)] }))
      .filter(item => item.member.kind === 'field');
    if (candidates.length !== visible(candidates).length) return true;
    // A backend can apply visibility at source. An unresolved field key can therefore be withheld.
    const dot = ref.lastIndexOf('.');
    return ref.includes('/fields/') || dot > 0 && !!lookup(ref.slice(0, dot));
  }
  function incoming(roots: string[], after: string, limit: number) {
    const result = edgeRows(roots, '', 'in');
    return { rows: result.rows.filter(row => order(row.key,after) > 0).slice(0, limit).map(row => ({ key: row.key, edge: row.edge })),
      limited: result.gap || incomplete, stale: roots.some(stale) };
  }
  function comparable(ref: string) {
    const member = lookup(ref);
    if (!member) return;
    const { payload, origin } = member.row;
    const premise = payload.premise;
    return { member: member.row.member, path: origin.path, limited: member.row.limited || incomplete,
      data: { ...payload, evidence: comparisonRefs(payload.evidence),
        ...(premise ? { premise: { ...premise, ref: unversionedRef(premise.ref), evidence: comparisonRefs(premise.evidence) } } : {}),
      } };
  }
  function clauseSemantics(ref: string) {
    const member = lookup(ref);
    if (!member) return;
    const result = rules([member.id])[0];
    return result && { ...result.row, limited: result.limited || incomplete };
  }
  function available() {
    select({ kind: 'inspect' });
    return !incomplete;
  }
  return { metadata: view, restricted, lookup, member: (row: MemberV2 & { row: ProjectedMember }) => row.row.member,
    search, resolve, neighbors, rulesFor, fetch, incoming, comparable, clauseSemantics, available, impactFields, withheldField,
    hasReadGaps: () => incomplete, close: () => {} };
}
