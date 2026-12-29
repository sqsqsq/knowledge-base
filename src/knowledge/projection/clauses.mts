import type { Clause, RecordPage } from '../records.mjs';
import { all, conditionKeys, date, normalizeEffect, object, period, unique, type Approval, type Limit, type Predicate, type Priority, type Support } from '../model/semantics.mjs';
import { supported } from '../judgment/conditions.mjs';
import { needsResultSupport, type RuleInput } from '../judgment/decide.mjs';
import { mapSupport, names, validSlots, validSupport } from '../model/result-support.mjs';
import { objectType } from '../model/vocabulary.mjs';

const list = (values: unknown): string[] => typeof values === 'string' && values.trim() ? [values] :
  Array.isArray(values) && values.every(value => typeof value === 'string' && value.trim()) ? values : [];

export function semanticClause<T extends { ref: string; evidence: string[]; support?: Support; effective?: Approval; priorities?: Priority[] }>(
    row: T, stable: (ref: string) => string) {
  return { ...row, ref: stable(row.ref), evidence: row.evidence.map(stable),
    ...(row.support ? { support: mapSupport(row.support, stable) } : {}),
    ...(row.effective?.evidence ? { effective: { ...row.effective, evidence: row.effective.evidence.map(stable) } } : {}),
    ...(row.priorities?.length ? { priorities: row.priorities.map(edge => ({ ...edge, evidence: edge.evidence.map(stable) })) } : {}),
  };
}

export function decisionEvidence(row: { effective?: Approval; priorities?: Priority[] }) {
  return unique([...row.effective?.evidence ?? [], ...(row.priorities ?? []).flatMap(edge => edge.evidence)]);
}

export const axes = (value: unknown) => [...conditionKeys(value), ...structuredUses(value)];
export const structuredUses = (value: unknown): string[] => {
  if (!object(value)) return [];
  return Object.entries(value).flatMap(([key, item]) => key === 'all' || key === 'any' ?
    Array.isArray(item) ? item.flatMap(structuredUses) : [] : key === 'not' ? structuredUses(item) : key === 'use' ?
      [item].flat().filter((id): id is string => typeof id === 'string') : []);
};

/** What a clause turns on: its condition keys, uses, dependencies and premises. */
export const clauseKeys = (record: RecordPage, clause: Clause) => unique([...axes(record.within), ...axes(record.when),
  ...axes(clause.within), ...axes(clause.when), ...clause.depends_on ?? [], ...clause.premises ?? []]);

export const namesClause = (record: RecordPage, clause: Clause, id: string) =>
  id === clause.id || id === record.id + '/' + clause.id || id === claimKey(record, clause);

function limitTargets(record: RecordPage, affects: unknown) {
  return names(affects) ? affects.map(id => (record.claims ?? []).find(clause => namesClause(record, clause, id))) : [];
}

/** The open questions of a record that bear on one clause. */
export function openQuestions(record: RecordPage, clause: Clause) {
  const keys = clauseKeys(record, clause);
  return (record.unknown ?? []).filter(item => {
    if (typeof item === 'string') return true;
    if (item.slots !== undefined) {
      const targets = limitTargets(record, item.affects);
      return !targets.length || targets.includes(undefined) || targets.includes(clause);
    }
    return (item.affects ?? []).some(id => namesClause(record, clause, id) || keys.includes(id));
  });
}

export const questionLimitations = (issues: NonNullable<RecordPage['unknown']>) =>
  issues.map(item => typeof item === 'string' ? item : item.text);

export function questionSlots(record: RecordPage, item: string | Limit): string[] | undefined {
  if (typeof item === 'string' || item.slots === undefined) return;
  const effects = limitTargets(record, item.affects).map(clause =>
    clause && normalizeEffect(clause.effect, record.format !== 'kb.record/2'));
  return validSlots(item.slots, effects) ? unique(item.slots) : undefined;
}

