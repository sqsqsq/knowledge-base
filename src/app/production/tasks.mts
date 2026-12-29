import { views } from '../../knowledge/format.mjs';
import { policy } from '../../knowledge/policy.mjs';
import { advance, compare, historySteps, localReading, locations, validate, type History, type Observation, type Task } from './item.mjs';
import { canonical, canonicalDigest, digest, Problem } from '../../shared/values.mjs';
import { runScan } from './scan-plan.mjs';
import { unlinkedRevisions } from './source-impact.mjs';
import { review } from './review.mjs';
import { exploreSources, parseExploration, type ExplorationAuthority } from './exploration.mjs';
import { reviewFeedback, sourceReadEvidence, sourceReadFeedback, sourceReadGaps, sourceReadNext } from './exploration-feedback.mjs';
import { fitsJson, reviewOutput, reviewPage, scanReviewOutput, validateReviewOutput, type ReviewOutput } from './review-output.mjs';
import { revisions, rules, type Candidate } from '../../knowledge/revisions.mjs';
import { comparisonScan, incremental, feedback } from './incremental.mjs';
import { independentMaterial, matchesUse, sourceUses } from '../../knowledge/reconstruction/source-survey.mjs';
import { compareLocalObservations } from '../../knowledge/reconstruction/local-observations.mjs';
import { findInSource, sourceSurvey, useFingerprint, verifyReading } from './survey.mjs';
import { judges } from '../../access/judge.mjs';
import type { Registration } from '../configuration.mjs';
import type { Ports } from '../../ports/workspace.mjs';

import { relativePath, sourceSnapshot } from '../../ports/source.mjs';
import type { Scan } from '../../knowledge/inventory.mjs';
import type { Inspection, Production, ReviewField, ScanPlan, ScopedRead } from './io.mjs';
import { checkedUses, conventionPreparationInput, requireCheckedUses } from './convention-use.mjs';
import { parseOrganize, readingKey, readingReport, taskReading } from '../organize.mjs';
import { coverageDelivery, preparationSelection } from './coverage-delivery.mjs';
import { mergeProductionCandidates, overlayCandidates } from './coverage.mjs';
import { shareableClaim, type AcceptedReplacement } from '../../knowledge/merge.mjs';
import { candidateContents, candidateViewRevision } from './try-read-view.mjs';
import { workingMemory, writeSummary, type WriteScope } from './write-service.mjs';
import { acceptedEvidence } from './write-store.mjs';
import type { Page, RecordPage } from '../../knowledge/records.mjs';
import { proposed, settleDomain, type Unapproved } from './domain-proposals.mjs';
import { findMember } from '../../knowledge/domain/check.mjs';
import { exactRef } from '../../knowledge/domain/statement.mjs';
import type { WriteDraftQuery } from '../../ports/authoring.mjs';
import type { WriteOutputOptions } from './write-output.mjs';

export const handover = '提交既有评审流程';

export type Action = {
  command: string; task?: string; sources: string[]; source?: string; item?: string;
  path?: string; lines?: string; evidence?: string; result?: string; revision?: number;
  uses?: string; find?: string; independent?: boolean;
  requestFile?: string;
  recover?: string;
  writeDraft?: WriteDraftQuery;
  writeOutput?: WriteOutputOptions;
  at?: string;
  review?: ReviewOutput;
  /** A preparation answered with its identity, counts and what is still open. */
  summary?: boolean;
  previous?: string; feedback?: string;
  target?: string; publishRevision?: string; manifest?: string; items?: string[]; preview?: boolean;
};

export type Context = {
  current: Registration; check: Inspection; version: string; io: Production;
  ports?: Ports;
};

function baseline({ check }: Context): Task['knowledge'] {
  const target = check.mapping.knowledge;
  if (!target) return { status: 'not_configured' };
  return { ...check.knowledge, root: check.knowledgeRoot };
}

function visible({ check }: Context, id: string) {
  const source = check.mapping.sources.find(entry => entry.id === id);
  const status = check.sources.find(entry => entry.id === id)?.status;
  if (!source || !['readable', 'empty'].includes(status ?? '')) {
    throw new Problem('out_of_scope', '来源未登记或当前不可访问');
  }
  return { ...source, root: check.sourceRoots.get(id) ?? source.root };
}

function checkSources(context: Context, sources: NonNullable<Task['priorSources']>) {
  for (const source of sources) {
    const current = visible(context, source.id);
    if (current.kind !== source.kind || current.root !== source.root) {
      throw new Problem('out_of_scope', '来源映射已改变');
    }
  }
}

export function exploreTaskSources(context: Omit<Context, 'check'>, inspect: (config: Registration) => Inspection,
    id: string, input: string, authority?: ExplorationAuthority) {
  const request = parseExploration(input);
  const store = context.io.state.scan(context.current.workspace, id);
  const fixed = store.reviewRows('ranges', task => task);
  if (!fixed) throw new Problem('stale_input', '来源清点尚未完成，请用 resume 接续');
  if (fixed.version !== context.version || fixed.guide !== context.io.state.fingerprint()) {
    throw new Problem('stale_input', '处理版本已变化');
  }
  const requested = request.action === 'read' ? request.locations.map(row => row.source) : request.source ? [request.source] : [];
  const ids = new Set(requested.length ? requested : fixed.sources.map(source => source.id));
  const selected = fixed.sources.map((source, index) => ({ source, index })).filter(({ source }) => ids.has(source.id));
  if (selected.length !== ids.size) throw new Problem('out_of_scope', '原件不在当前获准的固定来源范围');
  const current = { ...context.current, sources: context.current.sources.filter(source => ids.has(source.id)), knowledge: undefined };
  checkSources({ ...context, check: inspect(current) }, selected.map(({ source }) => source));
  for (const { source, index } of selected) {
    if (!context.io.sources.check(source, true)) throw new Problem('stale_input', '固定的来源版本不可用');
    context.io.sources.recheck(fixed, source, { phase: 'ready', source: index, cursor: 0 }, true, { allowUnavailableMembers: true });
  }
  const manifests = selected.map(({ index, source }) => store.manifest(index, source));
  return exploreSources(fixed, manifests, context.io.sources.read, request, authority);
}

function reviewTarget(context: Context, task: Task) {
  checkSources(context, task.sources);
  const target = baseline(context);
  if (task.knowledge.root && (target.root !== task.knowledge.root || target.id !== task.knowledge.id)) {
    throw new Problem('out_of_scope', '知识目标已改变');
  }
  if (['denied', 'out_of_scope', 'missing', 'unreadable'].includes(target.status)) {
    throw new Problem('out_of_scope', '知识目标当前不可访问');
  }
  return target;
}

// Check the current registration and fixed view without rereading the entire scan.
export function verifyUseCheckFrame(context: Context, task: Task) {
  const current = reviewTarget(context, task);
  if (canonical(current) !== canonical(task.knowledge) || task.version !== context.version ||
      task.guide !== context.io.state.fingerprint() || task.sources.some(source => !context.io.sources.check(source, true))) {
    throw new Problem('stale_input', '使用复核的固定输入已变化');
  }
}

export function verifyUseCheckPredecessor(context: Context, task: Task) {
  const target = reviewTarget(context, task);
  if (target.id !== task.knowledge.id || target.ref !== task.knowledge.ref) {
    throw new Problem('out_of_scope', '前驱知识范围已变化');
  }
}

