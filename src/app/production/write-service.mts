import type { AuthoringContext, WriteDraftQuery, WriteGroup as CompiledGroup, WriteIntent, WriteItem, WriteRequest } from '../../ports/authoring.mjs';
import { canonical, canonicalDigest, Problem } from '../../shared/values.mjs';
import { sourceContrast } from './authoring-source-contrast.mjs';
import { compileWrite, normalizeWriteRequest, openWriteDraft, parseProse, parseWriteForm, writeReferences } from './authoring.mjs';
import { mergeProductionCandidates, overlayCandidates } from './coverage.mjs';
import { acceptedRevision, historySteps, type History } from './item.mjs';
import { review } from './review.mjs';
import { checkedUses, type ConventionChecks } from './convention-use.mjs';
import type { Page } from '../../knowledge/records.mjs';
import { revisions } from '../../knowledge/revisions.mjs';
import { acceptedEvidence, type WriteGroup, type WriteGuard, type WriteReceipt, type WriteStore } from './write-store.mjs';
import { compileDomain, proposed, settled, type DomainResult } from './domain-proposals.mjs';
import type { Library } from '../../knowledge/domain/check.mjs';
import type { Statement } from '../../knowledge/domain/statement.mjs';
import { compileCarries, superseded, workingView, type CarryResult } from './working-memory.mjs';
import { validateWriteOutput, writeOutput, type WriteOutputOptions } from './write-output.mjs';
import { reviewPage } from './review-output.mjs';

export type WriteScope = Omit<AuthoringContext, 'revision'> & {
  gaps: string[];
  /** Trusted host binding for effective access and policy. */
  authority?: string;
  access?: ReadonlyMap<string, string>;
  catalog?: readonly string[];
  conventions?: ConventionChecks;
  /** The statements K already holds. Read only when a request makes or changes one. */
  proposals?: string;
  domain?: () => Omit<Library, 'pages'> & { official: readonly Statement[]; spaces?: readonly string[] };
};

type Current = ReturnType<typeof currentWrite>;

function writeFrame(scope: WriteScope) {
  const first = scope.histories[0];
  if (!first) throw new Problem('invalid_arguments', '任务不存在');
  const { workspace, task, knowledge } = first.task;
  const authority = canonicalDigest([workspace, task, scope.authority]);
  const frame = canonicalDigest([authority, knowledge, scope.identity, scope.item, scope.vocabulary]);
  return { workspace, task, authority, frame };
}

function currentWrite(scope: WriteScope, binding = writeFrame(scope), calculation = historySteps()) {
  const histories = [...scope.histories];
  const steps = histories.map(calculation.guard);
  const active = steps.filter((_, index) => index === 0 || !!histories[index]!.observations.length || !!histories[index]!.submissions.length);
  const revision = canonicalDigest([binding.frame, ...(scope.proposals ? [scope.proposals] : []), scope.catalog, active.map(({ item, input, revision }) => [item, input, revision]).sort(),
    histories.flatMap(history => history.submissions.filter(row => row.revision === null).map(row => row.raw))]);
  return { context: { ...scope, histories, revision }, ...binding, calculation,
    steps: new Map(steps.map(step => [step.item, step])) };
}

export function writeSummary(scope: WriteScope, calculation?: ReturnType<typeof historySteps>) {
  const { context } = currentWrite(scope, undefined, calculation);
  return { writeRevision: context.revision, writeReferences: scope.gaps.length ? [] : writeReferences(context) };
}

function requireCurrent(scope: WriteScope) {
  if (scope.gaps.length) throw new Problem('stale_input', scope.gaps.join('；'));
  return currentWrite(scope);
}

export function draftWrite(scope: WriteScope, query: WriteDraftQuery, output?: WriteOutputOptions) {
  const current = requireCurrent(scope);
  if (query.item && !current.steps.has(query.item)) throw new Problem('invalid_arguments', '草稿工作项未在当前范围登记');
  const { workspace, task, context } = current;
  if (!output) return { workspace, task, result: 'ok', ...openWriteDraft(context, query) };
  validateWriteOutput(output, true);
  if (!output.section || !/^\/sourceContrast(?:\/|$)/.test(output.section)) {
    throw new Problem('invalid_arguments', '草稿分段支持 /sourceContrast 及其中的路径');
  }
  const contrast = sourceContrast(context, query).details;
  const at = context.revision;
  const revision = canonicalDigest(['kb.write-draft-details/1', workspace, task, at, query, contrast]);
  if (output.at && output.at !== revision) throw new Problem('stale_input', '草稿修订或来源范围已变化，请重新打开草稿');
  const page = reviewPage({ workspace, task, result: 'ok', sourceContrast: contrast }, { ...output, section: output.section }, revision);
  return { workspace, task, result: 'ok', at, writeDetails: page.review };
}

