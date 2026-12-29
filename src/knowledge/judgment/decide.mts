import { active, all, condition, differentUnits, incompatible, normalizeEffect, object, period, unique, unresolvedPermission,
  type Approval, type Inputs, type Modality, type Point, type Predicate, type Priority, type Support, type Window } from '../model/semantics.mjs';
import { evaluate, intersect } from './conditions.mjs';
import { names, supportGroups, supportRefs, validSupport } from '../model/result-support.mjs';

export type RuleInput = Point & Window & {
  id: string; kind: string; scope: string; effect?: unknown; modality?: Modality; effective?: Approval;
  evidence: string[]; limitations?: string[]; structured?: boolean;
  support?: Support; slotLimits?: Record<string, string[]>;
};
export type Context = { at?: string; values?: Inputs; coverage?: 'complete' | 'limited';
  hasEvidence?: (ref: string) => boolean; completePoint?: boolean };
type Finding = {
  rule: RuleInput; state: 'hit' | 'excluded' | 'unknown'; missing: string[]; different: string[];
  slots: Record<string, unknown>; authorized: string[];
  pendingSlots?: Record<string, string[]>;
};

// Older readers recognize a whole-rule limit, even if they ignore the new fields.
export const needsResultSupport = '当前读端须核对分项依据及限制';
export const ruleLimitations = (rule: RuleInput) => (rule.limitations ?? []).filter(text =>
  text !== needsResultSupport || rule.support === undefined && rule.slotLimits === undefined);

function resultSupport(rule: RuleInput, slots: Record<string, unknown>, hasEvidence?: Context['hasEvidence']) {
  const available = (ref: string) => rule.evidence.includes(ref) && (!hasEvidence || hasEvidence(ref));
  const bySlot = new Map<string, string[]>();
  const common: string[] = [];
  const pending: [string, string[]][] = [];
  const support = rule.support;
  const scoped = rule.slotLimits;
  if (support !== undefined) {
    const declared = new Set(validSupport(support, Object.keys(slots)) ? supportRefs(support) : []);
    if (!declared.size || rule.evidence.some(ref => !declared.has(ref))) {
      common.push('分项依据结构无法核实');
      return { common, pending, bySlot };
    }
  }
  if (scoped !== undefined && (!object(scoped) || !Object.keys(scoped).length ||
      Object.entries(scoped).some(([slot, limits]) => !Object.hasOwn(slots, slot) || !names(limits)))) {
    common.push('分项限制范围无法核实');
    return { common, pending, bySlot };
  }
  const shared = support?.shared?.find(group => group.every(available));
  if (support?.shared && !shared) common.push('共同依据未取得');
  for (const slot of Object.keys(slots)) {
    const restrictions = scoped && Object.hasOwn(scoped, slot) ? [...scoped[slot]!] : [];
    const own = support && supportGroups(support, slot).local.find(group => group.every(available));
    if (support && !own) restrictions.push('本结果依据未取得');
    if (restrictions.length) pending.push([slot, unique(restrictions)]);
    if (support) bySlot.set(slot, unique([...shared ?? [], ...own ?? []]));
  }
  return { common, pending, bySlot };
}
type Pair = { ids: [string, string]; slots: string[]; why?: 'conditions' | 'comparability' | 'legacy_text' };
type Witness = Pair & Window & { values: ReturnType<typeof intersect>['examples'][number] };
type Outcome = { id: string; slot: string; value: unknown; modality: Modality; evidence: string[] };

const orderContains = (edge: Priority, id: string) => [edge.under].flat().includes(id);
const useCondition = (uses?: string[]): Predicate | undefined =>
  uses ? uses.length ? { use: uses } : { not: { always: true } } : undefined;
const pointCondition = (edge: Priority): Predicate => all(edge.when, useCondition(edge.use));

export function separate(a: Point, b: Point) {
  return (['controls', 'event', 'stage', 'time_basis', 'zone'] as const).some(key => a[key] && b[key] && a[key] !== b[key]);
}

