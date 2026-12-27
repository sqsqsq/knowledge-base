import { surveySources, sourceUses } from '../../knowledge/reconstruction/source-survey.mjs';
import type { Scan } from '../../knowledge/inventory.mjs';
import { sourceSnapshot } from '../../ports/source.mjs';
import { canonical, canonicalDigest, digest, Problem } from '../../shared/values.mjs';
import { localPositions, verifyLocalObservations, type RawText } from '../../knowledge/reconstruction/local-observations.mjs';
import type { History, SourceVersion } from './item.mjs';
import type { Production } from './io.mjs';

export function sourceSurvey(guide: string, sources: SourceVersion[], ranges: Scan['ranges']) {
  return surveySources(guide, sources.map(source => ({
    source: source.id, snapshot: sourceSnapshot(source), files: source.files, listed: source.files !== undefined,
    scope: digest(canonical([source.kind, source.root, source.managed?.scope, source.selection?.version,
      source.selection?.paths.slice().sort()])),
    limits: source.limits,
  })), ranges);
}

export function useFingerprint(query: ReturnType<typeof sourceUses>['query']) {
  return canonicalDigest(query);
}

export function verifyReading(io: Production['sources'], history: History, batch: unknown) {
  const { task } = history;
  const bySource = new Map(task.sources.map(source => [source.id, { source, snapshot: sourceSnapshot(source) }]));
  const reads = Map.groupBy(history.observations.filter(row => row.digest && !row.query), row =>
    canonical([row.source, row.path]));
  const provided = new Map<string, RawText>();
  for (const at of localPositions(batch)) {
    const entry = bySource.get(at.source);
    const ref = reads.get(canonical([at.source, at.path]))?.find(row => {
      if (!row.lines) return true;
      const [first, last] = row.lines.split('-').map(Number);
      return at.line >= first! && at.end <= last!;
    });
    if (!entry || !ref) throw new Problem('out_of_scope', '局部观察须引用本工作项实际读过的原文行段');
    if (entry.snapshot !== at.snapshot) throw new Problem('stale_input', '局部观察的来源修订不一致');
    if (provided.has(ref.id)) continue;
    const actual = io.read(task.task, entry.source, ref.path, ref.lines);
    if (actual.observation.id !== ref.id || actual.content === undefined || !ref.version) {
      throw new Problem('stale_input', '通读原文的版本已变化');
    }
    provided.set(ref.id, { source: ref.source, path: ref.path, snapshot: at.snapshot,
      version: ref.version, text: actual.content, lines: ref.lines });
  }
  return verifyLocalObservations(task.task, { by: 'read', method: 'direct', processing: task.guide }, batch,
    [...provided.values()]);
}

export function findInSource(content: string, find: string, lines?: string, remaining?: string[]) {
  if (find.length > 512 || /[\r\n]/.test(find)) throw new Problem('invalid_arguments', '原文查找需要单行文字');
  const start = lines ? Number(lines.split('-')[0]) : 1;
  const hits = [];
  let count = 0;
  for (const [index, line] of content.split(/\r?\n/).entries()) {
    const column = line.indexOf(find);
    if (column < 0) continue;
    count++;
    if (hits.length < 100) hits.push({ line: start + index, column: column + 1 });
  }
  return { find, lines, hits, count, remaining, withinComplete: count === hits.length,
    complete: (!lines || remaining?.length === 0) && count === hits.length };
}
