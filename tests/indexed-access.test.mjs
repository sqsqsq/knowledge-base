import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';
import { packageWorkspace } from '../scripts/package-workspace.mjs';
import { buildWorkspace } from '../scripts/build.mjs';
import { packageAccess } from '../scripts/package-access.mjs';

const base = mkdtempSync(join(tmpdir(), 'kb-p4-'));
after(() => rmSync(base, { recursive: true, force: true }));
const [workspace, access, k, cwd, archive, hooks] =
  ['工作 根', '只读 根', '正式 K', '业务 目录', '归档', 'hooks'].map(name => join(base, name));
for (const folder of [workspace, access, k, cwd, archive, hooks]) mkdirSync(folder);
const system32 = join(process.env.SystemRoot, 'System32');
for (const [zip, dir] of [[packageWorkspace(join(archive, 'w')), workspace], [packageAccess(join(archive, 'a')), access]]) {
  execFileSync(join(system32, 'tar.exe'), ['-xf', zip, '-C', dir]);
}
const localEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
const gitIn = (directory, ...args) => execFileSync('git.exe', [
  '-c', 'core.hooksPath=' + hooks, '-c', 'core.autocrlf=false',
  '-c', 'user.name=Index Fixture', '-c', 'user.email=index@example.invalid', ...args,
], { cwd: directory, env: { ...localEnv, GIT_CONFIG_GLOBAL: 'NUL', GIT_CONFIG_NOSYSTEM: '1' }, encoding: 'utf8' }).trim();
const git = (...args) => gitIn(k, ...args);
git('init', '-q', '-b', 'main', '--template=' + hooks);
mkdirSync(join(k, 'kb', 'nested'), { recursive: true });
const ref = 'refs/heads/main';
const target = 'approved';
const audience = 'team';
const m = (id, name, type, fields = {}) => ({ id, name, type, evidence: [], ...fields });
const e = m('evidence.authorization', '授权依据', 'Evidence', { location: '渠道规范第 4 项' });
const hidden = m('evidence.private', '私有证明标题', 'Evidence', { location: '私有附件 secret-marker' });
const bind = m('capability.bind', '绑定支付卡', 'Capability', { aliases: ['绑卡'], evidence: [e.id] });
const save = m('scenario.save', '保存支付卡', 'Scenario', {
  links: [{ id: 'bind', rel: 'uses', to: bind.id, role: '保存时共用', scope: '保存', evidence: [e.id] }],
});
const open = m('scenario.open', '绑定后开通', 'Scenario', {
  links: [
    { id: 'bind', rel: 'uses', to: bind.id, role: '开通入口', scope: '开通', evidence: [e.id] },
    { id: 'proof', rel: 'uses', to: bind.id, role: '资质复核', scope: '开通', evidence: [e.id] },
  ],
});
const application = m('object.application', '开通申请', 'Object', { evidence: [e.id] });
const rule = m('rule.authorization', '提交开通的授权条件', 'BusinessRule', {
  controls: application.id, applies_to: open.id, format: 'kb.record/2',
  event: '提交开通', stage: '受理', time_basis: '业务日', zone: 'Asia/Shanghai', kind: 'requirement',
  scope: '开通', within: { always: true }, evidence: [e.id],
  claims: [
    { id: 'authorization', rev: 1, label: '授权条件', text: '高风险申请需复核授权。', scope: '开通', kind: 'requirement',
      within: { risk: '高' }, when: { always: true }, valid: { from: '2026-01-01', until: '2028-01-01' },
      state: ['待受理'], effect: { outcome: '复核授权' }, evidence: [e.id],
      approval: { authority: 'decision.authorization', scope: '开通', from: '2026-01-01' } },
    { id: 'exception', rev: 2, label: '复核例外', text: '符合复用条件时可沿用既有授权。', scope: '开通', kind: 'implementation',
      within: { reusable: true }, when: { always: true }, state: ['待受理'], effect: { outcome: '沿用授权' }, evidence: [e.id], depends_on: ['authorization'] },
    { id: 'other', label: '后台安排', text: '私有附件 secret-marker', scope: '开通', kind: 'implementation',
      within: { risk: '低' }, when: { always: true }, state: ['待受理'], effect: { outcome: '私下核实' }, evidence: [hidden.id] },
  ],
});
const decision = m('decision.authorization', '授权规范批准', 'Decision', {
  status: 'approved', authority: '业务负责人', scope: '开通', from: '2026-01-01',
  applies_to: open.id, authorizes: ['rule.authorization/authorization@1'], slots: ['outcome'], evidence: [e.id],
});
const priority = m('decision.priority', '高风险授权优先', 'Decision', {
  status: 'approved', authority: '业务负责人', scope: '开通', from: '2026-01-01',
  applies_to: open.id, over: 'rule.authorization/authorization@1', under: ['rule.authorization/exception@2'],
  when: { risk: '高' }, slots: ['outcome'], evidence: [e.id],
});
function record(row, folder = 'kb', root = k) {
  writeFileSync(join(root, folder, row.id + '.md'), '---\n' + JSON.stringify(row) + '\n---\n');
}
function commit(message) {
  git('add', '--', 'kb');
  git('commit', '-qm', message);
  return git('rev-parse', 'HEAD');
}
for (const row of [e, hidden, bind, save, open, application, decision, priority]) record(row);
record(rule, 'kb/nested');
const sha = commit('accepted knowledge');
const cmd = (path, body, code, offline = false, args = [], runtime = {}) => {
  const env = { ...localEnv, KB_NODE_EXE: process.execPath, TEMP: base, TMP: base, ...runtime };
  if (offline) {
    for (const key of Object.keys(env)) if (/^path$/i.test(key) || key === 'KB_GIT_EXE') delete env[key];
    env.PATH = system32;
  }
  const command = [path, ...args].map(value => '"' + value + '"').join(' ');
  const result = spawnSync(process.env.ComSpec, ['/d', '/s', '/c', '"' + command + '"'],
    { cwd, env, input: JSON.stringify(body), encoding: 'utf8', windowsVerbatimArguments: true, timeout: 120_000 });
  assert.ifError(result.error);
  assert.equal(result.status, code, result.stdout + result.stderr);
  return JSON.parse(result.stdout);
};
const indexCmd = join(workspace, 'kit', 'cli', 'kb-index.cmd');
const readCmd = join(access, 'kb-access.cmd');
const build = (name, options = {}) => cmd(indexCmd, { root: k, ref, target, audience,
  output: join(base, name + '.sqlite'), ...options }, 0);
const run = (op, params, code = 0) => cmd(readCmd,
  { providerV: 2, requestId: op + '-query', target, op, ...params }, code, true);
const cursorKey = randomBytes(32).toString('hex');
function use(active, snapshots = [active], permissions = {}, installation = access) {
  writeFileSync(join(installation, 'kb.reading.json'), JSON.stringify({ format: 2, cursorKey, targets: [{
    id: target, audience, current: active.snapshot,
    snapshots: snapshots.map(item => ({ snapshot: item.snapshot, path: item.output, knownAt: item.knownAt })), ...permissions,
  }] }));
}

test('the installed read-only launcher loads SQLite only for a local index', t => {
  const targets = join(access, 'kb.targets.json');
  const reading = join(access, 'kb.reading.json');
  t.after(() => {
    rmSync(targets, { force: true });
    rmSync(reading, { force: true });
  });
  const files = [bind, e].map(row => {
    const path = 'kb/' + row.id + '.md';
    return { path, sha256: createHash('sha256').update(readFileSync(join(k, path))).digest('hex') };
  });
  writeFileSync(targets, JSON.stringify({ format: 1, targets: [{ id: 'sealed-files', root: k,
    snapshot: 'files-1', files }] }));

  const withoutSqlite = (request, code) => cmd(readCmd, request, code, true, [], { NODE_OPTIONS: '--no-experimental-sqlite' });
  const legacy = { v: 1, requestId: 'legacy-file', target: 'sealed-files' };
  const list = withoutSqlite({ ...legacy, op: 'list' }, 0);
  assert.equal(list.status, 'ok');
  assert.equal(list.snapshot, 'files-1');
  assert.ok(list.items.some(item => item.object === bind.id));
  const openIndex = { providerV: 2, requestId: 'local-index', target, op: 'open', purpose: '核对开通条件' };
  assert.equal(withoutSqlite(openIndex, 5).status, 'unsupported');

  const sealed = build('cold-start');
  use(sealed);
  const contextRequest = { ...legacy, op: 'context', question: bind.name };
  const context = withoutSqlite(contextRequest, 0);
  assert.deepEqual(context, cmd(readCmd, contextRequest, 0, true));
  assert.equal(context.snapshot, list.snapshot);
  assert.ok(context.items.some(item => item.content?.includes(bind.name)));
  const result = withoutSqlite(openIndex, 5);
  assert.deepEqual(result, { providerV: 2, requestId: openIndex.requestId, target, op: 'open', status: 'unavailable',
    snapshot: null, items: [], coverage: { scope: 'request', state: 'unknown' }, gaps: [] });
  const prepare = withoutSqlite({ v: 'kb.consume/2', requestId: 'consume-index', target, op: 'prepare',
    goal: '核对开通条件', scope: [], changes: [] }, 5);
  assert.equal(prepare.status, 'unavailable');
  assert.equal(prepare.snapshot, null);
  assert.deepEqual(prepare.findings, []);
  assert.equal(run('open', { purpose: openIndex.purpose }).snapshot, sealed.snapshot);
});

