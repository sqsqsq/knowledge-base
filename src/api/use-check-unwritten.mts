// What an author is about to hand over without having written it: conditions in the cited originals that no sentence
// visibly carries, and related originals that no sentence cites. A write loop can drop every single hint along the way,
// so this short list stands where the author decides whether the draft is done. It never says that a sentence is wrong.

import { localReading } from '../app/production/item.mjs';
import { indexSourceKeys, mappedRole, unreadCounterparts } from '../app/production/use-check-counterparts.mjs';
import { domainStanding } from '../app/production/tasks.mjs';
import { conditionId, flat, identified, isProse, minimumScore, stillCrossed, type Reading } from '../app/production/use-check-distinctions.mjs';
import { excerpt } from '../knowledge/reconstruction/evidence.mjs';
import { evidenceSource, storedEvidence } from '../knowledge/reconstruction/merge.mjs';
import type { EvidenceLocation } from '../knowledge/reconstruction/model.mjs';
import type { Lifted } from '../knowledge/reconstruction/revised-sentences.mjs';
import { maximumLines, missing, openDistinctions, resultOf, type Distinction, type Draft, type Outcome, type RankedDistinction, type Sentence } from '../knowledge/reconstruction/source-distinctions.mjs';
import { lineSpan } from '../knowledge/reconstruction/source-windows.mjs';
import { object } from '../knowledge/model/semantics.mjs';
import { sourceSnapshot } from '../ports/source.mjs';
import type { UseCheckListing } from '../ports/use-check.mjs';
import { canonicalDigest, digest, Problem } from '../shared/values.mjs';
import type { AuthorCheckFrame } from './use-check-frame.mjs';
import { domainLeads, type DomainLead } from './use-check-domain.mjs';
import { unlinked } from './use-check-unlinked.mjs';

/** `at` can be copied into a basis line. A text that does not fit is left out whole, never cut. */
export type OpenPlace = { at: string; text?: string; when?: string; then?: string; else?: string; absent?: string[]; shared?: string; long?: true;
  /** The one sentence that speaks of this place now. `crossed`: it ties the condition to the other result. */
  said?: string; crossed?: true };
/** A restriction of formal knowledge that its replacement no longer makes, and the clause that still speaks of the same matter. */
export type RevisedPlace = { was?: string; now?: string; long?: true };
/** An earlier question that a revision answered, or an unchanged neighbour. `now` is what a reader of the task's own question gets. */
export type RereadPlace = OpenPlace & { now?: string; unread?: true; beside?: true };
/** `unchecked` counts cited originals this comparison did not get to. */
export type Unwritten = { note: string; conditions?: OpenPlace[]; uncited?: OpenPlace[]; unlinked?: UnlinkedPlace[]; unchecked?: number;
  stated?: DomainPlace[]; doubts?: DomainPlace[]; revised?: RevisedPlace[]; reread?: RereadPlace[] };
/** `stated`: the original says it and nothing here judges it yet. `doubts`: the original also says this about what `about` judged. */
export type DomainPlace = Omit<DomainLead, 'id' | 'place' | 'text'> & { at: string; text?: string; long?: true };
/** Reading `from` does not bring what `to` says. `at` is where `from` names it. */
export type UnlinkedPlace = { from: string; to: string; at?: string; text?: string; missing?: string; long?: true };
type Found = { shown?: Unwritten; listing?: UseCheckListing; current(): boolean };

