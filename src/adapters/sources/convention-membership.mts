import type { SourceVersion } from '../../app/production/item.mjs';
import { maxParseBytes, type SourceMember, type SourceProvider } from '../../ports/source.mjs';
import { canonical, Problem } from '../../shared/values.mjs';
import { managedPage } from './managed.mjs';

// A current point read still requires membership in the authorized listing.
// Pages already checked in this operation are reused for the other excerpts.
export function conventionMembership(provider: SourceProvider | undefined) {
  type Listing = { members: Map<string, SourceMember>; used: Set<string>; next?: string; done: boolean };
  const listings = new Map<string, Listing>();
  return (source: SourceVersion, path: string) => {
    if (!source.managed) return;
    const listing: Listing = listings.get(source.id) ?? { members: new Map(), used: new Set(), done: false };
    listings.set(source.id, listing);
    while (!listing.members.has(path) && !listing.done) {
      const page = managedPage(provider, source, listing.next, 128, maxParseBytes);
      if (page.limits.some(limit => !source.limits?.includes(limit))) {
        throw new Problem('out_of_scope', '受管材料授权范围已收窄');
      }
      if (page.next && listing.used.has(page.next) || page.members.some(member => listing.members.has(member.path))) {
        throw new Problem('unavailable', '受管来源列举重复，请核对固定范围');
      }
      for (const member of page.members) listing.members.set(member.path, member.remote!);
      if (page.next) listing.used.add(page.next);
      listing.next = page.next;
      listing.done = page.next === undefined;
    }
    const current = listing.members.get(path);
    if (!current) throw new Problem('out_of_scope', '材料当前不在获准成员中');
    const original = Object.hasOwn(source.members ?? {}, path) ? source.members?.[path] : undefined;
    if (!original || canonical(original) !== canonical(current)) {
      throw new Problem('stale_input', '受管材料的固定定位或摘要已变化');
    }
  };
}
