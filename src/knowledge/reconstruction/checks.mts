import { calculations } from './calculations.mjs';
import { grid } from './grid.mjs';
import { timing } from './order.mjs';
import type { Branch, Cell, Frame, Rule } from './rules.mjs';
import type { Row } from './inventory.mjs';
import type { BranchRef } from './grid.mjs';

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

function mismatch(exit: Row, branch: Branch, control: string, owners: Set<string>, linked: Set<string>) {
  if (exit.returns !== branch.effect.returns) return '返回值与出口记录不同';
  const actual = effects(exit);
  const expected = branch.effect;
  if (actual.calls?.length) return '未说明调用后果 ' + actual.calls.join('、');
  if (actual.sends.length !== expected.sends.length ||
      actual.sends.some((name, index) => name !== expected.sends[index])) return '消息发送与出口记录不同';
  if (actual.incomplete || actual.writes.some(row => row.value === undefined)) return '出口的部分效果尚未核实';
  const state = actual.writes.at(-1)?.value ?? 'unchanged';
  const owner = actual.writes.at(-1)?.owner;
  if (owner && exit.by === 'read') {
    if (owners.has(owner) && owner !== control) return '写入对象和控制目标不一致';
    if (owner !== control && control !== 'object.' + owner) return '写入对象与控制目标未对齐';
  }
  if (owner && exit.by === 'scan' && linked.size > 1) return '同一控制目标对应多个代码写入对象';
  if (actual.writes.length > 1 && new Set(actual.writes.map(write => write.owner)).size > 1) {
    return '多个写入目标尚未对齐';
  }
  if (state !== expected.state) return '写入状态与出口记录不同';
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
    ref.issue = !branch.evidence.every(id => frame.verified.has(id)) || !exit.evidence.every(id => frame.verified.has(id))
      ? '出口或规则依据未核实' : mismatch(exit, branch, ref.rule.detail.controls, owners,
        bindings.get(ref.rule.detail.controls) ?? new Set());
    if (ref.issue) too_coarse.push({ branch: branch.id, exits: [exit.id], why: ref.issue });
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
