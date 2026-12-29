import type { Row } from './inventory.mjs';
import type { Branch, Cell, Rule } from './rules.mjs';
import type { ConventionUseReference } from '../../ports/convention-installation.mjs';
import { canonical, canonicalDigest } from '../../shared/values.mjs';
import { normalizeEffect, type Limit } from '../model/semantics.mjs';
import { combineSupport, coversSupport, supportRefs, validSlots } from '../model/result-support.mjs';

export type Claim = {
  subject: string; form?: string; kind: string; scope: string; text: string; evidence: string[];
  detail?: unknown;
};
export type Withdrawal =
  | (ConventionUseReference & { kind: 'convention'; reason: string; evidence: string[] })
  | { id: string; rule?: string; reason: string; kind?: 'cell' | 'unknown' | 'claim'; evidence?: string[] };

export type RecordEdit = {
  record: string;
  collection: 'name' | 'fields' | 'links' | 'claims';
  member?: string;
  before: string;
  evidence: string[];
  reason: string;
  /** Missing change withdraws this member. An empty one ends an earlier withdrawal. */
  change?: { name?: string; text?: string; value?: string; unit?: string; to?: string; rel?: string };
};

export const ordinaryKey = (claim: Claim) => canonicalDigest(claim);
const editKey = (edit: RecordEdit) => canonical([edit.record, edit.collection, edit.member]);

function recordEdits(previous: RecordEdit[] = [], incoming: RecordEdit[] = []) {
  const edits = new Map(previous.map(edit => [editKey(edit), edit]));
  for (const edit of incoming) {
    const key = editKey(edit);
    const prior = edits.get(key);
    if (edit.change && !Object.keys(edit.change).length) edits.delete(key);
    else if (prior?.before === edit.before && prior.change && edit.change) {
      const change = { ...prior.change, ...edit.change };
      if (edit.change.text === undefined && (edit.change.value !== undefined || edit.change.unit !== undefined ||
          edit.change.to !== undefined || edit.change.rel !== undefined)) delete change.text;
      edits.set(key, { ...edit, change, evidence: [...new Set([...prior.evidence, ...edit.evidence])] });
    } else edits.set(key, edit);
  }
  return [...edits.values()];
}
export type Candidate = {
  workspace: string; task: string; item: string; revision: number; input: string;
  claims?: Claim[]; inventory?: Row[]; cells?: Cell[];
  withdraw?: Withdrawal[];
  decisions?: unknown[]; unknown?: string[];
  conventionUses?: ConventionUseReference[];
  authoring?: true; recordEdits?: RecordEdit[];
};

export function rules(candidate?: Candidate) {
  return (candidate?.claims ?? []).filter((claim): claim is Rule => claim.form === 'rule');
}

function update<T>(previous: T[], incoming: T[], identify: (entry: T) => string) {
  const values = new Map(previous.map(entry => [identify(entry), entry]));
  for (const entry of incoming) values.set(identify(entry), entry);
  return [...values.values()];
}

export const conventionUseKey = ({ receipt, output }: ConventionUseReference) => canonical([receipt, output]);

function mergeConventionUses(previous: Candidate, current: Candidate) {
  if (!previous.conventionUses && !current.conventionUses) return {};
  const uses = new Map([...previous.conventionUses ?? [], ...current.conventionUses ?? []]
    .map(use => [conventionUseKey(use), use]));
  for (const entry of current.withdraw ?? []) {
    if (entry.kind === 'convention') uses.delete(conventionUseKey(entry));
  }
  return { conventionUses: [...uses.values()] };
}

function hasCandidateWithdrawals(withdraw: readonly Withdrawal[] | undefined, current = false) {
  // Keep the legacy incremental behavior of an explicitly empty list.
  return withdraw !== undefined && (withdraw.length === 0 || withdraw.some(entry => entry.kind !== 'convention' &&
    (current || entry.kind !== 'claim')));
}

