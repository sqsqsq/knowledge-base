import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import type { EvidenceLocation } from '../knowledge/reconstruction/model.mjs';
import { evidenceIdentity } from '../knowledge/reconstruction/evidence.mjs';
import { storedEvidence } from '../knowledge/merge.mjs';
import { unversionedRef } from '../knowledge/projection/formal-identity.mjs';
import { lineSpan } from '../knowledge/reconstruction/source-windows.mjs';
import { localReading, type SourceVersion } from '../app/production/item.mjs';
import { discoverSourceProbes, exitDependencyProbes } from '../app/production/source-discovery.mjs';
import { takesFrom } from '../knowledge/reconstruction/source-relation-terms.mjs';
import type { Takes } from '../knowledge/reconstruction/source-relations.mjs';
import { sourceReadFeedback } from '../app/production/exploration-feedback.mjs';
import { readFeedbackScan } from '../app/production/tasks.mjs';
import { preciseSourceSelection, useCheckReadbackId, type PreciseSourceSelection } from '../app/production/use-check.mjs';
import { observeUseCheckSources, type UseCheckSourceOrigin, type UseCheckSourceRead, type UseCheckSourceReference } from '../app/production/use-check-sources.mjs';
import { citedDistinctions } from '../app/production/use-check-distinctions.mjs';
import { changedSourcePrefix, indexChangedSourceKeys, indexSourceKeys, unreadCounterpart, unreadCounterparts } from '../app/production/use-check-counterparts.mjs';
import type { Draft } from '../knowledge/reconstruction/source-distinctions.mjs';
import { relativePath, sourceSnapshot } from '../ports/source.mjs';
import type { UseCheckCapture, UseCheckFeedback, UseCheckItem, UseCheckObservation, UseCheckPosition, UseCheckProbeSite, UseCheckSourceInput,
  UseCheckSourceProbe, UseCheckSourceUse } from '../ports/use-check.mjs';
import { canonical, canonicalDigest, Problem } from '../shared/values.mjs';
import { object } from '../knowledge/model/semantics.mjs';
import type { AuthorCheckFrame } from './use-check-frame.mjs';
import { formalVersionNotices, predecessorSourceInput, queuedPredecessor, type FormalSourceClaim } from './use-check-formal-sources.mjs';

const probeLimit = 4;
const citedBytes = 128 * 1024;
const memberKey = ({ source, path }: Pick<UseCheckPosition, 'source' | 'path'>) => source + '\0' + path;

function memberVersion(source: SourceVersion, path: string) {
  return source.managed?.revision ?? source.commit ?? source.files?.[path];
}

