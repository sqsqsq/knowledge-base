import { distinctions, missing, openDistinctions, resultOf, type Distinction, type Draft, type Outcome, type RankedDistinction, type Ranking, type Sentence } from '../../knowledge/reconstruction/source-distinctions.mjs';
import { lineSpan } from '../../knowledge/reconstruction/source-windows.mjs';
import type { UseCheckItem, UseCheckPosition, UseCheckProbeSite } from '../../ports/use-check.mjs';
import { canonicalDigest, digest } from '../../shared/values.mjs';
import type { UseCheckSourceReference } from './use-check-sources.mjs';

export const citedCondition = 'cited-condition';

type Input = {
  drafts: readonly Draft[];
  /** Originals this author has read, in the current authorized version. */
  originals: readonly UseCheckSourceReference[];
  read(source: UseCheckSourceReference): string | undefined;
  raised: ReadonlySet<string>;
};
/** `drafts`: the whole text a question is about. `said`: the sentence of it that speaks of the place. */
type Found = { items: UseCheckItem[]; crossed: Set<string>; settled: Set<string>; drafts: Map<string, string>; said: Map<string, string>; readings: Reading[] };
export type Reading = { source: string; path: string; line: number; lines: string[]; cited: boolean; said?: readonly Sentence[] };
type Segment = { line: number; lines: string[]; refs: { line: number; end: number; ref: string }[] };

const itemLimit = 3;
// Files with something left to ask, and how far to look past files that have been fully answered.
const fileLimit = 8;
const checkLimit = 32;
const readBytes = 1024 * 1024;
export const minimumScore = 40;
const questionBytes = 216;
const bytes = (text: string) => Buffer.byteLength(text);
export const flat = (text: string) => text.replace(/\s+/gu, ' ').trim();
export const isProse = (path: string) => /\.(?:md|markdown|txt|rst|adoc|html?)$/iu.test(path);
const fileKey = ({ source, path, version }: UseCheckPosition) => source + '\0' + path + '\0' + version;

/** Merges overlapping readings of one file. Lines the author has not read stay absent. */
function segments(readings: readonly { reference: UseCheckSourceReference; content: string }[]) {
  const rows = readings.map(({ reference, content }) => ({ ref: reference.ref, line: lineSpan(reference.position.lines)?.line ?? 1,
    lines: content.split(/\r?\n/) })).sort((a, b) => a.line - b.line || b.lines.length - a.lines.length);
  const result: Segment[] = [];
  for (const row of rows) {
    const prior = result.at(-1);
    const end = prior ? prior.line + prior.lines.length : 0;
    const refs = { line: row.line, end: row.line + row.lines.length - 1, ref: row.ref };
    if (!prior || row.line > end) result.push({ line: row.line, lines: [...row.lines], refs: [refs] });
    else { prior.lines.push(...row.lines.slice(end - row.line)); prior.refs.push(refs); }
  }
  return result;
}

const say = (outcome: Outcome | undefined, first: number, maximum = 60) => {
  if (outcome?.nested) return `第${first + outcome.line}行起的进一步处理`;
  const text = outcome && flat(outcome.text).replace(/;$/u, '');
  return !outcome || !text ? '' : bytes(text) <= maximum ? `「${text}」` : `第${first + outcome.line}行的结果`;
};
/** What a side comes to. A value that is only kept there is followed to the place that uses it. */
export const quoted = (outcome: Outcome | undefined, first: number, maximum = 60) => say(resultOf(outcome) ?? outcome, first, maximum);

/** The places a side consists of: what it does first and, for a kept value, what comes of it. */
export const placesOf = (side: Outcome | undefined, role: string) => {
  const result = resultOf(side);
  return [...side ? [{ part: side, role }] : [], ...result ? [{ part: result, role: role + '的结果' }] : []];
};
/** Text that tells two versions of a side apart. */
export const wordingOf = (side: Outcome | undefined) => side && placesOf(side, '').map(({ part }) => flat(part.text)).join('\n');

/** Writing the kept values does not settle what comes of them, so that remainder is a question of its own. */
export const resultId = (id: string) => canonicalDigest(['use-check:result/1', id]);

