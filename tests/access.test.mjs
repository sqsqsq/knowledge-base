import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { createHash } from 'node:crypto';
import { checkAccessKit } from '../scripts/build.mjs';
import { packageWorkspace } from '../scripts/package-workspace.mjs';
import { packageAccess } from '../scripts/package-access.mjs';
import { suite, render } from './fixtures/consume.mjs';

const base = mkdtempSync(join(tmpdir(), 'kb-33-'));
after(() => rmSync(base, { recursive: true, force: true }));
const access = join(base, '只读 根');
const w = join(base, '生产 根');
const cwd = join(base, '调用 目录');
const hooks = join(base, 'hooks');
const k = join(base, '共享 知识');
const source = join(base, '授权 来源');
for (const folder of [access, w, cwd, k, hooks, source]) mkdirSync(folder);
for (const [zip, folder] of [
  [packageWorkspace(join(base, 'build-w')), w], [packageAccess(join(base, 'build-a')), access],
]) {
  execFileSync(join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', zip, '-C', folder]);
}
function git(...args) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^GIT_/i.test(key)) delete env[key];
  env.GIT_CONFIG_GLOBAL = 'NUL';
  env.GIT_CONFIG_NOSYSTEM = '1';
  return execFileSync('git.exe', ['-c', 'core.hooksPath=' + hooks, '-c', 'core.autocrlf=false',
    '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args], { cwd: k, env, encoding: 'utf8' }).trim();
}
function invoke(launcher, args, input, code = 0) {
  const command = [launcher, ...args].map(arg => '"' + arg + '"').join(' ');
  const result = spawnSync(process.env.ComSpec, ['/d', '/s', '/c', '"' + command + '"'], {
    cwd, input, encoding: 'utf8', windowsVerbatimArguments: true, timeout: 30_000, maxBuffer: 16 * 1024 * 1024,
  });
  assert.ifError(result.error);
  assert.equal(result.status, code, result.stdout + result.stderr);
  return result.stdout && JSON.parse(result.stdout);
}
const workspace = (args, input, code) => invoke(join(w, 'kb.cmd'), [...args, '--json'], input, code);
const query = (request, code) => invoke(join(access, 'kb-access.cmd'), [], JSON.stringify(request), code);
const ask = (request, code) => workspace(['ask', '--request-file', '-'], JSON.stringify(request), code);
const request = (op, params = {}) => ({ v: 1, requestId: 'reader-1', target: '共享', op, ...params });
const target = { id: '共享', root: '../共享 知识', ref: 'refs/heads/main' };
const install = mapping => writeFileSync(join(access, 'kb.targets.json'), JSON.stringify({ format: 1, targets: mapping }));
const checkout = () => git('rev-parse', 'HEAD');
const { query: read } = await import(pathToFileURL(join(access, 'kit/access/reader.mjs')).href);
const { dispatch } = await import(pathToFileURL(join(access, 'kit/access/dispatch.mjs')).href);
const { provider } = await import(pathToFileURL(join(access, 'kit/access/provider.mjs')).href);
const { parsePage, renderRecord } = await import(pathToFileURL(join(w, 'kit/knowledge/format.mjs')).href);

function build(folder, question) {
  const result = workspace(['build', '--source', folder, '--goal-file', '-'], question);
  return result;
}

function submit(task, claims, inventory) {
  const { workspace: id, next, task: number } = workspace(['resume', task.task]);
  const body = { workspace: id, task: number, item: next.item, revision: next.revision, input: next.input, claims, inventory };
  workspace(['submit', task.task, '--item', next.item, '--file', '-'], JSON.stringify(body));
  const proposal = workspace(['prepare', task.task]);
  git('apply', '--check', join(w, proposal.patch));
  git('apply', join(w, proposal.patch));
  git('add', '--', '.');
  git('commit', '-qm', 'approved fixture');
  assert.equal(workspace(['status', task.task]).adoption.result, 'visible');
}

function object(subject, name, type, ref, key = subject) {
  return {
    form: 'object', subject, kind: 'implementation', text: name, scope: '本次取证', evidence: [ref],
    detail: { type, name, identity: { namespace: 'fixture', key, period: 'P1' } },
  };
}

test('the standalone archive has no writer or production dependencies', () => {
  const paths = readdirSync(access, { recursive: true }).map(name => name.replaceAll('\\', '/'));
  assert.ok(paths.includes('kb-access.cmd'));
  assert.ok(paths.includes('kit/api/access.mjs'));
  assert.ok(paths.includes('kit/access/consume-contract.mjs'));
  assert.ok(paths.includes('kit/access/consume-contract.d.mts'));
  checkAccessKit(join(access, 'kit'));
  assert.ok(!paths.some(path => /(?:AGENTS\.md|\.kb|\.agents|\.claude|\.dsh|\.pi|\.codex|\.opencode|examples|tests|src|node_modules)/.test(path)));
  assert.ok(!paths.includes('kb.targets.json'));
  assert.deepEqual(JSON.parse(readFileSync(join(access, 'release.json'))).ops, ['context', 'evidence', 'list', 'page']);
  assert.equal(invoke(join(access, 'kb-access.cmd'), ['ignored'], '', 2), '');
  assert.equal(query(request('list'), 3).status, 'denied');
  const invalid = Buffer.from([255]);
  assert.deepEqual(invoke(join(access, 'kb-access.cmd'), [], invalid, 2),
    workspace(['ask', '--request-file', '-'], invalid, 2));
  for (const root of [access, w]) writeFileSync(join(root, 'kb.targets.json'), '{"format":1,"targets":[{"allowed":null}]}');
  assert.deepEqual(ask(request('list'), 5), query(request('list'), 5));
  for (const root of [access, w]) rmSync(join(root, 'kb.targets.json'));
});

test('the packaged legacy transport delegates to the standalone reader and enterprise reading stays independent of the local index', () => {
  const kit = pathToFileURL(join(access, 'kit') + '/');
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', [
    "import assert from 'node:assert/strict';",
    "import { registerHooks } from 'node:module';",
    'const hook = registerHooks({ resolve(specifier, context, next) {',
    '  const result = next(specifier, context);',
    '  assert.doesNotMatch(result.url, /(?:^node:(?:fs|sqlite|child_process)$|\\/(?:adapters\\/index|transport)\\/)/);',
    '  return result;',
    '} });',
    'const { query } = await import(' + JSON.stringify(new URL('access/query-v1.mjs', kit).href) + ');',
    'await import(' + JSON.stringify(new URL('adapters/providers/enterprise.mjs', kit).href) + ');',
    'hook.deregister();',
    'const legacy = await import(' + JSON.stringify(new URL('access/reader.mjs', kit).href) + ');',
    'assert.equal(legacy.query, query);',
    "legacy.serve(request => ({ ...request, status: 'denied' }));",
  ].join('\n')], { cwd, input: JSON.stringify(request('list')), encoding: 'utf8', timeout: 30_000 });
  assert.ifError(child.error);
  assert.equal(child.status, 3, child.stderr);
  assert.equal(JSON.parse(child.stdout).status, 'denied');
});

