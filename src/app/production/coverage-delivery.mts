import type { CoverageQuestion, KnowledgeRevision } from '../../ports/source-coverage.mjs';
import { canonical, canonicalDigest, Problem } from '../../shared/values.mjs';
import { observedCoverageChecks, observedCoverageQueries } from './coverage-impact.mjs';
import type { reviewSourceCoverage } from './coverage.mjs';
import { citations, dependencies, owners } from '../../knowledge/ownership.mjs';
import { fieldReferences } from '../../knowledge/projection/formal-identity.mjs';
import type { Changes, Difference, Page, RecordPage } from '../../knowledge/records.mjs';

type Review = ReturnType<typeof reviewSourceCoverage>;

export function coverageDelivery(review: Review) {
  const held = new Set<string>();
  for (const item of review.items) {
    const finding = item.candidate;
    if (!finding || finding.state !== 'mismatch' && finding.state !== 'conflict') continue;
    for (const member of finding.members) {
      if (!item.formal?.members.some(row =>
        row.member === member.member && row.fingerprint === member.fingerprint)) held.add(member.record);
    }
  }
  const checks = observedCoverageChecks(review).filter(item => item.disposition !== 'unresolved');
  const queries = observedCoverageQueries(review);
  const questions = new Map(review.items.map(item => [item.id, item.questions]));
  const pending = review.items.filter(item => item.disposition !== 'excluded' &&
    (item.candidate?.state !== 'traced' || item.candidate.members.some(member => held.has(member.record))));
  const recheck = pending.flatMap(item => {
    const { source, scope, snapshot } = item.anchor;
    const entry = { id: item.id, partition: { source, scope, snapshot }, meaning: item.meaning };
    return item.questions.length ? item.questions.map(question => ({ ...entry, question })) : [entry];
  }).concat(review.retained);
  return {
    fingerprint: canonicalDigest([review.sourceCoverageV, review.pin, review.processing, review.restricted,
      review.candidateRevision, review.formal, checks, queries, review.retained,
      pending.map(item => [item.id, item.issue, item.questions, item.anchor.raw]), [...held].sort()]),
    held: [...held].sort(),
    checks: checks.map(row => ({
      id: row.id, partitions: row.partitions, disposition: row.disposition, meaning: row.meaning,
      questions: questions.get(row.id),
      candidate: row.candidate?.state, members: row.candidate?.members.map(member => member.member),
    })),
    queries: queries.map(({ id, item, locator, outcome, fingerprint, replayed, partitions, basis }) =>
      ({ id, item, locator, outcome, fingerprint, replayed, partitions, basis })),
    pending: pending.map(item => item.id).concat(review.retained.map(item => item.id)).sort(),
    recheck,
    restricted: review.restricted,
  };
}

export type CoveragePreparation = ReturnType<typeof coverageDelivery>;

function members(row: RecordPage) {
  return [...row.claims ?? [], ...row.links ?? [], ...row.states ?? [],
    ...row.premises ?? [], ...row.scenarios ?? []].map(member => member.id);
}

function exactReferences(records: RecordPage[]) {
  const fields = fieldReferences(records);
  const global = new Map<string, string>();
  const local = new Map<string, Set<string>>();
  for (const row of records) {
    global.set(row.id, row.id);
    for (const scenario of row.scenarios ?? []) global.set(scenario.id, row.id);
    local.set(row.id, new Set(members(row)));
  }
  return (from: string, reference: string) => {
    const matched = fields(from, reference);
    if (matched.length) return { record: matched[0]!.page, fields: matched.map(field => field.id) };
    const parts = reference.split('/');
    if (parts.length >= 2) {
      const [record, member] = parts.slice(-2) as [string, string];
      const scoped = local.get(record);
      if (scoped) return scoped.has(member) ? { record } : undefined;
      const owner = global.get(member);
      return owner ? { record: owner } : undefined;
    }
    const owner = global.get(reference) ?? (local.get(from)?.has(reference) ? from : undefined);
    return owner ? { record: owner } : undefined;
  };
}

