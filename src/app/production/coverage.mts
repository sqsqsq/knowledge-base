import { mergeCandidates, storedEvidence, type AcceptedReplacement } from '../../knowledge/merge.mjs';
import { inspectCoverage } from '../../knowledge/reconstruction/coverage-review.mjs';
import { sourceRequirements, sourceUses } from '../../knowledge/reconstruction/source-survey.mjs';
import type { EvidenceLocation } from '../../knowledge/reconstruction/model.mjs';
import type { Changes, Page } from '../../knowledge/records.mjs';
import { object } from '../../knowledge/model/semantics.mjs';
import { sourceCoverageV, type CoverageAnchor, type CoveragePin, type CoverageQuestion,
  type KnowledgeRevision, type SourceAssertion, type SourceCoverageHost } from '../../ports/source-coverage.mjs';
import { canonical, digest, Problem } from '../../shared/values.mjs';
import { localReading, type History, type SourceVersion } from './item.mjs';
import type { WorkspaceRuntime } from './workspace.mjs';
import type { Inspection, Target } from './io.mjs';
import { sourceSurvey, useFingerprint } from './survey.mjs';
import { acceptedEvidence } from './write-store.mjs';

const revision = (target: Target): KnowledgeRevision | null => target.id && target.ref && target.commit
  ? { target: target.id, ref: target.ref, revision: target.commit } : null;
const address = (source: string, path: string) => canonical([source, path]);
const key = (parts: unknown[]) => digest(canonical(parts));

export type CoverageViews = { previous: Page[]; current: Page[]; changes: Changes };

export function mergeProductionCandidates(histories: History[], prior: Page[], semantics?: WorkspaceRuntime['ports'],
    keepReplacement?: (replacement: AcceptedReplacement) => void) {
  return mergeCandidates(histories.map(entry => ({ ...entry,
    observations: [...entry.observations, ...localReading([entry]).locations, ...acceptedEvidence(entry)],
  })), prior, semantics?.semantics, keepReplacement);
}

export function overlayCandidates(prior: Page[], changes: Changes) {
  const pages = new Map(prior.map(page => [page.record.id, page]));
  for (const { id, path, after } of [...changes.added, ...changes.modified]) {
    pages.set(id, { ...pages.get(id), path, record: after });
  }
  return [...pages.values()];
}

