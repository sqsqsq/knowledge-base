import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { packageWorkspace } from '../scripts/package-workspace.mjs';

const base = mkdtempSync(join(tmpdir(), 'kb-24-'));
after(() => rmSync(base, { recursive: true, force: true }));
const zip = packageWorkspace(base);
const root = join(base, '工作 根');
const cwd = join(base, '业务 目录');
const docs = join(base, '制度');
for (const dir of [root, cwd, docs]) mkdirSync(dir);
execFileSync(join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', zip, '-C', root]);
const { checkRules } = await import(pathToFileURL(join(root, 'kit/knowledge/checks.mjs')).href);
const { revisions } = await import(pathToFileURL(join(root, 'kit/knowledge/revisions.mjs')).href);

const states = ['NONE', 'PENDING', 'OPEN', 'REJECTED'];
const binding = { of: 'binding', named: ['ACTIVE'], rest: 'OTHER' };
const policy_result = { named: ['REUSABLE'], rest: 'OTHER', unseen: ['失败'] };
const decision = { named: ['approve', 'reject'], rest: 'OTHER' };
const evidence = ['E1'];
const read = (id, kind, data) => ({ id, kind, by: 'read', evidence, ...data });
const action = (name, conditions) => read(name, 'event', { name, on: 'application', conditions });
const exit = (id, returns, did = []) => read(id, 'exit', { entry: 'service', line: Number(id.slice(1)), returns, did });
const inventory = [
  read('a', 'state', { owner: 'application', values: states }),
  action('submit', { binding, policy_result }),
  exit('x1', 'BINDING_REQUIRED'), exit('x2', 'OPEN', ['application=OPEN']),
  exit('x3', 'PENDING', ['application=PENDING', 'send request.v1']),
  read('req', 'message', { name: 'request', version: 'v1', way: '发送', keys: ['caseId', 'linkId'],
    reply: { message: 'response.v1', key: 'caseId', event: 'reply' } }),
];
const extra = [
  action('reply', { decision }), action('wrong-version', {}),
  exit('x4', 'HANDLED', ['application=OPEN']), exit('x5', 'HANDLED', ['application=REJECTED']),
  exit('x6', 'HANDLED'), exit('x7', 'IGNORED'), exit('x8', 'UNMATCHED'),
  read('reply-msg', 'message', { name: 'response', version: 'v1', way: '接收', keys: ['caseId', 'decision'] }),
];
function branch(id, exit, event, state, when, next, returns, sends = []) {
  return { id, exit, event, state, when, effect: { state: next, returns, sends }, evidence };
}
const first = [
  branch('invalid', 'x1', 'submit', states, { binding: 'OTHER' }, 'unchanged', 'BINDING_REQUIRED'),
  branch('direct', 'x2', 'submit', states, { binding: 'ACTIVE', policy_result: 'REUSABLE' }, 'OPEN', 'OPEN'),
  branch('first', 'x3', 'submit', ['NONE', 'REJECTED'], { binding: 'ACTIVE', policy_result: 'OTHER' }, 'PENDING', 'PENDING', ['request.v1']),
];
const ten = [
  ...first,
  branch('repeat', 'x3', 'submit', ['PENDING'], { binding: 'ACTIVE', policy_result: 'OTHER' }, 'PENDING', 'PENDING', ['request.v1']),
  branch('reopen', 'x3', 'submit', ['OPEN'], { binding: 'ACTIVE', policy_result: 'OTHER' }, 'PENDING', 'PENDING', ['request.v1']),
  branch('approve', 'x4', 'reply', ['PENDING'], { decision: 'approve' }, 'OPEN', 'HANDLED'),
  branch('reject', 'x5', 'reply', ['PENDING'], { decision: 'reject' }, 'REJECTED', 'HANDLED'),
  branch('other', 'x6', 'reply', ['PENDING'], { decision: 'OTHER' }, 'unchanged', 'HANDLED'),
  branch('ignore', 'x7', 'reply', ['NONE', 'OPEN', 'REJECTED'], {}, 'unchanged', 'IGNORED'),
  branch('wrong', 'x8', 'wrong-version', states, {}, 'unchanged', 'UNMATCHED'),
];
const rule = (branches, controls = 'application', subject = 'r') => ({
  subject, form: 'rule', kind: 'implementation', scope: '原始输入', text: '受控结果', evidence,
  detail: { applies_to: 'flow', controls, branches },
});
const check = (rows, claims, cells = []) => checkRules(rows, claims, cells, {
  subject: 'task', scope: 'w', snapshot: 'fixed', verified: new Set(evidence),
});

test('the independent 16 cells expose the exact two missing pre-states even with all exits listed', () => {
  const report = check(inventory, [rule(first)]);
  assert.deepEqual(report.grid.counts, { answered: 14, unchecked: 2, unexplained: 0, unreachable: 0, conflict: 0 });
  assert.deepEqual(report.grid.holes.map(row => row.state), ['PENDING', 'OPEN']);
  assert.deepEqual(report.exits.missing, []);
  assert.ok(report.questions.some(row => row.about === 'PENDING'));
  const missing = check(inventory, [rule([...first.slice(0, 2), { ...first[2], state: undefined }])]);
  assert.equal(missing.grid.counts.answered, 12);
  assert.equal(missing.grid.counts.unchecked, 4);
  assert.ok(missing.grid.no_state.includes('first'));
  assert.ok(check(inventory, [rule(first.slice(0, 2))]).exits.missing.includes('x3'));
});

test('ten branches cover 48, a deleted rule creates one hole and a new state creates twelve', () => {
  const rows = [...inventory, ...extra];
  const report = check(rows, [rule(ten)]);
  assert.equal(report.grid.counts.answered, 48);
  assert.equal(report.grid.counts.unchecked, 0);
  assert.equal(report.grid.counts.conflict, 0);
  assert.equal(report.exits.answered, 8);
  const deleted = check(rows, [rule(ten.filter(b => b.id !== 'reopen'))]);
  assert.equal(deleted.grid.counts.unchecked, 1);
  assert.equal(deleted.grid.holes[0].state, 'OPEN');
  const added = check([{ ...rows[0], values: [...states, 'CANCELLED'] }, ...rows.slice(1)], [rule(ten)]);
  assert.equal(added.grid.counts.answered, 48);
  assert.equal(added.grid.counts.unchecked, 12);
  assert.ok(added.grid.holes.every(row => row.state === 'CANCELLED'));
  assert.ok(report.order.some(row => row.branch === 'repeat' && row.orders?.some(pair =>
    pair.firstThenSecond === 'OPEN' && pair.secondThenFirst === 'REJECTED')));
  assert.ok(report.order.some(row => row.branch === 'reopen' && row.late?.some(seq =>
    seq.first === 'approve' && seq.late === 'reject' && seq.final === 'REJECTED')));
  const unknown = check(rows.filter(row => row.id !== 'reply-msg'), [rule(ten)]);
  assert.ok(unknown.order.some(row => row.branch === 'repeat' && !row.orders?.length));
});

test('an exit with a known write and message cannot be answered by changing either effect', () => {
  for (const patch of [{ sends: [] }, { state: 'OPEN' }]) {
    const edited = ten.map(row => row.id === 'repeat' ? { ...row, effect: { ...row.effect, ...patch } } : row);
    const report = check([...inventory, ...extra], [rule(edited)]);
    assert.ok(report.exits.too_coarse.some(item => item.branch === 'repeat'));
    assert.equal(report.grid.counts.answered, 47);
    assert.equal(report.grid.counts.unexplained, 1);
  }
});

test('stateless and another control cannot remove a registered state domain', () => {
  const disguised = rule(first.map(row => ({ ...row, state: undefined })));
  disguised.detail.stateless = '没有读取原状态';
  const report = check(inventory, [disguised]);
  assert.equal(report.grid.counts.unchecked, 16);
  assert.ok(report.grid.no_state.includes('first'));
  const other = rule([{ ...first[0], state: undefined }], '资格');
  other.detail.stateless = '独立核验';
  const separate = check(inventory, [other]);
  assert.equal(separate.grid.holes.filter(row => row.controls === 'application').length, 16);
  assert.ok(separate.grid.answers.some(row => row.controls === '资格'));
  const domains = [...inventory, read('new-event', 'event', {
    name: 'submit', on: 'application', conditions: { binding, policy_result: { named: ['REUSABLE', 'NEW'], rest: 'OTHER' } },
  })];
  for (const rows of [domains, [...domains].reverse()]) {
    const report = check(rows, [rule(first)]);
    assert.ok(report.grid.holes.some(row => row.when.policy_result === 'NEW'));
    assert.ok(report.grid.limits.some(row => row.why.includes('值域')));
  }
});

test('the write owner and unresolved calls are checked independently of the returned value', () => {
  const rows = [...inventory, read('other', 'state', { owner: 'binding', values: ['OPEN'] })];
  const edited = rows.map(row => row.id === 'x2' ? { ...row, did: ['binding=OPEN'] } : row);
  const mismatch = check(edited, [rule(first)]);
  assert.ok(mismatch.exits.too_coarse.some(item => item.branch === 'direct'));
  assert.equal(mismatch.grid.counts.answered, 10);
  const call = inventory.map(row => row.id === 'x1' ? { ...row, by: 'scan', did: ["request('bind', {x})"],
    effects: { writes: [], sends: [], calls: ['bind'] } } : row);
  assert.ok(check(call, [rule(first)]).exits.too_coarse.some(row => row.branch === 'invalid'));
});

test('counts distinguish unexplained, supported impossibility and conflicts by controls', () => {
  const cells = ['PENDING', 'OPEN'].map((state, i) => ({
    state: [state], event: 'submit', when: { binding: 'ACTIVE', policy_result: 'OTHER' },
    answer: 'unreachable', why: '入口条件不允许', evidence: i ? evidence : [],
  }));
  const report = check(inventory, [rule(first)], cells);
  assert.equal(report.grid.counts.unexplained, 1);
  assert.equal(report.grid.counts.unreachable, 1);
  const competing = { ...first[1], id: 'alternative', effect: { state: 'REJECTED', returns: 'no', sends: [] } };
  assert.equal(check(inventory, [rule([...first, competing])]).grid.counts.conflict, 4);
  assert.equal(check(inventory, [rule(first), rule([competing], 'another-result', 'other')]).grid.counts.conflict, 0);
  const huge = [read('s', 'state', { owner: 'application', values: states }),
    action('submit', Object.fromEntries(Array.from({ length: 40 }, (_, i) => ['axis' + i, { named: ['a', 'b'] }])))];
  const partial = check(huge, []);
  assert.ok(partial.grid.limits.length);
  assert.equal(partial.grid.counts.answered, 0);
});

function command(args, body, code = 0) {
  const tokens = [join(root, 'kb.cmd'), ...args, '--json'];
  const line = tokens.map(token => '"' + token + '"').join(' ');
  const run = spawnSync(process.env.ComSpec, ['/d', '/s', '/c', '"' + line + '"'], {
    cwd, input: body && JSON.stringify(body), encoding: 'utf8', windowsVerbatimArguments: true,
    timeout: 30_000, maxBuffer: 16 * 1024 * 1024,
  });
  assert.ifError(run.error);
  assert.equal(run.status, code, run.stdout + run.stderr);
  return JSON.parse(run.stdout);
}

before(() => {
  command(['init', '--config-file', '-', '--apply'], {
    format: 1, sources: [{ id: '资料', kind: 'directory', root: '../制度' }],
  });
});

test('the actual package checks a non-code rule, keeps previous uncertainty and rejects unknown names atomically', () => {
  writeFileSync(join(docs, '制度.md'), '# 登记办法\n\n现行条款 1　查验有效凭据后才可登记。\n');
  writeFileSync(join(cwd, '问题.txt'), '凭据核验的条件是什么？');
  const task = command(['build', '--source', '资料', '--goal-file', '问题.txt']);
  const exit = task.inventory.find(row => row.kind === 'exit');
  assert.ok(task.plan.selected.length);
  const item = task.next.item;
  const proof = command(['read', task.task, '--item', item, '--source', '资料', '--path', '制度.md', '--independent']);
  const evidence = [proof.evidence];
  const action = { id: 'new', by: 'read', kind: 'event', name: '登记', on: '凭据',
    conditions: { channel: { named: ['窗口', '终端'] } }, evidence };
  const claim = {
    subject: '凭据核验', kind: 'requirement', scope: '领用', form: 'rule', text: '先查验',
    evidence, detail: {
      controls: '资格', applies_to: '领用', stateless: '每次均核验',
      approval: { authority: null, scope: '领取', from: null },
      branches: [{ id: 'check', event: '登记', exit: exit.id, when: { channel: '窗口' },
        effect: { state: 'unchanged', returns: exit.returns, sends: [] }, evidence }],
    },
  };
  const base = { workspace: task.workspace, task: task.task, item, revision: 0, input: proof.input };
  const write = (body, code = 0) => command(['submit', task.task, '--item', item, '--file', '-'], body, code);
  const previous = { ...base, inventory: [action], claims: [claim], unknown: ['谁批准？'],
    decisions: [{ topic: '执行权限', scope: '领用', status: '待决定', basis: evidence, owner: '负责人', reason: '未见批准' }] };
  const accepted = write(previous);
  assert.equal(accepted.result, 'needs_more');
  assert.equal(accepted.checks.grid.counts.answered, 1);
  assert.equal(accepted.checks.grid.holes[0].when.channel, '终端');
  assert.equal(accepted.checks.inventory.scan, task.inventory.length);
  assert.equal(accepted.revision, 1);
  const modified = structuredClone(claim);
  modified.detail.branches[0].when.channel = '未登记';
  const invalid = write({ ...base, revision: 1, claims: [modified] }, 2);
  assert.match(invalid.gaps.join(' '), /未登记/);
  write({ ...base, revision: 1, inventory: [{ ...action, by: 'scan' }] }, 2);
  write({ ...base, revision: 1, claims: [{ ...claim, evidence: ['bad'] }] }, 2);
  assert.equal(command(['resume', task.task]).next.revision, 1);
  write({ ...base, revision: 1, inventory: [{ ...action, conditions: { channel: { named: ['窗口', '终端', '其他'] } } }] });
  const next = command(['read', task.task, '--result', item, '--revision', '2']).content;
  assert.deepEqual(next.unknown, previous.unknown);
  assert.deepEqual(next.decisions, previous.decisions);
  assert.deepEqual(next.claims, previous.claims);
  const summary = command(['review', task.task]);
  assert.equal(summary.checks.grid.counts.unchecked, 2);
  assert.equal(summary.checks.grid.counts.answered, 1);
  assert.equal(summary.reviewed[0].revision, 2);
  assert.ok(summary.gaps.includes('谁批准？'));
});

test('service exits from the real package stay independent of proposed branches and their revision history', () => {
  copyFileSync('examples/enrollment/inputs/service/operations.py', join(docs, 'operations.py'));
  const task = command(['build', '--source', '资料', '--goal-file', '-'], '核对每个出口及关联条件');
  const item = task.next.item;
  const proof = command(['read', task.task, '--item', item, '--source', '资料', '--path', 'operations.py', '--independent']);
  const evidence = [proof.evidence];
  const exits = task.inventory.filter(row => row.kind === 'exit' && row.path === 'operations.py');
  const handled = exits.filter(row => row.line === 32);
  const anchors = [17, 20, 23].map(line => exits.find(row => row.line === line)).concat(
    handled.find(row => row.effects.writes[0]?.value === 'OPEN'),
    handled.find(row => row.effects.writes[0]?.value === 'REJECTED'),
    handled.find(row => row.effects.writes.length === 0),
    exits.find(row => row.line === 27), exits.find(row => row.line === 33),
  );
  assert.ok(anchors.every(Boolean));
  const bound = ten.map(branch => ({
    ...branch, evidence, exit: anchors[Number(branch.exit.slice(1)) - 1].id,
    effect: { ...branch.effect, sends: branch.effect.sends.map(() => 'grant.requested.v1') },
  }));
  const registered = [...inventory, ...extra].filter(row => row.kind !== 'exit').map(row => {
    const entry = { ...row, evidence };
    if (row.id === 'req') Object.assign(entry, { name: 'grant.requested', reply: { ...row.reply, message: 'grant.decided.v1' } });
    if (row.id === 'reply-msg') entry.name = 'grant.decided';
    return entry;
  });
  const identity = { workspace: task.workspace, task: task.task, item, input: proof.input };
  const write = (revision, body, code = 0) => command(['submit', task.task, '--item', item, '--file', '-'],
    { ...identity, revision, ...body }, code);
  const claim = { ...rule(bound), evidence };
  const result = write(0, { inventory: registered, claims: [claim] });
  assert.equal(result.checks.grid.counts.answered, 48);
  assert.ok(result.checks.exits.missing.some(id => exits.find(row => row.id === id).returns === 'RESTORED'));
  const changed = structuredClone(claim);
  changed.detail.branches[0].state = ['NOT_REGISTERED'];
  assert.match(write(1, { claims: [changed] }, 2).gaps.join(' '), /NOT_REGISTERED/);
  const missing = write(1, { withdraw: [{ rule: 'r', id: 'reopen', reason: '复核分支边界' }] });
  assert.equal(missing.checks.grid.counts.unchecked, 1);
  const amended = write(2, { claims: [{ ...claim, detail: { ...claim.detail, branches: [bound[4]] } }] });
  assert.equal(amended.checks.grid.counts.answered, 48);
  const added = write(3, { inventory: [{ ...registered[0], values: [...states, 'CANCELLED'] }] });
  assert.equal(added.checks.grid.counts.unchecked, 12);
  assert.equal(command(['review', task.task]).checks.grid.counts.unchecked, 12);
  const firstResult = command(['read', task.task, '--result', item, '--revision', '1']);
  assert.equal(firstResult.content.claims[0].detail.branches.length, 10);
  const unresolved = { id: 'gap-1', state: ['PENDING'], event: 'submit',
    when: { binding: 'ACTIVE', policy_result: 'OTHER' }, answer: 'unexplained', why: '尚未核对重复提交', evidence };
  assert.match(write(4, { cells: [{ ...unresolved, id: undefined }] }, 2).gaps.join(' '), /id/);
  assert.equal(command(['resume', task.task]).next.revision, 4);
  const open = write(4, { cells: [unresolved], unknown: ['是否会重发'] });
  assert.equal(open.checks.grid.counts.unexplained, 1);
  const close = [
    { kind: 'cell', id: unresolved.id, reason: '已核对重复提交的分支', evidence },
    { kind: 'unknown', id: '是否会重发', reason: '已读取实际发送点', evidence },
  ];
  write(5, { withdraw: [{ ...close[0], evidence: [] }] }, 2);
  const resolved = write(5, { withdraw: close });
  assert.equal(resolved.checks.grid.counts.unexplained, 0);
  assert.ok(!resolved.gaps.includes('是否会重发'));
  assert.deepEqual(command(['read', task.task, '--result', item, '--revision', '5']).content.cells, [unresolved]);
  const conflict = write(5, { withdraw: [{ ...close[0], reason: '另一个意见' }] }, 4);
  assert.equal(conflict.result, 'revision_conflict');
  const summary = command(['review', task.task]);
  assert.ok(summary.conflicts.some(row => row.item === item));
});

test('a numbered cell takes over its legacy position without changing the old revision', () => {
  const old = { event: 'reply', state: ['CANCELLED'], when: { decision: 'approve' },
    answer: 'unexplained', why: '待核', evidence: [] };
  const entry = (revision, body) => ({ revision, raw: JSON.stringify(body) });
  const history = revisions([
    entry(1, { cells: [old, { ...old, when: { decision: 'reject' } }] }),
    entry(2, { cells: [{ ...old, id: 'after-cancel' }] }),
    entry(3, { withdraw: [{ kind: 'cell', id: 'after-cancel', reason: '补证', evidence }] }),
  ]);
  assert.equal(history.result.get(1).cells[0].id, undefined);
  assert.equal(history.result.get(2).cells.length, 2);
  assert.equal(history.result.get(2).cells.filter(cell => cell.id === 'after-cancel').length, 1);
  assert.deepEqual(history.current.cells, [{ ...old, when: { decision: 'reject' } }]);
});

test('an unresolved sibling cannot erase the registered state domain of a shared scan row', () => {
  writeFileSync(join(docs, 'state.mjs'), "export function set(flag, order) {if(flag){order.status='ACTIVE';return 'ok'} order.status='FROZEN';return 'pause'}");
  const task = command(['build', '--source', '资料', '--goal-file', '-'], '登记状态');
  const exits = task.inventory.filter(row => row.path === 'state.mjs' && row.kind === 'exit');
  const state = task.inventory.find(row => row.path === 'state.mjs' && row.kind === 'state');
  function submit(exit, body) {
    const item = task.items.find(work => work.rows.includes(exit.id)).item;
    const read = command(['read', task.task, '--item', item, '--source', '资料', '--path', 'state.mjs', '--independent']);
    if (body.inventory) body.inventory[0].evidence = [read.evidence];
    command(['submit', task.task, '--item', item, '--file', '-'], {
      workspace: task.workspace, task: task.task, item, input: read.input, revision: 0, ...body,
    });
  }
  const first = exits.find(row => row.returns === 'ok');
  const other = exits.find(row => row.returns === 'pause');
  const owner = state.owner;
  const evidence = first.evidence;
  const actor = { subject: owner, kind: 'implementation', form: 'object', scope: '状态', text: '登记', evidence,
    detail: { type: 'BusinessObject', name: '登记', identity: { namespace: 'test', key: 'id', period: 'v1' } } };
  submit(first, {
    inventory: [{ id: 'event', kind: 'event', by: 'read', name: 'set', on: owner, conditions: {}, evidence }],
    claims: [actor, { subject: '更新', form: 'rule', kind: 'implementation', scope: '状态', text: '更新', evidence,
      detail: { controls: owner, applies_to: owner, branches: [{ id: 'active', exit: first.id, event: 'set',
        state: ['NONE', 'ACTIVE'], when: {}, effect: { state: 'ACTIVE', returns: 'ok', sends: [] }, evidence }] } }],
  });
  const holes = () => command(['review', task.task]).checks.grid.holes.map(point => point.state);
  assert.deepEqual(holes(), ['FROZEN']);
  submit(other, { unknown: ['暂停条件需要补查'] });
  assert.deepEqual(holes(), ['FROZEN']);
});

test('local item numbers, pending decisions and drift survive task review', () => {
  writeFileSync(join(docs, 'extra.md'), '# 事项\n\n现行条款 1　先登记。\n\n现行条款 2　再核验。\n');
  const task = command(['build', '--source', '资料', '--goal-file', '-'], '分项核对');
  const rows = task.inventory.filter(row => row.path === 'extra.md' && row.kind === 'exit');
  for (const [index, row] of rows.entries()) {
    const item = task.items.find(item => item.rows.includes(row.id)).item;
    const read = command(['read', task.task, '--item', item, '--source', '资料', '--path', 'extra.md', '--independent']);
    const evidence = [read.evidence];
    const body = {
      workspace: task.workspace, task: task.task, item, revision: 0, input: read.input,
      inventory: [{ id: 'x1', by: 'read', kind: 'exit', entry: row.entry, clause: row.clause, returns: row.returns,
        did: [], evidence }],
      claims: [{ ...rule([branch('same', 'x1', 'step', undefined, {}, 'unchanged', row.returns)], 'action', 'same'),
        evidence, detail: { controls: 'action', applies_to: 'scope', stateless: '无状态记录',
          branches: [{ ...branch('same', 'x1', 'step', undefined, {}, 'unchanged', row.returns), evidence }] } }],
      decisions: [{ topic: '责任', scope: '事项', status: '待决定', owner: '主管', reason: '缺资料', basis: evidence }],
    };
    body.inventory.push({ id: 'event', by: 'read', kind: 'event', on: 'action', name: 'step', conditions: {}, evidence });
    command(['submit', task.task, '--item', item, '--file', '-'], body);
    if (index === 1) {
      command(['submit', task.task, '--item', item, '--file', '-'], { ...body, unknown: ['不同意见'] }, 4);
      command(['read', task.task, '--item', item, '--source', '资料', '--path', 'extra.md', '--lines', '1-1']);
    }
  }
  const summary = command(['review', task.task]);
  assert.equal(summary.checks.exits.answered, 2);
  assert.equal(summary.result, 'needs_more');
  assert.ok(summary.conflicts.some(row => row.unknown?.includes('不同意见')));
  assert.ok(summary.reviewed.some(row => row.decisions?.some(decision => decision.owner === '主管')));
  assert.ok(summary.gaps.some(gap => gap.includes('前一修订待复核')));
});
