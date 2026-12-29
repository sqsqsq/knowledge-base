// What the originals say outright about names and kinds, looked up in the originals themselves. A model of the business
// that only consults what it already holds would confirm itself, so nothing here starts from an existing classification.
// Wording only leads to a place to read. Whether it defines a kind or merely groups a page is for the author to judge.

import type { domainStanding } from '../app/production/tasks.mjs';
import { flat, isProse } from '../app/production/use-check-distinctions.mjs';
import { contrast, defines, nameParts, sayingKeys } from '../knowledge/reconstruction/source-keys.mjs';
import { lineSpan } from '../knowledge/reconstruction/source-windows.mjs';
import type { RecordPage } from '../knowledge/records.mjs';
import { canonicalDigest } from '../shared/values.mjs';
import type { AuthorCheckFrame } from './use-check-frame.mjs';

type Place = { source: string; path: string; line: number };
export type DomainLead = { id: string; place: Place; text: string; kind?: string; target?: string; to?: string; name?: string; about?: string };
/** `unread`: originals that say something about these names and were not opened yet. `later`: what was found and does not fit this list. */
export type DomainLeads = { stated: DomainLead[]; doubts: DomainLead[]; settled: string[]; unread: boolean; later: number };

const statedLimit = 4;
const doubtLimit = 3;
const scanBytes = 16 * 1024 * 1024;
const scanTime = 1500;
const lineLimit = 600;
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

function patterns(names: readonly string[]) {
  const any = '(' + [...names].sort((a, b) => b.length - a.length).map(escaped).join('|') + ')';
  const mark = '[“"「『《]?', close = '[”"」』》]?';
  const word = '([^\\s，。；、,.;:：（）()“”"「」『』《》]{2,24})';
  return {
    under: [new RegExp(any + close + '\\s*(?:都|均|也|也都)?(?:属于|归为|归入|算作|是一种|是一类)\\s*' + mark + any, 'gu'),
      new RegExp(any + close + '\\s*(?:都|均|也)?是\\s*' + mark + any + close + '的?(?:一种|一类|子类|特例)', 'gu'), new RegExp(any + '\\s+(?:is|are)\\s+(?:an?\\s+)?(?:kind|type|form)s?\\s+of\\s+(?:an?\\s+)?' + any, 'giu')],
    over: [new RegExp(any + close + '\\s*(?:包括|包含|分为|分成|includes?|consists? of)([^。；;.]{2,200})', 'giu'),
      // A list of examples belongs to the name right before it, or to the one that the sentence defines.
      new RegExp(any + close + '(?:\\s*[，,（(]?|\\s*(?:是指|是|指|：)[^。；;]{1,60}?[，,（(])\\s*(?:例如|比如|譬如|诸如|such as)([^。；;.]{2,200})', 'giu')],
    called: [new RegExp(any + close + '\\s*(?:（|\\()?(?:又称|又叫|也称|也叫|俗称|简称|旧称|别名|叫做|叫作|称为|称作|称之为|also known as|formerly)\\s*(?:为|是|：|:)?\\s*' + mark + word, 'giu')],
    any: new RegExp(any, 'gu'),
  };
}

/**
 * Finds the places by the lookup that every write and preparation extends over the fixed originals, so a late file is reached
 * whatever its position, and a new name or judgement also reaches files indexed earlier. `listed` leads were shown for an
 * earlier draft and are not repeated. Those shown for this one come after what is new. Only `write` records what was followed.
 */
