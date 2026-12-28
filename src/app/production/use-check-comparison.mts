import type { decide, RuleInput } from '../../knowledge/judgment/decide.mjs';
import { active, condition, conditionKeys, normalizeEffect, object, scalar, unique,
  type Inputs } from '../../knowledge/model/semantics.mjs';
import { ruleInput } from '../../knowledge/projection/clauses.mjs';
import { clauseId, unversionedRef } from '../../knowledge/projection/formal-identity.mjs';
import type { Page } from '../../knowledge/records.mjs';
import { authorizedScopeGap } from '../../ports/reading.mjs';
import type { UseCheckFeedback, UseCheckItem, UseCheckObservation, UseCheckOccurrence,
  UseCheckPoint } from '../../ports/use-check.mjs';
import { canonical, canonicalDigest } from '../../shared/values.mjs';
import { deliveryEvidenceRefs, deliveryFields, deliveryText, type DeliveryView } from './delivery-view.mjs';

type BranchReplacement = { before: string; after: string };
type OccurrenceRead = { observation: UseCheckObservation; knownAt?: string; eventAt?: string };

export type UseCheckOccurrenceComparison = {
  occurrence: UseCheckOccurrence; fields?: Readonly<Record<string, string>>; questionId?: string;
  before?: OccurrenceRead; after?: OccurrenceRead;
};
export type UseCheckContractComparison = {
  expected: UseCheckFeedback; observed?: UseCheckFeedback; basis: 'replay' | 'actual';
};
export type UseCheckComparisonInput = {
  basis?: 'candidate' | 'prepared'; before?: readonly Page[]; after?: readonly Page[];
  beforeRevision?: string; afterRevision?: string;
  replacements?: readonly BranchReplacement[]; occurrences?: readonly UseCheckOccurrenceComparison[];
  contracts?: readonly UseCheckContractComparison[];
};

const itemId = (...parts: unknown[]) => 'use-check.' + canonicalDigest(parts);
const pointFields = ['event', 'stage', 'time_basis', 'zone', 'use'];

export function useCheckInputFields(rule: RuleInput): string[] {
  return unique(conditionKeys(condition(rule)).filter(field => !pointFields.includes(field)));
}

function isInput(value: unknown): value is Inputs[string] {
  return scalar(value) || object(value) && Object.keys(value).length === 2 &&
    typeof value.value === 'number' && scalar(value.value) && typeof value.unit === 'string' && scalar(value.unit);
}

function projectInputs(occurrence: UseCheckOccurrence, fields?: UseCheckOccurrenceComparison['fields']) {
  if (occurrence.role !== 'positive' || !occurrence.memberRef || !occurrence.ref || !occurrence.point?.use ||
      !occurrence.point.controls || !occurrence.point.event || !occurrence.point.stage ||
      !occurrence.position.path || !occurrence.position.source || !occurrence.position.snapshot) return;

  const row = fields ? occurrence.actual : occurrence.input;
  if (!object(row)) return;
  const mappings = fields ? Object.entries(fields) : Object.keys(row).map(field => [field, field] as const);
  const entries: [string, Inputs[string]][] = [];
  const missing: string[] = [];
  const empty: string[] = [];
  const unsupported: string[] = [];
  for (const [field, key] of mappings) {
    if (pointFields.includes(field)) continue;
    const value = row[key];
    if (!Object.hasOwn(row, key)) missing.push(field);
    else if (value === null) empty.push(field);
    else if (!isInput(value)) unsupported.push(field);
    else entries.push([field, value]);
  }
  return { input: Object.fromEntries(entries), missing, empty, unsupported };
}

export function useCheckOccurrenceInputs(occurrence: UseCheckOccurrence, fields?: UseCheckOccurrenceComparison['fields']): Inputs | undefined {
  return projectInputs(occurrence, fields)?.input;
}

type Branch = { rule: RuleInput; rulePage?: string };
type BranchPair = { before: Branch; after: Branch; beforeRef: string; afterRef: string };