export function verify(context: Context, history: History, unavailablePredecessors?: Set<string>) {
  const { task, observations } = history;
  const target = reviewTarget(context, task);
  if (task.incremental && task.priorSources === undefined) {
    const prior = context.io.state.histories(task.workspace, task.incremental.previous)[0]?.task;
    task.priorSources = prior?.sources.filter(row => !task.sources.some(source => source.id === row.id)) ?? [];
  }
  if (task.priorSources?.length) task.incremental = undefined;
  const gaps: string[] = [];
  if (canonical(target) !== canonical(task.knowledge)) gaps.push('知识基线已变化');
  if (task.version !== context.version || task.guide !== context.io.state.fingerprint()) gaps.push('处理版本已变化');
  const scanned = locations(task);
  if (task.scan && task.sources.some(source => source.managed)) {
    // A scoped result can report a linked gap supported by a different member.
    const local = new Set(scanned.map(ref => ref.id));
    const linked = new Set(task.scan.inventory.filter(row => row.kind === 'gap' && row.evidence.some(id => local.has(id)))
      .flatMap(row => row.evidence));
    for (const ref of task.scan.locations) if (linked.has(ref.id) && !local.has(ref.id)) scanned.push(ref);
  }
  // Material cited by position is kept with the accepted draft, not among the originals read one by one.
  const known = new Set([...scanned, ...observations].map(ref => ref.id));
  const cited = acceptedEvidence(history).filter(ref => !known.has(ref.id));
  for (const source of task.sources) {
    try {
      gaps.push(...context.io.sources.verify(task, source, scanned.filter(ref => ref.source === source.id),
        [...observations.filter(item => !item.query), ...cited].filter(item => item.source === source.id), observations.some(item => !!item.query)));
    } catch (error) {
      if (!unavailablePredecessors || !source.managed || !(error instanceof Problem) || error.result !== 'stale_input') throw error;
      unavailablePredecessors.add(source.id);
      gaps.push(source.id + ' 原受管修订已不可核');
    }
  }
  return gaps;
}

export function loadTaskContext(context: Context, task: string, item?: string, aggregate = false) {
  const rows = context.io.state.histories(context.current.workspace, task, item, aggregate);
  const [first] = rows;
  if (!first) throw new Problem('invalid_arguments', '任务不存在');
  if (!first.task.scan && context.io.state.scan(first.task.workspace, task).pending()) {
    throw new Problem('stale_input', '来源清点尚未完成，请用 resume 接续');
  }
  return { rows, first, gaps: rows.flatMap(row => verify(context, row)) };
}

function authoringAvailable(context: Context, histories: History[]) {
  return !context.io.authoringBlocked && (!!context.io.authoringAuthority ||
    !histories[0]!.task.sources.some(source => source.kind === 'managed'));
}

export function writeHistories(context: Context, task: string, requested: readonly string[] = []) {
  const rows = context.io.state.histories(context.current.workspace, task, undefined, true);
  const first = rows[0];
  if (!first) throw new Problem('invalid_arguments', '任务不存在');
  if (!first.task.scan && context.io.state.scan(first.task.workspace, task).pending()) {
    throw new Problem('stale_input', '来源清点尚未完成，请用 resume 接续');
  }
  const known = new Set(first.task.scan?.items.map(work => work.item));
  const loaded = new Set(rows.map(row => row.task.item));
  for (const item of new Set(requested)) {
    if (known.has(item) && !loaded.has(item)) rows.push(...context.io.state.histories(context.current.workspace, task, item));
  }
  return rows;
}

export function authoringIdentity(context: Context) {
  if (!['empty', 'resolved'].includes(context.check.knowledge.status)) return undefined;
  return context.ports?.authoring?.identity ?? (!context.io.authoringAuthority && !context.io.authoringBlocked ?
    context.check.mapping.authoring?.identity : undefined);
}

/** Who decides on judgements about objects. A managed workspace takes this from its trusted installation, never from its own settings. */
function domainPolicy(context: Context) {
  return context.ports?.authoring?.domain ?? (context.io.managed ? undefined : context.check.mapping.domain ?? undefined);
}

function domainProposals(context: Context, { workspace, task }: Task) {
  return proposed((context.io.state.write?.list(workspace, task) ?? []).filter(row => row.task === task).flatMap(row => row.receipts));
}

/** What this task may judge about objects, and the judgements that stand so far. Undefined where nobody decides on them. */
export function domainStanding(context: Context, task: Task) {
  const policy = domainPolicy(context);
  if (!policy) return;
  const rows = new Map<string, Unapproved>((context.io.knowledge.domain?.(task.knowledge).statements ?? []).map(row => [row.id, row]));
  const refused: Unapproved[] = [];
  for (const [id, row] of domainProposals(context, task)) if (!row.dropped) rows.set(id, row.statement); else if (!rows.has(id)) refused.push(row.statement);
  const [gone, statements] = [true, false].map(withdrawn => [...rows.values()].filter(row => (row.state === 'withdrawn') === withdrawn));
  return { policy, statements: statements!, refused: [...refused, ...gone!] };
}

/** Undefined while neither this task nor K makes any judgement about objects. */
function domainReview(context: Context, task: Task, target: Task['knowledge'], records: RecordPage[]) {
  const formal = context.io.knowledge.domain?.(target);
  const pending = domainProposals(context, task);
  if (!formal || !pending.size && !formal.statements.length && !formal.problems.length) return;
  const policy = domainPolicy(context);
  const { ready, rows } = settleDomain({ pending, official: formal.statements, history: formal.history, records, policy,
    broken: new Set(formal.problems.map(({ path }) => path.slice(path.lastIndexOf('/') + 1).replace(/\.json$/i, ''))) });
  return { ready, view: { policy: policy ?? null, statements: rows, ...(formal.problems.length ? { unreadable: formal.problems } : {}) } };
}

function authoringScope(context: Context, histories: History[], baseline: Page[], gaps: string[]): WriteScope {
  const access = context.io.authoringAccess;
  const visible = access ? histories.filter(history => access.has(history.task.item)) : histories;
  const first = histories[0]?.task;
  const proposals = first && [...domainProposals(context, first).values()].map(row => [row.digest, !!row.dropped]);
  return { histories: visible, baseline, gaps,
    ...(proposals?.length ? { proposals: canonicalDigest(proposals) } : {}),
    domain() {
      const formal = context.io.knowledge.domain?.(first!.knowledge);
      return { official: formal?.statements ?? [], history: formal?.history, spaces: domainPolicy(context)?.spaces };
    },
    hiddenSubmissions: access && histories.some(history => !access.has(history.task.item) &&
      history.submissions.some(row => row.revision !== null)),
    catalog: histories[0]?.task.scan?.items.map(work => work.item).sort(),
    identity: authoringIdentity(context), vocabulary: context.ports?.semantics,
    authority: context.io.authoringAuthority, access, conventions: context.io.conventions,
    canInspectSource: ({ task }) => !access || context.io.authoringOriginals?.has(task.item) === true,
    evidenceText({ task }, reference) {
      const source = task.sources.find(source => source.id === reference.source);
      if (!source) return undefined;
      const { observation, content } = context.io.sources.read(task.task, source, reference.path, reference.lines);
      return observation.id === reference.id && observation.digest === reference.digest &&
        observation.version === reference.version ? content : undefined;
    },
    locate({ task }, position) {
      // Answering by position opens the original, so a grant to edit the draft is not enough.
      if (access && !context.io.authoringOriginals?.has(task.item)) return '当前未获准读取任务来源，不能按行段引用原件';
      const source = position.source === undefined && task.sources.length === 1 ? task.sources[0] :
        task.sources.find(source => source.id === position.source);
      if (!source) return (position.source === undefined ? '请写明来源' : '本任务没有来源 ' + position.source) +
        '，例如 source(' + task.sources[0]?.id + ')/' + position.path + '。可用来源：' + task.sources.map(source => source.id).join('、');
      try {
        const path = relativePath(position.path);
        if ('snapshot' in source) context.io.state.scan(task.workspace, task.task).include(source, path);
        const { observation, content } = context.io.sources.read(task.task, source, path, position.lines);
        return content === undefined || !observation.digest || !observation.version ? '固定来源中没有 ' + path : observation;
      } catch (error) {
        if (!(error instanceof Problem)) throw error;
        return position.path + '#L' + position.lines + '：' + error.message;
      }
    },
  };
}

export function loadWriteScope(context: Context, task: string, requested?: readonly string[]) {
  const rows = writeHistories(context, task, requested);
  if (!authoringAvailable(context, rows)) throw new Problem('out_of_scope', '当前未获准编写任务或回读编写回执');
  const allowed = context.io.authoringAccess;
  const gaps = rows.filter(row => !allowed || allowed.has(row.task.item)).flatMap(row => verify(context, row));
  return authoringScope(context, rows, context.io.knowledge.pages(rows[0]!.task.knowledge), gaps);
}