function sameStep(left: WriteGuard, right: WriteGuard) {
  return left.input === right.input && left.revision === right.revision;
}

function composition(current: Current, histories: History[]) {
  return mergeProductionCandidates(histories, [...current.context.baseline], {
    version: current.context.histories[0]!.task.version, semantics: current.context.vocabulary,
  });
}

function withPlan(histories: readonly History[], groups: WriteGroup[]) {
  const pending = Map.groupBy(groups.flatMap(group => group.submissions), row => row.item);
  return histories.map(history => ({ ...history, submissions: [...history.submissions,
    ...(pending.get(history.task.item) ?? []).map(({ raw, proposal, dependencies }) =>
      ({ raw, dependencies, revision: proposal.revision + 1 })),
  ] }));
}

function currentUsesAreChecked(current: Current, history: History) {
  const uses = revisions(history.submissions).current?.conventionUses ?? [];
  return !uses.length || checkedUses(history, uses, current.calculation.advance(history).next, current.context.conventions);
}

function authorizeGroups(current: Current, groups: CompiledGroup[]) {
  const completed = new Set<string>();
  const histories = new Map(current.context.histories.map(row => [row.task.item, row]));
  return groups.map((group): WriteGroup => {
    if (!group.submissions.length) return group;
    if (group.requires?.some(id => !completed.has(id))) {
      return { ...group, submissions: [], items: group.items.map(({ id, group }) =>
        ({ id, group, status: 'blocked', reason: '前序变更未保存' })) };
    }
    const affected = group.guards.find(({ item }) => !currentUsesAreChecked(current, histories.get(item)!));
    if (affected) {
      const named = group.items.some(item => item.item === affected.item);
      return { ...group, submissions: [], items: group.items.map((item, index) =>
        ({ ...item, ref: undefined, status: (named ? item.item === affected.item : index === 0) ? 'stale_input' : 'blocked',
          reason: '本组使用的技术约定须重新核对' })) };
    }
    completed.add(group.id);
    return group;
  });
}

function difference(before: Page[], after: Page[]) {
  const older = new Map(before.map(page => [page.record.id, page.record]));
  const changed: { id: string; before?: Page['record']; after?: Page['record'] }[] = after.flatMap(({ record }) => {
    const previous = older.get(record.id);
    older.delete(record.id);
    return canonical(previous) === canonical(record) ? [] : [{ id: record.id, before: previous, after: record }];
  });
  return [...changed, ...[...older.values()].map(previous => ({ id: previous.id, before: previous }))];
}

function reviewed(current: Current, before: History[], after: History[]) {
  const baseline = [...current.context.baseline];
  const changes = composition(current, after);
  const effective = overlayCandidates(baseline, changes);
  const visible = scopedReview(after, current.context.access);
  const report = review(visible, current.context.gaps, true, baseline, current.calculation.advance(visible[0]!), effective);
  const delta = difference(overlayCandidates(baseline, composition(current, before)), effective);
  const scope = visible === after ? [] : ['本回执只核对已载入且获准的工作项，全任务请看 review'];
  return { changes, delta, checks: report.checks, gaps: [...new Set([...report.gaps, ...changes.pending, ...scope])] };
}

function scopedReview(histories: History[], access?: ReadonlyMap<string, string>) {
  const first = histories[0]!;
  const scan = first.task.scan;
  if (!access || !scan || scan.items.every(item => access.has(item.item))) return histories;
  const items = scan.items.filter(item => access.has(item.item));
  const evidence = new Set(items.flatMap(item => item.evidence));
  const rows = new Set(items.flatMap(item => item.rows));
  const visible = (entry: { evidence: string[] }) => entry.evidence.some(ref => evidence.has(ref));
  return [{ ...first, task: { ...first.task, scan: { ...scan, items,
    inventory: scan.inventory.filter(row => rows.has(row.id) || row.kind === 'gap' && visible(row)),
    facts: scan.facts.filter(visible), localObservations: scan.localObservations?.filter(visible),
    locations: scan.locations.filter(location => evidence.has(location.id)),
  } } }, ...histories.slice(1)];
}

