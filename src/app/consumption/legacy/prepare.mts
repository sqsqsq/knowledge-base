import { advance, classifyStep, type Action } from '../../../investigation/advance.mjs';
import { query } from '../../../access/query-v1.mjs';
import type { Send, Usage } from '../../../ports/legacy-reading.mjs';
import { canonical, digest } from '../../../shared/values.mjs';
import type { Request, Response, RuleRow, Scope, Binding } from './consume-contract.mjs';
import { candidates, concerns, mentioned, type Unproven } from '../confirmed-starts.mjs';
import { decide, type RuleInput } from '../../../knowledge/judgment/decide.mjs';
import { unique, type Priority } from '../../../knowledge/model/semantics.mjs';
import { axes, decisionEvidence, semanticClause } from '../../../knowledge/projection/clauses.mjs';

export const key = (ref: string) => ref.slice(ref.indexOf('/') + 1);
export const same = (a: unknown, b: unknown) => canonical(a) === canonical(b);

export function semantic(row: RuleRow) {
  return semanticClause({ ...row, evidence: row.evidence ?? [] }, key);
}

export function proof(evidence: Map<string, { content?: string; evidence?: { locator: string; supports: string }[] }>, ref: string) {
  const result = evidence.get(ref);
  return result && [result.content, result.evidence?.map(item => [item.locator, item.supports])];
}

type Choice = { rule: RuleRow; relevant: string[] };
type Assessment = ReturnType<typeof assess>;

function assess(rows: Choice[], priorities: Priority[], scope: Map<string, Scope>, request: Request,
    hasEvidence: (ref: string) => boolean, at: string | undefined, complete: boolean, completePoint: boolean) {
  const byId = new Map<string, { use?: string; matched: string; missing: string[]; different: string[];
    covered: string[]; blocked: string[]; authorized: string[] }[]>();
  const results = [];
  const uses = [...scope.values()].filter(row => row.state !== '不包含').map(row => row.use);
  // Unscoped v1 observations still have useful local evidence when no use can be derived.
  for (const use of uses.length ? uses : [undefined]) {
    const values = use ? { ...request.values, use } : request.values ?? {};
    const context = { at, values, coverage: complete ? 'complete' : 'limited', completePoint, hasEvidence } as const;
    const groups = new Map<string, RuleInput[]>();
    for (const { rule, relevant } of rows) {
      if (relevant.length && (!use || !relevant.includes(use))) continue;
      const { ref, effective, valid, ...claim } = rule;
      const needs = [...rule.limitations ?? []];
      if (!rule.support && (!rule.evidence.length || !rule.evidence.every(hasEvidence))) {
        needs.push('同版依据');
      }
      if (rule.status === 'approval_pending') needs.push('未核准的材料');
      const row: RuleInput = { ...claim, ...valid, id: key(ref), effective, limitations: needs,
        use: Array.isArray(rule.applies_to) && !rule.applies_to.length ? [] : undefined };
      const token = row.controls ?? ref;
      groups.set(token, [...groups.get(token) ?? [], row]);
    }
    for (const group of groups.values()) {
      const result = decide(group, priorities, context, false);
      if (result.disputes.length || result.undecided.length || result.cycles.length || result.limited) {
        results.push({ use, incompatible: result.disputes, pending: result.undecided, cycles: result.cycles, limited: result.limited });
      }
      for (const row of result.findings) {
        const id = row.rule.id;
        const covered = result.covered.filter(value => value.id === id).map(value => value.slot);
        const comparisons = [...result.disputes, ...result.undecided].filter(pair => pair.ids.includes(id));
        const cyclic = result.cycles.filter(cycle => cycle.ids.includes(id)).map(cycle => cycle.slot);
        const limited = result.limited || !completePoint && row.rule.kind === 'requirement' ? row.authorized : [];
        const pending = Object.entries(row.pendingSlots ?? {});
        const unverified = row.rule.kind !== 'requirement' && row.state === 'unknown' ? Object.keys(row.slots) : [];
        const blocked = unique([...comparisons.flatMap(pair => pair.slots), ...cyclic, ...limited,
          ...unverified, ...pending.map(([slot]) => slot)]);
        const applicabilityPending = cyclic.length || limited.length || comparisons.some(pair => pair.why !== 'legacy_text');
        const authorized = row.rule.kind === 'requirement' ? result.values.filter(value => value.id === id)
          .map(value => value.slot) : [];
        const matched = row.state === 'excluded' ? '排除' : applicabilityPending || use && scope.get(use)?.state === '待定' ? '待定' :
          covered.length && covered.length === row.authorized.length ? '已被覆盖' : row.state === 'unknown' ? '待定' : '适用';
        const assessment = { use, matched, missing: unique([...row.missing, ...pending.flatMap(([slot, notes]) =>
          notes.map(note => slot + ' ' + note))]), different: row.different, covered, blocked, authorized };
        byId.set(id, [...byId.get(id) ?? [], assessment]);
      }
    }
  }
  return { byId, results };
}