function overview(history: History, gaps: string[], step = advance(history), withComparison = true,
    incremental = history.task.incremental) {
  const { task, observations, submissions } = history;
  const { root: _, ...knowledge } = task.knowledge;
  const sources = task.sources.map(source => ({
    id: source.id, kind: source.kind, commit: source.commit,
    version: sourceSnapshot(source),
    selection: source.selection?.version,
  }));
  const conflicts = submissions.filter(entry => entry.revision === null).map(entry => JSON.parse(entry.raw));
  const work = task.scan?.items.find(item => item.item === task.item);
  const inventory = task.scan?.inventory.filter(row => !work || work.rows.includes(row.id));
  const proof = locations(task);
  const reading = localReading([history]);
  return {
    task: task.task, workspace: task.workspace, goal: task.goal, version: task.version,
    processing: task.guide,
    sources, knowledge, previous: step.previous, candidate: step.candidate, conflicts,
    observations, gaps: [...step.gaps, ...gaps], next: gaps.length ? null : step.next,
    inventory, facts: task.scan?.facts.filter(fact => !work || fact.evidence.some(id => work.evidence.includes(id))),
    locations: proof, items: task.scan?.items.map(item => ({
      ...(work && item !== work ? { item: item.item } : item), revision: history.revisions?.[item.item] ?? 0,
    })),
    ranges: task.scan?.ranges,
    localObservations: task.scan?.localObservations,
    localReading: reading.observations.length || reading.limits.length ? reading : undefined,
    localComparison: withComparison && reading.observations.length ?
      compareLocalObservations(task.scan?.localObservations ?? [], reading.observations) : undefined,
    transfers: work ? undefined : task.scan?.transfers,
    comparison: withComparison ? compare(task, step.candidate?.inventory, observations) : undefined,
    incremental: work ? undefined : incremental,
    incrementalLimit: task.priorSources?.length && !task.incremental ? '前驱资料受查看范围限制' : undefined,
  };
}

export function listTasks(context: Context) {
  const workspace = context.current.workspace;
  return context.io.state.taskIds(workspace).map(({ id, large }) => {
    try {
      if (large) {
        const ready = context.io.state.scan(workspace, id).readySummary();
        if (ready) {
          const { task, item } = ready;
          const { root: _, ...knowledge } = task.knowledge;
          reviewTarget(context, task);
          for (const source of task.sources) {
            if (!context.io.sources.check(source, true)) throw new Problem('stale_input', '固定的来源提交不可用');
          }
          return { task: id, goal: task.goal, knowledge, next: null, result: 'ready',
            gaps: ['完整任务需分段复核'], nextReview: item ? 'review --section /items' : 'review --section /ranges' };
        }
      }
      const history = context.io.state.histories(workspace, id)[0]!;
      if (!history.task.scan && context.io.state.scan(workspace, id).pending()) {
        return scanOverview(context, history.task);
      }
      const gaps = verify(context, history);
      const { task } = history;
      const { root: _, ...knowledge } = task.knowledge;
      const step = advance(history);
      const { evidence: _proof, ...next } = step.next;
      const items = task.scan?.items;
      return {
        task: id, goal: task.goal, sources: task.sources.map(source => ({ id: source.id, kind: source.kind,
          commit: source.commit, version: sourceSnapshot(source), selection: source.selection?.version })), knowledge,
        previous: step.previous, gaps: gaps.length ? gaps : step.gaps.slice(0, 8), next: gaps.length ? null : next,
        conflicts: history.submissions.filter(entry => entry.revision === null).length,
        itemCount: items?.length, items: items && items.length <= 100 ?
          items.map(item => ({ item: item.item, revision: history.revisions?.[item.item] ?? 0 })) : undefined,
        nextReview: items && (items.length > 100 || step.gaps.length > 8) ? 'review --summary' : undefined,
      };
    } catch (error) {
      return { task: id, gaps: [error instanceof Problem ? error.message : '任务当前无法完整读取，可按编号检查或重新清点'], next: null };
    }
  });
}

function scanGuard(context: Context, task: Task, checkCommits = false) {
  checkSources(context, task.sources);
  for (const source of task.sources) {
    if (!context.io.sources.check(source, checkCommits)) throw new Problem('stale_input', '固定的来源提交不可用');
  }
  if (task.version !== context.version || task.guide !== context.io.state.fingerprint() ||
      canonical(baseline(context)) !== canonical(task.knowledge)) {
    throw new Problem('stale_input', '清点输入的基线或处理版本已变化，请重新建立调查');
  }
}

function previousScan(context: Context, task: Task, plan: ScanPlan) {
  const ids = new Set(task.sources.map(source => source.id));
  const prior = plan.previous ? context.io.state.histories(context.current.workspace, plan.previous, undefined, true) : [];
  if (plan.previous && !prior[0]?.task.scan) throw new Problem('invalid_arguments', '未找到可核对的前驱任务');
  let earlier = prior[0]?.task;
  let gaps: string[] = [];
  const unavailable = new Set<string>();
  if (earlier && earlier.sources.some(source => !ids.has(source.id))) {
    task.priorSources = earlier.sources.filter(source => !ids.has(source.id))
      .map(({ id, root, kind }) => ({ id, root, kind }));
    earlier = undefined;
  }
  if (earlier) {
    try {
      gaps = prior.flatMap(history => verify(context, history, unavailable));
    } catch (error) {
      if (!(error instanceof Problem && error.result === 'out_of_scope')) throw error;
      task.priorSources = earlier.sources.map(({ id, root, kind }) => ({ id, root, kind }));
      earlier = undefined;
    }
  }
  const unlinked = unlinkedRevisions(earlier, task, context.io.sources.linked);
  const store = earlier && context.io.state.scan(earlier.workspace, earlier.task);
  // Validation above uses the original authorized work and source view. Keep only its history
  // and source headers while the successor links, and fetch reused members by their partition.
  if (earlier && store?.readySummary()) {
    return { prior: prior.map(row => ({ ...row, task: { ...row.task, scan: undefined } })),
      earlier: { ...earlier, scan: undefined }, store, gaps, unavailable, unlinked };
  }
  return { prior: earlier ? prior : [], earlier, store: undefined, gaps, unavailable, unlinked };
}

function finishScan(context: Context, task: Task, store: ReturnType<Production['state']['scan']>, plan: ScanPlan,
    predecessor: ReturnType<typeof previousScan>, reused: string[]) {
  const { earlier, prior, gaps } = predecessor;
  if (earlier) {
    task.priorSources = [];
    const artifacts = (plan.feedback ?? []) as ReturnType<typeof feedback>;
    const pages = context.io.knowledge.pages(task.knowledge);
    const previousPages = canonical(task.knowledge) === canonical(earlier.knowledge) ? pages : context.io.knowledge.pages(earlier.knowledge);
    const versions = new Set([earlier.knowledge.commit, task.knowledge.commit]);
    for (const ref of artifacts.flatMap(item => item.refs)) {
      const parts = ref.split('/');
      const version = parts[0]!;
      if (parts.length !== 3 || versions.has(version) || !task.knowledge.root || !task.knowledge.commit ||
          !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(version)) continue;
      if (context.io.knowledge.historical(task.knowledge.root, version, task.knowledge.commit)) {
        versions.add(version);
      }
    }
    const differences = context.io.sources.differences(earlier.sources, task.sources);
    const containsEvidence = pages.some(({ record }) => record.type === 'Evidence');
    const withQueries = !!earlier.incremental?.queries?.length || prior.some(row => row.observations.some(entry => entry.query));
    const before = predecessor.store?.project(parts => comparisonScan(parts, containsEvidence, false)) ?? earlier.scan;
    const after = store.project(parts => comparisonScan(parts, false, withQueries));
    task.incremental = incremental([{ ...prior[0]!, task: { ...earlier, scan: before } }, ...prior.slice(1)],
      { ...task, scan: after }, reused, previousPages, pages, artifacts, gaps, versions, predecessor.unlinked, differences);
  }
}

