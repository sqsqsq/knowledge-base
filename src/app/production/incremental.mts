import { advance, type Query } from '../../investigation/advance.mjs';
import { canonical, Problem, type History, type Task } from './item.mjs';
import type { Row, Scan } from '../../knowledge/inventory.mjs';
import type { Page } from '../../knowledge/records.mjs';
import { citations, dependencies, owners } from '../../knowledge/ownership.mjs';
import { revisions } from '../../knowledge/revisions.mjs';
import { evidenceSource, storedEvidence } from '../../knowledge/merge.mjs';
import { sourceImpact } from './source-impact.mjs';
import type { SourceDifference } from './io.mjs';

export function uses(rows: Row[], name: string) {
  return rows.filter(row => row.kind === 'use' && row.uses === name ||
    row.kind === 'event' && row.on === name ||
    row.kind === 'message' && [row.name, row.name + '.' + row.version].includes(name));
}

type Artifact = { id: string; state: 'active' | 'completed'; refs: string[]; owner: string;
  resolution?: { owner: string; reason: string; basis: string } };
export function feedback(input: string): Artifact[] {
  try {
    const data = JSON.parse(input);
    if (!Array.isArray(data.artifacts) || data.artifacts.some((item: Artifact) =>
        !item?.id || typeof item.id !== 'string' || !item.owner || typeof item.owner !== 'string' ||
        !['active', 'completed'].includes(item.state) || !Array.isArray(item.refs) ||
        item.refs.some(id => typeof id !== 'string' || !id) ||
        item.resolution && (item.owner !== item.resolution.owner ||
          ![item.resolution.reason, item.resolution.basis].every(value => typeof value === 'string' && value.trim())))) {
      throw new Error();
    }
    return data.artifacts;
  } catch {
    throw new Problem('invalid_arguments', '反馈应列出成果编号、负责人、在用或已完成状态及引用');
  }
}

function index(source: Scan) {
  const rows = new Map(source.inventory.map(row => [row.id, row]));
  const tests = new Map(source.facts.map(fact => [fact.id, fact.test]));
  const proofs = new Map(source.locations.map(ref => [ref.id, ref]));
  const items = source.items.map(work => {
    const related = work.rows.map(id => rows.get(id)!);
    const exit = related.find(row => row.kind === 'exit')!;
    const conditions = exit.when?.map(([guard, yes]) => [tests.get(guard), yes]);
    const decision = { conditions, returns: exit.returns, effects: exit.effects, status: exit.status,
      did: exit.did, exceptions: exit.exceptions, negations: exit.negations };
    const subject = canonical([exit.source, exit.entry, exit.clause]);
    const proof = work.evidence.map(id => proofs.get(id)!);
    return { work, related, exit, subject, decision, proof };
  });
  return items;
}

type Tracked = { item: string; currentItem?: string; uses: string; before: string[]; after: string[];
  changed: boolean; complete: boolean; evidence: string[]; unresolved: string[]; basis: string[] };

function anchor(ref: { source?: string; location?: string; digest?: string }) {
  return canonical([ref.source, ref.location, ref.digest]);
}

function previousQueries(histories: History[], task: Task, mapping: Map<string, string>): Tracked[] {
  const previous = histories[0]!.task;
  const tracked = new Map<string, { item: string; uses: string; members: string[]; unresolved?: string[]; basis?: string[] }>();
  if (previous.goal === task.goal && previous.sources.every(source => task.sources.some(entry => entry.id === source.id))) {
    for (const query of previous.incremental?.queries ?? []) {
      if (!query.currentItem) continue;
      tracked.set(canonical([query.currentItem, query.uses]), {
        item: query.currentItem, uses: query.uses, members: query.after, unresolved: query.unresolved, basis: query.basis,
      });
    }
  }
  for (const history of histories) for (const entry of history.observations) {
    if (!entry.query) continue;
    const item = history.task.item;
    const key = canonical([item, entry.query.uses]);
    const basis = new Set(tracked.get(key)?.basis);
    for (const submission of history.submissions) {
      if (!submission.revision || !submission.dependencies.some(dep => dep.id === entry.id)) continue;
      for (const ref of submission.dependencies) if (ref.digest) basis.add(anchor(storedEvidence(ref)));
    }
    tracked.set(key, { item, ...entry.query, basis: [...basis] });
  }
  const original = new Set(previous.scan!.inventory.map(row => row.id));
  return [...tracked.values()].map(({ item, uses: name, members: before, unresolved: carried, basis }) => {
    const currentItem = mapping.get(item);
    const work = task.scan!.items.find(row => row.item === currentItem);
    const rows = work ? task.scan!.inventory.filter(row => work.rows.includes(row.id)) :
      currentItem === task.item ? task.scan!.inventory : [];
    const results = uses(rows, name);
    const after = results.map(row => row.id);
    const unresolved = [...new Set([...carried ?? [], ...before.filter(id => !original.has(id))])];
    const complete = !task.sources.some(source => source.managed && source.limits?.length) && !!currentItem && !unresolved.length && task.scan!.ranges.every(row => row.status === 'scanned');
    const query = (ids: string[], scan: Scan, coverage: Query['coverage']): Query => ({
      id: name, value: name, coverage, members: ids.map(id => {
        const row = scan.inventory.find(value => value.id === id);
        return { id, value: canonical(row ? { ...row, evidence: [] } : null) };
      }),
    });
    const step = { item, input: name, revision: 0 };
    const obligations = [{ id: item, claim: name, outcome: 'supported' as const, queries: [{ id: name, complete: true }] }];
    const checkpoint = advance(undefined, { step, obligations,
      queries: [query(before, previous.scan!, 'complete')] }).checkpoint;
    const current = advance(checkpoint, { step, obligations,
      queries: [query(after, task.scan!, complete ? 'complete' : 'limited')] });
    const changed = current.reopened.length > 0;
    return { item, currentItem, uses: name, before, after, changed, complete, unresolved, basis: basis ?? [],
      evidence: results.flatMap(row => row.evidence) };
  });
}

