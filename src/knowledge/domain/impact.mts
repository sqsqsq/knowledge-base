import type { RecordPage } from '../records.mjs';
import { findMember } from './check.mjs';
import { edgesOf, holds, reach } from './hierarchy.mjs';
import { exactRef, starts, type Evolution, type IsA, type Statement } from './statement.mjs';

/** What changes for others when one judgement does. A rule about a kind never extends to a new member by itself. */
export type Impact = {
  /** Members that come under, or drop out of, a kind or group. While another way in remains, none is lost. */
  gained?: string[]; lost?: string[];
  /** Rules about those kinds. Whether each one holds for the members that change is still to be decided. */
  rules?: string[];
  /** What still points at the content an earlier reference stood for. */
  users?: string[];
  /** That content is itself still in K, so readers would meet both. */
  still?: string[]; more?: true };

const limit = 20;
const list = (value: string | string[] | undefined) => [value ?? []].flat();

export function impactOf(changed: Statement, before: readonly Statement[], after: readonly Statement[], pages: ReadonlyMap<string, RecordPage>): Impact | undefined {
  const name = (id: string) => pages.get(id)?.name ?? id;
  const rulesOf = (ids: Iterable<string>) => { const about = new Set(ids); return [...pages.values()].filter(page => page.type === 'BusinessRule' &&
    [...list(page.controls), ...list(page.applies_to)].some(id => about.has(id))).map(page => page.name); };
  const shown = (rows: Record<string, Iterable<string>>): Impact | undefined => {
    let more = false;
    const kept = Object.entries(rows).flatMap(([key, value]) => {
      const all = [...new Set(value)].sort();
      more ||= all.length > limit;
      return all.length ? [[key, all.slice(0, limit)]] : [];
    });
    return kept.length ? { ...Object.fromEntries(kept), ...(more ? { more: true } : {}) } : undefined;
  };
  if (changed.kind === 'facet') {
    const holdsNow = (rows: readonly Statement[]) => rows.some(row => row.kind === 'facet' && row.state !== 'withdrawn' && row.space === changed.space && row.axis === changed.axis &&
      row.subject.id === changed.subject.id && row.group.id === changed.group.id);
    const group = changed.group.id, pair = name(changed.subject.id) + ' → ' + name(group);
    const [was, is] = [holdsNow(before), holdsNow(after)];
    return was === is ? undefined : shown({ [is ? 'gained' : 'lost']: [pair], rules: rulesOf([group]) });
  }
  if (changed.kind === 'evolution') return changed.state === 'withdrawn' ? undefined : shown({ users: usersOf(changed, after, pages),
    still: changed.sources.map(({ ref }) => exactRef.exec(ref)![2]!).filter(id => findMember(pages, id)) });
  if (changed.kind !== 'is_a') return;
  const [old, now] = [before, after].map(rows => edgesOf(rows.filter((row): row is IsA => row.kind === 'is_a' && row.state !== 'withdrawn'), changed.space, changed.axis));
  // Membership can only change where an edge starts or ends, and only below this child and above this parent.
  const span = [changed, ...before.filter(row => row.id === changed.id)].map(row => row.valid);
  const moments = [...new Set([...old!, ...now!].flatMap(edge => [starts(edge.valid)]).concat(span.map(starts)))].filter(at => span.some(row => holds(row, at))).slice(0, 32);
  const gained = new Set<string>(), lost = new Set<string>(), kinds = new Set<string>();
  for (const at of moments) {
    const below = new Set([changed.subject.id, ...[old!, now!].flatMap(edges => reach(edges, changed.subject.id, false, true, at).items.map(row => row.id))]);
    for (const member of [...below].slice(0, 200)) {
      const [was, is] = [old!, now!].map(edges => new Set(reach(edges, member, true, true, at).items.map(row => row.id)));
      for (const kind of is!) if (!was!.has(kind)) { gained.add(name(member) + ' → ' + name(kind)); kinds.add(kind); }
      for (const kind of was!) if (!is!.has(kind)) { lost.add(name(member) + ' → ' + name(kind)); kinds.add(kind); }
    }
  }
  // What one moment takes away another may still hold. Both are listed, since each has to be looked at.
  return shown({ gained, lost, rules: rulesOf(kinds) });
}

function usersOf(changed: Evolution, statements: readonly Statement[], pages: ReadonlyMap<string, RecordPage>) {
  const old = new Set(changed.sources.map(({ ref }) => exactRef.exec(ref)![2]!));
  const about = (id: string | undefined) => id !== undefined && [...old].some(member => id === member || id.startsWith(member + '/'));
  const pointing = [...pages.values()].filter(page => !old.has(page.id) && (page.links?.some(link => about(link.to)) || [...list(page.controls), ...list(page.applies_to)].some(about) ||
    page.claims?.some(clause => clause.depends_on?.some(id => about(id) || about(page.id + '/' + id))))).map(page => page.name);
  const judged = statements.filter(row => row.id !== changed.id && row.state !== 'withdrawn' && (row.kind === 'evolution' ? row.destinations.some(way => way.members.some(({ member }) => about(member))) :
    about(row.subject.definition) || about(row.subject.id) || row.kind === 'is_a' && (about(row.target.definition) || about(row.target.id)) || row.kind === 'facet' && (about(row.group.definition) || about(row.group.id)))).map(row => row.id);
  return [...pointing, ...judged];
}
