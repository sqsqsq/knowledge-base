import { contrast, lineKeys, nameStrength, sourceKeys, sourceSayings, type SourceKey } from '../../knowledge/reconstruction/source-keys.mjs';
import { conditional as setsCondition, definition, effectAt, openDistinctions, reach, roles, type Distinction, type Draft, type Outcome } from '../../knowledge/reconstruction/source-distinctions.mjs';
import { mappedRows, type Mapped } from '../../knowledge/reconstruction/source-mappings.mjs';
import { tableRow } from '../../knowledge/reconstruction/source-windows.mjs';
import type { UseCheckItem, UseCheckProbeSite, UseCheckSourceProbe } from '../../ports/use-check.mjs';
import { canonicalDigest, digest } from '../../shared/values.mjs';
import { unreadKey, type KeyCursor, type KeyMember, type Production, type ScanStore } from './io.mjs';
import type { SourceVersion } from './item.mjs';
import type { Member } from '../../ports/source.mjs';
import { flat, isProse, placesOf, quoted, withoutText, wordingOf, type Reading } from './use-check-distinctions.mjs';

export const unreadCounterpart = 'unread-counterpart';
/** Role of a table row that writes down two values one statement in the author's material passes on together. */
export const mappedRole = '尚未取材的对应行';

const pageMembers = 64;
const pageBytes = 16 * 1024 * 1024;
const pageTime = 1500;
const scopedBytes = 4 * 1024 * 1024;
const scopedMembers = 8;
export const changedSourcePrefix = 'changed:';
const unread: ReadonlyMap<string, readonly number[]> = new Map([[unreadKey, [0]]]);
const maximumKeys = 600;
const spread = 8;
const candidateFiles = 5;
const minimumLink = 1.4;
const itemLimit = 2;
const relatedDrafts = 24;
const questionBytes = 216;
const bytes = (text: string) => Buffer.byteLength(text);

function keysOf(path: string, content: Uint8Array | undefined) {
  if (!content) return unread;
  const text = Buffer.from(content).toString('utf8'), prose = isProse(path);
  return new Map([...sourceKeys(text, lines => roles(lines, prose)), ...sourceSayings(text, prose)]);
}

function withinBytes<T extends { size: number; skipped?: string }>(members: readonly T[], bytes: number) {
  let count = 0;
  while (count < members.length) {
    const member = members[count]!;
    const size = member.skipped ? 0 : member.size;
    if (size > bytes) break;
    bytes -= size;
    count++;
  }
  return { members: members.slice(0, count), left: bytes };
}

/** Extends the rebuildable lookup within one bounded step. An unfinished range resumes at the next review. */
export function indexSourceKeys(sources: Production['sources'], store: ScanStore, fixed: readonly SourceVersion[]): boolean {
  let at: KeyCursor | undefined = store.keyCursor();
  if (!at) return false;
  const until = performance.now() + pageTime;
  // An original that was briefly unreadable is tried again within the same byte budget.
  const retry = at.source || at.cursor ? withinBytes(store.unkeyed(pageMembers).map(row => ({ ...row, size: row.member.size })),
    Math.floor(pageBytes / 4)) : { members: [], left: Math.floor(pageBytes / 4) };
  for (const [source, rows] of Map.groupBy(retry.members, row => row.source)) {
    if (performance.now() >= until) break;
    const { contents } = sources.readBatch(fixed[source]!, rows.map(row => row.member));
    store.rekey(rows.flatMap(({ ordinal, member }) => contents.has(member.path) ?
      [{ source, member: ordinal, keys: keysOf(member.path, contents.get(member.path)) }] : []));
  }
  let left = pageBytes - Math.floor(pageBytes / 4) + retry.left;
  while (at.source < fixed.length && left > 0 && performance.now() < until) {
    const from: KeyCursor = at;
    const { source, cursor } = from;
    const listed = store.members({ phase: 'ready', source, cursor }, pageMembers);
    const batch = withinBytes<Member>(listed, left);
    const { members } = batch;
    if (listed.length && !members.length) break;
    left = batch.left;
    const { contents } = sources.readBatch(fixed[source]!, members.filter(member => !member.skipped));
    const rows = members.flatMap((member, index) => {
      const content = contents.get(member.path);
      return content || member.key && !member.skipped ? [{ source, member: cursor + index + 1, keys: keysOf(member.path, content) }] : [];
    });
    at = members.length === listed.length && listed.length < pageMembers ? { source: source + 1, cursor: 0 } : { source, cursor: cursor + members.length };
    store.saveKeys(from, at, rows);
  }
  return at.source >= fixed.length;
}