export function reviewSourceCoverage(runtime: Pick<WorkspaceRuntime, 'ports' | 'version' | 'production'>,
    check: Inspection, histories: History[], host: SourceCoverageHost,
    assertMember: (source: SourceVersion, path: string) => void, views?: CoverageViews) {
  const task = histories[0]?.task;
  if (!task?.scan) throw new Problem('stale_input', '来源清点尚未完成');
  const io = runtime.production;
  const store = io.state.scan(task.workspace, task.task);
  const scan = task.scan;
  const surveyed = store.surveyInput();
  const sources = surveyed?.sources ?? task.sources;
  const inventory = scan.inventory;
  const local = localReading(histories);
  const observed = [...scan.localObservations ?? [], ...local.observations];
  const survey = sourceSurvey(task.guide, sources, surveyed?.ranges ?? scan.ranges);
  const pin: CoveragePin = {
    workspace: task.workspace, task: task.task, processing: task.guide, baseline: revision(task.knowledge),
    partitions: survey.partitions.map(({ source, scope, snapshot }) => ({ source, scope, snapshot })),
  };
  if (host.sourceCoverageV !== sourceCoverageV || !host.authorize(structuredClone(pin))) {
    throw new Problem('out_of_scope', '当前未获准核对该任务覆盖');
  }
  const registration = new Map(check.mapping.sources.map(source => [source.id, source]));
  const available = new Map(check.sources.map(source => [source.id, source.status]));
  const readable = new Map(sources.flatMap(source => {
    const current = registration.get(source.id);
    const root = check.sourceRoots.get(source.id) ?? current?.root;
    if (source.kind !== current?.kind || source.root !== root ||
        !['readable', 'empty'].includes(available.get(source.id) ?? '')) return [];
    try {
      if (!io.sources.check(source, true)) return [];
      return [[source.id, source] as const];
    } catch (error) {
      if (!(error instanceof Problem)) throw error;
      return [];
    }
  }));
  const eligible = new Map(survey.partitions.filter(part => readable.has(part.source)).map(part => [part.source, part]));
  const members = new Map([...eligible.values()].flatMap(part =>
    part.members.map(member => [address(part.source, member.path), { part, member }] as const)));
  const locations = new Map([...scan.locations, ...local.locations, ...histories.flatMap(history => history.observations)]
    .filter(ref => ref.digest && ref.version && members.has(address(ref.source, ref.path))).map(ref => [ref.id, ref]));
  let withheld = false;
  const permitted = new Map<string, boolean>();
  function canRead(source: string, path: string) {
    const at = address(source, path);
    if (!permitted.has(at)) {
      try {
        assertMember(readable.get(source)!, path);
        permitted.set(at, true);
      } catch (error) {
        if (!(error instanceof Problem)) throw error;
        withheld = true;
        permitted.set(at, false);
      }
    }
    return permitted.get(at)!;
  }
  const readCache = new Map<string, string | undefined>();
  const totalLines = new Map<string, number>();
  function read(id: string) {
    if (readCache.has(id)) return readCache.get(id);
    const ref = locations.get(id);
    if (!ref || !canRead(ref.source, ref.path)) return;
    let content: string | undefined;
    try {
      const verified = io.sources.read(task!.task, readable.get(ref.source)!, ref.path, ref.lines);
      if (verified.observation.id === id && verified.observation.version === ref.version &&
          verified.observation.digest === ref.digest) {
        content = verified.content;
        if (verified.coverage) totalLines.set(address(ref.source, ref.path), verified.coverage.totalLines);
      }
    } catch (error) {
      if (!(error instanceof Problem)) throw error;
      if (error.result === 'out_of_scope') {
        withheld = true;
        permitted.set(address(ref.source, ref.path), false);
      }
    }
    readCache.set(id, content);
    return content;
  }
  const byRow = new Map(inventory.map(row => [row.id, row]));
  const byLocal = new Map(observed.map(row => [row.id, row]));
  const guards = new Map(scan.facts.filter(row => row.op === 'guard').map(row => [row.id, row]));
  const anchors = new Map<string, CoverageAnchor>();
  type Occurrence = Pick<CoverageAnchor, 'id' | 'kind' | 'source' | 'path' | 'evidence' | 'rows' | 'local'>;
  function add(entry: Occurrence) {
    const member = members.get(address(entry.source, entry.path));
    if (!member || !canRead(entry.source, entry.path)) return;
    const facts = [...new Set(entry.rows.flatMap(row => (row.when ?? []).flatMap(([id]) => guards.get(id) ?? [])))];
    anchors.set(entry.id, { ...entry, facts, scope: member.part.scope, snapshot: member.part.snapshot,
      evidence: [...new Set([...entry.evidence, ...facts.flatMap(row => row.evidence)])].filter(id => locations.has(id)) });
  }
  const discovered = sourceRequirements({ ...survey, partitions: [...eligible.values()] },
    { inventory, locations: [...locations.values()] }, observed);
  const investigated = new Set<string>();
  for (const input of discovered) {
    const { work, kind, source, path } = input;
    if (kind === 'unmatched' && work.investigation?.site) investigated.add(work.investigation.site);
    if (kind === 'observation' && work.investigation?.site) investigated.add(work.investigation.site);
    add({ id: work.item, kind, source, path, evidence: work.evidence,
      rows: work.rows.flatMap(id => byRow.get(id) ?? []), local: (input.observations ?? []).flatMap(id => byLocal.get(id) ?? []) });
  }
  for (const row of inventory) {
    if (row.by !== 'scan' || !row.source || !row.path || investigated.has(row.id) ||
        row.kind !== 'use' && row.kind !== 'message' && row.kind !== 'exit') continue;
    add({ id: key(['native-coverage', row.source, row.path, row.id]), kind: row.kind, source: row.source,
      path: row.path, evidence: row.evidence, rows: [row], local: [] });
  }
  for (const row of observed) {
    if (investigated.has(row.site) || row.material !== undefined && row.material !== 'production' ||
        !['use', 'message', 'effect'].includes(row.fact.kind)) continue;
    const { source, snapshot, path } = row.at;
    if (row.processing !== task.guide || eligible.get(source)?.snapshot !== snapshot ||
        row.basis.some(ref => eligible.get(ref.at.source)?.snapshot !== ref.at.snapshot)) continue;
    add({ id: key(['local-coverage', row.site]), kind: 'observation', source, path,
      evidence: row.evidence, rows: [], local: [row] });
  }

  const livePin = { ...pin, partitions: pin.partitions.filter(part => eligible.has(part.source)) };
  function rawScope(anchor: CoverageAnchor, evidence: readonly string[]): NonNullable<CoverageAnchor['raw']> {
    const at = address(anchor.source, anchor.path);
    const member = members.get(at)!.member;
    const limitations = [...member.localLimits, member.syntax, member.raw];
    const lines = evidence.map(id => locations.get(id)!)
      .filter(ref => ref.source === anchor.source && ref.path === anchor.path);
    if (lines.some(ref => !ref.lines)) return { fullText: true, limitations };
    const total = totalLines.get(at);
    if (total === undefined) return { fullText: false, limitations };
    const unread = [];
    let first = 1;
    for (const [start, end] of lines.map(ref => ref.lines!.split('-').map(Number)).sort((a, b) => a[0]! - b[0]!)) {
      if (start! > first) unread.push(first + '-' + (start! - 1));
      first = Math.max(first, end! + 1);
    }
    if (first <= total) unread.push(first + '-' + total);
    return { fullText: !unread.length, unread, limitations };
  }
  // Do not pass cached source values from a previously visible path to the interpreter.
  const frame = [...anchors.values()].flatMap(anchor => {
    const evidence = anchor.evidence.filter(id => read(id) !== undefined);
    if (anchor.kind === 'raw') anchor.raw = rawScope(anchor, evidence);
    if (!evidence.length) return [];
    return [{ ...anchor, evidence,
      rows: anchor.rows.filter(row => row.evidence.every(id => evidence.includes(id))),
      facts: anchor.facts.filter(row => row.evidence.every(id => evidence.includes(id))),
      local: anchor.local.filter(row => row.evidence.every(id => evidence.includes(id))) }];
  });
  for (const [id, anchor] of anchors) if (!canRead(anchor.source, anchor.path)) anchors.delete(id);
  const visibleFrame = frame.filter(anchor => anchors.has(anchor.id));
  const inspected = new Map(visibleFrame.map(anchor => [anchor.id, anchor]));
  const frameForHost = () => ({ pin: structuredClone(livePin), anchors: structuredClone(visibleFrame), read });
  const proposed = host.interpret?.(frameForHost()) ?? [];
  const closed = new Set(host.closeRaw?.(frameForHost()) ?? []);
  const assertions = new Map<string, SourceAssertion>();
  const questions = new Map<string, Map<string, CoverageQuestion>>();
  const issues = new Map<string, string>();
  for (const input of proposed) {
    if (!anchors.has(input.anchor)) continue;
    const anchor = inspected.get(input.anchor);
    const reason = input.reason.trim() || 'unidentified';
    const signature = key([input.anchor, reason]);
    if (input.question) {
      const routes = questions.get(signature) ?? new Map();
      routes.set(canonical(input.question), input.question);
      questions.set(signature, routes);
    }
    const visible = input.evidence.filter(id => read(id) !== undefined);
    const grounded = anchor && input.reason.trim() && visible.length === input.evidence.length &&
      visible.some(id => anchor.evidence.includes(id));
    const excluded = 'exclusion' in input;
    const validExclusion = !excluded || input.exclusion.because.trim() &&
      visible.includes(input.exclusion.basis) && !anchor?.evidence.includes(input.exclusion.basis);
    if (!grounded || !validExclusion) issues.set(signature, grounded ? 'exclusion_basis_missing' : 'source_basis_invalid');
    const unresolved = { anchor: input.anchor, reason, question: input.question, evidence: visible, unresolved: true } as const;
    const accepted = grounded && validExclusion ? input : unresolved;
    const prior = assertions.get(signature);
    if (prior && canonical(accepted) !== canonical(prior)) {
      // One reason can have competing interpretations. Require a new source check.
      assertions.set(signature, { ...unresolved, evidence: [...new Set([...visible, ...prior.evidence])] });
      issues.set(signature, 'interpretation_conflict');
    } else if (!prior) assertions.set(signature, structuredClone(accepted));
  }
  const referenced = new Set([...assertions.values()].map(input => input.anchor));
  for (const anchor of anchors.values()) {
    const needsRaw = anchor.kind === 'raw' && (!anchor.raw?.fullText || !closed.has(anchor.id));
    if (!needsRaw && (referenced.has(anchor.id) || anchor.kind === 'raw')) continue;
    const id = key([anchor.id, null]);
    const reason = needsRaw ? anchor.raw?.fullText ? 'raw_uninterpreted' : 'raw_text_incomplete' : 'uninterpreted';
    assertions.set(id, { anchor: anchor.id, reason, evidence: [], unresolved: true });
    issues.set(id, reason);
  }

  const current: Target = { ...check.knowledge, root: check.knowledgeRoot };
  const base = task.knowledge;
  const sameTarget = base.root && base.root === current.root && base.id === current.id && base.ref === current.ref;
  const valid = current.status === 'resolved' || current.status === 'empty';
  const noKnowledge = !base.root && !base.commit && !current.root && !current.commit;
  const sameLineage = sameTarget && valid && (!base.commit || base.commit === current.commit ||
    !!current.commit && io.knowledge.historical(current.root!, base.commit, current.commit));
  const officialRef = sameLineage ? revision(current) : null;
  const official = officialRef ? inspectCoverage(views?.current ?? io.knowledge.pages(current), officialRef) : undefined;
  let candidate: ReturnType<typeof inspectCoverage> | undefined;
  let candidateConflicts = 0;
  const competing = new Set<string>();
  let candidateRevision: string | undefined;
  if (sameLineage || noKnowledge) {
    const prior = views?.previous ?? io.knowledge.pages(base);
    const changes = views?.changes ?? mergeProductionCandidates(histories, prior, runtime.ports);
    candidate = inspectCoverage(overlayCandidates(prior, changes));
    candidateConflicts = changes.conflicts.length;
    for (const conflict of changes.conflicts.filter(object)) {
      if (typeof conflict.id === 'string') competing.add(conflict.id);
      for (const alternative of [conflict.before, conflict.after].filter(object)) {
        if (typeof alternative.id === 'string') competing.add(alternative.id);
      }
    }
    candidateRevision = key([pin.baseline, [...changes.added, ...changes.modified].map(({ id, after }) => [id, after]),
      changes.conflicts]);
  }
  const items = [...assertions].map(([id, assertion]) => {
    const anchor = anchors.get(assertion.anchor)!;
    const proofs = assertion.evidence.flatMap(id => {
      const location: EvidenceLocation | undefined = locations.get(id);
      return location ? [storedEvidence(location)] : [];
    });
    const checked = candidate?.compare(assertion, proofs);
    const proposed = checked?.members.some(ref =>
      competing.has(ref.record) || competing.has(ref.member.split('/').at(-1)!.split('@')[0]!))
      ? { ...checked, state: 'conflict' as const, differences: ['overlapping_candidate'] } : checked;
    const formal = official?.compare(assertion, proofs);
    const firstDifference = 'meaning' in assertion && proposed && proposed.state !== 'unobserved'
      ? proposed.state !== 'traced' ? 'candidate' : formal && formal.state !== 'traced' ? 'formal' : undefined
      : undefined;
    const disposition = 'exclusion' in assertion ? 'excluded' : 'meaning' in assertion ? 'comparison' : 'unresolved';
    return { id, meaning: 'meaning' in assertion ? key([assertion.meaning]) : undefined,
      anchor: { id: anchor.id, kind: anchor.kind, source: anchor.source, scope: anchor.scope,
      snapshot: anchor.snapshot, path: anchor.path, raw: anchor.raw }, assertion, disposition, candidate: proposed, formal,
      firstDifference, issue: issues.get(id), questions: [...questions.get(id)?.values() ?? []] };
  });

  const completeScope = !withheld && livePin.partitions.length > 0 && livePin.partitions.length === pin.partitions.length;
  const priorChecks = host.retained?.(structuredClone(livePin)) ?? [];
  const addressed = new Map(items.filter(item => item.disposition !== 'unresolved').map(item => [item.id, item]));
  // Closing the raw range does not close any relationship or separate question.
  const closedRaw = new Set([...anchors.values()].filter(anchor =>
    anchor.kind === 'raw' && anchor.raw?.fullText && closed.has(anchor.id)).map(anchor => key([anchor.id, null])));
  const retained = [...new Map(priorChecks.flatMap(entry => {
    if (closedRaw.has(entry.id)) return [];
    const matching = addressed.get(entry.id);
    if (matching && (!entry.meaning || entry.meaning === matching.meaning) && (!entry.question || matching.questions.some(question =>
      canonical(question) === canonical(entry.question)))) return [];
    const current = livePin.partitions.find(part => part.source === entry.partition.source && part.scope === entry.partition.scope);
    if (!current) return [];
    return [[canonical([entry.id, entry.question, entry.meaning]), {
      id: entry.id, partition: current, question: entry.question, meaning: entry.meaning,
      reason: current.snapshot === entry.partition.snapshot ? 'prior_check' : 'source_revision_changed' }] as const];
  })).values()];
  const seenSnapshots = pin.partitions.map(part => part.snapshot);
  const reverse = Map.groupBy(histories.flatMap(history => history.observations.flatMap(row =>
    !row.query ? [] : [{ item: history.task.item, id: row.id, query: row.query }])), row => row.query.uses);
  const queries = [...reverse].flatMap(([name, answers]) => {
    if (!completeScope) return [];
    const bounded = store.surveyInput(name);
    const actual = sourceUses(survey, bounded?.rows ?? inventory, name,
      bounded ? [...bounded.local, ...local.observations] : observed);
    return answers.map(({ item, id, query }) => ({
      item, id, query, partitions: livePin.partitions,
      replayed: canonical(query.snapshots) === canonical(seenSnapshots) &&
        !!query.fingerprint && query.fingerprint === useFingerprint(actual.query) &&
        (query.coverage !== 'complete' || livePin.partitions.every(part => {
          const index = sources.findIndex(source => source.id === part.source);
          const source = sources[index]!;
          try {
            io.sources.recheck(task, source, { phase: 'ready', source: index, cursor: 0 }, true);
            return true;
          } catch (error) {
            if (!(error instanceof Problem)) throw error;
            return false;
          }
        })),
    }));
  });
  function gaps(disclose: (question: CoverageQuestion, check: string) => string | undefined) {
    const pending = [...retained, ...items.filter(item => item.formal?.state !== 'traced' && item.disposition !== 'excluded')
      .flatMap(item => item.questions.map(question => ({ id: item.id, question })))];
    return [...new Map(pending.flatMap(({ id, question }) => {
      if (!question || !official?.hasRoot(question.root)) return [];
      const owner = disclose(question, id);
      const gap = owner && { ...question, owner };
      return gap ? [[canonical(gap), gap] as const] : [];
    })).values()];
  }
  return { sourceCoverageV, pin: livePin, restricted: !completeScope, formal: officialRef, candidateRevision,
    candidateConflicts, items, retained, queries, gaps,
    processing: task.version === runtime.version && task.guide === io.state.fingerprint() ? 'current' : 'historical',
    baselineState: sameLineage ? 'comparable' : noKnowledge ? 'unconfigured' : sameTarget && valid ? 'unrelated' : 'unavailable' };
}
