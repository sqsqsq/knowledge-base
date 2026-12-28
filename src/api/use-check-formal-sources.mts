import type { Page, RecordPage } from '../knowledge/records.mjs';
import { clauseId, fieldId, localId, unversionedRef } from '../knowledge/projection/formal-identity.mjs';
import { evidenceSource, storedEvidence } from '../knowledge/merge.mjs';
import type { EvidenceLocation } from '../knowledge/reconstruction/model.mjs';
import { object } from '../knowledge/model/semantics.mjs';
import type { UseCheckItem, UseCheckObservation, UseCheckSourceInput } from '../ports/use-check.mjs';
import { canonicalDigest } from '../shared/values.mjs';
import type { AuthorCheckFrame } from './use-check-frame.mjs';

export type FormalSourceClaim = { ref: string; text: string; evidence: string[]; clipped?: true };

const oldSourcePrefix = 'use-check:older-source:';
export const predecessorSourceInput = (ref: string) => oldSourcePrefix + ref;
export function queuedPredecessor(input: UseCheckSourceInput) {
  const ref = typeof input === 'string' ? input : input.ref;
  return ref.startsWith(oldSourcePrefix) ? ref.slice(oldSourcePrefix.length) : undefined;
}

const contentVersion = /^[a-f0-9]{64}$/;

function stableClaim(record: RecordPage, claim: NonNullable<RecordPage['claims']>[number]) {
  return clauseId(record, claim) + (claim.rev === undefined ? '' : '@' + claim.rev);
}

function statements(record: RecordPage) {
  return [
    ...(record.claims ?? []).map(row => ({ ref: stableClaim(record, row), text: row.text, evidence: row.evidence })),
    ...(record.fields ?? []).map(row => ({ ref: fieldId(record, row), text: row.text, evidence: row.evidence })),
    ...(record.premises ?? []).map(row => ({ ref: localId(record.id, row.id), text: row.text, evidence: row.evidence })),
  ];
}

export function formalSourceReader(pages: readonly Page[]) {
  const formal = new Map(pages.flatMap(({ record }) => statements(record)
    .filter(claim => claim.text && claim.evidence?.length)
    .map(claim => [claim.ref, { text: claim.text, evidence: new Set(claim.evidence!.map(unversionedRef)) }] as const)));
  const proofs = new Set(pages.filter(({ record }) => record.type === 'Evidence').map(({ record }) => record.id));
  return ({ result, refs }: UseCheckObservation, revision: string): FormalSourceClaim[] => {
    if (!formal.size || !proofs.size) return [];
    const visible = new Set(refs);
    const claims = new Map<string, FormalSourceClaim>();
    function record(ref: unknown, text: unknown, evidence: unknown) {
      if (typeof ref !== 'string' || !ref.startsWith(revision + '/') || typeof text !== 'string' ||
        !text.trim() || !Array.isArray(evidence)) return;
      const old = formal.get(unversionedRef(ref));
      if (!old || old.text !== text) return;
      const cited = evidence.flatMap(value => {
        if (typeof value !== 'string') return [];
        const id = unversionedRef(value);
        const exact = value === id ? revision + '/' + id : value;
        return visible.has(exact) && proofs.has(id) && old.evidence.has(id) ? [exact] : [];
      });
      if (!cited.length) return;
      const earlier = claims.get(ref);
      claims.set(ref, { ref, text: text.slice(0, 420).toWellFormed(),
        evidence: [...new Set([...earlier?.evidence ?? [], ...cited])], ...(text.length > 420 ? { clipped: true } : {}) });
    }
    for (const row of result.findings) if (object(row) && object(row.rule)) record(row.rule.ref, row.rule.text, row.rule.evidence);
    for (const { record: page } of result.materials) for (const row of statements(page)) {
      record(revision + '/' + row.ref, row.text, row.evidence);
    }
    return [...claims.values()];
  };
}