test('both installed roles carry an indexed investigation through input, artifact, and receipt', async t => {
  const source = join(base, '套件 K');
  mkdirSync(join(source, 'kb'), { recursive: true });
  const localGit = (...args) => git('-C', source, ...args);
  localGit('init', '-q', '-b', 'main', '--template=' + hooks);
  const keep = row => record(row, 'kb', source);
  const seal = name => {
    localGit('add', '--', 'kb');
    localGit('commit', '-qm', name);
    return build(name, { root: source });
  };
  const dedicated = m('evidence.review', '通知规程原件', 'Evidence', { location: '通知规程第 2 项' });
  const records = (id, title, controls, applies_to, slot, result, evidence, when) => {
    const grant = m('decision.' + id, title + '审批', 'Decision', { status: 'approved', authority: '登记责任人',
      scope: '预计处理', from: '2026-01-01', until: '2028-01-01', evidence: [evidence], applies_to,
      authorizes: ['rule.' + id + '/result@1'], slots: [slot] });
    const rule = m('rule.' + id, title, 'BusinessRule', {
      format: 'kb.record/2', controls, applies_to, scope: grant.scope, evidence: [evidence],
      event: '提交请求', stage: '受理', time_basis: '业务日', zone: 'Asia/Shanghai',
      stateless: '输入有明确用途',
      claims: [{ id: 'result', rev: 1, kind: 'requirement', label: title, text: title, scope: grant.scope,
        when, effect: { [slot]: result }, evidence: [evidence], valid: { from: grant.from, until: grant.until },
        approval: { authority: grant.id, scope: grant.scope, from: grant.from } }],
    });
    return [rule, grant];
  };
  const [common, commonGrant] = records('eligibility', '核验证件', application.id, bind.id, 'eligibility',
    '已核验', e.id, { always: true });
  common.event = '完成登记';
  common.premises = [{ id: 'valid', text: '凭证当日有效', evidence: [e.id] }];
  common.claims[0].premises = ['valid'];
  const [special, specialGrant] = records('notice', '安排通知', application.id, [open.id], 'notice',
    '延后通知', dedicated.id, { channel: '人工' });
  const originalRows = [e, dedicated, bind, save, open, application, common, commonGrant, special, specialGrant];
  originalRows.forEach(keep);
  const initial = seal('suite-initial');
  keep(m('object.unrelated', '独立登记', 'Object'));
  const equivalent = seal('suite-equivalent');
  keep({ ...special, claims: [{ ...special.claims[0], effect: { notice: '立即通知' } }] });
  const latest = seal('suite-latest');
  writeFileSync(join(source, 'kb', dedicated.id + '.md'), '---\n' + JSON.stringify(dedicated) + '\n---\n核实后的通知规程正文');
  const changedProof = seal('suite-revised-proof');
  const [uncertain, uncertainGrant] = records('confirmation', '补发确认', application.id, [open.id], 'ack',
    '已确认', dedicated.id, { channel: '人工' });
  uncertain.unknown = [{ id: 'pending', text: '补发路径待核实', affects: ['result'], evidence: [dedicated.id] }];
  [uncertain, uncertainGrant].forEach(keep);
  const knownUnknown = seal('suite-known-unknown');
  const versions = [initial, equivalent, latest, changedProof, knownUnknown];
  const request = { v: 'kb.consume/2', requestId: 'natural-start', target, op: 'prepare',
    goal: '新增一种绑卡方式', scope: [], changes: [] };
  const offlineK = source + '（断开）';
  const offlineWorkspace = workspace + '（断开）';
  const workspaceArgs = ['ask', '--request-file', '-'];
  const locations = { input: '实际模型输入第 5 行', artifact: '设计稿第 8 段', receive: '下游实收第 3 段' };
  const contenders = [common.id, special.id].sort();
  const ruleId = row => row.ref.split('/')[1];
  renameSync(source, offlineK);
  try {
    for (const root of [access, workspace]) {
      use(initial, versions, {}, root);
      const accessRole = root === access;
      if (accessRole) renameSync(workspace, offlineWorkspace);
      try {
        const launcher = accessRole ? readCmd : join(root, 'kb.cmd');
        const args = accessRole ? [] : workspaceArgs;
        const cli = payload => cmd(launcher, payload, 0, true, args);
        const oneShot = cli(request);
        assert.equal(oneShot.snapshot, initial.snapshot);
        assert.deepEqual(oneShot.registration.scope.map(row => row.use).sort(), [open.id, save.id].sort());
        assert.deepEqual(oneShot.registration.rules.map(ruleId).sort(), contenders);
        assert.equal(oneShot.investigation.checkpoint, undefined);
        assert.equal(oneShot.registration.rules.find(row => ruleId(row) === common.id).context.premises[0].text, '凭证当日有效');

        const { assemble: assembleAccess, installationV2, negotiate, capabilities } =
          await import(pathToFileURL(join(root, 'kit/api/access.mjs')).href);
        const { condition } = await import(pathToFileURL(join(root, 'kit/knowledge/model/semantics.mjs')).href);
        assert.ok(capabilities.providerV2Ops.includes('diff'));
        assert.equal(negotiate({ providerV: 2, consume: request.v }).status, 'ok');
        assert.equal(negotiate({ providerV: 1, consume: 'kb.consume/1' }).status, 'ok');
        const provider = () => assert.fail('The v1 transport ran for v2 consumption');
        const reads = [];
        const installed = installationV2(root);
        const providerV2 = line => {
          reads.push(line);
          return installed(line);
        };
        const newTask = () => ({ task: 'suite-task', at: '2026-03-01', canAsk: true,
          changes: [{ kind: '入口', item: '人工方式', from: '未提供', to: '新增人工方式' }] });
        let task = newTask();
        provider.binding = (id, taskId) => id === target && taskId === task.task ? task : undefined;
        let invoke;
        if (accessRole) invoke = assembleAccess(provider, providerV2);
        else {
          const { assemble: assembleWorkspace } = await import(pathToFileURL(join(root, 'kit/api/workspace.mjs')).href);
          const assembled = assembleWorkspace(root, { version: 'test-suite', provider, providerV2 });
          invoke = payload => assembled(workspaceArgs, JSON.stringify(payload));
        }
        const runSuite = extra => invoke({ ...request, task: task.task, ...extra });
        const first = runSuite();
        const question = first.investigation.next.find(row => row.kind === 'question');
        assert.ok(question);
        assert.ok(question.reason.includes(save.name) && question.reason.includes(open.name), question.reason);
        assert.ok(!question.reason.includes(save.id) && !question.reason.includes(open.id), question.reason);
        assert.deepEqual(reads.find(line => line.op === 'search').question, request.goal);
        assert.ok(reads.some(line => line.op === 'neighbors' && line.relation === 'applies_to' && line.roots.includes(open.id)));
        task = { ...task, checkpoint: first.investigation.checkpoint,
          replies: [{ ...question.step, action: question.id, kind: 'displayed', value: '实际已展示' }] };
        const displayed = runSuite();
        assert.equal(displayed.investigation.receipts[0].state, 'accepted');
        assert.ok(!displayed.investigation.next.some(row => row.kind === 'question'));
        const select = (prior, included) => {
          const scope = prior.map(row => ({ ...row, state: included.includes(row.use) ? '包含' : '不包含',
            reason: '实际选择已登记', decision: 'choice-' + row.use + '-' + included.length }));
          const approvals = scope.map(row => ({ id: row.decision, item: row.use, authority: '原应用确认人',
            choice: row.state, scope: row.use, from: '2026-01-01', kind: 'approved' }));
          task = { ...task, scope, decisions: [...task.decisions ?? [], ...approvals] };
        };
        select(first.registration.scope, [save.id, open.id]);
        task = { ...task, checkpoint: displayed.investigation.checkpoint,
          replies: [{ ...question.step, action: question.id, kind: 'choice', value: '两种用途均采用' }] };
        const selected = runSuite();
        assert.equal(selected.investigation.receipts[0].state, 'accepted');
        const { rules: _, ...registered } = selected.registration;
        task = { ...task, replies: [], checkpoint: undefined, registration: selected.registration };
        const statementsFor = planned => planned.registration.rules.flatMap(row =>
          planned.findings.find(item => item.rule?.ref === row.ref).uses.map(usage => ({
          id: ruleId(row) + '/' + usage, use: usage, ref: row.ref, where: '设计稿/' + ruleId(row) + '/' + usage,
          purpose: 'requirement', conditions: condition({ ...row, use: row.applies_to }), modality: row.modality,
          premises: row.context?.premises.map(item => item.ref), disposition: 'use', reason: '录入已核结果',
          results: Object.entries(row.effect).map(([slot, value]) => ({ slot, value, basis: [row.ref] })),
        })));
        const statements = statementsFor(selected);
        assert.equal(statements.length, 3);
        const actual = (stage, lines, artifactScope = registered.scope, original = registered) => {
          const { rules: _, ...contentRegistration } = original;
          const content = JSON.stringify({ ...contentRegistration, scope: artifactScope, statements: lines });
          const revision = stage + '-observed';
          task = { ...task, actuals: [{ stage, revision, where: locations[stage],
            digest: createHash('sha256').update(content).digest('hex') }] };
          return runSuite({ op: stage === 'receive' ? 'receive' : 'verify',
            ...stage === 'receive' ? {} : { stage }, values: { channel: '人工' },
            actual: { revision, purpose: 'requirement', content } });
        };
        for (const stage of Object.keys(locations)) {
          const complete = actual(stage, statements);
          assert.equal(complete.check.usable, true, JSON.stringify(complete.check));
          for (const id of [common.id, special.id]) {
            const omitted = actual(stage, statements.filter(row => !row.id.startsWith(id)));
            assert.equal(omitted.check.usable, false);
            assert.equal(omitted.check.observed.where, locations[stage]);
            assert.ok(omitted.check.lost.some(row => row.where.includes(id)));
          }
        }
        const wrong = statements.map(row => row.id === special.id + '/' + open.id ?
          { ...row, results: [{ ...row.results[0], value: '错误结果' }] } : row);
        const checked = actual('artifact', wrong);
        assert.ok(checked.check.purposes.some(row => row.where === wrong.find(item => item.id.startsWith(special.id)).where &&
          row.slot === 'notice' && row.state === 'contrary'));
        select(registered.scope, [save.id]);
        const narrowed = actual('artifact', statements.filter(row => row.use === save.id), task.scope);
        assert.equal(narrowed.check.usable, true, JSON.stringify(narrowed.check));
        const missedCommon = actual('artifact', [], task.scope);
        assert.ok(missedCommon.check.lost.some(row => row.where.includes(common.id)));
        select(registered.scope, [save.id, open.id]);

        use(latest, versions, {}, root);
        reads.length = 0;
        const received = actual('receive', statements);
        assert.equal(received.snapshot, latest.snapshot);
        assert.equal(received.check.usable, false);
        assert.ok(received.check.reopen.some(row => row.where.includes(special.id)));
        assert.ok(received.check.changed.some(row => row.where === statements.find(item => item.id.startsWith(special.id)).where));
        assert.ok(reads.some(line => line.op === 'open' && line.requestedSnapshot === initial.snapshot));
        assert.ok([initial, latest].every(index => reads.some(line => line.op === 'rulesFor' && line.snapshot === index.snapshot)));

        use(initial, versions, { withdrawn: [dedicated.id] }, root);
        const limited = actual('artifact', statements.filter(row => !row.id.startsWith(special.id)));
        assert.equal(limited.status, 'partial');
        assert.equal(limited.check.usable, false);
        assert.deepEqual(limited.registration.rules.map(ruleId), [common.id]);
        assert.equal(cmd(launcher, { ...request, target: 'ungranted' }, 3, true, args).findings.length, 0);
        assert.equal(runSuite({ task: 'unbound' }).status, 'denied');

        const packageRole = accessRole ? 'access' : 'workspace';
        const questionIn = result => result.investigation.next.find(row => row.kind === 'question');
        const ruleChanges = result => result.investigation.reopened.map(row => row.id).filter(id => id.startsWith('rule.'));
        await t.test(packageRole + ' progresses within a stable authorized subset', () => {
          task = newTask();
          const policy = { allowed: originalRows.map(row => row.id) };
          use(initial, versions, policy, root);
          const prepared = runSuite();
          assert.equal(prepared.status, 'partial');
          const intent = questionIn(prepared);
          assert.ok(intent, 'authorized visible uses should prompt a question');
          task = { ...task, checkpoint: prepared.investigation.checkpoint,
            replies: [{ ...intent.step, action: intent.id, kind: 'displayed', value: '实际展示' }] };
          const shown = runSuite();
          assert.equal(shown.investigation.receipts[0].state, 'accepted');
          assert.equal(questionIn(shown), undefined);
          task = { ...task, checkpoint: shown.investigation.checkpoint, replies: [] };
          use(latest, versions, policy, root);
          const advanced = runSuite();
          assert.deepEqual(ruleChanges(advanced), [special.id + '/result']);
          assert.deepEqual(advanced.investigation.removed, []);
          assert.ok(questionIn(advanced));
          assert.ok(advanced.gaps.includes('仅覆盖本次授权的读取范围'));
        });

        await t.test(packageRole + ' distinguishes equivalent commits, changed rules, and changed evidence', () => {
          task = newTask();
          use(initial, versions, {}, root);
          task.checkpoint = runSuite().investigation.checkpoint;
          for (const [index, expected] of [[equivalent, []], [latest, [special.id + '/result']], [changedProof, [special.id + '/result']]]) {
            use(index, versions, {}, root);
            const advanced = runSuite();
            assert.deepEqual(ruleChanges(advanced), expected, index.snapshot);
            task.checkpoint = advanced.investigation.checkpoint;
          }
        });

        await t.test(packageRole + ' reports a declared unknown on its clause while keeping retrieval complete', () => {
          task = newTask();
          use(knownUnknown, versions, {}, root);
          const initialUse = runSuite();
          const clauses = invoke({ providerV: 2, requestId: 'known-unknown', target, op: 'rulesFor',
            snapshot: knownUnknown.snapshot, controls: application.id, event: special.event, stage: special.stage, uses: [open.id] });
          assert.equal(clauses.coverage.state, 'complete');
          const unknownClause = clauses.items.find(item => item.member.id.startsWith(uncertain.id));
          assert.ok(unknownClause.rule.limitations.includes('补发路径待核实'));
          assert.equal(unknownClause.context.unknown[0].text, '补发路径待核实');
          const readBack = invoke({ providerV: 2, requestId: 'known-unknown-clause', target, op: 'fetch',
            snapshot: knownUnknown.snapshot, refs: [unknownClause.member.ref], projection: 'clause' });
          assert.equal(readBack.coverage.state, 'complete');
          assert.ok(questionIn(initialUse));
          select(initialUse.registration.scope, [save.id, open.id]);
          const usingBoth = runSuite();
          task = { ...task, registration: usingBoth.registration };
          const full = statementsFor(usingBoth);
          const unchecked = actual('artifact', full, task.scope, usingBoth.registration);
          assert.equal(unchecked.check.usable, false);
          assert.ok(unchecked.check.purposes.some(row => row.id.startsWith(uncertain.id) && row.state === 'limited'));
          assert.ok(unchecked.check.purposes.some(row => row.id.startsWith(special.id) && row.state === 'supported'));
          select(usingBoth.registration.scope, [save.id]);
          const savings = actual('artifact', full.filter(row => row.use === save.id), task.scope, usingBoth.registration);
          assert.equal(savings.check.usable, true, JSON.stringify(savings.check));
        });
      } finally {
        if (accessRole) renameSync(offlineWorkspace, workspace);
      }
    }
  } finally {
    renameSync(offlineK, source);
  }
});

