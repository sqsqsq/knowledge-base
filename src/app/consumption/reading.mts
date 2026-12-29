import type { Entered } from './domain-starts.mjs';
import { candidates, concerns, mentioned, type Unproven } from './confirmed-starts.mjs';
import { canonical, digest } from '../../shared/values.mjs';
import type { Query } from '../../investigation/advance.mjs';
import { effectReferences } from '../../knowledge/ownership.mjs';
import { axes, clauseKeys, clauseUse, decisionEvidence, ruleInput } from '../../knowledge/projection/clauses.mjs';
import { legacyFieldKey } from '../../ports/projection.mjs';
import { unique } from '../../knowledge/model/semantics.mjs';
import type { RecordPage } from '../../knowledge/records.mjs';
import { authorizedScopeGap, type EdgeV2, type FetchedV2, type ItemsV2, type MemberV2, type PointQuery,
  type ReadOp, type ReadStatus, type ReadV2, type RequestsV2, type RequestV2, type ResponseV2, type RuleV2 } from '../../ports/reading.mjs';
import type { Origin } from '../../ports/legacy-consumption.mjs';
import type { ConsumeRequestV2, ConsumeResponseV2, SearchSummary } from './contract.mjs';

const fingerprint = (value: unknown) => digest(canonical(value));
const usable = (state: ReadStatus) => state === 'ok' || state === 'partial' || state === 'no_match';
const stable = (ref: string) => ref.slice(ref.indexOf('/') + 1).replace(/@\d+$/u, '');
const keysOf = (row: MemberV2) => [row.id, row.ref, ...row.kind === 'field' ? [legacyFieldKey(row.page, row.name)] : []];
const exact = (row: MemberV2) => row.ref.startsWith(row.revision + '/');
const memberValue = (row: MemberV2) => row.digest;
const ruleEvidence = (row: RuleV2) => unique([
  ...row.evidence, ...row.rule.evidence, ...(row.context?.premises ?? []).flatMap(item => item.evidence),
  ...(row.context?.unknown ?? []).flatMap(item => typeof item === 'string' ? [] : item.evidence),
]);
type Scope = { id: string; name?: string; capabilities: string[]; evidence: string[]; relations: EdgeV2[] };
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
  search: SearchSummary;
  unproven: Unproven;
  /** Where a professional task started from. Its registration keeps this. */
  confirmed?: Pick<Origin, 'starts' | 'unconfirmed'>;
  gaps: string[];
  /** Said to the reader. Nothing read here is less certain for it. */
  notes: string[];
  restricted: boolean;
  limits: Set<string>;
};

function nextSearch({ status, candidateState }: Omit<SearchSummary, 'action'>, found: boolean): SearchSummary['action'] {
  if (status === 'unavailable') return 'retry';
  if (status === 'version_mismatch') return 'rebind';
  if (!usable(status) || candidateState === 'limited') return 'resolve';
  return candidateState === 'empty' ? 'refine' : found ? 'continue' : 'resolve';
}