/** Check known changed members directly. The ordinary lookup frontier still describes its own prefix. */
export function indexChangedSourceKeys(sources: Production['sources'], store: ScanStore, fixed: readonly SourceVersion[],
    changed: ReadonlySet<string>, after?: KeyCursor) {
  const sourceIndex = new Map(fixed.map((source, index) => [source.id, index]));
  const wanted = [...changed].flatMap(key => {
    const candidates = [];
    // Retained work records use source/path strings, and a registered source name can contain a slash.
    for (let slash = key.indexOf('/'); slash !== -1; slash = key.indexOf('/', slash + 1)) {
      const source = sourceIndex.get(key.slice(0, slash));
      if (source !== undefined) candidates.push({ source, path: key.slice(slash + 1) });
    }
    return candidates;
  });
  const members = store.keyMembers(wanted, scopedMembers + 1, after);
  const until = performance.now() + pageTime;
  let left = scopedBytes;
  let processed = 0;
  let limited = false;
  const scope: KeyMember[] = [];
  for (const [source, rows] of Map.groupBy(members.slice(0, scopedMembers), row => row.source)) {
    if (processed && performance.now() >= until) break;
    const readable = rows.filter(({ member }) => !member.skipped && member.key && member.size <= scopedBytes);
    const batch = withinBytes(readable.map(row => ({ ...row, size: row.member.size })), left);
    // Stop at the first member that fits a fresh byte window but needs more room than is left.
    const deferred = readable[batch.members.length];
    const next = deferred ? rows.indexOf(deferred) : rows.length;
    left = batch.left;
    processed += next;
    limited ||= next > batch.members.length;
    if (batch.members.length) {
      const { contents } = sources.readBatch(fixed[source]!, batch.members.map(row => row.member));
      limited ||= contents.size < batch.members.length;
      store.rekey(batch.members.flatMap(({ member, ordinal }) => {
        const content = contents.get(member.path);
        if (!content) return [];
        scope.push({ source, path: member.path });
        return [{ source, member: ordinal, keys: keysOf(member.path, content) }];
      }));
    }
    if (next < rows.length) break;
  }
  const last = members[processed - 1];
  const cursor = last && processed < members.length ? changedSourcePrefix + last.source + '.' + last.ordinal : undefined;
  return { scope, limited, cursor };
}

type Own = Reading;
type Input = {
  own: readonly Own[];
  drafts: readonly Draft[];
  store: ScanStore;
  sources: readonly SourceVersion[];
  /** Every authorized position already registered by this author, including ones no sentence cites. */
  known(source: string, path: string, line: number): boolean;
  raised: ReadonlySet<string>;
  /** Set when the drafts are statements written before this material, optionally limited to members that changed since. */
  earlier?: { scope?: readonly KeyMember[]; limited?: boolean; written: readonly Draft[] };
  /** How many originals to name, one place in each. */
  limit?: number;
  open(source: string, path: string): { content: string; ref: string; position: Omit<UseCheckProbeSite, 'role' | 'lines' | 'digest'> } | undefined;
};

/** `crowded` names decide something in more originals than one step can look through. `points` holds the condition an item is about. */
type Shared = SourceKey & { weight: number; link: number; order: number; sparse: boolean; from?: { own: Own; line: number } };
export type Counterparts = { items: UseCheckItem[]; drafts: Map<string, string>; crowded: string[]; limited: boolean;
  points: Map<string, Distinction>; pending: UseCheckSourceProbe[];
  sameNameProse?: { total: number; sites: { source: string; path: string; lines: string }[] } };

