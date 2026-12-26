import { canonical, digest } from '../../shared/values.mjs';
import { compare, report } from './legacy/handoff.mjs';
import { changes, list, object, scopes, text, type Registration } from './legacy/consume-contract.mjs';
import { all, date, normalizeEffect, unique, type Modality } from '../../knowledge/model/semantics.mjs';
import { authorizedScopeGap } from '../../ports/reading.mjs';
import { assessment, meaning, normalizedCondition } from './assessment.mjs';
import { uses, isRegistration, type ConsumeRequestV2, type Stage, type SuiteBinding, type Use } from './contract.mjs';
import type { Scope } from './legacy/consume-contract.mjs';
import type { Findings, VisibleRule } from './reading.mjs';

type Result = { slot: string; value: unknown; basis: string[]; purpose?: Use; disposition?: "covered" };
type Statement = {
  id: string; ref: string; where: string; use: string; purpose: Use; conditions: unknown; premises?: string[];
  results: Result[]; disposition: 'use' | 'exclude' | 'covered' | 'pending'; modality?: Modality; reason: string;
};
type Structured = Pick<Registration, 'knowledge' | 'scope' | 'changes' | 'items'> & {
  statements: Statement[]; body?: string;
};
type UseResult = {
  id: string; use: string; where: string; slot: string; purpose: Use; at?: string;
  state: 'supported' | 'excluded' | 'covered' | 'regression_only' | 'suggestion_only' | 'missing_basis' | 'conflict' | 'contrary' | 'limited';
  ref: string; basis: string[];
};

const same = (left: unknown, right: unknown) => canonical(left) === canonical(right);
const disposition = ['use', 'exclude', 'covered', 'pending'];
const modalities: Modality[] = ['must', 'must_not', 'may'];
const handled = (state: UseResult['state']) => ['supported', 'excluded', 'covered'].includes(state);
const isFormal = (value: Use) => value === 'requirement' || value === 'acceptance' || value === 'activation';

function structured(content: string): Structured | undefined {
  try {
    const value = JSON.parse(content);
    if (!object(value) || !isRegistration({ ...value, rules: [] }) || !scopes(value.scope) || !changes(value.changes) ||
        !Array.isArray(value.statements) || !value.statements.every((row: Statement) =>
          object(row) && [row.id, row.ref, row.where, row.use, row.reason].every(text) &&
          uses.includes(row.purpose) && disposition.includes(row.disposition) && Object.hasOwn(row, 'conditions') &&
          (row.modality === undefined || modalities.includes(row.modality)) && (row.premises === undefined || list(row.premises)) &&
          Array.isArray(row.results) && row.results.every(result =>
            object(result) && text(result.slot) && Object.hasOwn(result, 'value') && list(result.basis) &&
            (result.purpose === undefined || uses.includes(result.purpose)) && (result.disposition === undefined || result.disposition === 'covered' && row.disposition === 'use')) &&
          new Set(row.results.map(result => result.slot)).size === row.results.length) ||
        new Set(value.statements.map((row: Statement) => canonical([row.id, row.use]))).size !== value.statements.length ||
        value.body !== undefined && typeof value.body !== 'string') return;
    return value;
  } catch {
    return;
  }
}

