import type { Manifest } from '../../ports/legacy-reading.mjs';
import type { Publication } from '../../publication/contracts.mjs';
import { key } from '../../publication/lifecycle.mjs';
import { allowedObjects } from '../../publication/plan.mjs';
import { projectFormal } from '../../knowledge/projection/formal.mjs';
import { identities, fieldId, localId } from '../../knowledge/projection/formal-identity.mjs';
import { objectType } from '../../knowledge/model/vocabulary.mjs';
import { canonical } from '../../shared/values.mjs';
import { legacyFieldKey, type FormalIdentity, type FormalMember, type FormalUse, type ProjectionEvent,
  type ProjectionSource, type ProjectionState } from '../../ports/projection.mjs';
import { projectionFormat, type EnterpriseBinding, type ProjectionFile, type ProjectionKey, type ProjectionView } from '../../ports/enterprise-reading.mjs';
import { eventKey, projectionFile } from '../../shared/projection-events.mjs';

type ViewInput = Omit<ProjectionView, 'format' | 'revisions'>;
const exact = /^([a-f0-9]{40}|[a-f0-9]{64})\/(.+?)(?:@\d+)?$/;

function directory(records: readonly FormalMember[]): ProjectionSource {
  const pages = new Map<string, FormalMember>();
  const ids = new Map<string, FormalIdentity>();
  const refs = new Map<string, FormalIdentity>();
  const usages = new Map<string, FormalUse[]>();
  for (const row of records) {
    if (pages.has(row.record.id)) throw new Error('Duplicate member in the selected publication');
    pages.set(row.record.id, row);
    for (const entry of identities(row.record, row.origin.revision)) {
      const identity = { ...entry, visible: row.visible };
      if (ids.has(identity.id) || refs.has(identity.ref)) throw new Error('Duplicate formal identity in the selected publication');
      ids.set(identity.id, identity);
      refs.set(identity.ref, identity);
    }
    if (!row.visible || !objectType(row.record.type)) continue;
    const add = (key: string, use: FormalUse) => {
      const rows = usages.get(key) ?? [];
      rows.push(use);
      usages.set(key, rows);
    };
    for (const link of row.record.links ?? []) if (link.rel === 'uses') {
      add(link.to, { member: row.record.id, witness: localId(row.record.id, link.id), evidence: link.evidence ?? [] });
    }
    for (const scenario of row.record.scenarios ?? []) for (const key of [scenario.uses].flat()) {
      add(key, { member: scenario.id, witness: scenario.id, evidence: scenario.evidence ?? [] });
    }
  }
  function lookup(ref: string, owner?: string) {
    const direct = ids.get(ref) ?? refs.get(ref) ?? (owner ? ids.get(localId(owner, ref)) : undefined);
    if (direct || exact.test(ref)) return direct;
    const mark = ref.lastIndexOf('@');
    if (mark < 0) return;
    const id = ref.slice(0, mark);
    const declared = ids.get(id) ?? (owner ? ids.get(localId(owner, id)) : undefined);
    return declared?.ref.endsWith('/' + declared.id + ref.slice(mark)) ? declared : undefined;
  }
  function owner(ref: string, page?: string) {
    const direct = lookup(ref, page);
    if (direct) return direct;
    const parts = ref.split('/');
    for (let id of parts.length >= 3 ? [parts[1]!] : parts.length === 2 ? parts : [ref]) {
      while (id) {
        const match = lookup(id);
        if (match) return match;
        const dot = id.lastIndexOf('.');
        if (dot < 0) break;
        id = id.slice(0, dot);
      }
    }
  }
  return {
    members: () => records,
    lookup, owner,
    page: id => pages.get(id)?.visible ? pages.get(id)?.record : undefined,
    fields(ref, container) {
      if (!container?.visible || container.kind !== 'record') return [];
      const record = pages.get(container.page)?.record;
      return record?.fields?.filter(field => legacyFieldKey(record.id, field.name) === ref)
        .map(field => ids.get(fieldId(record, field))!) ?? [];
    },
    users: id => usages.get(id) ?? [],
  };
}

export function projectAudience(view: ViewInput, members: readonly FormalMember[]): ProjectionFile {
  const source = directory([...members].sort((a,b) =>
    (a.origin.namespace + '/' + a.origin.path).localeCompare(b.origin.namespace + '/' + b.origin.path)));
  const seen = new Set<string>();
  const proofs = new Map<string, boolean>();
  const state: ProjectionState = {
    hasMember: id => seen.has(id), markMember: id => { seen.add(id); },
    noteProof: (id, visible) => { proofs.set(id, proofs.get(id) === true || visible); },
    proofUse: id => proofs.get(id),
  };
  const restricted = view.restricted || members.some(row => !row.visible);
  const events = new Map<string, ProjectionEvent>();
  for (const event of projectFormal(source, state, { restricted })) {
    const key = eventKey(event);
    const prior = events.get(key);
    if (prior && canonical(prior) !== canonical(event)) throw new Error('Conflicting projection events');
    events.set(key, event);
  }
  return projectionFile({ ...view, format: projectionFormat, restricted,
    revisions: [...new Set(members.filter(row => row.visible).map(row => row.origin.revision))].sort(),
  }, [...events.values()]);
}