/** Select whole records, keeping the official version of every held record. */
export function selectPreparation(previous: Page[], proposed: Difference[], excluded: Iterable<string> = []) {
  const official = previous.map(page => page.record);
  const owner = owners([...official, ...proposed.map(change => change.after)]);
  const proposedPages = new Map(official.map(row => [row.id, row]));
  for (const { after } of proposed) proposedPages.set(after.id, after);
  const proposedFields = fieldReferences(proposedPages.values());
  const previouslyResolved = exactReferences(official);
  const byId = new Map(proposed.map(change => [change.id, change]));
  const dependents = new Map<string, Set<string>>();
  const held = new Set<string>();
  const limits: { id: string; reason: 'pending' | 'requires_held' | 'shared_action' | 'still_referenced'; related?: string;
    reference?: string }[] = [];
  function hold({ id, ...limit }: typeof limits[number]) {
    if (held.has(id)) return;
    held.add(id);
    limits.push({ id, ...limit });
  }
  for (const id of excluded) hold({ id, reason: 'pending' });
  for (const { id, after } of proposed) for (const reference of [...dependencies(after), ...citations(after)]) {
    const upstream = proposedFields(id, reference)[0]?.page ?? owner(reference);
    if (!upstream || upstream === id) continue;
    const readers = dependents.get(upstream) ?? new Set();
    readers.add(id);
    dependents.set(upstream, readers);
  }
  const actions = new Map<string, Set<string>>();
  for (const { id, after, before } of proposed) for (const row of [after, before]) {
    if (!row?.controls) continue;
    for (const claim of row.claims ?? []) {
      const event = claim.event ?? row.event;
      if (!event || claim.effect === undefined) continue;
      const at = canonical([row.controls, event]);
      const rules = actions.get(at) ?? new Set();
      rules.add(id);
      actions.set(at, rules);
    }
  }
  let closing = true;
  while (closing) {
    const prior = held.size;
    for (const id of held) for (const reader of dependents.get(id) ?? []) {
      hold({ id: reader, reason: 'requires_held', related: id });
    }
    for (const rules of actions.values()) {
      const related = [...rules].find(id => held.has(id));
      if (related) for (const id of rules) hold({ id, reason: 'shared_action', related });
    }
    const accepted = new Map(official.map(row => [row.id, row]));
    for (const { id, after } of proposed) if (!held.has(id)) accepted.set(id, after);
    const selected = [...accepted.values()];
    const resolve = exactReferences(selected);
    for (const row of selected) for (const reference of dependencies(row)) {
      const upstream = previouslyResolved(row.id, reference);
      if (!upstream || !byId.has(upstream.record)) continue;
      const current = resolve(row.id, reference);
      if (!current || upstream.fields?.some(field => !current.fields?.includes(field))) {
        hold({ id: upstream.record, reason: 'still_referenced', related: row.id, reference });
      }
    }
    closing = held.size !== prior;
  }
  const admitted = proposed.filter(change => !held.has(change.id));
  const referenced = new Set(admitted.flatMap(change => citations(change.after)));
  const eligible = held.size ? admitted.filter(change => change.before || change.after.type !== 'Evidence' ||
    referenced.has(change.id)) : admitted;
  const records = new Map(official.map(row => [row.id, row]));
  for (const { id, after } of eligible) records.set(id, after);
  return { eligible, held, records: [...records.values()], limits };
}

export function preparationSelection(official: Page[], changes: Changes, coverage?: CoveragePreparation) {
  return selectPreparation(official, [...changes.added, ...changes.modified], [
    ...coverage?.held ?? [], ...changes.blocked?.map(row => row.record) ?? [],
  ]);
}

// Use after reading the requested K revision. Disclosure is bound by the existing
// publication authority to its exact target and audience.
export function coverageGaps(review: Review, formal: KnowledgeRevision,
    disclose: (question: CoverageQuestion, check: string) => string | undefined) {
  if (canonical(review.formal) !== canonical(formal)) {
    throw new Problem('stale_input', '覆盖限制未在同一正式知识修订读回');
  }
  return review.gaps(disclose);
}
