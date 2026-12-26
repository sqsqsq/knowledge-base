import { canonical, digest } from '../../shared/values.mjs';
import { scanEvidence, type Scan } from './inventory.mjs';
import type { EvidenceLocation } from './model.mjs';
import { revisions, type Claim } from './revisions.mjs';
import type { Rule } from './rules.mjs';
import type { Changes, Clause, Field, Identity, Page, RecordPage, Relation } from '../records.mjs';
import { identifier, names as resolveNames } from '../identity.mjs';
import type { Condition } from './inventory.mjs';
import { differentEffects, overlap } from '../judgment/decide.mjs';
import { clauseUse, ruleInput } from '../projection/clauses.mjs';
import { objectType, relation, vocabulary, type Vocabulary } from '../model/vocabulary.mjs';

type CandidateHistory = { task: { item: string; scan?: Scan }; observations: EvidenceLocation[];
  submissions: Parameters<typeof revisions>[0] };

type ObjectData = { type: string; name: string; identity?: Identity };
type FieldData = { name: string; value: unknown; unit?: string; scope?: string; replaces?: string };
type LinkData = { rel: string; to: string; role?: string; scope?: string };

const unique = (values: string[]) => [...new Set(values)].sort();
const number = (prefix: string, data: unknown) => prefix + '.' + digest(canonical(data)).slice(0, 24);
const ordered = <T extends { id: string }>(rows: T[]) => rows.sort((a, b) => a.id.localeCompare(b.id));
const shareable = (claim: Claim) => ['implementation', 'observation', 'document', 'requirement'].includes(claim.kind);
const document = (claim: Claim) => claim.kind === 'document' || claim.kind === 'requirement';
const nature = (claim: Claim) => ({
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

function attach<T extends { id: string; evidence: string[] }>(rows: T[], row: T) {
  const found = rows.find(item => item.id === row.id);
  if (found) found.evidence = unique([...found.evidence, ...row.evidence]);
  else rows.push(row);
}

function compareRecords(before: RecordPage, after: RecordPage) {
  return canonical(before) === canonical(after);
}

function competes(a: Clause, pageA: RecordPage, b: Clause, pageB = pageA) {
  const left = ruleInput(pageA, a);
  const right = ruleInput(pageB, b);
  return !!differentEffects(left, right)?.length && overlap(left, right) !== 'no';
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
  for (const page of pages.values()) {
    const dependencies = [...page.links?.map(link => link.to) ?? [], ...page.claims?.flatMap(row => row.depends_on ?? []) ?? [],
      ...(page.applies_to ? [page.applies_to].flat() : []), ...(page.controls ? [page.controls] : [])];
    for (const item of dependencies) {
      const users = reverse.get(item) ?? new Set<string>();
      users.add(page.id);
      reverse.set(item, users);
    }
  }
  for (const id of affected) for (const user of reverse.get(id) ?? []) affected.add(user);
  result.affected = unique([...affected]);
  result.retest = unique([...pages.values()].filter(page => affected.has(page.id))
    .flatMap(page => page.claims?.map(row => page.id + '/' + row.id) ?? []));
}

export function mergeCandidates(histories: CandidateHistory[], baseline: Page[], configured?: Vocabulary) {
  const dictionary = vocabulary(configured);
  const result: Changes = { added: [], modified: [], unchanged: [], excluded: [], pending: [], unknown: [],
    decisions: [], affected: [], retest: [], conflicts: [], deviations: [] };
  const records = new Map<string, RecordPage>();
  const existing = new Map(baseline.map(page => [page.record.id, page.record]));
  const objects = new Map<string, string>();
  const names = new Map<string, Set<string>>();
  const revised = new Set<string>();
  const touched = new Map<string, { page: RecordPage; clause: Clause }[]>();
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
      if (!shareable(claim)) {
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
        continue;
      }
      if (local.has(claim.subject) && local.get(claim.subject) !== id) {
        result.conflicts.push({ kind: 'local_identity', subject: claim.subject, before: local.get(claim.subject), after: id });
        continue;
      }
      objects.set(key, id);
      local.set(claim.subject, id);
      const aliases = names.get(id) ?? new Set<string>([page.name, ...page.aliases ?? []]);
      aliases.add(detail.name);
      names.set(id, aliases);
      if (type.term) page.term ??= type.term;
      page.evidence = unique([...page.evidence, ...evidence(entry, claim.evidence)]);
      records.set(id, page);
    }
  }
  for (const [id, aliases] of names) {
    const page = records.get(id)!;
    const list = [...aliases].sort();
    page.name = existing.get(id)?.name ?? list[0]!;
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
      for (const state of ['NONE', ...row.values ?? []]) if (!values.has(state)) values.set(state, { id: state, name: state });
      record.states = ordered([...values.values()]);
      record.evidence = unique([...record.evidence, ...evidence(entry, row.evidence)]);
      records.set(record.id, record);
    }
    for (const claim of candidate.claims ?? []) {
      if (!shareable(claim) || claim.form === 'object') continue;
      const refs = evidence(entry, claim.evidence);
      if (document(claim) && (!claim.form || claim.form === 'claim')) {
        const key = number('observation', [claim.subject, claim.scope, refs]);
        const record = records.get(key) ?? from(key) ?? {
          id: key, type: 'Observation', name: claim.subject, evidence: refs, claims: [],
        };
        attach(record.claims ??= [], { id: number('claim', [key, claim.text]), label: claim.subject,
          kind: 'observation', text: claim.text, scope: claim.scope, evidence: refs,
          status: 'document_only' });
        records.set(key, record);
        continue;
      }
      const id = lookup(claim.subject);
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
          continue;
        }
        const ruleId = owners[0]?.id ?? (existing.has(legacyId) ? legacyId : identity);
        const record = records.get(ruleId) ?? from(ruleId) ?? {
          id: ruleId, type: 'BusinessRule', name: claim.subject, evidence: [], controls: owner, claims: [],
        };
        if (record.claims?.length && record.stateless !== stateless) {
          result.conflicts.push({ kind: 'stateless', id: ruleId, before: record.stateless, after: stateless });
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
        for (const row of candidate.inventory ?? []) {
          if (row.kind !== 'event' || !row.conditions || Array.isArray(row.conditions) || !actions.has(row.name) ||
              !row.on || stable(row.on) !== owner) continue;
          for (const [key, value] of Object.entries(row.conditions)) {
            const axis = { ...value, of: value.of ? stable(value.of) : undefined };
            const before = (conditions[key] as typeof axis | undefined) ?? record.conditions?.[key];
            if (before && (before.of !== axis.of || before.rest !== axis.rest)) {
              result.pending.push(claim.subject + ' 的条件 ' + key + ' 定义不一致');
              continue;
            }
            conditions[key] = { ...axis, named: unique([...before?.named ?? [], ...axis.named]),
              unseen: unique([...before?.unseen ?? [], ...axis.unseen ?? []]) };
          }
        }
        if (Object.keys(conditions).length) record.conditions = { ...record.conditions, ...conditions };
        const branchIds = new Map<string, string>();
        for (const branch of branches) {
          if (!branch.state && !stateless) {
            result.pending.push(branch.id + ' 缺少原状态');
            continue;
          }
          const selected = branch.applies_to === undefined ? uses : unique([branch.applies_to].flat()
            .flatMap(name => lookup(name) ?? []));
          if (!selected.length || !selected.every(use => uses.includes(use))) {
            result.pending.push(branch.id + ' 的条款用途未能核实');
            continue;
          }
          const key = [ruleId, branch.event, branch.state?.slice().sort(), branch.when, branch.premises];
          const legacyId = number('clause', key);
          const prior = old?.claims ?? [];
          const carried = old && prior.find(item => item.id === legacyId &&
            !clauseUse(old, item).ambiguous && canonical(clauseUse(old, item).uses) === canonical(selected));
          const clause: Clause = {
            id: carried?.id ?? number('clause', [...key, selected]), label: branch.id,
            kind: document(claim) ? 'observation' : rule.kind, applies_to: selected,
            status: document(claim) ? 'approval_pending' : undefined, scope: rule.scope, text: rule.text,
            event: branch.event, state: branch.state?.slice().sort(), when: branch.when, effect: branch.effect,
            evidence: evidence(entry, branch.evidence), premises: branch.premises, order: branch.order,
            depends_on: branch.depends_on?.map(id => stable(id)),
          };
          const token = canonical([owner, claim.kind, claim.scope]);
          const competing = touched.get(token) ?? [];
          const opposite = competing.find(item => competes(item.clause, item.page, clause, record));
          if (opposite) {
            result.conflicts.push({ kind: 'condition', id: clause.id, before: opposite.clause, after: clause });
            continue;
          }
          const replacement = branch.replaces ? prior.find(item => item.id === branch.replaces) : undefined;
          if (branch.replaces && !replacement) {
            result.pending.push('替代目标未登记 ' + branch.replaces);
            continue;
          }
          const existingClause = record.claims?.find(item => item.id === clause.id);
          const sameEffect = existingClause && canonical(existingClause.effect) === canonical(clause.effect);
          const previous = replacement || existingClause;
          if (previous && !sameEffect && (previous.kind === 'requirement' ||
              revised.has(previous.id) || !replacement || !clause.evidence.length)) {
            result.conflicts.push({ kind: 'condition', id: previous.id, before: previous, after: clause });
            continue;
          }
          if (replacement && replacement.id !== clause.id) {
            const index = record.claims!.findIndex(item => item.id === replacement.id);
            const remaining = record.claims![index];
            const remainder = remaining?.state?.filter(state => !clause.state?.includes(state));
            const oldUses = clauseUse(old!, replacement);
            const sameState = canonical(replacement.state) === canonical(clause.state);
            const remainderUses = remaining ? clauseUse(old!, remaining).uses.filter(use => !selected.includes(use)) : [];
            if (!sameState && (!replacement.state || !clause.state ||
                !clause.state.every(state => replacement.state!.includes(state))) ||
                replacement.event !== clause.event || canonical(replacement.when) !== canonical(clause.when) ||
                replacement.scope !== clause.scope || oldUses.ambiguous || !selected.every(use => oldUses.uses.includes(use)) ||
                !sameState && canonical(oldUses.uses) !== canonical(selected)) {
              result.conflicts.push({ kind: 'replacement', id: replacement.id, before: replacement, after: clause });
              continue;
            }
            const retained = !!(remainder?.length || remainderUses.length);
            if (retained) record.claims![index] = { ...remaining!, ...(remainder?.length ? { state: remainder } : {}),
              ...(remainderUses.length ? { applies_to: remainderUses } : {}) };
            else if (index >= 0) record.claims!.splice(index, 1);
            for (const limit of record.unknown ?? []) {
              if (typeof limit !== 'string' && limit.affects?.includes(replacement.id)) {
                limit.affects = unique([...limit.affects.filter(id => retained || id !== replacement.id), clause.id]);
              }
            }
          }
          const overlapping = record.claims?.find(item => item.id !== clause.id && item.id !== replacement?.id &&
            competes(item, record, clause));
          if (overlapping) {
            result.conflicts.push({ kind: 'overlap', id: overlapping.id, before: overlapping, after: clause });
            continue;
          }
          if (existingClause) {
            if (existingClause.order && clause.order && existingClause.order !== clause.order ||
                revised.has(clause.id) && existingClause.text !== clause.text) {
              result.conflicts.push({ kind: 'description', id: clause.id, before: existingClause, after: clause });
              continue;
            }
            const index = record.claims!.findIndex(item => item.id === clause.id);
            record.claims![index] = !sameEffect ? clause : {
              ...existingClause, ...(existingClause.kind === 'requirement' ? {} : clause),
              depends_on: unique([...existingClause.depends_on ?? [], ...clause.depends_on ?? []]),
              order: clause.order ?? existingClause.order,
              evidence: unique([...existingClause.evidence ?? [], ...clause.evidence]),
            };
          } else attach(record.claims ??= [], clause);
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
            continue;
          }
          const references = evidence(entry, limit.evidence);
          const item = { id: number('limit', [ruleId, limit.id]), text: limit.text,
            affects: unique(affected as string[]), evidence: references };
          const prior = record.unknown?.find(value => typeof value !== 'string' && value.id === item.id);
          if (prior && typeof prior !== 'string') {
            if (prior.text !== item.text) result.conflicts.push({ id: item.id, kind: 'limit', before: prior, after: item });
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
          continue;
        }
        if (previous) item.id = previous.id;
        if (previous && canonical([previous.value, previous.unit]) !== canonical([item.value, item.unit])) {
          if (!revised.has(item.id) && previous.kind !== 'requirement' &&
              field.replaces === previous.id && item.evidence.length) {
            page.fields![page.fields!.indexOf(previous)] = item;
          } else result.conflicts.push({ kind: 'field', id: item.id, before: previous, after: item });
        } else attach(page.fields ??= [], item);
        revised.add(item.id);
      } else if (claim.form === 'link') {
        const link = claim.detail as LinkData;
        const to = lookup(link.to);
        if (!to) {
          result.pending.push(claim.subject + ' 的关系目标缺少稳定身份');
          continue;
        }
        const mapped = relation(link.rel, page.type, (records.get(to) ?? existing.get(to))?.type ?? '', dictionary);
        if (!mapped) {
          result.pending.push(claim.subject + ' 的关系性质或端点范围未获受管词表定义');
          continue;
        }
        const item: Relation = { ...nature(claim), id: number('link', [id, mapped.value, to, claim.scope, link.role, claim.kind, link.scope]),
          rel: mapped.value, role: link.role, qualifier: link.scope, to, scope: claim.scope, text: claim.text, evidence: refs,
          ...(mapped.term ? { term: mapped.term } : {}) };
        attach(page.links ??= [], item);
      } else {
        attach(page.claims ??= [], { id: number('claim', [id, claim.kind, claim.scope, claim.text]),
          label: claim.subject, kind: claim.kind, text: claim.text, scope: claim.scope, evidence: refs });
      }
      records.set(page.id, page);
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