export function merge(previous: Candidate | undefined, current: Candidate): Candidate {
  if (!previous) return current;
  const uses = mergeConventionUses(previous, current);
  const edits = previous.recordEdits || current.recordEdits ? {
    recordEdits: recordEdits(previous.recordEdits, current.recordEdits),
  } : {};
  if (!(previous.inventory || current.inventory || previous.cells || current.cells ||
      current.authoring || hasCandidateWithdrawals(previous.withdraw) || hasCandidateWithdrawals(current.withdraw, true) ||
      rules(previous).length || rules(current).length)) {
    return { ...current, ...(previous.unknown && !current.unknown ? { unknown: previous.unknown } : {}),
      ...(previous.decisions && !current.decisions ? { decisions: previous.decisions } : {}), ...uses, ...edits };
  }
  const claims = new Map<string, Claim>(rules(previous).map(claim => [claim.subject, claim]));
  const ordinary = (candidate: Candidate) => candidate.claims?.filter(claim => claim.form !== 'rule') ?? [];
  const removed = new Set(current.withdraw?.flatMap(entry => entry.kind === 'claim' ? [entry.id] : []));
  const removeRows = new Set(current.withdraw?.flatMap(entry => !entry.kind && !entry.rule ? [entry.id] : []));
  const superseded = new Map<string, Map<string, string>>();
  if (current.authoring) for (const rule of rules(current)) {
    superseded.set(rule.subject, new Map(rule.detail.branches.flatMap(branch => branch.revises ? [[branch.revises, branch.id]] : [])));
  }
  function sameAssertion(before: Branch, after: Branch) {
    const meaning = (branch: Branch) => [branch.exit, branch.event, branch.stage, branch.state, branch.when, branch.effect,
      branch.applies_to, branch.depends_on, branch.premises, branch.order];
    return canonical(meaning(before)) === canonical(meaning(after));
  }
  for (const incoming of rules(current)) {
    const existing = claims.get(incoming.subject);
    if (existing?.form === 'rule' && incoming.form === 'rule') {
      const old = existing as Rule;
      const next = incoming as Rule;
      const point = (rule: Rule) => [rule.kind, rule.scope, rule.detail.controls, rule.detail.applies_to, rule.detail.stateless];
      const samePoint = canonical(point(old)) === canonical(point(next));
      const unresolved: Limit[] = [];
      const confirmed = new Set<string>();
      const branches = next.detail.branches.map(branch => {
        const prior = old.detail.branches.find(item => item.id === branch.id);
        const support = branch.support ?? prior?.support;
        if (!prior || !support || !samePoint || !sameAssertion(prior, branch) ||
            prior.replaces !== branch.replaces || prior.revises !== branch.revises) return branch;
        const slots = Object.keys(normalizeEffect(branch.effect) ?? {});
        const issue = canonicalDigest(['result support', next.subject, branch.id]);
        const priorLimit = old.detail.unknown?.find(limit => limit.id === issue);
        if (branch.support && priorLimit?.evidence.every(ref => branch.evidence.includes(ref))) confirmed.add(issue);
        if (canonical(prior.stageEvidence ?? []) === canonical(branch.stageEvidence ?? [])) {
          const left = prior.support ?? (coversSupport(support, slots, prior.evidence) ? { shared: [prior.evidence] } : undefined);
          const right = branch.support ?? (coversSupport(support, slots, branch.evidence) ? { shared: [branch.evidence] } : undefined);
          if (left && right) {
            const combined = combineSupport(left, right, slots);
            return { ...branch, evidence: supportRefs(combined), support: combined };
          }
        }
        unresolved.push({ id: issue, text: '新增引文与分项依据的对应仍待核实', affects: [branch.id],
          evidence: [...new Set([...priorLimit?.evidence ?? [], ...prior.evidence, ...branch.evidence])].sort() });
        return branch.support ? branch : { ...branch, support: prior.support, evidence: prior.evidence,
          stageEvidence: prior.stageEvidence };
      });
      const unknown = (old.detail.unknown ?? []).filter(limit => !confirmed.has(limit.id)).flatMap(limit => {
        if (!limit.slots) return [limit];
        const changed = limit.affects.filter(id => {
          const prior = old.detail.branches.find(branch => branch.id === id);
          const after = branches.find(branch => branch.id === id);
          return after && (!samePoint || !validSlots(limit.slots, [normalizeEffect(prior?.effect), normalizeEffect(after.effect)]));
        });
        if (!changed.length) return [limit];
        const scoped = limit.affects.filter(id => !changed.includes(id));
        const { slots: _changed, ...whole } = limit;
        const widened = { ...whole, id: scoped.length ? canonicalDigest([limit.id, changed.slice().sort()]) : limit.id, affects: changed };
        return scoped.length ? [{ ...limit, affects: scoped }, widened] : [widened];
      });
      claims.set(next.subject, {
        ...next, detail: { ...old.detail, ...next.detail, stateless: next.detail.stateless,
          unknown: update(unknown, [...next.detail.unknown ?? [], ...unresolved], limit => limit.id),
          branches: update(old.detail.branches, branches, branch => branch.id) },
      } as Rule);
    } else claims.set(incoming.subject, incoming);
  }
  const inventory = update((previous.inventory ?? []).filter(row => !current.authoring || !removeRows.has(row.id)),
    current.inventory ?? [], row => row.id);
  const position = (cell: Cell) => JSON.stringify([
    cell.controls, cell.event, cell.state?.slice().sort(),
    Object.entries(cell.when).sort(([a], [b]) => a.localeCompare(b)),
  ]);
  const incoming = current.cells ?? [];
  const replacements = new Set(incoming.filter(cell => cell.id).map(position));
  const existing = (previous.cells ?? []).filter(cell => cell.id || !replacements.has(position(cell)));
  const cells = update(existing, incoming, cell => cell.id ?? position(cell));
  const unknown = [...new Set([...previous.unknown ?? [], ...current.unknown ?? []])];
  for (const entry of current.withdraw ?? []) {
    if (entry.kind === 'convention' || entry.kind === 'claim') continue;
    if (entry.kind === 'unknown') {
      const index = unknown.indexOf(entry.id);
      if (index >= 0) unknown.splice(index, 1);
    } else if (entry.kind === 'cell') {
      const index = cells.findIndex(cell => cell.id === entry.id);
      if (index >= 0) cells.splice(index, 1);
    } else if (entry.rule) {
      const rule = claims.get(entry.rule) as Rule | undefined;
      if (rule?.form !== 'rule') continue;
      const replacement = superseded.get(entry.rule)?.get(entry.id);
      const branches = rule.detail.branches.filter(branch => branch.id !== entry.id || replacement === entry.id);
      if (current.authoring && !branches.length) claims.delete(entry.rule);
      else claims.set(entry.rule, { ...rule, detail: {
        ...rule.detail, branches,
        unknown: current.authoring ? rule.detail.unknown?.flatMap(limit => {
          const affects = limit.affects.flatMap(id => id === entry.id ? replacement ?? [] : id);
          if (!affects.length) return [];
          if (!limit.slots || !limit.affects.includes(entry.id) || !replacement ||
              validSlots(limit.slots, [normalizeEffect(previous && rules(previous).find(row => row.subject === entry.rule)
                ?.detail.branches.find(row => row.id === entry.id)?.effect),
                normalizeEffect(branches.find(row => row.id === replacement)?.effect)])) return [{ ...limit, affects }];
          const { slots: _changed, ...whole } = limit;
          const unchanged = limit.affects.filter(id => id !== entry.id && id !== replacement);
          return unchanged.length ? [{ ...limit, affects: unchanged }, {
            ...whole, id: canonicalDigest([limit.id, replacement]), affects: [replacement],
          }] : [{ ...whole, affects }];
        }) : rule.detail.unknown,
      } } as Rule);
    } else if (!current.authoring) {
      const index = inventory.findIndex(row => row.id === entry.id);
      if (index >= 0) inventory.splice(index, 1);
    }
  }
  if (superseded.size) for (const [name, claim] of claims) {
    const rule = claim as Rule;
    const replacements = superseded.get(name);
    const branches = rule.detail.branches.map(branch => ({ ...branch,
      depends_on: branch.depends_on?.map(id => {
        const slash = id.lastIndexOf('/');
        if (slash < 0) return replacements?.get(id) ?? id;
        const owner = id.slice(0, slash);
        const next = superseded.get(owner)?.get(id.slice(slash + 1));
        return next ? owner + '/' + next : id;
      }),
    }));
    claims.set(name, { ...rule, detail: { ...rule.detail, branches } });
  }
  const decisions = update(previous.decisions ?? [], current.decisions ?? [], value => {
    const decision = value as { topic: string; scope: string };
    return JSON.stringify([decision.topic, decision.scope]);
  });
  const present = (key: keyof Candidate) => key in previous || key in current;
  const next = { ...current, ...uses, ...edits };
  if (present('inventory')) next.inventory = inventory;
  if (present('claims')) next.claims = [...update(ordinary(previous).filter(claim => !removed.has(ordinaryKey(claim))),
    ordinary(current), claim => JSON.stringify(claim)), ...claims.values()];
  if (present('cells')) next.cells = cells;
  if (present('decisions')) next.decisions = decisions;
  if (present('unknown')) next.unknown = unknown;
  return next;
}

export function revisions(submissions: { revision: number | null; raw: string }[]) {
  const result = new Map<number, Candidate>();
  let current: Candidate | undefined;
  for (const entry of submissions) {
    if (entry.revision === null) continue;
    current = merge(current, JSON.parse(entry.raw));
    result.set(entry.revision, current);
  }
  return { current, result };
}