const sameScope = (a: RuleInput, b: RuleInput) => a.scope === b.scope || a.structured && b.structured;
const edgeScope = (edge: Priority, a: RuleInput, b: RuleInput) =>
  edge.scope === a.scope && edge.scope === b.scope || edge.scoped && a.structured && b.structured;

export function overlap(a: RuleInput, b: RuleInput) {
  if (a.kind !== b.kind || !sameScope(a, b) || separate(a, b) || !period(a, b)) return 'no';
  const left = condition(a);
  const right = condition(b);
  return left && right ? intersect(all(left, right)).state : 'unknown';
}

function ambiguousLegacyOutcome(a: RuleInput, b: RuleInput, slot: string) {
  const separator = a.id.indexOf('/');
  return slot === 'outcome' && !a.structured && !b.structured && a.id !== b.id &&
    typeof a.effect === 'string' && typeof b.effect === 'string' && a.effect !== b.effect &&
    !!a.effective?.authority && a.effective.authority === b.effective?.authority &&
    !a.effective.slots && !b.effective?.slots && separator > 0 && b.id.startsWith(a.id.slice(0, separator + 1));
}

export function differentEffects(a: RuleInput, b: RuleInput) {
  const left = normalizeEffect(a.effect, !a.structured);
  const right = normalizeEffect(b.effect, !b.structured);
  if (!left || !right) return undefined;
  return incompatible(left, right, a.modality, b.modality).filter(slot => !ambiguousLegacyOutcome(a, b, slot));
}

export function evaluateRule(rule: RuleInput, context: Context, withUse = true) {
  const values = context.values ?? {};
  const { state, missing, different } = evaluate(condition(rule, withUse), values);
  const gaps = [...missing, ...ruleLimitations(rule)];
  const exclusions = [...different];
  const time = active(rule, context.at);
  if (time === false) exclusions.push('生效时间');
  if (time === null) gaps.push('生效时间');
  if (rule.kind === 'proposal') gaps.push('未核准的材料');
  const slots = normalizeEffect(rule.effect, !rule.structured) ?? {};
  const support = resultSupport(rule, slots, context.hasEvidence);
  gaps.push(...support.common);
  if (rule.structured && !Object.keys(slots).length) gaps.push('结果项未能核实');
  let authorized = Object.keys(slots);
  if (rule.kind === 'requirement') {
    const approval = rule.effective;
    if (!approval?.authority || approval.scope !== rule.scope) {
      gaps.push('批准依据');
      authorized = [];
    } else {
      if (context.hasEvidence && approval.evidence?.some(ref => !context.hasEvidence!(ref))) gaps.push('批准依据未取得');
      const term = active(approval, context.at);
      if (term === false) exclusions.push('批准期限');
      if (term === null) gaps.push('批准期限');
      const approved = evaluate(all(approval.when, useCondition(approval.uses)), values);
      if (approved.state === 'no') exclusions.push('批准适用范围');
      if (approved.state === 'unknown') gaps.push('批准适用范围');
      if (approval.slots) authorized = authorized.filter(slot => approval.slots!.includes(slot));
      if (!authorized.length) gaps.push('结果项缺少批准');
    }
  }
  const finding: Finding = { rule, state: state === 'no' || exclusions.length ? 'excluded' : gaps.length ? 'unknown' : 'hit',
    missing: unique(gaps), different: unique(exclusions), slots, authorized,
    ...(support.pending.length ? { pendingSlots: Object.fromEntries(support.pending) } : {}) };
  return { finding, evidence: support.bySlot };
}

export function applicability(rule: RuleInput, context: Context, withUse = true) {
  return evaluateRule(rule, context, withUse).finding;
}

function available(row: Finding, slot: string) {
  return row.state === 'hit' && !Object.hasOwn(row.pendingSlots ?? {}, slot);
}