test('provider errors, preview, mismatched replies and incomplete pages never silently fall back', () => {
  const evidence = [{ ref: 'r1', locator: '决定', supports: '依据' }];
  const hit = { object: 'entry', content: '片段', evidence };
  const reply = (req, changes = {}) => ({ ...req, snapshot: 'M1', status: 'ok', items: [hit], gaps: [], ...changes });
  const context = request('context', { question: '查找' });
  assert.equal(read(context, req => reply(req, { snapshot: null })).status, 'partial');
  assert.equal(read(context, req => reply(req, { providerV: 2 })).status, 'unavailable');
  assert.equal(read(context, req => reply(req, { target: 'other' })).status, 'unavailable');
  assert.equal(read(context, req => reply(req, { requestId: 'other' })).status, 'unavailable');
  assert.equal(read(context, req => reply(req, { status: 'no_match' })).status, 'unavailable');
  for (const status of ['denied', 'version_mismatch', 'unsupported', 'unavailable']) {
    const result = read(context, req => reply(req, req.op === 'related' ? { status } : {}));
    assert.equal(result.status, ['denied', 'version_mismatch'].includes(status) ? status : 'partial');
    assert.equal(result.items.length, result.status === 'partial' ? 1 : 0);
  }
  assert.equal(read(context, req => reply(req, req.op === 'related' ?
    { items: [{ ...hit, via: ['invalid', 'entry'] }] } : {})).status, 'unavailable');
  const page = request('page', { object: 'entry', snapshot: 'M1' });
  const incomplete = read(page, req => reply(req, { items: [{ ...hit, content:
    '片段\n```kb-clauses\n{"page":"entry","count":1,"clauses":[]}\n```\n' }] }));
  assert.equal(incomplete.status, 'partial');
  assert.equal(incomplete.items[0].clauses, undefined);
  const seen = [];
  const degraded = read(page, req => {
    seen.push(req.op);
    return reply(req, req.op === 'page' ? { status: 'unsupported' } : {});
  });
  assert.deepEqual(seen, ['page', 'search', 'read']);
  assert.equal(degraded.status, 'partial');
  assert.equal(degraded.items[0].clauses, undefined);
  assert.equal(read(page, req => reply(req, { snapshot: 'M2' })).status, 'version_mismatch');
  assert.equal(read(request('evidence', { snapshot: 'M1', ref: 'missing' }), req => reply(req)).status, 'unavailable');
  assert.equal(read({ ...context, v: 'kb.consume/1', op: 'prepare' }, () => assert.fail()).status, 'invalid_request');
  const used = read(request('page', { object: 'depends/key' }), req => reply(req, {
    status: 'partial', gaps: ['别的页没有查全'], items: [{ ...hit, object: 'depends/key',
      content: '旧索引\n```kb-used-by\n{"key":"key","used_by":[{"clause":"r/p","label":"一","pages":["page"]}]}\n```\n' }],
  }));
  assert.equal(used.items[0].used_by.length, 1);
  assert.equal(used.status, 'partial');
});