test('a workspace build beneath an ES module package seals K for an outside reader', () => {
  const project = join(base, 'ESM 工程');
  const devWorkspace = join(project, 'dist', 'workspace');
  mkdirSync(project);
  writeFileSync(join(project, 'package.json'), JSON.stringify({ type: 'module' }));
  buildWorkspace(devWorkspace);
  const built = cmd(join(devWorkspace, 'kit', 'cli', 'kb-index.cmd'), { root: k, ref, target, audience,
    output: join(base, 'esm.sqlite') }, 0);
  assert.equal(built.revision, sha);
  use(built);
  const output = run('resolve', { snapshot: built.snapshot, refs: [bind.id] });
  assert.equal(output.items[0].id, bind.id);
});

test('actual sealed K index serves point reads from an independent read-only installation', async () => {
  const archive = build('formal');
  assert.equal(archive.revision, sha);
  use(archive);
  assert.ok(!readdirSync(access, { recursive: true }).map(path => path.replaceAll('\\', '/')).some(path =>
    /(?:^\.agents|^kb\.workspace|kit\/adapters\/index\/build|kit\/adapters\/records\/build|publication\/ledger)/.test(path)));
  const root = renameSource();
  const unavailableWorkspace = workspace + '（断开）';
  renameSync(workspace, unavailableWorkspace);
  try {
    const opened = run('open', { purpose: '新增一种绑卡方式' });
    const { snapshot } = opened;
    assert.equal(snapshot, archive.snapshot);
    assert.ok(opened.items[0].capabilities.includes('rulesFor'));

    const clue = run('search', { snapshot, question: '新增一种绑卡方式' });
    assert.ok(clue.items.some(item => item.id === bind.id));
    const names = run('resolve', { snapshot, names: ['绑卡'] });
    assert.equal(names.items[0].reason, 'alias');
    const neighbors = { snapshot, roots: [names.items[0].id], relation: 'uses', direction: 'in', pageSize: 1 };
    let page = run('neighbors', neighbors);
    const reasons = [...page.items];
    assert.equal(page.coverage.state, 'more');
    assert.equal(run('neighbors', { ...neighbors, direction: 'out', cursor: page.nextCursor }, 4).status, 'version_mismatch');
    while (page.nextCursor) {
      page = run('neighbors', { ...neighbors, cursor: page.nextCursor });
      reasons.push(...page.items);
    }
    assert.equal(page.coverage.state, 'complete');
    assert.deepEqual([...new Set(reasons.map(edge => edge.from))].sort(), [open.id, save.id].sort());
    assert.equal(reasons.filter(edge => edge.from === open.id).length, 2);
    assert.equal(run('neighbors', { ...neighbors, roots: [bind.id], relation: 'unregistered' }).status, 'no_match');
    const scope = run('neighbors', { snapshot, roots: [open.id], relation: 'applies_to', direction: 'in' });
    const objects = run('resolve', { snapshot, refs: scope.items.map(item => item.from) });
    const { controls, event, stage } = objects.items.find(item => item.id === rule.id).point;
    const plan = { snapshot, controls, event, stage, uses: [open.id] };
    const rules = run('rulesFor', plan);
    assert.deepEqual(rules.items.map(item => item.clause.id).sort(), ['authorization', 'exception', 'other']);
    const authorization = rules.items.find(item => item.clause.id === 'authorization');
    assert.equal(authorization.rule.effective.authority, decision.id);
    assert.equal(authorization.priorities.find(item => item.id === priority.id).verified, true);
    assert.deepEqual(authorization.rule.within, { all: [{ always: true }, { risk: '高' }] });
    const data = run('fetch', { snapshot, refs: authorization.evidence, projection: 'evidence' });
    assert.equal(data.items[0].member.revision, sha);
    assert.equal(data.items[0].record.location, e.location);
    assert.equal(run('fetch', { snapshot, refs: [authorization.member.ref.replace(sha, 'f'.repeat(40))],
      projection: 'clause' }, 4).status, 'version_mismatch');
    assert.equal(run('open', { purpose: '原版本', requestedSnapshot: 'unknown' }, 4).status, 'version_mismatch');
    assert.equal(run('open', { purpose: '受管绑定', audience: 'guest' }, 2).status, 'invalid_request');
    assert.equal(cmd(readCmd, { providerV: 2, requestId: 'other', target: 'no granted target', op: 'open',
      purpose: '查询' }, 3, true).status, 'denied');

    const api = await import(pathToFileURL(join(access, 'kit/api/access.mjs')).href);
    const bound = api.installationV2(access);
    const client = api.readerV2(bound);
    const boundRequest = { providerV: 2, requestId: 'direct', target, op: 'resolve', snapshot, refs: [bind.id] };
    assert.deepEqual(client(boundRequest).items.map(item => item.id), [bind.id]);
    assert.equal(api.readerV2(query => ({ ...bound(query), snapshot: 'other' }))(boundRequest).status, 'version_mismatch');
    assert.equal(api.assemble(() => assert.fail('the v1 provider must not run'))(boundRequest).status, 'unsupported');

    use(archive, [archive], { withdrawn: [open.id + '/proof'] });
    const links = run('neighbors', { ...neighbors, pageSize: 7 });
    assert.equal(links.items.length, 2);
    assert.equal(links.items.filter(item => item.from === open.id).length, 1);
    assert.ok(!JSON.stringify(links).includes('资质复核'));
    use(archive);
    const initial = run('neighbors', neighbors);
    use(archive, [archive], { principal: { tenant: 'trusted-tenant', reader: 'trusted-reader' } });
    assert.equal(run('neighbors', { ...neighbors, cursor: initial.nextCursor }, 4).status, 'version_mismatch');
    use(archive, [archive], { withdrawn: [hidden.id, open.id] });
    assert.equal(run('neighbors', { ...neighbors, cursor: initial.nextCursor }, 4).status, 'version_mismatch');
    const cut = run('neighbors', neighbors);
    assert.deepEqual(cut.items.map(edge => edge.from), [save.id]);
    assert.equal(cut.coverage.state, 'limited');
    assert.ok(!JSON.stringify(cut).includes(open.id));
    use(archive, [archive], { withdrawn: [hidden.id, priority.id] });
    const partial = run('rulesFor', plan);
    assert.equal(partial.items.find(item => item.clause.id === 'authorization').priorities.length, 0);
    assert.ok(!JSON.stringify(partial).includes('secret-marker'));
    assert.equal(partial.coverage.state, 'limited');
    const forbidden = run('search', { snapshot, question: 'secret-marker' });
    assert.deepEqual(forbidden.items, []);
  } finally {
    renameSync(root, k);
    renameSync(unavailableWorkspace, workspace);
  }
});
function renameSource() {
  const removed = k + '（断开）';
  renameSync(k, removed);
  return removed;
}

test('a separately sealed audience projection neither contains the unapproved page nor its body', () => {
  const archive = build('scoped', { allowed: [e.id, bind.id, open.id, save.id, application.id, decision.id, rule.id, priority.id] });
  use(archive);
  const result = run('rulesFor', { snapshot: archive.snapshot, controls: application.id, event: rule.event, stage: rule.stage });
  assert.equal(result.status, 'partial');
  assert.deepEqual(result.items.map(item => item.clause.id).sort(), ['authorization', 'exception']);
  const evidence = run('fetch', { snapshot: archive.snapshot, refs: [hidden.id], projection: 'evidence' });
  assert.deepEqual(evidence.items, []);
  const db = new DatabaseSync(archive.output, { readOnly: true });
  try {
    assert.equal(db.prepare('SELECT 1 FROM members WHERE id = ?').get(hidden.id), undefined);
  } finally {
    db.close();
  }
  assert.ok(!readFileSync(archive.output).includes(Buffer.from('secret-marker')));
});


