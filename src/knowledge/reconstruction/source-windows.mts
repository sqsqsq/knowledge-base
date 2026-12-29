import { canonicalDigest } from '../../shared/values.mjs';
import { sourceLines } from './exploration.mjs';

export type SourceWindow = {
  lines: string;
  kind: 'passage' | 'table' | 'action';
  relevance: number;
  header?: string;
};
export type SourceWindows = { input: string; windows: SourceWindow[] };

export function lineSpan(value?: string): { line: number; end: number } | undefined {
  const match = /^([1-9]\d*)-([1-9]\d*)$/.exec(value ?? '');
  if (!match) return;
  const line = Number(match[1]);
  const end = Number(match[2]);
  if (Number.isSafeInteger(end) && line <= end) return { line, end };
}

const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
const maximumLineLength = 560;
const maximumSpan = 7;
const heading = /^\s*(?:#{1,6}\s|=+\s|§\s*)\S/u;
const adornment = /^\s*([=~^_+`:'".*#<>-])\1{2,}\s*$/u;
export const separator = /^\s*\|?[:|-][\s:|-]*$/u;
const action = /(?:(?:^|[{};])\s*(?:if|elif|else|except|catch|raise|throw|return|continue)\b|\b[A-Za-z_$][\w.$]*\s*=(?!=|>)|[.][A-Za-z_$][\w$]*\s*\()/u;
const boilerplate = /^\s*(?:import\s|from\s+\S+\s+import\b|export\s+\{|(?:class|def|function)\s+[^\s(]+\s*[(:{]|\[!|[-*=_#~`{};]+\s*$)/u;

function words(text: string): string[] {
  const normalized = text.normalize('NFKC').replace(/([a-z\d])([A-Z])/g, '$1 $2').replaceAll('_', ' ').toLowerCase();
  if (!/\p{Script=Han}/u.test(normalized)) return normalized.match(/[\p{L}\p{N}]{2,}/gu) ?? [];
  return [...segmenter.segment(normalized)].flatMap(part => part.isWordLike && part.segment.length > 1 ? [part.segment] : []);
}

export function sourceWindowInput(goal: string) {
  const terms = new Set(words(goal.slice(0, 1024)).slice(0, 24));
  return { terms, input: canonicalDigest(['source-windows/2', goal]) };
}

export function tableRow(line: string) {
  return !separator.test(line) && (/^\s*\|[^|]+\|/.test(line) || line.trim().includes('\t'));
}

/** Uses only physical original text. No candidate, parser, or stored observation is required. */
export function sourceWindows(text: string, query: ReturnType<typeof sourceWindowInput>, firstLine = 1): SourceWindow[] {
  const lines = sourceLines(text);
  const counts = new Map<string, number>();
  const matching = new Map<number, string[]>();
  const substantive = new Uint8Array(lines.length);
  for (const [index, line] of lines.entries()) {
    if (!line.trim() || line.length > maximumLineLength) continue;
    const tokens = words(line);
    substantive[index] = Number(tokens.length >= 2);
    const terms = [...new Set(tokens.filter(token => query.terms.has(token)))];
    for (const token of terms) counts.set(token, (counts.get(token) ?? 0) + 1);
    if (terms.length) matching.set(index, terms);
  }
  const candidates: { window: SourceWindow; start: number; end: number }[] = [];
  let activeHeading = -1;
  let header = -1;
  const small = (index: number) => !!lines[index]?.trim() && lines[index]!.length <= maximumLineLength;
  const title = (index: number) => heading.test(lines[index] ?? '') || small(index) && adornment.test(lines[index + 1] ?? '');
  const tsvCaption = (index: number) => {
    const line = lines[index]?.trim();
    if (!line || line.length > 72 || /[。！？.!?；;]$/u.test(line) || tableRow(line) ||
        !small(index + 1) || !small(index + 2)) return false;
    const fields = lines[index + 1]!.trim().split('\t').length;
    return fields > 1 && fields === lines[index + 2]!.trim().split('\t').length;
  };
  const lineSpan = (start: number, end: number) => `${start + firstLine}-${end + firstLine}`;
  for (const [index, line] of lines.entries()) {
    if (title(index)) activeHeading = index;
    const inTable = tableRow(line);
    if (inTable && !tableRow(lines[index - 1] ?? '') && !separator.test(lines[index - 1] ?? '')) header = index;
    if (!inTable && !separator.test(line)) header = -1;
    const hasAction = action.test(line);
    if (!substantive[index] || title(index) || tsvCaption(index) || adornment.test(line) || boilerplate.test(line) && !hasAction || separator.test(line) ||
        inTable && index === header) continue;
    const kind = inTable ? 'table' : hasAction ? 'action' : 'passage';
    let start = index;
    let end = index;
    const caption = inTable && header > 0 && tsvCaption(header - 1) ? header - 1 : -1;
    if (!inTable) {
      while (start > index - 2 && small(start - 1) && !tableRow(lines[start - 1]!) && !boilerplate.test(lines[start - 1]!) &&
          !adornment.test(lines[start - 1]!)) start--;
      while (end < index + 2 && small(end + 1) && !tableRow(lines[end + 1]!) && !title(end + 1) && !tsvCaption(end + 1) && !adornment.test(lines[end + 1]!) &&
          !boilerplate.test(lines[end + 1]!)) end++;
    } else if (header >= 0 && index - header < maximumSpan && small(header) &&
        lines.slice(header, index).every((_, offset) => small(header + offset))) {
      start = caption >= 0 && index - caption < maximumSpan ? caption : header;
    }
    const terms = new Set<string>();
    for (let line = start; line <= end; line++) for (const token of matching.get(line) ?? []) terms.add(token);
    if (activeHeading >= 0 && activeHeading < end) for (const token of matching.get(activeHeading) ?? []) terms.add(token);
    if (inTable && header >= 0) for (const token of matching.get(header) ?? []) terms.add(token);
    if (caption >= 0) for (const token of matching.get(caption) ?? []) terms.add(token);
    const relevance = Math.round([...terms].reduce((sum, token) => sum + 40 / Math.sqrt(counts.get(token)!), 0));
    // Keep a constant number of non-overlapping candidates as we move through the file.
    const candidate: typeof candidates[number] = { start, end, window: { kind, relevance, lines: lineSpan(start, end),
      ...(inTable && header >= 0 && header < start && small(header) ? { header: lineSpan(header, header) } : {}) } };
    const strength = (entry: typeof candidate) => entry.window.relevance * 4 +
      (entry.window.kind === 'table' ? 3 : entry.window.kind === 'action' ? 2 : 1);
    const overlapping = candidates.findIndex(other => other.start <= end && start <= other.end);
    if (overlapping >= 0) {
      if (strength(candidate) > strength(candidates[overlapping]!)) candidates[overlapping] = candidate;
    } else candidates.push(candidate);
    candidates.sort((a, b) => strength(b) - strength(a) || a.start - b.start);
    if (candidates.length > 2) candidates.pop();
  }
  return candidates.map(candidate => candidate.window);
}
