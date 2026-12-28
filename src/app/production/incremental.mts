import { canonical, Problem, type History, type Task } from './item.mjs';
import type { Fact, Row, Scan, Work } from '../../knowledge/inventory.mjs';
import type { Page } from '../../knowledge/records.mjs';
import { citations, dependencies, owners } from '../../knowledge/ownership.mjs';
import { revisions } from '../../knowledge/revisions.mjs';
import { evidenceSource, storedEvidence } from '../../knowledge/merge.mjs';
import { sourceImpact } from './source-impact.mjs';
import type { ScanParts, SourceDifference } from './io.mjs';
import { compareSurvey, matchesUse, sourceUses } from '../../knowledge/reconstruction/source-survey.mjs';
import { sourceSurvey, useFingerprint } from './survey.mjs';

export function uses(rows: Row[], name: string) {
  return rows.filter(row => matchesUse(row, name));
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

type ComparisonScan = Omit<Scan, 'facts' | 'items'> & {
  facts: Pick<Fact, 'id' | 'test'>[];
  items: Pick<Work, 'item' | 'evidence' | 'rows' | 'investigation'>[];
};
type ComparisonTask = Omit<Task, 'scan'> & { scan?: ComparisonScan };
type ComparisonHistory = Omit<History, 'task'> & { task: ComparisonTask };

export function comparisonScan(parts: ScanParts, withLocations: boolean, withQueries: boolean): ComparisonScan {
  const scan: ComparisonScan = { inventory: [], facts: [], locations: [], ranges: [], items: [] };
  const noEvidence: string[] = [];
  const links = new Map<string, string[]>();
  const extra: Row[] = [];
  function compact(row: Row, matches = row.matches) {
    const { id, by, kind, target, uses, result, flows, values } = row;
    const queryRow = withQueries && (kind === 'use' || kind === 'event' || kind === 'message');
    const value: Row = queryRow ? row : kind === 'exit' ? {
      id, by, kind, evidence: noEvidence, source: row.source, path: row.path, line: row.line, entry: row.entry,
      clause: row.clause, when: row.when, returns: row.returns, effects: row.effects, status: row.status,
      did: row.did, exceptions: row.exceptions, negations: row.negations,
    } : kind === 'use' ? { id, by, kind, evidence: noEvidence, target, uses, result, flows } :
      kind === 'state' ? { id, by, kind, evidence: noEvidence, values } : { id, by, kind, evidence: noEvidence };
    if (matches !== undefined) value.matches = matches;
    return value;
  }
  for (const part of parts.links) {
    for (const { id, matches } of part.matches) links.set(id, matches);
    for (const row of part.extra) extra.push(compact(row));
    if (part.transfers?.length) (scan.transfers ??= []).push(...part.transfers);
  }
  for (const chunk of parts.chunks) {
    for (const row of chunk.inventory) scan.inventory.push(compact(row, links.get(row.id)));
    for (const { id, test } of chunk.facts) scan.facts.push({ id, test });
    for (const { discovery: _, ...range } of chunk.ranges) scan.ranges.push(range);
    if (withLocations) for (const location of chunk.locations) scan.locations.push(location);
    if (chunk.localObservations?.length) for (const local of chunk.localObservations) (scan.localObservations ??= []).push(local);
  }
  for (const row of extra) scan.inventory.push(row);
  for (const { item, evidence, rows, investigation } of parts.work) scan.items.push({ item, evidence, rows, investigation });
  return scan;
}

function index(source: ComparisonScan) {
  const rows = new Map(source.inventory.map(row => [row.id, row]));
  const tests = new Map(source.facts.map(fact => [fact.id, fact.test]));
  const items = source.items.flatMap(work => {
    if (work.investigation) return [];
    const related = work.rows.flatMap(id => rows.has(id) ? [rows.get(id)!] : []);
    const exit = related.find(row => row.kind === 'exit');
    if (!exit) return [];
    const conditions = exit.when?.map(([guard, yes]) => [tests.get(guard), yes]);
    const decision = { conditions, returns: exit.returns, effects: exit.effects, status: exit.status,
      did: exit.did, exceptions: exit.exceptions, negations: exit.negations };
    const subject = canonical([exit.source, exit.entry, exit.clause]);
    return [{ work, related, exit, subject, decision }];
  });
  return items;
}

type Tracked = { item: string; currentItem?: string; uses: string; before: string[]; after: string[];
  changed: boolean; complete: boolean; evidence: string[]; unresolved: string[]; basis: string[]; fingerprint: string };

function anchor(ref: { source?: string; location?: string; digest?: string }) {
  return canonical([ref.source, ref.location, ref.digest]);
}

function previousQueries(histories: ComparisonHistory[], task: ComparisonTask, mapping: Map<string, string>): Tracked[] {
  const previous = histories[0]!.task;
  const tracked = new Map<string, { item: string; uses: string; members: string[]; fingerprint?: string; basis?: string[] }>();
  if (previous.goal === task.goal && previous.sources.every(source => task.sources.some(entry => entry.id === source.id))) {
    for (const query of previous.incremental?.queries ?? []) {
      if (!query.currentItem) continue;
      tracked.set(canonical([query.currentItem, query.uses]), {
        item: query.currentItem, uses: query.uses, members: query.after, fingerprint: query.fingerprint, basis: query.basis,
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
  const survey = sourceSurvey(task.guide, task.sources, task.scan!.ranges);
  const lookedUp = new Map<string, ReturnType<typeof sourceUses>>();
  return [...tracked.values()].map(({ item, uses: name, members: before, fingerprint: prior, basis }) => {
    const currentItem = mapping.get(item);
    let answer = lookedUp.get(name);
    if (!answer) {
      answer = sourceUses(survey, task.scan!.inventory, name, task.scan!.localObservations);
      lookedUp.set(name, answer);
    }
    const fingerprint = useFingerprint(answer.query);
    return { item, currentItem, uses: name, before, after: answer.query.members.map(row => row.id),
      fingerprint, changed: !currentItem || prior !== fingerprint, complete: answer.query.coverage === 'complete',
      unresolved: answer.unresolved.map(row => row.source + '/' + row.path), basis: basis ?? [],
      evidence: [...answer.members, ...answer.localMatches].flatMap(row => row.evidence) };
  });
}

function surveyWork(previous: ComparisonTask, current: ComparisonTask, histories: ComparisonHistory[], changed: Set<string>,
    differences: SourceDifference[], unlinked: Set<string>,
    sameMember: (before: Pick<Row, 'source' | 'path'>, after: Pick<Row, 'source' | 'path'>) => boolean) {
  const prior = sourceSurvey(previous.guide, previous.sources, previous.scan!.ranges);
  const next = sourceSurvey(current.guide, current.sources, current.scan!.ranges);
  const changes = compareSurvey(prior, next);
  const oldItems = previous.scan!.items.filter(work => work.investigation);
  const newItems = current.scan!.items.filter(work => work.investigation);
  const byItem = new Map(newItems.map(work => [work.item, work]));
  const key = (source: string, path: string) => canonical([source, path]);
  const byPath = Map.groupBy(newItems, work => key(work.investigation!.source, work.investigation!.path));
  const oldMembers = new Map(prior.partitions.flatMap(part => part.members.map(member => [key(member.source, member.path), member])));
  const newMembers = new Map(next.partitions.flatMap(part => part.members.map(member => [key(member.source, member.path), member])));
  const byVersion = Map.groupBy(changes.filter(row => row.kind === 'added' && row.after?.version), row =>
    canonical([row.source, row.after!.version]));
  const removed = Map.groupBy(changes.filter(row => row.kind === 'removed' && row.before?.version), row =>
    canonical([row.source, row.before!.version]));
  const renamed = new Map(differences.flatMap(diff => diff.changes.filter(row => row.kind === 'renamed' && row.before && row.after)
    .map(row => [key(diff.source, row.before!), row.after!] as const)));
  const partial = new Set(differences.filter(diff => diff.status === 'partial').map(diff => diff.source));
  const rechecked = new Set(changes.filter(row => row.path).map(row => key(row.source, row.path!)));
  const uncertain = new Set(changes.filter(row => row.kind === 'unknown' && !row.path).map(row => row.source));
  const used = new Set<string>();
  const history = new Map(histories.map(entry => [entry.task.item, entry]));
  const localAt = (task: ComparisonTask) => Map.groupBy(task.scan!.localObservations ?? [], row => row.site);
  const oldLocal = localAt(previous);
  const newLocal = localAt(current);
  const localValue = (list: ReturnType<typeof localAt>, site?: string) => (site && list.get(site) || [])
    .map(row => canonical([row.fact, row.premises, row.limits, row.method])).sort();
  const work = oldItems.map(entry => {
    const { kind, source, path, site } = entry.investigation!;
    const address = key(source, path);
    const before = oldMembers.get(address);
    const blob = canonical([source, before?.version]);
    const matchedRename = renamed.get(address) ?? (removed.get(blob)?.length === 1 && byVersion.get(blob)?.length === 1 ?
      byVersion.get(blob)![0]!.path : undefined);
    const available = (work: typeof entry | undefined) =>
      work && !used.has(work.item) && work.investigation!.kind === kind && sameMember(entry.investigation!, work.investigation!);
    const alternatives = matchedRename ? byPath.get(key(source, matchedRename))?.filter(available) : undefined;
    const direct = byItem.get(entry.item);
    const match = unlinked.has(source) ? undefined :
      available(direct) ? direct : alternatives?.length === 1 ? alternatives[0] : undefined;
    if (match) used.add(match.item);
    const destination = match?.investigation?.path;
    const after = destination ? newMembers.get(key(source, destination)) : undefined;
    const reasons = [];
    if (!match && (uncertain.has(source) || unlinked.has(source))) reasons.push('原文范围或前驱未核实');
    else if (!match) reasons.push('原调查位置未找到或已产生新的调查项');
    if (partial.has(source)) reasons.push('受管来源差异未查全');
    if (match && destination !== path) reasons.push('证据位置变化');
    if (rechecked.has(address) || changed.has(source + '/' + path)) reasons.push('原文版本、范围或处理变化');
    if (kind === 'observation' && match &&
        canonical(localValue(oldLocal, site)) !== canonical(localValue(newLocal, match.investigation?.site))) {
      reasons.push('局部观察或前提变化');
    }
    if (history.get(entry.item)?.observations.some(obs => changed.has(obs.source + '/' + obs.path))) reasons.push('独立取证变化');
    return { previous: entry.item, item: match?.item, revision: history.get(entry.item)?.revisions?.[entry.item] ?? 0,
      before: { investigation: entry.investigation!, raw: before?.raw, returns: undefined },
      after: match && { investigation: match.investigation!, raw: after?.raw, returns: undefined },
      evidence: entry.evidence, currentEvidence: match?.evidence, reasons, result: reasons.length ? '重查' : '没发现影响' };
  });
  return { work, changes, added: newItems.filter(item => !used.has(item.item)).map(item => item.item) };
}

function files(task: ComparisonTask) {
  return new Map(task.sources.flatMap(source => Object.entries(source.files ?? {}).map(([path, version]) =>
    [source.id + '/' + path, version] as const)));
}

function affected(histories: ComparisonHistory[], previous: Page[], pages: Page[], changed: Set<string>, recheck: Set<string>) {
  const old = histories[0]!.task;
  const records = pages.map(page => page.record);
  const owner = owners(records);
  const sources = new Set(old.sources.filter(s => [...changed].some(path => path.startsWith(s.id + '/')))
    .map(source => evidenceSource(source.id)));
  const formalLocations = new Set(records.filter(row => row.type === 'Evidence' && row.source && sources.has(row.source))
    .map(row => canonical([row.source, row.location])));
  function* observations() {
    yield* old.scan?.locations ?? [];
    for (const history of histories) {
      yield* history.observations;
      for (const entry of history.submissions) yield* entry.dependencies;
    }
  }
  const locations = new Map<string, Set<string>>();
  if (formalLocations.size || records.some(row => row.type === 'Evidence') && recheck.size) for (const ref of observations()) {
    if (!ref.digest || !formalLocations.size && !recheck.has(ref.id)) continue;
    const record = storedEvidence(ref);
    if (recheck.has(ref.id)) recheck.add(anchor(record));
    const key = canonical([record.source, record.location]);
    if (!formalLocations.has(key)) continue;
    const paths = locations.get(key) ?? new Set<string>();
    paths.add(ref.source + '/' + ref.path);
    locations.set(key, paths);
  }
  const impact = new Set<string>();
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

function callers(scan: ComparisonScan) {
  const byTarget = new Map<string, [string, Row['result'], Row['flows']][]>();
  for (const row of scan.inventory) if (row.kind === 'use') {
    for (const key of new Set([row.uses, row.target])) if (key !== undefined) {
      const group = byTarget.get(key) ?? [];
      group.push([row.id, row.result, row.flows]);
      byTarget.set(key, group);
    }
  }
  return new Map([...byTarget].map(([key, group]) => [key, canonical(group)]));
}

export function incremental(histories: ComparisonHistory[], task: ComparisonTask, reused: string[], previousPages: Page[], pages: Page[],
    artifacts: Artifact[], gaps: string[], versions = new Set([histories[0]!.task.knowledge.commit, task.knowledge.commit]),
    unlinkedSources = new Set<string>(), sourceDifferences: SourceDifference[] = []) {
  const previous = histories[0]!.task;
  const old = index(previous.scan!);
  const next = index(task.scan!);
  const nextBySubject = Map.groupBy(next, entry => entry.subject);
  const nextByExit = new Map(next.map(entry => [entry.exit.id, entry]));
  const oldHistories = new Map(histories.map(history => [history.task.item, history]));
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
  function sameManagedMember(old: Pick<Row, 'source' | 'path'>, next: Pick<Row, 'source' | 'path'>) {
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
  const oldCallers = callers(previous.scan!);
  const newCallers = callers(task.scan!);
  const callSignature = (byTarget: ReturnType<typeof callers>, row: Row) => {
    const name = row.entry?.split('/').at(-1);
    return name === undefined ? undefined : byTarget.get(name);
  };
  const exits = old.map(source => {
    const { exit, subject, decision } = source;
    const item = source.work.item;
    const history = oldHistories.get(item);
    const eligible = (entry: typeof source) => !used.has(entry.work.item) && sameManagedMember(exit, entry.exit);
    const direct = nextByExit.get(exit.id);
    let match = direct?.subject === subject && eligible(direct) ? direct : undefined;
    let alternatives = 0;
    if (!match) {
      const available = (nextBySubject.get(subject) ?? []).filter(eligible);
      alternatives = available.length;
      const signature = canonical(decision);
      const matching = available.filter(entry => canonical(entry.decision) === signature);
      const effects = canonical(exit.effects);
      const sameExit = available.filter(entry => entry.exit.path === exit.path && entry.exit.returns === exit.returns &&
        canonical(entry.exit.effects) === effects);
      match = (matching.length === 1 ? matching[0] : undefined) ?? (sameExit.length === 1 ? sameExit[0] : undefined)
        ?? (available.length === 1 && available[0]!.exit.path === exit.path ? available[0] : undefined);
    }
    const reasons: string[] = [];
    if (!match) reasons.push(alternatives ? '入口对应不唯一' : '原出口未找到');
    if (match) {
      used.add(match.work.item);
      if (canonical(decision) !== canonical(match.decision)) reasons.push('条件或后果变化');
      if (exit.path !== match.exit.path || exit.line !== match.exit.line) reasons.push('证据位置变化');
      if (changed.has(exit.source + '/' + exit.path)) reasons.push('来源文件变化');
      if (canonical(source.related.map(row => row.matches)) !== canonical(match.related.map(row => row.matches))) {
        reasons.push('连接成员变化');
      }
      if (callSignature(oldCallers, exit) !== callSignature(newCallers, match.exit)) reasons.push('调用方变化');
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
      for (const ref of source.work.evidence) fieldEvidence.add(ref);
    }
    if (sourceChange.fieldsChanged) {
      reasons.push('受管字段链或已知取值变化');
      for (const ref of source.work.evidence) fieldEvidence.add(ref);
    }
    if (sourceChange.lineageChanged) reasons.push('来源提交不在已核前驱线上');
    return { previous: item, item: match?.work.item, revision: history?.revisions?.[item] ?? 0,
      before: decision, after: match?.decision, evidence: source.work.evidence,
      currentEvidence: match?.work.evidence, reasons, result: reasons.length ? '重查' : '没发现影响' };
  });
  const survey = surveyWork(previous, task, histories, changed, sourceDifferences, unlinkedSources, sameManagedMember);
  const work = [...exits, ...survey.work];
  const mapping = new Map([[previous.item, task.item]]);
  for (const row of work) if (row.item) mapping.set(row.previous, row.item);
  const queries = previousQueries(histories, task, mapping);
  const changedQueries = new Set(queries.filter(query => query.changed).map(query => query.item));
  for (const row of work) {
    if (changedQueries.has(row.previous)) {
      row.reasons.push('反查成员变化');
      row.result = '重查';
    }
  }
  const added = [...next.filter(item => !used.has(item.work.item)).map(item => item.work.item), ...survey.added];
  const recheck = new Set([...fieldEvidence, ...work.filter(row => row.reasons.some(reason =>
    ['连接成员变化', '调用方变化', '反查成员变化', '状态域变化', '局部观察或前提变化',
      '原文版本、范围或处理变化', '原文范围或前驱未核实'].includes(reason))).flatMap(row => row.evidence)]);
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
    surveyChanges: survey.changes,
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