test('incremental sealed index is equivalent to a clean build and preserves authorized history', async t => {
  const before = build('increment-before');
  const next = structuredClone(rule);
  next.claims[0].effect.outcome = '重新授权';
  next.claims[0].text = '高风险申请需重新授权。';
  record(next, 'kb/nested');
  renameSync(join(k, 'kb', bind.id + '.md'), join(k, 'kb/nested', bind.id + '.md'));
  rmSync(join(k, 'kb', save.id + '.md'));
  const audit = m('scenario.audit', '授权复核入口', 'Scenario', {
    links: [{ id: 'bind', rel: 'uses', to: bind.id, role: '新增复核', scope: '开通', evidence: [e.id] }],
  });
  record(audit);
  const revision = commit('accepted change');
  const incremental = build('incremental', { previous: before.output });
  const rebuilt = build('rebuilt');
  assert.equal(incremental.revision, revision);
  assert.equal(incremental.reused, before.records - 3);
  assert.equal(rebuilt.reused, 0);
  assert.ok(incremental.blobBytes < rebuilt.blobBytes);
  assert.equal(incremental.projection.mode, 'incremental');
  assert.equal(rebuilt.projection.mode, 'full');
  assert.ok(incremental.projection.recomputed < rebuilt.projection.recomputed);
  assert.ok(incremental.projection.copiedBytes > 0);
  assert.deepEqual(incremental.changes, { previous: before.snapshot, paths: 5, addedPaths: 2, removedPaths: 2,
    added: 1, removed: 1, moved: 1, modified: 1 });
  assert.equal(incremental.snapshot, rebuilt.snapshot);
  const request = { snapshot: incremental.snapshot, controls: application.id, event: rule.event, stage: rule.stage };
  use(incremental, [before, incremental]);
  const a = run('rulesFor', request);
  use(rebuilt, [before, rebuilt]);
  assert.deepEqual(run('rulesFor', request), a);
  const search = { snapshot: rebuilt.snapshot, question: '授权 绑定 开通 支付卡', pageSize: 1 };
  function readSearch(start, next) {
    use(start);
    let page = run('search', search);
    const first = page;
    const ids = page.items.map(item => item.id);
    use(next);
    while (page.nextCursor) {
      page = run('search', { ...search, cursor: page.nextCursor });
      ids.push(...page.items.map(item => item.id));
    }
    return { ids, first };
  }
  const stable = readSearch(rebuilt, rebuilt);
  assert.ok(stable.ids.length > 3);
  assert.equal(new Set(stable.ids).size, stable.ids.length);
  assert.deepEqual(readSearch(incremental, rebuilt).ids, stable.ids);
  assert.deepEqual(readSearch(rebuilt, incremental).ids, stable.ids);
  const { readCursor } = await import(pathToFileURL(join(workspace, 'kit/access/read-cursor.mjs')).href);
  const scope = run('open', { purpose: '核对原游标范围' }).items[0].readableScope;
  const legacy = readCursor(Buffer.from(cursorKey, 'hex'), {
    providerV: 2, requestId: 'search-query', target, op: 'search', ...search,
  }, scope).write('1', []);
  const retiredCursor = run('search', { ...search, cursor: legacy }, 4);
  assert.equal(retiredCursor.status, 'version_mismatch');
  assert.match(retiredCursor.gaps.join(' '), /第一页/);
  use(incremental, [incremental], { withdrawn: [stable.ids[0]] });
  assert.equal(run('search', { ...search, cursor: stable.first.nextCursor }, 4).status, 'version_mismatch');
  assert.ok(!run('search', search).items.some(item => item.id === stable.ids[0]));
  use(rebuilt, [before, rebuilt]);
  const query = { snapshot: rebuilt.snapshot, subject: rule.id, range: {}, pageSize: 1 };
  let page = run('history', query);
  const versions = [...page.items];
  while (page.nextCursor) {
    page = run('history', { ...query, cursor: page.nextCursor });
    versions.push(...page.items);
  }
  assert.deepEqual(versions.map(item => item.member.revision), [sha, revision]);
  const old = run('open', { purpose: '对照已封存版', knownAt: before.knownAt });
  assert.equal(old.snapshot, before.snapshot);

  const day = new Date(Date.parse(rebuilt.knownAt) + 86400000).toISOString().slice(0, 10);
  const tomorrow = new Date(Date.parse(day) + 86400000).toISOString().slice(0, 10);
  const earlyEntry = { ...before, knownAt: tomorrow + 'T01:00:00+08:00' };
  const lateEntry = { ...rebuilt, knownAt: day + 'T17:00:00.500Z' };
  const forBoth = [earlyEntry, lateEntry];
  const prepare = { v: 'kb.consume/2', requestId: 'known-time-prep', target, op: 'prepare', goal: '申请开通',
    scope: [], changes: [{ kind: '入口', item: bind.id, from: '普通开通', to: '验证授权' }] };
  use(lateEntry, forBoth);
  await t.test('same-day knowledge cutoffs select the same version in public V2 and consumption', () => {
    for (const [knownAt, expected] of [
      [day, null],
      [day + 'T16:59:59.999Z', null],
      [day + 'T17:00:00Z', before.snapshot],
      [tomorrow + 'T01:00:00.250+08:00', before.snapshot],
      [day + 'T17:00:00.500Z', rebuilt.snapshot],
      [tomorrow, rebuilt.snapshot],
    ]) {
      const code = expected ? 0 : 4;
      assert.equal(run('open', { purpose: '知识截止', knownAt }, code).snapshot, expected);
      assert.equal(cmd(readCmd, { ...prepare, knownAt }, code, true).snapshot, expected);
    }
    use(lateEntry, forBoth, {}, workspace);
    assert.equal(cmd(join(workspace, 'kb.cmd'), { ...prepare, knownAt: earlyEntry.knownAt }, 0, true,
      ['ask', '--request-file', '-', '--json']).snapshot, before.snapshot);
    for (const knownAt of [day + 'T17:00:00', '2026-02-29T12:00:00+08:00', day + 'T17:00:00+25:00']) {
      assert.match(run('open', { purpose: '格式验证', knownAt }, 2).gaps.join(' '), /knownAt/);
      assert.match(cmd(readCmd, { ...prepare, knownAt }, 2, true).gaps.join(' '), /knownAt/);
    }
    assert.equal(run('open', { purpose: '指定相容版本', requestedSnapshot: before.snapshot, knownAt: lateEntry.knownAt }).snapshot,
      before.snapshot);
    assert.equal(run('open', { purpose: '拒绝晚于截止的版本', requestedSnapshot: rebuilt.snapshot,
      knownAt: earlyEntry.knownAt }, 4).status, 'version_mismatch');
  });
  await t.test('earliest retained timestamp compares the instant rather than its calendar spelling', () => {
    assert.equal(run('open', { purpose: '保留首版' }).items[0].retained.from, earlyEntry.knownAt);
  });
  await t.test('history orders mixed zone representations and continues by the same instant and snapshot key', () => {
    const query = { snapshot: rebuilt.snapshot, subject: rule.id, range: {} };
    const snapshots = result => result.items.map(item => item.snapshot);
    assert.deepEqual(snapshots(run('history', query)), [before.snapshot, rebuilt.snapshot]);
    const paged = { ...query, pageSize: 1 };
    const page = run('history', paged);
    assert.deepEqual(snapshots(page), [before.snapshot]);
    assert.ok(page.nextCursor);
    const equivalent = { ...earlyEntry, knownAt: day + 'T17:00:00Z' };
    use(lateEntry, [equivalent, lateEntry]);
    const second = run('history', { ...paged, cursor: page.nextCursor });
    assert.deepEqual(snapshots(second), [rebuilt.snapshot]);
    assert.equal(second.nextCursor, undefined);
    use(lateEntry, forBoth);
    const middle = tomorrow + 'T01:00:00.250+08:00';
    assert.deepEqual(snapshots(run('history', { ...query, range: { from: middle } })), [rebuilt.snapshot]);
    assert.deepEqual(snapshots(run('history', { ...query, range: { until: middle } })), [before.snapshot]);
    assert.deepEqual(snapshots(run('history', { ...query, range: { from: earlyEntry.knownAt, until: lateEntry.knownAt } })),
      [before.snapshot]);
    assert.deepEqual(snapshots(run('history', { ...query, range: { from: day, until: tomorrow } })),
      [before.snapshot, rebuilt.snapshot]);
    assert.match(run('history', { ...query, range: { from: day + 'T17:00:00' } }, 2).gaps.join(' '), /range\.from/);
    assert.equal(run('history', { ...query, range: { from: earlyEntry.knownAt, until: equivalent.knownAt } }, 2).status,
      'invalid_request');
    const historyScope = run('open', { purpose: '历史游标所属授权' }).items[0].readableScope;
    const oldCursor = readCursor(Buffer.from(cursorKey, 'hex'), { providerV: 2, requestId: 'history-query', target,
      op: 'history', ...paged }, historyScope).write(lateEntry.knownAt + lateEntry.snapshot, []);
    const retired = run('history', { ...paged, cursor: oldCursor }, 4);
    assert.equal(retired.status, 'version_mismatch');
    assert.match(retired.gaps.join(' '), /第一页/);

    use(lateEntry, [earlyEntry, { ...lateEntry, knownAt: day + 'T17:00:00.000Z' }]);
    const ties = [before.snapshot, rebuilt.snapshot].sort();
    const tiedFirst = run('history', paged);
    assert.deepEqual(snapshots(tiedFirst), ties.slice(0, 1));
    assert.deepEqual(snapshots(run('history', { ...paged, cursor: tiedFirst.nextCursor })), ties.slice(1));
    use(lateEntry, forBoth);
  });
  await t.test('consumption uses the original business date even when the knowledge timestamp crosses midnight', () => {
    const atFirst = { ...prepare, knownAt: earlyEntry.knownAt, values: { risk: '高', state: '待受理', reusable: false } };
    const approval = reply => reply.findings.filter(row => row.judgment?.use === open.id)
      .flatMap(row => row.judgment.findings).find(row => row.rule.id === rule.id + '/authorization');
    const active = cmd(readCmd, { ...atFirst, eventAt: '2026-01-01' }, 0, true);
    assert.equal(active.snapshot, before.snapshot);
    assert.equal(approval(active)?.state, 'hit');
    assert.equal(approval(cmd(readCmd, { ...atFirst, eventAt: '2025-12-31' }, 0, true))?.state, 'excluded');
    const invalid = cmd(readCmd, { ...atFirst, eventAt: '2026-01-01T03:00:00+08:00' }, 2, true);
    assert.match(invalid.gaps.join(' '), /eventAt.*YYYY-MM-DD/);
    assert.equal(run('open', { purpose: '兼容 UTC 时间字段', eventAt: '2025-12-31T19:00:00Z' }).snapshot, rebuilt.snapshot);
    assert.match(run('open', { purpose: '提示业务日期', eventAt: '2026-01-01T03:00:00+08:00' }, 2).gaps.join(' '), /eventAt.*YYYY-MM-DD/);
  });
  use(rebuilt, [before, rebuilt]);

  const compare = { snapshot: rebuilt.snapshot, left: before.snapshot, right: rebuilt.snapshot, question: '授权怎样变化',
    inputs: { risk: '高', state: '待受理', event: rule.event, stage: rule.stage, time_basis: rule.time_basis,
      zone: rule.zone, use: open.id, reusable: false, at: '2026-02-01' } };
  const change = run('diff', { ...compare, subject: 'rule.authorization/authorization' });
  assert.equal(change.items[0].change, 'content');
  assert.equal(change.items[0].meaning, 'changed');
  assert.ok(change.items[0].results.before.some(item => item.value === '复核授权'));
  assert.ok(change.items[0].results.after.some(item => item.value === '重新授权'));
  assert.equal(change.items[0].results.changed, true);
  assert.equal(run('diff', { ...compare, subject: bind.id }).items[0].change, 'location');
  const impacts = { snapshot: rebuilt.snapshot, before: before.snapshot, after: rebuilt.snapshot, changes: [bind.id], pageSize: 1 };
  const seen = [];
  let cursor;
  do {
    const result = run('impact', { ...impacts, ...(cursor ? { cursor } : {}) });
    seen.push(...result.items);
    cursor = result.nextCursor;
  } while (cursor);
  assert.ok(seen.some(item => item.id === audit.id && item.before.length === 0 && item.after.length === 1));
  assert.ok(seen.some(item => item.id === save.id && item.before.length === 1 && item.after.length === 0));
  use(rebuilt, [before, rebuilt], { withdrawn: [rule.id] });
  assert.deepEqual(run('history', query).items, []);
  assert.deepEqual(run('diff', { ...compare, subject: 'rule.authorization/authorization' }).items, []);
  const other = build('different-namespace', { namespace: 'other-formal-line' });
  use(rebuilt, [before, rebuilt, other]);
  const different = run('diff', { ...compare, left: other.snapshot, subject: bind.id }, 4);
  assert.equal(different.status, 'version_mismatch');
  assert.equal(run('diff', { ...compare, subject: bind.id, knownAt: before.knownAt }, 4).status, 'version_mismatch');
  const historicEvent = run('diff', { ...compare, inputs: { ...compare.inputs }, eventAt: '2025-12-31',
    subject: 'rule.authorization/authorization' });
  assert.deepEqual(historicEvent.items[0].results.before, []);
  assert.deepEqual(historicEvent.items[0].results.after, []);

  const permissions = { principal: { tenant: 'trusted-tenant', reader: 'trusted-reader' },
    allowed: [application.id, e.id, rule.id, e.id] };
  const accessScope = () => run('open', { purpose: '核对授权上下文' }).items[0].readableScope;
  use(before, [before, rebuilt], permissions);
  const firstScope = accessScope();
  assert.match(firstScope, /^kb\.scope\/1:[0-9a-f]{64}$/);
  assert.ok(!firstScope.includes('trusted'));
  use(rebuilt, [before, rebuilt], { ...permissions, allowed: [rule.id, e.id, application.id] });
  assert.equal(accessScope(), firstScope);
  for (const change of [
    { principal: { ...permissions.principal, reader: 'other-reader' } },
    { principal: { ...permissions.principal, tenant: 'other-tenant' } },
    { withdrawn: [rule.id + '/authorization'] },
    { allowed: [application.id, e.id] },
  ]) {
    use(rebuilt, [before, rebuilt], { ...permissions, ...change });
    assert.notEqual(accessScope(), firstScope);
  }
  use(rebuilt, [before, rebuilt], { allowed: permissions.allowed });
  assert.notEqual(accessScope(), firstScope);
  const anotherAudience = build('different-audience', { audience: 'alternate-audience' });
  use(anotherAudience, [anotherAudience], { ...permissions, audience: anotherAudience.audience });
  assert.notEqual(accessScope(), firstScope);
  const anotherTarget = build('different-target', { target: 'alternate-target' });
  use(anotherTarget, [anotherTarget], { ...permissions, id: anotherTarget.target });
  assert.notEqual(run('open', { purpose: '另一个受管目标', target: anotherTarget.target }).items[0].readableScope, firstScope);
  assert.equal(run('open', { target: anotherTarget.target, purpose: '请求不能自报身份', principal: permissions.principal }, 2).status,
    'invalid_request');
});

