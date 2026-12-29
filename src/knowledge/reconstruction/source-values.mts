// What a plain name held where one statement passed it on, as far as the lines at hand show.
// It goes back from that statement to the nearest place that may have set the name. Only a literal on a line of its own counts,
// and only where every way to the statement comes by it. Everything else leaves the name open.
// ponytail: one name, one write. What is computed, handed through a function or replaced in a branch is not followed.

import { prepare } from './source-distinctions.mjs';
import { takesFrom } from './source-relation-terms.mjs';

/** `line`: where these lines begin in their file. `whole` reads all of that file, and gives nothing where it cannot be read. */
export type Material = { source?: string; path: string; line: number; lines: readonly string[]; whole?(): readonly string[] | undefined };
/** `from` says where the value was written. */
export type Held = { name: string; value: string; from: { own: number; line: number } };

const control = /^(?:\}\s*)?(?:async\s+)?(?:if|else|elif|elsif|for|foreach|while|until|switch|match|case|default|catch|except|try|finally|with|using|lock|synchronized|do|loop|repeat|unless|when)\b/u;
const loop = /\b(?:for|foreach|while|until|do|loop|repeat)\b/u;
const kind = /^\s*(?:[\w$]+(?:\(\w+\))?\s+)*(?:class|enum|interface|object|struct|trait|namespace|module|record)\s+([\p{L}_$][\p{L}\p{N}_$]*)/u;
const object = /(?<![\p{L}\p{N}_$.])([\p{L}_$][\p{L}\p{N}_$]*)\s*(?::[^=]+)?=\s*(Object\.freeze\()?\s*\{/u;
const closing = /^[\s})\];,]*$/u;
const accessor = /^(?:\.(?:value|code|id|key)|\.(?:get)?(?:value|code|id|key)\(\))?$/iu;
const own = /^(?:self|this|cls|super|base)$/u;
const plain = /^(?:(["'`])((?:(?!\1)[^\\$]){1,80})\1|(\d{2,})[lL]?)\s*;?$/u;
const listed = /^(?:(["'`])((?:(?!\1)[^\\$]){1,80})\1|(\d{2,})[lL]?)\s*\)?\s*[;,]?$/u;
const member = /^([\p{L}_$][\p{L}\p{N}_$]*\.[\p{L}_$][\p{L}\p{N}_$.]*(?:\(\))?)\s*;?$/u;
const identifier = /[\p{L}_$][\p{L}\p{N}_$]*/gu;
/** A name, or a member of one, that ends an argument. */
export const passed = /(?<![\p{L}\p{N}_$.@]|->|::)[\p{L}_$][\p{L}\p{N}_$]*(?:\.[\p{L}_$][\p{L}\p{N}_$]*)*(?:\(\))?(?=\s*(?:[,)\]};]|$))/gu;
/** What stands before a name that is passed on as it is, and not as one side of a sum or a choice. */
export const asItIs = /(?:^|[([{,]|[\p{L}\p{N}_$"'`\])]\s*:|[\p{L}\p{N}_$]\s*=)\s*$(?<!\?[^,(){}[\]]*:\s*)/u;

// The statement goes on in the next line, so what stands on this one is not the whole value.
const further = /^\s*(?:[.?:+*/%&|<>=-]|if\b|or\b|and\b)/u;
/** A brace that holds a value or takes one apart. Any other brace opens a body. */
const value = /(?:[=([,:{?]|\b(?:return|yield|const|let|var))\s*$/u;
const label = /^\s*(?:case\b[^?]*|default\s*):\s*$/u;
// Where another way in begins, although the lines stand level.
const branches = /^\s*(?:(?:case\b[^?]*|default\s*):|#(?:if|el|endif))/u;
// Here `name = value` between the brackets of a call sets the name. Elsewhere it names an argument.
const setsInCall = /\.(?:[cm]?[jt]sx?|java|c|cc|cpp|h|hpp|cs|php)$/u;
// Python's `case` takes names in. Elsewhere it compares with them.
const caught = /^\s*case\b(?:[^:]*|.*[{[(][^{}()[\]]*)$/u;
const script = /\.(?:[cm]?[jt]sx?)$/u;
// The quotes and brackets in `/["`(]/g` begin nothing.
// What stands in a string is passed over, so that the slashes of two paths are not taken for one of them.
const pattern = /(["'`])(?:\\.|(?!\1)[^\\])*\1|(?<=(?:^|[=(,:[!&|?{};+]|\breturn)\s*)\/(?![/*])(?:[^/\\[]|\\.|\[(?:[^\]\\]|\\.)*\])+\//gu;
// Where an assignment inside of a function makes the name its own, unless it says otherwise.
const implicit = /\.(?:pyi?|php)$/u;
// `= {` opens a function here, and not an object.
const closures = /\.(?:kts?|swift|groovy|gradle)$/u;
/** What stands before a name that is declared anew. */
const anew = /^\s*(?!.*\b(?:global|nonlocal|extern)\b)(?:[\w$.<>[\],?]+\s+)+[*&]?$/u;
const sameFolder = /\.(?:java|cs|kt|scala|groovy)$/u;
// Words that stand before or after a name that is only read. Any other word next to a name declares it.
const reads = /\b(?:return|yield|await|throw|raise|in|of|is|and|or|not|if|elif|elsif|while|until|unless|when|else|do|then|case|typeof|instanceof|new|print|echo|assert|match|switch|from|to|by|with|where|extends|implements)\s+$/u;
const goesOn = /^\s+(?:in|of|is|and|or|not|if|else|as|instanceof|then|do|for|to|unless|while|until|when|from|by|with|where)\b/u;
const typed = /(?:[\p{L}\p{N}_$][>?*&]*|\[\]|>)\s+[*&]?$|[\p{L}\p{N}_>][*&]\s+$|(?:^|[(,=[{:]|\breturn)\s*&\s*$|(?:^|[^|])\|\s*$|(?:\+\+|--)$/u;
const assigned = /^(?:\s*,\s*[*\w.]+)*\s*(?:\*\*|\/\/|<<|>>>?|\?\?|&&|\|\||[-+*/%&|^.@:])?=(?![=>~])|^\s*:\s*[^=;,(){}]+=(?![=>])/u;
const takes = /\b(?:def|function|func|fn|fun|sub|proc|catch)\b[^()]*$/u;
const body = /^\s*(?:(?:const|noexcept|override|final)\s+)*(?:throws\s+[\w.,\s]+)?(?::\s*[^;=(){}]+|->\s*[^;{}]+?)?\s*(?:\{|=>|->)/u;

/** Lines of code as `prepare` gives them, where a comment or a text that goes on over several lines is followed from its beginning.
 * Its lines are not statements and have no say in the layout. `textual` says for each line of a text where the code after it begins. */
export function followed(lines: readonly string[], path: string) {
  const plainly = (line: string) => prepare([line.length <= 600 && script.test(path) ? line.replace(pattern, (text, quote) => quote ? text : text.replace(/["'`()[\]{}]/gu, ' ')) : line]);
  const single = lines.map(plainly);
  const [raw, mask] = [single.map((row, at) => row.cut[0] ? '' : lines[at]!), single.map(row => row.mask[0]!)];
  const [indent, code] = [single.map(row => row.indent[0]!), single.map(row => row.code[0]!)];
  const textual = new Map<number, number>();
  let quoted = '', note = '', since = 0, documents = false;
  for (const [at, line] of raw.entries()) {
    if (note) {
      code[at] = false;
      if (line.includes(note)) note = '';
      continue;
    }
    const [opened, sign] = quoted ? [] : /^\s*(\/\*|<!--)/u.exec(line) ?? [];
    const ending = sign === '/*' ? '*/' : '-->';
    if (opened && !line.slice(opened.length).includes(ending)) note = ending;
    if (!quoted && !code[at] && !/^\s*(?:"""|''')/u.test(line)) continue;
    for (const { 0: mark, index } of line.matchAll(/(?<!\\)(?:`|"""|''')/gu)) {
      if (mark === '`' && !/\.(?:[cm]?[jt]sx?|go)$/u.test(path)) continue;
      if (!quoted && mask[at]![index] === mark[0]) [quoted, since, documents] = [mark, at, mark !== '`' && !line.slice(0, index).trim()];
      else if (quoted === mark) {
        quoted = '';
        if (since === at) continue;
        const end = index + mark.length;
        for (let row = since + 1; row <= at; row++) {
          code[row] = false;
          if (documents) mask[row] = '';
          textual.set(row, row === at ? end : Infinity);
        }
        mask[at] = mask[at]!.slice(0, index).padEnd(end) + plainly(' '.repeat(end) + line.slice(end)).mask[0]!.slice(end);
      }
    }
  }
  return { raw, mask, indent, code, textual, long: [...single.keys()].filter(at => single[at]!.cut[0]) };
}

function survey(lines: readonly string[], path: string) {
  const { raw, mask, indent, code, textual, long } = followed(lines, path);
  // `//=` divides in some languages. The mask takes it for the beginning of a comment.
  const shapes = mask.map((shape, at) => textual.has(at) ? shape.slice(0, textual.get(at)).replace(/[()[\]{}]/gu, ' ') + shape.slice(textual.get(at)) : !code[at] ? '' : shape.replace(/\/\*.*?\*\//gu, note => ' '.repeat(note.length)) + (/^\/\/=(?!=)/u.test(raw[at]!.slice(shape.length)) ? '//=' : ''));
  const text = shapes.join('\n');
  const starts: number[] = [];
  // For each place the bracket around it, and for each bracket where it closes.
  const outer = new Int32Array(text.length + 1);
  const lineOf = new Int32Array(text.length + 1);
  const close = new Map<number, number>();
  const open: number[] = [];
  for (let i = 0, at = 0; i <= text.length; i++) {
    const c = text[i];
    if (!i || text[i - 1] === '\n') { starts.push(i); if (i) at++; }
    if (c && ')]}'.includes(c) && open.length) close.set(open.pop()!, i);
    outer[i] = open.at(-1) ?? -1;
    lineOf[i] = at;
    if (c && '([{'.includes(c)) open.push(i);
  }
  const before = (at: number) => text.slice(starts[lineOf[at]!], at);
  const isBody = (at: number) => text[at] === '{' && (!value.test(before(at)) || label.test(before(at)) || closures.test(path));
  const inside = (at: number) => { const up = outer[starts[at]!]!; return up >= 0 && !isBody(up); };
  /** An opening brace on a line of its own belongs to the statement above it, unless that one is complete. */
  function leading(at: number) {
    let up = at;
    if (at > 0 && shapes[at]!.trim() === '{') do up--; while (up > 0 && !code[up]);
    while (up !== at && up > 0 && inside(up)) up--;
    return up !== at && /[;{}]\s*$/u.test(shapes[up]!) ? at : up;
  }
  const parents: number[] = [];
  for (const at of raw.keys()) {
    let up = at - 1;
    const skip = () => !code[up] || closing.test(shapes[up]!) && shapes[up]!.trim() !== '{' || inside(up);
    while (up >= 0 && (skip() || indent[up]! >= indent[at]!)) up = !skip() ? parents[up]! : inside(up) ? lineOf[outer[starts[up]!]!]! : up - 1;
    parents.push(leading(up));
  }
  const above = (at: number) => { const found = []; for (let up = parents[at]!; up >= 0; up = parents[up]!) found.push(up); return found; };

  /** Whether the brackets around a name make it one that a function takes in or that something is taken apart into. `called`: it is an argument. */
  function around(at: number): 'binds' | 'called' | undefined {
    for (let up = outer[at]!; up >= 0; up = outer[up]!) {
      const rest = text.slice(close.get(up) ?? text.length, (close.get(up) ?? text.length) + 200).slice(1), lead = before(up);
      if (/^\s*(?::[^=;(){}]*)?=(?![=>~])/u.test(rest) && !(text[up] === '[' && /[\p{L}\p{N}_$)\]]$/u.test(lead))) return 'binds';
      if (text[up] === '(') {
        if (takes.test(lead) || body.test(rest) && !control.test(lead.trim())) return 'binds';
        const called = /([\p{L}\p{N}_$]+|[)\]>])\s*$/u.exec(lead)?.[1];
        return called && !control.test(called) ? 'called' : undefined;
      }
      if (isBody(up)) return;
    }
    return;
  }

  /** `value` or `of`, the member it was set to: a statement of its own that sets nothing else. Without either, something may have set the name here.
   * `fresh`: it declares the name, so what stood under that name before stays as it was. */
  type Write = { at: number; pos: number; member: boolean; value?: string; of?: string; fresh?: boolean };
  const settable = new Set(shapes.flatMap((shape, at) => {
    const from = shape.indexOf('='), rest = raw[at]!.slice(from + 1, shape.trimEnd().length).trim();
    return from > 0 && (plain.test(rest) || member.test(rest)) ? shape.slice(0, from).match(identifier) ?? [] : [];
  }));
  function* places(name: string) {
    for (let pos = text.indexOf(name); pos >= 0; pos = text.indexOf(name, pos + name.length)) {
      if (!/[\p{L}\p{N}_$]/u.test((text[pos - 1] ?? ' ') + (text[pos + name.length] ?? ' '))) yield pos;
    }
  }
  const written = new Map<string, Write[]>();
  /** Every place that may set a name, in order. */
  function writes(name: string): Write[] {
    const prior = written.get(name);
    if (prior) return prior;
    const found: Write[] = [];
    for (const pos of places(name)) {
      const at = lineOf[pos]!, line = shapes[at]!, lead = before(pos), rest = line.slice(lead.length + name.length);
      const isMember = /(?:(?<!\.\.)\.|->|::)\s*$/u.test(lead), set = assigned.test(rest);
      if (isMember) { if (set || /^\s*(?:\+\+|--)/u.test(rest)) found.push({ at, pos, member: true }); continue; }
      const place = around(pos), fresh = anew.test(lead) && !reads.test(lead) || /\.go$/u.test(path) && /^(?:\s*,\s*\w+)*\s*:=/u.test(rest);
      const start = /^(?:\s*:\s*[\w$.<>[\]|]+|\s+[\w.]+)?\s*:?=(?![=>~])\s*/u.exec(rest);
      if (place !== 'binds' && start && /^\s*(?:[\w$.<>[\],?]+\s+)*$/u.test(lead) && !control.test(line.trim()) && !inside(at) && !textual.has(at)) {
        const whole = raw[at]!.slice(line.length - rest.length + start[0].length, line.trimEnd().length).trim();
        const [, , literal, number] = plain.exec(whole) ?? [];
        let next = at + 1;
        while (next < raw.length && !code[next]) next++;
        const ends = (!further.test(shapes[next] ?? '') || indent[next]! <= indent[at]!) && !hangs(at);
        found.push({ at, pos, member: false, fresh, ...(ends ? { value: literal ?? number, of: member.exec(whole)?.[1] } : {}) });
      } else if (place === 'binds' || set && (place !== 'called' || /^\s*:=/u.test(rest) || setsInCall.test(path)) || /^\s*(?::=|\+\+|--|=>|->|\|(?!\|))/u.test(rest) ||
        /\blambda\b[^:()]*$/u.test(lead) || /\.pyi?$/u.test(path) && caught.test(lead) || typed.test(lead) && !reads.test(lead) || /^\s+(?:[\p{L}_[]|\*\p{L})/u.test(rest) && !goesOn.test(rest) ||
        /\bfor\b(?:(?!\b(?:in|of)\b)[^;])*$/u.test(lead) && /^[\w\s,)*]*\b(?:in|of)\b/u.test(rest)) found.push({ at, pos, member: false, fresh });
    }
    // Too long to be read in full, so all that counts is whether the name is in it.
    for (const at of long) if (lines[at]!.match(identifier)?.includes(name)) found.push({ at, pos: starts[at]!, member: false });
    found.sort((a, b) => a.pos - b.pos);
    written.set(name, found);
    return found;
  }

  /** Lines that declare a kind, or an object that lists its members. */
  const holders = new Map(shapes.flatMap((shape, at): [number, { name: string; object?: 'frozen' | 'plain' }][] => {
    const named = kind.exec(shape)?.[1], [, name, frozen] = object.exec(shape) ?? [];
    return named ? [[at, { name: named }]] : name ? [[at, { name, object: frozen ? 'frozen' : 'plain' }]] : [];
  }));
  const declares = new Set([...holders.values()].map(({ name }) => name));

  /** Whether a line is all that a branch or a loop without braces holds, however it is laid out. */
  function hangs(at: number) {
    let up = at - 1;
    while (up >= 0 && !code[up]) up--;
    if (up < 0) return false;
    const head = statement(up).at, lead = /^\s*(?:\}?\s*else\s+)?(?:if|for|foreach|while)\s*\(/u.exec(shapes[head]!);
    return /^\s*(?:\}\s*)?else\s*$/u.test(shapes[up]!) || !!lead && close.get(starts[head]! + lead[0].length - 1) === starts[up]! + shapes[up]!.trimEnd().length - 1;
  }

  /** The place where the statement around a line begins, and where its brackets close. */
  function statement(at: number) {
    let from = starts[at]! + (shapes[at]!.length - shapes[at]!.trimStart().length), to = starts[at]! + shapes[at]!.length;
    for (let up = outer[from]!; up >= 0 && !isBody(up); up = outer[up]!) { from = up; to = close.get(up) ?? text.length; }
    return { from, to, at: lineOf[from]! };
  }
  /** The last line of the block that a line opens. */
  const ends = new Map<number, number>();
  function endOf(at: number) {
    let end = ends.get(at) ?? at + 1;
    if (!ends.has(at)) while (end < raw.length && (!code[end] || inside(end) || shapes[end]!.trim() === '{' || indent[end]! > indent[at]!)) end++;
    ends.set(at, end);
    return end - 1;
  }
  /** What a place stands in, by its layout and by its braces, up to the block that opens at `block`. `end`: the last line of each. */
  function bodies(pos: number, at: number, block: number) {
    const found = above(at).map(up => ({ up, end: endOf(up) }));
    for (let up = outer[pos]!; up >= 0 && up !== block; up = outer[up]!) if (isBody(up)) found.push({ up: statement(leading(lineOf[up]!)).at, end: lineOf[close.get(up) ?? text.length]! });
    return found;
  }
  /** Whether what a line opens runs at some other time than the lines around it. */
  const runs = (up: number) => /\.pyi?$/u.test(path) ? /^\s*(?:async\s+)?(?:def|class)\b/u.test(shapes[up]!) : !/^(?:\{|$)/u.test(shapes[up]!.trim()) && !control.test(shapes[up]!.trim());
  const functions = ({ pos, at }: Write) => bodies(pos, at, -1).filter(({ up }) => runs(up));
  /** Whether these lines say that a name they set belongs to something further out. */
  const shares = (name: string, from: number, end: number) => shapes.slice(from, end + 1).some(shape => /^\s*(?:global|nonlocal)\s+(.*)$/u.exec(shape)?.[1]!.match(identifier)?.includes(name));
  const strays = new Map<string, number[]>();
  /** Other functions that may set the same name between the place that set it last and a call. Each is given by the first line that can call it. */
  function elsewhere(name: string, last: Write) {
    const around = functions(last), home = Math.max(-1, ...around.map(({ up }) => up)), key = [home, outer[last.pos], name].join(' ');
    const end = home < 0 ? raw.length : Math.max(...around.map(({ up, end }) => up === home ? end : -1));
    if (strays.has(key)) return strays.get(key)!;
    const all = writes(name), within = ({ at }: Write) => at >= home && at <= end;
    // A name that this function declares can only be set by what stands inside of it. For any other there may be no second place that sets it.
    const holds = (block: number) => block < 0 || block < last.pos && last.pos < (close.get(block) ?? Infinity);
    const owned = home < 0 || (implicit.test(path) ? !shares(name, home, end) :
      all.some(row => row.fresh && within(row) && holds(outer[row.pos]!) && !functions(row).some(({ up }) => up > home)));
    const found = !owned && all.filter(row => !row.fresh).length > 1 ? [-1] : all.filter(row => !row.member && within(row)).flatMap(row => {
      const inner = functions(row).filter(({ up }) => up > home);
      if (!inner.length && !/=>|(?<=[\s)])->|\blambda\b/u.test(before(row.pos)) || implicit.test(path) && inner.length && !inner.some(({ up, end }) => shares(name, up, end))) return [];
      return [inner.some(({ up }) => /\bfunction\b/u.test(shapes[up]!)) ? -1 : row.at];
    });
    strays.set(key, found);
    return found;
  }
  return { raw, shapes, before, whole: raw.join('\n'), imports: raw.filter(line => /^\s*(?:import|from|using|use)\b/u.test(line)), indent, parents, above, outer, close, lineOf, settable, holders, declares, places, writes, around, text, starts, statement, bodies, runs, elsewhere };
}

/** Looks up what names in one's own material held. A name that is open gives nothing. */
export function heldValues(material: readonly Material[]) {
  const kinds = new Map<string, Held | undefined>();
  const origins = new Map<string, number[]>();
  const files = new Map<number, ReturnType<typeof survey>>();
  const read = new Map<number, readonly string[] | undefined>();
  /** Several parts of one file share what is read of it. */
  const first = (index: number) => material.findIndex((row, at) => at === index || !!row.whole && row.source === material[index]!.source && row.path === material[index]!.path);
  /** The whole file, as long as these lines still stand in it. */
  function texts(index: number) {
    const at = first(index), { lines, line, whole } = material[index]!;
    if (!read.has(at)) read.set(at, whole?.());
    const all = read.get(at);
    return all && lines.every((text, i) => !text || text === all[line - 1 + i]) ? all : undefined;
  }
  /** Something of the file is out of sight. */
  const partial = (index: number) => !texts(index) && (!!material[index]!.whole || material[index]!.line > 1);
  const open = (index: number): ReturnType<typeof survey> => files.get(index) ?? files.set(index, first(index) === index || partial(index) ? survey(texts(index) ?? material[index]!.lines, material[index]!.path) : open(first(index))).get(index)!;

  function local(index: number, line: number, name: string): Held | undefined {
    const file = open(index);
    if (!file.settable.has(name)) return;
    const all = file.writes(name), bare = all.filter(row => !row.member);
    const { from, to, at } = file.statement(line);
    const last = bare.findLast(row => row.pos < to) ?? bare[0];
    if (!last || !last.value && !last.of || last.at >= at && last.pos < to) return;
    const chain = file.above(at), parent = file.parents[last.at]!, block = file.outer[last.pos]!;
    const depth = parent < 0 ? chain.length : chain.indexOf(parent);
    if (depth < 0 || block >= 0 && !(block < from && from < (file.close.get(block) ?? Infinity))) return;
    // Whatever lies between, by its layout and by its braces: a loop comes round again, and a function runs at some other time.
    const between = file.bodies(from, at, block).filter(({ up }) => up > last.at || last.at > at && !file.bodies(last.pos, last.at, -1).some(row => row.up === up));
    if (between.some(({ up }) => file.runs(up))) {
      // Lines that begin in the middle of a body belong to one that was not read. Where the rest cannot be read, it may set the name.
      if (all.length > 1 || partial(index) && (!!material[index]!.whole || parent < 0 && file.indent[last.at]! > 0)) return;
    } else {
      const again = Math.max(-1, ...between.filter(({ up }) => loop.test(file.shapes[up]!)).map(({ end }) => end));
      if (last.at > at || bare.some(row => row.pos > to && row.at <= again) || file.elsewhere(name, last).some(since => since <= at) ||
        file.raw.slice(last.at + 1, at + 1).some((text, i) => branches.test(text) && file.outer[file.starts[last.at + 1 + i]!] === block)) return;
    }
    return last.value ? { name, value: last.value, from: { own: index, line: last.at } } : of(index, last.of!);
  }

  /** The originals that can say what a kind is: the file at hand, and what it takes that kind from. */
  function sources(index: number, holder: string): number[] {
    const key = index + ' ' + holder, known = origins.get(key);
    if (known) return known;
    const { path } = material[index]!, { whole, imports } = open(index), folder = (file: string) => file.slice(0, file.lastIndexOf('/') + 1);
    const imported = imports.filter(line => line.match(identifier)?.includes(holder));
    // A type that has a file of its own is found by its full name, or next to this one where nothing brings it in.
    const place = /^\s*(?:import|using)\s+(?:static\s+)?([\w.]+)\s*;/u.exec(imported[0] ?? '')?.[1]!.replaceAll('.', '/');
    const found = [...material.keys()].filter(at => {
      const other = material[at]!.path, file = '/' + other.replace(/\.[^./]+$/u, '');
      return first(at) === at && at !== first(index) && open(at).declares.has(holder) && (takesFrom(whole, holder, path, other) || (imported.length ? !!place && file.endsWith('/' + place) : sameFolder.test(path) && file.endsWith('/' + holder) && folder(other) === folder(path)));
    });
    origins.set(key, [index, ...found]);
    return [index, ...found];
  }

  /** `Kind.MEMBER`, declared once in the same original or in the one that this file takes the kind from. */
  function declared(index: number, holder: string, name: string): Held | undefined {
    const key = [index, holder, name].join('.');
    if (kinds.has(key)) return kinds.get(key);
    kinds.set(key, undefined);
    // Something else of that name in the same file.
    const hidden = (at: number, but?: number) => open(at).writes(holder).some(row => !row.member && row.at !== but && !/\b(?:import|require|using)\b/u.test(open(at).raw[row.at]!));
    const handed = (at: number) => [index, at].some(of => [...open(of).places(holder)].some(pos => open(of).around(pos) === 'called' && /^\s*[,)]/u.test(open(of).text.slice(pos + holder.length, pos + holder.length + 20)) ||
      /^\s*\[[^\]]*\]\s*=(?!=)/u.test(open(of).text.slice(pos + holder.length, pos + holder.length + 200))));
    const found: Held[] = [];
    let opened = 0;
    for (const at of sources(index, holder)) {
      const file = open(at);
      if (file.declares.has(holder)) for (const pos of file.places(name)) {
        const line = file.lineOf[pos]!, shape = file.shapes[line]!, column = file.before(pos).length;
        const lead = shape.slice(0, column), after = shape.slice(column + name.length);
        if (/([\p{L}\p{N}_$.]+)\.$/u.exec(lead)?.[1] === holder && assigned.test(after)) return;
        const start = /^\s*(?::\s*[\w$.<>[\]|]+\s*)?[=:(]\s*/u.exec(after);
        if (!start || /[.>]$/u.test(lead)) continue;
        const opens = (up: number) => file.holders.get(up)?.name === holder;
        const within = opens(line) && column > shape.indexOf('{') ? line : file.parents[line]!;
        if (within < 0 || !opens(within)) continue;
        opened++;
        const { object } = file.holders.get(within)!;
        // One that a function keeps to itself, that is handed over whole, or that something sets again says nothing for sure.
        if (file.above(within).some(up => file.holders.get(up)?.object !== undefined || !file.holders.has(up)) || object && (file.text.slice(file.outer[pos]!, file.close.get(file.outer[pos]!)).includes('...') || hidden(at, within) || at !== index && hidden(index) || object === 'plain' && handed(at)) ||
          file.writes(name).some(row => row.at !== line && (row.member && object || file.above(row.at).includes(within)))) return;
        const rest = file.raw[line]!.slice(column + name.length + start[0].length, shape.trimEnd().length);
        const [, , literal, number] = listed.exec(within !== line ? rest.trim() : (start[0].includes('(') ? /^(?:(["'`]).*?\1|\d+)(?=\s*\))/u : /^(?:(["'`]).*?\1|\d+)(?=\s*[,;}])/u).exec(rest)?.[0] ?? '') ?? [];
        if (literal ?? number) found.push({ name: `${holder}.${name}`, value: (literal ?? number)!, from: { own: at, line } });
      }
    }
    if (opened === 1) kinds.set(key, found[0]);
    return kinds.get(key);
  }

  function of(index: number, text: string): Held | undefined {
    const [holder, name, ...rest] = text.split('.');
    if (own.test(holder!) || name!.endsWith('()') || !accessor.test(rest.length ? '.' + rest.join('.') : '')) return;
    return declared(index, holder!, name!);
  }

  const skipped = (index: number) => texts(index) ? material[index]!.line - 1 : 0;
  return (index: number, line: number, text: string): Held | undefined => {
    const held = text.includes('.') ? of(index, text) : text.endsWith('()') || own.test(text) ? undefined : local(index, line + skipped(index), text);
    return held && { ...held, from: { own: held.from.own, line: held.from.line - skipped(held.from.own) } };
  };
}