export function readFormalClaims(item: UseCheckItem): FormalSourceClaim[] {
  if (item.kind !== 'readback' || !object(item.after) || !Array.isArray(item.after.formalClaims)) return [];
  return item.after.formalClaims.filter((row): row is FormalSourceClaim => object(row) && typeof row.ref === 'string' &&
    typeof row.text === 'string' && Array.isArray(row.evidence) && row.evidence.every(ref => typeof ref === 'string'));
}

function sealedProof(record: RecordPage) {
  const { source, version, location, digest } = record;
  return !!source && !!version && !!location && !!digest && contentVersion.test(version) &&
    record.id === 'evidence.' + canonicalDigest([source, version, location, digest]).slice(0, 24);
}

export function formalVersionNotices(frame: AuthorCheckFrame, claims: readonly FormalSourceClaim[],
    predecessor: ReadonlyMap<string, EvidenceLocation>): UseCheckItem[] {
  if (!claims.length || !frame.access.original || frame.access.items) return [];
  const wanted = new Set(claims.flatMap(row => row.evidence.map(unversionedRef)));
  const proofs = frame.official.flatMap(({ record }) => wanted.has(record.id) && record.type === 'Evidence' && sealedProof(record) ? [record] : []);
  const wantedSources = new Set(proofs.map(proof => proof.source));
  const sources = new Map(frame.first.task.sources.flatMap(source => {
    const id = evidenceSource(source.id);
    if (!wantedSources.has(id) || source.kind !== 'directory' || source.commit || source.managed || source.selection ||
      !source.files || source.limits?.length || Object.keys(source.skipped ?? {}).length) return [];
    const versions = Object.values(source.files);
    return versions.every(version => version && contentVersion.test(version)) ? [[id, new Set(versions)] as const] : [];
  }));
  if (!sources.size) return [];
  const missing = new Map(proofs.flatMap(record => {
    const current = sources.get(record.source!);
    return current && !current.has(record.version!) ? [[record.id, record] as const] : [];
  }));
  const groups = new Map<string, { version: string; status: 'no_current_match' | 'unverified_scope'; entries: FormalSourceClaim[] }>();
  for (const claim of claims) for (const evidence of claim.evidence) {
    const proof = missing.get(unversionedRef(evidence));
    if (!proof) continue;
    const old = predecessor.get(proof.id);
    // The predecessor port checks both source kinds and the recorded member version before returning the old position.
    const confirmed = old && storedEvidence(old).id === proof.id;
    const status = confirmed ? 'no_current_match' : 'unverified_scope';
    const id = canonicalDigest([confirmed ? 'use-check:formal-content-version' : 'use-check:formal-version-scope', proof.source, proof.version]);
    const group = groups.get(id) ?? { version: proof.version!, status, entries: [] };
    group.entries.push({ ...claim, evidence: [evidence] });
    groups.set(id, group);
  }
  return [...groups].map(([id, { version, status, entries }]) => {
    const visible = [...new Map(entries.map(row => [canonicalDigest([row.ref, row.evidence]), row])).values()];
    const { ref, text, clipped } = visible[0]!;
    return { id, kind: 'source', basis: 'source', observation: 'incomplete', support: 'computed', coverage: 'limited',
      summary: '旧说法「' + text.slice(0, 118).toWellFormed() +
        (clipped || text.length > 118 ? '…' : '') + '」' + (status === 'no_current_match' ?
        '所用依据在本次同来源目录清点中尚无同版对应，可从当前原件重新核对。' :
        '的引用版号未在当前同来源成员版本清单中查到，旧版层级和对应原位仍待核。'),
      refs: [...new Set(visible.flatMap(row => [row.ref, ...row.evidence]))],
      before: { ref, text, clipped }, after: { versionStatus: status, version,
        associations: visible.map(row => ({ ref: row.ref, evidence: row.evidence })) },
    } satisfies UseCheckItem;
  });
}
