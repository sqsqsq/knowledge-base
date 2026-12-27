import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import type { EvidenceLocation } from '../knowledge/reconstruction/model.mjs';
import { evidenceIdentity } from '../knowledge/reconstruction/evidence.mjs';
import { storedEvidence } from '../knowledge/merge.mjs';
import { unversionedRef } from '../knowledge/projection/formal-identity.mjs';
import { localReading } from '../app/production/item.mjs';
import { observeUseCheckSources, type UseCheckSourceOrigin, type UseCheckSourceReference } from '../app/production/use-check-sources.mjs';
import { relativePath, sourceSnapshot } from '../ports/source.mjs';
import type { UseCheckCapture, UseCheckFeedback, UseCheckObservation } from '../ports/use-check.mjs';
import { canonicalDigest, Problem } from '../shared/values.mjs';
import type { AuthorCheckFrame } from './use-check-frame.mjs';

export function checkSourceWindow(frame: AuthorCheckFrame, observations: UseCheckObservation[], feedback: UseCheckFeedback[],
    requested: readonly string[], cursor?: string | null, lookup?: Extract<UseCheckCapture, { kind: 'source-lookup' }>) {
  const { context, rows, first: { task } } = frame;
  const sources = new Map(task.sources.map(source => [source.id, source]));
  const locations = [...task.scan?.locations ?? [], ...rows.flatMap(row => row.observations), ...localReading(rows).locations];
  const references = new Map<string, UseCheckSourceReference>();
  const byEvidence = new Map<string, UseCheckSourceReference>();
  function remember(location: EvidenceLocation, bytes?: number) {
    const source = sources.get(location.source);
    if (!source || !location.version || !location.digest) return;
    const position = { source: source.id, path: location.path, lines: location.lines, version: location.version,
      digest: location.digest, snapshot: sourceSnapshot(source) };
    const entry = { ref: location.id, position, bytes };
    references.set(location.id, entry);
    const proof = storedEvidence(location).id;
    byEvidence.set(proof, entry);
    return entry;
  }
  for (const entry of locations) remember(entry);
  const partitions = context.io.state.scan(task.workspace, task.task);
  const pages = new Map<string, number>();
  const window: UseCheckSourceReference[] = [];
  const windowSize = lookup?.coverage === 'limited' && lookup.members === 0 && lookup.localMatches === 0 ? 8 : 1;
  let nextCursor: string | undefined;
  let [ordinal, offset] = cursor === null || frame.access.items ?
    [task.sources.length, 0] : cursor?.split('.').map(Number) ?? [0, 0];
  while ((ordinal ?? 0) < task.sources.length) {
    const source = task.sources[ordinal!]!;
    const members = partitions.members({ phase: 'ready', source: ordinal!, cursor: offset! }, windowSize + 1);
    for (const member of members.slice(0, windowSize)) {
      if (member.skipped || !member.key) continue;
      const position = { source: source.id, path: member.path, snapshot: sourceSnapshot(source),
        version: source.managed?.revision ?? source.commit ?? member.key };
      const ref = canonicalDigest(['use-check:original', position]);
      const entry = { ref, position, bytes: member.size };
      pages.set(source.id + '\0' + member.path, member.size);
      references.set(ref, entry);
      window.push(entry);
    }
    if (members.length > windowSize) {
      nextCursor = ordinal + '.' + (offset! + windowSize);
      break;
    }
    ordinal = ordinal! + 1;
    offset = 0;
    if (window.length) {
      if (ordinal < task.sources.length) nextCursor = ordinal + '.0';
      break;
    }
  }

  const recordedFeedback = new Map<string, UseCheckFeedback>();
  const origins: UseCheckSourceOrigin[] = [];
  const owners: { feedback?: UseCheckFeedback; source?: string }[] = [];
  for (const item of feedback) {
    const origin = item.origin;
    if (!origin) continue;
    const { position } = origin;
    const source = sources.get(position.source);
    if (!source || sourceSnapshot(source) !== position.snapshot || !relativePath(position.path) ||
        (source.managed?.revision ?? source.commit ?? source.files?.[position.path]) !== position.version ||
        (source.selection && !source.selection.paths.includes(position.path))) continue;
    const registered = evidenceIdentity(task.task, position.source, position.path, position.lines, position.version, position.digest);
    const proof = storedEvidence(registered).id;
    const knownVersion = (ref: string) => {
      const stable = unversionedRef(ref);
      return ref === stable || [frame.binding.revision, task.knowledge.commit].some(version => version && ref === version + '/' + stable);
    };
    if (registered.id !== origin.sourceRef || proof !== unversionedRef(origin.evidence) ||
        !knownVersion(origin.evidence) || !knownVersion(origin.memberRef)) continue;
    const reference = references.get(registered.id) ?? (!frame.access.items ? remember(registered) : undefined);
    if (!reference) continue;
    recordedFeedback.set(canonicalDigest([proof, origin.memberRef, origin.point]), item);
    origins.push({ source: reference, evidence: proof, binding: origin });
    owners.push({ feedback: item });
  }
  const sourceRequests = new Map(requested.map(ref => [unversionedRef(ref), ref]));
  const evidenceRefs = new Set([...sourceRequests.keys(), ...observations.flatMap(row => row.refs).map(unversionedRef)]);
  for (const ref of evidenceRefs) {
    const original = byEvidence.get(ref) ?? references.get(ref);
    if (!original || origins.some(origin => origin.source.ref === original.ref)) continue;
    origins.push({ source: original, evidence: storedEvidence({ id: original.ref, ...original.position }).id });
    owners.push({ source: sourceRequests.get(ref) });
  }

  const scan = task.scan;
  const rechecked = new Map<string, UseCheckSourceReference>();
  const batch = observeUseCheckSources({
    scan: scan && cursor === undefined ? { inventory: scan.inventory, facts: scan.facts,
      references: scan.locations.flatMap(location => references.get(location.id) ?? []) } : undefined,
    window: window.length || nextCursor ? { members: window, nextCursor } : undefined,
    origins,
    lookup,
    read(ref, maxBytes) {
      const entry = references.get(ref);
      if (!entry || !frame.access.original) return { result: 'denied' };
      const { position } = entry;
      const source = sources.get(position.source)!;
      const size = entry.bytes ?? pages.get(source.id + '\0' + position.path) ?? source.members?.[position.path]?.bytes ??
        (source.kind === 'directory' ? lstatSync(join(source.root, position.path), { throwIfNoEntry: false })?.size : undefined);
      if (size !== undefined && size > maxBytes) return { result: 'limited' };
      let read;
      try { read = context.io.sources.read(task.task, source, position.path, position.lines); }
      catch (error) {
        if (!(error instanceof Problem)) throw error;
        return { result: error.result === 'out_of_scope' ? 'denied' : error.result === 'stale_input' ? 'stale_input' : 'unavailable' };
      }
      const { observation, content } = read;
      if (content === undefined || !observation.digest || !observation.version) return { result: 'unavailable' };
      if (observation.version !== position.version || position.digest && observation.id !== ref) return { result: 'stale_input' };
      const live = { ...position, digest: observation.digest };
      rechecked.set(observation.id, { ref: observation.id, position: live });
      return { result: 'ok', content, position: live };
    },
  });
  const pending = batch.pendingOrigins?.flatMap(index => owners[index] ?? []) ?? [];
  return { ...batch, recordedFeedback, rechecked: [...rechecked.values()], visible: new Set([...references.keys(), ...byEvidence.keys()]),
    pendingFeedback: pending.flatMap(row => row.feedback ?? []), pendingSources: uniquePending(pending.flatMap(row => row.source ?? [])) };
}

const uniquePending = (refs: string[]) => [...new Set(refs)];