test('shared reading starts from an actual K, points to other uses and stays pinned', () => {
  cpSync('examples/enrollment/inputs', join(source, 'enrollment'), { recursive: true });
  cpSync('examples/office/inputs', join(source, 'office'), { recursive: true });
  git('init', '-q', '-b', 'main', '--template=' + hooks);
  workspace(['init', '--config-file', '-', '--apply'], JSON.stringify({
    format: 1, knowledge: target, sources: [
      { id: '端', kind: 'directory', root: '../授权 来源/enrollment' },
      { id: '制度', kind: 'directory', root: '../授权 来源/office' },
    ],
  }));
  install([target]);
  const task = build('端', '核对调用');
  const entry = task.inventory.find(row => row.kind === 'entry' && row.name === 'save');
  const other = task.inventory.find(row => row.kind === 'entry' && row.name === 'open');
  const result = task.inventory.find(row => row.kind === 'exit' && row.returns === 'BINDING_REQUIRED');
  const manualRead = task => workspace(['read', task.task, '--item', task.next.item, '--source', '端',
    '--path', 'service/operations.py', '--lines', '13-23', '--independent']);
  const manual = manualRead(task);
  const earlyExit = { event: 'enroll', stateless: '只按本次 linkId 查绑定，与原申请状态无关',
    when: { binding_check: 'NOT_ACTIVE' }, premises: [] };
  const outside = '外部授权策略未取得';
  function uses(subject, ref) {
    return { subject, form: 'link', kind: 'implementation', scope: '调用', text: '使用',
      detail: { rel: 'uses', to: 'binding' }, evidence: [ref] };
  }
  submit(task, [
    object('binding', '建立绑定', 'Capability', entry.evidence[0]),
    object('alias', '绑卡', 'Capability', other.evidence[0], 'binding'),
    object('save', '只保存', 'Scenario', entry.evidence[0]),
    object('open', '申请开通', 'Scenario', other.evidence[0]),
    uses('save', entry.evidence[0]), uses('open', other.evidence[0]),
    { subject: 'condition', form: 'rule', kind: 'implementation', scope: '开通',
      text: '绑定无效时先退出。' + outside + '，后续授权步骤仍待核。',
      evidence: [manual.evidence], detail: { applies_to: 'open', controls: 'open', stateless: earlyExit.stateless,
        branches: [{ id: 'stop', exit: result.id, event: earlyExit.event, when: earlyExit.when,
          effect: { state: 'unchanged', returns: result.returns, sends: [] },
          depends_on: ['binding'], evidence: [manual.evidence] }] } },
  ], [{ id: 'enroll-guard', kind: 'event', by: 'read', name: 'enroll', on: 'open',
    conditions: { binding_check: { named: ['NOT_ACTIVE'], unseen: ['ACTIVE'] } }, evidence: [manual.evidence] }]);
  const snapshot = checkout();
  const q = request('context', { question: '新增手工绑卡' });
  const answer = query(q);
  assert.deepEqual(answer, ask(q));
  assert.equal(answer.snapshot, snapshot);
  assert.ok(answer.items.some(row => row.content.includes('申请开通')));
  assert.ok(answer.items.some(row => row.content.includes('外部授权策略未取得')));
  assert.ok(answer.items.some(row => row.via.length >= 2));
  const catalog = query(request('list'));
  const actor = catalog.items.find(row => [row.name, ...row.aliases].includes('绑卡'));
  const prepare = { v: 'kb.consume/1', op: 'prepare', requestId: 'new', target: '共享',
    goal: '新增一种绑卡方式', scope: [], values: { event: earlyExit.event, ...earlyExit.when },
    changes: [{ kind: '入口', item: 'new-entry', from: '没有', to: '新增', joins: [] }] };
  const start = query(prepare);
  assert.deepEqual(start, ask(prepare));
  assert.equal(start.next.kind, 'need_user');
  assert.ok(start.findings.some(row => row.name === '只保存'));
  assert.ok(start.findings.some(row => row.name === '申请开通'));
  assert.ok(JSON.stringify(start).includes('外部授权策略未取得'));
  assert.equal(query({ ...prepare, op: 'other' }, 2).status, 'invalid_request');
  assert.equal(query({ ...prepare, snapshot: 'other' }, 4).status, 'version_mismatch');
  assert.equal(query({ ...prepare, answer: { ...start.next, input: 'wrong', suggestion: '不选', evidence: [] } }, 4).status, 'stale_input');
  const resumed = query({ ...prepare, progress: start.progress });
  assert.notEqual(resumed.next?.kind, 'need_user');
  const save = start.findings.find(row => row.name === '只保存').use;
  const open = start.findings.find(row => row.name === '申请开通').use;
  const choose = { ...prepare, scope: [{ use: save, state: '包含', owner: '产品', reason: '仅保存' },
    { use: open, state: '不包含', owner: '产品', reason: '不申请' }] };
  const selected = query(choose);
  assert.equal(selected.findings.find(row => row.rule?.effect.returns === 'BINDING_REQUIRED').required, false);
  assert.equal(query({ ...choose, scope: choose.scope.slice(0, 1) }).findings.find(row => row.use === open).state, '待定');
  const joined = { ...prepare.changes[0], joins: [save] };
  for (const input of [
    { ...choose, scope: choose.scope.slice(0, 1), changes: [joined] },
    { ...choose, scope: choose.scope.map(row => ({ ...row, state: '包含' })), changes: [joined, { ...prepare.changes[0], item: 'second' }] },
  ]) assert.equal(query(input).findings.find(row => row.rule?.effect.returns === 'BINDING_REQUIRED').required, true);
  const page = query(request('page', { object: actor.object, snapshot }));
  assert.ok(page.items[0].clauses.some(row => row.effect.returns === 'BINDING_REQUIRED'));
  const ref = page.items[0].clauses[0].ref;
  const found = query(request('evidence', { snapshot, ref }));
  assert.ok(found.items[0].evidence.some(entry => entry.ref === ref));
  const dep = query(request('page', { snapshot, object: 'depends/' + actor.object }));
  assert.ok(dep.items[0].used_by.some(rule => rule.pages.includes(actor.object)));
  const unused = catalog.items.find(row => row.name === '只保存');
  assert.equal(query(request('page', { snapshot, object: 'depends/' + unused.object })).status, 'no_match');
  const basisRef = page.items[0].clauses[0].evidence[0];
  const host = suite(query, prepare);
  host.prepare();
  const both = choose.scope.map(row => ({ ...row, state: '包含', reason: '本次包含' }));
  host.choose(both);
  const registration = host.register([{ id: 'role', topic: '处理权限', disposition: 'pending', scope: '全部',
    clauses: [ref], basis: basisRef, version: snapshot, reason: '决策未到', unresolved: ['是否允许', outside],
    options: ['允许', '拒绝'], owner: '负责人', affects: ['入口'] }]);
  const rule = registration.rules[0];
  assert.equal(rule.ref, ref);
  const statement = { ref, condition: earlyExit, purpose: 'explanation',
    effect: { state: 'unchanged', returns: 'BINDING_REQUIRED', sends: [] }, disposition: 'use',
    reason: '保留绑定不为 ACTIVE 时的实际早退，后续外部授权策略仍待核',
    result: '{"returns":"BINDING_REQUIRED","sends":[],"state":"unchanged"}' };
  const useSlot = (claim, slot, value) => ({ ...claim, results: [{ slot, value, basis: [claim.ref] }] });
  const content = render(registration, [statement]);
  const checked = host.verify('input', registration, content, 'i1');
  assert.equal(checked.check.result, 'accepted', JSON.stringify(checked.check));
  assert.equal(checked.check.usable, true);
  assert.deepEqual(checked.check.lost, []);
  assert.ok(JSON.parse(content).items[0].unresolved.includes(outside));
  const returned = useSlot(statement, 'returns', 'BINDING_REQUIRED');
  const explicit = host.verify('input', registration, render(registration, [returned]), 'i1-slot').check;
  assert.equal(explicit.result, 'accepted', JSON.stringify(explicit));
  assert.equal(explicit.usable, true);
  const activeInput = { ...prepare, scope: both, values: { ...prepare.values, binding_check: 'ACTIVE' } };
  const active = query(activeInput);
  assert.equal(active.findings.find(row => row.rule?.ref === ref).applicability, '排除');
  for (const claimed of [statement, returned]) {
    const wrong = query({ ...activeInput, snapshot, op: 'verify', stage: 'input', registration,
      actual: { revision: 'active-input', purpose: '起草', content: render(registration, [claimed]) } }).check;
    assert.equal(wrong.result, 'needs_more', JSON.stringify(wrong));
    assert.equal(wrong.usable, false);
    assert.equal(wrong.closed.length, 1);
  }

  // Reattach the old whole-clause limit in an actual, separate K revision.
  const heldPath = 'kb/' + ref.split('/')[1] + '.md';
  const heldPage = parsePage(heldPath, readFileSync(join(k, heldPath), 'utf8'));
  git('switch', '-qc', 'whole-clause-limit');
  try {
    function inspectLimit(slots) {
      writeFileSync(join(k, heldPath), renderRecord({ ...heldPage.record,
        unknown: [{ id: 'scope', text: outside, affects: [rule.id], evidence: [basisRef.split('/')[1]], slots }],
      }, heldPage));
      git('add', '--', heldPath);
      git('commit', '-qm', slots ? 'result limit fixture' : 'whole-clause limit fixture');
      install([{ ...target, ref: 'refs/heads/whole-clause-limit' }]);
      const host = suite(query, { ...prepare, scope: both });
      const plan = host.prepare();
      const finding = plan.findings.find(row => row.rule?.effect.returns === 'BINDING_REQUIRED');
      assert.deepEqual(finding.rule.unknown, [outside]);
      const current = host.register([{ ...registration.items[0], clauses: [finding.rule.ref],
        basis: finding.rule.evidence[0], version: plan.snapshot }]);
      return { finding, current, claim: { ...statement, ref: finding.rule.ref },
        verify: use => host.verify('input', current, render(current, [use]), 'held-input').check };
    }
    const held = inspectLimit();
    assert.equal(held.finding.applicability, '待定');
    const pending = held.verify({ ...held.claim, disposition: 'pending', reason: outside });
    assert.equal(pending.result, 'accepted', JSON.stringify(pending));
    assert.equal(pending.usable, false);
    assert.deepEqual(pending.lost, []);
    for (const use of [held.claim, useSlot(held.claim, 'returns', 'BINDING_REQUIRED')]) {
      const unproved = held.verify(use);
      assert.equal(unproved.result, 'needs_more', JSON.stringify(unproved));
      assert.equal(unproved.usable, false);
      assert.equal(unproved.closed.length, 1);
    }

    const local = inspectLimit(['sends']);
    assert.equal(local.finding.applicability, '适用');
    const retained = local.verify(useSlot(local.claim, 'returns', 'BINDING_REQUIRED'));
    assert.equal(retained.result, 'accepted', JSON.stringify(retained));
    assert.equal(retained.usable, false);
    assert.deepEqual(retained.closed, []);
    assert.equal(local.verify(useSlot(local.claim, 'sends', [])).closed.length, 1);
  } finally {
    git('switch', '-q', 'main');
    install([target]);
  }
  assert.equal(host.verify('input', registration, render(registration, []), 'i2').check.lost.length, 1);
  const reversed = render(registration, [{ ...statement, effect: { ...statement.effect, state: 'OPEN' } }]);
  assert.ok(host.verify('artifact', registration, reversed, 'a1').check.changed.length);
  const asText = host.verify('artifact', registration, '只写了编号 ' + ref, 'a2');
  assert.equal(asText.next.kind, 'need_review');
  assert.equal(asText.check.result, 'needs_more');
  const missing = render(registration, [{ ...statement, condition: {} }]);
  assert.equal(host.verify('input', registration, missing, 'i3').check.changed.length, 1);
  const excluded = render(registration, [{ ...statement, disposition: 'exclude' }]);
  assert.equal(host.verify('artifact', registration, excluded, 'a3').check.switched.length, 1);
  const free = render(registration, [{ ...statement, result: '仍可继续' }]);
  const prose = host.verify('input', registration, free, 'a4');
  assert.equal(prose.next.kind, 'need_review');
  assert.equal(prose.status, 'partial');
  assert.equal(prose.check.result, 'accepted');
  assert.equal(prose.check.usable, false);
  const unwritten = JSON.stringify({ ...JSON.parse(content), body: '本函数没有做任何写入，整个流程不登记、不写入。' });
  const unchecked = host.verify('artifact', registration, unwritten, 'a5');
  assert.equal(unchecked.next.kind, 'need_review');
  assert.equal(unchecked.check.usable, false);
  const swapped = structuredClone(registration);
  swapped.scope[0].state = '不包含';
  swapped.items[0].disposition = 'use';
  swapped.items[0].decision = '伪造批准';
  const changed = host.receive(registration, render(swapped, [statement]), 'r1');
  assert.ok(changed.check.switched.length && changed.check.closed.length);
  assert.equal(changed.check.decided_downstream.length, 2);
  const taskBinding = { task: 'proposal', at: '2026-03-01', registration, acceptance: ['case'],
    ranges: { 全部: ['东部', '西部'] }, activation: [{ id: 'release', scope: '全部', from: '2026-04-01' }],
    decisions: [{ id: 'd1', item: 'role', authority: '负责人', kind: 'approved', choice: '允许',
      scope: '东部', from: '2026-01-01', until: '2026-05-01' }] };
  install([{ ...target, tasks: [taskBinding] }]);
  const transfer = (content, extra = {}) => query({ ...prepare, scope: both, op: 'receive', task: 'proposal',
    actual: { revision: 'actual-1', purpose: '交付', content }, ...extra });
  const missingOpen = { ...registration, scope: [both[0], { ...both[1], state: '待定' }], rules: [] };
  const binding = { ...taskBinding, registration: missingOpen, acceptance: [], activation: [] };
  install([{ ...target, tasks: [binding] }]);
  assert.ok(transfer(render(missingOpen, []), { scope: choose.scope }).check.lost.some(row => row.where === ref.split('/').slice(1).join('/')));
  assert.ok(transfer(render({ ...missingOpen, rules: [rule] }, [statement])).check.closed.length);
  const approvedScope = { ...missingOpen, scope: [both[0], { ...choose.scope[1], decision: 'scope' }] };
  install([{ ...target, tasks: [{ ...binding, decisions: [{ id: 'scope', item: open, scope: open,
    kind: 'temporary', authority: '产品', choice: '不包含', from: '2026-01-01', until: '2026-05-01' }] }] }]);
  const narrowed = transfer(render(approvedScope, []), { scope: approvedScope.scope });
  assert.equal(narrowed.check.result, 'accepted');
  assert.equal(narrowed.check.reopen.length, 1);
  install([{ ...target, tasks: [taskBinding] }]);
  const downstream = [
    { id: 'case', kind: 'test', purpose: '正式验收', scope: '全部', relies_on: ref, assumes: rule.text },
    { id: 'release', kind: 'plan', purpose: '对外启用', scope: '东部', relies_on: 'role', decision: 'd1', assumes: '允许' },
    { id: 'isolated', kind: 'test', purpose: '隔离验证', scope: '全部', relies_on: 'role', assumes: '拒绝' },
  ];
  const picked = structuredClone(registration);
  picked.items[0] = { ...picked.items[0], choice: '允许', disposition: 'use', decision: 'd1' };
  const checkedTransfer = transfer(render(picked, [statement], downstream),
    { decisions: [{ ...taskBinding.decisions[0], scope: '全部' }] });
  assert.equal(checkedTransfer.check.closed.length, 1);
  assert.equal(checkedTransfer.check.regression_only.length, 1);
  assert.equal(checkedTransfer.check.decided_downstream.length, 1);
  assert.ok(checkedTransfer.check.decided_downstream[0].why.includes('西部'));
  const west = { ...downstream[1], scope: '西部', decision: 'd2' };
  const combined = render(registration, [statement], [...downstream, west]);
  const second = { ...taskBinding.decisions[0], id: 'd2', scope: '西部', kind: 'temporary' };
  const regional = ['东部', '西部'].map(scope => ({ ...taskBinding.activation[0], scope }));
  install([{ ...target, tasks: [{ ...taskBinding, activation: regional, decisions: [...taskBinding.decisions, second] }] }]);
  const delivered = transfer(combined);
  assert.equal(delivered.check.result, 'accepted');
  assert.equal(delivered.check.reopen.length, 1);
  install([{ ...target, tasks: [{ ...taskBinding, decisions: [...taskBinding.decisions, { ...second, until: '2026-04-01' }] }] }]);
  assert.equal(transfer(combined).check.decided_downstream.length, 1);
  const isolated = render(registration, [statement], [downstream[2]]);
  install([{ ...target, tasks: [{ ...taskBinding, acceptance: [], activation: [] }] }]);
  const formal = purpose => transfer(isolated, { actual: { purpose, revision: 'r1', content: isolated } });
  assert.equal(formal('隔离验证').check.result, 'accepted');
  for (const purpose of ['正式验收', '对外启用']) assert.ok(formal(purpose).check.decided_downstream.length);
  const adopted = structuredClone(registration);
  adopted.items[0] = { ...picked.items[0], scope: '东部' };
  install([{ ...target, tasks: [{ ...taskBinding, registration: adopted, acceptance: [], activation: [] }] }]);
  assert.equal(transfer(render(adopted, [statement])).check.result, 'accepted');
  const flipped = structuredClone(adopted);
  flipped.items[0].disposition = 'exclude';
  assert.equal(transfer(render(flipped, [statement])).check.switched.length, 1);
  const splitItems = { ...registration, items: ['东部', '西部'].map(scope => ({ ...registration.items[0], scope })) };
  install([{ ...target, tasks: [{ ...taskBinding, registration: splitItems, acceptance: [], activation: [] }] }]);
  assert.equal(transfer(render(splitItems, [statement])).check.result, 'accepted');
  assert.equal(transfer(render({ ...splitItems, items: splitItems.items.slice(0, 1) }, [statement])).check.lost.length, 1);
  install([target]);
  assert.ok(query(request('evidence', { snapshot, ref: basisRef })).items[0].evidence.some(entry => entry.ref === basisRef));
  const personal = workspace(['ask', '--knowledge', k, '--ref', target.ref, '--question-file', '-'], '新增手工绑卡');
  assert.equal(personal.snapshot, snapshot);
  assert.ok(personal.items.some(row => row.content.includes('申请开通')));
  const before = readdirSync(w, { recursive: true }).sort();
  assert.equal(ask(request('context', { target: '未知', question: '查阅' }), 3).status, 'denied');
  assert.deepEqual(readdirSync(w, { recursive: true }).sort(), before);
  assert.equal(query(request('context', { question: '任意', snapshot: 'invalid' }), 4).status, 'version_mismatch');
  assert.equal(query(request('context', { target: '../业务 目录', question: '查看', root: k }), 3).status, 'denied');
  assert.equal(query(request('prepare', { question: '问题' }), 2).status, 'invalid_request');
  assert.equal(query(request('page', { object: 'depends/unknown' })).status, 'partial');
  git('switch', '-qc', 'draft');
  writeFileSync(join(k, 'unrelated.md'), '未合入');
  git('add', '--', 'unrelated.md');
  git('commit', '-qm', 'unrelated');
  assert.deepEqual(query(q), answer);
  git('switch', '-q', 'main');
  const docs = build('制度', '资格条件');
  const clause = docs.inventory.find(row => row.kind === 'exit' && row.status === 'current');
  submit(docs, [{ subject: '资格', kind: 'document', scope: '登记', text: '发放前须核实资格', evidence: clause.evidence }]);
  assert.equal(query(request('context', { question: '资格' })).snapshot, checkout());
  const paperwork = query({ ...prepare, goal: '资格', changes: [] });
  assert.ok(paperwork.findings.some(row => row.rule?.text.includes('发放前须核实资格')));
  assert.ok(paperwork.gaps.includes('尚未核对实际改动'));
  const continued = host.receive(registration, content, 'r2');
  assert.equal(continued.snapshot, checkout());
  assert.deepEqual(continued.check.changed, []);
  const evidencePath = 'kb/' + basisRef.split('/')[1] + '.md';
  const text = readFileSync(join(k, evidencePath), 'utf8');
  writeFileSync(join(k, evidencePath), text.replaceAll('受控来源定位', '另一个来源'));
  git('add', '--', evidencePath);
  git('commit', '-qm', 'changed evidence');
  assert.ok(host.receive(registration, content, 'r3').check.changed.length);
  const rulePath = 'kb/' + ref.split('/')[1] + '.md';
  const sourceRule = readFileSync(join(k, rulePath), 'utf8');
  writeFileSync(join(k, rulePath), sourceRule.replaceAll('绑定无效时先退出', '绑定无效时继续'));
  git('add', '--', rulePath);
  git('commit', '-qm', 'changed requirement');
  const reopened = host.receive(registration, content, 'r3');
  assert.equal(reopened.check.changed[0].before.text, rule.text);
  assert.ok(reopened.check.changed[0].after.text.includes('继续'));
  assert.deepEqual(reopened.check.lost, []);
  const previous = build('端', '原始条件');
  manualRead(previous);
  const sourcePath = join(source, 'enrollment/service/operations.py');
  writeFileSync(sourcePath, readFileSync(sourcePath, 'utf8').replace('REUSABLE', 'KNOWN_OK'));
  const feedback = { artifacts: [
    { id: 'current', owner: '产品', state: 'active', refs: [checkout() + '/' + ref.split('/').slice(1).join('/')] },
    { id: 'unlinked', owner: '产品', state: 'active', refs: [] },
    { id: 'history', owner: '产品', state: 'completed', refs: [ref] },
  ] };
  writeFileSync(join(cwd, 'feedback.json'), JSON.stringify(feedback));
  const updated = workspace(['build', '--source', '端', '--goal-file', '-', '--previous', previous.task,
    '--feedback-file', 'feedback.json'], '原始条件');
  assert.ok(updated.incremental.affected.includes(ref.split('/').slice(1).join('/')));
  assert.deepEqual(updated.incremental.feedback.map(row => row.result), ['待复核', '未知', '保留历史']);
  assert.equal(updated.next.revision, 0);
  assert.equal(workspace(['status', task.task]).previous[0].revision, 1);
  const follow = (prev, file) => workspace(['build', '--source', '端', '--goal-file', '-', '--previous', prev.task,
    ...(file ? ['--feedback-file', 'feedback.json'] : [])], '原始条件');
  const retained = follow(updated, false);
  assert.equal(retained.incremental.feedback.find(row => row.id === 'current').result, '待复核');
  assert.equal(follow(retained, true).incremental.feedback[0].result, '待复核');
  const resolved = structuredClone(feedback);
  resolved.artifacts[0].resolution = { owner: '产品', reason: '已核实无需改动', basis: '已复测' };
  writeFileSync(join(cwd, 'feedback.json'), JSON.stringify(resolved));
  const closed = follow(retained, true);
  assert.equal(closed.incremental.feedback[0].result, '已处置');
  const removed = JSON.parse(JSON.stringify(feedback));
  removed.artifacts[0].refs = [ref];
  writeFileSync(join(cwd, 'feedback.json'), JSON.stringify(removed));
  rmSync(join(k, rulePath));
  git('add', '--', rulePath);
  git('commit', '-qm', 'withdrawn');
  const withdrawn = follow(closed, true);
  assert.equal(withdrawn.incremental.feedback[0].result, '待复核');
  assert.ok(withdrawn.incremental.affected.includes(ref.split('/').slice(1).join('/')));
  assert.deepEqual(query({ ...q, snapshot }), answer);
  install([{ ...target, allowed: [actor.object] }]);
  const limited = query({ ...q, snapshot });
  assert.equal(limited.status, 'partial');
  assert.ok(!JSON.stringify(limited).includes(basisRef));
  const withheld = host.receive(registration, content, 'r3');
  assert.ok(!JSON.stringify(withheld).includes(basisRef));
  assert.ok(!JSON.stringify(withheld).includes('决策未到'));
  install([target]);
  renameSync(source, join(base, '移走 来源'));
  renameSync(w, join(base, '移走 工作区'));
  assert.deepEqual(query({ ...q, snapshot }), answer);
  assert.deepEqual(query({ ...prepare, snapshot }), start);
});

