import { mergeCandidates } from '../../knowledge/merge.mjs';
import { views } from '../../knowledge/format.mjs';
import { policy } from '../../knowledge/policy.mjs';
import { advance, compare, locations, validate, type History, type Task } from './item.mjs';
import { canonical, digest, Problem } from '../../shared/values.mjs';
import { runScan } from './scan-plan.mjs';
import { unlinkedRevisions } from './source-impact.mjs';
import { review } from './review.mjs';
import { revisions, rules } from '../../knowledge/revisions.mjs';
import { incremental, feedback, uses } from './incremental.mjs';
import { judges } from '../../access/judge.mjs';
import type { Registration } from '../configuration.mjs';
import type { Ports } from '../../ports/workspace.mjs';

import { relativePath, sourceSnapshot } from '../../ports/source.mjs';
import type { Inspection, Production, ScanPlan } from './io.mjs';

export type Action = {
  command: string; task?: string; sources: string[]; source?: string; item?: string;
  path?: string; lines?: string; evidence?: string; result?: string; revision?: number;
  uses?: string; independent?: boolean;
  at?: string;
  previous?: string; feedback?: string;
  target?: string; publishRevision?: string; manifest?: string; items?: string[]; preview?: boolean;
};

type Context = {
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

function verify(context: Context, history: History, unavailablePredecessors?: Set<string>) {
  const { task, observations } = history;
  checkSources(context, task.sources);
  if (task.incremental && task.priorSources === undefined) {
    const prior = context.io.state.histories(task.workspace, task.incremental.previous)[0]?.task;
    task.priorSources = prior?.sources.filter(row => !task.sources.some(source => source.id === row.id)) ?? [];
  }
  if (task.priorSources?.length) task.incremental = undefined;
  const target = baseline(context);
  if (task.knowledge.root && (target.root !== task.knowledge.root || target.id !== task.knowledge.id)) {
    throw new Problem('out_of_scope', '知识目标已改变');
  }
  if (['denied', 'out_of_scope', 'missing', 'unreadable'].includes(target.status)) {
    throw new Problem('out_of_scope', '知识目标当前不可访问');
  }
  const gaps: string[] = [];
  if (canonical(target) !== canonical(task.knowledge)) gaps.push('知识基线已变化');
  if (task.version !== context.version || task.guide !== context.io.state.fingerprint()) gaps.push('处理版本已变化');
  for (const source of task.sources) {
    try {
      gaps.push(...context.io.sources.verify(task, source, locations(task).filter(ref => ref.source === source.id),
        observations.filter(item => item.source === source.id && !item.query), observations.some(item => !!item.query)));
    } catch (error) {
      if (!unavailablePredecessors || !source.managed || !(error instanceof Problem) || error.result !== 'stale_input') throw error;
      unavailablePredecessors.add(source.id);
      gaps.push(source.id + ' 原受管修订已不可核');
    }
  }
  return gaps;
}

function overview(history: History, gaps: string[]) {
  const { task, observations, submissions } = history;
  const step = advance(history);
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
    transfers: work ? undefined : task.scan?.transfers,
    comparison: compare(task, step.candidate?.inventory, observations),
    incremental: work ? undefined : task.incremental,
    incrementalLimit: task.priorSources?.length && !task.incremental ? '前驱资料受查看范围限制' : undefined,
  };
}

