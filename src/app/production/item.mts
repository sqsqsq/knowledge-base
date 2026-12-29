import { advance as advanceInvestigation } from '../../investigation/advance.mjs';
import { canonical, canonicalDigest, digest, Problem } from '../../shared/values.mjs';
export { canonical, digest, Problem } from '../../shared/values.mjs';
import type { Prepared } from './io.mjs';
import { scanEvidence, type Scan, type Row, type Work } from '../../knowledge/reconstruction/inventory.mjs';
import type { EvidenceLocation } from '../../knowledge/reconstruction/model.mjs';
import { conventionUseKey, merge, revisions, rules, type Candidate } from '../../knowledge/revisions.mjs';
import { ordinaryKey } from '../../knowledge/reconstruction/revisions.mjs';
import { actions, asList, domain, states } from '../../knowledge/grid.mjs';
import type { Values } from '../../knowledge/rules.mjs';
import type { Page } from '../../knowledge/records.mjs';
import { names as distinctNames, validSlots, validSupport } from '../../knowledge/model/result-support.mjs';
import { agreesWithAxes, rangePredicate, splitConditions, validRange } from '../../knowledge/model/numeric-conditions.mjs';
import { intersect } from '../../knowledge/judgment/conditions.mjs';
import { all, normalizeEffect, scalar, type Effect } from '../../knowledge/model/semantics.mjs';
import type { Incremental } from '../../investigation/incremental.mjs';
import type { LocalObservation, LocalObservations } from '../../knowledge/reconstruction/local-observations.mjs';
import { parseConventionUses, type TaskConvention } from './convention-use.mjs';

export type SourceVersion = {
  id: string;
  root: string;
  kind: 'git' | 'directory' | 'managed';
  managed?: import('../../ports/source.mjs').SourcePin;
  members?: Record<string, import('../../ports/source.mjs').SourceMember>;
  commit?: string;
  files?: Record<string, string | null>;
  limits?: string[];
  skipped?: Record<string, string>;
  selection?: import('../../ports/workspace.mjs').SourceSelection;
};

export type Task = {
  workspace: string;
  task: string;
  item: string;
  goal: string;
  version: string;
  guide: string;
  convention?: TaskConvention;
  sources: SourceVersion[];
  scan?: Scan;
  incremental?: Omit<Incremental, 'work'> & Partial<Pick<Incremental, 'work'>>;
  priorSources?: Pick<SourceVersion, 'id' | 'root' | 'kind'>[];
  knowledge: { status: string; id?: string; root?: string; ref?: string; commit?: string };
};

export type Observation = EvidenceLocation & {
  query?: { uses: string; members: string[]; snapshots: string[];
    coverage?: 'complete' | 'limited'; fingerprint?: string };
  local?: LocalObservation;
  localLimit?: string;
};

export type Submission = {
  revision: number | null;
  raw: string;
  dependencies: Observation[];
};

export type History = {
  task: Task; observations: Observation[]; submissions: Submission[];
  revisions?: Record<string, number>;
  prepared?: Prepared;
};

export function localReading(histories: History[]) {
  const records = histories.flatMap(history =>
    history.submissions.filter(row => row.revision !== null).flatMap(row => row.dependencies));
  const observations = [...new Map(records.flatMap(row => row.local ? [[row.id, row.local] as const] : [])).values()];
  const cited = new Set(observations.flatMap(row => row.evidence));
  for (const history of histories) {
    for (const row of history.submissions) {
      if (row.revision === null || !(JSON.parse(row.raw) as Candidate).authoring) continue;
      for (const dependency of row.dependencies) if (dependency.digest) cited.add(dependency.id);
    }
  }
  return {
    observations,
    locations: [...new Map(records.filter(row => cited.has(row.id)).map(row => [row.id, row])).values()],
    limits: [...new Set(records.flatMap(row => row.localLimit ? [row.localLimit] : []))],
  };
}

export function locations(task: Task) {
  return scanEvidence(task.scan, task.item);
}