function largeReady(context: Context, id: string) {
  const workspace = context.current.workspace;
  if (context.io.state.taskIds(workspace, id)[0]?.large) return context.io.state.scan(workspace, id).readySummary();
}

function comparisonForOutput(context: Context, task: Task) {
  if (!task.incremental || task.incremental.work !== undefined) return task.incremental;
  const work = context.io.state.scan(task.workspace, task.task).comparison((_task, _revision, _count, rows) => {
    const work: NonNullable<NonNullable<Task['incremental']>['work']> = [];
    rows({ source: 0, chunk: 0, offset: 0 }, value => {
      work.push(value as typeof work[number]);
      return true;
    });
    return work;
  });
  return work ? { ...task.incremental, work } : task.incremental;
}

function readyOverview(context: Context, brief: NonNullable<ReturnType<typeof largeReady>>,
    command: 'build' | 'resume' | 'status') {
  const { task, progress, item, itemCount } = brief;
  const history = item && context.io.state.histories(task.workspace, task.task, item)[0];
  const gaps = command === 'build' ? [] : verify(context, history || { task, observations: [], submissions: [] });
  if (command !== 'build') for (const [source, fixed] of task.sources.entries()) {
    try {
      context.io.sources.recheck(task, fixed, { phase: 'ready', source, cursor: 0 }, true, { allowUnavailableMembers: true });
    } catch (error) {
      if (!(error instanceof Problem && error.result === 'stale_input')) throw error;
      gaps.push(error.message);
    }
  }
  const step = history && advance(history);
  const { root: _, ...knowledge } = task.knowledge;
  return {
    task: task.task, workspace: task.workspace, goal: task.goal, knowledge, progress, itemCount,
    sources: task.sources.map(source => ({ id: source.id, kind: source.kind, commit: source.commit,
      version: sourceSnapshot(source), selection: source.selection?.version })),
    result: command === 'status' ? 'ok' : gaps.length ? 'paused' : 'waiting_for_analysis',
    next: gaps.length ? null : step ? sourceReadNext(step.next) : undefined,
    locations: history ? locations(history.task).slice(0, 8) : undefined,
    adoption: command === 'status' && history && history.prepared ? adoption(context, history) : undefined,
    limited: true, gaps: [...new Set(gaps), '清点与关联已完成，可分段查看工作项或来源范围'],
    nextReview: item ? 'review --section /items' : 'review --section /ranges',
  };
}

function advanceScan(context: Context, task: Task, precursor?: ReturnType<typeof previousScan>) {
  const store = context.io.state.scan(task.workspace, task.task);
  const job = store.pending();
  if (!job) {
    const brief = largeReady(context, task.task);
    if (brief) return readyOverview(context, brief, 'resume');
    const done = context.io.state.histories(task.workspace, task.task)[0]!;
    const gaps = verify(context, done);
    return { ...overview(done, gaps, undefined, true, comparisonForOutput(context, done.task)), result: 'waiting_for_analysis' };
  }
  scanGuard(context, job.task, true);
  const previous = precursor ?? previousScan(context, job.task, job.plan);
  const earlier = previous.earlier && { ...previous.earlier,
    sources: previous.earlier.sources.filter(source => !previous.unlinked.has(source.id) && !previous.unavailable.has(source.id)) };
  const previousStore = previous.store;
  const ordinals = new Map(previous.earlier?.sources.map((source, index) => [source.id, index]));
  runScan(context.io, job.task, store, job.state, earlier,
    () => scanGuard(context, job.task), (fixed, reused) => {
      scanGuard(context, fixed, true);
      finishScan(context, fixed, store, job.plan, previous, reused);
    }, context.ports, previousStore && ((source, paths) => previousStore.memberScan(ordinals.get(source)!, paths)));
  const brief = largeReady(context, task.task);
  if (brief) {
    context.io.captureUseCheck?.({ kind: 'scan-ready', task: task.task });
    return readyOverview(context, brief, 'build');
  }
  const done = context.io.state.histories(task.workspace, task.task)[0]!;
  const step = advance(done);
  const initial = review([done], [], false, [], step);
  if (done.task.scan) context.io.captureUseCheck?.({ kind: 'scan-ready', task: done.task.task });
  return { ...overview(done, [], step, true, comparisonForOutput(context, done.task)),
    plan: initial.plan, checks: initial.checks, result: 'waiting_for_analysis' };
}

function scanOverview(context: Context, task: Task) {
  scanGuard(context, task, true);
  const progress = context.io.state.scan(task.workspace, task.task).progress();
  const { root: _, ...knowledge } = task.knowledge;
  const input = digest(canonical([task.workspace, task.task, task.guide, task.knowledge, task.sources, progress,
    ...(task.convention ? [task.convention] : [])]));
  return {
    workspace: task.workspace, task: task.task, goal: task.goal, knowledge, progress, result: 'waiting_for_scan',
    sources: task.sources.map(({ id, kind, commit }) => ({ id, kind, commit })),
    gaps: ['来源清点尚未完成'],
    next: { kind: 'scan', item: task.item, input, revision: progress.revision, question: '接续来源清点' },
  };
}

function build(context: Context, action: Action, goal: string) {
  const ids = action.sources;
  if (!goal.trim()) throw new Problem('invalid_arguments', '需要明确调查目标');
  const knowledge = baseline(context);
  if (!['not_configured', 'empty', 'resolved'].includes(knowledge.status)) {
    if (['denied', 'out_of_scope'].includes(knowledge.status)) {
      throw new Problem('out_of_scope', '知识目标超出获准范围');
    }
    throw new Problem('stale_input', '无法固定知识基线');
  }
  if (!ids.length && knowledge.status !== 'resolved') throw new Problem('invalid_arguments', '只从正式知识建立任务，需要已登记并有内容的知识仓');
  if (ids.some(id => !context.current.sources.some(source => source.id === id))) {
    throw new Problem('invalid_arguments', '来源标识未登记');
  }
  const chosen = ids.map(id => visible(context, id));
  const task: Task = {
    task: context.io.state.newId(), item: context.io.state.newId(), workspace: context.current.workspace, goal,
    version: context.version, guide: context.io.state.fingerprint(), knowledge,
    sources: chosen.map(source => context.io.sources.fix(source)),
    ...(context.io.conventions?.selected && { convention: context.io.conventions.selected }),
  };
  let artifacts: ReturnType<typeof feedback> | undefined;
  if (action.feedback) {
    try {
      artifacts = feedback(context.io.state.feedbackText(action.feedback));
    } catch {
      throw new Problem('invalid_arguments', '无法读取反馈登记');
    }
  }
  const plan: ScanPlan = { previous: action.previous, feedback: artifacts };
  const previous = previousScan(context, task, plan);
  context.io.state.create(task, plan);
  return advanceScan(context, task, previous);
}

function reviewConditions(input: string) {
  try {
    const values = input ? JSON.parse(input) : {};
    if (!values || Array.isArray(values) || typeof values !== 'object') throw new Error('Invalid context');
    return values;
  } catch {
    throw new Problem('invalid_arguments', '条件文件必须为 JSON 对象');
  }
}

const storedReviewFields = new Set(['/facts', '/locations', '/ranges', '/localObservations', '/items']);

function pagedComparison(context: Context, id: string, action: Action, input: string,
    options: ReviewOutput & { section: string }) {
  const values = reviewConditions(input);
  const scan = context.io.state.scan(context.current.workspace, id);
  const path = '/incremental/work';
  return scan.comparison((task, state, count, rows) => {
    const target = reviewTarget(context, task);
    for (const [index, source] of task.sources.entries()) {
      if (!context.io.sources.check(source, true)) throw new Problem('stale_input', '固定的来源提交不可用');
      context.io.sources.recheck(task, source, { phase: 'ready', source: index, cursor: 0 }, true);
    }
    const revision = digest(canonical([task.workspace, task.task, task.guide, context.io.state.fingerprint(),
      task.knowledge, target, action.at, values, task.sources, state]));
    if (options.section === path) return scanReviewOutput(task.workspace, task.task, options, revision, rows);
    const details = new Map([[path, { section: path, kind: 'array', total: count }]]);
    let work: unknown = null;
    if (options.section.startsWith(path + '/')) {
      const ordinal = options.section.slice(path.length + 1).split('/')[0]!;
      if (!/^(?:0|[1-9]\d*)$/.test(ordinal) || Number(ordinal) >= count) throw new Problem('invalid_arguments', '评审分段不存在');
      rows({ source: 0, chunk: Number(ordinal), offset: 0 }, value => {
        work = { [ordinal]: value };
        return false;
      });
    }
    return reviewPage({ workspace: task.workspace, task: task.task, result: 'ok',
      incremental: { ...task.incremental, work } }, options, revision, details);
  });
}