test('an approved exported snapshot is readable without Git, with explicit partial disclosure', () => {
  const snapshot = checkout();
  const plain = join(base, '离线 库');
  mkdirSync(plain);
  cpSync(join(k, 'kb'), join(plain, 'kb'), { recursive: true });
  const files = readdirSync(join(plain, 'kb')).map(name => ({
    path: 'kb/' + name, sha256: createHash('sha256').update(readFileSync(join(plain, 'kb', name))).digest('hex'),
  }));
  const mapping = { id: '共享', root: '../离线 库', snapshot, files };
  install([mapping]);
  const q = request('list');
  const list = query(q);
  assert.equal(list.snapshot, snapshot);
  assert.ok(list.items.length);
  const known = list.items[0].object;
  install([{ ...mapping, allowed: [known] }]);
  const partial = query(q);
  assert.equal(partial.status, 'partial');
  assert.ok(partial.gaps.includes('结果受查看范围限制'));
  const hidden = list.items[1];
  assert.ok(!JSON.stringify(partial).includes(hidden.object));
  install([mapping]);
  writeFileSync(join(plain, files[0].path), '篡改');
  assert.equal(query(q, 4).status, 'version_mismatch');
});

test('the reader can use a separately prepared document-only K without a workspace or Git metadata', () => {
  const folder = join(base, '制度 快照');
  mkdirSync(folder);
  const file = 'policy.md';
  const md = [
    '---', 'id: policy', 'type: BusinessRule', 'name: 资格核验', 'stateless: 每次均核验',
    'claims:', '  - id: check', '    label: 核对', '    kind: observation',
    '    text: 发放前核对领取人资格', '    evidence: [proof]', '    effect: 核验后发放',
    'unknown:', '  - id: issue', '    text: 离线时如何办理', '    affects: [check]',
    '---', '# 资格核验', '',
  ].join('\n');
  writeFileSync(join(folder, file), md);
  install([{ id: '共享', root: '../制度 快照', snapshot: 'M1', files: [
    { path: file, sha256: createHash('sha256').update(md).digest('hex') },
  ] }]);
  const result = query(request('page', { object: 'policy' }));
  assert.equal(result.snapshot, 'M1');
  assert.ok(result.items[0].content.includes('离线时如何办理'));
  assert.equal(result.status, 'partial');
  assert.ok(result.gaps.includes('缺少可回读的依据'));
  assert.ok(result.items[0].content.includes('每次均核验'));
  assert.equal(query(request('page', { object: 'depends/policy' })).status, 'no_match');
  assert.equal(query(request('page', { object: 'depends/unknown' })).status, 'partial');
});

