import type { ConventionEvidence, EvidenceSummary, OriginPosition } from '../../ports/conventions.mjs';
import { canonical } from '../../shared/values.mjs';
import { normalized } from './format.mjs';

type Lineage = { roots: Map<string, OriginPosition[]>; trace: Map<string, ConventionEvidence> };

export function conventionEvidence(catalog: readonly ConventionEvidence[]) {
  const byId = new Map<string, ConventionEvidence | undefined>();
  for (const item of catalog) {
    if (!byId.has(item.id)) byId.set(item.id, item);
    else if (canonical(byId.get(item.id)) !== canonical(item)) byId.set(item.id, undefined);
  }
  const resolving = new Set<string>();
  const resolved = new Map<string, Lineage | undefined>();
  function lineage(id: string): Lineage | undefined {
    if (resolved.has(id)) return resolved.get(id);
    const item = byId.get(id);
    if (!item || resolving.has(id)) return;
    resolving.add(id);
    const trace = new Map([[id, item]]);
    const roots = new Map<string, OriginPosition[]>();
    let valid: boolean;
    if ('origin' in item) {
      const { origin, at } = item;
      valid = !!(origin && at?.source && at.snapshot && at.version && at.path && at.digest);
      if (valid) roots.set(origin, [at]);
    } else {
      const parents = item.parents.map(lineage);
      valid = parents.length > 0 && parents.every(parent => parent !== undefined);
      if (valid) for (const parent of parents as Lineage[]) {
        for (const [key, row] of parent.trace) trace.set(key, row);
        for (const [root, positions] of parent.roots) roots.set(root, [...roots.get(root) ?? [], ...positions]);
      }
    }
    resolving.delete(id);
    const answer = valid ? { roots, trace } : undefined;
    resolved.set(id, answer);
    return answer;
  }
  function summary(ids: readonly string[]): EvidenceSummary {
    const origins = new Map<string, { origin: string; references: string[]; positions: OriginPosition[] }>();
    const trace = new Map<string, ConventionEvidence>();
    const references: string[] = [];
    let unresolved = false;
    for (const id of [...new Set(ids)].sort()) {
      const answer = lineage(id);
      if (!answer) {
        unresolved = true;
        continue;
      }
      references.push(id);
      for (const [key, item] of answer.trace) trace.set(key, item);
      for (const [origin, positions] of answer.roots) {
        const group = origins.get(origin) ?? { origin, references: [], positions: [] };
        group.references.push(id);
        group.positions.push(...positions);
        origins.set(origin, group);
      }
    }
    return {
      references, unresolved,
      origins: [...origins.keys()].sort().map(key => {
        const group = origins.get(key)!;
        return { ...group, positions: normalized(group.positions) };
      }),
      trace: [...trace.keys()].sort().map(key => trace.get(key)!),
    };
  }
  function supports(ids: readonly string[]) {
    return ids.length > 0 && ids.every(id => lineage(id)) &&
      ids.some(id => byId.get(id)?.route === 'native' || byId.get(id)?.route === 'managed');
  }
  return { summary, supports };
}

export function summarizeConventionEvidence(catalog: readonly ConventionEvidence[], references: readonly string[]) {
  return conventionEvidence(catalog).summary(references);
}