function files(task: Task) {
  return new Map(task.sources.flatMap(source => Object.entries(source.files ?? {}).map(([path, version]) =>
    [source.id + '/' + path, version] as const)));
}

function affected(histories: History[], previous: Page[], pages: Page[], changed: Set<string>, recheck: Set<string>) {
  const old = histories[0]!.task;
  const records = pages.map(page => page.record);
  const owner = owners(records);
  const sources = new Set(old.sources.filter(s => [...changed].some(path => path.startsWith(s.id + '/')))
    .map(source => evidenceSource(source.id)));
  const observations = [...old.scan?.locations ?? [], ...histories.flatMap(history => [
    ...history.observations, ...history.submissions.flatMap(entry => entry.dependencies),
  ])];
  const locations = new Map<string, Set<string>>();
  for (const ref of observations) {
    if (!ref.digest) continue;
    const record = storedEvidence(ref);
    const key = canonical([record.source, record.location]);
    const paths = locations.get(key) ?? new Set<string>();
    paths.add(ref.source + '/' + ref.path);
    locations.set(key, paths);
  }
  const impact = new Set<string>();
  for (const ref of observations) {
    if (ref.digest && recheck.has(ref.id)) recheck.add(anchor(storedEvidence(ref)));
  }
  for (const row of records) {
    if (row.type === 'Evidence' && recheck.has(anchor(row))) impact.add(row.id);
    if (row.type === 'Evidence' && row.source && sources.has(row.source)) {
      const paths = locations.get(canonical([row.source, row.location]));
      if (!paths || [...paths].some(path => changed.has(path))) impact.add(row.id);
    }
  }
  const oldRecords = new Map(previous.map(page => [page.record.id, page.record]));
  for (const page of records) {
    const prior = oldRecords.get(page.id);
    if (canonical(prior) !== canonical(page)) impact.add(page.id);
    for (const clause of prior?.claims ?? []) {
      if (!page.claims?.some(item => item.id === clause.id)) impact.add(page.id + '/' + clause.id);
    }
    oldRecords.delete(page.id);
    for (const clause of page.claims ?? []) {
      if (clause.evidence?.some(id => impact.has(id))) {
        impact.add(page.id);
        impact.add(page.id + '/' + clause.id);
      }
    }
  }
  for (const id of oldRecords.keys()) impact.add(id);
  const dependents = new Map<string, Set<string>>();
  for (const row of [...records, ...oldRecords.values()]) {
    for (const ref of [...dependencies(row), ...citations(row)]) {
      const id = owner(ref) ?? ref;
      const users = dependents.get(id) ?? new Set<string>();
      users.add(row.id);
      dependents.set(id, users);
    }
  }
  for (const id of impact) for (const user of dependents.get(id) ?? []) impact.add(user);
  for (const page of [...records, ...oldRecords.values()]) {
    if (impact.has(page.id)) for (const clause of page.claims ?? []) impact.add(page.id + '/' + clause.id);
  }
  return [...impact].sort();
}