function granted(receipt: WriteReceipt, current: Current) {
  return receipt.scope === current.authority && Object.entries(receipt.access ?? {}).every(([item, grant]) =>
    current.context.access?.get(item) === grant);
}

/** Open questions and corrections this author may still see. Everything here is rebuilt from the original receipts. */
export function workingMemory(store: WriteStore, scope: WriteScope, calculation?: ReturnType<typeof historySteps>) {
  const current = currentWrite(scope, undefined, calculation);
  const { visible, replaced } = remembered(store, scope, current);
  return workingView(current.context, visible, replaced);
}

function remembered(store: WriteStore, scope: WriteScope, current: Current) {
  const chain = store.list(current.workspace, current.task);
  return { replaced: superseded(chain.flatMap(row => row.receipts)),
    // An earlier task's per-item grants cannot be checked here, so only receipts without them carry over.
    visible: chain.reverse().flatMap(({ task, receipts }) => receipts.filter(receipt => task === current.task ? granted(receipt, current) :
      !Object.keys(receipt.access ?? {}).length && receipt.scope === canonicalDigest([current.workspace, task, scope.authority]))
      .map(receipt => ({ ...receipt, ...(task === current.task ? {} : { from: task }) }))) };
}

function requireReceiptAccess(receipt: WriteReceipt, current: Current) {
  if (!granted(receipt, current)) throw new Problem('out_of_scope', '编写回执超出当前授权范围');
}

export function receiptItems(receipt: WriteReceipt) {
  return [...new Set([...Object.keys(receipt.access ?? {}), ...receipt.observed.map(step => step.item)])];
}

function receiptView(storeReceipt: WriteReceipt, current: Current, replay: boolean) {
  requireReceiptAccess(storeReceipt, current);
  const { request, at, groups } = storeReceipt;
  const items = groups.flatMap(group => group.items);
  const failed = items.some(item => item.status !== 'saved' && item.status !== 'unchanged');
  const saved = items.some(item => item.status === 'saved');
  const carries = carryOutput(groups.flatMap(group => group.carries ?? []));
  // Leaving a question is not saving knowledge, so it never reports a saved draft.
  const lost = groups.flatMap(group => group.carries ?? []).filter(row => row.status !== 'recorded');
  const domain = groups.flatMap(group => group.domain ?? []);
  const unsettled = domain.filter(row => !settled(row));
  const result = !items.length && (carries || domain.length) ? sideOutcome([...groups.flatMap(group => group.carries ?? []), ...domain]) : failed ? (saved ? 'partial' : 'blocked') :
    saved ? (lost.length || unsettled.length ? 'partial' : 'saved') : 'unchanged';
  const bounds = new Map<string, { before: number; after: number }>();
  for (const { steps } of groups) for (const step of steps) {
    const prior = bounds.get(step.item);
    bounds.set(step.item, { before: prior?.before ?? step.revision - 1, after: step.revision });
  }
  const snapshot = (side: 'before' | 'after') => current.context.histories.map(history => {
    const limit = bounds.get(history.task.item)?.[side];
    return limit === undefined ? history : { ...history,
      submissions: history.submissions.filter(row => row.revision === null || row.revision <= limit),
    };
  });
  const after = snapshot('after');
  for (const [item, bound] of bounds) {
    const history = after.find(history => history.task.item === item);
    if (!history || acceptedRevision(history.submissions) !== bound.after) {
      throw new Problem('unavailable', '编写回执对应的工作项修订无法读回');
    }
  }
  const verification = reviewed(current, snapshot('before'), after);
  const authorized = new Set(receiptItems(storeReceipt));
  const usesCurrent = current.context.histories.filter(history => authorized.has(history.task.item))
    .every(history => currentUsesAreChecked(current, history));
  const sameFrame = storeReceipt.frame === current.frame;
  const continuable = sameFrame && usesCurrent && !current.context.gaps.length && storeReceipt.observed.every(step => {
    const now = current.steps.get(step.item);
    return now !== undefined && sameStep(step, now);
  }) && !groups.some(group => group.stale?.length || group.items.some(item => item.status === 'stale_input'));
  const contrast = continuable && localContrast(current, after, JSON.parse(storeReceipt.input) as WriteRequest, items);
  return { workspace: current.workspace, task: current.task, request, at, revision: current.context.revision,
    result, items, ...(contrast ? { sourceContrast: contrast } : {}), ...carries, ...domainOutput(domain), groups, replay, continuable, ...verification,
    gaps: [...new Set([...lost.map(({ id, reason }) => '待核问题 ' + id + ' 未留下：' + reason),
      ...unsettled.map(({ id, reason }) => '领域判断 ' + id + ' 未记录：' + reason), ...groups.flatMap(group => group.gaps ?? []), ...verification.gaps,
      ...(!sameFrame ? ['编写策略或有效词表已变化，请用当前评审修订接续'] : []),
      ...(!usesCurrent ? ['此回执涉及的技术约定须重新核对'] : []),
    ])] };
}

