import { sourceSnapshot } from '../../ports/source.mjs';
import { canonicalDigest, Problem } from '../../shared/values.mjs';
import type { Changes } from '../../knowledge/records.mjs';
import type { Fact, Row, Scan } from '../../knowledge/reconstruction/inventory.mjs';
import type { EvidenceLocation } from '../../knowledge/reconstruction/model.mjs';
import { exitAlternatives, exitDependencies, literalWindows, parsedExits, sourceLines } from '../../knowledge/reconstruction/exploration.mjs';
import type { advance, History, Observation, SourceVersion } from './item.mjs';
import type { Production } from './io.mjs';
import type { review } from './review.mjs';
import { fitsJson, reviewOutput, reviewStartCursor, validateReviewOutput, type ReviewOutput } from './review-output.mjs';
import { originalLocation } from './exploration.mjs';
import { discoverSourceProbes } from './source-discovery.mjs';
import { lineSpan } from '../../knowledge/reconstruction/source-discovery.mjs';

type Read = Production['sources']['read'];
type Coverage = ReturnType<Read>['coverage'];
type ReadNext = ReturnType<typeof advance>['next'];
const maxDetailBytes = 2048;
const maxOriginalBytes = 4096;
const evidenceSection = '/next/evidence';

function location({ source, path, lines, version, digest }: EvidenceLocation) {
  return { source, path, lines, version, digest };
}

function bounded<T>(rows: readonly T[], maximum: number, section: string, tail = false) {
  return { total: rows.length, records: rows.slice(tail ? -maximum : 0, tail ? undefined : maximum)
    .filter(row => fitsJson(row, maxDetailBytes)), section };
}

export function sourceReadGaps(gaps: string[]) {
  if (gaps.length <= 12 && fitsJson(gaps, 8 * 1024)) return { gaps };
  const visible = [...new Set([...gaps.slice(0, 4), ...gaps.slice(-4)])];
  return { gaps: visible.map(text => text.length > 640 ? text.slice(0, 640) + '…' : text),
    gapContext: { total: gaps.length, limited: true, section: '/gaps' } };
}

function evidenceRevision(next: ReadNext) {
  return canonicalDigest(['kb.read-evidence/1', next.item, next.input, next.revision]);
}

export function sourceReadNext(next: ReadNext) {
  if (fitsJson(next.evidence, 8 * 1024)) return next;
  const { evidence, ...step } = next;
  return { ...step, evidenceContext: { limited: true, total: evidence.length, section: evidenceSection,
    cursor: reviewStartCursor(evidenceSection, evidenceRevision(next)) } };
}

export function sourceReadEvidence(identity: { workspace: string; task: string; item: string },
    next: ReadNext, options: ReviewOutput) {
  validateReviewOutput(options);
  if (options.section !== evidenceSection) throw new Problem('invalid_arguments', '原件读取的证据分段无效');
  const page = reviewOutput({ ...identity, result: 'ok', next: { evidence: next.evidence } }, options, evidenceRevision(next));
  return { ...page, item: identity.item, input: next.input, revision: next.revision };
}

function lastFailure(observations: readonly Observation[]) {
  const index = observations.findLastIndex(row => !row.query && !row.digest);
  if (index < 0) return;
  const failed = observations[index]!;
  const later = observations.slice(index + 1).find(row => row.digest && row.source === failed.source &&
    row.path === failed.path && (!row.lines || row.lines === failed.lines));
  return { state: 'not_found' as const, at: location(failed), later: later && location(later) };
}

const entryKey = (row: Row, name: string) => JSON.stringify([row.origin, name]);