export function incremental(histories: History[], task: Task, reused: string[], previousPages: Page[], pages: Page[],
    artifacts: Artifact[], gaps: string[], versions = new Set([histories[0]!.task.knowledge.commit, task.knowledge.commit]),
    unlinkedSources = new Set<string>(), sourceDifferences: SourceDifference[] = []) {
  const previous = histories[0]!.task;
  const old = index(previous.scan!);
  const next = index(task.scan!);
  const before = files(previous);
  const after = files(task);
  const changed = new Set([...before.keys(), ...after.keys()].filter(path => !before.get(path) ||
    before.get(path) !== after.get(path)));
  for (const difference of sourceDifferences) for (const change of difference.changes) {
    if (change.before) changed.add(difference.source + '/' + change.before);
    if (change.after) changed.add(difference.source + '/' + change.after);
  }
  const differences = new Map(sourceDifferences.map(({ source, status, changes }) => {
    const successors = new Map<string, string | undefined>();
    const claimed = new Set<string>();
    for (const change of changes) {
      if (change.before) successors.set(change.before, change.after);
      if (change.after) claimed.add(change.after);
    }
    return [source, { status, successors, claimed }] as const;
  }));
  const previousSources = new Map(previous.sources.map(source => [source.id, source]));
  const currentSources = new Map(task.sources.map(source => [source.id, source]));
  function sameManagedMember(old: Row, next: Row) {
    const before = previousSources.get(old.source!);
    const after = currentSources.get(old.source!);
    if (!before?.managed && !after?.managed) return true;
    if (!before?.managed || !after?.managed || unlinkedSources.has(old.source!) || !old.path || !next.path) return false;
    const observed = before.members?.[old.path];
    const pinned = after.members?.[next.path];
    if (!observed || !pinned) return false;
    const difference = differences.get(old.source!);
    if (difference?.successors.has(old.path)) return difference.successors.get(old.path) === next.path;
    return !difference?.claimed.has(next.path) && old.path === next.path && observed.locator === pinned.locator;
  }
  const processChanged = previous.guide !== task.guide || previous.version !== task.version;
  const knowledgeChanged = canonical(task.knowledge) !== canonical(previous.knowledge);
  const scopeChanged = canonical(previous.sources.map(s => s.id).sort()) !== canonical(task.sources.map(s => s.id).sort());
  const used = new Set<string>();
  const sourcesChanged = sourceImpact(previous, task, unlinkedSources);
  const fieldEvidence = new Set<string>();
  const callers = (scan: Scan, target: Row) => scan.inventory.filter(row => row.kind === 'use' &&
    row.uses === target.entry?.split('/').at(-1)).map(row => [row.id, row.result, row.flows]);
  const work = old.map(source => {
    const { exit, subject, decision, proof } = source;
    const item = source.work.item;
    const history = histories.find(entry => entry.task.item === item);
    const available = next.filter(entry => entry.subject === subject && !used.has(entry.work.item) && sameManagedMember(exit, entry.exit));
    const direct = available.find(entry => entry.exit.id === exit.id);
    const matching = available.filter(entry => canonical(entry.decision) === canonical(decision));
    const sameExit = available.filter(entry => entry.exit.path === exit.path && entry.exit.returns === exit.returns &&
      canonical(entry.exit.effects) === canonical(exit.effects));
    const match = direct ?? (matching.length === 1 ? matching[0] : undefined)
      ?? (sameExit.length === 1 ? sameExit[0] : undefined)
      ?? (available.length === 1 && available[0]!.exit.path === exit.path ? available[0] : undefined);
    const reasons: string[] = [];
    if (!match) reasons.push(available.length ? '入口对应不唯一' : '原出口未找到');
    if (match) {
      used.add(match.work.item);
      if (canonical(decision) !== canonical(match.decision)) reasons.push('条件或后果变化');
      if (exit.path !== match.exit.path || exit.line !== match.exit.line) reasons.push('证据位置变化');
      if (changed.has(exit.source + '/' + exit.path)) reasons.push('来源文件变化');
      if (canonical(source.related.map(row => row.matches)) !== canonical(match.related.map(row => row.matches))) {
        reasons.push('连接成员变化');
      }
      if (canonical(callers(previous.scan!, exit)) !== canonical(callers(task.scan!, match.exit))) reasons.push('调用方变化');
      const values = (rows: Row[]) => rows.filter(row => row.kind === 'state').map(row => row.values);
      if (canonical(values(source.related)) !== canonical(values(match.related))) reasons.push('状态域变化');
    }
    if (processChanged) reasons.push('处理版本变化');
    if (scopeChanged) reasons.push('来源范围变化');
    if (knowledgeChanged) reasons.push('正式基线变化');
    if (previous.goal !== task.goal) reasons.push('调查目标变化');
    if (history?.observations.some(obs => changed.has(obs.source + '/' + obs.path))) reasons.push('独立取证变化');
    const current = revisions(history?.submissions ?? []).current;
    if (current && changed.size) reasons.push('旧判断需按新来源复核');
    const sourceChange = sourcesChanged.forWork(item, match?.work.item);
    if (differences.get(exit.source!)?.status === 'partial') {
      reasons.push('受管来源差异未查全');
      for (const ref of proof) fieldEvidence.add(ref.id);
    }
    if (sourceChange.fieldsChanged) {
      reasons.push('受管字段链或已知取值变化');
      for (const ref of proof) fieldEvidence.add(ref.id);
    }
    if (sourceChange.lineageChanged) reasons.push('来源提交不在已核前驱线上');
    return { previous: item, item: match?.work.item, revision: history?.revisions?.[item] ?? 0,
      before: decision, after: match?.decision, evidence: proof.map(row => row.id),
      currentEvidence: match?.proof.map(row => row.id), reasons, result: reasons.length ? '重查' : '没发现影响' };
  });
  const mapping = new Map([[previous.item, task.item]]);
  for (const row of work) if (row.item) mapping.set(row.previous, row.item);
  const queries = previousQueries(histories, task, mapping);
  for (const row of work) {
    if (queries.some(query => query.item === row.previous && query.changed)) {
      row.reasons.push('反查成员变化');
      row.result = '重查';
    }
  }
  const added = next.filter(item => !used.has(item.work.item)).map(item => item.work.item);
  const recheck = new Set([...fieldEvidence, ...work.filter(row => row.reasons.some(reason =>
    ['连接成员变化', '调用方变化', '反查成员变化', '状态域变化'].includes(reason))).flatMap(row => row.evidence)]);
  for (const query of queries.filter(query => query.changed)) for (const basis of query.basis) recheck.add(basis);
  const impact = affected(histories, previousPages, pages, changed, recheck);
  const known = new Set([...previousPages, ...pages].flatMap(({ record }) =>
    [record.id, ...(record.claims ?? []).map(clause => record.id + '/' + clause.id)]));
  type Feedback = Artifact & { result: string; priorResolution?: Artifact['resolution'] };
  const oldFeedback: Feedback[] = previous.incremental?.feedback ?? [];
  const pending = new Map(oldFeedback.filter(row => row.result === '待复核').map(row => [row.id, row]));
  const current = new Map<string, Artifact>([...pending, ...artifacts.map(row => [row.id, row] as const)]);
  const feedback: Feedback[] = [...current.values()].map(row => {
    const earlier = pending.get(row.id);
    const refs = row.refs.map(id => id.split('/').length === 3 && versions.has(id.split('/')[0]) ?
      id.slice(id.indexOf('/') + 1) : id);
    const last = oldFeedback.find(item => item.id === row.id);
    const priorResolution = last?.priorResolution ?? last?.resolution;
    if (row.state === 'active' && refs.some(id => impact.includes(id))) {
      return { ...row, resolution: undefined, priorResolution: priorResolution ?? row.resolution, result: '待复核' };
    }
    if (earlier && (row.owner !== earlier.owner || !sameRefs(row.refs, earlier.refs) || !row.resolution ||
        !artifacts.some(item => item.id === row.id) || canonical(priorResolution) === canonical(row.resolution))) {
      return { ...earlier, result: '待复核' };
    }
    if (earlier && row.resolution) return { ...row, result: '已处置' };
    return { ...row, result: row.state === 'completed' ? '保留历史' :
      !refs.length || refs.some(id => !known.has(id)) ? '未知' : '没发现影响' };
  });
  const previousInput = histories.map(history => ({
    item: history.task.item, revision: history.revisions?.[history.task.item] ?? 0,
    queries: queries.filter(query => query.item === history.task.item).map(query => query.uses),
    evidence: history.observations.filter(row => row.digest).map(row => row.id),
  }));
  return {
    previous: previous.task, previousInput, reused, changed: [...changed], work, added, queries, affected: impact, feedback,
    fieldRoutes: sourcesChanged.fieldRoutes, unlinkedSources: sourcesChanged.unlinkedSources,
    ...(sourceDifferences.length ? { sourceDifferences } : {}),
    processing: { previous: previous.guide, current: task.guide },
    baselines: { previous: previous.knowledge.commit ?? null, current: task.knowledge.commit ?? null },
    gaps: [...new Set([...gaps, ...task.sources.flatMap(source => source.limits ?? []),
      '判断未经过独立反查，须按新依据重新提交', '平台、在用成果与未登记引用的实际去向待核'])],
  };
}

function sameRefs(a: string[], b: string[]) {
  return canonical(a.slice().sort()) === canonical(b.slice().sort());
}

export type Incremental = ReturnType<typeof incremental>;
