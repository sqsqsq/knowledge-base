import type { ConventionContribution, ConventionResult } from '../../ports/conventions.mjs';
import type { CoveragePartition, KnowledgeRevision } from '../../ports/source-coverage.mjs';
import { canonical, canonicalDigest } from '../../shared/values.mjs';
import type { reviewSourceCoverage } from './coverage.mjs';

type Review = ReturnType<typeof reviewSourceCoverage>;
type Outcome = 'selected' | 'excluded' | 'unmatched' | 'empty' | 'limited';
export type CoverageDependency = {
  kind: 'rule' | 'configuration' | 'source' | 'query' | 'permission' | 'evidence';
  key: string;
  revision: string;
};
export type CoverageUsage = {
  reference: string;
  // All values in a managed receipt are translated under the existing domain's disclosure.
  // Partition source and scope are stable identifiers in that domain, not workstation paths.
  partitions: readonly CoveragePartition[];
  locator: string;
  outcome: Outcome;
  fingerprint: string;
  // Each nonempty conjunction is independently sufficient for the original conclusion.
  // Omit when the original receipt cannot identify its complete basis.
  basis?: readonly (readonly CoverageDependency[])[];
  method?: { installation: string; revision?: string };
  knowledge?: KnowledgeRevision;
};
export type CoverageChange = {
  // The enclosing port is already bound to the affected managed domain.
  partitions?: readonly Pick<CoveragePartition, 'source' | 'scope'>[];
  cause: 'changed' | 'withdrawn' | 'removed';
  // Exact prior dependencies that changed, including enumeration dependencies
  // invalidated by additions. Leave empty if the change cannot be narrowed.
  changed: readonly CoverageDependency[];
};
export type CoverageReplay = {
  partitions: readonly CoveragePartition[];
} & (
  | { state: 'visible'; fingerprint: string; outcome: Outcome; complete: boolean }
  | { state: 'removed'; witness: string; complete: boolean }
  | { state: 'limited' }
);
type Awaitable<T> = T | Promise<T>;
export interface CoverageImpactPort {
  // Enumerate original managed validation/adoption receipts under current permission,
  // including receipts with no K member and no W. Omit withheld records entirely.
  uses(change: CoverageChange): Awaitable<Iterable<CoverageUsage>>;
  // Recheck this exact locator and authorized scope with the currently eligible
  // R/configuration or supply a separately witnessed actual source removal.
  replay(use: CoverageUsage): Awaitable<CoverageReplay | undefined>;
}

const scopes = (parts: readonly Pick<CoveragePartition, 'source' | 'scope'>[]) =>
  [...new Set(parts.map(({ source, scope }) => canonical([source, scope])))].sort();
const sameScopes = (left: CoverageReplay['partitions'], right: CoverageUsage['partitions']) =>
  !!left.length && canonical(scopes(left)) === canonical(scopes(right));

// Construct the local handoff from actual W query observations. A managed receipt
// must project these records under its own authorization and attach its own reference.
export function observedCoverageQueries(report: Review) {
  return report.queries.map(({ id, item, query, partitions, replayed }) => ({
    id, item, partitions, locator: query.uses, members: query.members, replayed,
    outcome: (query.coverage !== 'complete' ? 'limited' : query.members.length ? 'selected' : 'empty') as Outcome,
    fingerprint: query.fingerprint,
    basis: replayed && query.coverage === 'complete' && query.fingerprint ?
      [[{ kind: 'query' as const, key: canonicalDigest(['coverage:reverse-use', query.uses, scopes(partitions)]),
        revision: query.fingerprint }]] : undefined,
  }));
}

export function observedCoverageChecks(report: Review) {
  return report.items.map(item => {
    const { source, scope, snapshot } = item.anchor;
    return { id: item.id, locator: item.anchor.id, partitions: [{ source, scope, snapshot }],
      reason: item.assertion.reason, witness: item.assertion.evidence, meaning: item.meaning,
      disposition: item.disposition, candidate: item.candidate, formal: item.formal,
      knowledge: report.formal ?? undefined };
  });
}