function ruleQuestions(record: RecordPage, clause: Clause) {
  const whole: string[] = [];
  const local = new Map<string, string[]>();
  for (const item of openQuestions(record, clause)) {
    const text = typeof item === 'string' ? item : item.text;
    const slots = questionSlots(record, item);
    if (!slots) whole.push(text);
    else for (const slot of slots) local.set(slot, unique([...local.get(slot) ?? [], text]));
  }
  return { whole, local: local.size ? Object.fromEntries(local) : undefined };
}

type ExpandUses = (ids: string[]) => string[];
const identity: ExpandUses = ids => ids;

function intersectUses(scopes: string[][]) {
  return scopes[0] ? unique(scopes[0].filter(id => scopes.every(scope => scope.includes(id)))) : undefined;
}

function mapUse(predicate: Predicate | undefined, expand: ExpandUses): Predicate | undefined {
  if (!object(predicate)) return predicate;
  return Object.fromEntries(Object.entries(predicate).map(([key, value]) => {
    if (key === 'all' || key === 'any') return [key, Array.isArray(value) ?
      value.map(item => mapUse(item as Predicate, expand)) : value];
    if (key === 'not') return [key, mapUse(value as Predicate, expand)];
    if (key === 'use' && list(value).length) return [key, expand(list(value))];
    return [key, value];
  })) as Predicate;
}

export function clauseUse(record: RecordPage, clause: Clause, expand: ExpandUses = identity) {
  const raw = clause.applies_to === undefined ? record.applies_to : clause.applies_to;
  const within = [record.within?.use, clause.within?.use].filter(value => value !== undefined &&
    (typeof value === 'string' || Array.isArray(value)));
  const ambiguous = clause.useUnresolved === true || clause.applies_to === undefined && !within.length &&
    record.format !== 'kb.record/2' && list(raw).length > 1 && (record.claims?.length ?? 0) > 1;
  const scopes = [raw, ...within].filter(value => value !== undefined).map(value => expand(list(value)));
  const uses = ambiguous ? undefined : intersectUses(scopes);
  const targets = raw === undefined ? intersectUses(within.map(list)) ?? [] : list(raw);
  return { uses: uses ?? [], constrained: uses !== undefined, ambiguous, declared: raw, targets };
}

export function declaredPrecedence(row: RecordPage) {
  return Array.isArray(row.precedence) ? row.precedence.filter(edge =>
    edge && typeof edge.id === 'string' && edge.id.trim() && typeof edge.over === 'string' &&
    Array.isArray(edge.under) && list(edge.under).length && Array.isArray(edge.slots) && list(edge.slots).length &&
    Array.isArray(edge.evidence) && list(edge.evidence).length) : [];
}

export const claimKey = (record: RecordPage, claim: Clause) =>
  record.id + '/' + claim.id + (claim.rev !== undefined ? '@' + claim.rev : '');