const purpose = '交付前对照：conditions 是已引用原件里会改变结果、按字面未见于现稿的位置，uncited 是相关但没有结论引用的原件。补上会改变读者结论的，已用业务说法写明或无关的可略过，不必为对上字面补代码原文。';
const apartPurpose = 'unlinked 中，from 的正文提到 to，只问 from 的读者却读不到 missing。原件说明 from 使用 to 时，用 target 指向 from 另写一段，依据之后加一行“用到 <to>”。只是对照、旧版或划清边界时写“参照 <to>”或不写，不要写成用到。归属写错就订正，无关可略过。';
const kindPurpose = 'to 只是 from 的一种或一例时，它们不是使用关系，用 domain 登记分类。';
const statedPurpose = 'stated 是原件明说的称呼、分类或承接，核对后用 domain 登记，仅是页面归类或随口说法可略过。';
const doubtPurpose = 'doubts 是原件在别处对同一称呼或两端的说法，判断 about 没有引用它。它若改变含义或范围，请用 domain-action 更正或撤回那条判断，不冲突可略过。';
const apartLimit = 3;
// Hosts often keep only the end of a long reply, so the whole list has to fit there.
const conditionLimit = 18;
const listBytes = 3600;
const perFile = 2;
const uncitedLimit = 6;
const fileBytes = 512 * 1024;
const readBytes = 2 * 1024 * 1024;
const readTime = 3000;
const textBytes = 180;
const tests = /(?:^|\/)(?:tests?|__tests__|specs?|fixtures)\/|[._-](?:test|spec)\.\w+$/iu;

const crossedPurpose = '带 crossed 的条目，词都在，但稿句（见 said，过长时不附）把条件接到了另一种结果，核对是否写反。';
const revisedPurpose = 'revised 的 was 是正式知识里被换掉的限制，现稿没有哪一句再作这个限制，now 却仍在说同一件事。新依据确实改变了原来那类对象、动作或时点就保留现稿，没有依据就把原限制写回。';
const rereadPurpose = 'reread 是提示后改过的位置，now 是按原任务提问实际读到的句子，beside 是同一原件里没有被提示过的一处。对照原件看结果是否接对，邻处是否仍成立。带 unread 的句子按原题没有读到，可核它写在哪个对象下。';
const revisedLimit = 3;

/** A place counts as listed until a later draft wrote it. Losing it again makes it new. Listings of `draft` itself do not count. */
export function listedPlaces(listings: readonly UseCheckListing[], draft?: string) {
  const ever = new Set<string>();
  // Read again once after each time it came up.
  const reread = new Set<string>();
  const listed = new Set<string>();
  for (const row of listings) {
    for (const id of [...row.asked ?? [], ...row.ids ?? []]) { ever.add(id); reread.delete(id); }
    if (row.draft !== draft) for (const id of row.reread ?? []) reread.add(id);
    for (const id of row.settled ?? []) listed.delete(id);
    if (row.draft !== draft) for (const id of row.ids ?? []) listed.add(id);
  }
  return { ever, listed, reread };
}