test('field, condition and versioned clause references cannot disclose a restricted owner', () => {
  const rows = [
    { id: 'cap.public', name: '公开能力', type: 'Capability', evidence: ['e1'] },
    { id: 'restricted.unit', name: '内部范围', type: 'Object', key: { field: 'token' },
      fields: [{ id: 'id', name: 'code', value: 'secret' }],
      scenarios: [{ id: 'scenario.hidden', name: '内部', uses: 'restricted.unit', evidence: [] }] },
    { id: 'e1', type: 'Evidence', name: '公开依据' },
    { id: 'e2', type: 'Evidence', name: '独占依据' },
    { id: 'hidden-use', name: '使用', type: 'BusinessRule', applies_to: 'scenario.hidden', evidence: ['e2'] },
    { id: 'decision', name: '裁定', type: 'Decision', when: { 'restricted.unit.status': 'active' }, evidence: ['e1'] },
    { id: 'field2', name: '字段', type: 'BusinessRule', claims: [{ id: 'one', text: '约束',
      depends_on: ['restricted.unit.code'], evidence: ['e1'] }] },
    { id: 'field-copy', name: '状态承接', type: 'BusinessRule', applies_to: 'cap.public', evidence: ['e1'],
      claims: [{ id: 'copy', text: '承接状态', effect: { state: { copy: 'restricted.unit.key' } }, evidence: ['e1'] }] },
    ...['field', 'condition', 'version'].map((id, index) => ({
      id, name: id, type: 'BusinessRule', applies_to: 'cap.public', evidence: ['e1'],
      conditions: index === 1 ? { group: { of: 'restricted.unit', named: ['a'] } } : undefined,
      claims: [{ id: 'test', text: '核验', evidence: index === 2 ? ['M1/restricted.unit/check'] : ['e1'],
        depends_on: index === 0 ? ['restricted.unit.key'] : [] }],
    })),
  ];
  const root = join(base, '权限');
  mkdirSync(root);
  const files = rows.map(row => {
    const path = row.id + '.md';
    const text = '---\n' + JSON.stringify(row) + '\n---\n';
    writeFileSync(join(root, path), text);
    return { path, sha256: createHash('sha256').update(text).digest('hex') };
  });
  const mapping = { id: '共享', root, snapshot: 'M1', files };
  install([mapping]);
  for (const object of ['restricted.unit', 'field']) {
    const result = query(request('context', { question: object }));
    assert.ok(result.items.some(row => row.object === (object === 'field' ? 'restricted.unit' : 'field')));
    if (object === 'restricted.unit') assert.ok(result.items.some(row => row.object === 'hidden-use'));
  }
  assert.ok(query(request('page', { object: 'depends/restricted.unit' })).items[0].used_by.length);
  install([{ ...mapping, allowed: null }]);
  assert.equal(query(request('list'), 5).status, 'unavailable');
  install([{ ...mapping, allowed: rows.filter(row => row.id !== 'restricted.unit').map(row => row.id) }]);
  for (const q of [
    request('context', { question: '公开能力' }), request('page', { object: 'cap.public' }),
    request('page', { object: 'depends/restricted.unit.key' }),
    request('evidence', { snapshot: 'M1', ref: 'M1/field/test' }),
    request('evidence', { snapshot: 'M1', ref: 'M1/e2' }),
    request('page', { object: 'field-copy' }),
    request('context', { question: '裁定' }), request('page', { object: 'decision' }),
  ]) {
    const result = query(q);
    assert.equal(result.status, 'partial');
    assert.ok(!JSON.stringify(result).includes('restricted.unit'));
    assert.ok(!JSON.stringify(result).includes('scenario.hidden'));
    assert.ok(!JSON.stringify(result).includes('独占依据'));
    if (q.question === '公开能力' || q.object === 'cap.public') assert.ok(result.items[0].content.includes('公开能力'));
    if (q.question === '裁定' || q.object === 'decision' || q.object === 'field-copy') assert.equal(result.items.length, 0);
  }
  assert.ok(query(request('evidence', { snapshot: 'M1', ref: 'M1/e1' })).items.length);
});

