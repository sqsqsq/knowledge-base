import type { Manifest } from '../../ports/legacy-reading.mjs';
import type { RecordPage } from '../../knowledge/records.mjs';
import { openQuestions } from '../../knowledge/projection/clauses.mjs';
import type { Content, Publication } from '../../publication/contracts.mjs';
import { key } from '../../publication/lifecycle.mjs';
import { allowedObjects } from '../../publication/plan.mjs';
import { projectFormal } from '../../knowledge/projection/formal.mjs';
import { identities, clauseId, fieldId, localId } from '../../knowledge/projection/formal-identity.mjs';
import { claimKey } from '../../knowledge/projection/clauses.mjs';
import { objectType } from '../../knowledge/model/vocabulary.mjs';
import { canonical } from '../../shared/values.mjs';
import { legacyFieldKey, type FormalIdentity, type FormalMember, type FormalUse, type ProjectionEvent,
  type ProjectionSource, type ProjectionState } from '../../ports/projection.mjs';
import { projectionFormat, type EnterpriseBinding, type ProjectionFile, type ProjectionKey, type ProjectionView } from '../../ports/enterprise-reading.mjs';
import { eventKey, projectionFile } from '../../shared/projection-events.mjs';

type ViewInput = Omit<ProjectionView, 'format' | 'revisions'>;
type CoverageGap = Omit<Extract<ProjectionEvent, { kind: 'gap' }>, 'kind'>;
const exact = /^([a-f0-9]{40}|[a-f0-9]{64})\/(.+?)(?:@\d+)?$/;

