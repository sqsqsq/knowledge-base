import { advance as advanceInvestigation } from '../../investigation/advance.mjs';
import { canonical, digest, Problem } from '../../shared/values.mjs';
export { canonical, digest, Problem } from '../../shared/values.mjs';
import type { Prepared } from './io.mjs';
import { scanEvidence, type Scan, type Row } from '../../knowledge/reconstruction/inventory.mjs';
import type { EvidenceLocation } from '../../knowledge/reconstruction/model.mjs';
import { merge, revisions, rules, type Candidate } from '../../knowledge/revisions.mjs';
import { actions, asList, domain, states } from '../../knowledge/grid.mjs';
import type { Values } from '../../knowledge/rules.mjs';
import type { Incremental } from '../../investigation/incremental.mjs';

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
  sources: SourceVersion[];
  scan?: Scan;
  incremental?: Incremental;
  priorSources?: Pick<SourceVersion, 'id' | 'root' | 'kind'>[];
  knowledge: { status: string; id?: string; root?: string; ref?: string; commit?: string };
};

export type Observation = EvidenceLocation & {
  query?: { uses: string; members: string[]; snapshots: string[] };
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
      conditions, item.where, item.why, item.affects];
  };
  const remaining = new Set(scanned);
  const pending = new Set(reading);
  const equal = (row: Row, other: Row) => canonical(values(row)) === canonical(values(other));
  const precise = (row: Row, other: Row) => other.line !== undefined && other.line === row.line ||
    !!other.clause && other.clause === row.clause;
  for (const match of [(a: Row, b: Row) => precise(a, b) && equal(a, b), equal, precise, () => true]) {
    for (const other of pending) {
      const matches = [...remaining].filter(row => canonical(names(other)) === canonical(names(row)) &&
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

export function advance({ task, observations, submissions }: History) {
  const accepted = submissions.filter(entry => entry.revision !== null);
  const last = accepted.at(-1);
  const candidate = revisions(accepted).current;
  const work = task.scan?.items.find(item => item.item === task.item);
  const evidence = [...new Set([...locations(task), ...observations].filter(entry => entry.digest).map(entry => entry.id))];
  const input = work
    ? digest(canonical([task.workspace, task.task, task.version, task.guide, task.knowledge, work, observations]))
    : digest(canonical([task, observations]));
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

export function validate(history: History, raw: string) {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    invalid('候选文件不是完整 JSON');
  }
  const data = object(value, ['workspace', 'task', 'item', 'input', 'revision', 'claims', 'decisions', 'unknown', 'inventory', 'cells', 'withdraw']);
  const { task, observations } = history;
  if (data.workspace !== task.workspace || data.task !== task.task || data.item !== task.item) {
    throw new Problem('out_of_scope', '候选与工作区、任务或工作项不一致');
  }
  const input = text(data.input);
  const revision = data.revision;
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) {
    invalid('修订号无效');
  }
  const known = new Set([...locations(task), ...observations].filter(entry => entry.digest).map(entry => entry.id));
  const witnesses = new Map([...locations(task), ...observations].map(entry => [entry.id, entry]));
  function citations(value: unknown) {
    const ids = list(value);
    if (!ids.length || ids.some(id => !known.has(text(id)))) invalid('缺少本项已登记的依据');
  }
  const claims = list(data.claims ?? []).map(value => object(value,
    ['subject', 'kind', 'scope', 'text', 'evidence', 'form', 'detail']));
  const subjects = new Set(claims.map(claim => text(claim.subject)));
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
        const detail = object(claim.detail, ['type', 'name', 'identity']);
        text(detail.type);
        text(detail.name);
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
            'depends_on', 'premises', 'order', 'replaces', 'applies_to']);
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
          conditions(branch.when);
          const effect = object(branch.effect, ['state', 'returns', 'sends']);
          text(effect.state);
          text(effect.returns);
          list(effect.sends).forEach(text);
          citations(branch.evidence);
          list(branch.depends_on ?? []).forEach(text);
          list(branch.premises ?? []).forEach(text);
          if (branch.order !== undefined) text(branch.order);
          if (branch.replaces !== undefined) text(branch.replaces);
        }
        const limits = new Set<string>();
        for (const value of list(detail.unknown ?? [])) {
          const limit = object(value, ['id', 'text', 'affects', 'evidence']);
          const id = text(limit.id);
          if (limits.has(id)) invalid('公开限制编号重复');
          limits.add(id);
          text(limit.text);
          if (!list(limit.affects).length) invalid('公开限制缺少受影响分支');
          list(limit.affects).forEach(text);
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
      'version', 'way', 'keys', 'reply', 'where', 'why', 'affects']);
    const id = text(row.id);
    if (row.by !== 'read' || ids.has(id)) invalid('通读清单须独立编号并标为 read');
    ids.add(id);
    citations(row.evidence);
    if (list(row.evidence).some(id => !observations.some(entry => entry.id === id && entry.digest))) {
      invalid('通读清单须引用本项实际读取的原文');
    }
    const required: Record<string, string[]> = {
      entry: ['name', 'source', 'how'], exit: ['entry', 'returns'], state: ['owner'],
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
      list(row.did).forEach(text);
      if (typeof row.line === 'number' && !list(row.evidence).some(id => {
        const ref = witnesses.get(text(id));
        if (!ref?.lines) return true;
        const [start, end] = ref.lines.split('-').map(Number);
        return (row.line as number) >= start! && (row.line as number) <= end!;
      })) invalid('出口行号超出证据范围');
    }
    if (row.kind === 'state') list(row.values).forEach(text);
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
        const axis = object(value, ['named', 'rest', 'of', 'unseen']);
        const named = list(axis.named).map(text);
        if (axis.rest !== undefined && named.includes(text(axis.rest))) invalid('兜底值与已列取值重复');
        if (!named.length && !axis.rest) invalid('条件取值为空');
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
    conditions(cell.when);
    if (!['unexplained', 'unreachable'].includes(text(cell.answer))) invalid('格子处置无效');
    text(cell.why);
    if (list(cell.evidence).length) citations(cell.evidence);
  }
  const withdraw = list(data.withdraw ?? []);
  for (const value of withdraw) {
    const entry = object(value, ['rule', 'id', 'reason', 'kind', 'evidence']);
    text(entry.id);
    text(entry.reason);
    if (entry.rule !== undefined) text(entry.rule);
    if (entry.kind !== undefined) {
      if (entry.rule || !['cell', 'unknown'].includes(text(entry.kind))) invalid('撤回类型无效');
      citations(entry.evidence);
    }
  }
  if (!claims.length && !decisions.length && !unknown.length && !inventory.length && !cells.length && !withdraw.length) {
    invalid('没有候选或未决事项');
  }
  const key = digest(canonical(data));
  if (history.submissions.some(entry => digest(canonical(JSON.parse(entry.raw))) === key)) return { input, revision, key };
  const previous = revisions(history.submissions).result.get(revision);
  const current = data as Candidate;
  for (const entry of current.withdraw ?? []) {
    const exists = entry.kind === 'cell' ? previous?.cells?.some(cell => cell.id === entry.id)
      : entry.kind === 'unknown' ? previous?.unknown?.includes(entry.id)
      : entry.rule ? rules(previous).some(rule => rule.subject === entry.rule && rule.detail.branches.some(branch => branch.id === entry.id))
        : previous?.inventory?.some(row => row.id === entry.id);
    if (!exists) invalid('撤回对象未登记');
  }
  const candidate = merge(previous, current);
  const work = task.scan?.items.find(item => item.item === task.item);
  const scan = task.scan?.inventory.filter(row => !work || work.rows.includes(row.id)) ?? [];
  if (candidate.inventory?.some(row => scan.some(item => item.id === row.id))) invalid('不能替换扫描记录');
  validateRules([...scan, ...candidate.inventory ?? []], candidate, witnesses);
  return { input, revision, key };
}