test('stable field identities, authored keys and scoped rule gaps survive indexed projection', () => {
  const object = m('object.review', '复核对象', 'Object', {
    key: { field: 'token' },
    fields: [
      { id: 'field.manual', name: 'limit', value: 5, scope: '人工', kind: 'observation', evidence: [e.id] },
      { id: 'field.auto', name: 'limit', value: 10, scope: '自动', kind: 'implementation', evidence: [e.id] },
    ],
  });
  const item = m('rule.review', '复核条款', 'BusinessRule', {
    controls: object.id, event: '复核', stage: '受理', stateless: '每次复核都核实',
    conditions: { policy_result: { named: ['REUSABLE'], rest: 'OTHER', unseen: ['调用报错'] } },
    premises: [{ id: 'policy-normal', text: '外部判断正常返回', evidence: [e.id] }],
    unknown: [{ id: 'unknown.policy', text: '外部判断报错时会怎样', affects: ['a-unresolved'], evidence: [e.id] }],
    claims: [
      { id: 'a-unresolved', text: '保留已获授权', kind: 'implementation', when: { policy_result: 'REUSABLE' },
        premises: ['policy-normal'], depends_on: [object.id + '.key', 'policy_result', 'message.confirmed'],
        evidence: [e.id, 'evidence.missing-review'] },
      { id: 'z-confirmed', text: '独立确认领取', kind: 'implementation', evidence: [e.id] },
    ],
  });
  const broken = m('scenario.orphan', '悬空用途', 'Scenario',
    { links: [{ id: 'missing', rel: 'uses', to: 'capability.missing', evidence: [e.id] }] });
  const unused = m('capability.unused', '只有登记的能力', 'Capability');
  const clean = m('object.clean', '独立流程', 'Object');
  const cleanRule = m('rule.clean', '独立规则', 'BusinessRule', {
    controls: clean.id, event: '领取', stage: '交付', claims: [
      { id: 'complete', text: '登记领取', kind: 'implementation', evidence: [e.id] },
    ],
  });
  const observation = m('observation.separate', '无关观察', 'Observation', { claims: [
    { id: 'note', text: '其他材料原文', kind: 'observation', evidence: [e.id] },
  ] });
  const unplaced = m('rule.unplaced', '缺作用点的正式规则', 'BusinessRule', {
    event: '派车', stage: '调度', claims: [{ id: 'candidate', text: '核对车辆', kind: 'implementation', evidence: [e.id] }],
  });
  for (const row of [object, item, broken, unused, clean, cleanRule, observation, unplaced]) record(row);
  commit('formal projection review fixtures');
  const built = build('review-content');
  use(built);
  const { snapshot } = built;

  const sameName = run('resolve', { snapshot, refs: [object.id + '.limit'] });
  assert.deepEqual(new Set(sameName.items.map(item => item.id)),
    new Set(['object.review/fields/field.manual', 'object.review/fields/field.auto']));
  const fields = run('fetch', { snapshot, refs: sameName.items.map(item => item.ref), projection: 'field' });
  assert.deepEqual(fields.items.map(item => [item.field.scope, item.field.value]).sort(), [['人工', 5], ['自动', 10]]);
  for (const id of [object.id + '.key', object.id, 'policy_result', 'message.confirmed']) {
    const reverse = run('neighbors', { snapshot, roots: [id], relation: 'depends_on', direction: 'in' });
    assert.equal(reverse.coverage.state, 'limited', id);
    assert.equal(reverse.items[0].from, item.id + '/a-unresolved');
    assert.equal(reverse.items[0].to, id === object.id ? id + '.key' : id);
  }
  const request = { snapshot, controls: object.id, event: item.event, stage: item.stage, pageSize: 1 };
  const partial = run('rulesFor', request);
  assert.equal(partial.coverage.state, 'more');
  assert.equal(partial.status, 'partial');
  const first = partial.items[0];
  assert.equal(first.member.name, 'a-unresolved');
  assert.equal(first.clause.label, 'a-unresolved');
  assert.equal(first.context.stateless, item.stateless);
  assert.deepEqual(first.context.conditions, item.conditions);
  assert.equal(first.context.unknown[0].text, item.unknown[0].text);
  assert.ok(first.rule.limitations.includes('条款依据未全部核实'));
  assert.equal(first.context.premises[0].text, item.premises[0].text);
  const premise = run('fetch', { snapshot, refs: [first.context.premises[0].ref], projection: 'premise' });
  assert.deepEqual(premise.items[0].premise, first.context.premises[0]);
  const clause = run('fetch', { snapshot, refs: [first.member.ref], projection: 'clause' });
  assert.deepEqual(clause.items[0].context, first.context);
  const last = run('rulesFor', { ...request, cursor: partial.nextCursor });
  assert.equal(last.coverage.state, 'limited');
  assert.equal(last.status, 'partial');
  assert.deepEqual(last.items[0].context.unknown, []);
  assert.deepEqual(last.items[0].rule.limitations, []);
  const inactive = run('neighbors', { snapshot, roots: [unused.id], relation: 'uses', direction: 'in' });
  assert.equal(inactive.status, 'no_match');
  assert.equal(inactive.coverage.state, 'complete');
  const absent = run('neighbors', { snapshot, roots: ['nonexistent'], relation: 'uses', direction: 'in' });
  assert.equal(absent.status, 'partial');
  const badLink = run('neighbors', { snapshot, roots: [broken.id], relation: 'uses', direction: 'out' });
  assert.equal(badLink.status, 'partial');
  assert.equal(badLink.coverage.state, 'limited');
  const wrongRef = 'f'.repeat(40) + '/' + object.id;
  assert.equal(run('neighbors', { snapshot, roots: [wrongRef], relation: 'uses', direction: 'out' }, 4).status, 'version_mismatch');
  assert.equal(run('rulesFor', { ...request, controls: wrongRef }, 4).status, 'version_mismatch');
  assert.equal(run('rulesFor', { ...request, controls: 'absent' }).coverage.state, 'limited');
  assert.equal(run('rulesFor', { ...request, controls: clean.id, event: '领取', stage: '交付' }).coverage.state, 'complete');
  const missingPoint = run('rulesFor', { ...request, controls: clean.id, event: '派车', stage: '调度' });
  assert.equal(missingPoint.coverage.state, 'limited');
  assert.equal(missingPoint.items[0].member.id, unplaced.id + '/candidate');
  assert.ok(missingPoint.items[0].rule.limitations.includes('缺少已登记的控制对象'));

  const scoped = build('review-content-restricted', { allowed: [e.id, object.id, item.id] });
  use(scoped);
  const candidate = run('rulesFor', { ...request, snapshot: scoped.snapshot }).items[0];
  assert.equal(candidate.member.id, first.member.id);
  assert.ok(candidate.clause.depends_on.includes('policy_result'));
});

test('condition and dependency references enforce identical redaction at build and read time', () => {
  const unit = m('restricted.unit', '内部范围标题', 'Object', { key: { field: 'private-key' },
    fields: [{ id: 'field.code', name: 'code', value: 'private-value' }],
    scenarios: [{ id: 'scenario.hidden', name: '内部场景', uses: 'restricted.unit', evidence: [] }],
  });
  const only = m('evidence.exclusive', '独占依据标题', 'Evidence');
  const point = m('object.public-point', '公开作用点', 'Object');
  const decision = m('decision.private-test', '裁定私有标题', 'Decision', {
    when: { all: [{ 'restricted.unit.status': 'forbidden-active' }] }, evidence: [e.id],
  });
  const condition = m('rule.private-condition', '条件私有标题', 'BusinessRule', {
    controls: point.id, conditions: { group: { of: unit.id, named: ['forbidden-condition-value'] } },
    claims: [{ id: 'one', label: '条件条款私有标题', text: '核对条件', evidence: [e.id] }],
  });
  const useRule = m('rule.hidden-use', '内部用途标题', 'BusinessRule', {
    controls: point.id, applies_to: 'scenario.hidden', evidence: [only.id],
  });
  const cited = m('rule.versioned-citation', '历史引用记录', 'BusinessRule', { controls: point.id,
    claims: [{ id: 'one', label: '历史引用私有标题', text: '核查固定记录', evidence: ['M1/restricted.unit/check'] }],
  });
  const mixed = m('rule.mixed', '并列条款', 'BusinessRule', {
    controls: point.id, event: '核查', stage: '受理', evidence: [e.id],
    premises: [{ id: 'public-proof', text: '可以单独核实的前提', evidence: [e.id] }],
    claims: [
      { id: 'secret', label: '后台安排标题', text: '受限字段专用内容', evidence: [e.id],
        depends_on: [unit.id + '.key'], when: { 'restricted.unit.status': 'forbidden-active' } },
      { id: 'copy', label: '部件私有标题', text: '复制', effect: { state: { copy: unit.id + '.code' } }, evidence: [e.id] },
      { id: 'public', label: '独立公开条款', text: '可以独立核实', kind: 'implementation',
        premises: ['public-proof'], evidence: [e.id] },
    ],
  });
  const records = [unit, only, point, decision, condition, useRule, cited, mixed, e];
  for (const row of records) record(row);
  commit('accepted disclosure fixtures');
  const allowed = records.filter(row => row.id !== unit.id).map(row => row.id);
  const full = build('review-rights-full');
  const limited = build('review-rights-cut', { allowed });
  const secret = [unit.id, unit.name, 'scenario.hidden', 'private-value', 'forbidden-active',
    'forbidden-condition-value', only.name, '后台安排标题', '部件私有标题', '条件条款私有标题', '裁定私有标题', '历史引用私有标题'];
  const check = bytes => {
    for (const pattern of secret) assert.ok(!bytes.includes(Buffer.from(pattern)), pattern);
  };
  for (const [entry, permissions] of [[full, { allowed }], [limited, {}]]) {
    use(entry, [entry], permissions);
    const { snapshot } = entry;
    const ids = [unit.id, only.id, decision.id, condition.id, useRule.id, cited.id, mixed.id + '/secret', mixed.id + '/copy', mixed.id + '/public'];
    const references = run('resolve', { snapshot, refs: ids });
    check(Buffer.from(JSON.stringify(references)));
    assert.deepEqual(references.items.map(item => item.id), [mixed.id + '/public']);
    const fetch = run('fetch', { snapshot, refs: [only.id, e.id], projection: 'evidence' });
    assert.deepEqual(fetch.items.map(item => item.member.id), [e.id]);
    const rules = run('rulesFor', { snapshot, controls: point.id, event: mixed.event, stage: mixed.stage });
    assert.deepEqual(rules.items.map(item => item.member.id), [mixed.id + '/public']);
    check(Buffer.from(JSON.stringify(rules)));
    const premise = run('fetch', { snapshot, refs: [rules.items[0].context.premises[0].ref], projection: 'premise' });
    assert.equal(premise.items[0].premise.text, '可以单独核实的前提');
    const links = run('neighbors', { snapshot, roots: [unit.id + '.key'], relation: 'depends_on', direction: 'in' });
    assert.deepEqual(links.items, []);
    check(Buffer.from(JSON.stringify(links)));
    const found = run('search', { snapshot, question: '后台安排标题' });
    check(Buffer.from(JSON.stringify(found)));
  }
  check(readFileSync(limited.output));
});

test('indexed rules use P2 capability membership for grants and priorities', () => {
  const side = m('scenario.independent-use', '独立使用', 'Scenario', {
    links: [{ id: 'uses', rel: 'uses', to: bind.id, evidence: [e.id] }],
  });
  const controlled = m('object.scoped-approval', '用途分流作用点', 'Object');
  const grant = m('decision.scoped-approval', '用途授权', 'Decision', {
    authority: '审批人', scope: '用途分流', status: 'approved', from: '2026-01-01', until: '2028-01-01',
    applies_to: bind.id, authorizes: ['rule.scoped-approval/primary@1', 'rule.scoped-approval/prefer@1'],
    slots: ['returns'], evidence: [e.id],
  });
  const page = m('rule.scoped-approval', '按用途限定的规则', 'BusinessRule', {
    format: 'kb.record/2', controls: controlled.id, event: '选择用途', stage: '受理',
    time_basis: '业务日', zone: 'Asia/Shanghai', applies_to: bind.id, scope: grant.scope,
    evidence: [e.id], stateless: '每次按所选用途判断',
    claims: [
      { id: 'primary', label: '正式处理', rev: 1, kind: 'requirement', scope: grant.scope,
        text: '开通用途保留原确认', evidence: [e.id], when: { always: true },
        valid: { from: grant.from, until: grant.until }, effect: { returns: '保留确认', request: false },
        approval: { authority: grant.id, scope: grant.scope, uses: [open.id], from: grant.from } },
      { id: 'candidate', label: '独立现状', rev: 1, kind: 'implementation', scope: grant.scope,
        text: '独立用途中已核实的现状', evidence: [e.id], when: { always: true },
        effect: { returns: '另行确认' }, applies_to: side.id },
    ],
    precedence: [{ id: 'prefer', rev: 1, over: 'primary@1', under: ['candidate@1'],
      authority: grant.id, evidence: [e.id], when: 'intersection', slots: ['returns', 'request'] }],
  });
  for (const row of [side, controlled, grant, page]) record(row);
  commit('versioned applicability and authorized uses');
  const built = build('p2-scope');
  use(built);
  const request = { snapshot: built.snapshot, controls: controlled.id, event: page.event, stage: page.stage };
  const primary = run('rulesFor', request).items.find(item => item.clause.id === 'primary');
  assert.ok(primary.rule.use.includes(open.id));
  assert.deepEqual(primary.rule.effective.uses, [open.id]);
  assert.deepEqual(primary.rule.effective.slots, ['returns']);
  const precedence = primary.priorities.find(order => order.id === page.id + '/prefer@1');
  assert.equal(precedence.verified, true);
  assert.ok(precedence.use.includes(open.id));
  assert.deepEqual(precedence.slots, ['returns']);

  use(built, [built], { withdrawn: [open.id + '/bind', open.id + '/proof'] });
  const after = run('rulesFor', request);
  assert.equal(after.coverage.state, 'limited');
  assert.deepEqual(after.items.map(item => item.clause.id), ['candidate']);
  assert.deepEqual(after.items[0].priorities, []);
});

