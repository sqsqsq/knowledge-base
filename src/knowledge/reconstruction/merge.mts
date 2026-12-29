import { canonical, canonicalDigest, digest } from '../../shared/values.mjs';
import { scanEvidence, type Scan } from './inventory.mjs';
import type { EvidenceLocation } from './model.mjs';
import { revisions, type Claim } from './revisions.mjs';
import type { Rule } from './rules.mjs';
import type { Changes, Clause, Field, Identity, Page, RecordPage, Relation } from '../records.mjs';
import { identifier, names as resolveNames } from '../identity.mjs';
import type { Condition } from './inventory.mjs';
import { differentEffects, overlap } from '../judgment/decide.mjs';
import { clauseUse, namesClause, ruleInput } from '../projection/clauses.mjs';
import { clauseId } from '../projection/formal-identity.mjs';
import { objectType, relation, vocabulary, type Vocabulary } from '../model/vocabulary.mjs';
import { dependencies } from '../ownership.mjs';
import { fieldId, fieldReferences } from '../projection/formal-identity.mjs';
import { rangePredicate, splitConditions } from '../model/numeric-conditions.mjs';
import { combineSupport, coversSupport, mapSupport, supportRefs, validSlots, validSupport } from '../model/result-support.mjs';
import { normalizeEffect, object, scalar, sortScalars, type Scalar } from '../model/semantics.mjs';

type CandidateHistory = { task: { item: string; scan?: Scan }; observations: EvidenceLocation[];
  submissions: Parameters<typeof revisions>[0] };

type ObjectData = { type: string; name: string; identity?: Identity; renamed?: true; aliases?: string[] };
type FieldData = { name: string; value: unknown; unit?: string; scope?: string; replaces?: string };
type LinkData = { rel: string; to: string; role?: string; scope?: string };

const unique = (values: string[]) => [...new Set(values)].sort();
const number = (prefix: string, data: unknown) => prefix + '.' + digest(canonical(data)).slice(0, 24);
const ordered = <T extends { id: string }>(rows: T[]) => rows.sort((a, b) => a.id.localeCompare(b.id));
export const shareableClaim = (claim: Claim) => ['implementation', 'observation', 'document', 'requirement'].includes(claim.kind);
const document = (claim: Claim) => claim.kind === 'document' || claim.kind === 'requirement';
export const nature = (claim: Claim) => ({
  kind: document(claim) ? 'observation' : claim.kind,
  status: document(claim) ? 'document_only' : undefined,
});

export function evidenceSource(id: string) {
  return number('source', id);
}

export function storedEvidence(ref: EvidenceLocation): RecordPage {
  const source = evidenceSource(ref.source);
  const location = digest(canonical([ref.path, ref.lines]));
  const key = [source, ref.version, location, ref.digest];
  return {
    id: number('evidence', key), type: 'Evidence', name: '受控来源定位', evidence: [],
    source, version: ref.version, location, digest: ref.digest,
    scope: '原文仅由获准的工作区按版本回读',
  };
}

/** A number comes from the first wording and stays through a rewrite, so it may stand for something else by now. `says` names what makes two rows the same. */
function attach<T extends { id: string; evidence: string[] }>(rows: T[], row: T, says: readonly (keyof T)[]) {
  const same = (item: T) => says.every(key => item[key] === row[key] || canonical(item[key] ?? null) === canonical(row[key] ?? null));
  const found = rows.find(item => item.id === row.id && same(item)) ?? rows.find(same);
  if (found) found.evidence = unique([...found.evidence, ...row.evidence]);
  else {
    while (rows.some(item => item.id === row.id)) row.id = number(row.id.split('.')[0]!, [row.id]);
    rows.push(row);
  }
}
const claimSays = ['text', 'scope', 'kind', 'status'] as const;
const linkSays = ['to', 'rel', 'scope', 'role', 'qualifier', 'kind', 'status'] as const;
const fieldSays = ['name', 'value', 'unit', 'scope', 'qualifier', 'kind', 'status'] as const;

function basisContext(page: RecordPage, clause: Clause) {
  const { id: _, effect: __, evidence: ___, limitations: ____, slotLimits: _____, support: ______, ...point } = ruleInput(page, clause);
  return canonical([point, clause.depends_on, clause.premises, clause.order, clause.status]);
}

function compatibleProofVersions(left: string[], right: string[], lookup: (ref: string) => RecordPage | undefined) {
  const found = (refs: string[]) => refs.map(lookup);
  const a = found(left);
  const b = found(right);
  const valid = (row: RecordPage | undefined): row is RecordPage & { source: string; version: string } =>
    row?.type === 'Evidence' && !!row.source && !!row.version;
  if (!a.every(valid) || !b.every(valid)) return false;
  const old = Map.groupBy(a, row => row.source);
  for (const [source, proofs] of Map.groupBy(b, row => row.source)) {
    const prior = old.get(source);
    if (prior && canonical(unique(prior.map(row => row.version))) !== canonical(unique(proofs.map(row => row.version)))) return false;
  }
  return true;
}

function compareRecords(before: RecordPage, after: RecordPage) {
  return canonical(before) === canonical(after);
}

