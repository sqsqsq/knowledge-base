import type { AuthoringContext, SourceContrast, SourcePath, WriteDraftQuery, WriteItem } from '../../ports/authoring.mjs';
import { canonical } from '../../shared/values.mjs';
import { sortScalars, unique } from '../../knowledge/model/semantics.mjs';
import { exitDependencies } from '../../knowledge/reconstruction/exploration.mjs';
import type { Condition, Fact, Row } from '../../knowledge/inventory.mjs';
import type { EvidenceLocation } from '../../knowledge/reconstruction/model.mjs';
import { lineSpan } from '../../knowledge/reconstruction/source-windows.mjs';
import { revisions } from '../../knowledge/revisions.mjs';
import { localReading, locations, type History, type Observation } from './item.mjs';
import { candidateReferences, short } from './authoring-references.mjs';

type Dependency = ReturnType<typeof exitDependencies>[number];
type Anchor = { item: string; basis: readonly string[]; ref?: string; intent?: string };
type LocalPaths = { exits: Row[]; dependencies: Map<string, Dependency>; guards: Map<string, Fact>;
  facts: Map<string, Fact[]>; unplaced: Map<string, Fact[]>; proof: Map<string, EvidenceLocation>; entries: Row[]; partial: boolean };
export type SourceChoice = ReturnType<typeof localPath> & { axes: Record<string, Condition>; proof: Map<string, EvidenceLocation> };

export const isSourcePath = (value: string) => /^path-[a-f0-9]{20}$/u.test(value);

export function sampleContrast(contrast: SourceContrast, limit: number): SourceContrast {
  return { ...contrast, paths: contrast.paths.slice(0, limit),
    remaining: (contrast.remaining ?? 0) + Math.max(contrast.paths.length - limit, 0) || undefined };
}
const position = ({ source, path, lines, version }: EvidenceLocation) => ({ source, path, lines, version });
const text = (value: string, limit = 320) => value.length > limit ? value.slice(0, limit).toWellFormed() + '…' : value;

type VisibleProcedure = { origin: string; start: number; column: number; end: number };

function visibleProcedures(rows: Row[], proof: ReadonlyMap<string, EvidenceLocation>) {
  const entries = new Map<string, Map<string, VisibleProcedure>>();
  for (const row of rows) {
    if (!row.entry || !row.origin) continue;
    const at = row.evidence.flatMap(id => proof.get(id) ?? [])[0];
    const span = lineSpan(at?.lines);
    const [start, column] = row.origin.split(':').map(Number);
    if (!span || !start || !column || start > span.line) continue;
    let entry = entries.get(row.entry);
    if (!entry) entries.set(row.entry, entry = new Map());
    const previous = entry.get(row.origin);
    if (previous) previous.end = Math.max(previous.end, span.end);
    else entry.set(row.origin, { origin: row.origin, start, column, end: span.end });
  }
  return entries;
}

function followsStart(fact: Fact, start: number, column: number) {
  return fact.line > start || fact.line === start && fact.column >= column;
}

function fixedSource(history: History, passage: Observation): LocalPaths | undefined {
  const { scan, sources } = history.task;
  const { source, path, version, digest } = passage;
  const pin = sources.find(row => row.id === source);
  if (!scan || !pin || !('snapshot' in pin) || typeof pin.snapshot !== 'string' || !version || !digest) return;
  const sameFile = (row: { source?: string; path?: string }) => row.source === source && row.path === path;
  const dependencies = new Map(exitDependencies(scan, { source, path, version, snapshot: pin.snapshot, lines: undefined })
    .map(dependency => [dependency.id, dependency]));
  const work = scan.items.find(row => row.item === history.task.item);
  const ids = work && new Set(work.rows);
  const facts = scan.facts.filter(sameFile);
  const rows = scan.inventory.filter(row => row.by === 'scan' && sameFile(row));
  const proof = new Map(scan.locations.filter(ref => sameFile(ref) && ref.version === version && ref.digest)
    .map(ref => [ref.id, ref]));
  const visible = visibleProcedures(rows, proof);
  const groups = new Map<string, Fact[]>();
  const unplaced = new Map<string, Fact[]>();
  for (const fact of facts) {
    let origin = fact.origin;
    if (!origin && !fact.declaration && fact.evidence.some(id => proof.has(id))) {
      const scopes = [...visible.get(fact.entry)?.values() ?? []].filter(scope =>
        fact.end <= scope.end && followsStart(fact, scope.start, scope.column));
      if (scopes.length === 1) origin = scopes[0]!.origin;
    }
    const index = origin ? groups : unplaced;
    const key = origin ?? fact.entry;
    const related = index.get(key);
    if (related) related.push(fact);
    else index.set(key, [fact]);
  }
  return {
    dependencies, facts: groups, unplaced, proof,
    guards: new Map(facts.filter(fact => fact.op === 'guard').map(fact => [fact.id, fact])),
    partial: scan.ranges.some(range => sameFile(range) && range.status === 'partial'),
    entries: rows.filter(row => row.kind === 'entry'),
    exits: rows.filter(row => dependencies.has(row.id) && (!ids || ids.has(row.id))),
  };
}