export function listTasks(context: Context) {
  return context.io.state.histories(context.current.workspace).map(history => {
    try {
      if (!history.task.scan && context.io.state.scan(history.task.workspace, history.task.task).pending()) {
        return scanOverview(context, history.task);
      }
      const summary = overview(history, verify(context, history));
      return {
        task: summary.task, goal: summary.goal, sources: summary.sources, knowledge: summary.knowledge,
        previous: summary.previous, gaps: summary.gaps, next: summary.next, conflicts: summary.conflicts.length,
        items: summary.items?.map(item => ({ item: item.item, revision: item.revision })),
      };
    } catch (error) {
      if (!(error instanceof Problem)) throw error;
      return { task: history.task.task, gaps: [error.message], next: null };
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
  return { prior, earlier, gaps, unavailable, unlinked: unlinkedRevisions(earlier, task, context.io.sources.linked) };
}

function finishScan(context: Context, task: Task, plan: ScanPlan,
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
    task.incremental = incremental(prior, task, reused, previousPages, pages, artifacts, gaps, versions, predecessor.unlinked, differences);
  }
}

function advanceScan(context: Context, task: Task, precursor?: ReturnType<typeof previousScan>) {
  const store = context.io.state.scan(task.workspace, task.task);
  const job = store.pending();
  if (!job) {
    const done = context.io.state.histories(task.workspace, task.task)[0]!;
    return { ...overview(done, verify(context, done)), result: 'waiting_for_analysis' };
  }
  scanGuard(context, job.task, true);
  const previous = precursor ?? previousScan(context, job.task, job.plan);
  const earlier = previous.earlier && { ...previous.earlier,
    sources: previous.earlier.sources.filter(source => !previous.unlinked.has(source.id) && !previous.unavailable.has(source.id)) };
  runScan(context.io, job.task, store, job.state, earlier,
    () => scanGuard(context, job.task), (fixed, reused) => {
      scanGuard(context, fixed, true);
      finishScan(context, fixed, job.plan, previous, reused);
    }, context.ports);
  const done = context.io.state.histories(task.workspace, task.task)[0]!;
  const initial = review([done], []);
  return { ...overview(done, []), plan: initial.plan, checks: initial.checks, result: 'waiting_for_analysis' };
}

function scanOverview(context: Context, task: Task) {
  scanGuard(context, task, true);
  const progress = context.io.state.scan(task.workspace, task.task).progress();
  const { root: _, ...knowledge } = task.knowledge;
  const input = digest(canonical([task.workspace, task.task, task.guide, task.knowledge, task.sources, progress]));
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
  if (ids.some(id => !context.current.sources.some(source => source.id === id))) {
    throw new Problem('invalid_arguments', '来源标识未登记');
  }
  const chosen = ids.map(id => visible(context, id));
  const task: Task = {
    task: context.io.state.newId(), item: context.io.state.newId(), workspace: context.current.workspace, goal,
    version: context.version, guide: context.io.state.fingerprint(), knowledge,
    sources: chosen.map(source => context.io.sources.fix(source)),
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

export function investigate(context: Context, action: Action, input = '') {
  if (action.command === 'build') return build(context, action, input);
  const aggregate = action.command === 'review' || action.command === 'prepare';
  const loaded = context.io.state.histories(context.current.workspace, action.task, action.item ?? action.result, aggregate);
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
  const summary = overview(history, gaps);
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
    const report = review(loaded, [...gaps, ...additional], true, previous);
    const changes = mergeCandidates(loaded, previous, context.ports?.semantics);
    const records = new Map(previous.map(page => [page.record.id, page.record]));
    const proposed = [...changes.added, ...changes.modified];
    for (const change of proposed) records.set(change.id, change.after);
    const comparison = proposed.map(change => {
      const official = current.find(page => page.record.id === change.id)?.record;
      return { id: change.id, official, before: change.before, after: change.after,
        state: canonical(official) === canonical(change.after) ? 'same' :
          canonical(official) === canonical(change.before) ? 'unchanged' : 'competing' };
    });
    let values;
    try {
      values = input ? JSON.parse(input) : {};
      if (!values || Array.isArray(values) || typeof values !== 'object') throw new Error('Invalid context');
    } catch {
      throw new Problem('invalid_arguments', '条件文件必须为 JSON 对象');
    }
    const currentRecords = new Map(current.map(page => [page.record.id, page.record]));
    for (const change of proposed) {
      currentRecords.set(change.id, change.after);
    }
    const decisions = policy([...currentRecords.values()], { at: action.at, values }, target.commit ?? 'empty');
    changes.deviations = decisions.deviations;
    if (action.command === 'prepare') {
      if (gaps.length || additional.length || changes.conflicts.length || report.checks.grid.counts.conflict ||
          report.conflicts.length || comparison.some(change => change.state === 'competing')) {
        throw new Problem('stale_input', '基线、证据或候选存在冲突，须先复核');
      }
      if (report.checks.exits.too_coarse.length || report.checks.grid.no_state.length ||
          report.checks.grid.counts.unchecked || report.checks.grid.counts.unexplained) {
        throw new Problem('stale_input', '规则仍有未核后果或缺少状态格');
      }
      if (!proposed.length) throw new Problem('invalid_arguments', '没有可准备的候选');
      const preview = views([...records.values()], null);
      const prepared = context.io.knowledge.patch(target, previous, proposed, task.sources.map(source => source.root).filter(Boolean));
      context.io.state.savePreparation(history, prepared);
      return {
        workspace: task.workspace, task: task.task, result: 'prepared', ...prepared, changes,
        preview, gaps: [...report.gaps, ...changes.pending], next: '提交既有评审流程',
      };
    }
    return {
      ...summary, ...report, next: gaps.length || additional.length ? null : summary.next,
      changes, comparison, decisions, baseline: task.knowledge.commit ?? null, official: target.commit ?? null,
      gaps: [...new Set([...report.gaps, ...changes.pending, ...decisions.pending])],
      result: changes.conflicts.length || changes.pending.length || decisions.pending.length ? 'needs_more' : report.result,
    };
  }
  if (action.independent && action.command === 'resume') {
    if (gaps.length) throw new Problem('stale_input', gaps.join('；'));
    const sources = summary.sources.map(source => ({
      ...source, paths: task.scan?.ranges.filter(row => row.source === source.id).map(row => row.path) ?? [],
    }));
    const { item, input: version, revision } = summary.next!;
    return {
      workspace: task.workspace, task: task.task, result: 'waiting_for_analysis', goal: task.goal,
      sources, next: { item, input: version, revision, question: task.goal },
      gaps: task.sources.flatMap(source => source.limits ?? []),
    };
  }
  if (action.uses) {
    if (gaps.length) throw new Problem('stale_input', gaps.join('；'));
    const rows = [...(summary.inventory ?? []), ...(summary.candidate?.inventory ?? [])];
    const members = uses(rows, action.uses);
    const query = { uses: action.uses, members: members.map(row => row.id), snapshots: summary.sources.map(source => source.version) };
    const step = context.io.state.record(task, {
      id: digest(canonical([task.task, task.item, query])), source: '', path: '', query,
    });
    return { ...summary, result: 'ok', next: step.next, query: { ...query, members, ranges: summary.ranges } };
  }
  if (action.command === 'resume' || action.command === 'status') {
    const target = baseline(context);
    const adoptionStatus = action.command === 'status' && history.prepared
      ? context.io.knowledge.adoption(history.prepared, target, context.io.knowledge.pages(target)) : undefined;
    return { ...summary, adoption: adoptionStatus, result: action.command === 'status' ? 'ok' : gaps.length ? 'paused' : 'waiting_for_analysis' };
  }
  const identity = { workspace: task.workspace, task: task.task, item: task.item };
  if (action.result) {
    const entry = submissions.find(value => value.revision === action.revision);
    if (!entry) throw new Problem('invalid_arguments', '指定修订不存在');
    const content = revisions(submissions).result.get(entry.revision!)!;
    return {
      ...identity, result: 'ok', revision: entry.revision, input: content.input, content,
      raw: entry.raw, dependencies: entry.dependencies, gaps: summary.gaps, next: summary.next,
    };
  }
  if (action.command === 'submit') {
    const proposal = validate(history, input);
    const saved = context.io.state.submit(task, input, proposal, gaps);
    const checked = saved.revision !== null && (rules(saved.candidate).length || saved.candidate?.cells?.length ||
      saved.candidate?.inventory?.length);
    const report = checked ? review([saved.history], gaps) : undefined;
    const hole = report?.checks.grid.holes[0];
    const next = hole ? { ...saved.next, question: '请核对 ' + JSON.stringify(hole) + ' 的结果与依据' } : saved.next;
    return {
      ...identity, result: saved.revision === null ? 'revision_conflict' :
        !saved.replay && rules(saved.candidate).length && report?.result === 'needs_more' ? 'needs_more' : 'accepted',
      checks: report?.checks, plan: report?.plan,
      input: proposal.input, revision: saved.revision, replay: saved.replay,
      next: gaps.length ? null : next,
      gaps: [...new Set([...saved.gaps, ...gaps, ...report?.gaps ?? [],
        ...(saved.revision === null ? ['竞争候选已保留，未覆盖当前修订'] : [])])],
    };
  }
  if (gaps.length) throw new Problem('stale_input', gaps.join('；'));
  const original = [...observations, ...locations(task)].find(value => value.id === action.evidence && value.digest);
  if (action.evidence && !original) throw new Problem('invalid_arguments', '依据未在本项登记');
  const source = task.sources.find(entry => entry.id === (original?.source ?? action.source));
  if (!source) throw new Problem('out_of_scope', '来源未在本任务授权');
  const path = original?.path ?? relativePath(action.path!);
  if (!original && 'snapshot' in source) context.io.state.scan(task.workspace, task.task).include(source, path);
  const { content, observation } = context.io.sources.read(task.task, source, path, original?.lines ?? action.lines);
  if (original && observation.id !== original.id) throw new Problem('stale_input', '证据版本不一致');
  const step = original ? advance(history) : context.io.state.record(task, observation);
  const next = action.independent
    ? { item: task.item, revision: step.next.revision, input: step.next.input, question: task.goal }
    : step.next;
  return {
    ...identity, result: content === undefined ? 'not_found' : 'ok', revision: step.next.revision,
    input: step.next.input, next, gaps: action.independent ? [] : step.gaps, source: source.id,
    path: observation.path, lines: observation.lines, version: observation.version, digest: observation.digest,
    evidence: content === undefined ? undefined : observation.id, content,
    verified: content === undefined ? undefined : { source: source.id, path: observation.path, lines: observation.lines,
      version: observation.version, digest: observation.digest },
  };
}
