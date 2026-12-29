import { createRequire } from 'node:module';
import { mapSupport } from '../../../knowledge/model/result-support.mjs';
import { comparisonRefs, unversionedRef } from '../../../knowledge/projection/formal-identity.mjs';
import { canonical, digest } from '../../../shared/values.mjs';
import type { EdgeV2, FetchedV2, ItemsV2, MemberV2, RequestV2, RuleV2, Slice } from '../../../ports/reading.mjs';
import type { Priority } from '../../../knowledge/model/semantics.mjs';
import { info, legacyFieldKey, memberColumns, type MemberRow, type Payload } from './schema.mjs';
import { normalized, tokens } from '../../../shared/search-terms.mjs';

export type Visibility = { allowed?: Set<string>; withdrawn: Set<string> };
export type { Slice } from '../../../ports/reading.mjs';
type Entry = MemberRow & { accesses: string; limited: number };
type Match = { id: string; data: string; accesses: string; limited: number };
const inaccessible = '部分内容无法在本次可读范围内核实';
const searchLimit = '搜索命中仅供定向取证';
const defaultSize = 25;
const load = createRequire(import.meta.url);

const order = (left: string, right: string) => Buffer.compare(Buffer.from(left), Buffer.from(right));
function parse<T>(data: string) { return JSON.parse(data) as T; }

