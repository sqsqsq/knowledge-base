import { createRequire } from 'node:module';
import type { Binding, Issue, Registration, Scope } from './consume-contract.mjs';
import { same, key, type prepare } from './prepare.mjs';
import { canonical } from '../../../shared/values.mjs';
import { active as inEffect, normalizeEffect, type Modality } from '../../../knowledge/model/semantics.mjs';

const load = createRequire(import.meta.url);
const { active } = load('../../../rules/shared.mjs') as {
  active: (decision: object, when?: string) => boolean | null;
};
const { comparison } = load('../../../rules/comparison.mjs') as {
  comparison: { handoff: (context: object, rows: object[]) => { detail: { invalid: string[] } } };
};
export type Report = ReturnType<typeof report>;
type Finding = { where: string; why: string; before?: unknown; after?: unknown };
export type HandoffAudit = { observed: Set<string>; differences: Map<Finding, string> };
export function report() {
  return {
    result: 'needs_more', usable: false, lost: [] as Finding[], changed: [] as Finding[], closed: [] as Finding[],
    switched: [] as Finding[], extra: [] as Finding[], decided_downstream: [] as Finding[],
    limited: [] as string[], regression_only: [] as Finding[], review: [] as object[], reopen: [] as Finding[],
  };
}

function portions(scope: string, binding?: Binding) {
  const ranges = binding?.ranges;
  return ranges && Object.hasOwn(ranges, scope) ? ranges[scope]! : [scope];
}

function covers(scope: string, approved: string, binding?: Binding) {
  const range = portions(approved, binding);
  return portions(scope, binding).every(value => range.includes(value));
}

export function matchingIssue(items: Issue[], item: Issue, binding?: Binding) {
  return items.find(row => row.id === item.id && covers(item.scope, row.scope, binding));
}

function authorized(binding: Binding | undefined, decision: string | undefined, item: string,
    choice: string | undefined, scope: string, at = binding?.at) {
  const approved = binding?.decisions?.find(row => row.id === decision);
  return !!approved?.authority && !!choice && approved.item === item && approved.choice === choice &&
    (approved.kind === 'approved' || approved.kind === 'temporary' && !!approved.until) &&
    covers(scope, approved.scope, binding) && active(approved, at) === true;
}

export function scopeAllowed(before: Scope, current: Scope, binding?: Binding) {
  return same(before.uses, current.uses) && (before.state === current.state && !before.decision && !current.decision ||
    current.state !== '待定' && authorized(binding, current.decision, before.use, current.state, before.use));
}

function expiry(check: Report, binding: Binding | undefined, id: string | undefined, where: string) {
  const decision = binding?.decisions?.find(row => row.id === id);
  if (decision?.kind === 'temporary') check.reopen.push({ where, why: decision.until + ' 到期重开' });
}

function compareItems(original: Issue[], received: Issue[], check: Report, binding: Binding | undefined,
    observe: (kind: string, id: string) => () => void) {
  for (const before of original) {
    const finish = observe('item', before.id);
    const parts = received.filter(row => row.id === before.id && covers(row.scope, before.scope, binding));
    const covered = new Set(parts.flatMap(row => portions(row.scope, binding)));
    if (!parts.length || portions(before.scope, binding).some(id => !covered.has(id))) {
      check.lost.push({ where: before.id, why: '事项或原范围缺失' });
      finish();
      continue;
    }
    for (const item of parts) {
      const where = item.id + '/' + item.scope;
      if (item.topic !== before.topic || item.owner !== before.owner || !covers(item.scope, before.scope, binding)) {
        check.lost.push({ where, why: '主题、责任人或范围未保留' });
        continue;
      }
      const changed = before.disposition !== item.disposition;
      const decision = binding?.decisions?.find(row => row.id === item.decision);
      const allowed = before.options.includes(item.choice ?? '') &&
        authorized(binding, item.decision, item.id, item.choice, item.scope) &&
        (!decision?.disposition || decision.disposition === item.disposition) &&
        (!changed || decision?.disposition === item.disposition && before.decision !== item.decision);
      if (allowed && item.disposition !== 'pending') expiry(check, binding, item.decision, where);
      if (item.disposition !== 'pending' && (changed || before.decision || item.decision) && !allowed) {
        const bucket = before.disposition === 'pending' ? check.closed : check.switched;
        bucket.push({ where, why: '未取得对应选择、范围和期限的有效决定', before: before.disposition, after: item.disposition });
      }
      const rows = [
        { ...before, kind: 'required', clauses: before.clauses.map(key), basis: key(before.basis) },
        { ...item, kind: 'received', clauses: item.clauses.map(key), basis: key(item.basis), version: before.version,
          disposition: changed && !allowed ? before.disposition : item.disposition },
      ];
      if (allowed) rows.push({ ...rows[1]!, kind: 'decision' });
      const checked = comparison.handoff({}, rows);
      if (checked.detail.invalid.length ||
          !same(item.affects, before.affects) || !same(item.options, before.options) ||
          !allowed && (!same(item.unresolved, before.unresolved) || item.reason !== before.reason)) {
        check.changed.push({ where, why: '依据、理由、选项或未决内容变化' });
      }
    }
    finish();
  }
  for (const item of received) {
    if (item.disposition !== 'pending' && !original.some(row => row.id === item.id && covers(item.scope, row.scope, binding))) {
      check.extra.push({ where: item.id, why: '未登记的结论' });
    }
  }
}