function conventionBasis(result: ConventionResult, row: ConventionContribution): CoverageUsage['basis'] {
  const { lookup, evidence } = row;
  if (!lookup || !row.revision || evidence.unresolved || !evidence.origins.length ||
      (row.state !== 'value' && row.state !== 'unmatched')) return;
  const origins = evidence.origins.flatMap(({ origin, positions }) => positions.map(at => ({
    kind: 'evidence' as const, key: canonicalDigest([origin, at.source, at.path, at.lines]),
    revision: canonicalDigest([at.version, at.digest]),
  })));
  const dependencies: CoverageDependency[] = [
    { kind: 'rule', key: row.reference, revision: row.revision },
    ...row.inputs.flatMap(input => input.from === 'rule' && input.state === 'known' ?
      [{ kind: 'rule' as const, key: canonical(input.identity), revision: input.revision }] : []),
    ...origins,
    { kind: 'query', key: canonicalDigest(['coverage:convention-lookup', result.unit, result.site, lookup.table, lookup.key]),
      revision: canonicalDigest([lookup.matches, origins]) },
  ];
  // Reading a selected row takes the same closure proof as proving there is no match.
  return [[...new Map(dependencies.map(dep => [canonical(dep), dep])).values()]];
}

// All real contributions participate, even when recognition produced no edge.
// The managed owner resolves input/evidence dependencies using the actual frame.
export function observedConventionUses(result: ConventionResult) {
  return result.groups.flatMap(group => group.contributions.map(contribution => ({
    site: result.site, unit: result.unit, identity: group.identity, processing: result.processing,
    installation: result.installation, rule: contribution.reference, revision: contribution.revision,
    state: contribution.state, scope: contribution.scope, inputs: contribution.inputs,
    outcome: (contribution.state === 'value' ? 'selected' : contribution.state === 'unmatched' ? 'unmatched' :
      contribution.state === 'outside' ? 'excluded' : 'limited') as Outcome,
    // A contribution may be local while the group has no usable decision.
    result: group.state, lookup: contribution.lookup, evidence: contribution.evidence,
    basis: group.state === contribution.state ? conventionBasis(result, contribution) : undefined,
    fingerprint: canonicalDigest([group.identity, group.state, contribution.state, contribution.value, contribution.scope]),
  })));
}

export async function reviewCoverageImpact(port: CoverageImpactPort, change: CoverageChange) {
  const affected = new Set(scopes(change.partitions ?? []));
  const changed = new Set(change.changed.map(dependency => canonical(dependency)));
  const rows = [];
  for (const use of await port.uses(change)) {
    const contained = scopes(use.partitions);
    const intersects = !affected.size || !contained.length || contained.some(part => affected.has(part));
    const hitsDependency = use.basis?.some(basis => basis.some(dependency => changed.has(canonical(dependency))));
    const needsClosure = use.outcome === 'unmatched' || use.outcome === 'empty';
    const independent = !!change.changed.length && use.basis?.some(basis =>
      basis.length > 0 && (!needsClosure || basis.some(dependency => dependency.kind === 'query')) &&
      basis.every(dependency => !changed.has(canonical(dependency))));
    const hasLocalBasis = !!use.basis?.some(basis => basis.length > 0);
    const original = { reference: use.reference, knowledge: use.knowledge, outcome: use.outcome };
    if (!intersects && !hitsDependency || independent && change.cause !== 'withdrawn' && use.outcome !== 'limited') {
      rows.push({ ...original, action: 'preserve' as const,
        reason: !intersects && !hitsDependency ? 'unrelated_scope' : 'independent_basis' });
      continue;
    }
    const now = await port.replay(use);
    const expanded = !hasLocalBasis || !contained.length;
    if (!now || now.state === 'limited' || !sameScopes(now.partitions, use.partitions)) {
      rows.push({ ...original, action: change.cause === 'withdrawn' ? 'limit' as const : 'recheck' as const,
        reason: 'unavailable_or_different_scope', expanded });
    } else if (now.state === 'removed' && change.cause === 'removed' && now.complete && now.witness) {
      rows.push({ ...original, action: 'retire' as const, reason: 'witnessed_removal', expanded });
    } else if (now.state === 'visible' && now.complete && now.outcome !== 'limited' &&
        now.outcome === use.outcome && now.fingerprint === use.fingerprint) {
      rows.push({ ...original, action: 'preserve' as const, reason: 'replayed_equivalent', expanded });
    } else {
      rows.push({ ...original, action: change.cause === 'withdrawn' ? 'limit' as const : 'recheck' as const,
        reason: 'outcome_or_basis_changed', expanded });
    }
  }
  return rows;
}