function directory(records: readonly FormalMember[], hidden?: ReadonlySet<string>): ProjectionSource {
  const selected: FormalMember[] = [];
  const pages = new Map<string, FormalMember>();
  const ids = new Map<string, FormalIdentity>();
  const refs = new Map<string, FormalIdentity>();
  const usages = new Map<string, FormalUse[]>();
  for (const original of records) {
    const record = original.record;
    const filter = <T extends { id: string },>(items: T[] | undefined, member: (item: T) => string) =>
      items?.filter(item => !hidden?.has(member(item)));
    const local = (item: { id: string }) => localId(record.id, item.id);
    const row = hidden?.size ? {
      ...original,
      withheldRequirement: original.withheldRequirement || record.claims?.some(clause =>
        (clause.kind ?? record.kind) === 'requirement' && hidden.has(clauseId(record, clause))),
      record: {
        ...record,
        claims: filter(record.claims, item => clauseId(record, item)),
        fields: filter(record.fields, item => fieldId(record, item)),
        premises: filter(record.premises, local),
        links: filter(record.links, local),
        states: filter(record.states, local),
        scenarios: filter(record.scenarios, item => item.id),
        key: hidden.has(record.id + '.key') ? undefined : record.key,
      },
    } : original;
    selected.push(row);
    if (pages.has(row.record.id)) throw new Error('Duplicate member in the selected publication');
    pages.set(row.record.id, row);
    // Keep withheld identities for reference resolution without putting their payloads in the projection.
    for (const entry of identities(original.record, original.origin.revision)) {
      const identity = { ...entry, visible: row.visible && !hidden?.has(entry.id) };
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
    members: () => selected,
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

export function projectAudience(view: ViewInput, members: readonly FormalMember[],
    gaps: readonly CoverageGap[] = [], hidden?: ReadonlySet<string>): ProjectionFile {
  return projectRows(view, members, gaps, hidden);
}

/**
 * The records an audience may read as text, cut by the same rules as the machine projection:
 * a clause whose basis or condition is withheld is withheld too, and a record that is only partly
 * disclosed keeps no name of its own.
 */
export function audienceRecords(members: readonly FormalMember[], hidden?: ReadonlySet<string>): RecordPage[] {
  const source = directory(members, hidden);
  const seen = new Set<string>();
  const proofs = new Map<string, boolean>();
  const state: ProjectionState = { hasMember: id => seen.has(id), markMember: id => { seen.add(id); },
    noteProof: (id, visible) => { proofs.set(id, proofs.get(id) === true || visible); }, proofUse: id => proofs.get(id) };
  for (const _ of projectFormal(source, state, { restricted: true })) { /* Members are marked as they are disclosed. */ }
  return [...source.members()].filter(row => row.visible).flatMap(({ record }) => {
    const keep = <T,>(items: T[] | undefined, id: (item: T) => string) => items?.filter(item => seen.has(id(item)));
    if (record.type === 'Evidence') return seen.has(record.id) ? [record] : [];
    const claims = keep(record.claims, item => clauseId(record, item));
    const parts = { claims, fields: keep(record.fields, item => fieldId(record, item)),
      links: keep(record.links, item => localId(record.id, item.id))?.filter(link => source.lookup(link.to)?.visible),
      premises: keep(record.premises, item => localId(record.id, item.id)), states: keep(record.states, item => localId(record.id, item.id)),
      scenarios: keep(record.scenarios, item => item.id) };
    if (seen.has(record.id) && !record.claims?.some(item => !seen.has(clauseId(record, item)))) return [{ ...record, ...parts }];
    if (!claims?.length) return [];
    const { id, type, format, status, controls, stateless, event, stage, time_basis, zone, modality, kind, scope, applies_to, within, approval, conditions } = record;
    const mentioned = canonical([claims.map(item => [item.when, item.within]), within])!;
    return [{ id, type, name: '', format, status, controls, stateless, event, stage, time_basis, zone, modality, kind, scope, applies_to, within, approval, evidence: [],
      ...parts, conditions: Object.fromEntries(Object.entries(conditions ?? {}).filter(([key]) => mentioned.includes(JSON.stringify(key)))),
      unknown: record.unknown?.filter(item => claims.some(row => openQuestions(record, row).includes(item))) }];
  });
}

function projectRows(view: ViewInput, members: readonly FormalMember[], gaps: readonly CoverageGap[],
    hiddenClaims?: ReadonlySet<string>): ProjectionFile {
  const source = directory([...members].sort((a,b) =>
    (a.origin.namespace + '/' + a.origin.path).localeCompare(b.origin.namespace + '/' + b.origin.path)), hiddenClaims);
  const seen = new Set<string>();
  const proofs = new Map<string, boolean>();
  const state: ProjectionState = {
    hasMember: id => seen.has(id), markMember: id => { seen.add(id); },
    noteProof: (id, visible) => { proofs.set(id, proofs.get(id) === true || visible); },
    proofUse: id => proofs.get(id),
  };
  const restricted = view.restricted || !!hiddenClaims?.size || members.some(row => !row.visible);
  const events = new Map<string, ProjectionEvent>();
  for (const event of projectFormal(source, state, { restricted })) {
    const key = eventKey(event);
    const prior = events.get(key);
    if (prior && canonical(prior) !== canonical(event)) throw new Error('Conflicting projection events');
    events.set(key, event);
  }
  for (const { root, relation, direction, owner } of gaps) {
    // A source investigation may report a gap at an already visible root. The unresolved
    // endpoint and the source investigation details stay with the producer.
    if (!seen.has(root) || !seen.has(owner)) continue;
    const event = { kind: 'gap', root, relation, direction, owner } as const;
    events.set(eventKey(event), event);
  }
  return projectionFile({ ...view, format: projectionFormat, restricted,
    revisions: [...new Set(members.filter(row => row.visible).map(row => row.origin.revision))].sort(),
  }, [...events.values()]);
}

export function projectPublished(view: Manifest, configuration: Omit<ViewInput, 'target' | 'audience' | 'snapshot' | 'restricted'>,
    load: (object: string, revision: string) => FormalMember | undefined, concealed: readonly FormalMember[] = [],
    withdrawn: readonly string[] = [], gaps: readonly CoverageGap[] = []) {
  // The caller supplies the active (or explicitly registered historical) publication held in the authoritative ledger.
  const withdrawnIds = new Set(withdrawn);
  const hiddenClaims = new Set<string>();
  const rows = view.pages.filter(page => page.semantic).map(page => {
    const row = load(page.object, page.version);
    const { input } = page as Manifest['pages'][number] & Partial<Pick<Content, 'input'>>;
    if (!row?.visible || row.record.id !== page.object || row.origin.revision !== page.version ||
        input && (row.origin.path !== input.path || row.origin.blob !== input.blob)) {
      throw new Error('A published member cannot be read at its selected formal revision');
    }
    if (withdrawnIds.size && identities(row.record, row.origin.revision)
      .some(member => member.kind !== 'clause' && withdrawnIds.has(member.id))) return { ...row, visible: false };
    // A carried page can still point to K before redaction. The page's sealed clause list survives restoration of authority.
    const selected = page.clauses && new Set(page.clauses.map(claim => claim.id));
    for (const claim of row.record.claims ?? []) {
      const id = clauseId(row.record, claim);
      const key = claimKey(row.record, claim);
      if (withdrawnIds.has(id) || withdrawnIds.has(key) || selected && !selected.has(id)) hiddenClaims.add(id);
    }
    return row;
  });
  const privateRows = concealed.filter(row => !rows.some(publicRow => publicRow.record.id === row.record.id));
  return projectRows({ ...configuration, target: view.target, audience: view.audience,
    snapshot: view.snapshot, restricted: !!view.limited }, [...rows, ...privateRows.map(row => ({ ...row, visible: false }))],
    gaps, hiddenClaims);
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
    if (manifest.target !== target.id || manifest.audience !== target.audience) return [];
    if (state.blocked?.some(item => item === manifest.snapshot) || target.authorizeRead && !target.authorizeRead({
      action: 'read', target: target.id, audience: target.audience, manifest: manifest.snapshot,
    })) return [];
    const observation = receipts.get(manifest.snapshot);
    if (observation?.projectionSnapshot !== manifest.snapshot || observation.exact !== 'visible' || !target.readback) return [];
    const identity = { target: target.id, audience: target.audience, snapshot: manifest.snapshot };
    let view: ProjectionView | undefined;
    try {
      view = readView(identity);
      if (!view || view.format !== projectionFormat || view.target !== identity.target ||
          view.audience !== identity.audience || view.snapshot !== identity.snapshot) return [];
      const projection = target.readback.projection;
      if (projection || observation.projectionDigest) {
        if (!observation.projectionDigest) return [];
        let sealed = observation.projectionView;
        if (!sealed) {
          // Existing receipts carry the digest alone. Recover its head from the independently sealed copy.
          const file = projection?.expected(identity);
          if (!file || file.digest !== observation.projectionDigest ||
              projectionFile(file.view, file.events).digest !== file.digest) return [];
          sealed = file.view;
        }
        if (canonical(view) !== canonical(sealed)) return [];
      }
    } catch { return []; }
    const withdrawn = (state.blocked ?? []).flatMap(entry =>
      typeof entry !== 'string' && entry.snapshot === manifest.snapshot ? [entry.object] : []);
    return [{ ...view, exact: 'verified' as const, search: observation.search === 'visible' ? 'verified' as const : 'pending' as const,
      commitment: target.readback.commitment, withdrawn,
      ...(observation.projectionDigest ? { projectionDigest: observation.projectionDigest } : {}) }];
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
