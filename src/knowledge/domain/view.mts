import { domainViewFormat, type DomainRow, type DomainView, type Endpoint as Shown, type Pointer } from '../../ports/domain.mjs';
import { canonical, digest } from '../../shared/values.mjs';
import type { RecordPage } from '../records.mjs';
import { checkStatements, findMember, type Library } from './check.mjs';
import { proposalDigest, undecided, type Endpoint, type MemberPin, type Statement } from './statement.mjs';

export type Withheld = { id: string; reasons: string[] };
export const domainDigest = ({ digest: _, ...said }: Omit<DomainView, 'digest'> & { digest?: string }) => digest(canonical(said));

export function validView(value: unknown): value is DomainView {
  const view = value as DomainView | undefined;
  return typeof view === 'object' && view !== null && view.format === domainViewFormat && view.semantics === 1 && Array.isArray(view.rows) && Array.isArray(view.terms) &&
    new Set(view.rows.map(row => row?.id)).size === view.rows.length && view.digest === domainDigest(view);
}

/** What a reading page may say about the records it holds. Exact earlier references serve programs, so changes of place are left out. */
export function readable(statements: readonly Statement[], pages: readonly RecordPage[], shown = pages): DomainRow[] {
  const [all, open] = [pages, shown].map(rows => new Map(rows.map(page => [page.id, page])));
  return domainView(statements.filter(row => row.kind !== 'evolution'), { pages: all! }, { target: '', audience: '', snapshot: '', knownAt: '',
    ref: id => findMember(open!, id) && id, statementRef: id => id }).view.rows;
}

/** Pins the usable statements of one K to the members one snapshot really holds. Anything unsound is left out and named. */
export function domainView(statements: readonly Statement[], library: Library, at: Pick<DomainView, 'target' | 'audience' | 'snapshot' | 'knownAt'> & {
  /** The exact reference this snapshot gives a member. Undefined when it does not hold it. */
  ref: (id: string) => string | undefined; statementRef: (id: string) => string; readable?: (record: string) => boolean }): { view: DomainView; withheld: Withheld[] } {
  const { ref, statementRef, readable, target, audience, snapshot, knownAt } = at;
  const reasons = new Map<string, string[]>();
  for (const row of statements) if (undecided(row)) reasons.set(row.id, ['内容与批准时不同']);
  const standing = statements.filter(row => !reasons.has(row.id));
  for (const { id, reason } of checkStatements(standing, library)) reasons.set(id, [...reasons.get(id) ?? [], reason]);
  const rows: DomainRow[] = [], unseen: Withheld[] = [];
  for (const row of standing) {
    if (row.state === 'withdrawn' || reasons.has(row.id)) continue;
    let whole = true;
    const pointer = (id: string): Pointer => { const found = ref(id); if (!found) whole = false; return { id, ref: found ?? '' }; };
    const end = ({ id, definition }: Endpoint): Shown => ({ ...pointer(id), definition: pointer(definition).ref });
    const member = (pin: MemberPin) => pointer(pin.member);
    const owners = row.kind === 'evolution' ? row.sources.map(({ ref }) => library.history!(ref)!.page.id) : [];
    const { id, space, valid, reason, basis } = row;
    const common = { id, ref: statementRef(id), digest: proposalDigest(row), space, valid, reason,
      basis: basis.flatMap(entry => 'member' in entry ? [member(entry).ref] : []), ...(basis.some(entry => 'receipt' in entry) ? { held: true as const } : {}) };
    const shown: DomainRow = row.kind === 'label' ? { ...common, kind: row.kind, subject: end(row.subject), label: row.label, ...(row.language ? { language: row.language } : {}) } :
      row.kind === 'source' ? { ...common, kind: row.kind, subject: end(row.subject), external: row.external } :
      row.kind === 'facet' ? { ...common, kind: row.kind, axis: row.axis, subject: end(row.subject), group: end(row.group) } :
      row.kind === 'is_a' ? { ...common, kind: row.kind, axis: row.axis, subject: end(row.subject), target: end(row.target) } :
      { ...common, kind: row.kind, change: row.change, sources: row.sources.map(source => source.ref), owners,
        destinations: row.destinations.map(({ when, members }) => ({ when, members: members.map(member) })) };
    // A statement about something this audience cannot open is left out whole, without saying so to its readers.
    const closed = readable ? owners.filter(owner => !readable(owner)) : [];
    if (whole && !closed.length) rows.push(shown);
    // The builder cannot see this from the records at hand: the record that held the source is no longer among them.
    const moved = [...new Set(closed)].filter(owner => !library.pages.has(owner));
    if (whole && moved.length) unseen.push({ id: row.id, reasons: ['旧来源所在的记录已移走，且不在本受众的 allowed 名单中：' + moved.join('、')] });
  }
  const terms = [...library.pages.values()].flatMap(({ id, term }: RecordPage) => { const found = term && ref(id); return found ? [{ id, ref: found, ...term }] : []; });
  const order = <T extends { id: string }>(list: T[]) => list.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const said = { format: domainViewFormat as typeof domainViewFormat, target, audience, snapshot, semantics: 1 as const, knownAt, rows: order(rows), terms: order(terms) };
  return { view: { ...said, digest: domainDigest(said) }, withheld: [...[...reasons].map(([id, reasons]) => ({ id, reasons })), ...unseen] };
}
