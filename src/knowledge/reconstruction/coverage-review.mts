import type { CoveredMeaning, KnowledgeRevision, SourceAssertion } from '../../ports/source-coverage.mjs';
import { canonical, digest } from '../../shared/values.mjs';
import { claimKey, ruleInput, usesFor } from '../projection/clauses.mjs';
import { availableBases } from '../model/result-support.mjs';
import { ruleLimitations } from '../judgment/decide.mjs';
import { normalizeEffect, object, unique } from '../model/semantics.mjs';
import { objectType } from '../model/vocabulary.mjs';
import type { Page, RecordPage } from '../records.mjs';

export type CoverageReference = { page: string; record: string; member: string; fingerprint: string };
export type CoverageFinding = {
  state: 'traced' | 'missing' | 'description_only' | 'mismatch' | 'unsupported' | 'unobserved' | 'conflict';
  members: CoverageReference[];
  differences: string[];
};
type Edge = { rel: string; from: string; to: string; role?: string; scope?: string; qualifier?: string;
  refs: string[]; page: Page; member: string; value: unknown };

function predicate(value: unknown): unknown {
  if (!object(value)) return value;
  const ordered = (parts: unknown[]) => unique(parts.map(part => canonical(part))).map(part => JSON.parse(part));
  const terms = Object.entries(value).flatMap(([key, part]) => {
    if (key === 'always' && part === true) return [];
    if (key === 'all' && Array.isArray(part)) return part.map(predicate).flatMap(term => {
      if (object(term) && term.always === true) return [];
      return object(term) && Array.isArray(term.all) ? term.all : [term];
    });
    if (key === 'any' && Array.isArray(part)) {
      const alternatives = ordered(part.map(predicate));
      return alternatives.length === 1 ? alternatives : [{ any: alternatives }];
    }
    if (key === 'not') return [{ not: predicate(part) }];
    return [{ [key]: Array.isArray(part) && part.every(item => !object(item)) ? ordered(part) : part }];
  });
  const all = ordered(terms);
  return all.length === 0 ? { always: true } : all.length === 1 ? all[0] : { all };
}

const isCurrent = (status?: string) => !['retired', 'superseded', 'withdrawn', 'rejected', 'invalid'].includes(status ?? '');
const ref = (page: Page, member: string, value: unknown): CoverageReference =>
  ({ page: page.path, record: page.record.id, member, fingerprint: digest(canonical(value)) });

