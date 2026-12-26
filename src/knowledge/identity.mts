import type { Candidate } from './revisions.mjs';
import type { Identity, Page } from './records.mjs';
import { canonical, digest } from '../shared/values.mjs';

export function identifier(identity: Identity, baseline: Page[]) {
  const known = baseline.find(page => page.record.identity && canonical(page.record.identity) === canonical(identity));
  return known?.record.id ?? 'object.' + digest(canonical(identity)).slice(0, 24);
}

export function names(candidate: Candidate | undefined, baseline: Page[], qualify = false) {
  const local = new Map<string, string>();
  for (const claim of candidate?.claims ?? []) {
    const identity = (claim.detail as { identity?: Identity } | undefined)?.identity;
    if (claim.form === 'object' && identity) local.set(claim.subject, identifier(identity, baseline));
  }
  function known(name: string, write = false) {
    if (local.has(name)) return local.get(name)!;
    if (baseline.some(page => page.record.id === name)) return name;
    if (write && local.has('object.' + name)) return local.get('object.' + name)!;
    const owner = [...local.keys()].filter(key => name.startsWith(key + '.')).sort((a, b) => b.length - a.length)[0];
    if (owner) return local.get(owner) + name.slice(owner.length);
  }
  const resolve = (name: string, write = false) =>
    known(name, write) ?? (qualify ? candidate?.item + '/' + name : name);
  return Object.assign(resolve, { known });
}