function candidateUseInput(candidate: Candidate | undefined) {
  const claims = candidate?.claims?.filter(shareableClaim) ?? [];
  const inventory = candidate?.inventory?.filter(row => row.kind === 'state' || (row.kind === 'event' && claims.length > 0)) ?? [];
  return [claims, inventory, candidate?.recordEdits ?? []];
}

export function investigate(context: Context, action: Action, input = '') {
  if (action.command === 'build') return build(context, action, input);
  if (action.command === 'review') {
    validateReviewOutput(action.review ?? {});
    const section = action.review?.section;
    const root = section?.split('/').slice(0, 2).join('/');
    if (action.task && !action.item && section && root === '/incremental') {
      const page = pagedComparison(context, action.task, action, input, { ...action.review, section });
      if (page) return page;
    }
    if (action.task && !action.item && root && storedReviewFields.has(root)) {
      const values = reviewConditions(input);
      const scan = context.io.state.scan(context.current.workspace, action.task);
      const page = scan.reviewRows(root.slice(1) as ReviewField, (task, state, rows) => {
        const target = reviewTarget(context, task);
        for (const [index, source] of task.sources.entries()) {
          if (!context.io.sources.check(source, true)) throw new Problem('stale_input', '固定的来源提交不可用');
          context.io.sources.recheck(task, source, { phase: 'ready', source: index, cursor: 0 }, true);
        }
        if (section !== root) return;
        const revision = digest(canonical([task.workspace, task.task, task.guide, context.io.state.fingerprint(),
          task.knowledge, target, action.at, values, task.sources, state]));
        return scanReviewOutput(task.workspace, task.task, action.review!, revision, rows);
      });
      if (page) return page;
    }
  }
  if (action.task && !action.item && !action.uses && !action.independent &&
      (action.command === 'status' || action.command === 'resume')) {
    const brief = largeReady(context, action.task);
    if (brief) return readyOverview(context, brief, action.command);
  }
  const aggregate = action.command === 'review' || action.command === 'prepare';
  const scopedRead: ScopedRead | undefined = action.command === 'read' && action.item && !action.result &&
    !action.independent && !action.find && !action.review?.section ?
    { source: action.source, path: action.path?.replaceAll('\\', '/'), evidence: action.evidence } : undefined;
  const loaded = context.io.state.histories(context.current.workspace, action.task, action.item ?? action.result, aggregate, scopedRead);
  const [history] = loaded;
  if (!history) throw new Problem('invalid_arguments', '任务不存在');
  const { task, observations, submissions } = history;
  if (!task.scan && context.io.state.scan(task.workspace, task.task).pending()) {
    if (action.command === 'status') return scanOverview(context, task);
    if (action.command === 'resume' && !action.item && !action.uses && !action.independent) return advanceScan(context, task);
    throw new Problem('stale_input', '来源清点尚未完成，请用 resume 接续');
  }
  if ((action.item ?? action.result ?? task.item) !== task.item) {
    throw new Problem('invalid_arguments', '工作项与任务不一致');
  }
  const gaps = verify(context, history);
  if (action.command === 'read' && !action.result) return readOriginal(context, action, history, gaps, scopedRead);
  const calculation = action.command === 'review' ? historySteps() : undefined;
  const currentStep = calculation?.advance(history) ?? advance(history);
  if (action.uses) return reverseQuery(context, history, currentStep, gaps, action.uses, action.review ?? {});
  if (action.independent && action.command === 'resume') return resumeRaw(context, history, currentStep, gaps, action.review ?? {});
  const completeReport = !action.item && (action.command === 'status' || action.command === 'resume' ||
    action.command === 'review' && !action.review?.section && !action.review?.summary && !largeReady(context, task.task));
  const summary = overview(history, gaps, currentStep, !aggregate,
    completeReport ? comparisonForOutput(context, task) : task.incremental);
  if (action.command === 'judge') {
    if (gaps.length) throw new Problem('stale_input', gaps.join('；'));
    let request;
    try {
      request = JSON.parse(input);
    } catch {
      throw new Problem('invalid_arguments', '判定输入必须是 JSON 对象');
    }
    const frame = { scope: task.workspace, snapshot: summary.next!.input };
    const records = task.sources.flatMap(source => (source.selection?.records ?? []).map(row => ({
      ...row, source: source.id, ref: observations.find(entry =>
        entry.source === source.id && entry.path === row.path && !entry.lines && entry.digest)?.id,
    })));
    const result = judges(request, frame, ref => {
      const original = observations.find(row => row.id === ref && row.digest);
      const source = task.sources.find(row => row.id === original?.source);
      if (!original || !source) throw new Problem('out_of_scope', '依据未在本项登记');
      const current = context.io.sources.read(task.task, source, original.path, original.lines);
      if (current.observation.id !== original.id) throw new Problem('stale_input', '依据版本已变化');
      try {
        const data = JSON.parse(current.content!);
        return { ...data, locator: source.id + '/' + original.path + '@' + original.version };
      } catch {
        throw new Problem('invalid_arguments', '依据未提供可核实的结构化观察');
      }
    }, { sources: task.sources.map(source => source.id), records,
      known: new Set(observations.filter(row => row.digest).map(row => row.id)) });
    return { workspace: task.workspace, task: task.task, item: task.item, result: 'ok', ...frame, ...result };
  }
  if (aggregate) {
    const additional = loaded.slice(1).flatMap(item => verify(context, item));
    const target = baseline(context);
    const previous = context.io.knowledge.pages(task.knowledge);
    const current = canonical(target) === canonical(task.knowledge) ? previous : context.io.knowledge.pages(target);
    const replacements: AcceptedReplacement[] = [];
    const changes = mergeProductionCandidates(loaded, previous, context.ports,
      action.command === 'prepare' && context.io.captureUseCheck ? pair => replacements.push(pair) : undefined);
    const report = review(loaded, [...gaps, ...additional], true, previous, currentStep, overlayCandidates(previous, changes));
    const assessedCoverage = context.io.coverage?.(context.check, loaded, { previous, current, changes });
    const { gaps: _audienceOnly, ...coverageDetails } = assessedCoverage ?? {};
    const delivery = assessedCoverage && coverageDelivery(assessedCoverage);
    const proposed = [...changes.added, ...changes.modified];
    const { eligible, held, records, limits } = preparationSelection(current, changes, delivery);
    const comparison = proposed.map(change => {
      const official = current.find(page => page.record.id === change.id)?.record;
      return { id: change.id, official, before: change.before, after: change.after,
        state: canonical(official) === canonical(change.after) ? 'same' :
          canonical(official) === canonical(change.before) ? 'unchanged' : 'competing' };
    });
    const values = reviewConditions(action.command === 'prepare' ? '' : input);
    const currentRecords = new Map(current.map(page => [page.record.id, page.record]));
    for (const change of proposed) {
      currentRecords.set(change.id, change.after);
    }
    const decisions = policy([...currentRecords.values()], { at: action.at, values }, target.commit ?? 'empty');
    changes.deviations = decisions.deviations;
    if (action.command === 'prepare') {
      const steps = loaded.map(advance);
      const conventionUses = steps.flatMap(({ candidate, next }, index) => {
        const entry = loaded[index]!;
        const uses = candidate?.conventionUses ?? [];
        requireCheckedUses(entry, uses, next, context.io.conventions);
        return uses.map(use => ({ ...use, item: entry.task.item }));
      });
      if (gaps.length || additional.length || changes.conflicts.length || report.checks.grid.counts.conflict ||
          report.conflicts.length || comparison.some(change => change.state === 'competing')) {
        throw new Problem('stale_input', '基线、证据或候选存在冲突，须先复核');
      }
      const numericLimit = report.checks.grid.limits.find(limit => limit.numeric);
      if (report.checks.exits.too_coarse.length || report.checks.grid.no_state.length ||
          report.checks.grid.counts.unchecked || report.checks.grid.counts.unexplained || numericLimit) {
        throw new Problem('stale_input', numericLimit?.why ?? '规则仍有未核后果或缺少状态格');
      }
      const domain = domainReview(context, task, target, records);
      const waiting = domain?.view.statements.filter(row => row.state === 'held') ?? [];
      if (!proposed.length && !domain?.ready.length) throw new Problem('invalid_arguments', '没有可准备的候选' +
        waiting.map(row => '；' + row.id + '：' + row.reasons!.join('，')).join(''));
      if (!eligible.length && !domain?.ready.length) throw new Problem('stale_input', '本次变更的证据或依赖未闭合，请查看评审的拟准备范围');
      const [present, kept] = [current.map(page => page.record), records].map(rows => new Map(rows.map(page => [page.id, page])));
      // Taking the old wording away while its successor cannot stand would leave earlier references with nowhere to go.
      const stranded = (domain?.view.statements ?? []).filter(({ state, statement }) => ['held', 'recheck'].includes(state) && statement.kind === 'evolution' && statement.sources.some(({ ref }) => {
        const id = exactRef.exec(ref)![2]!;
        return findMember(present!, id) && !findMember(kept!, id);
      }));
      if (stranded.length) throw new Problem('stale_input', '本次会撤下旧内容，但它的去向还不能成立。' + stranded.map(row => row.id + '：' + row.reasons!.join('，')).join('；') +
        '。请先解决，或撤回这条去向后只交付撤下');
      const selectedIds = new Set(eligible.map(change => change.id));
      const selectedChange = ({ id }: { id: string }) => selectedIds.has(id);
      const preview = views(records, null);
      const selectedDecisions = policy(records, { at: action.at, values }, target.commit ?? 'empty');
      const request = input.trim() ? parseOrganize(input) : undefined;
      if (request && (request.action === 'verify' || request.records || request.target !== target.id || request.base !== (target.commit ?? null))) {
        throw new Problem('stale_input', '随任务准备的组织请求须针对本次知识目标与当前基线');
      }
      const { plan: reading, gap: unread } = taskReading(context.io.knowledge.reading, { target, pages: current, layout: request?.layout, records,
        paths: new Map([...current.map(page => [page.record.id, page.path] as const), ...eligible.map(change => [change.id, change.path] as const)]), statements: domain?.ready });
      const organized = reading && { ...readingReport(reading), previewDigest: readingKey(target, reading, eligible) };
      if (request?.action === 'preview') {
        return { workspace: task.workspace, task: task.task, result: 'ok', action: 'preview', target: target.id, base: target.commit ?? null,
          reading: organized, preparation: { eligible: eligible.map(row => row.id), held: [...held].sort(), limits },
          gaps: unread ? [unread] : [], next: '确认后带同一 layout 与 previewDigest 执行 prepare' };
      }
      if (request && (!organized || request.previewDigest !== organized.previewDigest || reading.problems.length)) {
        throw new Problem('stale_input', organized && reading.problems.length ? '组织方案仍有问题，请按预览修正' : '方案、基线或本次记录与预览时不同，请重新预览');
      }
      const prepared = context.io.knowledge.patch(target, current, eligible, task.sources.map(source => source.root).filter(Boolean), reading, domain?.ready);
      prepared.conventionInput = conventionPreparationInput(steps.map(step => step.next), conventionUses);
      prepared.key = digest(canonical([prepared.key, prepared.conventionInput]));
      if (conventionUses.length) prepared.conventionUses = conventionUses;
      if (delivery) {
        prepared.coverage = { ...delivery, held: [...held].sort() };
        prepared.key = digest(canonical([prepared.key, delivery.fingerprint, prepared.coverage.held]));
      } else if (held.size) {
        prepared.held = [...held].sort();
        prepared.key = digest(canonical([prepared.key, prepared.held]));
      }
      context.io.state.savePreparation(loaded, prepared);
      context.io.captureUseCheck?.({ kind: 'prepared', task: task.task, key: prepared.key, official: current,
        eligible, records, held: [...held], replacements });
      return {
        workspace: task.workspace, task: task.task, result: 'prepared', ...prepared, reading: organized,
        changes: held.size ? { ...changes, added: changes.added.filter(selectedChange), modified: changes.modified.filter(selectedChange),
          deviations: selectedDecisions.deviations } : changes,
        preview, decisions: selectedDecisions, gaps: [...report.gaps, ...changes.pending, ...(unread ? [unread] : []),
          ...(reading?.conflicts.length ? ['部分阅读页有人工改动或同名文件，已保留原件，这些页尚未随知识更新'] : []),
          ...(held.size || delivery?.pending.length ? ['部分内容仍待核对，请查看准备回执'] : [])],
        preparation: { eligible: eligible.map(row => row.id), held: [...held].sort(), limits },
        ...(domain && { domain: prepared.domain?.map(file => { const row = domain.view.statements.find(row => row.id === file.id && row.state === 'eligible'); return { ...file, says: row?.says, impact: row?.impact }; }),
          domainHeld: waiting.map(({ id, says, reasons }) => ({ id, says, reasons })),
          ...(domain.view.unreadable && { domainUnreadable: domain.view.unreadable }),
          domainRecheck: domain.view.statements.filter(row => row.state === 'recheck').map(({ id, says, reasons }) => ({ id, says, reasons })) }),
        sourceChecks: report.sourceChecks?.counts, next: handover,
      };
    }
    let trial: object = { state: 'unavailable' };
    const trialTarget = task.knowledge.root && task.knowledge.id && task.knowledge.ref;
    const contents = !action.review?.section && !context.io.trialBlocked && !gaps.length && !additional.length &&
      (trialTarget || context.io.captureUseCheck) ? candidateContents(context, loaded, previous, changes) : undefined;
    if (contents && trialTarget) {
      trial = { state: contents.uncompiled ? 'unavailable' : contents.blocked.size || contents.pending ? 'limited' : 'readable',
        revision: candidateViewRevision(contents), contentRevision: contents.contentRevision,
        answered: context.io.state.trialReviewed?.(task.workspace, task.task, contents.contentRevision) ?? false };
    }
    const section = action.review?.section;
    const write = context.io.state.write && authoringAvailable(context, loaded) &&
      (!section || section === '/writeRevision' || section.startsWith('/writeReferences'))
      ? writeSummary(authoringScope(context, loaded, previous, [...gaps, ...additional]), calculation) : undefined;
    const store = context.io.state.write;
    const working = store && authoringAvailable(context, loaded) && (!section || section === '/working' || section.startsWith('/working/'))
      ? workingMemory(store, authoringScope(context, loaded, previous, [...gaps, ...additional]), calculation) : undefined;
    const memory = working && (section || working.questions.length + working.corrections.length) ? { goal: task.goal, ...working } : undefined;
    const currentFeedback = !section || section === '/current' || section.startsWith('/current/')
      ? reviewFeedback(loaded, report, changes, [...gaps, ...additional], context.io.sources.read) : undefined;
    const domain = !section || section === '/domain' || section.startsWith('/domain/') ? domainReview(context, task, target, records)?.view : undefined;
    const output = {
      ...summary, ...report, ...write, working: memory, domain, current: currentFeedback, sourceCoverage: assessedCoverage && coverageDetails,
      preparation: { eligible: eligible.map(row => row.id), held: [...held].sort(), limits },
      next: gaps.length || additional.length ? null : summary.next,
      changes, comparison, decisions, baseline: task.knowledge.commit ?? null, official: target.commit ?? null,
      gaps: [...new Set([...report.gaps, ...changes.pending, ...decisions.pending])],
      result: changes.conflicts.length || changes.pending.length || decisions.pending.length || delivery?.pending.length
        ? 'needs_more' : report.result,
    };
    const revision = digest(canonical([task.workspace, task.task, task.guide, context.io.state.fingerprint(),
      task.knowledge, target, action.at, values, [...gaps, ...additional], task.sources.map(source => [
        source.id, sourceSnapshot(source), source.selection, source.managed?.scope,
      ]), delivery?.fingerprint, context.check.mapping.authoring, context.ports?.authoring?.identity, ...(domain && section ? [domainPolicy(context) ?? null] : []),
      ...(memory && section ? [canonicalDigest(memory)] : []), ...(domain && section ? [canonicalDigest(domain)] : []), loaded.map(item => [item.task.item, item.observations.map(row => row.id),
        item.submissions.map(row => [row.revision, digest(row.raw)])])]));
    const response = reviewOutput(output, action.review ?? {}, revision, () => {
      if (!summary.incremental || summary.incremental.work !== undefined) return [];
      return context.io.state.scan(task.workspace, task.task).comparison((_task, _revision, total) =>
        [{ section: '/incremental/work', kind: 'array', total }]) ?? [];
    });
    if (section) return response;
    context.io.captureUseCheck?.({ kind: 'reviewed', task: task.task, rows: loaded, official: previous, candidate: contents });
    const writeReferences = 'writeReferences' in response ? response.writeReferences : write?.writeReferences.slice(0, 16)
      .filter(reference => fitsJson(reference, 2048));
    return { ...response, trial, writeRevision: write?.writeRevision, writeReferences,
      writeReferencesTotal: write?.writeReferences.length };
  }
  if (action.command === 'resume' || action.command === 'status') {
    const adoptionStatus = action.command === 'status' && history.prepared
      ? adoption(context, history) : undefined;
    return { ...summary, adoption: adoptionStatus, result: action.command === 'status' ? 'ok' : gaps.length ? 'paused' : 'waiting_for_analysis' };
  }
  const identity = { workspace: task.workspace, task: task.task, item: task.item };
  if (action.result) {
    const entry = submissions.find(value => value.revision === action.revision);
    if (!entry) throw new Problem('invalid_arguments', '指定修订不存在');
    const content = revisions(submissions).result.get(entry.revision!)!;
    return {
      ...identity, result: 'ok', revision: entry.revision, input: content.input, content,
      raw: entry.raw, dependencies: entry.dependencies, gaps: summary.gaps,
      next: summary.next && sourceReadNext(summary.next),
    };
  }
  if (action.command === 'submit') {
    const proposal = validate(history, input, batch => verifyReading(context.io.sources, history, batch));
    requireCheckedUses(history, proposal.conventionUses, currentStep.next, context.io.conventions);
    const saved = context.io.state.submit(task, input, proposal, gaps);
    if (context.io.captureUseCheck && saved.revision !== null && saved.revision === saved.next.revision) {
      const before = saved.replay ? revisions(saved.history.submissions).result.get(saved.revision - 1) : currentStep.candidate;
      if (canonical(candidateUseInput(before)) !== canonical(candidateUseInput(saved.candidate))) {
        context.io.captureUseCheck({ kind: 'candidate-saved', task: task.task });
      }
    }
    const checked = saved.revision !== null && (proposal.localDependencies?.length || rules(saved.candidate).length || saved.candidate?.cells?.length ||
      saved.candidate?.inventory?.length);
    const report = checked ? review([saved.history], gaps) : undefined;
    const hole = report?.checks.grid.holes[0];
    const next = hole ? { ...saved.next, question: '请核对 ' + JSON.stringify(hole) + ' 的结果与依据' } : saved.next;
    return {
      ...identity, result: saved.revision === null ? 'revision_conflict' :
        !saved.replay && rules(saved.candidate).length && report?.result === 'needs_more' ? 'needs_more' : 'accepted',
      checks: report?.checks, plan: report?.plan, sourceChecks: report?.sourceChecks?.counts,
      input: proposal.input, revision: saved.revision, replay: saved.replay,
      next: gaps.length ? null : next,
      gaps: [...new Set([...saved.gaps, ...gaps, ...report?.gaps ?? [],
        ...(saved.revision === null ? ['竞争候选已保留，未覆盖当前修订'] : [])])],
    };
  }
  return readOriginal(context, action, history, gaps, scopedRead, currentStep);
}