function visibleEntryLabels(inventory: Row[], guards: ReadonlyMap<string, Fact>, locations: EvidenceLocation[],
    lines: string[], first: number) {
  const byRef = new Map(locations.map(ref => [ref.id, lineSpan(ref.lines)]));
  const hasSpelling = (point: { evidence: string[] }, text: string) => point.evidence.some(id => {
    const span = byRef.get(id);
    return span && lines.slice(span.line - first, span.end - first + 1).join('\n').includes(text);
  });
  const labels = new Set<string>();
  const entries = inventory.filter(row => row.by === 'scan' && row.kind === 'entry' && row.entry);
  for (const row of entries) {
    if (row.how !== '分派' && hasSpelling(row, row.entry!)) labels.add(entryKey(row, row.entry!));
  }
  // A dispatch label also requires the guard from which the branch name was derived.
  for (const row of entries) {
    if (row.how !== '分派' || !row.name || !row.entry!.endsWith('/' + row.name)) continue;
    const declaration = row.entry!.slice(0, -row.name.length - 1);
    const branch = row.when?.at(-1);
    const guard = branch?.[1] ? guards.get(branch[0]) : undefined;
    if (labels.has(entryKey(row, declaration)) && guard?.test && hasSpelling(guard, guard.test)) {
      labels.add(entryKey(row, row.entry!));
    }
  }
  return labels;
}

export function sourceReadFeedback(source: SourceVersion, observation: Observation, content: string | undefined,
    coverage: Coverage, scan?: Scan, observations: readonly Observation[] = [], literal?: string, dependencyScan = scan) {
  const at = { ...location(observation), snapshot: sourceSnapshot(source) };
  if (content === undefined) return { state: 'not_found', at, lastFailure: { state: 'not_found', at } };
  const lines = sourceLines(content);
  const first = at.lines ? Number(at.lines.split('-')[0]) : 1;
  const last = at.lines ? Number(at.lines.split('-')[1]) : lines.length;
  const sameFile = (row: { source?: string; path?: string }) => row.source === at.source && row.path === at.path;
  const inRead = (row: Row) => sameFile(row) && row.line !== undefined && row.line >= first && row.line <= last;
  const rows = scan?.inventory.filter(row => row.by === 'scan' && inRead(row)) ?? [];
  const guards = new Map(scan?.facts.filter(row => sameFile(row) && row.op === 'guard').map(row => [row.id, row]));
  const range = scan?.ranges.find(row => sameFile(row) && row.snapshot === at.snapshot);
  const matched = literal ? literalWindows(lines, literal, 0, 4, first) : undefined;
  const spanIsVisible = (ref: EvidenceLocation) => {
    const span = lineSpan(ref.lines);
    return sameFile(ref) && ref.version === at.version && !!span && span.line >= first && span.end <= last;
  };
  const locations = scan?.locations.filter(spanIsVisible) ?? [];
  const visible = new Set(locations.map(ref => ref.id));
  const inSpan = (point: { evidence: string[] }) => point.evidence.length > 0 && point.evidence.every(ref => visible.has(ref));
  const inventory = scan?.inventory.filter(row => sameFile(row) && inSpan(row)) ?? [];
  const labels = at.lines ? visibleEntryLabels(inventory, guards, locations, lines, first) : undefined;
  const disclose = (row: Row, label?: string) => (!labels || label && labels.has(entryKey(row, label))) ? label : undefined;
  // Outside the supplied excerpt, only locations in this same member are returned.
  const basis = exitDependencies(dependencyScan, at, { includeUnparsed: true, visibleOnly: !!(source.managed || source.selection) });
  const byExit = new Map(basis.map(row => [row.id, row]));
  const locationsOf = (path: (typeof basis)[number]) => ({
    conditions: path.conditions.map(({ holds, site, column }) => ({ holds, lines: site?.lines, column })),
    operations: path.operations.map(({ op, site, column }) => ({ op, lines: site.lines, column })),
    unresolved: path.unresolved || !!path.unresolvedSites.length || undefined,
    unresolvedLines: path.unresolvedSites.length ? path.unresolvedSites.map(site => site.lines) : undefined,
  });
  const rawTerminals = basis.flatMap(row => row.unparsedExit ? [{
    id: row.id, op: row.unparsedExit, lines: row.site.lines, column: row.column,
    dependencies: locationsOf(row),
  }] : []);
  const exits = parsedExits(rows.filter(row => row.kind === 'exit')
    .map(row => labels ? { ...row, entry: disclose(row, row.entry) } : row), guards).map(row => {
    const original = row.line === undefined ? undefined : lines[row.line - first];
    const basis = byExit.get(row.id);
    const dependencies = basis && (basis.conditions.length || basis.operations.length || basis.unresolved || basis.unresolvedSites.length) ?
      locationsOf(basis) : undefined;
    const record = { ...row, original: fitsJson(original, maxDetailBytes) ? original : undefined, dependencies };
    if (!dependencies || fitsJson(record, maxDetailBytes)) return record;
    const { id, source, path, line, evidence } = row;
    if (fitsJson(dependencies, maxDetailBytes / 2)) return { id, source, path, line, evidence, dependencies, limited: true };
    return { id, source, path, line, evidence, dependencies: {
      conditions: dependencies.conditions.slice(0, 8), operations: dependencies.operations.slice(0, 8),
      unresolved: dependencies.unresolved, unresolvedLines: dependencies.unresolvedLines?.slice(0, 8),
      total: { conditions: dependencies.conditions.length, operations: dependencies.operations.length,
        unresolvedLines: dependencies.unresolvedLines?.length ?? 0 },
      section: '/inventory',
    }, limited: true };
  });
  const local = range && scan && { ranges: [{ ...range, discovery: undefined }], items: [], locations,
    inventory,
    facts: scan.facts.filter(row => sameFile(row) && inSpan(row)) };
  const selected = !literal && at.version && at.digest ? discoverSourceProbes({ goal: '', anchor: at, scan: local,
    excerpts: [{ position: at, content, ref: observation.id }], limit: 1 }) : [];
  const probes = selected.length && fitsJson(selected, maxOriginalBytes) ? selected : undefined;
  return { state: 'read', at, original: originalLocation(source, at.path, at.lines),
    totalLines: coverage?.totalLines ?? (at.lines ? undefined : lines.length),
    matches: matched && { hits: matched.hits, moreInRange: matched.next !== undefined },
    remaining: coverage?.remaining, parsed: { scope: 'loaded_work_items', status: range?.status ?? 'not_in_loaded_inventory', raw: range?.raw,
      limits: bounded(range?.localLimits ?? [], 3, '/ranges') },
    exits: bounded(exits, 6, '/inventory'),
    unparsedExits: rawTerminals.length ? bounded(rawTerminals, 6, '/facts') : undefined,
    limits: bounded(rows.filter(row => row.kind === 'gap')
      .map(row => ({ where: row.where, why: row.why, affects: disclose(row, row.affects) })), 3, '/inventory'),
    lastFailure: lastFailure([...observations.filter(row => sameFile(row)), observation]), probes,
  };
}

