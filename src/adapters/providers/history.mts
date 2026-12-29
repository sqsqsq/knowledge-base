import { mapSupport } from '../../knowledge/model/result-support.mjs';
import { normalizeEffect } from '../../knowledge/model/semantics.mjs';
import { decide } from '../../knowledge/judgment/decide.mjs';
import { comparisonRefs, unversionedRef as stableRef } from '../../knowledge/projection/formal-identity.mjs';
import { canonical } from '../../shared/values.mjs';
import { compareKnownAt } from '../../shared/reading-time.mjs';
import type { ProjectedPayload, ProjectedRule } from '../../ports/projection.mjs';
import type { DifferenceV2, EdgeV2, ImpactV2, MemberV2, RequestV2, RuleV2, Slice, VersionV2 } from '../../ports/reading.mjs';

type Index = {
  metadata: { lineage: string; snapshot: string };
  restricted: boolean;
  lookup(ref: string): { id: string } | undefined;
  comparable(ref: string): { member: MemberV2; path?: string; limited: boolean; data: ProjectedPayload } | undefined;
  rulesFor(request: RequestV2<'rulesFor'>, after: string): Slice<RuleV2>;
  incoming(refs: string[], after: string, limit: number): { rows: { key: string; edge: EdgeV2 }[]; limited: boolean; stale: boolean };
  clauseSemantics(ref: string): (ProjectedRule['data'] & { priorities: RuleV2['priorities']; limited: boolean }) | undefined;
  impactFields(ref: string): { id: string; alias: string }[];
  withheldField(ref: string): boolean;
  hasReadGaps?(): boolean;
  close(): void;
};
type Snapshot = { snapshot: string; knownAt: string };
const order = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));
const inaccessible = '有版本无法在当前受众范围内核实';
const same = (a: unknown, b: unknown) => canonical(a) === canonical(b);

export function history<Row extends { id: string }>(request: RequestV2<'history'>, snapshots: Snapshot[],
    open: (snapshot: Snapshot) => (Omit<Index, 'lookup'> & { lookup(ref: string): Row | undefined; member(row: Row): MemberV2 }) | undefined,
    after: string): Slice<VersionV2> {
  const items: VersionV2[] = [];
  const size = request.pageSize ?? 25;
  let limit = false;
  let next: string | undefined;
  const ordered = [...snapshots].sort((a, b) => compareKnownAt(a, b) || order(a.snapshot, b.snapshot));
  const key = (entry: Snapshot) => canonical([Date.parse(entry.knownAt), entry.snapshot]);
  const offset = after ? ordered.findIndex(entry => key(entry) === after) : -1;
  if (after && offset < 0) return { items, gaps: [], stale: true };
  const from = request.range.from === undefined ? -Infinity : Date.parse(request.range.from);
  const until = request.range.until === undefined ? Infinity : Date.parse(request.range.until);
  for (const entry of ordered.slice(offset + 1)) {
    const date = Date.parse(entry.knownAt);
    if (date < from || date >= until) continue;
    const index = open(entry);
    if (!index) {
      limit = true;
      continue;
    }
    try {
      if (request.releaseHint && request.releaseHint !== entry.snapshot && request.releaseHint !== index.metadata.lineage) continue;
      const row = index.lookup(request.subject);
      limit ||= index.restricted || index.hasReadGaps?.() === true;
      if (!row) continue;
      if (items.length === size) return { items, next, gaps: limit ? [inaccessible] : [] };
      items.push({ snapshot: entry.snapshot, lineage: index.metadata.lineage, knownAt: entry.knownAt, member: index.member(row) });
      next = key(entry);
    } finally {
      index.close();
    }
  }
  return { items, gaps: limit ? [inaccessible] : [] };
}

function pointResults(index: Index, id: string, request: RequestV2<'diff'>) {
  const probe = index.comparable(id);
  const { controls, event, stage } = probe?.data.point ?? {};
  if (!controls || !event || !stage || !probe?.data.clause) return;
  const rules = index.rulesFor({ providerV: 2, requestId: request.requestId, target: request.target,
    snapshot: index.metadata.snapshot, op: 'rulesFor', controls, event, stage, pageSize: 100, knownInputs: request.inputs }, '');
  const coverage = rules.next || rules.gaps.length || index.restricted ? 'limited' : 'complete';
  const priorities = [...new Map(rules.items.flatMap(item => item.priorities).map(row => [row.id, row])).values()];
  const at = request.eventAt ?? (typeof request.inputs.at === 'string' ? request.inputs.at : undefined);
  const result = decide(rules.items.map(item => item.rule), priorities, { at, values: request.inputs, coverage,
    completePoint: !rules.next && !rules.gaps.length });
  const missing = [...new Set(result.findings.flatMap(row => row.state === 'unknown' ? row.missing :
    row.state === 'hit' ? Object.entries(row.pendingSlots ?? {}).flatMap(([slot, gaps]) => gaps.map(gap => slot + ' ' + gap)) : []))].sort();
  return { outputs: result.values, missing, limited: coverage === 'limited' || result.limited ||
    missing.length > 0 || result.undecided.length > 0 };
}

