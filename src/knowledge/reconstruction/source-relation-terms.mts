import type { UseCheckPosition } from '../../ports/use-check.mjs';
import { canonical } from '../../shared/values.mjs';
import type { Fact } from './inventory.mjs';
import { lineSpan } from './source-windows.mjs';

export const identifier = '[$\\p{L}_][$\\p{L}\\p{N}_]*';
export const name = new RegExp(`^${identifier}$`, 'u');
export const objectPath = new RegExp(`^${identifier}(?:\\.${identifier})*$`, 'u');
const words = new RegExp(identifier, 'gu');
const access = new RegExp(`${identifier}(?:\\.${identifier})*`, 'gu');
const quoted = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`/gsu;
const dot = new RegExp(`^(${identifier}(?:\\.${identifier})*)\\.(${identifier})$`, 'u');
const index = new RegExp(`^(${identifier}(?:\\.${identifier})*)\\[(['"])(${identifier})\\2\\]$`, 'u');
const binding = new RegExp(`^\\s*(?:(?:const|let|var)\\s+)?(${identifier})\\s*=(?!=|>)\\s*([\\s\\S]+)$`, 'u');
const write = new RegExp(`^\\s*(.+?)\\s*=(?!=|>)\\s*(?![=])([\\s\\S]+)$`, 'u');

export function operands(text: string) {
  const expression = text.replace(quoted, ' ');
  const used = new Set<string>();
  for (const match of expression.matchAll(words)) {
    const prefix = expression.slice(0, match.index).trimEnd();
    const before = prefix.at(-1);
    const after = expression.slice(match.index + match[0].length).trimStart();
    if (before === '.' && !prefix.endsWith('...') || /^=(?!=|>)/u.test(after) ||
        (before === '{' || before === ',') && after.startsWith(':')) continue;
    used.add(match[0]);
  }
  return used;
}

export function valueOperands(text: string) {
  const expression = text.replace(quoted, ' ');
  if (/=>|\?|&&|\|\||\b(?:for|lambda|function|if|and|or)\b/u.test(expression)) return [];
  return [...expression.matchAll(access)].flatMap(match => {
    const prefix = expression.slice(0, match.index).trimEnd();
    const after = expression.slice(match.index + match[0].length).trimStart();
    return prefix.endsWith('.') && !prefix.endsWith('...') || /^(?:\(|=(?!=|>))/u.test(after) ||
      /[,{]$/u.test(prefix) && after.startsWith(':') ? [] : [match[0]];
  });
}

const plainString = /^(?:"([^"\\\r\n]*)"|'([^'\\\r\n]*)')$/u;

export function sameSourceValue(left: string, right: string) {
  const first = left.trim().replace(/;$/u, '').trimEnd();
  const second = right.trim().replace(/;$/u, '').trimEnd();
  if (first === second) return true;
  const a = plainString.exec(first);
  const b = plainString.exec(second);
  return !!a && !!b && (a[1] ?? a[2]) === (b[1] ?? b[2]);
}

export const factSite = ({ line, end, column, op }: Fact) => `${line}:${end}:${column}:${op}`;
export const conditionSite = (fact: Fact) => `${factSite(fact)}:${fact.test ?? fact.text}`;

export function statementBefore(statement: Fact, use: Fact) {
  if (statement.end !== use.line) return statement.end < use.line;
  const lastLine = statement.text.slice(statement.text.lastIndexOf('\n') + 1);
  return (statement.end === statement.line ? statement.column : 1) + lastLine.length <= use.column;
}

export function member(text: string | undefined): Fact['member'] {
  const key = text?.trim();
  const property = key && dot.exec(key);
  if (property) return { object: property[1]!, field: property[2]! };
  const indexed = key && index.exec(key);
  if (indexed) return { object: indexed[1]!, field: indexed[3]! };
}

export function assignment(fact: Fact) {
  const parts = fact.op === 'assign' ? binding.exec(fact.text) : undefined;
  if (parts) return { name: parts[1]!, value: parts[2]!.trim().replace(/;$/u, '') };
  return fact.assignedName ? { name: fact.assignedName, value: '' } : undefined;
}

export function fieldWrite(fact: Fact) {
  const parts = write.exec(fact.text);
  const target = fact.member ?? member(parts?.[1]);
  if (target) return { ...target, value: parts?.[2] ?? '' };
}

export const owner = (symbol: string) => symbol.slice(0, Math.max(0, symbol.lastIndexOf('.')));
export const leaf = (symbol: string) => symbol.slice(symbol.lastIndexOf('.') + 1);
export const receiver = (symbol: string) => /^(?:self|this)$/u.test(symbol);
export const parentCall = (target: string) => /^super(?:\(\))?\./u.test(target);

export function compatible(left: Fact['when'], right: Fact['when']) {
  return left.every(([guard, yes]) => !right.some(([other, branch]) => other === guard && branch !== yes));
}

function separated(text: string) {
  const parts = [] as string[];
  const brackets: string[] = [];
  let current = '';
  let quote = '';
  let escape = false;
  for (const character of text) {
    if (quote) {
      current += character;
      if (character === quote && !escape) quote = '';
      escape = character === '\\' && !escape;
      continue;
    }
    if (character === ',' && !brackets.length) {
      parts.push(current.trim());
      current = '';
      continue;
    }
    if (`"'\x60`.includes(character)) quote = character;
    if ('([{'.includes(character)) brackets.push(')]}'['([{'.indexOf(character)]!);
    if (')]}'.includes(character) && brackets.pop() !== character) return;
    current += character;
  }
  if (quote || brackets.length) return;
  if (current.trim()) parts.push(current.trim());
  return parts;
}

export function argumentValues(expression: string) {
  const open = expression.indexOf('(');
  const target = expression.slice(0, open).trim();
  if (open < 0 || !objectPath.test(target) || !expression.endsWith(')')) return;
  return separated(expression.slice(open + 1, -1));
}

const objectField = new RegExp(`^\\s*(?:(${identifier})|(['"])(${identifier})\\2)\\s*:`, 'u');

/** Recognize simple argument shapes without interpreting expressions or merging distinct payloads. */
export function callArguments(target: string, expression?: string) {
  const text = expression?.trim();
  if (!text || text.length > 560 || !text.startsWith(target + '(') || !text.endsWith(')')) return;
  const parts = separated(text.slice(target.length + 1, -1));
  if (!parts) return;
  if (parts.some(part => !part || /^(?:\.\.\.|\*)/u.test(part))) return;
  const keywords: string[] = [];
  const payloads: string[][] = [];
  const literals: NonNullable<Fact['arguments']> = [];
  let positional = 0;
  for (const part of parts) {
    const named = binding.exec(part);
    const value = named?.[2]?.trim() ?? part;
    const slot = named ? named[1]! : positional++;
    if (typeof slot === 'string') keywords.push(slot);
    if (part.startsWith('{') && part.endsWith('}')) {
      const fields = separated(part.slice(1, -1));
      if (fields) payloads.push(fields.flatMap(field => {
        const match = objectField.exec(field);
        return match ? [match[1] ?? match[3]!] : name.test(field) ? [field] : [];
      }));
    }
    if (/^(?:true|false)$/iu.test(value)) literals.push({ name: slot, value: value.toLowerCase() === 'true' });
  }
  return { positional, keywords, literals, payloads };
}

const positionKey = ({ source, path, snapshot, version }: UseCheckPosition) => canonical([source, path, snapshot, version]);

export type SourceAnchorHints = {
  requested?: readonly UseCheckPosition[];
  followed?: readonly UseCheckPosition[];
  used?: readonly UseCheckPosition[];
  draftUsed?: readonly UseCheckPosition[];
};

function positionRanges(anchors: readonly UseCheckPosition[]) {
  const byFile = Map.groupBy(anchors, positionKey);
  return new Map([...byFile].map(([key, group]) => {
    const intervals: { line: number; end: number }[] = [];
    const spans = group.flatMap(position => lineSpan(position.lines) ?? []).sort((a, b) => a.line - b.line || a.end - b.end);
    for (const span of spans) {
      const previous = intervals.at(-1);
      if (previous && span.line <= previous.end + 1) previous.end = Math.max(previous.end, span.end);
      else intervals.push(span);
    }
    return [key, { intervals, whole: group.some(position => position.lines === undefined) }];
  }));
}

function positionLookup(files: ReturnType<typeof positionRanges>, cover = false) {
  return (position: UseCheckPosition) => {
    const file = files.get(positionKey(position));
    if (!file) return 0;
    const span = lineSpan(position.lines);
    if (span) {
      let low = 0;
      let high = file.intervals.length;
      while (low < high) {
        const next = (low + high) >>> 1;
        if (file.intervals[next]!.end < span.line) low = next + 1;
        else high = next;
      }
      const range = file.intervals[low];
      if (range && (cover ? range.line <= span.line && range.end >= span.end : range.line <= span.end)) return 2;
    }
    return file.whole ? 1 : 0;
  };
}

export function readPositions(anchors: readonly UseCheckPosition[]) {
  return positionLookup(positionRanges(anchors));
}

export function coveredReadPositions(anchors: readonly UseCheckPosition[]) {
  return positionLookup(positionRanges(anchors.filter(anchor => anchor.digest)), true);
}

function intersectPositions(legal: ReturnType<typeof positionRanges>, hints: readonly UseCheckPosition[] = [], whole = false) {
  const ranges = positionRanges(hints.filter(at => at.version && (at.lines || whole)));
  for (const [key, range] of ranges) {
    const allow = legal.get(key);
    if (!allow) { ranges.delete(key); continue; }
    if (allow.whole) continue;
    range.whole = false;
    const matching = [];
    let index = 0;
    for (const hinted of range.intervals) {
      while ((allow.intervals[index]?.end ?? Infinity) < hinted.line) index++;
      for (let next = index; next < allow.intervals.length && allow.intervals[next]!.line <= hinted.end; next++) {
        const permitted = allow.intervals[next]!;
        matching.push({ line: Math.max(permitted.line, hinted.line), end: Math.min(permitted.end, hinted.end) });
      }
    }
    range.intervals = matching;
  }
  return positionLookup(ranges);
}

export function anchorPreference(anchors: readonly UseCheckPosition[], hints?: SourceAnchorHints) {
  if (!hints) return (_position: UseCheckPosition) => 0;
  const legal = positionRanges(anchors);
  const requested = intersectPositions(legal, hints.requested, true);
  const followed = intersectPositions(legal, hints.followed);
  const used = intersectPositions(legal, hints.used);
  return (at: UseCheckPosition) => {
    const focus = requested(at);
    return focus ? focus + 2 : followed(at) ? 2 : used(at) ? 1 : 0;
  };
}

const bringing = [/^[ \t]*import\s+(?:type\s+)?([^;'"`]+?)\s*from\s*(["'])(.+?)\2/gmu,
  /\b(?:const|let|var)\s*\{([^}]*)\}\s*=\s*(?:await\s+import|require)\s*\(\s*(["'])(.+?)\2/gu];
const pythonImport = /^[ \t]*from[ \t]+(\.*)([\w.]*)[ \t]+import[ \t]+(?:\(([^)]*)\)|(.*))$/gmu;

/** Whether the file at `path` takes this very name from the file at `other`, as its own import says. A renamed one, or one reached some other way, does not count. */
export function takesFrom(text: string, name: string, path: string, other: string): boolean {
  const bare = (file: string) => file.replace(/\.[^./]+$/u, '');
  const folder = path.split('/').slice(0, -1);
  const holds = (list: string) => list.replace(/#.*$/gmu, '').split(/[{},]/u).some(part => part.trim().replace(/^type\s+/u, '') === name);
  /** `above`: a module that is not next to the caller has to start from a folder the caller stands in. Otherwise it is an installed one with the same name. */
  const places = (from: string[], specifier: string, root?: 'any' | 'above') => {
    const parts = [...from];
    for (const part of specifier.split('/')) if (part === '..') parts.pop(); else if (part && part !== '.') parts.push(part);
    const at = parts.join('/');
    return [bare(other), bare(other).replace(/\/(?:index|__init__)$/u, '')].some(file => [at, bare(at)].some(place => file === place ||
      !!root && file.endsWith('/' + place) && (root === 'any' || path.startsWith(file.slice(0, -place.length)))));
  };
  const found = [...bringing.flatMap(form => [...text.matchAll(form)].flatMap(([, list, , specifier]) => !holds(list!) ? [] :
    [/^\./u.test(specifier!) ? places(folder, specifier!) : /^[@~]\//u.test(specifier!) && places([], specifier!.slice(2), 'any')])),
    ...[...text.matchAll(pythonImport)].flatMap(([, dots, module, listed, plain]) => !holds(listed ?? plain!) || !dots && !module ? [] :
      [places(dots ? folder.slice(0, folder.length - dots.length + 1) : [], module!.replaceAll('.', '/'), dots ? undefined : 'above')])];
  return found.length > 0 && found.every(Boolean);
}