export function compare(original: Registration, actual: Registration, check: Report, binding?: Binding, audit?: HandoffAudit) {
  const buckets = [check.lost, check.changed, check.closed, check.switched, check.extra];
  function observe(kind: string, id: string) {
    if (!audit) return () => {};
    const offsets = buckets.map(rows => rows.length);
    return () => {
      const key = canonical([kind, id]);
      const findings = buckets.flatMap((rows, index) => rows.slice(offsets[index]));
      if (!findings.length) audit.observed.add(key);
      for (const finding of findings) audit.differences.set(finding, key);
    };
  }
  for (const row of original.scope) {
    const finish = observe('scope', row.use);
    const current = actual.scope.find(item => item.use === row.use);
    const where = row.use;
    if (!current || row.owner !== current.owner) check.lost.push({ where, why: '用途或责任人缺失' });
    else if (!same(current.uses, row.uses)) check.changed.push({ where, why: '用途依赖的能力已改变' });
    else if (!scopeAllowed(row, current, binding)) {
      const bucket = row.state === '待定' ? check.closed : check.switched;
      bucket.push({ where, why: '用途改变缺少有效决定', before: row.state, after: current.state });
    } else if (row.state === current.state && row.reason !== current.reason) {
      check.changed.push({ where, why: '用途理由改变' });
    } else if (current.decision) expiry(check, binding, current.decision, where);
    finish();
  }
  for (const row of actual.scope) if (!original.scope.some(item => item.use === row.use)) {
    check.extra.push({ where: row.use, why: '新增用途需重新核实' });
  }
  for (const row of original.changes) {
    const finish = observe('change', row.item);
    if (!actual.changes.some(item => same(item, row))) check.lost.push({ where: row.item, why: '改动清单未保留' });
    finish();
  }
  for (const row of actual.changes) if (!original.changes.some(item => same(item, row))) {
    const finish = observe('change', row.item);
    check.extra.push({ where: row.item, why: '新增或改变的改动项' });
    finish();
  }
  compareItems(original.items, actual.items, check, binding, observe);
  if (audit) for (const key of audit.differences.values()) audit.observed.delete(key);
}

export type Downstream = {
  id: string; kind: string; relies_on: string; assumes: string; scope: string; purpose: string; decision?: string | null;
  slot?: string; modality?: Modality;
};

type Prepared = NonNullable<ReturnType<typeof prepare>>;
type RuleFinding = Prepared['rules'][number];
export type Selection = { disposition: string; slots?: string[] };

export function applicableAt(found: RuleFinding, scope: Scope[], assessAt: Prepared['assessAt'], at?: string, slot?: string) {
  const selected = found.relevant.filter(id => scope.some(use => use.use === id && use.state === '包含'));
  if (found.relevant.length && !selected.length) return false;
  const rows = assessAt(at).byId.get(key(found.rule.ref))?.filter(row => row.use === undefined ||
    (found.relevant.length ? selected.includes(row.use) : scope.some(use => use.use === row.use && use.state === '包含')));
  if (!rows?.length) return false;
  if (slot) return rows.every(row => row.authorized.includes(slot));
  if (found.rule.kind !== 'requirement') return rows.every(row => row.matched === '适用');
  const expected = Object.keys(normalizeEffect(found.rule.effect, !found.rule.structured) ?? {});
  return !!expected.length && rows.every(row => row.matched === '适用' && expected.every(name => row.authorized.includes(name)));
}