function dictionary(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('条件应为键值表');
  return value as Record<string, unknown>;
}

function conditions(value: unknown) {
  for (const [key, field] of Object.entries(dictionary(value))) {
    text(key);
    if (Array.isArray(field)) {
      if (!field.length) invalid('条件值为空');
      field.forEach(text);
    } else text(field);
  }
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
    const values = states(inventory, action.on);
    for (const value of [...state ?? [], ...(next && next !== 'unchanged' ? [next] : [])]) {
      if (!values.includes(value)) invalid('未登记的状态 ' + value);
    }
    for (const [key, raw] of Object.entries(when)) {
      const axis = action.axes[key];
      if (!axis) invalid('未登记的条件 ' + key);
      for (const value of asList(raw)) {
        if (!domain(axis).includes(value)) invalid('未登记的取值 ' + key + '=' + value);
      }
    }
  }
  for (const rule of rules(candidate)) {
    for (const limit of rule.detail.unknown ?? []) {
      if (limit.affects.some(id => !rule.detail.branches.some(branch => branch.id === id))) {
        invalid('公开限制指向未登记分支 ' + limit.id);
      }
    }
    for (const branch of rule.detail.branches) {
      const exit = inventory.find(row => row.kind === 'exit' && row.id === branch.exit);
      if (!exit) invalid('未登记的出口 ' + branch.exit);
      const anchored = branch.evidence.some(id => {
        const ref = witnesses.get(id);
        if (!ref) return false;
        return exit.evidence.some(anchor => {
          const fact = witnesses.get(anchor);
          if (!fact || fact.path !== ref.path || fact.source !== ref.source || fact.version !== ref.version) return false;
          if (!ref.lines || exit.line === undefined) return true;
          const [start, end] = ref.lines.split('-').map(Number);
          return exit.line >= start! && exit.line <= end!;
        });
      });
      if (!anchored) invalid('分支依据未覆盖出口 ' + branch.exit);
      if (branch.event) verify(branch.event, rule.detail.controls, branch.state, branch.when, branch.effect.state);
      else if (branch.state || Object.keys(branch.when).length || branch.effect.state !== 'unchanged') {
        invalid('缺少动作，无法核对状态或条件');
      }
      for (const event of branch.effect.sends) if (!names.has(event)) invalid('未登记的消息 ' + event);
    }
  }
  for (const cell of candidate.cells ?? []) verify(cell.event, cell.controls, cell.state, cell.when);
}