export function readFindings(q: ConsumeRequestV2, read: ReadV2, response: ConsumeResponseV2,
    original?: Origin, priorRefs: string[] = [], enter?: (snapshot: string) => Entered): Findings | undefined {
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
    let status: ReadStatus = 'unsupported';
    let candidateState: SearchSummary['candidateState'];
    if (baseline!.capabilities.includes(op)) do {
      const result = call(op, { ...args, snapshot, ...(cursor ? { cursor } : {}) } as RequestsV2[Op]);
      status = result.status;
      // An index that lags behind says nothing about the exact reads of this snapshot, which are checked on their own.
      if (op === 'search' && status === 'version_mismatch') {
        items.clear();
        coverage = 'limited';
        break;
      }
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
      if (result.candidateState) candidateState = candidateState && candidateState !== result.candidateState
        ? 'limited' : result.candidateState;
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
    const outcome = usable(status) ? candidateState : status;
    queries.push({ id, value: op === 'search' && outcome ? [scope ?? op, outcome].join('/') : scope ?? '', coverage,
      members: [...items].map(([id, item]) => ({ id, value: value(item) })) });
    if (coverage !== 'complete' && op !== 'search') gaps.add('未取得完整读取：' + op);
    // What an earlier page said about the candidates does not hold for a search that then failed.
    return { id, items: [...items.values()], coverage, status, candidateState: usable(status) ? candidateState : undefined };
  }

  function batches<T>(rows: T[]) {
    const groups: T[][] = [];
    for (let offset = 0; offset < rows.length; offset += 64) groups.push(rows.slice(offset, offset + 64));
    return groups;
  }
  const resolve = (refs: string[]) => batches(unique(refs)).flatMap(refs =>
    collect('resolve', { refs }, row => row.id, memberValue).items);
  const entered = enter?.(snapshot);
  if (entered) {
    if (entered.status) { response.status = entered.status; return; }
    response.domain = entered.shown;
    queries.push(...entered.queries);
    for (const gap of entered.gaps) gaps.add(gap);
  }
  const byId = new Map<string, MemberV2>();
  const remember = (rows: MemberV2[]) => {
    for (const row of rows) {
      if (!exact(row) || byId.has(row.id) && byId.get(row.id)?.ref !== row.ref) failure = 'version_mismatch';
      byId.set(row.id, row);
    }
  };
  const requested = unique([
    ...q.changes.flatMap(change => [change.item, ...change.joins ?? []]),
    ...q.scope.flatMap(row => [row.use, ...row.uses ?? []]), ...priorRefs, ...original?.starts ?? [], ...entered?.refs ?? [],
  ]);
  const search = collect('search', { question: q.goal }, row => row.id, memberValue);
  const outcome = { status: search.status, coverage: search.coverage,
    ...(search.candidateState ? { candidateState: search.candidateState } : {}) };
  const summary: SearchSummary = { ...outcome, action: nextSearch(outcome, search.items.length > 0) };
  response.search = summary;
  const reached: MemberV2[] = resolve([...requested, ...search.items.map(row => row.id)]);
  remember(reached);
  if (!reached.length && search.status === 'version_mismatch') failure ??= 'version_mismatch';

  // A professional task keeps and accounts for whatever is taken in here. What it names, chose or changes is a start.
  // A search hit that only shares words with the question is shown and not taken in.
  const apart = new Set<string>();
  // Clauses taken in by themselves, an exception kept by some other object as often as not. The rest of what governs that object stays out.
  const alone = new Set<string>();
  const subjects = new Set<string>();
  let left: { id: string; ref: string; page: string; name: string }[] = [];
  let confirmed: Findings['confirmed'];
  if (!q.purpose) {
    const refsOf = (refs: string[]) => new Set(refs.flatMap(ref => [ref, stable(ref)]));
    const among = (row: MemberV2, refs: Set<string>) => keysOf(row).some(ref => refs.has(ref));
    const records = new Map<string, RecordPage>();
    const open = (pages: string[]) => {
      for (const refs of batches(unique(pages).filter(page => !records.has(page)))) {
        for (const row of collect('fetch', { refs, projection: 'record' }, row => row.member.id, row => row.member.digest).items) {
          if (row.projection === 'record') records.set(row.record.id, row.record);
        }
      }
    };
    // A page of evidence is what others rest on, never what a task is about.
    const objects = (rows: MemberV2[]) => rows.filter(row => (row.kind === 'record' || row.kind === 'scenario') && row.type !== 'Evidence')
      .map(row => ({ ...row, aliases: row.id === row.page ? records.get(row.page)?.aliases ?? [] : [] }));
    // A change may be written with a name in place of an identity.
    const stated = q.changes.map(change => [change.item, ...change.joins ?? []].flatMap(ref => {
      if (reached.some(row => among(row, refsOf([ref])))) return [ref];
      const named = collect('resolve', { refs: [ref], names: [ref] }, row => row.id, memberValue).items;
      remember(named);
      reached.push(...named.filter(row => !reached.some(({ id }) => id === row.id)));
      return [ref, ...named.map(row => row.id)];
    }));
    const chosen = refsOf([...stated.flat(), ...q.scope.filter(row => row.state === '包含').map(row => row.use), ...entered?.refs ?? []]);
    const given = refsOf([...requested, ...stated.flat()]);
    const kept = refsOf(priorRefs), begun = refsOf(original?.starts ?? []);
    const hits = new Set(search.items.map(row => row.id));
    const direct = reached.filter(row => !hits.has(row.id) || among(row, given));
    const picked = direct.filter(row => among(row, chosen));
    open(objects(reached).map(row => row.page));
    const written = mentioned([q.goal, ...stated.flat()], objects(reached));
    // An earlier registration does not say what it started from. Every page it holds counts, now and once it is registered again.
    const whole = original && !original.starts ? unique(direct.filter(row => among(row, kept)).map(row => row.page)) : [];
    const resumed = [...picked, ...direct.filter(row => among(row, begun))];
    const owners = resolve([...resumed.map(row => row.page), ...whole]);
    open(owners.map(row => row.page));
    // Only what is read as a whole now can be registered as a start.
    if (q.op === 'prepare') reached.push(...owners.filter(row => whole.includes(row.id) && !reached.some(({ id }) => id === row.id)));
    const starts = [...new Map(objects([...written, ...picked, ...owners]).map(row => [row.id, row])).values()];
    // With no object named, chosen or registered, or a change this knowledge does not hold, the words of the question are the only lead, as before.
    if (written.length || entered?.refs.length || original && !original.unconfirmed && (original.starts || priorRefs.length) ||
        picked.length && stated.every(refs => picked.some(row => among(row, refsOf(refs))))) {
      // A change to one clause or field starts from that alone. Its object is then not registered as taken whole.
      confirmed = { starts: unique([...starts.map(row => row.id).filter(id => reached.some(row => row.id === id)), ...resumed.map(row => row.id)]) };
      for (const { id } of starts) subjects.add(id);
      // Whoever registered a reference to a start may keep the case in which that start does not apply, whether or not the search met it.
      // Its page is read for the clauses about a start and stays out otherwise. A registration that names no starts is checked as it was made.
      const referring = original && !original.starts && q.op !== 'prepare' ? [] : batches(starts.map(row => row.id)).flatMap(roots =>
        collect('neighbors', { roots, relation: 'references', direction: 'in' }, row => row.ref + '/' + row.from + '/' + row.to, fingerprint)
          .items.map(row => row.from));
      open(referring);
      const named = [...new Map([...referring.flatMap(id => records.get(id) ?? []), ...objects(reached), ...starts].map(row => [row.id, row])).values()];
      // What was registered came through one of the starts. A registration that does not say which keeps every page it holds.
      const pages = new Set([...starts, ...direct.filter(row => !among(row, kept))].map(row => row.page));
      for (const row of direct) if (row.kind === 'clause' && !pages.has(row.page)) alone.add(row.id);
      for (const record of records.values()) if (!pages.has(record.id)) {
        const { id, controls, links = [], claims = [], approval } = record;
        // Who uses an object is asked about as a use of its own, and a page that merely refers to it does not rest on it.
        const tied = [controls ?? [], links.flatMap(link => ['uses', 'references'].includes(link.rel) ? [] : link.to)].flat();
        for (const clause of claims) {
          const { authority, uses = [], when } = clause.approval ?? approval ?? {};
          if (concerns(clause.text, [...tied, ...clauseUse(record, clause).targets, ...clauseKeys(record, clause), ...effectReferences(clause.effect),
            ...[authority ?? []].flat(), ...uses, ...axes(when)], starts, named)) {
            alone.add(id + '/' + clause.id);
          }
        }
      }
      const rest = reached.filter(row => !pages.has(row.page) && !direct.includes(row));
      for (const row of rest) apart.add(row.id);
      left = objects(rest);
    } else confirmed = { starts: unique(objects([...reached, ...starts]).map(row => row.id)), unconfirmed: true };
  }
  const roots = reached.filter(row => !apart.has(row.id));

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
  const add = (edge: EdgeV2) => {
    const { from, to, evidence } = edge;
    const row = scopes.get(from) ?? { id: from, capabilities: [], evidence: [], relations: [] };
    row.capabilities = unique([...row.capabilities, to]);
    row.evidence = unique([...row.evidence, ...evidence]);
    if (!row.relations.some(known => canonical(known) === canonical(edge))) row.relations.push(edge);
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
  const carriedClauses = new Set([...roots.filter(row => row.kind === 'clause').map(row => row.ref), ...[...alone].filter(id => !byId.has(id))]);
  const from = new Set(starts.map(row => row.id));
  // Uses that a scope already carries were one step away when they were chosen. They do not start another step.
  const own = new Set([...q.changes.flatMap(change => [change.item, ...change.joins ?? []]), ...q.scope.map(row => row.use),
    ...priorRefs, ...original?.starts ?? [], ...entered?.refs ?? [], ...search.items.flatMap(row => apart.has(row.id) ? [] : [row.id])]);
  const carried = new Set(q.scope.flatMap(row => row.uses ?? []).filter(id => !own.has(id)));
  const near = new Set(starts.filter(row => !carried.has(row.id) && !carried.has(row.ref)).map(row => row.id));
  const materials: Findings['materials'] = [];
  const readRecords = (refs: string[]) => collect('fetch', { refs, projection: 'record' }, row => row.member.id, row => row.member.digest)
    .items.flatMap(row => {
      if (row.projection !== 'record' || !refs.includes(row.member.id)) return [];
      remember([row.member]);
      if (q.purpose) materials.push(row);
      for (const clause of row.record.claims ?? []) {
        carriedClauses.add(row.record.id + '/' + clause.id);
        rememberPoint(ruleInput(row.record, clause));
      }
      return [row.record];
    });
  for (const page of pages) {
    if (failure) break;
    for (const record of readRecords([page])) for (const scenario of record.scenarios ?? []) {
      from.add(scenario.id);
      if (near.has(record.id)) near.add(scenario.id);
    }
  }
  for (const row of related([...from], 'uses', 'out')) add(row);
  // What a start uses brings its own conditions, one step along the relation. Whoever else uses it stays out.
  const used = unique([...scopes.values()].filter(row => near.has(row.id)).flatMap(row => row.capabilities)).filter(id => !pages.includes(id)).sort();
  for (const refs of batches(used)) if (!failure) readRecords(refs);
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
  // The point of a clause taken in by itself belongs to another object, unless what it governs is a start.
  const governs = (id: string, point?: MemberV2['point']) => !alone.has(id) || !!point?.controls && subjects.has(point.controls);
  for (const member of roots) if (governs(member.id, member.point)) rememberPoint(member.point);
  for (let wanted = [...carriedClauses].sort(); wanted.length && !failure;) {
    const over = new Set<string>();
    for (const refs of batches(wanted)) {
      if (failure) break;
      const rules = collect('fetch', { refs, projection: 'clause' }, row => row.member.id, row => row.member.digest);
      for (const row of rules.items) if (row.projection === 'clause' && row.rule) {
        remember([row.member]);
        if (governs(row.member.id, row.rule)) rememberPoint(row.rule);
        fetched.set(row.member.id, { member: row.member, clause: row.clause, rule: row.rule,
          evidence: row.evidence, priorities: row.priorities ?? [], context: row.context });
        for (const edge of row.priorities ?? []) if ([edge.under].flat().includes(row.member.id)) over.add(edge.over);
      }
    }
    // A clause that a registered order sets aside is only understood beside the one that comes first.
    wanted = q.purpose ? [] : [...over].filter(id => !fetched.has(id) && !alone.has(id)).sort();
    for (const id of wanted) { alone.add(id); carriedClauses.add(id); }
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
  // A clause names its own scope. When no combined read found that scope, ask for it alone: an edge that should have
  // been in the combined answer shows that an empty result there was a loss, not an unrestricted rule.
  const asked = new Set(capabilities);
  const unseen = unique([...fetched.values()].flatMap(row => row.rule.use ?? []).filter(use => !scopes.has(use)));
  for (const use of unseen) for (const edge of failure ? [] : related([use], 'uses', 'out')) if (asked.has(edge.to)) {
    add(edge);
    gaps.add('关系合并读取漏掉了条款写明的适用对象，适用范围可能未取全');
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
  if (failure) {
    response.status = failure;
    if (failure === 'denied') delete response.search;
    delete response.domain;
    return;
  }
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
    const scoped = row.rule.support && !restricted ? new Set(row.rule.evidence) : undefined;
    if (!refs.length && !scoped || refs.some(ref => !evidence.has(ref) && !scoped?.has(ref))) {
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
  // Listed once everything else is known: what a relation reached is in sight already, and only what the reader got counts as brought.
  const inSight = new Set([...capabilities, ...scopes.keys()]);
  const shown = left.filter(row => !inSight.has(row.id)).map(row => ({ ...row, brought: rules.filter(({ member }) => member.page === row.page).length }));
  const unproven: Unproven = { ...(shown.length ? { candidates: candidates(q.goal, shown) } : {}),
    ...(confirmed?.unconfirmed && search.items.length ? { unconfirmed: true } : {}) };
  return { snapshot, auth: baseline.readableScope, semantics: baseline.semanticVersion, roots,
    scopes: visibleScopes, materials,
    rules, evidence, queries, relationLimits, search: summary, unproven, confirmed, limits, restricted, gaps: [...gaps], notes: entered?.notes ?? [] };
}