export function approvals(records: RecordPage[], expand: ExpandUses = usesFor(records)) {
  const registry = new Map(records.map(row => [row.id, row]));
  const proofs = (refs: string[]) => refs.length > 0 && refs.every(id => registry.get(id)?.type === 'Evidence');
  const authorized = (id?: string | null) => {
    const record = id && registry.get(id);
    return record && record.type === 'Decision' && record.status === 'approved' && record.authority &&
      date(record.from) && (record.until === undefined || record.until === 'open' ||
        date(record.until) && record.from < record.until) && proofs(record.evidence)
      ? record : undefined;
  };
  function approve(page: RecordPage, claim: Clause): Approval | undefined {
    const declaration = claim.approval ?? page.approval;
    const approved = authorized(declaration?.authority);
    const scope = claim.scope ?? page.scope;
    const from = claim.valid?.from ?? claim.from ?? declaration?.from;
    const clauseEnd = claim.valid && Object.hasOwn(claim.valid, 'until') ? claim.valid.until :
      Object.hasOwn(claim, 'until') ? claim.until : declaration?.until;
    const structured = page.format === 'kb.record/2';
    const approvedEnd = approved?.until === 'open' ? undefined : approved?.until;
    const until = clauseEnd === 'open' ? undefined : clauseEnd;
    if (!approved || !scope || approved.scope !== scope || declaration?.scope !== scope || !date(from) ||
        declaration.from !== undefined && !date(declaration.from) ||
        !structured && (approved.from! > from || approvedEnd && (!until || approvedEnd < until)) ||
        until != null && (!date(until) || until <= from) ||
        declaration.until != null && declaration.until !== 'open' &&
          (!date(declaration.until) || date(declaration.from) && declaration.until <= declaration.from) ||
        (claim.support === undefined ? !proofs(claim.evidence ?? []) :
          !validSupport(claim.support, Object.keys(normalizeEffect(claim.effect, !structured) ?? {}), claim.evidence ?? [])) ||
        typeof claim.when === 'string' || (!claim.state?.length && !page.stateless && !claim.within?.state && !page.within?.state)) return;
    const requestedSpan = period({ from, until }, declaration);
    const span = requestedSpan && period(requestedSpan, approved);
    if (!span) return;
    const ref = claimKey(page, claim);
    if (structured && (!Number.isSafeInteger(claim.rev) || !list(approved.authorizes).includes(ref)) ||
        declaration?.claims && !list(declaration.claims).includes(ref)) return;
    const uses = intersectUses([approved.applies_to, declaration.uses]
      .filter(value => value !== undefined).map(value => expand(list(value))));
    const requested = declaration?.slots === undefined ? undefined : list(declaration.slots);
    const slots = approved.slots === undefined ? requested : list(approved.slots).filter(slot => !requested || requested.includes(slot));
    const unknownEnd = clauseEnd === null || declaration.until === null ||
      structured && [clauseEnd, declaration.until, approved.until].every(end => end === undefined);
    return { authority: approved.id, scope, from: span.from, until: unknownEnd ? null : span.until, uses, slots,
      ...(declaration.when || approved.when ? { when: all(mapUse(declaration.when, expand), mapUse(approved.when, expand)) } : {}),
      ...(structured || uses || slots || approved.when ? { evidence: approved.evidence } : {}) };
  }
  return { authorized, approve, registry };
}

export function ruleInput(record: RecordPage, clause: Clause, effective?: Approval, expand: ExpandUses = identity): RuleInput {
  const { uses, constrained, ambiguous } = clauseUse(record, clause, expand);
  const structured = record.format === 'kb.record/2';
  const limits = ambiguous ? ['旧页未分别登记条款的适用用途'] : [];
  const within = record.within || clause.within ? all(mapUse(record.within, expand), mapUse(clause.within, expand)) : undefined;
  if (structured && (!clause.when || typeof clause.when !== 'object' || !Object.keys(clause.when).length ||
      !record.controls || !(clause.event ?? record.event) ||
      !(clause.stage ?? record.stage) || !(clause.time_basis ?? record.time_basis) || !(clause.zone ?? record.zone))) {
    limits.push('结构化作用点、条件或时间口径不完整');
  }
  const kind = clause.kind ?? record.kind;
  if (structured && kind === 'requirement' && !date(clause.valid?.from ?? clause.from)) {
    limits.push('缺少条款生效起点');
  }
  if (structured && (!['requirement', 'implementation', 'observation', 'proposal'].includes(kind ?? '') ||
      !['must', 'must_not', 'may'].includes(clause.modality ?? record.modality ?? 'must'))) {
    limits.push('未登记的主张性质或约束强度');
  }
  if (kind === 'requirement' && record.type !== 'BusinessRule' || record.controls &&
      !['BusinessRule', 'Observation'].includes(record.type) && !objectType(record.type)) {
    limits.push('未核实记录类型的规则语义');
  }
  const { whole, local } = ruleQuestions(record, clause);
  let support: Support | undefined;
  if (clause.support !== undefined) {
    const slots = Object.keys(normalizeEffect(clause.effect, !structured) ?? {});
    if (validSupport(clause.support, slots, clause.evidence ?? [])) support = mapSupport(clause.support, ref => ref);
    else limits.push('分项依据结构无法核实');
  }
  return {
    id: record.id + '/' + clause.id, controls: record.controls, scope: clause.scope ?? record.scope ?? '',
    event: clause.event ?? record.event, stage: clause.stage ?? record.stage, zone: clause.zone ?? record.zone,
    time_basis: clause.time_basis ?? record.time_basis, state: clause.state,
    when: typeof clause.when === 'string' ? clause.when : mapUse(clause.when, expand), within,
    use: constrained ? uses : undefined, kind: kind ?? 'unknown', modality: clause.modality ?? record.modality, effect: clause.effect,
    evidence: clause.evidence ?? [], effective, structured,
    ...(clause.from !== undefined || clause.until !== undefined ? { from: clause.from, until: clause.until } : {}),
    ...clause.valid, limitations: unique([...limits, ...whole, ...(support || local ? [needsResultSupport] : [])]),
    ...(support ? { support } : {}), ...(local ? { slotLimits: local } : {}),
  };
}

