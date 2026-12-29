// Finds places in an already authorized original where one condition selects a different result.
// It reads layout and punctuation only, so languages without an installed parser are covered in part.
// Forms it does not recognize, such as `match` arms or upper-case SQL, yield no question. That is never a sign of completeness.
// Execution, wiring and whether prose already expresses the condition remain open questions.

import { keyOf, lineKeys, type Role } from './source-keys.mjs';

/** `nested` marks a further condition that stands where the result would be. `next` is where this path uses the value kept here, or leaves without it. */
export type Outcome = { line: number; end: number; text: string; ends: boolean; nested?: true; next?: Outcome };
export type Distinction = {
  kind: 'branch' | 'exit' | 'action' | 'choice' | 'selection' | 'fallback' | 'clause';
  line: number; end: number; condition: string;
  yes?: Outcome; no?: Outcome;
  /** The selection removes what satisfies the condition. */
  drops?: true;
};
/** `about` is the name the author gave the object this sentence describes. `was` is the sentence it has just replaced. */
export type Draft = { text: string; refs: readonly string[]; about?: string; was?: string };
/** The lines of this original that a sentence cites, and the wording it replaced, where they are known. */
/** `formal`: approved wording that the author did not write now. It answers a condition, but is not shown as the author's own. */
export type Sentence = { text: string; was?: string; lines?: readonly { line: number; end: number }[]; formal?: true };
const internal = new Set(['id', 'form', 'kind', 'status', 'evidence', 'stageEvidence', 'revises', 'replaces', 'depends_on', 'premises', 'checkedUses']);
/** What a structured statement says. The names of its own fields are not its author's words, except under `when`. */
export function wordsOf(value: unknown, named = false): string {
  if (Array.isArray(value)) return value.map(row => wordsOf(row, named)).join('\n');
  if (!value || typeof value !== 'object') return typeof value === 'string' && /^[\w-]+\.[0-9a-f]{24}$/u.test(value) ? '' : String(value ?? '');
  return Object.entries(value).flatMap(([name, row]) => named ? [name, wordsOf(row)] : internal.has(name) ? [] : [wordsOf(row, name === 'when')]).filter(Boolean).join('\n');
}
export type Coverage = 'covered' | 'partial' | 'none';

export const maximumLines = 4000;
const conditionLines = 12;
const lead = /^\s*/;
const head = /^(?:\}\s*)?(else\s+if|elseif|elsif|elif|if|unless|case|catch|except|rescue)\b\s*(.*)$/u;
const elseHead = /^(?:\}\s*)?else\b(?!\s*if\b)\s*[:{]?\s*(.*)$/u;
const chained = /^(?:\}\s*)?(?:else\s+if|elseif|elsif|elif)\b/u;
const terminal = /^(?:return|throw|raise|continue|break|exit|die|abort|goto|yield\s+break)\b/u;
const comment = /^(?:\/\/|#(?!\[)|\/\*|\*(?!\w)|--\s|<!--|"""|''')/u;
const noise = /^(?:await\s+)?[\w$.>:-]*(?:console|logger|logging|\blog|_log|debug|trace|print|assert)\w*\s*[.(>:-]/iu;
const assigned = /^(?:(?:const|let|var|final|auto|mut)\s+)?[\w$@&*[\]<>,.\s'"()-]*?[\w$\])]\s*(?::=|[-+*/|&?.]{0,2}=)(?!=|>)|^(?:\+\+|--)?[\w$.>[\]]+?(?:\+\+|--)?;?$(?<=(?:\+\+|--);?|^(?:\+\+|--).*)/u;
const called = /^(?:await\s+|yield\s+|new\s+|go\s+|defer\s+)?[$@\w\\][\w$\\]*(?:(?:\??\.|->|::)[\w$]+|\[[^\]]*\])*\s*[(!]/u;
const further = /^(?:\}\s*)?(?:(?:if|unless|switch|case|else\s+if|elseif|elsif|elif)\b|(?:match|when)\b.*[{:]\s*$)/u;
const invoked = /(?:\.|->|::|\b)(\w+)\s*\(/gu;
const keeps = new Set(['filter', 'find', 'search', 'where', 'select', 'first', 'single', 'grep']);
const removes = new Set(['reject', 'remove', 'exclude', 'omit', 'drop', 'discard', 'delete', 'not']);
const decides = /=>|->|\blambda\b|\bfunction\b|\bfn\b|[=!]==?|[<>]|&&|\|\||\band\b|\bor\b|\bnot\b|\bin\b/u;
const errorEnd = /^(?:throw|raise|die|abort|exit)\b/u;

/** Copy with string contents and trailing comments blanked, keeping every column. */
function masked(line: string) {
  let out = '';
  let quote = '';
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quote) {
      if (c === '\\') { out += '  '; i++; continue; }
      if (c === quote) quote = '';
      out += c === '\t' ? c : quote ? ' ' : c;
    } else if (c === '"' || c === "'" || c === '`') {
      // An apostrophe between letters belongs to prose or a lifetime, not to a string.
      if (c === "'" && /\w/.test(line[i - 1] ?? '') && /\w/.test(line[i + 1] ?? '')) out += c;
      else { quote = c; out += c; }
    } else if (c === '/' && line[i + 1] === '/' && line[i - 1] !== ':' || c === '#' && /\s/.test(line[i - 1] ?? ' ') && /\s/.test(line[i + 1] ?? ' ')) {
      return out;
    } else out += c;
  }
  return out;
}

const depthOf = (text: string) => [...text].reduce((depth, c) => depth + ('([{'.includes(c) ? 1 : ')]}'.includes(c) ? -1 : 0), 0);

function balanced(text: string, open: number) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if ('([{'.includes(text[i]!)) depth++;
    else if (')]}'.includes(text[i]!) && --depth === 0) return i;
  }
  return -1;
}

export function indentOf(line: string) {
  return lead.exec(line)![0].replace(/\t/g, '    ').length;
}

type Source = { raw: string[]; mask: string[]; indent: number[]; code: boolean[]; cut: boolean[] };

