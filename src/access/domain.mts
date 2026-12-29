import { canonical } from '../shared/values.mjs';
import { validView } from '../knowledge/domain/view.mjs';
export { validView };
import { evaluate } from '../knowledge/judgment/conditions.mjs';
import { beside, holds, reach, type Edge, type Step as Hop } from '../knowledge/domain/hierarchy.mjs';
import { exactRef, moment } from '../knowledge/domain/statement.mjs';
import { domainOps, type DomainItem, type DomainRequest, type DomainResponse, type DomainRow, type Named,
  type OpenDomain, type ReadDomain, type Step } from '../ports/domain.mjs';
import { authorizedScopeGap, type ItemsV2, type MemberV2, type ReadStatus, type ReadV2 } from '../ports/reading.mjs';
import { normalized } from '../shared/search-terms.mjs';
import { readCursor } from './read-cursor.mjs';

const object = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '' && value.length <= 4096;
const texts = (value: unknown, ...names: string[]) => object(value) && Object.keys(value).length === names.length && names.every(name => text(value[name]));

const shapes: Record<string, readonly string[]> = { lookup: ['name', 'external', 'language'], parents: ['subject', 'axis', 'depth'],
  members: ['parent', 'group', 'term', 'axis', 'depth'], successors: ['sourceRef', 'sourceId', 'values'], explain: ['statement'] };

export function validDomain(value: unknown): value is DomainRequest {
  if (!object(value) || value.domainV !== 1 || ![value.requestId, value.target, value.snapshot].every(text) || !domainOps.includes(value.op as never)) return false;
  const op = value.op as string;
  if (Object.keys(value).some(key => !['domainV', 'requestId', 'target', 'snapshot', 'op', 'space', 'asOf', 'pageSize', 'cursor', ...shapes[op]!].includes(key))) return false;
  const size = value.pageSize;
  if (value.asOf !== undefined && !moment(value.asOf) || value.cursor !== undefined && !text(value.cursor) ||
      size !== undefined && !(Number.isInteger(size) && size as number >= 1 && size as number <= 100)) return false;
  const one = (...names: string[]) => names.filter(name => value[name] !== undefined).length === 1;
  if (op === 'explain') return text(value.statement);
  if (op === 'members' && value.term !== undefined) return one('parent', 'group', 'term') && texts(value.term, 'version', 'name') && value.axis === undefined && value.depth === undefined;
  if (value.space !== undefined && !text(value.space)) return false;
  if (op === 'lookup') return one('name', 'external') && (value.name === undefined ? texts(value.external, 'namespace', 'key', 'period') && value.language === undefined :
    text(value.name) && (value.language === undefined || text(value.language)));
  if (op === 'successors') return one('sourceRef', 'sourceId') && (value.sourceRef === undefined ? text(value.sourceId) : text(value.sourceRef) && exactRef.test(value.sourceRef)) &&
    (value.values === undefined || object(value.values));
  if (value.axis !== undefined && !text(value.axis) || value.depth !== undefined && !['direct', 'all'].includes(value.depth as string) ||
      value.depth === 'all' && (value.axis === undefined || value.space === undefined)) return false;
  return op === 'parents' ? text(value.subject) : one('parent', 'group') && text(value.parent ?? value.group) && (value.group === undefined || value.depth === undefined);
}

export function domainFailure(request: unknown, status: ReadStatus, gaps: string[] = []): DomainResponse {
  const input = object(request) ? request : {};
  return { domainV: 1, requestId: text(input.requestId) ? input.requestId : null, target: text(input.target) ? input.target : null,
    op: domainOps.includes(input.op as never) ? input.op as DomainResponse['op'] : null, status, snapshot: null, items: [],
    coverage: { scope: 'request', state: 'unknown' }, gaps };
}

/** Every formal member a statement rests on. It is shown only to a reader who may open all of them. */
function needs(row: DomainRow) {
  const refs = [...row.basis];
  if (row.kind === 'evolution') refs.push(...row.destinations.flatMap(group => group.members.map(member => member.ref)));
  else refs.push(row.subject.ref, row.subject.definition);
  if (row.kind === 'is_a') refs.push(row.target.ref, row.target.definition);
  if (row.kind === 'facet') refs.push(row.group.ref, row.group.definition);
  return refs;
}