test('a connected graph returns each page once, with its full qualifications and effective dates', () => {
  const root = join(base, '关系');
  mkdirSync(root);
  const records = ['X', 'Y', 'Z'].map(id => ({ id, name: id, type: 'Object', evidence: ['proof'] }));
  records[0].fields = [{ id: 'deadline', name: '期限', value: 30, unit: '天', qualifier: '仅窗口',
    scope: '本地', status: 'document_only', kind: 'observation', evidence: ['proof'] }];
  records[0].links = [{ id: 'link', rel: 'uses', to: 'Y', role: '经办人', scope: '当日', evidence: ['proof'] }];
  records.push({ type: 'Evidence', id: 'proof', name: '依据' });
  records.push({ type: 'Decision', id: 'decision', name: '裁决', status: 'approved', authority: 'proof',
    from: '2025-01-01', until: '2026-01-01', when: { mode: 'local' }, over: 'R0/check', under: 'R1/check', evidence: ['proof'] });
  for (let i = 0; i < 20; i++) records.push({
    id: 'R' + i, name: '规则' + i, type: 'BusinessRule', approval: { authority: 'proof', scope: '当日',
      from: '2025-01-01', until: '2026-01-01' }, claims: [{ id: 'check', kind: 'requirement',
      depends_on: ['X', 'Y', 'Z'], effect: { returns: 'ok', state: 'unchanged', sends: [] }, evidence: ['proof'] }],
  });
  const files = records.map(row => {
    const path = row.id + '.md';
    const text = '---\n' + JSON.stringify(row) + '\n---\n';
    writeFileSync(join(root, path), text);
    return { path, sha256: createHash('sha256').update(text).digest('hex') };
  });
  install([{ id: '共享', root, snapshot: 'M1', files }]);
  const result = query(request('context', { question: 'X' }));
  assert.equal(result.status, 'ok');
  assert.equal(new Set(result.items.map(row => row.object)).size, 24);
  assert.equal(result.items.length, 24);
  for (const term of ['天', '仅窗口', '经办人', 'document_only', '2026-01-01', 'local', 'R0/check']) {
    assert.ok(result.items.some(row => row.content.includes(term)));
  }
  const rule = query(request('page', { object: 'R0' })).items[0];
  assert.equal(rule.clauses[0].approval.until, '2026-01-01');
  assert.ok(rule.content.includes(rule.clauses[0].text));
  assert.ok(!rule.content.includes('[object Object]'));
});