function readOriginal(context: Context, action: Action, history: History, gaps: string[], scopedRead?: ScopedRead,
    currentStep?: ReturnType<typeof advance>) {
  const { task, observations } = history;
  const identity = { workspace: task.workspace, task: task.task, item: task.item };
  if (gaps.length) throw new Problem('stale_input', gaps.join('；'));
  if (action.command === 'read' && !action.independent && action.review?.section) {
    return sourceReadEvidence(identity, (currentStep ?? advance(history)).next, action.review);
  }
  const original = [...observations, ...locations(task), ...localReading([history]).locations]
    .find(value => value.id === action.evidence && value.digest);
  if (action.evidence && !original) throw new Problem('invalid_arguments', '依据未在本项登记');
  const source = task.sources.find(entry => entry.id === (original?.source ?? action.source));
  if (!source) throw new Problem('out_of_scope', '来源未在本任务授权');
  const path = original?.path ?? relativePath(action.path!);
  // A read without registration keeps the input from before any scoped member is included.
  const existing = original || action.find ? currentStep ?? advance(history) : undefined;
  if (!original && 'snapshot' in source) context.io.state.scan(task.workspace, task.task).include(source, path);
  const { content, observation, coverage } = context.io.sources.read(task.task, source, path, original?.lines ?? action.lines);
  if (original && observation.id !== original.id) throw new Problem('stale_input', '证据版本不一致');
  const search = action.find && content !== undefined
    ? findInSource(content, action.find, observation.lines, coverage?.remaining) : undefined;
  let feedbackScan = task.scan;
  let dependencyScan = task.scan;
  if (scopedRead) {
    const snapshot = sourceSnapshot(source);
    const cached = scopedRead.scan === undefined ? task.scan : scopedRead.scan;
    dependencyScan = cached ?? undefined;
    feedbackScan = readFeedbackScan(cached, observation, snapshot);
    if (!feedbackScan && scopedRead.scan !== undefined && content !== undefined && observation.digest && observation.version) {
      const positioned = context.io.state.scan(task.workspace, task.task).readContext(observation);
      dependencyScan = positioned;
      feedbackScan = readFeedbackScan(positioned, observation, snapshot);
    }
  }
  const step = existing ?? context.io.state.record(task, observation);
  const next = action.independent
    ? { item: task.item, revision: step.next.revision, input: step.next.input, question: task.goal }
    : sourceReadNext(step.next);
  return {
    ...identity, result: content === undefined ? 'not_found' : 'ok', revision: step.next.revision,
    input: step.next.input, next, ...(action.independent ? { gaps: [] } : sourceReadGaps(step.gaps)), source: source.id,
    current: action.independent ? undefined :
      sourceReadFeedback(source, observation, content, coverage, feedbackScan, observations, action.find,
        source.managed || source.selection ? feedbackScan : dependencyScan),
    path: observation.path, lines: observation.lines, version: observation.version, digest: observation.digest,
    evidence: content === undefined || action.find ? undefined : observation.id,
    content: action.find ? undefined : content, coverage, search,
    verified: content === undefined ? undefined : { source: source.id, path: observation.path, lines: observation.lines,
      version: observation.version, digest: observation.digest },
  };
}