function data(row: Row, source: LocalPaths) {
  const dep = source.dependencies.get(row.id)!;
  const conditions = new Set(row.when?.map(guard => canonical(guard)));
  const reachesExit = (fact: Fact) => fact.entry === row.entry &&
    fact.line <= (row.line ?? 0) && fact.when.every(guard => conditions.has(canonical(guard)));
  const through = (source.facts.get(row.origin ?? '') ?? []).filter(reachesExit);
  const [start, column] = row.origin?.split(':').map(Number) ?? [1, 1];
  const uncertain = (source.unplaced.get(row.entry ?? '') ?? []).some(fact =>
    !fact.declaration && reachesExit(fact) && followsStart(fact, start!, column!));
  return { dep, through, uncertain };
}

type ReturnCandidate = {
  when: Record<string, string | boolean>;
  returns: string;
  evidence: string[];
  entry: string[];
  guards: string[];
  result: string;
};

/** A small subset of paths is directly expressible as input enums in the existing grid. */
function returnCandidate(row: Row, source: LocalPaths, dep: Dependency, facts: Fact[]): ReturnCandidate | undefined {
  if (dep.unresolved || dep.unresolvedSites.length || row.output?.kind !== 'literal' ||
      typeof row.output.scalar !== 'string' || !row.output.scalar.trim() || row.did?.length ||
      facts.some(fact => ['call', 'write', 'read', 'assign', 'declaration', 'raise'].includes(fact.op))) return;
  const entry = source.entries.find(entry => entry.origin === row.origin && entry.entry === row.entry);
  if (!entry) return;
  const params = new Set(entry.parameters ?? []);
  const when: ReturnCandidate['when'] = Object.create(null);
  const guards: string[] = [];
  const unequal: [string, string | boolean][] = [];
  for (const condition of dep.conditions) {
    const fact = source.guards.get(condition.id);
    const expression = fact?.predicate;
    const [left, right] = expression?.parts ?? [];
    const [name, literal] = left?.kind === 'name' ? [left, right] : [right, left];
    // Only an exact literal match is an enum. A false test is not a closed set of other input values.
    if (!condition.site || expression?.kind !== 'binary' ||
        !['===', '!=='].includes(expression.op ?? '') ||
        name?.kind !== 'name' ||
        !params.has(name.text) || literal?.kind !== 'literal' ||
        typeof literal.scalar !== 'string' && typeof literal.scalar !== 'boolean' ||
        literal.scalar === '' ||
        ['state', 'event', 'stage', 'use', 'time_basis', 'zone', 'all', 'any', 'not', 'always'].includes(name.text)) return;
    if (condition.holds === (expression.op === '===')) {
      if (Object.hasOwn(when, name.text) && when[name.text] !== literal.scalar) return;
      when[name.text] = literal.scalar;
    } else unequal.push([name.text, literal.scalar]);
    guards.push(condition.site.id);
  }
  // Bare unconditional returns stay in the comparison. An enum needs at least one proven value.
  if (!Object.keys(when).length || unequal.some(([name, value]) =>
    !Object.hasOwn(when, name) || when[name] === value)) return;
  return { when, returns: row.output.scalar, entry: entry.evidence, guards: unique(guards), result: dep.site.id,
    evidence: unique([...entry.evidence, ...guards, dep.site.id]) };
}