export function diff(request: RequestV2<'diff'>, left: Index, right: Index): Slice<DifferenceV2> {
  const id = left.lookup(request.subject)?.id ?? right.lookup(request.subject)?.id;
  if (!id) return { items: [], gaps: left.restricted || right.restricted || left.hasReadGaps?.() || right.hasReadGaps?.() ? [inaccessible] : [] };
  const before = left.comparable(id);
  const after = right.comparable(id);
  const restricted = left.restricted || right.restricted;
  const unavailable = !!left.lookup(id) !== !!before || !!right.lookup(id) !== !!after;
  if (unavailable || !before && left.hasReadGaps?.() || !after && right.hasReadGaps?.() ||
      restricted && (!before || !after)) return { items: [], gaps: [inaccessible] };
  const change = !before ? 'added' : !after ? 'removed' : !same(before.data, after.data) ? 'content' :
    before.path !== after.path ? 'location' : 'unchanged';
  const previous = before && !before.limited ? pointResults(left, id, request) : undefined;
  const current = after && !after.limited ? pointResults(right, id, request) : undefined;
  const effective = (values?: typeof previous) => values?.outputs.map(({ id, slot, value, modality }) => ({ id, slot, value, modality }));
  const sufficient = previous && current && !previous.limited && !current.limited;
  const results = previous || current ? { before: previous?.outputs, after: current?.outputs,
    missing: { before: previous?.missing ?? [], after: current?.missing ?? [] },
    changed: sufficient ? !same(effective(previous), effective(current)) : undefined } : undefined;
  function projection(index: Index) {
    const value = index.clauseSemantics(id!);
    if (!value || value.limited) return;
    const normalized = normalizeEffect(value.rule.effect, !value.rule.structured);
    return { rule: { ...value.rule, effect: normalized ?? value.rule.effect, evidence: comparisonRefs(value.rule.evidence),
      ...(value.rule.support ? { support: mapSupport(value.rule.support, stableRef) } : {}),
      effective: value.rule.effective && { ...value.rule.effective, evidence: value.rule.effective.evidence && comparisonRefs(value.rule.effective.evidence) } },
    priorities: value.priorities.map(item => ({ ...item, evidence: comparisonRefs(item.evidence) })),
    context: value.context && { ...value.context,
      premises: value.context.premises.map(item => ({ ...item, ref: stableRef(item.ref), evidence: comparisonRefs(item.evidence) })),
      unknown: value.context.unknown.map(item => typeof item === 'string' ? item :
        { ...item, evidence: comparisonRefs(item.evidence) }),
    } };
  }
  const priorProjection = projection(left);
  const nextProjection = projection(right);
  const meaning: DifferenceV2['meaning'] = priorProjection && nextProjection ?
    same(priorProjection, nextProjection) ? 'same' : 'changed' : 'unknown';
  function proofRefs(index: Index, member: typeof before) {
    const rule = index.clauseSemantics(id!);
    const refs = [...member?.data.evidence ?? [], ...(rule?.priorities ?? []).flatMap(order => order.evidence)];
    return [...new Set(refs)].sort();
  }
  const beforeProof = proofRefs(left, before);
  const afterProof = proofRefs(right, after);
  const proofKeys = [...new Set([...beforeProof, ...afterProof].map(stableRef))];
  let basisChanged: boolean | undefined = proofKeys.length ? false : undefined;
  for (const key of proofKeys) {
    const a = beforeProof.find(ref => stableRef(ref) === key);
    const b = afterProof.find(ref => stableRef(ref) === key);
    const oldProof = a && left.comparable(a);
    const newProof = b && right.comparable(b);
    if (a && (!oldProof || oldProof.limited) || b && (!newProof || newProof.limited) || restricted && (!a || !b)) {
      basisChanged = undefined;
      break;
    }
    basisChanged ||= !oldProof || !newProof || !same(oldProof.data, newProof.data);
  }
  const gaps = sufficient ? [] : [before?.limited || after?.limited ?
    '有版本的条款依据、作用点或关系尚未核实' : '已比较正式内容，作用点结果覆盖仍需核实'];
  if (proofKeys.length && basisChanged === undefined) gaps.push(restricted ? inaccessible : '有版本的依据尚未核实');
  return { items: [{ id, change, meaning, basisChanged, before: before?.member, after: after?.member, results,
    basis: [...new Set([before?.member.ref, after?.member.ref, ...beforeProof, ...afterProof])]
      .filter(ref => ref !== undefined) }], gaps };
}

const stableEdge = (edge: EdgeV2 | undefined) => edge && ({
  ...edge, ref: stableRef(edge.ref), evidence: comparisonRefs(edge.evidence),
});

type Walk = { rows: Map<string, { edge: EdgeV2; path?: EdgeV2[] }>; limited: boolean };