export function compare(task: Task, reading: Row[] | undefined, observations: Observation[]) {
  if (!reading || !task.scan) return undefined;
  const work = task.scan.items.find(item => item.item === task.item);
  const scanned = task.scan.inventory.filter(row => !work || work.rows.includes(row.id));
  const names = (row: Row) => [row.kind, row.entry, row.name, row.owner, row.on, row.uses, row.way, row.version];
  const refs = new Map([...task.scan.locations, ...observations].map(ref => [ref.id, ref]));
  const guards = new Map(task.scan.facts.filter(fact => fact.op === 'guard').map(fact => [fact.id, fact.test]));
  function overlap(row: Row, other: Row) {
    if (other.line !== undefined && row.line !== other.line) return false;
    return other.evidence.some(id => {
      const ref = refs.get(id);
      if (!ref || ref.source !== row.source || ref.path !== row.path) return false;
      if (!ref.lines || row.line === undefined) return true;
      const [start, end] = ref.lines.split('-').map(Number);
      return row.line >= start! && row.line <= end!;
    });
  }
  const result = { onlyScan: [] as string[], onlyRead: [] as string[], changed: [] as string[], matched: [] as string[],
    pairs: [] as { scan: string; read: string }[] };
  const values = (item: Row) => {
    const conditions = item.kind === 'event' && item.by === 'scan' && item.when
      ? item.when.map(([id, yes]) => (yes ? '' : '非 ') + guards.get(id)) : item.conditions;
    return [item.returns, item.did, item.values, item.result, item.kind === 'message' ? item.keys : undefined,
      conditions, item.where, item.why, item.affects, item.observedEffect, item.exitWhen, item.exitState, item.stateless];
  };
  const remaining = new Set(scanned);
  const pending = new Set(reading);
  const byIdentity = Map.groupBy(scanned, row => canonical(names(row)));
  const equal = (row: Row, other: Row) => canonical(values(row)) === canonical(values(other));
  const precise = (row: Row, other: Row) => other.line !== undefined && other.line === row.line ||
    !!other.clause && other.clause === row.clause;
  for (const match of [(a: Row, b: Row) => precise(a, b) && equal(a, b), equal, precise, () => true]) {
    for (const other of pending) {
      const matches = (byIdentity.get(canonical(names(other))) ?? []).filter(row => remaining.has(row) &&
        overlap(row, other) && match(row, other));
      if (matches.length !== 1) continue;
      const row = matches[0]!;
      const group = equal(row, other) ? result.matched : result.changed;
      if (group === result.matched) result.pairs.push({ scan: row.id, read: other.id });
      group.push(row.id);
      remaining.delete(row);
      pending.delete(other);
    }
  }
  result.onlyScan = [...remaining].map(row => row.id);
  result.onlyRead = [...pending].map(row => row.id);
  return result;
}

function historyInput(task: Task, observations: Observation[], work: Work | undefined) {
  return work
    ? digest(canonical([task.workspace, task.task, task.version, task.guide, task.knowledge, work, observations,
      ...(task.convention ? [task.convention] : [])]))
    : canonicalDigest([task, observations]);
}

export function acceptedRevision(submissions: readonly Submission[]) {
  return submissions.findLast(entry => entry.revision !== null)?.revision ?? 0;
}

// Use within one loaded scope. Plans change submissions, but share the loaded task and observations.
export function historySteps() {
  const tasks = new WeakMap<Task, WeakMap<Observation[], string>>();
  function input({ task, observations }: History) {
    let byObservation = tasks.get(task);
    if (!byObservation) {
      byObservation = new WeakMap();
      tasks.set(task, byObservation);
    }
    const known = byObservation.get(observations);
    if (known !== undefined) return known;
    const fresh = historyInput(task, observations, task.scan?.items.find(item => item.item === task.item));
    byObservation.set(observations, fresh);
    return fresh;
  }
  return {
    guard: (history: History) => ({ item: history.task.item, input: input(history), revision: acceptedRevision(history.submissions) }),
    advance: (history: History) => advanceHistory(history, input(history)),
  };
}

export function advance(history: History) {
  return advanceHistory(history);
}