export function prepare(input: readonly string[]): Source {
  // Generated or minified lines have no layout from which a condition can be read back.
  const cut = input.map(line => line.length > 600);
  const raw = input.map((line, at) => cut[at] ? '' : line);
  let block = '';
  const code: boolean[] = [];
  for (const [at, line] of raw.entries()) {
    const text = line.trim();
    if (cut[at]) { code.push(!block); continue; }
    if (block) {
      if (text.includes(block)) block = '';
      code.push(false);
      continue;
    }
    const opened = /^(\/\*|<!--|"""|''')/.exec(text)?.[1];
    if (opened) {
      const close = opened === '/*' ? '*/' : opened === '<!--' ? '-->' : opened;
      if (!text.slice(opened.length).includes(close)) block = close;
    }
    code.push(!!text && !comment.test(text));
  }
  return { raw, mask: raw.map(masked), indent: input.map(indentOf), code, cut };
}

/** The complete condition, or nothing when its end is not visible in this original. */
function conditionAt({ raw, mask, cut }: Source, at: number, from: number, keyword: string) {
  let text = raw[at]!.slice(from);
  let shape = mask[at]!.slice(from);
  let end = at;
  while (depthOf(shape.replace(/\{\s*$/u, '')) > 0 || /(?:&&|\|\||\band|\bor|\\)\s*$/u.test(shape)) {
    end++;
    if (end >= raw.length || end - at >= conditionLines || cut[end]) return;
    text += '\n' + raw[end]!;
    shape += '\n' + mask[end]!.padEnd(raw[end]!.length);
  }
  shape = shape.padEnd(text.length);
  const first = shape.search(/\S/);
  if (first < 0) return;
  if (shape[first] === '(') {
    const close = balanced(shape, first);
    if (close < 0) return;
    const after = shape.slice(close + 1).trim();
    // `if (a) || b:` continues beyond the first group.
    if (!/^(?:&&|\|\||and\b|or\b|[=!<>]=?|[-+*/%.?])/u.test(after) || keyword === 'catch') {
      return { condition: text.slice(first + 1, close), rest: text.slice(close + 1).replace(/^\s*[:{]?\s*/u, ''), end,
        braced: /^\s*\{/u.test(text.slice(close + 1)) };
    }
  }
  let depth = 0;
  let stop = -1;
  for (let i = first; i < shape.length; i++) {
    const c = shape[i]!;
    if (!depth && (c === '{' || c === ':' && shape[i + 1] !== ':' && shape[i - 1] !== ':' && shape[i + 1] !== '=' ||
        /^\s(?:then\b|->|=>)/u.test(shape.slice(i, i + 6)))) { stop = i; break; }
    if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) depth--;
  }
  if (stop < 0) return;
  return { condition: text.slice(first, stop), rest: text.slice(stop).replace(/^\s*(?:then\b|->|=>|[:{])\s*;?/u, '').trim(), end,
    braced: /^\s*\{/u.test(text.slice(stop)) };
}

function substantive(raw: string, mask: string): Pick<Outcome, 'text' | 'ends'> | undefined {
  const text = raw.trim().replace(/^\}\s*/u, '');
  const shape = mask.trim().replace(/^\}\s*/u, '');
  if (!text || /^[{}()\];,\s]*$/u.test(text) || comment.test(text)) return;
  if (terminal.test(shape)) return { text, ends: true };
  if (noise.test(shape) || head.test(shape) || elseHead.test(shape) ||
      /^(?:for|while|do|try|with|switch|match|finally|using|synchronized|def|function|class|import|from|use|package|pass)\b/u.test(shape)) return;
  if (assigned.test(shape) || called.test(shape) || kept.test(shape)) return { text, ends: false };
}

function statement(source: Source, at: number): Outcome | undefined {
  if (!source.code[at]) return;
  const found = substantive(source.raw[at]!, source.mask[at]!);
  if (!found) return;
  let end = at;
  let shape = source.mask[at]!.trim().replace(/^\}\s*/u, '');
  while (depthOf(shape) > 0 && end + 1 < source.raw.length && end - at < conditionLines) shape += source.mask[++end]!;
  return { line: at, end, text: end === at ? found.text : source.raw.slice(at, end + 1).map(row => row.trim()).join(' '), ends: found.ends };
}

const closing = /^[\s})\];,]*$/u;

/** The result depends on another condition first, so its action is never presented as the answer to this one. */
const deeper = (source: Source, at: number): Outcome => ({ line: at, end: at, text: source.raw[at]!.trim(), ends: false, nested: true });
const branching = (source: Source, at: number) => source.cut[at] || further.test(source.mask[at]!.trim());

// A plain local name. A field, an index or several names at once can matter beyond this path, so they are not followed.
const kept = /^(?:(?:const|let|var|val|final|auto|mut|my|local)\s+)*(?:[\w.]+(?:<[^=]*>)?(?:\[\])*\??\s+)?(\$?[\p{L}_]\w*)(?:\s*:\s*[^=:]+)?\s*(?::=|([-+*/%|&^?.]{0,2})=)(?![=>])/u;
const stepLimit = 4;
const stepLines = 60;
const inner = /^(?:\}\s*)?(?:for|foreach|while|do|loop|try|with|using|synchronized|repeat|begin)\b/u;
const declared = /^(?:(?:let|var|mut)\s+)?[\w.<>[\],\s]*\w\s*;$/u;
const chooses = /[^?]\?\s+[^?.:)]|\sif\s.+\selse\s|(?:=|\()\s*if\b|\?\?/u;

/** Keeping a value is a step. What comes of it is read from the same level only, and a further condition is named by its place. */
function follow(source: Source, step: Outcome, links = 0): Outcome {
  const name = step.ends || step.nested ? undefined : kept.exec(step.text)?.[1];
  // Two statements on one line already show what comes next.
  if (!name || /;\s*\S/u.test(masked(step.text))) return step;
  const uses = new RegExp(`(?<![\\w$]${name.startsWith('$') ? '' : '|(?<!\\.\\.)\\.|->'})${name.replace('$', '\\$')}(?![\\w$]|\\s*=(?!=)|:(?!:))`, 'u');
  const used = (from: number, end: number, skip = 0) => {
    const raw = source.raw.slice(from, end + 1).join('\n').trim();
    // A string can carry the value, but only where it is filled in.
    return uses.test(source.mask.slice(from, end + 1).join('\n').trim().slice(skip)) || [...raw.matchAll(/\$?\{([^{}]*)\}/gu)].some(([, part]) => uses.test(part!));
  };
  const indent = source.indent[step.line]!;
  // Something that happens on this path without the value. It is the result when the value leads nowhere else.
  let action: Outcome | undefined;
  // Reporting it is the least a path can do, so it counts only when nothing else happens.
  let report: Outcome | undefined;
  const lead = (next = report) => next ? { ...step, next } : step;
  for (let at = step.end + 1; at < Math.min(source.raw.length, step.end + stepLines); at++) {
    if (!source.code[at] || source.indent[at]! > indent) continue;
    if (source.indent[at]! < indent) break;
    const text = source.mask[at]!.trim();
    if (closing.test(text) || /^\??\./u.test(text) || declared.test(text) && !/^(?:return|continue|break|yield)\b/u.test(text)) continue;
    const found = statement(source, at);
    if (!found) {
      const plain = { line: at, end: at, text: source.raw[at]!.trim(), ends: false };
      if (!source.cut[at] && noise.test(text)) { if (used(at, at)) report ??= plain; continue; }
      return lead(action ?? (branching(source, at) || inner.test(text) ? deeper(source, at) : plain));
    }
    const target = kept.exec(found.text);
    const uses = used(at, found.end, target?.[0].length) || !!target?.[2] && target[1] === name;
    if (!target) {
      if (/^(?:return|continue|break)\s*;?$/u.test(found.text)) return lead(action);
      if (uses && !returns(found, name)) return lead(found);
      if (found.ends) return lead(action ?? report ?? found);
      action ??= found;
    } else if (uses) {
      return lead(links + 1 >= stepLimit || chooses.test(source.mask[at]!) ? deeper(source, at) : follow(source, found, links + 1));
    } else if (target[1] === name) {
      // The first value never reaches anything.
      return follow(source, found, links);
    }
    at = found.end;
  }
  return lead(action);
}

const returns = ({ text }: Outcome, name: string) => new RegExp(`^(?:return\\s+)?\\(?${name.replace('$', '\\$')}\\)?\\s*;?$`, 'u').test(text);
const constant = /^return\s+\(?(?:(None|null|nil|undefined|\[\s*\]|\{\s*\}|""|'')|(true|false|-?\d[\d.]*))\)?\s*;?$/iu;

/** What a path does with the value it kept. Returning that very name adds nothing to where the value came from. */
export function resultOf(step: Outcome | undefined): Outcome | undefined {
  let result: Outcome | undefined;
  for (let at = step; at?.next; at = at.next) if (!returns(at.next, kept.exec(at.text)?.[1] ?? '')) result = at.next;
  return result;
}

/** First observable action below a header, plus where that block stops and whether it leaves the path. */
function block(source: Source, from: number, indent: number) {
  let first: Outcome | undefined;
  let last: Outcome | undefined;
  let bodyIndent = -1;
  let at = from;
  for (; at < source.raw.length; at++) {
    if (!source.code[at]) continue;
    const text = source.raw[at]!;
    if (source.indent[at]! <= indent) {
      if (closing.test(text) && !/^\s*\}/u.test(text) || /^\s*\{\s*$/u.test(text)) continue;
      break;
    }
    if (bodyIndent < 0) bodyIndent = source.indent[at]!;
    if (!first && branching(source, at)) first = deeper(source, at);
    const found = statement(source, at);
    if (!found) {
      if (source.indent[at] === bodyIndent && !closing.test(text)) last = undefined;
      continue;
    }
    first ??= found;
    if (source.indent[at] === bodyIndent) last = found;
    at = found.end;
  }
  return { first: first && follow(source, first), next: at, ends: !!last?.ends };
}

/** Both sides of a conditional that is written on one line. */
function arms(rest: string, braced: boolean): [string, string?] {
  const shape = masked(rest);
  for (const { index } of shape.matchAll(/\belse\b/gu)) {
    if (depthOf(shape.slice(0, index)) === (braced ? -1 : 0)) return [rest.slice(0, index).replace(/\}\s*$/u, ''),
      rest.slice(index + 4).replace(/^\s*[:{]?\s*/u, '')];
  }
  return [rest];
}

function inline(source: Source, at: number, rest: string): Outcome | undefined {
  const text = rest.trim().replace(/\}\s*$/u, '').trim();
  if (text && further.test(masked(text))) return deeper(source, at);
  const found = text && substantive(text, masked(text));
  return found ? { line: at, end: at, ...found } : undefined;
}

function counterpart(source: Source, at: number, indent: number, leaves: boolean): Outcome | undefined {
  let next = at;
  while (next < source.raw.length && (!source.code[next] || source.indent[next]! === indent && /^\s*\}\s*$/u.test(source.raw[next]!))) next++;
  if (next >= source.raw.length) return;
  const text = source.mask[next]!.trim();
  if (source.indent[next] === indent) {
    const other = elseHead.exec(text);
    if (other) return inline(source, next, source.raw[next]!.trim().slice(text.length - other[1]!.length)) ?? block(source, next + 1, indent).first;
    if (chained.test(text) || /^case\b/u.test(text)) return deeper(source, next);
    if (/^default\b/u.test(text)) return inline(source, next, source.raw[next]!.trim().replace(/^default\s*(?:->|:)\s*/u, '')) ?? block(source, next + 1, indent).first;
  }
  if (!leaves) return;
  // After an early exit the remaining statements at this level are the other path.
  for (; next < source.raw.length; next++) {
    if (!source.code[next] || closing.test(source.raw[next]!)) continue;
    if (source.indent[next]! < indent) return;
    if (branching(source, next)) return deeper(source, next);
    const found = statement(source, next);
    if (found) return follow(source, found);
  }
}

const nextLine = (source: Source, at: number) => {
  while (at < source.raw.length && !source.code[at]) at++;
  return at;
};

/** A label without its own exit runs on into the next one, where the language works that way. */
function runsOn(source: Source, at: number) {
  if (/->|=>/u.test(source.mask[at]!)) return false;
  for (let line = at - 1; line >= 0; line--) if (/\bswitch\b/u.test(source.mask[line]!)) return /\bswitch\s*\(/u.test(source.mask[line]!);
  return false;
}

function branches(source: Source, result: Distinction[]) {
  let labels: { line: number; indent: number; conditions: string[] } | undefined;
  for (let at = 0; at < source.raw.length; at++) {
    if (!source.code[at]) continue;
    const trimmed = source.mask[at]!.trim();
    const match = head.exec(trimmed);
    if (!match) continue;
    const keyword = match[1]!.replace(/\s+/g, ' ');
    const offset = source.raw[at]!.length - source.raw[at]!.trimStart().length + trimmed.length - match[2]!.length;
    const found = conditionAt(source, at, offset, keyword);
    const condition = found?.condition.trim();
    if (!found || !condition && !['catch', 'except', 'rescue'].includes(keyword)) continue;
    const indent = source.indent[at]!;
    const [taken, other] = arms(found.rest, found.braced);
    const own = inline(source, found.end, taken);
    const body = own ? { first: own, next: found.end + 1, ends: own.ends } : block(source, found.end + 1, indent);
    if (labels && (keyword !== 'case' || labels.indent !== indent)) labels = undefined;
    if (keyword === 'case' && !body.first) {
      const next = nextLine(source, body.next);
      if (next < source.raw.length && source.indent[next] === indent && /^case\b/u.test(source.mask[next]!.trim())) {
        labels = { line: labels?.line ?? at, indent, conditions: [...labels?.conditions ?? [], condition!] };
        at = found.end;
        continue;
      }
    }
    const line = labels?.line ?? at;
    // The keyword turns the condition round. Without it both results would read the wrong way.
    const whole = (keyword === 'unless' ? 'unless ' : '') + [...labels?.conditions ?? [], condition].join(', ');
    labels = undefined;
    if (['catch', 'except', 'rescue'].includes(keyword)) {
      if (body.first) result.push({ kind: 'fallback', line, end: found.end, condition: condition || keyword, yes: body.first });
      at = found.end;
      continue;
    }
    const no = other !== undefined ? other.trim() ? inline(source, found.end, other) : block(source, found.end + 1, indent).first :
      keyword === 'case' && !body.ends && runsOn(source, at) ? undefined : counterpart(source, body.next, indent, body.ends);
    if (body.first || no) {
      const alternative = no && (other !== undefined || no.line >= body.next && elseOrCase(source, body.next, indent));
      // Leaving with a value is one of two results. Leaving before any effect is an exit.
      const kind = !body.first || !no && !body.ends ? 'action' : body.ends && !alternative && !writes(body.first) ? 'exit' : 'branch';
      result.push({ kind, line, end: found.end, condition: whole, yes: body.first, no });
    }
    at = found.end;
  }
}

const writes = (outcome: Outcome) => !outcome.ends;

function elseOrCase(source: Source, at: number, indent: number) {
  let next = at;
  while (next < source.raw.length && (!source.code[next] || /^\s*\}\s*$/u.test(source.raw[next]!) && source.indent[next] === indent)) next++;
  const text = source.mask[next]?.trim() ?? '';
  return source.indent[next] === indent && (elseHead.test(text) || chained.test(text) || /^(?:case|default)\b/u.test(text));
}

function expressions(source: Source, result: Distinction[]) {
  for (let at = 0; at < source.raw.length; at++) {
    if (!source.code[at]) continue;
    const raw = source.raw[at]!;
    const mask = source.mask[at]!.padEnd(raw.length);
    const here = (text: string): Outcome => ({ line: at, end: at, text: text.trim(), ends: false });
    if (/^\s*(?:import|from|use|package|using|#include)\b/u.test(mask)) continue;
    const question = /[^?]\s\?\s+(?![?.:)])/u.exec(mask);
    const colon = question ? separator(mask, question.index + 3) : -1;
    if (question && colon > 0 && !head.test(mask.trim())) {
      const condition = raw.slice(opens(mask, question.index), question.index + 1).trim();
      const other = raw.slice(colon + 1, closes(mask, colon + 1)).trim();
      if (condition && other) result.push({ kind: 'choice', line: at, end: at, condition,
        yes: here(raw.slice(question.index + 3, colon)), no: here(other) });
      continue;
    }
    // `x = if (a) b else c` puts the condition first.
    const leading = /(?:[=(,]|->|=>|\breturn)\s*if\b/u.exec(mask);
    if (leading && !head.test(mask.trim())) {
      const found = conditionAt(source, at, leading.index + leading[0].length, 'if');
      const [yes, no] = found && found.end === at ? arms(found.rest, found.braced) : [];
      const ending = no === undefined ? '' : no.slice(0, closes(masked(no), 0)).trim();
      if (found && yes?.trim() && ending) result.push({ kind: 'choice', line: at, end: at, condition: found.condition.trim(), yes: here(yes), no: here(ending) });
      continue;
    }
    const inlineIf = /\s(if)\s(.+?)\selse\s(.+)$/u.exec(mask);
    if (inlineIf && !head.test(mask.trim())) {
      const from = inlineIf.index;
      const test = from + 4;
      const other = test + inlineIf[2]!.length + 6;
      result.push({ kind: 'choice', line: at, end: at, condition: raw.slice(test, test + inlineIf[2]!.length).trim(),
        yes: here(raw.slice(opens(mask, from), from)), no: here(raw.slice(other, closes(mask, other))) });
      continue;
    }
    const comprehension = /\sfor\s.+\sin\s.+?\sif\s(.+?)[\])}]*\s*[;,:]?\s*$/u.exec(mask);
    if (comprehension) {
      const from = mask.lastIndexOf(comprehension[1]!);
      result.push({ kind: 'selection', line: at, end: at, condition: raw.slice(from, closes(mask, from)).replace(/:\s*$/u, '').trim() });
      continue;
    }
    const missing = /\S\s*(\?\?)=?\s*(\S.*?)[;,)]*\s*$/u.exec(mask);
    if (missing) {
      const from = mask.lastIndexOf('??');
      const other = from + (mask[from + 2] === '=' ? 3 : 2);
      result.push({ kind: 'fallback', line: at, end: at, condition: raw.slice(opens(mask, from - 1), from).trim(),
        no: here(raw.slice(other, closes(mask, other)).trim() || source.raw[at + 1]?.replace(/[;,]\s*$/u, '') || '') });
      continue;
    }
    invoked.lastIndex = 0;
    for (let call = invoked.exec(mask); call; call = invoked.exec(mask)) {
      const parts = words(call[1]!, 1);
      const chooses = parts.some(part => keeps.has(part));
      const drops = parts.some(part => removes.has(part)) || chooses && parts.includes('out');
      if (!drops && !chooses || parts.includes('index')) continue;
      if (/\b(?:function|def|fn|func)\s+$/u.test(mask.slice(0, call.index + 1))) continue;
      const open = call.index + call[0].length - 1;
      let text = raw;
      let shape = mask;
      let end = at;
      let close = balanced(shape, open);
      while (close < 0 && end + 1 < source.raw.length && end - at < conditionLines) {
        end++;
        text += '\n' + source.raw[end]!;
        shape += '\n' + source.mask[end]!.padEnd(source.raw[end]!.length);
        close = balanced(shape, open);
      }
      if (close < 0) break;
      const condition = text.slice(open + 1, close).trim();
      // An arrow alone may only map each row. A filter's arrow is its predicate.
      const inner = parts.includes('select') || drops ? shape.slice(open + 1, close).replace(/=>|->/gu, '  ') : shape.slice(open + 1, close);
      if (!condition || !decides.test(inner) && !(drops && /=>|->|\blambda\b/u.test(shape.slice(open + 1, close))) && !/['"](?:=|!=|<|>|<=|>=|in|not in|like)['"]/u.test(condition)) continue;
      result.push({ kind: 'selection', line: at, end, condition, ...(drops ? { drops: true as const } : {}) });
      break;
    }
  }
}

/** Start of the expression that ends at `at`, within its own brackets, argument, key or assignment. */
function opens(mask: string, at: number) {
  let depth = 0;
  for (let i = at; i >= 0; i--) {
    const c = mask[i]!;
    if (')]}'.includes(c)) depth++;
    else if ('([{'.includes(c) && --depth < 0) return i + 1;
    if (depth) continue;
    if (c === ',' || c === ';' || c === ':' && mask[i + 1] === ' ' || c === '=' && !/[=!<>]/u.test(mask[i - 1] ?? '') && mask[i + 1] !== '=' ||
        c === '>' && mask[i - 1] === '=') return i + 1;
    if (/\s/u.test(c) && /\breturn$/u.test(mask.slice(0, i))) return i + 1;
  }
  return 0;
}

function closes(mask: string, from: number) {
  let depth = 0;
  for (let i = from; i < mask.length; i++) {
    const c = mask[i]!;
    if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c) && --depth < 0) return i;
    else if (!depth && (c === ',' || c === ';')) return i;
  }
  return mask.length;
}

function separator(mask: string, from: number) {
  let depth = 0;
  for (let i = from; i < mask.length; i++) {
    if ('([{'.includes(mask[i]!)) depth++;
    else if (')]}'.includes(mask[i]!) && --depth < 0) return -1;
    else if (!depth && mask[i] === ':' && mask[i + 1] !== ':' && mask[i - 1] !== ':') return i;
  }
  return -1;
}

const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const limits = /不|未|无|非|禁止|仅|只|除|例外|但|若|如|(?<!应)当|须|必须|应当先|再|超过|至少|至多|以内|之前|之后|直到|\b(?:not|no|only|unless|except|must|cannot|never|if|when|until|before|after|however|otherwise|at least|at most|within)\b/iu;

// The day a paper was signed, and set phrases that only lead to an answer (经研究，现答复如下), are no statements about the matter.
const formal = new RegExp('^(?:\\d{4}\\s*年\\s*\\d{1,2}\\s*月\\s*\\d{1,2}\\s*日|(?!.*(?:[不未无非仅只限除若须方]|\\d))' +
  '(?:(?:经[研核调审]\\p{Script=Han}{1,3}|根据\\p{Script=Han}{1,12}|[^，,]*(?:收悉|问题|事项|情况|的事))[，,]){0,2}' +
  '(?:现|特|兹)?(?:[将就对]\\p{Script=Han}{1,16}|予以)?(?:答复|通知|函复|批复|公告)如下)[。：:]?$', 'u');

/** Sentences of prose. Whether a sentence has authority is decided elsewhere. */
export function clauses(raw: readonly string[]): Distinction[] {
  const result: Distinction[] = [];
  let fenced = false;
  // One sentence can run over several hard-wrapped lines. Its beginning often holds the condition.
  let open: { line: number; end: number; text: string } | undefined;
  const close = () => {
    const condition = open?.text.trim().replace(/^(?:[-*+>]|\d+[.)])\s+/u, '');
    if (condition && condition.length >= 8 && !formal.test(condition)) result.push({ kind: 'clause', line: open!.line, end: open!.end, condition });
    open = undefined;
  };
  for (const [line, row] of raw.slice(0, maximumLines).entries()) {
    const text = row.length > 4000 ? '' : row.trim();
    if (/^(?:`{3,}|~{3,})/u.test(text)) { close(); fenced = !fenced; continue; }
    if (fenced || !text || /^(?:#|\|?\s*:?-{3,}|<!--)/u.test(text)) { close(); continue; }
    const wrapped = open && line - open.line < 8 && !/^(?:[-*+>|]|\d+[.)、])/u.test(text) &&
      (/[，、,：:（(—-]$/u.test(open.text) || open.text.length >= 30 && !open.text.startsWith('|') || /^\p{Ll}/u.test(text));
    if (!wrapped) close();
    for (const [index, sentence] of text.split(/(?<=[。；！？;!?])|(?<=\.)\s+(?=\p{Lu})/u).entries()) {
      if (index || !open) { close(); open = { line, end: line, text: sentence }; }
      else open = { ...open, end: line, text: open.text + (cjk.test(open.text.at(-1)!) || /[，、：（]$/u.test(open.text) ? '' : ' ') + sentence };
      if (/[。；！？;!?]$/u.test(sentence)) close();
    }
  }
  close();
  return result;
}

export function distinctions(raw: readonly string[]): Distinction[] {
  const source = prepare(raw.slice(0, maximumLines));
  const result: Distinction[] = [];
  branches(source, result);
  expressions(source, result);
  return result.sort((a, b) => a.line - b.line || a.end - b.end);
}

export const definition = /^\s*(?:(?:export|default|public|private|protected|internal|static|final|abstract|override|async|virtual|inline)\s+)*(?:function|def|func|fn|sub|class|interface|struct|trait|module|proc)\b/u;
const container = /^\s*(?:(?:export|default|public|private|protected|internal|static|final|abstract|sealed|partial)\s+)*(?:class|interface|struct|trait|module|object|enum)\b/u;
const containerLines = 40;
const method = /^\s*(?!(?:return|if|for|while|switch|catch|else|new|throw)\b)(?:[\w$<>[\],.?@]+\s+)*[\w$]+\s*\([^;]*\)\s*(?:throws\s+[\w,.\s]+|:\s*[\w<>[\]|.\s]+)?\s*\{?\s*$/u;

/** A parameter that merely shares the name does not make this block responsible for it. A parameter type or a registered text can. */
function addresses(line: string, name: string) {
  const key = keyOf(name);
  const open = line.indexOf('(');
  const own = (text: string) => lineKeys(text).filter(found => found.key === key);
  return open < 0 ? own(line).length > 0 : own(line.slice(0, open)).length > 0 ||
    own(line.slice(open)).some(({ name }) => /^\p{Lu}/u.test(name) || ['"', "'", '`'].some(mark => line.includes(mark + name + mark)));
}

/** Lines governed by an occurrence of a name: the body it defines or registers, or the line itself. */
export function reach(raw: readonly string[], at: number, name: string): { end: number; defines: boolean } {
  let start = at;
  const text = raw[at] ?? '';
  // An annotation or decorator speaks about the definition below it.
  if (/^\s*(?:@|#\[|\[\w)/u.test(text)) while (start + 1 < raw.length && !definition.test(raw[start]!) && !method.test(raw[start]!)) {
    if (start - at > 6 || !raw[start]!.trim()) return { end: at, defines: false };
    start++;
  }
  const line = raw[start]!;
  const names = definition.test(line) || method.test(line) && /[{)]\s*$/u.test(line) && !/^\s*[\w$.]+\(/u.test(line);
  const registers = /(?:=>|\bfunction\b.*\)|->)\s*\{?\s*$|\{\s*$/u.test(line) && /\(/u.test(line) && !/^\s*(?:\}\s*)?(?:if|else|for|while|switch|catch)\b/u.test(line);
  // `kind == 'x'` hands the block below it to whoever sent that value.
  const routes = head.test(line.trim()) && new RegExp(`["'\`]${name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}["'\`]`, 'u').test(line);
  if (!names && !registers && !routes || start === at && !routes && !addresses(line, name)) return { end: at, defines: false };
  const indent = indentOf(line);
  let end = start;
  while (end + 1 < raw.length && (!raw[end + 1]!.trim() || indentOf(raw[end + 1]!) > indent || /^\s*[{})]/u.test(raw[end + 1]!) && end === start)) end++;
  // The name of a long type covers many unrelated conditions, so it does not lead to any one of them.
  if (container.test(line) && end - start > containerLines) return { end: at, defines: false };
  return { end, defines: end > start };
}

// Wording that lays something down: a prohibition, a bound, a case or a duty. A record that something was not seen only reports.
// ponytail: a word list, so an unusual wording is missed and a common one can mislead. It only decides what to ask about.
const normative = new RegExp([
  '不(?:得|能|可|予|准|许|再|接受|受理|办理|超|少于|多于|低于|高于|足|符)', '不(?:交|收|退|补|借|发|计|算)(?!\\S?[过了清])', '未经|未\\S{1,6}(?:的|者|前|时)', '禁止|严禁|一律|必须|应当|方可|否则|除外|例外|除非|直到',
  '仅(?!供参考)|只(?:有|能|限|可)', '(?<![所按急])需(?!求)|须', '若(?!干)|如(?:果|遇|有|需)|(?<![待遭机际境])遇(?!见)|逾期|(?:以|之)(?:内|前|上|下)|超过|达到|满[\\d一二两三四五六七八九十]',
  '至[少多迟]|最[多少长短高低迟晚早]|[低高少多大小]于|限(?=\\S{0,2}[\\d一二两三四五六七八九十])', '才(?=[能可会算准予])', '先[^。；;]*[再后]', '的(?=[，,]|[按照由](?![钮片来]))',
  '(?<=[\\p{Script=Han}\\w])(?<![供相对反效适响感回])应(?![用届急])(?=\\p{Script=Han})', '(?<![小及按同临随准定当平暂实计工历有平此])时(?![间候期长段刻代])',
  '\\b(?:must|shall|only|unless|except|cannot|not allowed|if|when|until|otherwise|at least|at most|within|(?:more|less|fewer) than|exceeds?|(?:over|under) \\d+)\\b',
].join('|'), 'iu');

/** Wording under which a reader has to act one way or another. */
export const conditional = (text: string) => normative.test(text);

/** What the lines of one original do with a name. A name that is only repeated, recorded or checked for presence has no role. */
export function roles(raw: readonly string[], prose: boolean): (at: number, name: string) => Role | undefined {
  const conditions = new Map<number, string>();
  if (!prose) for (const { line, end, condition, kind } of distinctions(raw)) if (kind === 'fallback' || !presence.test(condition)) {
    for (let at = line; at <= end; at++) conditions.set(at, (conditions.get(at) ?? '') + '\n' + condition);
  }
  return (at, name) => {
    const line = raw[at]!;
    const spoken = prose || comment.test(line.trim());
    if (!spoken && (conditions.get(at)?.includes(name) || routes(line, name) || reach(raw, at, name).defines)) return '!';
    return spoken && line.split(/[。；！？;!?]|\.\s/u).some(part => part.includes(name) && normative.test(part)) ? '~' : undefined;
  };
}

/** `'x': stop` and `X => stop` hand a value to what handles it. A value that is only recorded beside a name does not. */
function routes(line: string, name: string) {
  const caps = /^[\p{Lu}\d_]+$/u.test(name);
  if (!/:|=>|->/u.test(line) || !caps && !['"', "'", '`'].some(mark => line.includes(mark + name + mark))) return false;
  const exact = name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const mark = caps ? '["\'`]?' : '["\'`]';
  return new RegExp(`${mark}${exact}${mark}\\]?\\s*(?::(?!:)|=>|->)\\s*(?!(?:true|false|null|none|nil)\\b)[\\p{L}_$][\\w$.:]*\\s*(?:[,(})]|$)`, 'iu').test(line);
}

const stored = /^(?:this|self|\$this)\s*(?:\.|->)\s*[_#]*(\w+)\s*=\s*\$?\1\s*;?$/u;
/** First observable action inside a body that has no condition of its own. */
export function effectAt(raw: readonly string[], from: number, end: number): Outcome | undefined {
  const source = prepare(raw.slice(0, end + 1));
  let step: Outcome | undefined;
  for (let line = from + 1; line <= end && line < source.raw.length; line++) {
    const found = statement(source, line);
    if (!found || /^return\b/u.test(found.text) || stored.test(found.text)) continue;
    if (!kept.test(found.text)) return found;
    step ??= found;
  }
  return step;
}

const common = new Set(['true', 'false', 'null', 'none', 'nil', 'undefined', 'return', 'this', 'self', 'await', 'async', 'const',
  'function', 'lambda', 'raise', 'throw', 'else', 'elif', 'unless', 'case', 'default', 'continue', 'break', 'and', 'not', 'the', 'for', 'new']);

/** Names, codes and numbers that can be recognized literally in another language's sentence. */
export function terms(text: string) {
  const result = new Set<string>();
  for (const [, value] of text.matchAll(/["'`]([^"'`\r\n]{2,60})["'`]/gu)) if (!common.has(value!.toLowerCase())) result.add(value!.toLowerCase());
  for (const [value] of text.matchAll(/[\p{L}_$][\p{L}\p{N}_$]*/gu)) {
    const name = value.replace(/^\$/u, '').toLowerCase();
    if (!cjk.test(name) && name.length >= 3 && !common.has(name)) result.add(name);
  }
  for (const [value] of text.matchAll(/(?<![\p{L}\p{N}_.])\d+(?:\.\d+)?/gu)) if (value.length > 1 || Number(value) > 1) result.add(value);
  return result;
}

const words = (name: string, shortest = 3) => name.replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2').toLowerCase().split(/[^\p{L}\p{N}]+/u)
  .filter(word => word.length >= shortest);

const joined = /[\p{Script=Latin}\p{N}_]/u;
const lowered = { from: '', to: '' };
function says(draft: string, term: string) {
  if (cjk.test(term)) return draft.includes(term);
  // Compared as text: a pattern built from an original could grow past what the engine compiles.
  if (lowered.from !== draft) { lowered.from = draft; lowered.to = draft.toLowerCase(); }
  const text = lowered.to;
  return wordAt(text, term.toLowerCase()) >= 0;
}

function wordAt(text: string, wanted: string, from = 0) {
  for (let at = text.indexOf(wanted, from); at >= 0; at = text.indexOf(wanted, at + 1)) {
    if (!joined.test(text[at - 1] ?? '') && !joined.test(text[at + wanted.length] ?? '')) return at;
  }
  return -1;
}

function pieces(text: string) {
  const parts = new Set<string>();
  for (const [run] of text.matchAll(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]{2,}/gu)) {
    for (let i = 0; i + 1 < run.length; i++) parts.add(run.slice(i, i + 2));
  }
  for (const word of words(text)) if (!common.has(word)) parts.add(word);
  return parts;
}

const known = new Map<string, Set<string>>();
/** The same sentences are compared with every line of an original. */
function piecesOf(text: string) {
  let found = known.get(text);
  if (!found) {
    if (known.size >= 4000) known.clear();
    known.set(text, found = pieces(text));
  }
  return found;
}

/** Share of the original's wording that literally recurs in the draft. */
export function overlap(original: string, draft: string) {
  const expected = piecesOf(original);
  if (!expected.size) return 0;
  const actual = piecesOf(draft);
  return [...expected].filter(part => actual.has(part)).length / expected.size;
}

export const clauseLabel = /^[\p{Script=Han}]{0,4}(?:条款\s*[\d.]+|第\s*[\d一二三四五六七八九十百]+\s*[条款项章节])[\s:：、]*/u;

// Short wording that turns, limits or bounds a statement. A sentence that lost one of them says something else.
const turning = [
  /不(?!超过|多于|高于|晚于|少于|低于|早于|足|满|同|仅)|未|无(?!论)|没|非(?!常)|禁止|拒|勿|除外|\b(?:not|no|never|without|cannot|except|unless)\b|n't\b/iu,
  /仅|只(?!要)|唯一|\bonly\b/iu,
  /至少|最少|不少于|不低于|不早于|以上|(?<!不)(?:超过|高于|多于|大于|晚于)|\b(?:at least|(?<!no )(?:more|later) than|above|over|exceed\w*|no less than)\b/iu,
  /至多|最多|不超过|不多于|不高于|不晚于|以下|以内|(?<!不)(?:低于|少于|小于|早于)|不足|不满|\b(?:at most|(?<!no )less than|below|under|within|no more than|up to)\b/iu,
  /之前|以前|(?<=[\d点时日天月年\p{Script=Han}] ?)前(?![述款条者往台提])|\b(?:before|until|prior to)\b/iu,
  /之后|以后|(?<=[\d点时日天月年\p{Script=Han}] ?)后(?![续果者台勤备面])|\bafter\b/iu,
];
const amount = /(\d+(?:\.\d+)?|[二两三四五六七八九十百]+)\s*(个?工作日|周岁|小时|分钟|个月|[万亿日天周月年时分秒元件个名人次箱单份岁米克吨倍折%％℃度]|[A-Za-z]+)/gu;
const digits = '零一二三四五六七八九';
function numeral(text: string) {
  if (/\d/u.test(text)) return Number(text);
  let total = 0, digit = 0;
  for (const c of text.replaceAll('两', '二')) {
    if (c === '十' || c === '百') { total += (digit || 1) * (c === '十' ? 10 : 100); digit = 0; } else digit = digits.indexOf(c);
  }
  return total + digit;
}
const amounts = (text: string) => [...text.matchAll(amount)].map(({ 0: whole, 1: value, 2: unit }) => ({ whole, value: String(numeral(value!)),
  key: numeral(value!) + unit!.toLowerCase().replace('日', '天').replace(/^个(?=.)/u, '').replace('％', '%') }));
/** 26 000 and 26,000 are one number, 06:00 and 6:00 one time. */
const grouped = (text: string) => text.replace(/(?<=(?<!\d)\d{1,3}(?:[ ,\u00a0\u2009]\d{3})*)[ ,\u00a0\u2009](?=\d{3}(?!\d))|(?<!\d)0(?=\d[:：]\d{2})/gu, '');

// One draft is compared with every sentence of an original in turn.
const spoken = { from: '', to: '' };

/** The part of a draft that speaks about this sentence. A `not` elsewhere does not make up for one lost here. */
function closest(original: string, draft: string) {
  const rows = draft.split(/[。；！？;!?\r\n]|\.\s/u).filter(row => row.trim()).map(row => ({ row, near: overlap(original, row) }));
  const best = Math.max(0, ...rows.map(row => row.near));
  return best ? rows.filter(row => row.near >= best / 2).map(({ row }) => row).join('\n') : draft;
}

/** Runs of a closely followed sentence that have no literal counterpart in the draft. */
export function missing(original: string, draft: string) {
  original = grouped(original);
  if (spoken.from !== draft) Object.assign(spoken, { from: draft, to: grouped(draft) });
  draft = spoken.to;
  const actual = piecesOf(draft);
  const runs: string[] = [];
  original = original.replace(clauseLabel, '');
  // What is measured says whose amount it is. The amount itself would find any sentence with the same number.
  const measured = original.replace(amount, ' ');
  const near = closest(measured, draft);
  // An amount further on still belongs here while that sentence goes on about what the closest one took from the original.
  const told = piecesOf(near), matter = new Set([...piecesOf(measured)].filter(part => told.has(part)));
  const statement = draft.split('\n').filter(row => near.split('\n').some(part => row.includes(part)) || [...piecesOf(row)].some(part => matter.has(part))).join('\n');
  const written = new Set(amounts(statement).map(row => row.key));
  // The same amount or bound in another spelling is not a gap in the wording around it.
  let wording = original;
  for (const { whole, key } of amounts(original)) if (written.has(key)) wording = wording.replaceAll(whole, ' ');
  for (const turn of turning) if (turn.test(near)) wording = wording.replace(turn, ' ');
  for (const [run] of wording.matchAll(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu)) {
    let start = -1;
    for (let i = 0; i <= run.length; i++) {
      // A character is accounted for when either neighbouring pair recurs.
      const kept = i === run.length || actual.has(run.slice(i, i + 2)) || i > 0 && actual.has(run.slice(i - 1, i + 1));
      if (!kept && start < 0) start = i;
      if (kept && start >= 0) {
        // A few connecting characters are usually rewording. A shorter run counts only when it limits something.
        const text = run.slice(start, i);
        if (text.length >= 4 || text.length === 3 && limits.test(text)) runs.push(text);
        start = -1;
      }
    }
  }
  for (const [value] of original.matchAll(/(?<![\p{L}\p{N}_.])\d+(?:\.\d+)?%?/gu)) if (!says(draft, value)) runs.push(value);
  for (const { whole, key, value } of amounts(original)) if (!written.has(key) && !runs.includes(value)) runs.push(whole);
  for (const turn of turning) {
    const found = turn.exec(original);
    if (!found || turn.test(near)) continue;
    const text = original.slice(found.index, found.index + found[0].length + 4).split(/[，。；、,;.!?！？\s]/u)[0] || found[0];
    if (!runs.some(run => run.includes(found[0]) || text.includes(run))) runs.push(text);
  }
  return runs;
}

const only = (own: Set<string>, other: Set<string>) => [...own].filter(term => !other.has(term));

const emptiness = /\b(?:none|null|nil|undefined|empty|nothing)\b|空(?:值|列表|集合|结果)|(?:返回|得到|是|为)空|(?:没有|无|不返回)(?:任何)?(?:返回)?(?:结果|值)/iu;

/** Results of a kept value that no sentence shows, for each side whose value is written. */
export function unstated(point: Distinction, draft: string): Outcome[] {
  // Behind an early exit stands the rest of the body, which is not an answer to this condition.
  if (point.kind === 'exit') return [];
  const texts = (step?: Outcome): string => step ? step.text + '\n' + texts(step.next) : '';
  return [point.yes, point.no].flatMap((step, index, sides) => {
    const result = resultOf(step);
    if (!step || !result || result.nested) return [];
    const other = texts(sides[1 - index]);
    const value = only(terms(step.text), terms(point.condition + '\n' + other));
    if (!value.some(term => says(draft, term))) return [];
    const [, none, literal] = constant.exec(result.text) ?? [];
    if (none) return emptiness.test(draft) ? [] : [result];
    if (literal) return says(draft, literal) ? [] : [result];
    const own = only(terms(result.text), terms([point.condition, step.text, other].join('\n')));
    return !own.length || own.some(term => says(draft, term)) ? [] : [result];
  });
}

/** Literal comparison only. A paraphrase can still express every condition reported here as absent. */
export function coverage(point: Distinction, draft: string, frequency: (term: string) => number): Coverage {
  const found = visible(point, draft, frequency);
  return found === 'covered' && unstated(point, draft).length ? 'partial' : found;
}

type Frequency = (term: string) => number;
const mentions = (values: Iterable<string>, draft: string, frequency: Frequency) => [...values].some(term => frequency(term) <= 3 && says(draft, term));
/** `loan.reader.optOut` is about optOut. Mentioning the loan elsewhere does not state it. */
const guardOf = (point: Distinction) => terms(point.condition.replace(access, (whole, last: string) => plainMember.test(last) ? whole : last));

function visible(point: Distinction, draft: string, frequency: Frequency): Coverage {
  if (point.kind === 'clause') {
    const wording = point.condition.replace(clauseLabel, '');
    if (overlap(wording, draft) >= 0.5) return missing(wording, draft).length ? 'partial' : 'covered';
    return 'none';
  }
  // Several listed values that all recur were clearly written from this condition, however common each one is.
  const listed = [...point.condition.matchAll(/["']([^"'\r\n]{2,60})["']/gu)].map(([, value]) => value!);
  if (listed.length > 1 && listed.every(value => says(draft, value))) return 'covered';
  const mentioned = (values: Iterable<string>) => mentions(values, draft, frequency);
  const [yes, no] = [point.yes, point.no].map(side => terms([side?.text, resultOf(side)?.text].join('\n'))) as [Set<string>, Set<string>];
  const g = mentioned(guardOf(point));
  if (point.kind === 'exit') return g || mentioned(only(yes, no)) ? 'covered' : 'none';
  if (point.kind === 'selection' || point.kind === 'fallback') {
    const parts = point.condition.split(/&&|\|\||\band\b|\bor\b/u).map(terms).filter(part => part.size);
    const seen = parts.filter(part => mentioned(part)).length;
    if (seen && seen === parts.length || point.kind === 'fallback' && mentioned(point.no ? no : yes)) return 'covered';
    return seen ? 'partial' : 'none';
  }
  const y = mentioned(only(yes, no));
  const n = mentioned(only(no, yes));
  if (y && n || g && (y || n) || point.kind === 'action' && (g || y || n)) return 'covered';
  return y || n || g ? 'partial' : 'none';
}

const turned = /不(?!同(?!时)|仅|超过|多于|少于|高于|低于|早于|晚于)|未|非(?!常)|没|无(?!论)|缺少?|漏|丢失?|失[败效]|过期|错误|异常|为?空(?!间)|假(?![日期])|否|等待|除非?|以外|之外|反之|其余|其他|其它|\b(?:not|unless|except|otherwise|else|without|false|null|none|neither|nor|no|lack\w*|missing|absent|absence|awaiting|empty|invalid|fail\w*)\b|n't\b|!(?=[\w($=])|≠|<>|[✗✘❌×]/giu;
const comparing = /[<>]|!=|\b(?:not|unless)\b|!(?!=)|\b(?:null|None|nil|undefined|false|False)\b/u;
const compound = /&&|\|\||\band\b|\bor\b/u;
// The first group stays below a bound, the second one reaches it.
const bounds = /(不超过|不多于|不大于|不高于|不晚于|未超过|没超过|低于|少于|小于|早于|不足|未满|不满|未达到?|没到|以下|以内|之内|以前|之前|最多|至多|<=?|≤|\b(?:less than|fewer than|no more than|not exceed\w*|under|below|within|at most|up to|before)\b)|(不低于|不少于|不小于|不早于|超过|多于|大于|高于|晚于|以上|以后|之后|达到|满|至少|>=?|≥|\b(?:no less than|not less than|more than|over|above|exceed\w*|at least|after)\b)/giu;
const remaining = /否则|反之|其余|其他|其它|\b(?:otherwise|else|others?|rest|remaining)\b/iu;
const elsewise = /^\s*(?:但|而|and\s+)?\s*(?:否则|反之|其余|其他|其它|otherwise\b|else\b)/iu;
const opening = /(?:时|后|的|的话|情况下?)\s*$|^\s*(?:除非|若|如|当|凡|只要|一旦|unless\b|if\b|when\b|once\b|where\b)/iu;
// The words that may stand between a condition and its result, or after both. Any other word can make the sentence say something
// else about them, such as skipping, ending or explaining the result, and there are too many of those to list.
const linking = /(?<![\w$])[a-z_$][\w$.]*(?:\(\))?\s*(?=返回)|\bthe\s+\w+(?:\s+function)?\s+(?=returns\b)|[\p{Script=Han}]{0,6}(?:结果|状态)(?=\s*(?:为|是|[:：=]))|如果|情况下?|情形|条件|同时|全部|成立|满足|符合|为真|属实|具备|齐全?|返回|结果|状态|取值|得到?|记为|设为|置为|标为|判为|判定|进入|转为?|给出|输出|抛出|发出|发送|发布|调用|执行|使用|出现|存在|直接|立即|一律|自动|系统|程序|函数|适用于|用于|对应|表示|意味着|[时则就即便的都均是为会应与和且及它其该了在当若仅只才值走进记下有]|\b(?:then|it|is|are|the|an?|of|in|to|with|we|both|all|hold|holds|true|results?|status|state|return(?:s|ed)?|given|gives?|present|exists?|yields?|sen[dt]s?|calls?|raise[sd]?|throws?|if|when|where|whenever|only|for|and)\b|[-=]>|→/giu;
const units = /^\s*(?:天|日|小时|分钟|秒|元|次|个|岁|人|件|本|册|days?|hours?|minutes?)/iu;
const goesOn = /^[^\p{L}\p{N}]*(?:并|且|然后|and\b)/iu;
const those = /^\s*的?(?:包裹|订单|单据|请求|申请|用户|会员|访客|读者|客户|人员|记录|数据|文件|条目|工单|票据|账号|消息|任务|商品|货物|对象)(?=\s*$|\s*(?:都|均|就|则|即|会|返回|结果|状态|进|走|记|是|为))/u;
// One of several, and one value set against another, say something else than that the condition holds.
const partly = /之一|任一|一项|一个|其一|\b(?:either|any|one) of\b/iu;
// How things stand until the condition holds, or once it is gone.
const passing = /直到|等到|才会|跳过|撤|作废|结束|关闭|停用|注销|前(?![台端述提])|离开|退出|解除|覆盖|免|只差|到期|\b(?:until|before|leaves?|leaving|skip\w*|exempt\w*|other than|but|off)\b/iu;
const relating = /低于|高于|多于|少于|大于|小于|超过|不足/u;
// A side that goes on with a condition of its own does not name its result here.
const heading = /^\W*(?:else\s*)?(?:if|elif|elsif|elseif|unless|while|switch|match|case|for|when)\b/u;

/** `days > 30` points up, `30 > days` down. Anything more than one plain comparison has no direction. */
function pointing(condition: string) {
  if (compound.test(condition) || /!|\b(?:not|unless)\b/u.test(condition)) return;
  const [, left, sign] = /^([^<>]*)([<>])=?[^<>]*$/u.exec(condition) ?? [];
  return sign && ((sign === '>') !== /^[\s(]*-?\d/u.test(left!) ? 'up' : 'down');
}

/** `rest` is wording this reading cannot account for. Two versions of a sentence that share it can still be compared. */
type Tie = { side: 'yes' | 'no'; plain: boolean; rest: string; straight: boolean };
/** Reads the side whose result a sentence ties to this condition, clause by clause. Nothing is read where a clause names both
 *  results or turns the condition around twice. `plain`: this can be told without knowing what the sentence said before. */
export function ties(point: Distinction): (sentence: string) => Tie | undefined {
  const guard = guardOf(point);
  // A condition that comes next is not a result of this one.
  const words = (side: Outcome | undefined) => terms([side, resultOf(side)].map(step => step && !step.nested && !heading.test(step.text) ? step.text : '').join('\n'));
  const [yes, no] = [words(point.yes), words(point.no)];
  // A single digit turns up in any sentence.
  const [first, second] = [[yes, no], [no, yes]].map(([mine, theirs]) => only(new Set(only(mine!, theirs!)), guard).filter(term => term.length > 1));
  const sides = { yes: first!, no: second! };
  if (!guard.size || !sides.yes.length || !sides.no.length) return () => undefined;
  const condition = point.condition.replace(/[-=]>/gu, '.');
  const way = pointing(condition);
  const straight = !!way || !comparing.test(condition);
  // Half of a compound condition is another condition.
  const parts = condition.split(compound).flatMap(text => {
    // In `kind == GIFT` naming the kind alone does not state the condition, and neither does it in `count == 0`.
    const value = equality.exec(text)?.[2];
    const [own, wanted] = [text, value ?? ''].map(row => [...terms(row)].filter(term => guard.has(term)));
    return value && !wanted!.length && !/^true$/iu.test(value) ? undefined : [wanted!.length ? wanted! : own!];
  }).filter(part => part?.length !== 0);
  if (parts.includes(undefined)) return () => undefined;
  const every = compound.test(condition) && !/\|\||\bor\b/u.test(condition);
  const own = new Set([...yes, ...no, ...terms(condition)]);
  const numbers = new Set(condition.match(/\d+(?:\.\d+)?/gu));
  const reaches = (row: string) => new Set([...row.matchAll(bounds)].flatMap(({ index, 0: text, 1: below }) => {
    // 12 至不足 48 小时 bounds another value than 12.
    const next = /^\s*(\d+(?:\.\d+)?)/u.exec(row.slice(index + text.length))?.[1];
    const value = next ?? /(\d+(?:\.\d+)?)[^\d，,]{0,4}$/u.exec(row.slice(0, index))?.[1];
    if (value !== undefined && numbers.size && !numbers.has(value)) return [];
    const turnedRound = next === undefined && value !== undefined && /[<>≤≥]/u.test(text);
    return [!!below !== turnedRound ? 'down' : 'up'];
  }));
  const count = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].length;
  /** What is left once the words that only link, turn or measure are taken out. */
  const left = (text: string, turns = false) => ((turns ? (way ? text.replace(bounds, ' ') : text).replace(turned, ' ') : text)
    .replace(/[\p{L}_$][\w$]*|\d+(?:\.\d+)?(.{0,8})/gu, (word, after?: string) => after === undefined ? own.has(word) ? ' ' : word :
      numbers.has(word.slice(0, word.length - after.length)) ? after.replace(units, ' ') : word).replace(linking, ' ')).replace(/[^\p{L}\p{N}]+/gu, '');
  const placesIn = (row: string, term: string) => {
    const found: { at: number; end: number }[] = [];
    for (let at = wordAt(row, term); at >= 0; at = wordAt(row, term, at + 1)) found.push({ at, end: at + term.length });
    return found;
  };
  const resultsIn = (row: string) => (['yes', 'no'] as const).flatMap(side => sides[side].flatMap(term => placesIn(row, term).map(place => ({ side, ...place }))));
  const single = (rows: ReturnType<typeof resultsIn>) => rows.length && rows.every(row => row.side === rows[0]!.side) ? rows[0]!.side : undefined;
  const span = (places: readonly { at: number; end: number }[]) => [Math.min(...places.map(row => row.at)), Math.max(...places.map(row => row.end))] as const;
  const closes = (tail: string, turns = false) => left(tail.replace(those, ' '), turns);
  // What goes on after the result must not take it back.
  const ends = (tail: string) => goesOn.test(tail) && !count(tail, turned) && !passing.test(tail) ? '' : left(tail);
  function read(rows: string[], marks: string[], index: number, whole: string): Tie | undefined {
    const row = rows[index]!;
    const places = (parts as string[][]).map(part => part.flatMap(term => placesIn(row, term).slice(0, 1)));
    if (!places.length || places.some(part => !part.length)) return;
    const [start, end] = span(places.flat());
    const here = resultsIn(row);
    let side = single(here);
    let ordered = true;
    let rest = '';
    // What leads up to the later one of condition and result can turn their connection around.
    let bridge = row.slice(0, end);
    if (here.length) {
      const [from, to] = span(here);
      ordered = from >= end;
      if (!side || !ordered && to > start) return;
      const next = rows[index + 1] ?? '';
      // HOLD 在……时，转为 ACCEPT tells what comes after that result.
      if (!ordered && (/^\s*[时后]/u.test(row.slice(end)) || resultsIn(next).length && !remaining.test(next))) return;
      rest = ordered ? closes(row.slice(end, from), true) + ends(row.slice(to)) : left(row.slice(to, start), true) + closes(row.slice(end), true);
      bridge = ordered ? row.slice(0, from) : row;
    } else if (opening.test(row)) {
      const next = rows[index + 1] ?? '';
      const results = resultsIn(next);
      side = single(results);
      if (!side || elsewise.test(next)) return;
      const [from, to] = span(results);
      const lead = next.slice(0, from);
      if (/时|若|如果|当|\b(?:if|when)\b/u.test(lead)) return;
      rest = closes(row.slice(end), true) + left(lead, true) + ends(next.slice(to));
      bridge = row + '，' + lead;
    } else if (/[:：]/u.test(marks[index - 1] ?? '')) {
      const label = rows[index - 1]!;
      const results = resultsIn(label);
      side = single(results);
      if (!side) return;
      ordered = false;
      rest = left(label.slice(span(results)[1]), true) + closes(row.slice(end), true);
      bridge = label + '：' + row;
    }
    if (!side) return;
    let flips = count(way ? bridge.replace(bounds, ' ') : bridge, turned);
    if (flips > 1 || !way && (relating.test(bridge) || passing.test(row)) || parts.length > 1 && (partly.test(bridge) || every && !flips && /或|\bor\b/u.test(row.slice(start, end)))) return;
    const plain = straight && !flips && !rest;
    if (way) {
      const found = reaches(row);
      if (found.size !== 1) return;
      if (!found.has(way)) flips++;
    }
    const other = side === 'yes' ? 'no' as const : 'yes' as const;
    const tied = flips % 2 ? other : side;
    return { side: tied, rest, straight, plain: plain && (tied === 'yes' || ordered || sides[other].some(term => says(whole, term))) };
  }
  return sentence => {
    const found = sentence.split(/[。；;！？?\r\n]|!(?![\w($=])|\.(?=\s|$)/u).flatMap(text => {
      // An alternative starts a clause of its own even without a comma.
      const pieces = text.toLowerCase().split(/([，,：:]|(?=否则|反之|\botherwise\b|\belse\b))/u).filter(piece => piece !== undefined);
      const rows = pieces.filter((_, at) => at % 2 === 0);
      const marks = pieces.filter((_, at) => at % 2 === 1);
      return rows.flatMap((_, index) => read(rows, marks, index, sentence) ?? []);
    });
    const sure = found.filter(row => !row.rest);
    const heard = sure.length ? sure : found;
    const [one] = heard;
    return one && heard.every(row => row.side === one.side) ? { side: one.side, plain: heard.some(row => row.plain), rest: heard.map(row => row.rest).join('/'), straight } : undefined;
  };
}

const access = /(?<![\w$"'`.])(?:[\w$]+(?:\.|->|::))+([A-Za-z_$][\w$]*)/gu;
const plainMember = /^(?:length|size|count|is_?empty|empty|equals|includes|contains|has|get|value|data|name|type|id|status|state|test|match(?:es)?)$/iu;

/** `pending` holds results that are missing although the kept value is written, and says whether the condition is too. */
export type RankedDistinction = Distinction & { state: Exclude<Coverage, 'covered'>; score: number; pending?: { results: Outcome[]; guarded: boolean };
  /** Every word is there, but this sentence ties the condition to the other result, or to another one than it used to. */
  crossed?: { by: number; side: 'yes' | 'no'; was?: string } };

const equality = /^\(?\s*(.+?)\s*(?:===?|\bis\b|\.equals\()\s*(["'][^"']*["']|\w+(?:\.\w+)*)\)?\s*$/u;

/** Three or more equality tests of one value at one level choose an operation, not a condition inside it. */
function dispatches(raw: readonly string[], points: readonly Distinction[]) {
  const subject = (point: Distinction) => {
    const text = raw[point.line]!;
    if (/^\s*case\b/u.test(text)) return 'case@' + indentOf(text);
    const found = point.kind === 'branch' || point.kind === 'exit' || point.kind === 'action' ? equality.exec(point.condition)?.[1] : undefined;
    return found && found + '@' + indentOf(text);
  };
  const groups = Map.groupBy(points, subject);
  return new Set([...groups].flatMap(([key, rows]) => key && rows.length >= 3 ? rows : []));
}

const emptyEnd = /^return\s*(?:None|null|nil|undefined|false|False|\[\]|\{\})?\s*;?$/u;
const plainLocal = /^\(?\s*(?:!|not\s+)?\s*\w+(?:\s*(?:===?|is)\s*(?:null|None|undefined))?\s*\)?$/u;
const neutral = /^(?:return\s+)?(?:None|null|nil|undefined|0(?:\.0+)?|""|''|``|\[\s*\]|\{\s*\}|(?:List|Map|Set|Collections|Optional|Array)\.(?:of|empty\w*)\(\))\s*[;,]?$/u;
const presence = /^\(?\s*(?:!|not\s+)?\s*[\w$]+(?:(?:\??\.|->|::)[\w$]+(?:\(\))?)*(?:\s*(?:[!=]==?|is(?:\s+not)?)\s*(?:null|None|nil|undefined))?\s*\)?$/u;
/** Nothing in, nothing out: the value itself is what the other side uses. `free if own else fee` decides something else. */
function guards(point: Distinction, line: string) {
  if (point.kind === 'fallback') return neutral.test(point.no?.text.trim() ?? '');
  if (point.kind !== 'choice' && point.kind !== 'selection' || !presence.test(point.condition)) return false;
  const value = point.condition.replace(/^[(\s!]*(?:not\s+)?|\s*(?:[!=]==?|\bis\b).*$|[)\s]+$/gu, '');
  if (point.kind === 'selection') return line.split(value).length > 2;
  const [empty, used] = neutral.test(point.yes?.text.trim() ?? '') ? [point.yes, point.no] : [point.no, point.yes];
  return !!empty && neutral.test(empty.text.trim()) && !!used?.text.includes(value);
}
// A dated row records one occurrence. Its times and amounts rarely belong to the rule.
const occurrence = /^\|?\s*(?:\d{4}[-/.年])?\d{1,2}[-/.月]\d{1,2}日?(?:\s|\||[:：])|^[^\s:：|]{1,8}[:：]\s*(?:\d{4}\s*[-/.年]\s*)?\d{1,2}\s*[-/.月]\s*\d{1,2}\s*日?\s*\S{0,4}\s*\d{1,2}[:：]\d{2}(?!.*[，,].*(?:不|未|须|仅))|^\|.*\|\s*(?:\d{4}\s*[-/.年]\s*)?\d{1,2}\s*[-/.月]\s*\d{1,2}\s*日?\s*\|$/u;
// A line that only gives its document a date or a number says nothing about the matter itself.
const dated = (text: string) => /\d\s*[年月]|〔\d+〕/u.test(text) && text.replace(/\d+\s*[年月日号]/gu, '').replace(/[^\p{L}]/gu, '').length < 5;
// How a written rule names its case or its terms: 逢闭馆的，顺延。工作日，是指开馆日。
const ruling = /的[，,]|是指/u;
// A question asks for a rule. Whatever was decided stands in another sentence.
const asks = /[?？]$/u;
const weight = { branch: 50, choice: 45, selection: 45, clause: 40, fallback: 35, exit: 30, action: 25 } as const;

/** `owner` names the one sentence a condition is about, when there is just one. It compares sentence by sentence, so ask only for what is shown. */
export type Ranking = { open: RankedDistinction[]; covered: Distinction[]; owner(point: Distinction): number | undefined;
  /** The part of that sentence which speaks of the condition. */
  said(point: Distinction): string | undefined;
  /** A citing sentence that reads this side, whether or not that can be told right from wrong. */
  reads(point: Distinction, side: 'yes' | 'no'): { by: number; side: 'yes' | 'no' } | undefined };

/** Orders open conditions for one author's drafts. `firstLine` is the original line of `raw[0]`. */
/** `elsewhere`: conditions of other readings of this original, on lines counted from the start of this one. */
export function openDistinctions(raw: readonly string[], sentences: readonly (string | Sentence)[], prose: boolean, elsewhere: readonly Distinction[] = []): Ranking {
  const written = sentences.map(row => typeof row === 'string' ? { text: row } as Sentence : row);
  const drafts = written.map(row => row.text);
  const found = prose ? clauses(raw) : distinctions(raw);
  const places = new Map<string, number[]>();
  for (const [at, line] of raw.entries()) if (line.length <= 4000) for (const term of terms(line)) {
    const rows = places.get(term);
    if (rows) rows.push(at); else places.set(term, [at]);
  }
  const frequency = (term: string) => places.get(term)?.length ?? 0;
  const rare = [...places].filter(([, rows]) => rows.length <= 3);
  // Lines whose rare names occur in a sentence show which part of a wide citation it speaks about.
  const lines = drafts.map(draft => [...new Set(rare.flatMap(([term, rows]) => says(draft, term) ? rows : []))]);
  const all = drafts.join('\n');
  const routing = dispatches(raw, found);
  const open: RankedDistinction[] = [];
  const covered: Distinction[] = [];
  // The same condition elsewhere in this original selects other results. A sentence that cites only that place does not speak for this one.
  const alike = Map.groupBy(prose ? [] : [...found, ...elsewhere], point => [...guardOf(point)].sort().join('\0'));
  const cites = ({ lines: spans }: Sentence, { line }: Distinction) => !!spans?.some(span => span.line <= line && line <= span.end);
  const twins = (point: Distinction) => (alike.get([...guardOf(point)].sort().join('\0')) ?? []).filter(row => row !== point);
  /** Sentences that can speak for a condition, by their place in the list. */
  const speaking = new Map(found.map(point => {
    const others = prose || !written.some(row => cites(row, point)) ? [] : twins(point);
    return [point, written.flatMap((row, at) => others.length && row.lines && !cites(row, point) && others.some(other => cites(row, other)) ? [] : [at])];
  }));
  const about = new Map(found.map(point => {
    const own = speaking.get(point)!;
    return [point, own.length < drafts.length ? own.map(at => drafts[at]).join('\n') : all];
  }));
  const states = new Map(found.map(point => {
    const [mine, state] = [about.get(point)!, coverage(point, about.get(point)!, frequency)];
    // The words are there, but only in a sentence about the other place.
    return [point, state === 'none' && mine !== all && coverage(point, all, frequency) !== 'none' ? 'partial' as const : state];
  }));
  function crossing(point: Distinction): RankedDistinction['crossed'] {
    const read = ties(point);
    let result: RankedDistinction['crossed'];
    for (const [by, row] of written.entries()) {
      if (row.lines && !cites(row, point)) continue;
      const now = read(row.text);
      if (!now) continue;
      if (now.plain && now.side === 'yes') return;
      // Of a condition that is not negated itself, this is the right side, however it came about.
      if (now.straight && now.side === 'yes') continue;
      const was = row.was === undefined ? undefined : read(row.was);
      if (result || !now.plain && (!was || was.side === now.side || was.rest !== now.rest)) continue;
      // Said of the same condition elsewhere, it may well be right there.
      if (twins(point).some(other => (!row.lines || cites(row, other)) && ties(other)(row.text)?.side === 'yes')) continue;
      result = { by, side: now.side, ...(was && was.side !== now.side ? { was: row.was } : {}) };
    }
    return result;
  }
  // Once most of an original is written, a rule that is absent as a whole was left out, not cited too widely.
  const mostly = [...states.values()].filter(state => state !== 'none').length * 2 >= found.length;
  /** What is open is a copy. It keeps the sentences that can speak for it. */
  const add = (point: Distinction, found: Omit<RankedDistinction, keyof Distinction>) => {
    const row = { ...point, ...found };
    speaking.set(row, speaking.get(point)!);
    open.push(row);
  };
  for (const point of found) {
    const state = states.get(point)!;
    if (state === 'covered') {
      // One value listed after another names operations, and each stands next to the results of its neighbours.
      const crossed = prose || !point.yes || !point.no || routing.has(point) || /^\s*case\b/u.test(raw[point.line]!) ? undefined : crossing(point);
      if (crossed) add(point, { state: 'partial', crossed, score: 100 }); else covered.push(point);
      continue;
    }
    const mine = about.get(point)!;
    const last = Math.max(point.end, point.yes?.end ?? 0, point.no?.end ?? 0);
    const distances = lines.map(rows => Math.min(...rows.map(at => Math.max(point.line - at, at - last, 0))));
    const nearest = Math.min(...distances);
    const same = point.yes && point.no && target(point.yes.text) && target(point.yes.text) === target(point.no.text);
    const rejected = point.yes && errorEnd.test(point.yes.text) ? -5 :
      // An empty answer about one local value is explained where the caller uses it.
      point.kind === 'exit' && point.yes && emptyEnd.test(point.yes.text) && plainLocal.test(point.condition) ? -20 : 0;
    const text = point.condition;
    // Nothing in common usually means a wide citation, not a sentence that lost its condition.
    // Lost wording that neither limits nor measures anything is usually a matter of style.
    const lost = state === 'none' ? mostly ? [text] : [] : point.kind === 'clause' ? missing(text, mine) : [];
    const limiting = lost.some(run => /\d/u.test(run) || limits.test(run) || amounts(run).length) || state === 'none' && mostly && ruling.test(text);
    const qualified = point.kind !== 'clause' ? guards(point, raw[point.line]!) ? -25 : 0 :
      occurrence.test(text) || dated(text) || asks.test(text) || !limiting ? -20 : 5;
    const pending = visible(point, mine, frequency) === 'covered' ? unstated(point, mine) : [];
    add(point, { state, ...(pending.length ? { pending: { results: pending, guarded: mentions(guardOf(point), mine, frequency) } } : {}), score: qualified + (routing.has(point) ? 15 : weight[point.kind] + (same ? 12 : 0) + rejected) +
      (state === 'partial' ? 20 : 0) + Math.max(0, 15 - nearest) });
  }
  open.sort((a, b) => b.score - a.score || a.line - b.line);
  let free: number[] | undefined;
  const reads = (point: Distinction, side: 'yes' | 'no') => {
    if (prose || !point.yes || !point.no) return;
    const read = ties(point);
    const others = twins(point);
    const by = written.findIndex(row => {
      const now = !row.lines || cites(row, point) ? read(row.text) : undefined;
      return now?.side === side && !now.rest && !(side === 'no' && others.some(other => (!row.lines || cites(row, other)) && ties(other)(row.text)?.side === 'yes'));
    });
    return by < 0 ? undefined : { by, side };
  };
  function said(point: Distinction & Partial<RankedDistinction>) {
    const at = owner(point);
    if (at === undefined) return;
    const rows = drafts[at]!.split(/\r?\n|(?<=[。；！？;!?])/u).map(row => row.trim()).filter(Boolean);
    if (point.crossed) return rows.find(row => ties(point)(row)?.side === point.crossed!.side);
    // Told in other words, any part of the draft may be the one.
    return rows.find(row => coverage(point, row, frequency) !== 'none') ?? drafts[at];
  }
  return { open, covered, owner, said, reads };
  function owner(point: Distinction & Partial<RankedDistinction>) {
    if (point.crossed) return point.crossed.by;
    const own = (speaking.get(point) ?? []).filter(at => !written[at]!.formal && (!written[at]!.lines?.length || cites(written[at]!, point)));
    const whole = states.get(point) === 'covered' ? own.find(at => coverage(point, drafts[at]!, frequency) === 'covered') : undefined;
    if (whole !== undefined) return whole;
    const touching = own.filter(at => coverage(point, drafts[at]!, frequency) !== 'none');
    if (touching.length === 1) return touching[0];
    // Of several, the one that cites the fewest lines around it speaks of it.
    const spans = own.flatMap(at => (written[at]!.lines ?? []).filter(span => span.line <= point.line && point.line <= span.end).map(span => ({ at, size: span.end - span.line })));
    const least = Math.min(...spans.map(row => row.size));
    const near = [...new Set(spans.filter(row => row.size === least).map(row => row.at))];
    const [one, more] = near.length > 1 ? near.filter(at => touching.includes(at)) : near;
    if (one !== undefined && more === undefined) return one;
    if (touching.length) return;
    // Or the only one that says nothing about any other condition, unless it cites another place.
    free ??= drafts.flatMap((draft, index) => written[index]!.formal || written[index]!.lines?.length || found.some(other => coverage(other, draft, frequency) === 'covered') ? [] : [index]);
    return free.length === 1 ? free[0] : undefined;
  }
}

const target = (text: string) => /^([^=]+?)\s*(?::=|=)(?!=|>)/u.exec(text)?.[1]?.replace(/\s/g, '');