function walk(index: Index, roots: string[], depth: number): Walk {
  const rows: Walk['rows'] = new Map();
  const pending: { roots: string[]; path: EdgeV2[] }[] = [{ roots, path: [] }];
  const nodes = new Set(roots);
  let limited = false;
  for (const item of pending) {
    const remaining = 256 - rows.size;
    if (!remaining) { limited = true; break; }
    const incoming = index.incoming(item.roots, '', remaining + 1);
    limited ||= incoming.limited || incoming.stale || incoming.rows.length > remaining;
    for (const { key, edge } of incoming.rows.slice(0, remaining)) {
      const path = [...item.path, edge];
      if (!rows.has(key)) rows.set(key, { edge, path });
      if (path.length < depth && !nodes.has(edge.from)) {
        nodes.add(edge.from);
        pending.push({ roots: [edge.from], path });
      }
    }
  }
  return { rows, limited };
}

function affected(left: Index, right: Index, before?: { edge: EdgeV2; path?: EdgeV2[] },
    after?: { edge: EdgeV2; path?: EdgeV2[] }, comparable = true): ImpactV2 {
  const a = before?.edge;
  const b = after?.edge;
  const verified = comparable && (a && b || !left.restricted && !right.restricted);
  return { id: (b ?? a)!.from, before: a ? [a] : [], after: b ? [b] : [],
    ...(verified ? { changed: !same(stableEdge(a), stableEdge(b)) || !same(before?.path?.map(stableEdge), after?.path?.map(stableEdge)) } : {}),
    ...(before?.path || after?.path ? { paths: {
      before: before?.path ? [before.path] : [], after: after?.path ? [after.path] : [],
    } } : {}),
    basis: [a?.ref, b?.ref].filter(ref => ref !== undefined),
  };
}

function impactRoots(left: Index, right: Index, change: string) {
  const root = left.lookup(change)?.id ?? right.lookup(change)?.id ?? change;
  const ids = [...new Set([...left.impactFields(root), ...right.impactFields(root)].map(field => field.id))];
  if (!ids.length) {
    const withheld = left.withheldField(root) || right.withheldField(root);
    return { before: withheld ? [] : [root], after: withheld ? [] : [root], limited: withheld, fieldReview: false };
  }
  const before = ids.flatMap(id => left.impactFields(id));
  const after = ids.flatMap(id => right.impactFields(id));
  const keys = (fields: typeof before) => fields.flatMap(field => [field.id, field.alias]);
  const union = [...new Set([root, ...keys(before), ...keys(after)])];
  const withheld = (index: Index, fields: typeof before) => index.withheldField(root) ||
    ids.some(id => index.withheldField(id)) || index.restricted && fields.length !== ids.length;
  const leftLimited = withheld(left, before);
  const rightLimited = withheld(right, after);
  const fieldReview = !leftLimited && !rightLimited && (ids.length > 1 ||
    !same([...new Set(keys(before))].sort(order), [...new Set(keys(after))].sort(order)));
  return {
    before: leftLimited ? [...new Set(keys(before))] : union,
    after: rightLimited ? [...new Set(keys(after))] : union,
    limited: leftLimited || rightLimited || fieldReview, fieldReview,
  };
}

export function impact(request: RequestV2<'impact'>, left: Index, right: Index, cursor: string): Slice<ImpactV2> {
  const [afterChange, afterKey] = cursor ? JSON.parse(cursor) as [string, string] : ['', ''];
  const items: ImpactV2[] = [];
  const depth = request.depth ?? 1;
  const gaps = [depth > 1 ? '仅表示已逐版核实的路径；深度外影响、结果项和实际采用待核实' :
    '只覆盖直接反查；传递影响、结果项和实际采用待按用途核实'];
  const size = request.pageSize ?? 25;
  let next: string | undefined;
  for (const change of [...new Set(request.changes)].sort(order)) {
    if (order(change, afterChange) < 0) continue;
    const position = change === afterChange ? afterKey : '';
    const roots = impactRoots(left, right, change);
    const budget = size - items.length + 1;
    function candidates(index: Index, keys: string[]): Walk {
      if (depth > 1) return walk(index, keys, depth);
      const incoming = index.incoming(keys, position, budget);
      return { rows: new Map(incoming.rows.map(row => [row.key, row] as const)),
        limited: incoming.limited || incoming.stale };
    }
    const before = candidates(left, roots.before);
    const after = candidates(right, roots.after);
    const limited = before.limited || after.limited || roots.limited;
    if (limited) {
      const gap = roots.fieldReview ? '字段标识和名称的对应需另行核实' : '部分候选无法在当前范围或遍历上限内核实';
      if (!gaps.includes(gap)) gaps.push(gap);
    }
    for (const key of [...new Set([...before.rows.keys(), ...after.rows.keys()])].sort(order)) {
      if (order(key, position) <= 0) continue;
      if (items.length === size) return { items, next, gaps };
      items.push(affected(left, right, before.rows.get(key), after.rows.get(key), !limited));
      next = canonical([change, key]);
    }
  }
  return { items, gaps };
}
