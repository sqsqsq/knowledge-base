import { canonical } from '../../shared/values.mjs';
import type { Fact, Row } from './inventory.mjs';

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