/** `write` is set where the command itself writes. Looking at a draft neither extends the lookup nor records anything. */
export function unwritten(frame: AuthorCheckFrame, drafts: readonly Draft[], write: boolean,
    restrictions: { found: readonly (Lifted & { id: string })[]; settled: readonly string[] } = { found: [], settled: [] }, asked: () => string | undefined = () => undefined): Found | undefined {
  const { context, official, rows, first: { task } } = frame;
  if (!drafts.length || !frame.access.original || frame.disclosure || frame.access.items) return;
  const standing = domainStanding(context, task);
  const sentences = drafts.map(({ text, refs }) => [text, refs]);
  const draft = canonicalDigest(standing?.statements.length ? [sentences, standing.statements] : sentences);
  const { ever, listed, reread } = listedPlaces(frame.store.listings(frame.binding), draft);
  const sources = new Map(task.sources.map(source => [source.id, source]));
  const places = new Map<string, { source: string; path: string; lines?: string }>();
  for (const row of [...rows.flatMap(row => row.observations), ...localReading([...rows]).locations, ...frame.contents.evidence.values()]) {
    if (row.version && row.digest) places.set(row.id, row);
  }
  const key = (source: string, path: string) => source + '\0' + path;
  const cited = new Map<string, { source: string; path: string; written: Sentence[] }>();
  // The latest sentences come first.
  for (const { text, was, refs } of drafts.toReversed()) {
    for (const [name, own] of Map.groupBy(new Set(refs.flatMap(ref => places.get(ref) ?? [])), place => key(place.source, place.path))) {
      const file = cited.get(name) ?? { source: own[0]!.source, path: own[0]!.path, written: [] };
      const spans = own.map(place => lineSpan(place.lines));
      if (!file.written.some(row => row.text === text)) file.written.push({ text, was,
        ...(spans.every(span => !!span) ? { lines: spans.map(({ line, end }) => ({ line: line - 1, end: end - 1 })) } : {}) });
      cited.set(name, file);
    }
  }
  // Formal evidence names no path. A reading registered here or by the predecessor tells which original it was. Otherwise a
  // version that belongs to one file does. While that wording stands, the formal sentences count as written.
  const proofs = new Map(official.flatMap(({ record }) => record.type === 'Evidence' && record.source && record.version ? [[record.id, record] as const] : []));
  const statements = frame.formalStatements();
  const registered = new Map<string, EvidenceLocation>(frame.predecessorEvidence(new Set(statements.flatMap(row => row.refs))));
  for (const row of rows.flatMap(row => row.observations)) if (!row.query && row.version && row.digest) registered.set(storedEvidence(row).id, row);
  const shared = new Set(task.sources.filter(source => source.commit || source.managed).map(source => evidenceSource(source.id)));
  const formal = new Map<string, { text: string; place?: EvidenceLocation }[]>();
  let unplaced = false;
  for (const { text, refs } of statements) for (const ref of refs) {
    const place = registered.get(ref);
    const proof = proofs.get(ref);
    if (!place && (!proof || shared.has(proof.source!))) { unplaced ||= !!proof; continue; }
    const file = place ? key(place.source, place.path) : key(proof!.source!, proof!.version!);
    formal.set(file, [...formal.get(file) ?? [], { text, place }]);
  }
  const same = ({ lines, digest: expected }: EvidenceLocation, content: string) => {
    try { return digest(excerpt(content, lines)) === expected; } catch { return false; }
  };
  const formalTexts = (source: string, path: string, { version, content }: { version: string; content: string }) => [...new Set([
    ...formal.get(key(evidenceSource(source), version)) ?? [],
    ...(formal.get(key(source, path)) ?? []).filter(({ place }) => same(place!, content))].map(row => row.text))];
  const until = performance.now() + readTime;
  let left = readBytes;
  const versions = new Map<string, string>();
  function open(id: string, path: string) {
    const source = sources.get(id);
    if (!source || source.selection && !source.selection.paths.includes(path)) return;
    try {
      const { observation, content } = context.io.sources.read(task.task, source, path);
      return content === undefined || !observation.version ? undefined : { content, version: observation.version, snapshot: sourceSnapshot(source) };
    } catch (error) {
      if (!(error instanceof Problem)) throw error;
      return;
    }
  }
  function read(id: string, path: string) {
    if (left <= 0 || performance.now() > until) return;
    const original = open(id, path);
    const size = original ? Buffer.byteLength(original.content) : 0;
    if (!original || size > Math.min(fileBytes, left)) return;
    left -= size;
    versions.set(key(id, path), original.version);
    return original;
  }
  const at = (source: string, path: string, line: number, end: number) =>
    `${sources.size > 1 ? `source(${source})/` : ''}${path}#L${line}-L${end}`;

  const own: Reading[] = [];
  const found: { id: string; score: number; file: string; prose: boolean; place: OpenPlace; said?(): string | undefined }[] = [];
  const answered: { ids: string[]; places(): RereadPlace[] }[] = [];
  const settled: string[] = [];
  let cut = 0;
  for (const [file, { source, path, written }] of cited) {
    const original = read(source, path);
    if (!original) continue;
    const sentences: Sentence[] = [...written, ...formalTexts(source, path, original).map(text => ({ text, formal: true as const }))];
    const texts = sentences.map(row => row.text);
    const lines = original.content.split(/\r?\n/u);
    if (lines.length > maximumLines) cut++;
    const prose = isProse(path);
    own.push({ source, path, line: 1, lines, cited: true, said: written });
    const ranking = openDistinctions(lines, sentences, prose);
    const seen = new Map<string, number>();
    // Identities are assigned in source order before ranking, so equal conditions stay apart.
    const ids = new Map([...ranking.covered, ...ranking.open].sort((a, b) => a.line - b.line).map(point => {
      const basis = conditionId(source, path, point);
      const count = seen.get(basis) ?? 0;
      seen.set(basis, count + 1);
      return [point as Distinction, conditionId(source, path, point, count)];
    }));
    const { open, covered } = stillCrossed(ranking, ids, id => ever.has(id));
    const place = (point: Distinction) => describe(point, texts, at(source, path, point.line + 1, point.end + 1));
    const said = (point: Distinction) => flat(ranking.said(point) ?? '') || undefined;
    const raised = (point: Distinction) => identified(ids.get(point)!).settled.filter(id => ever.has(id));
    for (const point of covered) {
      if (!raised(point).length) continue;
      settled.push(...raised(point));
      if (write && raised(point).some(id => !reread.has(id))) answered.push({ ids: raised(point), places() {
        const beside = covered.filter(other => !raised(other).length && other !== point)
          .sort((a, b) => Math.abs(a.line - point.line) - Math.abs(b.line - point.line)).slice(0, 4).find(said);
        return [{ ...place(point), now: said(point) }, ...beside ? [{ ...place(beside), now: said(beside), beside: true as const }] : []];
      } });
    }
    for (const point of open) {
      const { id, settled: done } = identified(ids.get(point)!, point) as { id: string; settled: string[] };
      settled.push(...done.filter(row => ever.has(row)));
      if (point.score < minimumScore || listed.has(id)) continue;
      found.push({ id, score: point.score, file, prose, said: () => said(point), place: { ...place(point),
        ...(point.crossed ? { ...fitted({ said: said(point) ?? flat(texts[point.crossed.by]!) }), crossed: true as const } : {}) } });
    }
  }
  const unchecked = cited.size - own.length + cut;
  const ranked = found.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1));
  let size = 0;
  const chosen = pick(ranked, Math.min(conditionLimit, 3 * drafts.length))
    .filter((row, index) => (size += Buffer.byteLength(JSON.stringify(row.place))) <= listBytes || !index);
  // What did not fit takes no room from the sentences below.
  size = chosen.reduce((sum, row) => sum + Buffer.byteLength(JSON.stringify(row.place)), 0);

  // The sentence as it stands makes a condition easier to judge. It takes only what room the list has left.
  for (const row of chosen) {
    const said = row.place.crossed ? undefined : row.said?.();
    const bytes = said ? Buffer.byteLength(JSON.stringify({ said })) : 0;
    if (!said || bytes > 2 * textBytes || size + bytes > listBytes) continue;
    size += bytes;
    row.place.said = said;
  }
  const revised = restrictions.found.filter(row => !listed.has(row.id)).slice(0, revisedLimit)
    .map(({ id, was, now }) => ({ id, place: fitted({ was, now }) as RevisedPlace }));
  const checked = answered.slice(0, 2);
  const heard = checked.length ? asked() : undefined;
  const again = checked.flatMap((row, index) => row.places().slice(0, index ? 1 : 2)).map(({ now, ...row }): RereadPlace => ({ ...row, ...(now ? fitted({ now }) : {}),
    ...(now && heard !== undefined && !heard.includes(now) ? { unread: true as const } : {}) }));

  const fileId = (source: string, path: string) => canonicalDigest(['use-check:uncited/1', source, path]);
  const others: { ids: string[]; weight: number; place: OpenPlace }[] = [];
  let crowded: string[] = [];
  const store = context.io.state.scan(task.workspace, task.task);
  if (write) indexSourceKeys(context.io.sources, store, task.sources);
  const cursor = store.keyCursor();
  if (cursor && (cursor.source || cursor.cursor)) {
    const { items, points, crowded: names } = unreadCounterparts({ own, drafts, store, sources: task.sources, raised: new Set(), limit: 2 * uncitedLimit,
      known: (source, path) => cited.has(key(source, path)) || !isProse(path) && tests.test(path) || listed.has(fileId(source, path)),
      open(source, path) {
        const original = read(source, path);
        return !original || formalTexts(source, path, original).length ? undefined : { content: original.content, ref: '', position: { source, path, snapshot: original.snapshot, version: original.version } };
      } });
    crowded = names;
    for (const { id, position, after } of items) {
      const span = position && lineSpan(position.lines);
      if (!position || !span || !object(after) || !Array.isArray(after.excerpts)) continue;
      const { source, path } = position;
      const [start] = after.excerpts as { role: string; original: string }[];
      const point = points.get(id);
      const place = at(source, path, span.line, span.end);
      const mapped = start!.role === mappedRole;
      const { when, then, else: other, text = when, long } = point ? describe(point, [], place) : { text: mapped ? String(after.row) : start!.original } as OpenPlace;
      others.push({ ids: [fileId(source, path), ...point ? [conditionId(source, path, point)] : []],
        // A whole clause or two results say more about an original than a handled exception. A bare step decides nothing.
        weight: mapped ? 2 : start!.role !== '尚未取材的条件' ? 0 : !then === !other ? 2 : 1,
        place: { ...fit({ at: place, shared: String(after.shared), text, then, else: other }), ...(long ? { long } : {}) } });
    }
  }
  const related = others.filter(row => row.weight).sort((a, b) => b.weight - a.weight).slice(0, Math.min(uncitedLimit, 1 + drafts.length));
  const { apart, related: joined, more: unasked } = unlinked(frame, listed, apartLimit, until);
  settled.push(...[...joined, ...restrictions.settled].filter(id => ever.has(id)));
  const domain = domainLeads(frame, standing, { listed, ever }, tests, write);
  settled.push(...domain.settled.filter(id => ever.has(id)));
  const ids = [...chosen.map(row => row.id), ...revised.map(row => row.id), ...related.flatMap(row => row.ids), ...apart.map(row => row.id), ...domain.stated.map(row => row.id), ...domain.doubts.map(row => row.id)];
  const partial = !cursor || cursor.source < task.sources.length;
  // A preparation must not pass for complete while the lookup is still being built. Looking again would not extend it.
  const pending = write && !!cursor && partial || crowded.length > 0 || unasked || domain.unread || domain.later > 0;
  if (!ids.length && !settled.length && !unchecked && !pending && !again.length) return;
  const more = ranked.length - chosen.length;
  const judged = ({ id: _, place, text, ...rest }: DomainLead): DomainPlace => ({ at: at(place.source, place.path, place.line, place.line), ...rest, ...fitted({ text }) });
  const note = [chosen.length || related.length || !apart.length && !domain.stated.length && !domain.doubts.length && !revised.length && !again.length ? purpose : '',
    chosen.some(row => row.place.crossed) ? crossedPurpose : '', revised.length ? revisedPurpose : '', again.length ? rereadPurpose : '', apart.length ? apartPurpose + (standing ? kindPurpose : '') : '',
    domain.stated.length ? statedPurpose : '', domain.doubts.length ? doubtPurpose : '',
    domain.unread && '还有提到这些名称的原件没有打开核对称呼和分类。' + (write ? '重新准备会接着查。' : ''),
    domain.later && `称呼和分类另有 ${domain.later} 处已找到未列，重新准备时接着列出。`,
    // There is no page to ask for. The rest comes up by itself, after what matters most has been settled.
    unasked && '对象间的对照没有做完，可能还有只提到名称、读不到对方条件的对象。',
    more && `另有 ${more} 处排序靠后，无需翻页，改稿后重新准备时接着列出。`,
    unchecked && `另有 ${unchecked} 份已引用原件因大小或用时限制没有对照完整，请自行核对。`,
    partial && `相关原件的反查尚未建完，uncited${standing ? '、stated、doubts' : ''} 可能不全。` + (write && cursor ? '重新准备会接着反查。' : ''),
    unplaced && found.length && '部分正式依据当前无法对应到具体原件，已写进正式知识的条件可能仍在列。',
    crowded.length && `稿句写到的 ${crowded.slice(0, 3).join('、')}${crowded.length > 3 ? ` 等 ${crowded.length} 个名称` : ''} 在多份原件中参与判断，未逐份反查。`].filter(Boolean).join('');
  return {
    shown: !ids.length && !unchecked && !pending && !again.length ? undefined : { note, ...(revised.length ? { revised: revised.map(row => row.place) } : {}),
      ...(again.length ? { reread: again } : {}), ...(chosen.length ? { conditions: chosen.map(row => row.place) } : {}),
      ...(related.length ? { uncited: related.map(row => row.place) } : {}), ...(apart.length ? { unlinked: apart.map(({ from, to, text, missing, at: place }): UnlinkedPlace => ({ from, to,
        ...(place ? { at: at(place.source, place.path, place.line, place.end) } : {}), ...fitted({ text, missing }) })) } : {}), ...(domain.stated.length ? { stated: domain.stated.map(judged) } : {}), ...(domain.doubts.length ? { doubts: domain.doubts.map(judged) } : {}), ...(unchecked ? { unchecked } : {}) },
    listing: ids.length || settled.length || checked.length ? { draft, ids, ...(settled.length ? { settled } : {}), ...(checked.length ? { reread: checked.flatMap(row => row.ids) } : {}) } : undefined,
    current: () => [...versions].every(([name, version]) => {
      const [source, path] = name.split('\0') as [string, string];
      return open(source, path)?.version === version;
    }),
  };
}