function branches(pages: readonly Page[] = []) {
  const rows = new Map<string, Branch | null>();
  for (const { record } of pages) for (const clause of record.claims ?? []) {
    const id = clauseId(record, clause);
    rows.set(id, rows.has(id) ? null : {
      rule: ruleInput(record, clause), rulePage: record.type === 'BusinessRule' ? record.id : undefined,
    });
  }
  return rows;
}

function evidenceScope({ rule, rulePage }: Branch) {
  const { controls, event, stage, scope, time_basis, zone, use } = rule;
  const point = controls && event && stage ? { controls, event, stage, use: use?.length === 1 ? use[0] : undefined } : undefined;
  if (!point && !rulePage) return;
  return { point, key: canonical([point ? undefined : rulePage, controls, event, stage, time_basis, zone, scope, use]) };
}

function sharedEvidence(pairs: readonly BranchPair[], baseline: Iterable<Branch | null>,
    basis: 'candidate' | 'prepared'): UseCheckItem[] {
  if (pairs.length < 2) return [];
  const refsOf = (branch: Branch) => unique(branch.rule.evidence.map(unversionedRef));
  const usesByScope = new Map<string, Map<string, number>>();
  for (const branch of baseline) {
    const scope = branch && evidenceScope(branch);
    if (!branch || !scope) continue;
    const uses = usesByScope.get(scope.key) ?? new Map<string, number>();
    for (const ref of refsOf(branch)) uses.set(ref, (uses.get(ref) ?? 0) + 1);
    usesByScope.set(scope.key, uses);
  }
  const comparable = pairs.flatMap(pair => {
    const scope = evidenceScope(pair.before);
    if (!scope || scope.key !== evidenceScope(pair.after)?.key) return [];
    const uses = usesByScope.get(scope.key);
    const previous = refsOf(pair.before).filter(ref => uses?.get(ref) === 1);
    const common = refsOf(pair.after);
    if (!previous.length || !common.length || previous.some(ref => common.includes(ref))) return [];
    return [{ pair, previous, common, point: scope.point, group: canonical([scope.key, common]) }];
  });
  return [...Map.groupBy(comparable, row => row.group).values()].flatMap(rows => {
    const first = rows[0];
    if (!first || rows.length < 2) return [];
    const examples = rows.slice(0, 2);
    return [{ id: itemId('shared-evidence', basis, first.group, rows.map(row => row.pair.beforeRef).sort()),
      kind: 'contract', basis, observation: 'different', support: 'computed', point: first.point,
      summary: '本次对照中有 ' + rows.length + ' 条分支原先各有专有依据，现在只剩共同引用。请核对是否仍能定位每条发生记录。',
      refs: [...new Set(examples.flatMap(({ pair }) => [pair.beforeRef, pair.afterRef]))],
      before: { count: rows.length, members: examples.map(({ pair, previous }) => ({ ref: pair.beforeRef, evidence: previous.slice(0, 2) })) },
      after: { members: examples.map(({ pair }) => pair.afterRef), evidence: first.common.slice(0, 2) },
    } satisfies UseCheckItem];
  });
}

function replacements(before: ReadonlyMap<string, unknown>, after: ReadonlyMap<string, unknown>,
    declared: readonly BranchReplacement[] = []) {
  const pairs = [...new Map(declared.map(pair => {
    const stable = { before: unversionedRef(pair.before), after: unversionedRef(pair.after) };
    return [canonical(stable), stable];
  })).values()];
  const byOld = Map.groupBy(pairs, pair => pair.before);
  const byNew = Map.groupBy(pairs, pair => pair.after);
  return new Map(pairs.filter(pair => before.get(pair.before) && after.get(pair.after) &&
    !after.has(pair.before) && !before.has(pair.after) && byOld.get(pair.before)?.length === 1 &&
    byNew.get(pair.after)?.length === 1).map(pair => [pair.before, pair.after]));
}