export function readFeedbackScan(scan: Scan | null | undefined, at: Observation, snapshot: string) {
  if (!scan || !at.digest) return;
  const sameFile = (value: { source?: string; path?: string }) => value.source === at.source && value.path === at.path;
  const range = scan.ranges.find(value => sameFile(value) && value.snapshot === snapshot);
  if (!range) return;
  const [first = 1, last = Infinity] = at.lines?.split('-').map(Number) ?? [];
  const locations = scan.locations.filter(ref => {
    const [from, to] = ref.lines?.split('-').map(Number) ?? [];
    return sameFile(ref) && ref.version === at.version && from !== undefined && to !== undefined && from >= first && to <= last;
  });
  const verified = new Set(locations.map(ref => ref.id));
  const visible = (point: { evidence: string[] }) => point.evidence.length > 0 && point.evidence.every(id => verified.has(id));
  const facts = scan.facts.filter(row => sameFile(row) && visible(row));
  const guards = new Set(facts.filter(fact => fact.op === 'guard').map(fact => fact.id));
  const inventory = scan.inventory.filter(row => sameFile(row) && visible(row)).map(row => {
    if (!at.lines || row.kind !== 'exit') return row;
    // The exit's evidence pins the return span. Its accumulated effects can use earlier statements.
    const when = row.when?.filter(([guard]) => guards.has(guard));
    if (Number(row.origin?.split(':')[0]) >= first && when?.length === row.when?.length) return row;
    return { ...row, did: undefined, effects: undefined, when };
  });
  return { ranges: [range], items: [], locations, inventory, facts };
}

