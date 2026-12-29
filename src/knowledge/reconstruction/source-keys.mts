// Names, codes and wording by which two originals can refer to the same thing.
// Sharing one is a place to look. It never proves that the two ends are connected.

const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });
const maximumLines = 6000;
const maximumKeys = 1500;
const maximumPlaces = 12;
const maximumLength = 80;
const han = /\p{Script=Han}/u;
// Reason and status codes such as `T2` are short, and usually explained in another original.
const code = /^\p{Lu}{1,2}\d{1,3}$/u;
const word = /[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}_$][\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{N}_$]*/gu;
const literal = /(["'`])((?:(?!\1)[^\\\r\n]){2,64})\1/gu;
const reserved = new Set(['true', 'false', 'null', 'none', 'undefined', 'return', 'this', 'self', 'await', 'async', 'const', 'function',
  'lambda', 'raise', 'throw', 'throws', 'else', 'elif', 'case', 'default', 'continue', 'break', 'class', 'public', 'private', 'protected',
  'static', 'final', 'void', 'string', 'number', 'integer', 'boolean', 'float', 'double', 'long', 'import', 'export', 'from', 'package', 'extends',
  'implements', 'interface', 'abstract', 'override', 'while', 'foreach', 'switch', 'catch', 'finally', 'except', 'with', 'yield', 'typeof',
  'instanceof', 'array', 'object', 'list', 'dict', 'print', 'echo', 'require', 'include', 'namespace', 'using', 'struct', 'type', 'value',
  'values', 'result', 'data', 'name', 'length', 'size', 'error', 'exception', 'index', 'item', 'items', 'args', 'kwargs', 'param', 'params',
  'todo', 'note', 'http', 'https', 'test', 'tests', 'init', 'main', 'java', 'util', 'math', 'json']);

/** Spellings of one name across languages and accessors meet under one key. */
export function keyOf(name: string) {
  const bare = name.replace(/^[$_]+/u, '').replace(/^(?:get|set|is|has)(?=[A-Z_])/u, '');
  return bare.replace(/[$_-]/gu, '').toLowerCase();
}

export type SourceKey = { key: string; name: string; strength: number };

/** Keys on one line. Strength reflects how unlikely the spelling is to coincide. */
export function lineKeys(line: string): SourceKey[] {
  const found = new Map<string, SourceKey>();
  const add = (name: string, strength: number) => {
    const key = keyOf(name);
    if (key.length < (han.test(key) || code.test(name) ? 2 : 4) || name.length > maximumLength || reserved.has(key) || /^\d+$/u.test(key)) return;
    const prior = found.get(key);
    if (!prior || prior.strength < strength) found.set(key, { key, name, strength });
  };
  for (const [, , value] of line.matchAll(literal)) {
    if (/^[\p{L}\p{N}_$.:/-]+$/u.test(value!) && !han.test(value!)) add(value!, /[.:/_-]|\p{Ll}\p{Lu}/u.test(value!) ? 1 : 0.7);
  }
  for (const [value] of line.matchAll(word)) {
    const parts = value.replace(/^[$_]+/u, '').split(/_+|(?<=[\p{Ll}\p{N}])(?=\p{Lu})/u).filter(Boolean).length;
    add(value, parts > 1 ? 1 : /^\p{Lu}[\p{Lu}\p{N}]+$/u.test(value) ? 0.8 : 0.4);
  }
  if (han.test(line)) for (const part of segmenter.segment(line)) {
    if (part.isWordLike && han.test(part.segment)) add(part.segment, part.segment.length > 2 ? 0.7 : 0.35);
  }
  return [...found.values()];
}

/** Wording that sets apart, limits or denies. A place with it can overturn a judgement. One without it seldom does. */
export const contrast = /不属于|不再|不应(?:归|算|视|当|属|再)|不得(?:归|算|视|当)|停用|作废|改称|改叫|改名|移出|不是|不算|不等于|不等同|不包括|不包含|不含|并非|除外|不同于|区别|仅指|只指|才算|才能|才是|误称|\b(?:not|except|unlike|only|differs?)\b/iu;
const related = /属于|归为|归入|算作|是一种|是一类|是.{0,30}(?:一种|一类|子类|特例)|包括|包含|分为|分成|例如|比如|譬如|诸如|\b(?:kind|type|form)s?\s+of\b|\b(?:includes?|consists? of|such as)\b/iu;
const called = /又称|又叫|也称|也叫|俗称|简称|旧称|别名|叫做|叫作|称为|称作|称之为|also known as|formerly/iu;
/** Says what something is, so a name used here can turn out to mean something else. */
export const defines = /是|指|即|：|\b(?:is|are|means?)\b/iu;
/** `<` limits or denies, `>` puts one thing under another, `@` gives another name, `.` says what something is. */
export const sayings = { '<': contrast, '>': related, '@': called, '.': defines };
export type Saying = keyof typeof sayings;
const sayingMark = '=';
const sayingPlaces = 200;
const comment = /\/\/|\/\*|^\s*(?:\*|#|--|;|%)|"{3}|'{3}/u;

/** What a line has to hold for a name to stand in it, however the words around it are cut. */
export function nameParts(text: string): string[] {
  const parts = new Set<string>();
  for (const [run] of text.toLowerCase().matchAll(/\p{Script=Han}+|[^\s\p{P}\p{S}\p{Script=Han}]+/gu)) {
    if (!han.test(run)) parts.add(run.length > 3 ? run.replace(/s$/u, '') : run); else for (let at = 0; at + 1 < run.length; at++) parts.add(run.slice(at, at + 2));
  }
  return [...parts];
}
/** The keys that a member holds when one of its lines may say this about every one of these names. */
export const sayingKeys = (saying: Saying, names: readonly string[]) => [...new Set([sayingMark + saying, ...names.flatMap(nameParts).map(part => sayingMark + part)])];

/** Lines that say what things are or are not, by the parts of what they name. Which names matter is only known later. `0` stands for too many lines to list. */
export function sourceSayings(text: string, prose: boolean): Map<string, number[]> {
  const places = new Map<string, number[]>();
  for (const [index, line] of text.split(/\r?\n/u).entries()) {
    if (!line || line.length > 600 || !prose && !han.test(line) && !comment.test(line)) continue;
    const marks = Object.entries(sayings).filter(([, wording]) => wording.test(line)).map(([mark]) => mark);
    if (marks.length) for (const part of [...marks, ...nameParts(line)]) {
      const at = places.get(sayingMark + part);
      if (!at) places.set(sayingMark + part, [index + 1]); else if (at.length < sayingPlaces) at.push(index + 1); else at[0] = 0;
    }
  }
  return places;
}

// Below this a key is an everyday word.
export const nameStrength = 0.7;
/** `!` marks the lines that decide or define something by a name, `~` those that limit it. No key begins with either. */
export type Role = '!' | '~';

/** Every key of one original with the lines it appears on. A name with a role is listed under its mark as well. */
export function sourceKeys(text: string, roles: (lines: readonly string[]) => (at: number, name: string) => Role | undefined): Map<string, number[]> {
  const result = new Map<string, number[]>();
  const lines = text.split(/\r?\n/u, maximumLines);
  const role = roles(lines);
  let count = 0;
  const add = (key: string, at: number) => {
    const places = result.get(key);
    if (!places) result.set(key, [at + 1]); else if (places.length < maximumPlaces) places.push(at + 1);
  };
  for (const [index, line] of lines.entries()) {
    if (line.length > 600) continue;
    for (const { key, name, strength } of lineKeys(line)) {
      if (!result.has(key) && count++ >= maximumKeys) continue;
      add(key, index);
      const mark = strength >= nameStrength && role(index, name);
      if (mark) add(mark + key, index);
    }
  }
  return result;
}