function structure(before: RuleInput, after: RuleInput | null | undefined, beforeRef: string, afterRef: string | undefined,
    basis: 'candidate' | 'prepared') {
  const refs = unique([beforeRef, ...afterRef ? [afterRef] : []]);
  const item = { id: itemId('slots', basis, refs), kind: 'contract' as const, basis, refs };
  const left = normalizeEffect(before.effect, !before.structured);
  if (!after) return left ? { ...item, observation: 'incomplete', support: 'unknown',
    summary: '前版分支有结果槽，未找到可唯一配对的现行分支。', before: { ref: beforeRef, slots: left } } satisfies UseCheckItem : undefined;
  if (canonical(before.effect) === canonical(after.effect)) return;
  const right = normalizeEffect(after.effect, !after.structured);
  const empty = (effect: unknown) => effect === undefined || object(effect) && !Object.keys(effect).length;
  if (!left && !empty(before.effect) || !right && !empty(after.effect)) return { ...item,
    observation: 'incomplete', support: 'unknown', summary: '结果写法发生变化，至少一侧的槽不能按现有规则核对。' } satisfies UseCheckItem;

  const previous = left ?? {};
  const current = right ?? {};
  const removed = Object.keys(previous).filter(slot => !Object.hasOwn(current, slot)).sort();
  const added = Object.keys(current).filter(slot => !Object.hasOwn(previous, slot)).sort();
  const changed = Object.keys(previous).filter(slot => Object.hasOwn(current, slot) &&
    canonical(previous[slot]) !== canonical(current[slot])).sort();
  if (!removed.length && !added.length && !changed.length) return;
  const changes = [[removed, '移除'], [added, '新增'], [changed, '取值变化']] as const;
  const summary = changes.filter(([slots]) => slots.length)
    .map(([slots, action]) => action + ' ' + slots.join('、')).join('，');
  const context = (rule: RuleInput) => [rule.controls, rule.scope, rule.kind, rule.modality, rule.from, rule.until, condition(rule)];
  return { ...item, observation: 'different', support: 'computed',
    summary: '分支结果槽' + summary + '，可按原用法核对读取影响。', before: { ref: beforeRef, slots: previous },
    after: { ref: afterRef, slots: current, removed, added, changed,
      contextChanged: canonical(context(before)) !== canonical(context(after)) },
  } satisfies UseCheckItem;
}

type Judgment = ReturnType<typeof decide> & { use: string; coverage: 'complete' | 'limited'; ambiguousInputs: string[] };
type Finding = Judgment['findings'][number];
const samePoint = (point: UseCheckPoint, rule: RuleInput) =>
  point.controls === rule.controls && point.event === rule.event && point.stage === rule.stage;

function judgments(observation: UseCheckObservation, use: string) {
  return observation.result.findings.flatMap(row => {
    if (!object(row) || !object(row.judgment) || row.judgment.use !== use || !Array.isArray(row.judgment.findings)) return [];
    // The normal consumer's judgment envelope is carried through the readback port as unknown.
    return [row.judgment as Judgment];
  });
}

type OccurrenceResult = {
  state: 'hit' | 'excluded' | 'incomplete' | 'unobserved'; reason?: string; missing?: string[]; different?: string[];
  values?: Judgment['values']; member?: string; questionId?: string; conflict?: true;
};