/** Which statement a proposal concerns and what a later correction has to name. The statement itself is under review /domain. */
function domainOutput(rows: DomainResult[], preview = false) {
  return rows.length ? { domain: rows.map(({ proposal, ...row }) => ({ ...row, ...(preview && row.status === 'recorded' ? { status: 'preview' as const } : {}),
    ...(proposal ? { proposal: proposal.statement.id, digest: proposal.digest, kind: proposal.statement.kind } : {}) })) } : undefined;
}

function carryOutput(rows: CarryResult[], preview = false) {
  return rows.length ? { carries: rows.map(({ carry, ...row }) => ({ ...row, ...preview && row.status === 'recorded' ? { status: 'preview' as const } :
    { issue: carry?.issue, change: carry?.change } })) } : undefined;
}

function sideOutcome(rows: { status: string }[]) {
  const kept = rows.filter(row => row.status === 'recorded').length, same = rows.filter(row => row.status === 'unchanged').length;
  return same === rows.length ? 'unchanged' : kept + same === rows.length ? 'recorded' : kept ? 'partial' : 'blocked';
}

/** Judgements about objects are read against the draft as this request leaves it. A group is kept whole or not at all. */
function proposeDomain(store: WriteStore, current: Current, request: WriteRequest, intents: WriteIntent[], compiled: WriteGroup[]) {
  const planned = withPlan(current.context.histories, compiled);
  const pages = overlayCandidates([...current.context.baseline], composition(current, planned));
  const formal = current.context.domain?.() ?? { official: [] };
  const relies = new Map<string, Set<string>>(), before = new Set(current.context.histories.flatMap(acceptedEvidence).map(read => read.id));
  const groupOf = (intent: WriteIntent) => intent.group ?? intent.id;
  const order = [...new Set([...compiled.map(row => row.id), ...intents.map(groupOf)])];
  /** The first group that is about to save it, which is this one if it saves it too. */
  const from = (id: string, wanted: string) => {
    const named = wanted.startsWith('@') ? wanted.slice(1) : undefined, judged = named && intents.find(row => row.id === named);
    return judged ? groupOf(judged) : compiled.toSorted((a, b) => Number(b.id === id) - Number(a.id === id)).find(row =>
      row.items.some(item => item.status === 'preview' && (named ? item.id === named : item.ref === wanted)) ||
      !before.has(wanted) && row.submissions.some(({ dependencies }) => dependencies.some(read => read.id === wanted)))?.id;
  };
  // Groups are saved in the order they are written, so nothing can wait for a later one.
  const follows = (origin: string | undefined, id: string) => !!origin && order.indexOf(origin) > order.indexOf(id);
  const later = (intent: WriteIntent, wanted: string) => follows(from(groupOf(intent), wanted), groupOf(intent));
  const results = compileDomain({ ...current.context, histories: planned }, request, intents, compiled.flatMap(group => group.items), relies,
    { ...formal, pages, later, pending: proposed(store.list(current.workspace, current.task).filter(row => row.task === current.task).flatMap(row => row.receipts)) });
  const failed = new Set(compiled.filter(group => group.items.some(item => item.status !== 'preview' && item.status !== 'unchanged')).map(group => group.id));
  // Read before any group is refused, while each still shows what it would have saved.
  const needs = new Map([...Map.groupBy(intents, groupOf)].map(([id, members]) => [id, [...new Set(members.flatMap(intent => [...relies.get(intent.id) ?? [],
    ...[intent.target, intent.to, ...intent.basis ?? [], ...intent.domain?.destinations?.flatMap(way => way.members) ?? []].filter(value => value?.startsWith('@')) as string[]])
    .flatMap(wanted => from(id, wanted) ?? []))].filter(origin => origin !== id)]));
  for (const [id, all] of Map.groupBy(results, row => row.group)) {
    const group = compiled.find(group => group.id === id), origins = needs.get(id)!;
    const late = origins.find(origin => follows(origin, id));
    const stopped = !!late || failed.has(id) || origins.some(origin => failed.has(origin));
    const rows = !stopped && all.every(settled) ? all : all.map((row): DomainResult => settled(row) ?
      { id: row.id, group: id, status: 'blocked', reason: late ? '所用的内容写在后面的组 ' + late + ' 里，请把那一组移到前面，或合成一组' : stopped ? '所依赖的内容未保存' : '同组的其他判断未记录' } : row);
    if (rows.some(row => !settled(row))) failed.add(id);
    if (!group) compiled.push({ id, guards: [], submissions: [], items: [], domain: rows, requires: origins });
    else {
      group.domain = rows;
      group.requires = [...new Set([...group.requires ?? [], ...origins])];
      if (failed.has(id)) Object.assign(group, { submissions: [], items: group.items.map(item => item.status === 'preview' || item.status === 'unchanged' ?
        { id: item.id, group: id, status: 'blocked', reason: '同组的领域判断未记录' } : item) });
    }
  }
  // What builds on a group that is not saved is not saved either, and a preview has to say so.
  for (const group of compiled) if (!failed.has(group.id) && group.requires?.some(id => failed.has(id))) {
    failed.add(group.id);
    const blocked = { group: group.id, status: 'blocked' as const, reason: '前序变更未保存' };
    Object.assign(group, { submissions: [], items: group.items.map(({ id }) => ({ id, ...blocked })), ...(group.domain ? { domain: group.domain.map(({ id }) => ({ id, ...blocked })) } : {}) });
  }
}