export function verifyArtifact(q: ConsumeRequestV2, local: Findings, scope: Scope[], registration: Registration,
    binding?: SuiteBinding, before?: Findings) {
  const check = { ...report(), purposes: [] as UseResult[], observed: undefined as
    { stage: Stage; revision: string; digest: string; where: string } | undefined };
  const stage: Stage = q.op === 'receive' ? 'receive' : q.stage!;
  const actual = q.actual!;
  const checksum = digest(actual.content);
  const record = binding?.actuals?.find(value => value.stage === stage && value.revision === actual.revision &&
    value.digest === checksum && text(value.where));
  if (record) check.observed = { stage, revision: actual.revision, digest: checksum, where: record.where };
  else check.limited.push(stage === 'receive' ? '未取得可信的实收回执' : '未取得实际内容与位置的可信回执');
  if (!binding?.registration) check.limited.push('没有原任务的可信登记');
  check.limited.push(...local.gaps);
  if (local.restricted || before?.restricted) check.limited.push(authorizedScopeGap);
  if (before && before !== local && before.gaps.length) check.limited.push('原版读取有未核范围');
  const data = structured(actual.content);
  if (!data) {
    check.limited.push('实物缺少可核对的结构化逐项声明');
    check.review.push({ where: record?.where ?? 'content', question: '独立读取原文，定位声明、前提、结果和反例' });
    return { check };
  }

  const original = binding?.registration;
  const reference = q.op === 'receive' && original ? before : local;
  if (data.knowledge.target !== q.target || ![local.snapshot, original?.knowledge.snapshot].includes(data.knowledge.snapshot) ||
      q.op === 'receive' && original && data.knowledge.snapshot !== reference?.snapshot && before) {
    return { check, wrongVersion: true };
  }
  const observedOriginal = original?.knowledge.snapshot === local.snapshot ? local : before;
  if (original && !observedOriginal) check.limited.push('原版或原可见范围无法复读，保留当前可核部分');
  const currentUses = new Set(scope.map(row => row.use));
  const currentRules = new Map(local.rules.map(row => [row.member.id, row]));
  const expected = original ?? registration;
  const observed = original ? observedOriginal : local;
  const comparableRules = new Set(observed?.rules.filter(row => currentRules.has(row.member.id)).map(row => row.member.ref));
  const observableRefs = (item: Registration['items'][number]) => item.clauses.every(ref => comparableRules.has(ref)) &&
    !!(comparableRules.has(item.basis) || observed?.evidence.has(item.basis) && local.evidence.has(item.basis) ||
      observed?.rules.some(row => comparableRules.has(row.member.ref) && row.rule.evidence.includes(item.basis) &&
        currentRules.get(row.member.id)?.rule.evidence.some(ref =>
          local.evidence.get(ref)?.member.digest === observed.evidence.get(item.basis)?.member.digest)));
  if (expected.rules.some(rule => !comparableRules.has(rule.ref)) || expected.scope.some(row => !currentUses.has(row.use)) ||
      expected.items.some(item => !observableRefs(item))) check.limited.push('原登记有条款、用途或事项无法在当前权限下核实');
  const knownItems = new Set(expected.items.map(item => item.id));
  for (const item of data.items) if (!observableRefs(item)) {
    if (item.disposition !== 'pending' && !knownItems.has(item.id)) {
      check.extra.push({ where: item.id, why: '新增采用或排除没有可核的事项依据' });
    } else check.limited.push('实物有事项依据无法核实');
  }
  const compared = ({ scope, items, ...rest }: Registration): Registration => ({
    ...rest, scope: scope.filter(row => currentUses.has(row.use)), items: items.filter(observableRefs),
  });
  compare(compared(expected), compared({ ...data, rules: [] }), check, binding);

  const changedRules = new Set<string>();
  if (q.op === 'receive' && observedOriginal && observedOriginal !== local) {
    const oldRules = new Map(observedOriginal.rules.map(row => [row.member.id, row]));
    const sameAuthority = observedOriginal.auth === local.auth;
    for (const row of local.rules) {
      const old = oldRules.get(row.member.id);
      if (!old || !same(meaning(old, observedOriginal), meaning(row, local))) {
        changedRules.add(row.member.id);
        check.reopen.push({ where: row.member.ref, why: old ? '条款含义、用途、依据或有效决定已改变' : '当前参照有原登记之外的条款' });
      }
    }
    for (const row of scope) if (!expected.scope.some(old => old.use === row.use)) {
      check.reopen.push({ where: row.use, why: '当前参照有原登记之外的用途' });
    }
    if (sameAuthority && !local.restricted && !observedOriginal.restricted && !local.gaps.length && !observedOriginal.gaps.length) {
      for (const row of observedOriginal.rules) if (!currentRules.has(row.member.id)) {
        check.reopen.push({ where: row.member.id, why: '原条款已退出当前已核集合' });
      }
      for (const row of observedOriginal.scopes) if (!currentUses.has(row.id)) {
        check.reopen.push({ where: row.id, why: '原用途已退出当前已核集合' });
      }
    }
  }
  const obligations: { row: VisibleRule; use: string; statements: Statement[] }[] = [];
  const needs = reference?.rules ?? [];
  for (const row of needs) {
    const current = local.rules.find(value => value.member.id === row.member.id);
    if (!current) continue;
    for (const use of row.uses.filter(id => currentUses.has(id) && scope.some(value =>
        value.use === id && value.state !== '不包含'))) {
      if (!current.uses.includes(use)) continue;
      const statements = data.statements.filter(value => value.ref === row.member.ref && value.use === use);
      if (!statements.length) {
        check.lost.push({ where: row.member.ref + '/' + use, why: '本次已核条款没有逐项处置' });
      } else if (scope.some(value => value.use === use && value.state === '包含')) {
        obligations.push({ row, use, statements });
      }
    }
  }

  const openText = !!data.body || Object.keys(data).some(key => !['knowledge', 'changes', 'scope', 'items', 'statements', 'body'].includes(key));
  const review = binding?.review;
  const independent = !!record?.author && review?.reviewer && review.reviewer !== record.author &&
    review.revision === actual.revision && review.digest === checksum ? review : undefined;
  const baseline = new Map((reference?.rules ?? []).map(row => [row.member.ref, row]));
  const differences = [check.lost, check.changed, check.extra, check.closed, check.switched, check.decided_downstream];
  const currentAssessments = new Map<string | undefined, ReturnType<typeof assessment>>();
  const originalAssessments = new Map<string | undefined, ReturnType<typeof assessment>>();
  const atPoint = (use: string, rule: string, at?: string, reading = local) => {
    const byDate = reading === local ? currentAssessments : originalAssessments;
    const onDate = byDate.get(at) ?? assessment(reading, scope, q.values, at, binding?.points);
    byDate.set(at, onDate);
    return onDate.find(group => group.use === use && group.findings.some(value => value.rule.id === rule));
  };
  for (const statement of data.statements) {
    const row = baseline.get(statement.ref);
    const latest = row && currentRules.get(row.member.id);
    if (!row || !latest || !latest.uses.includes(statement.use) || !currentUses.has(statement.use)) {
      check.limited.push('一项实际声明的原依据或当前适用范围未核实');
      continue;
    }
    if (changedRules.has(row.member.id)) {
      check.changed.push({ where: statement.where, why: '原登记和当前可读依据不同' });
    }
    const ruleCondition = normalizedCondition(row);
    const approvalCondition = ruleCondition && row.rule.effective?.when ?
      all(ruleCondition, row.rule.effective.when) : ruleCondition;
    const conditionMatches = same(statement.conditions, ruleCondition) || same(statement.conditions, approvalCondition);
    if (!conditionMatches) check.changed.push({ where: statement.where, why: '条件、事件或适用范围有变化' });
    const premisesMatch = same(unique(statement.premises ?? []), unique(row.context?.premises.map(item => item.ref) ?? []));
    if (!premisesMatch) check.changed.push({ where: statement.where, why: '独立前提遗漏或发生变化' });
    const scopeState = scope.find(entry => entry.use === statement.use)?.state;
    if (['use', 'covered'].includes(statement.disposition) && scopeState !== '包含') {
      check.closed.push({ where: statement.where, why: '未在原目标的已确认用途内采用' });
    }
    if (statement.disposition === 'pending') check.limited.push('仍有需要原任务处理的逐项声明');
    if (['use', 'covered'].includes(statement.disposition) && !statement.results.length) {
      check.lost.push({ where: statement.where, why: '采用没有列出实际结果' });
    }
    const reread = independent?.items.find(item => item.ref === statement.ref && item.where === statement.where &&
      text(item.reason) && text(item.contrast));
    if (reread?.result === 'contradiction') {
      check.changed.push({ where: statement.where, why: reread.reason, after: reread.contrast });
    } else if (openText && reread?.result !== 'consistent') {
      check.review.push({ ref: statement.ref, where: statement.where, question: '核对原文、附表和不同条件的结果' });
    }
    const formal = binding?.formal?.filter(item => item.id === statement.id && item.use === statement.use &&
      (item.ref === undefined || item.ref === row.member.ref)) ?? [];
    if (statement.disposition === 'exclude' && !statement.results.length) {
      const group = atPoint(statement.use, latest.rule.id, isFormal(statement.purpose) ? binding?.at : q.eventAt ?? binding?.at);
      if (scopeState !== '不包含' && !group?.findings.some(value => value.rule.id === latest.rule.id && value.state === 'excluded')) {
        check.switched.push({ where: statement.where, why: '当前时点未证实条件、用途或有效范围排除' });
      }
    }
    for (const result of statement.results) {
      const entries = formal.filter(item => item.slot === undefined || item.slot === result.slot);
      const declared = result.purpose ?? statement.purpose;
      const requested = entries.map(item => ({ purpose: item.purpose as Use, at: item.at ?? binding?.at }));
      if (!entries.some(item => item.purpose === declared)) {
        requested.push({ purpose: declared, at: isFormal(declared) ? binding?.at : q.eventAt ?? binding?.at });
      }
      for (const { purpose, at } of new Map(requested.map(item => [canonical(item), item])).values()) {
        const group = atPoint(statement.use, latest.rule.id, at);
        const finding = group?.findings.find(value => value.rule.id === latest.rule.id);
        const excluded = scopeState === '不包含' || finding?.state === 'excluded';
        if (statement.disposition === 'exclude' && !excluded) {
          check.switched.push({ where: statement.where, why: '当前时点未证实条件、用途或有效范围排除' });
        }
        const validBasis = result.basis.includes(statement.ref) && result.basis.every(ref =>
          ref === statement.ref || ref === row.rule.effective?.authority || reference?.evidence.has(ref));
        const conflict = group && (group.disputes.some(pair => pair.ids.includes(latest.rule.id) && pair.slots.includes(result.slot)) ||
          group.cycles.some(cycle => cycle.ids.includes(latest.rule.id) && cycle.slot === result.slot));
        const uncertain = group?.limited || group?.undecided.some(pair => pair.ids.includes(latest.rule.id) && pair.slots.includes(result.slot));
        const modality = statement.modality ?? 'must';
        const expectedModality = latest.rule.modality ?? 'must';
        const match = Object.hasOwn(finding?.slots ?? {}, result.slot) && same(finding?.slots[result.slot], result.value);
        const covering = group?.covered.some(value => value.id === latest.rule.id && value.slot === result.slot);
        const opposite = group?.values.some(value => value.slot === result.slot && value.modality === 'must' && !same(value.value, result.value));
        const decided = group?.values.some(value => value.id === latest.rule.id && value.slot === result.slot &&
          value.modality === modality && same(value.value, result.value));
        const formalRequested = purpose === 'requirement' || entries.some(item => item.purpose === purpose &&
          (purpose !== 'activation' || date(item.at) && item.at === at));
        const validFormal = group?.coverage === 'complete' && !!record && !!original && formalRequested &&
          date(at) && premisesMatch && (!openText || reread?.result === 'consistent') && same(statement.conditions, approvalCondition);
        let state: UseResult['state'];
        if (!validBasis) state = 'missing_basis';
        else if (statement.disposition === 'exclude') state = excluded ? 'excluded' : 'limited';
        else if (conflict) state = 'conflict';
        else if (changedRules.has(latest.member.id) || uncertain) state = 'limited';
        else if (statement.disposition === 'covered' || result.disposition === 'covered') {
          state = covering && match && modality === expectedModality && group?.coverage === 'complete' ? 'covered' : 'limited';
        } else if (finding?.state === 'hit' && (!match || modality !== expectedModality || covering && opposite)) state = 'contrary';
        else if (latest.rule.kind === 'proposal') state = 'suggestion_only';
        else if (!finding || finding.state !== 'hit' || statement.disposition !== 'use' || scopeState !== '包含') state = 'limited';
        else if (isFormal(purpose) && latest.rule.kind === 'implementation') state = 'regression_only';
        else if (isFormal(purpose) && (!decided || !validFormal)) state = 'limited';
        else state = 'supported';
        check.purposes.push({ id: statement.id, use: statement.use, where: statement.where, slot: result.slot,
          purpose, at, state, ref: statement.ref, basis: result.basis.filter(ref => ref === statement.ref ||
            ref === row.rule.effective?.authority || reference?.evidence.has(ref)) });
        if (state === 'regression_only') check.regression_only.push({ where: statement.where, why: '仅支持对应版本的现状回归' });
        if (isFormal(purpose) && !handled(state)) {
          check.decided_downstream.push({ where: statement.where, why: purpose + '/' + result.slot + ' ' + state });
        }
      }
    }
  }
  for (const { row, use, statements } of obligations) {
    const ref = row.member.ref;
    const formal = (binding?.formal ?? []).filter(item => item.use === use);
    const planned = formal.filter(item => item.ref === ref);
    const when = isFormal(actual.purpose) ? binding?.at : q.eventAt ?? binding?.at;
    const expected: { purpose?: Use; at?: string; slot?: string }[] = [...planned];
    // Only the suite's exact rule/use binding may narrow the formal results to specific slots or purposes.
    if (!planned.length) expected.push({ at: when, purpose: actual.purpose === 'requirement' ? 'requirement' : undefined });
    const ids = new Set(statements.map(statement => statement.id));
    for (const entry of formal) if (entry.ref === undefined && ids.has(entry.id)) {
      expected.push({ at: entry.at ?? binding?.at });
    }
    const missing = new Set<string>();
    if (row.rule.kind === 'requirement') for (const requirement of expected) {
      const at = requirement.at ?? binding?.at;
      const group = atPoint(use, row.rule.id, at, reference);
      const finding = group?.findings.find(item => item.rule.id === row.rule.id);
      const slots = unique([
        ...(finding?.state === 'hit' ? finding.authorized : []),
        ...group?.covered.filter(item => item.id === row.rule.id).map(item => item.slot) ?? [],
      ]);
      for (const slot of slots) if ((requirement.slot === undefined || requirement.slot === slot) &&
          !check.purposes.some(result => result.ref === ref && result.use === use && result.slot === slot &&
            result.state !== 'excluded' && (requirement.purpose === undefined ||
              result.purpose === requirement.purpose && result.at === at))) missing.add(slot);
    }
    if ((!isFormal(actual.purpose) || row.rule.kind !== 'requirement') && !planned.length && stage === 'input' &&
        statements.some(statement => statement.disposition === 'use' || statement.disposition === 'covered')) {
      const supplied = new Set(statements.flatMap(statement => statement.results.map(result => result.slot)));
      for (const slot of Object.keys(normalizeEffect(row.rule.effect, !row.rule.structured) ?? {})) {
        if (!supplied.has(slot)) missing.add(slot);
      }
    }
    for (const slot of missing) check.lost.push({ where: ref + '/' + use + '/' + slot, why: '必核结果没有逐项处置' });
  }
  if (actual.purpose === 'requirement' && !check.purposes.some(row => row.purpose === 'requirement' && row.state === 'supported')) {
    check.decided_downstream.push({ where: 'actual', why: '原任务要求正式要求，实物缺少已核采用的结果' });
  }
  if (isFormal(actual.purpose) && actual.purpose !== 'requirement' &&
      !binding?.formal?.some(row => row.purpose === actual.purpose)) {
    check.decided_downstream.push({ where: 'actual', why: '原任务未登记这一正式用途的结果项' });
  }
  if (openText && !data.statements.length) check.review.push({ where: 'body', question: '核对自由文字中的未登记声明' });
  for (const row of binding?.formal ?? []) {
    const visible = currentUses.has(row.use) && (row.ref === undefined ? !local.restricted && !local.gaps.length : comparableRules.has(row.ref));
    if (!visible) {
      check.limited.push('原任务有正式结果在当前范围内未核实');
    } else if (!check.purposes.some(value => value.id === row.id && value.use === row.use && value.purpose === row.purpose &&
        (row.ref === undefined || row.ref === value.ref) && (row.slot === undefined || row.slot === value.slot) &&
        !['excluded', 'covered'].includes(value.state))) {
      check.decided_downstream.push({ where: row.id, why: '正式用途没有可核的逐项结果' });
    }
  }
  for (const row of check.purposes) if (row.state === 'contrary' || row.state === 'conflict') {
    check.changed.push({ where: row.where, why: row.slot + ' 的结果与当前证据不符或存在冲突' });
  }
  if (check.review.length) check.limited.push('开放文字仍需独立语义复读');
  check.limited = unique(check.limited);
  check.result = differences.slice(0, 5).every(rows => !rows.length) ? 'accepted' : 'needs_more';
  check.usable = check.result === 'accepted' && !check.limited.length && !check.decided_downstream.length &&
    !check.reopen.length && check.purposes.every(result => handled(result.state));
  return { check };
}
