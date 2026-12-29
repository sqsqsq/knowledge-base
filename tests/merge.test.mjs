import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { packageWorkspace } from '../scripts/package-workspace.mjs';

const base = mkdtempSync(join(tmpdir(), 'kb-25-'));
after(() => rmSync(base, { recursive: true, force: true }));
const zip = packageWorkspace(base);
const w = join(base, '知识 根');
const source = join(base, '来源');
const k = join(base, '共享 仓');
const cwd = join(base, '业务 目录');
const hooks = join(base, 'hooks');
for (const folder of [w, source, k, cwd, hooks]) mkdirSync(folder);
execFileSync(join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', zip, '-C', w]);
const { policy } = await import(pathToFileURL(join(w, 'kit/knowledge/policy.mjs')).href);
const { loadPages } = await import(pathToFileURL(join(w, 'kit/adapters/knowledge.mjs')).href);
const { views, parsePage, renderRecord } = await import(pathToFileURL(join(w, 'kit/knowledge/format.mjs')).href);
const { mergeCandidates } = await import(pathToFileURL(join(w, 'kit/knowledge/merge.mjs')).href);
const { review } = await import(pathToFileURL(join(w, 'kit/app/review.mjs')).href);
const { canonical, digest } = await import(pathToFileURL(join(w, 'kit/shared/values.mjs')).href);
const { revisions } = await import(pathToFileURL(join(w, 'kit/knowledge/revisions.mjs')).href);
const { validSupport } = await import(pathToFileURL(join(w, 'kit/knowledge/model/result-support.mjs')).href);

function git(...args) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^GIT_/i.test(key)) delete env[key];
  env.GIT_CONFIG_GLOBAL = 'NUL';
  env.GIT_CONFIG_NOSYSTEM = '1';
  return execFileSync('git.exe', ['-c', 'core.hooksPath=' + hooks, '-c', 'core.autocrlf=false',
    '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args], { cwd: k, env, encoding: 'utf8' }).trim();
}

function run(args, payload, code = 0) {
  const command = [join(w, 'kb.cmd'), ...args, '--json'].map(value => '"' + value + '"').join(' ');
  const result = spawnSync(process.env.ComSpec, ['/d', '/s', '/c', '"' + command + '"'], {
    cwd, encoding: 'utf8', input: payload && JSON.stringify(payload), windowsVerbatimArguments: true,
    timeout: 30_000, maxBuffer: 16 * 1024 * 1024,
  });
  assert.ifError(result.error);
  assert.equal(result.status, code, result.stdout + result.stderr);
  return JSON.parse(result.stdout);
}

function identity(namespace, key = '1001', period = '2026') {
  return { namespace, key, period };
}

function object(id, name, ref, evidence) {
  return { form: 'object', kind: 'implementation', subject: id, scope: '档案登记', text: '有独立编号',
    detail: { type: 'BusinessObject', name, identity: ref }, evidence: [evidence] };
}

function submit(task, item, claims, unknown = [], code = 0) {
  const step = run(['resume', task.task, '--item', item.item]).next;
  const payload = { workspace: task.workspace, task: task.task, item: item.item, claims, unknown,
    input: step.input, revision: step.revision };
  return run(['submit', task.task, '--item', item.item, '--file', '-'], payload, code);
}

test('independent work preserves identity, field and directional links in a reviewable patch', () => {
  git('init', '-q', '-b', 'main', '--template=' + hooks);
  writeFileSync(join(source, 'register.js'), [
    "export function read(key) { return { id: key, tag: 'A' } }",
    "export function store(key) { return { id: key, tag: 'B' } }",
  ].join('\n'));
  run(['init', '--config-file', '-', '--apply'], {
    format: 1, sources: [{ id: '文档', root: '../来源', kind: 'directory' }],
    knowledge: { id: '共享', root: '../共享 仓', ref: 'refs/heads/main' },
  });
  const goal = join(cwd, '问题.txt');
  writeFileSync(goal, '库房登记有什么关联？');
  const task = run(['build', '--source', '文档', '--goal-file', '问题.txt']);
  const [read, store] = task.items;
  const at = read.evidence[0];
  const other = store.evidence[0];
  submit(task, read, [
    object('local', '登记', identity('档案'), at),
    object('related', '登记', identity('仓储'), at),
    { subject: 'local', form: 'field', kind: 'implementation', scope: '档案登记', text: '标签',
      detail: { name: 'tag', value: 'A' }, evidence: [at] },
    { subject: 'local', form: 'link', kind: 'implementation', scope: '档案登记', text: '关联',
      detail: { rel: 'references', to: 'related' }, evidence: [at] },
  ], ['例外审批尚未取得']);
  submit(task, store, [
    object('local', '登记别名', identity('档案'), other),
    object('related', '登记', identity('档案', '1001', '2025'), other),
    { subject: 'local', form: 'field', kind: 'implementation', scope: '档案登记', text: '附加信息',
      detail: { name: 'key', value: '记录编号' }, evidence: [other] },
  ]);
  const review = run(['review', task.task]);
  assert.equal(review.changes.added.filter(row => row.after.type === 'BusinessObject').length, 3);
  assert.ok(review.changes.unknown.includes('例外审批尚未取得'));
  const record = review.changes.added.find(row => row.after.identity?.namespace === '档案' && row.after.identity.period === '2026');
  assert.equal(record.after.fields.length, 2);
  assert.equal(record.after.links.length, 1);
  const prepared = run(['prepare', task.task]);
  assert.equal(prepared.result, 'prepared');
  assert.deepEqual(readdirSync(k), ['.git']);
  const patch = join(w, prepared.patch);
  const text = readFileSync(patch, 'utf8');
  assert.ok(!text.includes(task.task) && !text.includes(w) && !text.includes('register.js'));
  git('apply', '--check', patch);
  git('apply', patch);
  git('add', '--', '.');
  git('commit', '-qm', 'fixture review');
  const status = run(['status', task.task]);
  assert.equal(status.adoption.result, 'visible');
  git('switch', '-qc', 'draft');
  writeFileSync(join(k, 'draft.md'), '非正式');
  git('add', '--', 'draft.md');
  git('commit', '-qm', 'draft');
  assert.equal(run(['status', task.task]).adoption.result, 'visible');
  git('switch', '-q', 'main');
  writeFileSync(join(k, 'unrelated.md'), '不相干的文件');
  git('add', '--', '.');
  git('commit', '-qm', 'unrelated');
  assert.equal(run(['status', task.task]).adoption.result, 'visible');
  const itemPath = join(k, record.path);
  writeFileSync(itemPath, readFileSync(itemPath, 'utf8').replace('附加信息', '更新内容'));
  git('commit', '-qam', 'rewrite');
  assert.equal(run(['status', task.task]).adoption.result, 'modified');
});

test('requirements only use separately registered decisions, inside their scope and period', () => {
  const evidence = ['proof'];
  const decision = {
    id: 'signed', type: 'Decision', status: 'approved', name: '已核决定',
    authority: '登记方', scope: '领用', from: '2026-01-01', evidence,
  };
  const requirement = (id, from, when, effect) => ({
    id, name: id, type: 'BusinessRule', controls: 'eligibility', stateless: '每次检查', evidence,
    approval: { authority: 'signed', from, scope: '领用' },
    claims: [{ id: 'c', kind: 'requirement', scope: '领用', effect, when, evidence, label: id, text: '约束' }],
  });
  const records = [
    { id: 'proof', type: 'Evidence', name: '依据', evidence: [] }, decision,
    requirement('ordinary', '2026-01-01', { mode: 'external' }, '复核'),
    requirement('exception', '2026-07-01', { mode: 'external', mutual: true }, '直接交付'),
  ];
  const override = { ...decision, id: 'override', from: '2026-07-01', over: 'exception/c',
    under: 'ordinary/c', when: { mode: 'external', mutual: true } };
  const published = rows => views(rows, 'r1').pages.find(page => page.id === 'ordinary').table.clauses[0];
  assert.equal(published(records).effective.authority, 'signed');
  assert.equal(published(records.filter(row => row.id !== 'signed')).effective, undefined);
  const resolve = (at, mutual, extra = []) => {
    const { results } = policy([...records, ...extra], { at, values: { mode: 'external', mutual } }, 'r1');
    return results[0];
  };
  assert.equal(resolve('2026-06-30', true).result.detail.effect, '复核');
  const overlap = resolve('2026-07-02', true);
  assert.equal(overlap.result.signal, 'incompatible_effects');
  assert.equal(overlap.overlap.detail.witnesses[0].from, '2026-07-01');
  assert.equal(resolve('2026-07-02', true, [override]).result.detail.effect, '直接交付');
  assert.equal(resolve('2026-07-02', false, [override]).result.detail.effect, '复核');
  assert.equal(resolve('2026-07-02', undefined, [override]).result.signal, 'conditions_missing');
  const reverse = { ...override, id: 'opposite', over: override.under, under: override.over };
  assert.equal(resolve('2026-07-02', true, [reverse, override]).result.signal, 'priority_cycle');
  assert.equal(resolve('2026-07-02', true, [{ ...override, status: 'proposal' }]).result.signal, 'incompatible_effects');
  assert.equal(resolve('2026-07-02', true, [{ ...override, scope: '其他' }]).result.signal, 'incompatible_effects');
  assert.equal(resolve('2026-07-02', true, [{ ...override, until: '2026-07-02' }]).result.signal, 'incompatible_effects');
  const observation = requirement('code', '2026-01-01', { mode: 'external' }, '直接交付');
  observation.claims[0].kind = 'implementation';
  const deviation = policy([...records, observation], { at: '2026-06-30', values: { mode: 'external' } }, 'r1');
  assert.equal(deviation.deviations.length, 1);
  assert.equal(deviation.deviations[0].requirement, '复核');
  assert.equal(deviation.deviations[0].implementation, '直接交付');
});

test('a non-code document stays an observation, never a self-approved policy', () => {
  writeFileSync(join(source, 'manual.md'), '# 登记制度\n\n现行条款 1　登记时核对设备编号。\n');
  const task = run(['build', '--source', '文档', '--goal-file', '问题.txt']);
  const ref = task.inventory.find(row => row.kind === 'exit' && row.path === 'manual.md');
  const item = task.items.find(work => work.rows.includes(ref.id));
  const evidence = [ref.evidence[0]];
  const declaration = object('asset', '设备', identity('领用', '42'), evidence[0]);
  declaration.kind = 'document';
  const rule = {
    subject: '检查登记', form: 'rule', kind: 'requirement', scope: '登记',
    text: '登记前须核对编号', evidence, detail: {
      applies_to: 'asset', controls: 'asset', stateless: '每次登记均核对',
      unknown: [{ id: 'scope', text: '未取得异常流程的处理办法', affects: ['one'], slots: ['sends'], evidence }],
      approval: { authority: '自报批准', scope: '登记', from: '2026-01-01' },
      branches: [{ id: 'one', exit: ref.id, when: {}, effect: { state: 'unchanged', returns: ref.returns, sends: [] }, evidence,
        support: { shared: [evidence], slots: { returns: [evidence] } } }],
    },
  };
  const invalid = structuredClone(rule);
  invalid.detail.unknown[0].slots = ['external_delivery'];
  assert.equal(submit(task, item, [declaration, invalid], [], 2).result, 'invalid_arguments');
  invalid.detail.unknown[0].slots = ['sends'];
  invalid.detail.branches[0].support.slots.returns = [['unregistered-proof']];
  assert.equal(submit(task, item, [declaration, invalid], [], 2).result, 'invalid_arguments');
  submit(task, item, [declaration, rule, {
    subject: '文件注记', kind: 'document', scope: '登记', text: '资料提到编号核对', evidence,
  }, { subject: '讨论', kind: 'proposal', scope: '登记', text: '仅在讨论中', evidence }]);
  const review = run(['review', task.task]);
  const proposed = review.changes.added.find(change => change.after.type === 'BusinessRule');
  assert.equal(review.changes.added.find(change => change.after.name === '文件注记')?.after.type, 'Observation');
  assert.equal(proposed.after.claims[0].kind, 'observation');
  assert.equal(proposed.after.approval.authority, null);
  assert.deepEqual(proposed.after.unknown[0].slots, ['sends']);
  assert.deepEqual(proposed.after.claims[0].support.shared, [proposed.after.claims[0].evidence]);
  const first = run(['try-read', task.task, '--request-file', '-'], { op: 'ask', requestId: 'scoped-limit',
    questions: [{ id: 'current', question: '检查登记', role: '登记复核', purpose: 'explain' }] });
  const read = run(['try-read', task.task, '--request-file', '-'], { op: 'read', requestId: 'scoped-clause',
    questionId: 'current', revision: first.revision,
    query: { op: 'fetch', projection: 'clause', refs: [proposed.id + '/' + proposed.after.claims[0].id] } });
  const fetched = read.results[0].items.find(row => row.projection === 'clause');
  assert.deepEqual(fetched.context.unknown[0].slots, ['sends']);
  assert.ok(fetched.rule.support.slots.returns[0][0].endsWith('/' + proposed.after.claims[0].evidence[0]));
  assert.ok(review.changes.excluded.some(entry => entry.subject === '讨论'));
  writeFileSync(join(k, 'scratch.txt'), '尚未提交');
  const dirty = run(['prepare', task.task], undefined, 4);
  assert.equal(dirty.result, 'stale_input');
  assert.match(dirty.gaps.join(' '), /知识仓有未提交改动。先核对暂存区、工作树和未跟踪文件。若普通 Git 状态干净，请核对 K 的文本行尾和仓库局部配置。/);
  git('add', '--', 'scratch.txt');
  git('commit', '-qm', 'concurrent change');
  run(['prepare', task.task], undefined, 4);
  const refreshed = run(['build', '--source', '文档', '--goal-file', '问题.txt']);
  const current = refreshed.inventory.find(row => row.kind === 'exit' && row.path === 'manual.md');
  const local = refreshed.items.find(work => work.rows.includes(current.id));
  const proof = [current.evidence[0]];
  submit(refreshed, local, [{ ...declaration, evidence: proof }, { ...rule, evidence: proof,
    detail: { ...rule.detail, unknown: [{ ...rule.detail.unknown[0], evidence: proof }],
      branches: [{ ...rule.detail.branches[0], exit: current.id, evidence: proof,
        support: { shared: [proof], slots: { returns: [proof] } } }] } }], ['仅供工作区内部核对']);
  const patch = run(['prepare', refreshed.task]);
  assert.equal(patch.base, git('rev-parse', 'HEAD'));
  assert.ok(!readFileSync(join(w, patch.patch), 'utf8').includes('自报批准'));
  assert.ok(!readFileSync(join(w, patch.patch), 'utf8').includes('仅供工作区内部核对'));
  assert.ok(patch.preview.pages.some(page => page.text.includes('未取得异常流程的处理办法')));
  git('apply', '--check', join(w, patch.patch));
  git('apply', join(w, patch.patch));
  git('add', '--', '.');
  git('commit', '-qm', 'reviewed observation');
  const version = git('rev-parse', 'HEAD');
  const records = loadPages({ root: k, commit: version }).map(page => page.record);
  const generated = views(records, version);
  assert.ok(generated.pages.some(page => page.table.clauses.some(clause => clause.status === 'approval_pending')));
  const page = generated.pages.find(page => page.table.clauses.some(clause => clause.status === 'approval_pending'));
  assert.ok(page.text.includes('未取得异常流程的处理办法'));
  assert.deepEqual(page.table.clauses[0].unknown, ['未取得异常流程的处理办法']);
  assert.deepEqual(page.table.clauses[0].slotLimits, { sends: ['未取得异常流程的处理办法'] });
  assert.deepEqual(page.table.clauses[0].support.slots.returns, [page.table.clauses[0].evidence]);
  assert.ok(records.some(row => row.unknown?.[0]?.evidence?.length));
  assert.ok(!JSON.stringify(records).includes('仅供工作区内部核对'));
  assert.equal(run(['status', refreshed.task]).adoption.result, 'visible');
  const withDependency = structuredClone(records);
  const ruleRecord = withDependency.find(record => record.type === 'BusinessRule');
  ruleRecord.claims[0].depends_on = ['equipment.key'];
  const linked = views(withDependency, version);
  assert.ok(linked.index.some(row => row.key === 'equipment.key' && row.used_by.length === 1));
  delete ruleRecord.claims[0].depends_on;
  const removed = views(withDependency, version);
  assert.ok(!removed.index.some(row => row.key === 'equipment.key'));
  assert.ok(!removed.pages.some(page => page.text.includes('equipment.key')));
  assert.throws(() => parsePage('kb/bad.md', '---\nid: first\nid: second\n---\n'));
});

function candidateHistory(claims, version = 'v1', item = 'one', inventory = []) {
  return {
    task: { item, task: 'test', workspace: 'local', sources: [] },
    observations: [{ source: 'registry', version, path: 'record', digest: version, id: 'e' }],
    submissions: [{ revision: 1, raw: JSON.stringify({ item, claims, inventory }), dependencies: [] }],
  };
}

test('the retained copy of a claim, field and link preserves provenance and does not upgrade approval', () => {
  const actor = object('asset', '资产', identity('inventory'), 'e');
  const fact = { subject: 'asset', kind: 'requirement', scope: '管理', text: '材料有此说法', evidence: ['e'] };
  const build = claims => mergeCandidates([candidateHistory([actor, ...claims])], []);
  assert.deepEqual(build([fact]), build([{ ...fact, form: 'claim' }]));
  assert.ok(build([fact]).added.some(row => row.after.claims?.[0]?.kind === 'observation'));
  const field = { ...fact, form: 'field', detail: { name: 'limit', scope: '手工', value: 5, unit: '元' } };
  const link = { ...fact, form: 'link', detail: { rel: 'uses', to: 'other', scope: '手工', role: '登记' } };
  const result = build([field, { ...field, kind: 'implementation', detail: { ...field.detail, value: 10 } },
    object('other', '其他', identity('other'), 'e'), link]);
  const record = result.added.find(row => row.after.name === '资产').after;
  assert.equal(record.fields.length, 2);
  assert.ok(record.fields.some(item => item.status === 'document_only' && item.qualifier === '手工'));
  assert.equal(record.links[0].qualifier, '手工');
  assert.equal(result.conflicts.length, 0);
  assert.equal(build([field, { ...field, detail: { ...field.detail, unit: '分' } }]).conflicts.length, 1);
  const withoutOwner = mergeCandidates([candidateHistory([{ ...field, subject: 'missing' }])], []);
  assert.equal(withoutOwner.added.length, 0);
});

test('the baseline is distinct from a competing change, and a split keeps the untouched states', () => {
  const actor = object('asset', '设备', identity('store'), 'e');
  const field = { subject: 'asset', form: 'field', kind: 'implementation', scope: 'scope', text: '标签', evidence: ['e'],
    detail: { name: 'tag', value: 'A' } };
  const branch = { id: 'run', exit: 'x', state: ['A', 'B'], event: 'run', when: {}, evidence: ['e'],
    effect: { state: 'A', returns: 'ok', sends: [] } };
  const rule = { ...field, form: 'rule', subject: 'rule', detail: {
    applies_to: 'asset', controls: 'asset', branches: [branch],
  }};
  const initial = mergeCandidates([candidateHistory([actor, field, rule])], []);
  const old = initial.added.map(row => ({ path: row.path, record: row.after }));
  const oldRule = old.find(page => page.record.type === 'BusinessRule').record;
  const oldField = old.find(page => page.record.fields).record.fields[0];
  const upgrade = { ...field, detail: { ...field.detail, value: 'B', replaces: oldField.id } };
  const updatedBranch = { ...branch, state: ['A'], replaces: oldRule.claims[0].id,
    effect: { state: 'B', returns: 'different', sends: [] }, order: '先更新', depends_on: ['asset.key'] };
  const upgradedRule = { ...rule, detail: { ...rule.detail, branches: [updatedBranch] } };
  const changes = mergeCandidates([candidateHistory([actor, upgrade, upgradedRule], 'v2')], old);
  assert.equal(changes.conflicts.length, 0);
  const revised = changes.modified.find(row => row.after.type === 'BusinessRule').after;
  assert.equal(revised.claims.length, 2);
  assert.ok(revised.claims.some(clause => clause.state[0] === 'B' && clause.effect.returns === 'ok'));
  const modified = revised.claims.find(clause => clause.state[0] === 'A');
  assert.equal(modified.order, '先更新');
  assert.equal(modified.depends_on[0], revised.controls + '.key');
  assert.equal(changes.modified.find(row => row.after.type === 'BusinessObject').after.fields[0].value, 'B');
  const conflicting = mergeCandidates([
    candidateHistory([actor, field], 'v2', 'one'), candidateHistory([actor, upgrade], 'v2', 'two'),
  ], old);
  assert.ok(conflicting.conflicts.length);
  const overlap = { ...upgradedRule, detail: { ...upgradedRule.detail, branches: [{ ...updatedBranch, replaces: undefined }] } };
  assert.ok(mergeCandidates([candidateHistory([actor, overlap], 'v2')], old).conflicts.length);
  const other = { ...updatedBranch, id: 'second', state: ['B'], effect: { ...updatedBranch.effect, returns: 'new' } };
  for (const branches of [[updatedBranch, other], [other, updatedBranch]]) {
    const split = mergeCandidates([candidateHistory([actor, { ...rule, detail: { ...rule.detail, branches } }], 'v2')], old);
    assert.equal(split.conflicts.length, 0);
    assert.deepEqual(split.modified.find(row => row.id === oldRule.id).after.claims.map(row => row.effect.returns).sort(), ['different', 'new']);
  }
  const opposite = { ...rule, subject: 'different name', detail: { ...rule.detail, branches: [
    { ...other, replaces: undefined },
  ] } };
  assert.ok(mergeCandidates([candidateHistory([actor, opposite], 'v2')], old).conflicts.length);
  opposite.detail.branches[0].state = ['C'];
  assert.equal(mergeCandidates([candidateHistory([actor, opposite], 'v2')], old).conflicts.length, 0);
  oldRule.claims[0].depends_on = ['legacy'];
  for (const changed of [true, false]) {
    const next = { ...branch, effect: changed ? updatedBranch.effect : branch.effect };
    if (changed) {
      const unbound = mergeCandidates([candidateHistory([actor, { ...rule, detail: { ...rule.detail, branches: [next] } }], 'v2')], old);
      assert.ok(unbound.conflicts.some(row => row.id === oldRule.claims[0].id));
      next.replaces = oldRule.claims[0].id;
    }
    const result = mergeCandidates([candidateHistory([actor, { ...rule, detail: { ...rule.detail, branches: [next] } }], 'v2')], old);
    const entry = result.modified.find(row => row.id === oldRule.id).after.claims[0];
    assert.equal(entry.evidence.length, changed ? 1 : 2);
    assert.equal(!!entry.depends_on?.includes('legacy'), !changed);
  }
});

test('a document field keeps the existing id through an evidenced update', () => {
  const actor = object('asset', '设备', identity('store'), 'e');
  const field = { subject: 'asset', form: 'field', kind: 'document', scope: 'scope', text: '上限', evidence: ['e'],
    detail: { name: 'limit', value: 6 } };
  const old = mergeCandidates([candidateHistory([actor, field])], []).added.map(row => ({ path: row.path, record: row.after }));
  const page = old.find(row => row.record.fields).record;
  const change = replaces => mergeCandidates([candidateHistory([actor, { ...field, detail: {
    ...field.detail, value: 8, replaces,
  } }], 'v2')], old);
  assert.equal(change().conflicts[0].kind, 'field');
  page.fields[0].id = 'limit';
  const update = change('limit');
  assert.equal(update.conflicts.length, 0);
  assert.deepEqual(update.modified.find(row => row.id === page.id).after.fields.map(row => [row.id, row.value]), [['limit', 8]]);
  assert.ok(change('missing').conflicts.length);
});

test('P2 review 4: a known old page scope survives widening and a partial replacement', () => {
  const objects = [
    { id: 'application', name: '申请', type: 'BusinessObject', evidence: ['proof'] },
    { id: 'window', name: '窗口', type: 'Scenario', evidence: ['proof'] },
    { id: 'kiosk', name: '柜机', type: 'Scenario', evidence: ['proof'] },
    { id: 'proof', name: '正式依据', type: 'Evidence', evidence: [] },
    { id: 'signed', name: '批准', type: 'Decision', status: 'approved', authority: '登记主管',
      scope: '领取', from: '2026-01-01', evidence: ['proof'] },
  ];
  const target = { subject: '领取处理', form: 'rule', scope: '领取', text: '原始处置', evidence: ['e'] };
  const effect = { state: 'unchanged', returns: '原处置', sends: [] };
  const legacy = (kind, use) => ({
    id: 'rule.' + digest(canonical(['application', target.subject, kind, target.scope])).slice(0, 24),
    name: target.subject, type: 'BusinessRule', controls: 'application', evidence: ['proof'], applies_to: use,
    claims: [{ id: 'old', label: '原处置', kind, text: '原处置', scope: target.scope,
      state: ['A', 'B'], event: '提交', when: {}, effect, evidence: ['proof'] }],
  });
  const baseline = rule => [...objects, rule].map(record => ({ path: 'kb/' + record.id + '.md', record }));
  const proposed = (kind, use, stage, replaces) => ({
    ...target, kind, detail: { controls: 'application', applies_to: use,
      branches: [{ id: 'candidate', exit: 'x', event: '提交', state: stage, when: {},
        effect: { ...effect, returns: '柜机处置' }, evidence: ['e'], replaces }] },
  });
  const window = legacy('requirement', 'window');
  window.approval = { authority: 'signed', from: '2026-01-01', scope: target.scope };
  const widened = mergeCandidates([candidateHistory([proposed('requirement', 'kiosk', ['A', 'B'])], 'v2')], baseline(window));
  assert.deepEqual(widened.conflicts, []);
  const next = widened.modified.find(row => row.id === window.id).after;
  assert.deepEqual(next.claims.find(row => row.id === 'old').applies_to, ['window']);
  assert.deepEqual(next.claims.find(row => row.id !== 'old').applies_to, ['kiosk']);
  const forUse = (rule, use) => policy([...objects, rule],
    { at: '2026-02-15', values: { use, event: '提交', state: 'A' } }, 'test').results[0].result;
  assert.equal(forUse(next, 'window').detail.effect, forUse(window, 'window').detail.effect);
  assert.equal(forUse(next, 'kiosk').signal, 'uncovered');

  const both = legacy('implementation', ['window', 'kiosk']);
  const split = mergeCandidates([candidateHistory([proposed('implementation', ['window', 'kiosk'], ['A'], 'old')], 'v2')], baseline(both));
  assert.deepEqual(split.conflicts, []);
  const after = split.modified.find(row => row.id === both.id).after;
  const read = views([...objects, after], 'test').pages.find(row => row.id === both.id);
  const remainder = read.table.clauses.find(row => row.id === 'old');
  assert.deepEqual(remainder.state, ['B']);
  assert.deepEqual(remainder.applies_to, ['kiosk', 'window']);
  assert.ok(!remainder.limitations?.length);
});

test('existing knowledge pages preserve manual bodies and tolerate the older optional fields', () => {
  const page = parsePage('existing.md', '---\nid: old.rule\ntype: BusinessRule\nname: 旧规则\nclaims:\n  - id: entry\n    kind: implementation\n    evidence: [proof]\n    effect: 已处理\nunknown:\n  - id: unknown\n    text: 待核\n    affects: [entry]\n---\n\n| 项目 | 记录 |\n| --- | --- |\n| 甲 | 保留 |\n');
  assert.ok(views([page.record], 'v1').pages[0].text.includes('未单列依据'));
  const hand = parsePage('hand.md', '---\nid: hand\ntype: BusinessObject\nname: 设备\nidentity: {namespace: 甲, key: "42", period: "2026"}\n---\n\n手写备注\n');
  const next = { ...hand.record, fields: [{ name: '地址', value: 'https://api.example.invalid/x', id: 'url', evidence: [] }] };
  assert.ok(renderRecord(next, hand).endsWith('手写备注\n'));
});

test('an approved K rule retains approval when the document is investigated again', () => {
  const actor = object('asset', '设备', identity('store'), 'e');
  const rule = {
    subject: 'rule', form: 'rule', kind: 'requirement', scope: 'scope', evidence: ['e'], text: '查验',
    detail: { applies_to: 'asset', controls: 'asset', stateless: '每次执行',
      branches: [{ id: 'a', exit: 'x', event: 'run', when: {}, evidence: ['e'],
        effect: { state: 'unchanged', returns: 'ok', sends: [] } }] },
  };
  const initial = mergeCandidates([candidateHistory([actor, rule])], []);
  const old = initial.added.map(row => ({ path: row.path, record: row.after }));
  const prior = old.find(page => page.record.type === 'BusinessRule').record;
  prior.approval = { authority: 'signed', scope: 'scope', from: '2026-01-01' };
  prior.claims[0].kind = 'requirement';
  const updated = mergeCandidates([candidateHistory([actor, rule], 'v2')], old);
  const page = updated.modified.find(change => change.id === prior.id).after;
  assert.deepEqual(page.approval, prior.approval);
  assert.equal(page.claims[0].kind, 'requirement');
});

test('review distinguishes local names and compares aliases using their registered keys', () => {
  function item(id, subject, space, state) {
    const actor = object(subject, '登记', identity(space), 'e');
    const rule = { subject: 'rule', kind: 'implementation', form: 'rule', scope: 'scope', text: '动作', evidence: ['e'],
      detail: { controls: subject, applies_to: subject, branches: [{
        id: 'branch', exit: 'x', state: ['NONE', 'A', 'B'], event: 'run', when: {},
        effect: { state, returns: 'ok', sends: [] }, evidence: ['e'],
      }] } };
    const inventory = [
      { id: 'x', kind: 'exit', by: 'read', returns: 'ok', did: [subject + '=' + state], evidence: ['e'] },
      { id: 'e1', kind: 'event', by: 'read', on: subject, name: 'run', conditions: {}, evidence: ['e'] },
      { id: 's', kind: 'state', by: 'read', owner: subject, values: ['A', 'B'], evidence: ['e'] },
    ];
    return candidateHistory([actor, rule], 'v1', id, inventory);
  }
  const first = item('one', 'asset', 'store', 'A');
  const separate = review([first, item('two', 'asset', 'another', 'B')], [], true);
  assert.equal(separate.checks.grid.counts.conflict, 0);
  const aliases = review([first, item('two', 'device', 'store', 'B')], [], true);
  assert.equal(aliases.checks.grid.counts.conflict, 3);
  const named = item('one', 'object.application', 'store', 'A');
  const data = JSON.parse(named.submissions[0].raw);
  data.inventory[0].did = ['application=A'];
  const state = data.inventory.pop();
  named.task.scan = { inventory: [{ ...state, by: 'scan', values: ['A', 'B', 'C'] }], facts: [], locations: [],
    items: [{ item: 'one', rows: ['s'], evidence: ['e'] }] };
  named.submissions[0].raw = JSON.stringify(data);
  for (const aggregate of [false, true]) {
    const result = review([named], [], aggregate);
    assert.equal(result.checks.exits.too_coarse.length, 0);
    assert.deepEqual(result.checks.grid.holes.map(point => point.state), ['C']);
  }
});

test('split replacements keep the retained branch limit and do not assign unproven scope to its successor', () => {
  const actor = object('asset', '设备', identity('store'), 'e');
  const branch = { id: 'run', exit: 'x', state: ['A', 'B'], event: 'run', when: {}, evidence: ['e'],
    effect: { state: 'A', returns: 'ok', sends: [] }, support: { shared: [['e']] } };
  const rule = { subject: '受理', form: 'rule', kind: 'implementation', scope: '登记', text: '受理返回', evidence: ['e'],
    detail: { applies_to: 'asset', controls: 'asset', branches: [branch],
      unknown: [{ id: 'verify-return', text: '返回待核', affects: ['run'], slots: ['returns'], evidence: ['e'] }] } };
  const baseline = mergeCandidates([candidateHistory([actor, rule])], []).added.map(row => ({ path: row.path, record: row.after }));
  const original = baseline.find(row => row.record.type === 'BusinessRule').record;
  const next = { ...branch, state: ['A'], replaces: original.claims[0].id,
    effect: { ...branch.effect, returns: 'different' } };
  const updated = { ...rule, detail: { ...rule.detail, branches: [next], unknown: [] } };
  const changes = mergeCandidates([candidateHistory([actor, updated], 'v2')], baseline);
  assert.deepEqual(changes.conflicts, []);
  const revised = changes.modified.find(row => row.id === original.id).after;
  const retained = revised.claims.find(clause => clause.state[0] === 'B');
  const replacement = revised.claims.find(clause => clause.state[0] === 'A');
  assert.deepEqual(retained.support, original.claims[0].support);
  assert.notDeepEqual(replacement.support, retained.support);
  assert.deepEqual(revised.unknown.find(limit => limit.affects.includes(retained.id)).slots, ['returns']);
  assert.equal(revised.unknown.find(limit => limit.affects.includes(replacement.id)).slots, undefined);
});

test('merge preserves each complete proof as an alternative for a stable result', () => {
  const actor = object('asset', '设备', identity('store'), 'e');
  const branch = { id: 'run', exit: 'x', state: ['A'], event: 'run', when: {}, evidence: ['e'],
    effect: { returns: 'ok', sends: [] }, support: { shared: [['e']] } };
  const rule = { subject: '受理', form: 'rule', kind: 'implementation', scope: '登记', text: '受理返回', evidence: ['e'],
    detail: { applies_to: 'asset', controls: 'asset', branches: [branch] } };
  const baseline = mergeCandidates([candidateHistory([actor, rule])], []).added.map(row => ({ path: row.path, record: row.after }));
  const match = candidateHistory([actor, rule]);
  match.observations[0].lines = '9-9';
  const changes = mergeCandidates([match], baseline);
  const clause = changes.modified.find(row => row.after.type === 'BusinessRule').after.claims[0];
  assert.deepEqual(changes.conflicts, []);
  assert.equal(clause.evidence.length, 2);
  assert.deepEqual(clause.support.slots.returns, clause.evidence.map(ref => [ref]));
  assert.deepEqual(clause.support.slots.sends, clause.evidence.map(ref => [ref]));
  const differentVersion = mergeCandidates([candidateHistory([actor, rule], 'other-version')], baseline);
  assert.equal(differentVersion.conflicts[0].kind, 'support');
  assert.notDeepEqual(differentVersion.conflicts[0].before.evidence, differentVersion.conflicts[0].after.evidence);
  assert.ok(differentVersion.pending.some(text => text.includes('分项依据或版本')));
});

test('proof merging retains mixed declarations and does not qualify a bare citation on its own', () => {
  const actor = object('asset', '设备', identity('store'), 'e');
  const branch = { id: 'run', exit: 'x', state: ['A'], event: 'run', when: {}, evidence: ['e'],
    effect: { returns: 'ok', sends: [] } };
  const rule = branch => ({ subject: '受理', form: 'rule', kind: 'implementation', scope: '登记', text: '受理返回',
    evidence: ['e'], detail: { applies_to: 'asset', controls: 'asset', branches: [branch] } });
  const scoped = { ...branch, support: { shared: [['e']] } };
  const extra = { source: 'registry', version: 'v1', path: 'record', lines: '5-5', digest: 'v1', id: 'more' };
  const basis = row => mergeCandidates([candidateHistory([actor, rule(row)])], [])
    .added.map(change => ({ path: change.path, record: change.after }));
  const merge = (old, next) => {
    const history = candidateHistory([actor, rule(next)]);
    history.observations.push(extra);
    return mergeCandidates([history], basis(old));
  };
  const adopt = changes => {
    assert.deepEqual(changes.conflicts, []);
    const clause = changes.modified.find(row => row.after.type === 'BusinessRule').after.claims[0];
    assert.equal(clause.evidence.length, 2);
    assert.equal(validSupport(clause.support, ['returns', 'sends'], clause.evidence), true);
    return clause;
  };
  const mixedLegacy = adopt(merge(scoped, { ...branch, evidence: ['e', 'more'] }));
  assert.equal(mixedLegacy.support.slots.returns.length, 2);
  const mixedStated = adopt(merge(branch, { ...scoped, evidence: ['more'], support: { shared: [['more']] } }));
  assert.equal(mixedStated.support.slots.returns.length, 2);
  const asymmetric = adopt(merge(scoped, { ...scoped, evidence: ['e', 'more'],
    support: { shared: [['e']], slots: { returns: [['more']] } } }));
  assert.equal(asymmetric.support.slots.returns.length, 2);
  assert.ok(!asymmetric.support.slots.sends.some(group => group.length > 1));

  const uncertain = merge(scoped, { ...branch, evidence: ['more'] });
  assert.equal(uncertain.conflicts[0].kind, 'support');
  assert.deepEqual(uncertain.blocked.map(row => row.reason), ['conflict']);
  assert.notDeepEqual(uncertain.conflicts[0].before.evidence, uncertain.conflicts[0].after.evidence);
  const old = basis(scoped).find(row => row.record.type === 'BusinessRule').record;
  const expanded = merge(scoped, { ...scoped, depends_on: ['asset.precondition'] });
  assert.equal(expanded.conflicts[0].kind, 'support');
  assert.deepEqual(expanded.conflicts[0].after.depends_on, [old.controls + '.precondition']);
  const next = { ...scoped, replaces: old.claims[0].id, evidence: ['more'], support: { shared: [['more']] } };
  const replaced = merge(scoped, next);
  assert.deepEqual(replaced.conflicts, []);
  const clause = replaced.modified.find(row => row.id === old.id).after.claims[0];
  assert.equal(clause.evidence.length, 1);
  assert.notDeepEqual(clause.evidence, old.claims[0].evidence);

  const base = candidateHistory([actor, rule(scoped)]);
  base.observations.push(extra);
  const nextSubmission = next => ({ revision: 2, raw: JSON.stringify({ claims: [rule(next)] }) });
  const continued = next => revisions([...base.submissions, nextSubmission(next)]).current.claims.find(row => row.form === 'rule').detail;
  const safe = continued({ ...branch, evidence: ['e', 'more'] });
  assert.deepEqual(safe.branches[0].evidence, ['e', 'more']);
  assert.deepEqual(safe.unknown, []);
  const pending = continued({ ...branch, evidence: ['more'] });
  assert.deepEqual(pending.branches[0].support, scoped.support);
  assert.deepEqual(pending.unknown[0].evidence, ['e', 'more']);
});

test('same-ID replacements replace the evidence declaration and cannot revise an approval', () => {
  const actor = object('asset', '设备', identity('store'), 'e');
  const branch = { id: 'run', exit: 'x', event: 'run', state: ['A'], when: {}, evidence: ['e'],
    effect: { state: 'unchanged', returns: 'ok', sends: [] }, support: { shared: [['e']] } };
  const rule = branch => ({ subject: '受理', form: 'rule', kind: 'implementation', scope: '登记', text: '受理返回',
    evidence: ['e'], detail: { applies_to: 'asset', controls: 'asset', branches: [branch] } });
  const initial = mergeCandidates([candidateHistory([actor, rule(branch)])], []);
  const baseline = initial.added.map(row => ({ path: row.path, record: row.after }));
  const original = baseline.find(row => row.record.type === 'BusinessRule').record;
  const originalClause = original.claims[0];
  const renewed = { ...branch, replaces: originalClause.id, evidence: ['more'] };
  const next = { source: 'registry', version: 'v2', path: 'record', lines: '5-5', digest: 'v2', id: 'more' };
  const merge = (selected, support) => {
    const history = candidateHistory([actor, rule({ ...renewed, support })], 'v2');
    history.observations.push(next);
    return mergeCandidates([history], selected);
  };

  const bare = merge(baseline);
  const replaced = bare.modified.find(row => row.id === original.id).after.claims[0];
  assert.deepEqual(bare.conflicts, []);
  assert.equal(replaced.id, originalClause.id);
  assert.equal(replaced.evidence.length, 1);
  assert.notDeepEqual(replaced.evidence, originalClause.evidence);
  assert.equal(Object.hasOwn(replaced, 'support'), false);

  const explicit = merge(baseline, { shared: [['more']] });
  const grouped = explicit.modified.find(row => row.id === original.id).after.claims[0];
  assert.deepEqual(explicit.conflicts, []);
  assert.equal(grouped.id, originalClause.id);
  assert.deepEqual(grouped.evidence, replaced.evidence);
  assert.deepEqual(grouped.support.shared, [grouped.evidence]);


  const parallel = [5, 6].map(line => {
    const history = candidateHistory([actor, rule({ ...renewed, support: undefined })], 'v2', 'work-' + line);
    history.observations.push({ ...next, lines: line + '-' + line });
    return history;
  });
  for (const order of [parallel, [...parallel].reverse()]) {
    const contested = mergeCandidates(order, baseline);
    assert.equal(contested.conflicts[0]?.kind, 'support');
    assert.equal(contested.conflicts[0].id, originalClause.id);
    assert.notDeepEqual(contested.conflicts[0].before.evidence, contested.conflicts[0].after.evidence);
    assert.ok(contested.blocked.some(row => row.member === originalClause.id));
  }
  const duplicate = mergeCandidates([parallel[0], { ...parallel[1], observations: parallel[0].observations }], baseline);
  assert.deepEqual(duplicate.conflicts, []);

  const approved = structuredClone(baseline);
  const declared = approved.find(row => row.record.id === original.id).record;
  const clause = declared.claims[0];
  const from = '2026-01-01';
  clause.kind = 'requirement';
  clause.approval = { authority: 'decision.intake', scope: clause.scope, from };
  approved.push({ path: 'decision.md', record: { id: 'decision.intake', type: 'Decision', name: '受理批准',
    status: 'approved', authority: '受理主管', scope: clause.scope, from, slots: ['returns'], evidence: clause.evidence } });
  const at = '2026-04-01';
  const values = { event: branch.event, state: branch.state[0], use: clause.applies_to[0] };
  const outcomes = records => policy(records, { at, values }, 'approved').results[0]?.result.detail.outcomes;
  const approvedOutcome = outcomes(approved.map(row => row.record));
  assert.deepEqual(approvedOutcome?.map(row => [row.slot, row.value]), [['returns', 'ok']]);
  assert.deepEqual(approvedOutcome[0].evidence, clause.evidence);
  for (const support of [undefined, { shared: [['more']] }]) {
    const protectedChange = merge(approved, support);
    const after = protectedChange.modified.find(row => row.id === original.id)?.after ?? declared;
    assert.equal(protectedChange.conflicts[0].id, clause.id);
    assert.deepEqual(after.claims, declared.claims);
    assert.deepEqual(outcomes(approved.map(row => row.record.id === after.id ? after : row.record)), approvedOutcome);
  }
});
