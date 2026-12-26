import { citations, dependencies } from '../ownership.mjs';
import { declaredPrecedence } from './clauses.mjs';
import { fixedRevision, formalOwnerKeys, identities, revisionDependencyKey, unversionedRef } from './formal-identity.mjs';
import { objectType } from '../model/vocabulary.mjs';
import type { RecordPage } from '../records.mjs';
import { legacyFieldKey } from '../../ports/projection.mjs';

const stable = (ref: string) => unversionedRef(ref).replace(/@\d+$/, '');
function* prefixes(ref: string) {
  const id = stable(ref);
  if (!id) return;
  yield id;
  yield* formalOwnerKeys(ref);
  const revision = fixedRevision(ref);
  if (revision) yield revisionDependencyKey(revision);
}

export function projectionClosure(seeds: Iterable<string>, revisions: Iterable<string>,
    dependents: (key: string) => Iterable<string>, wakeKeys: (page: string) => Iterable<string>) {
  const pages = new Set(seeds);
  const seen = new Set<string>();
  const wake = (key: string) => {
    if (seen.has(key)) return;
    seen.add(key);
    for (const dependent of dependents(key)) pages.add(dependent);
  };
  for (const revision of revisions) wake(revisionDependencyKey(revision));
  for (const page of pages) for (const key of wakeKeys(page)) wake(key);
  return pages;
}

export function projectionFootprint(record: RecordPage, revision: string) {
  const own = identities(record, revision).map(member => member.id);
  const names = (record.fields ?? []).map(field => legacyFieldKey(record.id, field.name));
  const clauses = (record.claims ?? []).map(clause => record.id + '/' + clause.id);
  const links = objectType(record.type) ? [
    ...(record.links ?? []).filter(link => link.rel === 'uses').map(link => link.to),
    ...(record.scenarios ?? []).flatMap(scenario => [scenario.uses].flat()),
  ] : [];
  const priority = [
    ...(record.over ? [record.over] : []), ...[record.under ?? []].flat(),
    ...declaredPrecedence(record).flatMap(item => [item.over, ...item.under]),
  ].filter(Boolean).flatMap(ref => {
    const id = stable(ref);
    const [page] = id.split('/');
    return [id, ...(page && page !== id ? [page] : []), ...(id.includes('/') ? [] : [record.id + '/' + id])];
  });
  const wake = new Set([...own, ...names, ...links.map(stable), ...priority]);
  const read = new Set([
    ...wake, ...clauses,
    ...[...dependencies(record), ...citations(record),
      ...(record.unknown ?? []).flatMap(limit => typeof limit === 'string' ? [] : limit.affects ?? []),
    ].flatMap(ref => [...prefixes(ref)]),
  ]);
  return { wake, read };
}