export function prepare(q: Request, send: Send, response: Response, binding?: Binding) {
  const gaps = new Set<string>();
  let completePoint = true;
  const all = new Map<string, RuleRow>();
  const uses = new Map<string, Usage>();
  const evidence = new Map<string, { content?: string; evidence?: { locator: string; supports: string }[] }>();
  const affected = new Set<string>();
  const needed = new Set<string>();
  const pages = new Set<string>();
  const denied = new Set<string>();
  const changed = q.changes.filter(row => row.to !== '不变');
  const entry = changed.filter(row => row.joins !== undefined);
  const requested = new Set(entry.flatMap(row => row.joins!));
  const reference = (ref: string) => send.reference ?
    send.reference(q.target, response.snapshot!, ref) : response.snapshot + '/' + key(ref);
  const read = (op: string, args: object = {}, from?: string[]) => {
    const result = query({ v: 1, requestId: q.requestId, target: q.target, op,
      snapshot: response.snapshot ?? q.snapshot, ...args }, send, from);
    if (op === 'context' && result.status === 'partial') completePoint = false;
    if (op === 'evidence' && result.status === 'denied' && 'ref' in args && typeof args.ref === 'string') {
      denied.add(args.ref);
      completePoint = false;
      gaps.add('结果受查看范围限制');
      return [];
    }
    if (op === 'evidence' && result.status === 'unavailable') {
      gaps.add('未取得同版依据');
      return [];
    }
    if (!['ok', 'partial', 'no_match'].includes(result.status)) {
      response.status = result.status === 'unsupported' ? 'unavailable' : result.status;
      return;
    }
    if (result.snapshot === null || result.status === 'partial') {
      response.status = 'partial';
      response.gaps = result.gaps;
      if (result.snapshot && send.visiblePage && result.gaps.includes('结果受查看范围限制')) {
        response.snapshot = result.snapshot;
        completePoint = false;
        gaps.add('结果受查看范围限制');
        return result.items;
      }
      if (op === 'page' && result.snapshot && !result.gaps.includes('结果受查看范围限制')) {
        result.gaps.forEach(gap => gaps.add(gap));
        if (result.items.some(item => !item.clauses && !item.used_by)) {
          completePoint = false;
          gaps.add('未取得完整的用途与条款表，不能排除其他规则');
        }
        return result.items;
      }
      if (result.snapshot && (op === 'context' || op === 'evidence') &&
          !result.gaps.includes('结果受查看范围限制')) {
        response.snapshot = result.snapshot;
        result.gaps.forEach(gap => gaps.add(gap));
        return result.items;
      }
      return;
    }
    response.snapshot = result.snapshot;
    return result.items;
  };
  const directory = read('list');
  if (!directory) return;
  const catalog = new Map(directory.map(row => [row.object, row]));
  const owner = (ref: string) => [ref, ref.split('/')[0]!, key(ref).split('/')[0]!].find(id => catalog.has(id));
  for (const row of q.scope) {
    if (catalog.has(row.use)) needed.add(row.use);
    for (const id of row.uses ?? []) needed.add(id);
  }
  for (const id of requested) if (catalog.has(id)) needed.add(id);
  let placed = true;
  for (const row of changed) {
    const item = owner(row.item);
    if (item) needed.add(item);
    if (row.joins) {
      placed &&= !!item || row.joins.some(id => catalog.has(id));
      continue;
    }
    if (row.item.includes('/')) {
      affected.add(row.item);
      needed.add(row.item.split('/')[0]!);
      placed &&= !!item;
      continue;
    }
    const index = read('page', { object: 'depends/' + row.item });
    if (!index) return;
    for (const result of index) for (const item of (result.used_by ?? []) as { clause: string; pages: string[] }[]) {
      affected.add(item.clause);
      item.pages.forEach(id => needed.add(id));
    }
    placed &&= !!item || index.some(result => (result.used_by as unknown[] | undefined)?.length);
  }
  // As in the current port, what the task names, chooses or changes is a start and a hit that only shares words is shown.
  const known = (id: string) => ({ id, name: catalog.get(id)!.name!, aliases: catalog.get(id)!.aliases });
  const everything = [...catalog.keys()].map(known);
  const written = mentioned([q.goal, ...changed.flatMap(row => [row.item, ...row.joins ?? []])], everything);
  for (const { id } of written) needed.add(id);
  const chosen = q.scope.filter(row => row.state === '包含').flatMap(row => owner(row.use) ?? []);
  const registration = q.registration;
  const origin = registration?.knowledge;
  const begun = origin?.starts?.filter(id => catalog.has(id));
  for (const id of begun ?? []) needed.add(id);
  const kept = Object.groupBy(registration?.rules ?? [], rule => key(rule.ref).split('/')[0]!);
  const settled = !!written.length || !origin?.unconfirmed && !!(origin?.starts ?? registration?.rules)?.length ||
    placed && (!!changed.length || !!chosen.length);
  const subjects = [...new Set([...written.map(row => row.id), ...chosen, ...begun ?? [],
    ...changed.flatMap(row => [row.item, ...row.joins ?? []].flatMap(ref => owner(ref) ?? []))])].map(known);
  const about = (rule: RuleRow) => concerns(rule.text, [rule.controls ?? [], rule.applies_to ?? [], rule.depends_on ?? [], axes(rule.when)].flat(), subjects, everything);
  // The application that wrote the registration may not have kept its starts. A page then counts as one, unless all it holds is what it says about this task's subject.
  if (!begun) for (const [id, rules] of Object.entries(kept)) if (catalog.has(id) && !needed.has(id) && !rules!.every(about)) needed.add(id);
  const own = [...needed].filter(id => catalog.has(id));
  const context = read('context', { question: q.goal }, settled ? own : undefined);
  if (!context) return;
  const hits = context.filter(row => row.via?.length === 1).map(row => row.object);
  for (const row of context) if (!settled || row.via?.length !== 1) needed.add(row.object);
  const starts = new Set(settled ? own : hits);
  for (const id of needed) {
    if (!catalog.has(id)) {
      gaps.add('未找到关联页');
      continue;
    }
    const result = read('page', { object: id });
    if (!result) return;
    const page = result[0];
    if (!page?.clauses || !page.usage) {
      completePoint = false;
      gaps.add('未取得完整的用途与条款表');
      if (page?.content) response.findings.push({ object: id, content: page.content, complete: false });
      continue;
    }
    pages.add(id);
    for (const relation of page.usage) {
      uses.set(canonical(relation), relation);
      needed.add(relation.capability);
      if (catalog.has(relation.use)) needed.add(relation.use);
    }
    for (const rule of page.clauses as RuleRow[]) {
      if (reference(rule.ref) !== rule.ref || all.has(rule.ref) && !same(all.get(rule.ref), rule)) {
        response.status = 'version_mismatch';
        return;
      }
      all.set(rule.ref, rule);
      for (const id of [rule.applies_to ?? []].flat()) if (catalog.has(id)) needed.add(id);
      if (rule.approval?.authority && catalog.has(rule.approval.authority)) needed.add(rule.approval.authority);
    }
  }
  // Of the hits that no relation reached, only clauses about this task's subject are taken in.
  const left: string[] = [];
  for (const id of settled ? new Set([...hits, ...Object.keys(kept)]) : []) if (catalog.has(id) && !needed.has(id)) {
    const result = read('page', { object: id });
    if (!result) return;
    const page = result[0];
    const said = (page?.clauses as RuleRow[] | undefined ?? []).filter(rule => about(rule) || kept[id]?.some(row => key(row.ref) === key(rule.ref)));
    if (page?.content && !page.clauses && mentioned([page.content], subjects).length) {
      completePoint = false;
      gaps.add('未取得完整的用途与条款表');
      response.findings.push({ object: id, content: page.content, complete: false });
    }
    for (const rule of said) {
      if (reference(rule.ref) !== rule.ref) { response.status = 'version_mismatch'; return; }
      all.set(rule.ref, rule);
    }
    left.push(id);
  }
  const refs = new Set([
    ...[...uses.values(), ...all.values()].flatMap(row => row.evidence),
    ...[...all.values()].flatMap(decisionEvidence),
  ]);
  for (const item of q.registration?.items ?? []) {
    const mapped = reference(item.basis);
    if (mapped) refs.add(mapped);
    else gaps.add('未取得登记依据的正式版本');
  }
  for (const ref of refs) {
    if (reference(ref) !== ref) {
      response.status = 'version_mismatch';
      return;
    }
    const result = read('evidence', { ref });
    if (!result) return;
    if (!result.length) gaps.add('未取得同版依据');
    else if (!evidence.has(ref)) evidence.set(ref, result[0]!);
  }
  for (const [id, row] of all) if (row.evidence.some(ref => denied.has(ref))) all.delete(id);
  for (const [id, row] of uses) if (row.evidence.some(ref => denied.has(ref))) uses.delete(id);
  for (const row of all.values()) {
    if (row.priorities?.some(edge => edge.evidence.some(ref => denied.has(ref)))) {
      all.set(row.ref, { ...row, priorities: row.priorities.filter(edge => !edge.evidence.some(ref => denied.has(ref))) });
    }
    if (row.effective?.evidence?.some(ref => denied.has(ref))) all.delete(row.ref);
  }
  if (denied.size) {
    const disclosed = new Set([
      ...[...all.values(), ...uses.values()].flatMap(row => row.evidence), ...[...all.values()].flatMap(decisionEvidence),
    ]);
    for (const ref of evidence.keys()) if (!disclosed.has(ref)) evidence.delete(ref);
    response.findings = [];
  }
  // Counted once what this reader may not see is gone.
  const shown = left.map(id => ({ ...known(id), brought: [...all.keys()].filter(ref => key(ref).startsWith(id + '/')).length }))
    .filter(row => row.brought || hits.includes(row.id));
  const unproven: Unproven = { ...(shown.length ? { candidates: candidates(q.goal, shown) } : {}), ...(!settled && hits.length ? { unconfirmed: true } : {}) };
  const unique = new Map<string, RuleRow>();
  const registered = new Set(q.registration?.rules.map(rule => rule.ref));
  for (const rule of all.values()) {
    const id = key(rule.ref);
    const previous = unique.get(id);
    if (!previous) unique.set(id, rule);
    else if (!same(semantic(previous), semantic(rule)) ||
        [...previous.evidence, ...decisionEvidence(previous)].some((ref, i) =>
          !same(proof(evidence, ref), proof(evidence, [...rule.evidence, ...decisionEvidence(rule)][i]!)))) {
      response.status = 'version_mismatch';
      response.gaps = ['同一条款的展开内容或依据不一致'];
      return;
    } else if (registered.has(rule.ref)) unique.set(id, rule);
  }
  const scope = new Map<string, Scope>();
  const limited = gaps.has('结果受查看范围限制');
  const profiles = new Map<string, { name: string; capabilities: string[]; evidence: string[] }>();
  for (const { use, name, capability, evidence } of uses.values()) {
    const profile = profiles.get(use) ?? { name, capabilities: [], evidence: [] };
    if (!profile.capabilities.includes(capability)) profile.capabilities.push(capability);
    for (const ref of evidence) if (!profile.evidence.includes(ref)) profile.evidence.push(ref);
    profiles.set(use, profile);
  }
  for (const row of q.scope) {
    if (row.uses?.length && !profiles.has(row.use) && row.uses.every(id => pages.has(id)) && !limited) {
      profiles.set(row.use, { name: row.use, capabilities: row.uses, evidence: [] });
    }
    if (!profiles.has(row.use)) {
      if (!limited) gaps.add('用途与能力的关系待核实');
    }
    else scope.set(row.use, row);
  }
  for (const use of profiles.keys()) {
    if (!scope.has(use)) scope.set(use, { use, state: '待定', owner: '原任务负责人', reason: '尚未选择用途' });
  }
  if (requested.size && [...requested].some(id => !scope.has(id))) gaps.add('未核实新增入口的用途');
  if (!starts.size && !affected.size && !profiles.size) gaps.add('没有找到可核实的起点');
  if (!q.changes.length) gaps.add('尚未核对实际改动');
  if (entry.length && !profiles.size) gaps.add('使用关系未核实');
  const choicesByRule = [...unique.values()].map(rule => {
    const points = [rule.applies_to ?? []].flat();
    if (rule.applies_to === undefined && rule.controls && !rule.limitations?.length) points.push(rule.controls);
    const relevant = [...profiles].filter(([id, profile]) =>
      points.includes(id) || profile.capabilities.some(cap => points.includes(cap))).map(([id]) => id);
    return { rule, relevant };
  });
  const priorities = new Map<string, Priority>();
  for (const { rule } of choicesByRule) for (const edge of rule.priorities ?? []) {
    const missingEvidence = !edge.evidence.length || edge.evidence.some(ref => !evidence.has(ref));
    const checked = { ...edge, verified: edge.verified && !missingEvidence,
      missingEvidence: edge.missingEvidence || missingEvidence || undefined };
    const prior = priorities.get(edge.id);
    if (prior) {
      const normalize = (value: Priority) => ({ ...value, evidence: value.evidence.map(key) });
      if (!same(normalize(prior), normalize(checked)) || prior.evidence.some((ref, i) =>
          !same(proof(evidence, ref), proof(evidence, edge.evidence[i]!)))) {
        response.status = 'version_mismatch';
        response.gaps = ['同一优先决定的展开内容或依据不一致'];
        return;
      }
    }
    else priorities.set(edge.id, checked);
  }
  const complete = !gaps.size;
  const assessments = new Map<string | undefined, Assessment>();
  const assessAt = (at = binding?.at): Assessment => {
    const result = assessments.get(at) ?? assess(choicesByRule, [...priorities.values()], scope, q,
      ref => evidence.has(ref), at, complete, completePoint);
    assessments.set(at, result);
    return result;
  };
  const current = assessAt();
  const rules = choicesByRule.map(({ rule, relevant }) => {
    const selected = relevant.filter(id => scope.get(id)?.state !== '不包含');
    const excluded = relevant.length > 0 && !selected.length;
    const neededByChange = affected.has(key(rule.ref)) || !q.changes.length ||
      entry.some(row => !row.joins!.length || relevant.some(id => row.joins!.includes(id) ||
        scope.get(id)?.state === '待定') || !relevant.length) ||
      rule.depends_on?.some(id => changed.some(row => row.item === id));
    const dispositions = current.byId.get(key(rule.ref)) ?? [];
    const missingKeys = [...new Set(dispositions.filter(row => row.matched !== '排除' && row.matched !== '已被覆盖')
      .flatMap(row => row.missing))];
    const different = [...new Set(dispositions.flatMap(row => row.different))];
    const applicability = excluded || dispositions.length && dispositions.every(row => row.matched === '排除') ? '排除' :
      !dispositions.length || dispositions.some(row => row.matched === '待定') ? '待定' :
        dispositions.some(row => row.matched === '适用') ? '适用' : '已被覆盖';
    const required = !excluded && (!!neededByChange || !!rule.unknown?.length || gaps.size > 0);
    const reason = excluded ? relevant.map(id => scope.get(id)!.reason).join('、') :
      neededByChange ? '受本次改动影响' : rule.unknown?.length ? '规则仍有未知' : '已查范围内未发现影响';
    return { rule, required, reason, relevant, applicability, missingKeys, different, dispositions };
  });
  const required = new Set(rules.filter(row => row.required).map(row => key(row.rule.ref)));
  const relevantJudgments = current.results.map(judgment => ({
    ...judgment, incompatible: judgment.incompatible.filter(pair => pair.ids.some(id => required.has(id))),
    pending: judgment.pending.filter(pair => pair.ids.some(id => required.has(id))),
    cycles: judgment.cycles.filter(cycle => cycle.ids.some(id => required.has(id))),
  }));
  const alternatives = new Set(relevantJudgments.flatMap(judgment => [
    ...judgment.pending, ...judgment.incompatible, ...judgment.cycles,
  ].flatMap(pair => pair.ids)));
  for (const row of rules) if (alternatives.has(key(row.rule.ref))) row.required = true;
  for (const id of affected) if (!rules.some(row => key(row.rule.ref) === id)) gaps.add('反查条款尚未取得');
  const choices = [...scope.values()].map(row => ({
    ...row, ...profiles.get(row.use), effects: rules.filter(rule => rule.relevant.includes(row.use))
      .map(({ rule }) => ({ ref: rule.ref, text: rule.text, effect: rule.effect })),
  }));
  const waiting = choices.filter(row => row.state === '待定');
  const outcomes = new Set(choices.map(row => canonical(row.effects.map(effect => canonical(effect.effect ?? effect.text)).sort())));
  const ask = waiting.length > 0 && outcomes.size > 1;
  if (waiting.length) gaps.add('用途待定');
  if (rules.some(row => row.required && row.missingKeys.length)) gaps.add('缺少适用条件，保留所有可能分支');
  if (rules.some(row => row.required && (row.rule.unknown?.length || row.rule.status === 'approval_pending'))) {
    gaps.add('规则限制或批准范围待核实');
  }
  if (relevantJudgments.some(row => row.incompatible.length)) gaps.add('同一作用点存在互斥要求');
  if (relevantJudgments.some(row => row.cycles.length)) gaps.add('优先决定形成循环');
  if (relevantJudgments.some(row => row.pending.some(pair => pair.why === 'legacy_text'))) gaps.add('文本条款的结果关系需复读');
  if (relevantJudgments.some(row => row.limited || row.pending.some(pair => pair.why !== 'legacy_text'))) {
    gaps.add('规则分歧或优先依据尚未核全');
  }
  const input = digest(canonical([q.target, q.task, q.goal, q.values, q.changes, choices, rules,
    [...evidence.values()], binding, response.snapshot, q.op, q.stage, q.actual]));
  const progress = q.progress?.input === input ? q.progress : undefined;
  const step = { input, item: 'usage', revision: progress?.revision ?? 0 };
  if (q.answer && (classifyStep(step, q.answer) !== 'ready' || q.answer.evidence.some(ref => !evidence.has(ref)))) {
    response.status = 'stale_input';
    response.gaps = ['原问题或依据已变化，请重新准备'];
    return;
  }
  const asked = progress?.asked || ask;
  const actions: Action[] = [];
  if (ask && !progress?.asked && q.op === 'prepare') {
    actions.push({ id: 'use', item: step.item, kind: 'question', reason: '用途待定', equivalence: input });
  }
  if (q.answer) actions.push({ id: 'answer', item: step.item, kind: 'agent', reason: '补充提议', equivalence: input });
  const round = { step, obligations: [], actions, capabilities: ['agent', 'question'] as Action['kind'][] };
  const initial = advance(undefined, round);
  const transition = q.answer ? advance(initial.checkpoint, { ...round, replies: [{ ...step, action: 'answer',
    kind: 'suggestion', value: digest(canonical([q.answer.suggestion, q.answer.evidence])) }] }) : initial;
  response.progress = { ...transition.checkpoint.step, asked };
  // One choice of use may rest on several relations. Each keeps the scope its author wrote and its own basis.
  const relations = (use: string) => [...uses.values()].filter(row => row.use === use)
    .map(({ use: _, name: __, ...relation }) => relation);
  response.findings = [...response.findings, ...choices.map(row => ({ ...row, relations: relations(row.use) })), ...rules,
    ...current.results.map(judgment => ({ judgment })), { starts: [...starts], pages: [...pages], evidence: [...evidence.values()], ...unproven }];
  response.gaps = [...gaps];
  response.status = gaps.size ? 'partial' : 'ok';
  if (transition.next.some(action => action.kind === 'question')) response.next = { ...step, kind: 'need_user',
    question: '本次包含哪些用途？' + choices.map(row => {
      const distinct = row.effects.find(effect => choices.some(other => other.use !== row.use &&
        !other.effects.some(item => item.ref === effect.ref)));
      const summary = distinct?.text.split(/[。\n]/)[0];
      return row.name + (summary && summary.length <= 80 ? '（' + summary + '）' : '');
    }).join('，') };
  else if (waiting.length && asked) response.next = { ...step, kind: 'paused', question: '先写共用部分，未选用途保留待定' };
  else if (gaps.size) response.next = { ...step, kind: starts.size ? 'need_agent' : 'need_evidence',
    question: '核实未明确的依据、范围和实际条件' };
  return { choices, rules, evidence, reference, limited, scope: [...scope.values()], assessAt };
}
