import type { AuthoringContext, WriteDraft, WriteDraftQuery } from '../../ports/authoring.mjs';
import { canonical } from '../../shared/values.mjs';
import { normalizeEffect } from '../../knowledge/model/semantics.mjs';
import type { Row } from '../../knowledge/inventory.mjs';
import { selections, short, type Selected } from './authoring-references.mjs';
import { conditionText } from './authoring-observations.mjs';
import { sampleContrast, sourceContrast } from './authoring-source-contrast.mjs';

type Exit = Selected & { row: Row };

export function draftOptions(context: AuthoringContext, query: WriteDraftQuery = {}, available = selections(context)) {
  const choices = new Map<string, { view: WriteDraft['options'][number]; seed?: Selected; members: Exit[] }>();
  const exits = available.filter((entry): entry is Exit => entry.row?.kind === 'exit' &&
    !!entry.row.observedEffect && !!entry.row.exitWhen);
  const groups = Map.groupBy(exits, exit => canonical([exit.history?.task.item, exit.row.on, exit.row.event, exit.row.scope]));
  const rules = Map.groupBy(available.filter(entry => entry.branch && entry.rule), entry =>
    canonical([entry.history?.task.item, entry.rule?.detail.controls, entry.branch?.event, entry.rule?.scope]));
  function include(members: Exit[], predicate: NonNullable<Row['observedEffect']>, seed?: Selected) {
    const first = members[0]!;
    const item = first.view.item!;
    const target = first.row.on!;
    const event = first.row.event!;
    const scope = first.row.scope!;
    const { branch, rule } = seed ?? {};
    const effect = canonical(normalizeEffect(predicate));
    const read = members.map(({ view, row }) => ({ ref: view.ref, when: row.exitWhen!, effect: row.observedEffect!,
      basis: row.evidence, state: row.exitState }));
    const variants = [...Map.groupBy(read, member => canonical(normalizeEffect(member.effect))).values()]
      .map(members => ({ effect: members[0]!.effect, members: members.map(member => member.ref) }));
    const limits: string[] = [];
    if (!rule) limits.push('请选择真正使用此规则的场景，再确认规则名称及阶段依据');
    if (members.some(member => !member.row.exitState?.length) && !rule?.detail.stateless && !available.some(entry => entry.history?.task.item === item &&
        entry.row?.owner === target && entry.row.stateless && (!entry.row.forEvent || entry.row.forEvent === event))) {
      limits.push('规则涉及的原状态范围仍需逐出口核实');
    }
    if (branch?.premises?.length || branch?.depends_on?.length || branch?.order) {
      limits.push('原分支含独立前提、依赖或顺序，其他出口请直接编写核对');
    }
    if (branch?.stage) {
      for (const member of members) if (!branch.stageEvidence?.some(id => member.row.evidence.includes(id))) {
        limits.push(member.view.ref + ' 尚未独立核对同一阶段');
      }
    }
    const point = [context.revision, item, target, rule?.subject, rule?.detail.applies_to, rule?.kind, scope,
      event, branch?.stage, branch?.state, branch?.premises, branch?.depends_on, branch?.order, effect];
    const ref = short('draft', [point, [...read].sort((a, b) => a.ref.localeCompare(b.ref)), limits]);
    if (choices.has(ref)) return;
    choices.set(ref, { seed, members, view: { ref, item, name: rule?.subject ?? event, target, use: rule?.detail.applies_to,
      event, stage: branch?.stage, scope, kind: rule?.kind ?? 'observation', state: branch?.state,
      premises: branch?.premises, dependsOn: branch?.depends_on, order: branch?.order,
      predicate, denominator: read.length, members: read, variants,
      counterexample: read.find(member => canonical(normalizeEffect(member.effect)) !== effect), limits } });
  }
  for (const [key, members] of groups) {
    const first = members[0]!;
    if (query.item && query.item !== first.view.item || query.event && query.event !== first.row.event ||
        query.target && query.target !== first.row.on) continue;
    const seeds = rules.get(key)?.filter(seed => members.some(member => member.row.id === seed.branch?.exit)) ?? [];
    for (const seed of seeds) include(members, seed.branch!.effect, seed);
    for (const member of members) if (!seeds.some(seed =>
      canonical(normalizeEffect(seed.branch!.effect)) === canonical(normalizeEffect(member.row.observedEffect)))) {
      include(members, member.row.observedEffect!);
    }
  }
  return choices;
}

export function openWriteDraft(context: AuthoringContext, query?: WriteDraftQuery): WriteDraft {
  const available = selections(context);
  const observations = available.flatMap(entry => {
    const { row, history } = entry;
    if (!row || !history || row.kind !== 'exit' && row.kind !== 'event' ||
        query?.item && query.item !== history.task.item || query?.target && query.target !== row.on) return [];
    const event = row.event ?? row.entry ?? row.name;
    if (!event || query?.event && query.event !== event) return [];
    const guards = new Map(history.task.scan?.facts.filter(fact => fact.op === 'guard').map(fact => [fact.id, fact.test]));
    const conditions = row.exitWhen ? Object.entries(row.exitWhen).map(([name, value]) => name + ' = ' + [value].flat().map(conditionText).join('、')) :
      row.when?.flatMap(([id, yes]) => guards.get(id) ? [(yes ? '' : '非 ') + guards.get(id)] : []) ?? [];
    const effects = row.effects;
    const clipped = row.clause !== undefined && (row.returns?.length ?? 0) > 240;
    return [{ ref: entry.view.ref, item: history.task.item, event, conditions, basis: row.evidence,
      original: row.clause !== undefined ? row.returns?.slice(0, 240) : row.returns,
      ...(clipped ? { excerpt: true as const } : {}),
      effect: row.observedEffect ?? (effects && row.returns ? { returns: row.returns, sends: effects.sends } : undefined),
      actions: row.did,
      pending: row.observedEffect ? undefined : '先核业务对象、条件和值域，再从该原位登记可算出口',
    }];
  });
  const contrast = sourceContrast(context, query).details.map(row => sampleContrast(row, 8));
  return { at: context.revision, observations, ...(contrast.length ? { sourceContrast: contrast } : {}),
    options: [...draftOptions(context, query, available).values()].map(option => option.view) };
}