function advanceHistory({ task, observations, submissions }: History, boundInput?: string) {
  const accepted = submissions.filter(entry => entry.revision !== null);
  const last = accepted.at(-1);
  const candidate = revisions(accepted).current;
  const work = task.scan?.items.find(item => item.item === task.item);
  const evidence = [...new Set([...locations(task), ...observations].filter(entry => entry.digest).map(entry => entry.id))];
  const input = boundInput ?? historyInput(task, observations, work);
  const previous = accepted.map(entry => ({
    item: task.item, revision: entry.revision, input: JSON.parse(entry.raw).input,
  }));
  const gaps = [
    '候选待核实，尚未验证规则覆盖范围',
    ...(!task.scan ? [] : task.scan.inventory.filter(row => row.kind === 'gap' &&
      (!work || row.evidence.some(id => work.evidence.includes(id))))
      .map(row => row.where + ' ' + row.why)),
    ...task.sources.flatMap(source => source.limits ?? []),
    ...task.sources.flatMap(source => source.skipped ? [] : Object.entries(source.files ?? {})
      .filter(([, version]) => version === null)
      .map(([path]) => source.id + ' 建任务时未读取 ' + path)),
    ...observations.filter(entry => !entry.digest && !entry.query).map(entry => entry.source + ' 未找到 ' + entry.path),
    ...(candidate?.unknown ?? []),
  ];
  const revision = last?.revision ?? 0;
  const step = { item: task.item, revision, input };
  const claim = (value: string) => ({ id: task.item, claim: value, outcome: 'supported' as const });
  const earlier = candidate && advanceInvestigation(undefined, {
    step: { ...step, input: candidate.input }, obligations: [claim(candidate.input)],
  }).checkpoint;
  const transition = advanceInvestigation(earlier ?? undefined, {
    step, obligations: [claim(input)],
    actions: [{ id: task.item, item: task.item, kind: 'agent', reason: work?.question ?? task.goal, equivalence: input }],
    capabilities: ['agent'],
  });
  if (transition.reopened.length) gaps.push('取证范围已变化，前一修订待复核');
  const next = {
    ...transition.checkpoint.step, question: transition.next[0]!.reason, evidence,
  };
  return { next, previous, gaps, candidate };
}

function invalid(message: string): never {
  throw new Problem('invalid_arguments', message);
}

function object(value: unknown, fields: string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !fields.includes(key))) invalid('候选字段无效或未提供');
  return value as Record<string, unknown>;
}

function text(value: unknown) {
  if (typeof value !== 'string' || !value.trim()) invalid('候选缺少必要文字');
  return value;
}

function list(value: unknown) {
  if (!Array.isArray(value)) invalid('候选集合格式无效');
  return value as unknown[];
}