export function domainLeads(frame: AuthorCheckFrame, standing: ReturnType<typeof domainStanding>, { listed, ever }: { listed: ReadonlySet<string>; ever: ReadonlySet<string> },
    tests: RegExp, write: boolean): DomainLeads {
  const { contents, context, first: { task } } = frame;
  const result: DomainLeads = { stated: [], doubts: [], settled: [], unread: false, later: 0 };
  if (!standing) return result;
  const objects = contents.pages.map(page => page.record).filter(row => !['Evidence', 'BusinessRule'].includes(row.type) && !contents.blocked.has(row.id));
  const named = Map.groupBy(objects.flatMap(row => [...new Set([row.name, ...row.aliases ?? []])].map(name => ({ name, row }))), ({ name }) => name);
  // One name for two objects says nothing about which is meant.
  const known = new Map<string, RecordPage>([...named].flatMap(([name, rows]) => rows.length === 1 && name.length > 1 ? [[name, rows[0]!.row] as const] : []));
  if (!known.size) return result;
  const nameOf = new Map(objects.map(row => [row.id, row.name]));
  const held = new Set<string>();
  const key = (kind: string, subject: string, other: string) => canonicalDigest(['use-check:domain-stated/1', kind, subject, other]);
  // Someone already decided against these. Saying them again would only bring them back.
  for (const row of standing.refused) {
    if (row.kind === 'label') held.add(key('label', row.subject.id, row.label));
    if (row.kind === 'is_a') held.add(key('is_a', row.subject.id, row.target.id));
  }
  const watched = standing.statements.flatMap(row => {
    if (row.kind === 'label') { held.add(key('label', row.subject.id, row.label)); known.set(row.label, known.get(row.label) ?? objects.find(page => page.id === row.subject.id)!); }
    if (row.kind === 'is_a') held.add(key('is_a', row.subject.id, row.target.id));
    if (row.kind === 'facet') held.add(key('is_a', row.subject.id, row.group.id));
    const about = 'subject' in row ? nameOf.get(row.subject.id) : undefined;
    if (!about || row.kind !== 'label' && row.kind !== 'is_a') return [];
    const terms = row.kind === 'label' ? [row.label] : [about, nameOf.get(row.target.id) ?? ''];
    const cited = row.basis.flatMap(entry => { const place = 'member' in entry ? contents.evidence.get(entry.member) : undefined, span = lineSpan(place?.lines); return place && span ? [{ ...place, ...span }] : []; });
    return terms.every(Boolean) ? [{ id: row.id, terms, subject: about, cited }] : [];
  });
  const find = patterns([...known].flatMap(([name, row]) => row ? [name] : []));
  const doubts = new Map<string, DomainLead & { weight: number }>(), stated = new Map<string, DomainLead>();
  function look(place: Place, text: string, prose: boolean) {
    const found: string[] = [];
    const hit = (kind: string, subject: RecordPage | undefined, other: RecordPage | string | undefined) => {
      if (!subject || !other || other === subject || typeof other === 'string' && (known.get(other) === subject || other.length > 20)) return;
      const id = key(kind, subject.id, typeof other === 'string' ? other : other.id);
      found.push(id);
      if (!stated.has(id)) stated.set(id, { id, place, text, kind, target: subject.name, ...(typeof other === 'string' ? { name: other } : { to: other.name }) });
    };
    // A denial states no kind. It is what a doubt is made of.
    if (prose) for (const said of text.split(/(?<=[。；;！!？?])/u)) if (!contrast.test(said) && !/[？?]\s*$/u.test(said)) {
      for (const pattern of find.under) for (const [, a, b] of said.matchAll(pattern)) hit('is_a', known.get(a!), known.get(b!));
      for (const pattern of find.over) for (const [, parent, rest] of said.matchAll(pattern)) for (const [, child] of rest!.matchAll(find.any)) hit('is_a', known.get(child!), known.get(parent!));
      for (const pattern of find.called) for (const [, a, b] of said.matchAll(pattern)) hit('label', known.get(a!), b);
    }
    for (const { id: about, terms, subject, cited } of watched) {
      if (!terms.every(term => text.includes(term)) || cited.some(row => row.source === place.source && row.path === place.path && row.line <= place.line && place.line <= row.end)) continue;
      const weight = (contrast.test(text) ? 2 : 0) + (terms.length === 1 && !text.includes(subject) && defines.test(text) ? 1 : 0);
      const id = canonicalDigest(['use-check:domain-doubt/1', about, flat(text)]);
      if (weight) found.push(id);
      if (weight && !doubts.has(id)) doubts.set(id, { id, place, text, about, weight });
    }
    return found;
  }
  const store = context.io.state.scan(task.workspace, task.task), until = performance.now() + scanTime;
  const words = [...known.keys()];
  // One question per judgement and wording that could overturn it, and per name that an original may put under another or call something else.
  const about = new Map<string, readonly string[]>();
  const ask = (saying: Parameters<typeof sayingKeys>[0], names: readonly string[], id = '') => {
    if (names.every(name => nameParts(name).length)) about.set([saying, id, ...names].join(' '), sayingKeys(saying, names));
  };
  for (const { id, terms } of watched) { ask('<', terms, id); if (terms.length === 1) ask('.', terms, id); }
  for (const name of words) { ask('>', [name]); ask('@', [name]); }
  const files = new Map<string, { source: number; member: number; path: string; asked: string[]; unread: boolean; doubt: boolean }>();
  for (const row of store.findAll([...about].map(([id, keys]) => ({ id, keys })))) {
    // The parts have to meet on one line. A line list that ran over stands for any line.
    const [first, ...rest] = row.lines.filter(lines => lines[0]).map(lines => new Set(lines));
    if (first && ![...first].some(line => rest.every(lines => lines.has(line))) || tests.test(row.path)) continue;
    const key = row.source + ':' + row.member;
    const file = files.get(key) ?? { source: row.source, member: row.member, path: row.path, asked: [], unread: false, doubt: false };
    file.asked.push(row.group); file.unread ||= !row.done; file.doubt ||= row.group[0] === '<';
    files.set(key, file);
  }
  const rank = (file: { unread: boolean; doubt: boolean }) => (file.unread ? 2 : 0) + (file.doubt ? 1 : 0);
  const order = [...files.values()].sort((a, b) => rank(b) - rank(a));
  const opened: { file: typeof order[number]; found: string[] }[] = [];
  let left = scanBytes;
  for (const file of order) {
    if (left <= 0 || performance.now() > until) { result.unread ||= file.unread; continue; }
    const member = store.member(task.sources[file.source]!.id, file.path);
    const body = member && !member.skipped ? context.io.sources.readBatch(task.sources[file.source]!, [member]).contents.get(file.path) : undefined;
    if (!body) { result.unread ||= file.unread; continue; }
    left -= body.byteLength;
    const found: string[] = [];
    for (const [line, text] of Buffer.from(body).toString('utf8').split(/\r?\n/u).entries()) if (text.length <= lineLimit && words.some(word => text.includes(word))) {
      found.push(...look({ source: task.sources[file.source]!.id, path: file.path, line: line + 1 }, text.trim(), isProse(file.path)));
    }
    opened.push({ file, found });
  }
  result.settled = [...held];
  const fresh = (rows: DomainLead[]) => rows.sort((a, b) => Number(ever.has(a.id)) - Number(ever.has(b.id)));
  const open = fresh([...stated.values()].filter(row => !held.has(row.id) && !listed.has(row.id)));
  const against = fresh([...doubts.values()].filter(row => !listed.has(row.id)).sort((a, b) => b.weight - a.weight).map(({ weight: _, ...row }) => row));
  result.stated = open.slice(0, statedLimit);
  result.doubts = against.slice(0, doubtLimit);
  const later = new Set([...open.slice(statedLimit), ...against.slice(doubtLimit)].filter(row => !ever.has(row.id)).map(row => row.id));
  result.later = later.size;
  // A file that still holds something to list stays first in line. The others make room for what was not opened yet.
  const done = opened.filter(({ file, found }) => file.unread && !found.some(id => later.has(id)));
  if (write && done.length) store.rekey(done.map(({ file: { source, member, asked } }) => ({ source, member, keys: new Map(asked.map(id => ['#' + id, [0]])) })));
  return result;
}
