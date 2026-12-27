import type { Clause, Field, RecordPage } from '../records.mjs';
import { legacyFieldKey, type FormalIdentity } from '../../ports/projection.mjs';

export const localId = (page: string, id: string) => page + '/' + id;
export const clauseId = (record: RecordPage, clause: Clause) => localId(record.id, clause.id);
export const fieldId = (record: Pick<RecordPage, 'id'>, field: Pick<Field, 'id'>) => record.id + '/fields/' + field.id;

export function fieldReferences(records: Iterable<RecordPage>) {
  type Address = { page: string; id: string };
  const scoped = new Map<string, Address[]>();
  const bare = new Map<string, Address[]>();
  const explicitDependencies = new Map<string, Set<string>>();
  const declared = new Set<string>();
  function register(index: Map<string, Address[]>, key: string, address: Address) {
    const found = index.get(key);
    if (found) found.push(address);
    else index.set(key, [address]);
  }
  for (const record of records) {
    explicitDependencies.set(record.id, new Set(record.claims?.flatMap(clause => clause.depends_on ?? [])));
    for (const identity of identities(record, '')) declared.add(identity.id);
    for (const field of record.fields ?? []) {
      const id = fieldId(record, field);
      const address = { page: record.id, id };
      register(scoped, id, address);
      register(scoped, localId(record.id, field.id), address);
      register(scoped, legacyFieldKey(record.id, field.name), address);
      register(bare, field.id, address);
    }
  }
  return (from: string, reference: string): readonly Address[] => {
    const exact = scoped.get(reference);
    if (exact) return exact;
    const local = localId(from, reference);
    // Bare field IDs are a compatibility form for depends_on, after formal member lookup.
    if (!explicitDependencies.get(from)?.has(reference) || declared.has(reference) || declared.has(local)) return [];
    const own = scoped.get(local);
    if (own) return own;
    const shorthand = bare.get(reference);
    return shorthand?.length === 1 ? shorthand : [];
  };
}

export function identities(record: RecordPage, revision: string): Omit<FormalIdentity, 'visible'>[] {
  function row(id: string, kind: FormalIdentity['kind'], rev?: number): Omit<FormalIdentity, 'visible'> {
    if (id.includes('\0') || id.includes('@')) throw new Error('Invalid stable member identifier');
    return { id, page: record.id, kind, ref: revision + '/' + id + (rev === undefined ? '' : '@' + rev) };
  }
  return [
    row(record.id, 'record'),
    ...(record.claims ?? []).map(clause => row(clauseId(record, clause), 'clause', clause.rev)),
    ...(record.scenarios ?? []).map(scenario => row(scenario.id, 'scenario')),
    ...(record.links ?? []).map(link => row(localId(record.id, link.id), 'relation')),
    ...(record.premises ?? []).map(premise => row(localId(record.id, premise.id), 'premise')),
    ...(record.fields ?? []).map(field => row(fieldId(record, field), 'field')),
    ...(record.key ? [row(record.id + '.key', 'key')] : []),
    ...(record.states ?? []).map(state => row(localId(record.id, state.id), 'state')),
  ];
}


const fullRevision = /^(?:[a-f0-9]{40}|[a-f0-9]{64})\//;
export function fixedRevision(ref: string) {
  return fullRevision.exec(ref)?.[0].slice(0, -1);
}
export const unversionedRef = (ref: string) => ref.replace(fullRevision, '');
export const comparisonRefs = (refs: readonly string[]) => refs.map(unversionedRef).sort();
export const revisionDependencyKey = (revision: string) => '@revision/' + revision;

// These are the catalog's fallback lookup keys, in order of precedence.
export function* formalOwnerKeys(ref: string) {
  const parts = ref.split('/');
  for (let candidate of parts.length >= 3 ? [parts[1]!] : parts) {
    while (candidate) {
      yield candidate;
      const dot = candidate.lastIndexOf('.');
      if (dot < 0) break;
      candidate = candidate.slice(0, dot);
    }
  }
}