export function validate(history: History, raw: string, readLocal?: (batch: unknown) => LocalObservations,
    authored?: { baseline: readonly Page[]; dependencies: readonly Observation[] }) {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    invalid('候选文件不是完整 JSON');
  }
  const data = object(value, ['workspace', 'task', 'item', 'input', 'revision', 'claims', 'decisions', 'unknown', 'inventory', 'cells',
    'withdraw', 'localObservations', 'conventionUses', 'authoring', 'recordEdits']);
  if (data.authoring !== undefined && (data.authoring !== true || !authored) || data.recordEdits !== undefined && !authored) {
    invalid('此修订须经业务编写入口核对');
  }
  const { task, observations } = history;
  if (data.workspace !== task.workspace || data.task !== task.task || data.item !== task.item) {
    throw new Problem('out_of_scope', '候选与工作区、任务或工作项不一致');
  }
  const input = text(data.input);
  const revision = data.revision;
  const conventionUses = parseConventionUses(data.conventionUses);
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) {
    invalid('修订号无效');
  }
  let local: LocalObservations | undefined;
  if (data.localObservations !== undefined) {
    if (!readLocal) invalid('当前入口无法核实通读原文');
    local = readLocal(data.localObservations);
  }
  const refs = [...locations(task), ...observations, ...localReading([history]).locations, ...local?.locations ?? [],
    ...authored?.dependencies ?? []];
  const known = new Set(refs.filter(entry => entry.digest).map(entry => entry.id));
  const witnesses = new Map(refs.map(entry => [entry.id, entry]));
  function citations(value: unknown) {
    const ids = list(value);
    if (!ids.length || ids.some(id => !known.has(text(id)))) invalid('缺少本项已登记的依据');
  }
  const claims = list(data.claims ?? []).map(value => object(value,
    ['subject', 'kind', 'scope', 'text', 'evidence', 'form', 'detail']));
  const subjects = new Set([...claims.map(claim => text(claim.subject)),
    ...authored?.baseline.map(page => page.record.id) ?? []]);
  for (const claim of claims) {
    text(claim.kind);
    text(claim.scope);
    text(claim.text);
    citations(claim.evidence);
    switch (claim.form ?? 'claim') {
      case 'claim':
        if (claim.detail !== undefined) invalid('普通主张仅支持文字说明');
        break;
      case 'object': {
        const detail = object(claim.detail, ['type', 'name', 'identity', ...authored ? ['renamed', 'aliases'] : []]);
        text(detail.type);
        text(detail.name);
        if (detail.renamed !== undefined && detail.renamed !== true) invalid('显示名修订格式无效');
        list(detail.aliases ?? []).forEach(text);
        if (detail.identity !== undefined) {
          const identity = object(detail.identity, ['namespace', 'key', 'period']);
          text(identity.namespace);
          text(identity.key);
          text(identity.period);
        }
        break;
      }
      case 'field': {
        const detail = object(claim.detail, ['name', 'value', 'unit', 'scope', 'replaces']);
        text(detail.name);
        for (const key of ['unit', 'scope', 'replaces']) if (detail[key] !== undefined) text(detail[key]);
        if (detail.value === undefined) invalid('字段缺少值');
        break;
      }
      case 'link': {
        const detail = object(claim.detail, ['rel', 'to', 'role', 'scope']);
        for (const key of ['role', 'scope']) if (detail[key] !== undefined) text(detail[key]);
        text(detail.rel);
        if (!subjects.has(text(detail.to))) invalid('关系目标未在本次候选中登记');
        break;
      }
      case 'rule': {
        const detail = object(claim.detail, ['applies_to', 'controls', 'branches', 'stateless', 'approval', 'unknown']);
        text(detail.controls);
        const subjects = asList(detail.applies_to as string | string[]);
        if (!subjects.length) invalid('规则缺少适用对象');
        subjects.forEach(text);
        if (detail.stateless !== undefined) text(detail.stateless);
        if (detail.approval !== undefined) {
          const approval = object(detail.approval, ['authority', 'scope', 'from', 'until']);
          text(approval.scope);
          for (const key of ['authority', 'from', 'until']) {
            if (approval[key] != null) text(approval[key]);
          }
        }
        const branches = list(detail.branches);
        const ids = new Set<string>();
        for (const value of branches) {
          const branch = object(value, ['id', 'exit', 'event', 'state', 'when', 'effect', 'evidence',
            'depends_on', 'premises', 'order', 'replaces', 'applies_to', 'stage', 'stageEvidence', 'replaceWhole',
            'text', 'revises', 'support']);
          const id = text(branch.id);
          if (ids.has(id)) invalid('分支编号重复');
          ids.add(id);
          text(branch.exit);
          if (branch.event !== undefined) text(branch.event);
          if (branch.applies_to !== undefined) {
            const uses = asList(branch.applies_to as string | string[]);
            if (!uses.length || !uses.every(use => subjects.includes(text(use)))) invalid('条款用途须属于规则已登记的用途');
          }
          if (branch.state !== undefined) {
            if (detail.stateless || !list(branch.state).length) invalid('状态声明冲突或为空');
            list(branch.state).forEach(text);
          }
          conditions(branch.when, !!authored);
          branchEffect(branch.effect, Boolean(authored));
          citations(branch.evidence);
          if (branch.support !== undefined &&
              !validSupport(branch.support, Object.keys(normalizeEffect(branch.effect) ?? {}), branch.evidence as string[])) {
            invalid('分项依据须对应实际结果，且与分支已登记引用一致');
          }
          if (branch.stage !== undefined || branch.stageEvidence !== undefined) {
            if (!authored) invalid('阶段须经业务编写入口核对原位依据');
            text(branch.stage);
            citations(branch.stageEvidence);
            if (!list(branch.stageEvidence).every(ref => list(branch.evidence).includes(ref))) {
              invalid('阶段依据须与分支同版保存');
            }
          }
          list(branch.depends_on ?? []).forEach(text);
          list(branch.premises ?? []).forEach(text);
          if (branch.order !== undefined) text(branch.order);
          if (branch.text !== undefined) text(branch.text);
          if (branch.revises !== undefined) {
            if (!authored) invalid('精确订正须经业务编写入口');
            text(branch.revises);
          }
          if (branch.replaces !== undefined) text(branch.replaces);
          if (branch.replaceWhole !== undefined && (!authored || branch.replaceWhole !== true || !branch.replaces)) {
            invalid('完整订正须经编写入口选定正式前版');
          }
        }
        const limits = new Set<string>();
        for (const value of list(detail.unknown ?? [])) {
          const limit = object(value, ['id', 'text', 'affects', 'evidence', 'slots']);
          const id = text(limit.id);
          if (limits.has(id)) invalid('公开限制编号重复');
          limits.add(id);
          text(limit.text);
          if (!list(limit.affects).length) invalid('公开限制缺少受影响分支');
          list(limit.affects).forEach(text);
          if (limit.slots !== undefined && (!distinctNames(limit.affects) || !distinctNames(limit.slots))) {
            invalid('分项限制须保留分支及非空结果项范围');
          }
          citations(limit.evidence);
        }
        break;
      }
      default:
        invalid('暂不支持该候选形态');
    }
  }
  const decisions = list(data.decisions ?? []);
  for (const value of decisions) {
    const decision = object(value, ['topic', 'scope', 'status', 'basis', 'reason', 'owner']);
    text(decision.topic);
    text(decision.scope);
    text(decision.reason);
    citations(decision.basis);
    const status = text(decision.status);
    if (!['待决定', '待确认', '排除', '临时选择', '临时意见', '暂定'].includes(status)) {
      invalid('当前只接受待核处置，不能自报批准');
    }
    if (status === '待决定' || decision.owner !== undefined) text(decision.owner);
  }
  const unknown = list(data.unknown ?? []).map(text);
  const inventory = list(data.inventory ?? []);
  const ids = new Set<string>();
  for (const value of inventory) {
    const row = object(value, ['id', 'kind', 'by', 'evidence', 'entry', 'name', 'source', 'how', 'line',
      'clause', 'returns', 'did', 'owner', 'values', 'on', 'conditions', 'uses', 'result', 'plan',
      'version', 'way', 'keys', 'reply', 'where', 'why', 'affects',
      ...authored ? ['scope', 'stateless', 'event', 'forEvent', 'exitWhen', 'exitState', 'observedEffect'] : []]);
    const id = text(row.id);
    if (row.by !== 'read' || ids.has(id)) invalid('通读清单须独立编号并标为 read');
    ids.add(id);
    citations(row.evidence);
    if (list(row.evidence).some(id => ![...observations, ...authored?.dependencies ?? []].some(entry => entry.id === id && entry.digest))) {
      invalid('通读清单须引用本项实际读取的原文');
    }
    const required: Record<string, string[]> = {
      entry: ['name', 'source', 'how'], exit: row.observedEffect ? ['entry', 'event', 'on', 'scope'] : ['entry', 'returns'], state: ['owner'],
      event: ['name', 'on'], use: ['entry', 'uses', 'result', 'plan'],
      message: ['name', 'way'], gap: ['where', 'why', 'affects'],
    };
    const fields = required[text(row.kind)];
    if (!fields || !Array.isArray(fields)) invalid('未知清单类型');
    fields.forEach(key => text(row[key]));
    if (row.kind === 'exit') {
      if (!row.clause && !(typeof row.line === 'number' && Number.isSafeInteger(row.line) && row.line > 0)) {
        invalid('出口缺少行号或条款');
      }
      if (row.observedEffect) {
        branchEffect(row.observedEffect, true);
        conditions(row.exitWhen, true);
        list(row.exitState ?? []).forEach(text);
      } else list(row.did).forEach(text);
      if (typeof row.line === 'number' && !list(row.evidence).some(id => {
        const ref = witnesses.get(text(id));
        if (!ref?.lines) return true;
        const [start, end] = ref.lines.split('-').map(Number);
        return (row.line as number) >= start! && (row.line as number) <= end!;
      })) invalid('出口行号超出证据范围');
    }
    if (row.kind === 'state') {
      list(row.values ?? []).forEach(text);
      if (row.stateless !== undefined) {
        text(row.stateless);
        if (list(row.values ?? []).length) invalid('无关原状态的作用点不能同时登记状态域');
      } else list(row.values).forEach(text);
    }
    if (row.kind === 'message') {
      list(row.keys).forEach(text);
      if (row.version !== undefined) text(row.version);
      if (row.reply !== undefined) {
        const reply = object(row.reply, ['message', 'key', 'keys', 'event']);
        text(reply.message);
        if (reply.key !== undefined) text(reply.key);
        if (reply.keys !== undefined) list(reply.keys).forEach(text);
        if (reply.event !== undefined) text(reply.event);
      }
    }
    if (row.kind === 'event') {
      if (Array.isArray(row.conditions)) continue;
      for (const value of Object.values(dictionary(row.conditions))) {
        const axis = object(value, ['named', 'rest', 'of', 'unseen', ...(authored ? ['range'] : [])]);
        const named = list(axis.named).map(value => conditionValue(value, !!authored));
        if (axis.rest !== undefined && named.includes(text(axis.rest))) invalid('兜底值与已列取值重复');
        if (axis.range !== undefined && (!validRange(axis.range) || named.length || axis.rest !== undefined)) {
          invalid('数值域须有单位及口径，且不能混入列举值');
        }
        if (!axis.range && !named.length && !axis.rest) invalid('条件取值为空');
        if (axis.of !== undefined) text(axis.of);
        const unseen = list(axis.unseen ?? []).map(text);
        if (unseen.some(item => named.includes(item) || item === axis.rest)) invalid('未知条件与已列取值重叠');
      }
    }
  }
  const cells = list(data.cells ?? []);
  const cellIds = new Set<string>();
  for (const value of cells) {
    const cell = object(value, ['id', 'controls', 'state', 'event', 'when', 'answer', 'why', 'evidence']);
    if (typeof cell.id !== 'string' || !cell.id.trim() || cellIds.has(cell.id)) invalid('格子缺少唯一 id 或编号重复');
    cellIds.add(cell.id);
    if (cell.controls !== undefined) text(cell.controls);
    if (cell.state !== undefined) list(cell.state).forEach(text);
    text(cell.event);
    conditions(cell.when, !!authored);
    if (!['unexplained', 'unreachable'].includes(text(cell.answer))) invalid('格子处置无效');
    text(cell.why);
    if (list(cell.evidence).length) citations(cell.evidence);
  }
  const withdraw = list(data.withdraw ?? []);
  for (const value of withdraw) {
    if ((value as { kind?: unknown } | null)?.kind === 'convention') {
      const entry = object(value, ['kind', 'receipt', 'output', 'reason', 'evidence']);
      parseConventionUses([{ receipt: entry.receipt, output: entry.output }]);
      text(entry.reason);
      citations(entry.evidence);
      const original = [...observations, ...local?.locations ?? []];
      if (list(entry.evidence).some(id => !original.some(row => row.id === id && row.digest && row.source && row.path))) {
        invalid('撤回技术约定须引用本项实际读取的原文');
      }
      continue;
    }
    const entry = object(value, ['rule', 'id', 'reason', 'kind', 'evidence']);
    text(entry.id);
    text(entry.reason);
    if (entry.rule !== undefined) text(entry.rule);
    if (entry.kind !== undefined) {
      if (entry.rule || !['cell', 'unknown', ...authored ? ['claim'] : []].includes(text(entry.kind))) invalid('撤回类型无效');
      citations(entry.evidence);
    }
  }
  const recordEdits = list(data.recordEdits ?? []);
  for (const value of recordEdits) {
    const edit = object(value, ['record', 'collection', 'member', 'before', 'evidence', 'reason', 'change']);
    const record = authored?.baseline.find(page => page.record.id === text(edit.record))?.record;
    const collection = text(edit.collection);
    if (!record) invalid('记录前版不在当前范围');
    const member = collection === 'name' ? record.name : collection === 'claims' || collection === 'fields' || collection === 'links'
      ? record[collection]?.find(row => row.id === text(edit.member)) : undefined;
    if (!member || canonicalDigest(member) !== text(edit.before)) invalid('正式记录已换版');
    text(edit.reason);
    citations(edit.evidence);
    if (edit.change) {
      const keys = collection === 'name' ? ['name'] : collection === 'fields' ? ['text', 'value', 'unit'] :
        collection === 'links' ? ['text', 'to', 'rel'] : ['text'];
      Object.values(object(edit.change, keys)).forEach(text);
    } else if (collection === 'name') invalid('撤回须定位到记录成员');
  }
  if (!claims.length && !decisions.length && !unknown.length && !inventory.length && !cells.length && !withdraw.length && !recordEdits.length &&
      !local?.observations.length && !local?.limits.length) {
    invalid('没有候选或未决事项');
  }
  const key = digest(canonical(data));
  if (history.submissions.some(entry => digest(canonical(JSON.parse(entry.raw))) === key)) return { input, revision, key, conventionUses };
  const previous = revisions(history.submissions).result.get(revision);
  const current = data as Candidate;
  for (const entry of current.withdraw ?? []) {
    if (entry.kind === 'convention') {
      const key = conventionUseKey(entry);
      if (!previous?.conventionUses?.some(use => conventionUseKey(use) === key)) invalid('撤回的技术约定使用引用未登记');
      if (conventionUses.some(use => conventionUseKey(use) === key)) invalid('同一技术约定使用引用不能同时采用和撤回');
      continue;
    }
    const exists = entry.kind === 'cell' ? previous?.cells?.some(cell => cell.id === entry.id)
      : entry.kind === 'unknown' ? previous?.unknown?.includes(entry.id)
      : entry.kind === 'claim' ? previous?.claims?.some(claim => claim.form !== 'rule' && ordinaryKey(claim) === entry.id)
      : entry.rule ? rules(previous).some(rule => rule.subject === entry.rule && rule.detail.branches.some(branch => branch.id === entry.id))
        : previous?.inventory?.some(row => row.id === entry.id);
    if (!exists) invalid('撤回对象未登记');
  }
  const candidate = merge(previous, current);
  if (current.authoring) for (const entry of current.withdraw ?? []) {
    if (entry.kind === 'convention' || !entry.rule) continue;
    const qualified = entry.rule + '/' + entry.id;
    if (rules(candidate).some(rule => rule.detail.branches.some(branch => branch.depends_on?.includes(qualified) ||
        rule.subject === entry.rule && branch.depends_on?.includes(entry.id)))) invalid('仍有分支依赖拟撤回的旧位置 ' + qualified);
  }
  const work = task.scan?.items.find(item => item.item === task.item);
  const scan = task.scan?.inventory.filter(row => !work || work.rows.includes(row.id)) ?? [];
  if (candidate.inventory?.some(row => scan.some(item => item.id === row.id))) invalid('不能替换扫描记录');
  validateRules([...scan, ...candidate.inventory ?? []], candidate, witnesses);
  const localDependencies: Observation[] = [
    ...local?.locations ?? [],
    ...(local?.observations ?? []).map(row => ({ id: row.id, source: row.at.source, path: row.at.path, local: row })),
    ...(local?.limits ?? []).map(limit => ({ id: digest(canonical([key, limit])), source: '', path: '', localLimit: limit })),
  ];
  return { input, revision, key, localDependencies, conventionUses };
}