export function checkSourceWindow(frame: AuthorCheckFrame, observations: Pick<UseCheckObservation, 'question' | 'route' | 'refs'>[],
    feedback: UseCheckFeedback[],
    requested: readonly UseCheckSourceInput[], cursor?: string | null, lookup?: Extract<UseCheckCapture, { kind: 'source-lookup' }>,
    pendingProbes?: readonly UseCheckSourceProbe[],
    prior: { items?: readonly UseCheckItem[]; feedback?: readonly UseCheckFeedback[]; pendingSources?: readonly UseCheckSourceInput[];
      focus?: readonly string[]; used?: readonly string[]; followedFrom?: readonly UseCheckItem[]; offerComplement?: boolean;
      formalClaims?: readonly FormalSourceClaim[]; precise?: PreciseSourceSelection; changedCursor?: string;
      drafts?: readonly Draft[]; statements?: readonly Draft[]; raised?: readonly string[] } = {}) {
  const { context, rows, first: { task } } = frame;
  const sources = new Map(task.sources.map(source => [source.id, source]));
  const snapshots = new Map(task.sources.map(source => [source.id, sourceSnapshot(source)]));
  const paths = new Map(task.sources.flatMap(source => source.selection ? [[source.id, new Set(source.selection.paths)] as const] : []));
  const permits = (source: string, path: string) => paths.get(source)?.has(path) ?? true;
  // A saved statement can bring its own original without an earlier read. Both are rechecked against today's access and version.
  const registered = rows.flatMap(row => [...new Map([...row.observations, ...localReading([row]).locations]
    .map(proof => [proof.id, proof as typeof row.observations[number]])).values()].filter(proof => {
    const source = sources.get(proof.source);
    return source && proof.digest && !proof.query && proof.version &&
      memberVersion(source, proof.path) === proof.version && permits(proof.source, proof.path);
  }));
  const locations = [...task.scan?.locations ?? [], ...rows.flatMap(row => row.observations), ...localReading(rows).locations,
    ...frame.contents.evidence.values()];
  const references = new Map<string, UseCheckSourceReference>();
  const byEvidence = new Map<string, UseCheckSourceReference>();
  function remember(location: EvidenceLocation, bytes?: number) {
    const source = sources.get(location.source);
    if (!source || !location.version || !location.digest) return;
    const position = { source: source.id, path: location.path, lines: location.lines, version: location.version,
      digest: location.digest, snapshot: snapshots.get(source.id)! };
    const entry = { ref: location.id, position, bytes };
    references.set(location.id, entry);
    const proof = storedEvidence(location).id;
    byEvidence.set(proof, entry);
    return entry;
  }
  for (const entry of locations) remember(entry);
  const pages = new Map<string, number>();
  const window: UseCheckSourceReference[] = [];
  const windowSize = lookup?.coverage === 'limited' && lookup.members === 0 && lookup.localMatches === 0 ? 8 : 1;
  let nextCursor: string | undefined;
  const changedCursor = cursor?.startsWith(changedSourcePrefix) ? cursor.slice(changedSourcePrefix.length).split('.').map(Number) : undefined;
  let [ordinal, offset] = changedCursor || cursor === null || frame.access.items || !lookup && !cursor ?
    [task.sources.length, 0] : cursor?.split('.').map(Number) ?? [0, 0];
  const partitions = ordinal! < task.sources.length ? context.io.state.scan(task.workspace, task.task) : undefined;
  while ((ordinal ?? 0) < task.sources.length) {
    const source = task.sources[ordinal!]!;
    const members = partitions!.members({ phase: 'ready', source: ordinal!, cursor: offset! }, windowSize + 1);
    for (const member of members.slice(0, windowSize)) {
      if (member.skipped || !member.key) continue;
      const position = { source: source.id, path: member.path, snapshot: snapshots.get(source.id)!,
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
  const owners: { feedback?: UseCheckFeedback; source?: UseCheckSourceInput }[] = [];
  function registeredOrigin(item: UseCheckFeedback) {
    const origin = item.origin;
    if (!origin) return;
    const { position } = origin;
    const source = sources.get(position.source);
    if (!source || snapshots.get(source.id) !== position.snapshot || !relativePath(position.path) ||
        memberVersion(source, position.path) !== position.version || !permits(source.id, position.path)) return;
    const registered = evidenceIdentity(task.task, position.source, position.path, position.lines, position.version, position.digest);
    const proof = storedEvidence(registered).id;
    const knownVersion = (ref: string) => {
      const stable = unversionedRef(ref);
      return ref === stable || [frame.binding.revision, task.knowledge.commit].some(version => version && ref === version + '/' + stable);
    };
    if (registered.id !== origin.sourceRef || proof !== unversionedRef(origin.evidence) ||
        !knownVersion(origin.evidence) || !knownVersion(origin.memberRef)) return;
    const reference = references.get(registered.id) ?? (!frame.access.items ? remember(registered) : undefined);
    return reference && { source: reference, evidence: proof, binding: origin, feedbackId: item.id };
  }
  // Earlier pages still own some natural readback handles. Restore their
  // locations from already reauthorized receipts without replaying those uses.
  const queued = prior.pendingSources ?? [];
  const queuedOld = queued.flatMap(input => queuedPredecessor(input) ?? []);
  const oldRefs = new Map([...prior.formalClaims ?? []].flatMap(claim => claim.evidence.map(ref => [unversionedRef(ref), ref] as const)));
  const wanted = new Set([...queuedOld, ...oldRefs.keys()].filter(id => !byEvidence.has(id)));
  const previousPositions = !lookup && wanted.size ? frame.predecessorEvidence(wanted) : new Map<string, EvidenceLocation>();
  const requestedIds = new Set([...queued, ...requested].map(input => unversionedRef(typeof input === 'string' ? input : input.ref)));
  if (requestedIds.size) for (const item of prior.feedback ?? []) {
    if (item.origin && (requestedIds.has(item.origin.sourceRef) || requestedIds.has(unversionedRef(item.origin.evidence)))) {
      registeredOrigin(item);
    }
  }
  for (const item of feedback) {
    const origin = registeredOrigin(item);
    if (!origin) continue;
    recordedFeedback.set(item.id, item);
    origins.push(origin);
    owners.push({ feedback: item });
  }
  const selected = new Map<string, { source: UseCheckSourceReference; ref: string; uses: Map<string, UseCheckSourceUse> }>();
  const unavailable = new Set<string>();
  let visibleEvidence: Set<string> | undefined;
  function reference(ref: string) {
    const id = unversionedRef(ref);
    if (ref !== id && ref !== frame.binding.revision + '/' + id) return;
    return byEvidence.get(id) ?? references.get(id);
  }
  function select(ref: string, uses: readonly UseCheckSourceUse[] = [], required = false) {
    const id = unversionedRef(ref);
    if (ref !== id && ref !== frame.binding.revision + '/' + id) {
      if (required) throw new Problem('stale_input', '已选原件的读取版本已变化');
      return false;
    }
    const source = reference(ref);
    if (!source?.position.digest) {
      if (required) throw new Problem('stale_input', '已选原件无法按原位续做');
      if (previousPositions.has(id)) return true;
      if (id.startsWith('evidence.')) {
        visibleEvidence ??= new Set(frame.contents.pages.flatMap(({ record }) => record.type === 'Evidence' ? [record.id] : []));
        if (frame.contents.evidence.has(id) || visibleEvidence.has(id)) unavailable.add(ref);
      }
      return false;
    }
    const entry = selected.get(source.ref) ?? { source, ref, uses: new Map<string, UseCheckSourceUse>() };
    for (const use of uses) entry.uses.set(canonicalDigest(use), use);
    selected.set(source.ref, entry);
    return true;
  }
  for (const ref of prior.focus ?? []) select(ref, [], true);
  let lostSource = false;
  for (const input of queued) {
    const old = queuedPredecessor(input);
    if (old) {
      if (byEvidence.has(old)) select(old, [], true);
      continue;
    }
    const { ref, uses } = typeof input === 'string' ? { ref: input } : input;
    if (!select(ref, uses, cursor !== undefined)) lostSource = true;
  }
  for (const input of requested) {
    if (typeof input === 'string') select(input, [], true);
    else select(input.ref, input.uses, true);
  }
  for (const row of observations) {
    const use = { questionId: row.question.id, purpose: row.question.purpose, route: row.route,
      readback: useCheckReadbackId(row.question, row.route) };
    for (const ref of row.refs) select(ref, [use]);
  }
  if (!lookup && cursor === undefined) for (const original of registered) select(original.id);
  function key(position: UseCheckPosition, ref: string, uses: unknown) {
    return canonical([position, ref, Array.isArray(uses) ? uses.map(canonical).sort() : []]);
  }
  const reusable = new Map((prior.items ?? []).flatMap(item => item.kind === 'source' && item.support === 'literal' &&
      item.position && item.refs.length === 1 && !item.probe && !(object(item.after) && item.after.feedbackId) ?
    [[key(item.position, item.refs[0]!, object(item.after) ? item.after.uses : undefined), item] as const] : []));
  const reused: UseCheckItem[] = [];
  const reusedSources: UseCheckSourceReference[] = [];
  for (const { source, ref, uses } of selected.values()) {
    const links = [...uses.values()];
    const evidence = storedEvidence({ id: source.ref, ...source.position }).id;
    const previous = reusable.get(key(source.position, evidence, links));
    if (previous) {
      reused.push(previous);
      reusedSources.push(source);
      continue;
    }
    origins.push({ source, evidence, uses: links });
    owners.push({ source: links.length ? { ref, uses: links } : ref });
  }

  const retainedOld = new Map((prior.items ?? []).flatMap(item => object(item.after) &&
    typeof item.after.predecessorEvidence === 'string' && item.observation === 'present' ?
    [[item.after.predecessorEvidence, item] as const] : []));
  for (const [id, old] of previousPositions) {
    if (!wanted.has(id) || !old.version || !old.digest || storedEvidence(old).id !== id) continue;
    const source = sources.get(old.source);
    if (!source || !permits(old.source, old.path)) continue;
    const path = relativePath(old.path);
    const version = memberVersion(source, path);
    if (!version || source.managed && !source.members?.[path]) continue;
    const position = { source: source.id, path, lines: old.lines, version, snapshot: snapshots.get(source.id)!,
      digest: version === old.version ? old.digest : undefined };
    const ref = position.digest ? evidenceIdentity(task.task, position.source, path, position.lines, version, position.digest).id :
      canonicalDigest(['use-check:read-older-original', position]);
    const previous = retainedOld.get(id);
    if (previous?.position && pinned(previous.position, position) && previous.position.lines === position.lines) {
      reused.push(previous);
      reusedSources.push({ ref, position: { ...position, digest: previous.position.digest } });
      continue;
    }
    const original = references.get(ref) ?? { ref, position };
    references.set(ref, original);
    origins.push({ source: original, evidence: id, predecessor: { id, ref: oldRefs.get(id) ?? frame.binding.revision + '/' + id,
      version: old.version, digest: old.digest } });
    owners.push({ source: predecessorSourceInput(id) });
  }

  const scan = frame.access.items && task.scan ? { ...task.scan, transfers: undefined,
    ranges: task.scan.ranges.map(({ discovery: _discovery, ...range }) => range) } : task.scan;
  const registeredRefs = new Set(registered.map(original => original.id));
  const anchors = [...registeredRefs].flatMap(ref => references.get(ref)?.position ?? []);
  const excerpts: { position: UseCheckSourceReference['position']; content: string; ref: string }[] = [];
  // Freeze the scoped proof set before adding any generated handles.
  const authorized = frame.access.items ? Map.groupBy(Array.from(references.values(), ({ position }) => position), memberKey) : undefined;
  function probeSource(site: UseCheckProbeSite) {
    const source = sources.get(site.source);
    if (!source || snapshots.get(source.id) !== site.snapshot || !permits(site.source, site.path)) return;
    const version = memberVersion(source, site.path);
    if (!version || site.version && site.version !== version) return;
    const position = { source: source.id, path: relativePath(site.path), snapshot: site.snapshot,
      version, lines: site.lines, digest: site.digest };
    if (authorized && !coversAuthorized(authorized.get(memberKey(position)) ?? [], position)) return;
    const ref = site.digest ? evidenceIdentity(task.task, position.source, position.path, position.lines, version, site.digest).id :
      canonicalDigest(['use-check:discovery-site', position]);
    const prior = references.get(ref);
    if (prior) return prior;
    const entry = { ref, position };
    references.set(ref, entry);
    return entry;
  }
  const selecting = !lookup && cursor === undefined;
  const precise = prior.precise;
  const scopedOriginal = precise && selecting ? frame.preciseOriginal(precise.ref, precise.item) : undefined;
  const scopedReference = scopedOriginal && references.get(scopedOriginal.original.id);
  if (scopedOriginal && !scopedReference) throw new Problem('stale_input', '所选局部原件已不能按本次登记重读');
  const rechecked = new Map(reusedSources.map(source => [source.ref, source]));
  const retainedProbeIds = new Set<string>();
  for (const item of prior.items ?? []) {
    if (item.kind !== 'source' || item.observation !== 'present' || !item.probe?.sites.length) continue;
    const sites = item.probe.sites.flatMap(site => site.digest ? probeSource(site) ?? [] : []);
    if (sites.length !== item.probe.sites.length) continue;
    retainedProbeIds.add(item.id);
    const previousSelection = selecting ? preciseSourceSelection(item) : undefined;
    if (previousSelection && object(item.after)) {
      const { preciseSelection: _inactive, ...after } = item.after;
      reused.push({ ...item, after: { ...after, preciseAuthorization: { ref: previousSelection.ref, item: previousSelection.item } } });
    } else reused.push(item);
    for (const site of sites) rechecked.set(site.ref, site);
  }
  const positions = (refs: readonly string[]) => [...new Set(refs.flatMap(ref => {
    const found = reference(ref);
    return found && found.position.digest && probeSource({ ...found.position, role: '' }) ? [found.position] : [];
  }))];
  const requestedAnchors = selecting ? positions(prior.focus ?? []) : [];
  const earlier = prior.followedFrom ?? prior.items ?? [];
  const seen = selecting ? Map.groupBy([...earlier.flatMap(item => item.kind === 'source' && !item.probe &&
    item.support === 'literal' && item.position ? [item.position] : []),
    ...positions(queued.map(input => typeof input === 'string' ? input : input.ref))], memberKey) : undefined;
  const targets = selecting ? Map.groupBy(earlier.flatMap(item => item.observation === 'present' ?
    item.probe?.sites.slice(1).filter(site => site.lines && site.digest) ?? [] : []), memberKey) : undefined;
  const followed = targets?.size ? anchors.filter(position => position.lines &&
    targets.get(memberKey(position))?.some(target => pinned(position, target) && covers(position.lines, target.lines) &&
      !seen?.get(memberKey(position))?.some(old => pinned(old, target) && covers(old.lines, target.lines)))) : [];
  const draftUsed = selecting ? positions(prior.used ?? []) : [];
  const used = selecting ? [...new Set([...draftUsed, ...positions(observations.flatMap(row => row.refs))])] : [];
  const anchorHints = { requested: requestedAnchors, followed, used, draftUsed };
  const availableAnchors = [...new Set([...anchors, ...requestedAnchors, ...used])];
  // Only the import of the caller tells which of the files with this name it means.
  const callers = new Map<string, string | undefined>();
  const takes: Takes = ({ source, path }, name, from) => {
    if (from.source !== source || !from.path) return false;
    const key = source + '\0' + path;
    if (!callers.has(key)) callers.set(key, openWhole(source, path)?.answer.content);
    const content = callers.get(key);
    return content !== undefined && takesFrom(content, name, path, from.path!);
  };
  const discovery = { goal: task.goal, scan, takes, anchors: availableAnchors, anchorHints, excerpts: [], limit: probeLimit,
    excludeIds: retainedProbeIds };
  const fresh = selecting && !precise ? discoverSourceProbes(discovery).filter(row =>
    row.probe.sites.length && row.probe.sites.every(site => probeSource(site))) : [];
  const eligible = prior.offerComplement && fresh.length > 1 ? new Set(fresh.map(row => row.id)) : undefined;
  const registeredByMember = eligible && Map.groupBy(anchors, memberKey);
  const usedByMember = eligible && Map.groupBy(draftUsed, memberKey);
  const verifiedByMember = eligible && Map.groupBy(earlier.flatMap(item => item.observation === 'present' ?
    item.probe?.sites ?? [] : []), memberKey);
  const resumedProbe = !selecting && precise?.pending ? pendingProbes?.find(row => row.id === precise.pending) : undefined;
  const dependencies = new Map<string, UseCheckSourceProbe>();
  if (selecting && !precise && !frame.disclosure && !frame.access.items) {
    const store = context.io.state.scan(task.workspace, task.task);
    const cited = Map.groupBy(positions(prior.drafts?.flatMap(draft => draft.refs) ?? []).filter(at => at.lines), memberKey);
    for (const [key, originals] of cited) {
      const [first] = originals;
      const scanned = store.readContext({ ...first!, id: key });
      for (const at of originals) for (const probe of exitDependencyProbes(scanned, at)) {
        if (!retainedProbeIds.has(probe.id) && probe.probe.sites.every(site => probeSource(site))) dependencies.set(probe.id, probe);
      }
    }
  }
  const changedAllowed = frame.access.original && !frame.disclosure && !frame.access.items;
  const choosingOriginal = !!(precise || prior.focus?.length);
  const queuedChanges = changedAllowed ? pendingProbes?.filter(row => row.probe.reason === unreadCounterpart) ?? [] : [];
  const others = pendingProbes?.filter(row => row.probe.reason !== unreadCounterpart) ?? [];
  const probes = [...new Map([...resumedProbe ? [resumedProbe] : [], ...fresh, ...dependencies.values(), ...others,
    ...choosingOriginal ? [] : queuedChanges].map(row => [row.id, row])).values()];
  const excludeRaw = new Set([...retainedProbeIds, ...probes.map(row => row.id)]);
  const rawDiscovery = { goal: task.goal, anchors: availableAnchors, anchorHints, excerpts, limit: 1, excludeIds: excludeRaw };
  function readOriginal(ref: string, maxBytes: number): UseCheckSourceRead {
    const entry = references.get(ref);
    if (!entry || !frame.access.original) return { result: 'denied' };
    const { position } = entry;
    const source = sources.get(position.source)!;
    const size = position.lines ? undefined : entry.bytes ?? pages.get(source.id + '\0' + position.path) ??
      source.members?.[position.path]?.bytes ??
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
    if (Buffer.byteLength(content) > maxBytes) return { result: 'limited' };
    const live = { ...position, digest: observation.digest };
    rechecked.set(observation.id, { ref: observation.id, position: live });
    return { result: 'ok', content, position: live };
  }
  function openWhole(source: string, path: string) {
    const entry = probeSource({ source, path, snapshot: snapshots.get(source)!, role: '' });
    const answer = entry && readOriginal(entry.ref, citedBytes);
    return answer?.result === 'ok' ? { ref: entry!.ref, answer } : undefined;
  }
  // The author has already received these originals, so comparing them needs no new discovery budget.
  const distinctions = selecting && !lookup && !precise && !requestedAnchors.length && frame.access.original && !frame.disclosure &&
    prior.drafts?.length ? citedDistinctions({ drafts: prior.drafts, raised: new Set(prior.raised),
      originals: [...registeredRefs].flatMap(ref => references.get(ref) ?? []),
      read(source) {
        const answer = readOriginal(source.ref, citedBytes);
        return answer.result === 'ok' ? answer.content : undefined;
      } }) : undefined;
  const following = (selecting || changedCursor) && !lookup && !choosingOriginal && changedAllowed && !queuedChanges.length;
  const unread = distinctions?.readings.length && !frame.access.items ? followKeys(prior.drafts!, distinctions.readings) : undefined;
  // Statements written before this material may have no reference that leads to it.
  const [partition, member] = changedCursor ?? [];
  const revisited = following && prior.statements?.length ? followKeys(prior.statements, [], {
    changed: task.incremental?.changed, written: prior.drafts ?? [] },
    partition !== undefined && member !== undefined ? { source: partition, cursor: member } : undefined) : undefined;
  const counterparts = [...new Map([...unread?.items ?? [], ...revisited?.items ?? []].map(item => [item.id, item])).values()];
  function followKeys(drafts: readonly Draft[], own: NonNullable<typeof distinctions>['readings'],
      earlier?: { changed?: readonly string[]; written: readonly Draft[] }, after?: { source: number; cursor: number }) {
    const store = context.io.state.scan(task.workspace, task.task);
    let targeted: ReturnType<typeof indexChangedSourceKeys> | undefined;
    let indexed = true;
    try {
      if (earlier?.changed) targeted = indexChangedSourceKeys(context.io.sources, store, task.sources, new Set(earlier.changed), after);
      else indexed = indexSourceKeys(context.io.sources, store, task.sources);
    } catch (error) {
      if (!(error instanceof Problem)) throw error;
      return { items: [], drafts: new Map<string, string>(), limited: true, crowded: [], pending: [], cursor: undefined, sameNameProse: undefined };
    }
    const spans = Map.groupBy(anchors, memberKey);
    const result = unreadCounterparts({ own, drafts, store, sources: task.sources, raised: new Set(prior.raised),
      earlier: earlier && { written: earlier.written, ...targeted },
      known: (source, path, line) => spans.get(memberKey({ source, path }))?.some(({ lines }) => {
        const span = lineSpan(lines);
        return !span || span.line <= line && line <= span.end;
      }) ?? false,
      open(source, path) {
        const whole = openWhole(source, path);
        if (!whole) return;
        const { lines: _lines, digest: _digest, ...position } = whole.answer.position;
        return { content: whole.answer.content, ref: whole.ref, position };
      } });
    return { ...result, limited: result.limited || !indexed, cursor: targeted?.cursor };
  }
  const batch = observeUseCheckSources({
    scan: scan && lookup && cursor === undefined ? { inventory: scan.inventory, facts: scan.facts,
      references: scan.locations.flatMap(location => references.get(location.id) ?? []) } : undefined,
    window: window.length || nextCursor ? { members: window, nextCursor } : undefined,
    origins, retained: reused, probes, probeSource, prioritized: !lookup, resumeProbe: resumedProbe?.id,
    selectProbe: scopedOriginal && scopedReference && precise ? read => {
      const actual = read(scopedReference);
      if (actual.result === 'denied') throw new Problem('out_of_scope', '选中的局部原件当前不可读');
      if (actual.result === 'stale_input') throw new Problem('stale_input', '选中的局部原件已变化');
      if (actual.result !== 'ok') return { item: {
        id: canonicalDigest(['use-check:precise-unobserved', precise.ref, precise.probe]), kind: 'source', basis: 'source',
        observation: 'unobserved', support: 'unknown', coverage: 'limited', refs: [],
        summary: actual.result === 'limited' ? '选中的局部原件超出本次读取预算。请缩小获准取证范围后重新选择。' :
          '当前未取得所选线索的固定原文，无法重现此问题。',
      } };
      const point = context.io.state.scan(task.workspace, task.task).readContext(scopedOriginal.original);
      const localScan = readFeedbackScan(point ?? scan, scopedOriginal.original, actual.position.snapshot);
      const feedback = sourceReadFeedback(scopedOriginal.source, scopedOriginal.original, actual.content, undefined, localScan);
      const local = 'probes' in feedback ? feedback.probes?.find(row => row.id === precise.probe) : undefined;
      if (!local?.relation) throw new Problem('stale_input', '当前原件范围不能重现所选局部线索');
      const expanded = discoverSourceProbes({ ...discovery, relation: local.relation, excludeIds: undefined })
        .find(row => row.relation === local.relation && row.probe.sites.every(site => probeSource(site)) &&
          row.probe.sites.some(site => !coversAuthorized(local.probe.sites, site)));
      return { local, expanded };
    } : undefined,
    complement: eligible && ((candidate, primary) => {
      const [start, counterpart] = candidate.probe.sites;
      if (!start || !counterpart || !eligible.has(candidate.id) ||
        !coversAuthorized(registeredByMember?.get(memberKey(start)) ?? [], start)) return false;
      const key = memberKey(counterpart);
      if (coversAuthorized([...verifiedByMember?.get(key) ?? [], ...primary.probe?.sites ?? []], counterpart)) return false;
      if (!coversAuthorized(registeredByMember?.get(key) ?? [], counterpart)) return true;
      // When the primary delivers new material, the other comparison can explain the draft's actual cited action.
      return candidate.probe.sites.every(site => coversAuthorized(usedByMember?.get(memberKey(site)) ?? [], site)) &&
        !!primary.probe?.sites.slice(1).some(site => {
          const member = memberKey(site);
          return !coversAuthorized([...registeredByMember?.get(member) ?? [], ...verifiedByMember?.get(member) ?? []], site);
        });
    }),
    discover: selecting && !precise && fresh.length < probeLimit ? () => discoverSourceProbes(rawDiscovery) : undefined,
    lookup,
    read(ref, maxBytes) {
      const answer = readOriginal(ref, maxBytes);
      if (answer.result !== 'ok') return answer;
      const { position, content } = answer;
      const read = evidenceIdentity(task.task, position.source, position.path, position.lines, position.version, position.digest).id;
      if (registeredRefs.has(read)) excerpts.push({ position, content, ref: read });
      return answer;
    },
  });
  const pending = batch.pendingOrigins?.flatMap(index => owners[index] ?? []) ?? [];
  for (const ref of unavailable) batch.items.push({
    id: canonicalDigest(['use-check:unavailable-evidence', ref]), kind: 'source', basis: 'source',
    observation: 'unobserved', support: 'unknown', coverage: 'limited', refs: [ref],
    summary: '实际读回带有此证据引用，当前任务未取得可复读的来源原位。',
  });
  if (lostSource || batch.items.some(item => item.coverage === 'denied' || item.coverage === 'wrong_version')) {
    batch.items.push({ id: 'use-check:source-limit', kind: 'source', basis: 'source',
      observation: 'unobserved', support: 'unknown', coverage: 'limited', refs: [],
      summary: '部分固定来源无法在当前授权或版本下复读。' });
  }
  const focusedProbeIds = new Set<string>();
  const shiftedProbeIds: string[] = [];
  const focusedItem = batch.focused;
  if (precise && focusedItem) {
    const pending = batch.pendingFocus;
    focusedItem.after = { ...object(focusedItem.after) ? focusedItem.after : {},
      preciseSelection: { ref: precise.ref, probe: precise.probe, item: precise.item, ...(pending ? { pending } : {}) } };
    focusedProbeIds.add(focusedItem.id);
  }
  if (!precise && requestedAnchors.length) for (const [index, item] of batch.items.entries()) {
    if (item.observation !== 'present' || !item.probe) continue;
    const selected = item.probe.sites.findIndex(site => requestedAnchors.some(position => pinned(position, site) &&
      intersects(position.lines, site.lines)));
    if (selected === 0) focusedProbeIds.add(item.id);
    else if (selected > 0 && retainedProbeIds.has(item.id)) {
      const shifted = shiftProbe(item, item.probe, selected);
      if (!shifted) continue;
      batch.items[index] = shifted;
      shiftedProbeIds.push(item.id);
    }
  }
  const focused = new Set([...focusedProbeIds, ...shiftedProbeIds]);
  if (!precise && requestedAnchors.length && !focused.size) batch.items.push({ id: 'use-check:requested-source-limit', kind: 'source', basis: 'source',
    observation: 'unobserved', support: 'unknown', coverage: 'limited', refs: [],
    summary: '本批尚未从指定原位取得可复核的关联。可沿此原件自行调查或续做已选事项。' });
  const sameNameProse = revisited?.sameNameProse;
  const budgetLimited = unread?.limited || revisited?.limited || unread?.crowded.length || revisited?.crowded.length;
  if (budgetLimited || sameNameProse) {
    const summary = [
      budgetLimited && '本批只核对已索引且在读取预算内的候选。有些同名成员或新增材料尚未逐一核对，可按已知来源、目录或原位缩小范围后续查。',
      sameNameProse && `另有 ${sameNameProse.total} 处同名正文的业务影响待核，已列 ${sameNameProse.sites.length} 处可复读原位。`,
    ].filter(Boolean).join(' ');
    batch.items.push({ id: 'use-check:counterpart-range', kind: 'source', basis: 'source',
      observation: 'unobserved', support: 'unknown', coverage: 'limited', refs: [], summary,
      after: sameNameProse ? { sameNameProse } : undefined });
  }
  const known = new Set(batch.items.map(item => item.id));
  batch.items.push(...[...distinctions?.items ?? [], ...counterparts].filter(item => !known.has(item.id)));
  batch.items.push(...formalVersionNotices(frame, prior.formalClaims ?? [], previousPositions));
  const heldCursor = changedAllowed && (choosingOriginal || queuedChanges.length) ?
    changedCursor ? cursor : prior.changedCursor : undefined;
  const pendingChanges = [...choosingOriginal ? queuedChanges : [], ...revisited?.pending ?? []];
  const pendingProbesNext = [...batch.pendingProbes ?? [], ...pendingChanges];
  return { ...batch, cursor: revisited?.cursor ?? heldCursor ?? batch.cursor,
    pendingProbes: pendingProbesNext.length ? pendingProbesNext : undefined, distinctions, counterparts, drafts: new Map([...revisited?.drafts ?? [], ...distinctions?.drafts ?? []]), recordedFeedback, retainedProbeIds, focusedProbeIds: focused, rechecked: [...rechecked.values()],
    pendingFeedback: pending.flatMap(row => row.feedback ?? []), pendingSources: pending.flatMap(row => row.source ?? []) };
}

function shiftProbe(item: UseCheckItem, probe: NonNullable<UseCheckItem['probe']>, index: number) {
  const after = object(item.after) ? item.after : undefined;
  const excerpts = after?.excerpts;
  if (!Array.isArray(excerpts) || excerpts.length !== probe.sites.length) return;
  // Keep the counterpart in its slot when moving a supporting site to the front.
  const order = probe.sites.map((_, i) => i);
  [order[0], order[index]] = [index, 0];
  const sites = order.map(i => probe.sites[i]!);
  return { ...item, refs: sites.flatMap(site => site.ref ?? []), position: sites[0], probe: { ...probe, sites },
    after: { ...after, excerpts: order.map(i => excerpts[i]) } };
}

function pinned(left: UseCheckPosition, right: UseCheckPosition) {
  return left.source === right.source && left.path === right.path && left.snapshot === right.snapshot && left.version === right.version;
}

function coversAuthorized(proofs: readonly UseCheckPosition[], target: UseCheckPosition) {
  const matching = proofs.filter(position => pinned(position, target));
  if (matching.some(position => covers(position.lines, target.lines))) return true;
  const span = lineSpan(target.lines);
  if (!span) return false;
  const parts = matching.flatMap(position => lineSpan(position.lines) ?? []).sort((a, b) => a.line - b.line);
  let next = span.line;
  for (const part of parts) {
    if (part.end < next) continue;
    if (part.line > next) return false;
    if (part.end >= span.end) return true;
    next = part.end + 1;
  }
  return false;
}

function intersects(left?: string, right?: string) {
  if (!left) return true;
  const a = lineSpan(left);
  const b = lineSpan(right);
  return !!a && !!b && a.line <= b.end && b.line <= a.end;
}

export function covers(outer?: string, inner?: string) {
  if (!outer || outer === inner) return true;
  if (!inner) return false;
  const [first, last] = outer.split('-').map(Number);
  const [start, end] = inner.split('-').map(Number);
  return first! <= start! && end! <= last!;
}
