import { investigationPlan } from '../../knowledge/reconstruction/calculations.mjs';
import { checkRules } from '../../knowledge/checks.mjs';
import { rules, revisions } from '../../knowledge/revisions.mjs';
import { advance, compare, localReading, locations, type History } from './item.mjs';
import { compareLocalObservations } from '../../knowledge/reconstruction/local-observations.mjs';
import { names } from '../../knowledge/identity.mjs';
import type { Page } from '../../knowledge/records.mjs';
import type { Condition, Row } from '../../knowledge/inventory.mjs';
import { usesFor } from '../../knowledge/projection/clauses.mjs';
import { acceptedEvidence } from './write-store.mjs';

export function review(histories: History[], gaps: string[], aggregate = false, baseline: Page[] = [],
    firstStep = advance(histories[0]!), effective = baseline) {
  const first = histories[0]!;
  const { task } = first;
  const work = aggregate ? undefined : task.scan?.items.find(item => item.item === task.item);
  const localRows = new Set(work?.rows);
  const localEvidence = new Set(work?.evidence);
  const scanned = (work ? task.scan?.inventory.filter(row => localRows.has(row.id) ||
    row.kind === 'gap' && row.evidence.some(id => localEvidence.has(id))) : task.scan?.inventory) ?? [];
  const facts = (work ? task.scan?.facts.filter(fact => fact.evidence.some(id => localEvidence.has(id))) : task.scan?.facts) ?? [];
  const scannedIds = new Set(scanned.map(row => row.id));
  const scannedExits = new Set(scanned.filter(row => row.kind === 'exit').map(row => row.id));
  const current = histories.map(history => revisions(history.submissions).current);
  const local = localReading(histories);
  const program = task.scan?.localObservations ?? [];
  const localComparison = compareLocalObservations(program, local.observations);
  const requirements = (work ? [work] : task.scan?.items ?? []).flatMap(item =>
    item.investigation ? [{ item: item.item, ...item.investigation, evidence: item.evidence }] : []);
  const sourceChecks = requirements.length || program.length || localComparison.length || local.limits.length ? {
    counts: { requirements: requirements.length, observations: program.length, read: local.observations.length,
      differences: localComparison.filter(row => row.state !== 'matched').length, limits: local.limits.length },
    requirements, comparison: localComparison, reading: local, limits: local.limits,
  } : undefined;
  const scopes = current.map(candidate => names(candidate, baseline, aggregate && histories.length > 1));
  const records = effective.map(page => page.record);
  const scenarios = new Set(records.flatMap(row => [
    ...(row.type === 'Scenario' ? [row.id] : []), ...(row.scenarios ?? []).map(item => item.id),
  ]));
  const uses = usesFor(records);
  const reading = current.flatMap((candidate, index) => (candidate?.inventory ?? []).map(row => ({
    ...row, id: aggregate ? histories[index]!.task.item + '/' + row.id : row.id,
  })));
  const diff = compare(task, reading.length ? reading : undefined, histories.flatMap(history => history.observations));
  const matched = new Map(diff?.pairs.filter(pair => scannedExits.has(pair.scan))
    .map(pair => [pair.read, pair.scan]));
  const normalize = (row: Row, resolve: (key: string, write?: boolean) => string) => {
    if (row.kind === 'state') return { ...row, owner: resolve(row.owner!) };
    if (row.kind === 'event' && row.on && row.conditions && !Array.isArray(row.conditions)) {
      const conditions = Object.fromEntries(Object.entries(row.conditions).map(([key, axis]) =>
        [key, axis.of ? { ...axis, of: resolve(axis.of) } : axis])) as Record<string, Condition>;
      return { ...row, on: resolve(row.on!), conditions };
    }
    if (row.kind === 'exit') return { ...row, did: row.did?.map(text =>
      text.replace(/^([^\s=]+)(\s*=)/, (_, name: string, equals: string) => resolve(name, true) + equals)) };
    return row;
  };
  const ambiguous: { item: string; kind: string; owner: string; identities: string[] }[] = [];
  const workByItem = new Map(task.scan?.items.map(item => [item.item, item]));
  const ownersByRow = new Map<string, typeof scopes>();
  for (const [index, history] of histories.entries()) {
    for (const id of workByItem.get(history.task.item)?.rows ?? []) {
      const owners = ownersByRow.get(id) ?? [];
      owners.push(scopes[index]!);
      ownersByRow.set(id, owners);
    }
  }
  const sourceRows = scanned.map(row => {
    const owners = histories.length === 1 ? scopes : ownersByRow.get(row.id) ?? [];
    return normalize(row, (name, write) => {
      const identities = new Set(owners.flatMap(resolve => {
        const id = resolve.known(name, write);
        return id ? [id] : [];
      }));
      if (identities.size === 1) return [...identities][0]!;
      if (identities.size > 1) ambiguous.push({ item: row.id, kind: 'scan_identity', owner: name, identities: [...identities] });
      return name;
    });
  });
  const inventory = [...sourceRows, ...reading.filter(row => !matched.has(row.id)).map(row => {
    const index = aggregate ? histories.findIndex(history => row.id.startsWith(history.task.item + '/')) : 0;
    return normalize(row, scopes[index]!);
  })];
  const claims = current.flatMap((candidate, index) => rules(candidate).map(rule => {
    const prefix = aggregate ? histories[index]!.task.item + '/' : '';
    const checkedUse = (applies: string | string[]) => {
      const targets = uses([applies].flat().map(id => scopes[index]!(id)));
      const checked = targets.filter(id => scenarios.has(id));
      return checked.length && targets.every(id => scenarios.has(id) || uses([id]).some(use => scenarios.has(use))) ?
        checked : undefined;
    };
    return { ...rule, subject: prefix + rule.subject, detail: { ...rule.detail, controls: scopes[index]!(rule.detail.controls),
      checkedUses: checkedUse(rule.detail.applies_to),
      branches: rule.detail.branches.map(branch => {
        const exit = scannedIds.has(branch.exit) ? branch.exit : prefix + branch.exit;
        return { ...branch, id: prefix + branch.id, exit: matched.get(exit) ?? exit,
          checkedUses: branch.applies_to === undefined ? undefined : checkedUse(branch.applies_to) };
      }) } };
  }));
  const cells = current.flatMap((candidate, index) => (candidate?.cells ?? []).map(cell => ({
    ...cell, controls: cell.controls ? scopes[index]!(cell.controls) : undefined,
  })));
  const verified = new Set([...local.locations, ...histories.flatMap(history =>
    [...locations(history.task), ...history.observations, ...acceptedEvidence(history)])]
    .filter(row => row.digest).map(row => row.id));
  if (gaps.length) verified.clear();
  const frame = { scope: task.workspace, subject: aggregate ? task.task : task.item,
    snapshot: firstStep.next.input, verified };
  const checks = checkRules(inventory, claims, cells, frame);
  const reviewed = histories.map((history, index) => {
    const step = index ? advance(history) : firstStep;
    return { item: history.task.item, revision: step.next.revision, decisions: current[index]?.decisions ?? [],
      gaps: step.gaps.filter(gap => gap !== '候选待核实，尚未验证规则覆盖范围') };
  });
  const conflicts = histories.flatMap(history => history.submissions.filter(entry => entry.revision === null)
    .map(entry => JSON.parse(entry.raw)));
  conflicts.push(...ambiguous);
  const pending = [
    ...gaps, ...current.flatMap(candidate => candidate?.unknown ?? []),
    ...claims.flatMap(rule => rule.detail.unknown?.map(limit => limit.text) ?? []),
    ...reviewed.flatMap(row => row.gaps.map(gap => row.item + ' ' + gap)),
    ...reviewed.filter(row => row.decisions.length).map(row => row.item + ' 有待核处置'),
    ...conflicts.map(row => row.item + (row.kind === 'scan_identity' ? ' 同一观察对应多个登记身份' : ' 竞争候选待比较')),
    ...claims.filter(rule => rule.kind === 'requirement').map(rule => rule.subject + ' 的批准范围和生效时间待核实'),
    ...checks.exits.missing.map(id => '未解释出口 ' + id),
    ...checks.grid.no_state.map(id => '缺少原状态 ' + id),
    ...checks.grid.limits.map(limit => limit.event + ' ' + limit.why),
    ...checks.exits.unresolved.map(row => row.where + ' ' + row.why),
  ];
  if (checks.grid.holes.length) pending.push('有未检查的格子');
  if (checks.grid.counts.conflict) pending.push('相同作用点存在冲突');
  if (checks.grid.counts.unexplained) pending.push('有已查但未解释的格子');
  if (checks.exits.too_coarse.length) pending.push('出口后果需要再核对');
  if (!reading.length) pending.push('缺少独立通读清单');
  if (diff && (diff.onlyScan.length || diff.onlyRead.length || diff.changed.length)) pending.push('两份清单有差异');
  if (sourceChecks?.counts.differences) pending.push('局部观察与独立通读仍有待核差异');
  if (sourceChecks?.counts.requirements) pending.push('来源应核项已登记，按原文、对端和前提复核');
  pending.push(...local.limits);
  if (checks.order.length || checks.questions.length) pending.push('先后与等待条件仍待核实');
  const plan = investigationPlan(pending.length > 0, scanned, facts, frame);
  const findings = [checks.judgment, ...checks.grid.findings];
  const selected = plan.selected.map(card => ({
    ...card, state: findings.some(finding => finding.question === card.id) ? 'evaluated' : card.state,
  }));
  return {
    checks: { ...checks, inventory: { ...checks.inventory, scan: scanned.length, read: reading.length, diff } },
    plan: { ...plan, selected }, reviewed, conflicts, sourceChecks,
    gaps: [...new Set(pending)], result: pending.length ? 'needs_more' : 'reviewed',
  };
}
