import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { packageAccess } from '../scripts/package-access.mjs';
import { packageWorkspace } from '../scripts/package-workspace.mjs';
import { checksum, openSuite } from '../examples/suite/host.mjs';
import { openLearning } from '../examples/suite/learning.mjs';

test('a professional host verifies actual files and keeps learning out of the task across installed v2 reads', async t => {
  const base = mkdtempSync(join(tmpdir(), 'kb-suite-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const [access, workspace, suiteHome, personal, k, hooks] = ['access', 'workspace', 'suite', 'personal', 'K', 'hooks']
    .map(name => join(base, name));
  for (const path of [access, workspace, suiteHome, personal, k, hooks]) mkdirSync(path);
  for (const [zip, path] of [[packageAccess(join(base, 'A')), access], [packageWorkspace(join(base, 'W')), workspace]]) {
    execFileSync(join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', zip, '-C', path]);
  }
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  const git = (...args) => execFileSync('git.exe', ['-c', 'core.hooksPath=' + hooks, '-c', 'core.autocrlf=false',
    '-c', 'user.name=Example', '-c', 'user.email=example@example.invalid', ...args], { cwd: k,
    env: { ...env, GIT_CONFIG_GLOBAL: 'NUL', GIT_CONFIG_NOSYSTEM: '1' }, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main', '--template=' + hooks);
  mkdirSync(join(k, 'kb'));
  const target = 'equipment';
  const scope = '设备领用';
  const cap = 'capability.issue';
  const self = 'scenario.kiosk', desk = 'scenario.desk';
  const evidence = 'evidence.register', receipt = 'evidence.receipt';
  const subject = 'object.request', actualReceipt = 'object.receipt';
  const time = { stage: '受理', time_basis: '业务日', zone: 'Asia/Shanghai' };
  const grantTime = { from: '2026-01-01', until: '2027-01-01' };
  const rule = (name, title, controls, event, applies_to, channel, effects, proof, slots, ruleScope = scope) => {
    const id = 'rule.' + name;
    const grant = { id: 'decision.' + name, type: 'Decision', name: '核准' + title, evidence: [proof],
      authority: '登记管理人', scope: ruleScope, status: 'approved', authorizes: [id + '/effect@1'], slots, applies_to, ...grantTime };
    const page = { id, type: 'BusinessRule', name: title, format: 'kb.record/2', controls, event, applies_to, scope: ruleScope,
      evidence: [proof], stateless: '另按业务事件核对', ...time, claims: [{ id: 'effect', rev: 1, kind: 'requirement',
        scope: ruleScope, text: title, when: { channel }, effect: effects, evidence: [proof], valid: grantTime,
        approval: { authority: grant.id, scope: ruleScope, from: grantTime.from } }] };
    return [page, grant];
  };
  const [registrationRule, registrationGrant] = rule('registration', '确认凭证', subject, '资格登记', cap, '本地窗口',
    { returns: '凭证已确认', request: false }, evidence, ['returns', 'request']);
  const [receiptRule, receiptGrant] = rule('receipt', '核对签收', actualReceipt, '实物签收', self, '自助柜',
    { returns: '已经签收' }, receipt, ['returns']);
  const cardUse = 'scenario.cards';
  const cardCap = 'capability.card';
  const cardEvidence = 'evidence.card';
  const [cardRule, cardGrant] = rule('cards', '关联账户编号', cardCap, '申请绑定', cardUse, '线上',
    { returns: '等待', verify_consent: true }, cardEvidence, ['returns', 'verify_consent'], '账户登记');
  const [counterRule, counterGrant] = rule('counter', '检查柜面凭证', cardCap, '申请绑定', cardUse, '柜面',
    { returns: '核验证件' }, cardEvidence, ['returns'], '账户登记');
  const sourceRows = [
    { id: cap, type: 'Capability', name: '物资领用', aliases: ['领用'], evidence: [evidence] },
    ...[[self, '自助取件'], [desk, '窗口取件']].map(([id, name]) => ({ id, name, type: 'Scenario', evidence: [evidence],
      links: [{ id: 'entry', rel: 'uses', to: cap, evidence: [evidence] }] })),
    { id: subject, type: 'Object', name: '登记凭证', evidence: [evidence] },
    { id: actualReceipt, type: 'Object', name: '签收副本', evidence: [receipt] },
    { id: evidence, type: 'Evidence', name: '凭证规范原件', location: '登记册第 2 项', evidence: [] },
    { id: receipt, type: 'Evidence', name: '柜机签收规范独有标题', location: '签收办法第 4 项', evidence: [] },
    registrationRule, registrationGrant, receiptRule, receiptGrant, cardRule, cardGrant, counterRule, counterGrant,
    { id: cardCap, type: 'Capability', name: '银行卡绑定', aliases: ['绑卡'], evidence: [cardEvidence] },
    { id: cardUse, type: 'Scenario', name: '支付入口', evidence: [cardEvidence],
      links: [{ id: 'entry', rel: 'uses', to: cardCap, evidence: [cardEvidence] }] },
    { id: cardEvidence, type: 'Evidence', name: '账户规范', location: '业务条款第 3 项', evidence: [] },
  ];
  const record = row => writeFileSync(join(k, 'kb', row.id + '.md'), '---\n' + JSON.stringify(row) + '\n---\n');
  const seal = name => {
    git('add', 'kb');
    git('commit', '-qm', name);
    return JSON.parse(execFileSync(process.execPath, [join(workspace, 'kit/cli/kb-index.mjs')], { cwd: base,
      input: JSON.stringify({ target, audience: 'suite', root: k, ref: 'refs/heads/main', output: join(base, name + '.sqlite') }),
      encoding: 'utf8' }));
  };
  sourceRows.forEach(record);
  const original = seal('original');
  record({ id: 'object.unrelated', type: 'Object', name: '独立档案', evidence: [] });
  const equivalent = seal('equivalent');
  record({ ...receiptRule, claims: [{ ...receiptRule.claims[0], effect: { returns: '需要人工复核' } }] });
  record({ ...registrationGrant, slots: ['returns'] });
  const latest = seal('latest');
  const observedRule = { ...cardRule, id: 'rule.card-observed', name: '现有签收实现', event: '回读现有结果',
    claims: [{ ...cardRule.claims[0], kind: 'implementation', approval: undefined,
      effect: { returns: '当前已登记', verify_consent: true } }] };
  record(observedRule);
  const implementation = seal('with-implementation');
  renameSync(k, join(base, 'K disconnected'));
  const activate = (current, extra = {}) => {
    for (const path of [access, workspace]) writeFileSync(join(path, 'kb.reading.json'), JSON.stringify({
      format: 2, cursorKey: '2'.repeat(64), targets: [{ id: target, audience: 'suite', current: current.snapshot,
        snapshots: [original, equivalent, latest, implementation].map(row => ({ snapshot: row.snapshot, path: row.output, knownAt: row.knownAt })),
        ...extra }] }));
  };
  activate(original);
  const goal = '新增物资领用方式';
  const scopes = [[self, '包含'], [desk, '不包含']].map(([use, state]) => ({ use, owner: '设计负责人',
    state, reason: '已确认实际计划', decision: 'use/' + use, uses: [cap] }));
  const changes = [{ kind: '入口', item: '自助方式', from: '无', to: '新增' }];
  const fields = { target, goal, at: '2026-02-03', reader: 'designer', author: 'draft-author', scope: scopes, changes,
    allowed: ['prepare', 'draft', 'submit', 'deliver', 'receive'],
    decisions: scopes.map(row => ({ id: row.decision, item: row.use, scope: row.use, choice: row.state,
      authority: '原套件范围负责人', kind: 'approved', from: grantTime.from })),
    points: [registrationRule, receiptRule].map(page => ({ controls: page.controls, event: page.event, stage: page.stage,
      use: self, values: { channel: page.claims[0].when.channel } })),
  };
  const statement = (entry, page, effects = page.claims[0].effect, usage = self) => {
    const ref = entry.revision + '/' + page.id + '/effect@1';
    const uses = page === registrationRule ? [cap, desk, self].sort() : [usage];
    const claim = page.claims[0];
    return { id: page.id, ref, where: '设计正文/' + page.event, use: usage, purpose: 'requirement',
      conditions: { all: [claim.when, { event: page.event, ...time, use: uses }] },
      disposition: 'use', reason: '采用获准要求',
      results: Object.entries(effects).map(([slot, value]) => ({ slot, value, basis: [ref] })) };
  };
  const fixture = (entry, statements, more = {}) => ({ knowledge: { target, snapshot: entry.snapshot },
    scope: scopes, changes, items: [], statements, ...more });
  const put = (name, payload) => {
    writeFileSync(join(suiteHome, name), JSON.stringify(payload));
    return name;
  };
  const claims = [statement(original, registrationRule), statement(original, receiptRule)];
  let policy = { ...fields };
  const open = () => openSuite({ installation: access, workspace: suiteHome, authorize: () => policy });
  const host = await open();
  policy = { ...fields, scope: [], decisions: [], canAsk: true };
  const tentative = host.prepare('scope-choice');
  const intention = tentative.investigation.next.find(row => row.kind === 'question');
  assert.ok(intention);
  const display = await host.display('scope-choice', prompt => {
    assert.match(prompt, /用途/);
    return '功能设计用途对话框';
  });
  assert.ok(display.investigation.receipts.some(row => row.kind === 'displayed' && row.state === 'accepted'));
  assert.ok(!display.investigation.next.some(row => row.kind === 'question'));
  policy = { ...fields, canAsk: true, scope: scopes.map(row => ({ ...row, owner: '原任务负责人' })),
    selection: { ...intention.step, action: intention.id, kind: 'choice', value: '只采用自助取件' } };
  const choice = host.prepare('scope-choice');
  assert.ok(choice.investigation.receipts.some(row => row.kind === 'choice' && row.state === 'accepted'));
  assert.deepEqual(choice.registration.scope.filter(row => row.state === '包含').map(row => row.use), [self]);
  policy = { ...fields };
  const prepared = host.prepare('design');
  assert.ok(prepared.registration, JSON.stringify(prepared));
  assert.deepEqual(prepared.registration.rules.map(rule => rule.event).sort(), ['实物签收', '资格登记']);
  const modelPayload = put('model-input.json', fixture(original, claims));
  let modelCalls = 0;
  const draft = await host.draft('design', modelPayload, actual => {
    modelCalls++;
    assert.equal(actual, readFileSync(join(suiteHome, modelPayload), 'utf8'));
    // This independent author fixture does not receive a rule catalog or a tool.
    return put('draft.json', fixture(original, claims));
  });
  assert.equal(draft.status, 'drafted', JSON.stringify(draft.input?.check));
  assert.equal(modelCalls, 1);
  assert.equal(draft.input.check.observed.where, modelPayload);
  await t.test('the original suite traces the first missing authorized action across saved bytes', async () => {
    const task = 'delivery-trace';
    policy = { ...fields, handoffHistory: ['input', 'artifact', 'delivery'] };
    try {
      const authored = await host.draft(task, modelPayload, () => put('trace-draft.json', fixture(original, claims)));
      assert.equal(authored.status, 'drafted');
      assert.equal(host.submit(task, authored.draft).check.usable, true);
      assert.equal(host.deliver(task, authored.draft, 'trace-delivery.json').status, 'delivered');
      // A receiver retains the return and drops the independently approved request slot.
      const truncated = structuredClone(claims);
      truncated[0].results = truncated[0].results.filter(row => row.slot !== 'request');
      const received = host.receive(task, put('trace-received.json', fixture(original, truncated)));
      assert.deepEqual(received.check.handoff.stages.map(stage => [stage.stage, stage.state]),
        [['input', 'verified'], ['artifact', 'verified'], ['delivery', 'verified'], ['receive', 'difference']]);
      assert.ok(received.check.handoff.firstDifferences.some(item => item.stage === 'receive' && item.where.endsWith('/request')));
      assert.ok(received.check.reopen.some(item => item.where.endsWith('/request')));
      assert.equal(received.check.usable, false);
    } finally {
      policy = { ...fields };
    }
  });
  const filtered = put('filtered.json', fixture(original, claims.slice(0, 1)));
  const droppedInput = await host.draft('design', filtered, () => assert.fail('must not send the incomplete input'));
  assert.ok(droppedInput.input.check.lost.some(item => item.where.includes(receiptRule.id)));
  const submitted = host.submit('design', draft.draft);
  assert.equal(submitted.check.usable, true);
  const packagedWorkspace = await openSuite({ installation: workspace, workspace: suiteHome, authorize: () => policy });
  assert.deepEqual(packagedWorkspace.submit('design', draft.draft).check, submitted.check);
  assert.equal(host.submit('design', filtered).check.usable, false);
  assert.equal(host.deliver('design', filtered, 'out-missing.json').status, 'draft_only');
  assert.equal(existsSync(join(suiteHome, 'out-missing.json')), false);
  assert.equal(host.deliver('design', draft.draft, 'delivered.json').status, 'delivered');
  assert.equal(readFileSync(join(suiteHome, 'delivered.json'), 'utf8'), readFileSync(join(suiteHome, draft.draft), 'utf8'));
  const writtenBackwards = claims.map(item => item === claims[1] ? { ...item,
    results: [{ ...item.results[0], value: '不得签收' }] } : item);
  const wrong = host.submit('design', put('wrong.json', fixture(original, writtenBackwards)));
  assert.ok(wrong.check.purposes.some(item => item.where === claims[1].where && item.state === 'contrary'));
  const relabeled = host.submit('design', put('relabeled.json',
    fixture(original, claims.map(item => ({ ...item, purpose: 'compare' })))));
  assert.equal(relabeled.check.usable, false);
  assert.ok(relabeled.check.decided_downstream.some(item => item.where === 'actual'));
  assert.ok(host.receive('design', filtered).check.lost.some(item => item.where.includes(receiptRule.id)));
  assert.equal(host.receive('imported-without-registration', 'delivered.json').check.usable, false);
  const pending = { id: 'timing', topic: '签收窗口是否延长', disposition: 'pending', scope: self,
    clauses: [claims[1].ref], basis: original.revision + '/' + receipt, version: original.revision,
    reason: '等待专业负责人决定', unresolved: ['签收期限'], options: ['保留', '延长'], owner: '软件设计', affects: ['签收'] };
  await t.test('actually repaired items, scope and changes retain their first difference without reopening', async () => {
    const task = 'delivery-recovered';
    policy = { ...fields, handoffHistory: ['input', 'artifact', 'delivery'] };
    try {
      const starting = await host.draft(task, modelPayload, () => put('recover-first.json', fixture(original, claims)));
      assert.equal(starting.status, 'drafted');
      const amendedScope = scopes.map(row => row.use === desk ? { ...row, owner: '当前窗口负责人' } : row);
      const additional = { kind: '补充', item: '签收责任', from: '旧登记', to: '复核登记' };
      const revised = { ...changes[0], to: '试点新增' };
      const amended = { scope: amendedScope, changes: [revised, ...changes.slice(1), additional], items: [pending] };
      policy = { ...policy, ...amended };
      assert.equal(host.prepare(task).status, 'ok');
      const corrected = put('recover-final.json', fixture(original, claims, amended));
      assert.equal(host.submit(task, corrected).check.usable, true);
      const delivery = host.deliver(task, corrected, 'recover-delivered.json');
      assert.equal(delivery.status, 'delivered');
      const complete = host.receive(task, delivery.location);
      assert.equal(complete.check.usable, true, JSON.stringify(complete.check.handoff.firstDifferences));
      assert.equal(complete.status, 'ok');
      for (const where of [pending.id, desk, additional.item, revised.item]) {
        assert.ok(complete.check.handoff.firstDifferences.some(item =>
          item.stage === 'input' && item.where === where && item.recovered));
        assert.ok(!complete.check.reopen.some(item => item.where === where));
      }
      const stale = host.receive(task, put('recover-old-change.json', fixture(original, claims, {
        ...amended, changes: [...changes, additional],
      })));
      assert.equal(stale.check.usable, false);
      assert.ok(stale.check.handoff.firstDifferences.some(item =>
        item.stage === 'input' && item.where === revised.item && !item.recovered));
      assert.ok(stale.check.extra.some(item => item.where === revised.item));
      assert.ok(stale.check.reopen.some(item => item.where === revised.item));
      const missing = host.receive(task, put('recover-missing.json', fixture(original, claims, { ...amended, items: [] })));
      assert.equal(missing.check.usable, false);
      assert.ok(missing.check.handoff.firstDifferences.some(item =>
        item.stage === 'input' && item.where === pending.id && !item.recovered));
      assert.ok(missing.check.reopen.some(item => item.where === pending.id));
      activate(original, { withdrawn: [receipt], principal: { tenant: 'test', reader: 'restricted-receiver' } });
      policy = { ...policy, reader: 'restricted-receiver' };
      const restricted = host.receive(task, delivery.location);
      assert.equal(restricted.check.usable, false);
      assert.ok(!restricted.check.handoff.firstDifferences.some(item => item.where === pending.id && item.recovered));
    } finally {
      activate(original);
      policy = { ...fields };
    }
  });
  for (const [transition, next] of [
    ['withdrawn', []],
    ['renamed', [{ ...changes[0], item: '试点柜入口' }]],
  ]) await t.test('the received copy closes a ' + transition + ' change only after verification', async () => {
    const task = 'delivery-' + transition;
    const unaffected = { kind: '补充', item: '签收责任', from: '旧登记', to: '复核登记' };
    const startingChanges = [...changes, unaffected];
    const currentChanges = [...next, unaffected];
    policy = { ...fields, changes: startingChanges, handoffHistory: ['input', 'artifact', 'delivery'] };
    try {
      const input = put(task + '-input.json', fixture(original, claims, { changes: startingChanges }));
      const draft = await host.draft(task, input, () => put(task + '-first.json', fixture(original, claims, { changes: startingChanges })));
      assert.equal(draft.status, 'drafted');
      policy = { ...policy, changes: currentChanges };
      assert.equal(host.prepare(task).status, 'ok');
      const corrected = put(task + '-corrected.json', fixture(original, claims, { changes: currentChanges }));
      assert.equal(host.submit(task, corrected).check.usable, true);
      const delivered = host.deliver(task, corrected, task + '-delivered.json');
      assert.equal(delivered.status, 'delivered');
      const old = changes[0].item;
      const first = answer => answer.check.handoff.firstDifferences.find(item => item.stage === 'input' && item.where === old);

      const complete = host.receive(task, delivered.location);
      assert.equal(first(complete)?.recovered, true, JSON.stringify(complete.check.handoff.firstDifferences));
      assert.equal(complete.check.usable, true);
      assert.equal(complete.status, 'ok');
      assert.ok(!complete.check.reopen.some(item => item.where === old));

      const stalePath = put(task + '-stale.json', fixture(original, claims, { changes: [...currentChanges, changes[0]] }));
      const stale = host.receive(task, stalePath);
      assert.equal(first(stale)?.recovered, false);
      assert.equal(stale.check.usable, false);
      assert.ok(stale.check.extra.some(item => item.where === old));

      const unverifiedPath = task + '-unverified.json';
      writeFileSync(join(suiteHome, unverifiedPath), '\uFEFF' + readFileSync(join(suiteHome, delivered.location), 'utf8'));
      const unverified = host.receive(task, unverifiedPath);
      assert.equal(unverified.check.handoff.stages.at(-1).state, 'unobserved');
      assert.equal(first(unverified)?.recovered, false);
      assert.equal(unverified.check.usable, false);

      activate(original, { withdrawn: [receipt], principal: { tenant: 'test', reader: 'restricted-receiver' } });
      policy = { ...policy, reader: 'restricted-receiver' };
      const restricted = host.receive(task, delivered.location);
      assert.equal(first(restricted)?.recovered, false);
      assert.equal(restricted.check.usable, false);
    } finally {
      activate(original);
      policy = { ...fields };
    }
  });
  policy.items = [pending];
  host.prepare('design');
  const unchangedIssue = put('with-pending.json', fixture(original, claims, { items: [pending] }));
  assert.equal(host.submit('design', unchangedIssue).check.usable, true);
  const closed = put('unapproved-close.json', fixture(original, claims,
    { items: [{ ...pending, disposition: 'use', choice: '延长', reason: '稿件自称已确认' }] }));
  assert.ok(host.receive('design', closed).check.closed.some(item => item.where.startsWith(pending.id)));
  policy.items = [];
  host.prepare('design');

  await t.test('partial prepare and direct review both use the current trusted pending matters', async () => {
    let current = { ...fields, changes: [] };
    const run = await openSuite({ installation: access, workspace: suiteHome, authorize: () => current });
    const id = 'pending-under-partial';
    const draftFile = (name, items) => put(name, fixture(original, claims, { changes: [], items }));
    assert.equal(run.prepare(id).status, 'partial');
    current = { ...current, items: [pending] };
    assert.equal(run.prepare(id).status, 'partial');
    const omitted = draftFile('partial-pending-missing.json', []);
    const intact = draftFile('partial-pending-kept.json', [pending]);
    for (const check of [run.submit(id, omitted).check, run.receive(id, omitted).check]) {
      assert.equal(check.usable, false);
      assert.ok(check.lost.some(row => row.where === pending.id));
    }
    assert.equal(run.deliver(id, omitted, 'partial-pending-output.json').status, 'draft_only');
    assert.equal(existsSync(join(suiteHome, 'partial-pending-output.json')), false);
    assert.equal(run.submit(id, intact).check.usable, true);
    delete current.items;
    assert.ok(run.receive(id, omitted).check.lost.some(row => row.where === pending.id));

    const additional = { ...pending, id: 'coordinator', topic: '签收责任人是否变更' };
    current.items = [pending, additional];
    const direct = run.submit(id, intact);
    assert.equal(direct.check.usable, false);
    assert.ok(direct.check.lost.some(row => row.where === additional.id));
    const edited = draftFile('partial-pending-closed.json', [pending,
      { ...additional, disposition: 'use', choice: '延长', reason: '作者宣布关闭' }]);
    assert.ok(run.receive(id, edited).check.closed.some(row => row.where.startsWith(additional.id)));
  });

  const prose = put('body.json', fixture(original, claims, { body: '自助柜不做签收。', appendix: '表中照原要求填写。' }));
  assert.ok(host.submit('design', prose).check.review.length);
  const reviewRevision = checksum(readFileSync(join(suiteHome, prose)));
  policy.review = ({ location, revision, digest }) => {
    if (location !== prose || revision !== reviewRevision || digest !== reviewRevision) return;
    const independentlyRead = readFileSync(join(suiteHome, location), 'utf8');
    assert.equal(checksum(independentlyRead), reviewRevision);
    assert.match(JSON.parse(independentlyRead).body, /不做签收/);
    return { revision, digest, reviewer: 'software-reviewer', items: [{ ref: claims[1].ref, where: claims[1].where,
      result: 'contradiction', reason: '正文取消了签收', contrast: '实际获得签收回执' }] };
  };
  assert.ok(host.submit('design', prose).check.changed.some(item => item.why === '正文取消了签收'));
  put(prose, fixture(original, claims, { body: '稍后签收。' }));
  assert.ok(host.submit('design', prose).check.review.length);
  delete policy.review;
  const reviewed = put('reviewed-body.json', fixture(original, claims, {
    body: '先确认登记凭证，再在自助柜记录实物签收。', appendix: '登记返回凭证已确认，签收返回已经签收。',
  }));
  policy.review = actual => {
    const bytes = readFileSync(join(suiteHome, actual.location));
    if (checksum(bytes) !== actual.digest) return;
    const copy = JSON.parse(bytes.toString('utf8'));
    if (!copy.body.includes('记录实物签收') || !copy.appendix.includes('凭证已确认')) return;
    return { revision: actual.revision, digest: actual.digest, reviewer: 'separate-design-reviewer',
      items: claims.map(item => ({ ref: item.ref, where: item.where, result: 'consistent',
        reason: '正文和附表分别写明各事件结果', contrast: '删签收段落则无法核对柜机交付' })) };
  };
  assert.equal(host.submit('design', reviewed).check.usable, true);
  assert.equal(host.deliver('design', reviewed, 'reviewed-delivery.json').status, 'delivered');
  assert.equal(host.receive('design', 'reviewed-delivery.json').check.usable, true);
  delete policy.review;

  policy = { ...fields, reader: 'software-receiver' };
  writeFileSync(join(suiteHome, 'suite.policy.json'), JSON.stringify({ tasks: { design: policy } }));
  const restarted = JSON.parse(execFileSync(process.execPath, [fileURLToPath(new URL('../examples/suite/run.mjs', import.meta.url)), access, suiteHome,
    'receive', 'design', 'delivered.json'], { cwd: base, encoding: 'utf8' }));
  assert.equal(restarted.check.usable, true, JSON.stringify(restarted.check));
  assert.equal(restarted.check.observed.stage, 'receive');
  activate(latest);
  const changed = host.receive('design', 'delivered.json');
  assert.equal(changed.snapshot, latest.snapshot);
  assert.ok(changed.check.reopen.some(item => item.where.includes(receiptRule.id)));
  assert.ok(changed.check.changed.some(item => item.where === claims[1].where));

  policy = { ...fields, formal: [{ id: registrationRule.id, ref: statement(latest, registrationRule).ref,
    slot: 'request', use: self, purpose: 'acceptance', at: fields.at }] };
  host.prepare('design');
  const v2 = [statement(latest, registrationRule), statement(latest, receiptRule, { returns: '需要人工复核' })];
  v2[0].purpose = 'compare';
  const downgraded = host.submit('design', put('downplayed.json', fixture(latest, v2)));
  assert.equal(downgraded.check.usable, false);
  assert.ok(downgraded.check.purposes.some(item => item.slot === 'request' && item.purpose === 'acceptance' && item.state === 'limited'));
  policy.formal = [{ ...policy.formal[0], slot: 'returns' }];
  const supported = host.submit('design', put('returns-only.json', fixture(latest, [
    { ...v2[0], results: v2[0].results.filter(item => item.slot === 'returns') }, v2[1],
  ])));
  assert.equal(supported.check.usable, true, JSON.stringify(supported.check));
  policy.at = '2028-01-01';
  policy.formal = [];
  assert.equal(host.submit('design', 'returns-only.json').check.usable, false);
  policy.at = fields.at;
  activate(latest, { withdrawn: [receipt], principal: { tenant: 'test', reader: 'limited-receiver' } });
  policy.reader = 'limited-receiver';
  policy.formal = [{ id: 'hidden acceptance label', ref: v2[1].ref, use: self, slot: 'returns', purpose: 'acceptance' }];
  const limited = host.receive('design', 'returns-only.json');
  assert.equal(limited.check.usable, false);
  assert.ok(!JSON.stringify(limited).includes('hidden acceptance label'));
  assert.ok(!JSON.stringify(limited).includes('柜机签收规范独有标题'));

  activate(original);
  const question = 'question.txt';
  writeFileSync(join(suiteHome, question), goal);
  const shortcut = JSON.parse(execFileSync(process.execPath, [join(workspace, 'kit/cli/kb.mjs'), workspace,
    'ask', '--question-file', join(suiteHome, question)], { cwd: base, encoding: 'utf8' }));
  assert.equal(shortcut.v, 'kb.consume/2');
  assert.equal(shortcut.snapshot, original.snapshot);
  assert.deepEqual(shortcut.registration.rules.map(rule => rule.event).sort(), ['实物签收', '资格登记']);
  assert.equal(shortcut.investigation.checkpoint, undefined);

  const professionalState = readFileSync(join(suiteHome, '.suite-tasks/design.json'), 'utf8');
  let learner = { target, reader: 'learner', at: fields.at, personalStorage: false };
  const learning = () => openLearning({ installation: access, personalDirectory: personal, authorize: () => learner });
  let study = await learning();
  assert.equal(study.learn({ topic: '' }).status, 'needs_topic');
  const explanation = study.learn({ topic: goal, mode: 'explain' });
  assert.equal(explanation.snapshot, original.snapshot);
  assert.ok(explanation.findings.some(item => item.materials?.some(row => row.member.id === cap)));
  const orientation = study.learn({ topic: goal });
  const guided = { id: 'guided', grounding: orientation.grounding, question: '请用材料判断窗口核对凭证后能做什么。', basis: [registrationRule.id + '/effect'] };
  const independent = { id: 'independent', grounding: orientation.grounding, question: '改成柜机签收，请说明还要核对哪个事件。',
    basis: [receiptRule.id + '/effect'], independent: true };
  assert.equal(study.learn({ topic: goal, mode: 'practice', exercise: guided, remember: true }).exercise.id, guided.id);
  assert.equal(study.observeAttempt(guided.id, { usedHint: true, remember: true }).assistance, 'guided');
  assert.deepEqual(readdirSync(personal), []);
  learner.personalStorage = true;
  const lesson = study.learn({ topic: goal, remember: true });
  assert.equal(lesson.snapshot, original.snapshot);
  activate(equivalent);
  study = await learning();
  const resumed = study.learn({ topic: goal, mode: 'practice', exercise: independent, resume: true, remember: true });
  assert.equal(resumed.continued, true);
  assert.equal(resumed.exercise.id, independent.id);
  assert.equal(resumed.findings, undefined);
  assert.equal(study.observeAttempt(independent.id, { usedHint: false, remember: true }).assistance, 'independent');
  assert.ok(!readFileSync(join(personal, readdirSync(personal)[0]), 'utf8').includes(independent.question));
  activate(latest);
  study = await learning();
  const changedLesson = study.learn({ topic: goal, mode: 'practice', exercise: independent, resume: true });
  assert.equal(changedLesson.continued, false);
  assert.equal(changedLesson.exercise, undefined);
  assert.ok(changedLesson.refreshed.includes(receiptRule.id + '/effect'));
  assert.equal(study.learn({ topic: goal, mode: 'practice', exercise: independent }).exercise, undefined);
  const unknownTopic = study.learn({ topic: 'ZXQ不存在的主题', mode: 'introduce' });
  assert.equal(unknownTopic.findings, undefined);
  assert.equal(unknownTopic.next, '重新确认材料或主题');
  activate(latest, { withdrawn: [receipt] });
  const restrictedLesson = study.learn({ topic: goal, mode: 'practice', exercise: independent, resume: true });
  assert.equal(restrictedLesson.exercise, undefined);
  assert.ok(!JSON.stringify(restrictedLesson).includes('柜机签收规范独有标题'));
  learner = { ...learner, reader: 'other-person', target: 'unapproved' };
  assert.equal(study.learn({ topic: goal, resume: true }).status, 'denied');
  assert.equal(readFileSync(join(suiteHome, '.suite-tasks/design.json'), 'utf8'), professionalState);
  activate(latest);
  policy = { ...fields };
  const backToWork = host.prepare('design');
  assert.equal(backToWork.snapshot, latest.snapshot);
  assert.equal(backToWork.registration.scope.find(item => item.use === self).decision, scopes[0].decision);
  activate(original);
  const cardScope = { ...scopes[0], use: cardUse, decision: 'card-use', uses: [cardCap] };
  policy = { ...fields, goal: '新增一种绑卡方式', scope: [cardScope], values: { channel: '线上' }, points: [],
    decisions: [{ ...fields.decisions[0], item: cardUse, scope: cardUse, id: cardScope.decision }] };
  const online = statement(original, cardRule, undefined, cardUse);
  const counter = { ...statement(original, counterRule, undefined, cardUse), where: '设计正文/柜面办理',
    disposition: 'exclude', results: [] };
  const cardFile = put('card-draft.json', { ...fixture(original, [online, counter]), scope: [cardScope] });
  const cardStart = await host.draft('card-design', cardFile, () => cardFile);
  assert.equal(cardStart.status, 'drafted', JSON.stringify(cardStart.input?.check));
  assert.equal(host.submit('card-design', cardFile).check.usable, true);
  const cardReceived = host.receive('card-design', put('card-incomplete.json', { ...fixture(original, []), scope: [cardScope] }));
  assert.ok(cardReceived.check.lost.some(item => item.where.includes(cardRule.id)));
  function cardDocument(stage, variant, rows) {
    return put('card-' + stage + '-' + variant + '.json', { ...fixture(original, [...rows, counter]), scope: [cardScope] });
  }
  async function verifyCard(stage, variant, rows) {
    const file = cardDocument(stage, variant, rows);
    if (stage === 'input') return (await host.draft('card-design', file, () => file)).input;
    return stage === 'artifact' ? host.submit('card-design', file) : host.receive('card-design', file);
  }
  const onlyReturn = { ...online, results: online.results.filter(result => result.slot === 'returns') };
  const onlyAction = { ...online, id: online.id + '/action', where: online.where + '/动作',
    results: online.results.filter(result => result.slot === 'verify_consent') };
  for (const stage of ['input', 'artifact', 'receive']) await t.test(stage + ' checks approved result slots independently', async () => {
    assert.equal((await verifyCard(stage, 'complete', [online])).check.usable, true);
    const missing = await verifyCard(stage, 'missing-action', [onlyReturn]);
    assert.equal(missing.check.usable, false);
    assert.ok(missing.check.lost.some(row => row.where.endsWith('/verify_consent')));
    const whole = await verifyCard(stage, 'missing-rule', []);
    assert.ok(whole.check.lost.some(row => row.where.includes(cardRule.id)));
    const reversed = await verifyCard(stage, 'reversed-action', [{ ...online, results: online.results.map(result =>
      result.slot === 'verify_consent' ? { ...result, value: false } : result) }]);
    assert.ok(reversed.check.purposes.some(row => row.slot === 'verify_consent' && row.state === 'contrary'));
    assert.equal((await verifyCard(stage, 'split', [onlyReturn, onlyAction])).check.usable, true);
    policy.formal = [{ id: online.id, ref: online.ref, slot: 'returns', use: cardUse, purpose: 'requirement', at: fields.at }];
    try { assert.equal((await verifyCard(stage, 'trusted-return-only', [onlyReturn])).check.usable, true); }
    finally { delete policy.formal; }
  });
  await t.test('broad purposes keep the entire authorised result set at their own date', async () => {
    for (const purpose of ['acceptance', 'impact', 'activation']) {
      const before = policy;
      const at = purpose === 'acceptance' ? fields.at : '2025-12-15';
      const formal = purpose === 'impact' ? [] : [{ id: online.id, use: cardUse, purpose, at: fields.at }];
      policy = { ...before, at, eventAt: purpose === 'impact' ? fields.at : undefined, purpose, formal,
        decisions: before.decisions.map(row => ({ ...row, from: '2025-01-01' })) };
      const declared = { ...online, purpose };
      const dropped = { ...onlyReturn, purpose };
      const split = { ...onlyAction, purpose };
      try {
        for (const stage of ['input', 'artifact', 'receive']) {
          const absent = await verifyCard(stage, purpose + '-only-return', [dropped]);
          assert.equal(absent.check.usable, false, purpose + ' ' + stage + ' cannot accept an omitted action');
          assert.ok(absent.check.lost.some(row => row.where.endsWith('/verify_consent')), purpose + ' ' + stage);
          assert.equal((await verifyCard(stage, purpose + '-complete', [declared])).check.usable, true);
          if (purpose !== 'impact') policy.formal = [...formal, { ...formal[0], id: split.id }];
          assert.equal((await verifyCard(stage, purpose + '-split', [dropped, split])).check.usable, true);
          policy.formal = formal;
        }
      } finally { policy = before; }
    }
  });
  await t.test('formal drafting still checks the complete implementation input for regression', async () => {
    activate(implementation);
    const complete = [statement(implementation, cardRule, undefined, cardUse),
      { ...statement(implementation, counterRule, undefined, cardUse), disposition: 'exclude', results: [] }];
    const observed = { ...statement(implementation, observedRule, undefined, cardUse), purpose: 'regression' };
    const checkInput = async (suffix, actual) => {
      const file = put('regression-' + suffix + '.json', { ...fixture(implementation, [...complete, actual]), scope: [cardScope] });
      return (await host.draft('regression-input', file, () => file)).input;
    };
    try {
      const partial = await checkInput('missing-action', { ...observed, results: observed.results.filter(row => row.slot === 'returns') });
      assert.equal(partial.check.usable, false);
      assert.ok(partial.check.lost.some(row => row.where.endsWith('/verify_consent')));
      const all = await checkInput('complete', observed);
      assert.equal(all.check.usable, true);
      assert.ok(all.check.purposes.filter(row => row.id === observed.id).every(row => row.purpose === 'regression'));
    } finally { activate(original); }
  });

  await t.test('same-point alternatives never use array order or fall back to request values', () => {
    const point = { controls: cardRule.controls, event: cardRule.event, stage: cardRule.stage };
    policy.values = { channel: '线上' };
    for (const use of [undefined, cardUse]) {
      const makePoint = channel => ({ ...point, use, values: { channel } });
      for (const [first, second] of [['线上', '柜面'], ['柜面', '线上']]) {
        policy.points = [makePoint(first), makePoint(second)];
        const response = host.submit('card-design', cardFile);
        const channels = response.findings.filter(row => row.judgment).flatMap(row => row.judgment.findings);
        assert.deepEqual(channels.map(row => [row.rule.id, row.state]).sort(),
          [[cardRule.id + '/effect', 'unknown'], [counterRule.id + '/effect', 'unknown']]);
        assert.ok(response.check.switched.some(row => row.where === counter.where));
        assert.equal(response.check.usable, false);
      }
      policy.points = [makePoint('线上')];
      assert.equal(host.submit('card-design', cardFile).check.usable, true);
    }
  });
  t.diagnostic(JSON.stringify({
    found: prepared.registration.rules.map(row => ({ ref: row.ref, event: row.event })),
    actualInput: { observed: draft.input.check.observed.where, lost: droppedInput.input.check.lost },
    artifact: { observed: wrong.check.observed.where, changed: wrong.check.changed },
    receipt: { observed: restarted.check.observed.where, old: original.snapshot, current: changed.snapshot,
      reopened: changed.check.reopen },
    learning: { guided: 'observed', independent: 'observed with no hints', renewed: changedLesson.refreshed },
  }));
});
