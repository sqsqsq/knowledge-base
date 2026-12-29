import { hasResultBasis } from '../../../knowledge/model/result-support.mjs';
import { canonical, digest } from '../../../shared/values.mjs';
import { object, text, registration, type Binding, type Request, type Response, type RuleRow, type Registration } from './consume-contract.mjs';
import { applicableAt, compare, downstream, matchingIssue, report, type Downstream, type Selection } from './handoff.mjs';
import { key, proof, same, semantic, type prepare } from './prepare.mjs';
import { normalizeEffect } from '../../../knowledge/model/semantics.mjs';
import { decisionEvidence } from '../../../knowledge/projection/clauses.mjs';

type Plan = NonNullable<ReturnType<typeof prepare>>;
type StatedResult = { slot: string; value: unknown; basis: string[] };
type Statement = {
  ref: string; disposition: 'use' | 'exclude' | 'pending'; reason: string;
  condition: { event?: string; state?: string[]; when?: unknown; premises?: string[]; stateless?: string };
  effect?: unknown; result?: string; results?: StatedResult[]; where?: string;
  purpose?: 'requirement' | 'explanation' | 'regression' | 'comparison';
};
type Actual = Registration & { statements: Statement[]; downstream?: Downstream[]; body?: string };

function validResults(results: unknown) {
  return Array.isArray(results) && results.length > 0 && results.every(row => object(row) &&
    text(row.slot) && Object.hasOwn(row, 'value') && Array.isArray(row.basis) && row.basis.length && row.basis.every(text)) &&
    new Set(results.map(row => row.slot)).size === results.length;
}

function statementCondition(rule: RuleRow) {
  const { event, state, when, premises, stateless, within, stage, time_basis, zone, applies_to, modality } = rule;
  return { event, state, when, premises, stateless,
    ...(modality && modality !== 'must' ? { modality } : {}),
    ...(rule.structured ? { within, stage, time_basis, zone, use: applies_to, modality } : {}) };
}

function verifiedProofs(rule: RuleRow) {
  return [...rule.evidence, ...decisionEvidence(rule)];
}

function actual(content: string): Actual | undefined {
  try {
    const data = JSON.parse(content);
    if (object(data) && Object.hasOwn(data, '用途') && Object.hasOwn(data, '带入的规则') && Object.hasOwn(data, '这次改了什么')) {
      if (Object.hasOwn(data, 'rules') || Object.hasOwn(data, 'scope') || Object.hasOwn(data, 'changes')) return;
      data.scope = data['用途'];
      data.rules = data['带入的规则'];
      data.changes = data['这次改了什么'];
      delete data['用途'];
      delete data['带入的规则'];
      delete data['这次改了什么'];
    }
    if (registration(data) && Array.isArray(data.statements) && data.statements.every((row: Statement) =>
      object(row) && text(row.ref) && text(row.reason) && (text(row.result) || validResults(row.results)) &&
      (row.results === undefined || validResults(row.results)) &&
      (row.purpose === undefined || ['requirement', 'explanation', 'regression', 'comparison'].includes(row.purpose)) &&
      ['use', 'exclude', 'pending'].includes(row.disposition)) &&
      (data.downstream === undefined || Array.isArray(data.downstream) && data.downstream.every((row: Downstream) =>
        object(row) && text(row.id) && text(row.scope) && text(row.relies_on) && text(row.assumes) && text(row.purpose) &&
        (row.slot === undefined || text(row.slot)) &&
        (row.modality === undefined || ['must', 'must_not', 'may'].includes(row.modality))))) return data;
  } catch {
    return;
  }
}