/** The ordinary production review calls this after its existing access checks. The independent
 *  raw route has no access to this output or the production histories that it summarizes. */
export function reviewFeedback(histories: readonly History[], report: ReturnType<typeof review>, changes: Changes,
    validationGaps: string[], read: Read) {
  const { task } = histories[0]!;
  const rows = task.scan?.inventory ?? [];
  const indexed = new Map(rows.map(row => [row.id, row]));
  const guards = new Map(task.scan?.facts.filter(row => row.op === 'guard').map(row => [row.id, row]));
  const refById = new Map(task.scan?.locations.map(ref => [ref.id, ref]));
  const sources = new Map(task.sources.map(source => [source.id, source]));
  const unavailable = validationGaps.length > 0;

  function readOriginal(ref: EvidenceLocation, context?: string) {
    const at = location(ref);
    const source = sources.get(ref.source);
    if (!source) return { state: 'unverified' as const };
    if (unavailable || !ref.digest) return { at, state: 'unverified' as const };
    const base = { ...at, snapshot: sourceSnapshot(source), evidence: ref.id };
    const fixed = originalLocation(source, ref.path, context ?? ref.lines);
    try {
      const original = read(task.task, source, ref.path, ref.lines);
      if (original.observation.id !== ref.id || original.content === undefined) return { at: base, state: 'stale_input' as const };
      const more = context && context !== ref.lines ? read(task.task, source, ref.path, context) : original;
      if (more.observation.path !== ref.path || more.observation.version !== ref.version || more.content === undefined) {
        return { at: base, state: 'stale_input' as const };
      }
      if (!fitsJson(more.content, maxOriginalBytes)) return { at: base, original: fixed, state: 'location' as const };
      return { at: base, original: fixed, state: 'read' as const, text: more.content, lines: more.observation.lines,
        digest: more.observation.digest };
    } catch (error) {
      if (!(error instanceof Problem) || error.result === 'out_of_scope') throw error;
      return { at: base, state: error.result };
    }
  }

  const entries = Map.groupBy(rows.filter(row => row.kind === 'entry' && row.line),
    row => JSON.stringify([row.source, row.path, row.entry]));
  function witness(row: Row) {
    const ref = row.evidence.map(id => refById.get(id)).find(ref => ref?.digest);
    if (!ref) return { at: { source: row.source, path: row.path, line: row.line }, state: 'unverified' as const };
    const end = Number(ref.lines?.split('-').at(-1) ?? row.line);
    const branch = entries.get(JSON.stringify([row.source, row.path, row.entry]))?.reduce((first, next) =>
      next.line! <= row.line! ? Math.max(first, next.line!) : first, 0);
    const first = Math.max(branch || Number(ref.lines?.split('-')[0]), end - 19);
    const context = first <= end ? `${first}-${end}` : undefined;
    return readOriginal(ref, context);
  }

  const { exits, grid } = report.checks;
  const inadequate = exits.too_coarse.at(-1);
  const lastUnexplained = inadequate?.exits[0] ?? exits.missing.at(-1);
  const knownExit = lastUnexplained ? indexed.get(lastUnexplained) : undefined;
  const recorded = histories.find(history => history.observations.some(row => row.digest && !row.query));
  const recentlyRead = recorded?.observations.findLast(row => row.digest && !row.query);
  const original = recentlyRead ? readOriginal(recentlyRead) : knownExit ? witness(knownExit) : undefined;
  const lastFailedRead = histories.flatMap(history => {
    const failed = lastFailure(history.observations);
    return failed ? [{ item: history.task.item, ...failed }] : [];
  });
  const lastLocalDiff = report.sourceChecks?.comparison.findLast(row => row.state !== 'matched');
  const observed = report.sourceChecks?.reading.observations.find(row => lastLocalDiff?.read.includes(row.id));
  const localWitness = observed && report.sourceChecks?.reading.locations.find(ref => observed.evidence.includes(ref.id));

  const alternatives = exitAlternatives(rows);
  return {
    original,
    alternatives: { total: alternatives.length, section: '/inventory', records: alternatives.slice(0, 2)
      .map(({ returns, members, alternatives }) => ({ returns, members, actionVariants: alternatives.length,
        originals: alternatives.slice(0, 3).map(({ representative, count }) => ({ count,
          parsing: representative.effects?.incomplete ? 'partial' : 'parsed', material: witness(representative),
          premises: bounded(parsedExits([representative], guards)[0]?.conditions ?? [], 4, '/facts') })) }))
      .filter(row => fitsJson(row, 18 * 1024)) },
    difference: knownExit && { reason: inadequate?.why ?? '尚未覆盖的出口', material: witness(knownExit),
      parsed: bounded(parsedExits([knownExit], guards), 1, '/inventory') },
    candidate: { added: changes.added.length, modified: changes.modified.length, conflicts: changes.conflicts.length,
      pending: bounded(changes.pending, 3, '/changes/pending') },
    checks: { coveredExits: exits.answered, listedExits: exits.listed, grid: grid.counts,
      independent: report.sourceChecks?.counts, lastDiff: lastLocalDiff && { site: lastLocalDiff.site, state: lastLocalDiff.state,
        scan: lastLocalDiff.scan.length, read: lastLocalDiff.read.length, material: localWitness && readOriginal(localWitness) },
      unresolved: bounded(exits.unresolved, 3, '/checks/exits/unresolved', true) },
    lastFailedRead: bounded(lastFailedRead, 3, '/observations', true),
    limits: bounded(validationGaps, 3, '/gaps', true),
    history: ['/observations', '/checks', '/changes', '/incremental'].filter(path => path !== '/incremental' || task.incremental),
  };
}