function adoption(context: Context, history: History) {
  const prepared = history.prepared!;
  const byItem = Map.groupBy(prepared.conventionUses ?? [], use => use.item);
  for (const [item, uses] of byItem) {
    const current = item === history.task.item ? history :
      context.io.state.histories(history.task.workspace, history.task.task, item)[0]!;
    if (!checkedUses(current, uses, advance(current).next, context.io.conventions)) {
      return { result: 'recheck', records: [] };
    }
  }
  const target = baseline(context);
  const pages = context.io.knowledge.pages(target);
  const reading = prepared.reading && context.io.knowledge.reading?.check(target, pages, prepared.reading);
  const status = { ...context.io.knowledge.adoption(prepared, target, pages), ...(reading && { reading }) };
  if (!prepared.coverage || !context.io.coverage) return status;
  const rows = context.io.state.histories(history.task.workspace, history.task.task, undefined, true);
  const assessment = context.io.coverage(context.check, rows);
  const original = new Map(prepared.coverage.checks.map(row => [row.id, row]));
  const held = new Set(prepared.coverage.held);
  return { ...status, coverage: { preparation: prepared.key, formal: assessment.formal,
    restricted: assessment.restricted, retained: assessment.retained,
    checks: assessment.items.filter(item => item.questions.length || item.disposition !== 'unresolved').map(item => {
      const prior = original.get(item.id);
      const withheld = item.candidate?.members.some(member => held.has(member.record));
      const candidate = withheld ? 'held' : prior?.candidate;
      const firstDifference = candidate && candidate !== 'unobserved'
        ? candidate !== 'traced' ? 'candidate' : item.formal && item.formal.state !== 'traced' ? 'formal' : undefined
        : undefined;
      return { id: item.id, candidate, formal: item.formal, firstDifference,
        recovered: !!firstDifference && item.formal?.state === 'traced', questions: item.questions };
    }) } };
}

function resumeRaw(context: Context, history: History, step: ReturnType<typeof advance>, gaps: string[], options: ReviewOutput) {
  if (gaps.length) throw new Problem('stale_input', gaps.join('；'));
  validateReviewOutput(options);
  const { task } = history;
  const store = context.io.state.scan(task.workspace, task.task);
  const stored = task.scan?.items.some(work => work.item === task.item) ? store.surveyInput() : undefined;
  const sources = stored?.sources ?? task.sources;
  const ranges = stored?.ranges ?? task.scan?.ranges ?? [];
  verifySurveyAccess(context, task, sources);
  const material = independentMaterial(sourceSurvey(task.guide, sources, ranges), task.goal);
  const { item, input, revision } = step.next;
  const response = {
    workspace: task.workspace, task: task.task, result: 'waiting_for_analysis', goal: task.goal,
    next: { item, input, revision, question: task.goal },
    investigation: task.scan?.items.find(row => row.item === item)?.investigation,
    gaps: sources.flatMap(source => source.limits ?? []).slice(0, 8),
  };
  if (options.section) return { ...reviewOutput({ ...response, material }, options, step.next.input), ...response };
  const listed = material.partitions.map(({ source: id, snapshot: version, members }) =>
    ({ id, version, paths: members.map(row => row.path) }));
  if (fitsJson([listed, material], 512 * 1024)) return { ...response, sources: listed, material };
  return { ...response, material: {
    question: task.goal, processing: task.guide, limited: true, section: '/material/partitions',
  } };
}

function verifySurveyAccess(context: Context, task: Task, sources: Task['sources']) {
  for (const [index, source] of sources.entries()) {
    if ('snapshot' in source && source.files && !source.commit) {
      context.io.sources.recheck(task, source, { phase: 'ready', source: index, cursor: 0 }, true);
    }
  }
}

function reverseQuery(context: Context, history: History, current: ReturnType<typeof advance>,
    gaps: string[], name: string, options: ReviewOutput) {
  if (gaps.length) throw new Problem('stale_input', gaps.join('；'));
  validateReviewOutput(options);
  const { task } = history;
  const store = context.io.state.scan(task.workspace, task.task);
  const stored = task.scan?.items.some(work => work.item === task.item) ? store.surveyInput(name) : undefined;
  const sources = stored?.sources ?? task.sources;
  const ranges = stored?.ranges ?? task.scan?.ranges ?? [];
  verifySurveyAccess(context, task, sources);
  const local = [...stored?.local ?? task.scan?.localObservations ?? [], ...localReading([history]).observations];
  const answer = sourceUses(sourceSurvey(task.guide, sources, ranges), stored?.rows ?? task.scan?.inventory ?? [], name, local);
  const reading = (current.candidate?.inventory ?? []).filter(row => matchesUse(row, name));
  const readings = new Map(reading.map(row => [row.id, row]));
  const comparison = reading.length ? compare(task, reading, history.observations) : undefined;
  const plans = new Map(comparison?.pairs.map(({ scan, read }) => [scan, readings.get(read)?.plan]));
  const members = answer.members.map(row => plans.get(row.id) ? { ...row, plan: plans.get(row.id) } : row);
  const query: NonNullable<History['observations'][number]['query']> = {
    uses: name, members: answer.query.members.map(row => row.id), snapshots: answer.scope.map(part => part.snapshot),
    coverage: answer.query.coverage === 'complete' ? 'complete' : 'limited', fingerprint: useFingerprint(answer.query),
  };
  const identity = { task: task.task, workspace: task.workspace, item: task.item, result: answer.status };
  const details = { ...query, members, scope: answer.scope, unresolved: answer.unresolved, ranges, reading,
    localMatches: answer.localMatches };
  const sections = [
    { section: '/query/members', total: members.length },
    { section: '/query/scope', total: answer.scope.length },
    { section: '/query/unresolved', total: answer.unresolved.length },
    { section: '/query/ranges', total: ranges.length },
    { section: '/query/reading', total: reading.length },
    { section: '/query/localMatches', total: answer.localMatches.length },
  ];
  const brief = { uses: name, coverage: query.coverage, sections };
  const revision = digest(canonical([identity, query.fingerprint, query.snapshots, current.next.revision,
    reading, answer.localMatches.map(row => row.id)]));
  const page = options.section ? reviewOutput({ ...identity, query: details }, options, revision) : undefined;
  const saved = context.io.state.record(task, {
    id: digest(canonical([task.task, task.item, query])), source: '', path: '', query,
  });
  if (!page) context.io.captureUseCheck?.({ kind: 'source-lookup', task: task.task, literal: name,
    coverage: query.coverage!, members: members.length, localMatches: answer.localMatches.length });
  const { evidence: _, ...next } = saved.next;
  const response = { ...identity, next, gaps: saved.gaps.slice(0, 8) };
  if (page) return { ...page, ...response, query: brief };
  if (fitsJson(details, 512 * 1024)) return { ...response, query: details };
  const partial = fitsJson([members, answer.scope, answer.unresolved, answer.localMatches], 256 * 1024)
    ? { members, scope: answer.scope, unresolved: answer.unresolved, localMatches: answer.localMatches } : {};
  return { ...response, query: { ...brief, ...partial, limited: true } };
}