function localPath(context: AuthoringContext, history: History, source: LocalPaths, row: Row, cited: boolean) {
  const { dep, through, uncertain } = data(row, source);
  const candidate = uncertain ? undefined : returnCandidate(row, source, dep, through);
  const facts = new Map(through.flatMap(fact => fact.evidence.map(id => [canonical([id, fact.column, fact.op]), fact] as const)));
  const result = facts.get(canonical([dep.site.id, dep.column, 'return'])) ??
    facts.get(canonical([dep.site.id, dep.column, 'raise']));
  const basis = unique([dep.site.id, ...dep.conditions.flatMap(guard => guard.site?.id ?? []),
    ...dep.operations.map(operation => operation.site.id),
    ...through.filter(fact => ['assign', 'read'].includes(fact.op)).flatMap(fact => fact.evidence)]);
  const path: SourcePath = {
    ref: short('path', [context.revision, history.task.item, dep.site.version, row]),
    cited, entry: row.entry!, at: { ...position(dep.site), column: dep.column },
    result: result && { op: result.op, raw: text(result.text) },
    ...(row.output?.kind === 'literal' && row.output.scalar !== undefined ? { returns: row.output.scalar } : {}),
    conditions: dep.conditions.map(guard => {
      const raw = source.guards.get(guard.id)?.test;
      return { holds: guard.holds, raw: raw === undefined ? undefined : text(raw),
        ...(guard.site ? { at: { ...position(guard.site), column: guard.column } } : {}) };
    }),
    operations: dep.operations.map(operation => {
      const fact = facts.get(canonical([operation.site.id, operation.column, operation.op]));
      return { op: operation.op, raw: fact && text(fact.text),
        at: { ...position(operation.site), column: operation.column } };
    }),
    // Keep path-local keys and assignments as observations even when a business field or remote counterpart is unknown.
    bindings: through.filter(fact => ['assign', 'read'].includes(fact.op) && fact.line < (row.line ?? 0))
      .map(fact => ({ op: fact.op, raw: text(fact.text), at: { ...position(dep.site), lines: fact.line + '-' + fact.end, column: fact.column } })),
    gaps: dep.unresolvedSites.map(position),
    unresolved: uncertain || dep.unresolved || dep.unresolvedSites.length > 0 || row.output?.kind !== 'literal' || undefined,
    ...(candidate ? { enumerable: { when: candidate.when, returns: candidate.returns } } : {}),
  };
  return { path, candidate, basis, history, row };
}

function difference(a: Row, b: Row) {
  const signature = (row: Row) => canonical([row.output?.scalar, row.returns, row.did, row.effects]);
  return signature(a) !== signature(b);
}

function nearest(a: Row, b: Row) {
  let shared = 0;
  while (shared < (a.when?.length ?? 0) && canonical(a.when![shared]) === canonical(b.when?.[shared])) shared++;
  return shared;
}

function hits(rows: Row[], source: LocalPaths, lines: string | undefined) {
  const cited = lineSpan(lines);
  if (!cited) return [];
  const covers = (site?: EvidenceLocation) => {
    const at = lineSpan(site?.lines);
    return at && at.line >= cited.line && at.end <= cited.end;
  };
  const returns = rows.filter(row => covers(source.dependencies.get(row.id)!.site));
  if (returns.length) return returns;
  return rows.filter(row => {
    const dependency = source.dependencies.get(row.id)!;
    return dependency.conditions.some(guard => covers(guard.site)) || dependency.operations.some(operation => covers(operation.site));
  });
}

function anchors(context: AuthoringContext): Anchor[] {
  return context.histories.flatMap(history => revisions(history.submissions).current?.claims?.flatMap(claim =>
    (claim.form ?? 'claim') === 'claim' ? candidateReferences(history, claim).map(({ view }) =>
      ({ item: history.task.item, basis: claim.evidence, ref: view.ref })) : []) ?? []);
}

