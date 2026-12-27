import { canonical, digest } from '../../shared/values.mjs';
import type { Query } from '../../investigation/advance.mjs';
import { decisionEvidence, ruleInput } from '../../knowledge/projection/clauses.mjs';
import { unique } from '../../knowledge/model/semantics.mjs';
import { authorizedScopeGap, type EdgeV2, type FetchedV2, type ItemsV2, type MemberV2, type PointQuery,
  type ReadOp, type ReadStatus, type ReadV2, type RequestsV2, type RequestV2, type ResponseV2, type RuleV2 } from '../../ports/reading.mjs';
import type { ConsumeRequestV2, ConsumeResponseV2 } from './contract.mjs';

const fingerprint = (value: unknown) => digest(canonical(value));
const usable = (state: ReadStatus) => state === 'ok' || state === 'partial' || state === 'no_match';
const exact = (row: MemberV2) => row.ref.startsWith(row.revision + '/');
const memberValue = (row: MemberV2) => row.digest;
const ruleEvidence = (row: RuleV2) => unique([
  ...row.evidence, ...row.rule.evidence, ...(row.context?.premises ?? []).flatMap(item => item.evidence),
  ...(row.context?.unknown ?? []).flatMap(item => typeof item === 'string' ? [] : item.evidence),
]);
type Scope = { id: string; name?: string; capabilities: string[]; evidence: string[]; reasons: string[] };
export type VisibleRule = RuleV2 & { uses: string[]; searches: string[] };
export type Findings = {
  snapshot: string;
  auth: string;
  semantics: string;
  roots: MemberV2[];
  materials: Extract<FetchedV2, { projection: 'record' }>[];
  scopes: Scope[];
  rules: VisibleRule[];
  evidence: Map<string, FetchedV2 & { projection: 'evidence' }>;
  queries: Query[];
  relationLimits: { roots: string[]; relation: string; direction: 'in' | 'out' }[];
  gaps: string[];
  restricted: boolean;
  limits: Set<string>;
};

