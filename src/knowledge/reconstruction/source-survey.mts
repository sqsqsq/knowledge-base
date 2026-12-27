import { canonical, digest } from '../../shared/values.mjs';
import type { Query } from '../../investigation/advance.mjs';
import type { Range, Row, Scan, Work } from './inventory.mjs';
import type { LocalObservation } from './local-observations.mjs';
import { matchesUseTarget } from './flow.mjs';

export type RawSurvey = 'readable' | 'empty' | 'not_read' | 'encoding' | 'over_budget' | 'unavailable' |
  'missing_history' | 'denied' | 'generated';
export type PartitionInput = {
  source: string;
  snapshot: string;
  scope: string;
  listed: boolean;
  files?: Record<string, string | null>;
  limits?: readonly string[];
};
type Member = {
  source: string;
  path: string;
  version: string | null;
  syntax: string;
  raw: RawSurvey;
  localLimits: string[];
};
type Partition = Omit<PartitionInput, 'files' | 'limits'> & { members: Member[]; limits: string[] };
export type SourceSurvey = { processing: string; partitions: Partition[] };

const address = (source: string, path: string) => canonical([source, path]);
const ordered = (values: readonly string[] = []) => [...new Set(values)].sort();
const order = <T,>(values: T[], key: (row: T) => string) =>
  values.sort((a, b) => key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0);

// Membership comes from the sealed source listing, including files ignored by an analysis work item.
export function surveySources(processing: string, partitions: PartitionInput[], ranges: Range[]): SourceSurvey {
  const reports = new Map(ranges.map(row => [canonical([row.source, row.snapshot, row.path]), row]));
  return { processing, partitions: order(partitions.map(({ files, limits, ...partition }) => ({
    ...partition,
    listed: partition.listed && files !== undefined,
    limits: ordered(limits),
    members: Object.entries(files ?? {}).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([path, version]) => {
      const range = reports.get(canonical([partition.source, partition.snapshot, path]));
      return { source: partition.source, path, version, syntax: range?.status ?? 'not_scanned',
        raw: version && range?.raw ? range.raw : 'not_read', localLimits: ordered(range?.localLimits) };
    }),
  })), row => row.source) };
}

export function independentMaterial(survey: SourceSurvey, question: string) {
  return { question, processing: survey.processing, partitions: survey.partitions.map(partition => ({
    source: partition.source, snapshot: partition.snapshot, listed: partition.listed, limits: partition.limits,
    members: partition.members.map(({ path, version, raw }) => ({ path, version, raw })),
  })) };
}

type Requirement = {
  kind: 'raw' | 'unmatched' | 'observation';
  source: string;
  path: string;
  snapshot: string;
  version: string | null;
  work: Work;
  observations?: string[];
};

// These work items supplement the exit work items. They have no synthetic exit or evidence.
export function sourceRequirements(survey: SourceSurvey, scan: Pick<Scan, 'inventory' | 'locations'>,
    local: LocalObservation[] = []): Requirement[] {
  const byFile = new Map<string, Row[]>();
  const refs = new Map<string, string[]>();
  for (const row of scan.inventory) {
    if (!row.source || !row.path || row.by !== 'scan') continue;
    const key = address(row.source, row.path);
    const group = byFile.get(key) ?? [];
    group.push(row);
    byFile.set(key, group);
  }
  for (const ref of scan.locations) {
    if (!ref.digest) continue;
    const key = address(ref.source, ref.path);
    const group = refs.get(key) ?? [];
    group.push(ref.id);
    refs.set(key, group);
  }
  const requirements: Requirement[] = [];
  const localByFile = new Map<string, LocalObservation[]>();
  for (const row of local) {
    const key = canonical([row.at.source, row.at.snapshot, row.at.path]);
    const group = localByFile.get(key) ?? [];
    group.push(row);
    localByFile.set(key, group);
  }
  for (const partition of survey.partitions) for (const member of partition.members) {
    const { source, path, version } = member;
    const { snapshot } = partition;
    const key = address(source, path);
    const rows = byFile.get(key) ?? [];
    const base = { source, path, version, snapshot };
    const where = source + '/' + path;
    if (member.raw !== 'empty' && (member.syntax !== 'scanned' || !rows.some(row => row.kind === 'exit') ||
        member.localLimits.length)) {
      requirements.push({ kind: 'raw', ...base, work: {
        item: digest(canonical(['raw', source, path])),
        investigation: { kind: 'raw', source, path },
        question: '核对 ' + where + ' 的原文及未查清的结构、效果或使用位置',
        rows: ordered(rows.map(row => row.id)), evidence: ordered(refs.get(key)),
      } });
    }
    for (const row of rows) {
      if ((row.kind !== 'use' && row.kind !== 'message') || row.matches?.length !== 0) continue;
      requirements.push({ kind: 'unmatched', ...base, work: {
        item: digest(canonical(['unmatched', row.id])),
        investigation: { kind: 'unmatched', source, path, site: row.id },
        question: '核对 ' + where + ':' + row.line + ' 尚未匹配的另一端及接线条件',
        rows: [row.id], evidence: ordered(row.evidence),
      } });
    }
    const bySite = new Map<string, Requirement>();
    for (const row of localByFile.get(canonical([source, snapshot, path])) ?? []) {
      if (row.by !== 'managed') continue;
      let requirement = bySite.get(row.site);
      if (!requirement) {
        requirement = { kind: 'observation', ...base, observations: [], work: {
          item: digest(canonical(['observation', row.site])),
          investigation: { kind: 'observation', source, path, site: row.site },
          question: '核对 ' + where + ':' + row.at.line + ' 的局部观察、前提和能区分结果的反例',
          rows: [], evidence: [],
        } };
        bySite.set(row.site, requirement);
        requirements.push(requirement);
      }
      requirement.observations!.push(row.id);
      requirement.work.evidence = ordered([...requirement.work.evidence, ...row.evidence]);
    }
  }
  return order(requirements, row => row.work.item);
}

