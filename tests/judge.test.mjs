import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { packageWorkspace } from '../scripts/package-workspace.mjs';
import { packageAccess } from '../scripts/package-access.mjs';
import { probes, additional } from './fixtures/judgments.mjs';

const base = mkdtempSync(join(tmpdir(), 'kb-35-'));
after(() => rmSync(base, { recursive: true, force: true }));
const workspace = join(base, '工作 根');
const source = join(base, '授权 资料');
const access = join(base, '只读 根');
for (const root of [workspace, source, access]) mkdirSync(root);
for (const [zip, root] of [[packageWorkspace(join(base, 'w')), workspace], [packageAccess(join(base, 'a')), access]]) {
  execFileSync(join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', zip, '-C', root]);
}
function run(args, input, code = 0) {
  const command = [join(workspace, 'kb.cmd'), ...args, '--json'].map(value => '"' + value + '"').join(' ');
  const out = spawnSync(process.env.ComSpec, ['/d', '/s', '/c', '"' + command + '"'], {
    cwd: base, input: input && JSON.stringify(input), encoding: 'utf8', windowsVerbatimArguments: true, timeout: 45_000,
  });
  assert.ifError(out.error);
  assert.equal(out.status, code, out.stdout + out.stderr);
  return JSON.parse(out.stdout);
}
const subject = '按时交付';
const cutoff = '2026-04-30';
const context = { metric: '交付率', unit: '单', cutoff };
const definition = { metric: context.metric, unit: context.unit, from: '2026-04-01', until: '2026-05-01' };
const data = (item, bucket) => ({ ...context, item, bucket });
const records = [];
const write = (name, body, operations = ['rate'], kind = 'metric') => {
  writeFileSync(join(source, name), JSON.stringify({ subject, ...body }));
  if (!records.some(row => row.path === name)) records.push({ path: name, subject: body.subject ?? subject, operations, kind });
};
function register() {
  writeFileSync(join(workspace, 'kb.sources.json'), JSON.stringify({ format: 1, version: 'fixture',
    sources: [{ id: '指标', version: 'v1', paths: records.map(row => row.path), records }] }));
}
write('definition.json', { definition, rows: [] });
write('current.json', { rows: [data('a', 'count'), data('a', 'count'), data('b', 'miss')] });
write('other.json', { rows: [data('a', 'miss')] });
write('expired.json', { definition: { ...definition, until: cutoff }, rows: [] });
write('wrong-kind.json', { definition, rows: [] }, ['rate'], 'observation');
write('not-approved.json', { definition: { ...definition, status: 'approval_pending' }, rows: [] });
write('unmatched.json', { rows: [data('a', 'outside')] });
write('incomplete.json', { rows: [{ ...data('b', 'miss'), unit: undefined }] });
write('undated.json', { rows: [{ ...data('b', 'miss'), cutoff: undefined }] });
write('zero.json', { rows: [data('b', 'miss')] });
write('draft.json', { rows: [{ ...data('a', 'count'), status: 'approval_pending' }] });
write('examples.md', { rows: [data('a', 'count')] }, [], 'observation');
writeFileSync(join(source, 'examples.md'), '# 培训示例\n' + JSON.stringify({ subject, rows: [data('a', 'count')] }));
register();
run(['init', '--config-file', '-', '--apply'], { format: 1, sources: [{ id: '指标', root: '../授权 资料', kind: 'directory' }] });
const build = () => run(['build', '--source', '指标', '--goal-file', '-'], '实际交付率');
const read = (task, path) => run(['read', task.task, '--item', task.next.item, '--source', '指标', '--path', path]).evidence;

test('a recorded metric definition and actual rows are read back by the real CLI', () => {
  const task = build();
  const [definition, current, contradictory, expired, empty] = ['definition', 'current', 'other', 'expired', 'unmatched']
    .map(name => read(task, name + '.json'));
  const request = { goals: ['metric'], subject, inputs: { 'CQ-M5': { refs: [definition, current], context } } };
  const call = (input, code = 0) => run(['judge', task.task, '--item', task.next.item, '--file', '-'], input, code);
  const finding = (refs, values = context) => call({ ...request, inputs: { 'CQ-M5': { refs, context: values } } })
    .steps.find(row => row.id === 'CQ-M5').finding;
  const observed = finding([definition, current]);
  assert.equal(observed.detail.denominator, 2);
  assert.equal(observed.detail.numerator, 1);
  assert.equal(observed.detail.ratio, 0.5);
  assert.ok(observed.basis.some(row => row.locator.includes('current.json')));
  assert.ok(observed.basis.some(row => row.ref === definition && row.locator.includes('definition.json')));
  assert.equal(finding([definition, read(task, 'zero.json')]).detail.ratio, 0);
  for (const file of ['incomplete.json', 'undated.json', 'draft.json']) {
    const result = finding([definition, current, read(task, file)]);
    assert.equal(result.detail.ratio, undefined);
  }
  for (const file of ['wrong-kind.json', 'not-approved.json']) {
    assert.equal(finding([read(task, file), current]).detail.ratio, undefined);
  }
  const example = run(['read', task.task, '--item', task.next.item, '--source', '指标', '--path', 'examples.md', '--lines', '2-2']);
  assert.equal(finding([definition, example.evidence]).detail.ratio, undefined);
  assert.equal(finding([definition, current, contradictory]).signal, 'counting_conflict');
  assert.equal(finding([definition, empty]).signal, 'empty_denominator');
  for (const result of [finding([definition]), finding([current]), finding([expired, current]),
    finding([definition, current], { ...context, unit: '包裹' })]) {
    assert.equal(result.state, 'unknown');
    assert.equal(result.detail.ratio, undefined);
  }
  assert.equal(call({ ...request, inputs: { 'CQ-M5': { refs: [current], observations: [{ status: 'available' }] } } }, 2).result, 'invalid_arguments');
  assert.equal(call({ ...request, subject: '另一个作用点' }, 3).result, 'out_of_scope');
  const other = build();
  assert.equal(run(['judge', other.task, '--file', '-'], request, 3).result, 'out_of_scope');
  write('current.json', { rows: [data('a', 'miss')] });
  assert.equal(call(request, 4).result, 'stale_input');
  writeFileSync(join(workspace, 'kb.sources.json'), JSON.stringify({ format: 1, version: 'v2', sources: [] }));
  assert.equal(run(['resume', task.task], undefined, 3).result, 'out_of_scope');
  assert.equal(run(['build', '--source', '指标', '--goal-file', '-'], '新任务', 3).result, 'out_of_scope');
  register();
});

test('the two packages expose the same registry without the evaluation answers', async () => {
  const { goals, events } = run(['judge']);
  const task = build();
  const selected = run(['judge', task.task, '--file', '-'], { subject, goals, events });
  assert.equal(selected.steps.length, 90);
  assert.equal(new Set(selected.steps.map(row => row.id)).size, 90);
  assert.equal(selected.requirements.length, 8);
  assert.ok(selected.steps.every(row => row.finding.signal === 'unchecked'));
  assert.ok(selected.steps.some(row => row.reasons.length > 1));
  const files = [workspace, access].map(root => readFileSync(join(root, 'kit/rules/catalog.json'), 'utf8'));
  assert.equal(files[0], files[1]);
  assert.ok(!files[0].includes('"contrast"'));
  const { plan } = await import(pathToFileURL(join(access, 'kit/rules/plan.mjs')).href);
  assert.deepEqual(plan({ goals, events }).map(row => row.id), selected.steps.map(row => row.id));
});

test('opposing requirements trigger a referral only for a recorded dependency', () => {
  const rows = [
    { id: 'a', when: { channel: '柜' }, effect: '先核验' },
    { id: 'b', when: { channel: '柜' }, effect: '直接办理' },
  ];
  write('conflict.json', { rows }, ['resolve'], 'observation');
  write('dependent.json', { rows, obligations: [{ decision: '当前方案' }, { decision: '当前方案' }] }, ['resolve'], 'observation');
  write('priority.json', { rows: [...rows, { over: 'a', under: 'b', authority: '主管',
    when: { channel: '柜' }, from: '2026-03-01' }] }, ['resolve'], 'decision');
  write('proposal.json', { rows: [...rows, { over: 'a', under: 'b', authority: '主管',
    when: { channel: '柜' }, from: '2026-03-01', kind: 'proposal', status: 'approval_pending' }] }, ['resolve'], 'decision');
  register();
  const task = build();
  const check = (path, note) => {
    const ref = read(task, path);
    const input = { subject, goals: ['applicability'], events: ['changed_scope'], inputs: {
      'CQ-D4': { context: { values: { channel: '柜' }, at: cutoff }, refs: [ref],
        note: note && { text: '另核前提', refs: [ref + '#1'] } },
    } };
    const result = run(['judge', task.task, '--file', '-'], input);
    const step = result.steps.find(row => row.id === 'CQ-D4');
    return { result, step };
  };
  const ordinary = check('conflict.json', true);
  assert.equal(ordinary.step.finding.state, 'conflict');
  assert.deepEqual(ordinary.result.referrals, []);
  assert.equal(ordinary.step.annotation.kind, 'proposal');
  const dependent = check('dependent.json');
  assert.equal(dependent.step.follow.kind, 'investigate');
  read(task, 'examples.md');
  assert.equal(check('dependent.json').step.follow.kind, 'investigate');
  assert.notEqual(check('proposal.json').step.finding.signal, 'determined');
  const ordered = check('priority.json');
  assert.equal(ordered.step.finding.detail.effect, '先核验');
  assert.deepEqual(ordered.result.referrals, []);
  const all = run(['judge', task.task, '--file', '-'], { subject, goals: ['applicability'], inputs: {
    'CQ-D4': { context: { values: { channel: '柜' }, at: cutoff }, refs: [read(task, 'dependent.json')] },
  } });
  assert.equal(all.steps.find(row => row.id === 'CQ-D4').follow.kind, 'investigate');
});

test('permission checks include independently read denials and exclude unapproved records', () => {
  const context = { actor: '甲', action: '转发', item: '文档', purpose: '对外', audience: '客户', at: cutoff };
  const permission = { ...context, kind: 'allow', id: 'one', from: '2026-01-01' };
  write('allowed.json', { rows: [permission] }, ['permit'], 'decision');
  write('denied.json', { rows: [{ ...permission, kind: 'deny', id: 'two' }] }, ['permit'], 'decision');
  write('revoked.json', { subject: '撤回', rows: [{ ...permission, status: 'revoked' }] }, ['permit'], 'decision');
  write('pending.json', { subject: '待批', rows: [{ ...permission, status: 'approval_pending' }] }, ['permit'], 'decision');
  write('fresh.json', { subject: '已核', rows: [permission] }, ['permit'], 'decision');
  register();
  const task = build();
  const ref = read(task, 'allowed.json');
  const testPermit = (subject, refs) => run(['judge', task.task, '--file', '-'], {
    subject, events: ['new_audience'], inputs: { T9: { refs, context } },
  }).steps.find(step => step.id === 'T9').finding;
  assert.equal(testPermit(subject, [ref]).state, 'unknown');
  const denial = read(task, 'denied.json');
  assert.equal(testPermit(subject, [ref, denial]).state, 'denied');
  assert.equal(testPermit(subject, [ref]).state, 'denied');
  for (const [caseId, path] of [['撤回', 'revoked.json'], ['待批', 'pending.json']]) {
    assert.equal(testPermit(caseId, [read(task, path)]).state, 'unknown');
  }
  assert.equal(testPermit('已核', [read(task, 'fresh.json')]).signal, 'within_recorded_scope');
});

test('case states are observations and only relevant sources affect referrals', () => {
  const point = '当前个案';
  const rows = [
    { id: 'step', when: { case: '1', role: '经办', status: '等待复核' }, effect: '核对' },
    { kind: 'case_state', case: '1', status: '等待复核', observed: cutoff },
  ];
  write('case.json', { subject: point, rows }, ['resolve'], 'observation');
  write('catalog.json', { subject: '预约', rows: [{ id: 'entry', goal: '预约', status: '已提供', value: '现场取号' }] },
    ['choose'], 'observation');
  const opposed = { subject: '限定流程', rows: [
    { id: 'a', effect: '核对', when: {} }, { id: 'b', effect: '跳过', when: {} },
  ], obligations: [{ decision: '本次方案' }] };
  write('opposed.json', opposed, ['resolve'], 'observation');
  register();
  const task = build();
  const ref = read(task, 'case.json');
  const pointAt = at => run(['judge', task.task, '--file', '-'], {
    goals: ['operation'], subject: point, inputs: {
      'CQ-O2': { context: { at, values: { case: '1', role: '经办' } }, refs: [ref] },
    },
  }).steps.find(step => step.id === 'CQ-O2').finding;
  assert.equal(pointAt(cutoff).detail.effect, '核对');
  assert.notEqual(pointAt('2026-04-29').state, 'observed');
  const catalog = read(task, 'catalog.json');
  const choose = status => run(['judge', task.task, '--file', '-'], {
    goals: ['capability'], subject: '预约', inputs: {
      'CQ-A3': { context: { goal: '预约', status }, refs: [catalog] },
    },
  }).steps.find(step => step.id === 'CQ-A3').finding.signal;
  assert.equal(choose('已提供'), 'one_meaning');
  assert.equal(choose('计划'), 'not_found');
  const result = run(['judge', task.task, '--file', '-'], {
    goals: ['applicability'], subject: '限定流程', inputs: {
      'CQ-D4': { context: { values: {} }, refs: [read(task, 'opposed.json')] },
    },
  });
  assert.equal(result.referrals.length, 1);
});

test('cross-domain and additional checks use independent recorded source material', () => {
  const { goals, events } = run(['judge']);
  const cases = [...probes, ...additional];
  const goal = cases.map(([question]) => question).join('\n');
  const sources = cases.map(([question, id, context, rows], index) => {
    const path = 'case-' + index + '.json';
    const card = JSON.parse(readFileSync(join(workspace, 'kit/rules/catalog.json'), 'utf8'))[id];
    write(path, { subject: question, rows }, [card.check.op], 'decision');
    return { question, id, context, path };
  });
  register();
  const task = run(['build', '--source', '指标', '--goal-file', '-'], goal);
  const runCase = (source, refs) => run(['judge', task.task, '--file', '-'], {
    subject: source.question, goals, events, inputs: { [source.id]: { context: source.context, refs } },
  }).steps.find(row => row.id === source.id).finding;
  for (const [index, source] of sources.entries()) {
    const ref = read(task, source.path);
    const finding = runCase(source, [ref]);
    assert.equal(finding.signal, cases[index][4], source.question);
    if (finding.state !== 'denied') assert.ok(finding.basis.some(row => row.ref.startsWith(ref + '#')));
    else assert.deepEqual(finding.basis, []);
    assert.equal(runCase(source, []).signal, 'unchecked');
  }
});

test('device collection keeps common conditions, limits, suggestions and effective decisions distinct', async () => {
  const handbook = readFileSync('examples/office/inputs/handbook.md', 'utf8').split('\n').filter(line => line.startsWith('现行条款'));
  const memo = readFileSync('examples/office/inputs/memo.md', 'utf8').split('\n').find(line => line.includes('拟讨论'));
  const records = [
    { id: 'delivery', type: 'Capability', name: '设备交付', evidence: ['handbook'] },
    { id: 'handbook', type: 'Evidence', name: '设备交付办法', location: '条款 1–3', version: 'H1' },
    { id: 'memo', type: 'Evidence', name: '会议备忘', location: '第 3 行', version: 'D1' },
    { id: 'decision', type: 'Decision', name: '生效决定', scope: '交付', status: 'approved',
      authority: '管理方', from: '2026-01-01', evidence: ['handbook'] },
    { id: 'rules', type: 'BusinessRule', name: '交付条件', controls: 'delivery', applies_to: 'delivery',
      stateless: '发放前核实', approval: { authority: 'decision', scope: '交付', from: '2026-01-01' },
      claims: [
        { id: 'eligibility', kind: 'requirement', scope: '交付', text: handbook[0], effect: '核实资格',
          when: { way: ['窗口', '自助柜'] }, evidence: ['handbook'] },
        { id: 'paper', kind: 'requirement', scope: '交付', text: handbook[1], effect: '纸质签收',
          when: { way: '窗口' }, evidence: ['handbook'] },
        { id: 'offline', kind: 'requirement', scope: '交付', text: handbook[2], effect: '登记等待',
          when: { state: '离线', recorded: '是', role: '当班负责人' }, evidence: ['handbook'] },
        { id: 'proposal', kind: 'proposal', scope: '交付', text: memo, effect: '免核资格', evidence: ['memo'] },
      ], unknown: [{ id: 'issue', text: '未取出时怎样撤销', affects: ['offline'] }] },
  ];
  const root = join(base, '制度正文');
  mkdirSync(root);
  const request = { v: 'kb.consume/1', requestId: 'p', target: '共享', op: 'prepare', task: '领用',
    goal: '设备交付改为自助柜', values: { way: '自助柜' },
    scope: [{ use: 'self', state: '包含', owner: '管理方', reason: '本次新增', uses: ['delivery'] }],
    changes: [{ kind: '入口', item: '柜', from: '窗口', to: '自助柜', joins: ['self'] }] };
  function consume(snapshot, payload = request, binding = {}) {
    const files = records.map(row => {
      const path = row.id + '.md';
      const text = '---\n' + JSON.stringify(row) + '\n---\n';
      writeFileSync(join(root, path), text);
      return { path, sha256: createHash('sha256').update(text).digest('hex') };
    });
    writeFileSync(join(access, 'kb.targets.json'), JSON.stringify({ format: 1, targets: [
      { id: '共享', root, snapshot, files, tasks: [{ task: '领用', at: cutoff, ...binding }] },
    ] }));
    const out = spawnSync(process.env.ComSpec, ['/d', '/s', '/c', '""' + join(access, 'kb-access.cmd') + '""'],
      { cwd: base, input: JSON.stringify(payload), encoding: 'utf8', windowsVerbatimArguments: true, timeout: 30_000 });
    assert.equal(out.status, 0, out.stdout);
    return JSON.parse(out.stdout);
  }
  const clauses = snapshot => consume(snapshot).findings.filter(row => row.rule);
  const before = clauses('M1');
  assert.equal(before.find(row => row.rule.id === 'eligibility').applicability, '适用');
  assert.equal(before.find(row => row.rule.id === 'paper').applicability, '排除');
  assert.equal(before.find(row => row.rule.id === 'proposal').applicability, '待定');
  assert.equal(before.find(row => row.rule.id === 'offline').applicability, '待定');
  assert.deepEqual(before.find(row => row.rule.id === 'offline').rule.unknown, ['未取出时怎样撤销']);
  request.values = { way: '窗口' };
  const atCounter = clauses('M1');
  assert.equal(atCounter.find(row => row.rule.id === 'eligibility').applicability, '适用');
  assert.equal(atCounter.find(row => row.rule.id === 'paper').applicability, '适用');
  const offline = (recorded, role, snapshot = 'M1') => {
    request.values = { way: '自助柜', state: '离线', recorded, role };
    return clauses(snapshot).find(row => row.rule.id === 'offline');
  };
  assert.equal(offline('否', '当班负责人').applicability, '排除');
  const incomplete = offline('是', '当班负责人');
  assert.equal(incomplete.applicability, '待定');
  assert.ok(incomplete.missingKeys.includes('未取出时怎样撤销'));
  assert.deepEqual(incomplete.dispositions[0].authorized, []);
  const deliveryRules = records.at(-1);
  const unresolved = deliveryRules.unknown;
  delete deliveryRules.unknown;
  const confirmed = offline('是', '当班负责人', 'M1-resolved');
  deliveryRules.unknown = unresolved;
  assert.equal(confirmed.applicability, '适用');
  assert.ok(!confirmed.missingKeys.includes('未取出时怎样撤销'));
  const both = clauses('M1');
  assert.equal(both.find(row => row.rule.id === 'eligibility').applicability, '适用');
  assert.ok(offline('是').missingKeys.includes('role'));
  records.at(-1).claims[0].when.way = '窗口';
  records.at(-1).claims[0].text = handbook[0].replace('窗口和自助柜均', '窗口');
  const after = clauses('M2');
  assert.equal(after.find(row => row.rule.id === 'eligibility').applicability, '排除');
  assert.ok(!after.some(row => row.applicability === '适用' && row.rule.effect === '免核资格'));

  const [eligibility, , waiting] = records.at(-1).claims;
  request.values = { way: '自助柜', state: '离线', recorded: '是', role: '当班负责人' };
  eligibility.when.way = ['窗口', '自助柜'];
  eligibility.text = handbook[0];
  eligibility.effect = { returns: '继续核实' };
  waiting.effect = { returns: '登记等待' };
  const declared = clauses('M3').filter(row => [eligibility.id, waiting.id].includes(row.rule.id));
  assert.equal(declared.length, 2);
  for (const row of declared) {
    assert.equal(row.applicability, '待定');
    assert.deepEqual(row.dispositions[0].blocked, ['returns']);
  }
  const decision = records.find(row => row.id === 'decision');
  decision.status = 'proposal';
  const unsigned = clauses('M4').find(row => row.rule.id === 'eligibility');
  assert.equal(unsigned.applicability, '待定');
  assert.ok(unsigned.missingKeys.includes('批准依据'));
  decision.status = 'approved';
  decision.evidence = [];
  const unsupported = clauses('M5').find(row => row.rule.id === 'eligibility');
  assert.equal(unsupported.applicability, '待定');
  assert.ok(unsupported.missingKeys.includes('批准依据'));
  const proof = { id: 'ruling', type: 'Evidence', name: '交付处置登记', location: '第 1–2 条', version: 'H2' };
  records.push(proof);
  decision.evidence = [proof.id];
  records.find(row => row.id === 'rules').claims = ['等待复核', '直接发放'].map((effect, i) => ({
    id: 'disposition-' + i, kind: 'requirement', scope: '交付', text: effect, effect,
    when: { way: '自助柜' }, evidence: [proof.id],
  }));
  const snapshot = 'M6';
  const plan = consume(snapshot);
  assert.ok(plan.gaps.includes('文本条款的结果关系需复读'));
  const { policy } = await import(pathToFileURL(join(workspace, 'kit/knowledge/policy.mjs')).href);
  const [production] = policy(records, { at: cutoff, values: { ...request.values, use: 'delivery' } }, snapshot).results;
  assert.equal(production.overlap.signal, 'overlap_unresolved');
  assert.equal(production.result.signal, 'compatibility_unknown');
  assert.deepEqual(production.result.detail.outcomes, []);
  const alternatives = plan.findings.filter(row => row.rule);
  assert.equal(alternatives.length, 2);
  const rules = alternatives.map(row => row.rule);
  const registration = { knowledge: { target: request.target, snapshot }, scope: request.scope,
    changes: request.changes, rules, items: [] };
  const statements = rules.map(rule => ({ ref: rule.ref, disposition: 'use', reason: '按原文', purpose: 'requirement',
    result: rule.effect, effect: rule.effect, condition: { when: rule.when, premises: rule.premises, stateless: rule.stateless } }));
  const downstream = rules.map(rule => ({ id: rule.id, kind: 'test', relies_on: rule.ref,
    scope: rule.scope, assumes: rule.effect, purpose: '正式验收' }));
  const checked = consume(snapshot, { ...request, op: 'verify', stage: 'artifact', actual: {
    revision: '冲突稿', purpose: '正式验收', content: JSON.stringify({ ...registration, statements, downstream }),
  } }, { registration, acceptance: downstream.map(row => row.id), activation: [] }).check;
  assert.equal(checked.usable, false);
  for (const row of alternatives) {
    assert.equal(row.applicability, '适用');
    assert.deepEqual(row.dispositions[0].authorized, []);
    assert.deepEqual(row.dispositions[0].blocked, ['outcome']);
    assert.ok(checked.closed.some(item => item.where === 'rules/' + row.rule.id));
    assert.ok(checked.decided_downstream.some(item => item.where === row.rule.id));
  }
});
