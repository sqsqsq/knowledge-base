import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { packageWorkspace } from '../scripts/package-workspace.mjs';
import { fieldRoute, gateG1, gateG2, policyP1, policyP2, receiver } from './fixtures/p5w-field-versions.mjs';

const temp = resolve(tmpdir());
const base = mkdtempSync(join(temp, 'kb-p5w-'));
after(() => {
  const local = relative(temp, resolve(base));
  assert.ok(local.startsWith('kb-p5w-') && !local.includes(sep) && !isAbsolute(local));
  rmSync(base, { recursive: true, force: true, maxRetries: 3 });
});
const archive = packageWorkspace(join(base, '包'));
const cwd = join(base, '调用 方');
const hooks = join(base, '空 hooks');
mkdirSync(cwd);
mkdirSync(hooks);

function git(root, ...args) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^GIT_/i.test(key)) delete env[key];
  Object.assign(env, { GIT_CONFIG_GLOBAL: 'NUL', GIT_CONFIG_NOSYSTEM: '1' });
  return execFileSync('git.exe', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'core.hooksPath=' + hooks, ...args], { cwd: root, env, encoding: 'utf8' }).trim();
}

function workspace(parent, name, sources, knowledge) {
  const root = join(parent, name);
  mkdirSync(root);
  execFileSync(join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', archive, '-C', root]);
  function call(args, input, code = 0) {
    const line = [join(root, 'kb.cmd'), ...args, '--json'].map(value => '"' + value + '"').join(' ');
    const run = spawnSync(process.env.ComSpec, ['/d', '/s', '/c', '"' + line + '"'], {
      cwd, input, encoding: 'utf8', windowsVerbatimArguments: true, timeout: 60_000, maxBuffer: 16 * 1024 * 1024,
    });
    assert.ifError(run.error);
    assert.equal(run.status, code, run.stdout + run.stderr);
    return JSON.parse(run.stdout);
  }
  call(['init', '--config-file', '-', '--apply'], JSON.stringify({ format: 1, sources, knowledge }));
  return { root, call };
}

const fault = join(base, '中断夹具.mjs');
writeFileSync(fault, [
  "import { DatabaseSync } from 'node:sqlite';",
  "const exec = DatabaseSync.prototype.exec;",
  "DatabaseSync.prototype.exec = function (text) {",
  "  const table = process.env.P5W_BREAK_LINK === '1' ? 'scan_work' : 'scan_chunks';",
  "  const batch = text === 'COMMIT' && this.prepare('SELECT 1 FROM sqlite_schema WHERE name=?').get(table) &&",
  "    this.prepare('SELECT 1 FROM ' + table + ' LIMIT 1').get();",
  "  exec.call(this, text);",
  "  if (batch) process.exit(71);",
  "};",
].join('\n'));

function interrupt(root, sources, linking = false) {
  const run = spawnSync(process.execPath, ['--import', pathToFileURL(fault).href, join(root, 'kit/cli/kb.mjs'),
    root, 'build', ...sources.flatMap(id => ['--source', id]), '--goal-file', '-', '--json'],
  { cwd, env: { ...process.env, P5W_BREAK_LINK: linking ? '1' : '0' }, input: '核对固定来源和恢复点', encoding: 'utf8', timeout: 60_000 });
  assert.ifError(run.error);
  assert.equal(run.status, 71, run.stdout + run.stderr);
  assert.equal(run.stdout, '');
}

function markdown(count, folder) {
  const files = [];
  for (let i = 0; i < count; i++) {
    const path = '资料-' + String(i).padStart(3, '0') + '.md';
    files.push(path);
    writeFileSync(join(folder, path), '# 规则\n\n条款 ' + i + '　事前核对本次登记。\n');
  }
  return files;
}

test('P5W persists the first completed batch and resumes the same input and pinned Git revision in a new process', t => {
  const [notes, repo] = ['普通 资料', '政策 仓'].map(name => join(base, name));
  mkdirSync(notes);
  mkdirSync(repo);
  markdown(42, notes);
  markdown(39, repo);
  git(repo, 'init', '-q', '-b', 'main', '--template=' + hooks);
  git(repo, 'add', '--', '.');
  git(repo, 'commit', '-qm', 'original');
  const original = git(repo, 'rev-parse', 'HEAD');
  const sources = [
    { id: '资料', kind: 'directory', root: '../普通 资料' },
    { id: '策略', kind: 'git', root: '../政策 仓' },
  ];
  const { root, call } = workspace(base, '续跑 工作区', sources);
  interrupt(root, ['资料', '策略']);
  const tasks = call(['status']).tasks;
  assert.equal(tasks.length, 1);
  const pending = call(['status', tasks[0].task]);
  assert.equal(pending.result, 'waiting_for_scan');
  assert.equal(pending.progress.scanned, 32);
  assert.equal(pending.progress.listed, 81);
  assert.equal(pending.progress.batches, 1);
  assert.equal(pending.sources.find(row => row.id === '策略').commit, original);
  assert.equal(pending.locations, undefined);
  assert.equal(call(['review', pending.task], undefined, 4).result, 'stale_input');

  writeFileSync(join(repo, '资料-000.md'), '# 临时\n\n新 HEAD 的不同结果。\n');
  git(repo, 'add', '--', '.');
  git(repo, 'commit', '-qm', 'unselected update');
  const done = call(['resume', pending.task]);
  assert.equal(done.result, 'waiting_for_analysis');
  assert.equal(done.task, pending.task);
  assert.equal(done.ranges.length, 81);
  assert.ok(done.inventory.some(row => row.source === '策略' && row.path === '资料-000.md' && row.returns?.includes('条款 0')));
  assert.ok(!JSON.stringify(done.inventory).includes('新 HEAD'));

  const db = new DatabaseSync(join(root, '.kb', 'tasks.sqlite'), { readOnly: true });
  try {
    const task = JSON.parse(db.prepare('SELECT data FROM tasks WHERE id=?').get(pending.task).data);
    assert.equal(task.scan, undefined);
    assert.ok(task.sources.every(source => source.files === undefined));
    assert.ok(db.prepare('SELECT count(*) AS n FROM scan_chunks WHERE task=?').get(pending.task).n > 1);
  } finally {
    db.close();
  }
  t.diagnostic(JSON.stringify({ interrupted: pending.progress, finalMembers: done.ranges.length, fixed: original }));
});

test('P5W denies revoked pending work and refuses a changed directory without completing a mixed snapshot', () => {
  const notes = join(base, '受管 目录');
  mkdirSync(notes);
  const paths = markdown(40, notes);
  const sources = [{ id: '资料', kind: 'directory', root: '../受管 目录' }];
  const { root, call } = workspace(base, '可撤权 工作区', sources);
  const config = join(root, 'kb.sources.json');
  const grant = sources => writeFileSync(config, JSON.stringify({ format: 1, version: 'fixture', sources }));
  const full = { id: '资料', version: 'allowed', paths };
  grant([full]);
  interrupt(root, ['资料']);
  const id = call(['status']).tasks[0].task;
  const before = call(['status', id]).progress;
  grant([{ ...full, paths: paths.slice(1) }]);
  const denied = call(['resume', id], undefined, 3);
  assert.ok(!JSON.stringify(denied).includes(paths[0]));
  assert.equal(denied.inventory, undefined);
  grant([full]);
  assert.deepEqual(call(['status', id]).progress, before);

  const change = join(notes, paths[0]);
  const original = readFileSync(change);
  writeFileSync(change, '# 后到资料\n\n这份文字在任务中断后变化。');
  assert.equal(call(['resume', id], undefined, 4).result, 'stale_input');
  assert.equal(call(['status', id]).result, 'waiting_for_scan');
  assert.equal(call(['review', id], undefined, 4).result, 'stale_input');
  writeFileSync(change, original);
  assert.equal(call(['resume', id]).ranges.length, paths.length);
  assert.equal(call(['status']).tasks.length, 1);
});


test('P5W derives cross-source value alternatives, failure paths and early exits from pinned inputs', async t => {
  const parent = join(base, '映射 场景');
  mkdirSync(parent);
  const [policy, gateway, consumer, knowledge] = ['策略 仓', '网关 仓', '接收 资料', '知识 仓'].map(name => join(parent, name));
  for (const root of [policy, gateway, consumer, knowledge]) mkdirSync(root);
  for (const repo of [policy, gateway, knowledge]) git(repo, 'init', '-q', '-b', 'main', '--template=' + hooks);
  const put = (repository, file, content) => {
    writeFileSync(join(repository, file), content);
    git(repository, 'add', '--', file);
    git(repository, 'commit', '-qm', file);
    return git(repository, 'rev-parse', 'HEAD');
  };
  const p1 = put(policy, 'policy.py', policyP1);
  const g1 = put(gateway, 'gate.mjs', gateG1);
  writeFileSync(join(consumer, 'consumer.mjs'), receiver + 'export function recordReceipt() { return "RECEIVED"; }\n');
  const sources = [
    { id: '策略', kind: 'git', root: '../策略 仓' },
    { id: '网关', kind: 'git', root: '../网关 仓' },
    { id: '接收', kind: 'directory', root: '../接收 资料' },
  ];
  const { root, call } = workspace(parent, '生产 工作区', sources,
    { id: '正式基线', root: '../知识 仓', ref: 'refs/heads/main' });
  writeFileSync(join(root, 'kb.sources.json'), JSON.stringify({
    format: 1, version: 'field-contract-1', fieldRoutes: [fieldRoute],
    sources: fieldRoute.steps.map(step => ({ id: step.source, version: 'grant-1', paths: [step.path] })),
  }));
  const build = (previous, feedbackPath) => call(['build', ...sources.flatMap(source => ['--source', source.id]),
    ...(previous ? ['--previous', previous] : []), ...(feedbackPath ? ['--feedback-file', feedbackPath] : []),
    '--goal-file', '-'], '对照策略原值与接收端观察');
  const summary = task => call(['review', task.task]);
  const route = task => summary(task).transfers[0];
  const handoff = (from, step, value) => from.reverse.find(result => result.step === step && result.value === value);
  const normal = observation => observation.origins.filter(origin => 'value' in origin).map(origin => origin.value).sort();
  const observedSeed = build();
  const { storedEvidence } = await import(pathToFileURL(join(root, 'kit/knowledge/merge.mjs')).href);
  const { renderRecord } = await import(pathToFileURL(join(root, 'kit/knowledge/format.mjs')).href);
  const officialFiles = join(knowledge, 'kb');
  mkdirSync(officialFiles);
  for (const [id, output, text] of [
    ['new-origin', 'NEW', '正常到达时 NEW 只来自 N。'],
    ['receipt', 'RECEIVED', '收件后记录 RECEIVED。'],
  ]) {
    const exit = observedSeed.inventory.find(row => row.source === '接收' && row.kind === 'exit' && row.returns === output);
    const proof = storedEvidence(observedSeed.locations.find(row => row.id === exit.evidence[0]));
    const rule = { id, name: text, type: 'BusinessRule', evidence: [], claims: [
      { id: 'rule', label: text, text, scope: '静态观测', kind: 'observation', evidence: [proof.id] },
    ] };
    for (const record of [proof, rule]) writeFileSync(join(officialFiles, record.id + '.md'), renderRecord(record));
  }
  git(knowledge, 'add', 'kb');
  git(knowledge, 'commit', '-qm', 'formal receiver observations');
  const accepted = git(knowledge, 'rev-parse', 'HEAD');
  const feedbackPath = join(parent, '成果登记.json');
  writeFileSync(feedbackPath, JSON.stringify({ artifacts: ['new-origin', 'receipt'].map(id =>
    ({ id, owner: '值班负责人', state: 'active', refs: [accepted + '/' + id + '/rule'] })) }));
  const first = build();
  const original = route(first);
  assert.equal(original.status, 'bounded', JSON.stringify(original.limitations));
  assert.deepEqual(original.steps.slice(0, 2).map(step => step.version), [p1, g1]);
  assert.deepEqual(normal(handoff(original, 1, false)), ['N']);
  assert.ok(handoff(original, 1, false).origins.some(origin => origin.unavailableAt === 1));
  assert.equal(handoff(original, 1, false).unique, false);
  assert.equal(handoff(original, 1, true).unique, true);
  assert.deepEqual(normal(handoff(original, 2, 'NEW')), ['N']);
  const evidence = handoff(original, 1, false).evidence[0];
  const observed = call(['read', first.task, '--item', first.next.item, '--evidence', evidence]);
  assert.ok(observed.content.includes('export function') || observed.content.includes('return') ||
    observed.content.includes('if'));
  const receiverExit = first.inventory.find(row => row.source === '接收' && row.kind === 'exit' && row.returns === 'NEW');
  const receiverWork = first.items.find(work => work.rows.includes(receiverExit.id));
  const upstreamRefs = new Set(original.traces.flatMap(trace => trace.visits.filter(visit => visit.step === 0)
    .flatMap(visit => visit.evidence)));
  const upstream = first.locations.find(ref => ref.source === '策略' && ref.digest && upstreamRefs.has(ref.id));
  assert.ok(upstream);
  const scoped = call(['read', first.task, '--item', receiverWork.item, '--evidence', upstream.id]);
  assert.equal(scoped.digest, upstream.digest);
  assert.equal(scoped.version, p1);
  assert.ok(summary(first).checks.exits.listed > 0);
  assert.ok(Array.isArray(summary(first).checks.order));

  const p2 = put(policy, 'policy.py', policyP2);
  const later = build(first.task, feedbackPath);
  const expanded = route(later);
  assert.equal(later.incremental.fieldRoutes[0].result, '变化');
  assert.ok(later.incremental.work.some(item => item.reasons.includes('受管字段链或已知取值变化')));
  assert.deepEqual(expanded.steps.slice(0, 2).map(step => step.version), [p2, g1]);
  assert.deepEqual(normal(handoff(expanded, 1, false)), ['H', 'N']);
  assert.deepEqual(normal(handoff(expanded, 2, 'NEW')), ['H', 'N']);
  assert.ok(handoff(expanded, 2, 'NEW').origins.some(origin => origin.unavailableAt === 1));
  assert.equal(summary(first).transfers[0].steps[0].version, p1);
  const feedback = later.incremental.feedback.map(row => [row.id, row.result]);
  t.diagnostic(JSON.stringify({ affected: later.incremental.affected, feedback }));
  assert.ok(later.incremental.affected.includes('new-origin/rule'));
  assert.ok(!later.incremental.affected.includes('receipt/rule'));
  assert.deepEqual(feedback, [['new-origin', '待复核'], ['receipt', '没发现影响']]);
  const carry = build(later.task, feedbackPath);
  assert.deepEqual(carry.incremental.fieldRoutes, []);
  assert.deepEqual(carry.incremental.feedback.map(row => [row.id, row.result]), feedback);

  const g2 = put(gateway, 'gate.mjs', gateG2);
  const redirected = build(later.task);
  const current = route(redirected);
  assert.deepEqual(current.steps.slice(0, 2).map(step => step.version), [p2, g2]);
  assert.deepEqual(normal(handoff(current, 1, false)), ['N']);
  assert.deepEqual(normal(handoff(current, 2, 'NEW')), ['N']);
  assert.ok(current.traces.some(trace => trace.origin.value === 'H' && trace.visits.at(-1).value === 'REVIEW' &&
    trace.visits.at(-1).reached === false && trace.visits.every(visit => visit.step < 2)));

  const clean = route(build());
  const meaning = value => value.reverse.map(({ evidence: _, ...result }) => result);
  assert.deepEqual(meaning(current), meaning(clean));
  t.diagnostic(JSON.stringify({ p1, p2, g1, g2, normalFalse: [original, expanded, current]
    .map(result => normal(handoff(result, 1, false))), reviewStopsBeforeReceiver: true }));

  put(gateway, 'gate.mjs', gateG2.replace('return "REVIEW"', 'return externalDisposition(code)'));
  const uncertain = route(build(redirected.task));
  assert.equal(uncertain.status, 'partial');
  assert.ok(uncertain.limitations.some(value => value.includes('未解析') || value.includes('未核实')));
  assert.ok(uncertain.reverse.every(result => !result.unique));
  const narrow = call(['build', '--source', '网关', '--previous', redirected.task, '--goal-file', '-'],
    '只观察本方网关');
  assert.ok(narrow.transfers[0].steps.some(step => step.coverage === 'outside_scope'));
  assert.ok(!JSON.stringify(narrow).includes('policy.py'));
  assert.ok(!JSON.stringify(narrow).includes('consumer.mjs'));
});

test('P5W does not derive a unique source from an overwritten input parameter', async t => {
  for (const [name, path, changedPolicy, gate] of [
    ['JS', 'gate.mjs', policyP2, gateG1.replace('  return code === "R";', '  if (code === "H") code = "R";\n  return code === "R";')],
    ['TS', 'gate.ts', policyP2, gateG1
      .replace('screen(code, timedOut)', 'screen(code: string, timedOut: boolean)')
      .replace('  return code === "R";', '  code = normalize(code);\n  return code === "R";')
      .concat('function normalize(code: string) { return "R"; }\n')],
    ['Python', 'gate.mjs', policyP2.replace('def decide(mode):', 'def decide(mode):\n    mode = "reuse"'), gateG1],
    ['Python 元组', 'gate.mjs', 'def normalize(mode):\n    return "reuse", "默认"\n\n' +
      policyP2.replace('def decide(mode):', 'def decide(mode):\n    mode, reason = normalize(mode)'), gateG1],
    ['Python 连续赋值', 'gate.mjs', policyP2.replace('def decide(mode):', 'def decide(mode):\n    code = mode = "reuse"'), gateG1],
    ['JS 数组解构', 'gate.mjs', policyP2, gateG1
      .replace('  return code === "R";', '  let reason;\n  [code, reason] = normalize(code);\n  return code === "R";')
      .concat('function normalize(code) { return "RX"; }\n')],
    ['JS 对象解构', 'gate.mjs', policyP2, gateG1
      .replace('  return code === "R";', '  ({ code } = normalize(code));\n  return code === "R";')
      .concat('function normalize(code) { return { code: "R" }; }\n')],
    ['JS 连续赋值', 'gate.mjs', policyP2, gateG1
      .replace('  return code === "R";', '  let copy;\n  copy = code = "R";\n  return code === "R";')],
  ]) {
    await t.test(name, child => {
      const parent = join(base, '参数覆盖 ' + name);
      mkdirSync(parent);
      const paths = [['策略', 'policy.py', changedPolicy], ['网关', path, gate], ['接收', 'consumer.mjs', receiver]];
      for (const [id, file, text] of paths) {
        mkdirSync(join(parent, id));
        writeFileSync(join(parent, id, file), text);
      }
      const { root, call } = workspace(parent, '工作区', paths.map(([id]) => ({ id, kind: 'directory', root: '../' + id })));
      const steps = fieldRoute.steps.map(step => step.source === '网关' ? { ...step, path } : step);
      writeFileSync(join(root, 'kb.sources.json'), JSON.stringify({ format: 1, version: 'field-contract-1',
        fieldRoutes: [{ ...fieldRoute, steps }],
        sources: steps.map(step => ({ id: step.source, version: 'grant-1', paths: [step.path] })) }));
      const result = call(['build', ...paths.flatMap(([id]) => ['--source', id]), '--goal-file', '-'], '核对参数覆盖');
      const transfer = result.transfers[0];
      child.diagnostic(JSON.stringify({ status: transfer.status, limitations: transfer.limitations, reverse: transfer.reverse
        .map(({ step, value, unique, origins }) => ({ step, value, unique, origins })) }));
      assert.equal(transfer.status, 'partial');
      assert.ok(transfer.limitations.some(limit => limit.includes('被改写') || limit.includes('赋值')));
      assert.ok(transfer.reverse.every(row => !row.unique));
      const stopped = name.startsWith('Python') ? 0 : 1;
      assert.ok(transfer.traces.every(trace => trace.visits.every(visit => visit.step < stopped)));
      if (stopped === 1) {
        assert.deepEqual(transfer.reverse.filter(row => row.step === 0).map(row => row.value).sort(), ['H', 'N', 'R']);
      }
    });
  }
});


test('P5W tracks an empty lookup, a new caller, and removal without confusing parallel Git lineage', t => {
  const parent = join(base, '成员变化');
  const writer = join(parent, '发布端');
  const uses = join(parent, '读取端');
  mkdirSync(writer, { recursive: true });
  mkdirSync(uses);
  writeFileSync(join(writer, 'vault.mjs'), 'export function warehouseRef(ref) { return ref; }');
  writeFileSync(join(uses, 'local.mjs'), 'export function observe(value) { return value; }');
  for (const repository of [writer, uses]) {
    git(repository, 'init', '-q', '-b', 'main', '--template=' + hooks);
    git(repository, 'add', '--', '.');
    git(repository, 'commit', '-qm', 'initial');
  }
  const baseCommit = git(uses, 'rev-parse', 'HEAD');
  const { call } = workspace(parent, '增量 工作区', [
    { id: '发布', kind: 'git', root: '../发布端' },
    { id: '读取', kind: 'git', root: '../读取端' },
  ]);
  const build = previous => call(['build', '--source', '发布', '--source', '读取',
    ...(previous ? ['--previous', previous] : []), '--goal-file', '-'], '反查后续读取者');
  const first = build();
  const lookup = call(['resume', first.task, '--uses', 'warehouseRef']);
  assert.deepEqual(lookup.query.members, []);
  assert.ok(lookup.query.ranges.every(row => row.status === 'scanned'));

  writeFileSync(join(uses, 'late.mjs'), 'export function accept(send, ref) { return send("warehouseRef", {ref}); }');
  git(uses, 'add', '--', 'late.mjs');
  git(uses, 'commit', '-qm', 'caller joins');
  const second = build(first.task);
  const joined = second.incremental.queries.find(query => query.uses === 'warehouseRef');
  assert.deepEqual(joined.before, []);
  assert.equal(joined.after.length, 1);
  assert.equal(joined.complete, false);
  assert.deepEqual(joined.unresolved, ['读取/late.mjs']);
  assert.ok(second.incremental.work.some(item => item.reasons.includes('调用方变化')));

  git(uses, 'rm', '--', 'late.mjs');
  git(uses, 'commit', '-qm', 'caller retires');
  const third = build(second.task);
  const removed = third.incremental.queries.find(query => query.uses === 'warehouseRef');
  assert.deepEqual(removed.before, joined.after);
  assert.deepEqual(removed.after, []);
  assert.equal(removed.complete, true);
  assert.ok(third.incremental.work.some(item => !item.item && item.reasons.includes('原出口未找到')));
  const clean = build();
  const meaning = task => task.inventory.map(({ evidence: _, ...row }) => row);
  assert.deepEqual(meaning(third), meaning(clean));
  assert.equal(call(['resume', second.task]).inventory.some(row => row.path === 'late.mjs'), true);

  git(uses, 'switch', '--quiet', '-c', 'parallel', baseCommit);
  writeFileSync(join(uses, 'separate.md'), ['# 说明', '', '这是独立修订线。'].join('\n'));
  git(uses, 'add', '--', 'separate.md');
  git(uses, 'commit', '-qm', 'parallel revision');
  const parallel = build(third.task);
  assert.deepEqual(parallel.incremental.unlinkedSources, ['读取']);
  assert.ok(!parallel.incremental.reused.some(path => path.startsWith('读取/')));
  assert.ok(parallel.incremental.work.some(item => item.reasons.includes('来源提交不在已核前驱线上')));
  t.diagnostic(JSON.stringify({ empty: lookup.query.members.length, appeared: joined.after.length,
    removed: removed.after.length, parallel: parallel.incremental.unlinkedSources }));
});


test('P5W scoped resume and submission read only the selected partition, including inside the write transaction', t => {
  const parent = join(base, '按项取证');
  const primary = join(parent, '主项');
  const secondary = join(parent, '其他分区');
  mkdirSync(primary, { recursive: true });
  mkdirSync(secondary);
  markdown(1, primary);
  markdown(96, secondary);
  const { root, call } = workspace(parent, '分区 工作区', [
    { id: '主项', kind: 'directory', root: '../主项' },
    { id: '其他', kind: 'directory', root: '../其他分区' },
  ]);
  const task = call(['build', '--source', '主项', '--source', '其他', '--goal-file', '-'], '按当前工作项核对');
  const item = task.items.find(row => row.question.includes('主项/')).item;
  function measured(args, input) {
    const hook = new URL('./fixtures/p5w-read-counter.mjs', import.meta.url).href;
    const run = spawnSync(process.execPath, ['--import', hook, join(root, 'kit/cli/kb.mjs'), root, ...args],
      { cwd, input, encoding: 'utf8', timeout: 60_000 });
    assert.ifError(run.error);
    assert.equal(run.status, 0, run.stdout + run.stderr);
    const meter = run.stderr.split(/\r?\n/).find(line => line.startsWith('P5W_READS '));
    return { response: JSON.parse(run.stdout), count: JSON.parse(meter.slice('P5W_READS '.length)) };
  }
  const partial = measured(['resume', task.task, '--item', item]);
  assert.deepEqual(partial.count, { chunks: 1, writes: 0 });
  assert.ok(partial.response.inventory.every(row => !row.source || row.source === '主项'));
  const observed = measured(['read', task.task, '--item', item, '--source', '主项', '--path', '资料-000.md']);
  assert.deepEqual(observed.count, { chunks: 1, writes: 0 });
  const body = JSON.stringify({ workspace: task.workspace, task: task.task, item, revision: 0,
    input: observed.response.next.input, unknown: ['责任方待核'] });
  const saved = measured(['submit', task.task, '--item', item, '--file', '-'], body);
  assert.equal(saved.response.result, 'accepted');
  assert.deepEqual(saved.count, { chunks: 1, writes: 0 });
  const whole = measured(['review', task.task]);
  assert.equal(whole.count.chunks, 4);
  t.diagnostic(JSON.stringify({ resume: partial.count, read: observed.count, submit: saved.count, explicitReview: whole.count }));
});

test('P5W never exposes staged links as a completed scan and rechecks ordinary inputs after a linking pause', () => {
  const notes = join(base, '待连接 资料');
  mkdirSync(notes);
  const paths = markdown(70, notes);
  const { root, call } = workspace(base, '连接暂停 工作区', [
    { id: '资料', kind: 'directory', root: '../待连接 资料' },
  ]);
  interrupt(root, ['资料'], true);
  const pending = call(['status']).tasks[0];
  assert.equal(pending.progress.phase, 'linking');
  assert.equal(pending.progress.cursor, 1);
  assert.equal(pending.progress.scanned, paths.length);
  assert.equal(call(['review', pending.task], undefined, 4).result, 'stale_input');
  const member = join(notes, paths[0]);
  const original = readFileSync(member);
  writeFileSync(member, '# 更正后原位置');
  assert.equal(call(['resume', pending.task], undefined, 4).result, 'stale_input');
  assert.equal(call(['status', pending.task]).progress.cursor, 1);
  writeFileSync(member, original);
  const complete = call(['resume', pending.task]);
  assert.equal(complete.items.length, paths.length);
  assert.equal(new Set(complete.items.map(row => row.item)).size, paths.length);
});

test('P5W a large ready scan gives a usable starting item and keeps the work items pageable', () => {
  const parent = join(base, '大清点');
  const notes = join(parent, '原件');
  mkdirSync(notes, { recursive: true });
  const paragraph = 'Collection records include the expected date, location, and contact. '.repeat(160);
  const files = 72;
  const clauses = 12;
  for (let file = 0; file < files; file++) {
    const body = Array.from({ length: clauses }, (_, index) => `Record ${file}-${index}. ${paragraph}`).join('\n\n');
    writeFileSync(join(notes, `record-${String(file).padStart(2, '0')}.md`), '# Collection instructions\n\n' + body + '\n');
  }
  const { call } = workspace(parent, '工作区', [{ id: 'data', kind: 'directory', root: '../原件' }]);
  const start = call(['build', '--source', 'data', '--goal-file', '-'], 'Check the collection instructions');
  assert.equal(start.result, 'waiting_for_analysis');
  assert.equal(start.progress.phase, 'ready');
  assert.equal(start.progress.scanned, files);
  assert.equal(start.itemCount, files * clauses);
  assert.equal(start.limited, true);
  assert.ok(start.useCheck);

  const status = call(['status', start.task]);
  assert.equal(call(['status']).tasks.find(task => task.task === start.task).nextReview, status.nextReview);
  const resumed = call(['resume', start.task]);
  for (const answer of [status, resumed]) {
    assert.equal(answer.progress.revision, start.progress.revision);
    assert.equal(answer.itemCount, start.itemCount);
    assert.equal(answer.next.item, start.next.item);
  }

  const page = ['review', start.task, '--section', '/items', '--page-size', '2'];
  const first = call(page).review;
  assert.deepEqual(first.records.map(row => row.key), ['0', '1']);
  assert.equal(first.records[0].value.item, start.next.item);
  const second = call([...page, '--cursor', first.nextCursor]).review;
  assert.deepEqual(second.records.map(row => row.key), ['2', '3']);
  assert.ok(second.records.every(row => !first.records.some(previous => previous.value.item === row.value.item)));

  const proof = start.locations.find(row => row.digest);
  const read = ['read', start.task, '--item', start.next.item, '--evidence', proof.id];
  const observed = call(read);
  assert.equal(observed.evidence, proof.id);
  assert.equal(observed.version, proof.version);
  assert.equal(observed.digest, proof.digest);
  assert.ok(observed.content.includes('Collection'));
  writeFileSync(join(notes, proof.path), '# Changed collection instructions\n');
  assert.equal(call(['status', start.task]).next, null);
  assert.equal(call(read, undefined, 4).result, 'stale_input');
});

test('P5W scoped read hints can compare sibling outcomes inside the actual excerpt', () => {
  const parent = join(base, '同一原文的两个结果');
  const notes = join(parent, '原件');
  mkdirSync(notes, { recursive: true });
  writeFileSync(join(notes, 'route.mjs'), [
    'export function route(record) {',
    '  if (record.selfService) {',
    '    record.destination = "locker";',
    '    return "accepted";',
    '  }',
    '  record.destination = "desk";',
    '  return "accepted";',
    '}',
  ].join('\n'));
  const { root, call } = workspace(parent, '工作区', [{ id: 'data', kind: 'directory', root: '../原件' }]);
  const build = call(['build', '--source', 'data', '--goal-file', '-'], 'Check the collection route');
  const [left, right] = build.inventory.filter(row => row.kind === 'exit');
  const item = build.items.find(work => work.rows.includes(left.id)).item;
  const read = ['read', build.task, '--item', item, '--source', 'data', '--path', 'route.mjs'];
  assert.equal(call([...read, '--lines', '1-5']).current.exits.total, 1);

  const hook = new URL('./fixtures/p5w-read-counter.mjs', import.meta.url).href;
  const run = spawnSync(process.execPath, ['--import', hook, join(root, 'kit/cli/kb.mjs'), root, ...read, '--json'],
    { cwd, encoding: 'utf8', timeout: 60_000 });
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const response = JSON.parse(run.stdout);
  assert.equal(response.current.exits.total, 2);
  assert.ok(!response.next.evidence.includes(right.evidence[0]));
  assert.match(run.stderr, /P5W_READS \{"chunks":1,"writes":0\}/);
  assert.equal(call([...read, '--independent']).current, undefined);
});


test('P5W concurrent appends keep independent checkpoints for the same predecessor', async t => {
  const parent = join(base, '同前驱并发');
  const notes = join(parent, '共同资料');
  mkdirSync(notes, { recursive: true });
  const members = markdown(35, notes);
  const { root, call } = workspace(parent, '并发 工作区', [{ id: '资料', kind: 'directory', root: '../共同资料' }]);
  const first = call(['build', '--source', '资料', '--goal-file', '-'], '查验当前前提');
  writeFileSync(join(notes, members[0]), '# 原规则的变更\n\n条款 0　改为由实际负责人核查。\n');
  const lockTrace = join(parent, 'predecessor-read.mjs');
  writeFileSync(lockTrace, [
    "import { DatabaseSync } from 'node:sqlite';",
    "const reads = new Set();",
    "const prepare = DatabaseSync.prototype.prepare;",
    "DatabaseSync.prototype.prepare = function (sql) {",
    "  if (sql.includes(\"json_remove(data, '$.scan', '$.incremental')\")) reads.add(this);",
    "  if (sql.includes(\"json_array_length(data, '$.entry.questions')\")) {",
    "    process.stderr.write('P5W_PREDECESSOR_READ ' + JSON.stringify({ open: reads.size }) + '\\n');",
    "  }",
    "  return prepare.call(this, sql);",
    "};",
    "const close = DatabaseSync.prototype.close;",
    "DatabaseSync.prototype.close = function () { reads.delete(this); return close.call(this); };",
  ].join('\n'));
  async function concurrent() {
    const proc = spawn(process.execPath, ['--import', pathToFileURL(lockTrace).href, join(root, 'kit/cli/kb.mjs'), root,
      'build', '--previous', first.task, '--source', '资料', '--goal-file', '-', '--json'], { cwd, windowsHide: true });
    let out = '';
    let errors = '';
    proc.stdout.setEncoding('utf8').on('data', data => { out += data; });
    proc.stderr.setEncoding('utf8').on('data', data => { errors += data; });
    const status = once(proc, 'close');
    proc.stdin.end('查验当前前提');
    const [exit] = await status;
    return { exit, out, errors };
  }
  const settled = await Promise.allSettled([concurrent(), concurrent()]);
  const [left, right] = settled.map(result => {
    if (result.status === 'rejected') throw result.reason;
    const { exit, out, errors } = result.value;
    assert.equal(exit, 0, out + errors);
    const trace = errors.split(/\r?\n/).filter(line => line.startsWith('P5W_PREDECESSOR_READ '));
    assert.ok(trace.length > 0, errors);
    assert.ok(trace.every(line => line === 'P5W_PREDECESSOR_READ {"open":0}'), errors);
    return JSON.parse(out);
  });
  assert.notEqual(left.task, right.task);
  for (const current of [left, right]) {
    assert.equal(current.result, 'waiting_for_analysis');
    assert.equal(current.incremental.previous, first.task);
    assert.equal(current.ranges.length, members.length);
    assert.ok(current.incremental.work.some(work => work.result === '重查'));
  }
  assert.equal(call(['status']).tasks.length, 3);
  const stable = current => current.inventory.map(({ evidence: _, ...row }) => row);
  assert.deepEqual(stable(left), stable(right));
  t.diagnostic(JSON.stringify({ predecessor: first.task, independent: [left.task, right.task], members: members.length }));
});


test('P5W live checkpoints migrate with the workspace and the old root is stopped', () => {
  const parent = join(base, '迁移清点');
  const notes = join(parent, '资料');
  mkdirSync(notes, { recursive: true });
  const paths = markdown(39, notes);
  const old = workspace(parent, '原根', [{ id: '资料', kind: 'directory', root: '../资料' }]);
  const target = join(parent, '新根');
  mkdirSync(target);
  execFileSync(join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', archive, '-C', target]);
  interrupt(old.root, ['资料']);
  const original = old.call(['status']);
  const pending = original.tasks[0];
  function newRoot(args) {
    const run = spawnSync(process.execPath, [join(target, 'kit/cli/kb.mjs'), target, ...args, '--json'],
      { cwd, encoding: 'utf8', timeout: 60_000 });
    assert.ifError(run.error);
    assert.equal(run.status, 0, run.stdout + run.stderr);
    return JSON.parse(run.stdout);
  }
  newRoot(['migrate', '--from', old.root, '--workspace-id', original.workspace, '--stopped', '--apply']);
  assert.equal(old.call(['resume', pending.task], undefined, 4).result, 'stale_input');
  assert.deepEqual(newRoot(['status', pending.task]).progress, pending.progress);
  const ready = newRoot(['resume', pending.task]);
  assert.equal(ready.workspace, original.workspace);
  assert.equal(ready.ranges.length, paths.length);
  assert.equal(ready.result, 'waiting_for_analysis');
});