export function compareSurvey(previous: SourceSurvey, current: SourceSurvey) {
  const before = new Map(previous.partitions.map(row => [row.source, row]));
  const after = new Map(current.partitions.map(row => [row.source, row]));
  const changes: { source: string; path?: string; kind: 'added' | 'removed' | 'changed' | 'unknown';
    before?: Member; after?: Member }[] = [];
  for (const source of ordered([...before.keys(), ...after.keys()])) {
    const prior = before.get(source);
    const next = after.get(source);
    if (!prior || !next || prior.scope !== next.scope) {
      // There is no common authorized listing from which to infer member additions or deletions.
      changes.push({ source, kind: 'unknown' });
      continue;
    }
    if (canonical([prior.listed, prior.limits]) !== canonical([next.listed, next.limits])) {
      changes.push({ source, kind: 'unknown' });
    }
    const old = new Map(prior.members.map(row => [row.path, row]));
    const now = new Map(next.members.map(row => [row.path, row]));
    for (const path of ordered([...old.keys(), ...now.keys()])) {
      const from = old.get(path);
      const to = now.get(path);
      if (!to && (!next.listed || next.limits.length)) {
        changes.push({ source, kind: 'unknown' });
      } else if (!to) {
        changes.push({ source, path, kind: 'removed', before: from });
      } else if (!from) {
        changes.push({ source, path, kind: prior.listed && !prior.limits.length ? 'added' : 'unknown', after: to });
      } else if (!from.version || !to.version || canonical(from) !== canonical(to) || previous.processing !== current.processing) {
        changes.push({ source, path, kind: from.version && to.version ? 'changed' : 'unknown', before: from, after: to });
      }
    }
  }
  return [...new Map(changes.map(change => [canonical(change), change])).values()];
}

export function matchesUse(row: Row, name: string) {
  return matchesUseTarget(row, name) || row.kind === 'event' && (row.on === name || row.target === name) ||
    row.kind === 'message' && (row.target === name || row.name === name || !!row.version && row.name + '.' + row.version === name);
}

export function matchesLocalUse(row: LocalObservation, name: string) {
  return row.fact.kind === 'use' && row.fact.target === name || row.fact.kind === 'message' &&
    (row.fact.name === name || !!row.fact.version && row.fact.name + '.' + row.fact.version === name);
}

// A complete result closes only this exact bounded inventory lookup. It does not attest runtime wiring.
export function sourceUses(survey: SourceSurvey, rows: Row[], name: string, local: LocalObservation[] = []) {
  const visible = new Map(survey.partitions.flatMap(part => part.members.map(member =>
    [address(member.source, member.path), { member, snapshot: part.snapshot }] as const)));
  const matched = order(rows.filter(row => row.by === 'scan' && !!row.source && !!row.path &&
    visible.has(address(row.source, row.path)) && matchesUse(row, name)), row => row.id);
  const localMatches = order(local.filter(row => visible.get(address(row.at.source, row.at.path))?.snapshot === row.at.snapshot &&
    matchesLocalUse(row, name)), row => row.id);
  const production = localMatches.filter(row => row.material === undefined || row.material === 'production');
  const members = matched.map(({ evidence: _evidence, ...row }) => ({
    id: row.id, value: canonical([row, visible.get(address(row.source!, row.path!))!.member.version]),
  }));
  for (const row of production) {
    if (row.by !== 'managed') continue;
    const { at, fact, premises, limits, material, method, site } = row;
    const stable = [fact, premises, limits, material, method, row.basis.map(ref => [ref.role, ref.at.path, ref.at.line])];
    members.push({ id: digest(canonical([site, stable])), value: canonical([
      stable, visible.get(address(at.source, at.path))!.member.version,
      row.basis.map(ref => visible.get(address(ref.at.source, ref.at.path))?.member.version),
    ]) });
  }
  const unresolved = survey.partitions.flatMap(partition => partition.members.filter(row =>
    row.raw !== 'empty' && (row.raw !== 'readable' || row.syntax !== 'scanned' || row.localLimits.length)));
  const complete = survey.partitions.length > 0 &&
    survey.partitions.every(partition => partition.listed && !partition.limits.length) &&
    !unresolved.length;
  const scope = survey.partitions.map(partition => ({
    source: partition.source, scope: partition.scope, snapshot: partition.snapshot,
    listed: partition.listed, limits: partition.limits, members: partition.members.length,
  }));
  const query: Query = { id: name, coverage: complete ? 'complete' : 'limited',
    value: canonical([survey.processing, scope.map(({ snapshot: _, members: _count, ...part }) => part), unresolved]),
    members: order([...new Map(members.map(row => [row.id, row])).values()], row => row.id) };
  return { query, scope, members: matched, localMatches, unresolved, status: complete ? 'ok' : 'needs_more' };
}