function byReceipt(items: WriteItem[]) {
  return items.flatMap(item => (item.status === 'saved' || item.status === 'preview' || item.status === 'unchanged') &&
    item.item && item.evidence?.length ? [{ item: item.item, basis: item.evidence, intent: item.id, ref: item.ref }] : []);
}

export function sourceContrast(context: AuthoringContext, query: WriteDraftQuery = {}, items?: WriteItem[]) {
  const details: SourceContrast[] = [];
  const selectable = new Map<string, SourceChoice>();
  const histories = new Map(context.histories.map(history => [history.task.item, history]));
  const known = new Map<string, Map<string, Observation>>();
  const files = new Map<string, LocalPaths | undefined>();
  const scopes = new Set<string>();
  for (const anchor of items ? byReceipt(items) : anchors(context)) {
    const history = histories.get(anchor.item);
    if (!history || query.item && query.item !== anchor.item || query.target && query.target !== anchor.ref ||
        context.canInspectSource?.(history) === false) continue;
    let refs = known.get(anchor.item);
    if (!refs) {
      refs = new Map([...locations(history.task), ...history.observations, ...localReading([history]).locations].map(ref => [ref.id, ref]));
      known.set(anchor.item, refs);
    }
    for (const id of anchor.basis) {
      const passage = refs.get(id);
      if (!passage) continue;
      const key = canonical([anchor.item, passage.source, passage.path, passage.version]);
      if (!files.has(key)) files.set(key, fixedSource(history, passage));
      const source = files.get(key);
      const anchorView = { item: anchor.item, intent: anchor.intent, ref: anchor.ref,
        basis: short('basis', [history.task.task, passage.id]), at: position(passage) };
      const spot = canonical([anchor.item, anchor.intent ?? anchor.ref, passage.id]);
      if (scopes.has(spot)) continue;
      scopes.add(spot);
      const cited = source ? hits(source.exits, source, passage.lines) : [];
      const groups = Map.groupBy(cited.filter(row => row.clause === undefined), row => row.origin ?? row.id);
      if (!groups.size && !query.event) {
        const document = cited.find(row => row.clause !== undefined && row.returns);
        const original = document && source?.dependencies.get(document.id)?.site;
        details.push({ ...anchorView, paths: [],
          passage: original && { text: text(document!.returns!), status: document!.status, at: position(original) },
          pending: '该引文没有可独立核对的代码出口，保留原话和原位，请复读或补充条件、例外和适用范围。' });
      }
      if (!source) continue;
      for (const [origin, matched] of groups) {
        const first = matched[0]!;
        if (query.event && first.entry !== query.event) continue;
        const rest = source.exits.filter(row => row.clause === undefined && (row.origin ?? row.id) === origin && !matched.includes(row));
        const others = [...matched.slice(1), ...rest].sort((a, b) => nearest(first, b) - nearest(first, a));
        const alternative = others.find(row => difference(first, row));
        const ordered = [...new Set([first, ...alternative ? [alternative] : [], ...matched, ...others])];
        const paths = ordered.map(row => localPath(context, history, source, row, matched.includes(row)));
        if (!items) {
          const values = new Map<string, Set<string | boolean>>();
          for (const { candidate } of paths) {
            for (const [key, value] of Object.entries(candidate?.when ?? {})) {
              let named = values.get(key);
              if (!named) values.set(key, named = new Set());
              named.add(value);
            }
          }
          const axes = Object.fromEntries([...values].map(([key, named]) => {
            let unseen = '原式中的其他取值';
            while (named.has(unseen)) unseen += '（另）';
            return [key, { named: sortScalars([...named]), unseen: [unseen] }];
          }));
          for (const path of paths) selectable.set(path.path.ref, { ...path, axes, proof: source.proof });
        }
        details.push({ ...anchorView, partial: source.partial || undefined, paths: paths.map(row => row.path),
          pending: '静态路径按正常到达原位展示。请核实际用途、对象和初态，调用绑定、外部送达或运行结果须另取证。' });
      }
    }
  }
  return { details, selectable };
}