test('the original application independently binds formal scope, applicability and partial reverse reads', () => {
  const root = join(base, '独立制度');
  mkdirSync(root);
  const records = [
    { id: 'proof', name: '原文', type: 'Evidence' },
    { id: 'west', name: '西部原文', type: 'Evidence' },
    { id: 'decision', name: '审批', type: 'Decision', authority: '负责人', scope: '区域', status: 'approved',
      from: '2026-01-01', evidence: ['proof'] },
    { id: 'item', type: 'Capability', name: '发放', evidence: ['proof'] },
    { id: 'rule', type: 'BusinessRule', name: '交付', controls: 'item', applies_to: 'item', stateless: '每次',
      approval: { authority: 'decision', scope: '区域', from: '2026-02-08', until: '2026-08-01' },
      claims: [{ id: 'one', scope: '区域', kind: 'requirement', when: { mode: 'remote' }, depends_on: ['item'],
        effect: '核实', evidence: ['proof', 'west'] }] },
  ];
  const files = records.map(row => {
    const path = row.id + '.md';
    const text = '---\n' + JSON.stringify(row) + '\n---\n';
    writeFileSync(join(root, path), text);
    return { path, sha256: createHash('sha256').update(text).digest('hex') };
  });
  const mapping = { id: '共享', root, snapshot: 'M1', files };
  const goal = { v: 'kb.consume/1', target: '共享', op: 'prepare', requestId: 'fixture', goal: '发放',
    changes: [{ item: 'item', kind: '字段', from: '一', to: '二' }], scope: [], values: { mode: 'remote' } };
  const send = provider([mapping]);
  const plan = dispatch(goal, send);
  const rules = plan.findings.filter(row => row.required).map(row => row.rule);
  const registration = { knowledge: { target: '共享', snapshot: 'M1' }, scope: [], changes: goal.changes, rules, items: [] };
  const row = { id: 'case', kind: 'test', relies_on: 'rule/one', scope: '区域', assumes: '核实', purpose: '隔离验证' };
  const binding = { task: 'test', at: '2026-04-01', registration, acceptance: ['case'], activation: [] };
  send.binding = () => binding;
  const verify = (values, disposition, actual = registration) => dispatch({ ...goal, values, op: 'receive', task: 'test',
    actual: { revision: 'one', purpose: '交付', content: render(actual, [{
      ref: 'M1/rule/one', disposition, result: '核实', reason: '原文', effect: '核实',
      condition: { when: { mode: 'remote' }, premises: [], stateless: '每次' },
    }], [row]) } }, send).check;
  assert.equal(verify({ mode: 'remote' }, 'use').result, 'accepted');
  assert.ok(verify({ mode: 'local' }, 'exclude').decided_downstream.length);
  binding.at = '2026-02-01';
  binding.acceptance = [];
  binding.activation = [{ id: 'case', scope: '区域', from: '2026-02-11' }];
  assert.equal(verify({ mode: 'remote' }, 'use').result, 'accepted');
  assert.ok(verify({ mode: 'local' }, 'use').decided_downstream.length);
  assert.ok(verify({}, 'use').decided_downstream.length);
  for (const from of [undefined, '2026-08-01']) {
    binding.activation[0].from = from;
    assert.ok(verify({ mode: 'remote' }, 'use').decided_downstream.length);
  }
  binding.at = '2026-04-01';
  binding.acceptance = ['case'];
  binding.activation = [];
  const issue = { id: 'question', topic: '交付', disposition: 'pending', clauses: ['M1/rule/one'], version: 'M1',
    owner: '主管', reason: '等待', options: ['一', '二'], unresolved: ['核实'], affects: ['发放'] };
  registration.items = [{ ...issue, scope: '东部', basis: 'M1/proof' }, { ...issue, scope: '西部', basis: 'M1/west' }];
  assert.equal(verify({ mode: 'remote' }, 'use').result, 'accepted');
  const altered = structuredClone(registration);
  altered.items[1].basis = 'M1/proof';
  const changed = verify({ mode: 'remote' }, 'use', altered);
  assert.ok(changed.changed.length && changed.changed.every(row => row.where === 'question/西部'));
  registration.items = [];
  assert.ok(verify({}, 'pending').decided_downstream.length);
  const review = (body, result) => {
    const content = JSON.stringify({ ...JSON.parse(render(registration, [{
      ref: 'M1/rule/one', disposition: 'use', result: '核实', reason: '原文', effect: '核实',
      condition: { when: { mode: 'remote' }, premises: [], stateless: '每次' },
    }], [row])), body });
    binding.review = { revision: 'r1', digest: createHash('sha256').update(content).digest('hex'),
      reviewer: '独立复读者', items: [{ ref: 'M1/rule/one', where: '正文第一段',
        contrast: '下层另有登记动作', reason: '核实实际作用范围', result }] };
    const invoke = actual => dispatch({ ...goal, op: 'receive', task: 'test', actual }, send);
    const checked = invoke({ revision: 'r1', purpose: '交付', content });
    const changed = invoke({ revision: 'r2', purpose: '交付', content });
    assert.equal(changed.next.kind, 'need_review');
    return checked.check;
  };
  assert.equal(review('本函数没有写入，底层待核', 'consistent').usable, true);
  const rejected = review('全流程不登记、不写入', 'contradiction');
  assert.equal(rejected.usable, false);
  assert.equal(rejected.changed[0].where, '正文第一段');
  delete binding.review;
  binding.acceptance = [];
  binding.activation = [{ id: 'case', scope: '区域', from: '2026-07-01' }];
  assert.equal(verify({ mode: 'remote' }, 'use').result, 'accepted');
  assert.ok(verify({ mode: 'local' }, 'exclude').decided_downstream.length);
  for (const fragment of ['索引残缺', '索引残缺\n```kb-used-by\n{"key":"item","used_by":[{"clause":"rule/one","label":"一","pages":["rule"]}]}\n```\n']) {
    const result = dispatch(goal, req => {
      const response = send(req);
      if (req.object === 'depends/item') return { ...response, status: 'partial', gaps: ['未查全'],
        items: [{ ...response.items[0], content: fragment }] };
      return response;
    });
    assert.equal(result.status, 'partial');
    assert.ok(result.gaps.includes('未查全'));
    assert.ok(result.findings.some(row => row.required));
  }
  const unknown = dispatch({ ...goal, changes: [{ ...goal.changes[0], item: 'outside' }] }, send);
  assert.ok(unknown.gaps.includes('没有登记过这个编号'));
  assert.ok(unknown.findings.some(row => row.required));
});