function readOccurrence(occurrence: UseCheckOccurrence, inputs: Inputs, member: string | undefined, read?: OccurrenceRead,
    originalId?: string): OccurrenceResult {
  if (!read) return { state: 'unobserved', reason: '尚无同次输入的普通读回' };
  const { observation, knownAt, eventAt } = read;
  const questionId = observation.question.id;
  const incomplete = (reason: string, finding?: Finding): OccurrenceResult => ({ state: 'incomplete', reason, questionId,
    member, ...(finding ? { missing: finding.missing, different: finding.different } : {}) });
  if (!member || observation.route === 'natural' || questionId === originalId || questionId !== observation.result.questionId ||
      canonical(observation.question.inputs) !== canonical(inputs) ||
      occurrence.knownAt !== undefined && occurrence.knownAt !== knownAt ||
      occurrence.eventAt !== undefined && occurrence.eventAt !== eventAt) return incomplete('读回尚未与同次输入、成员和时点绑定');
  const { status, gaps } = observation.result;
  if (observation.limit || gaps.includes(authorizedScopeGap) || status !== 'ok' && status !== 'partial') {
    return incomplete(status === 'no_match' ? '普通读回未取到该成员' : '普通读回的覆盖或版本受限');
  }

  const point = occurrence.point!;
  const matching = judgments(observation, point.use!).flatMap(judgment => judgment.findings.flatMap(finding =>
    unversionedRef(finding.rule.id) === member && samePoint(point, finding.rule) ? [{ judgment, finding }] : []));
  if (matching.length !== 1) return incomplete('该用途和作用点未唯一返回对应成员');
  const { judgment, finding } = matching[0]!;
  if (!finding.rule.evidence.some(ref => unversionedRef(ref) === unversionedRef(occurrence.ref))) {
    return incomplete('普通读回未能对应已回查的同次依据');
  }
  const required = useCheckInputFields(finding.rule);
  const missing = required.filter(field => !Object.hasOwn(inputs, field));
  if (missing.length) return { ...incomplete('同次原件的输入缺少可核字段', finding), missing: unique([...missing, ...finding.missing]) };
  if (judgment.coverage !== 'complete' || judgment.limited || judgment.ambiguousInputs.some(field => required.includes(field))) {
    return incomplete('该用途的覆盖或输入映射仍受限', finding);
  }
  const involvesMember = (issue: { ids: string[] }) => issue.ids.some(id => unversionedRef(id) === member);
  if ([...judgment.disputes, ...judgment.cycles].some(involvesMember)) {
    return { ...incomplete('相同用法的普通读回存在冲突。', finding), conflict: true };
  }
  if (judgment.undecided.some(involvesMember)) return incomplete('相同用法的结果仍有未决条件。', finding);
  if (active(finding.rule, eventAt) !== true || finding.state === 'unknown' || finding.missing.length) {
    return incomplete('普通读回尚不能核定条件、适用期限或批准', finding);
  }
  if (finding.state === 'excluded') {
    if (!finding.different.length || !finding.different.every(field => required.includes(field))) {
      return incomplete('普通读回未能将排除定位到已核的业务输入', finding);
    }
    return { state: 'excluded', questionId, member, different: finding.different };
  }
  return { state: 'hit', questionId, member, values: judgment.values.filter(value => unversionedRef(value.id) === member) };
}

function occurrenceItem(row: UseCheckOccurrenceComparison, paired: Map<string, string>, inverse: Map<string, string>): UseCheckItem {
  const { occurrence, fields, questionId } = row;
  const { point, position, ref, memberRef } = occurrence;
  const id = itemId('occurrence', ref, position, point, memberRef, occurrence.eventAt, occurrence.knownAt, questionId);
  const refs = unique([ref, ...memberRef ? [memberRef] : []]);
  const projected = projectInputs(occurrence, fields);
  const item = { id, kind: 'readback' as const, basis: 'author_check' as const, refs, point, position, questionId };
  if (!projected || !memberRef) {
    const summary = occurrence.role === 'background' || occurrence.role === 'counterexample' ?
      '此处为背景或反例，保留其原位供核对。' : '同次正向发生、适用场景或原输入映射尚待核对。';
    return { ...item, observation: 'incomplete', support: 'unknown', summary };
  }
  const { input, missing, empty, unsupported } = projected;
  const member = unversionedRef(memberRef);
  const before = readOccurrence(occurrence, input, inverse.get(member) ?? member, row.before, questionId);
  const after = readOccurrence(occurrence, input, paired.get(member) ?? member, row.after, questionId);
  const observation = after.state === 'hit' ? 'present' : after.state === 'excluded' ? 'different' : after.state;
  const complete = after.conflict || observation === 'present' || observation === 'different';
  const outcome = after.conflict ? 'conflict' : observation === 'present' ? 'supported' : observation === 'different' ? 'unknown' : undefined;
  const summary = after.state === 'hit' ? '同次原输入在该用途命中对应分支，结果与批准沿普通读回。' :
    after.state === 'excluded' ? '该用法的同次正例被分支排除，与条件不符的输入项是 ' + after.different!.join('、') + '。' : after.reason!;
  const gaps = missing.length || empty.length || unsupported.length ? { missing, empty, unsupported } : undefined;
  return { ...item, input, before, after: gaps ? { ...after, inputGaps: gaps } : after, observation,
    coverage: complete ? 'complete' : undefined, outcome, support: complete ? 'computed' : 'unknown', summary };
}