export function readFindings(q: ConsumeRequestV2, read: ReadV2, response: ConsumeResponseV2,
    priorRefs: string[] = []): Findings | undefined {
  const request = { providerV: 2 as const, target: q.target };
  let sequence = 0;
  const call = <Op extends ReadOp>(op: Op, args: RequestsV2[Op]): ResponseV2<Op> =>
    read({ ...request, op, requestId: q.requestId + '.' + ++sequence, ...args } as unknown as RequestV2<Op>);
  const opened = call('open', { requestedSnapshot: q.snapshot, purpose: q.actual?.purpose ?? q.purpose ?? 'impact',
    knownAt: q.knownAt, eventAt: q.eventAt });
  response.status = opened.status;
  const baseline = opened.items[0];
  if (!usable(opened.status) || !opened.snapshot || !baseline || q.snapshot && q.snapshot !== opened.snapshot) {
    if (usable(opened.status)) response.status = q.snapshot && opened.snapshot !== q.snapshot ? 'version_mismatch' : 'unavailable';
    return;
  }
  const snapshot = opened.snapshot;
  type Coverage = Pick<ResponseV2, 'gaps' | 'coverage'>;
  const legacyScopeOnly = (result: Coverage) => result.coverage.restricted === undefined &&
    result.gaps.length > 0 && result.gaps.every(gap => gap === authorizedScopeGap);
  const restrictedToReader = (result: Coverage) => result.coverage.restricted ??
    result.gaps.includes(authorizedScopeGap);
  let restricted = restrictedToReader(opened);
  const gaps = new Set(opened.coverage.restricted === undefined ? opened.gaps.filter(gap => gap !== authorizedScopeGap) : opened.gaps);
  if (opened.coverage.state !== 'complete' && !legacyScopeOnly(opened) && !gaps.size) gaps.add('未取得完整读取：open');
  const queries: Query[] = [];
  let failure: 'denied' | 'version_mismatch' | undefined;
  function collect<Op extends Exclude<ReadOp, 'open'>>(op: Op, args: Omit<RequestsV2[Op], 'snapshot'>,
      identity: (item: ItemsV2[Op]) => string, value: (item: ItemsV2[Op]) => string) {
    const id = fingerprint([op, args]);
    const items = new Map<string, ItemsV2[Op]>();
    const seen = new Set<string>();
    let cursor: string | undefined;
    let coverage: Query['coverage'] = 'unknown';
    let scope: string | undefined;
    if (baseline!.capabilities.includes(op)) do {
      const result = call(op, { ...args, snapshot, ...(cursor ? { cursor } : {}) } as RequestsV2[Op]);
      if (result.status === 'denied' || result.status === 'version_mismatch' || result.snapshot && result.snapshot !== snapshot) {
        failure = result.status === 'denied' ? 'denied' : 'version_mismatch';
        break;
      }
      if (!usable(result.status) || result.snapshot !== snapshot) {
        coverage = 'limited';
        break;
      }
      if (scope !== undefined && scope !== result.coverage.scope) {
        failure = 'version_mismatch';
        break;
      }
      scope = result.coverage.scope;
      restricted ||= restrictedToReader(result);
      const subsetComplete = legacyScopeOnly(result);
      coverage = result.coverage.state === 'limited' && subsetComplete ? 'complete' : result.coverage.state;
      if (result.status === 'partial' && coverage === 'complete' && !subsetComplete) coverage = 'limited';
      for (const item of result.items as ItemsV2[Op][]) {
        const key = identity(item);
        const prior = items.get(key);
        if (prior && value(prior) !== value(item)) failure = 'version_mismatch';
        items.set(key, item);
      }
      cursor = coverage === 'more' ? result.nextCursor : undefined;
      if (cursor && seen.has(cursor)) {
        coverage = 'limited';
        break;
      }
      if (cursor) seen.add(cursor);
    } while (cursor && !failure);
    if (coverage === 'more') coverage = 'limited';
    queries.push({ id, value: scope ?? '', coverage,
      members: [...items].map(([id, item]) => ({ id, value: value(item) })) });
    if (coverage !== 'complete' && op !== 'search') gaps.add('未取得完整读取：' + op);
    return { id, items: [...items.values()], coverage };
  }

  function batches<T>(rows: T[]) {
    const groups: T[][] = [];
    for (let offset = 0; offset < rows.length; offset += 64) groups.push(rows.slice(offset, offset + 64));
    return groups;
  }
  const resolve = (refs: string[]) => batches(unique(refs)).flatMap(refs =>
    collect('resolve', { refs }, row => row.id, memberValue).items);
  const byId = new Map<string, MemberV2>();
  const remember = (rows: MemberV2[]) => {
    for (const row of rows) {
      if (!exact(row) || byId.has(row.id) && byId.get(row.id)?.ref !== row.ref) failure = 'version_mismatch';
      byId.set(row.id, row);
    }
  };
  const requested = unique([
    ...q.changes.flatMap(change => [change.item, ...change.joins ?? []]),
    ...q.scope.flatMap(row => [row.use, ...row.uses ?? []]), ...priorRefs,
  ]);
  const search = collect('search', { question: q.goal }, row => row.id, memberValue);
  const roots = resolve([...requested, ...search.items.map(row => row.id)]);
  remember(roots);

  const edges = new Map<string, EdgeV2>();
  const relationLimits: Findings['relationLimits'] = [];
  const scopes = new Map<string, Scope>();
  const related = (roots: string[], relation: string, direction: 'in' | 'out') =>
    batches(unique(roots)).flatMap(roots => {
      const result = collect('neighbors', { roots, relation, direction }, row => row.ref + '/' + row.from + '/' + row.to,
        fingerprint);
      if (result.coverage !== 'complete') relationLimits.push({ roots, relation, direction });
      for (const row of result.items) edges.set(canonical(row), row);
      return result.items;
    });
  const add = ({ from, to, ref, evidence }: EdgeV2) => {
    const row = scopes.get(from) ?? { id: from, capabilities: [], evidence: [], reasons: [] };
    row.capabilities = unique([...row.capabilities, to]);
    row.evidence = unique([...row.evidence, ...evidence]);
    row.reasons = unique([...row.reasons, ref]);
    scopes.set(from, row);
  };
  const fetched = new Map<string, RuleV2>();
  const points = new Map<string, PointQuery>();
  const pointUses = new Map<string, Set<string>>();
  const pointKey = ({ controls, event, stage }: NonNullable<MemberV2['point']>) => canonical([controls, event, stage]);
  function rememberPoint(point?: MemberV2['point'], use?: string) {
    if (!point?.controls || !point.event || !point.stage) return;
    const key = pointKey(point);
    points.set(key, { controls: point.controls, event: point.event, stage: point.stage });
    if (use) {
      const uses = pointUses.get(key) ?? new Set<string>();
      uses.add(use);
      pointUses.set(key, uses);
    }
  }

  // Confirm indexed starts before following any edge. Rules may live on pages
  // separate from both the capability and the scenario that uses it.
  const starts = roots.filter(row => row.kind === 'record' || row.kind === 'scenario');
  const pages = unique(starts.map(row => row.page));
  const carriedClauses = new Set(roots.filter(row => row.kind === 'clause').map(row => row.ref));
  const from = new Set(starts.map(row => row.id));
  const materials: Findings['materials'] = [];
  for (const page of pages) {
    if (failure) break;
    const result = collect('fetch', { refs: [page], projection: 'record' }, row => row.member.id, row => row.member.digest);
    for (const row of result.items) if (row.projection === 'record' && row.member.id === page) {
      remember([row.member]);
      if (q.purpose) materials.push(row);
      for (const scenario of row.record.scenarios ?? []) from.add(scenario.id);
      for (const clause of row.record.claims ?? []) {
        carriedClauses.add(row.record.id + '/' + clause.id);
        rememberPoint(ruleInput(row.record, clause));
      }
    }
  }
  for (const row of related([...from], 'uses', 'out')) add(row);
  const capabilities = unique([...from, ...[...scopes.values()].flatMap(row => row.capabilities)]);
  for (const row of related(capabilities, 'uses', 'in')) add(row);
  remember(resolve([...scopes.keys(), ...[...scopes.values()].flatMap(row => row.capabilities)]));

  const useRoots = unique([...capabilities, ...scopes.keys()]);
  const usesOfRules = related(useRoots, 'applies_to', 'in');
  const scopesUsing = (target: string) => [...scopes.values()].filter(row => row.id === target || row.capabilities.includes(target));
  const pointEdges = [...usesOfRules, ...related(useRoots, 'controls', 'in')];
  remember(resolve(pointEdges.map(row => row.from)));
  for (const edge of pointEdges) {
    const member = byId.get(edge.from);
    if (!member) continue;
    rememberPoint(member.point);
    if (edge.relation === 'applies_to') for (const scope of scopesUsing(edge.to)) rememberPoint(member.point, scope.id);
    if (member.kind === 'clause') carriedClauses.add(member.ref);
  }
  for (const member of roots) rememberPoint(member.point);
  for (const refs of batches([...carriedClauses].sort())) {
    if (failure) break;
    const rules = collect('fetch', { refs, projection: 'clause' }, row => row.member.id, row => row.member.digest);
    for (const row of rules.items) if (row.projection === 'clause' && row.rule) {
      remember([row.member]);
      rememberPoint(row.rule);
      fetched.set(row.member.id, { member: row.member, clause: row.clause, rule: row.rule,
        evidence: row.evidence, priorities: row.priorities ?? [], context: row.context });
    }
  }
  const groups = new Map<string, Set<string>>();
  const limits = new Set<string>();
  const groupKey = (point: NonNullable<MemberV2['point']>, use?: string) => canonical([pointKey(point), use]);
  if (!points.size && roots.length) gaps.add('未能定位结构化作用点，原位条款仅供补查');
  for (const point of points.values()) {
    if (failure) break;
    const candidates = [...scopes.values()].filter(scope => scope.id === point.controls || scope.capabilities.includes(point.controls) || pointUses.get(pointKey(point))?.has(scope.id));
    for (const use of candidates.length ? candidates.map(row => row.id) : [undefined]) {
      const group = collect('rulesFor', { ...point, ...(use ? { uses: [use] } : {}) },
        row => row.member.id, row => row.member.digest);
      if (group.coverage !== 'complete') limits.add(groupKey(point, use));
      for (const row of group.items) {
        const old = fetched.get(row.member.id);
        if (!exact(row.member) || old && old.member.ref !== row.member.ref) { failure = 'version_mismatch'; break; }
        fetched.set(row.member.id, row);
        const key = canonical([row.member.id, use]);
        const dependencies = groups.get(key) ?? new Set<string>();
        dependencies.add(group.id);
        groups.set(key, dependencies);
      }
    }
  }
  const evidence = new Map<string, FetchedV2 & { projection: 'evidence' }>();
  const evidenceRefs = unique([...[...edges.values()].flatMap(row => row.evidence), ...[...fetched.values()].flatMap(row =>
    [...ruleEvidence(row), ...decisionEvidence({ effective: row.rule.effective, priorities: row.priorities })])]);
  for (const refs of batches(evidenceRefs)) {
    if (failure) break;
    const result = collect('fetch', { refs, projection: 'evidence' }, row => row.member.ref, row => row.member.digest);
    for (const row of result.items) {
      if (row.projection !== 'evidence' || !refs.includes(row.member.ref) || !exact(row.member)) {
        failure = 'version_mismatch';
        break;
      }
      evidence.set(row.member.ref, row);
    }
  }
  if (failure) { response.status = failure; return; }
  const visibleScopes = [...scopes.values()]
    .filter(scope => scope.evidence.length && scope.evidence.every(ref => evidence.has(ref)))
    .map(scope => ({ ...scope, name: byId.get(scope.id)?.name }));
  const scopesFor = (row: RuleV2) => visibleScopes.filter(scope =>
    row.rule.use !== undefined ? row.rule.use.includes(scope.id) || row.rule.use.some(use => scope.capabilities.includes(use)) :
      row.rule.controls === scope.id || scope.capabilities.includes(row.rule.controls ?? '') ||
      usesOfRules.some(edge => edge.from === row.member.id && (edge.to === scope.id || scope.capabilities.includes(edge.to))));
  const limitPoint = (point: NonNullable<MemberV2['point']>, usages: string[]) => {
    for (const use of usages.length ? usages : [undefined]) limits.add(groupKey(point, use));
  };
  const rules: VisibleRule[] = [];
  for (const row of fetched.values()) {
    const uses = scopesFor(row).map(scope => scope.id).sort();
    const refs = ruleEvidence(row);
    const approvalRefs = decisionEvidence({ effective: row.rule.effective, priorities: row.priorities });
    if (!refs.length || refs.some(ref => !evidence.has(ref))) {
      limitPoint(row.rule, uses);
      gaps.add('部分条款缺少可核实的同版依据');
      continue;
    }
    if (approvalRefs.some(ref => !evidence.has(ref))) {
      limitPoint(row.rule, uses);
      gaps.add('部分批准或优先决定的依据未取得');
    }
    const dependencies = [undefined, ...uses].flatMap(use => [...groups.get(canonical([row.member.id, use])) ?? []]);
    rules.push({ ...row, uses, evidence: refs, searches: unique(dependencies) });
  }
  for (const member of byId.values()) {
    if (member.kind !== 'clause' || !member.point || fetched.has(member.id) || !carriedClauses.has(member.ref)) continue;
    const applicability = usesOfRules.filter(edge => edge.from === member.id).flatMap(edge => scopesUsing(edge.to).map(scope => scope.id));
    limitPoint(member.point, unique(applicability));
    gaps.add('部分已定位条款未能复读');
  }
  if (visibleScopes.length !== scopes.size) gaps.add('部分用途关系缺少可核实的同版依据');
  if (!roots.length) gaps.add('没有取得已核的调查起点');
  return { snapshot, auth: baseline.readableScope, semantics: baseline.semanticVersion, roots,
    scopes: visibleScopes, materials,
    rules, evidence, queries, relationLimits, limits, restricted, gaps: [...gaps] };
}