test('field reverse lookup agrees across names and precise identities without assigning an ambiguous dependency', () => {
  const field = id => ({ id, name: 'limit', value: 2, evidence: [e.id] });
  const unique = m('object.field-reverse', '单一上限', 'Object', { fields: [field('field.limit')] });
  const multiple = m('object.field-candidates', '同名上限', 'Object',
    { fields: [field('field.manual'), field('field.automatic')] });
  const alias = unique.id + '.limit';
  const ambiguous = multiple.id + '.limit';
  const stable = unique.id + '/fields/field.limit';
  const page = m('rule.field-reverse', '字段依赖', 'BusinessRule', { claims: [
    { id: 'legacy', label: '旧字段名条款', text: '读取上限', depends_on: [alias], evidence: [e.id] },
    { id: 'exact', label: '稳定字段条款', text: '同一上限', depends_on: [stable], evidence: [e.id] },
    { id: 'ambiguous', label: '待核同名字段', text: '尚未确认哪项上限', depends_on: [ambiguous], evidence: [e.id] },
  ] });
  for (const row of [unique, multiple, page]) record(row);
  commit('field reverse lookup fixture');
  const built = build('field-reverse');
  use(built);
  const snapshot = built.snapshot;
  const reverse = (root, code = 0) => run('neighbors', {
    snapshot, roots: [root], direction: 'in', relation: 'depends_on',
  }, code);
  const resolved = run('resolve', { snapshot, refs: [alias, ambiguous] });
  const exact = resolved.items.find(item => item.id === stable);
  assert.ok(exact);
  const forms = [stable, exact.ref, alias];
  for (const root of forms) {
    const found = reverse(root);
    assert.equal(found.coverage.state, 'complete', root);
    assert.deepEqual(found.items.map(item => item.from).sort(), [page.id + '/exact', page.id + '/legacy'], root);
  }
  const candidates = resolved.items.filter(item => item.page === multiple.id);
  assert.equal(candidates.length, 2);
  for (const root of [ambiguous, ...candidates.map(item => item.id)]) {
    const found = reverse(root);
    assert.equal(found.coverage.state, 'limited');
    assert.deepEqual(found.items.map(item => item.from), [page.id + '/ambiguous']);
  }
  assert.equal(reverse('f'.repeat(40) + '/' + stable, 4).status, 'version_mismatch');
  use(built, [built], { withdrawn: [stable] });
  for (const root of forms) {
    const denied = reverse(root);
    assert.equal(denied.coverage.state, 'limited');
    assert.deepEqual(denied.items, []);
  }
});

test('effect sources are reverse-indexed like P2 while restricted sources withhold their dependent rules', () => {
  const controlled = m('object.effect-source', '变动依据', 'Object', {
    key: { field: 'review-source' }, fields: [{ id: 'field.token', name: 'token', value: 'review-private-token' }],
  });
  const page = m('rule.effect-source', '效果引用', 'BusinessRule', { claims: [
    { id: 'copy', label: '复用变动依据', text: '复制状态', effect: { state: { copy: controlled.id + '.token' } },
      evidence: [e.id] },
    { id: 'before', label: '按依据排顺序', text: '保留顺序', effect: { before: [controlled.id + '.key', 'unchecked-action'] },
      evidence: [e.id] },
    { id: 'unrelated', label: '内部核对', text: '保持登记', effect: { state: 'keep' }, evidence: [e.id] },
  ] });
  for (const row of [controlled, page]) record(row);
  commit('effect references fixture');
  const built = build('effect-reverse');
  use(built);
  writeFileSync(join(access, 'kb.targets.json'), JSON.stringify({
    format: 1, targets: [{ id: 'legacy-effect', root: k, ref }],
  }));
  const reverse = root => run('neighbors', {
    snapshot: built.snapshot, roots: [root], direction: 'in', relation: 'depends_on',
  });
  for (const root of [controlled.id, controlled.id + '.key', controlled.id + '.token']) {
    const v1 = cmd(readCmd, { v: 1, op: 'page', requestId: 'same-k', target: 'legacy-effect',
      snapshot: built.revision, object: 'depends/' + root }, 0);
    const expected = v1.items[0].used_by.map(item => item.clause).sort();
    assert.ok(expected.length);
    assert.deepEqual([...new Set(reverse(root).items.map(item => item.from))].sort(), expected, root);
  }
  const missing = reverse('unchecked-action');
  assert.deepEqual(missing.items, []);
  assert.equal(missing.coverage.state, 'limited');
  use(built, [built], { withdrawn: [controlled.id] });
  const cut = reverse(controlled.id + '.token');
  assert.deepEqual(cut.items, []);
  assert.equal(cut.coverage.state, 'limited');
  const projection = build('effect-reverse-scoped', { allowed: [e.id, page.id] });
  use(projection);
  assert.ok(!readFileSync(projection.output).includes(Buffer.from('review-private-token')));
  const rows = run('resolve', { snapshot: projection.snapshot,
    refs: [page.id + '/copy', page.id + '/before', page.id + '/unrelated'] });
  assert.deepEqual(rows.items.map(item => item.id), [page.id + '/unrelated']);
});