export const fieldWithdrawalPending = (record: string, member: string) =>
  fieldId({ id: record }, { id: member }) + ' 仍有依赖，撤回待复核';

function competes(a: Clause, pageA: RecordPage, b: Clause, pageB = pageA) {
  const left = ruleInput(pageA, a);
  const right = ruleInput(pageB, b);
  return !!differentEffects(left, right)?.length && overlap(left, right) !== 'no';
}

function conditionValues(when: Clause['when'], name: string) {
  const value = object(when) ? when[name] : undefined;
  return scalar(value) ? [value] : Array.isArray(value) && value.every(scalar) ? value : undefined;
}

function retireCorrectedValues(record: RecordPage, before: Clause, after: Clause, declared: Map<string, Scalar[]>) {
  for (const [name, observed] of declared) {
    const axis = record.conditions?.[name];
    const prior = conditionValues(before.when, name);
    const current = conditionValues(after.when, name);
    if (!axis || !prior || !current) continue;
    axis.named = axis.named.filter(value => typeof value !== 'string' || !prior.includes(value) || observed.includes(value) ||
      !current.some(next => typeof next !== 'string' && String(next) === value && observed.includes(next)) ||
      record.claims?.some(clause => conditionValues(clause.when, name)?.includes(value) ?? true));
  }
}

function changesFor(records: Map<string, RecordPage>, baseline: Page[], result: Changes) {
  const existing = new Map(baseline.map(page => [page.record.id, page]));
  for (const after of ordered([...records.values()])) {
    const before = existing.get(after.id);
    const evidence = unique([...after.evidence, ...[...after.fields ?? [], ...after.links ?? [], ...after.claims ?? []]
      .flatMap(row => row.evidence ?? [])]);
    const delta = { id: after.id, path: before?.path ?? 'kb/' + after.id + '.md', before: before?.record, after, evidence };
    if (!before) result.added.push(delta);
    else if (compareRecords(before.record, after)) result.unchanged.push(after.id);
    else result.modified.push(delta);
  }
  const affected = new Set([...result.added, ...result.modified].map(change => change.id));
  const pages = new Map(baseline.map(page => [page.record.id, page.record]));
  for (const row of records.values()) pages.set(row.id, row);
  const reverse = new Map<string, Set<string>>();
  const fields = fieldReferences(pages.values());
  function addReader(dependency: string, page: string) {
    const users = reverse.get(dependency) ?? new Set<string>();
    users.add(page);
    reverse.set(dependency, users);
  }
  for (const page of pages.values()) {
    const direct = [...page.links?.map(link => link.to) ?? [], ...page.claims?.flatMap(row => row.depends_on ?? []) ?? [],
      ...(page.applies_to ? [page.applies_to].flat() : []), ...(page.controls ? [page.controls] : [])];
    for (const item of direct) addReader(item, page.id);
    for (const ref of dependencies(page)) for (const field of fields(page.id, ref)) addReader(field.id, page.id);
  }
  for (const { before, after } of [...result.added, ...result.modified]) {
    const previous = new Map((before?.fields ?? []).map(field => [field.id, field]));
    for (const field of after.fields ?? []) {
      if (canonical(previous.get(field.id)) === canonical(field)) continue;
      for (const user of reverse.get(fieldId(after, field)) ?? []) affected.add(user);
    }
  }
  for (const id of affected) for (const user of reverse.get(id) ?? []) affected.add(user);
  result.affected = unique([...affected]);
  result.retest = unique([...pages.values()].filter(page => affected.has(page.id))
    .flatMap(page => page.claims?.map(row => page.id + '/' + row.id) ?? []));
}

export type AcceptedReplacement = { before: string; after: string };