function contractItem({ expected, observed, basis }: UseCheckContractComparison): UseCheckItem {
  const { point, input, projection, location } = expected;
  const refs = unique([...expected.refs ?? [], ...observed?.refs ?? [], ...observed?.receipt ? [observed.receipt] : []]);
  const item = { id: itemId('contract', basis, expected.id, expected.version, observed?.id, observed?.version,
    point, input, location, projection?.slot), kind: 'contract' as const, basis, refs, point, input };
  if (expected.projection?.state !== 'present' || expected.projection.value === undefined || !expected.version ||
      expected.coverage && expected.coverage !== 'complete' ||
      !point?.use || !input || !location) {
    return { ...item, observation: 'incomplete', support: 'unknown', summary: '既有读法、用途或前版取值尚待核对。' };
  }
  if (!observed?.projection || observed.projection.state === 'unobserved') {
    return { ...item, observation: 'unobserved', support: 'unknown', summary: '这条读法尚无可核的本次取值。' };
  }
  if (!observed.version || basis === 'actual' && !observed.receipt || observed.coverage && observed.coverage !== 'complete' ||
      observed.location !== location || observed.projection.slot !== projection?.slot ||
      canonical(observed.point) !== canonical(point) || canonical(observed.input) !== canonical(input) ||
      observed.eventAt !== expected.eventAt || observed.knownAt !== expected.knownAt ||
      observed.projection.state === 'missing' && observed.coverage !== 'complete' ||
      observed.projection.state === 'present' && observed.projection.value === undefined) {
    return { ...item, observation: 'incomplete', support: 'unknown', summary: '这次结果的作用点、输入、位置或取值覆盖尚不可比。' };
  }
  const observation = observed.projection.state === 'missing' ? 'missing' :
    canonical(observed.projection.value) === canonical(projection?.value) ? 'present' : 'different';
  const complete = expected.coverage === 'complete' && observed.coverage === 'complete';
  const slot = '结果槽 ' + observed.projection.slot;
  const summary = observation === 'missing' ? '按既有读法未取得' + slot + '。' :
    slot + '按既有读法取得的值与前版' + (observation === 'different' ? '不同。' : '相同。');
  return { ...item, observation, support: 'literal', coverage: complete ? 'complete' : undefined,
    outcome: complete && observation === 'present' ? 'supported' : undefined, before: { version: expected.version, location, ...projection },
    after: { version: observed.version, location, ...observed.projection }, summary };
}

export function compareUseChecks(input: UseCheckComparisonInput): UseCheckItem[] {
  const before = branches(input.before);
  const after = branches(input.after);
  const paired = replacements(before, after, input.replacements);
  const inverse = new Map([...paired].map(([oldId, newId]) => [newId, oldId]));
  const items: UseCheckItem[] = [];
  const evidencePairs: BranchPair[] = [];
  const basis = input.basis ?? 'candidate';
  if (input.before && input.after) for (const [id, old] of before) {
    if (!old) continue;
    const newId = paired.get(id) ?? id;
    const revised = after.get(newId);
    const beforeRef = input.beforeRevision ? input.beforeRevision + '/' + id : id;
    const afterRef = input.afterRevision ? input.afterRevision + '/' + newId : newId;
    const item = structure(old.rule, revised?.rule, beforeRef, after.has(newId) ? afterRef : undefined, basis);
    if (item) items.push(item);
    if (revised) evidencePairs.push({ before: old, after: revised, beforeRef, afterRef });
  }
  items.push(...sharedEvidence(evidencePairs, before.values(), basis));
  for (const row of input.occurrences ?? []) items.push(occurrenceItem(row, paired, inverse));
  for (const row of input.contracts ?? []) items.push(contractItem(row));
  return items;
}