export function openIndex(path: string, visibility: Visibility) {
  const { DatabaseSync } = load('node:sqlite') as typeof import('node:sqlite');
  const db = new DatabaseSync(path, { readOnly: true, allowExtension: false });
  try {
    const metadata = info(db);
    const restricted = visibility.allowed !== undefined || visibility.withdrawn.size > 0 || metadata.restricted;
    function visible(id: string, page: string) {
      return (!visibility.allowed || visibility.allowed.has(page)) && !visibility.withdrawn.has(page) && !visibility.withdrawn.has(id);
    }
    db.function('visible', { deterministic: true }, (id, page) => Number(visible(String(id), String(page))));
    const payloadVisible = (column: 'm.accesses' | 'owner.accesses' | 'r.accesses' | 'edge.accesses' | 'used.accesses') =>
      restricted ? `AND NOT EXISTS (SELECT 1 FROM json_each(${column}) AS access
        WHERE NOT EXISTS (SELECT 1 FROM members dep WHERE dep.id = access.value AND visible(dep.id, dep.page)))` : '';
    const evidenceVisible = restricted ? `AND (m.type <> 'Evidence'
      OR NOT EXISTS (SELECT 1 FROM evidence_uses eu WHERE eu.proof = m.id)
      OR EXISTS (SELECT 1 FROM evidence_uses eu JOIN members used ON used.id = eu.member
        WHERE eu.proof = m.id AND visible(used.id, used.page) ${payloadVisible('used.accesses')}))` : '';
    const permission = `AND visible(m.id, m.page) ${payloadVisible('m.accesses')} ${evidenceVisible}`;
    const byId = db.prepare(`SELECT ${memberColumns}, m.payload, m.accesses, m.limited
      FROM members m WHERE m.id = ? ${permission}`);
    const present = db.prepare('SELECT 1 FROM members WHERE id = ? AND visible(id, page)');
    const location = db.prepare('SELECT path FROM inputs WHERE member = ?');
    const gapForEdge = db.prepare('SELECT 1 FROM edge_gaps WHERE root = ? AND relation = ? AND direction = ?');
    const dependencyKey = db.prepare("SELECT 1 FROM edges WHERE finish = ? AND relation = 'depends_on' LIMIT 1");
    const precise = /^([a-f0-9]{40}|[a-f0-9]{64})\/(.+?)(?:@\d+)?$/;
    const rebase = (ref: string) => {
      const split = ref.indexOf('/');
      const current = split < 0 ? undefined : metadata.rebases?.[ref.slice(0, split)];
      return current ? current + ref.slice(split) : ref;
    };
    const rebased = metadata.rebases && Object.keys(metadata.rebases).some(id => id !== metadata.rebases?.[id]);
    const lookup = (ref: string) => {
      const stable = precise.exec(ref)?.[2];
      const row = byId.get(stable ?? ref) as Entry | undefined;
      return !stable || row && rebase(row.ref) === ref ? row : undefined;
    };
    const accessible = (data: string) => !restricted || parse<string[]>(data).every(id => present.get(id));
    function staleRef(ref: string) {
      const exact = precise.exec(ref);
      return !!exact && !lookup(ref) && (!(metadata.sources?.some(source => source.revision === exact[1]) ??
        metadata.revision === exact[1]) || !!byId.get(exact[2]!));
    }
    function dataFor(row: MemberRow) {
      const data = parse<Payload>(row.payload);
      return !rebased ? data : { ...data, evidence: data.evidence.map(rebase).sort(),
        ...(data.premise ? { premise: { ...data.premise, ref: rebase(data.premise.ref), evidence: data.premise.evidence.map(rebase).sort() } } : {}),
      };
    }
    function member(row: MemberRow): MemberV2 {
      const { id, ref, page, revision, kind, type, name } = row;
      const data = dataFor(row);
      return { id, ref: rebase(ref), page, revision: metadata.rebases?.[revision] ?? revision,
        digest: rebased ? digest(canonical(data)) : row.digest, kind, type, name, ...(data.point ? { point: data.point } : {}) };
    }
    function edgeFor(raw: string) {
      const edge = parse<EdgeV2>(raw);
      return !rebased ? edge : { ...edge, ref: rebase(edge.ref), evidence: edge.evidence.map(rebase).sort() };
    }
    function ruleFor(raw: string) {
      const data = parse<Omit<RuleV2, 'member' | 'priorities'> | null>(raw);
      if (!data || !rebased) return data;
      const effective = data.rule.effective;
      const context = data.context;
      return { ...data, evidence: data.evidence.map(rebase).sort(),
        rule: { ...data.rule, evidence: data.rule.evidence.map(rebase).sort(),
          ...(data.rule.support ? { support: mapSupport(data.rule.support, rebase) } : {}),
          ...(effective?.evidence ? { effective: { ...effective, evidence: effective.evidence.map(rebase).sort() } } : {}),
        },
        context: context && { ...context,
          premises: context.premises.map(item => ({ ...item, ref: rebase(item.ref), evidence: item.evidence.map(rebase).sort() })),
          unknown: context.unknown.map(item => typeof item === 'string' ? item : { ...item, evidence: item.evidence.map(rebase).sort() }),
        },
      };
    }
    function named(name: string, after: string, limit: number, fieldsOnly = false) {
      return db.prepare(`SELECT ${memberColumns}, m.payload, m.accesses, n.reason FROM names n JOIN members m ON m.id = n.member
        WHERE n.term = ? AND n.member > ? ${fieldsOnly ? "AND m.kind = 'field'" : ''} ${permission}
        ORDER BY n.member LIMIT ?`)
        .all(normalized(name), after, limit) as (Entry & { reason: 'name' | 'alias' })[];
    }
    function children(root: string, relation: string, forward: boolean, key: string, limit: number) {
      function scan(by: 'start' | 'finish' | 'finish_owner') {
        return db.prepare(`SELECT edge.id, edge.data, edge.accesses, owner.limited FROM edges edge
          JOIN members a ON a.id = edge.start JOIN members owner ON owner.id = edge.owner
          WHERE edge.${by} = ? ${relation ? 'AND edge.relation = ?' : ''} AND edge.id > ?
            AND visible(a.id, a.page) AND visible(owner.id, owner.page)
            ${payloadVisible('owner.accesses')} ${payloadVisible('edge.accesses')}
          ORDER BY edge.id LIMIT ?`).all(...(relation ? [root, relation, key, limit] : [root, key, limit])) as Match[];
      }
      const direct = scan(forward ? 'start' : 'finish');
      if (forward || relation && relation !== 'depends_on') return direct;
      return [...direct, ...scan('finish_owner')].sort((a, b) => order(a.id, b.id)).slice(0, limit);
    }
    function fromRows<Group extends string, Row extends { id: string }, Result>(groups: Group[], cursor: string,
        size: number, rows: (group: Group, after: string, limit: number) => Row[], convert: (row: Row) => Result | undefined) {
      const [afterGroup, afterId] = cursor ? parse<[string, string]>(cursor) : ['', ''];
      const items: Result[] = [];
      let next: string | undefined;
      let gap = false;
      let scanned = 0;
      for (const group of groups) {
        if (order(group, afterGroup) < 0) continue;
        const candidates = rows(group, group === afterGroup ? afterId : '', size - scanned + 1);
        for (const row of candidates) {
          if (scanned === size) return { items, next, gaps: gap ? [inaccessible] : [] };
          const item = convert(row);
          if (item === undefined) gap = true;
          else items.push(item);
          next = canonical([group, row.id]);
          scanned++;
        }
      }
      return { items, gaps: gap ? [inaccessible] : [] };
    }

    function resolve(request: RequestV2<'resolve'>, cursor: string): Slice<ItemsV2['resolve']> {
      const ids = [...new Set(request.refs ?? [])].map(id => 'r:' + id);
      const names = [...new Set((request.names ?? []).map(normalized))].map(term => 'n:' + term);
      const groups = [...ids, ...names].sort(order);
      return fromRows(groups, cursor, request.pageSize ?? defaultSize,
        (group, after, limit): (Entry & { reason: ItemsV2['resolve']['reason'] })[] => {
          const query = group.slice(2);
          if (group.startsWith('n:')) return named(query, after, limit);
          const row = lookup(query);
          return row ? order(row.id, after) > 0 ? [{ ...row, reason: 'ref' as const }] : []
            : named(query, after, limit, true);
        }, row => ({ ...member(row), reason: row.reason }));
    }

    function search(request: RequestV2<'search'>, after: string): Slice<ItemsV2['search']> {
      const words = tokens(request.question).slice(0, 32);
      if (!words.length) return { items: [], gaps: [searchLimit] };
      const query = words.map(word => '"' + word + '"').join(' OR ');
      const filter = request.filters?.types;
      const size = request.pageSize ?? defaultSize;
      const found = db.prepare(`SELECT m.id
        FROM search_content s JOIN members m ON m.rowid = s.rowid
        WHERE search_content MATCH ? AND m.id > ? ${permission}
        ${filter ? 'AND m.type IN (SELECT value FROM json_each(?))' : ''}
        ORDER BY m.id LIMIT ?`).all(query, after, ...(filter ? [canonical(filter)] : []), size + 1) as
          { id: string }[];
      const rows = found.slice(0, size);
      return {
        items: rows.map(row => ({ ...member(byId.get(row.id) as Entry), source: 'indexed_content' })),
        next: found.length > size ? rows.at(-1)!.id : undefined, gaps: [searchLimit],
      };
    }

    function fieldKey(row: Entry) {
      const { field } = parse<Payload>(row.payload);
      return field && legacyFieldKey(row.page, field.name);
    }

    function impactFields(ref: string) {
      const byRef = lookup(ref);
      const candidates = byRef ? byRef.kind === 'field' ? [byRef] : [] : named(ref, '', -1, true);
      return candidates.flatMap(row => {
        const alias = fieldKey(row);
        return alias ? [{ id: row.id, alias }] : [];
      });
    }

    function withheldField(ref: string) {
      if (!restricted) return false;
      const stable = precise.exec(ref)?.[2] ?? ref;
      if (db.prepare("SELECT 1 FROM members WHERE id = ? AND kind = 'field'").get(stable)) return !lookup(stable);
      return !!db.prepare(`SELECT 1 FROM names n JOIN members m ON m.id = n.member WHERE n.term = ?
        AND m.kind = 'field' AND NOT (1 = 1 ${permission}) LIMIT 1`).get(normalized(ref));
    }

    function dependencyRoots(ref: string) {
      const row = lookup(ref);
      if (row?.kind === 'field') {
        const alias = fieldKey(row);
        if (!alias) return { roots: [row.id], ambiguous: false };
        const ambiguous = named(alias, '', 2, true).length > 1 && !!children(alias, 'depends_on', false, '', 1).length;
        return { roots: [row.id, alias], ambiguous };
      }
      if (row) return { roots: [row.id], ambiguous: false };
      const fields = named(ref, '', -1, true);
      if (!fields.length) return { roots: dependencyKey.get(ref) ? [ref] : [], ambiguous: false };
      return { roots: [ref, ...fields.flatMap(field => {
        const alias = fieldKey(field);
        return alias ? [field.id, alias] : [field.id];
      })], ambiguous: fields.length > 1 };
    }

    function neighbors(request: RequestV2<'neighbors'>, cursor: string): Slice<EdgeV2> {
      if (request.roots.some(staleRef)) return { items: [], gaps: [], stale: true };
      const reverseDependencies = request.direction === 'in' && request.relation === 'depends_on';
      let ambiguous = false;
      const known = request.roots.map(ref => {
        if (!reverseDependencies) {
          const row = lookup(ref);
          return row ? [row.id] : [];
        }
        const found = dependencyRoots(ref);
        ambiguous ||= found.ambiguous;
        return found.roots;
      });
      const roots = [...new Set(known.flat())].sort(order);
      const slice = fromRows(roots, cursor, request.pageSize ?? defaultSize,
        (root, after, limit) => children(root, request.relation, request.direction === 'out', after, limit),
        row => accessible(row.accesses) ? edgeFor(row.data) : undefined);
      const incomplete = known.some(group => !group.length) ||
        roots.some(root => gapForEdge.get(root, request.relation, request.direction));
      if (ambiguous) slice.gaps.push('同名字段存在多个候选，依赖归属仍待核实');
      if (incomplete) slice.gaps.push('关系起点或已登记的关系成员仍待核实');
      return slice;
    }

    function orders(id: string) {
      const entries = db.prepare('SELECT data, accesses FROM priorities WHERE rule = ? ORDER BY id')
        .all(id) as Pick<Match, 'data' | 'accesses'>[];
      const accessibleEntries = entries.filter(row => accessible(row.accesses));
      return { priorities: accessibleEntries.map(row => {
        const priority = parse<Priority>(row.data);
        return rebased ? { ...priority, evidence: priority.evidence.map(rebase).sort() } : priority;
      }), limited: accessibleEntries.length !== entries.length };
    }

    function rulesFor(request: RequestV2<'rulesFor'>, after: string): Slice<RuleV2> {
      if (staleRef(request.controls)) return { items: [], gaps: [], stale: true };
      const control = lookup(request.controls);
      if (!control) return { items: [], gaps: ['作用点的控制对象未能核实'] };
      const size = request.pageSize ?? defaultSize;
      const statement = db.prepare(`SELECT ${memberColumns}, m.payload, m.accesses, m.limited, r.data, r.accesses AS rule_access
        FROM rules r JOIN members m ON m.id = r.id WHERE r.controls = ? AND r.event = ? AND r.stage = ?
        AND r.id > ? ${permission}
        ${payloadVisible('r.accesses')} ORDER BY r.id LIMIT ?`);
      const found = [control.id, ''].flatMap(control =>
        [...new Set(['', request.event])].flatMap(event =>
          [...new Set(['', request.stage])].flatMap(stage =>
            statement.all(control, event, stage, after, size + 1) as (Entry & { data: string; rule_access: string })[],
          ))).sort((a, b) => order(a.id, b.id));
      const rows = found.slice(0, size);
      const items: RuleV2[] = [];
      let limited = restricted && !!db.prepare(`SELECT 1 FROM rules r JOIN members m ON m.id = r.id
        WHERE r.controls IN ('', ?) AND r.event IN ('', ?) AND r.stage IN ('', ?)
        AND json_extract(r.data, '$.rule.kind') = 'requirement'
        AND NOT (1 = 1 ${permission} ${payloadVisible('r.accesses')}) LIMIT 1`)
        .get(control.id, request.event, request.stage);
      for (const row of rows) {
        const data = ruleFor(row.data);
        if (!data || !accessible(row.rule_access)) {
          limited = true;
          continue;
        }
        const { priorities, limited: orderLimited } = orders(row.id);
        limited ||= !!row.limited || orderLimited;
        items.push({ ...data, member: member(row), priorities });
      }
      return { items, next: found.length > size ? rows.at(-1)!.id : undefined,
        gaps: limited ? ['本组部分条款的作用点、条件或依据仍待核实'] : [] };
    }

    function fetch(request: RequestV2<'fetch'>): Slice<FetchedV2> & { stale: boolean } {
      const items: FetchedV2[] = [];
      let stale = false;
      let limited = false;
      for (const ref of new Set(request.refs)) {
        const row = lookup(ref);
        if (!row) {
          stale ||= staleRef(ref);
          limited = true;
          continue;
        }
        if (!accessible(row.accesses)) {
          limited = true;
          continue;
        }
        const payload = dataFor(row);
        const base = { member: member(row), evidence: payload.evidence };
        let item: FetchedV2 | undefined;
        if (request.projection === 'record' && payload.record) {
          item = { ...base, projection: 'record', record: payload.record };
        } else if (request.projection === 'evidence' && row.type === 'Evidence' && payload.record) {
          item = { ...base, projection: 'evidence', record: payload.record, content: payload.content };
        } else if (request.projection === 'content' && payload.content !== undefined) {
          item = { ...base, projection: 'content', content: payload.content };
        } else if (request.projection === 'clause' && payload.clause) {
          const stored = db.prepare('SELECT data, accesses FROM rules WHERE id = ?').get(row.id) as
            Pick<Match, 'data' | 'accesses'> | undefined;
          const data = stored && accessible(stored.accesses) && ruleFor(stored.data);
          const order = orders(row.id);
          limited ||= order.limited;
          item = { ...base, projection: 'clause', clause: payload.clause, rule: data ? data.rule : undefined,
            priorities: order.priorities, context: data ? data.context : undefined };
        } else if (request.projection === 'field' && payload.field) {
          item = { ...base, projection: 'field', field: payload.field };
        } else if (request.projection === 'premise' && payload.premise) {
          item = { ...base, projection: 'premise', premise: payload.premise };
        }
        if (item) items.push(item);
        limited ||= !item || !!row.limited;
      }
      return { items, gaps: limited ? [inaccessible] : [], stale };
    }

    function incoming(refs: string[], after: string, limit: number) {
      const requested = refs.map(dependencyRoots);
      const keys = [...new Set(requested.flatMap(item => item.roots))];
      const rows = [...new Map(keys.flatMap(root => children(root, '', false, after, limit))
        .map(row => [row.id, row])).values()].sort((a, b) => order(a.id, b.id)).slice(0, limit);
      return {
        rows: rows.flatMap(row => accessible(row.accesses) ? [{ key: row.id, edge: edgeFor(row.data) }] : []),
        limited: requested.some(item => item.ambiguous) || rows.some(row => !accessible(row.accesses)),
        stale: refs.some(staleRef),
      };
    }

    function clauseSemantics(ref: string) {
      const row = lookup(ref);
      if (!row || row.kind !== 'clause') return;
      const rule = db.prepare('SELECT data, accesses FROM rules WHERE id = ?').get(row.id) as
        Pick<Match, 'data' | 'accesses'> | undefined;
      if (!rule || !accessible(rule.accesses)) return;
      const order = orders(row.id);
      const data = parse<Omit<RuleV2, 'member' | 'priorities'>>(rule.data);
      return { ...data, priorities: order.priorities, limited: order.limited || !!row.limited };
    }

    function comparable(ref: string) {
      const row = lookup(ref);
      if (!row || !accessible(row.accesses)) return;
      const payload = dataFor(row);
      const premise = payload.premise;
      return { member: member(row), path: location.get(row.page)?.path as string | undefined, limited: !!row.limited,
        data: { ...payload, evidence: comparisonRefs(payload.evidence),
          ...(premise ? { premise: { ...premise, ref: unversionedRef(premise.ref), evidence: comparisonRefs(premise.evidence) } } : {}),
        } };
    }

    return { metadata, restricted, lookup, member, comparable, resolve, search, neighbors, rulesFor, fetch, incoming, impactFields, withheldField, clauseSemantics,
      close: () => db.close() };
  } catch (error) {
    db.close();
    throw error;
  }
}
