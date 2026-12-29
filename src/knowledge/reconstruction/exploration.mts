import { canonical } from '../../shared/values.mjs';
import type { Fact, Row, Scan } from './inventory.mjs';
import type { UseCheckPosition } from '../../ports/use-check.mjs';
import { lineSpan } from './source-windows.mjs';

// Split physical source lines without interpreting the language or executing it.
export function sourceLines(content: string) {
  if (content === '') return [];
  const lines = content.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

export function literalWindows(lines: string[], literal: string, start: number, maximum: number, firstLine = 1) {
  const hits = [];
  for (let index = start; index < lines.length; index++) {
    const column = lines[index]!.indexOf(literal);
    if (column < 0) continue;
    if (hits.length === maximum) return { hits, next: index };
    const first = Math.max(0, index - 2);
    const end = Math.min(lines.length, index + 3);
    const context = lines.slice(first, end);
    const tooLong = context.some(line => line.length > 560);
    hits.push({ line: index + firstLine, column: column + 1, lines: `${first + firstLine}-${end - 1 + firstLine}`,
      text: tooLong ? undefined : context.join('\n'),
      fragment: tooLong ? lines[index]!.slice(Math.max(0, column - 40), column + literal.length + 40) : undefined });
  }
  return { hits };
}

function outlet(row: Row, guards: ReadonlyMap<string, Fact>) {
  return {
    id: row.id, source: row.source, path: row.path, line: row.line, entry: row.entry,
    resolvedReturn: row.returns, returnKind: row.returnKind, effects: row.effects, operations: row.did,
    conditions: row.when?.map(([id, holds]) => ({ id, holds, text: guards.get(id)?.test })),
    evidence: row.evidence,
  };
}

export function parsedExits(rows: Row[], guards: ReadonlyMap<string, Fact>) {
  return rows.map(row => outlet(row, guards));
}

/** Dependencies of parsed exit paths and of raw terminals whose reach remains unresolved. */
export function exitDependencies(scan: Scan | null | undefined,
    at: Pick<UseCheckPosition, 'source' | 'path' | 'snapshot' | 'version' | 'lines'>,
    { includeUnparsed = false, visibleOnly = false } = {}) {
  const sameFile = (row: { source?: string; path?: string }) => row.source === at.source && row.path === at.path;
  if (!scan?.ranges.some(range => sameFile(range) && range.snapshot === at.snapshot)) return [];
  const refs = new Map(scan.locations.filter(ref => sameFile(ref) && ref.version === at.version && ref.lines && ref.digest)
    .map(ref => [ref.id, ref]));
  const facts = scan.facts.filter(sameFile);
  const guards = new Map(facts.filter(fact => fact.op === 'guard').map(fact => [fact.id, fact]));
  const actionKey = (origin: string | undefined, entry: string | undefined, text: string) => canonical([origin, entry, text]);
  const actions = Map.groupBy(facts.filter(fact => ['write', 'call', 'read'].includes(fact.op)),
    fact => actionKey(fact.origin, fact.entry, fact.text));
  const original = (point: { evidence: string[] }) => point.evidence.flatMap(id => refs.get(id) ?? [])[0];
  const selected = lineSpan(at.lines);
  const gaps = Map.groupBy(scan.inventory.filter(row => row.by === 'scan' && row.kind === 'gap' && sameFile(row) && row.affects),
    row => row.affects);
  const exits = scan.inventory.filter(row => row.by === 'scan' && row.kind === 'exit' && sameFile(row));
  // Fact origins are optional discovery metadata. File-local coordinates identify the occurrence.
  // A scoped read may have clipped the exit's guards, so compare the two paths over the guards available here.
  const terminal = (point: Pick<Row, 'entry' | 'line' | 'column' | 'when'>) =>
    canonical([point.entry, point.line, point.column, point.when?.filter(([id]) => guards.has(id)) ?? []]);
  const parsed = includeUnparsed ? new Set(exits.map(terminal)) : undefined;
  const paths: { point: Row | Fact; unparsedExit?: 'return' | 'raise' }[] = [
    ...exits.map(point => ({ point, unparsedExit: undefined })),
    ...parsed ? facts.flatMap(point => (point.op === 'return' || point.op === 'raise') && !parsed.has(terminal(point)) ?
      [{ point, unparsedExit: point.op } as const] : []) : [],
  ];
  return paths.flatMap(({ point, unparsedExit }) => {
    const row: Pick<Row, 'id' | 'evidence' | 'column' | 'when' | 'did' | 'effects' | 'origin' | 'entry'> = point;
    const site = original(row);
    const span = lineSpan(site?.lines);
    if (!site || !span || selected && (selected.line > span.line || span.end > selected.end)) return [];
    const conditions = (row.when ?? []).flatMap(([id, holds]) => {
      const fact = guards.get(id);
      const site = fact && original(fact);
      return visibleOnly && !site ? [] : [{ id, holds, column: fact?.column, site }];
    });
    const steps = Map.groupBy(row.did ?? [], text => text);
    const controlling = new Set(row.when?.map(entry => canonical(entry)));
    let unresolved = !!unparsedExit || conditions.some(row => !row.site) || !!row.effects?.incomplete;
    const operations = [...steps].flatMap(([text, repeats]) => {
      const found = new Map(actions.get(actionKey(row.origin, row.entry, text))?.flatMap(fact => {
        if (fact.line > span.line || !fact.when.every(entry => controlling.has(canonical(entry)))) return [];
        const at = original(fact);
        return at ? [[canonical([at.id, fact.column, fact.op]), { op: fact.op, site: at, column: fact.column }] as const] : [];
      }));
      if (found.size === repeats.length) return [...found.values()];
      unresolved = true;
      return [];
    }).sort((left, right) => lineSpan(left.site.lines)!.line - lineSpan(right.site.lines)!.line || left.column - right.column);
    const start = Number(row.origin?.split(':')[0]);
    const unresolvedSites = (gaps.get(row.entry) ?? []).flatMap(gap => {
      if (!gap.line || !start || gap.line < start || gap.line > span.end) return [];
      const at = original(gap);
      return at ? [at] : [];
    });
    return [{ id: row.id, site, column: row.column, conditions, operations, unresolved,
      ...(unparsedExit ? { unparsedExit } : {}), unresolvedSites: [...new Map(unresolvedSites.map(ref => [ref.id, ref])).values()] }];
  });
}

// Group observed alternatives by resolved output and then by actions. Repeated observations of
// one action do not crowd out a different action with the same output. Incomplete parsing is
// preserved on each exit and does not establish a difference in actual execution.
export function exitAlternatives(rows: Row[]) {
  const groups = Map.groupBy(rows.filter(row => row.by === 'scan' && row.kind === 'exit' &&
    typeof row.returns === 'string' && row.output?.kind === 'literal' && row.effects),
  row => canonical([row.returns, row.output?.scalar, row.output?.value]));
  return [...groups.values()].flatMap(members => {
    const variants = Map.groupBy(members, row => canonical([
      row.effects?.writes, row.effects?.sends, row.effects?.calls, row.did,
    ]));
    if (variants.size < 2) return [];
    return [{ returns: members[0]!.returns!, members: members.length,
      alternatives: [...variants.values()].map(group => ({ representative: group[0]!, count: group.length })) }];
  });
}