/** Spread over files and kinds first, so that one long original does not fill the list. */
function pick<T extends { file: string; prose: boolean }>(ranked: T[], limit: number) {
  const counts = new Map<string, number>();
  const spread = ranked.filter(({ file, prose }) => {
    const [files, clauses] = [counts.get(file) ?? 0, counts.get('') ?? 0];
    if (files >= perFile || prose && clauses >= limit / 4) return false;
    counts.set(file, files + 1);
    if (prose) counts.set('', clauses + 1);
    return true;
  }).slice(0, limit);
  const taken = new Set(spread);
  return [...spread, ...ranked.filter(row => !taken.has(row)).slice(0, limit - spread.length)];
}

function describe(point: Distinction & Partial<RankedDistinction>, texts: readonly string[], at: string): OpenPlace {
  if (point.kind === 'clause') {
    const absent = point.state === 'partial' ? missing(point.condition, texts.join('\n')).slice(0, 4) : [];
    return fit({ at, text: point.condition, ...(absent.length ? { absent } : {}) });
  }
  if (point.kind === 'selection') return fit({ at, when: point.condition, then: point.drops ? '排除满足条件的对象' : '只保留满足条件的对象' });
  const side = (outcome?: Outcome): string | undefined => {
    if (!outcome || outcome.nested) return outcome && `再看第${outcome.line + 1}行`;
    const result = resultOf(outcome);
    if (!result) return outcome.text;
    // The value alone would read as the result, so its place stays even when the wording does not fit.
    const whole = `${flat(outcome.text)} → 第${result.line + 1}行 ${flat(result.text)}`;
    return !result.nested && Buffer.byteLength(whole) <= textBytes ? whole : `${flat(outcome.text)} → 再看第${result.line + 1}行`;
  };
  // Where only a result is missing, what is written stays out.
  const open = (outcome?: Outcome) => {
    const result = resultOf(outcome);
    return !point.pending ? side(outcome) : result && point.pending.results.includes(result) ? `取值已见，未见第${result.line + 1}行 ${flat(result.text)}` : undefined;
  };
  return fit({ at, when: point.condition, then: open(point.yes), else: open(point.no) });
}

const fitted = (texts: Record<string, string>) => {
  const rows = Object.entries(texts).map(([name, text]) => [name, flat(text)] as const);
  const short = rows.filter(([, text]) => Buffer.byteLength(text) <= 2 * textBytes);
  return { ...Object.fromEntries(short), ...(short.length < rows.length ? { long: true as const } : {}) };
};

function fit(place: OpenPlace): OpenPlace {
  const result: OpenPlace = { at: place.at };
  for (const name of ['shared', 'text', 'when', 'then', 'else'] as const) {
    const text = place[name] && flat(place[name]);
    if (!text) continue;
    if (Buffer.byteLength(text) <= textBytes) result[name] = text;
    else result.long = true;
  }
  return place.absent ? { ...result, absent: place.absent } : result;
}
