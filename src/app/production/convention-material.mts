import type { EvidenceLocation } from '../../knowledge/reconstruction/model.mjs';
import { evidence as locate, excerpt } from '../../knowledge/reconstruction/evidence.mjs';
import { summarizeConventionEvidence } from '../../knowledge/conventions/evidence.mjs';
import { oversizedMember, sourceSnapshot } from '../../ports/source.mjs';
import type { ConventionEvidence, OriginPosition } from '../../ports/conventions.mjs';
import type { ConventionMaterial, ConventionSite, ConventionTaskPin } from '../../ports/convention-workspace.mjs';
import { canonical, digest, Problem } from '../../shared/values.mjs';
import { localReading, locations, type History, type SourceVersion } from './item.mjs';
import type { Inspection, Production } from './io.mjs';

const id = (value: unknown) => digest(canonical(value));

export function conventionMaterial(io: Production, check: Inspection, history: History, pin: ConventionTaskPin,
    checkMember: (source: SourceVersion, path: string) => void) {
  const { task } = history;
  const scan = task.scan!;
  const reading = localReading([history]);
  const sources = new Map(task.sources.map(source => [source.id, source]));
  const snapshots = new Map(task.sources.map(source => [source.id, sourceSnapshot(source)]));
  const checked = new Map<string, boolean>();
  const limits = new Set<string>();
  function unavailable(error: unknown) {
    if (!(error instanceof Problem)) throw error;
    limits.add(error.result === 'out_of_scope' ? 'source_restricted' :
      error.result === 'stale_input' ? 'source_changed' : 'material_unavailable');
  }
  function allowed(source: SourceVersion) {
    if (!checked.has(source.id)) {
      const current = check.mapping.sources.find(row => row.id === source.id);
      const status = check.sources.find(row => row.id === source.id)?.status;
      const root = check.sourceRoots.get(source.id) ?? current?.root;
      let ok = false;
      try {
        if (current?.kind === source.kind && root === source.root && ['readable', 'empty'].includes(status ?? '')) {
          ok = io.sources.check(source, true);
          if (!ok) limits.add('source_changed');
        } else {
          limits.add('source_restricted');
        }
      } catch (error) {
        unavailable(error);
      }
      checked.set(source.id, ok);
    }
    return checked.get(source.id)!;
  }

  const evidence = new Map<string, ConventionEvidence>();
  const raw = new Map<string, { row: EvidenceLocation; reference: string; file: unknown; at: OriginPosition }>();
  const contents = new Map<string, string>();
  const files = new Map<string, ReturnType<Production['sources']['read']>>();
  const read = new Set(history.observations.filter(row => row.digest).map(row => row.id));
  const native = new Set(locations(task).filter(row => row.digest).map(row => row.id));
  for (const row of [...locations(task), ...history.observations, ...reading.locations]) {
    const source = sources.get(row.source);
    if (!source || !row.version || !row.digest) continue;
    const snapshot = snapshots.get(row.source)!;
    const at = { source: row.source, snapshot, path: row.path, version: row.version, lines: row.lines, digest: row.digest };
    const domain = [source.kind, source.root, source.managed?.scope, source.selection?.version];
    const file = source.files?.[row.path] ?? source.members?.[row.path]?.sha256 ?? [domain, row.path, row.version];
    const reference = id(['position', pin.processing, domain, row.id, at, file]);
    raw.set(row.id, { row, reference, file, at });
  }
  const attempted = new Set<string>();
  function resolveRaw(original: string) {
    const entry = raw.get(original);
    if (!entry) return;
    const { row, reference, file, at } = entry;
    if (attempted.has(reference)) return evidence.has(reference) ? reference : undefined;
    attempted.add(reference);
    const source = sources.get(row.source)!;
    if (!allowed(source)) return;
    try {
      checkMember(source, row.path);
      const member = canonical([source.id, row.path]);
      let whole = files.get(member);
      if (!whole && source.skipped?.[row.path] !== oversizedMember) {
        whole = io.sources.read(task.task, source, row.path);
        files.set(member, whole);
      }
      let verified = whole ?? io.sources.read(task.task, source, row.path, row.lines);
      if (whole?.content !== undefined && row.lines) {
        const content = excerpt(whole.content, row.lines);
        verified = { content, observation: locate(task.task, row.source, row.path, row.lines, whole.observation.version, content) };
      }
      if (verified.content === undefined || verified.observation.id !== original ||
          verified.observation.version !== at.version || verified.observation.digest !== at.digest) {
        limits.add('source_changed');
        return;
      }
      const origin = id(['material', whole?.observation.digest ?? file]);
      evidence.set(reference, { id: reference, route: 'discovery', origin, at });
      contents.set(reference, verified.content);
      return reference;
    } catch (error) {
      unavailable(error);
    }
  }

  type Resolvable = { key: string; resolve(): ConventionSite | undefined };
  const descriptors: Resolvable[] = [];
  const references = new Map([...raw].map(([original, row]) => [row.reference, () => resolveRaw(original)]));
  const visible = new Map<string, ConventionSite>();
  function entry(route: ConventionSite['route'], identity: string, parents: readonly string[],
      project: (key: string, proof: string) => ConventionSite, verify?: () => boolean) {
    const refs = parents.map(parent => raw.get(parent)?.reference);
    if (!refs.length || refs.some(ref => ref === undefined)) return;
    const key = id(['workspace-site', pin.processing, route, identity, refs]);
    const proof = id(['workspace-observation', key, refs]);
    const descriptor = { key, resolve() {
      if (visible.has(key)) return visible.get(key);
      if (verify && !verify()) {
        limits.add('source_changed');
        return;
      }
      if (parents.map(resolveRaw).some(ref => !ref)) return;
      evidence.set(proof, { id: proof, route, parents: refs as string[], at: raw.get(parents[0]!)?.at });
      const site = project(key, proof);
      visible.set(key, site);
      return site;
    } };
    descriptors.push(descriptor);
    references.set(proof, () => descriptor.resolve()?.evidence);
  }
  for (const row of scan.inventory) if (row.by === 'scan' && row.kind !== 'gap') {
    entry('native', row.id, row.evidence, (key, proof) => ({ id: key, route: 'native', evidence: proof, native: row }));
  }
  for (const fact of scan.facts) {
    entry('native', fact.id, fact.evidence, (key, proof) => ({ id: key, route: 'native', evidence: proof, native: fact }));
  }
  for (const local of [...scan.localObservations ?? [], ...reading.observations]) {
    const route = local.by;
    const positions = [local.at, ...local.basis.map(ref => ref.at)];
    // Positions identify the sealed source partition. resolveRaw separately verifies each member version and excerpt.
    entry(route, local.id, local.evidence, (key, proof) => ({ id: key, route, evidence: proof, local }), () =>
      local.processing === pin.processing && positions.every(at => snapshots.get(at.source) === at.snapshot));
  }
  for (const [original, row] of raw) {
    if (!read.has(original) && !native.has(original)) continue;
    const key = id(['workspace-excerpt', row.reference]);
    descriptors.push({ key, resolve() {
      const reference = resolveRaw(original);
      if (!reference) return;
      const site: ConventionSite = { id: key, route: 'discovery', evidence: reference };
      visible.set(key, site);
      return site;
    } });
  }
  const entries = new Map(descriptors.map(row => [row.key, row]));
  const keys = [...entries.keys()].sort();
  function site(key: string) {
    return entries.get(key)?.resolve();
  }
  function all() {
    return keys.flatMap(key => {
      const row = site(key);
      return row ? [row] : [];
    });
  }
  function catalog(after: string | undefined, limit: number) {
    const page: ConventionSite[] = [];
    for (const key of keys) {
      if (after && key <= after) continue;
      const row = site(key);
      if (row) page.push(row);
      if (page.length > limit) break;
    }
    return { sites: page.slice(0, limit), next: page.length > limit ? page[limit - 1]?.id : undefined,
      evidence: [...evidence.values()], limits: [...limits].sort() };
  }
  function material(selected: ConventionSite, related: readonly ConventionSite[]): ConventionMaterial {
    const { trace } = summarizeConventionEvidence([...evidence.values()], related.map(row => row.evidence));
    const visible = new Set(trace.map(row => row.id));
    return { pin, site: selected, sites: related, evidence: trace, read: ref => visible.has(ref) ? contents.get(ref) : undefined };
  }
  function basis(ids: readonly string[]) {
    for (const reference of ids) references.get(reference)?.();
    return [...evidence.values()];
  }
  function complete(ids: readonly string[]) {
    if (!ids.length) return false;
    const store = io.state.scan(task.workspace, task.task);
    return ids.every(sourceId => {
      const source = sources.get(sourceId);
      if (!source || !allowed(source)) return false;
      const index = task.sources.indexOf(source);
      const fixed = store.manifest(index, source);
      if (!fixed.files || fixed.limits?.length || Object.values(fixed.files).some(version => !version)) return false;
      try {
        io.sources.recheck(task, fixed, { phase: 'ready', source: index, cursor: 0 }, true);
        return true;
      } catch (error) {
        unavailable(error);
        return false;
      }
    });
  }
  function snapshotSet() {
    return task.sources.filter(allowed).map(source => [source.id, snapshots.get(source.id), source.managed?.scope, source.selection?.version]);
  }
  function anchor(sourceId: string, path: string) {
    const source = sources.get(sourceId);
    if (!source || !allowed(source)) return false;
    try {
      checkMember(source, path);
      return true;
    } catch (error) {
      unavailable(error);
      return false;
    }
  }
  return { site, all, catalog, material, basis, complete, snapshotSet, anchor, limits };
}
