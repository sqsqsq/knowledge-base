// Which row of a plain table writes down two values that one statement passes on together.
// Equal values are a place to look. They do not prove that anything reads this table.

import { definition, prepare, type Sentence } from './source-distinctions.mjs';
import { lineKeys, nameStrength } from './source-keys.mjs';
import { asItIs, followed, heldValues, passed, type Held, type Material } from './source-values.mjs';
import { separator, tableRow } from './source-windows.mjs';

const literal = /(["'`])((?:(?!\1)[^\\\r\n]){1,80})\1/gu;
const word = /[\p{L}_$][\p{L}\p{N}_$]*|(?<![\p{L}\p{N}_$.])\d{2,}(?![\p{L}\p{N}_$.])/gu;
const isNumber = (value: string) => /^\d+$/u.test(value);
/** A brace that holds a value. Any other brace opens a body, whose statements stand apart. */
const holds = /(?:[=([,:{?]|\breturn|\byield)\s*$/u;
const label = /^\s*(?:case\b|default\s*:)/u;
const shownRows = 3;

/** `said`: the sentences that cite these lines, with the part each one cites where that is known. */
export type Own = Material & { said?: readonly Sentence[] };
/** A name and the value it stood for are one thing that was passed on, so they share a `slot`. */
type Value = { slot: number; held?: Held };
/** `to`: what it calls. `open`: one of its arguments is a name whose value the lines at hand do not settle. `claimed`: values only a sentence joins to those of `call`, and where its original has them. `wrote`: every value of that sentence. */
type Group = { own: number; line: number; values: Map<string, Value>; open?: true; to?: string; claimed?: Map<string, number>; call?: Group; wrote?: string[] };
/** `titled`: whether the header is marked as one or only looks like one. */
export type MappedRow = { line: number; header?: number; titled?: 'marked' | 'likely'; values: string[]; cells: { column: string; value: string }[] };
/** The first rows that agree with one statement in the most columns. `lines` holds every one of them. */
export type Mapped = { from: { own: number; line: number }; rows: MappedRow[]; lines: number[]; held: Held[]; claimed: { value: string; line: number }[] };

const telling = (value: string) => isNumber(value) || lineKeys(value).some(key => key.strength >= nameStrength);

/** Values of one line that can tell things apart, by where they stand. */
function written(raw: string, shape: string) {
  const values = new Map<number, string>();
  for (const { 0: whole, 2: value, index } of raw.matchAll(literal)) {
    if (shape[index] === whole[0] && (!isNumber(value!) || value!.length > 1)) values.set(index, value!);
  }
  for (const { 0: value, index } of shape.matchAll(word)) if (telling(value)) values.set(index, value);
  return values;
}
const uncommented = (line: string) => line.replace(/\/\*.*?\*\//gu, note => ' '.repeat(note.length));

/** Values that tell things apart, written within the same brackets, or on one line outside of any. A name stands for what it plainly held there. */
function groups({ path, lines, said }: Own, own: number, held: ReturnType<typeof heldValues>): Group[] {
  const { raw, mask, code, textual } = followed(lines, path);
  const spans = said?.flatMap(row => row.lines ?? [{ line: 0, end: lines.length }]);
  const found = new Map<string, Group>();
  const open: string[] = [];
  const called = new Map<string, string>();
  let count = 0;
  let last = '';
  // The brackets inside of a text over several lines are its own.
  let around: string[] | undefined;
  const leave = () => { open.splice(0, open.length, ...around!); around = undefined; };
  for (const [at, line] of mask.entries()) {
    if (!code[at] && !textual.has(at)) continue;
    const shape = uncommented(line);
    const end = textual.get(at);
    if (end !== undefined) around ??= [...open];
    const values = written(raw[at]!, shape);
    const handed = new Map([...shape.matchAll(passed)].map(({ 0: name, index }) => [index, name]));
    // The names between the brackets of a definition are what it takes in. Nothing is passed on there.
    const defines = !open.at(-1) && definition.test(shape);
    let names = -1;
    for (let i = 0; i < shape.length; i++) {
      if (i === end) leave();
      const c = shape[i]!;
      const key = open.at(-1) || (defines ? 'names' : 'line' + at);
      const name = open.at(-1) && handed.get(i);
      if ((values.has(i) || name) && key !== 'names') {
        const group: Group = found.get(key) ?? { own, line: at, values: new Map(), to: called.get(key) };
        if (!group.values.size) group.line = at;
        const value = values.get(i);
        if (value !== undefined && !group.values.has(value)) group.values.set(value, { slot: at * 1000 + i });
        const known = name && asItIs.test(shape.slice(0, i)) ? held(own, at, name) : undefined;
        // The value of a member takes the place of its name.
        const slot = at * 1000 + i + (name?.includes('.') ? name.indexOf('.') + 1 : 0);
        if (known && !group.values.has(known.value)) group.values.set(known.value, { slot, held: known });
        if (name && !known) group.open = true;
        found.set(key, group);
      }
      if (c === '{') open.push(holds.test(shape.slice(0, i).trim() || last) && !label.test(shape) ? 'in' + ++count : '');
      else if ('(['.includes(c)) open.push(defines && names < 0 ? (names = i, 'names') : 'in' + ++count);
      if (c === '(') called.set(open.at(-1)!, /[\p{L}\p{N}_$.]+$/u.exec(shape.slice(0, i))?.[0] ?? '');
      else if (')]}'.includes(c)) open.pop();
    }
    if (end === shape.length) leave();
    last = shape;
  }
  return [...found.values()].filter(({ line }) => !spans?.length || spans.some(span => span.line <= line && line <= span.end));
}

/** What a sentence says of a statement that passes on one of its values with an open argument. The other value has to stand in the lines it cites. */
function claims({ path, lines, said = [] }: Own, passing: readonly Group[]): Group[] {
  const open = passing.filter(group => group.open && group.values.size);
  if (!open.length || !said.length) return [];
  const { raw, mask, code, textual } = followed(lines, path);
  const places = new Map<string, number[]>();
  for (const [at, line] of mask.entries()) if (code[at] || textual.has(at)) for (const value of new Set(written(raw[at]!, uncommented(line)).values())) {
    if (!telling(value)) continue;
    const all = places.get(value);
    if (all) all.push(at); else places.set(value, [at]);
  }
  // A value that some call passes on together with another one already shows what it goes with.
  const joined = new Set(passing.filter(({ to, values }) => to && new Set([...values.values()].map(({ slot }) => slot)).size > 1).flatMap(({ values }) => [...values.keys()]));
  // A paragraph can speak of several matters, so each of its sentences is tried by itself as well.
  const parts = said.flatMap(({ text, lines: spans }) => [...new Set([text, ...text.split(/(?<=[。；！？\n])/u)])].map(part => ({ text: part, spans })));
  return parts.flatMap(({ text, spans }) => {
    const cites = (at: number) => !spans || spans.some(span => span.line <= at && at <= span.end);
    const wrote = new Map<string, number>();
    for (const [value, all] of places) {
      const at = text.includes(value) ? all.find(cites) : undefined;
      if (at !== undefined && new RegExp(`(?<![\\w.])${value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}(?!\\w|\\.\\d)`, 'u').test(text)) wrote.set(value, at);
    }
    const free = [...wrote].filter(([value]) => !joined.has(value));
    return !free.length ? [] : open.filter(group => cites(group.line)).flatMap(group => {
      const claimed = new Map(free.filter(([value]) => !group.values.has(value)));
      const values = new Map([...group.values].filter(([value]) => wrote.has(value)));
      if (!claimed.size || !values.size) return [];
      for (const value of claimed.keys()) values.set(value, { slot: -values.size - 1 });
      return [{ ...group, values, claimed, call: group, wrote: [...wrote.keys()] }];
    });
  });
}

const piped = (line: string) => /^ {0,3}\|/u.test(line);
const cellsOf = (line: string) => (piped(line) ? line.trim().replace(/^\||(?<!\\)\|$/gu, '').split(/(?<!\\)\|/u).map(cell => cell.replaceAll('\\|', '|')) : line.split('\t'))
  .map(cell => cell.trim().replace(/^(["'`])(.*)\1$/u, '$2'));

type Table = { pipes: boolean; titled?: 'marked' | 'likely'; first: number; names: string[]; rows: { line: number; cells: string[] }[] };

/** The tables of one original. A comment, an empty line or one too long to read does not end a table that is parted by tabs. */
function tables(lines: readonly string[]): Table[] {
  const { raw, code, cut } = prepare(lines);
  const found: Table[] = [];
  let fence = '';
  let last = -1;
  let current: Table | undefined;
  for (const [at, line] of raw.entries()) {
    const mark = /^\s*(`{3,}|~{3,})(.*)$/u.exec(line);
    if (mark && (!fence || mark[1]!.startsWith(fence) && !mark[2]!.trim())) { fence = fence ? '' : mark[1]!; current = undefined; continue; }
    if (fence || separator.test(line)) continue;
    const pipes = piped(line);
    if (!tableRow(line) || !pipes && /^\s*\|/u.test(line)) {
      if (current?.pipes || line.trim() && code[at] && !cut[at]) current = undefined;
      continue;
    }
    if (!code[at]) continue;
    const cells = cellsOf(line);
    // A line that leaves out its empty last cell still belongs to the lines right above it.
    if (current?.pipes !== pipes || !pipes && current.names.length !== cells.length && last !== at - 1) {
      current = { pipes, first: at, names: cells, rows: [], ...(pipes && separator.test(raw[at + 1] ?? '') ? { titled: 'marked' as const } : {}) };
      found.push(current);
    } else current.rows.push({ line: at, cells });
    last = at;
  }
  for (const table of found) if (!table.titled) {
    const { pipes, first, names, rows } = table;
    // Nothing marks the header of such a table. A first line passes for one when none of it is a number or comes up again below.
    if (!pipes && rows.length > 1 && names.every((name, column) => name && !/^[\d.:/-]+$/u.test(name) && !rows.some(row => row.cells[column] === name))) table.titled = 'likely';
    else rows.unshift({ line: first, cells: names });
  }
  return found;
}

/** For each statement, the rows that agree with it in the most columns, two at least. Several can be left when the values do not settle it. */
export function mappedRows(own: readonly Own[]): (table: readonly string[]) => Mapped[] {
  let passing: Group[] | undefined;
  return table => {
    if (!table.some(tableRow)) return [];
    if (!passing) {
      const held = heldValues(own);
      const direct = own.map((row, index) => groups(row, index, held));
      passing = [...direct.flat(), ...own.flatMap((row, index) => claims(row, direct[index]!))];
    }
    const tabled = passing.length ? tables(table) : [];
    // In which columns a value stands.
    const present = new Map<string, Set<string>>();
    for (const [index, { rows }] of tabled.entries()) for (const { cells } of rows) for (const [column, cell] of cells.entries()) {
      const columns = present.get(cell);
      if (columns) columns.add(index + ':' + column); else present.set(cell, new Set([index + ':' + column]));
    }
    // Two values for one column, both in the sentence or one in the call itself, leave open which of them it means.
    const unsettled = ({ values, wrote = [], call }: Group) => [...values.keys()].some(value => [...wrote, ...call?.values.keys() ?? []].some(other =>
      other !== value && [...present.get(other) ?? []].some(column => present.get(value)?.has(column))));
    // Only what this original writes down matters, and statements that share it lead to the same rows.
    const distinct = new Map<string, Group>();
    const shared = new Map<Group, Group>();
    for (const group of passing) {
      const values = new Map([...group.values].filter(([value]) => present.has(value)));
      const slots = [...Map.groupBy(values, ([, { slot }]) => slot).values()].map(same => same.map(([value]) => value).sort().join('\0')).sort();
      if (slots.length < 2 || [...values.keys()].every(isNumber) || group.call && unsettled({ ...group, values })) continue;
      const key = slots.join('\u0001') + (group.claimed ? '\u0001?' : '');
      const same = distinct.get(key) ?? { ...group, values };
      distinct.set(key, same);
      shared.set(group, same);
    }
    if (!distinct.size) return [];
    const statements = new Map<string, Group[]>();
    for (const group of distinct.values()) for (const value of group.values.keys()) {
      const sharing = statements.get(value);
      if (sharing) sharing.push(group); else statements.set(value, [group]);
    }
    const found = new Map<Group, Mapped>();
    for (const { titled, first, names, rows } of tabled) for (const { line, cells } of rows) {
      const matching = new Map<Group, Map<number, string>>();
      for (const cell of new Set(cells)) for (const group of statements.get(cell) ?? []) {
        const { slot } = group.values.get(cell)!;
        const values = matching.get(group);
        if (values) values.set(slot, cell); else matching.set(group, new Map([[slot, cell]]));
      }
      for (const [group, slots] of matching) {
        const values = [...slots.values()];
        if (values.length < 2 || values.every(isNumber)) continue;
        // One value from the statement, the other from the sentence.
        if (group.claimed && new Set(values.map(value => group.claimed!.has(value))).size < 2) continue;
        const former = found.get(group);
        const most = former?.rows[0]!.values.length ?? 0;
        if (values.length < most) continue;
        const same: Mapped = values.length > most ? { from: { own: group.own, line: group.line }, rows: [], lines: [],
          held: [...group.values.values()].flatMap(({ held }) => held ?? []), claimed: [...group.claimed ?? []].map(([value, line]) => ({ value, line })) } : former!;
        same.lines.push(line);
        if (same.rows.length < shownRows) same.rows.push({ line, ...(titled ? { header: first, titled } : {}), values,
          cells: cells.flatMap((value, index) => value ? [{ column: titled ? names[index] ?? '' : '', value }] : []) });
        found.set(group, same);
      }
    }
    // What the statement itself passes on in that column comes before anything a sentence says about it.
    for (const [group, row] of found) {
      const { call } = group;
      const shown = ({ value }: { value: string }) => row.rows.some(({ values }) => values.includes(value));
      Object.assign(row, { held: row.held.filter(shown), claimed: row.claimed.filter(shown) });
      if (call && found.has(shared.get(call)!)) found.delete(group);
    }
    return [...found.values()].sort((a, b) => Number(!!a.claimed.length) - Number(!!b.claimed.length) || b.rows[0]!.values.length - a.rows[0]!.values.length || a.rows[0]!.line - b.rows[0]!.line);
  };
}