export function inspectCoverage(pages: Page[], revision?: KnowledgeRevision) {
  const records = pages.map(page => page.record);
  const byId = new Map(records.map(record => [record.id, record]));
  const expand = usesFor(records.filter(record => isCurrent(record.status)));
  const objects = new Set(records.filter(record => !!objectType(record.type) && isCurrent(record.status))
    .flatMap(record => [record.id, ...(record.scenarios ?? []).map(scenario => scenario.id)]));
  const edges: Edge[] = [];
  for (const page of pages) {
    const { record } = page;
    if (!isCurrent(record.status)) continue;
    for (const link of record.links ?? []) if (isCurrent(link.status)) {
      edges.push({ rel: link.rel, from: record.id, to: link.to, scope: link.scope, role: link.role, qualifier: link.qualifier,
        refs: link.evidence, page, member: record.id + '/' + link.id, value: link });
    }
    for (const scenario of record.scenarios ?? []) for (const target of [scenario.uses].flat()) {
      edges.push({ rel: 'uses', from: scenario.id, to: target, refs: scenario.evidence,
        page, member: scenario.id, value: scenario });
    }
  }
  const edgesFrom = Map.groupBy(edges, row => row.from);
  const clauses = Map.groupBy(pages.flatMap(page => !isCurrent(page.record.status) ? [] :
    (page.record.claims ?? []).filter(clause => isCurrent(clause.status)).map(clause => ({ page, clause }))),
  ({ page }) => page.record.controls);
  const descriptions = Map.groupBy(pages.flatMap(page => (page.record.fields ?? []).filter(field => isCurrent(field.status))
    .flatMap(field => field.evidence.map(evidence => ({
      evidence, member: ref(page, page.record.id + '/' + field.id, field),
    })))), row => row.evidence);

  function compare(assertion: SourceAssertion, proofs: RecordPage[]): CoverageFinding {
    if (!('meaning' in assertion) || !proofs.length) {
      return { state: 'unobserved', members: [], differences: ['source_basis'] };
    }
    const meaning = assertion.meaning;
    const checked = proofs.filter(proof => {
      const resolved = byId.get(proof.id);
      return resolved?.type === 'Evidence' && isCurrent(resolved.status) &&
        resolved.source === proof.source && resolved.version === proof.version &&
        resolved.location === proof.location && resolved.digest === proof.digest;
    });
    const supported = new Set(checked.map(proof => proof.id));
    const cites = (refs: string[]) => refs.some(id => supported.has(id));
    const covers = (refs: string[]) => proofs.every(proof => supported.has(proof.id) && refs.includes(proof.id));
    const fieldRefs = [...new Map(checked.flatMap(proof => descriptions.get(proof.id) ?? [])
      .map(row => [row.member.member, row.member])).values()];
    const absent = (differences: string[]): CoverageFinding => ({
      state: fieldRefs.length ? 'description_only' : 'missing', members: fieldRefs, differences,
    });
    if (meaning.kind === 'relation') {
      const matches = (edgesFrom.get(meaning.from) ?? []).filter(edge => edge.to === meaning.to && edge.rel === meaning.relation);
      const claimed = matches.filter(edge => edge.role === meaning.role && edge.qualifier === meaning.qualifier &&
        (meaning.scope === undefined || edge.scope === meaning.scope));
      const exact = claimed.filter(edge => covers(edge.refs));
      const refs = (rows: Edge[]) => rows.map(edge => ref(edge.page, edge.member, edge.value));
      if (exact.length && objects.has(meaning.from) && objects.has(meaning.to)) {
        return { state: 'traced', members: refs(exact), differences: [] };
      }
      if (claimed.length) return { state: 'unsupported', members: refs(claimed),
        differences: exact.length ? ['endpoint'] : ['witness'] };
      const reverse = (edgesFrom.get(meaning.to) ?? []).filter(edge =>
        edge.to === meaning.from && edge.rel === meaning.relation && cites(edge.refs));
      if (reverse.length) return { state: 'mismatch', members: refs(reverse), differences: ['direction'] };
      const other = matches.filter(edge => cites(edge.refs));
      return other.length ? { state: 'mismatch', members: refs(other), differences: ['role_scope_or_qualifier'] } :
        absent(['relation']);
    }
    const expected = normalizeEffect(meaning.effect);
    if (!expected) return { state: 'unobserved', members: [], differences: ['source_effect'] };
    const nearby = (clauses.get(meaning.controls) ?? []).flatMap(({ page, clause }) => {
      const rule = ruleInput(page.record, clause, undefined, expand);
      if (rule.event !== meaning.event) return [];
      const misses = pointDifferences(meaning, rule, clause.premises, clause.order);
      return [{ reference: ref(page, claimKey(page.record, clause), { clause, rule }),
        misses, effect: normalizeEffect(clause.effect), refs: clause.evidence, rule }];
    });
    const exactPoint = nearby.filter(row => !row.misses.length);
    const supportedPoint = exactPoint.filter(row => cites(row.refs));
    if (!supportedPoint.length) {
      const grounded = nearby.filter(row => cites(row.refs));
      if (grounded.length) return { state: 'mismatch', members: grounded.map(row => row.reference),
        differences: unique(grounded.flatMap(row => row.misses)) };
      return exactPoint.length ? { state: 'unsupported', members: exactPoint.map(row => row.reference),
        differences: ['witness'] } : absent(['clause']);
    }
    // Several clauses can carry different slots of the same effect at the same point.
    const members = supportedPoint.map(row => row.reference);
    const scoped = supportedPoint.some(row => row.rule.support || row.rule.slotLimits);
    const cited = new Set<string>();
    const available = (id: string) => {
      const proof = byId.get(id);
      return proof?.type === 'Evidence' && isCurrent(proof.status);
    };
    const differences = Object.entries(expected).flatMap(([slot, value]) => {
      const observed = exactPoint.flatMap(row => row.effect && Object.hasOwn(row.effect, slot) ? [row.effect[slot]] : []);
      const present = supportedPoint.filter(row => row.effect && Object.hasOwn(row.effect, slot));
      if (!present.length || observed.some(other => canonical(value) !== canonical(other))) return ['effect.' + slot];
      if (!scoped) return [];
      let traced = false;
      for (const { rule } of present) {
        if (Object.hasOwn(rule.slotLimits ?? {}, slot)) continue;
        const groups = rule.support ? availableBases(rule.support, slot, available) : [rule.evidence];
        for (const group of groups) if (cites(group) && (rule.support || group.every(available))) {
          traced = true;
          for (const id of group) cited.add(id);
        }
      }
      return traced ? [] : ['basis.' + slot];
    });
    if (differences.length) return { state: differences.some(key => key.startsWith('effect.')) ? 'mismatch' : 'unsupported', members, differences };
    const used = scoped ? [...cited] : supportedPoint.flatMap(row => row.refs);
    if (!covers(used) || !objects.has(meaning.controls) || !objects.has(meaning.use)) {
      return { state: 'unsupported', members, differences: ['witness_or_endpoint'] };
    }
    return { state: 'traced', members, differences: [] };
  }

  return { revision, compare, hasRoot: (id: string) => objects.has(id) };
}

function pointDifferences(expected: Extract<CoveredMeaning, { kind: 'rule' }>,
    actual: ReturnType<typeof ruleInput>, premises: string[] = [], order?: string) {
  const differences: string[] = [];
  if (!actual.use?.includes(expected.use)) differences.push('use');
  for (const key of ['scope', 'stage', 'time_basis', 'zone'] as const) {
    if (actual[key] !== expected[key]) differences.push(key);
  }
  if (canonical(unique(actual.state ?? [])) !== canonical(unique(expected.state ?? []))) differences.push('state');
  if (canonical(predicate(actual.when)) !== canonical(predicate(expected.when))) differences.push('condition');
  if (canonical(predicate(actual.within)) !== canonical(predicate(expected.within))) differences.push('within');
  if (canonical(unique(premises)) !== canonical(unique(expected.premises ?? []))) differences.push('premises');
  if (order !== expected.order) differences.push('order');
  if (ruleLimitations(actual).length || !['implementation', 'observation', 'requirement'].includes(actual.kind)) {
    differences.push('qualification');
  }
  return differences;
}