export function mergeCandidates(histories: CandidateHistory[], baseline: Page[], configured?: Vocabulary,
    keepReplacement?: (replacement: AcceptedReplacement) => void) {
  const dictionary = vocabulary(configured);
  const result: Changes = { added: [], modified: [], unchanged: [], excluded: [], pending: [], unknown: [],
    decisions: [], affected: [], retest: [], conflicts: [], deviations: [] };
  const records = new Map<string, RecordPage>();
  const existing = new Map(baseline.map(page => [page.record.id, page.record]));
  const objects = new Map<string, string>();
  const names = new Map<string, Set<string>>();
  const renames = new Map<string, ObjectData[]>();
  const revised = new Set<string>();
  const touched = new Map<string, { page: RecordPage; clause: Clause }[]>();
  function block(record: string, reason: 'pending' | 'conflict', member?: string) {
    (result.blocked ??= []).push({ record, member, reason });
  }
  const from = (id: string) => {
    const found = existing.get(id);
    return found && structuredClone(found);
  };
  for (const page of baseline) {
    if (page.record.identity) objects.set(canonical(page.record.identity), page.record.id);
  }
  const candidates = histories.map(history => ({
    history, candidate: revisions(history.submissions).current,
    evidence: new Map([...scanEvidence(history.task.scan, history.task.item), ...history.observations].map(ref => [ref.id, ref])),
    local: new Map<string, string>(),
  }));
  function evidence(entry: typeof candidates[number], refs: string[]) {
    const ids = [];
    for (const id of refs) {
      const ref = entry.evidence.get(id);
      if (!ref?.digest || !ref.version) continue;
      const record = storedEvidence(ref);
      records.set(record.id, record);
      ids.push(record.id);
    }
    return unique(ids);
  }
  for (const entry of candidates) {
    const { candidate, local } = entry;
    if (!candidate) continue;
    result.unknown.push(...candidate.unknown ?? []);
    result.decisions.push(...candidate.decisions ?? []);
    for (const claim of candidate.claims ?? []) {
      if (!shareableClaim(claim)) {
        result.excluded.push({ subject: claim.subject, why: claim.kind === 'proposal' ? '提案仅保留在工作区' : '性质或批准依据待核' });
        continue;
      }
      if (claim.form !== 'object') continue;
      const detail = claim.detail as ObjectData;
      if (['Evidence', 'Decision', 'BusinessRule'].includes(detail.type)) {
        result.pending.push(claim.subject + ' 无法用对象提议建立受治理记录');
        continue;
      }
      const type = objectType(detail.type, dictionary);
      if (!type) {
        result.pending.push(claim.subject + ' 的对象类型未获受管词表定义');
        continue;
      }
      const identity = detail.identity;
      if (!identity) {
        result.pending.push(claim.subject + ' 缺少稳定登记键，保留局部候选');
        continue;
      }
      const key = canonical(identity);
      const id = objects.get(key) ?? identifier(identity, baseline);
      const page = records.get(id) ?? from(id) ?? {
        id, type: type.value, name: detail.name, identity, evidence: [],
      };
      if (page.type !== type.value) {
        result.conflicts.push({ id, kind: 'identity', before: page.type, after: type.value, evidence: claim.evidence });
        block(id, 'conflict');
        continue;
      }
      if (local.has(claim.subject) && local.get(claim.subject) !== id) {
        result.conflicts.push({ kind: 'local_identity', subject: claim.subject, before: local.get(claim.subject), after: id });
        block(id, 'conflict');
        block(local.get(claim.subject)!, 'conflict');
        continue;
      }
      objects.set(key, id);
      local.set(claim.subject, id);
      const aliases = names.get(id) ?? new Set<string>([page.name, ...page.aliases ?? []]);
      aliases.add(detail.name);
      for (const name of detail.aliases ?? []) aliases.add(name);
      names.set(id, aliases);
      if (detail.renamed) renames.set(id, [...renames.get(id) ?? [], detail]);
      if (type.term) page.term ??= type.term;
      page.evidence = unique([...page.evidence, ...evidence(entry, claim.evidence)]);
      records.set(id, page);
    }
  }
  for (const [id, aliases] of names) {
    const page = records.get(id)!;
    const list = [...aliases].sort();
    const edits = renames.get(id) ?? [];
    const finals = new Set(edits.filter(row => !edits.some(other => row.name !== other.name && other.aliases?.includes(row.name)))
      .map(row => row.name));
    if (edits.length && finals.size !== 1) {
      result.conflicts.push({ kind: 'rename', id, names: edits.map(edit => edit.name) });
      block(id, 'conflict');
    }
    page.name = finals.size === 1 ? [...finals][0]! : existing.get(id)?.name ?? list[0]!;
    page.aliases = list.filter(name => name !== page.name);
  }
  for (const entry of candidates) {
    const { candidate, local } = entry;
    if (!candidate) continue;
    const stable = resolveNames(candidate, baseline);
    const lookup = (name: string) => local.get(name) ?? (existing.has(name) ? name : undefined);
    for (const row of candidate.inventory ?? []) {
      if (row.kind !== 'state' || !row.owner) continue;
      const id = lookup(row.owner);
      const record = id && (records.get(id) ?? from(id));
      if (!record) continue;
      const values = new Map((record.states ?? []).map(state => [state.id, state]));
      if (row.stateless) continue;
      for (const state of [...row.scope === undefined ? ['NONE'] : [], ...row.values ?? []]) {
        if (!values.has(state)) values.set(state, { id: state, name: state });
      }
      record.states = ordered([...values.values()]);
      record.evidence = unique([...record.evidence, ...evidence(entry, row.evidence)]);
      records.set(record.id, record);
    }
    for (const claim of candidate.claims ?? []) {
      if (!shareableClaim(claim) || claim.form === 'object') continue;
      const refs = evidence(entry, claim.evidence);
      const id = lookup(claim.subject);
      if (!id && document(claim) && (!claim.form || claim.form === 'claim')) {
        const key = number('observation', [claim.subject, claim.scope, refs]);
        const record = records.get(key) ?? from(key) ?? {
          id: key, type: 'Observation', name: claim.subject, evidence: refs, claims: [],
        };
        attach(record.claims ??= [], { id: number('claim', [key, claim.text]), label: claim.subject,
          kind: 'observation', text: claim.text, scope: claim.scope, evidence: refs,
          status: 'document_only' }, claimSays);
        records.set(key, record);
        continue;
      }
      if (claim.form === 'rule') {
        const rule = claim as Rule;
        const { controls, applies_to, branches, stateless } = rule.detail;
        const targets = [applies_to].flat().map(lookup);
        const owner = lookup(controls);
        if (!owner || targets.some(value => !value)) {
          result.pending.push(claim.subject + ' 的作用点或使用场景缺少稳定身份');
          continue;
        }
        const uses = unique(targets as string[]);
        const actions = new Set(branches.map(branch => branch.event));
        const identity = number('rule', [owner, claim.kind, claim.scope, uses, !!stateless,
          [...actions].map(event => event ?? null).sort()]);
        const legacyId = number('rule', [owner, claim.subject, claim.kind, claim.scope]);
        const replaced = new Set(branches.flatMap(branch => branch.replaces ? [branch.replaces] : []));
        const owners = [...existing.values()].filter(page => page.type === 'BusinessRule' && page.controls === owner &&
          page.claims?.some(clause => replaced.has(clause.id) && clause.scope === claim.scope));
        if (owners.length > 1) {
          result.pending.push(claim.subject + ' 的替代目标分属多个维护位置');
          for (const record of owners) block(record.id, 'pending');
          continue;
        }
        const ruleId = owners[0]?.id ?? (existing.has(legacyId) ? legacyId : identity);
        const record = records.get(ruleId) ?? from(ruleId) ?? {
          id: ruleId, type: 'BusinessRule', name: claim.subject, evidence: [], controls: owner, claims: [],
        };
        if (record.claims?.length && record.stateless !== stateless) {
          result.conflicts.push({ kind: 'stateless', id: ruleId, before: record.stateless, after: stateless });
          block(ruleId, 'conflict');
          continue;
        }
        record.stateless = stateless;
        if (document(claim)) {
          record.approval ??= { authority: null, from: null, scope: rule.scope };
          result.pending.push(claim.subject + ' 的制度效力仍待核实');
        }
        const old = existing.get(ruleId);
        if (old) for (const clause of record.claims ?? []) {
          const original = old.claims?.find(row => row.id === clause.id);
          if (!original || clause.applies_to !== undefined) continue;
          const scope = clauseUse(old, original);
          if (scope.ambiguous) clause.useUnresolved = true;
          else if (scope.constrained) clause.applies_to = scope.uses;
        }
        const titles = unique([record.name, claim.subject, ...record.aliases ?? []]);
        record.name = old?.name ?? titles[0]!;
        if (titles.length > 1) record.aliases = titles.filter(name => name !== record.name);
        record.evidence = unique([...record.evidence, ...refs]);
        const conditions = Object.create(null) as Record<string, Condition>;
        const declared = new Map<string, Scalar[]>();
        for (const row of candidate.inventory ?? []) {
          if (row.kind !== 'event' || !row.conditions || Array.isArray(row.conditions) || !actions.has(row.name) ||
              !row.on || stable(row.on) !== owner) continue;
          for (const [key, value] of Object.entries(row.conditions)) {
            const axis = { ...value, of: value.of ? stable(value.of) : undefined };
            const before = (conditions[key] as typeof axis | undefined) ?? record.conditions?.[key];
            if (before && (before.of !== axis.of || before.rest !== axis.rest || canonical(before.range) !== canonical(axis.range))) {
              result.pending.push(claim.subject + ' 的条件 ' + key + ' 定义不一致');
              block(ruleId, 'pending');
              continue;
            }
            conditions[key] = { ...axis, named: sortScalars([...new Set([...before?.named ?? [], ...axis.named])]),
              unseen: unique([...before?.unseen ?? [], ...axis.unseen ?? []]) };
            declared.set(key, [...declared.get(key) ?? [], ...axis.named]);
          }
        }
        if (Object.keys(conditions).length) record.conditions = { ...record.conditions, ...conditions };
        const branchIds = new Map<string, string>();
        for (const branch of branches) {
          if (!branch.state && !stateless) {
            result.pending.push(branch.id + ' 缺少原状态');
            block(ruleId, 'pending', branch.id);
            continue;
          }
          const selected = branch.applies_to === undefined ? uses : unique([branch.applies_to].flat()
            .flatMap(name => lookup(name) ?? []));
          if (!selected.length || !selected.every(use => uses.includes(use))) {
            result.pending.push(branch.id + ' 的条款用途未能核实');
            block(ruleId, 'pending', branch.id);
            continue;
          }
          const key = [ruleId, branch.event, branch.state?.slice().sort(), branch.when, branch.premises];
          if (branch.stage !== undefined) key.push(branch.stage);
          const legacyId = number('clause', key);
          const prior = old?.claims ?? [];
          const carried = old && prior.find(item => item.id === legacyId &&
            !clauseUse(old, item).ambiguous && canonical(clauseUse(old, item).uses) === canonical(selected));
          const resolved = branch.support && new Map(branch.evidence.flatMap(ref =>
            evidence(entry, [ref]).map(proof => [ref, proof])));
          const support = branch.support && resolved && branch.evidence.every(ref => resolved.has(ref)) &&
            validSupport(branch.support, Object.keys(normalizeEffect(branch.effect) ?? {}), branch.evidence)
            ? mapSupport(branch.support, ref => resolved.get(ref)!) : undefined;
          if (branch.support && !support) {
            result.pending.push(branch.id + ' 的分项依据未能合入');
            block(ruleId, 'pending', branch.id);
            continue;
          }
          const numeric = splitConditions(branch.when)?.numeric;
          const range = numeric && record.conditions?.[numeric.field]?.range;
          if (numeric && !range) {
            result.pending.push(branch.id + ' 的数量值域未取得');
            block(ruleId, 'pending', branch.id);
            continue;
          }
          const clause: Clause = {
            id: carried?.id ?? number('clause', [...key, selected]), label: branch.id,
            kind: document(claim) ? 'observation' : rule.kind, applies_to: selected,
            status: document(claim) ? 'approval_pending' : undefined, scope: rule.scope, text: branch.text ?? rule.text,
            event: branch.event, ...(branch.stage !== undefined ? { stage: branch.stage } : {}),
            state: branch.state?.slice().sort(), when: branch.when, effect: branch.effect,
            ...(numeric && range ? { within: rangePredicate(numeric.field, range), time_basis: range.basis } : {}),
            evidence: support ? supportRefs(support) : evidence(entry, branch.evidence), ...(support ? { support } : {}),
            premises: branch.premises, order: branch.order,
            depends_on: branch.depends_on?.map(id => stable(id)),
          };
          const token = canonical([owner, claim.kind, claim.scope]);
          const competing = touched.get(token) ?? [];
          const opposite = competing.find(item => competes(item.clause, item.page, clause, record));
          if (opposite) {
            result.conflicts.push({ kind: 'condition', id: clause.id, before: opposite.clause, after: clause });
            block(ruleId, 'conflict', clause.id);
            block(opposite.page.id, 'conflict', opposite.clause.id);
            continue;
          }
          const replacement = branch.replaces ? prior.find(item => item.id === branch.replaces) : undefined;
          if (branch.replaces && !replacement) {
            result.pending.push('替代目标未登记 ' + branch.replaces);
            block(ruleId, 'pending', branch.id);
            continue;
          }
          const existingClause = record.claims?.find(item => item.id === clause.id);
          const sameEffect = existingClause && canonical(existingClause.effect) === canonical(clause.effect);
          const previous = replacement || existingClause;
          const requirement = previous && (previous.kind ?? old?.kind ?? record.kind) === 'requirement';
          const replacesSame = replacement?.id === clause.id;
          if (replacesSame && replacement && requirement &&
              (canonical(unique(replacement.evidence ?? [])) !== canonical(clause.evidence) ||
                canonical(replacement.support) !== canonical(clause.support))) {
            result.conflicts.push({ kind: 'support', id: replacement.id, before: replacement, after: clause });
            block(ruleId, 'conflict', replacement.id);
            continue;
          }
          if (replacesSame && !clause.evidence.length) {
            result.pending.push(branch.id + ' 的替代依据未取得');
            block(ruleId, 'pending', clause.id);
            continue;
          }
          if (requirement && clause.support && canonical(previous!.support) !== canonical(clause.support) ||
              previous && !sameEffect && (requirement ||
              revised.has(previous.id) || !replacement || !clause.evidence.length)) {
            result.conflicts.push({ kind: 'condition', id: previous.id, before: previous, after: clause });
            block(ruleId, 'conflict', previous.id);
            continue;
          }
          if (replacement && replacement.id !== clause.id) {
            const index = record.claims!.findIndex(item => item.id === replacement.id);
            const remaining = record.claims![index];
            const remainder = remaining?.state?.filter(state => !clause.state?.includes(state));
            const oldUses = clauseUse(old!, replacement);
            const sameState = canonical(replacement.state) === canonical(clause.state);
            const remainderUses = remaining ? clauseUse(old!, remaining).uses.filter(use => !selected.includes(use)) : [];
            if (branch.replaceWhole && (!sameState || canonical(oldUses.uses) !== canonical(selected)) ||
                !sameState && (!replacement.state || !clause.state ||
                !clause.state.every(state => replacement.state!.includes(state))) ||
                (replacement.event ?? old?.event) !== clause.event ||
                !branch.replaceWhole && canonical(replacement.when) !== canonical(clause.when) ||
                replacement.scope !== clause.scope || oldUses.ambiguous || !selected.every(use => oldUses.uses.includes(use)) ||
                !sameState && canonical(oldUses.uses) !== canonical(selected)) {
              result.conflicts.push({ kind: 'replacement', id: replacement.id, before: replacement, after: clause });
              block(ruleId, 'conflict', replacement.id);
              continue;
            }
            const retained = !!(remainder?.length || remainderUses.length);
            if (retained) record.claims![index] = { ...remaining!, ...(remainder?.length ? { state: remainder } : {}),
              ...(remainderUses.length ? { applies_to: remainderUses } : {}) };
            else if (index >= 0) record.claims!.splice(index, 1);
            record.unknown = record.unknown?.flatMap(limit => {
              if (typeof limit === 'string' || !limit.affects?.some(id => namesClause(old!, replacement, id))) return [limit];
              const kept = limit.affects.filter(id => retained || !namesClause(old!, replacement, id));
              if (!limit.slots || validSlots(limit.slots, [normalizeEffect(replacement.effect), normalizeEffect(clause.effect)])) {
                return [{ ...limit, affects: unique([...kept, clause.id]) }];
              }
              const { slots: _changed, ...whole } = limit;
              return [...(kept.length ? [{ ...limit, affects: kept }] : []), {
                ...whole, id: kept.length ? number('limit', [limit.id, clause.id]) : limit.id, affects: [clause.id],
              }];
            });
          }
          const overlapping = record.claims?.find(item => item.id !== clause.id && item.id !== replacement?.id &&
            competes(item, record, clause));
          if (overlapping) {
            result.conflicts.push({ kind: 'overlap', id: overlapping.id, before: overlapping, after: clause });
            block(ruleId, 'conflict', overlapping.id);
            continue;
          }
          if (existingClause) {
            if (replacesSame && revised.has(clause.id) &&
                (canonical(unique(existingClause.evidence ?? [])) !== canonical(clause.evidence) ||
                  canonical(existingClause.support) !== canonical(clause.support))) {
              result.conflicts.push({ kind: 'support', id: clause.id, before: existingClause, after: clause });
              block(ruleId, 'conflict', clause.id);
              continue;
            }
            if (existingClause.order && clause.order && existingClause.order !== clause.order ||
                revised.has(clause.id) && existingClause.text !== clause.text) {
              result.conflicts.push({ kind: 'description', id: clause.id, before: existingClause, after: clause });
              block(ruleId, 'conflict', clause.id);
              continue;
            }
            const index = record.claims!.findIndex(item => item.id === clause.id);
            let retained = replacement ? clause.support : clause.support ?? existingClause.support;
            if (sameEffect && retained && !replacement) {
              const slots = Object.keys(normalizeEffect(clause.effect) ?? {});
              const beforeRefs = existingClause.evidence ?? [];
              const afterRefs = clause.evidence;
              const formalPredecessor = old?.claims?.some(item => item.id === existingClause.id &&
                canonical(item.evidence) === canonical(beforeRefs) && canonical(item.support) === canonical(existingClause.support));
              const left = existingClause.support ?? (beforeRefs.length && (formalPredecessor ||
                coversSupport(retained, slots, beforeRefs)) ? { shared: [beforeRefs] } : undefined);
              const right = clause.support ?? (coversSupport(retained, slots, afterRefs) ? { shared: [afterRefs] } : undefined);
              const unchanged = existingClause.support && canonical(unique(beforeRefs)) === canonical(unique(afterRefs)) &&
                (!clause.support || canonical(clause.support) === canonical(existingClause.support));
              const sameContext = basisContext(record, existingClause) === basisContext(record, clause);
              if (unchanged && (requirement || sameContext)) retained = existingClause.support;
              else if (!requirement && left && right && sameContext &&
                  compatibleProofVersions(beforeRefs, afterRefs, ref => records.get(ref) ?? existing.get(ref))) {
                retained = combineSupport(left, right, slots);
              } else {
                result.conflicts.push({ kind: 'support', id: clause.id, before: existingClause, after: clause });
                result.pending.push(branch.id + ' 的分项依据或版本需独立核对');
                block(ruleId, 'conflict', clause.id);
                continue;
              }
            }
            const { support: _priorSupport, ...withoutSupport } = existingClause;
            if (requirement && (replacesSame || retained && !replacement)) record.claims![index] = existingClause;
            else record.claims![index] = !sameEffect ? clause : {
              ...(replacesSame ? withoutSupport : existingClause), ...(existingClause.kind === 'requirement' ? {} : clause),
              depends_on: unique([...existingClause.depends_on ?? [], ...clause.depends_on ?? []]),
              order: clause.order ?? existingClause.order,
              ...(retained ? { support: retained } : {}),
              evidence: replacesSame ? clause.evidence : retained ? supportRefs(retained) :
                unique([...existingClause.evidence ?? [], ...clause.evidence]),
            };
          } else (record.claims ??= []).push(clause);
          if (keepReplacement && replacement && old && replacement.id !== clause.id &&
              !record.claims?.some(row => row.id === replacement.id)) {
            keepReplacement({ before: clauseId(old, replacement), after: clauseId(record, clause) });
          }
          if (replacement && branch.replaceWhole) retireCorrectedValues(record, replacement, clause, declared);
          revised.add(clause.id);
          competing.push({ page: record, clause });
          touched.set(token, competing);
          branchIds.set(branch.id, clause.id);
        }
        const retainedUses = (record.claims ?? []).flatMap(clause => clauseUse(old ?? record, clause).uses);
        record.applies_to = unique([...retainedUses, ...[old?.applies_to ?? []].flat()]);
        for (const limit of rule.detail.unknown ?? []) {
          const affected = limit.affects.map(id => branchIds.get(id));
          if (affected.some(id => !id)) {
            result.pending.push(limit.id + ' 的受影响分支尚未对齐');
            block(ruleId, 'pending');
            continue;
          }
          const references = evidence(entry, limit.evidence);
          const item = { id: number('limit', [ruleId, limit.id]), text: limit.text,
            affects: unique(affected as string[]), evidence: references,
            ...(limit.slots !== undefined ? { slots: unique(limit.slots) } : {}) };
          const prior = record.unknown?.find(value => typeof value !== 'string' && value.id === item.id);
          if (prior && typeof prior !== 'string') {
            if (prior.text !== item.text || canonical(prior.slots?.slice().sort()) !== canonical(item.slots)) {
              result.conflicts.push({ id: item.id, kind: 'limit', before: prior, after: item });
              block(record.id, 'conflict', item.id);
            }
            else {
              prior.affects = unique([...prior.affects, ...item.affects]);
              prior.evidence = unique([...prior.evidence, ...item.evidence]);
            }
          } else (record.unknown ??= []).push(item);
        }
        records.set(ruleId, record);
        continue;
      }
      const page = id && (records.get(id) ?? from(id));
      if (!page) {
        result.pending.push(claim.subject + ' 无法定位维护对象');
        continue;
      }
      if (claim.form === 'field') {
        const field = claim.detail as FieldData;
        const item: Field = { ...nature(claim), name: field.name, value: field.value, unit: field.unit,
          qualifier: field.scope, id: number('field', [id, field.name, claim.scope, field.scope, claim.kind]),
          scope: claim.scope, text: claim.text, evidence: refs };
        const previous = page.fields?.find(value => value.id === (field.replaces ?? item.id));
        if (field.replaces && (!previous || previous.name !== item.name || previous.scope !== item.scope ||
            previous.qualifier !== item.qualifier || previous.kind !== item.kind)) {
          result.conflicts.push({ kind: 'field', id: field.replaces, before: previous, after: item });
          block(page.id, 'conflict', field.replaces);
          continue;
        }
        if (previous) item.id = previous.id;
        if (previous && canonical([previous.value, previous.unit]) !== canonical([item.value, item.unit])) {
          if (!revised.has(item.id) && previous.kind !== 'requirement' &&
              field.replaces === previous.id && item.evidence.length) {
            page.fields![page.fields!.indexOf(previous)] = item;
          } else {
            result.conflicts.push({ kind: 'field', id: item.id, before: previous, after: item });
            block(page.id, 'conflict', item.id);
          }
        } else attach(page.fields ??= [], item, fieldSays);
        revised.add(item.id);
      } else if (claim.form === 'link') {
        const link = claim.detail as LinkData;
        const to = lookup(link.to);
        if (!to) {
          result.pending.push(claim.subject + ' 的关系目标缺少稳定身份');
          block(page.id, 'pending');
          continue;
        }
        const mapped = relation(link.rel, page.type, (records.get(to) ?? existing.get(to))?.type ?? '', dictionary);
        if (!mapped) {
          result.pending.push(claim.subject + ' 的关系性质或端点范围未获受管词表定义');
          block(page.id, 'pending');
          continue;
        }
        const item: Relation = { ...nature(claim), id: number('link', [id, mapped.value, to, claim.scope, link.role, claim.kind, link.scope]),
          rel: mapped.value, role: link.role, qualifier: link.scope, to, scope: claim.scope, text: claim.text, evidence: refs,
          ...(mapped.term ? { term: mapped.term } : {}) };
        attach(page.links ??= [], item, linkSays);
      } else {
        attach(page.claims ??= [], { id: number('claim', [id, claim.kind, claim.scope, claim.text]),
          label: claim.subject, ...nature(claim), text: claim.text, scope: claim.scope, evidence: refs }, claimSays);
      }
      records.set(page.id, page);
    }
  }
  const applied = new Set<string>();
  const removedFields = new Map<RecordPage, Field[]>();
  for (const entry of candidates) {
    for (const edit of entry.candidate?.recordEdits ?? []) {
      const original = existing.get(edit.record);
      const record = records.get(edit.record) ?? from(edit.record);
      const collection = edit.collection;
      const prior = collection === 'name' ? original?.name : original?.[collection]?.find(row => row.id === edit.member);
      const proof = evidence(entry, edit.evidence);
      const key = canonical([edit.record, collection, edit.member]);
      if (!record || !prior || canonicalDigest(prior) !== edit.before || !proof.length || applied.has(key)) {
        result.pending.push(edit.record + '/' + (edit.member ?? 'name') + ' 的修订前版、证据或唯一性待复核');
        block(edit.record, 'pending', edit.member);
        continue;
      }
      if (collection === 'name') {
        const name = edit.change?.name;
        if (!name) continue;
        record.aliases = unique([record.name, ...record.aliases ?? []]).filter(alias => alias !== name);
        record.name = name;
      } else if (typeof prior !== 'string') {
        if (prior.kind === 'requirement' || 'approval' in prior && prior.approval || record.approval?.authority ||
            'valid' in prior && prior.valid || 'rev' in prior && prior.rev !== undefined ||
            collection === 'claims' && record.type === 'BusinessRule' && edit.change) {
          result.pending.push(edit.record + '/' + edit.member + ' 需要原规则或正式决定入口订正');
          block(edit.record, 'pending', edit.member);
          continue;
        }
        const dependent = collection !== 'fields' && !edit.change && [...existing.values(), ...records.values()].some(page =>
          page.claims?.some(clause => clause.depends_on?.some(id => id === edit.member || id === edit.record + '/' + edit.member)));
        if (dependent) {
          result.pending.push(edit.record + '/' + edit.member + ' 仍有依赖，撤回待复核');
          block(edit.record, 'pending', edit.member);
          continue;
        }
        let change = edit.change;
        if (collection === 'links' && change && 'rel' in prior) {
          const to = change.to ?? prior.to;
          const target = records.get(to) ?? existing.get(to);
          const mapped = target && relation(change.rel ?? prior.rel, record.type, target.type, dictionary);
          if (!target || !mapped) {
            result.pending.push(edit.record + '/' + edit.member + ' 的改后关系待复核');
            block(edit.record, 'pending', edit.member);
            continue;
          }
          if (change.to !== undefined || change.rel !== undefined) change = { ...change, to, rel: mapped.value,
            text: change.text ?? record.name + ' ' + mapped.value + ' ' + target.name };
        } else if (collection === 'fields' && change && 'name' in prior && (change.value !== undefined || change.unit !== undefined)) {
          const unit = change.unit ?? prior.unit;
          change = { ...change, text: change.text ?? prior.name + ' = ' + String(change.value ?? prior.value) + (unit ? ' ' + unit : '') };
        }
        const alter = <T extends { id: string; evidence: string[] }>(rows: T[] | undefined) => (rows ?? []).flatMap(row =>
          row.id !== edit.member ? [row] : change ? [{ ...row, ...change,
            evidence: proof }] : []);
        if (collection === 'fields') {
          const withdrawn = !change && record.fields?.find(field => field.id === edit.member);
          if (withdrawn) removedFields.set(record, [...removedFields.get(record) ?? [], withdrawn]);
          record.fields = alter(record.fields);
        }
        if (collection === 'links') record.links = alter(record.links);
        if (collection === 'claims') {
          if (!edit.change && record.type === 'BusinessRule') {
            record.unknown = record.unknown?.reduce<NonNullable<RecordPage['unknown']>>((limits, limit) => {
              if (typeof limit === 'string') limits.push(limit);
              else {
                const member = record.claims?.find(clause => clause.id === edit.member);
                const affects = limit.affects.filter(id => !member || !namesClause(record, member, id));
                if (affects.length) limits.push({ ...limit, affects });
              }
              return limits;
            }, []);
          }
          record.claims = alter(record.claims).map(row => row.support ? { ...row, evidence: supportRefs(row.support) } : row);
        }
      }
      record.evidence = unique([...record.evidence, ...proof]);
      records.set(record.id, record);
      applied.add(key);
    }
  }
  if (removedFields.size) {
    const selected = new Map([...existing, ...records]);
    const fields = fieldReferences([...selected.values()].map(record => removedFields.has(record)
      ? { ...record, fields: [...record.fields ?? [], ...removedFields.get(record)!] } : record));
    const used = new Set([...selected.values()].flatMap(record => dependencies(record)
      .flatMap(ref => fields(record.id, ref).map(field => field.id))));
    for (const [record, withdrawn] of removedFields) for (const field of withdrawn) {
      if (!used.has(fieldId(record, field))) continue;
      (record.fields ??= []).push(structuredClone(field));
      result.pending.push(fieldWithdrawalPending(record.id, field.id));
      block(record.id, 'pending', field.id);
    }
  }
  for (const record of records.values()) {
    if (record.type === 'BusinessRule') {
      const previous = existing.get(record.id);
      const retained = new Set(record.claims?.flatMap(clause => clause.evidence ?? []));
      const old = new Set(previous?.claims?.flatMap(clause => clause.evidence ?? []));
      record.evidence = record.evidence.filter(id => !old.has(id) || retained.has(id));
      for (const other of existing.values()) {
        if (other.type !== 'BusinessRule' || other.id === record.id || other.controls !== record.controls) continue;
        const current = records.get(other.id) ?? other;
        for (const clause of record.claims ?? []) {
          if (!revised.has(clause.id)) continue;
          const opposite = current.claims?.find(item => competes(item, current, clause, record));
          if (opposite && !revised.has(opposite.id)) {
            result.conflicts.push({ kind: 'condition', id: clause.id, before: opposite, after: clause });
            block(record.id, 'conflict', clause.id);
            block(current.id, 'conflict', opposite.id);
          }
        }
      }
    }
    if (record.fields) ordered(record.fields);
    if (record.links) ordered(record.links);
    if (record.claims) ordered(record.claims);
    if (record.unknown) record.unknown.sort((a, b) =>
      (typeof a === 'string' ? a : a.id).localeCompare(typeof b === 'string' ? b : b.id));
  }
  const linked = new Set([...records.values()].filter(record => record.type !== 'Evidence').flatMap(record => [
    ...record.evidence, ...[...record.fields ?? [], ...record.links ?? [], ...record.claims ?? []]
      .flatMap(row => row.evidence ?? []),
    ...record.unknown?.flatMap(limit => typeof limit === 'string' ? [] : limit.evidence ?? []) ?? [],
  ]));
  for (const [id, record] of records) if (record.type === 'Evidence' && !linked.has(id)) records.delete(id);
  result.unknown = unique(result.unknown);
  result.pending = unique(result.pending);
  changesFor(records, baseline, result);
  return result;
}