export function downstream(rows: Downstream[], original: Registration, rules: RuleFinding[],
    decisions: Map<string, Selection>, assessAt: Prepared['assessAt'], purpose: string, check: Report, binding?: Binding) {
  const fail = (where: string, why: string) => check.decided_downstream.push({ where, why });
  if (purpose === '正式验收' && !rows.some(row => binding?.acceptance?.includes(row.id)) ||
      purpose === '对外启用' && !rows.some(row => binding?.activation?.some(item => item.id === row.id))) {
    fail('actual', '实物正式用途缺少对应的独立清单登记');
  }
  for (const name of ['acceptance', 'activation'] as const) {
    if (!binding?.[name]) fail(name, '缺少原任务的独立清单');
  }
  for (const id of binding?.acceptance ?? []) {
    if (!rows.some(row => row.id === id)) fail(id, '正式验收缺少依据登记');
  }
  for (const activation of binding?.activation ?? []) {
    const seen = new Set(rows.filter(row => row.id === activation.id).flatMap(row => portions(row.scope, binding)));
    for (const area of portions(activation.scope, binding)) {
      if (!seen.has(area)) fail(activation.id, '启用范围缺少登记 ' + area);
    }
  }
  for (const row of rows) {
    const activations = binding?.activation?.filter(item => item.id === row.id) ?? [];
    const activation = activations.find(item => covers(row.scope, item.scope, binding));
    const formal = binding?.acceptance?.includes(row.id) || row.purpose === '正式验收';
    const outward = activations.length > 0 || row.purpose === '对外启用';
    if (!formal && !outward && row.purpose === '隔离验证') continue;
    if (!row.id || !row.scope || !row.relies_on || !row.assumes || !formal && !outward ||
        activation && !activation.from ||
        outward && !activation || formal && !binding?.acceptance?.includes(row.id)) {
      fail(row.id, '用途、范围、依据或正式清单未核实');
      continue;
    }
    const at = activation?.from ?? binding?.at;
    const item = original.items.find(item => item.id === row.relies_on && covers(row.scope, item.scope, binding));
    if (item) {
      if (!item.options.includes(row.assumes) ||
          !authorized(binding, row.decision ?? undefined, item.id, row.assumes, row.scope, at)) {
        fail(row.id, '下游替未决事项选择了结果');
      } else {
        expiry(check, binding, row.decision ?? undefined, row.id);
      }
      continue;
    }
    const requirement = binding?.requirements?.find(item => item.id === row.relies_on);
    if (requirement?.authority && requirement.kind === 'approved' && requirement.choice === row.assumes &&
        covers(row.scope, requirement.scope, binding) && active(requirement, at)) continue;
    const found = rules.find(({ rule }) => key(rule.ref) === row.relies_on || rule.ref === row.relies_on);
    const rule = found?.rule;
    const selected = rule && decisions.get(key(rule.ref));
    if (found && rule && (selected?.disposition !== 'use' || row.slot && selected.slots && !selected.slots.includes(row.slot) ||
        !applicableAt(found, original.scope, assessAt, at, row.slot))) {
      fail(row.id, '条款未采用或适用条件不成立');
      continue;
    }
    if (rule?.kind === 'implementation' && !outward && (row.assumes === rule.effect || row.assumes === rule.text ||
        row.assumes === canonical(rule.effect))) {
      check.regression_only.push({ where: row.id, why: '只能核实实现现状' });
      continue;
    }
    const outcomes = rule && normalizeEffect(rule.effect, !rule.structured);
    const effect = row.slot && outcomes ? outcomes[row.slot] : rule?.effect;
    if (rule?.kind === 'requirement' && rule.effective?.authority && covers(row.scope, rule.effective.scope, binding) &&
        inEffect(rule.effective, at) && (!rule.structured || row.slot && selected?.slots?.includes(row.slot)) &&
        (row.modality ?? 'must') === (rule.modality ?? 'must') &&
        effect !== undefined && (row.assumes === effect || row.assumes === canonical(effect))) continue;
    fail(row.id, '没有可核的正式依据或启用授权');
  }
}