function connectedCycle(ids: Set<string>, orders: [string, string][]) {
  const byParent = new Map<string, string[]>();
  const incoming = new Map([...ids].map(id => [id, 0]));
  for (const [over, under] of orders) {
    byParent.set(over, [...byParent.get(over) ?? [], under]);
    incoming.set(under, incoming.get(under)! + 1);
  }
  const ready = [...ids].filter(id => incoming.get(id) === 0);
  for (const over of ready) for (const under of byParent.get(over) ?? []) {
    const count = incoming.get(under)! - 1;
    incoming.set(under, count);
    if (!count) ready.push(under);
  }
  return new Set([...ids].filter(id => incoming.get(id)! > 0));
}

function coversUnknown(option: Finding, winners: Finding[], slot: string, priorities: Priority[],
    context: Context, withUse: boolean) {
  if (context.coverage === 'limited' || ruleLimitations(option.rule).length || !option.missing.length ||
      Object.hasOwn(option.pendingSlots ?? {}, slot)) return false;
  const predicate = condition(option.rule, withUse);
  const known = context.values ?? {};
  const unknown = evaluate(predicate, known).missing;
  if (!predicate || unknown.includes('条件结构') || option.missing.some(gap => !unknown.includes(gap))) return false;
  return winners.some(winner => {
    if (overlap(winner.rule, option.rule) !== 'yes') return false;
    const relevant = priorities.filter(edge => (!edge.slots || edge.slots.includes(slot)) &&
      edgeScope(edge, winner.rule, option.rule));
    const dominates = relevant.some(edge => edge.over === winner.rule.id && orderContains(edge, option.rule.id) &&
      edge.verified && !edge.missingEvidence && active(edge, context.at) === true &&
      evaluate(pointCondition(edge), known).state === 'yes');
    const reverse = relevant.some(edge => edge.over === option.rule.id && orderContains(edge, winner.rule.id) &&
      (edge.verified || edge.missingEvidence) && active(edge, context.at) !== false &&
      evaluate(pointCondition(edge), known).state !== 'no');
    return dominates && !reverse;
  });
}