function dictionary(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('条件应为键值表');
  return value as Record<string, unknown>;
}

function conditionValue(value: unknown, typed: boolean) {
  return typed && scalar(value) ? value : text(value);
}

function conditions(value: unknown, typed: boolean) {
  if (typed) {
    if (!splitConditions(value)) invalid('条件超出可核的列举或单字段数量范围');
    return;
  }
  for (const [key, field] of Object.entries(dictionary(value))) {
    text(key);
    if (Array.isArray(field)) {
      if (!field.length) invalid('条件值为空');
      field.forEach(value => conditionValue(value, typed));
    } else conditionValue(field, typed);
  }
}

function branchEffect(value: unknown, authored: boolean) {
  if (!authored) {
    const effect = object(value, ['state', 'returns', 'sends']);
    text(effect.state);
    text(effect.returns);
    list(effect.sends).forEach(text);
    return;
  }
  const effect = dictionary(value) as Effect;
  if (!normalizeEffect(effect)) invalid('业务结果格式无效');
  if (effect.state !== undefined) text(effect.state);
  if (effect.returns !== undefined) text(effect.returns);
}

function validateRules(inventory: Row[], candidate: Candidate, witnesses: Map<string, Observation>) {
  const events = actions(inventory);
  const names = new Set(inventory.filter(row => row.kind === 'message').map(row =>
    row.version ? row.name + '.' + row.version : row.name));
  function verify(event: string, controls: string | undefined, state: string[] | undefined, when: Values, next?: string) {
    const matching = events.filter(row => row.name === event);
    const choices = matching.filter(row => row.on === controls);
    const action = choices.length === 1 ? choices[0] : matching.length === 1 ? matching[0] : undefined;
    if (!action) invalid('未登记或无法区分的动作 ' + event);
    const values = states(inventory, action.on, event);
    for (const value of [...state ?? [], ...(next && next !== 'unchanged' ? [next] : [])]) {
      if (!values.includes(value)) invalid('未登记的状态 ' + value);
    }
    const parts = splitConditions(when);
    if (!parts || !agreesWithAxes(parts, action.axes)) invalid('数量条件与已登记字段或单位不同');
    if (parts.numeric && intersect(all(when, rangePredicate(parts.numeric.field, action.axes[parts.numeric.field]!.range!))).state !== 'yes') {
      invalid('数量条件在已登记值域内不可达');
    }
    for (const [key, raw] of Object.entries(parts.enums)) {
      const axis = action.axes[key];
      if (!axis) invalid('未登记的条件 ' + key);
      for (const value of asList(raw)) {
        if (!domain(axis).includes(value)) invalid('未登记的取值 ' + key + '=' + value);
      }
    }
  }
  for (const rule of rules(candidate)) {
    for (const limit of rule.detail.unknown ?? []) {
      const affected = limit.affects.map(id => rule.detail.branches.find(branch => branch.id === id));
      if (affected.some(branch => !branch)) invalid('公开限制指向未登记分支 ' + limit.id);
      if (limit.slots !== undefined && !validSlots(limit.slots, affected.map(branch => normalizeEffect(branch?.effect)))) {
        invalid('分项限制必须指向每个受影响分支中含义相同的实际结果项 ' + limit.id);
      }
    }
    for (const branch of rule.detail.branches) {
      const exit = inventory.find(row => row.kind === 'exit' && row.id === branch.exit);
      if (!exit) invalid('未登记的出口 ' + branch.exit);
      if (exit.observedEffect && exit.on !== rule.detail.controls) invalid('出口的维护对象未对齐 ' + branch.exit);
      const anchorsExit = (id: string) => {
        const ref = witnesses.get(id);
        if (!ref) return false;
        return exit.evidence.some(anchor => {
          const fact = witnesses.get(anchor);
          if (!fact || fact.path !== ref.path || fact.source !== ref.source || fact.version !== ref.version) return false;
          if (!ref.lines || exit.line === undefined) return true;
          const [start, end] = ref.lines.split('-').map(Number);
          return exit.line >= start! && exit.line <= end!;
        });
      };
      if (!branch.evidence.some(anchorsExit)) invalid('分支依据未覆盖出口 ' + branch.exit);
      const numeric = splitConditions(branch.when)?.numeric;
      if (numeric && (!exit.observedEffect || !exit.exitWhen || !exit.evidence.length ||
          exit.evidence.some(ref => !branch.evidence.includes(ref)))) {
        invalid('数量分支须保留已核出口的守卫和返回依据 ' + branch.id);
      }
      if (branch.support) {
        const slots = Object.keys(normalizeEffect(branch.effect) ?? {});
        if (!validSupport(branch.support, slots, branch.evidence)) invalid('分项依据已失去对应结果 ' + branch.id);
        const { shared, slots: local } = branch.support;
        const preserves = (check: (group: string[]) => boolean) =>
          shared?.every(check) || slots.every(slot => Object.hasOwn(local ?? {}, slot) && local![slot]!.every(check));
        if (!preserves(group => group.some(anchorsExit))) invalid('每组分项依据须可复核同一出口 ' + branch.exit);
        if (numeric && exit.evidence.some(ref => !preserves(group => group.includes(ref)))) {
          invalid('每组数量分项依据须保留已核守卫和返回原位 ' + branch.id);
        }
        if (branch.stageEvidence?.some(ref => !preserves(group => group.includes(ref)))) {
          invalid('分项依据须保留已经核对的阶段依据 ' + branch.id);
        }
      }
      if (branch.event) verify(branch.event, rule.detail.controls, branch.state, branch.when, branch.effect.state);
      else if (branch.state || Object.keys(branch.when).length || branch.effect.state && branch.effect.state !== 'unchanged') {
        invalid('缺少动作，无法核对状态或条件');
      }
      for (const event of branch.effect.sends ?? []) if (!names.has(event)) invalid('未登记的消息 ' + event);
    }
  }
  for (const cell of candidate.cells ?? []) verify(cell.event, cell.controls, cell.state, cell.when);
}
