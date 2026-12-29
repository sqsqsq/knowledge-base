import type { DomainItem, ReadDomain } from '../../ports/domain.mjs';
import { authorizedScopeGap, type ReadStatus } from '../../ports/reading.mjs';
import { canonical, digest } from '../../shared/values.mjs';
import type { ConsumeRequestV2, DomainStart } from './contract.mjs';
import type { Query } from '../../investigation/advance.mjs';

/** `held` still answers the question it came from, `changed` is there in another version, `open` depends on a condition not decided here, `gone` is no answer any more. */
type State = 'held' | 'changed' | 'open' | 'gone';
export type DomainStarts = { starts: { ref?: string; via: DomainStart['via']; status: ReadStatus; state?: State; members: string[]; more?: true; limits?: string[] }[] };
/** `gaps` are reads that failed. `notes` are answers that were read and are no start as they stand, so they hold nothing else back. */
export type Entered = { status?: 'invalid_request'; refs: string[]; gaps: string[]; notes: string[]; queries: Query[]; shown: DomainStarts };

const listed = 20;
const usable = (status: ReadStatus) => status === 'ok' || status === 'partial' || status === 'no_match';
const stable = (ref: string) => ref.slice(ref.indexOf('/') + 1).replace(/@\d+$/u, '');
/** Members that answer together. A way that is still undecided, or that was judged for another reference than the one held, offers none. */
const groups = (item: DomainItem, via: DomainStart['via']) => 'destinations' in item ? item.destinations.map(way => ({ refs: way.members.map(row => row.ref),
  open: way.state !== 'yes' || !('sourceRef' in via && item.sources.includes(via.sourceRef as string)) })) :
  'ref' in item ? [{ refs: [item.ref], open: false }] : [];

/**
 * Asks each question again at the snapshot being read, for the same reader. What a client says it once found is only a place to look,
 * so a start is taken in when it still answers. A question without a `ref` records that nothing, or something else, answers it now.
 */
export function enterDomain(q: ConsumeRequestV2, snapshot: string, ask: ReadDomain): Entered {
  const entered: Entered = { refs: [], gaps: [], notes: [], queries: [], shown: { starts: [] } };
  const asked = [...new Map((q.domainStarts ?? []).map(row => [canonical(row), row])).values()];
  for (const [index, { ref, via }] of asked.entries()) {
    const found: ReturnType<typeof groups> = [], limits = new Set<string>();
    let status: ReadStatus = 'unavailable', complete = true;
    for (let cursor: string | undefined, first = true; first || cursor; first = false) {
      const page = ask({ ...via, domainV: 1, requestId: `${q.requestId}.d${index}`, target: q.target, snapshot, pageSize: 100, ...(cursor ? { cursor } : {}) });
      if (page.status === 'invalid_request') return { ...entered, status: 'invalid_request' };
      status = page.status;
      for (const gap of page.gaps) limits.add(gap);
      if (!usable(status)) { complete = false; break; }
      complete &&= page.coverage.state !== 'limited';
      found.push(...page.items.flatMap(item => groups(item, via)));
      cursor = page.nextCursor;
    }
    const members = [...new Set(found.flatMap(group => group.refs))].sort();
    const own = ref === undefined ? undefined : found.find(group => !group.open && group.refs.includes(ref));
    const state: State | undefined = ref === undefined || !usable(status) ? undefined : own ? 'held' : members.includes(ref) ? 'open' :
      members.some(member => stable(member) === stable(ref)) ? 'changed' : 'gone';
    // What was judged to replace something together is read together.
    if (own) entered.refs.push(...own.refs);
    if (!usable(status)) entered.gaps.push('领域查询未能执行，对应入口未采用：' + status);
    else if (state === 'open') entered.notes.push('所选去向的适用条件或旧引用的版本尚未核实，未作为起点。重新选定或去掉它以前，不判断哪些内容已移除');
    else if (state === 'changed') entered.notes.push('所选领域入口在本次版本中已有变化，请重新查询后选定。重新选定或去掉它以前，不判断哪些内容已移除');
    else if (state === 'gone') entered.notes.push('所选领域入口不再符合原查询，未作为起点。重新选定或去掉它以前，不判断哪些内容已移除');
    // Whether the reader has limits is said by every read. Anything else limits what this one answer may be used for.
    else if (state === 'held') entered.notes.push(...[...limits].filter(limit => limit !== authorizedScopeGap));
    entered.queries.push({ id: digest(canonical(['domain', via])), value: ['domain', status].join('/'), coverage: complete ? 'complete' : 'limited',
      members: members.map(member => ({ id: stable(member), value: member })) });
    entered.shown.starts.push({ ...(ref === undefined ? {} : { ref }), via, status, ...(state ? { state } : {}), members: members.slice(0, listed),
      ...(members.length > listed ? { more: true as const } : {}), ...(limits.size ? { limits: [...limits] } : {}) });
  }
  return entered;
}