export function decide(rows: RuleInput[], priorities: Priority[], context: Context, withUse = true) {
  const checked = rows.map(rule => evaluateRule(rule, context, withUse));
  const findings = checked.map(row => row.finding);
  const evidence = new Map(checked.map(({ finding, evidence }) => [finding, evidence]));
  const requirements = findings.filter(row => row.rule.kind === 'requirement' && row.state !== 'excluded' &&
    row.rule.effective?.authority && row.authorized.length);
  const byRule = new Map(requirements.map(row => [row.rule.id, row]));
  const orders = new Map<string, [string, string][]>();
  const disputes: Pair[] = [];
  const undecided: Pair[] = [];
  const cycles: { ids: string[]; slot: string }[] = [];
  const covered: { id: string; slot: string }[] = [];
  const values: Outcome[] = [];
  const valuesFor = context.values ?? {};
  if (requirements.length > 512) return { findings, values, disputes, undecided, cycles, covered, limited: true };
  for (const edge of priorities) for (const under of [edge.under].flat()) {
    const over = byRule.get(edge.over);
    const below = byRule.get(under);
    if (!over || !below || !edgeScope(edge, over.rule, below.rule) ||
        edge.over !== under && separate(over.rule, below.rule)) continue;
    const match = evaluate(pointCondition(edge), valuesFor);
    const time = active(edge, context.at);
    if (match.state === 'no' || time === false) continue;
    const slots = over.authorized.filter(slot => below.authorized.includes(slot) &&
      available(over, slot) && available(below, slot) && (!edge.slots || edge.slots.includes(slot)));
    if (!slots.length) continue;
    if (!edge.verified || time !== true || match.state !== 'yes') {
      if (context.coverage === 'limited' || edge.verified || edge.missingEvidence) undecided.push({ ids: [edge.over, under], slots });
      continue;
    }
    for (const slot of slots) orders.set(slot, [...orders.get(slot) ?? [], [edge.over, under]]);
  }
  const usable = new Map<string, Finding[]>();
  for (const slot of unique(requirements.flatMap(row => row.authorized))) {
    const rows = requirements.filter(row => row.authorized.includes(slot) && available(row, slot));
    const edges = orders.get(slot) ?? [];
    const cycle = connectedCycle(new Set(rows.map(row => row.rule.id)), edges);
    if (cycle.size) cycles.push({ ids: unique([...cycle]), slot });
    const hidden = new Set(edges.filter(([over, under]) => !cycle.has(over) && !cycle.has(under)).map(([, under]) => under));
    for (const id of hidden) covered.push({ id, slot });
    usable.set(slot, rows.filter(row => !cycle.has(row.rule.id) && !hidden.has(row.rule.id)));
  }
  for (const [slot, rows] of usable) {
    const candidates = requirements.filter(option => option.authorized.includes(slot) && !available(option, slot));
    const remaining = candidates.filter(option => {
      if (!coversUnknown(option, rows, slot, priorities, context, withUse)) return true;
      covered.push({ id: option.rule.id, slot });
      return false;
    });
    for (const [i, left] of rows.entries()) {
      for (const right of rows.slice(i + 1)) {
        if (!sameScope(left.rule, right.rule) || separate(left.rule, right.rule)) continue;
        if (ambiguousLegacyOutcome(left.rule, right.rule, slot)) {
          undecided.push({ ids: [left.rule.id, right.rule.id], slots: [slot], why: 'legacy_text' });
          continue;
        }
        const incomparable = differentUnits(left.slots[slot], right.slots[slot]) ||
          unresolvedPermission(left.slots[slot], right.slots[slot], left.rule.modality, right.rule.modality);
        if (!incomparable && !incompatible({ [slot]: left.slots[slot] }, { [slot]: right.slots[slot] },
            left.rule.modality, right.rule.modality).length) continue;
        const pair: Pair = { ids: [left.rule.id, right.rule.id], slots: [slot], ...(incomparable ? { why: 'comparability' } : {}) };
        (context.coverage === 'limited' || incomparable ? undecided : disputes).push(pair);
      }
      for (const option of remaining) {
        if (overlap(left.rule, option.rule) === 'no') continue;
        if (ambiguousLegacyOutcome(left.rule, option.rule, slot)) {
          undecided.push({ ids: [left.rule.id, option.rule.id], slots: [slot], why: 'legacy_text' });
          continue;
        }
        const a = left.slots[slot];
        const b = option.slots[slot];
        if (differentUnits(a, b) || unresolvedPermission(a, b, left.rule.modality, option.rule.modality) ||
            incompatible({ [slot]: a }, { [slot]: b }, left.rule.modality, option.rule.modality).length) {
          undecided.push({ ids: [left.rule.id, option.rule.id], slots: [slot], why: 'conditions' });
        }
      }
      values.push({ id: left.rule.id, slot, value: left.slots[slot],
        modality: left.rule.modality ?? 'must', evidence: evidence.get(left)!.get(slot) ?? left.rule.evidence });
    }
  }
  const blocked = [...disputes, ...undecided];
  const decided = context.completePoint === false ? [] :
    values.filter(row => !blocked.some(pair => pair.ids.includes(row.id) && pair.slots.includes(row.slot)));
  return { findings, values: decided, disputes, undecided, cycles, covered, limited: false };
}

