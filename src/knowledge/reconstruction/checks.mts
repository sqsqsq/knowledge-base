import { calculations } from './calculations.mjs';
import { grid } from './grid.mjs';
import { timing } from './order.mjs';
import type { Branch, Cell, Frame, Rule } from './rules.mjs';
import type { Row } from './inventory.mjs';
import type { BranchRef } from './grid.mjs';
import { canonical } from '../../shared/values.mjs';
import { normalizeEffect } from '../model/semantics.mjs';

function effects(row: Row): NonNullable<Row['effects']> {
  if (row.effects) return row.effects;
  const result: NonNullable<Row['effects']> = { writes: [], sends: [] };
  for (const operation of row.did ?? []) {
    const send = /^(?:send|emit|发送|发出)\s+([^\s]+)$/.exec(operation);
    const write = /^([^\s=]+)\s*=\s*(['"]?)([^'"]+)\2$/.exec(operation);
    if (send) result.sends.push(send[1]!);
    else if (write) result.writes.push({ owner: write[1]!, value: write[3]!.trim() });
    else result.incomplete = true;
  }
  return result;
}

type ExitIssue = { state: 'contradiction' | 'unverified'; why: string };
const different = (why: string): ExitIssue => ({ state: 'contradiction', why });
const unverified = (why: string): ExitIssue => ({ state: 'unverified', why });

function mismatch(exit: Row, branch: Branch, control: string, owners: Set<string>, linked: Set<string>): ExitIssue | undefined {
  if (exit.observedEffect) {
    if (exit.event !== branch.event) return different('动作与出口记录不同');
    if (canonical(exit.exitWhen ?? {}) !== canonical(branch.when)) return different('原位条件与出口记录不同');
    if (canonical(exit.exitState?.slice().sort()) !== canonical(branch.state?.slice().sort())) return different('原状态与出口记录不同');
    if (canonical(normalizeEffect(exit.observedEffect)) !== canonical(normalizeEffect(branch.effect))) {
      return different('业务结果与出口记录不同');
    }
    return undefined;
  }
  if (exit.returns !== branch.effect.returns) return different('返回值与出口记录不同');
  const actual = effects(exit);
  const expected = branch.effect;
  const sends = expected.sends ?? [];
  const uncertain = !!(actual.calls?.length || actual.incomplete);
  if (actual.sends.some((name, index) => name !== sends[index]) || !uncertain && actual.sends.length !== sends.length) {
    return different('消息发送与出口记录不同');
  }
  if (actual.calls?.length) return unverified('未说明调用后果 ' + actual.calls.join('、'));
  if (actual.incomplete || actual.writes.some(row => row.value === undefined)) return unverified('出口的部分效果尚未核实');
  const state = actual.writes.at(-1)?.value ?? 'unchanged';
  const owner = actual.writes.at(-1)?.owner;
  if (owner && exit.by === 'read') {
    if (owners.has(owner) && owner !== control) return different('写入对象和控制目标不一致');
    if (owner !== control && control !== 'object.' + owner) return unverified('写入对象与控制目标未对齐');
  }
  if (owner && exit.by === 'scan' && linked.size > 1) return unverified('同一控制目标对应多个代码写入对象');
  if (actual.writes.length > 1 && new Set(actual.writes.map(write => write.owner)).size > 1) {
    return unverified('多个写入目标尚未对齐');
  }
  if (state !== (expected.state ?? 'unchanged')) return different('写入状态与出口记录不同');
  if (Object.keys(expected).some(slot => !['returns', 'state', 'sends'].includes(slot))) return unverified('出口未登记此业务结果');
  return undefined;
}

export function checkRules(inventory: Row[], rules: Rule[], cells: Cell[], frame: Frame) {
  const refs: BranchRef[] = rules.flatMap(rule => rule.detail.branches.map(branch => ({ rule, branch })));
  const exits = inventory.filter(row => row.kind === 'exit');
  const engine = calculations(frame);
  const too_coarse = [];
  const owners = new Set(inventory.filter(row => row.kind === 'state').map(row => row.owner!));
  const bindings = new Map<string, Set<string>>();
  for (const { rule, branch } of refs) {
    const row = exits.find(exit => exit.id === branch.exit);
    if (!row || row.by !== 'scan') continue;
    const targets = bindings.get(rule.detail.controls) ?? new Set<string>();
    for (const write of effects(row).writes) targets.add(write.owner);
    bindings.set(rule.detail.controls, targets);
  }
  for (const ref of refs) {
    const { branch } = ref;
    const exit = exits.find(row => row.id === branch.exit);
    if (!exit) continue;
    const issue = !branch.evidence.every(id => frame.verified.has(id)) || !exit.evidence.every(id => frame.verified.has(id))
      ? unverified('出口或规则依据未核实') : mismatch(exit, branch, ref.rule.detail.controls, owners,
        bindings.get(ref.rule.detail.controls) ?? new Set());
    ref.issue = issue?.why;
    if (issue) too_coarse.push({ branch: branch.id, exits: [exit.id], ...issue });
  }
  const written = refs.filter(ref => !ref.issue).map(ref => ref.branch.exit);
  const coverage = engine.coverage(exits, written);
  const missing = coverage.detail.absent ?? exits.map(row => row.id);
  const unresolved = inventory.filter(row => row.kind === 'gap').map(row => ({
    where: row.where, why: row.why, affects: row.affects, evidence: row.evidence,
  }));
  const table = grid(inventory, refs, cells, frame);
  const { order, questions } = timing(inventory, refs.filter(ref => !ref.issue), table.answers);
  const proposed = rules.find(rule => rule.evidence.length && rule.evidence.every(id => frame.verified.has(id)));
  const refsForNote = proposed && exits.filter(exit => proposed.detail.branches.some(branch =>
    branch.exit === exit.id && !refs.find(ref => ref.branch === branch)?.issue))
    .map(exit => 'list:' + exit.id);
  const note = proposed && refsForNote?.length ? { text: proposed.text, refs: refsForNote } : undefined;
  return {
    inventory: { scan: inventory.filter(row => row.by === 'scan').length, read: inventory.filter(row => row.by === 'read').length },
    exits: { listed: exits.length, answered: exits.length - missing.length, missing, too_coarse, unresolved },
    grid: table, order, questions, judgment: engine.follow(coverage, note),
  };
}