function localContrast(current: Current, histories: History[], request: WriteRequest, items: WriteItem[]) {
  if (!request.format) return undefined;
  const prose = new Set(request.intents.filter(intent => intent.op === 'claim' || intent.op === 'replace').map(intent => intent.id));
  const details = sourceContrast({ ...current.context, histories }, {}, items.filter(item => prose.has(item.id))).details;
  return details.length ? details : undefined;
}

type LoadScope = (items?: readonly string[]) => WriteScope;

export function beginWrite(store: WriteStore, load: LoadScope, value: unknown, output: WriteOutputOptions = {}) {
  const request = readWriteRequest(value);
  validateWriteOutput(output, request.mode === 'preview');
  const selected = request.intents.flatMap(intent => intent.item ?? []);
  const scope = load(selected);
  const binding = writeFrame(scope);
  const input = canonical(request);
  if (request.mode === 'apply') {
    const stored = store.read(binding.workspace, binding.task, request.request);
    if (stored) {
      const current = currentWrite(load(receiptItems(stored)));
      requireReceiptAccess(stored, current);
      if (stored.input !== input) throw new Problem('invalid_arguments', '请求号已经用于不同内容');
      return { kind: 'response' as const, response: writeOutput(receiptView(stored, current, true), output, stored.input) };
    }
  }
  if (scope.gaps.length) throw new Problem('stale_input', scope.gaps.join('；'));
  const initial = currentWrite(scope, binding);
  if (output.section && request.at !== initial.context.revision) {
    throw new Problem('stale_input', '预演输入已变化，请用当前评审版重新预演');
  }
  const left = request.intents.filter(intent => intent.op === 'carry');
  const judged = request.intents.filter(intent => intent.op === 'domain');
  const stated = request.intents.filter(intent => intent.op !== 'carry' && intent.op !== 'domain');
  if (stated.length && scope.histories[0]?.task.knowledge.status === 'resolved' && !scope.histories[0].task.sources.length) {
    throw new Problem('out_of_scope', '这个任务只含正式知识，没有原件。这里只能提议或更正领域判断，业务内容请用 build --source 另建任务');
  }
  const compiled = stated.length ? authorizeGroups(initial, compileWrite(initial.context, { ...request, intents: stated }, initial.calculation)) : [];
  if (judged.length) proposeDomain(store, initial, request, judged, compiled);
  if (left.length) {
    const { visible, replaced } = remembered(store, scope, initial);
    const carries = Map.groupBy(compileCarries(initial.context, request, left, compiled.flatMap(group => group.items),
      visible, replaced), row => row.group);
    for (const [id, rows] of carries) {
      const group = compiled.find(group => group.id === id);
      const stopped = group?.items.some(item => item.status !== 'preview' && item.status !== 'unchanged') || group?.domain?.some(row => !settled(row));
      if (group) group.carries = stopped ? rows.map(({ id, group, status, reason }) => status === 'recorded' ?
        { id, group, status: 'blocked', reason: '同组判断未保存' } : { id, group, status, reason }) : rows;
      else compiled.push({ id, guards: [], submissions: [], items: [], carries: rows });
    }
  }
  if (request.mode === 'preview') {
    const planned = withPlan(initial.context.histories, compiled);
    const verification = reviewed(initial, [...initial.context.histories], planned);
    const items = compiled.flatMap(group => group.items);
    const contrast = localContrast(initial, planned, request, items);
    const response = { workspace: initial.workspace, task: initial.task, request: request.request, at: request.at,
      revision: initial.context.revision, result: 'preview', items, ...(contrast ? { sourceContrast: contrast } : {}),
      ...carryOutput(compiled.flatMap(group => group.carries ?? []), true), ...domainOutput(compiled.flatMap(group => group.domain ?? []), true), ...verification,
      gaps: [...new Set([...compiled.flatMap(group => (group.domain ?? []).flatMap(row => settled(row) ? [] : ['领域判断 ' + row.id + ' 无法记录：' + row.reason])),
        ...compiled.flatMap(group => group.gaps ?? []), ...verification.gaps])] };
    return { kind: 'response' as const, response: writeOutput(response, output, input) };
  }
  const fresh = load(selected);
  if (fresh.gaps.length) throw new Problem('stale_input', fresh.gaps.join('；'));
  const current = writeFrame(fresh);
  if (current.frame !== initial.frame) throw new Problem('stale_input', '编写范围、身份策略或知识基线已变化');
  const groups = compiled.map(group => ({ ...group, items: group.items.map(item => item.status === 'preview' ?
    { ...item, status: 'saved' as const } : item) }));
  const involved = new Set([...selected, ...groups.flatMap(group => [
    ...group.guards.map(step => step.item), ...group.items.flatMap(item =>
      [...item.item ? [item.item] : [], ...item.choices?.flatMap(choice => choice.item ?? []) ?? []]),
    // A question repeats the wording it was raised about, so it needs the same grants.
    ...group.carries?.flatMap(row => row.carry?.members.flatMap(member => member.item ?? []) ?? []) ?? [],
  ])]);
  const access = fresh.access && Object.fromEntries([...fresh.access].filter(([item]) => involved.has(item)));
  const saved = store.commit({ workspace: current.workspace, task: current.task, request: request.request,
    at: request.at, input, scope: current.authority, frame: current.frame, access, baseline: fresh.baseline, groups });
  return { kind: 'receipt' as const, ...saved, summary: output.summary };
}