export function projectPublished(view: Manifest, configuration: Omit<ViewInput, 'target' | 'audience' | 'snapshot' | 'restricted'>,
    load: (object: string, revision: string) => FormalMember | undefined, concealed: readonly FormalMember[] = [],
    withdrawn: readonly string[] = []) {
  // The caller supplies the active (or explicitly registered historical) publication held in the authoritative ledger.
  const rows = view.pages.filter(page => page.semantic).map(page => {
    const row = load(page.object,page.version);
    if (!row?.visible || row.record.id !== page.object || row.origin.revision !== page.version) {
      throw new Error('A published member cannot be read at its selected formal revision');
    }
    return row;
  });
  const hidden = new Set(withdrawn);
  const selected = rows.map(row => hidden.size && identities(row.record,row.origin.revision).some(member => hidden.has(member.id))
    ? { ...row, visible: false } : row);
  const privateRows = concealed.filter(row => !rows.some(publicRow => publicRow.record.id === row.record.id));
  return projectAudience({ ...configuration, target: view.target, audience: view.audience,
    snapshot: view.snapshot, restricted: !!view.limited }, [...selected, ...privateRows.map(row => ({ ...row, visible: false }))]);
}

export function bindPublished(publication: Publication, alias: string, principal: { tenant: string; reader: string },
    readView: (key: ProjectionKey) => ProjectionView | undefined): EnterpriseBinding | undefined {
  const target = publication.target(alias);
  if (!target || target.authorizeRead && !target.authorizeRead({
    action: 'read', target: target.id, audience: target.audience,
  })) return;
  const state = publication.ledger.read(key(target), { manifests: 'headers', candidates: 'none', activatedReadbacks: true });
  const receipts = new Map((state.activatedReadbacks ?? state.candidates.flatMap(candidate =>
    candidate.groups.flatMap(item => item.promoted && item.observation
      ? [{ snapshot:item.promoted, observation:item.observation }] : []))).map(entry => [entry.snapshot,entry.observation]));
  if (!state.active) return;
  const views = state.versions.flatMap(manifest => {
    if (state.blocked?.some(item => item === manifest.snapshot)) return [];
    const observation = receipts.get(manifest.snapshot);
    if (observation?.projectionSnapshot !== manifest.snapshot || observation.exact !== 'visible' || !target.readback) return [];
    const view = readView({ target: target.id, audience: target.audience, snapshot: manifest.snapshot });
    if (!view || view.target !== target.id || view.audience !== target.audience || view.snapshot !== manifest.snapshot) return [];
    const withdrawn = (state.blocked ?? []).flatMap(entry =>
      typeof entry !== 'string' && entry.snapshot === manifest.snapshot ? [entry.object] : []);
    return [{ ...view, exact: 'verified' as const, search: observation.search === 'visible' ? 'verified' as const : 'pending' as const,
      commitment: target.readback.commitment, withdrawn }];
  });
  return { ...principal, target: target.id, audience: target.audience, current: state.active.snapshot,
    allowed: allowedObjects(target), withdrawn: state.withdrawn, views };
}

function samePublicationLine(a: ProjectionView, b: ProjectionView) {
  return a.target === b.target && a.audience === b.audience && a.lineage === b.lineage && a.namespace === b.namespace &&
    a.semanticVersion === b.semanticVersion && a.snapshot !== b.snapshot;
}

export function projectionDifference(before: ProjectionFile, after: ProjectionFile) {
  const a = before.view, b = after.view;
  if (!samePublicationLine(a,b)) throw new Error('Projection versions do not share a publication line');
  const previous = new Map(before.events.map(event => [eventKey(event), event]));
  const current = new Map(after.events.map(event => [eventKey(event), event]));
  const remove = [...previous.keys()].filter(key => !current.has(key)).sort();
  const upsert = [...current].filter(([key,event]) => canonical(event) !== canonical(previous.get(key)));
  return { before: { view: a, digest: before.digest }, after: { view: b, digest: after.digest },
    remove, upsert: upsert.map(([key,event]) => ({ key, event })) };
}

export function applyProjectionDifference(base: ProjectionFile, delta: ReturnType<typeof projectionDifference>) {
  if (canonical(base.view) !== canonical(delta.before.view) || base.digest !== delta.before.digest ||
      projectionFile(base.view, base.events).digest !== base.digest || !samePublicationLine(base.view, delta.after.view)) {
    throw new Error('Projection difference does not match its base');
  }
  const events = new Map(base.events.map(event => [eventKey(event),event]));
  for (const key of delta.remove) if (!events.delete(key)) throw new Error('Projection removal did not match the base');
  for (const { key,event } of delta.upsert) {
    if (eventKey(event) !== key) throw new Error('Projection replacement identity is invalid');
    events.set(key,event);
  }
  const next = projectionFile(delta.after.view,[...events.values()]);
  if (next.digest !== delta.after.digest) throw new Error('Projection difference did not reproduce the proposed view');
  return next;
}