test('direct users are served through indexed, bounded pages', () => {
  const count = 128;
  const folder = 'kb/load';
  mkdirSync(join(k, folder));
  for (let number = 0; number < count; number++) {
    const id = 'scenario.mass.' + String(number).padStart(5, '0');
    record(m(id, '独立用途 ' + number, 'Scenario', {
      links: [{ id: 'use', rel: 'uses', to: bind.id, evidence: [e.id] }],
    }), folder);
  }
  commit('accepted high fan-out data');
  const data = build('fan-out');
  assert.ok(data.records > count);
  use(data);
  const db = new DatabaseSync(data.output, { readOnly: true });
  try {
    const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT edge.id FROM edges edge
      WHERE edge.finish = ? AND edge.relation = ? AND edge.id > ? ORDER BY edge.id LIMIT ?`)
      .all(bind.id, 'uses', '', 8).map(row => row.detail).join(' ');
    assert.match(plan, /SEARCH edge USING COVERING INDEX edges_in/);
    assert.doesNotMatch(plan, /TEMP B-TREE|SCAN edge/);
  } finally {
    db.close();
  }
  const root = renameSource();
  try {
    const request = { snapshot: data.snapshot, roots: [bind.id], relation: 'uses', direction: 'in', pageSize: 7 };
    const first = run('neighbors', request);
    const second = run('neighbors', { ...request, cursor: first.nextCursor });
    assert.equal(first.items.length, 7);
    assert.equal(second.items.length, 7);
    assert.equal(second.coverage.state, 'more');
    assert.equal(new Set([...first.items, ...second.items].map(item => item.ref)).size, 14);
    assert.ok(run('resolve', { snapshot: data.snapshot, refs: [bind.id] }).items[0].ref);
  } finally {
    renameSync(root, k);
  }
});


test('known business unknowns are distinct from incomplete reading coverage', () => {
  const control = m('object.coverage', '覆盖核对点', 'Object');
  const claim = { kind: 'implementation', evidence: [e.id] };
  const page = m('rule.coverage', '独立核对组', 'BusinessRule', {
    controls: control.id, event: '核验', stage: '受理', evidence: [e.id],
    unknown: [{ id: 'pending-business', text: '另一个业务结果仍未确定', affects: ['unknown'], evidence: [e.id] }],
    claims: [{ ...claim, id: 'unknown', text: '单条待核' }, { ...claim, id: 'independent', text: '独立可读' }],
  });
  const source = join(base, 'unknown-coverage-source');
  mkdirSync(source);
  mkdirSync(join(source, 'kb'));
  gitIn(source, 'init', '-q', '-b', 'main', '--template=' + hooks);
  for (const row of [control, page, e]) {
    writeFileSync(join(source, 'kb', row.id + '.md'), '---\n' + JSON.stringify(row) + '\n---\n');
  }
  gitIn(source, 'add', '--', 'kb');
  gitIn(source, 'commit', '-qm', 'covered business unknown');
  const index = build('business-unknown', { root: source });
  use(index);
  const group = run('rulesFor', { snapshot: index.snapshot, controls: control.id, event: page.event, stage: page.stage });
  assert.equal(group.coverage.state, 'complete');
  assert.deepEqual(group.gaps, []);
  const pending = group.items.find(row => row.clause.id === 'unknown');
  const independent = group.items.find(row => row.clause.id === 'independent');
  assert.ok(pending.rule.limitations.includes('另一个业务结果仍未确定'));
  assert.equal(pending.context.unknown[0].id, 'pending-business');
  assert.deepEqual(independent.context.unknown, []);
  const fetched = run('fetch', { snapshot: index.snapshot, refs: [pending.member.ref], projection: 'clause' });
  assert.equal(fetched.coverage.state, 'complete');
  assert.equal(fetched.items[0].context.unknown[0].id, 'pending-business');
});

test('a stopped batch leaves no readable candidate and resumes only over the fixed tree', () => {
  const checkpoint = join(base, 'resume-catalog.sqlite');
  const output = join(base, 'resumed.sqlite');
  const buildRequest = { root: k, ref, target, audience, output, batchSize: 2, batchBudget: 1, checkpoint };
  const progress = cmd(indexCmd, buildRequest, 0);
  assert.equal(progress.status, 'partial');
  assert.equal(progress.parsed, 2);
  assert.throws(() => readFileSync(output), { code: 'ENOENT' });
  const resumed = cmd(indexCmd, { ...buildRequest, batchBudget: undefined }, 0);
  assert.equal(resumed.status, 'ok');
  const fresh = build('checkpoint-clean');
  assert.equal(resumed.snapshot, fresh.snapshot);
  assert.equal(resumed.parsed, fresh.parsed);
  assert.equal(resumed.blobBytes, fresh.blobBytes);
  const view = { snapshot: fresh.snapshot, refs: [bind.id] };
  use(fresh);
  const before = run('resolve', view);
  use(resumed);
  assert.deepEqual(run('resolve', view), before);

  const staleRequest = { ...buildRequest, output: join(base, 'stale.sqlite'), checkpoint: join(base, 'stale-catalog.sqlite') };
  assert.equal(cmd(indexCmd, staleRequest, 0).status, 'partial');
  record(m('object.new-formal-version', '后到正式页', 'Object'));
  commit('concurrent formal update');
  const stale = cmd(indexCmd, staleRequest, 5);
  assert.match(stale.gaps[0], /different fixed build/);
  assert.throws(() => readFileSync(staleRequest.output), { code: 'ENOENT' });
});

test('pinned cross-repository lookup and impact use each graph independently, with cycles bounded', () => {
  const second = join(base, '另一正式仓');
  mkdirSync(second);
  mkdirSync(join(second, 'kb'));
  const git2 = (...args) => execFileSync('git.exe', [
    '-c', 'core.hooksPath=' + hooks, '-c', 'core.autocrlf=false',
    '-c', 'user.name=Index Fixture', '-c', 'user.email=index@example.invalid', ...args,
  ], { cwd: second, env: { ...localEnv, GIT_CONFIG_GLOBAL: 'NUL', GIT_CONFIG_NOSYSTEM: '1' }, encoding: 'utf8' }).trim();
  git2('init', '-q', '-b', 'main', '--template=' + hooks);
  const put = row => writeFileSync(join(second, 'kb', row.id + '.md'), '---\n' + JSON.stringify(row) + '\n---\n');
  const saveOther = () => {
    git2('add', '--', 'kb');
    git2('commit', '-qm', 'accepted cross-repository facts');
    return git2('rev-parse', 'HEAD');
  };
  const root = m('alpha.root', '甲域接口', 'Capability', {
    key: { field: 'versionKey' }, fields: [{ id: 'key', name: 'versionKey', value: 'frozen' }],
  });
  record(root);
  const alpha = commit('accepted cross-repository anchor');
  const edge = to => ({ id: 'uses', rel: 'uses', to, evidence: [] });
  const states = [
    m('beta.old', '旧使用者', 'Scenario', { links: [edge(root.id)] }),
    m('beta.next', '新使用者', 'Scenario'),
    m('beta.empty', '另一个场景', 'Scenario'),
    m('beta.descendant', '间接用途', 'Scenario', { links: [edge('beta.next')] }),
  ];
  for (const row of states) put(row);
  const effect = m('beta.rule', '跨仓取值', 'BusinessRule', { claims: [
    { id: 'take', text: '取本版值', kind: 'implementation', evidence: [],
      effect: { state: { copy: root.id + '.versionKey' }, before: [root.id + '.key', '外部未登记'] } },
  ] });
  put(effect);
  const betaBefore = saveOther();
  const selection = { sources: [{ root: k, ref, namespace: 'alpha' }, { root: second, ref, namespace: 'beta' }],
    target, audience };
  const previous = cmd(indexCmd, { ...selection, output: join(base, 'cross-old.sqlite') }, 0);
  put({ ...states[0], links: [] });
  put({ ...states[1], links: [edge(root.id), { ...edge('beta.descendant'), id: 'cycle' }] });
  put({ ...states[2], links: [edge('beta.old')] });
  const betaAfter = saveOther();
  const current = cmd(indexCmd, { ...selection, previous: previous.output, output: join(base, 'cross-new.sqlite') }, 0);
  const clean = cmd(indexCmd, { ...selection, output: join(base, 'cross-clean.sqlite') }, 0);
  assert.equal(current.snapshot, clean.snapshot);
  assert.deepEqual(current.sources.map(item => item.revision), [alpha, betaAfter]);
  assert.ok(current.reused > 0);
  use(current, [previous, current]);
  const pin = run('resolve', { snapshot: current.snapshot, refs: [root.id, states[1].id] });
  assert.deepEqual(pin.items.map(item => item.revision), [alpha, betaAfter]);
  assert.equal(run('resolve', { snapshot: previous.snapshot, refs: [states[1].id] }).items[0].revision, betaBefore);
  const request = { snapshot: current.snapshot, before: previous.snapshot, after: current.snapshot, changes: [root.id], depth: 4, pageSize: 1 };
  const results = [];
  let cursor;
  do {
    const page = run('impact', { ...request, ...(cursor ? { cursor } : {}) });
    results.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  const affected = new Set(results.map(item => item.id));
  assert.ok(affected.has('beta.descendant'));
  assert.ok(!affected.has('beta.empty'));
  assert.ok(results.some(item => item.id === 'beta.descendant' && item.paths.after.some(path =>
    path.map(edge => edge.from).join('/') === 'beta.next/beta.descendant')));
  assert.ok(results.some(item => item.id === 'beta.old' && item.before.length && !item.after.length));
  const alias = run('resolve', { snapshot: current.snapshot, refs: [root.id + '.versionKey'] }).items[0];
  for (const field of [alias.id, alias.ref, root.id + '.versionKey', root.id + '.key']) {
    const hit = run('impact', { ...request, depth: 1, changes: [field] });
    assert.ok(hit.items.some(row => row.id === 'beta.rule/take'), field);
  }

  use(current, [previous, current], { withdrawn: [states[1].id] });
  const restricted = run('impact', { ...request, pageSize: 100 });
  assert.equal(restricted.coverage.state, 'limited');
  assert.ok(!JSON.stringify(restricted).includes(states[1].id));
  assert.ok(!restricted.items.some(item => item.id === states[3].id));
  use(current, [previous, current]);
  assert.ok(run('impact', { ...request, pageSize: 100 }).items.some(item => item.id === states[3].id));
});


test('late evidence reopens only dependent projection and clears the old relationship gap', () => {
  const control = m('object.late-proof', '迟到依据作用点', 'Object', { key: { field: '申请号' } });
  const page = m('rule.late-proof', '迟到依据条款', 'BusinessRule', {
    controls: control.id, event: '审查', stage: '受理', claims: [{
      id: 'review', text: '按材料核验', kind: 'implementation', depends_on: [control.id + '.key'],
      evidence: ['evidence.late-proof'],
    }],
  });
  const source = join(base, 'late-proof-source');
  mkdirSync(source);
  mkdirSync(join(source, 'kb'));
  gitIn(source, 'init', '-q', '-b', 'main', '--template=' + hooks);
  function save(rows, message) {
    for (const row of rows) {
      writeFileSync(join(source, 'kb', row.id + '.md'), '---\n' + JSON.stringify(row) + '\n---\n');
    }
    gitIn(source, 'add', '--', 'kb');
    gitIn(source, 'commit', '-qm', message);
    return gitIn(source, 'rev-parse', 'HEAD');
  }
  save([control, page], 'rule before its evidence was available');
  const old = build('late-proof-old', { root: source });
  use(old);
  const point = { controls: control.id, event: page.event, stage: page.stage };
  assert.equal(run('rulesFor', { ...point, snapshot: old.snapshot }).coverage.state, 'limited');

  const witness = m('evidence.late-proof', '迟到的正式材料', 'Evidence', { location: '迟到材料第 1 条' });
  const revision = save([witness], 'evidence arrives');
  const updated = build('late-proof-delta', { root: source, previous: old.output });
  const clean = build('late-proof-clean', { root: source });
  assert.equal(updated.projection.mode, 'incremental');
  assert.equal(updated.projection.recomputed, 2);
  const lookup = index => run('neighbors', {
    snapshot: index.snapshot, roots: [control.id + '.key'], direction: 'in', relation: 'depends_on',
  });
  use(updated, [old, updated]);
  const group = run('rulesFor', { ...point, snapshot: updated.snapshot });
  assert.equal(group.coverage.state, 'complete');
  assert.deepEqual(group.items[0].evidence, [revision + '/' + witness.id]);
  const after = lookup(updated);
  assert.equal(after.coverage.state, 'complete');
  use(clean, [old, clean]);
  assert.deepEqual(lookup(clean), after);
  assert.deepEqual(run('rulesFor', { ...point, snapshot: clean.snapshot }), group);

  save([{ ...witness, location: '已修订的正式依据' }], 'the proof changes without a rule text change');
  const changedProof = build('late-proof-revised', { root: source, previous: clean.output });
  use(changedProof, [clean, changedProof]);
  const diff = run('diff', { snapshot: changedProof.snapshot, left: clean.snapshot, right: changedProof.snapshot,
    subject: page.id + '/review', question: '规则和依据有什么变化', inputs: { event: page.event, stage: page.stage } });
  assert.equal(diff.items[0].change, 'unchanged');
  assert.equal(diff.items[0].meaning, 'same');
  assert.equal(diff.items[0].basisChanged, true);
});

test('a managed non-SQLite consumer receives selected members from different K revisions', async () => {
  const api = await import(pathToFileURL(join(workspace, 'kit/api/index.mjs')).href);
  const control = m('object.neutral-view', '中性读取控制对象', 'Object');
  const rule = m('rule.neutral-view', '跨修订的规则', 'BusinessRule', { controls: control.id, event: '检查', stage: '受理',
    claims: [{ id: 'accept', text: '保留可核证据', kind: 'implementation', evidence: [e.id],
      effect: { returns: '完成核对' } }] });
  for (const row of [control, rule]) record(row);
  const later = commit('select a newer rule and independent earlier evidence');
  const selected = [[e, sha], [control, later], [rule, later]].map(([value, revision]) => {
    const path = 'kb/' + value.id + '.md';
    const content = git('show', revision + ':' + path) + '\n';
    return { record: JSON.parse(content.split('\n')[1]), visible: true, content, body: '',
      origin: { namespace: 'formal-test', revision, path, blob: git('rev-parse', revision + ':' + path) } };
  });
  const ids = new Map(selected.flatMap(row => api.identities(row.record, row.origin.revision))
    .map(item => [item.id, { ...item, visible: true }]));
  const exact = new Map([...ids.values()].map(item => [item.ref, item]));
  const directory = new Map(selected.map(item => [item.record.id, item.record]));
  const lookup = ref => ids.get(ref) ?? exact.get(ref);
  const published = new Set();
  const evidence = new Map();
  const state = { hasMember: id => published.has(id), markMember: id => published.add(id),
    noteProof: (id, valid) => evidence.set(id, evidence.get(id) || valid), proofUse: id => evidence.get(id) };
  const source = { members: () => selected, lookup, owner: lookup, page: id => directory.get(id),
    fields: () => [], users: () => [] };
  const offered = [];
  for (const event of api.projectFormal(source, state, { restricted: true })) {
    // The batch receiver uses no SQLite database and may wait for its own acknowledgement.
    if (offered.length % 4 === 0) await Promise.resolve();
    offered.push(event);
  }
  const projected = offered.find(item => item.kind === 'rule');
  assert.deepEqual(projected.value.data.evidence, [sha + '/' + e.id]);
  assert.ok(offered.some(item => item.kind === 'member' && item.value.member.id === rule.id + '/accept' &&
    item.value.origin.revision === later));
  assert.ok(offered.some(item => item.kind === 'edge' && item.value.edge.to === control.id));
});


function formalFixture(name) {
  const root = join(base, name);
  mkdirSync(join(root, 'kb'), { recursive: true });
  gitIn(root, 'init', '-q', '-b', 'main', '--template=' + hooks);
  return {
    root,
    change(message, rows = [], remove = []) {
      rows.forEach(row => record(row, 'kb', root));
      remove.forEach(id => rmSync(join(root, 'kb', id + '.md')));
      gitIn(root, 'add', '-A', '--', 'kb');
      gitIn(root, 'commit', '-qm', message);
      return gitIn(root, 'rev-parse', 'HEAD');
    },
  };
}

function projectionRows(index, page) {
  const db = new DatabaseSync(index.output, { readOnly: true });
  try {
    return {
      members: db.prepare('SELECT * FROM members WHERE page = ? ORDER BY id').all(page),
      rules: db.prepare('SELECT r.* FROM rules r JOIN members m ON m.id = r.id WHERE m.page = ? ORDER BY r.id').all(page),
      edges: db.prepare('SELECT e.* FROM edges e JOIN members m ON m.id = e.owner WHERE m.page = ? ORDER BY e.id').all(page),
    };
  } finally { db.close(); }
}

test('prefixed ownership wakes the same dependents when a referenced object appears and disappears', () => {
  const source = formalFixture('opaque-prefixed-owner');
  const object = m('unit.late', '受限编号所属对象', 'Object');
  const control = m('object.prefix-dependency', '作用点', 'Object');
  const independent = m('object.prefix-independent', '无关成员', 'Object');
  const opaque = 'M1/unit.late/check';
  const rule = m('rule.prefix-dependency', '可见性随所属对象更新', 'BusinessRule', {
    controls: control.id, event: '核验前缀', stage: '受理', claims: [
      { id: 'check', label: '前缀条款标题', text: '核验当前已授权范围', evidence: [opaque], depends_on: [opaque] },
    ],
  });
  source.change('initial opaque ownership', [control, independent, rule]);
  let before = build('opaque-base', { root: source.root });
  const allowed = [control.id, rule.id, independent.id];
  for (const added of [true, false]) {
    source.change(added ? 'owner appears' : 'owner removed', added ? [object] : [], added ? [] : [object.id]);
    const next = build('opaque-next-' + added, { root: source.root, previous: before.output });
    const clean = build('opaque-clean-' + added, { root: source.root });
    assert.equal(next.snapshot, clean.snapshot);
    assert.equal(next.projection.mode, 'incremental');
    assert.equal(next.projection.recomputed, 2);
    assert.deepEqual(projectionRows(next, rule.id), projectionRows(clean, rule.id));
    for (const snapshot of [next, clean]) {
      use(snapshot);
      if (added) assert.deepEqual(run('neighbors', { snapshot: snapshot.snapshot, roots: [object.id],
        relation: 'depends_on', direction: 'in' }).items.map(item => item.from), [rule.id + '/check']);
      use(snapshot, [snapshot], { allowed });
      const visible = run('resolve', { snapshot: snapshot.snapshot, refs: [rule.id + '/check'] });
      assert.equal(visible.items.length, added ? 0 : 1);
      if (added) {
        assert.ok(!JSON.stringify(visible).includes('前缀条款标题'));
        const inView = run('neighbors', { snapshot: snapshot.snapshot, roots: [object.id],
          relation: 'depends_on', direction: 'in' });
        assert.deepEqual(inView.items, []);
      }
    }
    before = next;
  }
});

test("advancing one source cannot rebind a different source's explicitly pinned proof", () => {
  const alpha = formalFixture('pinned-older-proof');
  const beta = formalFixture('pinned-proof-user');
  const proof = m('alpha.evidence.pin', '固定证据', 'Evidence', { location: '正式依据原件第 1 项' });
  const a1 = alpha.change('approved evidence', [proof]);
  const control = m('beta.control.pin', '依赖固定证据的作用点', 'Object');
  const anchor = a1 + '/' + proof.id;
  const rule = m('beta.rule.pin', '引用固定修订的规则', 'BusinessRule', {
    controls: control.id, event: '核对版本', stage: '受理',
    claims: [{ id: 'check', text: '只接受正式登记的依据', evidence: [anchor] }],
  });
  beta.change('requires the explicit revision', [control, rule]);
  const sources = [
    { root: alpha.root, ref, namespace: 'alpha' }, { root: beta.root, ref, namespace: 'beta' },
  ];
  const old = cmd(indexCmd, { sources, target, audience, output: join(base, 'pin-old.sqlite') }, 0);
  const point = { controls: control.id, event: rule.event, stage: rule.stage };
  use(old);
  assert.deepEqual(run('rulesFor', { ...point, snapshot: old.snapshot }).items[0].evidence, [anchor]);

  const a2 = alpha.change('unrelated page without moving the authored proof', [m('alpha.addition.pin', '无关新增', 'Object')]);
  const next = cmd(indexCmd, { sources, target, audience, previous: old.output, output: join(base, 'pin-next.sqlite') }, 0);
  const clean = cmd(indexCmd, { sources, target, audience, output: join(base, 'pin-clean.sqlite') }, 0);
  assert.equal(next.snapshot, clean.snapshot);
  assert.equal(next.projection.mode, 'incremental');
  assert.equal(next.projection.recomputed, 2);
  assert.deepEqual(projectionRows(next, rule.id), projectionRows(clean, rule.id));
  for (const snapshot of [next, clean]) {
    use(snapshot);
    const group = run('rulesFor', { ...point, snapshot: snapshot.snapshot });
    assert.equal(group.coverage.state, 'limited');
    assert.deepEqual(group.items[0].evidence, []);
    assert.deepEqual(group.items[0].clause.evidence, [anchor]);
    assert.ok(!JSON.stringify(group).includes(a2 + '/' + proof.id));
    use(snapshot, [snapshot], { allowed: [control.id, rule.id] });
    const hiddenRule = run('resolve', { snapshot: snapshot.snapshot, refs: [rule.id + '/check'] });
    assert.deepEqual(hiddenRule.items, []);
  }
});

test('history retains readable incomplete clauses and distinguishes missing proof from permission', () => {
  const source = formalFixture('diff-missing-proof');
  const control = m('object.proof-diff', '缺证范围', 'Object');
  const proof = m('evidence.proof-diff', '迟到原件', 'Evidence', { location: '核验材料第 2 条' });
  const rule = m('rule.proof-diff', '缺证的候选条款', 'BusinessRule', {
    controls: control.id, event: '核对', stage: '受理',
    claims: [{ id: 'check', text: '独立复核材料', evidence: [proof.id] }],
  });
  source.change('claim before evidence', [control, rule]);
  const old = build('diff-missing-old', { root: source.root });
  source.change('evidence received', [proof]);
  const current = build('diff-missing-current', { root: source.root, previous: old.output });
  const difference = (right, permissions = {}) => {
    use(right, [old, right], permissions);
    return run('diff', { snapshot: right.snapshot, left: old.snapshot, right: right.snapshot, subject: rule.id + '/check',
      question: '缺证和补证的变化', inputs: { event: rule.event, stage: rule.stage } });
  };
  const corrected = difference(current);
  assert.equal(corrected.coverage.state, 'limited');
  assert.equal(corrected.items[0].id, rule.id + '/check');
  assert.equal(corrected.items[0].basisChanged, true);
  assert.equal(corrected.items[0].meaning, 'unknown');
  assert.equal(corrected.items[0].results?.before, undefined);
  assert.ok(corrected.gaps.some(gap => gap.includes('依据')));
  assert.ok(corrected.gaps.every(gap => !gap.includes('受众')));
  assert.deepEqual(difference(current, { withdrawn: [rule.id] }).items, []);

  source.change('claim removed', [], [rule.id]);
  const removed = build('diff-missing-removed', { root: source.root, previous: current.output });
  const deletion = difference(removed);
  assert.equal(deletion.items[0].change, 'removed');
  assert.equal(deletion.items[0].meaning, 'unknown');
  assert.ok(deletion.items[0].before);
  assert.ok(deletion.gaps.every(gap => !gap.includes('受众')));
});

test('premise projections compare content without treating revision prefixes as edits', () => {
  const source = formalFixture('history-premise');
  const proof = m('evidence.history-premise', '前提材料', 'Evidence');
  const premise = { id: 'normal', text: '来源正常返回', evidence: [proof.id] };
  const rule = m('rule.history-premise', '有独立前提的条款', 'BusinessRule', { premises: [premise] });
  source.change('register premise', [rule, proof]);
  const prior = build('premise-before', { root: source.root });
  function check(tag, expected, previous = prior) {
    const fast = build(tag + '-fast', { root: source.root, previous: previous.output });
    const clean = build(tag + '-clean', { root: source.root });
    for (const snapshot of [fast, clean]) {
      use(snapshot, [prior, snapshot]);
      const diff = run('diff', { snapshot: snapshot.snapshot, left: prior.snapshot, right: snapshot.snapshot,
        subject: rule.id + '/normal', question: '前提有无修订', inputs: {} });
      assert.equal(diff.items[0].change, expected);
    }
    return fast;
  }
  source.change('unrelated material', [m('object.history-unrelated', '无关页', 'Object')]);
  const same = check('premise-unrelated', 'unchanged');
  source.change('change only the premise', [{ ...rule, premises: [{ ...premise, text: '来源返回并核过状态' }] }]);
  check('premise-edited', 'content', same);
});

test('impact retains dangling authored dependencies through a field rename and deletion', () => {
  const source = formalFixture('impact-field-alias-history');
  const field = { id: 'field.stable', kind: 'implementation', name: 'limit', value: 3, evidence: [] };
  const object = m('object.alias-history', '检索字段对象', 'Object', { fields: [field] });
  const alias = object.id + '.limit';
  const stable = object.id + '/fields/' + field.id;
  const consumer = (suffix) => m('rule.alias-history.' + suffix, '登记反查使用者 ' + suffix, 'BusinessRule', {
    claims: [{ id: 'one', text: '引用原字段名', depends_on: [alias], evidence: [] }],
  });
  source.change('register field and user', [object, consumer('first')]);
  const prior = build('alias-history-original', { root: source.root });
  for (const renamed of [true, false]) {
    source.change(renamed ? 'rename while new user still references old name' : 'delete while old users remain',
      [{ ...object, fields: renamed ? [{ ...field, name: 'max' }] : [] }, consumer('second')]);
    const later = build('alias-history-after-' + renamed, { root: source.root, previous: prior.output });
    const impact = (root, permissions = {}) => {
      use(later, [prior, later], permissions);
      const items = [];
      let cursor;
      do {
        const result = run('impact', { snapshot: later.snapshot, before: prior.snapshot, after: later.snapshot,
          changes: [root], pageSize: 1, ...(cursor ? { cursor } : {}) });
        items.push(...result.items);
        cursor = result.nextCursor;
      } while (cursor);
      return items;
    };
    const byId = impact(stable);
    const byName = impact(alias);
    assert.deepEqual(byId, byName);
    assert.ok(byId.some(row => row.id === consumer('first').id + '/one' &&
      row.before.length && row.after.length && row.changed === undefined));
    assert.ok(byId.some(row => row.id === consumer('second').id + '/one' && !row.before.length && row.after.length));
    const withheld = { withdrawn: [stable] };
    assert.ok(!JSON.stringify(impact(stable, withheld)).includes(alias));
    assert.ok(!JSON.stringify(impact(alias, withheld)).includes(alias));
  }
});


test('cross-repository proof order changes do not report changes to premises, rules or impact', async t => {
  const alpha = join(base, 'fixed proof order alpha');
  const beta = join(base, 'fixed proof order beta');
  const deterministic = { ...localEnv, GIT_CONFIG_GLOBAL: 'NUL', GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Order Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
    GIT_COMMITTER_NAME: 'Order Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
    GIT_AUTHOR_DATE: '2001-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2001-01-01T00:00:00Z' };
  for (const root of [alpha, beta]) {
    mkdirSync(join(root, 'kb'), { recursive: true });
    gitIn(root, 'init', '-q', '-b', 'main', '--object-format=sha1', '--template=' + hooks);
  }
  const save = (root, message, parent) => {
    gitIn(root, 'add', '-A', '--', 'kb');
    const tree = gitIn(root, 'write-tree');
    const revision = execFileSync('git.exe', ['commit-tree', tree, ...(parent ? ['-p', parent] : []),
      '-m', message], { cwd: root, env: deterministic, encoding: 'utf8' }).trim();
    gitIn(root, 'update-ref', ref, revision);
    return revision;
  };
  const ap = m('alpha.evidence.order', '甲仓依据', 'Evidence', { location: '甲仓材料' });
  const bp = m('beta.evidence.order', '乙仓依据', 'Evidence', { location: '乙仓材料' });
  const object = m('beta.object.order', '证据顺序核验对象', 'Object', { key: { field: '编号' } });
  const premise = { id: 'prerequisite', text: '证据到齐', evidence: [ap.id, bp.id] };
  const rule = m('beta.rule.order', '核验依据顺序', 'BusinessRule', {
    controls: object.id, event: '核对', stage: '受理', premises: [premise],
    claims: [{ id: 'check', kind: 'implementation', text: '按已核前提执行', premises: [premise.id],
      depends_on: [object.id + '.key'], evidence: [ap.id, bp.id], effect: { returns: '完成' } }],
  });
  record(ap, 'kb', alpha);
  for (const row of [object, bp, rule]) record(row, 'kb', beta);
  const a1 = save(alpha, 'alpha evidence');
  const b1 = save(beta, 'beta rule');
  const options = { sources: [{ root: alpha, ref, namespace: 'alpha-order' }, { root: beta, ref, namespace: 'beta-order' }],
    target, audience };
  const initial = cmd(indexCmd, { ...options, output: join(base, 'proof-order-before.sqlite') }, 0);
  record(m('alpha.unrelated.order', '无关新页', 'Object'), 'kb', alpha);
  const a2 = save(alpha, 'unrelated material added', a1);
  assert.ok(a2 < b1 && b1 < a1, 'the fixed Git revisions must flip the exact proof order');
  const revised = cmd(indexCmd, { ...options, previous: initial.output, output: join(base, 'proof-order-after.sqlite') }, 0);
  const clean = cmd(indexCmd, { ...options, output: join(base, 'proof-order-clean.sqlite') }, 0);
  const compare = (after, subject) => run('diff', { snapshot: after.snapshot, left: initial.snapshot,
    right: after.snapshot, subject, question: '只改证据前缀顺序吗', inputs: { event: rule.event, stage: rule.stage } });
  const premiseId = rule.id + '/' + premise.id;
  const ruleId = rule.id + '/check';

  await t.test('premise comparison ignores the reordered revision prefixes', () => {
    for (const after of [revised, clean]) {
      use(after, [initial, after]);
      const existing = run('fetch', { snapshot: initial.snapshot, refs: [premiseId], projection: 'premise' });
      const newer = run('fetch', { snapshot: after.snapshot, refs: [premiseId], projection: 'premise' });
      assert.deepEqual(existing.items[0].premise.evidence, [b1 + '/' + bp.id, a1 + '/' + ap.id]);
      assert.deepEqual(newer.items[0].premise.evidence, [a2 + '/' + ap.id, b1 + '/' + bp.id]);
      assert.equal(compare(after, premiseId).items[0].change, 'unchanged');
    }
  });
  await t.test('rule content and meaning remain the same', () => {
    for (const after of [revised, clean]) {
      use(after, [initial, after]);
      const result = compare(after, ruleId).items[0];
      assert.equal(result.change, 'unchanged');
      assert.equal(result.meaning, 'same');
    }
  });
  await t.test('impact keeps both original proofs without reporting an edge change', () => {
    for (const after of [revised, clean]) {
      use(after, [initial, after]);
      const result = run('impact', { snapshot: after.snapshot, before: initial.snapshot, after: after.snapshot,
        changes: [object.id + '.key'] }).items[0];
      assert.equal(result.id, ruleId);
      assert.deepEqual(result.before[0].evidence, [b1 + '/' + bp.id, a1 + '/' + ap.id]);
      assert.deepEqual(result.after[0].evidence, [a2 + '/' + ap.id, b1 + '/' + bp.id]);
      assert.equal(result.changed, false);
    }
  });
  await t.test('an actual premise edit remains a content change', () => {
    record({ ...rule, premises: [{ ...premise, text: '证据到齐且完成复核' }] }, 'kb', beta);
    save(beta, 'edit premise only', b1);
    const edited = cmd(indexCmd, { ...options, previous: clean.output, output: join(base, 'proof-order-text.sqlite') }, 0);
    use(edited, [initial, edited]);
    assert.equal(compare(edited, premiseId).items[0].change, 'content');
  });
});