export function compareDelivery(before: DeliveryView & { formalMembers?: ReadonlySet<string> }, after: DeliveryView,
    transition: 'revision' | 'preparation' | 'formal-preparation', accepted: readonly BranchReplacement[] = [],
    held: ReadonlySet<string> = new Set()): UseCheckItem[] {
  const old = new Map(before.members.flatMap(member => member.id ? [[member.id, member] as const] : []));
  const current = new Map(after.members.flatMap(member => member.id ? [[member.id, member] as const] : []));
  const pairs = replacements(old, current, accepted);
  const items: UseCheckItem[] = [];
  const formalPreparation = transition === 'formal-preparation';
  const basis = transition === 'revision' ? 'candidate' : 'prepared';
  const from = formalPreparation ? 'formal' : transition === 'revision' ? 'previous_candidate' : 'readable';
  const to = transition === 'revision' ? 'readable' : 'prepared';
  for (const [id, left] of old) {
    const formal = formalPreparation || before.formalMembers?.has(id);
    const stage = formal ? 'formal' : from;
    const rightId = pairs.get(id) ?? id;
    const right = current.get(rightId);
    const withheld = !!left.record && held.has(left.record);
    const refs = [left.ref, ...right ? [right.ref] : []];
    const identity: Pick<UseCheckItem, 'id' | 'kind' | 'basis' | 'refs'> = {
      id: itemId('delivery', transition, before.revision, after.revision, id), kind: 'contract', basis, refs,
    };
    if (!right) {
      if (formal) continue;
      items.push({ ...identity, observation: withheld && after.complete ? 'missing' : 'incomplete', support: 'computed',
        summary: withheld ? '该候选条款所在记录留置，本次拟采用组合没有其对应条款。' : '上一可比修订的该成员在当前读回中没有唯一对应。',
        before: { stage, ...left }, after: { stage: to, version: after.revision, held: withheld || undefined } });
      continue;
    }
    const evidenceIncomplete = !!(before.incompleteEvidence?.has(id) || after.incompleteEvidence?.has(rightId));
    const differentVisibleEvidence = left.evidence !== undefined && right.evidence !== undefined &&
      canonical(deliveryEvidenceRefs(left)) !== canonical(deliveryEvidenceRefs(right));
    const evidenceChanged = evidenceIncomplete ? undefined : differentVisibleEvidence;
    // The formal comparison already reports result-slot changes separately.
    const fields = formalPreparation ? [] : deliveryFields(left, right, evidenceIncomplete).filter(field => !formal || field !== 'effect');
    const textChanged = deliveryText(left.text) !== deliveryText(right.text);
    if (!fields.length && !textChanged && !differentVisibleEvidence) continue;
    const comparableChange = fields.length > 0 || textChanged || evidenceChanged;
    const detail = [...fields, ...evidenceChanged ? ['依据'] : [], ...textChanged ? ['原句'] : []].join('、');
    const summary = comparableChange ?
      (withheld ? '本次拟采用组合留置了候选记录，实际读回变化：' : '同一成员可复读的变化：') + detail + '。' : '';
    items.push({ ...identity, observation: comparableChange ? 'different' : 'incomplete',
      support: !comparableChange ? 'unknown' : fields.length || evidenceChanged ? 'computed' : 'literal',
      coverage: evidenceIncomplete ? 'limited' : undefined,
      summary: summary + (evidenceIncomplete ? '前后依据未全部核实，依据变化待核。' : ''),
      before: { stage, ...left }, after: { stage: to, ...right, textChanged, evidenceChanged, held: withheld || undefined,
        ...!formalPreparation && { changed: fields } } });
  }
  if (!before.complete || !after.complete) items.push({
    id: itemId('delivery-scope', transition, before.revision, after.revision), kind: 'task', basis,
    observation: 'incomplete', support: 'unknown', coverage: 'limited', refs: [],
    before: { stage: from, version: before.revision, complete: before.complete },
    after: { stage: to, version: after.revision, complete: after.complete },
    summary: (!before.complete && !after.complete ? '前后可读范围均不完整' :
      !before.complete ? '前一阶段可读范围不完整' : '后一阶段可读范围不完整') + '，未见成员的差异暂不可核。',
  });
  return items;
}