/** Answers from the statements bound to one snapshot. Who may see what stays with the ordinary reader of that snapshot. */
export function domainReader(open: OpenDomain, read: ReadV2): ReadDomain {
  return request => {
    if (!validDomain(request)) return domainFailure(request, 'invalid_request');
    try {
      const bound = open(request);
      if (typeof bound === 'string') return domainFailure(request, bound);
      const { view, cursorKey, scope, visible } = bound;
      if (!validView(view)) return domainFailure(request, 'unavailable');
      if (view.target !== request.target || view.snapshot !== request.snapshot) return domainFailure(request, 'version_mismatch');
      const { cursor, pageSize = 20, ...asked } = request;
      const pager = readCursor(cursorKey, { ...asked, pageSize }, canonical([scope, view.digest]));
      const position = pager.read(cursor);
      if (!position) return domainFailure(request, 'version_mismatch', ['游标已失效，请从第一页重新读取']);

      const gaps = new Set<string>();
      // Asked once for every question, whatever is found. A reader with limits learns the same about what is hidden and what never was,
      // and a snapshot that cannot be read has no answer, not an empty one.
      const opened = read({ providerV: 2, requestId: request.requestId, target: request.target, snapshot: request.snapshot, op: 'resolve', names: ['-'], pageSize: 1 });
      if (!['ok', 'partial', 'no_match'].includes(opened.status)) return domainFailure(request, opened.status);
      if (opened.gaps.includes(authorizedScopeGap) || opened.coverage.restricted) gaps.add(authorizedScopeGap);
      let failed: ReadStatus | undefined;
      const known = new Map<string, MemberV2 | undefined>();
      /** Opens members through the ordinary reader, so a withdrawn or hidden one is simply not there. */
      const resolve = (query: { refs: string[] } | { names: string[] }) => {
        const found: ItemsV2['resolve'][] = [];
        for (let next: string | undefined, first = true; first || next; first = false) {
          const answer = read({ providerV: 2, requestId: request.requestId, target: request.target, snapshot: request.snapshot, op: 'resolve', ...query, pageSize: 100, ...(next ? { cursor: next } : {}) });
          if (!['ok', 'partial', 'no_match'].includes(answer.status)) { failed = answer.status; return []; }
          found.push(...answer.items);
          next = answer.nextCursor;
        }
        return found;
      };
      const usable = (rows: DomainRow[]) => {
        const shown = rows.filter(row => visible(row.id) && (row.kind !== 'evolution' || row.sources.every((ref, index) => visible(exactRef.exec(ref)![2]!, row.owners[index]!))));
        const wanted = [...new Set(shown.flatMap(needs))].filter(ref => !known.has(ref));
        for (let at = 0; at < wanted.length && !failed; at += 64) {
          const refs = wanted.slice(at, at + 64);
          for (const ref of refs) known.set(ref, undefined);
          for (const member of resolve({ refs })) known.set(member.ref, member);
        }
        return shown.filter(row => needs(row).every(ref => known.get(ref)));
      };
      const named = ({ ref }: { ref: string }): Named => { const { id, name, type } = known.get(ref)!; return { id, ref, name, type }; };
      const at = 'asOf' in request && request.asOf ? Date.parse(request.asOf) : undefined;
      const current = (row: DomainRow) => at === undefined || holds(row.valid, at);
      const within = (row: DomainRow) => !request.space || row.space === request.space;
      const dated = () => { if (at === undefined) gaps.add('未给业务时点 asOf，各项只在自己的有效期内成立'); };

      const answers = (): DomainItem[] => {
        const { rows } = view;
        switch (request.op) {
          case 'explain': return usable(rows.filter(row => row.id === request.statement || row.ref === request.statement)).map(row => ({ statement: row.ref, row }));
          case 'lookup': {
            dated();
            const items = new Map<string, Named & { matched: Extract<DomainItem, { matched: unknown }>['matched'] }>();
            const add = (item: Named, how: Extract<DomainItem, { matched: unknown }>['matched'][number]) => {
              const entry = items.get(item.id) ?? { ...item, matched: [] };
              entry.matched.push(how);
              items.set(item.id, entry);
            };
            if ('name' in request) for (const { id, ref, name, type, reason, kind } of resolve({ names: [request.name] })) {
              if (kind === 'record') add({ id, ref, name, type }, { by: reason === 'alias' ? 'alias' : 'name' });
            }
            for (const row of usable(rows.filter(row => within(row) && current(row) && ('name' in request ?
              row.kind === 'label' && normalized(row.label) === normalized(request.name) && (!request.language || !row.language || row.language === request.language) :
              row.kind === 'source' && canonical(row.external) === canonical(request.external))))) {
              if (row.kind === 'label') add(named(row.subject), { by: 'label', statement: row.ref, label: row.label, ...(row.language ? { language: row.language } : {}), space: row.space, valid: row.valid });
              if (row.kind === 'source') add(named(row.subject), { by: 'source', statement: row.ref, space: row.space, valid: row.valid });
            }
            return [...items.values()];
          }
          case 'successors': {
            dated();
            const at = 'sourceRef' in request ? request.sourceRef : undefined;
            const [, , id, rev] = at ? exactRef.exec(at)! : [undefined, undefined, 'sourceId' in request ? request.sourceId : undefined];
            const all = usable(rows.filter(row => within(row) && current(row) && row.kind === 'evolution' && row.sources.some(ref => exactRef.exec(ref)![2] === id)));
            const from = (hold: (ref: string) => boolean) => all.filter(row => row.kind === 'evolution' && row.sources.some(hold));
            // K gives a member a new reference with every revision, so the one a reader kept is often not the one that was judged.
            const exact = from(ref => ref === at), found = exact.length ? exact : at ? from(ref => { const row = exactRef.exec(ref)!; return row[2] === id && row[3] === rev; }) : all;
            if (!at && found.length) gaps.add('只给了稳定编号，未核对原版本，去向仅供查找');
            else if (found.length && !exact.length) gaps.add('给出的引用与作决定时核对的不是同一次正式版本，请先核对两处原文相同再采用去向');
            else if (all.length && !found.length) gaps.add('这个编号的其他版次另有去向，不能直接用于给出的引用');
            return found.flatMap(row => row.kind !== 'evolution' ? [] : [{ statement: row.ref, change: row.change, space: row.space, valid: row.valid, reason: row.reason, sources: row.sources,
              destinations: row.destinations.map(({ when, members }) => {
                const { state, missing } = evaluate(when, request.values ?? {}, true);
                return { when, state, missing, members: members.map(named) };
              }) }]);
          }
        }
        if (request.op === 'members' && 'term' in request) {
          const wanted = view.terms.filter(row => row.version === request.term.version && row.name === request.term.name);
          const found: Named[] = [];
          for (let from = 0; from < wanted.length; from += 64) {
            found.push(...resolve({ refs: wanted.slice(from, from + 64).map(row => row.ref) }).map(({ id, ref, name, type }) => ({ id, ref, name, type })));
          }
          return found.map(item => ({ ...item, statements: [] }));
        }
        dated();
        if (request.op === 'members' && 'group' in request) {
          const items = new Map<string, Extract<DomainItem, { statements: unknown }>>();
          for (const row of usable(rows.filter(row => within(row) && current(row) && row.kind === 'facet' && (!request.axis || row.axis === request.axis) && row.group.id === request.group))) {
            if (row.kind !== 'facet') continue;
            const entry = items.get(row.subject.id) ?? { ...named(row.subject), statements: [] };
            entry.statements.push({ statement: row.ref, space: row.space, axis: row.axis, valid: row.valid });
            items.set(row.subject.id, entry);
          }
          return [...items.values()];
        }
        const up = request.op === 'parents';
        const start = request.op === 'parents' ? request.subject : 'parent' in request ? request.parent : '';
        const all = 'depth' in request && request.depth === 'all';
        if (all && at === undefined) { gaps.add('间接归属需要业务时点 asOf'); return []; }
        const kinds = rows.filter((row): row is Extract<DomainRow, { kind: 'is_a' }> => row.kind === 'is_a' && within(row) && current(row) && (!request.axis || row.axis === request.axis));
        const byId = new Map(kinds.map(row => [row.id, row]));
        const edges = (from: Iterable<typeof kinds[number]>): Edge[] => [...from].map(row => ({ id: row.id, child: row.subject.id, parent: row.target.id, valid: row.valid }));
        // Without a moment every edge is a fact of its own time, so only direct ones are listed.
        const walk = (from: Edge[]) => at !== undefined ? reach(from, start, up, all, at) : { items: beside(from, start, up), looped: [] };
        // First what could matter at all, then the same walk over what this reader may open.
        // Each scope and angle is walked on its own. Edges of two of them never add up to a path or a loop.
        const apart = (from: typeof kinds) => [...Map.groupBy(from, row => canonical([row.space, row.axis])).values()].map(rows => walk(edges(rows)));
        const touched = new Set(apart(kinds).flatMap(({ items, looped }) => [...items.flatMap(item => item.through), ...looped.flatMap(row => row.path)]).map(step => step.id));
        const open = usable(kinds.filter(row => touched.has(row.id))) as typeof kinds;
        const answer = apart(open);
        if (answer.some(row => row.looped.length)) gaps.add('同一口径的上下位在此时形成环，相关部分未作推断');
        const step = ({ id, child, parent }: Hop): Step => { const { ref, space, axis, valid } = byId.get(id)!; return { statement: ref, child, parent, space, axis, valid }; };
        return [...Map.groupBy(answer.flatMap(row => row.items), item => item.id).values()].map(items => {
          const last = byId.get(items[0]!.through[0]!.id)!;
          return { ...named(up ? last.target : last.subject), direct: items.some(item => item.direct), through: items.flatMap(item => item.through.map(step)), path: items[0]!.path.map(step) };
        });
      };
      const items = answers();
      if (failed) return domainFailure(request, failed);
      const key = (item: DomainItem) => 'id' in item ? item.id : item.statement;
      const rest = items.sort((a, b) => key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0).filter(item => !position.after || key(item) > position.after);
      const page = rest.slice(0, pageSize);
      const more = rest.length > page.length;
      const told = [...gaps];
      return { domainV: 1, requestId: request.requestId, target: request.target, op: request.op, snapshot: request.snapshot,
        status: told.length ? 'partial' : page.length ? 'ok' : 'no_match', items: page, gaps: told,
        coverage: { scope: request.op, state: more ? 'more' : told.length ? 'limited' : 'complete', ...(gaps.has(authorizedScopeGap) ? { restricted: true } : {}) },
        ...(more ? { nextCursor: pager.write(key(page.at(-1)!), []) } : {}) };
    } catch {
      return domainFailure(request, 'unavailable');
    }
  };
}