export function completeWrite(attempt: ReturnType<typeof beginWrite>, load: LoadScope) {
  if (attempt.kind === 'response') return attempt.response;
  const { receipt, replay } = attempt;
  return writeOutput(receiptView(receipt, currentWrite(load(receiptItems(receipt))), replay), { summary: attempt.summary }, receipt.input);
}

export function writeTask(store: WriteStore, load: LoadScope, value: unknown, output?: WriteOutputOptions) {
  return completeWrite(beginWrite(store, load, value, output), load);
}

export function readWriteRequest(value: unknown) {
  if (typeof value !== 'string') return normalizeWriteRequest(value);
  const trimmed = value.trimStart();
  if (/^\uFEFF?format:/.test(trimmed)) return parseProse(value);
  if (!trimmed.startsWith('{')) return parseWriteForm(value);
  let decoded: unknown;
  try {
    decoded = JSON.parse(trimmed);
  } catch {
    throw new Problem('invalid_arguments', '编写请求的 JSON 无法解析');
  }
  return normalizeWriteRequest(decoded);
}

export function recoverWrite(store: WriteStore, load: LoadScope, request: string, output: WriteOutputOptions = {}) {
  validateWriteOutput(output, true);
  const current = writeFrame(load());
  const receipt = store.read(current.workspace, current.task, request);
  if (!receipt) throw new Problem('invalid_arguments', '编写回执不存在');
  const response = { ...receiptView(receipt, currentWrite(load(receiptItems(receipt))), true),
    original: JSON.parse(receipt.input) as WriteRequest };
  return writeOutput(response, output, receipt.input);
}