/** Tying the condition to another result is again a question of its own, for each result it can end up with. */
export const crossedId = (id: string, side: 'yes' | 'no') => canonicalDigest(['use-check:crossed/1', id, side]);
/** Which question about a condition is open, and which ones its sentences have settled. */
export const identified = (id: string, point?: Pick<RankedDistinction, 'pending' | 'crossed'>) => ({
  id: !point ? undefined : point.crossed ? crossedId(id, point.crossed.side) : point.pending ? resultId(id) : id,
  settled: [...!point || point.crossed || point.pending ? [id] : [], ...!point || point.crossed ? [resultId(id)] : [],
    ...(['yes', 'no'] as const).filter(side => side !== point?.crossed?.side).map(side => crossedId(id, side))] });

/** A sentence that still reads the way an earlier question named leaves that question open, even where nothing else shows it. */
export function stillCrossed({ open, covered, reads }: Ranking, ids: Map<Distinction, string>, asked: (id: string) => boolean) {
  const kept: Distinction[] = [];
  const again: RankedDistinction[] = [];
  for (const point of covered) {
    const id = ids.get(point)!;
    // A right sentence next to it does not take the wrong one back, and neither does one that cannot be read.
    const sides = (['no', 'yes'] as const).filter(side => asked(crossedId(id, side)));
    const [crossed] = sides.flatMap(side => reads(point, side) ?? []);
    if (!crossed) { kept.push(point); continue; }
    const row: RankedDistinction = { ...point, state: 'partial', crossed, score: 100 };
    ids.set(row, id);
    again.push(row);
  }
  return { open: [...again, ...open], covered: kept };
}

/** One identity for a condition with its results, wherever it comes up. */
export const conditionId = (source: string, path: string, point: Distinction, count = 0) => {
  const basis = canonicalDigest(['use-check:condition/1', source, path, point.kind, flat(point.condition), wordingOf(point.yes), wordingOf(point.no)]);
  return count ? canonicalDigest([basis, count]) : basis;
};

/** A question about both sides. It never says that the sentence is wrong. */
export function askAbout(point: RankedDistinction, first: number, absent: readonly string[] = []) {
  const place = `第${first + point.line}行`;
  const results = [point.yes, point.no].map(side => quoted(side, first));
  // Two sides that end in the same words differ in the value they bring there.
  const [yes, no] = results[0] && results[0] === results[1] ? [say(point.yes, first), say(point.no, first)] : results as [string, string];
  const versions = () => {
    if (point.crossed) {
      const result = point.crossed.side === 'yes' ? yes : no;
      const now = point.crossed.was === undefined ? `稿句把这个条件接到了${result}` : `改写后，这个条件接到了${result}`;
      return [`${place}成立时是${yes}，不成立时是${no}。${now}。两种结果是否写反？`, `${place}成立与否各有结果。${now}。两种结果是否写反？`];
    }
    if (point.pending) {
      const { results, guarded } = point.pending;
      const written = `${place}的${guarded ? '条件和取值已见于稿句，' : '取值已见于稿句，条件按字面未见，'}`;
      return [`${written}随后的结果未见：${results.map(row => `第${first + row.line}行${say(row, first)}`).join('，')}。它会改变读者的理解吗？`,
        `${written}第${results.map(row => first + row.line).join('、')}行的结果未见。它会改变读者的理解吗？`];
    }
    if (point.kind === 'clause') return [...absent.length ? [`原文还写了「${absent.join('」「')}」，稿句未见。它会改变适用的对象、时点或例外吗？`] : [],
      `${place}这句未在稿句中见到对应说法。它会改变适用的对象、时点或例外吗？`];
    if (point.kind === 'selection') return [`${place}${point.drops ? '排除' : '只保留'}满足条件的对象。稿句写明哪些会被排除、后续用的是哪一个了吗？`];
    if (point.kind === 'fallback') return point.no ? [`${place}取不到前一个值时改用${no}。稿句覆盖这种情况了吗？`] :
      [`${place}遇到该异常会转去${yes}。稿句覆盖这种情况了吗？`];
    if (point.kind === 'exit') return [`${place}成立时到${yes}为止，后面的动作不再发生。稿句写明这个例外了吗？`];
    if (yes && yes === no) return [`${place}成立时直接得到${yes}，不再看后面的条件。稿句写明这个先后了吗？`];
    if (point.yes && point.no) return [
      `${place}成立时是${yes}，不成立时是${no}。稿句分别写明两种结果和各自条件了吗？`,
      `${place}成立与否走向第${first + point.yes.line}行和第${first + point.no.line}行两种结果。稿句分别写明各自条件了吗？`];
    return [`${place}决定是否发生${yes || no}。稿句写明这个条件了吗？`];
  };
  const kept = '已等价表达可保留。';
  const choices = versions();
  return choices.map(text => text + kept).find(text => bytes(text) <= questionBytes) ??
    choices.find(text => bytes(text) <= questionBytes) ?? `${place}的条件会改变结果。稿句写明各自条件了吗？`;
}