export function verify(q: Request, response: Response, plan: Plan, binding?: Binding, before?: Plan) {
  const check = report();
  response.check = check;
  const original = binding?.registration ?? q.registration;
  const data = actual(q.actual!.content);
  const scope = plan.scope;
  const rules = plan.rules.filter(row => row.required).map(row => row.rule);
  const expected = original ?? { knowledge: { target: q.target, snapshot: response.snapshot! },
    scope, changes: q.changes, rules, items: [] };
  if (!data) {
    check.limited.push('实物缺少可独立核对的结构，请按原文逐条复读');
    for (const rule of rules) check.review.push({ ref: rule.ref, expected: rule,
      question: '在实物中定位主体、前提和结果，换一项前提再核对是否仍成立' });
  } else {
    if (data.knowledge.target !== q.target || ![response.snapshot, original?.knowledge.snapshot].includes(data.knowledge.snapshot)) {
      response.status = 'version_mismatch';
      response.findings = [];
      response.gaps = ['实物知识目标或版本不符'];
      return;
    }
    if (plan.limited || before?.limited) {
      check.limited.push('结果受查看范围限制');
      const previous = before ?? plan;
      for (const entry of plan.rules) {
        const id = key(entry.rule.ref);
        const prior = previous.rules.find(row => key(row.rule.ref) === id);
        if (!prior || !entry.rule.evidence.length || !prior.rule.evidence.length ||
            !entry.rule.evidence.every(ref => plan.evidence.has(ref)) ||
            !prior.rule.evidence.every(ref => previous.evidence.has(ref))) continue;
        if (!entry.required && !prior.required && !original?.rules.some(rule => key(rule.ref) === id)) continue;
        const received = data.rules.find(rule => key(rule.ref) === id);
        const stated = data.statements.find(row => key(row.ref) === id);
        if (!received || !stated) {
          check.lost.push({ where: id, why: '可见条款的原文或本次结果缺失' });
          continue;
        }
        const { effect } = entry.rule;
        if (!same(semantic(prior.rule), semantic(entry.rule)) || !same(semantic(received), semantic(entry.rule)) ||
            !same(stated.condition, statementCondition(entry.rule)) ||
            (!stated.results && !same(stated.effect, effect)) ||
            verifiedProofs(prior.rule).some((ref, i) => !same(proof(previous.evidence, ref), proof(plan.evidence, verifiedProofs(entry.rule)[i]!)))) {
          check.changed.push({ where: id, why: '可见条款或依据变化' });
        }
      }
      return;
    }
    if (q.op === 'receive' && !binding?.registration) check.limited.push('原任务登记尚未由可信应用核实');
    if (q.registration && binding?.registration && !same(q.registration, binding.registration)) {
      check.changed.push({ where: 'registration', why: '提交登记与原任务不一致' });
    }
    compare(expected, data, check, binding);
    if (original && !same(q.changes, original.changes) && !same(q.changes, data.changes)) {
      check.changed.push({ where: 'changes', why: '请求的改动与实物不一致' });
    }
    for (const row of plan.scope) {
      const incoming = data.scope.find(item => item.use === row.use);
      if (incoming && !same(row, incoming) && !same(row, original?.scope.find(item => item.use === row.use))) {
        check.changed.push({ where: row.use, why: '当前用途与实物不一致' });
      }
    }
    for (const row of plan.choices) {
      if (!data.scope.some(item => item.use === row.use) && !expected.scope.some(item => item.use === row.use)) {
        check.lost.push({ where: row.use, why: '新增关联用途未登记' });
      }
    }
    const old = new Map((before ?? plan).rules.map(row => [key(row.rule.ref), row.rule]));
    const current = new Map(plan.rules.map(row => [key(row.rule.ref), row]));
    const required = new Set([...expected.rules, ...rules].map(rule => key(rule.ref)));
    for (const row of before?.rules ?? []) {
      const now = current.get(key(row.rule.ref));
      if (row.required && (!now || !now.relevant.length || now.relevant.some(id =>
          plan.scope.find(use => use.use === id)?.state !== '不包含'))) required.add(key(row.rule.ref));
    }
    const decisions = new Map<string, Selection>();
    for (const id of required) {
      const received = data.rules.find(row => key(row.ref) === id);
      const stated = data.statements.filter(row => key(row.ref) === id);
      const source = old.get(id);
      const now = current.get(id);
      const registered = expected.rules.find(row => key(row.ref) === id);
      if (!received || !stated.length) {
        check.lost.push({ where: id, why: '原文或本次结果缺失' });
        continue;
      }
      if (!source || !now || registered && (registered.ref !== source.ref || !same(semantic(registered), semantic(source))) ||
          !same(semantic(source), semantic(now.rule)) || !same(semantic(received), semantic(now.rule)) ||
          received.ref !== (data.knowledge.snapshot === response.snapshot ? now.rule.ref : source.ref) ||
          stated.some(row => row.ref !== received.ref) ||
          verifiedProofs(source).some((ref, i) => !same(proof((before ?? plan).evidence, ref), proof(plan.evidence, verifiedProofs(now.rule)[i]!)))) {
        check.changed.push({ where: id, why: '原文、条件、依据或版本变化，需重开', before: source, after: now?.rule });
        continue;
      }
      const rule = now.rule;
      if (data.rules.filter(row => key(row.ref) === id).length !== 1 || stated.length !== 1) {
        check.changed.push({ where: id, why: '同一条款多次声明，必须分别核实' });
      }
      const condition = statementCondition(rule);
      const slots = normalizeEffect(rule.effect, !rule.structured);
      for (const statement of stated) {
        const where = text(statement.where) ? statement.where : id;
        const matches = same(statement.condition, condition) &&
          (statement.results ? statement.effect === undefined || same(statement.effect, rule.effect) : same(statement.effect, rule.effect));
        if (!matches) {
          check.changed.push({ where, why: '正文条件或后果与原条款不一致' });
        }
        if (statement.disposition === 'exclude' && now.applicability !== '排除') {
          check.switched.push({ where: id, why: '缺少排除依据' });
        }
        const pending = now.relevant.length && !now.relevant.some(id => data.scope.find(row => row.use === id)?.state === '包含');
        const planned = (slot?: string) => q.stage !== 'input' && data.downstream?.some(item =>
          (item.relies_on === id || item.relies_on === statement.ref) &&
          (slot === undefined || item.slot === slot) &&
          binding?.activation?.some(activation => activation.id === item.id && activation.from &&
            applicableAt(now, data.scope, plan.assessAt, activation.from, slot)));
        const wholeApplicable = rule.kind === 'requirement' ?
          applicableAt(now, data.scope, plan.assessAt) : now.applicability === '适用' &&
          !now.dispositions.some(row => row.matched === '适用' && row.blocked.length);
        if (statement.disposition === 'use' && (!statement.results && !wholeApplicable && !planned() || pending)) {
          check.closed.push({ where, why: '尚未确定适用条件或用途' });
        }
        if (statement.purpose === 'requirement' && rule.kind !== 'requirement' && statement.disposition === 'use') {
          check.closed.push({ where, why: '实施观察或文档记录不能作为本项业务要求' });
        }
        if (rule.structured && statement.disposition === 'use' && !statement.results) {
          check.review.push({ where, expected: rule, question: '按实际用途列出要采用的具体结果项和依据' });
        }
        const included = now.dispositions.filter(row => row.use === undefined ||
          data.scope.some(scope => scope.use === row.use && scope.state === '包含'));
        const verified = [];
        for (const entry of statement.results ?? []) {
          const proof = entry.basis.filter(ref => ref !== rule.ref && !decisionEvidence(rule).includes(ref));
          const exact = entry.basis.includes(rule.ref) && entry.basis.every(ref =>
            ref === rule.ref || verifiedProofs(rule).includes(ref) && plan.evidence.has(ref)) &&
            (!rule.support || !proof.length || hasResultBasis(rule.support, entry.slot, ref => plan.evidence.has(ref),
              basis => proof.every(ref => basis.includes(ref))));
          if (!slots || !Object.hasOwn(slots, entry.slot) || !same(slots[entry.slot], entry.value) || !exact) {
            check.changed.push({ where: where + '/' + entry.slot, why: '本项结果或所指依据与正式条款不一致' });
          } else if (statement.disposition === 'use' && (statement.purpose === 'requirement' || rule.kind === 'requirement') &&
              !applicableAt(now, data.scope, plan.assessAt, undefined, entry.slot) && !planned(entry.slot)) {
            check.closed.push({ where: where + '/' + entry.slot, why: '此结果项没有当前条件下的有效批准或存在分歧' });
          } else if (statement.disposition === 'use' &&
              included.some(row => row.matched !== '排除' && row.blocked.includes(entry.slot))) {
            check.closed.push({ where: where + '/' + entry.slot, why: '此结果项的条件或依据待核实' });
          } else if (statement.disposition === 'use' && !pending && rule.kind !== 'requirement' &&
              !included.some(row => row.matched === '适用')) {
            check.closed.push({ where: where + '/' + entry.slot, why: '此结果项在本次包含的用途下尚未核实适用' });
          } else verified.push(entry.slot);
        }
        if (!statement.results && statement.result !== canonical(rule.effect) && statement.result !== rule.effect) {
          check.review.push({ where: id, actual: statement.result, expected: rule,
            question: '检查本次结果是否改变了前提或后果，给出原文位置与相反输入' });
        }
        if (!pending && stated.length === 1 && matches && (statement.results ? verified.length === statement.results.length :
            statement.result === canonical(rule.effect) || statement.result === rule.effect)) {
          decisions.set(id, { disposition: statement.disposition, slots: statement.results ? verified : undefined });
        }
      }
    }
    for (const row of [...data.rules, ...data.statements]) if (!required.has(key(row.ref))) {
      check.extra.push({ where: row.ref, why: '未核实的新增规则或结论' });
    }
    if (data.body) {
      const review = binding?.review;
      const verified = review && review.revision === q.actual!.revision && review.digest === digest(q.actual!.content) &&
        text(review.reviewer) && Array.isArray(review.items);
      for (const rule of rules) {
        const decision = verified && review.items.find(item => item.ref === rule.ref &&
          text(item.where) && text(item.reason) && text(item.contrast));
        if (decision && decision.result === 'contradiction') {
          check.changed.push({ where: decision.where, why: decision.reason, before: rule.ref, after: decision.contrast });
        } else if (!decision || decision.result !== 'consistent') {
          check.review.push({ where: 'body', ref: rule.ref, question: '对照全文与结构化结果，逐条指出冲突及位置' });
        }
      }
      if (!rules.length) check.review.push({ where: 'body', question: '核对全文依据' });
    }
    if (Object.keys(data).some(name => !['knowledge', 'scope', 'changes', 'rules', 'items', 'statements', 'downstream', 'body'].includes(name))) {
      check.review.push({ where: 'content', question: '实际内容含未核实的附加字段，请核对全文' });
    }
    for (const item of data.items) {
      const earlier = matchingIssue(expected.items, item, binding);
      const currentRef = plan.reference(item.basis);
      if (!item.basis.startsWith(item.version + '/') || ![plan, before].some(input => input?.evidence.has(item.basis)) ||
          earlier && (!currentRef || !same(proof((before ?? plan).evidence, earlier.basis), proof(plan.evidence, currentRef)))) {
        check.changed.push({ where: item.id + '/' + item.scope, why: '未取得事项同版依据' });
      }
    }
    if (q.stage !== 'input') {
      downstream(data.downstream ?? [], { ...expected, scope: data.scope }, plan.rules, decisions, plan.assessAt,
        q.actual!.purpose, check, binding);
    }
  }
  if (response.gaps.length) check.limited.push(...response.gaps);
  if (check.review.length) check.limited.push('开放文字需独立语义复读');
  const differences = [check.lost, check.changed, check.extra, check.closed, check.switched, check.decided_downstream];
  if (differences.every(rows => !rows.length) && data) check.result = 'accepted';
  check.usable = check.result === 'accepted' && !check.limited.length && !check.regression_only.length;
  if (!check.usable) {
    response.status = 'partial';
    if (check.review.length && response.progress) response.next = { ...response.progress, kind: 'need_review',
      question: '请独立复读实物，给出位置、前提和反例' };
    else if (!response.next && response.progress) response.next = { ...response.progress, kind: 'need_evidence',
      question: '请核对差异与尚未确认的依据' };
  }
}
