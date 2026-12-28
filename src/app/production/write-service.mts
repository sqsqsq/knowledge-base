import type { AuthoringContext, WriteDraftQuery, WriteGroup as CompiledGroup, WriteRequest } from '../../ports/authoring.mjs';
import { canonical, canonicalDigest, Problem } from '../../shared/values.mjs';
import { compileWrite, normalizeWriteRequest, openWriteDraft, parseWriteForm, writeReferences } from './authoring.mjs';
import { mergeProductionCandidates, overlayCandidates } from './coverage.mjs';
import { acceptedRevision, historySteps, type History } from './item.mjs';
import { review } from './review.mjs';
import { checkedUses, type ConventionChecks } from './convention-use.mjs';
import type { Page } from '../../knowledge/records.mjs';
import { revisions } from '../../knowledge/revisions.mjs';
import type { WriteGroup, WriteGuard, WriteReceipt, WriteStore } from './write-store.mjs';
import { validateWriteOutput, writeOutput, type WriteOutputOptions } from './write-output.mjs';

export type WriteScope = Omit<AuthoringContext, 'revision'> & {
  gaps: string[];
  /** Trusted host binding for effective access and policy. */
  authority?: string;
  access?: ReadonlyMap<string, string>;
  catalog?: readonly string[];
  conventions?: ConventionChecks;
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
  const revision = canonicalDigest([binding.frame, scope.catalog, active.map(({ item, input, revision }) => [item, input, revision]).sort(),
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

export function draftWrite(scope: WriteScope, query: WriteDraftQuery) {
  const current = requireCurrent(scope);
  if (query.item && !current.steps.has(query.item)) throw new Problem('invalid_arguments', '草稿工作项未在当前范围登记');
  return { workspace: current.workspace, task: current.task, result: 'ok', ...openWriteDraft(current.context, query) };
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

function requireReceiptAccess(receipt: WriteReceipt, current: Current) {
  if (receipt.scope !== current.authority || Object.entries(receipt.access ?? {}).some(([item, grant]) =>
    current.context.access?.get(item) !== grant)) throw new Problem('out_of_scope', '编写回执超出当前授权范围');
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
  const result = failed ? (saved ? 'partial' : 'blocked') : saved ? 'saved' : 'unchanged';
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
  return { workspace: current.workspace, task: current.task, request, at, revision: current.context.revision,
    result, items, groups, replay, continuable, ...verification,
    gaps: [...new Set([...groups.flatMap(group => group.gaps ?? []), ...verification.gaps,
      ...(!sameFrame ? ['编写策略或有效词表已变化，请用当前评审修订接续'] : []),
      ...(!usesCurrent ? ['此回执涉及的技术约定须重新核对'] : []),
    ])] };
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
  const compiled = authorizeGroups(initial, compileWrite(initial.context, request, initial.calculation));
  if (request.mode === 'preview') {
    const verification = reviewed(initial, [...initial.context.histories], withPlan(initial.context.histories, compiled));
    const response = { workspace: initial.workspace, task: initial.task, request: request.request, at: request.at,
      revision: initial.context.revision, result: 'preview', items: compiled.flatMap(group => group.items), ...verification,
      gaps: [...new Set([...compiled.flatMap(group => group.gaps ?? []), ...verification.gaps])] };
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