export function usesFor(records: RecordPage[]) {
  const byId = new Map<string, string[]>();
  for (const page of records) {
    if (!objectType(page.type)) continue;
    for (const link of page.links ?? []) if (link.rel === 'uses') {
      byId.set(link.to, unique([...byId.get(link.to) ?? [], page.id]));
    }
    for (const entry of page.scenarios ?? []) for (const capability of list(entry.uses)) {
      byId.set(capability, unique([...byId.get(capability) ?? [], entry.id]));
    }
  }
  return (uses: string[] = []) => unique(uses.flatMap(id => [id, ...byId.get(id) ?? []]));
}

export function precedence(records: RecordPage[], expand: ExpandUses = usesFor(records)) {
  const { authorized, registry } = approvals(records, expand);
  const claims = new Map<string, string>();
  for (const row of records) for (const claim of row.claims ?? []) {
    claims.set(claimKey(row, claim), row.id + '/' + claim.id);
  }
  const result: Priority[] = [];
  function append(record: RecordPage, id: string, over: string, under: string[], slots: string[] | undefined,
      when: Predicate | undefined, evidence: string[], authority?: string) {
    const refs = under.map(ref => claims.get(ref) ?? claims.get(record.id + '/' + ref));
    const winner = claims.get(over) ?? claims.get(record.id + '/' + over);
    if (!winner || !refs.length || refs.some(ref => !ref)) return;
    const decision = authorized(authority ?? record.id);
    const span = period(record, decision ?? {});
    const scoped = record.id !== id;
    const addressed = scoped ? list(decision?.authorizes).includes(id) : true;
    const dateFrom = span?.from ?? decision?.from ?? record.from;
    const dateUntil = span?.until ?? decision?.until ?? record.until;
    const proofs = unique([...evidence, ...decision?.evidence ?? []]);
    const rawUse = decision?.applies_to ?? (scoped ? undefined : record.applies_to);
    const use = rawUse === undefined ? undefined : expand(list(rawUse));
    const missingEvidence = proofs.some(ref => registry.get(ref)?.type !== 'Evidence');
    const allowedSlots = decision?.slots === undefined ? slots : list(decision.slots).filter(slot => !slots || slots.includes(slot));
    result.push({ id, over: winner, under: unique(refs as string[]), authority: decision?.authority,
      scope: decision?.scope ?? record.scope, from: dateFrom, until: dateUntil,
      when: decision?.when && decision !== record ? all(mapUse(when, expand), mapUse(decision.when, expand)) : mapUse(when, expand),
      slots: allowedSlots, evidence: proofs,
      scoped: scoped || undefined,
      missingEvidence: missingEvidence || undefined,
      use, verified: !!(decision && span && addressed && when && supported(when) &&
        proofs.length && !missingEvidence) });
  }
  for (const row of records) {
    if (row.type === 'Decision' && row.over && row.under) {
      append(row, row.id, row.over, list(row.under), row.slots, row.when, row.evidence);
    }
    for (const rule of declaredPrecedence(row)) {
      append(row, row.id + '/' + rule.id + (rule.rev ? '@' + rule.rev : ''), rule.over, rule.under, rule.slots,
        rule.when === 'intersection' ? { always: true } : rule.when, rule.evidence, rule.authority);
    }
  }
  return result;
}