/** Follows names in the author's material to originals that were never registered for this task. */
export function unreadCounterparts({ own, drafts, store, sources, known, raised, earlier, limit = itemLimit, open }: Input): Counterparts {
  const keys = new Map<string, SourceKey & { weight: number; from?: { own: Own; line: number } }>();
  function include(found: SourceKey[], weight: number, from?: { own: Own; line: number }) {
    for (const key of found) {
      const prior = keys.get(key.key);
      if (!prior || prior.strength * prior.weight < key.strength * weight) keys.set(key.key, { ...key, weight, from: from ?? prior?.from });
    }
  }
  for (const segment of own) for (const [index, line] of segment.lines.entries()) {
    if (line.length <= 600) include(lineKeys(line), segment.cited ? 1 : 0.6, { own: segment, line: segment.line + index });
  }
  // A name the author chose for the object is deliberate, however short it is.
  const draftKeys = drafts.map(({ text, about }) => [...lineKeys(text.slice(0, 4000)),
    ...about ? lineKeys(about).map(found => ({ ...found, strength: 1 })) : []]);
  for (const found of draftKeys) include(found, 1);
  const wanted = [...keys.values()].sort((a, b) => b.strength * b.weight - a.strength * a.weight).slice(0, maximumKeys);
  const scope = earlier?.scope;
  const { members, matches, next } = store.findKeys(
    wanted.flatMap(({ key, strength }) => strength < nameStrength ? [key] : [key, '!' + key, '~' + key]),
    scope ? pageMembers : spread + 1, scope);
  const crowded: string[] = [];
  const named = new Set(draftKeys.flat().map(found => found.key));
  const ownFiles = new Set(own.map(row => row.source + '\0' + row.path));
  const files = new Map<string, { source: string; path: string; lines: Map<number, Shared[]>; total: number; sparse: boolean; near: number }>();
  for (const key of wanted) {
    const [all, deciding, limiting] = ['', '!', '~'].map(mark => matches.get(mark + key.key) ?? []) as [Place[], Place[], Place[]];
    const acting = merged([...deciding, ...limiting]);
    // A name found in many originals says little about any one of them, unless only a few decide something by it.
    const sparse = all.length <= Math.min(spread, Math.max(3, Math.ceil(members / 4)));
    const pool = scope || sparse ? all : [acting, deciding].find(rows => rows.length <= spread) ?? [];
    const scoring = scope && !sparse && acting.length ? acting : pool;
    const link = Math.min(4, Math.log2(Math.max(members, 12) / Math.min(spread, (scoring.length ? scoring : all).length || 1))) * key.strength * key.weight;
    const fileOf = ({ source: index, path }: Place, source: string) => {
      const id = source + '\0' + path;
      return files.get(id) ?? files.set(id, { source, path, lines: new Map(), total: 0, sparse: false, near: 0 }).get(id)!;
    };
    // In a small library a name is soon in too many originals to follow. A table is still worth opening for a row that holds a second value.
    if (!earlier && pool !== all && all.length <= spread) for (const place of all) {
      const source = sources[place.source]?.id;
      if (source && place.lines.some(line => !known(source, place.path, line))) fileOf(place, source).near += link;
    }
    if (!pool.length) {
      if (named.has(key.key) && key.strength >= nameStrength &&
          (acting.length > spread || next.has(key.key))) crowded.push(key.name);
      continue;
    }
    const acts = new Set(acting.map(({ source, path }) => sources[source]?.id + '\0' + path).filter(id => !ownFiles.has(id)));
    for (const place of pool) {
      const source = sources[place.source]?.id;
      if (!source) continue;
      const unread = place.lines.filter(line => !known(source, place.path, line));
      if (!unread.length) continue;
      const id = source + '\0' + place.path;
      const file = fileOf(place, source);
      // Where another original decides by this name, one that only repeats it comes after. It is still a place to look.
      const order = acts.size && !acts.has(id) ? 0.5 : 1;
      file.total += link * order;
      file.sparse ||= sparse;
      for (const line of unread) file.lines.set(line, [...file.lines.get(line) ?? [], { ...key, link, order, sparse }]);
    }
  }
  const ranked: { score: number; sparse: boolean; path: string; item: UseCheckItem; about?: string; decides?: string; row?: string[] }[] = [];
  const conditions = new Map<string, Distinction>();
  let unavailable = false;
  const sameNameProse: NonNullable<Counterparts['sameNameProse']> = { total: 0, sites: [] };
  const acting = own.filter(row => !isProse(row.path)).map(row => ({ ...row, whole: () => open(row.source, row.path)?.content.split(/\r?\n/u) }));
  const rowsOf = mappedRows(acting);
  // A name that is everywhere leads on only after the names that are not.
  const fileLimit = Math.max(scope?.length ?? candidateFiles, 2 * limit);
  for (const file of [...files.values()].sort((a, b) => Number(b.sparse) - Number(a.sparse) || b.total - a.total || b.near - a.near || a.path.localeCompare(b.path) || a.source.localeCompare(b.source)).slice(0, fileLimit)) {
    const original = open(file.source, file.path);
    if (!original) {
      unavailable ||= !!scope;
      continue;
    }
    const lines = original.content.split(/\r?\n/u);
    const prose = isProse(file.path);
    const shared = new Map([...file.lines.values()].flat().map(key => [key.key, key.link]));
    const related = !earlier ? drafts : drafts.map((draft, index) => ({ draft,
      link: draftKeys[index]!.reduce((sum, { key }) => sum + (shared.get(key) ?? 0), 0) }))
      .filter(row => row.link).sort((a, b) => b.link - a.link).slice(0, relatedDrafts).map(row => row.draft);
    // The name that led here says nothing about what this original does with it. Only its other words can show that.
    const names = [...new Set([...file.lines.values()].flat().filter(key => key.strength > nameStrength).map(key => key.name))]
      .map(name => name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'));
    const bare = (text: string) => !earlier && names.length ? text.replace(new RegExp(names.join('|'), 'giu'), ' ') : text;
    const at = (part: { line: number; end: number }, role: string) => {
      const text = lines.slice(part.line, part.end + 1).join('\n');
      return { ...original.position, lines: `${part.line + 1}-${part.end + 1}`, digest: digest(text), role, original: text };
    };
    // One shared name says little about a table. A row that also agrees in another column is the one to read. Citing one of several settles them.
    const tabled = rowsOf(lines).filter(row => !row.lines.some(line => known(file.source, file.path, line + 1)))
      .map(row => ({ row, id: canonicalDigest(['use-check:mapping/1', file.source, file.path, row.rows.map(({ cells }) => cells)]) })).filter(({ id }) => !raised.has(id));
    const [mapped] = tabled;
    if (!mapped && !file.lines.size) continue;
    const points = openDistinctions(lines, [...related, ...earlier?.written ?? []].map(draft => bare(draft.text)), prose).open;
    const statementKeys = scope && prose ? new Set(related.flatMap(({ text, about }) => {
      const objectKeys = new Set(about ? lineKeys(about).map(row => row.key) : []);
      return lineKeys(text).flatMap(({ key }) => objectKeys.has(key) ? [] : [key]);
    })) : undefined;
    const reached = [...file.lines].flatMap(([line, keys]) => keys.map(key => ({ key, line: line - 1, ...reach(lines, line - 1, key.name) })))
      // Two bodies that each define the name are namesakes. A caller, an event or a shared code still links them.
      .filter(row => !row.defines || !row.key.from || !definesName(row.key.from, row.key.name));
    const seen = new Map<string, number>();
    const candidates: { point: Distinction | Outcome; key: typeof reached[number]; link: number; relevance: number; base: number; named: boolean }[] = points.flatMap(point => {
      if (known(file.source, file.path, point.line + 1)) return [];
      const ends = [point, point.yes, point.no].flatMap(part => part ? [part] : []);
      const linked = reached.flatMap(row => row.defines && row.line < point.line && point.end <= row.end ? [{ row, link: row.key.link * 1.5 }] :
        ends.some(part => part.line <= row.line && row.line <= part.end) ? [{ row, link: row.key.link }] : [])
        .sort((a, b) => b.link - a.link);
      const distinct = [...new Map(linked.toReversed().map(entry => [entry.row.key.key, entry])).values()].sort((a, b) => b.link - a.link);
      if (!distinct.length) return [];
      const link = distinct.slice(0, 3).reduce((sum, entry, i) => sum + entry.link / (i + 1), 0);
      const relevance = scope ? distinct.map(({ row }) => 4 * row.key.strength * row.key.weight)
        .sort((a, b) => b - a).slice(0, 3).reduce((sum, value, i) => sum + value / (i + 1), 0) : link;
      return [{ point, key: distinct[0]!.row, link, relevance, base: point.score,
        named: distinct.some(entry => entry.row.key.strength >= nameStrength) }];
    });
    for (const row of reached) if (row.defines && !candidates.some(entry => row.line <= entry.point.line && entry.point.line <= row.end)) {
      const effect = effectAt(lines, row.line, row.end);
      if (effect) candidates.push({ point: effect, key: row, link: row.key.link * 1.5,
        relevance: 6 * row.key.strength * row.key.weight, base: 20, named: row.key.strength >= nameStrength });
    }
    for (const { point, key, link, relevance, base, named } of candidates) {
      // In a known changed range, frequency orders candidates but does not erase a substantive distinction.
      if ((scope ? relevance : link) < (named ? minimumLink : 2 * minimumLink)) continue;
      const conditional = 'condition' in point;
      // Any row of a table that holds the name passes for a condition. Beside the matching one, only a row that denies or limits says more.
      if (mapped && tableRow(lines[point.line]!) && (mapped.row.lines.includes(point.line) || !contrast.test(lines[point.line]!))) continue;
      const basis = canonicalDigest(['use-check:counterpart/1', file.source, file.path, conditional ? flat(point.condition) : flat(point.text),
        conditional && wordingOf(point.yes), conditional && wordingOf(point.no)]);
      const count = seen.get(basis) ?? 0;
      seen.set(basis, count + 1);
      const id = count ? canonicalDigest([basis, count]) : basis;
      if (raised.has(id)) continue;
      // A shared name alone leaves the prose's relationship to the old action open.
      if (statementKeys && 'kind' in point && point.kind === 'clause' && !setsCondition(point.condition) &&
          !lineKeys(point.condition).some(({ key }) => statementKeys.has(key))) {
        sameNameProse.total++;
        if (sameNameProse.sites.length < 3) sameNameProse.sites.push({
          source: file.source, path: file.path, lines: `${point.line + 1}-${point.end + 1}`,
        });
        continue;
      }
      if (conditional) conditions.set(id, point);
      const sites = [at(point, conditional ? '尚未取材的条件' : '尚未取材的动作'), ...conditional ? [
        ...[...placesOf(point.yes, '条件成立时'), ...placesOf(point.no, '条件不成立时')].filter(({ part }) => part.line !== point.line)
          .map(({ part, role }) => at(part, role))] : []];
      const question = askUnread(point, file.path, key.key.name, key.defines, earlier && (earlier.scope ? '本次新增或改动' : '尚未核对'));
      // Name the earlier statement that shares most with this very place, not with the file as a whole.
      const near = new Set(lines.slice(point.line, point.end + 1).flatMap(line => lineKeys(line)).map(found => found.key).concat(key.key.key));
      const about = earlier && related.map(draft => ({ text: draft.text,
        link: lineKeys(draft.text.slice(0, 4000)).reduce((sum, found) => sum + (near.has(found.key) ? found.strength : 0), 0) }))
        .sort((a, b) => b.link - a.link)[0]?.text;
      ranked.push({ score: base + link * key.key.order * 10, ...conditional ? { decides: sites[0]!.original } : {}, sparse: key.key.sparse, path: file.source + '\0' + file.path, about, item: {
        id, kind: 'source', basis: 'source', observation: 'present', support: 'computed', coverage: 'limited',
        summary: question, refs: [original.ref], position: withoutText(sites[0]!),
        probe: { reason: unreadCounterpart, distinction: question, sites: sites.map(withoutText),
          limitations: ['两处共用一个名称、代码或用语，尚未证明实际接通。请按调用、装配或适用范围核实。'] },
        after: { excerpts: sites.map(({ role, original }) => ({ role, original })), shared: key.key.name,
          ...key.key.from ? { from: `${key.key.from.own.path}:${key.key.from.line}` } : {} },
      } });
    }
    if (mapped) {
      const { row: { from, rows, lines: all, held, claimed }, id } = mapped;
      const [first] = rows as [Mapped['rows'][number]];
      const sites = [at({ line: first.line, end: first.line }, mappedRole),
        ...first.header === undefined ? [] : [at({ line: first.header, end: first.header }, first.titled === 'marked' ? '表头' : '首行，看作表头')],
        ...rows.slice(1).map(row => at({ line: row.line, end: row.line }, '另一处相符的行'))];
      const placed = (own: number, line: number) => `${own === from.own ? '' : acting[own]!.path + ' '}第${acting[own]!.line + line}行`;
      // Several values of one name lead to a row each. Every row says which of them it holds.
      const shared = [...new Set(rows.flatMap(row => row.values))].map(value => {
        const origin = held.find(row => row.value === value), claim = claimed.find(row => row.value === value);
        return value + (origin ? `（${origin.name}，${placed(origin.from.own, origin.from.line)}）` :
          claim ? `（现稿的说法，字面在${placed(from.own, claim.line)}）` : '');
      }).join('、');
      const claim = claimed.find(({ value }) => first.values.includes(value));
      const question = askMapped(first, file.path, all.length, claim && { place: placed(from.own, from.line), value: claim.value });
      // The row stands beside what else this original says, so neither hides the other.
      ranked.push({ score: 40 + Math.max(file.total, file.near) * 10, row: first.values, sparse: file.sparse, path: file.source + '\0' + file.path + '\0', item: {
        id, kind: 'source', basis: 'source', observation: 'present', support: 'computed', coverage: 'limited',
        summary: question, refs: [original.ref], position: withoutText(sites[0]!),
        probe: { reason: unreadCounterpart, distinction: question, sites: sites.map(withoutText),
          limitations: ['只核到两处写有相同的值。这张表是否启用、适用哪个版本、由谁按它处理，请按装配和调用核实。',
            ...held.length ? ['有的值先存进了一个名称。按排布读到它最近一次写成什么，运行时的改动没有核。'] : [],
            ...claimed.length ? ['有的值只由现稿放在一起，没有看到原件把它们一并传出。先核中间的传递，对不上就改稿。'] : [],
            ...all.length > rows.length ? [`另有 ${all.length - rows.length} 行也相符，未列出。`] : [],
            ...tabled.length > 1 ? [`现稿引用的另外 ${tabled.length - 1} 处在这张表里也有相符的行，核完这一处后再列。`] : []] },
        after: { excerpts: sites.map(({ role, original }) => ({ role, original })), shared,
          row: first.cells.map(({ column, value }) => column ? `${column}：${value}` : value).join('；'),
          from: `${acting[from.own]!.path}:${acting[from.own]!.line + from.line}` },
      } });
    }
  }
  const order = (a: typeof ranked[number], b: typeof ranked[number]) => Number(b.sparse) - Number(a.sparse) || b.score - a.score || (a.item.id < b.item.id ? -1 : 1);
  ranked.sort(order);
  // One place per original keeps a second direction visible.
  const placed = [...new Map(ranked.toReversed().map(row => [row.path, row])).values()].sort(order);
  // What a condition does with the same values says more than a row that lists them.
  for (const listed of placed.filter(({ row }) => row)) {
    const from = placed.indexOf(listed), to = placed.findIndex(({ decides }) => decides && listed.row!.every(value => decides.includes(value)));
    if (to > from) placed.splice(to, 0, ...placed.splice(from, 1));
  }
  // A second original that lists the same values, such as the log of another day, only takes a place nothing else needs.
  const again = new Set(placed.filter((row, index) => row.row && placed.slice(0, index).some(former => former.row?.join('\0') === row.row!.join('\0'))));
  const ordered = [...placed.filter(row => !again.has(row)), ...again];
  const chosen = ordered.slice(0, limit);
  const representatives = new Set(placed);
  const pending = scope ? [...ordered.slice(limit), ...ranked.filter(row => !representatives.has(row))]
    .map(({ item }) => ({ id: item.id, probe: item.probe! })) : [];
  return { items: chosen.map(row => row.item), drafts: new Map(chosen.flatMap(row => row.about ? [[row.item.id, row.about] as const] : [])),
    crowded, limited: unavailable || !!earlier?.limited || !!scope && next.size > 0 || files.size > fileLimit, points: conditions, pending,
    sameNameProse: sameNameProse.total ? sameNameProse : undefined };
}

type Place = { source: number; path: string; lines: number[] };
function merged(rows: readonly Place[]): Place[] {
  return [...Map.groupBy(rows, row => row.source + '\0' + row.path).values()].map(same =>
    ({ ...same[0]!, lines: [...new Set(same.flatMap(row => row.lines))].sort((a, b) => a - b) }));
}

function definesName({ own, line }: { own: Own; line: number }, name: string) {
  const at = line - own.line;
  return !/[."'`]/u.test(name) && definition.test(own.lines[at] ?? '') && reach(own.lines, at, name).defines;
}

function askMapped({ line, cells, values }: Mapped['rows'][number], path: string, count: number, claim?: { place: string; value: string }) {
  const place = `${bytes(path) <= 56 ? path : path.slice(path.lastIndexOf('/') + 1)} 第${line + 1}行（尚未取材）`;
  const pair = `同写「${values.slice(0, 2).join('」「')}」`;
  const other = cells.find(({ value }) => !values.includes(value));
  const more = count > 1 ? `，另有 ${count - 1} 行也相符` : '';
  const ask = claim ? `。现稿把两个值连在一起，引用原件${claim.place}的调用没有写明「${claim.value}」。它是怎样传到的？` : '。它和现稿说的是同一件事吗？';
  return [place + pair + (other ? `，${other.column || '另一栏'}是「${other.value}」` : '') + more, place + pair + more, place + '与现稿引用的调用有两个值相同']
    .map(text => text + ask).find(text => bytes(text) <= questionBytes) ?? '尚未取材的表里有一行与现稿引用的调用两个值相同' + ask;
}

function askUnread(point: Distinction | Outcome, path: string, name: string, defines: boolean, label = '尚未取材') {
  const place = `${bytes(path) <= 56 ? path : path.slice(path.lastIndexOf('/') + 1)} 第${point.line + 1}行（${label}）`;
  const shared = `${defines ? '处理' : '也用到'}「${name}」`;
  const ask = (label === '尚未取材' ? '现稿的' : '已有') + '结论在这种情况下仍成立吗？';
  const yes = 'condition' in point ? quoted(point.yes, 1) : quoted(point, 1);
  const no = 'condition' in point ? quoted(point.no, 1) : '';
  const effect = !('condition' in point) ? yes.startsWith('「') ? `会${yes}` : '会执行这里的动作' : point.kind === 'clause' ? '另有限定' :
    yes && no ? `成立时是${yes}，不成立时是${no}` : yes ? `满足条件时是${yes}` : no ? `条件不成立时是${no}` : '结果还受这里的条件影响';
  return [place + shared + '，' + effect, place + shared + '，结果还受这里影响', place + effect, place + '也会影响结果'].map(text => text + '。' + ask)
    .find(text => bytes(text) <= questionBytes) ?? label + '的原件里还有条件会改变结果。' + ask;
}
