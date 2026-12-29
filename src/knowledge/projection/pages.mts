import type { Clause, RecordPage } from '../records.mjs';
import { canonical, digest } from '../../shared/values.mjs';
import { effectReferences, owners } from '../ownership.mjs';
import { normalizeEffect } from '../model/semantics.mjs';
import { mapSupport, validSupport } from '../model/result-support.mjs';
import { approvals, clauseUse, openQuestions, precedence, questionLimitations, questionSlots, ruleInput, usesFor } from './clauses.mjs';
import { objectType } from '../model/vocabulary.mjs';

function original(clause: Clause) {
  return clause.text ?? (typeof clause.effect === 'string' ? clause.effect : canonical(clause.effect) ?? '');
}

export function recordBody(record: RecordPage, complete = false, claims = record.claims ?? []) {
  const rows = ['# ' + record.name, '', '编号 ' + record.id];
  if (record.aliases?.length) rows.push('', '别名 ' + record.aliases.join('、'));
  for (const scenario of record.scenarios ?? []) rows.push('', '使用者 ' + scenario.name + '（' + scenario.id + '）');
  for (const state of record.states ?? []) rows.push('', '状态 ' + state.id + ' ' + state.name);
  if (record.key) rows.push('', '登记键 ' + record.key.field, record.key.from ?? '', record.key.retry ?? '');
  for (const field of record.fields ?? []) rows.push('', '- ' + field.name + ' ' + JSON.stringify(field.value) +
    (complete ? ' ' + [field.unit, field.kind, field.status, field.scope, field.qualifier, field.text].filter(Boolean).join('、') : ''));
  for (const link of record.links ?? []) rows.push('', '- ' + link.rel + ' ' + link.to +
    (complete ? ' ' + [link.role, link.kind, link.status, link.scope, link.qualifier, link.text].filter(Boolean).join('、') : ''));
  if (complete && record.approval) rows.push('', '批准 ' + canonical(record.approval));
  if (complete && record.type === 'Decision') {
    const { status, authority, from, until, over, under, when, slots, applies_to, authorizes } = record;
    rows.push('', '决定 ' + canonical({ status, authority, from, until, over, under, when, slots, applies_to, authorizes }));
  }
  for (const clause of claims) {
    rows.push('', '## ' + (clause.label ?? clause.id), '', original(clause));
    if (complete) rows.push('', [clause.kind, clause.scope, clause.status, clause.from, clause.until].filter(Boolean).join('、'));
    if (clause.status === 'approval_pending') rows.push('', '审批与生效范围待核实。');
    if (record.stateless) rows.push('', '与原状态无关 ' + record.stateless);
    if (clause.order) rows.push('', '先后 ' + clause.order);
    if (clause.premises?.length) rows.push('', '前提 ' + premises(record, clause).join('、'));
    if (record.type === 'BusinessRule' && !record.stateless && !clause.state) rows.push('', '未写明原状态，待核实。');
    if (clause.event) rows.push('', '动作 ' + clause.event);
    if (clause.state) rows.push('', '原状态 ' + clause.state.join('、'));
    if (clause.applies_to) rows.push('', '适用用途 ' + [clause.applies_to].flat().join('、'));
    if (clauseUse(record, clause).ambiguous) rows.push('', '旧页未分别登记条款的适用用途。');
    if (clause.when) rows.push('', '条件 ' + JSON.stringify(clause.when));
    if (clause.effect) rows.push('', '结果 ' + JSON.stringify(clause.effect));
    if (clause.depends_on?.length) rows.push('', '依赖 ' + clause.depends_on.join('、'));
    if (clause.support !== undefined &&
        validSupport(clause.support, Object.keys(normalizeEffect(clause.effect, record.format !== 'kb.record/2') ?? {}), clause.evidence)) {
      if (clause.support.shared) rows.push('', '共同依据 ' + clause.support.shared.map(group => group.join(' 且 ')).join(' 或 '));
      for (const [slot, groups] of Object.entries(clause.support.slots ?? {})) {
        rows.push('', slot + ' 的依据 ' + groups.map(group => group.join(' 且 ')).join(' 或 '));
      }
    } else if (clause.evidence?.length) rows.push('', '依据 ' + clause.evidence.join('、'));
    const questions = openQuestions(record, clause);
    for (const limit of questions) {
      if (typeof limit !== 'string' && limit.slots === undefined && !limit.affects?.includes(clause.id)) continue;
      const slots = questionSlots(record, limit);
      if (typeof limit === 'string') rows.push('', '待核 ' + limit);
      else rows.push('', '待核 ' + (slots ? slots.join('、') + '：' : '') + limit.text +
        (limit.evidence?.length ? '（依据 ' + limit.evidence.join('、') + '）' : '（未单列依据）'));
    }
  }
  if (record.scope) rows.push('', record.scope);
  for (const [key, axis] of Object.entries(record.conditions ?? {})) {
    if (axis.unseen?.length) rows.push('', key + ' 未见取值 ' + axis.unseen.join('、'));
  }
  return rows.join('\n') + '\n';
}