/** Selects conditions in the author's own originals that the current sentences do not visibly carry. */
export function citedDistinctions({ drafts, originals, read, raised }: Input): Found {
  const found: Found = { items: [], crossed: new Set(), settled: new Set(), drafts: new Map(), said: new Map(), readings: [] };
  const byRef = new Map(originals.map(original => [original.ref, original]));
  const cited = new Map<string, UseCheckSourceReference[]>();
  // The latest sentences come first, so a long investigation does not keep returning to its opening citations.
  for (const ref of new Set(drafts.toReversed().flatMap(draft => draft.refs))) {
    const original = byRef.get(ref);
    if (original) cited.set(fileKey(original.position), [...cited.get(fileKey(original.position)) ?? [], original]);
  }
  const files = Map.groupBy(originals, original => fileKey(original.position));
  const ranked: { score: number; item: UseCheckItem; draft(): string | undefined; said(): string | undefined }[] = [];
  let asking = 0;
  let left = readBytes;
  for (const [key, citations] of [...cited].slice(0, checkLimit)) {
    // A check runs inside every write. What does not fit waits for the next one.
    if (asking === fileLimit || left <= 0) break;
    const before = ranked.length;
    const readings = [...new Map([...citations, ...files.get(key) ?? []].map(row => [row.ref, row])).values()]
      .flatMap(reference => {
        const content = read(reference);
        left -= content?.length ?? 0;
        return content === undefined ? [] : [{ reference, content }];
      });
    const refs = new Set(citations.map(row => row.ref));
    const own = drafts.filter(draft => draft.refs.some(ref => refs.has(ref)));
    const spans = citations.map(({ position }) => lineSpan(position.lines));
    const cites = (line: number) => spans.some(span => !span || span.line <= line && line <= span.end);
    const { position } = citations[0]!;
    const prose = isProse(position.path);
    const seen = new Map<string, number>();
    const parts = segments(readings);
    const conditions = prose || parts.length < 2 ? [] : parts.map(part => ({ part, points: distinctions(part.lines) }));
    for (const segment of parts) {
      const sentences = own.map(({ text, was, refs: from }): Sentence => {
        const cited = from.flatMap(ref => { const row = refs.has(ref) && byRef.get(ref); return row ? [lineSpan(row.position.lines)] : []; });
        return { text, was, ...(cited.every(span => !!span) ? { lines: cited.map(span => ({ line: span.line - segment.line, end: span.end - segment.line })) } : {}) };
      });
      found.readings.push({ source: position.source, path: position.path, line: segment.line, lines: segment.lines, said: sentences,
        cited: spans.some(span => !span || span.line < segment.line + segment.lines.length && span.end >= segment.line) });
      const at = (line: number, end: number, role: string): UseCheckProbeSite & { original: string } => {
        const original = segment.lines.slice(line, end + 1).join('\n');
        return { ...position, lines: `${segment.line + line}-${segment.line + end}`, digest: digest(original), role, original };
      };
      const identify = (point: Distinction) => {
        const basis = conditionId(position.source, position.path, point);
        const count = seen.get(basis) ?? 0;
        seen.set(basis, count + 1);
        return conditionId(position.source, position.path, point, count);
      };
      const ranking = openDistinctions(segment.lines, sentences, prose, conditions.flatMap(({ part, points }) => part === segment ? [] : points.map(point => ({ ...point, line: part.line + point.line - segment.line }))));
      // Identities are assigned in source order before ranking, so equal conditions stay apart.
      const ids = new Map([...ranking.covered, ...ranking.open].sort((a, b) => a.line - b.line).map(point => [point as Distinction, identify(point)]));
      const { open, covered } = stillCrossed(ranking, ids, id => raised.has(id));
      for (const point of covered) for (const id of identified(ids.get(point)!).settled) found.settled.add(id);
      for (const point of open) {
        // What is written by now is settled. Losing it again makes it a new question.
        const { id, settled } = identified(ids.get(point)!, point) as { id: string; settled: string[] };
        for (const row of settled) found.settled.add(row);
        const inCitation = cites(segment.line + point.line);
        const score = point.score - (inCitation ? 0 : 15);
        if (score < minimumScore || raised.has(id)) continue;
        if (point.crossed) found.crossed.add(id);
        const sides = [...placesOf(point.yes, '条件成立时'), ...placesOf(point.no, '条件不成立时')];
        const sites = [at(point.line, point.end, '条件'),
          ...sides.filter(({ part }) => part.line !== point.line).map(({ part, role }) => at(part.line, part.end, role))];
        const question = askAbout(point, segment.line, point.state === 'partial' && prose ?
          missing(point.condition, own.map(draft => draft.text).join('\n')) : []);
        ranked.push({ score, draft: () => own[ranking.owner(point) ?? -1]?.text, said: () => ranking.said(point), item: {
          id, kind: 'source', basis: 'source', observation: 'present', support: 'computed', coverage: 'limited',
          // The reading that holds each place, when several readings of one file were joined.
          summary: question, refs: [...new Set([point, ...sides.map(row => row.part)].flatMap(part =>
            segment.refs.find(row => row.line <= segment.line + part.line && segment.line + part.line <= row.end)?.ref ?? []))], position: withoutText(sites[0]!),
          probe: { reason: citedCondition, distinction: question, sites: sites.map(withoutText),
            limitations: ['按已读原文的条件和排布提取，与当前稿句只作字面对照。同义表达、运行时取值和实际接通由作者核对。'] },
          after: { excerpts: sites.map(({ role, original }) => ({ role, original })) },
        } });
      }
    }
    if (ranked.length > before) asking++;
  }
  // With its last citation gone, nothing ties a condition to the other result any more. Tying it there again is a new question.
  for (const [key, own] of raised.size ? [...files].filter(([key]) => !cited.has(key)).slice(0, checkLimit) : []) {
    const { position } = own[0]!;
    if (left <= 0) break;
    if (isProse(position.path)) continue;
    const seen = new Map<string, number>();
    const readings = own.flatMap(reference => { const content = read(reference); left -= content?.length ?? 0; return content === undefined ? [] : [{ reference, content }]; });
    for (const point of segments(readings).flatMap(part => distinctions(part.lines))) {
      const basis = conditionId(position.source, position.path, point);
      const count = seen.get(basis) ?? 0;
      seen.set(basis, count + 1);
      const id = conditionId(position.source, position.path, point, count);
      for (const side of ['yes', 'no'] as const) if (raised.has(crossedId(id, side))) found.settled.add(crossedId(id, side));
    }
  }
  ranked.sort((a, b) => b.score - a.score || (a.item.id < b.item.id ? -1 : 1));
  for (const { item, draft, said } of ranked.slice(0, itemLimit)) {
    found.items.push(item);
    const [text, sentence] = [draft(), said()];
    if (text !== undefined) found.drafts.set(item.id, text);
    if (sentence !== undefined) found.said.set(item.id, sentence);
  }
  return found;
}

export function withoutText({ original: _original, ...site }: UseCheckProbeSite & { original: string }): UseCheckProbeSite {
  return site;
}