export function collisions(rows: RuleInput[], priorities: Priority[], context: Context) {
  const witnesses: Witness[] = [];
  const unresolved: string[][] = [];
  const covered: Witness[] = [];
  if (rows.length > 512) return { witnesses, unresolved, covered, limited: true };
  const evaluated = rows.map(rule => {
    const effect = normalizeEffect(rule.effect, !rule.structured);
    return { rule, effect, basis: resultSupport(rule, effect ?? {}, context.hasEvidence) };
  });
  for (const [index, { rule: a, effect: left, basis: basisA }] of evaluated.entries()) {
    for (const { rule: b, effect: right, basis: basisB } of evaluated.slice(index + 1)) {
      const incomparable = left && right ? Object.keys(left).filter(slot => Object.hasOwn(right, slot) &&
        (ambiguousLegacyOutcome(a, b, slot) || differentUnits(left[slot], right[slot]) ||
          unresolvedPermission(left[slot], right[slot], a.modality, b.modality))) : [];
      const slots = [...differentEffects(a, b) ?? [], ...incomparable].filter(slot =>
        (!a.effective?.slots || a.effective.slots.includes(slot)) && (!b.effective?.slots || b.effective.slots.includes(slot)));
      const whenA = condition(a);
      const whenB = condition(b);
      const time = period(a.effective ?? a, b.effective ?? b);
      if (!sameScope(a, b) || separate(a, b) || !time || !slots.length) continue;
      if (!whenA || !whenB || ruleLimitations(a).length || ruleLimitations(b).length || basisA.common.length || basisB.common.length ||
          a.effective?.until === null || b.effective?.until === null) {
        unresolved.push([a.id, b.id]);
        continue;
      }
      const overlap = all(whenA, whenB, a.effective?.when, b.effective?.when,
        useCondition(a.effective?.uses), useCondition(b.effective?.uses));
      const known = context.values ?? {};
      const matches = intersect(overlap, known);
      if (matches.state === 'no') continue;
      const ids: [string, string] = [a.id, b.id];
      const possible = priorities.filter(edge => edge.verified && edgeScope(edge, a, b) &&
        (edge.over === a.id && orderContains(edge, b.id) || edge.over === b.id && orderContains(edge, a.id)));
      const concrete = active(time, context.at) === true && evaluate(overlap, known).state === 'yes';
      for (const slot of slots) {
        if ([...basisA.pending, ...basisB.pending].some(([name]) => name === slot)) {
          unresolved.push(ids);
          continue;
        }
        const edges = possible.filter(edge => !edge.slots || edge.slots.includes(slot));
        if (priorities.some(edge => edge.missingEvidence && edgeScope(edge, a, b) &&
            (!edge.slots || edge.slots.includes(slot)) &&
            (edge.over === a.id && orderContains(edge, b.id) || edge.over === b.id && orderContains(edge, a.id)) &&
            (!concrete || active(edge, context.at) !== false && evaluate(pointCondition(edge), known).state !== 'no'))) {
          unresolved.push(ids);
          continue;
        }
        const over = unique(edges.map(edge => edge.over));
        const atPoint = concrete && edges.some(edge => active(edge, context.at) === true && evaluate(pointCondition(edge), known).state === 'yes');
        if (concrete && !atPoint && !incomparable.includes(slot)) {
          const values = { ...matches.examples[0], ...Object.fromEntries(Object.entries(known).map(([key, value]) => [key, [value]])) };
          witnesses.push({ ids, slots: [slot], ...time, values });
          continue;
        }
        const universal = edges.filter(edge => (!edge.from || !!time.from && edge.from <= time.from) &&
          (!edge.until || !!time.until && edge.until >= time.until));
        const rest = intersect(all(overlap, ...universal.map(edge => ({ not: pointCondition(edge) }))), known);
        if (matches.state === 'yes' && rest.state === 'no' && over.length === 1) {
          covered.push({ ids, slots: [slot], ...time, values: matches.examples[0]! });
        } else if (rest.state === 'yes' && !edges.length && !incomparable.includes(slot)) {
          witnesses.push({ ids, slots: [slot], ...time, values: rest.examples[0]! });
        } else unresolved.push(ids);
      }
    }
  }
  return { witnesses, unresolved, covered, limited: false };
}