function premises(record: RecordPage, clause: Clause) {
  return (clause.premises ?? []).map(id => record.premises?.find(item => item.id === id)?.text ?? id);
}

export function views(records: RecordPage[], version: string | null, selected?: ReadonlySet<string>) {
  const owner = owners(records);
  const { approve } = approvals(records);
  const orders = precedence(records);
  const uses = usesFor(records);
  const evidenceRef = (id: string) => version ? version + '/' + id : id;
  const catalog = records.filter(row => row.type !== 'Evidence' && (!selected || selected.has(row.id))).map(row => ({
    id: row.id, name: row.name, type: row.type, aliases: row.aliases ?? [],
  })).sort((a, b) => a.id.localeCompare(b.id));
  const index = new Map<string, { clause: string; label: string; pages: string[] }[]>();
  const pages = [];
  const byId = new Map<string, RecordPage>();
  const positions = new Map<RecordPage, number>();
  const directByPage = new Map<string, Set<RecordPage>>();
  const usersByTarget = new Map<string, Set<RecordPage>>();
  const byUse = new Map<string, Set<RecordPage>>();
  const scopes = new Map<RecordPage, Map<Clause, ReturnType<typeof clauseUse>>>();
  const ordersByClause = new Map<string, typeof orders>();
  function include<T>(map: Map<string, Set<T>>, key: string, item: T) {
    const group = map.get(key);
    if (group) group.add(item);
    else map.set(key, new Set([item]));
  }
  for (const order of orders) {
    for (const id of new Set([order.over, ...[order.under].flat()])) {
      const group = ordersByClause.get(id);
      if (group) group.push(order);
      else ordersByClause.set(id, [order]);
    }
  }
  for (const [position, row] of records.entries()) {
    positions.set(row, position);
    if (!byId.has(row.id)) byId.set(row.id, row);
    include(directByPage, row.id, row);
    const control = row.controls && owner(row.controls);
    if (control) include(directByPage, control, row);
    if (objectType(row.type)) {
      for (const link of row.links ?? []) if (link.rel === 'uses') include(usersByTarget, link.to, row);
    }
    const scope = new Map((row.claims ?? []).map(clause => [clause, clauseUse(row, clause)]));
    scopes.set(row, scope);
    for (const selected of scope.values()) for (const id of selected.targets) include(byUse, id, row);
    if (!scope.size) for (const id of [row.applies_to ?? []].flat()) include(byUse, id, row);
  }
  function projectClause(row: RecordPage, clause: Clause) {
    const semantics = ruleInput(row, clause, undefined, uses);
    const scope = scopes.get(row)!.get(clause)!;
    const unchanged = scope.targets.length > 0 && canonical(uses(scope.targets)) === canonical(semantics.use);
    const approval = semantics.kind === 'requirement' ? approve(row, clause) : undefined;
    const priorities = ordersByClause.get(semantics.id) ?? [];
    return {
      ...clause, ref: evidenceRef(semantics.id), kind: semantics.kind, scope: semantics.scope,
      support: semantics.support && mapSupport(semantics.support, evidenceRef), slotLimits: semantics.slotLimits,
      label: clause.label ?? clause.id, text: original(clause),
      applies_to: unchanged && scope.declared !== undefined ? scope.declared : semantics.use,
      controls: semantics.controls, stateless: row.stateless, event: semantics.event, when: semantics.when,
      stage: semantics.stage, time_basis: semantics.time_basis, zone: semantics.zone, within: semantics.within,
      modality: semantics.modality, structured: semantics.structured || undefined,
      limitations: semantics.limitations?.length ? semantics.limitations : undefined,
      conditions: row.conditions, premises: premises(row, clause), approval: clause.approval ?? row.approval,
      effective: approval?.evidence ? { ...approval, evidence: approval.evidence.map(evidenceRef) } : approval,
      priorities: priorities.length ? priorities.map(order => ({ ...order, evidence: order.evidence.map(evidenceRef) })) : undefined,
      unknown: questionLimitations(openQuestions(row, clause)),
      evidence: semantics.evidence.map(evidenceRef),
    };
  }
  const projected = new Map<RecordPage, Map<Clause, ReturnType<typeof projectClause>>>();
  for (const page of catalog) {
    index.set(page.id, []);
    const target = byId.get(page.id)!;
    const users = [...usersByTarget.get(page.id) ?? []];
    const involved = new Set([page.id, ...users.map(row => row.id)]);
    const scenarios = objectType(target.type) ? target.scenarios ?? [] : [];
    for (const scenario of scenarios) if ([scenario.uses].flat().includes(page.id)) involved.add(scenario.id);
    const direct = directByPage.get(page.id)!;
    const candidates = new Set(direct);
    for (const id of involved) for (const row of byUse.get(id) ?? []) candidates.add(row);
    const related = [...candidates].sort((a, b) => positions.get(a)! - positions.get(b)!)
      .map(row => ({ row, claims: (row.claims ?? []).filter(clause => direct.has(row) ||
        scopes.get(row)!.get(clause)!.targets.some(id => involved.has(id))) }));
    const clauses = related.flatMap(({ row, claims }) => {
      let prepared = projected.get(row);
      if (!prepared) {
        prepared = new Map();
        projected.set(row, prepared);
      }
      return claims.map(clause => {
        let value = prepared.get(clause);
        if (!value) {
          value = projectClause(row, clause);
          prepared.set(clause, value);
        }
        return value;
      });
    });
    const text = [recordBody(target, true), ...(version ? ['正式版本 ' + version] : []),
      ...users.map(row => '使用者 ' + row.name + ' (' + row.id + ')'),
      ...related.filter(({ row }) => row.id !== target.id).map(({ row, claims }) => recordBody(row, true, claims))].join('\n');
    const usage = [
      ...[target, ...users].filter(row => objectType(row.type)).flatMap(row => (row.links ?? []).filter(link => link.rel === 'uses').map(link => ({
        use: row.id, name: row.name, capability: link.to, scope: link.scope,
        evidence: (link.evidence ?? []).map(id => version ? version + '/' + id : id),
      }))),
      ...scenarios.flatMap(item => [item.uses].flat().map(capability => ({
        use: item.id, name: item.name, capability,
        evidence: (item.evidence ?? []).map(id => version ? version + '/' + id : id),
      }))),
    ];
    const table = { page: page.id, count: clauses.length, clauses, usage };
    const document = text + '\n\n```kb-clauses\n' + JSON.stringify(table, null, 2) + '\n```\n';
    pages.push({ id: page.id, text: document, digest: digest(document), table });
  }
  for (const page of pages) {
    const record = byId.get(page.id)!;
    if (record.key) index.set(record.id + '.key', []);
    for (const field of record.fields ?? []) index.set(record.id + '.' + field.name, []);
  }
  for (const page of pages) {
    for (const clause of page.table.clauses) {
      for (const id of new Set([...clause.depends_on ?? [], ...effectReferences(clause.effect).filter(id => owner(id))])) {
        const ref = version ? clause.ref.slice(version.length + 1) : clause.ref;
        for (const key of new Set([id, owner(id) ?? id])) {
          const entries = index.get(key) ?? [];
          const known = entries.find(entry => entry.clause === ref);
          if (known && !known.pages.includes(page.id)) known.pages.push(page.id);
          else if (!known) entries.push({ clause: ref, label: clause.label, pages: [page.id] });
          index.set(key, entries);
        }
      }
    }
  }
  return { version, catalog, pages, index: [...index].map(([key, used_by]) => ({ key, used_by })) };
}
