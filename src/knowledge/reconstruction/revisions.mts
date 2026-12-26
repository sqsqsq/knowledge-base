import type { Row } from './inventory.mjs';
import type { Cell, Rule } from './rules.mjs';

export type Claim = {
  subject: string; form?: string; kind: string; scope: string; text: string; evidence: string[];
  detail?: unknown;
};
export type Candidate = {
  workspace: string; task: string; item: string; revision: number; input: string;
  claims?: Claim[]; inventory?: Row[]; cells?: Cell[];
  withdraw?: { id: string; rule?: string; reason: string; kind?: 'cell' | 'unknown'; evidence?: string[] }[];
  decisions?: unknown[]; unknown?: string[];
};

export function rules(candidate?: Candidate) {
  return (candidate?.claims ?? []).filter((claim): claim is Rule => claim.form === 'rule');
}

function update<T>(previous: T[], incoming: T[], identify: (entry: T) => string) {
  const values = new Map(previous.map(entry => [identify(entry), entry]));
  for (const entry of incoming) values.set(identify(entry), entry);
  return [...values.values()];
}

export function merge(previous: Candidate | undefined, current: Candidate): Candidate {
  if (!previous || !(previous.inventory || current.inventory || previous.cells || current.cells ||
      previous.withdraw || current.withdraw || rules(previous).length || rules(current).length)) {
    if (!previous) return current;
    return { ...current, ...(previous.unknown && !current.unknown ? { unknown: previous.unknown } : {}),
      ...(previous.decisions && !current.decisions ? { decisions: previous.decisions } : {}) };
  }
  const claims = new Map<string, Claim>(rules(previous).map(claim => [claim.subject, claim]));
  const ordinary = (candidate: Candidate) => candidate.claims?.filter(claim => claim.form !== 'rule') ?? [];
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
  const inventory = update(previous.inventory ?? [], current.inventory ?? [], row => row.id);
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
    if (entry.kind === 'unknown') {
      const index = unknown.indexOf(entry.id);
      if (index >= 0) unknown.splice(index, 1);
    } else if (entry.kind === 'cell') {
      const index = cells.findIndex(cell => cell.id === entry.id);
      if (index >= 0) cells.splice(index, 1);
    } else if (entry.rule) {
      const rule = claims.get(entry.rule) as Rule | undefined;
      if (rule?.form !== 'rule') continue;
      claims.set(entry.rule, { ...rule, detail: {
        ...rule.detail, branches: rule.detail.branches.filter(branch => branch.id !== entry.id),
      } } as Rule);
    } else {
      const index = inventory.findIndex(row => row.id === entry.id);
      if (index >= 0) inventory.splice(index, 1);
    }
  }
  const decisions = update(previous.decisions ?? [], current.decisions ?? [], value => {
    const decision = value as { topic: string; scope: string };
    return JSON.stringify([decision.topic, decision.scope]);
  });
  const present = (key: keyof Candidate) => key in previous || key in current;
  const next = { ...current };
  if (present('inventory')) next.inventory = inventory;
  if (present('claims')) next.claims = [...update(ordinary(previous), ordinary(current), claim => JSON.stringify(claim)), ...claims.values()];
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
