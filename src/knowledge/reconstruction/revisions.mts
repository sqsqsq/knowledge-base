import type { Row } from './inventory.mjs';
import type { Cell, Rule } from './rules.mjs';
import type { ConventionUseReference } from '../../ports/convention-installation.mjs';
import { canonical, canonicalDigest } from '../../shared/values.mjs';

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
  for (const incoming of rules(current)) {
    const existing = claims.get(incoming.subject);
    if (existing?.form === 'rule' && incoming.form === 'rule') {
      const old = existing as Rule;
      const next = incoming as Rule;
      claims.set(next.subject, {
        ...next, detail: { ...old.detail, ...next.detail, stateless: next.detail.stateless,
          unknown: update(old.detail.unknown ?? [], next.detail.unknown ?? [], limit => limit.id),
          branches: update(old.detail.branches, next.detail.branches, branch => branch.id) },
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
          return affects.length ? [{ ...limit, affects }] : [];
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
